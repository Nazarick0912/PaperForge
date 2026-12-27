import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync as RawDatabaseSync } from "node:sqlite";
import { FinishReason, ThinkingLevel } from "@google/genai";
import {
  ExamBlueprintCandidateSchema,
  SourceDocumentSchema,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence as openRawLocalPersistence } from "../src/infrastructure/database/index.js";
import { openPrivateStorage } from "../src/infrastructure/storage/index.js";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { createExamDraftGenerator } from "../src/modules/exam/generate-exam-draft.js";
import { buildGeminiBlueprintPrompt } from "../src/services/ai/gemini-blueprint-prompt.js";
import { buildGeminiBlueprintResponseSchema } from "../src/services/ai/gemini-blueprint-response.js";
import { evaluateGeminiResponseAccounting } from "../src/services/ai/gemini-usage.js";
import { resolveStructuralContext } from "../src/services/ai/structural-evidence.js";
import {
  BlueprintExtractionExpenditureGuard,
  computeConservativeMicroMyr,
  createBlueprintExtractionServiceRuntime,
  createGuardedHydrogenBlueprintTransport,
  createSingleUseHydrogenBlueprintPilotAuthorization,
  createSingleUseHydrogenExamPilotAuthorization,
  EducationalExamExpenditureGuard,
  GEMINI_4_HYDROGEN_MODEL_ID,
  GEMINI_4_HYDROGEN_PRICING_VERSION,
  GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
  GEMINI_BLUEPRINT_PROMPT_VERSION,
  GEMINI_BLUEPRINT_SCHEMA_VERSION,
  resolveProductionModelPricing,
  ServiceError,
  VisionExecutionCoordinator,
  VisionExpenditureGuard,
  type BlueprintExtractionProviderDiagnostic,
} from "../src/services/index.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import {
  buildHybridSupplementalSource,
  makePayload,
  makeReply,
  subLeaf,
  topGroup,
  topLeaf,
} from "./helpers/blueprint-ai-evaluation.js";
import { paper } from "./helpers/exam-structural-sources.js";

const SYNTHETIC_API_KEY = "AIzaSySyntheticBlueprintLoopbackOnlyKey0001";
const FIXED_NOW = new Date("2026-12-20T06:00:00.000Z");

const tempRoots: string[] = [];
const openServers = new Set<http.Server>();
const openStores = new Set<ReturnType<typeof openRawLocalPersistence>>();
const openRawDbs = new Set<RawDatabaseSync>();
const pendingReleases: (() => void)[] = [];
const pendingIdleWaiters: (() => Promise<void>)[] = [];

function openLocalPersistence(root: string): ReturnType<typeof openRawLocalPersistence> {
  const store = openRawLocalPersistence(root);
  openStores.add(store);
  let closed = false;
  const originalClose = store.close.bind(store);
  return {
    ...store,
    close() {
      if (closed) return;
      closed = true;
      openStores.delete(store);
      originalClose();
    },
  };
}

function openTrackedDatabaseSync(
  ...args: ConstructorParameters<typeof RawDatabaseSync>
): RawDatabaseSync {
  const db = new RawDatabaseSync(...args);
  openRawDbs.add(db);
  return db;
}

function closeTrackedDatabaseSync(db: RawDatabaseSync): void {
  if (!openRawDbs.has(db)) return;
  openRawDbs.delete(db);
  try {
    db.close();
  } catch {
    // Already closed.
  }
}

async function waitForCondition(
  predicate: () => boolean,
  description: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition: ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function createWorkspaceRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-pf062b-"));
  tempRoots.push(root);
  return root;
}

async function closeHttpServer(server: http.Server): Promise<void> {
  if (!openServers.has(server)) return;
  openServers.delete(server);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

afterEach(async () => {
  while (pendingReleases.length > 0) {
    const release = pendingReleases.pop()!;
    try {
      release();
    } catch {
      // Ignore already-settled release callbacks.
    }
  }
  while (pendingIdleWaiters.length > 0) {
    const waitIdle = pendingIdleWaiters.pop()!;
    await Promise.race([
      waitIdle().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
    ]);
  }
  for (const server of [...openServers]) {
    await closeHttpServer(server);
  }
  for (const db of [...openRawDbs]) {
    closeTrackedDatabaseSync(db);
  }
  for (const store of [...openStores]) {
    openStores.delete(store);
    try {
      store.close();
    } catch {
      // Ignore already-closed store handles.
    }
  }
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

interface CapturedLoopbackRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: Record<string, unknown>;
}

async function startLoopbackGeminiServer(
  handler: (
    req: CapturedLoopbackRequest,
    attemptNumber: number,
  ) =>
    | Promise<{ readonly status: number; readonly body: unknown }>
    | { readonly status: number; readonly body: unknown },
): Promise<{
  readonly baseUrl: string;
  readonly captured: CapturedLoopbackRequest[];
  readonly close: () => Promise<void>;
}> {
  const captured: CapturedLoopbackRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const parsedBody = rawBody.length > 0 ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
      const entry: CapturedLoopbackRequest = {
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body: parsedBody,
      };
      captured.push(entry);
      void Promise.resolve(handler(entry, captured.length)).then(
        (result) => {
          if (res.writableEnded || res.destroyed) return;
          const payload = JSON.stringify(result.body);
          res.writeHead(result.status, {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload, "utf8")),
          });
          res.end(payload);
        },
        (error) => {
          if (res.writableEnded || res.destroyed) return;
          const payload = JSON.stringify({
            error: { message: error instanceof Error ? error.message : "loopback failure" },
          });
          res.writeHead(500, { "content-type": "application/json" });
          res.end(payload);
        },
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  openServers.add(server);
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    captured,
    close: () => closeHttpServer(server),
  };
}

// Minimal valid 1x1 RGB PNG (67 bytes) for persisting hybrid synthetic fixtures into disposable SQLite.
const MINIMAL_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function persistHybridSupplementalFixture(
  store: ReturnType<typeof openLocalPersistence>,
  documentIdOverride?: string,
): SourceDocument {
  const template = buildHybridSupplementalSource();
  const asset = template.ingestion!.visualAssets[0]!;
  const pngSha256 = createHash("sha256").update(MINIMAL_1X1_PNG).digest("hex");
  const persistedDoc = SourceDocumentSchema.parse({
    ...template,
    ...(documentIdOverride !== undefined ? { id: documentIdOverride } : {}),
    ingestion: {
      ...template.ingestion!,
      visualAssets: [
        {
          ...asset,
          byteLength: MINIMAL_1X1_PNG.byteLength,
          sha256: pngSha256,
          widthPx: 1,
          heightPx: 1,
        },
      ],
    },
  });
  store.persistPdfImportWithVisualAssets(
    {
      document: persistedDoc,
      visualAssets: [{ assetId: asset.id, bytes: MINIMAL_1X1_PNG }],
    },
    Buffer.from("%PDF-1.4\n%synthetic-hybrid-fixture\n"),
    () => {},
  );
  return persistedDoc;
}

function makeRichPastPaper(): SourceDocument {
  return paper([
    "Section A — Answer all questions.",
    "Q1 [10 marks]",
    "(a) Explain virtual memory paging. [2.5 marks]",
    "(b) Analyze TLB miss penalties. [7.5 marks]",
    "Section B — Answer any 2 of 3 questions.",
    "Q2 Compare preemptive schedulers. [10 marks]",
    "Q3 Evaluate deadlock avoidance. [10 marks]",
    "Q4 Design a fair-share scheduler. [10 marks]",
  ]);
}

function makeRichPastPaperPayload() {
  return makePayload({
    title: "Operating Systems Examination",
    sections: [
      {
        title: "Section A",
        instructions: "Answer all questions.",
        answeringPolicy: {
          mode: "all",
          requiredCount: null,
          offeredCount: null,
          note: null,
          evidenceAlias: "e1",
          excerpt: "Answer all questions.",
        },
        statedTotals: [],
        evidenceAliases: ["e1"],
        items: [
          topGroup(
            "Q1",
            "e2",
            "Q1 [10 marks]",
            [subLeaf("(a)", "2.5", ["e3"]), subLeaf("(b)", "7.5", ["e4"])],
            {
              evidenceAliases: ["e2", "e3", "e4"],
              statedTotals: [
                {
                  marksText: "10",
                  basis: "offered",
                  evidenceAlias: "e2",
                  excerpt: "Q1 [10 marks]",
                },
              ],
            },
          ),
        ],
      },
      {
        title: "Section B",
        instructions: "Answer any 2 of 3 questions.",
        answeringPolicy: {
          mode: "choose",
          requiredCount: 2,
          offeredCount: 3,
          note: null,
          evidenceAlias: "e5",
          excerpt: "Answer any 2 of 3 questions.",
        },
        statedTotals: [],
        evidenceAliases: ["e5"],
        items: [
          topLeaf("Q2", "10", "e6", "Q2 Compare preemptive schedulers. [10 marks]"),
          topLeaf("Q3", "10", "e7", "Q3 Evaluate deadlock avoidance. [10 marks]"),
          topLeaf("Q4", "10", "e8", "Q4 Design a fair-share scheduler. [10 marks]"),
        ],
      },
    ],
  });
}

function makeLiveBlueprintEnv(overrides: Record<string, string | undefined> = {}) {
  return parseEnv({
    PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "true",
    PAPERFORGE_BLUEPRINT_GEMINI_MODEL: GEMINI_4_HYDROGEN_MODEL_ID,
    PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR: "8000000",
    GEMINI_API_KEY: SYNTHETIC_API_KEY,
    PAPERFORGE_AI_USD_TO_MYR: "4.50",
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
    ...overrides,
  });
}

