import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { FinishReason, ThinkingLevel } from "@google/genai";
import {
  ExamBlueprintCandidateSchema,
  SourceDocumentSchema,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, describe, expect, it } from "vitest";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { createExamDraftGenerator } from "../src/modules/exam/generate-exam-draft.js";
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
const openServers: http.Server[] = [];

function createWorkspaceRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-pf062b-"));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    rmSync(root, { recursive: true, force: true });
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
          const payload = JSON.stringify(result.body);
          res.writeHead(result.status, {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload, "utf8")),
          });
          res.end(payload);
        },
        (error) => {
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
  openServers.push(server);
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    captured,
  };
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
  });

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
      const postCancelRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: store.repositories.sources,
        liveAuthorization: postCancelAuth,
        coordinator: new VisionExecutionCoordinator(),
        postAbortSettleGraceMs: 200,
        now: () => FIXED_NOW,
        transportOverrideForTest: async ({ abortSignal }) => {
          await new Promise<void>((_resolve, reject) => {
            abortSignal.addEventListener("abort", () => reject(new Error("aborted in flight")), {
              once: true,
            });
            releaseCancelTransport = () => reject(new Error("aborted in flight"));
          });
          return makeReply(makeRichPastPaperPayload());
        },
      });
      const postCancelPromise = createExamBlueprintExtraction(
        store.repositories.sources,
        postCancelRuntime.extractor,
      )(refs, { signal: postCancelController.signal });
      setTimeout(() => postCancelController.abort(), 15);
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
        maxRequestDeadlineMs: 40,
        postAbortSettleGraceMs: 25,
        now: () => FIXED_NOW,
        onUsage: () => {
          onUsageCalled = true;
        },
        transportOverrideForTest: async () => {
          await new Promise<void>((resolve) => {
            releaseLateSuccess = resolve;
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

      await expect(
        createExamBlueprintExtraction(
          store.repositories.sources,
          lateSuccessRuntime.extractor,
        )(refs),
      ).rejects.toThrow(/deadline/i);
      expect(onUsageCalled).toBe(false);

      // Wait briefly for post-abort grace (25ms) to expire while transport is still hung.
      await new Promise((resolve) => setTimeout(resolve, 45));
      const hungAttemptId = lateSuccessRuntime.transportHandle!.getLastAttemptId()!;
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
        maxRequestDeadlineMs: 35,
        postAbortSettleGraceMs: 20,
        now: () => FIXED_NOW,
        transportOverrideForTest: async () => {
          await new Promise<void>((_resolve, reject) => {
            rejectLateFailure = reject;
          });
          return makeReply(makeRichPastPaperPayload());
        },
      });
      await expect(
        createExamBlueprintExtraction(store.repositories.sources, lateFailRuntime.extractor)(refs),
      ).rejects.toThrow(/deadline/i);
      await new Promise((resolve) => setTimeout(resolve, 40));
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
  });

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
      const hybridSource = buildHybridSupplementalSource();
      const hybridReader = {
        get: (id: string) => {
          if (id.toLowerCase() === hybridSource.id.toLowerCase()) {
            return { document: hybridSource, originalFileKey: null };
          }
          return store.repositories.sources.get(id);
        },
      };
      const refs = [{ documentId: hybridSource.id }];

      // 1. Default native-only mode rejects a provider response that attempts to cite supplemental alias `r1`!
      const nativeOnlyAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "pf062b-native-only-rejects-r1",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: refs,
        sources: hybridReader,
        admitSupplementalEvidence: false,
      });
      const nativeOnlyRuntime = createBlueprintExtractionServiceRuntime({
        env: makeLiveBlueprintEnv(),
        usageLedger: store.usageLedger,
        sources: hybridReader,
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
        createExamBlueprintExtraction(hybridReader, nativeOnlyRuntime.extractor)(refs),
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
