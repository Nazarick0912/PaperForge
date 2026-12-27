import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AssessmentListSchema,
  DocumentMetadataResponseSchema,
  DocumentRevisionSchema,
  LEGACY_DOCUMENT_REVISION,
  SlideDeckListResponseSchema,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { nextRevision } from "../src/infrastructure/database/document-revisions.js";
import { openLocalPersistence, runAsOwner } from "../src/infrastructure/database/index.js";
import { openPrivateStorage } from "../src/infrastructure/storage/index.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { testAuth } from "./helpers/auth.js";

const expected = "X-PaperForge-Expected-Revision";
const revision = "X-PaperForge-Revision";
const future = "2099-12-31T23:59:59.999Z";
let root: string;
let local: ReturnType<typeof openLocalPersistence>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pf-revisions-"));
  local = openLocalPersistence(root);
});
afterEach(() => {
  local.close();
  rmSync(root, { recursive: true, force: true });
});

for (const table of ["assessments", "slide_decks"] as const) {
  describe(table, () => {
    function setup() {
      const r = local.repositories;
      const auth = testAuth(r);
      const { quiz, slides, sources } = createServiceFixtures();
      const paper = table === "assessments";
      const doc = paper ? quiz.assessment : slides.deck;
      const repo = paper ? r.assessments : r.slideDecks;
      const app = createApp(parseEnv({ NODE_ENV: "test" }), {
        auth,
        assessments: { repository: r.assessments, privateDir: root },
        slideDecks: r.slideDecks,
      });
      auth.asOwner(() => r.sources.save(sources.instructional));
      const path = paper ? "/api/v1/assessments" : "/api/v1/slides";
      async function listedTimestamp() {
        const response = await app.request(path, { headers: { host: "127.0.0.1:3000" } });
        expect.soft(response.status).toBe(200);
        const payload = await response.json();
        return (
          paper
            ? AssessmentListSchema.safeParse(payload).data
            : SlideDeckListResponseSchema.safeParse(payload).data?.decks
        )?.[0]?.updatedAt;
      }
      function send(method: string, rev?: string, body?: unknown, query = "") {
        return app.request(path + "/" + doc.id + query, {
          method,
          headers: {
            host: "127.0.0.1:3000",
            "Content-Type": "application/json",
            "X-PaperForge-Intent": paper ? "assessment-editor" : "slide-authoring",
            ...(rev === undefined ? {} : { [expected]: rev }),
          },
          body: JSON.stringify(body),
        });
      }
      function save(title: string, rev?: string) {
        const meta = { courseCode: "CS" };
        return paper
          ? r.assessments.save({ ...quiz.assessment, title }, meta, rev)
          : r.slideDecks.save({ ...slides.deck, title }, meta, rev);
      }
      function time() {
        return (paper ? r.assessments.listWithMetadata() : r.slideDecks.listSummaries())[0]!
          .updatedAt!;
      }
      function forceTime(value: string | null) {
        using db = new DatabaseSync(openPrivateStorage(root).databasePath);
        db.prepare(`UPDATE ${table} SET updated_at=? WHERE id=?`).run(value, doc.id);
      }
      return { auth, doc, repo, listedTimestamp, send, save, time, forceTime };
    }

    it("refuses a second save from the same revision and keeps the first edit", () => {
      const { auth, doc, repo, save, time } = setup();
      auth.asOwner(() => {
        save("Original");
        const initial = time();
        save("First edit", initial);
        expect(() => save("Stale edit", initial)).toThrow(/revision/i);
        expect(repo.get(doc.id)?.title).toBe("First edit");
      });
    });

    it("refuses cancellation after an edit and hides foreign rows", () => {
      const { auth, doc, repo, save, time } = setup();
      auth.asOwner(() => {
        save("Original");
        const initial = time();
        save("Other tab");
        expect(() => repo.delete(doc.id, initial)).toThrow(/revision/i);
        const latest = time();
        runAsOwner(randomUUID(), () => {
          expect(repo.getWithRevision(doc.id)).toBeUndefined();
          expect(repo.delete(doc.id, latest)).toBe(false);
          expect(() => save("Foreign", latest)).toThrow(/revision/i);
        });
        expect(repo.get(doc.id)?.title).toBe("Other tab");
        expect(repo.delete(doc.id, latest)).toBe(true);
      });
    });

    it("advances past a future timestamp on save, metadata patch and course cascade", () => {
      const { auth, doc, repo, save, time, forceTime } = setup();
      auth.asOwner(() => {
        const courses = local.repositories.courses;
        const course = courses.create({ code: "CS", title: "Course" });
        save("Original");
        forceTime(future);
        save("First edit", future);
        expect(time()).toBe("2100-01-01T00:00:00.000Z");
        save("Second edit", time());
        expect(time()).toBe("2100-01-01T00:00:00.001Z");
        repo.updateMetadata(doc.id, { status: "ready" });
        expect(time()).toBe("2100-01-01T00:00:00.002Z");
        courses.delete(course.id);
        expect(time()).toBe("2100-01-01T00:00:00.003Z");
      });
    });

    it("returns the saved and loaded revision and accepts unconditional writes", async () => {
      const { send, doc, auth, listedTimestamp, time, forceTime } = setup();
      const created = await send("PUT", undefined, doc);
      expect(await created.json()).toEqual(doc);
      expect(created.headers.get(revision)).toBe(auth.asOwner(time));
      forceTime(null);
      const legacy = await send("GET");
      expect(await legacy.json()).toEqual(doc);
      const token = legacy.headers.get(revision)!;
      expect(token).toMatch(/\.\d{3}Z$/);
      expect(await listedTimestamp()).toBeNull();
      const edited = { ...doc, title: "Edited" };
      const saved = await send("PUT", token, edited);
      expect(await saved.json()).toEqual(edited);
      const current = saved.headers.get(revision)!;
      expect(current).not.toBe(token);
      const loaded = await send("GET");
      expect(loaded.headers.get(revision)).toBe(current);
      expect(await loaded.json()).toEqual(edited);
      expect((await send("PUT", undefined, doc)).status).toBe(200);
      expect((await send("DELETE")).ok).toBe(true);
      expect((await send("DELETE", current)).status).toBe(404);
    });

    it.each([
      ["2026-01-01T00:00:00Z", "2026-01-01T00:00:00.000Z"],
      ["2099-12-31T23:59:59Z", "2099-12-31T23:59:59.000Z"],
      ["broken", LEGACY_DOCUMENT_REVISION],
    ])("loads and edits a document with stored timestamp %s", async (stored, normalized) => {
      const { doc, forceTime, listedTimestamp, send } = setup();
      expect((await send("PUT", undefined, doc)).status).toBe(200);
      forceTime(stored);

      const loaded = await send("GET");
      expect.soft(loaded.status).toBe(200);
      expect.soft(await loaded.json()).toMatchObject({ id: doc.id, title: doc.title });
      expect.soft(loaded.headers.get(revision)).toBe(normalized);
      expect.soft(await listedTimestamp()).toBe(loaded.headers.get(revision));

      const saved = await send("PUT", undefined, { ...doc, title: "Saved" });
      expect.soft(saved.status).toBe(200);
      expect
        .soft(Date.parse(saved.headers.get(revision) ?? ""))
        .toBeGreaterThan(Date.parse(normalized));

      forceTime(stored);
      const patch = await send("PATCH", undefined, { status: "ready" });
      expect.soft(patch.status).toBe(200);
      const patched = DocumentMetadataResponseSchema.safeParse(await patch.json());
      expect
        .soft(Date.parse(patched.data?.updatedAt ?? ""))
        .toBeGreaterThan(Date.parse(normalized));
      expect.soft(patched.data?.updatedAt).toBe((await send("GET")).headers.get(revision));
      expect.soft(await listedTimestamp()).toBe(patched.data?.updatedAt);

      forceTime(stored);
      const conditional = await send("PUT", normalized, { ...doc, title: "Conditional edit" });
      expect.soft(conditional.status).toBe(200);
      expect
        .soft(Date.parse(conditional.headers.get(revision) ?? ""))
        .toBeGreaterThan(Date.parse(normalized));
      expect.soft(await (await send("GET")).json()).toMatchObject({ title: "Conditional edit" });
    });

    it("rejects malformed revisions and validates the request before checking for conflicts", async () => {
      const { send, doc } = setup();
      await send("PUT", undefined, doc);
      for (const bad of ["", "bad", "2026-01-01T00:00:00Z", future + ", " + future]) {
        expect((await send("PUT", bad, doc)).status).toBe(400);
        expect((await send("DELETE", bad)).status).toBe(400);
      }
      expect((await send("PUT", future, {})).status).toBe(400);
      expect((await send("PUT", future, { ...doc, id: randomUUID() })).status).toBe(400);
      expect((await send("PUT", future, doc, "?status=bad")).status).toBe(400);
    });

    it("rejects stale PUT and DELETE and cannot resurrect a deleted document", async () => {
      const { send, doc, auth, time } = setup();
      await send("PUT", undefined, doc);
      const old = auth.asOwner(time);
      const patch = await send("PATCH", undefined, { status: "ready" });
      const { updatedAt } = DocumentMetadataResponseSchema.parse(await patch.json());
      async function conflict(response: Response) {
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ error: { code: "REVISION_CONFLICT" } });
      }
      await conflict(await send("PUT", old, { ...doc, title: "Stale" }));
      await conflict(await send("DELETE", old));
      expect(await (await send("GET")).json()).toEqual(doc);
      expect((await send("DELETE", updatedAt!)).ok).toBe(true);
      await conflict(await send("PUT", updatedAt!, doc));
      expect((await send("GET")).status).toBe(404);
    });
  });
}

it("advances every millisecond of a future second and recovers unusable timestamps", () => {
  using db = new DatabaseSync(":memory:");
  const advance = db.prepare(`SELECT ${nextRevision} AS revision FROM (SELECT ? AS updated_at)`);
  const start = Date.UTC(2099, 11, 31, 23, 59, 59);
  for (let ms = start; ms < start + 1000; ms++) {
    const stored = new Date(ms).toISOString();
    expect(advance.get(stored)?.revision).toBe(new Date(ms + 1).toISOString());
  }
  expect(advance.get("2099-12-31T23:59:59Z")?.revision).toBe(new Date(start + 1).toISOString());
  for (const stored of [null, "broken"]) {
    const revision = DocumentRevisionSchema.safeParse(advance.get(stored)?.revision);
    expect(revision.success).toBe(true);
    expect(Date.parse(revision.data ?? "")).toBeGreaterThan(Date.parse(LEGACY_DOCUMENT_REVISION));
  }
});