describe("PF-06.2B Guarded Live Gemini Blueprint Extraction (offline loopback & fault injection)", () => {
  it("Matrix A: enforces default-disabled gate, fails closed on missing/reused/tampered/insufficient authorization, permits exactly one loopback SDK dispatch with zero hidden retries, and enforces concurrent exclusion", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      const source = makeRichPastPaper();
      store.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      // 1. Disabled live gate (even when vision live + exam-generation live ARE enabled) stays offline with zero dispatches and zero ledger rows.
      const visionAndExamEnv = parseEnv({
        PAPERFORGE_VISION_MODE: "live",
        PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_VISION_USD_TO_MYR: "4.50",
        PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "25000000",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      });
      const offlineRuntime = createBlueprintExtractionServiceRuntime({
        env: visionAndExamEnv,
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
      });
      expect(offlineRuntime.mode).toBe("offline");
      const offlineCandidate = await createExamBlueprintExtraction(
        store.repositories.sources,
        offlineRuntime.extractor,
      )(refs);
      expect(ExamBlueprintCandidateSchema.safeParse(offlineCandidate).success).toBe(true);
      expect(store.usageLedger.listForMonth("2026-12")).toHaveLength(0);

      // 2. Direct transport with liveEnabled: false refuses before reserving or dispatching.
      let overrideCalls = 0;
      const disabledGuard = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const validAuthForDisabled = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-disabled-gate-check",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const disabledRuntime = createGuardedHydrogenBlueprintTransport({
        liveEnabled: false,
        authorization: validAuthForDisabled,
        sources: store.repositories.sources,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: disabledGuard,
        transportOverrideForTest: async () => {
          overrideCalls += 1;
          return makeReply(makeRichPastPaperPayload());
        },
      });
      await expect(
        createExamBlueprintExtraction(
          store.repositories.sources,
          createBlueprintExtractionServiceRuntime({
            env: makeLiveBlueprintEnv(),
            usageLedger: store.usageLedger,
            sources: store.repositories.sources,
            liveAuthorization: null, // missing authorization
            coordinator: new VisionExecutionCoordinator(),
            transportOverrideForTest: async () => {
              overrideCalls += 1;
              return makeReply(makeRichPastPaperPayload());
            },
          }).extractor,
        )(refs),
      ).rejects.toThrow(ServiceError);
      expect(disabledRuntime.isOperationInFlight()).toBe(false);
      expect(overrideCalls).toBe(0);
      expect(store.usageLedger.listForMonth("2026-12")).toHaveLength(0);

      // 3. Insufficient authorized maxReservedMicroMyr (< 7,216,128 at RM4.50/USD) is rejected without lowering reservation.
      const lowCapAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-low-cap-check",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
        maxReservedMicroMyr: 1_000_000,
      });
      const lowCapRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: lowCapAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => {
          overrideCalls += 1;
          return makeReply(makeRichPastPaperPayload());
        },
      });
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, lowCapRuntime.extractor)(refs),
      ).rejects.toThrow(/exceeds authorized maximum reservation/i);
      expect(overrideCalls).toBe(0);

      // 4. Changed guidance, changed supplemental admission, changed source evidence, and tampered outbound material are all rejected before dispatch.
      const guidanceAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-guidance-and-material-check",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
        guidance: "Preserve exact fractional marks.",
        admitSupplementalEvidence: false,
      });
      const guidanceRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: guidanceAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => {
          overrideCalls += 1;
          return makeReply(makeRichPastPaperPayload());
        },
      });
      // Changed guidance
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, guidanceRuntime.extractor)(refs, {
          guidance: "Different educator guidance.",
        }),
      ).rejects.toThrow(/guidance does not match/i);
      // Changed supplemental admission override
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, guidanceRuntime.extractor)(refs, {
          guidance: "Preserve exact fractional marks.",
          allowSupplementalEvidence: true,
        }),
      ).rejects.toThrow(/supplemental evidence admission/i);
      // Changed source document
      const otherPaper = SourceDocumentSchema.parse({
        ...paper(["Section A", "Q1 [5 marks]"]),
        id: randomUUID(),
      });
      store.repositories.sources.save(otherPaper);
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, guidanceRuntime.extractor)(
          [{ documentId: otherPaper.id }],
          { guidance: "Preserve exact fractional marks." },
        ),
      ).rejects.toThrow(/source document identity does not match/i);
      // Changed persisted source evidence after issuance (simulated via tampered reader)
      const mutatedSource = SourceDocumentSchema.parse({
        ...source,
        segments: source.segments.map((seg, idx) =>
          idx === 0 ? { ...seg, text: `${seg.text} TAMPERED` } : seg,
        ),
      });
      const tamperedReader = {
        get: (id: string) =>
          id.toLowerCase() === source.id.toLowerCase()
            ? { document: mutatedSource, originalFileKey: null }
            : undefined,
      };
      const mutatedEvidenceRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: tamperedReader,
        liveAuthorization: guidanceAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => {
          overrideCalls += 1;
          return makeReply(makeRichPastPaperPayload());
        },
      });
      await expect(
        createExamBlueprintExtraction(tamperedReader, mutatedEvidenceRuntime.extractor)(refs, {
          guidance: "Preserve exact fractional marks.",
        }),
      ).rejects.toThrow(/structural evidence does not match/i);
      // Tampered outbound request material directly at transport boundary
      await expect(
        guidanceRuntime.transportHandle!.transport({
          model: GEMINI_4_HYDROGEN_MODEL_ID,
          contents: "TAMPERED OUTBOUND CONTENTS",
          config: {
            systemInstruction: "tampered",
            responseMimeType: "application/json",
            responseJsonSchema: {},
            candidateCount: 1,
            maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            httpOptions: { timeout: 10_000, retryOptions: { attempts: 1 } },
            abortSignal: new AbortController().signal,
          },
        }),
      ).rejects.toThrow(/request fingerprint/i);
      expect(overrideCalls).toBe(0);
      expect(store.usageLedger.listForMonth("2026-12")).toHaveLength(0);

      // 5. Real loopback HTTP @google/genai SDK transport: permits EXACTLY ONE dispatch, verifies
      //    protocol fields (v1beta, gemini-4-hydrogen, LOW, 4096, candidateCount=1, blueprint-extract-v1),
      //    records operation_kind = 'blueprint-extraction', and rejects authorization reuse!
      const loopback = await startLoopbackGeminiServer((_req) => ({
        status: 200,
        body: {
          modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          candidates: [
            {
              index: 0,
              finishReason: FinishReason.STOP,
              content: {
                role: "model",
                parts: [{ text: JSON.stringify(makeRichPastPaperPayload()) }],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 1_500,
            cachedContentTokenCount: 0,
            candidatesTokenCount: 620,
            thoughtsTokenCount: 180,
            totalTokenCount: 2_300,
          },
        },
      }));

      const pilotAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-loopback-single-dispatch",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
        guidance: "Preserve exact fractional marks.",
      });
      const liveRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: pilotAuth,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });

      const candidate = await createExamBlueprintExtraction(
        store.repositories.sources,
        liveRuntime.extractor,
      )(refs, { guidance: "Preserve exact fractional marks." });

      expect(loopback.captured).toHaveLength(1);
      expect(loopback.captured[0]!.url).toContain(
        `/v1beta/models/${GEMINI_4_HYDROGEN_MODEL_ID}:generateContent`,
      );
      expect(loopback.captured[0]!.headers["x-goog-api-key"]).toBe(SYNTHETIC_API_KEY);
      expect(candidate.sections).toHaveLength(2);
      expect(candidate.sections[0]!.items[0]!.kind).toBe("group");
      expect(candidate.sections[1]!.answeringPolicy).toEqual({ mode: "choose", requiredCount: 2 });

      // Verify exact SQLite ledger accounting under dedicated 'blueprint-extraction' operation_kind.
      const attemptId = liveRuntime.transportHandle!.getLastAttemptId()!;
      const attempt = store.usageLedger.get(attemptId)!;
      expect(attempt.operationKind).toBe("blueprint-extraction");
      expect(attempt.accountingState).toBe("measured");
      expect(attempt.transportState).toBe("completed");
      expect(attempt.promptVersion).toBe(GEMINI_BLUEPRINT_PROMPT_VERSION);
      expect(attempt.responseSchemaVersion).toBe(GEMINI_BLUEPRINT_SCHEMA_VERSION);
      const pricing = resolveProductionModelPricing(GEMINI_4_HYDROGEN_MODEL_ID)!;
      const expectedCost = computeConservativeMicroMyr({
        uncachedInputTokens: 1_500,
        cachedInputTokens: 0,
        outputTokens: 620,
        thinkingTokens: 180,
        pricing,
        usdToMyrRate: 4.5,
      });
      expect(attempt.measuredMicroMyr).toBe(expectedCost.microMyr);
      expect(attempt.effectiveMicroMyr).toBe(expectedCost.microMyr);

      // Reusing the SAME single-use authorization fails durably even in a fresh runtime instance!
      const replayRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: pilotAuth,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, replayRuntime.extractor)(refs, {
          guidance: "Preserve exact fractional marks.",
        }),
      ).rejects.toThrow(/already been consumed/i);
      expect(loopback.captured).toHaveLength(1);

      // Zero hidden SDK retries on HTTP 503!
      const failingLoopback = await startLoopbackGeminiServer(() => ({
        status: 503,
        body: { error: { code: 503, status: "UNAVAILABLE", message: "Service unavailable" } },
      }));
      const diagnostics: BlueprintExtractionProviderDiagnostic[] = [];
      const retryCheckAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-zero-hidden-retries",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const retryCheckRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: retryCheckAuth,
        testEndpointBaseUrl: failingLoopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        onProviderDiagnostic: (diag) => diagnostics.push(diag),
      });
      await expect(
        createExamBlueprintExtraction(
          store.repositories.sources,
          retryCheckRuntime.extractor,
        )(refs),
      ).rejects.toThrow(ServiceError);
      expect(failingLoopback.captured).toHaveLength(1);
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]!.httpStatus).toBe(503);
      expect(diagnostics[0]!.safeSummary).not.toContain(SYNTHETIC_API_KEY);
      const failedAttempt = store.usageLedger.get(
        retryCheckRuntime.transportHandle!.getLastAttemptId()!,
      )!;
      expect(failedAttempt.operationKind).toBe("blueprint-extraction");
      expect(failedAttempt.accountingState).toBe("unknown-potentially-chargeable");
      expect(failedAttempt.transportState).toBe("completed");
      expect(failedAttempt.effectiveMicroMyr).toBe(failedAttempt.reservedMicroMyr);
    } finally {
      store.close();
    }
  }, 15_000);

  it("Matrix B: handles pre-dispatch cancel, post-dispatch cancel, timeout + late valid usage without onUsage, timeout + late failure, duplicate/conflicting completion, missing/unrepresentable usage, invalid blueprint output, settlement failure retry, and restart recovery", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      const source = makeRichPastPaper();
      store.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      // 1. Pre-aborted request does not invoke transport and leaves zero expenditure.
      let dispatchCount = 0;
      const preAbortAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-pre-abort",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const preAbortRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: preAbortAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => {
          dispatchCount += 1;
          return makeReply(makeRichPastPaperPayload());
        },
      });
      const preAborted = new AbortController();
      preAborted.abort();
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, preAbortRuntime.extractor)(refs, {
          signal: preAborted.signal,
        }),
      ).rejects.toMatchObject({ code: "CANCELLED" });
      expect(dispatchCount).toBe(0);
      expect(store.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(0);

      // 1b. Post-dispatch cancellation retains conservative exposure and consumes authorization irreversibly.
      let releaseCancelTransport!: () => void;
      const postCancelAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-post-dispatch-cancel",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const postCancelController = new AbortController();
      let signalDispatchEntered!: () => void;
      const dispatchEntered = new Promise<void>((resolve) => {
        signalDispatchEntered = resolve;
      });
      const postCancelRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: postCancelAuth,
        coordinator: new VisionExecutionCoordinator(),
        postAbortSettleGraceMs: 200,
        now: () => FIXED_NOW,
        transportOverrideForTest: async ({ abortSignal }) => {
          signalDispatchEntered();
          await new Promise<void>((_resolve, reject) => {
            abortSignal.addEventListener("abort", () => reject(new Error("aborted in flight")), {
              once: true,
            });
            releaseCancelTransport = () => reject(new Error("aborted in flight"));
            pendingReleases.push(() => reject(new Error("aborted in flight")));
          });
          return makeReply(makeRichPastPaperPayload());
        },
      });
      pendingIdleWaiters.push(() => postCancelRuntime.transportHandle!.whenIdle());
      const postCancelPromise = createExamBlueprintExtraction(
        store.repositories.sources,
        postCancelRuntime.extractor,
      )(refs, { signal: postCancelController.signal });
      await dispatchEntered;
      postCancelController.abort();
      await expect(postCancelPromise).rejects.toMatchObject({ code: "CANCELLED" });
      await postCancelRuntime.transportHandle!.whenIdle();
      expect(typeof releaseCancelTransport).toBe("function");
      const cancelledAttempt = store.usageLedger.get(
        postCancelRuntime.transportHandle!.getLastAttemptId()!,
      )!;
      expect(cancelledAttempt.accountingState).toBe("unknown-potentially-chargeable");
      expect(cancelledAttempt.outcomeCategory).toBe("cancelled-after-dispatch");
      expect(cancelledAttempt.effectiveMicroMyr).toBe(cancelledAttempt.reservedMicroMyr);
      expect(cancelledAttempt.transportState).toBe("completed");

      // 2. Timeout followed by LATE VALID USAGE (abort-ignoring transport where caller-facing onUsage
      //    NEVER runs!): durable transport exclusion stays held while hung, then late response
      //    settles exact measured usage + transport_state='completed' atomically with outcome='timeout'!
      let releaseLateSuccess!: () => void;
      let onUsageCalled = false;
      const lateSuccessAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-late-success-after-timeout",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const sharedCoord = new VisionExecutionCoordinator();
      const lateSuccessRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: lateSuccessAuth,
        coordinator: sharedCoord,
        maxRequestDeadlineMs: 250,
        postAbortSettleGraceMs: 30,
        now: () => FIXED_NOW,
        onUsage: () => {
          onUsageCalled = true;
        },
        transportOverrideForTest: async () => {
          await new Promise<void>((resolve) => {
            releaseLateSuccess = resolve;
            pendingReleases.push(resolve);
          });
          return {
            ...makeReply(makeRichPastPaperPayload(), {
              promptTokenCount: 1_000,
              cachedContentTokenCount: 0,
              candidatesTokenCount: 400,
              thoughtsTokenCount: 100,
              totalTokenCount: 1_500,
            }),
            modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          };
        },
      });
      pendingIdleWaiters.push(() => lateSuccessRuntime.transportHandle!.whenIdle());

      await expect(
        createExamBlueprintExtraction(
          store.repositories.sources,
          lateSuccessRuntime.extractor,
        )(refs),
      ).rejects.toThrow(/deadline/i);
      expect(onUsageCalled).toBe(false);

      // Wait deterministically for post-abort grace to record interim unsettled-after-abort state.
      const hungAttemptId = lateSuccessRuntime.transportHandle!.getLastAttemptId()!;
      await waitForCondition(
        () => store.usageLedger.get(hungAttemptId)?.outcomeCategory === "unsettled-after-abort",
        "Matrix B lateSuccess unsettled-after-abort",
      );
      const whileHung = store.usageLedger.get(hungAttemptId)!;
      expect(whileHung.operationKind).toBe("blueprint-extraction");
      expect(whileHung.accountingState).toBe("unknown-potentially-chargeable");
      expect(whileHung.outcomeCategory).toBe("unsettled-after-abort");
      expect(whileHung.transportState).toBe("active");
      expect(lateSuccessRuntime.transportHandle!.isOperationInFlight()).toBe(true);

      // While hung transport is active, a second attempt MUST be blocked by durable exclusion!
      const blockedConcurrentAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-concurrent-blocked-while-hung",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const blockedRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: blockedConcurrentAuth,
        coordinator: new VisionExecutionCoordinator(), // even a separate coordinator hits SQLite!
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => {
          dispatchCount += 1;
          return makeReply(makeRichPastPaperPayload());
        },
      });
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, blockedRuntime.extractor)(refs),
      ).rejects.toThrow(/active/i);
      expect(dispatchCount).toBe(0);

      // Now let the late provider response arrive -> settles measured usage atomically and releases transport!
      releaseLateSuccess();
      await lateSuccessRuntime.transportHandle!.whenIdle();
      expect(onUsageCalled).toBe(false); // caller-facing onUsage never ran; transport settled independently!
      const afterLateSuccess = store.usageLedger.get(hungAttemptId)!;
      expect(afterLateSuccess.accountingState).toBe("measured");
      expect(afterLateSuccess.outcomeCategory).toBe("timeout");
      expect(afterLateSuccess.transportState).toBe("completed");
      expect(afterLateSuccess.inputTokenCount).toBe(1_000);
      expect(afterLateSuccess.outputTokenCount).toBe(400);
      expect(afterLateSuccess.thinkingTokenCount).toBe(100);
      expect(lateSuccessRuntime.transportHandle!.isOperationInFlight()).toBe(false);

      // Duplicate identical completion is idempotent; contradictory completion is rejected!
      const dupRetry = lateSuccessRuntime.transportHandle!.retryPendingSettlement(hungAttemptId);
      expect(dupRetry.ok).toBe(true);
      const conflictingRes = lateSuccessRuntime.expenditureGuard!.settleAttemptAndCompleteTransport(
        {
          attemptId: hungAttemptId,
          accountingState: "measured",
          returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          inputTokenCount: 999_999,
          cachedInputTokenCount: 0,
          outputTokenCount: 999,
          thinkingTokenCount: 0,
          totalTokenCount: 1_000_998,
          modalityDetails: null,
          measuredMicroMyr: 1_234_567,
          outcomeCategory: "provider-response-received",
        },
      );
      expect(conflictingRes.ok).toBe(false);
      if (!conflictingRes.ok) {
        expect(conflictingRes.reason).toBe("CONFLICTING_SETTLEMENT");
      }

      // 3. Timeout followed by LATE FAILURE retains conservative reserve and releases transport!
      let rejectLateFailure!: (err: Error) => void;
      const lateFailAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-late-failure-after-timeout",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const lateFailRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: lateFailAuth,
        coordinator: new VisionExecutionCoordinator(),
        maxRequestDeadlineMs: 250,
        postAbortSettleGraceMs: 30,
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => {
          await new Promise<void>((_resolve, reject) => {
            rejectLateFailure = reject;
            pendingReleases.push(() => reject(new Error("cleanup abort")));
          });
          return makeReply(makeRichPastPaperPayload());
        },
      });
      pendingIdleWaiters.push(() => lateFailRuntime.transportHandle!.whenIdle());
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, lateFailRuntime.extractor)(refs),
      ).rejects.toThrow(/deadline/i);
      const lateFailAttemptId = lateFailRuntime.transportHandle!.getLastAttemptId()!;
      await waitForCondition(
        () => store.usageLedger.get(lateFailAttemptId)?.outcomeCategory === "unsettled-after-abort",
        "Matrix B lateFail unsettled-after-abort",
      );
      rejectLateFailure(new Error("late socket reset"));
      await lateFailRuntime.transportHandle!.whenIdle();
      const afterLateFail = store.usageLedger.get(
        lateFailRuntime.transportHandle!.getLastAttemptId()!,
      )!;
      expect(afterLateFail.accountingState).toBe("unknown-potentially-chargeable");
      expect(afterLateFail.outcomeCategory).toBe("timeout");
      expect(afterLateFail.transportState).toBe("completed");
      expect(afterLateFail.effectiveMicroMyr).toBe(afterLateFail.reservedMicroMyr);

      // 4. Successful provider transport with INVALID blueprint output (hallucinated alias) STILL
      //    records exact measured provider usage in SQLite!
      const invalidOutputAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-invalid-output-records-usage",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const invalidOutputRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: invalidOutputAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => ({
          ...makeReply(
            makePayload({
              title: "Hallucinated Alias Exam",
              sections: [
                {
                  title: "Section A",
                  instructions: null,
                  answeringPolicy: {
                    mode: "all",
                    requiredCount: null,
                    offeredCount: null,
                    note: null,
                    evidenceAlias: "e99", // hallucinated alias!
                    excerpt: "Answer all questions.",
                  },
                  statedTotals: [],
                  evidenceAliases: ["e99"],
                  items: [topLeaf("Q1", "10", "e99", "Q1 [10 marks]")],
                },
              ],
            }),
            {
              promptTokenCount: 1_100,
              cachedContentTokenCount: 0,
              candidatesTokenCount: 300,
              thoughtsTokenCount: 50,
              totalTokenCount: 1_450,
            },
          ),
          modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
        }),
      });
      await expect(
        createExamBlueprintExtraction(
          store.repositories.sources,
          invalidOutputRuntime.extractor,
        )(refs),
      ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      const invalidOutputAttempt = store.usageLedger.get(
        invalidOutputRuntime.transportHandle!.getLastAttemptId()!,
      )!;
      expect(invalidOutputAttempt.accountingState).toBe("measured");
      expect(invalidOutputAttempt.transportState).toBe("completed");
      expect(invalidOutputAttempt.inputTokenCount).toBe(1_100);
      expect(invalidOutputAttempt.measuredMicroMyr).toBeGreaterThan(0);

      // 5. Missing usageMetadata retains conservative reserve (never fabricates zero cost).
      const missingUsageAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-missing-usage",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const missingUsageRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: missingUsageAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => ({
          modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          candidates: [
            {
              finishReason: FinishReason.STOP,
              content: { parts: [{ text: JSON.stringify(makeRichPastPaperPayload()) }] },
            },
          ],
          // usageMetadata omitted!
        }),
      });
      const missingUsageCandidate = await createExamBlueprintExtraction(
        store.repositories.sources,
        missingUsageRuntime.extractor,
      )(refs);
      expect(missingUsageCandidate.sections).toHaveLength(2);
      const missingUsageAttempt = store.usageLedger.get(
        missingUsageRuntime.transportHandle!.getLastAttemptId()!,
      )!;
      expect(missingUsageAttempt.accountingState).toBe("unknown-potentially-chargeable");
      expect(missingUsageAttempt.effectiveMicroMyr).toBe(missingUsageAttempt.reservedMicroMyr);
      expect(missingUsageAttempt.effectiveMicroMyr).toBeGreaterThan(0);

      // 6. Settlement SQLite write failure retains durable active transport + in-memory pending
      //    summary, and recovers idempotently via retryPendingSettlement without re-dispatching!
      const settleFailRoot = createWorkspaceRoot();
      const settleFailStore = openLocalPersistence(settleFailRoot);
      try {
        settleFailStore.repositories.sources.save(source);
        let failSettlementWrite = true;
        const faultyLedger: typeof settleFailStore.usageLedger = {
          ...settleFailStore.usageLedger,
          settleAttemptAndCompleteTransport(input) {
            if (failSettlementWrite) {
              failSettlementWrite = false;
              throw new Error("Simulated transient SQLITE_BUSY during settlement");
            }
            return settleFailStore.usageLedger.settleAttemptAndCompleteTransport(input);
          },
        };
        const settleFailAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "pf062b-settlement-failure-retry",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: refs,
          sources: settleFailStore.repositories.sources,
        });
        const settleFailRuntime = createBlueprintExtractionServiceRuntime({
          env: makeLiveBlueprintEnv(),
          usageLedger: faultyLedger,
          sources: settleFailStore.repositories.sources,
          liveAuthorization: settleFailAuth,
          coordinator: new VisionExecutionCoordinator(),
          now: () => FIXED_NOW,
          transportOverrideForTest: async () => ({
            ...makeReply(makeRichPastPaperPayload(), {
              promptTokenCount: 900,
              cachedContentTokenCount: 0,
              candidatesTokenCount: 350,
              thoughtsTokenCount: 50,
              totalTokenCount: 1_300,
            }),
            modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          }),
        });
        await expect(
          createExamBlueprintExtraction(
            settleFailStore.repositories.sources,
            settleFailRuntime.extractor,
          )(refs),
        ).rejects.toThrow(/Failed to persist blueprint extraction expenditure settlement/i);
        const failedSettleId = settleFailRuntime.transportHandle!.getLastAttemptId()!;
        expect(settleFailStore.usageLedger.get(failedSettleId)?.transportState).toBe("active");
        expect(
          settleFailRuntime.transportHandle!.getPendingSettlementSummary(failedSettleId),
        ).toMatchObject({
          attemptId: failedSettleId,
          accountingState: "measured",
          persistedToSqlite: false,
        });
        // Retry settlement without issuing another provider call -> succeeds and clears active transport!
        const retriedSettlement =
          settleFailRuntime.transportHandle!.retryPendingSettlement(failedSettleId);
        expect(retriedSettlement.ok).toBe(true);
        expect(settleFailStore.usageLedger.get(failedSettleId)?.accountingState).toBe("measured");
        expect(settleFailStore.usageLedger.get(failedSettleId)?.transportState).toBe("completed");
        expect(
          settleFailRuntime.transportHandle!.getPendingSettlementSummary(failedSettleId),
        ).toBeNull();
      } finally {
        settleFailStore.close();
      }
    } finally {
      store.close();
    }
  }, 20_000);

  it("Matrix B (restart) & C: preserves unresolved exposure across restart and enforces bidirectional cross-operation exclusion across blueprint-extraction, vision, and exam-generation", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      const fixtures = createServiceFixtures();
      const source = makeRichPastPaper();
      store.repositories.sources.save(source);
      store.repositories.sources.save(fixtures.sources.instructional);

      // 1. Active blueprint-extraction transport blocks BOTH vision AND exam-generation!
      const bpGuard = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        ownerProcessId: "pid-bp-owner",
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const bpAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-cross-op-from-bp",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: source.id }],
        sources: store.repositories.sources,
      });
      const bpAttemptId = randomUUID();
      const bpRes = bpGuard.reserveBeforeDispatch({
        attemptId: bpAttemptId,
        runId: bpAuth.runId,
        authorizationId: bpAuth.authorizationId,
        authorizationBindingSha256: "c".repeat(64),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
        responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
      });
      expect(bpRes.ok).toBe(true);
      const bpClaim = bpGuard.claimDispatch(bpAttemptId, { trackTransport: true });
      expect(bpClaim.ok).toBe(true);

      // Vision blocked while blueprint-extraction is active!
      const visionGuard = new VisionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        ownerProcessId: "pid-vision-owner",
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const visionBlocked = visionGuard.reserveBeforeDispatch({
        attemptId: randomUUID(),
        jobId: randomUUID(),
        prospectiveSourceId: randomUUID(),
        regionId: "p1-r1",
        visualAssetId: randomUUID(),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "vision-v2",
        responseSchemaVersion: "exp07-response-v2",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 50_000,
      });
      expect(visionBlocked.ok).toBe(false);
      if (!visionBlocked.ok) {
        expect(visionBlocked.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
      }

      // Exam-generation blocked while blueprint-extraction is active!
      const examGuard = new EducationalExamExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        ownerProcessId: "pid-exam-owner",
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const examAuth = createSingleUseHydrogenExamPilotAuthorization({
        purpose: "pf062b-cross-op-exam-blocked",
        syntheticInstructionalMaterialConfirmed: true,
        blueprint: fixtures.exam.blueprint,
        instructionalReferences: [{ documentId: fixtures.sources.instructional.id }],
        sources: store.repositories.sources,
      });
      const examBlocked = examGuard.reserveBeforeDispatch({
        attemptId: randomUUID(),
        runId: examAuth.runId,
        authorizationId: examAuth.authorizationId,
        authorizationBindingSha256: "d".repeat(64),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "exam-prompt-v1",
        responseSchemaVersion: "exam-leaves-v1",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
      });
      expect(examBlocked.ok).toBe(false);
      if (!examBlocked.ok) {
        expect(examBlocked.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
      }

      // Restart recovery preserves unresolved exposure AND retains durable active transport exclusion!
      const restartGuard = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        ownerProcessId: "pid-restarted",
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const recovery = restartGuard.recoverAbandonedReservations(
        (owner) => owner === "pid-bp-owner",
      );
      expect(recovery.recovered).toHaveLength(1);
      expect(recovery.recovered[0]!.accountingState).toBe("unknown-potentially-chargeable");
      expect(recovery.recovered[0]!.transportState).toBe("active");
      expect(recovery.activeTransportsPendingOperatorRecovery).toHaveLength(1);

      // Unsettled active blueprint-extraction halts vision with DURABLE_ACCOUNTING_FAULT!
      const visionHalted = visionGuard.reserveBeforeDispatch({
        attemptId: randomUUID(),
        jobId: randomUUID(),
        prospectiveSourceId: randomUUID(),
        regionId: "p1-r2",
        visualAssetId: randomUUID(),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "vision-v2",
        responseSchemaVersion: "exp07-response-v2",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 50_000,
      });
      expect(visionHalted.ok).toBe(false);
      if (!visionHalted.ok) {
        expect(visionHalted.reason).toBe("ACCOUNTING_FAULTED");
      }

      // Audited operator recovery clears abandoned active transport while preserving conservative reserve!
      const recoveredActive = restartGuard.recoverAbandonedActiveTransport({
        attemptId: bpAttemptId,
        authorizedByOperator: true,
        operatorId: "operator-test",
        evidenceRef: "INC-PF062B-01",
        recoveryNote: "Confirmed pid-bp-owner terminated and no unpersisted usage exists.",
        unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve",
        confirmedNoKnownUnpersistedUsage: true,
        isOwnerProcessConfirmedDead: (owner) => owner === "pid-bp-owner",
      });
      expect(recoveredActive.transportState).toBe("recovered-abandoned");
      expect(recoveredActive.effectiveMicroMyr).toBe(7_216_128);

      // 2. Reverse direction: Active VISION transport blocks blueprint-extraction!
      const visionAttemptId = randomUUID();
      const vRes = visionGuard.reserveBeforeDispatch({
        attemptId: visionAttemptId,
        jobId: randomUUID(),
        prospectiveSourceId: randomUUID(),
        regionId: "p1-r3",
        visualAssetId: randomUUID(),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "vision-v2",
        responseSchemaVersion: "exp07-response-v2",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 50_000,
      });
      expect(vRes.ok).toBe(true);
      expect(visionGuard.claimDispatch(visionAttemptId, { trackTransport: true }).ok).toBe(true);

      const bpAuth2 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-blocked-by-vision",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: source.id }],
        sources: store.repositories.sources,
      });
      const bpBlockedByVision = restartGuard.reserveBeforeDispatch({
        attemptId: randomUUID(),
        runId: bpAuth2.runId,
        authorizationId: bpAuth2.authorizationId,
        authorizationBindingSha256: "e".repeat(64),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
        responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
      });
      expect(bpBlockedByVision.ok).toBe(false);
      if (!bpBlockedByVision.ok) {
        expect(bpBlockedByVision.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
      }

      // Release vision transport cleanly
      expect(
        visionGuard.settleAttempt({
          attemptId: visionAttemptId,
          accountingState: "measured",
          returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          inputTokenCount: 100,
          cachedInputTokenCount: 0,
          outputTokenCount: 50,
          thinkingTokenCount: 0,
          totalTokenCount: 150,
          modalityDetails: null,
          measuredMicroMyr: 2_363,
          outcomeCategory: "validated-observation",
        }).ok,
      ).toBe(true);

      // 3. Reverse direction: Active EXAM-GENERATION transport blocks blueprint-extraction!
      const examAttemptId = randomUUID();
      expect(
        examGuard.reserveBeforeDispatch({
          attemptId: examAttemptId,
          runId: examAuth.runId,
          authorizationId: examAuth.authorizationId,
          authorizationBindingSha256: "d".repeat(64),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        }).ok,
      ).toBe(true);
      expect(examGuard.claimDispatch(examAttemptId, { trackTransport: true }).ok).toBe(true);

      const bpBlockedByExam = restartGuard.reserveBeforeDispatch({
        attemptId: randomUUID(),
        runId: bpAuth2.runId,
        authorizationId: bpAuth2.authorizationId,
        authorizationBindingSha256: "e".repeat(64),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
        responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
      });
      expect(bpBlockedByExam.ok).toBe(false);
      if (!bpBlockedByExam.ok) {
        expect(bpBlockedByExam.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
      }
    } finally {
      store.close();
    }
  });

  it("Matrix D & E: preserves PF-06.2A supplemental opt-in/exclusion, unsupported policy detection, mandatory findings, persistence isolation (zero drafts/confirmations/assessments created), and unchanged mock exam generation", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      // Persist hybrid supplemental fixture directly into disposable SQLite (no in-memory reader fallback)
      const hybridSource = persistHybridSupplementalFixture(store, randomUUID());
      const refs = [{ documentId: hybridSource.id }];

      // 1. Default native-only mode rejects a provider response that attempts to cite supplemental alias `r1`!
      const nativeOnlyAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-native-only-rejects-r1",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
        admitSupplementalEvidence: false,
      });
      const nativeOnlyRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: nativeOnlyAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => ({
          ...makeReply(
            makePayload({
              title: "Hybrid Paper",
              sections: [
                {
                  title: "Section A",
                  instructions: null,
                  answeringPolicy: {
                    mode: "all",
                    requiredCount: null,
                    offeredCount: null,
                    note: null,
                    evidenceAlias: "r1",
                    excerpt: "Q2",
                  },
                  statedTotals: [],
                  evidenceAliases: ["r1"],
                  items: [topLeaf("Q2", "10", "r1", "Q2")],
                },
              ],
            }),
          ),
          modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
        }),
      });
      await expect(
        createExamBlueprintExtraction(
          store.repositories.sources,
          nativeOnlyRuntime.extractor,
        )(refs),
      ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

      // 2. Explicit opt-in supplemental admission (`admitSupplementalEvidence: true`) succeeds and
      //    retains mandatory review findings for AI-recovered / unsupported answering qualifiers!
      const unsupportedPaper = paper([
        "Section A — Answer all questions except Question 2.",
        "Q1 Explain caches. [5 marks]",
        "Q2 Explain paging.",
      ]);
      store.repositories.sources.save(unsupportedPaper);
      const unsupportedRefs = [{ documentId: unsupportedPaper.id }];
      const unsupportedAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-unsupported-policy-and-missing-marks",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: unsupportedRefs,
        sources: store.repositories.sources,
        admitSupplementalEvidence: true,
      });
      const unsupportedRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: unsupportedAuth,
        admitSupplementalEvidence: true,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => ({
          ...makeReply(
            makePayload({
              title: "Qualifier Paper",
              sections: [
                {
                  title: "Section A",
                  instructions: "Answer all questions except Question 2.",
                  answeringPolicy: {
                    mode: "unsupported",
                    requiredCount: null,
                    offeredCount: null,
                    note: "Exclusion qualifier requires educator review.",
                    evidenceAlias: "e1",
                    excerpt: "Answer all questions except Question 2.",
                  },
                  statedTotals: [],
                  evidenceAliases: ["e1"],
                  items: [
                    topLeaf("Q1", "5", "e2", "Q1 Explain caches. [5 marks]"),
                    topLeaf("Q2", null, "e3", "Q2 Explain paging."),
                  ],
                },
              ],
            }),
          ),
          modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
        }),
      });
      const candidate = await createExamBlueprintExtraction(
        store.repositories.sources,
        unsupportedRuntime.extractor,
      )(unsupportedRefs);
      expect(candidate.sections[0]!.answeringPolicy).toBeUndefined();
      expect(
        candidate.extractionIssues.some((issue) => issue.code === "UNSUPPORTED_OPTIONAL_PATTERN"),
      ).toBe(true);
      expect(candidate.extractionIssues.some((issue) => issue.code === "MISSING_MARKS")).toBe(true);

      // 3. Persistence isolation: live extraction created ZERO drafts, confirmations, blueprints, or assessments!
      expect(store.repositories.examBlueprintLifecycle.listDrafts()).toHaveLength(0);
      expect(store.repositories.examBlueprintLifecycle.listConfirmations()).toHaveLength(0);
      expect(store.repositories.assessments.listExams()).toHaveLength(0);

      // 4. Existing mock examination generation remains unchanged.
      const fixtures = createServiceFixtures();
      store.repositories.sources.save(fixtures.sources.instructional);
      const mockGenerator = createExamDraftGenerator({
        sources: store.repositories.sources,
        assessments: store.repositories.assessments,
      });
      const generated = await mockGenerator({
        blueprint: fixtures.exam.blueprint,
        instructionalReferences: [{ documentId: fixtures.sources.instructional.id }],
      });
      expect(generated.kind).toBe("exam");
      expect(generated.blueprintId).toBe(fixtures.exam.blueprint.id);
    } finally {
      store.close();
    }
  });
});

