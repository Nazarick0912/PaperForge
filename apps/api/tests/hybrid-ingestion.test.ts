import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { SourceDocumentSchema, type IngestionJob, type SourceDocument } from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  openLocalPersistence,
  verifyVisualAssetBytesAgainstDescriptor,
} from "../src/infrastructure/database/index.js";
import {
  DEC002_NATIVE_PDF_LIMITS,
  GEMINI_4_HYDROGEN_MODEL_ID,
  GeminiVisualExtractionService,
  VISION_EXPENDITURE_LIMITS,
  VisionExpenditureGuard,
  createNativePdfDocumentExtractor,
  resolveSourceContext,
  type VisualExtractionPayloadV2,
} from "../src/services/index.js";
import { IngestionJobs } from "../src/services/documents/ingestion-jobs.js";
import {
  buildSyntheticPdf,
  makePatternedRgbImage,
  pdfImageOp,
  pdfTextOp,
} from "./helpers/synthetic-pdf.js";

const SYNTHETIC_API_KEY = "paperforge-offline-hybrid-test-key";

const STANDARD_USAGE = {
  promptTokenCount: 1500,
  cachedContentTokenCount: 0,
  candidatesTokenCount: 280,
  thoughtsTokenCount: 120,
  totalTokenCount: 1900,
  promptTokensDetails: [
    { modality: "TEXT", tokenCount: 400 },
    { modality: "IMAGE", tokenCount: 1100 },
  ],
  candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 280 }],
};

interface CapturedGeminiRequest {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly rawBody: string;
  readonly bodyJson: Record<string, unknown>;
}

type LoopbackHandler = (
  req: CapturedGeminiRequest,
  res: http.ServerResponse,
  rawReq: http.IncomingMessage,
) => void;

function makeTableObservation(regionId: string): VisualExtractionPayloadV2 {
  return {
    regionId,
    contentClassification: "table",
    newlyRecoveredText: ["Table 1. Synthetic Lab Readings"],
    mathematicalExpressions: [],
    tables: [
      {
        caption: "Table 1. Synthetic Lab Readings",
        headers: ["Trial", "Value", "Zero", "Flag"],
        rows: [
          [
            { displayText: "T1", status: "present" },
            { displayText: "20.0", status: "present" },
            { displayText: "0", status: "present" },
            { displayText: "NA", status: "present" },
          ],
          [
            { displayText: "T2", status: "present" },
            { displayText: "-12.5", status: "present" },
            { displayText: "", status: "blank" },
            { displayText: "OK", status: "present" },
          ],
        ],
      },
    ],
    observableComponents: [],
    observableRelationships: [],
    optionalInterpretation: "Values appear to decrease between Trial 1 and Trial 2.",
    unreadableOrUncertain: [],
    extractionLimitations: [],
    chartObservations: [],
  };
}

function extractRegionIdFromPrompt(bodyJson: Record<string, unknown>): string {
  const contents = bodyJson.contents as Array<{ parts?: Array<{ text?: string }> }> | undefined;
  const text = contents?.[0]?.parts?.find((p) => typeof p.text === "string")?.text ?? "";
  const match = /- regionId:\s*([^\r\n]+)/.exec(text);
  return match?.[1]?.trim() ?? "unknown-region";
}

function respondValidGemini(
  res: http.ServerResponse,
  payload: VisualExtractionPayloadV2,
  usageMetadata: Record<string, unknown> = STANDARD_USAGE,
): void {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      candidates: [
        {
          content: {
            role: "model",
            parts: [{ text: JSON.stringify(payload) }],
          },
          finishReason: "STOP",
        },
      ],
      modelVersion: "gemini-4-hydrogen-2026-11",
      usageMetadata,
    }),
  );
}

