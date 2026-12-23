import { DatabaseSync } from "node:sqlite";
import { persistEnrichedSource } from "./helpers/enriched-instructional-source.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  SOURCE_LIST_PAGE_SIZE,
  SourceListSchema,
  SourceReferenceListSchema,
  SourceRetrievalSchema,
  type SourceDocument,
} from "@paperforge/shared";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import { resolveSourceContext } from "../src/services/source-context.js";
import { testAuth } from "./helpers/auth.js";

it("lists bounded mixed-format library pages and resolves selected references from local snapshots", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-source-library-"));
  const local = openLocalPersistence(root);
  const env = parseEnv({ NODE_ENV: "test", PAPERFORGE_VISION_MODE: "native-only" });
  const runtime = createIngestionRuntime({ env, local });
  const auth = testAuth(local.repositories);
  const app = createApp(env, { auth, ingestion: runtime.routeDependencies });
  const host = env.HOST + ":" + env.PORT;
  const get = (url: string) => app.request("/api/v1/sources" + url, { headers: { host } });
  const repository = local.repositories.sources;
  const save = (
    format: SourceDocument["format"],
    fileName: string,
    status: SourceDocument["status"] = "ready",
  ) => {
    const value: SourceDocument = {
      id: randomUUID(),
      fileName,
      format,
      status,
      segments: [
        { id: randomUUID(), text: "Selected canonical lesson text." },
        { id: randomUUID(), text: "Unselected text from the same source." },
      ],
      warnings:
        status === "partial"
          ? [{ code: "UNREADABLE_CONTENT", message: "A diagram was unreadable." }]
          : [],
    };
    auth.asOwner(() => repository.save(value));
    return value;
  };
  try {
    expect(
      (await app.request("/api/v1/sources", { headers: { host: "untrusted.example" } })).status,
    ).toBe(403);
    expect((await get("?cursor=invalid")).status).toBe(400);
    expect((await get("?cursor=" + randomUUID() + "&cursor=" + randomUUID())).status).toBe(400);
    expect(SourceListSchema.parse(await (await get("")).json())).toEqual({ sources: [] });

    const legacy = save("pdf", "C:\\private\\archive\\exam.pdf");
    const oldest = save("pdf", "reference.pdf");
    for (let i = 0; i < SOURCE_LIST_PAGE_SIZE - 2; i++) save("pdf", `fixture-${i}.pdf`);
    const lesson = save("docx", "lesson.docx", "partial");
    const slides = save("pptx", "slides.pptx");

    const response = await get("");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const first = SourceListSchema.parse(await response.json());
    expect(first.sources).toHaveLength(SOURCE_LIST_PAGE_SIZE);
    expect(first.sources.slice(0, 2).map(({ id }) => id)).toEqual([slides.id, lesson.id]);
    expect(first.sources[1]).toEqual({
      id: lesson.id,
      fileName: "lesson.docx",
      format: "docx",
      status: "partial",
      segmentCount: 2,
      generationEligible: true,
      readiness: { state: "ready", reasons: [] },
      contentSummary: { unit: "section", count: 1 },
      warningCount: 1,
      retainedVisualCount: 0,
      unresolvedVisualCount: 0,
      title: null,
      courseCode: null,
      category: null,
      draftStatus: "draft",
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(new Set(first.sources.map(({ format }) => format))).toEqual(
      new Set(["pdf", "docx", "pptx"]),
    );
    expect(first.nextCursor).toBe(first.sources.at(-1)?.id);
    save("pdf", "newer.pdf");
    const next = SourceListSchema.parse(await (await get("?cursor=" + first.nextCursor)).json());
    expect(next.sources.map(({ id }) => id)).toEqual([oldest.id, legacy.id]);
    expect(next.sources[1]?.fileName).toBe("exam.pdf");
    expect(next.nextCursor).toBeUndefined();
    const listing = JSON.stringify([first, next]);
    for (const privateValue of [
      "Selected canonical",
      "private",
      "original_file_key",
      "storageKey",
    ]) {
      expect(listing).not.toContain(privateValue);
    }

    for (const document of [lesson, slides]) {
      const result = SourceRetrievalSchema.parse(await (await get("/" + document.id)).json());
      expect(result.source).toEqual(document);
      expect(result.readiness).toEqual({ state: "ready", reasons: [] });
      expect(result.overview).toMatchObject({
        origin: "structural",
        sections: [{ segmentIds: document.segments.map((s) => s.id) }],
      });
      expect(result.extractionSummary).toEqual({
        processed: 0,
        words: 10,
        affected: 0,
        groups:
          document.status === "partial"
            ? [{ category: "visual", locations: [], unlocated: true }]
            : [],
      });
    }

    const oversized = {
      ...lesson,
      id: randomUUID(),
      segments: [{ id: randomUUID(), text: "x".repeat(24_001) }],
    };
    auth.asOwner(() => repository.save(oversized));
    expect(SourceListSchema.parse(await (await get("")).json()).sources[0]).toMatchObject({
      id: oversized.id,
      segmentCount: 1,
      generationEligible: true,
    });
    expect(auth.asOwner(() => repository.rankPassages([oversized.id], ""))).toHaveLength(17);
    const visual = auth.asOwner(() =>
      persistEnrichedSource({
        persistPdfImportWithVisualAssets(snapshot, original, check) {
          const { document } = snapshot;
          document.segments.shift();
          document.ingestion!.segmentEvidence.shift();
          return local.persistPdfImportWithVisualAssets(snapshot, original, check);
        },
      }),
    );
    expect(SourceListSchema.parse(await (await get("")).json()).sources[0]).toMatchObject({
      id: visual.id,
      segmentCount: 2,
      generationEligible: true,
    });
    expect(auth.asOwner(() => repository.rankPassages([visual.id], ""))).toMatchObject([
      { origin: "ai", kinds: ["chart", "text"] },
    ]);
    // A malformed detail must not prevent listing other sources.
    const db = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"));
    try {
      db.prepare(
        "UPDATE source_documents SET payload = json_set(payload, '$.segments[0].id', 'invalid') WHERE id = ?",
      ).run(oversized.id);
    } finally {
      db.close();
    }
    const stillListed = SourceListSchema.parse(await (await get("")).json());
    expect(stillListed.sources.map((s) => s.id)).toEqual(
      expect.arrayContaining([oversized.id, visual.id, lesson.id]),
    );
    expect(stillListed.sources.find((s) => s.id === lesson.id)?.generationEligible).toBe(true);
    const structural = SourceReferenceListSchema.parse([{ documentId: oldest.id }]);
    const instructional = SourceReferenceListSchema.parse([
      { documentId: lesson.id, segmentId: lesson.segments[0]!.id },
    ]);
    // Module boundary: fetch snapshots using only the persisted IDs, without an extraction service.
    const persisted = [
      auth.asOwner(() => repository.get(oldest.id))!.document,
      auth.asOwner(() => repository.get(lesson.id))!.document,
    ];
    expect(resolveSourceContext(structural, persisted).ok).toBe(true);
    const selected = resolveSourceContext(instructional, persisted);
    expect(selected.ok).toBe(true);
    if (!selected.ok) throw new Error("Expected the selected source reference to resolve.");
    expect(selected.context.sources[0]?.selectedSegments).toEqual([lesson.segments[0]]);
    expect(selected.context.sources[0]?.document.status).toBe("partial");
    expect(JSON.stringify(selected.context)).not.toContain("Unselected text");
  } finally {
    await runtime.jobs.shutdown();
    local.close();
    rmSync(root, { recursive: true, force: true });
  }
});