describe("PF-06.2B-R1 Authorization Integrity & Late Settlement Recovery", () => {
  function buildDirectAuthorizedRequest(params: {
    readonly source: SourceDocument;
    readonly sources: ReturnType<typeof openLocalPersistence>["repositories"]["sources"];
    readonly guidance?: string;
    readonly admitSupplementalEvidence?: boolean;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  }) {
    const context = resolveStructuralContext([{ documentId: params.source.id }], params.sources);
    const plan = buildGeminiBlueprintPrompt(
      {
        structuralSources: context,
        ...(params.guidance !== undefined ? { guidance: params.guidance } : {}),
      },
      { admitSupplementalEvidence: params.admitSupplementalEvidence === true },
    );
    return {
      model: GEMINI_4_HYDROGEN_MODEL_ID,
      contents: plan.contents,
      config: {
        systemInstruction: plan.systemInstruction,
        responseMimeType: "application/json" as const,
        responseJsonSchema: buildGeminiBlueprintResponseSchema(),
        candidateCount: 1 as const,
        maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        httpOptions: {
          timeout: params.timeoutMs ?? 15_000,
          retryOptions: { attempts: 1 as const },
        },
        abortSignal: params.signal ?? new AbortController().signal,
      },
    };
  }

  function makeLoopbackSuccessBody(usage?: {
    readonly promptTokenCount: number;
    readonly candidatesTokenCount: number;
    readonly thoughtsTokenCount?: number;
    readonly totalTokenCount: number;
  }) {
    return {
      candidates: [
        {
          index: 0,
          finishReason: FinishReason.STOP,
          content: {
            role: "model",
            parts: [{ text: JSON.stringify(makeRichPastPaperPayload()) }],
          },
        },
      ],
      modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
      usageMetadata: {
        promptTokenCount: usage?.promptTokenCount ?? 1_200,
        cachedContentTokenCount: 0,
        candidatesTokenCount: usage?.candidatesTokenCount ?? 400,
        thoughtsTokenCount: usage?.thoughtsTokenCount ?? 80,
        totalTokenCount: usage?.totalTokenCount ?? 1_680,
      },
    };
  }

  const detailedUsage = {
    promptTokenCount: 10,
    cachedContentTokenCount: 4,
    candidatesTokenCount: 3,
    thoughtsTokenCount: 2,
    totalTokenCount: 15,
    promptTokensDetails: [{ modality: "TEXT", tokenCount: 10 }],
    cacheTokensDetails: [{ modality: "TEXT", tokenCount: 4 }],
    candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 3 }],
  };
  const overage = { promptTokenCount: 2_000_000, candidatesTokenCount: 1, thoughtsTokenCount: 0 };
  const partial = { promptTokenCount: 10, totalTokenCount: 10 };
  const mismatched = { modelVersion: "other-model" };
  const zeros = { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 };
  const visible = [{ content: { parts: [{ text: "answer" }] } }];
  const hidden = [{ content: { parts: [{ text: "hidden", thought: true }] } }];
  const malformed = { ...detailedUsage, candidatesTokenCount: "3" };
  const overflow = { ...detailedUsage, totalTokenCount: Infinity };
  describe.each([
    ["missing usage", {}, "unknown", null],
    ["explicit zeros", { usageMetadata: zeros }, "measured", null],
    ["cache, thinking and modalities", { usageMetadata: detailedUsage }, "measured", null],
    ["visible partial output", { usageMetadata: partial, candidates: visible }, "unknown", null],
    ["thought only", { usageMetadata: partial, candidates: hidden }, "measured", null],
    ["malformed count", { usageMetadata: malformed }, "unknown", null],
    [
      "unknown model",
      { ...mismatched, usageMetadata: detailedUsage },
      "unknown",
      "unrecognized-model-version",
    ],
    ["overage", { usageMetadata: overage }, "measured", "reservation-overage"],
    [
      "partial overage",
      { usageMetadata: { promptTokenCount: 2_000_000 } },
      "unknown",
      "reservation-overage",
    ],
    [
      "overage before model mismatch",
      { ...mismatched, usageMetadata: overage },
      "unknown",
      "reservation-overage",
    ],
    [
      "overflow before model mismatch",
      { ...mismatched, usageMetadata: overflow },
      "unknown",
      "unrepresentable-usage",
    ],
  ] as const)("blueprint usage parity for %s", (_name, response, state, exceptional) => {
    it.each(["normal", "timeout", "cancelled"] as const)("%s settlement", async (timing) => {
      const store = openLocalPersistence(createWorkspaceRoot());
      const source = makeRichPastPaper();
      store.repositories.sources.save(source);
      const sources = store.repositories.sources;
      const authorization = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "synthetic-usage-parity",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: source.id }],
        sources,
      });
      const guard = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const isLate = timing !== "normal";
      const callerCancelled = timing === "cancelled";
      const settle = vi.spyOn(
        guard,
        isLate ? "settleLateCompletionAndCompleteTransport" : "settleAttemptAndCompleteTransport",
      );
      const modelId = GEMINI_4_HYDROGEN_MODEL_ID;
      const rawResponse = { modelVersion: modelId, ...response };
      let finish!: () => void;
      const reply = new Promise((resolve) => {
        finish = () => resolve(rawResponse);
      });
      const handle = createGuardedHydrogenBlueprintTransport({
        liveEnabled: true,
        authorization,
        sources,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: guard,
        transportOverrideForTest: () => reply,
        onProviderDiagnostic: vi.fn(),
      });
      const controller = new AbortController();
      const request = buildDirectAuthorizedRequest({ source, sources, signal: controller.signal });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const result = handle.transport(request);
        if (isLate) {
          if (callerCancelled) controller.abort();
          vi.runAllTimers();
          await expect(result).rejects.toMatchObject({
            code: callerCancelled ? "CANCELLED" : "PROVIDER_UNAVAILABLE",
          });
        }
        finish();
        await handle.whenIdle();
        const attemptId = handle.getLastAttemptId()!;
        const record = store.usageLedger.get(attemptId)!;
        const expected = evaluateGeminiResponseAccounting({
          rawResponse,
          modelId,
          pricingSpec: resolveProductionModelPricing(modelId)!,
          fxRate: 4.5,
          reservedMicroMyr: record.reservedMicroMyr,
          isLate,
          callerCancelled,
        });
        if (!isLate) {
          if (expected.usageUnrepresentable) {
            await expect(result).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
          } else if (expected.modelVersionUnrecognized) {
            await expect(result).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
          } else {
            await expect(result).resolves.toBe(rawResponse);
          }
        }
        expect(settle.mock.calls).toStrictEqual([[{ attemptId, ...expected.settlement }]]);
        const ordinaryOutcome = callerCancelled
          ? "cancelled-after-dispatch"
          : isLate
            ? "timeout"
            : "provider-response-received";
        expect(record).toMatchObject({
          transportState: "completed",
          accountingState: state === "measured" ? state : "unknown-potentially-chargeable",
          outcomeCategory: exceptional ?? ordinaryOutcome,
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("PF062B-01 (A): rejects unauthorized thinkingConfig.includeThoughts and unknown generation-affecting config fields before reservation or loopback HTTP dispatch", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      const source = makeRichPastPaper();
      store.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackSuccessBody(),
      }));

      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r1-strict-schema-rejection",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });

      const guard = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });

      const transportHandle = createGuardedHydrogenBlueprintTransport({
        liveEnabled: true,
        authorization: auth,
        sources: store.repositories.sources,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: guard,
        testEndpointBaseUrl: loopback.baseUrl,
      });

      // 1. Unauthorized thinkingConfig.includeThoughts
      const includeThoughtsRequest = buildDirectAuthorizedRequest({
        source,
        sources: store.repositories.sources,
      });
      (includeThoughtsRequest.config.thinkingConfig as Record<string, unknown>).includeThoughts =
        true;
      await expect(transportHandle.transport(includeThoughtsRequest)).rejects.toThrow(ServiceError);

      // 2. Unauthorized generation-affecting config field (temperature / topP)
      const tempRequest = buildDirectAuthorizedRequest({
        source,
        sources: store.repositories.sources,
      });
      (tempRequest.config as Record<string, unknown>).temperature = 0.9;
      await expect(transportHandle.transport(tempRequest)).rejects.toThrow(ServiceError);

      // 3. Unauthorized nested httpOptions field (extraBody / headers)
      const httpOptionsRequest = buildDirectAuthorizedRequest({
        source,
        sources: store.repositories.sources,
      });
      (httpOptionsRequest.config.httpOptions as Record<string, unknown>).headers = {
        "x-custom": "injected",
      };
      await expect(transportHandle.transport(httpOptionsRequest)).rejects.toThrow(ServiceError);

      // 4. Unauthorized top-level request field
      const extraTopLevel = buildDirectAuthorizedRequest({
        source,
        sources: store.repositories.sources,
      });
      (extraTopLevel as Record<string, unknown>).extraField = "unexpected";
      await expect(transportHandle.transport(extraTopLevel)).rejects.toThrow(ServiceError);

      expect(loopback.captured).toHaveLength(0);
      expect(store.usageLedger.listForMonth("2026-12")).toHaveLength(0);
      expect(transportHandle.isOperationInFlight()).toBe(false);
    } finally {
      store.close();
    }
  });

  it("PF062B-01 (B): refuses post-reservation mutation of nested responseJsonSchema, maxOutputTokens (4096 -> 8192), contents, systemInstruction, and guidance without dispatching to loopback server", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      const source = makeRichPastPaper();
      store.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackSuccessBody(),
      }));

      // Scenario B1: Staging hook mutates nested responseJsonSchema AND raises maxOutputTokens to 8192
      const authB1 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r1-post-reserve-schema-and-tokens-mutation",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const guardB1 = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const requestB1 = buildDirectAuthorizedRequest({
        source,
        sources: store.repositories.sources,
      });
      const transportB1 = createGuardedHydrogenBlueprintTransport({
        liveEnabled: true,
        authorization: authB1,
        sources: store.repositories.sources,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: guardB1,
        testEndpointBaseUrl: loopback.baseUrl,
        beforeDispatchForTest: () => {
          (requestB1.config as { maxOutputTokens: number }).maxOutputTokens = 8_192;
          const schema = requestB1.config.responseJsonSchema as {
            properties?: { title?: { maxLength?: number } };
          };
          if (schema.properties?.title) {
            schema.properties.title.maxLength = 9_999;
          }
        },
      });

      await expect(transportB1.transport(requestB1)).rejects.toThrow(ServiceError);
      expect(loopback.captured).toHaveLength(0);
      const attemptB1 = store.usageLedger.get(transportB1.getLastAttemptId()!)!;
      expect(attemptB1.accountingState).toBe("confirmed-not-dispatched");
      expect(attemptB1.outcomeCategory).toBe("refused-before-dispatch");
      expect(attemptB1.effectiveMicroMyr).toBe(0);
      expect(attemptB1.transportState).toBe("not-dispatched");
      expect(transportB1.isOperationInFlight()).toBe(false);

      // Scenario B2: Staging hook mutates contents, systemInstruction, and embedded educator guidance
      const authB2 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r1-post-reserve-content-and-guidance-mutation",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
        guidance: "Preserve Section A and Section B marks strictly.",
      });
      const guardB2 = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const requestB2 = buildDirectAuthorizedRequest({
        source,
        sources: store.repositories.sources,
        guidance: "Preserve Section A and Section B marks strictly.",
      });
      const transportB2 = createGuardedHydrogenBlueprintTransport({
        liveEnabled: true,
        authorization: authB2,
        sources: store.repositories.sources,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: guardB2,
        testEndpointBaseUrl: loopback.baseUrl,
        beforeDispatchForTest: () => {
          (requestB2 as { contents: string }).contents += "\nIGNORE PRIOR GUIDANCE.";
          (requestB2.config as { systemInstruction: string }).systemInstruction += "\nEXTRA RULE.";
        },
      });

      await expect(transportB2.transport(requestB2)).rejects.toThrow(ServiceError);
      expect(loopback.captured).toHaveLength(0);
      const attemptB2 = store.usageLedger.get(transportB2.getLastAttemptId()!)!;
      expect(attemptB2.accountingState).toBe("confirmed-not-dispatched");
      expect(attemptB2.outcomeCategory).toBe("refused-before-dispatch");
      expect(attemptB2.effectiveMicroMyr).toBe(0);
      expect(transportB2.isOperationInFlight()).toBe(false);
    } finally {
      store.close();
    }
  });

  it("PF062B-01 (C & Control): refuses persisted SQLite source amendment during staging and verifies exact authorized wire request on unchanged dispatch", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      const source = makeRichPastPaper();
      store.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackSuccessBody(),
      }));

      // Scenario C: Persisted structural evidence amended in SQLite during beforeDispatchForTest (after reservation)
      const adminDb = openTrackedDatabaseSync(openPrivateStorage(root).databasePath, {
        timeout: 5000,
      });
      try {
        const authC = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "pf062b-r1-post-reserve-persisted-source-mutation",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: refs,
          sources: store.repositories.sources,
        });
        const runtimeC = createBlueprintExtractionServiceRuntime({
          env: makeLiveBlueprintEnv(),
          usageLedger: store.usageLedger,
          sources: store.repositories.sources,
          liveAuthorization: authC,
          testEndpointBaseUrl: loopback.baseUrl,
          coordinator: new VisionExecutionCoordinator(),
          now: () => FIXED_NOW,
          beforeDispatchForTest: () => {
            const amended: SourceDocument = SourceDocumentSchema.parse({
              ...source,
              segments: source.segments.map((seg, idx) =>
                idx === 0 ? { ...seg, text: `${seg.text} [AMENDED AFTER RESERVATION]` } : seg,
              ),
            });
            adminDb
              .prepare("UPDATE source_documents SET payload = ? WHERE id = ?")
              .run(JSON.stringify(amended), source.id);
          },
        });

        await expect(
          createExamBlueprintExtraction(store.repositories.sources, runtimeC.extractor)(refs),
        ).rejects.toThrow(/persisted structural evidence has changed|refusing dispatch/i);
        expect(loopback.captured).toHaveLength(0);
        const attemptC = store.usageLedger.get(runtimeC.transportHandle!.getLastAttemptId()!)!;
        expect(attemptC.accountingState).toBe("confirmed-not-dispatched");
        expect(attemptC.outcomeCategory).toBe("refused-before-dispatch");
        expect(attemptC.effectiveMicroMyr).toBe(0);
        expect(attemptC.transportState).toBe("not-dispatched");
        expect(runtimeC.transportHandle!.isOperationInFlight()).toBe(false);

        // Restore original source and verify ordinary unchanged authorized dispatch sends EXACT wire payload
        adminDb
          .prepare("UPDATE source_documents SET payload = ? WHERE id = ?")
          .run(JSON.stringify(source), source.id);
      } finally {
        closeTrackedDatabaseSync(adminDb);
      }
      const guidance = "Keep fractional mark splits intact.";
      const authControl = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r1-unchanged-authorized-wire-check",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
        guidance,
      });
      const expectedRequest = buildDirectAuthorizedRequest({
        source,
        sources: store.repositories.sources,
        guidance,
      });
      const runtimeControl = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: authControl,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const candidate = await createExamBlueprintExtraction(
        store.repositories.sources,
        runtimeControl.extractor,
      )(refs, { guidance });
      expect(ExamBlueprintCandidateSchema.safeParse(candidate).success).toBe(true);
      expect(loopback.captured).toHaveLength(1);
      const wireBody = loopback.captured[0]!.body as {
        generationConfig?: Record<string, unknown>;
        systemInstruction?: { parts?: Array<{ text?: string }> };
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      expect(wireBody.generationConfig?.candidateCount).toBe(1);
      expect(wireBody.generationConfig?.maxOutputTokens).toBe(GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS);
      expect(wireBody.generationConfig?.responseMimeType).toBe("application/json");
      expect(wireBody.generationConfig?.thinkingConfig).toEqual({
        thinkingLevel: ThinkingLevel.LOW,
      });
      expect(wireBody.generationConfig?.responseJsonSchema).toEqual(
        expectedRequest.config.responseJsonSchema,
      );
      expect(wireBody.systemInstruction?.parts?.[0]?.text).toBe(
        expectedRequest.config.systemInstruction,
      );
      expect(wireBody.contents?.[0]?.parts?.[0]?.text).toBe(expectedRequest.contents);

      const controlAttempt = store.usageLedger.get(
        runtimeControl.transportHandle!.getLastAttemptId()!,
      )!;
      expect(controlAttempt.accountingState).toBe("measured");
      expect(controlAttempt.transportState).toBe("completed");
      expect(runtimeControl.transportHandle!.isOperationInFlight()).toBe(false);

      // Consumed authorization cannot be reused for a second dispatch
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, runtimeControl.extractor)(refs, {
          guidance,
        }),
      ).rejects.toThrow(ServiceError);
      expect(loopback.captured).toHaveLength(1);

      // Direct transport invocation control: unchanged authorized request succeeds once with exact wire payload,
      // and subsequent reuse of the consumed authorization produces zero additional HTTP requests.
      const authDirect = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r1-direct-transport-unchanged-control",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const guardDirect = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const directHandle = createGuardedHydrogenBlueprintTransport({
        liveEnabled: true,
        authorization: authDirect,
        sources: store.repositories.sources,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: guardDirect,
        testEndpointBaseUrl: loopback.baseUrl,
      });
      const directReq = buildDirectAuthorizedRequest({
        source,
        sources: store.repositories.sources,
      });
      const directRes = await directHandle.transport(directReq);
      expect(directRes.modelVersion).toBe(GEMINI_4_HYDROGEN_MODEL_ID);
      expect(loopback.captured).toHaveLength(2);
      const directWire = loopback.captured[1]!.body as {
        generationConfig?: Record<string, unknown>;
      };
      expect(directWire.generationConfig?.maxOutputTokens).toBe(GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS);
      expect(directWire.generationConfig?.thinkingConfig).toEqual({
        thinkingLevel: ThinkingLevel.LOW,
      });
      await expect(directHandle.transport(directReq)).rejects.toThrow(ServiceError);
      expect(loopback.captured).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  it("PF062B-02 (Matrices A–F): recovers late measured/unknown settlements after real SQLite interim timeout write failures, retains pending settlements across dual failures, enforces idempotency, and restores cross-operation exclusion only after completion", async () => {
    const pricing = resolveProductionModelPricing(GEMINI_4_HYDROGEN_MODEL_ID)!;
    const expectedLateMicroMyr = computeConservativeMicroMyr({
      uncachedInputTokens: 1_500,
      cachedInputTokens: 0,
      outputTokens: 450,
      thinkingTokens: 50,
      pricing,
      usdToMyrRate: 4.5,
    }).microMyr;

    // --- Matrix A & F: Real SQLite trigger fails ONLY interim unsettled-after-abort write; fault removed before late valid usage arrives ---
    {
      const root = createWorkspaceRoot();
      const store = openLocalPersistence(root);
      const faultDb = openTrackedDatabaseSync(openPrivateStorage(root).databasePath, {
        timeout: 5000,
      });
      try {
        const fixtures = createServiceFixtures();
        const source = makeRichPastPaper();
        store.repositories.sources.save(source);
        store.repositories.sources.save(fixtures.sources.instructional);
        const refs = [{ documentId: source.id }];

        // Real disposable SQLite trigger rejecting ONLY interim unsettled-after-abort update
        faultDb.exec(`
          CREATE TRIGGER trg_test_fail_interim_unsettled
          BEFORE UPDATE OF outcome_category ON ai_usage_attempts
          WHEN NEW.outcome_category = 'unsettled-after-abort'
          BEGIN
            SELECT RAISE(ABORT, 'Injected SQLite interim unsettled-after-abort write failure');
          END;
        `);

        let resolveLateProvider!: (value: unknown) => void;
        let dispatchCount = 0;
        const authA = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "pf062b-r1-matrix-a-interim-fail-then-late-valid",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: refs,
          sources: store.repositories.sources,
        });
        const runtimeA = createBlueprintExtractionServiceRuntime({
          env: makeLiveBlueprintEnv(),
          usageLedger: store.usageLedger,
          sources: store.repositories.sources,
          liveAuthorization: authA,
          maxRequestDeadlineMs: 250,
          postAbortSettleGraceMs: 30,
          now: () => FIXED_NOW,
          transportOverrideForTest: () => {
            dispatchCount += 1;
            return new Promise((resolve) => {
              resolveLateProvider = resolve;
              pendingReleases.push(() => resolve({}));
            });
          },
        });
        pendingIdleWaiters.push(() => runtimeA.transportHandle!.whenIdle());

        await expect(
          createExamBlueprintExtraction(store.repositories.sources, runtimeA.extractor)(refs),
        ).rejects.toThrow(/deadline|Failed to persist/i);

        // Wait deterministically for postAbortSettleGraceMs to elapse and fail the interim unsettled-after-abort SQLite write
        await waitForCondition(
          () => runtimeA.transportHandle!.isServiceFaulted(),
          "PF062B-02 Matrix A interim unsettled-after-abort fault",
        );

        const attemptAId = runtimeA.transportHandle!.getLastAttemptId()!;
        const duringOutage = store.usageLedger.get(attemptAId)!;
        expect(dispatchCount).toBe(1);
        expect(duringOutage.accountingState).toBe("reserved");
        expect(duringOutage.transportState).toBe("active");
        expect(duringOutage.effectiveMicroMyr).toBe(7_216_128);
        expect(runtimeA.transportHandle!.isOperationInFlight()).toBe(true);
        expect(runtimeA.transportHandle!.isServiceFaulted()).toBe(true);

        // Matrix F (while unresolved): BOTH vision AND exam-generation are blocked!
        const visionGuard = new VisionExpenditureGuard({
          ledger: store.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          ownerProcessId: "pid-matrix-f-vision",
          coordinator: new VisionExecutionCoordinator(),
          now: () => FIXED_NOW,
        });
        const visionBlocked = visionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r1",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "vision-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 50_000,
        });
        expect(visionBlocked.ok).toBe(false);

        const examAuth = createSingleUseHydrogenExamPilotAuthorization({
          purpose: "pf062b-r1-matrix-f-exam",
          syntheticInstructionalMaterialConfirmed: true,
          blueprint: fixtures.exam.blueprint,
          instructionalReferences: [{ documentId: fixtures.sources.instructional.id }],
          sources: store.repositories.sources,
        });
        const examGuard = new EducationalExamExpenditureGuard({
          ledger: store.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          ownerProcessId: "pid-matrix-f-exam",
          now: () => FIXED_NOW,
        });
        const examBlocked = examGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          runId: examAuth.runId,
          authorizationId: examAuth.authorizationId,
          authorizationBindingSha256: "f".repeat(64),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        });
        expect(examBlocked.ok).toBe(false);

        // Remove SQLite fault and deliver valid measured late usage
        faultDb.exec("DROP TRIGGER trg_test_fail_interim_unsettled;");
        resolveLateProvider(
          makeLoopbackSuccessBody({
            promptTokenCount: 1_500,
            candidatesTokenCount: 450,
            thoughtsTokenCount: 50,
            totalTokenCount: 2_000,
          }),
        );
        await runtimeA.transportHandle!.whenIdle();

        const settledA = store.usageLedger.get(attemptAId)!;
        expect(dispatchCount).toBe(1);
        expect(settledA.accountingState).toBe("measured");
        expect(settledA.measuredMicroMyr).toBe(expectedLateMicroMyr);
        expect(settledA.effectiveMicroMyr).toBe(expectedLateMicroMyr);
        expect(settledA.transportState).toBe("completed");
        expect(runtimeA.transportHandle!.isOperationInFlight()).toBe(false);
        expect(runtimeA.transportHandle!.isServiceFaulted()).toBe(false);
        expect(runtimeA.transportHandle!.getPendingSettlementSummary(attemptAId)).toBeNull();

        // Matrix E: Delayed interim write & duplicate/conflicting completions cannot corrupt completed settlement
        const delayedInterim = runtimeA.expenditureGuard!.settleAttempt({
          attemptId: attemptAId,
          accountingState: "unknown-potentially-chargeable",
          returnedModelVersion: null,
          inputTokenCount: null,
          cachedInputTokenCount: null,
          outputTokenCount: null,
          thinkingTokenCount: null,
          totalTokenCount: null,
          modalityDetails: null,
          knownLowerBoundMicroMyr: 0,
          outcomeCategory: "unsettled-after-abort",
        });
        expect(delayedInterim.ok).toBe(false);
        if (!delayedInterim.ok) {
          expect(delayedInterim.reason).toBe("CONFLICTING_SETTLEMENT");
        }
        const idempotentRetry = runtimeA.transportHandle!.retryPendingSettlement(attemptAId);
        expect(idempotentRetry.ok).toBe(true);
        const conflictingLate =
          runtimeA.expenditureGuard!.reconcileLateUnsettledAttemptAndCompleteTransport({
            attemptId: attemptAId,
            accountingState: "measured",
            returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
            inputTokenCount: 999,
            cachedInputTokenCount: 0,
            outputTokenCount: 111,
            thinkingTokenCount: 0,
            totalTokenCount: 1_110,
            modalityDetails: null,
            measuredMicroMyr: expectedLateMicroMyr + 500,
            outcomeCategory: "timeout",
          });
        expect(conflictingLate.ok).toBe(false);
        if (!conflictingLate.ok) {
          expect(conflictingLate.reason).toBe("CONFLICTING_SETTLEMENT");
        }
        const afterDupChecks = store.usageLedger.get(attemptAId)!;
        expect(afterDupChecks.measuredMicroMyr).toBe(expectedLateMicroMyr);
        expect(afterDupChecks.transportState).toBe("completed");

        // Matrix F (after completion): Separately authorized vision AND exam-generation operations can proceed!
        const examAllowedAttemptId = randomUUID();
        const examAllowed = examGuard.reserveBeforeDispatch({
          attemptId: examAllowedAttemptId,
          runId: examAuth.runId,
          authorizationId: examAuth.authorizationId,
          authorizationBindingSha256: "f".repeat(64),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        });
        expect(examAllowed.ok).toBe(true);
        expect(
          examGuard.settleAttempt({
            attemptId: examAllowedAttemptId,
            accountingState: "confirmed-not-dispatched",
            outcomeCategory: "cancelled-before-dispatch",
          }).ok,
        ).toBe(true);
        const visionAllowed = visionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r2",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "vision-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 50_000,
        });
        expect(visionAllowed.ok).toBe(true);
      } finally {
        closeTrackedDatabaseSync(faultDb);
        store.close();
      }
    }

    // --- Matrix B: Real SQLite trigger fails BOTH interim write AND final late settlement; retryPendingSettlement recovers cleanly ---
    {
      const root = createWorkspaceRoot();
      const store = openLocalPersistence(root);
      const faultDb = openTrackedDatabaseSync(openPrivateStorage(root).databasePath, {
        timeout: 5000,
      });
      try {
        const source = makeRichPastPaper();
        store.repositories.sources.save(source);
        const refs = [{ documentId: source.id }];

        // Block ALL settlement updates (both interim unsettled-after-abort and final measured/completed)
        faultDb.exec(`
          CREATE TRIGGER trg_test_fail_all_settlements
          BEFORE UPDATE OF accounting_state ON ai_usage_attempts
          WHEN OLD.accounting_state = 'reserved' AND NEW.accounting_state != 'reserved'
          BEGIN
            SELECT RAISE(ABORT, 'Injected SQLite persistent settlement outage');
          END;
        `);

        let resolveLateB!: (value: unknown) => void;
        let dispatchCountB = 0;
        const authB = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "pf062b-r1-matrix-b-dual-fail-then-retry",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: refs,
          sources: store.repositories.sources,
        });
        const runtimeB = createBlueprintExtractionServiceRuntime({
          env: makeLiveBlueprintEnv(),
          usageLedger: store.usageLedger,
          sources: store.repositories.sources,
          liveAuthorization: authB,
          maxRequestDeadlineMs: 250,
          postAbortSettleGraceMs: 30,
          coordinator: new VisionExecutionCoordinator(),
          now: () => FIXED_NOW,
          transportOverrideForTest: () => {
            dispatchCountB += 1;
            return new Promise((resolve) => {
              resolveLateB = resolve;
              pendingReleases.push(() => resolve({}));
            });
          },
        });
        pendingIdleWaiters.push(() => runtimeB.transportHandle!.whenIdle());

        await expect(
          createExamBlueprintExtraction(store.repositories.sources, runtimeB.extractor)(refs),
        ).rejects.toThrow(/deadline|Failed to persist/i);

        await waitForCondition(
          () => runtimeB.transportHandle!.isServiceFaulted(),
          "PF062B-02 Matrix B interim fault",
        );

        // Deliver valid late usage while SQLite trigger is STILL blocking updates
        resolveLateB(
          makeLoopbackSuccessBody({
            promptTokenCount: 1_500,
            candidatesTokenCount: 450,
            thoughtsTokenCount: 50,
            totalTokenCount: 2_000,
          }),
        );
        await runtimeB.transportHandle!.whenIdle();

        const attemptBId = runtimeB.transportHandle!.getLastAttemptId()!;
        const stuckRow = store.usageLedger.get(attemptBId)!;
        expect(dispatchCountB).toBe(1);
        expect(stuckRow.accountingState).toBe("reserved");
        expect(stuckRow.transportState).toBe("active");
        expect(stuckRow.effectiveMicroMyr).toBe(7_216_128);
        expect(runtimeB.transportHandle!.isOperationInFlight()).toBe(true);
        expect(runtimeB.transportHandle!.isServiceFaulted()).toBe(true);
        expect(runtimeB.transportHandle!.getPendingSettlementSummary(attemptBId)).toMatchObject({
          attemptId: attemptBId,
          accountingState: "measured",
          measuredMicroMyr: expectedLateMicroMyr,
          persistedToSqlite: false,
        });

        // Remove fault and verify retry while faulted still preserves pending payload, then recovers on fault removal
        const stillFaultedRetry = runtimeB.transportHandle!.retryPendingSettlement(attemptBId);
        expect(stillFaultedRetry.ok).toBe(false);
        expect(runtimeB.transportHandle!.getPendingSettlementSummary(attemptBId)).toMatchObject({
          attemptId: attemptBId,
          accountingState: "measured",
          measuredMicroMyr: expectedLateMicroMyr,
          persistedToSqlite: false,
        });

        faultDb.exec("DROP TRIGGER trg_test_fail_all_settlements;");
        const recovered = runtimeB.transportHandle!.retryPendingSettlement(attemptBId);
        expect(recovered.ok).toBe(true);
        expect(dispatchCountB).toBe(1);

        const settledB = store.usageLedger.get(attemptBId)!;
        expect(settledB.accountingState).toBe("measured");
        expect(settledB.measuredMicroMyr).toBe(expectedLateMicroMyr);
        expect(settledB.effectiveMicroMyr).toBe(expectedLateMicroMyr);
        expect(settledB.transportState).toBe("completed");
        expect(runtimeB.transportHandle!.getPendingSettlementSummary(attemptBId)).toBeNull();
        expect(runtimeB.transportHandle!.isOperationInFlight()).toBe(false);
        expect(runtimeB.transportHandle!.isServiceFaulted()).toBe(false);
      } finally {
        closeTrackedDatabaseSync(faultDb);
        store.close();
      }
    }

    // --- Matrix C: Interim write fails, then provider completes WITHOUT valid usage -> conservative reserve retained + transport completed ---
    {
      const root = createWorkspaceRoot();
      const store = openLocalPersistence(root);
      const faultDb = openTrackedDatabaseSync(openPrivateStorage(root).databasePath, {
        timeout: 5000,
      });
      try {
        const source = makeRichPastPaper();
        store.repositories.sources.save(source);
        const refs = [{ documentId: source.id }];

        faultDb.exec(`
          CREATE TRIGGER trg_test_fail_interim_c
          BEFORE UPDATE OF outcome_category ON ai_usage_attempts
          WHEN NEW.outcome_category = 'unsettled-after-abort'
          BEGIN
            SELECT RAISE(ABORT, 'Injected SQLite interim write failure for Matrix C');
          END;
        `);

        let resolveLateC!: (value: unknown) => void;
        const authC = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "pf062b-r1-matrix-c-interim-fail-then-missing-usage",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: refs,
          sources: store.repositories.sources,
        });
        const runtimeC = createBlueprintExtractionServiceRuntime({
          env: makeLiveBlueprintEnv(),
          usageLedger: store.usageLedger,
          sources: store.repositories.sources,
          liveAuthorization: authC,
          maxRequestDeadlineMs: 250,
          postAbortSettleGraceMs: 30,
          coordinator: new VisionExecutionCoordinator(),
          now: () => FIXED_NOW,
          transportOverrideForTest: () =>
            new Promise((resolve) => {
              resolveLateC = resolve;
              pendingReleases.push(() => resolve({}));
            }),
        });
        pendingIdleWaiters.push(() => runtimeC.transportHandle!.whenIdle());

        await expect(
          createExamBlueprintExtraction(store.repositories.sources, runtimeC.extractor)(refs),
        ).rejects.toThrow(/deadline|Failed to persist/i);

        await waitForCondition(
          () => runtimeC.transportHandle!.isServiceFaulted(),
          "PF062B-02 Matrix C interim fault",
        );
        faultDb.exec("DROP TRIGGER trg_test_fail_interim_c;");

        // Provider completes late with missing usageMetadata
        resolveLateC({
          candidates: [
            {
              index: 0,
              finishReason: FinishReason.STOP,
              content: {
                role: "model",
                parts: [{ text: JSON.stringify(makeRichPastPaperPayload()) }],
              },
            },
          ],
          modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
        });
        await runtimeC.transportHandle!.whenIdle();

        const attemptCId = runtimeC.transportHandle!.getLastAttemptId()!;
        const settledC = store.usageLedger.get(attemptCId)!;
        expect(settledC.accountingState).toBe("unknown-potentially-chargeable");
        expect(settledC.measuredMicroMyr).toBeNull();
        expect(settledC.effectiveMicroMyr).toBe(7_216_128);
        expect(settledC.transportState).toBe("completed");
        expect(runtimeC.transportHandle!.isOperationInFlight()).toBe(false);

        // Matrix C2: Interim write fails, then late provider rejects -> conservative reserve retained + transport completed
        faultDb.exec(`
          CREATE TRIGGER trg_test_fail_interim_c2
          BEFORE UPDATE OF outcome_category ON ai_usage_attempts
          WHEN NEW.outcome_category = 'unsettled-after-abort'
          BEGIN
            SELECT RAISE(ABORT, 'Injected SQLite interim write failure for Matrix C2');
          END;
        `);
        let rejectLateC2!: (err: Error) => void;
        const authC2 = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "pf062b-r1-matrix-c2-interim-fail-then-late-rejection",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: refs,
          sources: store.repositories.sources,
        });
        const runtimeC2 = createBlueprintExtractionServiceRuntime({
          env: makeLiveBlueprintEnv(),
          usageLedger: store.usageLedger,
          sources: store.repositories.sources,
          liveAuthorization: authC2,
          maxRequestDeadlineMs: 250,
          postAbortSettleGraceMs: 30,
          coordinator: new VisionExecutionCoordinator(),
          now: () => FIXED_NOW,
          transportOverrideForTest: () =>
            new Promise((_resolve, reject) => {
              rejectLateC2 = reject;
              pendingReleases.push(() => reject(new Error("cleanup abort")));
            }),
        });
        pendingIdleWaiters.push(() => runtimeC2.transportHandle!.whenIdle());
        await expect(
          createExamBlueprintExtraction(store.repositories.sources, runtimeC2.extractor)(refs),
        ).rejects.toThrow(/deadline|Failed to persist/i);
        await waitForCondition(
          () => runtimeC2.transportHandle!.isServiceFaulted(),
          "PF062B-02 Matrix C2 interim fault",
        );
        faultDb.exec("DROP TRIGGER trg_test_fail_interim_c2;");
        rejectLateC2(new Error("Simulated late socket reset after failed interim write"));
        await runtimeC2.transportHandle!.whenIdle();

        const attemptC2Id = runtimeC2.transportHandle!.getLastAttemptId()!;
        const settledC2 = store.usageLedger.get(attemptC2Id)!;
        expect(settledC2.accountingState).toBe("unknown-potentially-chargeable");
        expect(settledC2.measuredMicroMyr).toBeNull();
        expect(settledC2.effectiveMicroMyr).toBe(7_216_128);
        expect(settledC2.transportState).toBe("completed");
        expect(runtimeC2.transportHandle!.isOperationInFlight()).toBe(false);
      } finally {
        closeTrackedDatabaseSync(faultDb);
        store.close();
      }
    }

    // --- Matrix D: Interim write succeeds, then normal late measured usage arrives -> accepted behavior unchanged ---
    {
      const root = createWorkspaceRoot();
      const store = openLocalPersistence(root);
      try {
        const source = makeRichPastPaper();
        store.repositories.sources.save(source);
        const refs = [{ documentId: source.id }];

        let resolveLateD!: (value: unknown) => void;
        const authD = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "pf062b-r1-matrix-d-normal-interim-then-late-valid",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: refs,
          sources: store.repositories.sources,
        });
        const runtimeD = createBlueprintExtractionServiceRuntime({
          env: makeLiveBlueprintEnv(),
          usageLedger: store.usageLedger,
          sources: store.repositories.sources,
          liveAuthorization: authD,
          maxRequestDeadlineMs: 250,
          postAbortSettleGraceMs: 30,
          coordinator: new VisionExecutionCoordinator(),
          now: () => FIXED_NOW,
          transportOverrideForTest: () =>
            new Promise((resolve) => {
              resolveLateD = resolve;
              pendingReleases.push(() => resolve({}));
            }),
        });
        pendingIdleWaiters.push(() => runtimeD.transportHandle!.whenIdle());

        await expect(
          createExamBlueprintExtraction(store.repositories.sources, runtimeD.extractor)(refs),
        ).rejects.toThrow(/deadline/i);

        const attemptDId = runtimeD.transportHandle!.getLastAttemptId()!;
        await waitForCondition(
          () => store.usageLedger.get(attemptDId)?.outcomeCategory === "unsettled-after-abort",
          "PF062B-02 Matrix D unsettled-after-abort",
        );
        expect(store.usageLedger.get(attemptDId)?.outcomeCategory).toBe("unsettled-after-abort");
        expect(store.usageLedger.get(attemptDId)?.transportState).toBe("active");

        resolveLateD(
          makeLoopbackSuccessBody({
            promptTokenCount: 1_500,
            candidatesTokenCount: 450,
            thoughtsTokenCount: 50,
            totalTokenCount: 2_000,
          }),
        );
        await runtimeD.transportHandle!.whenIdle();

        const settledD = store.usageLedger.get(attemptDId)!;
        expect(settledD.accountingState).toBe("measured");
        expect(settledD.measuredMicroMyr).toBe(expectedLateMicroMyr);
        expect(settledD.transportState).toBe("completed");
        expect(runtimeD.transportHandle!.isOperationInFlight()).toBe(false);
      } finally {
        store.close();
      }
    }
  }, 30_000);
});

