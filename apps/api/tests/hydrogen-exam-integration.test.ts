import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BlockedReason, FinishReason, ThinkingLevel } from "@google/genai";
import {
  ExamAssessmentSchema,
  calculateExamAssessmentMarks,
  checkExamBlueprintConformity,
  type ExamBlueprint,
  type ExamBlueprintLeafSlot,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseEnv } from "../src/config/env.js";
import {
  openLocalPersistence,
  UsageLedgerConflictError,
  UsageLedgerOwnershipError,
  type UsageAttemptRecord,
} from "../src/infrastructure/database/index.js";
import { createExamDraftGenerator } from "../src/modules/exam/generate-exam-draft.js";
import { EducationalExamExpenditureGuard } from "../src/services/ai/exam-accounting.js";
import { createEducationalExamServiceRuntime } from "../src/services/ai/exam-runtime.js";
import {
  createGuardedHydrogenExamTransport,
  type EducationalExamProviderDiagnostic,
  type LiveEducationalExamAuthorization,
} from "../src/services/ai/gemini-exam-transport.js";
import {
  createGeminiExamGeneration,
  GEMINI_EXAM_FLASH_LITE_MODEL,
  GEMINI_EXAM_MAX_OUTPUT_TOKENS,
  GEMINI_EXAM_MODEL,
} from "../src/services/ai/gemini-exam.js";
import {
  VisionExecutionCoordinator,
  VisionExpenditureGuard,
} from "../src/services/documents/vision/accounting.js";
import {
  EDUCATIONAL_EXAM_EXPENDITURE_LIMITS,
  EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
  GEMINI_4_HYDROGEN_MODEL_ID,
  GEMINI_4_HYDROGEN_PRICING_VERSION,
  projectConservativeEducationalExamExpenditure,
  resolveProductionModelPricing,
  VISION_EXPENDITURE_LIMITS,
} from "../src/services/documents/vision/pricing.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { persistEnrichedSource } from "./helpers/enriched-instructional-source.js";

const SYNTHETIC_API_KEY = "paperforge-synthetic-hydrogen-exam-key-01";

const VALID_AUTH: LiveEducationalExamAuthorization = {
  authorized: true,
  purpose: "pf-05.4-b-offline-hydrogen-integration-test",
  syntheticInstructionalMaterialConfirmed: true,
};