describe("PF-04.4-B3.2 hybrid PDF ingestion orchestration and persistence (synthetic offline)", () => {
  let root: string;
  let stagingRootDir: string;
  let local: ReturnType<typeof openLocalPersistence>;
  let loopbackServer: http.Server;
  let loopbackBaseUrl: string;
  let capturedRequests: CapturedGeminiRequest[];
  let loopbackHandler: LoopbackHandler;

  const diagram1 = makePatternedRgbImage("Im1", 160, 100, "diagram-mixed");
  const diagram2 = makePatternedRgbImage("Im2", 160, 100, "diagram-mixed");
  const scanImg = makePatternedRgbImage("Im1", 300, 390, "diagram-mixed");

  const pureTextPdf = buildSyntheticPdf([
    { operations: [pdfTextOp("Pure native text page one without visuals.", 72, 700, 16)] },
  ]);

  const mixedSingleVisualPdf = buildSyntheticPdf([
    {
      operations: [
        pdfTextOp("Experiment overview text preserved verbatim from native PDF.", 72, 702, 16),
        pdfImageOp("Im1", 100, 350, 350, 230),
      ],
      images: [diagram1],
    },
  ]);

  const twoPageTwoVisualPdf = buildSyntheticPdf([
    {
      operations: [
        pdfTextOp("Page one native text introducing table one.", 72, 702, 16),
        pdfImageOp("Im1", 100, 350, 350, 230),
      ],
      images: [diagram1],
    },
    {
      operations: [
        pdfTextOp("Page two native text introducing diagram two.", 72, 702, 16),
        pdfImageOp("Im2", 100, 350, 350, 230),
      ],
      images: [diagram2],
    },
  ]);

  const threePageThreeVisualPdf = buildSyntheticPdf([
    {
      operations: [
        pdfTextOp("Page one native text.", 72, 702, 16),
        pdfImageOp("Im1", 100, 350, 350, 230),
      ],
      images: [diagram1],
    },
    {
      operations: [
        pdfTextOp("Page two native text.", 72, 702, 16),
        pdfImageOp("Im2", 100, 350, 350, 230),
      ],
      images: [diagram2],
    },
    {
      operations: [
        pdfTextOp("Page three native text.", 72, 702, 16),
        pdfImageOp("Im1", 100, 350, 350, 230),
      ],
      images: [diagram1],
    },
  ]);

  const fullPageScanPdf = buildSyntheticPdf([
    { operations: [pdfImageOp("Im1", 0, 0, 612, 792)], images: [scanImg] },
  ]);

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-hybrid-b3-"));
    local = openLocalPersistence(root);
    stagingRootDir = local.resolveVisualStagingRoot();
    mkdirSync(stagingRootDir, { recursive: true });
    capturedRequests = [];
    loopbackHandler = (req, res) => {
      const regionId = extractRegionIdFromPrompt(req.bodyJson);
      respondValidGemini(res, makeTableObservation(regionId));
    };

    loopbackServer = http.createServer((rawReq, res) => {
      const chunks: Buffer[] = [];
      rawReq.on("data", (chunk: Buffer) => chunks.push(chunk));
      rawReq.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const bodyJson =
          rawBody.trim().length > 0 ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        const captured: CapturedGeminiRequest = {
          method: rawReq.method,
          url: rawReq.url,
          rawBody,
          bodyJson,
        };
        capturedRequests.push(captured);
        loopbackHandler(captured, res, rawReq);
      });
    });

    await new Promise<void>((resolve) => {
      loopbackServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = loopbackServer.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind loopback test server.");
    }
    loopbackBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      loopbackServer.close((err) => (err ? reject(err) : resolve()));
    });
    local.close();
    rmSync(root, { recursive: true, force: true });
  });

  function createHarness(
    overrides: {
      readonly perDocumentCapMicroMyr?: number;
      readonly monthlyCapMicroMyr?: number;
      readonly maxAttemptsPerDocument?: number;
      readonly deadlineMs?: number;
      readonly maxRequestDeadlineMs?: number;
      readonly liveEnabled?: boolean;
      readonly persistWithVisualAssets?: typeof local.persistPdfImportWithVisualAssets;
    } = {},
  ) {
    const extractor = createNativePdfDocumentExtractor();
    const guard = new VisionExpenditureGuard({
      ledger: local.usageLedger,
      availableMonthlyBudgetMicroMyr:
        overrides.monthlyCapMicroMyr ?? VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr,
      ...(overrides.perDocumentCapMicroMyr !== undefined
        ? { perDocumentCapMicroMyr: overrides.perDocumentCapMicroMyr }
        : {}),
      ...(overrides.maxAttemptsPerDocument !== undefined
        ? { maxAttemptsPerDocument: overrides.maxAttemptsPerDocument }
        : {}),
    });
    const liveEnabled = overrides.liveEnabled ?? true;
    const visionService = new GeminiVisualExtractionService({
      liveEnabled,
      apiKey: SYNTHETIC_API_KEY,
      modelId: GEMINI_4_HYDROGEN_MODEL_ID,
      usdToMyrRate: 4.5,
      expenditureGuard: guard,
      testEndpointBaseUrl: loopbackBaseUrl,
      ...(overrides.maxRequestDeadlineMs !== undefined
        ? { maxRequestDeadlineMs: overrides.maxRequestDeadlineMs }
        : {}),
    });

    const jobs = new IngestionJobs({
      extractor,
      persist: local.persistPdfImport,
      ...(overrides.deadlineMs !== undefined ? { deadlineMs: overrides.deadlineMs } : {}),
      hybrid: {
        extractor,
        stagingRootDir,
        visionService,
        usageLedger: local.usageLedger,
        persistWithVisualAssets:
          overrides.persistWithVisualAssets ?? local.persistPdfImportWithVisualAssets,
        isAvailable: () => {
          if (!liveEnabled) {
            return { available: false, reason: "Live hybrid extraction is disabled." };
          }
          if (guard.isFaulted()) {
            return {
              available: false,
              reason:
                "Hybrid visual extraction is halted due to an unresolved expenditure accounting fault.",
            };
          }
          return { available: true };
        },
      },
    });

    return { jobs, guard, visionService, extractor };
  }

  async function waitForTerminalJob(
    jobs: IngestionJobs,
    jobId: string,
    observedStatuses?: Set<string>,
  ): Promise<IngestionJob> {
    const deadline = performance.now() + 15_000;
    while (performance.now() < deadline) {
      const current = jobs.get(jobId);
      if (current) {
        observedStatuses?.add(current.status);
        if (
          current.status === "completed" ||
          current.status === "failed" ||
          current.status === "cancelled"
        ) {
          return current;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error(`Timed out waiting for terminal job state for ${jobId}.`);
  }

  it("preserves exact native-only parity without invoking live vision provider or persisting visual assets", async () => {
    const { jobs } = createHarness();
    const ticket = jobs.admit();
    expect(ticket.kind).toBe("admitted");
    if (ticket.kind !== "admitted") throw new Error("Expected admission");

    const accepted = ticket.accept({
      fileName: "native-mixed.pdf",
      format: "pdf",
      content: mixedSingleVisualPdf,
    });
    expect(accepted).toEqual({ jobId: accepted.jobId, status: "queued" });

    const terminal = await waitForTerminalJob(jobs, accepted.jobId);
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed");
    expect(terminal).toEqual({
      jobId: accepted.jobId,
      status: "completed",
      sourceId: terminal.sourceId,
    });
    expect(capturedRequests).toHaveLength(0);

    const saved = local.repositories.sources.get(terminal.sourceId)!;
    expect(saved.document.status).toBe("partial");
    expect(saved.document.ingestion?.visualAssets).toHaveLength(0);
    expect(local.repositories.sources.getVisualAssets(terminal.sourceId)).toHaveLength(0);
    expect(local.usageLedger.listForProspectiveSource(terminal.sourceId)).toHaveLength(0);
  }, 15_000);

  it("orchestrates mixed native+visual PDF, preserves native text, persists private assets, associates expenditure, survives restart, creates fresh reimport IDs, and resolves SourceContext", async () => {
    const { jobs } = createHarness();
    const observedStatuses = new Set<string>();
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: {
        authorized: true,
        purpose: "synthetic-offline-hybrid-test",
      },
    });
    expect(ticket.kind).toBe("admitted");
    if (ticket.kind !== "admitted") throw new Error("Expected admission");

    const accepted = ticket.accept({
      fileName: "secret-lecture-name.pdf",
      format: "pdf",
      content: mixedSingleVisualPdf,
    });
    expect(accepted).toEqual({ jobId: accepted.jobId, status: "queued", mode: "hybrid" });

    const terminal = await waitForTerminalJob(jobs, accepted.jobId, observedStatuses);
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed");
    expect(terminal.mode).toBe("hybrid");
    expect(terminal.visualProgress).toEqual({ completed: 1, total: 1 });
    expect(terminal.accountingSummary?.state).toBe("measured");
    expect(terminal.accountingSummary?.measuredMicroMyr).toBeGreaterThan(0);
    expect(terminal.accountingSummary?.committedMicroMyr).toBe(
      terminal.accountingSummary?.measuredMicroMyr,
    );

    // Exactly one loopback SDK request without leaking filename, path, or credentials in prompt body.
    expect(capturedRequests).toHaveLength(1);
    const reqBody = capturedRequests[0]!.rawBody;
    expect(reqBody).not.toContain("secret-lecture-name.pdf");
    expect(reqBody).not.toContain(root);
    expect(reqBody).not.toContain(SYNTHETIC_API_KEY);

    // Staging root is cleanly emptied after persistence.
    expect(existsSync(stagingRootDir)).toBe(true);
    expect(readdirSync(stagingRootDir)).toEqual([]);

    // Verify finalized immutable SourceDocument & atomic accounting association.
    const saved = local.repositories.sources.get(terminal.sourceId)!;
    expect(saved.document.status).toBe("ready");
    expect(saved.document.segments).toHaveLength(2);
    expect(saved.document.segments[0]?.text).toContain(
      "Experiment overview text preserved verbatim from native PDF.",
    );
    expect(saved.document.ingestion?.segmentEvidence[0]?.origin).toBe("native");
    const aiEv = saved.document.ingestion!.segmentEvidence[1]!;
    expect(aiEv.origin).toBe("ai");
    expect(aiEv.kind).toBe("table");
    expect(aiEv.visualAssetIds).toHaveLength(1);
    expect(saved.document.ingestion?.unresolvedVisuals).toHaveLength(0);

    const ledgerRows = local.usageLedger.listForProspectiveSource(terminal.sourceId);
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0]?.finalizedSourceId).toBe(terminal.sourceId);
    expect(ledgerRows[0]?.jobId).toBe(accepted.jobId);

    // Verify private PNG asset persistence and byte-integrity check.
    const assetDescriptor = saved.document.ingestion!.visualAssets[0]!;
    const assetMapping = local.repositories.sources.getVisualAsset(
      terminal.sourceId,
      assetDescriptor.id,
    )!;
    const readVisual = local.readExactSourceVisual(
      assetMapping.storageKey,
      assetDescriptor.byteLength,
      DEC002_NATIVE_PDF_LIMITS.maxVisualAssetBytes,
    );
    expect(readVisual.ok).toBe(true);
    if (!readVisual.ok) throw new Error("Expected readable visual asset");
    verifyVisualAssetBytesAgainstDescriptor(readVisual.bytes, assetDescriptor);

    // SourceContext resolves cleanly and strips optionalInterpretation.
    const ctx = resolveSourceContext([{ documentId: saved.document.id }], [saved.document]);
    expect(ctx.ok).toBe(true);
    if (!ctx.ok) throw new Error("Expected SourceContext ok");
    expect(ctx.context.sources[0]?.structuredContext?.segmentEvidence).toHaveLength(2);
    expect("interpretation" in ctx.context.sources[0]!.structuredContext!.segmentEvidence[1]!).toBe(
      false,
    );

    // Reimport creates brand-new disjoint document, segment, asset, and accounting identities.
    const ticket2 = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "reimport-test" },
    });
    if (ticket2.kind !== "admitted") throw new Error("Expected admission 2");
    const terminal2 = await waitForTerminalJob(
      jobs,
      ticket2.accept({
        fileName: "secret-lecture-name.pdf",
        format: "pdf",
        content: mixedSingleVisualPdf,
      }).jobId,
    );
    expect(terminal2.status).toBe("completed");
    if (terminal2.status !== "completed") throw new Error("Expected reimport completed");
    expect(terminal2.sourceId).not.toBe(terminal.sourceId);
    const saved2 = local.repositories.sources.get(terminal2.sourceId)!;
    expect(saved2.document.segments[0]?.id).not.toBe(saved.document.segments[0]?.id);
    expect(saved2.document.ingestion?.visualAssets[0]?.id).not.toBe(assetDescriptor.id);
    expect(saved2.originalFileKey).not.toBe(saved.originalFileKey);

    // Simulated application restart: reopen fresh SQLite connection and retrieve exact immutable snapshot & assets.
    local.close();
    local = openLocalPersistence(root);
    const reloaded = local.repositories.sources.get(terminal.sourceId)!;
    expect(SourceDocumentSchema.parse(reloaded.document)).toEqual(saved.document);
    const reloadedMapping = local.repositories.sources.getVisualAsset(
      terminal.sourceId,
      assetDescriptor.id,
    )!;
    const reloadedPng = local.readExactSourceVisual(
      reloadedMapping.storageKey,
      assetDescriptor.byteLength,
      DEC002_NATIVE_PDF_LIMITS.maxVisualAssetBytes,
    );
    expect(reloadedPng.ok).toBe(true);
    const reloadedLedger = local.usageLedger.listForProspectiveSource(terminal.sourceId);
    expect(reloadedLedger).toHaveLength(1);
    expect(reloadedLedger[0]?.finalizedSourceId).toBe(terminal.sourceId);
  }, 20_000);

  it("recovers full-page scans cleanly from unusable native state to ready canonical AI evidence", async () => {
    loopbackHandler = (req, res) => {
      const regionId = extractRegionIdFromPrompt(req.bodyJson);
      respondValidGemini(res, {
        regionId,
        contentClassification: "document-scan",
        newlyRecoveredText: ["Scanned Question 1: Explain the conservation of momentum."],
        mathematicalExpressions: [],
        tables: [],
        observableComponents: [],
        observableRelationships: [],
        optionalInterpretation: null,
        unreadableOrUncertain: [],
        extractionLimitations: [],
        chartObservations: [],
      });
    };

    const { jobs } = createHarness();
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "full-page-scan-test" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const terminal = await waitForTerminalJob(
      jobs,
      ticket.accept({ fileName: "scan.pdf", format: "pdf", content: fullPageScanPdf }).jobId,
    );
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed");
    expect(capturedRequests).toHaveLength(1);

    const saved = local.repositories.sources.get(terminal.sourceId)!;
    expect(saved.document.status).toBe("ready");
    expect(saved.document.segments).toHaveLength(1);
    expect(saved.document.ingestion?.segmentEvidence[0]?.origin).toBe("ai");
    expect(saved.document.ingestion?.visualAssets[0]?.kind).toBe("rendered-page");
    expect(resolveSourceContext([{ documentId: saved.document.id }], [saved.document]).ok).toBe(
      true,
    );
  }, 15_000);

  it("skips vision dispatch for pure-text PDFs submitted in hybrid mode", async () => {
    const { jobs } = createHarness();
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "pure-text-hybrid-test" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const terminal = await waitForTerminalJob(
      jobs,
      ticket.accept({ fileName: "pure.pdf", format: "pdf", content: pureTextPdf }).jobId,
    );
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed");
    expect(capturedRequests).toHaveLength(0);
    expect(terminal.accountingSummary?.state).toBe("no-vision-requests");
    expect(terminal.accountingSummary?.committedMicroMyr).toBe(0);
    expect(local.repositories.sources.get(terminal.sourceId)?.document.status).toBe("ready");
  }, 15_000);

  it("recovers partial evidence when one visual target succeeds and a second target returns invalid output", async () => {
    let callIndex = 0;
    loopbackHandler = (req, res) => {
      callIndex += 1;
      const regionId = extractRegionIdFromPrompt(req.bodyJson);
      if (callIndex === 1) {
        respondValidGemini(res, makeTableObservation(regionId));
        return;
      }
      // Second target returns malformed JSON with valid usage metadata.
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "{malformed-json" }] },
              finishReason: "STOP",
            },
          ],
          modelVersion: "gemini-4-hydrogen-2026-11",
          usageMetadata: STANDARD_USAGE,
        }),
      );
    };

    const { jobs } = createHarness();
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "partial-invalid-test" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const terminal = await waitForTerminalJob(
      jobs,
      ticket.accept({ fileName: "two-visuals.pdf", format: "pdf", content: twoPageTwoVisualPdf })
        .jobId,
    );
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed");
    expect(capturedRequests).toHaveLength(2);

    const saved = local.repositories.sources.get(terminal.sourceId)!;
    expect(saved.document.status).toBe("partial");
    // Both native segments + 1 recovered AI table segment.
    expect(saved.document.segments).toHaveLength(3);
    expect(saved.document.ingestion?.unresolvedVisuals).toHaveLength(1);
    expect(saved.document.ingestion?.unresolvedVisuals[0]?.reasonCode).toBe(
      "INVALID_EXTRACTION_RESULT",
    );
    expect(terminal.accountingSummary?.measuredCount).toBe(2);
    expect(terminal.accountingSummary?.state).toBe("measured");
  }, 20_000);

  it("stops further vision calls partway when per-document expenditure cap is reached and preserves native + partial AI content", async () => {
    // Target 1 consumes ~160k micro-MYR measured; with a 200k per-document cap, target 2's
    // conservative reservation (~100k+ micro-MYR) triggers DOCUMENT_BUDGET_EXCEEDED before dispatch.
    loopbackHandler = (req, res) => {
      const regionId = extractRegionIdFromPrompt(req.bodyJson);
      respondValidGemini(res, makeTableObservation(regionId), {
        promptTokenCount: 1500,
        cachedContentTokenCount: 0,
        candidatesTokenCount: 1500,
        thoughtsTokenCount: 800,
        totalTokenCount: 3800,
        promptTokensDetails: [
          { modality: "TEXT", tokenCount: 400 },
          { modality: "IMAGE", tokenCount: 1100 },
        ],
        candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 1500 }],
      });
    };
    const { jobs } = createHarness({ perDocumentCapMicroMyr: 200_000 });
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "budget-exhaustion-test" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const terminal = await waitForTerminalJob(
      jobs,
      ticket.accept({
        fileName: "three-visuals.pdf",
        format: "pdf",
        content: threePageThreeVisualPdf,
      }).jobId,
    );
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed");
    // Target 1 dispatched, target 2 refused before dispatch, target 3 skipped without even attempting!
    expect(capturedRequests).toHaveLength(1);
    expect(terminal.accountingSummary?.stoppedByLimit).toBe(true);
    expect(terminal.accountingSummary?.limitNotice).toContain("per-document");

    const saved = local.repositories.sources.get(terminal.sourceId)!;
    expect(saved.document.status).toBe("partial");
    expect(saved.document.segments).toHaveLength(4); // 3 native + 1 AI table
    expect(saved.document.ingestion?.unresolvedVisuals).toHaveLength(2);
    expect(
      saved.document.ingestion?.unresolvedVisuals.every(
        (u) => u.reasonCode === "PROCESSING_LIMIT_EXCEEDED",
      ),
    ).toBe(true);
  }, 20_000);

  it("halts immediately on durable accounting fault (unrepresentable usage) and marks hybrid unavailable afterward", async () => {
    // Craft explicit raw JSON containing positive numeric overflow (1e400 -> Infinity in JS).
    loopbackHandler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        '{"candidates":[{"content":{"role":"model","parts":[{"text":"{}"}]},"finishReason":"STOP"}],"modelVersion":"gemini-4-hydrogen-2026-11","usageMetadata":{"promptTokenCount":1e400,"candidatesTokenCount":10}}',
      );
    };

    const { jobs } = createHarness();
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "durable-fault-test" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const terminal = await waitForTerminalJob(
      jobs,
      ticket.accept({ fileName: "two-visuals.pdf", format: "pdf", content: twoPageTwoVisualPdf })
        .jobId,
    );
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed");
    // Only 1 request issued; target 2 immediately halted!
    expect(capturedRequests).toHaveLength(1);
    expect(terminal.accountingSummary?.stoppedByLimit).toBe(true);
    expect(terminal.accountingSummary?.state).toBe("accounting-unavailable");

    const saved = local.repositories.sources.get(terminal.sourceId)!;
    expect(saved.document.status).toBe("partial");
    expect(saved.document.segments).toHaveLength(2); // Native text retained!
    expect(saved.document.ingestion?.unresolvedVisuals).toHaveLength(2);

    // Durable fault now blocks subsequent hybrid capabilities & admission!
    expect(jobs.getCapabilities().hybridAvailable).toBe(false);
    expect(
      jobs.admit({
        mode: "hybrid",
        liveInferenceAuthorization: { authorized: true, purpose: "after-fault" },
      }).kind,
    ).toBe("hybrid-unavailable");
  }, 20_000);

  it("cancels cleanly during in-flight visual processing, preserves post-dispatch expenditure, cleans staging, and persists no source", async () => {
    let requestArrived!: () => void;
    const arrivedPromise = new Promise<void>((resolve) => {
      requestArrived = resolve;
    });
    loopbackHandler = (_req, res, rawReq) => {
      requestArrived();
      rawReq.once("close", () => {
        if (!res.writableEnded) res.end();
      });
    };

    const { jobs } = createHarness();
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "cancel-during-vision" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const accepted = ticket.accept({
      fileName: "cancel-me.pdf",
      format: "pdf",
      content: mixedSingleVisualPdf,
    });

    await arrivedPromise;
    expect(jobs.cancel(accepted.jobId)?.status).toBe("cancelling");

    const terminal = await waitForTerminalJob(jobs, accepted.jobId);
    expect(terminal).toEqual({ jobId: accepted.jobId, status: "cancelled", mode: "hybrid" });
    expect(readdirSync(stagingRootDir)).toEqual([]);
    expect(readdirSync(path.join(root, ".data", "sources"))).toEqual([]);
    expect(readdirSync(path.join(root, ".data", "source-visuals"))).toEqual([]);

    // Post-dispatch cancelled attempt MUST stay recorded conservatively as unknown-potentially-chargeable.
    const jobLedger = local.usageLedger.listForJob(accepted.jobId);
    expect(jobLedger).toHaveLength(1);
    expect(jobLedger[0]?.accountingState).toBe("unknown-potentially-chargeable");
    expect(jobLedger[0]?.effectiveMicroMyr).toBeGreaterThan(0);
    expect(jobLedger[0]?.finalizedSourceId).toBeNull();
  }, 20_000);

  it("cancels cleanly BEFORE visual processing without dispatching any provider request or reserving expenditure", async () => {
    const { jobs } = createHarness();
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "cancel-before-vision" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const accepted = ticket.accept({
      fileName: "cancel-early.pdf",
      format: "pdf",
      content: mixedSingleVisualPdf,
    });

    // Cancel immediately while still queued/extracting before vision stage begins.
    expect(jobs.cancel(accepted.jobId)?.status).toBe("cancelling");

    const terminal = await waitForTerminalJob(jobs, accepted.jobId);
    expect(terminal).toEqual({ jobId: accepted.jobId, status: "cancelled", mode: "hybrid" });
    expect(capturedRequests).toHaveLength(0);
    expect(local.usageLedger.listForJob(accepted.jobId)).toHaveLength(0);
    expect(readdirSync(stagingRootDir)).toEqual([]);
    expect(readdirSync(path.join(root, ".data", "sources"))).toEqual([]);
  }, 15_000);

  it("fails with INGESTION_TIMEOUT when overall ingestion deadline expires during vision processing", async () => {
    loopbackHandler = (_req, res, rawReq) => {
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{}");
        }
      }, 5_000);
      timer.unref();
      rawReq.once("close", () => clearTimeout(timer));
    };

    // Give enough time for fast native extraction (~150-300ms), expire during vision call.
    const { jobs } = createHarness({ deadlineMs: 1_500 });
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "overall-deadline-test" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const accepted = ticket.accept({
      fileName: "slow-vision.pdf",
      format: "pdf",
      content: mixedSingleVisualPdf,
    });

    const terminal = await waitForTerminalJob(jobs, accepted.jobId);
    expect(terminal.status).toBe("failed");
    if (terminal.status !== "failed") throw new Error("Expected failed");
    expect(terminal.failure.code).toBe("INGESTION_TIMEOUT");
    expect(readdirSync(stagingRootDir)).toEqual([]);
    expect(readdirSync(path.join(root, ".data", "sources"))).toEqual([]);
  }, 20_000);

  it("never erases committed vision expenditure when source persistence fails after inference", async () => {
    let capturedSource: SourceDocument | undefined;
    const { jobs } = createHarness({
      persistWithVisualAssets: (extraction) => {
        capturedSource = extraction.document;
        throw new Error("Simulated SQLite write failure");
      },
    });
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "persistence-failure-test" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const accepted = ticket.accept({
      fileName: "persist-fail.pdf",
      format: "pdf",
      content: mixedSingleVisualPdf,
    });

    const terminal = await waitForTerminalJob(jobs, accepted.jobId);
    expect(terminal.status).toBe("failed");
    if (terminal.status !== "failed") throw new Error("Expected failed");
    expect(terminal.failure.code).toBe("PERSISTENCE_FAILED");
    expect(terminal.accountingSummary?.state).toBe("measured");
    expect(terminal.accountingSummary?.committedMicroMyr).toBeGreaterThan(0);

    // Source was NOT persisted, staging is clean, AND usage ledger retains the committed expenditure intact!
    expect(capturedSource).toBeDefined();
    expect(local.repositories.sources.get(capturedSource!.id)).toBeUndefined();
    expect(readdirSync(stagingRootDir)).toEqual([]);
    const rows = local.usageLedger.listForProspectiveSource(capturedSource!.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.accountingState).toBe("measured");
    expect(rows[0]?.finalizedSourceId).toBeNull();
    expect(rows[0]?.effectiveMicroMyr).toBeGreaterThan(0);
  }, 15_000);
});