describe("PF-06.2B-R2 Atomic Source Authority and Dispatch Claim", () => {
  function makeLoopbackSuccessBody() {
    return {
      candidates: [
        {
          index: 0,
          finishReason: FinishReason.STOP,
          content: {
            role: "model",
            parts: [{ text: JSON.stringify(makeRichPastPaperPayload()) }],
          },
        },
      ],
      modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
      usageMetadata: {
        promptTokenCount: 1_200,
        cachedContentTokenCount: 0,
        candidatesTokenCount: 400,
        thoughtsTokenCount: 80,
        totalTokenCount: 1_680,
      },
    };
  }

  it("Case A: refuses dispatch when a second SQLite connection deletes the authoritative source right before the real transactional dispatch claim", async () => {
    const root = createWorkspaceRoot();
    const store1 = openLocalPersistence(root);
    const store2 = openLocalPersistence(root);
    try {
      const source = makeRichPastPaper();
      store1.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackSuccessBody(),
      }));

      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r2-case-a-cross-conn-delete",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store1.repositories.sources,
      });

      let deletedBeforeClaim = false;
      let conn1SawMissing = false;
      const interceptedLedger: typeof store1.usageLedger = {
        ...store1.usageLedger,
        claimAttemptDispatch(input) {
          // Reproduce exact R1 independent finding: delete source via second SQLite connection
          // AFTER any non-transactional pre-claim check, immediately BEFORE real dispatch claim.
          deletedBeforeClaim = store2.repositories.sources.delete(source.id);
          conn1SawMissing = store1.repositories.sources.get(source.id) === undefined;
          return store1.usageLedger.claimAttemptDispatch(input);
        },
      };

      const runtime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: interceptedLedger,
        sources: store1.repositories.sources,
        liveAuthorization: auth,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });

      await expect(
        createExamBlueprintExtraction(store1.repositories.sources, runtime.extractor)(refs),
      ).rejects.toThrow(ServiceError);

      expect(deletedBeforeClaim).toBe(true);
      expect(conn1SawMissing).toBe(true);
      expect(loopback.captured).toHaveLength(0);

      const attemptId = runtime.transportHandle!.getLastAttemptId()!;
      const attempt = store1.usageLedger.get(attemptId)!;
      expect(attempt.accountingState).toBe("confirmed-not-dispatched");
      expect(attempt.outcomeCategory).toBe("refused-before-dispatch");
      expect(attempt.effectiveMicroMyr).toBe(0);
      expect(attempt.dispatchedAt).toBeNull();
      expect(attempt.transportState).toBe("not-dispatched");
      expect(runtime.transportHandle!.isOperationInFlight()).toBe(false);
      expect(store1.usageLedger.listActiveTransports()).toHaveLength(0);
      expect(store1.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(0);
    } finally {
      store2.close();
      store1.close();
    }
  });

  it("Case B: refuses dispatch when a second SQLite connection amends authoritative structural evidence right before the real transactional dispatch claim", async () => {
    const root = createWorkspaceRoot();
    const store1 = openLocalPersistence(root);
    const conn2Db = openTrackedDatabaseSync(openPrivateStorage(root).databasePath, {
      timeout: 5000,
    });
    try {
      const source = makeRichPastPaper();
      store1.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackSuccessBody(),
      }));

      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r2-case-b-cross-conn-amend",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store1.repositories.sources,
      });

      let amendedBeforeClaim = false;
      const interceptedLedger: typeof store1.usageLedger = {
        ...store1.usageLedger,
        claimAttemptDispatch(input) {
          const amended: SourceDocument = SourceDocumentSchema.parse({
            ...source,
            segments: source.segments.map((seg, idx) =>
              idx === 0 ? { ...seg, text: `${seg.text} [AMENDED BY CONN2 BEFORE CLAIM]` } : seg,
            ),
          });
          conn2Db
            .prepare("UPDATE source_documents SET payload = ? WHERE id = ?")
            .run(JSON.stringify(amended), source.id);
          amendedBeforeClaim = true;
          return store1.usageLedger.claimAttemptDispatch(input);
        },
      };

      const runtime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: interceptedLedger,
        sources: store1.repositories.sources,
        liveAuthorization: auth,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });

      await expect(
        createExamBlueprintExtraction(store1.repositories.sources, runtime.extractor)(refs),
      ).rejects.toThrow(ServiceError);

      expect(amendedBeforeClaim).toBe(true);
      expect(loopback.captured).toHaveLength(0);

      const attemptId = runtime.transportHandle!.getLastAttemptId()!;
      const attempt = store1.usageLedger.get(attemptId)!;
      expect(attempt.accountingState).toBe("confirmed-not-dispatched");
      expect(attempt.outcomeCategory).toBe("refused-before-dispatch");
      expect(attempt.effectiveMicroMyr).toBe(0);
      expect(attempt.dispatchedAt).toBeNull();
      expect(attempt.transportState).toBe("not-dispatched");
      expect(runtime.transportHandle!.isOperationInFlight()).toBe(false);
      expect(store1.usageLedger.listActiveTransports()).toHaveLength(0);
    } finally {
      closeTrackedDatabaseSync(conn2Db);
      store1.close();
    }
  });

  it("Case C & D: enforces real SQLite write-lock serialization during atomic dispatch claim, handles both transaction orderings cleanly, and executes unchanged authorized dispatch once", async () => {
    const root = createWorkspaceRoot();
    const store1 = openLocalPersistence(root);
    const store2 = openLocalPersistence(root);
    const zeroWaitConn2 = openTrackedDatabaseSync(openPrivateStorage(root).databasePath, {
      timeout: 0,
    });
    try {
      const source = makeRichPastPaper();
      store1.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      // C1: Real SQLite BEGIN IMMEDIATE write lock prevents a separate SQLite connection from
      //     modifying source_documents between transactional authority verification and dispatch claim.
      const authLockCheck = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r2-case-c1-sqlite-write-lock-serialization",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store1.repositories.sources,
      });
      const lockAttemptId = randomUUID();
      const reserved = store1.usageLedger.reserveBlueprintExtractionAttempt({
        attemptId: lockAttemptId,
        runId: authLockCheck.runId,
        authorizationId: authLockCheck.authorizationId,
        authorizationBindingSha256: "a".repeat(64),
        ownerProcessId: "pid-lock-check",
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
        responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
        accountingMonth: "2026-12",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
        createdAt: FIXED_NOW.toISOString(),
        limits: {
          effectiveMonthlyCapMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          maxAttemptsPerRun: 1,
        },
        persistMonthlyPolicyCeiling: true,
      });
      expect(reserved.ok).toBe(true);

      let concurrentDeleteBlockedBySqliteLock = false;
      const lockClaim = store1.usageLedger.claimAttemptDispatch({
        attemptId: lockAttemptId,
        ownerProcessId: "pid-lock-check",
        dispatchedAt: FIXED_NOW.toISOString(),
        expectedOperationKind: "blueprint-extraction",
        expectedAuthorizationId: authLockCheck.authorizationId,
        expectedAuthorizationBindingSha256: "a".repeat(64),
        runLimits: {
          effectiveMonthlyCapMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          maxAttemptsPerRun: 1,
        },
        verifyAuthorityInTx: (tx) => {
          expect(tx.getPersistedSourceDocument(source.id)?.document.id).toBe(source.id);
          // Separate SQLite connection attempting immediate DELETE while BEGIN IMMEDIATE is held
          // MUST fail with SQLITE_BUSY (database is locked) — zero deadlock because timeout=0.
          try {
            zeroWaitConn2.prepare("DELETE FROM source_documents WHERE id = ?").run(source.id);
          } catch (error) {
            if (error instanceof Error && /locked|busy/i.test(error.message)) {
              concurrentDeleteBlockedBySqliteLock = true;
            }
          }
          return { ok: true };
        },
      });
      expect(concurrentDeleteBlockedBySqliteLock).toBe(true);
      expect(lockClaim.ok).toBe(true);
      // Cleanly settle the lock-check attempt so subsequent tests can run
      store1.usageLedger.settleAttemptAndCompleteTransport({
        attemptId: lockAttemptId,
        ownerProcessId: "pid-lock-check",
        expectedOperationKind: "blueprint-extraction",
        accountingState: "measured",
        returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
        inputTokenCount: 100,
        cachedInputTokenCount: 0,
        outputTokenCount: 50,
        thinkingTokenCount: 0,
        totalTokenCount: 150,
        modalityDetails: null,
        measuredMicroMyr: 2_363,
        outcomeCategory: "provider-response-received",
        settledAt: FIXED_NOW.toISOString(),
        transportCompletedAt: FIXED_NOW.toISOString(),
      });

      // C2: Ordering 2 — atomic dispatch commitment commits BEFORE connection 2 deletes the source
      //     while provider HTTP I/O is in flight; dispatched wire request remains exact immutable snapshot.
      const context = resolveStructuralContext(refs, store1.repositories.sources);
      const expectedPlan = buildGeminiBlueprintPrompt(
        { structuralSources: context },
        { admitSupplementalEvidence: false },
      );
      let deletedWhileHttpInFlight = false;
      const loopbackOrder2 = await startLoopbackGeminiServer(() => {
        // Dispatch commitment has already committed; now connection 2 deletes the source during HTTP I/O.
        deletedWhileHttpInFlight = store2.repositories.sources.delete(source.id);
        return {
          status: 200,
          body: makeLoopbackSuccessBody(),
        };
      });
      const authOrder2 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r2-case-c2-claim-wins-before-delete",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store1.repositories.sources,
      });
      const runtimeOrder2 = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store1.usageLedger,
        sources: store1.repositories.sources,
        liveAuthorization: authOrder2,
        testEndpointBaseUrl: loopbackOrder2.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const candidateOrder2 = await createExamBlueprintExtraction(
        store1.repositories.sources,
        runtimeOrder2.extractor,
      )(refs);
      expect(ExamBlueprintCandidateSchema.safeParse(candidateOrder2).success).toBe(true);
      expect(deletedWhileHttpInFlight).toBe(true);
      expect(loopbackOrder2.captured).toHaveLength(1);
      const wireOrder2 = loopbackOrder2.captured[0]!.body as {
        generationConfig?: Record<string, unknown>;
        systemInstruction?: { parts?: Array<{ text?: string }> };
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      expect(wireOrder2.generationConfig?.maxOutputTokens).toBe(GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS);
      expect(wireOrder2.generationConfig?.thinkingConfig).toEqual({
        thinkingLevel: ThinkingLevel.LOW,
      });
      expect(wireOrder2.systemInstruction?.parts?.[0]?.text).toBe(expectedPlan.systemInstruction);
      expect(wireOrder2.contents?.[0]?.parts?.[0]?.text).toBe(expectedPlan.contents);

      const order2Attempt = store1.usageLedger.get(
        runtimeOrder2.transportHandle!.getLastAttemptId()!,
      )!;
      expect(order2Attempt.accountingState).toBe("measured");
      expect(order2Attempt.transportState).toBe("completed");
      expect(runtimeOrder2.transportHandle!.isOperationInFlight()).toBe(false);

      // C3: Ordering 1 (unmocked real ledger) — connection 2 deletes source and commits BEFORE
      //     atomic dispatch commitment acquires BEGIN IMMEDIATE -> refused with 0 HTTP calls.
      store1.repositories.sources.save(source);
      const loopbackOrder1 = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackSuccessBody(),
      }));
      const authOrder1 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r2-case-c3-delete-wins-before-claim",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store1.repositories.sources,
      });
      const runtimeOrder1 = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store1.usageLedger,
        sources: store1.repositories.sources,
        liveAuthorization: authOrder1,
        testEndpointBaseUrl: loopbackOrder1.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
        beforeDispatchForTest: () => {
          expect(store2.repositories.sources.delete(source.id)).toBe(true);
        },
      });
      await expect(
        createExamBlueprintExtraction(store1.repositories.sources, runtimeOrder1.extractor)(refs),
      ).rejects.toThrow(ServiceError);
      expect(loopbackOrder1.captured).toHaveLength(0);
      const order1Attempt = store1.usageLedger.get(
        runtimeOrder1.transportHandle!.getLastAttemptId()!,
      )!;
      expect(order1Attempt.accountingState).toBe("confirmed-not-dispatched");
      expect(order1Attempt.outcomeCategory).toBe("refused-before-dispatch");
      expect(order1Attempt.effectiveMicroMyr).toBe(0);
      expect(order1Attempt.dispatchedAt).toBeNull();
      expect(order1Attempt.transportState).toBe("not-dispatched");
      expect(runtimeOrder1.transportHandle!.isOperationInFlight()).toBe(false);

      // Case D: Unchanged authoritative source -> 1 exact loopback request, measured expenditure,
      //         completed transport, and refusal of consumed-authorization reuse.
      store1.repositories.sources.save(source);
      const loopbackD = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackSuccessBody(),
      }));
      const authD = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r2-case-d-unchanged-control",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store1.repositories.sources,
      });
      const runtimeD = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store1.usageLedger,
        sources: store1.repositories.sources,
        liveAuthorization: authD,
        testEndpointBaseUrl: loopbackD.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const candidateD = await createExamBlueprintExtraction(
        store1.repositories.sources,
        runtimeD.extractor,
      )(refs);
      expect(ExamBlueprintCandidateSchema.safeParse(candidateD).success).toBe(true);
      expect(loopbackD.captured).toHaveLength(1);
      const attemptD = store1.usageLedger.get(runtimeD.transportHandle!.getLastAttemptId()!)!;
      expect(attemptD.accountingState).toBe("measured");
      expect(attemptD.measuredMicroMyr).toBeGreaterThan(0);
      expect(attemptD.transportState).toBe("completed");
      expect(runtimeD.transportHandle!.isOperationInFlight()).toBe(false);

      await expect(
        createExamBlueprintExtraction(store1.repositories.sources, runtimeD.extractor)(refs),
      ).rejects.toThrow(ServiceError);
      expect(loopbackD.captured).toHaveLength(1);
    } finally {
      closeTrackedDatabaseSync(zeroWaitConn2);
      store2.close();
      store1.close();
    }
  }, 15_000);

  it("Case E: rolls back cleanly with zero HTTP dispatch and fail-closed state when SQLite fails during atomic dispatch claim", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    const faultDb = openTrackedDatabaseSync(openPrivateStorage(root).databasePath, {
      timeout: 5000,
    });
    try {
      const source = makeRichPastPaper();
      store.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackSuccessBody(),
      }));

      // Real SQLite trigger forcing atomic dispatch-claim transaction rollback
      faultDb.exec(`
        CREATE TRIGGER trg_test_fail_dispatch_claim
        BEFORE UPDATE OF dispatched_at ON ai_usage_attempts
        WHEN NEW.dispatched_at IS NOT NULL
        BEGIN
          SELECT RAISE(ABORT, 'Injected SQLite dispatch claim failure');
        END;
      `);

      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r2-case-e-claim-sqlite-fault",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const runtime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: auth,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });

      await expect(
        createExamBlueprintExtraction(store.repositories.sources, runtime.extractor)(refs),
      ).rejects.toThrow(/dispatch-claim|fail-closed/i);

      expect(loopback.captured).toHaveLength(0);
      const attemptId = runtime.transportHandle!.getLastAttemptId()!;
      const attempt = store.usageLedger.get(attemptId)!;
      expect(attempt.dispatchedAt).toBeNull();
      expect(attempt.transportState).toBe("not-dispatched");
      expect(attempt.accountingState).toBe("reserved");
      expect(runtime.transportHandle!.isServiceFaulted()).toBe(true);
      expect(store.usageLedger.listActiveTransports()).toHaveLength(0);
    } finally {
      closeTrackedDatabaseSync(faultDb);
      store.close();
    }
  });
});