function idFor(n: number): string {
  return `55000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function makeFourLeafBlueprint(): ExamBlueprint {
  const leaf = (n: number, marksHundredths: number): ExamBlueprintLeafSlot => ({
    id: idFor(n),
    kind: "question",
    marksHundredths,
    cognitiveLevel: "understand",
    difficulty: "medium",
    guidance: "LOCAL_ONLY_BLUEPRINT_GUIDANCE",
  });
  return {
    id: idFor(1),
    title: "Synthetic Hydrogen pilot examination",
    structuralSourceReferences: [{ documentId: idFor(50) }],
    sections: [
      {
        id: idFor(2),
        title: "Section A — Compulsory",
        instructions: "Answer all questions.",
        answeringPolicy: { mode: "all" },
        items: [
          {
            kind: "group",
            id: idFor(3),
            children: [leaf(4, 400), { kind: "group", id: idFor(5), children: [leaf(6, 600)] }],
          },
        ],
      },
      {
        id: idFor(7),
        title: "Section B — Optional",
        answeringPolicy: { mode: "choose", requiredCount: 1 },
        items: [leaf(8, 1000), leaf(9, 1000)],
      },
    ],
  };
}

function makeSyntheticLeaves() {
  return [
    {
      slot: "q1",
      question: "Which item is removed first from a stack?",
      modelAnswer: "The most recently pushed item is removed first (LIFO).",
      markingGuidance: "Credit clear LIFO identification and top-of-stack explanation.",
      criteria: [
        { description: "Identifies LIFO rule", marksHundredths: 300 },
        { description: "Identifies removal from top", marksHundredths: 100 },
      ],
      citations: ["e1"],
    },
    {
      slot: "q2",
      question: "At which ends do queue enqueue and dequeue operations occur?",
      modelAnswer: "Items are enqueued at the rear and dequeued from the front.",
      markingGuidance: "Award equal marks for each end accurately identified.",
      criteria: [],
      citations: ["e1"],
    },
    {
      slot: "q3",
      question: "Contrast stack and queue ordering discipline.",
      modelAnswer: "Stacks enforce LIFO ordering while queues enforce FIFO ordering.",
      markingGuidance: "Award full credit for accurately contrasting both disciplines.",
      criteria: [],
      citations: ["e1"],
    },
    {
      slot: "q4",
      question: "What time complexity applies to basic stack and queue operations?",
      modelAnswer: "Push, pop, enqueue, and dequeue each run in O(1) time.",
      markingGuidance: "Credit O(1) complexity stated across all four basic operations.",
      criteria: [],
      citations: ["e1"],
    },
  ];
}

function makeValidWireResponse(overrides: Record<string, unknown> = {}) {
  return {
    modelVersion: "gemini-4-hydrogen-2026-11",
    candidates: [
      {
        index: 0,
        finishReason: FinishReason.STOP,
        content: {
          role: "model",
          parts: [
            { thought: true, text: "INTERNAL_SYNTHETIC_THOUGHT" },
            { text: JSON.stringify({ leaves: makeSyntheticLeaves() }) },
          ],
        },
      },
    ],
    usageMetadata: {
      promptTokenCount: 1_200,
      cachedContentTokenCount: 200,
      candidatesTokenCount: 800,
      thoughtsTokenCount: 300,
      totalTokenCount: 2_300,
      promptTokensDetails: [{ modality: "TEXT", tokenCount: 1_200 }],
      candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 800 }],
    },
    ...overrides,
  };
}

interface CapturedLoopbackRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: Record<string, unknown>;
}

async function startLoopbackGeminiServer(
  handler: (
    req: CapturedLoopbackRequest,
    res: http.ServerResponse,
    rawReq: http.IncomingMessage,
  ) => void,
): Promise<{
  readonly baseUrl: string;
  readonly requests: CapturedLoopbackRequest[];
  readonly close: () => Promise<void>;
}> {
  const requests: CapturedLoopbackRequest[] = [];
  const server = http.createServer((rawReq, res) => {
    const chunks: Buffer[] = [];
    rawReq.on("data", (chunk: Buffer) => chunks.push(chunk));
    rawReq.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const parsed: CapturedLoopbackRequest = {
        method: rawReq.method ?? "",
        url: rawReq.url ?? "",
        headers: rawReq.headers,
        body: rawBody.trim().length > 0 ? (JSON.parse(rawBody) as Record<string, unknown>) : {},
      };
      requests.push(parsed);
      handler(parsed, res, rawReq);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind loopback test server.");
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("Hydrogen educational integration, shared accounting, and usage settlement (PF-05.4-B)", () => {
  let root: string;
  let local: ReturnType<typeof openLocalPersistence>;
  const notes = createServiceFixtures().sources.instructional;
  const firstRef = { documentId: notes.id, segmentId: notes.segments[0]!.id };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-hydrogen-exam-"));
    local = openLocalPersistence(root);
    local.repositories.sources.save(notes);
  });

  afterEach(() => {
    local.close();
    rmSync(root, { recursive: true, force: true });
  });

  describe("Pricing, conservative reservation policy, and Hydrogen model compatibility", () => {
    it("computes conservative ceiling-based reservation from Hydrogen verified limits and refuses silently lowering it when FX exceeds RM8", () => {
      const pricing = resolveProductionModelPricing(GEMINI_4_HYDROGEN_MODEL_ID)!;
      expect(pricing.maxInputTokens).toBe(1_048_576);
      expect(pricing.maxSyncOutputTokens).toBe(65_536);
      expect(pricing.supportedThinkingLevels).toEqual(["LOW", "MEDIUM", "HIGH", "XHIGH"]);
      expect(pricing.supportedThinkingLevels).not.toContain("MINIMAL");

      // At RM4.50/USD: (1,048,576 * $1.50/1M + 4,096 * $7.50/1M) * 4.50 = RM7.216128 = 7,216,128 micro-MYR <= RM8.00
      const at450 = projectConservativeEducationalExamExpenditure({
        maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS,
        pricing,
        usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
      });
      expect(at450.modelInputCeilingTokens).toBe(1_048_576);
      expect(at450.configuredCombinedOutputCeilingTokens).toBe(4_096);
      expect(at450.reservedEstimatedUsd).toBe(1.603584);
      expect(at450.reservedMicroMyr).toBe(7_216_128);
      expect(at450.reservedMicroMyr).toBeLessThanOrEqual(
        EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr,
      );

      // At RM5.00/USD: $1.603584 * 5.00 = RM8.017920 = 8,017,920 micro-MYR > RM8.00 cap!
      const at500 = projectConservativeEducationalExamExpenditure({
        maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS,
        pricing,
        usdToMyrRate: 5.0,
      });
      expect(at500.reservedMicroMyr).toBe(8_017_920);
      expect(at500.reservedMicroMyr).toBeGreaterThan(
        EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr,
      );
    });

    it("refuses dispatch without lowering reservation when RM5.00/USD conservative reserve exceeds RM8 run cap, and refuses unpriced models", async () => {
      const guard = new EducationalExamExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        perRunCapMicroMyr: 8_000_000,
        now: () => new Date("2026-12-13T10:00:00.000Z"),
      });

      let sdkCalled = 0;
      const fx5Handle = createGuardedHydrogenExamTransport({
        liveEnabled: true,
        authorization: VALID_AUTH,
        apiKey: SYNTHETIC_API_KEY,
        modelId: GEMINI_4_HYDROGEN_MODEL_ID,
        usdToMyrRate: 5.0,
        expenditureGuard: guard,
        transportOverrideForTest: async () => {
          sdkCalled += 1;
          return makeValidWireResponse();
        },
      });
      const generateFx5 = createExamDraftGenerator(
        local.repositories,
        createGeminiExamGeneration({ transport: fx5Handle.transport }),
      );
      await expect(
        generateFx5({ blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("run expenditure cap exceeded"),
      });
      expect(sdkCalled).toBe(0);
      expect(local.usageLedger.listForMonth("2026-12")).toHaveLength(0);

      // Refuses unpriced gemini-3.5-flash-lite in guarded live transport without silent substitution
      const unpricedHandle = createGuardedHydrogenExamTransport({
        liveEnabled: true,
        authorization: VALID_AUTH,
        apiKey: SYNTHETIC_API_KEY,
        modelId: GEMINI_EXAM_FLASH_LITE_MODEL,
        usdToMyrRate: 4.5,
        expenditureGuard: guard,
        transportOverrideForTest: async () => {
          sdkCalled += 1;
          return makeValidWireResponse();
        },
      });
      const generateUnpriced = createExamDraftGenerator(
        local.repositories,
        createGeminiExamGeneration({
          model: GEMINI_EXAM_FLASH_LITE_MODEL,
          transport: unpricedHandle.transport,
        }),
      );
      await expect(
        generateUnpriced({
          blueprint: makeFourLeafBlueprint(),
          instructionalReferences: [firstRef],
        }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("not in the verified priced model registry"),
      });
      expect(sdkCalled).toBe(0);
    });
  });

  describe("Offline end-to-end Hydrogen SDK workflow over loopback HTTP", () => {
    it("executes one v1beta Hydrogen SDK call, reserves before HTTP reply, settles exact non-double-counted usage, enforces evidence isolation, and atomically saves a conformant exam", async () => {
      const enriched = persistEnrichedSource(local);
      let inFlightReservationSnapshot: UsageAttemptRecord | undefined;
      const settledRecords: UsageAttemptRecord[] = [];

      const loopback = await startLoopbackGeminiServer((_req, res) => {
        const activeId = runtime.transportHandle!.getLastAttemptId()!;
        inFlightReservationSnapshot = local.usageLedger.get(activeId);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeValidWireResponse()));
      });

      const env = parseEnv({
        NODE_ENV: "test",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-4-hydrogen",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
      });

      const fixedNow = () => new Date("2026-12-13T12:00:00.000Z");
      const runtime = createEducationalExamServiceRuntime({
        env,
        usageLedger: local.usageLedger,
        liveAuthorization: VALID_AUTH,
        testEndpointBaseUrl: loopback.baseUrl,
        now: fixedNow,
        onSettlement: (record) => settledRecords.push(record),
      });

      try {
        expect(runtime.provider).toBe("gemini");
        expect(JSON.stringify(runtime.safeConfig)).not.toContain(SYNTHETIC_API_KEY);

        const generate = createExamDraftGenerator(local.repositories, runtime.generation);
        const confirmed = makeFourLeafBlueprint();
        const draft = await generate({
          blueprint: confirmed,
          instructionalReferences: [{ documentId: enriched.id }],
        });

        // Single SDK HTTP call on v1beta with exact Hydrogen settings
        expect(loopback.requests).toHaveLength(1);
        const wireReq = loopback.requests[0]!;
        expect(wireReq.method).toBe("POST");
        expect(wireReq.url).toBe(`/v1beta/models/${GEMINI_EXAM_MODEL}:generateContent`);
        expect(wireReq.headers["x-goog-api-key"]).toBe(SYNTHETIC_API_KEY);
        expect(wireReq.body).toMatchObject({
          generationConfig: {
            candidateCount: 1,
            maxOutputTokens: 4_096,
            responseMimeType: "application/json",
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        expect(
          (wireReq.body.generationConfig as Record<string, unknown>).responseJsonSchema,
        ).toBeDefined();

        // Authoritative evidence isolation: only admitted native text left the local boundary
        const contentsPartText = (
          wireReq.body.contents as Array<{ readonly parts: Array<{ readonly text: string }> }>
        )[0]!.parts[0]!.text;
        const parsedPromptPayload = JSON.parse(contentsPartText) as {
          readonly instructionalEvidence: ReadonlyArray<{
            readonly id: string;
            readonly text: string;
          }>;
        };
        expect(parsedPromptPayload.instructionalEvidence).toStrictEqual([
          { id: "e1", text: enriched.segments[0]!.text },
        ]);
        const rawWire = JSON.stringify(wireReq.body);
        for (const excluded of [
          "Visual estimate",
          "exactly 73",
          "Unresolved equation",
          "Running header",
          "Synthetic interpretation",
          "LOCAL_ONLY_BLUEPRINT_GUIDANCE",
          enriched.fileName,
        ]) {
          expect(rawWire).not.toContain(excluded);
        }

        // Durable SQLite reservation with dispatched_at existed BEFORE the HTTP handler replied
        expect(inFlightReservationSnapshot).toBeDefined();
        expect(inFlightReservationSnapshot!.operationKind).toBe("exam-generation");
        expect(inFlightReservationSnapshot!.accountingState).toBe("reserved");
        expect(inFlightReservationSnapshot!.dispatchedAt).not.toBeNull();
        expect(inFlightReservationSnapshot!.reservedMicroMyr).toBe(7_216_128);
        expect(inFlightReservationSnapshot!.prospectiveSourceId).toBeNull();
        expect(inFlightReservationSnapshot!.regionId).toBeNull();
        expect(inFlightReservationSnapshot!.visualAssetId).toBeNull();

        // Exact non-double-counted usage settlement:
        // uncachedIn = 1200 - 200 = 1000 @ $1.50/1M = $0.001500
        // cachedIn   = 200        @ $0.075/1M = $0.000015
        // out+think  = 800 + 300 = 1100 @ $7.50/1M = $0.008250
        // total USD  = $0.009765 * 4.50 MYR/USD = RM 0.0439425 -> ceil = 43,943 micro-MYR
        expect(settledRecords).toHaveLength(1);
        const finalRow = local.usageLedger.get(runtime.transportHandle!.getLastAttemptId()!)!;
        expect(finalRow.accountingState).toBe("measured");
        expect(finalRow.returnedModelVersion).toBe("gemini-4-hydrogen-2026-11");
        expect(finalRow.inputTokenCount).toBe(1_200);
        expect(finalRow.cachedInputTokenCount).toBe(200);
        expect(finalRow.outputTokenCount).toBe(800);
        expect(finalRow.thinkingTokenCount).toBe(300);
        expect(finalRow.totalTokenCount).toBe(2_300);
        expect(finalRow.measuredMicroMyr).toBe(43_943);
        expect(finalRow.effectiveMicroMyr).toBe(43_943);
        expect(finalRow.overageMicroMyr).toBe(0);
        expect(finalRow.outcomeCategory).toBe("provider-response-received");
        expect(JSON.stringify(finalRow)).not.toContain(SYNTHETIC_API_KEY);

        // Atomic canonical exam creation and blueprint conformity
        expect(ExamAssessmentSchema.parse(draft)).toStrictEqual(draft);
        expect(checkExamBlueprintConformity(draft, confirmed).conforms).toBe(true);
        expect(calculateExamAssessmentMarks(draft)).toMatchObject({
          offeredMarksHundredths: 3_000,
          requiredMarksHundredths: 2_000,
        });
        expect(local.repositories.assessments.get(draft.id)).toStrictEqual(draft);
        expect(JSON.stringify(draft)).not.toContain("INTERNAL_SYNTHETIC_THOUGHT");
      } finally {
        await loopback.close();
      }
    });

    it("keeps mock as the default runtime and never silently falls back to mock when live config or authorization fails", async () => {
      // 1. Default mock env -> zero ledger rows, deterministic mock exam saved
      const mockEnv = parseEnv({});
      const mockRuntime = createEducationalExamServiceRuntime({
        env: mockEnv,
        usageLedger: local.usageLedger,
      });
      expect(mockRuntime.provider).toBe("mock");
      const mockDraft = await createExamDraftGenerator(
        local.repositories,
        mockRuntime.generation,
      )({
        blueprint: makeFourLeafBlueprint(),
        instructionalReferences: [firstRef],
      });
      expect(mockDraft.kind).toBe("exam");
      expect(local.usageLedger.listForMonth("2026-12")).toHaveLength(0);

      // 2. Live vision env alone still keeps educational runtime in mock mode
      const visionOnlyEnv = parseEnv({
        PAPERFORGE_VISION_MODE: "live",
        PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_VISION_USD_TO_MYR: "4.50",
        PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "25000000",
      });
      expect(
        createEducationalExamServiceRuntime({
          env: visionOnlyEnv,
          usageLedger: local.usageLedger,
        }).provider,
      ).toBe("mock");

      // 3. AI_PROVIDER="gemini" without explicit liveAuthorization -> fails closed, NEVER substitutes mock!
      const liveEnv = parseEnv({
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      });
      const unauthorizedRuntime = createEducationalExamServiceRuntime({
        env: liveEnv,
        usageLedger: local.usageLedger,
        liveAuthorization: null,
      });
      await expect(
        createExamDraftGenerator(
          local.repositories,
          unauthorizedRuntime.generation,
        )({
          blueprint: makeFourLeafBlueprint(),
          instructionalReferences: [firstRef],
        }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("requires explicit educational authorization"),
      });
      expect(local.usageLedger.listForMonth("2026-12")).toHaveLength(0);
    });
  });

  describe("Shared transactional expenditure accounting across connections and operations", () => {
    it("enforces shared monthly ceiling across independent vision and exam SQLite connections, converges inconsistent funded ceilings, and preserves vision RM2/20-attempt limits", () => {
      const connVision = openLocalPersistence(root);
      const connExam = openLocalPersistence(root);
      const fixedNow = () => new Date("2026-12-13T14:00:00.000Z");

      try {
        // Vision process configures RM8.50 funded ceiling; Exam process has stale higher RM25.00 config.
        const visionGuard = new VisionExpenditureGuard({
          ledger: connVision.usageLedger,
          availableMonthlyBudgetMicroMyr: 8_500_000, // RM8.50
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const examGuard = new EducationalExamExpenditureGuard({
          ledger: connExam.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000, // Higher inconsistent ceiling!
          perRunCapMicroMyr: 8_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });

        // 1. Vision reserves RM1.50 -> persists authoritative RM8.50 monthly policy in SQLite
        const visionJobId = randomUUID();
        const visionDocId = randomUUID();
        const v1 = visionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: visionJobId,
          prospectiveSourceId: visionDocId,
          regionId: "p1-r1",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 1_500_000,
        });
        expect(v1.ok).toBe(true);
        expect(
          connExam.usageLedger.getMonthlyBudgetPolicy("2026-12")?.authorizedMonthlyCapMicroMyr,
        ).toBe(8_500_000);

        // 2. Exam connection tries to reserve RM7.216128:
        //    1,500,000 + 7,216,128 = 8,716,128 > converged RM8.50 policy -> REFUSED despite exam's RM25 config!
        const eBlocked = examGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          runId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        });
        expect(eBlocked.ok).toBe(false);
        if (!eBlocked.ok) {
          expect(eBlocked.reason).toBe("MONTHLY_BUDGET_EXCEEDED");
        }

        // 3. Vision settles down to RM0.50 (500,000 micro-MYR) -> remaining under RM8.50 is RM8.00
        expect(visionGuard.claimDispatch(v1.ok ? v1.record.attemptId : "").ok).toBe(true);
        expect(
          visionGuard.settleAttempt({
            attemptId: v1.ok ? v1.record.attemptId : "",
            accountingState: "measured",
            returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
            inputTokenCount: 1000,
            cachedInputTokenCount: 0,
            outputTokenCount: 100,
            thinkingTokenCount: 100,
            totalTokenCount: 1200,
            modalityDetails: null,
            measuredMicroMyr: 500_000,
            outcomeCategory: "validated-observation",
          }).ok,
        ).toBe(true);

        // 4. Exam now fits cleanly: 500,000 + 7,216,128 = 7,716,128 <= 8,500,000!
        const examRunId = randomUUID();
        const e1 = examGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          runId: examRunId,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        });
        expect(e1.ok).toBe(true);
        if (e1.ok) {
          expect(e1.monthlyCommittedAfterMicroMyr).toBe(7_716_128);
          expect(e1.record.authorizedRunLimits?.effectiveMonthlyCapMicroMyr).toBe(8_500_000);
        }

        // 5. Second independent exam connection CANNOT reserve a concurrent in-flight exam attempt (DB-level!)
        const connExam2 = openLocalPersistence(root);
        try {
          const examGuard2 = new EducationalExamExpenditureGuard({
            ledger: connExam2.usageLedger,
            availableMonthlyBudgetMicroMyr: 25_000_000,
            coordinator: new VisionExecutionCoordinator(), // Distinct process-local coordinator!
            now: fixedNow,
          });
          const concurrentExam = examGuard2.reserveBeforeDispatch({
            attemptId: randomUUID(),
            runId: randomUUID(),
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exam-prompt-v1",
            responseSchemaVersion: "exam-leaves-v1",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 4.5,
            reservedMicroMyr: 100_000,
          });
          expect(concurrentExam.ok).toBe(false);
          if (!concurrentExam.ok) {
            expect(concurrentExam.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
          }

          // Foreign owner & cross-operation guards cannot claim or settle e1
          expect(() =>
            connExam2.usageLedger.claimAttemptDispatch({
              attemptId: e1.ok ? e1.record.attemptId : "",
              ownerProcessId: examGuard2.getOwnerProcessId(),
              dispatchedAt: "2026-12-13T14:00:01.000Z",
              expectedOperationKind: "exam-generation",
            }),
          ).toThrow(UsageLedgerOwnershipError);
          expect(() =>
            connVision.usageLedger.claimAttemptDispatch({
              attemptId: e1.ok ? e1.record.attemptId : "",
              ownerProcessId: examGuard.getOwnerProcessId(),
              dispatchedAt: "2026-12-13T14:00:01.000Z",
              expectedOperationKind: "vision",
            }),
          ).toThrow(UsageLedgerOwnershipError);

          // Settle e1 -> unlocks single-in-flight slot, but reusing the same examRunId hits RUN_ATTEMPT_LIMIT_EXCEEDED
          const e1Id = e1.ok ? e1.record.attemptId : "";
          expect(examGuard.claimDispatch(e1Id).ok).toBe(true);
          expect(
            examGuard.settleAttempt({
              attemptId: e1Id,
              accountingState: "measured",
              returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
              inputTokenCount: 1200,
              cachedInputTokenCount: 0,
              outputTokenCount: 700,
              thinkingTokenCount: 200,
              totalTokenCount: 2100,
              modalityDetails: null,
              measuredMicroMyr: 38_475,
              outcomeCategory: "provider-response-received",
            }).ok,
          ).toBe(true);

          // Idempotent duplicate settlement succeeds; conflicting re-settlement is refused
          expect(
            examGuard.settleAttempt({
              attemptId: e1Id,
              accountingState: "measured",
              returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
              inputTokenCount: 1200,
              cachedInputTokenCount: 0,
              outputTokenCount: 700,
              thinkingTokenCount: 200,
              totalTokenCount: 2100,
              modalityDetails: null,
              measuredMicroMyr: 38_475,
              outcomeCategory: "provider-response-received",
            }).ok,
          ).toBe(true);
          const conflicting = examGuard.settleAttempt({
            attemptId: e1Id,
            accountingState: "measured",
            returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
            inputTokenCount: 1200,
            cachedInputTokenCount: 0,
            outputTokenCount: 700,
            thinkingTokenCount: 200,
            totalTokenCount: 2100,
            modalityDetails: null,
            measuredMicroMyr: 1_000,
            outcomeCategory: "provider-response-received",
          });
          expect(conflicting.ok).toBe(false);
          if (!conflicting.ok) {
            expect(conflicting.reason).toBe("CONFLICTING_SETTLEMENT");
          }

          // Reusing same runId hits 1-attempt per-run cap
          const secondInSameRun = examGuard.reserveBeforeDispatch({
            attemptId: randomUUID(),
            runId: examRunId,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exam-prompt-v1",
            responseSchemaVersion: "exam-leaves-v1",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 4.5,
            reservedMicroMyr: 100_000,
          });
          expect(secondInSameRun.ok).toBe(false);
          if (!secondInSameRun.ok) {
            expect(secondInSameRun.reason).toBe("RUN_ATTEMPT_LIMIT_EXCEEDED");
          }

          // Reusing visionJobId for exam fails with JOB_OPERATION_MISMATCH
          const crossOpJob = examGuard.reserveBeforeDispatch({
            attemptId: randomUUID(),
            runId: visionJobId,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exam-prompt-v1",
            responseSchemaVersion: "exam-leaves-v1",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 4.5,
            reservedMicroMyr: 100_000,
          });
          expect(crossOpJob.ok).toBe(false);
          if (!crossOpJob.ok) {
            expect(crossOpJob.reason).toBe("JOB_OPERATION_MISMATCH");
          }
        } finally {
          connExam2.close();
        }

        // 6. Vision per-document RM2.00 cap still enforced strictly on visionDocId (already spent 500,000)
        const overVisionDoc = visionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: visionJobId,
          prospectiveSourceId: visionDocId,
          regionId: "p1-r2",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 1_500_001,
        });
        expect(overVisionDoc.ok).toBe(false);
        if (!overVisionDoc.ok) {
          expect(overVisionDoc.reason).toBe("DOCUMENT_BUDGET_EXCEEDED");
        }

        // 7. Operator explicit authorization can raise monthly policy within RM30
        const updatedPolicy = connExam.usageLedger.setAuthorizedMonthlyBudgetPolicy({
          accountingMonth: "2026-12",
          authorizedMonthlyCapMicroMyr: 20_000_000,
          authorizedByOperator: true,
          updatedAt: "2026-12-13T14:05:00.000Z",
        });
        expect(updatedPolicy.authorizedMonthlyCapMicroMyr).toBe(20_000_000);
        expect(() =>
          connExam.usageLedger.setAuthorizedMonthlyBudgetPolicy({
            accountingMonth: "2026-12",
            authorizedMonthlyCapMicroMyr:
              VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr + 1,
            authorizedByOperator: true,
          }),
        ).toThrow();
      } finally {
        connVision.close();
        connExam.close();
      }
    });

    it("refuses dispatch when UTC month rolls over after reservation and requires fresh re-admission, while preserving dispatch month for in-flight rollovers and recovering dead owners on restart", () => {
      let now = new Date("2026-12-31T23:59:58.000Z");
      const guard = new EducationalExamExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => now,
      });

      // 1. Reserve in 2026-12, roll clock into 2027-01 BEFORE claimDispatch -> refused & released!
      const staleId = randomUUID();
      const res = guard.reserveBeforeDispatch({
        attemptId: staleId,
        runId: randomUUID(),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "exam-prompt-v1",
        responseSchemaVersion: "exam-leaves-v1",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
      });
      expect(res.ok).toBe(true);

      now = new Date("2027-01-01T00:00:02.000Z");
      const claim = guard.claimDispatch(staleId);
      expect(claim.ok).toBe(false);
      if (!claim.ok) {
        expect(claim.reason).toBe("ACCOUNTING_MONTH_ROLLOVER");
        expect(claim.record?.accountingState).toBe("confirmed-not-dispatched");
        expect(claim.record?.outcomeCategory).toBe("refused-before-dispatch");
        expect(claim.record?.effectiveMicroMyr).toBe(0);
      }
      expect(local.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(0);

      // 2. Fresh re-admission in 2027-01 succeeds; dispatch in 2027-01 then settle in 2027-02 stays in 2027-01
      const janId = randomUUID();
      expect(
        guard.reserveBeforeDispatch({
          attemptId: janId,
          runId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        }).ok,
      ).toBe(true);
      expect(guard.claimDispatch(janId).ok).toBe(true);
      now = new Date("2027-02-01T00:00:05.000Z");
      const settled = guard.settleAttempt({
        attemptId: janId,
        accountingState: "measured",
        returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
        inputTokenCount: 1000,
        cachedInputTokenCount: 0,
        outputTokenCount: 500,
        thinkingTokenCount: 100,
        totalTokenCount: 1600,
        modalityDetails: null,
        measuredMicroMyr: 27_000,
        outcomeCategory: "provider-response-received",
      });
      expect(settled.ok).toBe(true);
      if (settled.ok) {
        expect(settled.record.accountingMonth).toBe("2027-01");
      }

      // 3. Restart recovery: confirmed-dead owner leaves 'reserved' exam attempt -> transitions to
      //    unknown-potentially-chargeable retaining reserve AND unlocks single-in-flight slot!
      const deadOwner = `pid:999998:${randomUUID()}`;
      const abandonedId = randomUUID();
      const deadGuard = new EducationalExamExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        ownerProcessId: deadOwner,
        coordinator: new VisionExecutionCoordinator(),
        now: () => now,
      });
      expect(
        deadGuard.reserveBeforeDispatch({
          attemptId: abandonedId,
          runId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        }).ok,
      ).toBe(true);

      const restartedGuard = new EducationalExamExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => now,
      });
      // Before recovery, single-in-flight blocks new exam attempt
      const blockedBeforeRecovery = restartedGuard.reserveBeforeDispatch({
        attemptId: randomUUID(),
        runId: randomUUID(),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "exam-prompt-v1",
        responseSchemaVersion: "exam-leaves-v1",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
      });
      expect(blockedBeforeRecovery.ok).toBe(false);
      if (!blockedBeforeRecovery.ok) {
        expect(blockedBeforeRecovery.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
      }

      const recovery = restartedGuard.recoverAbandonedReservations((id) => id === deadOwner);
      expect(recovery.recovered.map((r) => r.attemptId)).toEqual([abandonedId]);
      expect(local.usageLedger.get(abandonedId)?.accountingState).toBe(
        "unknown-potentially-chargeable",
      );
      expect(local.usageLedger.get(abandonedId)?.effectiveMicroMyr).toBe(7_216_128);

      // After recovery, new exam attempt succeeds while abandoned reserve remains committed in Feb 2027
      const afterRecovery = restartedGuard.reserveBeforeDispatch({
        attemptId: randomUUID(),
        runId: randomUUID(),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "exam-prompt-v1",
        responseSchemaVersion: "exam-leaves-v1",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
      });
      expect(afterRecovery.ok).toBe(true);
      if (afterRecovery.ok) {
        expect(afterRecovery.monthlyCommittedAfterMicroMyr).toBe(7_216_128 * 2);
      }
    });
  });

  describe("Usage settlement, fault halts, cancellation, deadlines, and late responses", () => {
    function makeGuardedGenerator(
      overrides: Partial<Parameters<typeof createGuardedHydrogenExamTransport>[0]> = {},
      guardOverrides: Partial<
        ConstructorParameters<typeof EducationalExamExpenditureGuard>[0]
      > = {},
      adapterOverrides: Partial<Parameters<typeof createGeminiExamGeneration>[0]> = {},
    ) {
      const guard = new EducationalExamExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: () => new Date("2026-12-13T15:00:00.000Z"),
        ...guardOverrides,
      });
      const diagnostics: EducationalExamProviderDiagnostic[] = [];
      const handle = createGuardedHydrogenExamTransport({
        liveEnabled: true,
        authorization: VALID_AUTH,
        apiKey: SYNTHETIC_API_KEY,
        modelId: GEMINI_4_HYDROGEN_MODEL_ID,
        usdToMyrRate: 4.5,
        expenditureGuard: guard,
        onProviderDiagnostic: (d) => diagnostics.push(d),
        ...overrides,
      });
      const generate = createExamDraftGenerator(
        local.repositories,
        createGeminiExamGeneration({
          transport: handle.transport,
          ...adapterOverrides,
        }),
      );
      return { guard, handle, generate, diagnostics };
    }

    it("settles valid usage independently when educational JSON is invalid, response is safety-blocked, or exam save fails on duplicate ID", async () => {
      // 1. Invalid JSON with valid usage -> INVALID_OUTPUT, zero exam saved, exact usage measured
      {
        const { generate, handle } = makeGuardedGenerator({
          transportOverrideForTest: async () =>
            makeValidWireResponse({
              candidates: [
                {
                  index: 0,
                  finishReason: FinishReason.STOP,
                  content: { role: "model", parts: [{ text: "{broken-json" }] },
                },
              ],
            }),
        });
        await expect(
          generate({ blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] }),
        ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
        const row = local.usageLedger.get(handle.getLastAttemptId()!)!;
        expect(row.accountingState).toBe("measured");
        expect(row.measuredMicroMyr).toBe(43_943);
        expect(local.repositories.assessments.get(idFor(100))).toBeUndefined();
      }

      // 2. Safety-blocked prompt with input-only valid usage (0 output) -> INVALID_OUTPUT, usage measured
      {
        const { generate, handle } = makeGuardedGenerator({
          transportOverrideForTest: async () => ({
            modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
            promptFeedback: { blockReason: BlockedReason.SAFETY },
            candidates: [],
            usageMetadata: {
              promptTokenCount: 1_000,
              totalTokenCount: 1_000,
            },
          }),
        });
        await expect(
          generate({ blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] }),
        ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
        const row = local.usageLedger.get(handle.getLastAttemptId()!)!;
        expect(row.accountingState).toBe("measured");
        // 1000 * $1.50/1M * 4.50 = 6,750 micro-MYR
        expect(row.measuredMicroMyr).toBe(6_750);
      }

      // 3. Atomic save failure (reused assessment ID) -> INVALID_OUTPUT, existing exam preserved, usage STILL measured
      {
        let seq = 500;
        const allocateFirst = () => idFor(seq++);
        const firstRun = makeGuardedGenerator(
          { transportOverrideForTest: async () => makeValidWireResponse() },
          {},
          { allocateId: allocateFirst },
        );
        const saved = await firstRun.generate({
          blueprint: makeFourLeafBlueprint(),
          instructionalReferences: [firstRef],
        });

        let seqDup = 500;
        const dupRun = makeGuardedGenerator(
          { transportOverrideForTest: async () => makeValidWireResponse() },
          {},
          { allocateId: () => idFor(seqDup++) },
        );
        await expect(
          dupRun.generate({
            blueprint: makeFourLeafBlueprint(),
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "INVALID_OUTPUT",
          message: expect.stringContaining("fresh draft identity"),
        });
        expect(local.repositories.assessments.get(saved.id)).toStrictEqual(saved);
        const dupLedgerRow = local.usageLedger.get(dupRun.handle.getLastAttemptId()!)!;
        expect(dupLedgerRow.accountingState).toBe("measured");
        expect(dupLedgerRow.measuredMicroMyr).toBe(43_943);
      }
    });

    it("retains conservative exposure for missing/malformed usage and unrecognized modelVersion, and halts durably on unexpected tool-use or priority traffic", async () => {
      // 1. Missing usageMetadata -> retains conservative reserve (7,216,128)
      {
        const { generate, handle } = makeGuardedGenerator({
          transportOverrideForTest: async () => makeValidWireResponse({ usageMetadata: undefined }),
        });
        const draft = await generate({
          blueprint: makeFourLeafBlueprint(),
          instructionalReferences: [firstRef],
        });
        expect(draft.kind).toBe("exam");
        const row = local.usageLedger.get(handle.getLastAttemptId()!)!;
        expect(row.accountingState).toBe("unknown-potentially-chargeable");
        expect(row.effectiveMicroMyr).toBe(7_216_128);
      }

      // 2. Unrecognized / substituted modelVersion -> rejects exam, retains conservative reserve
      {
        const { generate, handle } = makeGuardedGenerator({
          transportOverrideForTest: async () =>
            makeValidWireResponse({ modelVersion: "gemini-99-unexpected" }),
        });
        await expect(
          generate({ blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] }),
        ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
        const row = local.usageLedger.get(handle.getLastAttemptId()!)!;
        expect(row.accountingState).toBe("unknown-potentially-chargeable");
        expect(row.outcomeCategory).toBe("unrecognized-model-version");
        expect(row.returnedModelVersion).toBeNull();
        expect(row.effectiveMicroMyr).toBe(7_216_128);
      }

      // 3. Unexpected toolUsePromptTokenCount > 0 -> durable unrepresentable-usage halt blocking BOTH exam and vision
      {
        const { generate, handle, guard } = makeGuardedGenerator({
          transportOverrideForTest: async () =>
            makeValidWireResponse({
              usageMetadata: {
                promptTokenCount: 1_200,
                candidatesTokenCount: 800,
                thoughtsTokenCount: 200,
                toolUsePromptTokenCount: 400,
                totalTokenCount: 2_600,
              },
            }),
        });
        await expect(
          generate({ blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] }),
        ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
        const faultId = handle.getLastAttemptId()!;
        const row = local.usageLedger.get(faultId)!;
        expect(row.outcomeCategory).toBe("unrepresentable-usage");
        expect(guard.isFaulted()).toBe(true);

        // Vision guard on same ledger is ALSO halted by the educational exceptional fault
        const visionGuard = new VisionExpenditureGuard({
          ledger: local.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          coordinator: new VisionExecutionCoordinator(),
        });
        expect(visionGuard.isFaulted()).toBe(true);
        const blockedVision = visionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r1",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(blockedVision.ok).toBe(false);
        if (!blockedVision.ok) expect(blockedVision.reason).toBe("ACCOUNTING_FAULTED");

        // Audited operator reconciliation clears halt while keeping original attempt immutable
        guard.reconcileExceptionalFault({
          attemptId: faultId,
          authorizedByOperator: true,
          operatorId: "ops-lead",
          billingEvidenceRef: "GCP-TOOL-FAULT-01",
          reconciliationNote: "Verified actual billing on Google Cloud invoice.",
          verifiedMicroMyr: 65_000,
        });
        expect(guard.isFaulted()).toBe(false);
        expect(visionGuard.isFaulted()).toBe(false);
      }

      // 4. Surchargeable trafficType (ON_DEMAND_PRIORITY) -> durable unrepresentable-usage halt
      {
        const { generate, handle, guard } = makeGuardedGenerator({
          transportOverrideForTest: async () =>
            makeValidWireResponse({
              usageMetadata: {
                promptTokenCount: 1_200,
                candidatesTokenCount: 800,
                thoughtsTokenCount: 200,
                totalTokenCount: 2_200,
                trafficType: "ON_DEMAND_PRIORITY",
              },
            }),
        });
        await expect(
          generate({ blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] }),
        ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
        expect(local.usageLedger.get(handle.getLastAttemptId()!)?.outcomeCategory).toBe(
          "unrepresentable-usage",
        );
        expect(guard.isFaulted()).toBe(true);
      }
    });

    it("releases reservations only on proven non-dispatch and retains exposure with sanitized diagnostics on post-dispatch HTTP failure", async () => {
      // 1. Pre-dispatch cancellation after reservation -> confirmed-not-dispatched (0 micro-MYR)
      {
        const controller = new AbortController();
        let sdkCalls = 0;
        const { generate, handle } = makeGuardedGenerator({
          beforeDispatchForTest: () => {
            controller.abort();
          },
          transportOverrideForTest: async () => {
            sdkCalls += 1;
            return makeValidWireResponse();
          },
        });
        await expect(
          generate(
            { blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] },
            { signal: controller.signal },
          ),
        ).rejects.toMatchObject({ code: "CANCELLED" });
        await handle.whenIdle();
        expect(sdkCalls).toBe(0);
        const row = local.usageLedger.get(handle.getLastAttemptId()!)!;
        expect(row.accountingState).toBe("confirmed-not-dispatched");
        expect(row.outcomeCategory).toBe("cancelled-before-dispatch");
        expect(row.effectiveMicroMyr).toBe(0);
      }

      // 2. Post-dispatch HTTP 503 failure through real @google/genai SDK -> retains reserve, emits sanitized diagnostic without secrets/prompts
      {
        const loopback = await startLoopbackGeminiServer((_req, res) => {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: 503,
                status: "UNAVAILABLE",
                message: `Upstream failed with secret ${SYNTHETIC_API_KEY} and prompt leak`,
              },
            }),
          );
        });
        try {
          const { generate, handle, diagnostics } = makeGuardedGenerator({
            testEndpointBaseUrl: loopback.baseUrl,
          });
          let caught: unknown;
          try {
            await generate({
              blueprint: makeFourLeafBlueprint(),
              instructionalReferences: [firstRef],
            });
          } catch (error) {
            caught = error;
          }
          expect(caught).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
          expect((caught as Error).message).not.toContain(SYNTHETIC_API_KEY);
          expect((caught as Error).message).not.toContain("prompt leak");
          expect(loopback.requests).toHaveLength(1); // Single attempt, zero retries!

          const row = local.usageLedger.get(handle.getLastAttemptId()!)!;
          expect(row.accountingState).toBe("unknown-potentially-chargeable");
          expect(row.outcomeCategory).toBe("provider-error");
          expect(row.effectiveMicroMyr).toBe(7_216_128);
          expect(diagnostics).toHaveLength(1);
          expect(diagnostics[0]!.httpStatus).toBe(503);
          expect(JSON.stringify(diagnostics)).not.toContain(SYNTHETIC_API_KEY);
          expect(JSON.stringify(diagnostics)).not.toContain("prompt leak");
        } finally {
          await loopback.close();
        }
      }
    });

    function countSavedAssessments(): number {
      const db = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"), {
        readOnly: true,
      });
      try {
        return Number(
          (db.prepare("SELECT COUNT(*) AS count FROM assessments").get() as { count: number })
            .count,
        );
      } finally {
        db.close();
      }
    }

    it("handles cancellation, deadline expiration, and late provider responses both within grace and after unsettled-after-abort without ever creating an exam", async () => {
      // 1. Late response arriving WITHIN post-abort grace after caller cancellation:
      //    caller gets CANCELLED immediately, zero exam created, late valid usage settles as measured!
      {
        let entered!: () => void;
        const dispatched = new Promise<void>((resolve) => {
          entered = resolve;
        });
        let finishLate!: (value: unknown) => void;
        const latePromise = new Promise<unknown>((resolve) => {
          finishLate = resolve;
        });
        const controller = new AbortController();
        const { generate, handle } = makeGuardedGenerator({
          postAbortSettleGraceMs: 500,
          transportOverrideForTest: async () => {
            entered();
            return latePromise;
          },
        });
        const pending = generate(
          { blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] },
          { signal: controller.signal },
        );
        await dispatched;
        controller.abort();
        await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });

        // Late valid response resolves shortly after cancellation (within grace)
        finishLate(makeValidWireResponse());
        await handle.whenIdle();

        const row = local.usageLedger.get(handle.getLastAttemptId()!)!;
        expect(row.accountingState).toBe("measured");
        expect(row.outcomeCategory).toBe("cancelled-after-dispatch");
        expect(row.measuredMicroMyr).toBe(43_943);
        expect(handle.isOperationInFlight()).toBe(false);
        expect(countSavedAssessments()).toBe(0);
      }

      // 2. Deadline expiration + transport hangs past grace -> unsettled-after-abort, transport stays locked,
      //    THEN late response arrives even later -> reconciles late usage and releases transport, zero exam created!
      {
        let finishVeryLate!: (value: unknown) => void;
        const veryLatePromise = new Promise<unknown>((resolve) => {
          finishVeryLate = resolve;
        });
        const { generate, handle } = makeGuardedGenerator({
          maxRequestDeadlineMs: 25,
          postAbortSettleGraceMs: 20,
          transportOverrideForTest: async () => veryLatePromise,
        });

        await expect(
          generate({ blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("deadline"),
        });

        const attemptId = handle.getLastAttemptId()!;
        const unsettledRow = local.usageLedger.get(attemptId)!;
        expect(unsettledRow.accountingState).toBe("unknown-potentially-chargeable");
        expect(unsettledRow.outcomeCategory).toBe("unsettled-after-abort");
        expect(unsettledRow.effectiveMicroMyr).toBe(7_216_128);
        expect(handle.isOperationInFlight()).toBe(true);

        // Concurrent follow-up is refused while hung transport remains active
        await expect(
          generate({ blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("still active"),
        });

        // Very late response arrives after unsettled-after-abort
        finishVeryLate(makeValidWireResponse());
        await handle.whenIdle();

        const reconciledLateRow = local.usageLedger.get(attemptId)!;
        expect(reconciledLateRow.accountingState).toBe("measured");
        expect(reconciledLateRow.outcomeCategory).toBe("timeout");
        expect(reconciledLateRow.measuredMicroMyr).toBe(43_943);
        expect(handle.isOperationInFlight()).toBe(false);
        expect(countSavedAssessments()).toBe(0);
      }
    });

    it("records full known exposure and triggers durable reservation-overage halt when trustworthy provider usage exceeds conservative reserve", async () => {
      // Simulate trustworthy usage above the 1,048,576 input + 4,096 output ceiling (e.g. 1,200,000 in + 10,000 out):
      // (1,200,000 * $1.50/1M + 10,000 * $7.50/1M) * 4.50 = ($1.80 + $0.075) * 4.50 = RM 8.4375 = 8,437,500 micro-MYR > 7,216,128 reserve!
      const { generate, handle, guard } = makeGuardedGenerator({
        transportOverrideForTest: async () =>
          makeValidWireResponse({
            usageMetadata: {
              promptTokenCount: 1_200_000,
              cachedContentTokenCount: 0,
              candidatesTokenCount: 8_000,
              thoughtsTokenCount: 2_000,
              totalTokenCount: 1_210_000,
            },
          }),
      });

      const draft = await generate({
        blueprint: makeFourLeafBlueprint(),
        instructionalReferences: [firstRef],
      });
      expect(draft.kind).toBe("exam");

      const attemptId = handle.getLastAttemptId()!;
      const row = local.usageLedger.get(attemptId)!;
      expect(row.accountingState).toBe("measured");
      expect(row.measuredMicroMyr).toBe(8_437_500);
      expect(row.effectiveMicroMyr).toBe(8_437_500);
      expect(row.overageMicroMyr).toBe(8_437_500 - 7_216_128);
      expect(row.outcomeCategory).toBe("reservation-overage");

      // Durable fail-closed halt is now active across restarts, guards, and operations!
      expect(guard.isFaulted()).toBe(true);
      expect(local.usageLedger.hasUnresolvedExceptionalFault()).toBe(true);
      await expect(
        generate({ blueprint: makeFourLeafBlueprint(), instructionalReferences: [firstRef] }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("unresolved exceptional accounting fault"),
      });

      // Audited operator reconciliation resolves the overage halt without mutating the original attempt
      const reconciled = guard.reconcileExceptionalFault({
        attemptId,
        authorizedByOperator: true,
        operatorId: "ops-lead",
        billingEvidenceRef: "GCP-OVERAGE-001",
        reconciliationNote: "Confirmed invoice line for RM8.4375.",
        verifiedMicroMyr: 8_437_500,
      });
      expect(reconciled.remainingUnresolvedFaultCount).toBe(0);
      expect(guard.isFaulted()).toBe(false);

      // Reconciling a non-fault attempt is rejected
      expect(() =>
        local.usageLedger.reconcileExceptionalFault({
          attemptId,
          authorizedByOperator: true,
          operatorId: "ops-lead",
          billingEvidenceRef: "GCP-CONFLICT",
          reconciliationNote: "Conflicting amount",
          verifiedMicroMyr: 100,
        }),
      ).toThrow(UsageLedgerConflictError);
    });
  });
});
