import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { SourceDocumentSchema, type IngestionJob, type SourceDocument } from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  resolveSourceContext,
  type VisionProviderFailureDiagnostic,
  type VisualExtractionPayloadV2,
} from "../src/services/index.js";
import { IngestionJobs } from "../src/services/documents/ingestion-jobs.js";
import { ciTimeout } from "./helpers/ci-timeouts.js";
import { extractStagedPdf, renderingExtractor } from "./helpers/pdf-rendering.js";
import {
  buildSyntheticPdf,
  makeLabeledCardRgbImage,
  makePatternedRgbImage,
  pdfAngledTextOp,
  pdfImageOp,
  pdfTextOp,
} from "./helpers/synthetic-pdf.js";

vi.setConfig({ testTimeout: ciTimeout(45_000) });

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
    handwrittenText: [],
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
  const activeJobs = new Set<IngestionJobs>();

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
      // A previous POST's idle socket may close while the next PDF is rendering.
      res.setHeader("Connection", "close");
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
    await Promise.all([...activeJobs].map((jobs) => jobs.shutdown()));
    activeJobs.clear();
    await new Promise<void>((resolve, reject) => {
      loopbackServer.close((err) => (err ? reject(err) : resolve()));
      loopbackServer.closeAllConnections();
    });
    local.close();
    rmSync(root, { recursive: true, force: true });
  });

  const directRendering = { active: false, extractWithVisualAssets: extractStagedPdf };

  function createHarness(
    overrides: {
      readonly perDocumentCapMicroMyr?: number;
      readonly monthlyCapMicroMyr?: number;
      readonly maxAttemptsPerDocument?: number;
      readonly deadlineMs?: number;
      readonly maxRequestDeadlineMs?: number;
      readonly liveEnabled?: boolean;
      readonly persistWithVisualAssets?: typeof local.persistPdfImportWithVisualAssets;
      readonly renderInProcess?: boolean;
    } = {},
  ) {
    const extractor = renderingExtractor();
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
        extractor: overrides.renderInProcess ? directRendering : extractor,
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

    activeJobs.add(jobs);
    return { jobs, guard, visionService, extractor };
  }

  async function waitForTerminalJob(
    jobs: IngestionJobs,
    jobId: string,
    observedStatuses?: Set<string>,
  ): Promise<IngestionJob> {
    const deadline = Date.now() + ciTimeout(30_000);
    let lastStatus: IngestionJob["status"] | undefined;
    while (Date.now() < deadline) {
      const current = jobs.get(jobId);
      if (current) {
        lastStatus = current.status;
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
    throw new Error(
      `Timed out waiting for terminal job state for ${jobId} (last observed status: ${lastStatus ?? "none"}).`,
    );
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
  });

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
  });

  it("recovers full-page scans cleanly from unusable native state to ready canonical AI evidence", async () => {
    loopbackHandler = (req, res) => {
      const regionId = extractRegionIdFromPrompt(req.bodyJson);
      respondValidGemini(res, {
        regionId,
        contentClassification: "document-scan",
        newlyRecoveredText: ["Scanned Question 1: Explain the conservation of momentum."],
        handwrittenText: [],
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
  });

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
  });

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

    const { jobs } = createHarness({ renderInProcess: true });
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
  });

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
  });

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
  });

  it("cancels cleanly during in-flight visual processing, preserves post-dispatch expenditure, cleans staging, and persists no source", async () => {
    loopbackHandler = () => {
      // Hold the response until the client aborts the request.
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

    await expect.poll(() => capturedRequests.length, { timeout: ciTimeout(30_000) }).toBe(1);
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
  });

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
  });

  it("fails with INGESTION_TIMEOUT when overall ingestion deadline expires during vision processing", async () => {
    // Cross the job deadline only after the real worker and SDK have dispatched.
    const deadlineMs = 60_000;
    const now = performance.now.bind(performance);
    using clock = vi.spyOn(performance, "now");
    loopbackHandler = (req, res) => {
      clock.mockImplementation(() => now() + deadlineMs);
      respondValidGemini(res, makeTableObservation(extractRegionIdFromPrompt(req.bodyJson)));
    };

    const { jobs } = createHarness({ deadlineMs });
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
    expect(capturedRequests).toHaveLength(1);
    expect(readdirSync(stagingRootDir)).toEqual([]);
    expect(readdirSync(path.join(root, ".data", "sources"))).toEqual([]);
  });

  it("never erases committed vision expenditure when source persistence fails after inference", async () => {
    let capturedSource: SourceDocument | undefined;
    const { jobs } = createHarness({
      renderInProcess: true,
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
  });

  it("OBS-P044-010: guarantees authoritative finalization without redundant post-commit association faults and degrades post-commit accounting-summary read errors safely", async () => {
    // 1. Inject a fault into standalone `usageLedger.associateFinalizedSource`:
    //    `saveWithVisualAssets` already performs finalized-source association atomically inside
    //    its SQLite write transaction, so orchestration must NEVER invoke the redundant post-commit
    //    association path at all.
    const associateSpy = vi
      .spyOn(local.usageLedger, "associateFinalizedSource")
      .mockImplementation(() => {
        throw new Error("Redundant post-commit association should not be called.");
      });

    const { jobs, extractor } = createHarness();
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "obs-p044-010-atomic-check" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const accepted = ticket.accept({
      fileName: "atomic-finalization.pdf",
      format: "pdf",
      content: mixedSingleVisualPdf,
    });

    const terminal = await waitForTerminalJob(jobs, accepted.jobId);
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed");
    expect(associateSpy).toHaveBeenCalledTimes(0);
    expect(terminal.accountingSummary?.state).toBe("measured");
    expect(terminal.accountingSummary?.committedMicroMyr).toBeGreaterThan(0);

    // Durable source, visual asset, and atomic finalized_source_id association all exist and agree!
    const saved = local.repositories.sources.get(terminal.sourceId);
    expect(saved).toBeDefined();
    expect(local.repositories.sources.getVisualAssets(terminal.sourceId)).toHaveLength(1);
    const attempts = local.usageLedger.listForProspectiveSource(terminal.sourceId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.finalizedSourceId).toBe(terminal.sourceId);
    expect(attempts[0]?.jobId).toBe(accepted.jobId);

    associateSpy.mockRestore();

    // 2. Post-commit accounting-summary read failure must NEVER convert a committed source into
    //    a PERSISTENCE_FAILED job; it must report completed with accountingSummary.state = "accounting-unavailable".
    const summarySpy = vi.spyOn(local.usageLedger, "getDocumentSummary").mockImplementation(() => {
      throw new Error("Simulated post-commit accounting summary read failure");
    });

    vi.spyOn(extractor, "extractWithVisualAssets").mockImplementation(extractStagedPdf);
    const ticket2 = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "obs-p044-010-summary-fault" },
    });
    if (ticket2.kind !== "admitted") throw new Error("Expected admission 2");
    const accepted2 = ticket2.accept({
      fileName: "post-commit-summary-fault.pdf",
      format: "pdf",
      content: mixedSingleVisualPdf,
    });

    const terminal2 = await waitForTerminalJob(jobs, accepted2.jobId);
    expect(terminal2.status).toBe("completed");
    if (terminal2.status !== "completed")
      throw new Error("Expected completed despite summary fault");
    expect(terminal2.sourceId).not.toBe(terminal.sourceId);
    expect(terminal2.accountingSummary?.state).toBe("accounting-unavailable");

    summarySpy.mockRestore();

    // Committed source and atomically associated expenditure for job 2 are intact with zero cross-job leakage!
    expect(local.repositories.sources.get(terminal2.sourceId)).toBeDefined();
    const attempts2 = local.usageLedger.listForProspectiveSource(terminal2.sourceId);
    expect(attempts2).toHaveLength(1);
    expect(attempts2[0]?.finalizedSourceId).toBe(terminal2.sourceId);
    expect(attempts2[0]?.jobId).toBe(accepted2.jobId);
    expect(
      local.usageLedger.getDocumentSummary(terminal2.sourceId).measuredMicroMyr,
    ).toBeGreaterThan(0);
  });

  it("OBS-P044-011: bounds crop-plus-context same-page native text to <= 2,048 UTF-8 bytes and excludes unrelated pages, filenames, paths, and credentials", async () => {
    const longPage1Lines = Array.from(
      { length: 40 },
      (_, idx) =>
        `Page 1 context line ${idx + 1}: thermodynamic equilibrium lab guidance across multiple sensors.`,
    );
    const longContextPdf = buildSyntheticPdf([
      {
        operations: [
          ...longPage1Lines.map((line, idx) => pdfTextOp(line, 40, 760 - idx * 11, 9)),
          pdfImageOp("Im1", 100, 80, 320, 180),
        ],
        images: [diagram1],
      },
      {
        operations: [pdfTextOp("UNRELATED_PAGE_TWO_SENTINEL_CONTENT_MUST_NOT_LEAK", 72, 700, 14)],
      },
    ]);

    const { jobs } = createHarness();
    const ticket = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "obs-p044-011-context-capture" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const terminal = await waitForTerminalJob(
      jobs,
      ticket.accept({
        fileName: "confidential-university-exam.pdf",
        format: "pdf",
        content: longContextPdf,
      }).jobId,
    );
    expect(terminal.status).toBe("completed");
    expect(capturedRequests).toHaveLength(1);

    const captured = capturedRequests[0]!;
    const contents = captured.bodyJson.contents as Array<{ parts?: Array<{ text?: string }> }>;
    const promptText = contents[0]?.parts?.find((p) => typeof p.text === "string")?.text ?? "";
    expect(promptText).toContain("crop-plus-context");
    expect(promptText).toContain("Page 1 context line 1:");

    const contextMatch =
      /<UNTRUSTED_NATIVE_CONTEXT_EVIDENCE>\r?\n([\s\S]*?)\r?\n<\/UNTRUSTED_NATIVE_CONTEXT_EVIDENCE>/.exec(
        promptText,
      );
    expect(contextMatch).not.toBeNull();
    const parsedUntrusted = JSON.parse(contextMatch![1]!) as {
      relevantNativeContext?: string;
    };
    const transmittedContext = parsedUntrusted.relevantNativeContext ?? "";
    expect(Buffer.byteLength(transmittedContext, "utf8")).toBeGreaterThan(0);
    expect(Buffer.byteLength(transmittedContext, "utf8")).toBeLessThanOrEqual(2_048);

    // Unrelated page, filename, local paths, and credentials remain strictly excluded.
    expect(captured.rawBody).not.toContain("UNRELATED_PAGE_TWO_SENTINEL_CONTENT_MUST_NOT_LEAK");
    expect(captured.rawBody).not.toContain("confidential-university-exam.pdf");
    expect(captured.rawBody).not.toContain(root);
    expect(captured.rawBody).not.toContain(SYNTHETIC_API_KEY);
  });

  it("OBS-P044-013: keeps complete validated educational evidence ready when usageMetadata is missing while preserving conservative reserve accounting and real extraction losses", async () => {
    const normalizeForSnapshotCompare = (doc: SourceDocument) => ({
      status: doc.status,
      warnings: doc.warnings,
      segmentTexts: doc.segments.map((s) => s.text),
      evidences: doc.ingestion?.segmentEvidence.map((ev) => ({
        kind: ev.kind,
        origin: ev.origin,
        limitations: ev.limitations,
        extractionLosses: ev.extractionLosses,
        table: ev.kind === "table" ? ev.table : undefined,
      })),
      unresolvedVisuals: doc.ingestion?.unresolvedVisuals,
    });

    const { jobs, extractor } = createHarness();

    // Run 1: Complete measured usage metadata -> status "ready", accounting state "measured".
    loopbackHandler = (req, res) => {
      const regionId = extractRegionIdFromPrompt(req.bodyJson);
      respondValidGemini(res, makeTableObservation(regionId), STANDARD_USAGE);
    };
    const t1 = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "obs-p044-013-measured" },
    });
    if (t1.kind !== "admitted") throw new Error("Expected admission 1");
    const job1 = await waitForTerminalJob(
      jobs,
      t1.accept({ fileName: "same.pdf", format: "pdf", content: mixedSingleVisualPdf }).jobId,
    );
    expect(job1.status).toBe("completed");
    if (job1.status !== "completed") throw new Error("Expected completed 1");
    const doc1 = local.repositories.sources.get(job1.sourceId)!.document;

    // Run 2: Identical PDF & identical valid educational payload, but missing usageMetadata!
    loopbackHandler = (req, res) => {
      const regionId = extractRegionIdFromPrompt(req.bodyJson);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ text: JSON.stringify(makeTableObservation(regionId)) }],
              },
              finishReason: "STOP",
            },
          ],
          modelVersion: "gemini-4-hydrogen-2026-11",
        }),
      );
    };
    vi.spyOn(extractor, "extractWithVisualAssets").mockImplementation(extractStagedPdf);
    const t2 = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "obs-p044-013-missing-usage" },
    });
    if (t2.kind !== "admitted") throw new Error("Expected admission 2");
    const job2 = await waitForTerminalJob(
      jobs,
      t2.accept({ fileName: "same.pdf", format: "pdf", content: mixedSingleVisualPdf }).jobId,
    );
    expect(job2.status).toBe("completed");
    if (job2.status !== "completed") throw new Error("Expected completed 2");
    const doc2 = local.repositories.sources.get(job2.sourceId)!.document;

    // Fresh UUID identities, IDENTICAL canonical educational evidence & ready extraction status!
    expect(doc2.id).not.toBe(doc1.id);
    expect(doc1.status).toBe("ready");
    expect(doc2.status).toBe("ready");
    expect(doc2.warnings).toHaveLength(0);
    expect(doc2.ingestion?.unresolvedVisuals).toHaveLength(0);
    expect(normalizeForSnapshotCompare(doc2)).toEqual(normalizeForSnapshotCompare(doc1));

    // Zero accounting text leaks into deterministic segment projection or SourceContext!
    const ctx2 = resolveSourceContext([{ documentId: doc2.id }], [doc2]);
    expect(ctx2.ok).toBe(true);
    if (ctx2.ok) {
      const serializedCtx = JSON.stringify(ctx2.context);
      expect(serializedCtx.toLowerCase()).not.toContain("usage metadata");
      expect(serializedCtx.toLowerCase()).not.toContain("expenditure reserve");
    }

    // Accounting states & amounts truthfully differ across the two runs!
    expect(job1.accountingSummary?.state).toBe("measured");
    expect(job1.accountingSummary?.measuredMicroMyr).toBeGreaterThan(0);
    expect(job1.accountingSummary?.unknownOrReservedCount).toBe(0);

    expect(job2.accountingSummary?.state).toBe("contains-reserved-or-unknown");
    expect(job2.accountingSummary?.measuredMicroMyr).toBe(0);
    expect(job2.accountingSummary?.reservedOrUnknownMicroMyr).toBeGreaterThan(0);
    expect(job2.accountingSummary?.unknownOrReservedCount).toBe(1);
    const ledger2 = local.usageLedger.listForProspectiveSource(doc2.id);
    expect(ledger2).toHaveLength(1);
    expect(ledger2[0]?.accountingState).toBe("unknown-potentially-chargeable");
    expect(ledger2[0]?.finalizedSourceId).toBe(doc2.id);

    // Run 3: Real unreadable educational content STILL truthfully produces "partial"!
    loopbackHandler = (req, res) => {
      const regionId = extractRegionIdFromPrompt(req.bodyJson);
      respondValidGemini(
        res,
        {
          ...makeTableObservation(regionId),
          unreadableOrUncertain: ["Bottom-right sensor value is obscured by ink blot."],
        },
        STANDARD_USAGE,
      );
    };
    const t3 = jobs.admit({
      mode: "hybrid",
      liveInferenceAuthorization: { authorized: true, purpose: "obs-p044-013-real-unreadable" },
    });
    if (t3.kind !== "admitted") throw new Error("Expected admission 3");
    const job3 = await waitForTerminalJob(
      jobs,
      t3.accept({ fileName: "unreadable.pdf", format: "pdf", content: mixedSingleVisualPdf }).jobId,
    );
    expect(job3.status).toBe("completed");
    if (job3.status !== "completed") throw new Error("Expected completed 3");
    const doc3 = local.repositories.sources.get(job3.sourceId)!.document;
    expect(doc3.status).toBe("partial");
    expect(doc3.warnings.some((w) => w.code === "UNREADABLE_CONTENT")).toBe(true);
    expect(doc3.ingestion?.unresolvedVisuals).toHaveLength(1);
  });

  it("OBS-P044-014: preserves distinct raster lab-station card instruction matching a disjoint native instruction on the same page through real PDF extraction and SourceContext", async () => {
    const sharedInstruction =
      "Record the ammeter reading immediately after closing switch S1 at room temperature.";
    const stationCardPdf = buildSyntheticPdf([
      {
        operations: [
          pdfTextOp(sharedInstruction, 64, 710, 14),
          pdfImageOp("Im1", 100, 220, 360, 220),
        ],
        images: [diagram1],
      },
    ]);

    loopbackHandler = (req, res) => {
      const regionId = extractRegionIdFromPrompt(req.bodyJson);
      respondValidGemini(res, {
        regionId,
        contentClassification: "mixed-visual",
        newlyRecoveredText: ["Station B Laboratory Card", sharedInstruction],
        handwrittenText: [],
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
      liveInferenceAuthorization: { authorized: true, purpose: "obs-p044-014-station-card" },
    });
    if (ticket.kind !== "admitted") throw new Error("Expected admission");
    const terminal = await waitForTerminalJob(
      jobs,
      ticket.accept({
        fileName: "lab-station-card.pdf",
        format: "pdf",
        content: stationCardPdf,
      }).jobId,
    );
    expect(terminal.status).toBe("completed");
    if (terminal.status !== "completed") throw new Error("Expected completed");

    const saved = local.repositories.sources.get(terminal.sourceId)!.document;
    expect(saved.status).toBe("ready");
    expect(saved.warnings).toHaveLength(0);
    expect(saved.ingestion?.unresolvedVisuals).toHaveLength(0);

    // Native top instruction AND both raster card lines (label + repeated instruction) survive!
    const nativeSegments = saved.segments.filter(
      (_, i) => saved.ingestion?.segmentEvidence[i]?.origin === "native",
    );
    const aiTextEvidences = saved.ingestion!.segmentEvidence.filter(
      (ev) => ev.origin === "ai" && ev.kind === "text",
    );
    expect(nativeSegments.some((s) => s.text.includes(sharedInstruction))).toBe(true);
    expect(aiTextEvidences.map((ev) => (ev.kind === "text" ? ev.recoveredText : ""))).toEqual([
      "Station B Laboratory Card",
      sharedInstruction,
    ]);

    const aiInstructionIdx = saved.ingestion!.segmentEvidence.findIndex(
      (ev) => ev.origin === "ai" && ev.kind === "text" && ev.recoveredText === sharedInstruction,
    );
    expect(aiInstructionIdx).toBeGreaterThan(-1);
    const aiInstructionSeg = saved.segments[aiInstructionIdx]!;
    const aiInstructionEv = saved.ingestion!.segmentEvidence[aiInstructionIdx]!;
    expect(aiInstructionEv.aiProvenance?.provider).toBe("@google/genai");
    expect(aiInstructionEv.visualAssetIds).toHaveLength(1);
    expect(
      local.repositories.sources.getVisualAsset(saved.id, aiInstructionEv.visualAssetIds![0]!),
    ).toBeDefined();

    // Selecting ONLY the visual AI segment through SourceContext retains the raster instruction!
    const ctx = resolveSourceContext(
      [{ documentId: saved.id, segmentId: aiInstructionSeg.id }],
      [saved],
    );
    expect(ctx.ok).toBe(true);
    if (ctx.ok) {
      expect(ctx.context.sources[0]?.selectedSegments).toHaveLength(1);
      expect(ctx.context.sources[0]?.selectedSegments[0]?.text).toContain(sharedInstruction);
      expect(ctx.context.sources[0]?.structuredContext?.segmentEvidence).toHaveLength(1);
      const selectedEv = ctx.context.sources[0]?.structuredContext?.segmentEvidence[0];
      expect(selectedEv?.kind === "text" && selectedEv.recoveredText).toBe(sharedInstruction);
      expect(ctx.context.sources[0]?.structuredContext?.visualAssets).toHaveLength(1);
    }
  });

  it("OBS-P044-014 (R2): preserves distinct horizontal raster card instruction overlapping a diagonal native instruction at near-identical and high IoU through real PDF extraction, PNG pixel verification, and SourceContext", async () => {
    const sharedInstruction = "Measure voltage across resistor R1 before closing switch S2.";
    const cardImage = makeLabeledCardRgbImage({
      name: "Im1",
      width: 440,
      height: 220,
      title: "STATION C CARD",
      bodyLine: "MEASURE VOLTAGE R1 S2",
    });

    const computeOverlap = (
      nativeBox: { x0: number; y0: number; x1: number; y1: number },
      targetBox: { x0: number; y0: number; x1: number; y1: number },
    ) => {
      const nArea =
        Math.max(0, nativeBox.x1 - nativeBox.x0) * Math.max(0, nativeBox.y1 - nativeBox.y0);
      const tArea =
        Math.max(0, targetBox.x1 - targetBox.x0) * Math.max(0, targetBox.y1 - targetBox.y0);
      const iw = Math.max(
        0,
        Math.min(nativeBox.x1, targetBox.x1) - Math.max(nativeBox.x0, targetBox.x0),
      );
      const ih = Math.max(
        0,
        Math.min(nativeBox.y1, targetBox.y1) - Math.max(nativeBox.y0, targetBox.y0),
      );
      const inter = iw * ih;
      const union = nArea + tArea - inter;
      const iou = union > 0 ? inter / union : 0;
      const nativeContainment = nArea > 0 ? inter / nArea : 0;
      const targetContainment = tArea > 0 ? inter / tArea : 0;
      return {
        iou,
        nativeContainment,
        targetContainment,
        r1WouldHaveSuppressed:
          iou >= 0.75 && nativeContainment >= 0.85 && targetContainment >= 0.75,
      };
    };

    const cases = [
      {
        label: "near-identical-overlap",
        title: "Station C Card (Near-Identical Overlap)",
        // Raster card [110..470] x [260..460] (360x200 pt); diagonal native text runs corner-to-corner
        // across the card so the worker-emitted AABB nearly coincides with the card bounds (IoU >= 0.94).
        card: { x: 110, y: 260, width: 360, height: 200 },
        diagText: { x: 114, y: 262, fontSize: 14.6, angleDegrees: 28.9 },
        minIou: 0.94,
        maxIou: 1.0,
      },
      {
        label: "high-overlap",
        title: "Station D Card (High Overlap)",
        // Slightly inset diagonal native text producing ~0.85 IoU overlap that still satisfied R1's
        // defective IoU >= 0.75 && nativeContainment >= 0.85 && targetContainment >= 0.75 rule.
        card: { x: 110, y: 260, width: 360, height: 200 },
        diagText: { x: 124, y: 268, fontSize: 13.4, angleDegrees: 28.6 },
        minIou: 0.8,
        maxIou: 0.91,
      },
    ] as const;

    const { jobs } = createHarness();

    for (const scenario of cases) {
      const pdfBytes = buildSyntheticPdf([
        {
          operations: [
            pdfImageOp(
              "Im1",
              scenario.card.x,
              scenario.card.y,
              scenario.card.width,
              scenario.card.height,
            ),
            pdfAngledTextOp(
              sharedInstruction,
              scenario.diagText.x,
              scenario.diagText.y,
              scenario.diagText.fontSize,
              scenario.diagText.angleDegrees,
            ),
          ],
          images: [cardImage],
        },
      ]);

      capturedRequests.length = 0;
      loopbackHandler = (req, res) => {
        const regionId = extractRegionIdFromPrompt(req.bodyJson);
        respondValidGemini(res, {
          regionId,
          contentClassification: "mixed-visual",
          newlyRecoveredText: [scenario.title, sharedInstruction],
          handwrittenText: [],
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

      const ticket = jobs.admit({
        mode: "hybrid",
        liveInferenceAuthorization: {
          authorized: true,
          purpose: `obs-p044-014-r2-${scenario.label}`,
        },
      });
      if (ticket.kind !== "admitted") throw new Error("Expected admission");
      const terminal = await waitForTerminalJob(
        jobs,
        ticket.accept({
          fileName: `${scenario.label}.pdf`,
          format: "pdf",
          content: pdfBytes,
        }).jobId,
      );
      expect(terminal.status).toBe("completed");
      if (terminal.status !== "completed") throw new Error("Expected completed");
      expect(capturedRequests).toHaveLength(1);

      const saved = local.repositories.sources.get(terminal.sourceId)!.document;
      expect(saved.status).toBe("ready");
      expect(saved.warnings).toHaveLength(0);
      expect(saved.ingestion?.unresolvedVisuals).toHaveLength(0);

      // Verify real worker-emitted provenance and prove the R1 overlap predicate WOULD have suppressed!
      const nativeEv = saved.ingestion!.segmentEvidence.find(
        (ev) => ev.origin === "native" && ev.kind === "text",
      );
      const aiTitleEv = saved.ingestion!.segmentEvidence.find(
        (ev) => ev.origin === "ai" && ev.kind === "text" && ev.recoveredText === scenario.title,
      );
      const aiInstructionIdx = saved.ingestion!.segmentEvidence.findIndex(
        (ev) => ev.origin === "ai" && ev.kind === "text" && ev.recoveredText === sharedInstruction,
      );
      expect(nativeEv).toBeDefined();
      expect(aiTitleEv).toBeDefined();
      expect(aiInstructionIdx).toBeGreaterThan(-1);

      const aiInstructionSeg = saved.segments[aiInstructionIdx]!;
      const aiInstructionEv = saved.ingestion!.segmentEvidence[aiInstructionIdx]!;

      expect(nativeEv!.provenance.kind).toBe("pdf");
      expect(aiInstructionEv.provenance.kind).toBe("pdf");
      if (
        nativeEv!.provenance.kind !== "pdf" ||
        nativeEv!.provenance.granularity !== "region" ||
        !nativeEv!.provenance.bounds ||
        aiInstructionEv.provenance.kind !== "pdf" ||
        aiInstructionEv.provenance.granularity !== "region" ||
        !aiInstructionEv.provenance.bounds
      ) {
        throw new Error("Expected region-level PDF provenance from production PDF worker");
      }

      // Disjoint worker regionId namespaces (`p1-txt-*` vs `p01-r01-*`) with real overlapping bounds!
      expect(nativeEv!.provenance.regionId).not.toBe(aiInstructionEv.provenance.regionId);
      const metrics = computeOverlap(
        nativeEv!.provenance.bounds,
        aiInstructionEv.provenance.bounds,
      );
      expect(metrics.r1WouldHaveSuppressed).toBe(true);
      expect(metrics.iou).toBeGreaterThanOrEqual(scenario.minIou);
      expect(metrics.iou).toBeLessThanOrEqual(scenario.maxIou);

      // Native instruction preserved verbatim; AI card title & distinct raster instruction both survive!
      const nativeSeg = saved.segments.find((s) => s.id === nativeEv!.segmentId)!;
      expect(nativeSeg.text).toBe(sharedInstruction);
      expect(aiInstructionEv.aiProvenance?.provider).toBe("@google/genai");
      expect(aiInstructionEv.visualAssetIds).toHaveLength(1);

      // Verify retained private PNG matches both descriptor SHA-256 and exact SDK-transmitted image bytes,
      // and decode pixels in the bottom-right horizontal strip to confirm horizontal raster glyphs exist!
      const assetId = aiInstructionEv.visualAssetIds![0]!;
      const assetDesc = saved.ingestion!.visualAssets.find((a) => a.id === assetId)!;
      const assetMapping = local.repositories.sources.getVisualAsset(saved.id, assetId)!;
      const readVisual = local.readExactSourceVisual(
        assetMapping.storageKey,
        assetDesc.byteLength,
        DEC002_NATIVE_PDF_LIMITS.maxVisualAssetBytes,
      );
      expect(readVisual.ok).toBe(true);
      if (!readVisual.ok) throw new Error("Expected readable visual PNG");
      verifyVisualAssetBytesAgainstDescriptor(readVisual.bytes, assetDesc);

      const sdkParts = (
        capturedRequests[0]!.bodyJson.contents as Array<{
          parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }>;
        }>
      )[0]?.parts;
      const inlineBase64 = sdkParts?.find((p) => p.inlineData?.data)?.inlineData?.data;
      expect(inlineBase64).toBeDefined();
      const sdkPngSha = createHash("sha256")
        .update(Buffer.from(inlineBase64!, "base64"))
        .digest("hex");
      expect(sdkPngSha).toBe(assetDesc.sha256);

      const decodedImg = await loadImage(Buffer.from(readVisual.bytes));
      const canvas = createCanvas(decodedImg.width, decodedImg.height);
      const ctx2d = canvas.getContext("2d");
      ctx2d.drawImage(decodedImg, 0, 0);
      // Sample the lower-right horizontal instruction band (avoiding the bottom-left->top-right diagonal!)
      const sx = Math.floor(decodedImg.width * 0.52);
      const sy = Math.floor(decodedImg.height * 0.67);
      const sw = Math.floor(decodedImg.width * 0.38);
      const sh = Math.floor(decodedImg.height * 0.2);
      const pixels = ctx2d.getImageData(sx, sy, sw, sh).data;
      let darkGlyphPixels = 0;
      let yellowStripPixels = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i]!;
        const g = pixels[i + 1]!;
        const b = pixels[i + 2]!;
        if (r < 65 && g < 65 && b < 65) darkGlyphPixels += 1;
        if (r > 230 && g > 225 && b > 170 && b < 220) yellowStripPixels += 1;
      }
      expect(yellowStripPixels).toBeGreaterThan(100);
      expect(darkGlyphPixels).toBeGreaterThan(40);

      // Selecting ONLY the recovered visual AI instruction via SourceContext includes the instruction!
      const sourceCtx = resolveSourceContext(
        [{ documentId: saved.id, segmentId: aiInstructionSeg.id }],
        [saved],
      );
      expect(sourceCtx.ok).toBe(true);
      if (sourceCtx.ok) {
        expect(sourceCtx.context.sources[0]?.selectedSegments).toHaveLength(1);
        expect(sourceCtx.context.sources[0]?.selectedSegments[0]?.text).toContain(
          sharedInstruction,
        );
        expect(sourceCtx.context.sources[0]?.structuredContext?.segmentEvidence).toHaveLength(1);
        const selectedEv = sourceCtx.context.sources[0]?.structuredContext?.segmentEvidence[0];
        expect(selectedEv?.kind === "text" && selectedEv.recoveredText).toBe(sharedInstruction);
        expect(sourceCtx.context.sources[0]?.structuredContext?.visualAssets).toHaveLength(1);
        expect(sourceCtx.context.sources[0]?.structuredContext?.visualAssets[0]?.id).toBe(assetId);
      }
    }
  });

  it("OBS-P044-015: distinguishes educator explanations for 400 schema rejection, 401 auth, 404 model unsupported, and 503 unavailable while keeping canonical evidence free of raw diagnostics and resilient to throwing sinks", async () => {
    const fakeSecret = "AIzaSyHybridHostileSecretCanary0011223344";
    const fakeRawBodyLeak = "HOSTILE_RAW_PROVIDER_BODY_DO_NOT_LEAK_TO_CANONICAL";
    const scenarios: Array<{
      readonly name: string;
      readonly status: number;
      readonly body: Record<string, unknown>;
      readonly expectedExplanation: string;
      readonly expectedCategory: VisionProviderFailureDiagnostic["failureCategory"];
      readonly expectedSubtype: VisionProviderFailureDiagnostic["failureSubtype"];
      readonly throwInSink?: boolean;
    }> = [
      {
        name: "400-schema-complexity",
        status: 400,
        body: {
          error: {
            code: 400,
            status: "INVALID_ARGUMENT",
            message: `The specified schema produces a constraint that has too many states for serving. ${fakeRawBodyLeak} ${fakeSecret}`,
          },
        },
        expectedExplanation:
          "External visual extraction request was rejected by the provider; native content was preserved.",
        expectedCategory: "request-rejected",
        expectedSubtype: "schema-complexity-rejected",
        throwInSink: true,
      },
      {
        name: "401-credentials",
        status: 401,
        body: {
          error: {
            code: 401,
            status: "UNAUTHENTICATED",
            message: `API key invalid ${fakeSecret} ${fakeRawBodyLeak}`,
          },
        },
        expectedExplanation:
          "External visual extraction failed because server credentials or access permissions were rejected.",
        expectedCategory: "auth-or-permission",
        expectedSubtype: "credentials-invalid",
      },
      {
        name: "404-model-unsupported",
        status: 404,
        body: {
          error: {
            code: 404,
            status: "NOT_FOUND",
            message: `models/gemini-4-hydrogen is not found for API version v1beta. ${fakeRawBodyLeak}`,
          },
        },
        expectedExplanation:
          "The configured external visual extraction model is unavailable or not supported by the provider.",
        expectedCategory: "model-or-route-not-found",
        expectedSubtype: "model-not-found-or-unsupported",
      },
      {
        name: "503-unavailable",
        status: 503,
        body: {
          error: {
            code: 503,
            status: "UNAVAILABLE",
            message: `Backend overloaded ${fakeRawBodyLeak}`,
          },
        },
        expectedExplanation:
          "External visual extraction provider was temporarily unavailable; native content was preserved.",
        expectedCategory: "provider-server-error",
        expectedSubtype: "provider-service-unavailable",
      },
    ];

    for (const sc of scenarios) {
      capturedRequests = [];
      const emitted: VisionProviderFailureDiagnostic[] = [];
      loopbackHandler = (_req, res) => {
        res.writeHead(sc.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(sc.body));
      };

      const guard = new VisionExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 20_000_000,
      });
      const visionService = new GeminiVisualExtractionService({
        liveEnabled: true,
        apiKey: fakeSecret,
        modelId: GEMINI_4_HYDROGEN_MODEL_ID,
        usdToMyrRate: 4.5,
        expenditureGuard: guard,
        testEndpointBaseUrl: loopbackBaseUrl,
        onProviderDiagnostic: (diag) => {
          emitted.push(diag);
          if (sc.throwInSink) {
            throw new Error("Simulated diagnostic sink failure");
          }
        },
      });
      const extractor = renderingExtractor();
      const jobs = new IngestionJobs({
        extractor,
        persist: local.persistPdfImport,
        hybrid: {
          extractor: sc === scenarios[0] ? extractor : directRendering,
          stagingRootDir,
          visionService,
          usageLedger: local.usageLedger,
          persistWithVisualAssets: local.persistPdfImportWithVisualAssets,
          isAvailable: () => ({ available: true }),
        },
      });

      try {
        const admission = jobs.admit({
          mode: "hybrid",
          liveInferenceAuthorization: {
            authorized: true,
            purpose: `obs-p044-015-${sc.name}`,
          },
        });
        expect(admission.kind).toBe("admitted");
        if (admission.kind !== "admitted") throw new Error("Expected admitted job");

        const admitted = admission.accept({
          fileName: `${sc.name}.pdf`,
          format: "pdf",
          content: mixedSingleVisualPdf,
        });
        const finalJob = await waitForTerminalJob(jobs, admitted.jobId);
        expect(finalJob.status, sc.name).toBe("completed");
        if (finalJob.status !== "completed") throw new Error("Expected completed partial source");

        // Exactly 1 SDK dispatch (no hidden retries)
        expect(capturedRequests, sc.name).toHaveLength(1);
        expect(emitted, sc.name).toHaveLength(1);
        expect(emitted[0]!.httpStatus, sc.name).toBe(sc.status);
        expect(emitted[0]!.failureCategory, sc.name).toBe(sc.expectedCategory);
        expect(emitted[0]!.failureSubtype, sc.name).toBe(sc.expectedSubtype);

        const saved = local.repositories.sources.get(finalJob.sourceId)!.document;
        expect(SourceDocumentSchema.parse(saved).status, sc.name).toBe("partial");
        expect(saved.segments, sc.name).toHaveLength(1);
        expect(saved.segments[0]!.text).toBe(
          "Experiment overview text preserved verbatim from native PDF.",
        );
        expect(saved.ingestion?.unresolvedVisuals, sc.name).toHaveLength(1);
        expect(saved.ingestion?.unresolvedVisuals[0]?.reasonCode).toBe("PROVIDER_UNAVAILABLE");
        expect(saved.ingestion?.unresolvedVisuals[0]?.explanation, sc.name).toBe(
          sc.expectedExplanation,
        );
        expect(saved.ingestion?.visualAssets, sc.name).toHaveLength(1);

        // Finalized source expenditure association & attempt correlation intact!
        const attempts = local.usageLedger.listForProspectiveSource(saved.id);
        expect(attempts, sc.name).toHaveLength(1);
        expect(attempts[0]!.attemptId).toBe(emitted[0]!.attemptId);
        expect(attempts[0]!.finalizedSourceId).toBe(saved.id);
        expect(attempts[0]!.accountingState).toBe("unknown-potentially-chargeable");
        expect(attempts[0]!.effectiveMicroMyr).toBe(attempts[0]!.reservedMicroMyr);

        // Zero raw diagnostics or hostile strings in canonical SourceDocument or SourceContext!
        const ctx = resolveSourceContext([{ documentId: saved.id }], [saved]);
        expect(ctx.ok).toBe(true);
        const canonicalSerialized = JSON.stringify({ saved, ctx });
        expect(canonicalSerialized).not.toContain(fakeSecret);
        expect(canonicalSerialized).not.toContain(fakeRawBodyLeak);
        expect(canonicalSerialized).not.toContain("schema-complexity-rejected");
        expect(canonicalSerialized).not.toContain("INVALID_ARGUMENT");
        expect(canonicalSerialized).not.toContain("HTTP 400");
        expect(readdirSync(stagingRootDir)).toEqual([]);
      } finally {
        await jobs.shutdown();
      }
    }
  });

  it("OBS-P044-015 (R2): treats quoted-text HTTP 503 and plain-text 503 UNAUTHENTICATED identically to ordinary 503 on two-target imports while preserving genuine structured auth halts", async () => {
    const diagram1 = makePatternedRgbImage("Im1", 160, 100, "diagram-mixed");
    const diagram2 = makePatternedRgbImage("Im2", 160, 100, "diagram-mixed");
    const twoTargetPdf = buildSyntheticPdf([
      {
        operations: [
          pdfTextOp("Page one native text before first visual target.", 72, 702, 16),
          pdfImageOp("Im1", 100, 350, 350, 230),
        ],
        images: [diagram1],
      },
      {
        operations: [
          pdfTextOp("Page two native text before second visual target.", 72, 702, 16),
          pdfImageOp("Im2", 100, 350, 350, 230),
        ],
        images: [diagram2],
      },
    ]);

    const transientModes = [
      {
        name: "ordinary-503-control",
        firstTargetRespond: (res: http.ServerResponse) => {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: 503,
                status: "UNAVAILABLE",
                message: "The service is temporarily unavailable.",
              },
            }),
          );
        },
      },
      {
        name: "quoted-api-key-503",
        firstTargetRespond: (res: http.ServerResponse) => {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: 503,
                status: "UNAVAILABLE",
                message: 'Transient error quoting document text "api key not valid".',
              },
            }),
          );
        },
      },
      {
        name: "plaintext-503-unauthenticated-reason-phrase",
        firstTargetRespond: (res: http.ServerResponse) => {
          res.writeHead(503, "UNAUTHENTICATED", { "Content-Type": "text/plain" });
          res.end("Upstream gateway unavailable.");
        },
      },
    ] as const;

    const observedSummaries: Array<{
      readonly name: string;
      readonly requests: number;
      readonly aiTableCount: number;
      readonly unresolvedExplanation: string | undefined;
      readonly firstOutcomeCategory: string | null | undefined;
    }> = [];

    for (const mode of transientModes) {
      capturedRequests = [];
      const emitted: VisionProviderFailureDiagnostic[] = [];
      let callCount = 0;

      loopbackHandler = (req, res) => {
        callCount += 1;
        if (callCount === 1) {
          mode.firstTargetRespond(res);
          return;
        }
        const regionId = extractRegionIdFromPrompt(req.bodyJson);
        respondValidGemini(res, makeTableObservation(regionId));
      };

      const guard = new VisionExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 20_000_000,
      });
      const visionService = new GeminiVisualExtractionService({
        liveEnabled: true,
        apiKey: SYNTHETIC_API_KEY,
        modelId: GEMINI_4_HYDROGEN_MODEL_ID,
        usdToMyrRate: 4.5,
        expenditureGuard: guard,
        testEndpointBaseUrl: loopbackBaseUrl,
        onProviderDiagnostic: (diag) => emitted.push(diag),
      });
      const extractor = renderingExtractor();
      const jobs = new IngestionJobs({
        extractor,
        persist: local.persistPdfImport,
        hybrid: {
          extractor: mode === transientModes[0] ? extractor : directRendering,
          stagingRootDir,
          visionService,
          usageLedger: local.usageLedger,
          persistWithVisualAssets: local.persistPdfImportWithVisualAssets,
          isAvailable: () => ({ available: true }),
        },
      });

      try {
        const admission = jobs.admit({
          mode: "hybrid",
          liveInferenceAuthorization: {
            authorized: true,
            purpose: `obs-p044-015-r2-${mode.name}`,
          },
        });
        expect(admission.kind).toBe("admitted");
        if (admission.kind !== "admitted") throw new Error("Expected admitted job");

        const admitted = admission.accept({
          fileName: `${mode.name}.pdf`,
          format: "pdf",
          content: twoTargetPdf,
        });
        const finalJob = await waitForTerminalJob(jobs, admitted.jobId);
        expect(finalJob.status, mode.name).toBe("completed");
        if (finalJob.status !== "completed") throw new Error("Expected completed job");

        // MUST process both visual targets (target 1 fails transiently with 503, target 2 recovers!).
        expect(capturedRequests, mode.name).toHaveLength(2);
        expect(emitted, mode.name).toHaveLength(1);
        expect(emitted[0]!.httpStatus, mode.name).toBe(503);
        expect(emitted[0]!.providerStatus, mode.name).toBeNull();
        expect(emitted[0]!.failureCategory, mode.name).toBe("provider-server-error");
        expect(emitted[0]!.failureSubtype, mode.name).toBe("provider-service-unavailable");

        const saved = local.repositories.sources.get(finalJob.sourceId)!.document;
        expect(SourceDocumentSchema.parse(saved).status, mode.name).toBe("partial");
        const aiTables = (saved.ingestion?.segmentEvidence ?? []).filter(
          (ev) => ev.origin === "ai" && ev.kind === "table",
        );
        expect(aiTables, mode.name).toHaveLength(1);
        expect(saved.ingestion?.unresolvedVisuals, mode.name).toHaveLength(1);
        const explanation = saved.ingestion?.unresolvedVisuals[0]?.explanation;
        expect(explanation, mode.name).toBe(
          "External visual extraction provider was temporarily unavailable; native content was preserved.",
        );
        expect(explanation?.toLowerCase(), mode.name).not.toContain("credential");

        const attempts = local.usageLedger.listForProspectiveSource(saved.id);
        expect(attempts, mode.name).toHaveLength(2);
        expect(attempts[0]!.outcomeCategory, mode.name).toBe("provider-error");
        expect(attempts[0]!.outcomeCategory, mode.name).not.toBe("auth-failure");
        expect(attempts[0]!.finalizedSourceId, mode.name).toBe(saved.id);
        expect(attempts[1]!.outcomeCategory, mode.name).toBe("validated-observation");
        expect(attempts[1]!.finalizedSourceId, mode.name).toBe(saved.id);

        observedSummaries.push({
          name: mode.name,
          requests: capturedRequests.length,
          aiTableCount: aiTables.length,
          unresolvedExplanation: explanation,
          firstOutcomeCategory: attempts[0]!.outcomeCategory,
        });
      } finally {
        await jobs.shutdown();
      }
    }

    // Ordinary 503, quoted-text 503, and plain-text 503 UNAUTHENTICATED produce equivalent behavior.
    for (const summary of observedSummaries.slice(1)) {
      expect(summary.requests).toBe(observedSummaries[0]!.requests);
      expect(summary.aiTableCount).toBe(observedSummaries[0]!.aiTableCount);
      expect(summary.unresolvedExplanation).toBe(observedSummaries[0]!.unresolvedExplanation);
      expect(summary.firstOutcomeCategory).toBe(observedSummaries[0]!.firstOutcomeCategory);
    }

    // Genuine structured HTTP 400 ErrorInfo(API_KEY_INVALID) MUST still halt after 1 request!
    capturedRequests = [];
    const authEmitted: VisionProviderFailureDiagnostic[] = [];
    loopbackHandler = (_req, res) => {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            code: 400,
            status: "INVALID_ARGUMENT",
            message: "API key not valid. Please pass a valid API key.",
            details: [
              {
                "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                reason: "API_KEY_INVALID",
                domain: "googleapis.com",
              },
            ],
          },
        }),
      );
    };
    const authGuard = new VisionExpenditureGuard({
      ledger: local.usageLedger,
      availableMonthlyBudgetMicroMyr: 20_000_000,
    });
    const authVision = new GeminiVisualExtractionService({
      liveEnabled: true,
      apiKey: SYNTHETIC_API_KEY,
      modelId: GEMINI_4_HYDROGEN_MODEL_ID,
      usdToMyrRate: 4.5,
      expenditureGuard: authGuard,
      testEndpointBaseUrl: loopbackBaseUrl,
      onProviderDiagnostic: (diag) => authEmitted.push(diag),
    });
    const authExtractor = renderingExtractor();
    const authJobs = new IngestionJobs({
      extractor: authExtractor,
      persist: local.persistPdfImport,
      hybrid: {
        extractor: authExtractor,
        stagingRootDir,
        visionService: authVision,
        usageLedger: local.usageLedger,
        persistWithVisualAssets: local.persistPdfImportWithVisualAssets,
        isAvailable: () => ({ available: true }),
      },
    });
    try {
      const admission = authJobs.admit({
        mode: "hybrid",
        liveInferenceAuthorization: {
          authorized: true,
          purpose: "obs-p044-015-r2-structured-auth-halt",
        },
      });
      expect(admission.kind).toBe("admitted");
      if (admission.kind !== "admitted") throw new Error("Expected admitted job");

      const admitted = admission.accept({
        fileName: "structured-auth-halt.pdf",
        format: "pdf",
        content: twoTargetPdf,
      });
      const finalJob = await waitForTerminalJob(authJobs, admitted.jobId);
      expect(finalJob.status).toBe("completed");
      if (finalJob.status !== "completed") throw new Error("Expected completed job");

      expect(capturedRequests).toHaveLength(1); // Halted before target 2!
      expect(authEmitted).toHaveLength(1);
      expect(authEmitted[0]!.httpStatus).toBe(400);
      expect(authEmitted[0]!.providerStatus).toBeNull();
      expect(authEmitted[0]!.failureCategory).toBe("auth-or-permission");
      expect(authEmitted[0]!.failureSubtype).toBe("credentials-invalid");

      const saved = local.repositories.sources.get(finalJob.sourceId)!.document;
      expect(saved.status).toBe("partial");
      expect(saved.ingestion?.unresolvedVisuals).toHaveLength(2);
      expect(saved.ingestion?.unresolvedVisuals[0]?.explanation).toBe(
        "External visual extraction failed because server credentials or access permissions were rejected.",
      );
      const attempts = local.usageLedger.listForProspectiveSource(saved.id);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]!.outcomeCategory).toBe("auth-failure");
      expect(attempts[0]!.finalizedSourceId).toBe(saved.id);
      expect(readdirSync(stagingRootDir)).toEqual([]);
    } finally {
      await authJobs.shutdown();
    }
  });
});
