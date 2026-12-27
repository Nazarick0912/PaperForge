import { testAuth } from "./helpers/auth.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import {
  IngestionJobSchema,
  SlideDeckSchema,
  SlideOutlineSchema,
  summarizeExtraction,
  type IngestionJob,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";
import {
  DEC002_NATIVE_PDF_LIMITS,
  PdfExtractionServiceError,
  type DocumentExtractionInput,
} from "../src/services/documents/index.js";
import { IngestionJobs } from "../src/services/documents/ingestion-jobs.js";
import { MAX_MULTIPART_BYTES } from "../src/services/documents/upload-validation.js";

const intent = { "X-PaperForge-Intent": "ingestion" };
const example = Buffer.from("%PDF-1.7\nFixture");
const multipartHeaders = {
  ...intent,
  "Content-Type": "multipart/form-data; boundary=paperforge-test",
};
const opening = Buffer.from(
  '--paperforge-test\r\nContent-Disposition: form-data; name="file"; filename="lesson.pdf"\r\nContent-Type: application/pdf\r\n\r\n',
);
const closing = Buffer.from("\r\n--paperforge-test--\r\n");

function snapshot(input: Pick<DocumentExtractionInput, "fileName">): SourceDocument {
  return {
    id: randomUUID(),
    fileName: input.fileName,
    format: "pdf",
    status: "ready",
    warnings: [],
    segments: [
      {
        id: randomUUID(),
        text: "Native text on page two.",
        locator: { kind: "pdf-page", pageNumber: 2 },
      },
    ],
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function uploadForm(content = example, fileName = "lesson.pdf", mediaType = "application/pdf") {
  const data = new FormData();
  data.append("file", new Blob([Uint8Array.from(content)], { type: mediaType }), fileName);
  return data;
}

describe("PDF ingestion over HTTP and private persistence", () => {
  let root: string;
  let local: ReturnType<typeof openLocalPersistence>;
  let server: ReturnType<typeof serve> | undefined;
  let origin: string;
  let jobs: IngestionJobs;
  let occupied: boolean;
  let admitted: ReturnType<typeof vi.spyOn>;
  const extract =
    vi.fn<
      (
        input: DocumentExtractionInput,
        options?: { signal?: AbortSignal },
      ) => Promise<SourceDocument>
    >();

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-ingestion-"));
    local = openLocalPersistence(root);
    occupied = false;
    extract.mockReset().mockImplementation(async (input) => snapshot(input));
  });

  afterEach(async () => {
    if (server) {
      await jobs.shutdown();
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve())),
      );
      server = undefined;
    }
    local.close();
    rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  async function listen(
    overrides: { deadlineMs?: number; terminalLimit?: number; retentionMs?: number } = {},
    generation?: ReturnType<typeof createSlideGeneration>,
  ) {
    let app!: ReturnType<typeof createApp>;
    jobs = new IngestionJobs({
      ...overrides,
      extractor: {
        get active() {
          return occupied;
        },
        extract,
      },
      persist: local.persistPdfImport,
    });
    admitted = vi.spyOn(jobs, "admit");
    await new Promise<void>((resolve) => {
      server = serve(
        {
          fetch: (req) => app.fetch(req),
          port: 0,
          hostname: "127.0.0.1",
          overrideGlobalObjects: false,
        },
        ({ port }) => {
          origin = "http://127.0.0.1:" + port;
          app = createApp(parseEnv({ PORT: String(port), NODE_ENV: "production" }), {
            auth: testAuth(local.repositories),
            slideDecks: local.repositories.slideDecks,
            ...(generation
              ? { slideAuthoring: { sources: local.repositories.sources, generation } }
              : {}),
            ingestion: {
              jobs,
              readSource: (id) => local.repositories.sources.get(id)?.document,
              deleteUploadedSource: local.deleteUploadedSource,
            },
          });
          resolve();
        },
      );
    });
  }

  function post(
    body = uploadForm(),
    headers: NonNullable<Parameters<typeof fetch>[1]>["headers"] = intent,
  ) {
    return fetch(origin + "/api/v1/sources/upload", { method: "POST", body, headers });
  }

  async function accept(): Promise<string> {
    const response = await post();
    expect(response.status).toBe(202);
    const queued = IngestionJobSchema.parse(await response.json());
    expect(queued.status).toBe("queued");
    expect(queued).not.toHaveProperty("sourceId");
    expect(response.headers.get("location")).toBe("/api/v1/ingestion-jobs/" + queued.jobId);
    return queued.jobId;
  }

  async function poll(id: string): Promise<IngestionJob> {
    const response = await fetch(origin + "/api/v1/ingestion-jobs/" + id);
    expect(response.status).toBe(200);
    return IngestionJobSchema.parse(await response.json());
  }

  async function terminal(id: string) {
    await expect
      .poll(async () => (await poll(id)).status)
      .toMatch(/^(completed|failed|cancelled)$/);
    return poll(id);
  }

  function originals() {
    return readdirSync(path.join(root, ".data", "sources"));
  }

  it("blocks deletion while a slide request is using the source and releases it on completion", async () => {
    const generation = createSlideGeneration();
    const started = deferred<void>();
    const finish = deferred<void>();
    const generate = generation.generateSlideOutline;
    generation.generateSlideOutline = async (input, options) => {
      started.resolve();
      await finish.promise;
      return generate(input, options);
    };
    await listen({}, generation);
    const result = await terminal(await accept());
    if (result.status !== "completed") throw new Error("Expected an uploaded PDF.");
    const remove = () =>
      fetch(origin + "/api/v1/sources/" + result.sourceId, {
        method: "DELETE",
        headers: { origin, ...intent },
      });
    const request = fetch(origin + "/api/v1/slides/generate-outline", {
      method: "POST",
      headers: {
        origin,
        "Content-Type": "application/json",
        "X-PaperForge-Intent": "slide-authoring",
      },
      body: JSON.stringify({
        title: "Page two",
        targetSlideCount: 2,
        sourceReferences: [{ documentId: result.sourceId }],
      }),
    });
    try {
      await Promise.race([
        started.promise,
        request.then(() => {
          throw new Error("Generation did not start.");
        }),
      ]);
      expect((await remove()).status).toBe(409);
    } finally {
      finish.resolve();
    }
    expect((await request).status).toBe(200);
    expect((await remove()).status).toBe(204);
  });

  it("rejects saving an unsaved slide draft after its uploaded PDF is deleted (INT-014)", async () => {
    await listen({}, createSlideGeneration());
    const result = await terminal(await accept());
    if (result.status !== "completed") throw new Error("Expected an uploaded PDF.");
    const sourceReferences = [{ documentId: result.sourceId }];
    const headers = {
      origin,
      "Content-Type": "application/json",
      "X-PaperForge-Intent": "slide-authoring",
    };
    const outlineResponse = await fetch(origin + "/api/v1/slides/generate-outline", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "Page two", targetSlideCount: 2, sourceReferences }),
    });
    expect(outlineResponse.status).toBe(200);
    const outline = SlideOutlineSchema.parse(await outlineResponse.json());
    const deckResponse = await fetch(origin + "/api/v1/slides/generate-deck", {
      method: "POST",
      headers,
      body: JSON.stringify({ outline, theme: "academic-clean", sourceReferences }),
    });
    expect(deckResponse.status).toBe(200);
    const deck = SlideDeckSchema.parse(await deckResponse.json());
    expect(local.repositories.slideDecks.get(deck.id)).toBeUndefined();

    const removed = await fetch(origin + "/api/v1/sources/" + result.sourceId, {
      method: "DELETE",
      headers: { origin, ...intent },
    });
    expect(removed.status).toBe(204);
    const save = await fetch(origin + "/api/v1/slides/" + deck.id, {
      method: "PUT",
      headers,
      body: JSON.stringify(deck),
    });
    expect(save.status).toBe(409);
    expect(await save.json()).toMatchObject({
      error: { message: expect.stringContaining("Regenerate the draft") },
    });
    expect(local.repositories.slideDecks.get(deck.id)).toBeUndefined();
  });

  it("requires local deletion intent and removes only the selected upload after extraction finishes", async () => {
    await listen();
    const first = await terminal(await accept());
    if (first.status !== "completed") throw new Error("Expected a saved PDF.");
    const url = origin + "/api/v1/sources/" + first.sourceId;
    const headers = { ...intent, origin };
    const remove = (requestHeaders: Record<string, string>) =>
      fetch(url, { method: "DELETE", headers: requestHeaders });
    expect((await remove(intent)).status).toBe(403);
    expect((await remove({ origin })).status).toBe(403);
    expect((await remove({ ...intent, origin: "http://untrusted.example" })).status).toBe(403);
    expect(
      (await fetch(origin + "/api/v1/sources/lesson.pdf", { method: "DELETE", headers })).status,
    ).toBe(400);
    const pending = deferred<SourceDocument>();
    extract.mockImplementationOnce(() => pending.promise);
    const job = await accept();
    const busy = await remove(headers);
    expect(busy.status).toBe(409);
    expect(await busy.text()).toContain("processing");
    expect((await fetch(url)).status).toBe(200);
    pending.resolve(snapshot({ fileName: "lesson.pdf" }));
    const second = await terminal(job);
    if (second.status !== "completed") throw new Error("Expected another saved PDF.");
    expect(originals()).toHaveLength(2);
    expect((await remove(headers)).status).toBe(204);
    expect((await fetch(url)).status).toBe(404);
    expect((await remove(headers)).status).toBe(404);
    expect(originals()).toEqual([local.repositories.sources.get(second.sourceId)?.originalFileKey]);
    expect(local.repositories.sources.list().sources.map(({ id }) => id)).toEqual([
      second.sourceId,
    ]);
  });

  it("admits a real multipart request, polls and cancels under single-worker admission, then retrieves a new finalized source", async () => {
    const pending = deferred<SourceDocument>();
    const cancellation = deferred<AbortSignal>();
    extract.mockImplementationOnce((_input, options) => {
      options!.signal!.addEventListener("abort", () => cancellation.resolve(options!.signal!));
      return pending.promise;
    });
    await listen();
    const first = await accept();
    expect(await poll(first)).toEqual({ jobId: first, status: "extracting" });
    const busy = await post();
    expect(busy.status).toBe(409);
    expect(busy.headers.get("retry-after")).toBe("5");
    expect(await busy.json()).toMatchObject({ error: { code: "INGESTION_BUSY" } });
    const abort = () =>
      fetch(origin + "/api/v1/ingestion-jobs/" + first, { method: "DELETE", headers: intent });
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await (await abort()).json()).toMatchObject({ status: "cancelling" });
    }
    expect((await cancellation.promise).aborted).toBe(true);
    pending.resolve(snapshot({ fileName: "ignored.pdf" }));
    expect((await terminal(first)).status).toBe("cancelled");
    expect(await (await abort()).json()).toMatchObject({ status: "cancelled" });
    expect(originals()).toEqual([]);

    const second = await terminal(await accept());
    expect(second.status).toBe("completed");
    if (second.status !== "completed") throw new Error("Ingestion did not complete.");
    const response = await fetch(origin + "/api/v1/sources/" + second.sourceId);
    const body: unknown = await response.json();
    const row = local.repositories.sources.get(second.sourceId)!;
    expect(body).toEqual({
      source: row.document,
      extractionSummary: summarizeExtraction(row.document),
    });
    expect(local.sourceFiles.read(row.originalFileKey!)).toEqual(example);
    expect(originals()).toEqual([row.originalFileKey]);
    expect((await fetch(origin + "/api/v1/sources/" + randomUUID())).status).toBe(404);
    expect((await fetch(origin + "/api/v1/ingestion-jobs/invalid")).status).toBe(400);
  });

  it("rejects malformed uploads and cross-origin mutations, then recovers admission", async () => {
    await listen();
    const extra = uploadForm();
    extra.append("note", "unexpected");
    const duplicate = uploadForm();
    duplicate.append("file", new Blob([example.toString()]), "extra.pdf");
    const wrongCase = new FormData();
    wrongCase.append("FILE", new Blob([example.toString()]), "lesson.pdf");
    for (const [form, status] of [
      [new FormData(), 400],
      [extra, 400],
      [duplicate, 400],
      [wrongCase, 400],
      [uploadForm(Buffer.alloc(0)), 400],
      [uploadForm(Buffer.from("plain text")), 400],
      [uploadForm(example, "test.docx"), 415],
      [uploadForm(example, "test.pdf", "text/plain"), 415],
    ] as const) {
      expect((await post(form)).status).toBe(status);
    }
    const admissionsBefore = admitted.mock.calls.length;
    for (const headers of [
      {},
      { ...intent, Origin: "null" },
      { ...intent, Origin: "http://127.0.0.1:5173" },
    ]) {
      expect((await post(uploadForm(), headers)).status).toBe(403);
    }
    expect(
      (
        await fetch(origin + "/api/v1/ingestion-jobs/" + randomUUID(), {
          method: "DELETE",
          headers: { ...intent, Origin: "http://untrusted.example" },
        })
      ).status,
    ).toBe(403);
    expect(admitted.mock.calls).toHaveLength(admissionsBefore);
    const accepted = await post(uploadForm(), { ...intent, Origin: origin });
    expect(accepted.status).toBe(202);
    expect((await terminal(IngestionJobSchema.parse(await accepted.json()).jobId)).status).toBe(
      "completed",
    );
    expect(extract).toHaveBeenCalledTimes(1);
  });

  function chunkedUpload(chunks: readonly Buffer[], end = true) {
    const response = deferred<number | undefined>();
    const req = request(
      origin + "/api/v1/sources/upload",
      { method: "POST", headers: multipartHeaders },
      (res) => {
        res.resume();
        response.resolve(res.statusCode);
      },
    );
    req.on("error", () => response.resolve(undefined));
    req.flushHeaders();
    for (const chunk of chunks) req.write(chunk);
    if (end) req.end();
    return { req, response: response.promise };
  }

  it("meters chunked uploads at the file and whole-request boundaries and releases interrupted receipt", async () => {
    await listen();
    const { maxInputFileBytes: maxFile } = DEC002_NATIVE_PDF_LIMITS;
    const interrupted = chunkedUpload([opening, example], false);
    await expect.poll(() => admitted.mock.calls.length).toBe(1);
    expect((await post()).status).toBe(409);
    interrupted.req.destroy();
    await interrupted.response;
    await expect
      .poll(() => {
        const ticket = jobs.admit();
        if (ticket.kind === "admitted") ticket.abandon();
        return ticket.kind;
      })
      .toBe("admitted");
    expect(extract).not.toHaveBeenCalled();

    const atFileLimit = Buffer.alloc(maxFile);
    example.copy(atFileLimit);
    expect(await chunkedUpload([opening, atFileLimit, Buffer.of(0), closing]).response).toBe(413);
    expect(
      await chunkedUpload([opening, Buffer.alloc(MAX_MULTIPART_BYTES - opening.length)]).response,
    ).toBe(400);
    expect(
      await chunkedUpload([opening, Buffer.alloc(MAX_MULTIPART_BYTES - opening.length + 1)])
        .response,
    ).toBe(413);
    const large = fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: multipartHeaders,
      body: Buffer.concat([opening, atFileLimit, closing]),
    });
    expect((await large).status).toBe(202);
    await expect.poll(() => extract.mock.calls.length).toBe(1);
    expect(extract.mock.calls[0]![0].content.byteLength).toBe(maxFile);
  });

  it.each([
    ["EXTRACTION_DEADLINE_EXCEEDED", "NATIVE_TIMEOUT"],
    ["INPUT_VALIDATION_FAILED", "INVALID_DOCUMENT"],
    ["WORKER_OPERATIONAL_FAILURE", "EXTRACTION_FAILED"],
  ] as const)("maps %s to a sanitized %s outcome", async (extractionReason, code) => {
    extract.mockRejectedValueOnce(
      new PdfExtractionServiceError("INTERNAL_ERROR", "private detail", { extractionReason }),
    );
    await listen();
    expect(await terminal(await accept())).toMatchObject({ status: "failed", failure: { code } });
    expect(originals()).toEqual([]);
  });

  it("blocks a second upload buffer and dispatch after a failed extraction until ownership is released", async () => {
    extract.mockImplementationOnce(async () => {
      occupied = true;
      throw new PdfExtractionServiceError("INTERNAL_ERROR", "unconfirmed", {
        extractionReason: "WORKER_OPERATIONAL_FAILURE",
      });
    });
    await listen();
    expect(await terminal(await accept())).toMatchObject({
      status: "failed",
      failure: { code: "SUPERVISION_UNAVAILABLE" },
    });
    const rejected = chunkedUpload([], false);
    expect(await rejected.response).toBe(503);
    rejected.req.destroy();
    const unavailable = await post();
    expect(unavailable.headers.get("retry-after")).toBeNull();
    expect(await unavailable.json()).toMatchObject({ error: { code: "HTTP_ERROR" } });
    expect(extract).toHaveBeenCalledTimes(1);
    occupied = false;
    expect((await terminal(await accept())).status).toBe("completed");
  });

  it("distinguishes the total ingestion deadline during upload and extraction and expires terminal jobs", async () => {
    extract.mockImplementationOnce(
      (_input, options) =>
        new Promise((_resolve, reject) => {
          options!.signal!.addEventListener("abort", () => reject(new Error("deadline")));
        }),
    );
    await listen({ deadlineMs: 250, terminalLimit: 1 });
    const slow = chunkedUpload([opening], false);
    expect(await slow.response).toBe(408);
    slow.req.destroy();
    const timedOut = await terminal(await accept());
    expect(timedOut).toMatchObject({ status: "failed", failure: { code: "INGESTION_TIMEOUT" } });
    expect((await terminal(await accept())).status).toBe("completed");
    expect((await fetch(origin + "/api/v1/ingestion-jobs/" + timedOut.jobId)).status).toBe(404);
    expect(originals()).toHaveLength(1);
  });

  it("ages out terminal jobs while their snapshots remain retrievable", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      await listen({ retentionMs: 500 });
      const job = await terminal(await accept());
      if (job.status !== "completed") throw new Error("Ingestion did not complete.");
      const url = origin + "/api/v1/ingestion-jobs/" + job.jobId;
      vi.advanceTimersByTime(499);
      expect((await fetch(url)).status).toBe(200);
      vi.advanceTimersByTime(1);
      expect((await fetch(url)).status).toBe(404);
      expect((await fetch(origin + "/api/v1/sources/" + job.sourceId)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops admission and aborts body receipt and extraction during shutdown", async () => {
    await listen();
    const waiting = chunkedUpload([opening], false);
    await expect.poll(() => admitted.mock.calls.length).toBe(1);
    const shutdown = jobs.shutdown();
    expect(await waiting.response).toBe(503);
    waiting.req.destroy();
    expect(await shutdown).toBe(true);
    expect(jobs.admit()).toEqual({ kind: "unavailable" });
    expect(extract).not.toHaveBeenCalled();

    const abort = deferred<void>();
    extract.mockImplementationOnce(
      (_input, options) =>
        new Promise((_resolve, reject) => {
          options!.signal!.addEventListener("abort", () => {
            abort.resolve();
            reject(new Error("aborted"));
          });
        }),
    );
    const manager = new IngestionJobs({
      extractor: { active: false, extract },
      persist: () => {
        throw new Error("Cancelled extraction cannot persist");
      },
    });
    const reservation = manager.admit();
    if (reservation.kind !== "admitted") throw new Error("Admission failed.");
    const { jobId } = reservation.accept({
      fileName: "shutdown.pdf",
      format: "pdf",
      content: example,
    });
    await expect.poll(() => manager.get(jobId)?.status).toBe("extracting");
    expect(await manager.shutdown()).toBe(true);
    await abort.promise;
    expect(manager.get(jobId)).toEqual({ jobId, status: "cancelled" });
    expect(originals()).toEqual([]);
  });

  it.each([
    "write failure",
    "save before commit",
    "save after commit",
    "referenced by another source",
  ] as const)(
    "reconciles %s without exposing private storage or deleting a referenced original",
    async (fault) => {
      const repository = local.repositories.sources;
      const save = repository.save.bind(repository);
      const document = snapshot({ fileName: "lesson.pdf" });
      const other = snapshot({ fileName: "other.pdf" });
      extract.mockResolvedValueOnce(document);
      if (fault === "write failure") {
        const storageDir = path.join(root, ".data", "sources");
        rmdirSync(storageDir);
        writeFileSync(storageDir, "not a directory");
      } else {
        vi.spyOn(repository, "save").mockImplementationOnce((source, key) => {
          if (fault === "save after commit") save(source, key);
          if (fault === "referenced by another source") save(other, key);
          throw new Error("Ambiguous save outcome");
        });
      }
      await listen();
      const job = await terminal(await accept());
      if (fault === "write failure") {
        rmSync(path.join(root, ".data", "sources"));
        mkdirSync(path.join(root, ".data", "sources"));
      }
      if (fault === "save after commit") {
        expect(job).toEqual({ jobId: job.jobId, status: "completed", sourceId: document.id });
        expect(originals()).toHaveLength(1);
        expect(repository.get(document.id)?.document).toEqual(document);
      } else {
        expect(job).toMatchObject({ status: "failed", failure: { code: "PERSISTENCE_FAILED" } });
        expect(repository.get(document.id)).toBeUndefined();
        expect(originals()).toHaveLength(fault === "referenced by another source" ? 1 : 0);
        if (fault === "referenced by another source") {
          expect(local.sourceFiles.read(repository.get(other.id)!.originalFileKey!)).toEqual(
            example,
          );
        }
      }
    },
  );
});