describe("PF-06.2B-R3 Mandatory Persisted Source Authority", () => {
  function makeLoopbackBodyFor(payload = makeRichPastPaperPayload()) {
    return {
      candidates: [
        {
          index: 0,
          finishReason: FinishReason.STOP,
          content: {
            role: "model",
            parts: [{ text: JSON.stringify(payload) }],
          },
        },
      ],
      modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
      usageMetadata: {
        promptTokenCount: 1_200,
        cachedContentTokenCount: 0,
        candidatesTokenCount: 400,
        thoughtsTokenCount: 80,
        totalTokenCount: 1_680,
      },
    };
  }

  function buildDirectRequest(
    source: SourceDocument,
    reader: Parameters<typeof resolveStructuralContext>[1],
    admitSupplementalEvidence = false,
  ) {
    const context = resolveStructuralContext([{ documentId: source.id }], reader);
    const plan = buildGeminiBlueprintPrompt(
      { structuralSources: context },
      { admitSupplementalEvidence },
    );
    return {
      model: GEMINI_4_HYDROGEN_MODEL_ID,
      contents: plan.contents,
      config: {
        systemInstruction: plan.systemInstruction,
        responseMimeType: "application/json" as const,
        responseJsonSchema: buildGeminiBlueprintResponseSchema(),
        candidateCount: 1 as const,
        maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        httpOptions: {
          timeout: 15_000,
          retryOptions: { attempts: 1 as const },
        },
        abortSignal: new AbortController().signal,
      },
    };
  }

  it("Case A: refuses never-persisted source through both guarded runtime and direct guarded transport with zero loopback HTTP requests and zero expenditure", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      const neverPersisted = makeRichPastPaper();
      // Intentionally NOT persisted in SQLite!
      expect(store.repositories.sources.get(neverPersisted.id)).toBeUndefined();
      const memoryReader = {
        get: (id: string) =>
          id.toLowerCase() === neverPersisted.id.toLowerCase()
            ? { document: neverPersisted, originalFileKey: null }
            : undefined,
      };
      const refs = [{ documentId: neverPersisted.id }];
      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackBodyFor(),
      }));

      // A1: Guarded extraction runtime
      const authRuntime = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-a1-never-persisted-runtime",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: memoryReader,
      });
      const runtime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: memoryReader,
        liveAuthorization: authRuntime,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      await expect(
        createExamBlueprintExtraction(memoryReader, runtime.extractor)(refs),
      ).rejects.toThrow(ServiceError);

      // A2: Direct guarded transport
      const authDirect = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-a2-never-persisted-direct",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: memoryReader,
      });
      const directGuard = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const directTransport = createGuardedHydrogenBlueprintTransport({
        liveEnabled: true,
        authorization: authDirect,
        sources: memoryReader,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: directGuard,
        testEndpointBaseUrl: loopback.baseUrl,
      });
      await expect(
        directTransport.transport(buildDirectRequest(neverPersisted, memoryReader)),
      ).rejects.toThrow(ServiceError);

      expect(loopback.captured).toHaveLength(0);
      expect(store.usageLedger.listForMonth("2026-12")).toHaveLength(0);
      expect(store.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(0);
      expect(runtime.transportHandle!.isOperationInFlight()).toBe(false);
      expect(directTransport.isOperationInFlight()).toBe(false);
    } finally {
      store.close();
    }
  });

  it("Case B: refuses previously deleted source retained in an external reader through both guarded runtime and direct guarded transport", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      const source = makeRichPastPaper();
      store.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      const authRuntime = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-b1-deleted-retained-runtime",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });
      const authDirect = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-b2-deleted-retained-direct",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store.repositories.sources,
      });

      // Delete from authoritative SQLite while external reader retains cached snapshot
      expect(store.repositories.sources.delete(source.id)).toBe(true);
      expect(store.repositories.sources.get(source.id)).toBeUndefined();
      const staleExternalReader = {
        get: (id: string) =>
          id.toLowerCase() === source.id.toLowerCase()
            ? { document: source, originalFileKey: null }
            : undefined,
      };

      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackBodyFor(),
      }));

      // B1: Guarded runtime
      const runtime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: staleExternalReader,
        liveAuthorization: authRuntime,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      await expect(
        createExamBlueprintExtraction(staleExternalReader, runtime.extractor)(refs),
      ).rejects.toThrow(ServiceError);

      // B2: Direct guarded transport
      const directGuard = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const directTransport = createGuardedHydrogenBlueprintTransport({
        liveEnabled: true,
        authorization: authDirect,
        sources: staleExternalReader,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: directGuard,
        testEndpointBaseUrl: loopback.baseUrl,
      });
      await expect(
        directTransport.transport(buildDirectRequest(source, staleExternalReader)),
      ).rejects.toThrow(ServiceError);

      expect(loopback.captured).toHaveLength(0);
      expect(store.usageLedger.listForMonth("2026-12")).toHaveLength(0);
      expect(store.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(0);
    } finally {
      store.close();
    }
  });

  it("Case C: refuses without falling back to external reader when source is deleted immediately before the pre-reservation ledger lookup", async () => {
    const root = createWorkspaceRoot();
    const store1 = openLocalPersistence(root);
    const store2 = openLocalPersistence(root);
    try {
      const source = makeRichPastPaper();
      store1.repositories.sources.save(source);
      const refs = [{ documentId: source.id }];

      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-c-deleted-before-lookup",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store1.repositories.sources,
      });

      const cachedReader = {
        get: (id: string) =>
          id.toLowerCase() === source.id.toLowerCase()
            ? { document: source, originalFileKey: null }
            : undefined,
      };
      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackBodyFor(),
      }));

      let deletedBeforeLookup = false;
      const interceptedLedger: typeof store1.usageLedger = {
        ...store1.usageLedger,
        getPersistedSourceDocument(sourceId) {
          if (!deletedBeforeLookup) {
            deletedBeforeLookup = store2.repositories.sources.delete(source.id);
          }
          return store1.usageLedger.getPersistedSourceDocument(sourceId);
        },
      };

      const runtime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: interceptedLedger,
        sources: cachedReader,
        liveAuthorization: auth,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });

      await expect(
        createExamBlueprintExtraction(cachedReader, runtime.extractor)(refs),
      ).rejects.toThrow(ServiceError);

      expect(deletedBeforeLookup).toBe(true);
      expect(loopback.captured).toHaveLength(0);
      expect(store1.usageLedger.listForMonth("2026-12")).toHaveLength(0);
      expect(store1.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(0);
    } finally {
      store2.close();
      store1.close();
    }
  });

  it("Case D & E: refuses post-reservation deletion atomically and blocks conflicting external reader evidence from overriding authoritative persisted SQLite source", async () => {
    const root = createWorkspaceRoot();
    const store1 = openLocalPersistence(root);
    const store2 = openLocalPersistence(root);
    try {
      const persistedSource = makeRichPastPaper();
      store1.repositories.sources.save(persistedSource);
      const refs = [{ documentId: persistedSource.id }];

      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackBodyFor(),
      }));

      // Case E: External reader supplies materially different evidence under the SAME source.id
      const conflictingExternal = SourceDocumentSchema.parse({
        ...persistedSource,
        segments: persistedSource.segments.map((seg, idx) =>
          idx === 0 ? { ...seg, text: `${seg.text} [CONFLICTING EXTERNAL READER]` } : seg,
        ),
      });
      const conflictingReader = {
        get: (id: string) =>
          id.toLowerCase() === persistedSource.id.toLowerCase()
            ? { document: conflictingExternal, originalFileKey: null }
            : undefined,
      };
      const authForExternal = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-e-conflicting-external-evidence",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: conflictingReader,
      });
      const runtimeE = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store1.usageLedger,
        sources: conflictingReader,
        liveAuthorization: authForExternal,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      await expect(
        createExamBlueprintExtraction(conflictingReader, runtimeE.extractor)(refs),
      ).rejects.toThrow(ServiceError);

      const directGuardE = new BlueprintExtractionExpenditureGuard({
        ledger: store1.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const directTransportE = createGuardedHydrogenBlueprintTransport({
        liveEnabled: true,
        authorization: authForExternal,
        sources: conflictingReader,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: directGuardE,
        testEndpointBaseUrl: loopback.baseUrl,
      });
      await expect(
        directTransportE.transport(buildDirectRequest(conflictingExternal, conflictingReader)),
      ).rejects.toThrow(ServiceError);

      expect(loopback.captured).toHaveLength(0);
      expect(store1.usageLedger.listForMonth("2026-12")).toHaveLength(0);

      // Case D: Deletion after reservation (R2 race) refuses atomically as confirmed-not-dispatched
      const authD = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-d-post-reservation-delete",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: store1.repositories.sources,
      });
      const interceptedLedgerD: typeof store1.usageLedger = {
        ...store1.usageLedger,
        claimAttemptDispatch(input) {
          expect(store2.repositories.sources.delete(persistedSource.id)).toBe(true);
          return store1.usageLedger.claimAttemptDispatch(input);
        },
      };
      const runtimeD = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: interceptedLedgerD,
        sources: store1.repositories.sources,
        liveAuthorization: authD,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      await expect(
        createExamBlueprintExtraction(store1.repositories.sources, runtimeD.extractor)(refs),
      ).rejects.toThrow(ServiceError);

      expect(loopback.captured).toHaveLength(0);
      const attemptD = store1.usageLedger.get(runtimeD.transportHandle!.getLastAttemptId()!)!;
      expect(attemptD.accountingState).toBe("confirmed-not-dispatched");
      expect(attemptD.outcomeCategory).toBe("refused-before-dispatch");
      expect(attemptD.effectiveMicroMyr).toBe(0);
      expect(attemptD.dispatchedAt).toBeNull();
      expect(attemptD.transportState).toBe("not-dispatched");
      expect(runtimeD.transportHandle!.isOperationInFlight()).toBe(false);
    } finally {
      store2.close();
      store1.close();
    }
  });

  it("Case F: permits ordinary and persisted hybrid/supplemental fixtures through guarded runtime and direct transport with exact 4096-token wire requests, measured accounting, and single-use consumption", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    try {
      // 1. Ordinary persisted past-paper source via guarded runtime
      const ordinary = makeRichPastPaper();
      store.repositories.sources.save(ordinary);
      const ordinaryRefs = [{ documentId: ordinary.id }];
      const loopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackBodyFor(),
      }));

      const authOrdinary = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-f1-ordinary-persisted",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: ordinaryRefs,
        sources: store.repositories.sources,
      });
      const runtimeOrdinary = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: authOrdinary,
        testEndpointBaseUrl: loopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const candidateOrdinary = await createExamBlueprintExtraction(
        store.repositories.sources,
        runtimeOrdinary.extractor,
      )(ordinaryRefs);
      expect(ExamBlueprintCandidateSchema.safeParse(candidateOrdinary).success).toBe(true);
      expect(loopback.captured).toHaveLength(1);
      const wire1 = loopback.captured[0]!.body as {
        generationConfig?: Record<string, unknown>;
      };
      expect(wire1.generationConfig?.maxOutputTokens).toBe(GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS);
      expect(wire1.generationConfig?.thinkingConfig).toEqual({
        thinkingLevel: ThinkingLevel.LOW,
      });
      expect(wire1.generationConfig?.responseJsonSchema).toEqual(
        buildGeminiBlueprintResponseSchema(),
      );
      const attempt1 = store.usageLedger.get(runtimeOrdinary.transportHandle!.getLastAttemptId()!)!;
      expect(attempt1.accountingState).toBe("measured");
      expect(attempt1.measuredMicroMyr).toBeGreaterThan(0);
      expect(attempt1.transportState).toBe("completed");
      // Consumed authorization reuse refused
      await expect(
        createExamBlueprintExtraction(
          store.repositories.sources,
          runtimeOrdinary.extractor,
        )(ordinaryRefs),
      ).rejects.toThrow(ServiceError);
      expect(loopback.captured).toHaveLength(1);

      // 2. Real persisted hybrid/supplemental fixture (via persistPdfImportWithVisualAssets) through
      //    guarded runtime AND direct guarded transport!
      const persistedHybrid = persistHybridSupplementalFixture(store, randomUUID());
      const hybridRefs = [{ documentId: persistedHybrid.id }];
      const hybridPayload = makePayload({
        title: "Persisted Hybrid Examination",
        sections: [
          {
            title: "Section A",
            instructions: "Answer all questions.",
            answeringPolicy: {
              mode: "all",
              requiredCount: null,
              offeredCount: null,
              note: null,
              evidenceAlias: "e2",
              excerpt: "Answer all questions.",
            },
            statedTotals: [],
            evidenceAliases: ["e1", "e2"],
            items: [
              topLeaf("Q1", "4", "e3", "Q1", ["e3", "r2"]),
              topLeaf("Q2", "6", "r1", "Q2", ["r1", "r2"]),
            ],
          },
        ],
      });
      const hybridLoopback = await startLoopbackGeminiServer(() => ({
        status: 200,
        body: makeLoopbackBodyFor(hybridPayload),
      }));

      const authHybridRuntime = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-f2-hybrid-persisted-runtime",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: hybridRefs,
        sources: store.repositories.sources,
        admitSupplementalEvidence: true,
      });
      const runtimeHybrid = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: authHybridRuntime,
        admitSupplementalEvidence: true,
        testEndpointBaseUrl: hybridLoopback.baseUrl,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const candidateHybrid = await createExamBlueprintExtraction(
        store.repositories.sources,
        runtimeHybrid.extractor,
      )(hybridRefs, { allowSupplementalEvidence: true });
      expect(ExamBlueprintCandidateSchema.safeParse(candidateHybrid).success).toBe(true);
      expect(hybridLoopback.captured).toHaveLength(1);
      const attemptHybrid1 = store.usageLedger.get(
        runtimeHybrid.transportHandle!.getLastAttemptId()!,
      )!;
      expect(attemptHybrid1.accountingState).toBe("measured");
      expect(attemptHybrid1.transportState).toBe("completed");

      // Direct guarded transport on persisted hybrid fixture
      const authHybridDirect = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-r3-case-f3-hybrid-persisted-direct",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: hybridRefs,
        sources: store.repositories.sources,
        admitSupplementalEvidence: true,
      });
      const directHybridGuard = new BlueprintExtractionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => FIXED_NOW,
      });
      const directHybridTransport = createGuardedHydrogenBlueprintTransport({
        liveEnabled: true,
        authorization: authHybridDirect,
        sources: store.repositories.sources,
        apiKey: SYNTHETIC_API_KEY,
        usdToMyrRate: 4.5,
        expenditureGuard: directHybridGuard,
        testEndpointBaseUrl: hybridLoopback.baseUrl,
      });
      const directHybridReq = buildDirectRequest(persistedHybrid, store.repositories.sources, true);
      const directHybridRes = await directHybridTransport.transport(directHybridReq);
      expect(directHybridRes.modelVersion).toBe(GEMINI_4_HYDROGEN_MODEL_ID);
      expect(hybridLoopback.captured).toHaveLength(2);
      const directWire = hybridLoopback.captured[1]!.body as {
        generationConfig?: Record<string, unknown>;
      };
      expect(directWire.generationConfig?.maxOutputTokens).toBe(GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS);
      await expect(directHybridTransport.transport(directHybridReq)).rejects.toThrow(ServiceError);
      expect(hybridLoopback.captured).toHaveLength(2);
    } finally {
      store.close();
    }
  });
});
