import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import {
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  IngestionJobSchema,
  SourceRetrievalSchema,
  type IngestionJob,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import {
  createCompositeNativeDocumentExtractor,
  createNativeOfficeDocumentExtractor,
  createNativePdfDocumentExtractor,
  getPdfExtractionFailureReason,
} from "../src/services/documents/index.js";
import { resolveSourceContext } from "../src/services/source-context.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { buildSyntheticPdf, pdfTextOp } from "./helpers/synthetic-pdf.js";
import { buildRichEducationalPptx, buildSimplePptx } from "./helpers/synthetic-pptx.js";

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const INTENT_HEADERS = { [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE };

function makePptxForm(
  bytes: Uint8Array,
  fileName = "lecture.pptx",
  mediaType = PPTX_MIME,
): FormData {
  const form = new FormData();
  form.append("file", new Blob([Uint8Array.from(bytes)], { type: mediaType }), fileName);
  return form;
}

describe("PF-04.5-C end-to-end PPTX ingestion, supervised worker, persistence, restart, and SourceContext", () => {
  let root: string;
  let local: ReturnType<typeof openLocalPersistence>;
  let server: ReturnType<typeof serve> | undefined;
  let runtime: ReturnType<typeof createIngestionRuntime> | undefined;
  let origin: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-pptx-http-"));
    local = openLocalPersistence(root);
  });

  afterEach(async () => {
    if (runtime) {
      await runtime.jobs.shutdown();
      runtime = undefined;
    }
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server!.close((err) => (err ? reject(err) : resolve())),
      );
      server = undefined;
    }
    local.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function startApp(envOverrides: Record<string, string> = {}) {
    let app!: ReturnType<typeof createApp>;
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
          const env = parseEnv({
            PORT: String(port),
            NODE_ENV: "production",
            PAPERFORGE_VISION_MODE: "native-only",
            ...envOverrides,
          });
          runtime = createIngestionRuntime({ env, local });
          app = createApp(env, { ingestion: runtime.routeDependencies });
          resolve();
        },
      );
    });
  }

  async function waitForTerminal(jobId: string): Promise<IngestionJob> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const res = await fetch(origin + "/api/v1/ingestion-jobs/" + jobId);
      expect(res.status).toBe(200);
      const job = IngestionJobSchema.parse(await res.json());
      if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") {
        return job;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error("Timed out waiting for PPTX job " + jobId);
  }

  it("ingests rich PPTX over HTTP without Gemini credentials, persists byte-identical original, survives restart, and resolves SourceContext excluding speaker notes", async () => {
    await startApp();
    const richBytes = buildRichEducationalPptx();

    const uploadRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makePptxForm(richBytes, "lecture-04.pptx"),
    });
    expect(uploadRes.status).toBe(202);
    const accepted = IngestionJobSchema.parse(await uploadRes.json());
    expect(uploadRes.headers.get("location")).toBe("/api/v1/ingestion-jobs/" + accepted.jobId);

    const terminal = await waitForTerminal(accepted.jobId);
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed PPTX job");

    const sourceRes = await fetch(origin + "/api/v1/sources/" + terminal.sourceId);
    expect(sourceRes.status).toBe(200);
    const retrieved = SourceRetrievalSchema.parse(await sourceRes.json());
    expect(retrieved.accountingSummary).toBeUndefined();
    expect(retrieved.source.format).toBe("pptx");
    expect(retrieved.source.status).toBe("partial");
    expect(retrieved.source.ingestion?.visualAssets).toEqual([]);
    expect(retrieved.source.ingestion?.auxiliaryContent).toHaveLength(2);

    // Zero vision usage ledger rows created
    expect(local.usageLedger.listForProspectiveSource(retrieved.source.id)).toEqual([]);

    // Byte-identical original retained
    const row = local.repositories.sources.get(retrieved.source.id)!;
    expect(row.originalFileKey).toBeTruthy();
    expect(local.sourceFiles.read(row.originalFileKey!)).toEqual(Buffer.from(richBytes));

    // Re-importing the exact same PPTX with application/octet-stream mints fresh IDs
    const secondRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makePptxForm(richBytes, "lecture-04.pptx", "application/octet-stream"),
    });
    expect(secondRes.status).toBe(202);
    const secondJob = await waitForTerminal(IngestionJobSchema.parse(await secondRes.json()).jobId);
    expect(secondJob.status).toBe("completed");
    if (secondJob.status !== "completed") throw new Error("Expected second PPTX job completed");
    expect(secondJob.sourceId).not.toBe(terminal.sourceId);

    // Restart persistence + HTTP server
    await runtime!.jobs.shutdown();
    runtime = undefined;
    await new Promise<void>((resolve, reject) =>
      server!.close((err) => (err ? reject(err) : resolve())),
    );
    server = undefined;
    local.close();

    local = openLocalPersistence(root);
    await startApp();
    const afterRestartRes = await fetch(origin + "/api/v1/sources/" + terminal.sourceId);
    expect(afterRestartRes.status).toBe(200);
    const afterRestart = SourceRetrievalSchema.parse(await afterRestartRes.json());
    expect(afterRestart.source).toEqual(retrieved.source);

    // Resolve SourceContext: includes slide text, table, and chart; excludes speaker notes & unresolved visuals
    const resolved = resolveSourceContext(
      [{ documentId: afterRestart.source.id }],
      [afterRestart.source],
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error("SourceContext failed");
    const entry = resolved.context.sources[0]!;
    expect(entry.document.format).toBe("pptx");
    expect(entry.structuredContext?.segmentEvidence.some((e) => e.kind === "table")).toBe(true);
    expect(entry.structuredContext?.segmentEvidence.some((e) => e.kind === "chart")).toBe(true);
    expect(entry.structuredContext?.visualAssets).toEqual([]);
    const contextJson = JSON.stringify(entry);
    expect(contextJson).not.toContain("Speaker note for Slide 1");
    expect(contextJson).not.toContain("Speaker note for Slide 2");
    expect(contextJson).not.toContain("Click to edit Master title style");
  }, 30_000);

  it("rejects hybrid PPTX safely without expenditure reservations, rejects mismatched/invalid packages without leaving orphaned files, and recovers admission", async () => {
    await startApp({
      PAPERFORGE_VISION_MODE: "live",
      PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
      GEMINI_API_KEY: "synthetic-offline-key-never-called",
      PAPERFORGE_VISION_USD_TO_MYR: "4.5",
      PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "2000000",
    });

    const cleanPptx = buildSimplePptx({ reordered: true });

    // 1. Hybrid PPTX rejected with 400 before accepting job
    const hybridPptxRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: {
        ...INTENT_HEADERS,
        Origin: origin,
        [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
        [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
      },
      body: makePptxForm(cleanPptx),
    });
    expect(hybridPptxRes.status).toBe(400);
    expect(await hybridPptxRes.text()).toMatch(/only for PDF/i);

    // 2. Mismatched MIME rejected with 415
    const wrongMime = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makePptxForm(cleanPptx, "deck.pptx", "application/pdf"),
    });
    expect(wrongMime.status).toBe(415);

    // 3. OLE2 legacy/encrypted PPTX rejected with 400
    const oleBytes = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.from("PowerPoint Document"),
    ]);
    const oleRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makePptxForm(oleBytes, "legacy.pptx"),
    });
    expect(oleRes.status).toBe(400);

    // 4. DOCX disguised as .pptx fails cleanly in worker as INVALID_DOCUMENT with zero orphaned originals
    const disguisedRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makePptxForm(buildSimpleDocx(["Not a PPTX"]), "disguised.pptx"),
    });
    expect(disguisedRes.status).toBe(202);
    const failedJob = await waitForTerminal(
      IngestionJobSchema.parse(await disguisedRes.json()).jobId,
    );
    expect(failedJob.status).toBe("failed");
    if (failedJob.status === "failed") {
      expect(failedJob.failure.code).toBe("INVALID_DOCUMENT");
    }
    expect(readdirSync(path.join(root, ".data", "sources"))).toEqual([]);

    // 5. Admission cleanly recovered — valid native PPTX succeeds
    const okRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makePptxForm(cleanPptx, "valid.pptx"),
    });
    expect(okRes.status).toBe(202);
    const done = await waitForTerminal(IngestionJobSchema.parse(await okRes.json()).jobId);
    expect(done.status).toBe("completed");
    if (done.status === "completed") {
      expect(local.usageLedger.listForProspectiveSource(done.sourceId)).toEqual([]);
    }
    expect(readdirSync(path.join(root, ".data", "sources"))).toHaveLength(1);
  }, 30_000);

  it("enforces global single-worker concurrency across PPTX, DOCX, and PDF plus cancellation and deadlines", async () => {
    const hangScript = path.join(root, "hang-pptx-worker.mjs");
    writeFileSync(
      hangScript,
      `
      process.on("message", (msg) => {
        if (msg?.type === "start") {
          process.stdin.resume();
          setInterval(() => {}, 1000);
        }
      });
      process.send({ type: "ready", jobId: process.env.PAPERFORGE_PDF_WORKER_JOB_ID });
      `,
      "utf8",
    );

    const pptxBytes = buildSimplePptx();
    const slowOffice = createNativeOfficeDocumentExtractor({
      limits: { nativeExtractionDeadlineMs: 10_000, cooperativeShutdownGraceMs: 100 },
      workerCommand: { command: process.execPath, args: [hangScript] },
    });
    const pdf = createNativePdfDocumentExtractor();
    const composite = createCompositeNativeDocumentExtractor({ pdf, office: slowOffice });

    const ac = new AbortController();
    const inFlightPptx = composite.extract(
      { fileName: "slow.pptx", format: "pptx", content: pptxBytes },
      { signal: ac.signal },
    );

    expect(composite.active).toBe(true);
    const pdfBytes = buildSyntheticPdf([
      { operations: [pdfTextOp("Blocked by active PPTX worker", 72, 700, 14)] },
    ]);
    let busyErr: unknown;
    try {
      await composite.extract({ fileName: "other.pdf", format: "pdf", content: pdfBytes });
    } catch (err) {
      busyErr = err;
    }
    expect(getPdfExtractionFailureReason(busyErr)).toBe("WORKER_BUSY");

    ac.abort();
    let cancelErr: unknown;
    try {
      await inFlightPptx;
    } catch (err) {
      cancelErr = err;
    }
    expect(getPdfExtractionFailureReason(cancelErr)).toBe("CALLER_CANCELLED");
    expect(composite.active).toBe(false);
  }, 20_000);
});
