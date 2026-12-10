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
import { buildRichEducationalDocx, buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { buildSyntheticPdf, pdfTextOp } from "./helpers/synthetic-pdf.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const INTENT_HEADERS = { [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE };

function makeDocxForm(
  bytes: Uint8Array,
  fileName = "lesson.docx",
  mediaType = DOCX_MIME,
): FormData {
  const form = new FormData();
  form.append("file", new Blob([Uint8Array.from(bytes)], { type: mediaType }), fileName);
  return form;
}

describe("PF-04.5-B end-to-end DOCX ingestion, supervised worker, persistence, restart, and SourceContext", () => {
  let root: string;
  let local: ReturnType<typeof openLocalPersistence>;
  let server: ReturnType<typeof serve> | undefined;
  let runtime: ReturnType<typeof createIngestionRuntime> | undefined;
  let origin: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-docx-http-"));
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
    throw new Error("Timed out waiting for DOCX job " + jobId);
  }

  it("ingests rich DOCX over HTTP without Gemini credentials, persists byte-identical original, survives restart, and resolves SourceContext without auxiliary leakage", async () => {
    await startApp();
    const richBytes = buildRichEducationalDocx();

    const uploadRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makeDocxForm(richBytes, "mechanics-unit.docx"),
    });
    expect(uploadRes.status).toBe(202);
    const accepted = IngestionJobSchema.parse(await uploadRes.json());
    expect(uploadRes.headers.get("location")).toBe("/api/v1/ingestion-jobs/" + accepted.jobId);

    const terminal = await waitForTerminal(accepted.jobId);
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed DOCX job");

    const sourceRes = await fetch(origin + "/api/v1/sources/" + terminal.sourceId);
    expect(sourceRes.status).toBe(200);
    const retrieved = SourceRetrievalSchema.parse(await sourceRes.json());
    expect(retrieved.accountingSummary).toBeUndefined();
    expect(retrieved.source.format).toBe("docx");
    expect(retrieved.source.status).toBe("partial");
    expect(retrieved.source.ingestion?.visualAssets).toEqual([]);
    expect(retrieved.source.ingestion?.auxiliaryContent.length).toBeGreaterThanOrEqual(5);

    // Zero vision usage ledger rows created
    expect(local.usageLedger.listForProspectiveSource(retrieved.source.id)).toEqual([]);

    // Original bytes persisted identically
    const persistedRow = local.repositories.sources.get(retrieved.source.id)!;
    expect(persistedRow.originalFileKey).toBeTruthy();
    expect(local.sourceFiles.read(persistedRow.originalFileKey!)).toEqual(Buffer.from(richBytes));

    // Re-importing the exact same DOCX mints fresh source & segment UUIDs and a new original file key
    const secondRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makeDocxForm(richBytes, "mechanics-unit.docx", "application/octet-stream"),
    });
    expect(secondRes.status).toBe(202);
    const secondJob = await waitForTerminal(IngestionJobSchema.parse(await secondRes.json()).jobId);
    expect(secondJob.status).toBe("completed");
    if (secondJob.status !== "completed") throw new Error("Expected second DOCX job completed");
    expect(secondJob.sourceId).not.toBe(terminal.sourceId);

    // Simulate full application restart by closing and reopening local SQLite persistence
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

    // Resolve selected SourceContext: includes body text, table, and equation; excludes auxiliary & unresolved visuals
    const resolved = resolveSourceContext(
      [{ documentId: afterRestart.source.id }],
      [afterRestart.source],
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error("SourceContext failed");
    const entry = resolved.context.sources[0]!;
    expect(entry.document.format).toBe("docx");
    expect(entry.structuredContext?.segmentEvidence.some((e) => e.kind === "table")).toBe(true);
    expect(entry.structuredContext?.segmentEvidence.some((e) => e.kind === "equation")).toBe(true);
    expect(entry.structuredContext?.visualAssets).toEqual([]);
    const contextJson = JSON.stringify(entry);
    expect(contextJson).not.toContain("PHY-201 Synthetic Header");
    expect(contextJson).not.toContain("Callout inside floating text box");
  }, 30_000);

  it("rejects hybrid mode for DOCX without reserving expenditure or sticking admission, and rejects XLSX / OLE2 / mismatched MIME", async () => {
    await startApp({
      PAPERFORGE_VISION_MODE: "live",
      PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
      GEMINI_API_KEY: "synthetic-offline-key-never-called",
      PAPERFORGE_VISION_USD_TO_MYR: "4.5",
      PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "2000000",
    });

    const docxBytes = buildSimpleDocx(["Native-only DOCX check"]);

    // 1. Hybrid mode on DOCX rejected with 400 before accepting job
    const hybridDocxRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: {
        ...INTENT_HEADERS,
        Origin: origin,
        [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
        [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
      },
      body: makeDocxForm(docxBytes),
    });
    expect(hybridDocxRes.status).toBe(400);
    expect(await hybridDocxRes.text()).toMatch(/only for PDF/i);

    // 2. Unsupported file format rejected with 415
    const xlsxRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makeDocxForm(
        docxBytes,
        "sheet.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ),
    });
    expect(xlsxRes.status).toBe(415);

    // 3. OLE2 legacy / encrypted file rejected with 400
    const oleBytes = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.from("EncryptedPackage"),
    ]);
    const oleRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makeDocxForm(oleBytes, "locked.docx"),
    });
    expect(oleRes.status).toBe(400);
    expect(await oleRes.text()).toMatch(/Encrypted/i);

    // 4. Admission cleanly recovered — native DOCX upload succeeds right after rejections
    const okRes = await fetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: { ...INTENT_HEADERS, Origin: origin },
      body: makeDocxForm(docxBytes, "ok.docx"),
    });
    expect(okRes.status).toBe(202);
    const done = await waitForTerminal(IngestionJobSchema.parse(await okRes.json()).jobId);
    expect(done.status).toBe("completed");
    if (done.status === "completed") {
      expect(local.usageLedger.listForProspectiveSource(done.sourceId)).toEqual([]);
    }
    expect(readdirSync(path.join(root, ".data", "sources"))).toHaveLength(1);
  }, 30_000);

  it("enforces global single-worker concurrency across PDF and DOCX, worker deadlines, cancellation, and credential stripping", async () => {
    const hangScript = path.join(root, "hang-office-worker.mjs");
    writeFileSync(
      hangScript,
      `
      if (process.env.GEMINI_API_KEY || process.env.PAPERFORGE_GEMINI_LIVE_ENABLED) {
        process.stderr.write("CREDENTIAL_LEAK");
        process.exit(99);
      }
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

    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "synthetic-do-not-propagate";
    try {
      // 1. Deadline enforcement + credential stripping in child Office worker
      const deadlineExtractor = createNativeOfficeDocumentExtractor({
        limits: { nativeExtractionDeadlineMs: 400, cooperativeShutdownGraceMs: 100 },
        workerCommand: { command: process.execPath, args: [hangScript] },
      });
      const docxBytes = buildSimpleDocx(["Deadline test"]);

      let caughtDeadline: unknown;
      try {
        await deadlineExtractor.extract({
          fileName: "slow.docx",
          format: "docx",
          content: docxBytes,
        });
      } catch (err) {
        caughtDeadline = err;
      }
      expect(getPdfExtractionFailureReason(caughtDeadline)).toBe("EXTRACTION_DEADLINE_EXCEEDED");
      expect(deadlineExtractor.active).toBe(false);

      // 2. Global PDF + DOCX concurrency lock + cooperative cancellation
      const slowOffice = createNativeOfficeDocumentExtractor({
        limits: { nativeExtractionDeadlineMs: 10_000, cooperativeShutdownGraceMs: 100 },
        workerCommand: { command: process.execPath, args: [hangScript] },
      });
      const pdf = createNativePdfDocumentExtractor();
      const composite = createCompositeNativeDocumentExtractor({ pdf, office: slowOffice });

      const ac = new AbortController();
      const inFlightDocx = composite.extract(
        { fileName: "busy.docx", format: "docx", content: docxBytes },
        { signal: ac.signal },
      );

      expect(composite.active).toBe(true);
      const pdfBytes = buildSyntheticPdf([
        { operations: [pdfTextOp("Blocked by active DOCX worker", 72, 700, 14)] },
      ]);
      let busyErr: unknown;
      try {
        await composite.extract({ fileName: "concurrent.pdf", format: "pdf", content: pdfBytes });
      } catch (err) {
        busyErr = err;
      }
      expect(getPdfExtractionFailureReason(busyErr)).toBe("WORKER_BUSY");

      ac.abort();
      let cancelErr: unknown;
      try {
        await inFlightDocx;
      } catch (err) {
        cancelErr = err;
      }
      expect(getPdfExtractionFailureReason(cancelErr)).toBe("CALLER_CANCELLED");
      expect(composite.active).toBe(false);
    } finally {
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  }, 20_000);
});
