import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BlockedReason, FinishReason, GoogleGenAI, ThinkingLevel } from "@google/genai";
import { createCanvas } from "@napi-rs/canvas";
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
import {
  createSingleUseHydrogenExamPilotAuthorization,
  type LiveEducationalExamAuthorization,
} from "../src/services/ai/exam-authorization.js";
import { EducationalExamExpenditureGuard } from "../src/services/ai/exam-accounting.js";
import { BlueprintExtractionExpenditureGuard } from "../src/services/ai/blueprint-accounting.js";
import { createEducationalExamServiceRuntime } from "../src/services/ai/exam-runtime.js";
import { preparePilotEvidence, resolveInstructionalContext } from "../src/services/ai/evidence.js";
import {
  buildGeminiExamPrompt,
  GEMINI_EXAM_PROMPT_VERSION,
} from "../src/services/ai/gemini-exam-prompt.js";
import {
  buildGeminiExamResponseSchema,
  GEMINI_EXAM_SCHEMA_VERSION,
} from "../src/services/ai/gemini-exam-response.js";
import {
  createGuardedHydrogenExamTransport,
  type EducationalExamProviderDiagnostic,
} from "../src/services/ai/gemini-exam-transport.js";
import {
  createGeminiExamGeneration,
  GEMINI_EXAM_DEADLINE_MS,
  GEMINI_EXAM_FLASH_LITE_MODEL,
  GEMINI_EXAM_MAX_OUTPUT_TOKENS,
  GEMINI_EXAM_MODEL,
} from "../src/services/ai/gemini-exam.js";
import {
  VisionExecutionCoordinator,
  VisionExpenditureGuard,
} from "../src/services/documents/vision/accounting.js";
import { GeminiVisualExtractionService } from "../src/services/documents/vision/gemini-provider.js";
import type { VerifiedVisualExtractionInput } from "../src/services/documents/vision/types.js";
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
const TEST_BINDING_SHA256 = "a".repeat(64);
const TEST_BINDING_SHA256_B = "b".repeat(64);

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

  function issuePilotAuth(
    overrides: Partial<Parameters<typeof createSingleUseHydrogenExamPilotAuthorization>[0]> = {},
  ): LiveEducationalExamAuthorization {
    return createSingleUseHydrogenExamPilotAuthorization({
      purpose: "pf-05.4-b-offline-hydrogen-integration-test",
      syntheticInstructionalMaterialConfirmed: true,
      blueprint: makeFourLeafBlueprint(),
      instructionalReferences: [firstRef],
      sources: local.repositories.sources,
      ...overrides,
    });
  }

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
        authorization: issuePilotAuth(),
        sources: local.repositories.sources,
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
        message: expect.stringContaining("exceeds authorized pilot maximum reservation"),
      });
      expect(sdkCalled).toBe(0);
      expect(local.usageLedger.listForMonth("2026-12")).toHaveLength(0);

      // Direct ledger reserve at RM5.00/USD (8,017,920 micro-MYR) also refuses RM8 run cap without lowering reserve
      const directOverRunCap = guard.reserveBeforeDispatch({
        attemptId: randomUUID(),
        runId: randomUUID(),
        authorizationId: randomUUID(),
        authorizationBindingSha256: TEST_BINDING_SHA256,
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "exam-prompt-v1",
        responseSchemaVersion: "exam-leaves-v1",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 5.0,
        reservedMicroMyr: 8_017_920,
      });
      expect(directOverRunCap.ok).toBe(false);
      if (!directOverRunCap.ok) {
        expect(directOverRunCap.reason).toBe("RUN_BUDGET_EXCEEDED");
      }

      // Refuses unpriced gemini-3.5-flash-lite in guarded live transport without silent substitution
      const unpricedHandle = createGuardedHydrogenExamTransport({
        liveEnabled: true,
        authorization: issuePilotAuth(),
        sources: local.repositories.sources,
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
      const confirmed = makeFourLeafBlueprint();
      const pilotAuth = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [{ documentId: enriched.id }],
      });
      const runtime = createEducationalExamServiceRuntime({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        liveAuthorization: pilotAuth,
        testEndpointBaseUrl: loopback.baseUrl,
        now: fixedNow,
        onSettlement: (record) => settledRecords.push(record),
      });

      try {
        expect(runtime.provider).toBe("gemini");
        expect(runtime.authorizationId).toBe(pilotAuth.authorizationId);
        expect(JSON.stringify(runtime.safeConfig)).not.toContain(SYNTHETIC_API_KEY);

        const generate = createExamDraftGenerator(local.repositories, runtime.generation);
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

        // Authoritative evidence isolation: only admitted passage text left the local boundary
        const contentsPartText = (
          wireReq.body.contents as Array<{ readonly parts: Array<{ readonly text: string }> }>
        )[0]!.parts[0]!.text;
        const parsedPromptPayload = JSON.parse(contentsPartText) as {
          readonly instructionalEvidence: ReadonlyArray<{
            readonly id: string;
            readonly text: string;
          }>;
        };
        expect(parsedPromptPayload.instructionalEvidence).toMatchObject([
          {
            id: "e1",
            reading: "partly AI-read",
            text: enriched.segments[0]!.text + "\nQ1\nQ1 ≈ 73\nQ1 was exactly 73.",
          },
        ]);
        const rawWire = JSON.stringify(wireReq.body);
        for (const excluded of [
          "Visual estimate",
          "Unresolved equation",
          "Running header",
          "Synthetic interpretation",
          "LOCAL_ONLY_BLUEPRINT_GUIDANCE",
          enriched.fileName,
        ]) {
          expect(rawWire).not.toContain(excluded);
        }

        // Durable SQLite reservation with dispatched_at and active transport existed BEFORE HTTP reply
        expect(inFlightReservationSnapshot).toBeDefined();
        expect(inFlightReservationSnapshot!.operationKind).toBe("exam-generation");
        expect(inFlightReservationSnapshot!.accountingState).toBe("reserved");
        expect(inFlightReservationSnapshot!.transportState).toBe("active");
        expect(inFlightReservationSnapshot!.authorizationId).toBe(pilotAuth.authorizationId);
        expect(inFlightReservationSnapshot!.jobId).toBe(pilotAuth.runId);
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
        expect(finalRow.transportState).toBe("completed");
        expect(finalRow.transportCompletedAt).not.toBeNull();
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
        sources: local.repositories.sources,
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
        message: expect.stringContaining("requires explicit single-use"),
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
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256,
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
        const examAuthId = randomUUID();
        const e1 = examGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          runId: examRunId,
          authorizationId: examAuthId,
          authorizationBindingSha256: TEST_BINDING_SHA256,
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
            authorizationId: randomUUID(),
            authorizationBindingSha256: TEST_BINDING_SHA256_B,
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

          // Settle e1 + complete its transport -> unlocks single-in-flight slot,
          // while reusing examAuthId hits AUTHORIZATION_ALREADY_CONSUMED and reusing examRunId with a new authId hits AUTHORIZATION_BINDING_MISMATCH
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
          expect(examGuard.completeTransport(e1Id).ok).toBe(true);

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

          // Reusing same authId + runId hits AUTHORIZATION_ALREADY_CONSUMED
          const secondInSameRun = examGuard.reserveBeforeDispatch({
            attemptId: randomUUID(),
            runId: examRunId,
            authorizationId: examAuthId,
            authorizationBindingSha256: TEST_BINDING_SHA256,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exam-prompt-v1",
            responseSchemaVersion: "exam-leaves-v1",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 4.5,
            reservedMicroMyr: 100_000,
          });
          expect(secondInSameRun.ok).toBe(false);
          if (!secondInSameRun.ok) {
            expect(secondInSameRun.reason).toBe("AUTHORIZATION_ALREADY_CONSUMED");
          }

          // Attempting to rebind the same runId to a different authorizationId hits AUTHORIZATION_BINDING_MISMATCH
          const reboundRun = examGuard.reserveBeforeDispatch({
            attemptId: randomUUID(),
            runId: examRunId,
            authorizationId: randomUUID(),
            authorizationBindingSha256: TEST_BINDING_SHA256_B,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exam-prompt-v1",
            responseSchemaVersion: "exam-leaves-v1",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 4.5,
            reservedMicroMyr: 100_000,
          });
          expect(reboundRun.ok).toBe(false);
          if (!reboundRun.ok) {
            expect(reboundRun.reason).toBe("AUTHORIZATION_BINDING_MISMATCH");
          }

          // Reusing visionJobId for exam fails with JOB_OPERATION_MISMATCH
          const crossOpJob = examGuard.reserveBeforeDispatch({
            attemptId: randomUUID(),
            runId: visionJobId,
            authorizationId: randomUUID(),
            authorizationBindingSha256: TEST_BINDING_SHA256_B,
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
        authorizationId: randomUUID(),
        authorizationBindingSha256: TEST_BINDING_SHA256,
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
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256_B,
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
      expect(guard.completeTransport(janId).ok).toBe(true);

      // 3. Restart recovery (pre-dispatch crash): confirmed-dead owner leaves 'reserved' exam attempt
      //    with dispatchedAt=null -> transitions to unknown-potentially-chargeable retaining reserve
      //    AND unlocks single-in-flight slot because remote dispatch never occurred.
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
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256,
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
        authorizationId: randomUUID(),
        authorizationBindingSha256: TEST_BINDING_SHA256_B,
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
      expect(local.usageLedger.get(abandonedId)?.transportState).toBe("not-dispatched");
      expect(local.usageLedger.get(abandonedId)?.effectiveMicroMyr).toBe(7_216_128);

      // After recovery of a pre-dispatch crash, new separately authorized exam attempt succeeds
      // while abandoned reserve remains committed in Feb 2027
      const afterRecovery = restartedGuard.reserveBeforeDispatch({
        attemptId: randomUUID(),
        runId: randomUUID(),
        authorizationId: randomUUID(),
        authorizationBindingSha256: TEST_BINDING_SHA256_B,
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
        authorization: issuePilotAuth(),
        sources: local.repositories.sources,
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

  describe("OBS-54-02 — Single-use, material-bound pilot authorization", () => {
    function makeLiveEnv(budgetMicroMyr = "25000000") {
      return parseEnv({
        NODE_ENV: "test",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-4-hydrogen",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: budgetMicroMyr,
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
      });
    }

    function saveSecondSyntheticSource() {
      const altId = idFor(901);
      const altSegId = idFor(902);
      const altSource = {
        ...notes,
        id: altId,
        fileName: "synthetic-graphs-and-trees.txt",
        segments: [
          {
            ...notes.segments[0]!,
            id: altSegId,
            text: "Breadth-first search explores graphs level by level using a queue, whereas depth-first search uses recursion or a stack.",
          },
        ],
      };
      local.repositories.sources.save(altSource);
      return {
        source: altSource,
        ref: { documentId: altId, segmentId: altSegId },
      };
    }

    it("dispatches exactly one loopback request for a valid authorization and blocks sequential reuse, runtime reconstruction, database reopen, and mutable-object tampering", async () => {
      const alt = saveSecondSyntheticSource();
      const confirmed = makeFourLeafBlueprint();
      const loopback = await startLoopbackGeminiServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeValidWireResponse()));
      });

      try {
        const env = makeLiveEnv();
        const fixedNow = () => new Date("2026-12-13T16:00:00.000Z");
        const pilotAuth = issuePilotAuth({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        // Clone into a mutable JS object to verify construction-time freezing blocks post-hoc mutation
        const mutableCopy = structuredClone(pilotAuth) as unknown as Record<string, unknown>;

        const runtime = createEducationalExamServiceRuntime({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          liveAuthorization: mutableCopy as unknown as LiveEducationalExamAuthorization,
          testEndpointBaseUrl: loopback.baseUrl,
          now: fixedNow,
        });

        // Post-construction mutation of caller's JS object cannot change the frozen authorization!
        mutableCopy.authorizationId = randomUUID();
        mutableCopy.runId = randomUUID();

        const generate = createExamDraftGenerator(local.repositories, runtime.generation);

        // 1. First invocation with exact bound material dispatches strictly once over loopback HTTP
        const savedExam = await generate({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        expect(savedExam.kind).toBe("exam");
        expect(loopback.requests).toHaveLength(1);
        expect(runtime.transportHandle!.getLastRunId()).toBe(pilotAuth.runId);

        // 2. Sequential reuse on the SAME runtime with same material -> refused (AUTHORIZATION_ALREADY_CONSUMED)
        await expect(
          generate({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("already been consumed"),
        });
        expect(loopback.requests).toHaveLength(1);

        // 3. Sequential reuse attempting a DIFFERENT instructional source -> refused before SDK
        await expect(
          generate({
            blueprint: confirmed,
            instructionalReferences: [alt.ref],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("Original instructional reference selection"),
        });
        expect(loopback.requests).toHaveLength(1);

        // 4. Reconstructing a brand-new runtime with the SAME authorization -> still refused!
        const runtimeReconstructed = createEducationalExamServiceRuntime({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          liveAuthorization: pilotAuth,
          testEndpointBaseUrl: loopback.baseUrl,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        await expect(
          createExamDraftGenerator(
            local.repositories,
            runtimeReconstructed.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("already been consumed"),
        });
        expect(loopback.requests).toHaveLength(1);

        // 5. Reopening the SQLite database completely -> authorization remains durably consumed!
        const reopened = openLocalPersistence(root);
        try {
          const runtimeReopened = createEducationalExamServiceRuntime({
            env,
            usageLedger: reopened.usageLedger,
            sources: reopened.repositories.sources,
            liveAuthorization: pilotAuth,
            testEndpointBaseUrl: loopback.baseUrl,
            coordinator: new VisionExecutionCoordinator(),
            now: fixedNow,
          });
          await expect(
            createExamDraftGenerator(
              reopened.repositories,
              runtimeReopened.generation,
            )({
              blueprint: confirmed,
              instructionalReferences: [firstRef],
            }),
          ).rejects.toMatchObject({
            code: "PROVIDER_UNAVAILABLE",
            message: expect.stringContaining("already been consumed"),
          });
          expect(loopback.requests).toHaveLength(1);
        } finally {
          reopened.close();
        }
      } finally {
        await loopback.close();
      }
    });

    it("blocks concurrent reuse of the same authorization across two independent SQLite connections", async () => {
      const conn1 = openLocalPersistence(root);
      const conn2 = openLocalPersistence(root);
      const confirmed = makeFourLeafBlueprint();
      const pilotAuth = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [firstRef],
      });
      const env = makeLiveEnv();
      const fixedNow = () => new Date("2026-12-13T16:10:00.000Z");

      let enteredFirst!: () => void;
      const firstDispatched = new Promise<void>((resolve) => {
        enteredFirst = resolve;
      });
      let releaseFirst!: () => void;
      const holdFirst = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let sdkCalls = 0;

      try {
        const runtime1 = createEducationalExamServiceRuntime({
          env,
          usageLedger: conn1.usageLedger,
          sources: conn1.repositories.sources,
          liveAuthorization: pilotAuth,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            sdkCalls += 1;
            enteredFirst();
            await holdFirst;
            return makeValidWireResponse();
          },
        });
        const runtime2 = createEducationalExamServiceRuntime({
          env,
          usageLedger: conn2.usageLedger,
          sources: conn2.repositories.sources,
          liveAuthorization: pilotAuth,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            sdkCalls += 1;
            return makeValidWireResponse();
          },
        });

        const firstPromise = createExamDraftGenerator(
          conn1.repositories,
          runtime1.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        await firstDispatched;

        await expect(
          createExamDraftGenerator(
            conn2.repositories,
            runtime2.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
        });

        releaseFirst();
        const saved = await firstPromise;
        expect(saved.kind).toBe("exam");
        expect(sdkCalls).toBe(1);
        expect(conn1.usageLedger.listForAuthorization(pilotAuth.authorizationId)).toHaveLength(1);
      } finally {
        conn1.close();
        conn2.close();
      }
    });

    it("refuses dispatch before SDK when instructional selection, persisted evidence content, blueprint, or expenditure/model configuration changes", async () => {
      const alt = saveSecondSyntheticSource();
      const confirmed = makeFourLeafBlueprint();
      const pilotAuth = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [firstRef],
      });
      const env = makeLiveEnv();
      const fixedNow = () => new Date("2026-12-13T16:20:00.000Z");

      let sdkCalls = 0;
      const runtime = createEducationalExamServiceRuntime({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        liveAuthorization: pilotAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
        transportOverrideForTest: async () => {
          sdkCalls += 1;
          return makeValidWireResponse();
        },
      });
      const generate = createExamDraftGenerator(local.repositories, runtime.generation);

      // 1. Changed instructional source selection -> rejected, zero SDK call, zero ledger row
      await expect(
        generate({ blueprint: confirmed, instructionalReferences: [alt.ref] }),
      ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });

      // 2. Changed blueprint (modified marks / title / ID) -> rejected, zero SDK call
      const modifiedBlueprint: ExamBlueprint = {
        ...confirmed,
        title: "Unauthorized Modified Exam Blueprint",
      };
      await expect(
        generate({ blueprint: modifiedBlueprint, instructionalReferences: [firstRef] }),
      ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });

      // 3. Lower authorized maxReservedMicroMyr than required RM7.216128 -> rejected without lowering reserve
      const tightAuth = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [firstRef],
        maxReservedMicroMyr: 7_000_000,
      });
      const tightRuntime = createEducationalExamServiceRuntime({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        liveAuthorization: tightAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
        transportOverrideForTest: async () => {
          sdkCalls += 1;
          return makeValidWireResponse();
        },
      });
      await expect(
        createExamDraftGenerator(
          local.repositories,
          tightRuntime.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("exceeds authorized pilot maximum reservation"),
      });

      // 3b. Changed model configuration (attempting to execute with flash-lite under a Hydrogen authorization) -> rejected before SDK
      const wrongModelGuard = new EducationalExamExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
      });
      const wrongModelTransport = createGuardedHydrogenExamTransport({
        liveEnabled: true,
        authorization: pilotAuth,
        sources: local.repositories.sources,
        apiKey: SYNTHETIC_API_KEY,
        modelId: GEMINI_4_HYDROGEN_MODEL_ID,
        usdToMyrRate: 4.5,
        expenditureGuard: wrongModelGuard,
        transportOverrideForTest: async () => {
          sdkCalls += 1;
          return makeValidWireResponse();
        },
      });
      await expect(
        createExamDraftGenerator(
          local.repositories,
          createGeminiExamGeneration({
            model: GEMINI_EXAM_FLASH_LITE_MODEL,
            transport: wrongModelTransport.transport,
          }),
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        }),
      ).rejects.toMatchObject({
        code: "INVALID_INPUT",
        message: expect.stringContaining("does not match pinned model"),
      });

      // 4. Changed admitted evidence content in SQLite under the EXACT same documentId + segmentId
      //    (even when a caller passes a stale pre-mutation SourceContext directly to runtime.generation!)
      const stalePreMutationContext = resolveInstructionalContext(
        [firstRef],
        local.repositories.sources,
        confirmed.structuralSourceReferences,
      );
      const mutatedNotes = {
        ...notes,
        segments: [
          {
            ...notes.segments[0]!,
            text: "CONFIDENTIAL TAMPERED CONTENT THAT MUST NEVER REACH GEMINI.",
          },
          ...notes.segments.slice(1),
        ],
      };
      // Mutate persisted SQLite row out-of-band under the exact same documentId + segmentId
      const tamperDb = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"));
      try {
        tamperDb
          .prepare("UPDATE source_documents SET payload = ? WHERE id = ?")
          .run(JSON.stringify(mutatedNotes), notes.id);
      } finally {
        tamperDb.close();
      }

      await expect(
        generate({ blueprint: confirmed, instructionalReferences: [firstRef] }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("does not match the authorized pilot evidence"),
      });
      await expect(
        runtime.generation.generateExam({
          blueprint: confirmed,
          instructionalSources: stalePreMutationContext,
        }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("persisted instructional evidence has changed"),
      });

      expect(sdkCalls).toBe(0);
      expect(local.usageLedger.listForMonth("2026-12")).toHaveLength(0);
    });

    it("keeps authorization irreversibly consumed after post-dispatch cancellation, timeout, invalid output, and provider failure; handles proven pre-dispatch failure safely", async () => {
      const confirmed = makeFourLeafBlueprint();
      const env = makeLiveEnv();
      const fixedNow = () => new Date("2026-12-13T16:30:00.000Z");

      // A. Post-dispatch cancellation -> permanently consumed!
      {
        const auth = issuePilotAuth({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        let entered!: () => void;
        const dispatched = new Promise<void>((r) => {
          entered = r;
        });
        let sdkCalls = 0;
        const controller = new AbortController();
        const rt = createEducationalExamServiceRuntime({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          liveAuthorization: auth,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async ({ abortSignal }) => {
            sdkCalls += 1;
            entered();
            await new Promise<void>((_res, rej) => {
              abortSignal.addEventListener("abort", () => rej(new Error("aborted")), {
                once: true,
              });
            });
            return makeValidWireResponse();
          },
        });
        const pending = createExamDraftGenerator(local.repositories, rt.generation)(
          { blueprint: confirmed, instructionalReferences: [firstRef] },
          { signal: controller.signal },
        );
        await dispatched;
        controller.abort();
        await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
        await rt.transportHandle!.whenIdle();

        await expect(
          createExamDraftGenerator(
            local.repositories,
            rt.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("already been consumed"),
        });
        expect(sdkCalls).toBe(1);
      }

      // B. Post-dispatch timeout -> permanently consumed!
      {
        const auth = issuePilotAuth({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        let sdkCalls = 0;
        const rt = createEducationalExamServiceRuntime({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          liveAuthorization: auth,
          maxRequestDeadlineMs: 25,
          postAbortSettleGraceMs: 200,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async ({ abortSignal }) => {
            sdkCalls += 1;
            await new Promise<void>((_res, rej) => {
              abortSignal.addEventListener("abort", () => rej(new Error("timed out")), {
                once: true,
              });
            });
            return makeValidWireResponse();
          },
        });
        await expect(
          createExamDraftGenerator(
            local.repositories,
            rt.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
        await rt.transportHandle!.whenIdle();

        await expect(
          createExamDraftGenerator(
            local.repositories,
            rt.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("already been consumed"),
        });
        expect(sdkCalls).toBe(1);
      }

      // C. Post-dispatch invalid provider JSON -> permanently consumed!
      {
        const auth = issuePilotAuth({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        let sdkCalls = 0;
        const rt = createEducationalExamServiceRuntime({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          liveAuthorization: auth,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            sdkCalls += 1;
            return makeValidWireResponse({
              candidates: [
                {
                  index: 0,
                  finishReason: FinishReason.STOP,
                  content: { role: "model", parts: [{ text: "{malformed-json" }] },
                },
              ],
            });
          },
        });
        await expect(
          createExamDraftGenerator(
            local.repositories,
            rt.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

        await expect(
          createExamDraftGenerator(
            local.repositories,
            rt.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("already been consumed"),
        });
        expect(sdkCalls).toBe(1);
      }

      // D. Post-dispatch HTTP 503 failure -> permanently consumed!
      {
        const loopback = await startLoopbackGeminiServer((_req, res) => {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "down" } }));
        });
        try {
          const auth = issuePilotAuth({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          });
          const rt = createEducationalExamServiceRuntime({
            env,
            usageLedger: local.usageLedger,
            sources: local.repositories.sources,
            liveAuthorization: auth,
            testEndpointBaseUrl: loopback.baseUrl,
            coordinator: new VisionExecutionCoordinator(),
            now: fixedNow,
          });
          await expect(
            createExamDraftGenerator(
              local.repositories,
              rt.generation,
            )({
              blueprint: confirmed,
              instructionalReferences: [firstRef],
            }),
          ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
          expect(loopback.requests).toHaveLength(1);

          await expect(
            createExamDraftGenerator(
              local.repositories,
              rt.generation,
            )({
              blueprint: confirmed,
              instructionalReferences: [firstRef],
            }),
          ).rejects.toMatchObject({
            code: "PROVIDER_UNAVAILABLE",
            message: expect.stringContaining("already been consumed"),
          });
          expect(loopback.requests).toHaveLength(1);
        } finally {
          await loopback.close();
        }
      }

      // E. Proven pre-dispatch failure policy: pre-dispatch cancellation commits confirmed-not-dispatched
      //    at RM0, blocks rebinding the same authorizationId to a different run/material, allows ONE
      //    retry of the exact same immutable authorization, and permanently consumes it on dispatch.
      {
        const auth = issuePilotAuth({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        let sdkCalls = 0;
        const controller = new AbortController();
        const rtPreCancel = createEducationalExamServiceRuntime({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          liveAuthorization: auth,
          coordinator: new VisionExecutionCoordinator(),
          now: () => new Date("2027-03-01T10:00:00.000Z"),
          beforeDispatchForTest: () => {
            controller.abort();
          },
          transportOverrideForTest: async () => {
            sdkCalls += 1;
            return makeValidWireResponse();
          },
        });
        await expect(
          createExamDraftGenerator(local.repositories, rtPreCancel.generation)(
            { blueprint: confirmed, instructionalReferences: [firstRef] },
            { signal: controller.signal },
          ),
        ).rejects.toMatchObject({ code: "CANCELLED" });
        await rtPreCancel.transportHandle!.whenIdle();
        expect(sdkCalls).toBe(0);
        const preRow = local.usageLedger.get(rtPreCancel.transportHandle!.getLastAttemptId()!)!;
        expect(preRow.accountingState).toBe("confirmed-not-dispatched");
        expect(preRow.transportState).toBe("not-dispatched");
        expect(preRow.effectiveMicroMyr).toBe(0);

        // Cannot rebind the same authorizationId to a different run or material even after pre-dispatch cancel!
        const rebindAttempt = local.usageLedger.reserveExamAttempt({
          attemptId: randomUUID(),
          runId: randomUUID(),
          authorizationId: auth.authorizationId,
          authorizationBindingSha256: TEST_BINDING_SHA256_B,
          ownerProcessId: `pid:${process.pid}:${randomUUID()}`,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          accountingMonth: "2027-03",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
          createdAt: "2027-03-01T10:01:00.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 25_000_000,
            perRunCapMicroMyr: 8_000_000,
            maxAttemptsPerRun: 1,
          },
        });
        expect(rebindAttempt.ok).toBe(false);
        if (!rebindAttempt.ok) {
          expect(rebindAttempt.reason).toBe("AUTHORIZATION_BINDING_MISMATCH");
        }

        // Retrying the exact same immutable authorization succeeds once, then permanently consumes it!
        const rtRetry = createEducationalExamServiceRuntime({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          liveAuthorization: auth,
          coordinator: new VisionExecutionCoordinator(),
          now: () => new Date("2027-03-01T10:02:00.000Z"),
          transportOverrideForTest: async () => {
            sdkCalls += 1;
            return makeValidWireResponse();
          },
        });
        const retryDraft = await createExamDraftGenerator(
          local.repositories,
          rtRetry.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        expect(retryDraft.kind).toBe("exam");
        expect(sdkCalls).toBe(1);

        // Subsequent reuse is now permanently consumed
        await expect(
          createExamDraftGenerator(
            local.repositories,
            rtRetry.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("already been consumed"),
        });
        expect(sdkCalls).toBe(1);
      }
    });
  });

  describe("OBS-54-03 — Durable cross-connection in-flight dispatch protection & recovery", () => {
    function makeLiveEnv() {
      return parseEnv({
        NODE_ENV: "test",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-4-hydrogen",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
      });
    }

    it("maintains cross-connection durable exclusion past deadline and abort grace until authoritative transport completion, reconciles late usage, enforces owner-qualified idempotent completion, and allows ordinary subsequent authorized requests", async () => {
      const connA = openLocalPersistence(root);
      const connB = openLocalPersistence(root);
      const confirmed = makeFourLeafBlueprint();
      const authA = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [firstRef],
      });
      const authB = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [firstRef],
      });
      const authC = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [firstRef],
      });
      const env = makeLiveEnv();
      const fixedNow = () => new Date("2026-12-13T17:00:00.000Z");

      let enteredA!: () => void;
      const dispatchedA = new Promise<void>((r) => {
        enteredA = r;
      });
      let finishHungA!: (value: unknown) => void;
      const hungPromiseA = new Promise<unknown>((r) => {
        finishHungA = r;
      });
      let sdkCallsB = 0;

      try {
        const runtimeA = createEducationalExamServiceRuntime({
          env,
          usageLedger: connA.usageLedger,
          sources: connA.repositories.sources,
          liveAuthorization: authA,
          maxRequestDeadlineMs: 25,
          postAbortSettleGraceMs: 20,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            enteredA();
            return hungPromiseA;
          },
        });
        const runtimeB = createEducationalExamServiceRuntime({
          env,
          usageLedger: connB.usageLedger,
          sources: connB.repositories.sources,
          liveAuthorization: authB,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            sdkCallsB += 1;
            return makeValidWireResponse();
          },
        });

        // 1. Request A starts; while active, connection B is blocked before reaching SDK
        const promiseA = createExamDraftGenerator(
          connA.repositories,
          runtimeA.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        await dispatchedA;

        await expect(
          createExamDraftGenerator(
            connB.repositories,
            runtimeB.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
        expect(sdkCallsB).toBe(0);

        // 2. Request A expires BOTH deadline AND post-abort grace -> settles financially as
        //    unknown-potentially-chargeable / unsettled-after-abort, YET transport_state REMAINS 'active'!
        await expect(promiseA).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("deadline"),
        });

        const attemptAId = runtimeA.transportHandle!.getLastAttemptId()!;
        const afterGraceRow = connB.usageLedger.get(attemptAId)!;
        expect(afterGraceRow.accountingState).toBe("unknown-potentially-chargeable");
        expect(afterGraceRow.outcomeCategory).toBe("unsettled-after-abort");
        expect(afterGraceRow.effectiveMicroMyr).toBe(7_216_128);
        expect(afterGraceRow.transportState).toBe("active");
        expect(afterGraceRow.transportCompletedAt).toBeNull();
        expect(runtimeB.transportHandle!.isOperationInFlight()).toBe(true);

        // 3. Second independent runtime on connection B CANNOT bypass exclusion after grace expiry!
        await expect(
          createExamDraftGenerator(
            connB.repositories,
            runtimeB.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("durably active in SQLite"),
        });
        expect(sdkCallsB).toBe(0);

        // Direct SQLite reservation from connection B also returns CONCURRENT_OPERATION_ACTIVE
        const directBlocked = connB.usageLedger.reserveExamAttempt({
          attemptId: randomUUID(),
          runId: authB.runId,
          authorizationId: authB.authorizationId,
          authorizationBindingSha256: TEST_BINDING_SHA256_B,
          ownerProcessId: runtimeB.expenditureGuard!.getOwnerProcessId(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          accountingMonth: "2026-12",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
          createdAt: "2026-12-13T17:00:05.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 25_000_000,
            perRunCapMicroMyr: 8_000_000,
            maxAttemptsPerRun: 1,
          },
        });
        expect(directBlocked.ok).toBe(false);
        if (!directBlocked.ok) {
          expect(directBlocked.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
        }

        // 4. Foreign owner (connection B) CANNOT release attempt A's durable transport ownership!
        expect(() =>
          connB.usageLedger.completeAttemptTransport({
            attemptId: attemptAId,
            ownerProcessId: runtimeB.expenditureGuard!.getOwnerProcessId(),
            completedAt: "2026-12-13T17:00:06.000Z",
            expectedOperationKind: "exam-generation",
          }),
        ).toThrow(UsageLedgerOwnershipError);
        expect(connB.usageLedger.get(attemptAId)!.transportState).toBe("active");

        // 5. Late provider response arrives on A -> reconciles late usage AND transitions transport_state='completed'!
        finishHungA(makeValidWireResponse());
        await runtimeA.transportHandle!.whenIdle();

        const completedA = connB.usageLedger.get(attemptAId)!;
        expect(completedA.accountingState).toBe("measured");
        expect(completedA.outcomeCategory).toBe("timeout");
        expect(completedA.measuredMicroMyr).toBe(43_943);
        expect(completedA.transportState).toBe("completed");
        expect(completedA.transportCompletedAt).not.toBeNull();
        expect(runtimeB.transportHandle!.isOperationInFlight()).toBe(false);

        // Duplicate completion by owner A is idempotent!
        const dupComplete = runtimeA.expenditureGuard!.completeTransport(attemptAId);
        expect(dupComplete.ok).toBe(true);
        if (dupComplete.ok) {
          expect(dupComplete.record.transportState).toBe("completed");
        }

        // 6. Now runtimeB with its own valid single-use authB dispatches cleanly!
        let enteredB!: () => void;
        const dispatchedB = new Promise<void>((r) => {
          enteredB = r;
        });
        let finishB!: (value: unknown) => void;
        const gatedB = new Promise<unknown>((r) => {
          finishB = r;
        });
        const runtimeBGated = createEducationalExamServiceRuntime({
          env,
          usageLedger: connB.usageLedger,
          sources: connB.repositories.sources,
          liveAuthorization: authB,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            sdkCallsB += 1;
            enteredB();
            return gatedB;
          },
        });
        const promiseB = createExamDraftGenerator(
          connB.repositories,
          runtimeBGated.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        await dispatchedB;

        // Re-running owner A's completion cannot release attempt B's active transport ownership!
        expect(runtimeA.expenditureGuard!.completeTransport(attemptAId).ok).toBe(true);
        const attemptBId = runtimeBGated.transportHandle!.getLastAttemptId()!;
        expect(connB.usageLedger.get(attemptBId)!.transportState).toBe("active");

        finishB(makeValidWireResponse());
        const savedB = await promiseB;
        expect(savedB.kind).toBe("exam");
        expect(sdkCallsB).toBe(1);
        expect(connB.usageLedger.get(attemptBId)!.transportState).toBe("completed");

        // 7. Ordinary completed request B did NOT permanently block subsequent separately authorized pilot C!
        const runtimeC = createEducationalExamServiceRuntime({
          env,
          usageLedger: connB.usageLedger,
          sources: connB.repositories.sources,
          liveAuthorization: authC,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => makeValidWireResponse(),
        });
        const savedC = await createExamDraftGenerator(
          connB.repositories,
          runtimeC.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        expect(savedC.kind).toBe("exam");
      } finally {
        connA.close();
        connB.close();
      }
    });

    it("preserves unresolved financial exposure AND durable dispatch exclusion across restart for dispatched crashes, requiring explicit audited operator recovery", () => {
      const deadOwner = `pid:999997:${randomUUID()}`;
      const crashedAttemptId = randomUUID();
      const crashedRunId = randomUUID();
      const crashedAuthId = randomUUID();
      const fixedNow = () => new Date("2026-12-13T18:00:00.000Z");

      // 1. Dead process reserves AND claims dispatch (transport_state = 'active'), then crashes
      const deadGuard = new EducationalExamExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        ownerProcessId: deadOwner,
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
      });
      expect(
        deadGuard.reserveBeforeDispatch({
          attemptId: crashedAttemptId,
          runId: crashedRunId,
          authorizationId: crashedAuthId,
          authorizationBindingSha256: TEST_BINDING_SHA256,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        }).ok,
      ).toBe(true);
      expect(deadGuard.claimDispatch(crashedAttemptId, { trackTransport: true }).ok).toBe(true);

      // 2. Restarted process reopens database and runs automatic abandoned-reservation recovery
      const restarted = openLocalPersistence(root);
      try {
        const restartedGuard = new EducationalExamExpenditureGuard({
          ledger: restarted.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: () => new Date("2026-12-13T20:00:00.000Z"), // 2 hours later: elapsed time must NOT auto-expire exclusion!
        });

        const rec = restartedGuard.recoverAbandonedReservations((ownerId) => ownerId === deadOwner);
        expect(rec.recovered.map((r) => r.attemptId)).toEqual([crashedAttemptId]);
        expect(rec.activeTransportsPendingOperatorRecovery.map((r) => r.attemptId)).toEqual([
          crashedAttemptId,
        ]);

        const crashedRow = restarted.usageLedger.get(crashedAttemptId)!;
        expect(crashedRow.accountingState).toBe("unknown-potentially-chargeable");
        expect(crashedRow.outcomeCategory).toBe("recovered-abandoned-reservation");
        expect(crashedRow.effectiveMicroMyr).toBe(7_216_128);
        expect(crashedRow.transportState).toBe("active"); // Restart does NOT prove remote completion!

        // New separately authorized attempt is STILL blocked across restart!
        const blockedAfterRestart = restartedGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          runId: randomUUID(),
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256_B,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        });
        expect(blockedAfterRestart.ok).toBe(false);
        if (!blockedAfterRestart.ok) {
          expect(blockedAfterRestart.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
        }

        // Recovery rejects unconfirmed live owner
        expect(() =>
          restartedGuard.recoverAbandonedActiveTransport({
            attemptId: crashedAttemptId,
            authorizedByOperator: true,
            operatorId: "ops-lead",
            evidenceRef: "INC-2026-12-13-01",
            recoveryNote: "Verified PID terminated and checked AI Studio usage logs.",
            unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve",
            confirmedNoKnownUnpersistedUsage: true,
            isOwnerProcessConfirmedDead: () => false,
          }),
        ).toThrow(UsageLedgerConflictError);

        // OBS-54-03B: Ordinary recovery without explicit unsettledAccountingAction is refused on recovered-abandoned-reservation
        expect(() =>
          restartedGuard.recoverAbandonedActiveTransport({
            attemptId: crashedAttemptId,
            authorizedByOperator: true,
            operatorId: "ops-lead",
            evidenceRef: "INC-2026-12-13-01",
            recoveryNote: "Missing unsettledAccountingAction must fail.",
            isOwnerProcessConfirmedDead: (ownerId) => ownerId === deadOwner,
          }),
        ).toThrow(UsageLedgerConflictError);

        // OBS-54-03B: confirm-usage-unavailable-and-preserve-reserve requires explicit confirmedNoKnownUnpersistedUsage: true attestation
        expect(() =>
          restartedGuard.recoverAbandonedActiveTransport({
            attemptId: crashedAttemptId,
            authorizedByOperator: true,
            operatorId: "ops-lead",
            evidenceRef: "INC-2026-12-13-01",
            recoveryNote: "Missing attestation must fail.",
            unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve",
            isOwnerProcessConfirmedDead: (ownerId) => ownerId === deadOwner,
          }),
        ).toThrow(UsageLedgerConflictError);

        // 3. Explicit audited operator recovery releases exclusion while preserving RM7.216128 financial exposure
        const recoveredRow = restartedGuard.recoverAbandonedActiveTransport({
          attemptId: crashedAttemptId,
          authorizedByOperator: true,
          operatorId: "ops-lead",
          evidenceRef: "INC-2026-12-13-01",
          recoveryNote: "Verified originating PID terminated and reviewed provider logs.",
          unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve",
          confirmedNoKnownUnpersistedUsage: true,
          isOwnerProcessConfirmedDead: (ownerId) => ownerId === deadOwner,
        });
        expect(recoveredRow.transportState).toBe("recovered-abandoned");
        expect(recoveredRow.accountingState).toBe("unknown-potentially-chargeable");
        expect(recoveredRow.measuredMicroMyr).toBeNull();
        expect(recoveredRow.effectiveMicroMyr).toBe(7_216_128);
        expect(recoveredRow.transportRecoveryAudit).toMatchObject({
          operatorId: "ops-lead",
          evidenceRef: "INC-2026-12-13-01",
          ownerProcessId: deadOwner,
          ownerConfirmedDead: true,
          financialCommitmentPreservedMicroMyr: 7_216_128,
          unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve",
          confirmedNoKnownUnpersistedUsage: true,
        });

        // Idempotent repeat succeeds; conflicting repeat throws
        expect(
          restartedGuard.recoverAbandonedActiveTransport({
            attemptId: crashedAttemptId,
            authorizedByOperator: true,
            operatorId: "ops-lead",
            evidenceRef: "INC-2026-12-13-01",
            recoveryNote: "Verified originating PID terminated and reviewed provider logs.",
            unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve",
            confirmedNoKnownUnpersistedUsage: true,
            isOwnerProcessConfirmedDead: (ownerId) => ownerId === deadOwner,
          }).transportState,
        ).toBe("recovered-abandoned");
        expect(() =>
          restartedGuard.recoverAbandonedActiveTransport({
            attemptId: crashedAttemptId,
            authorizedByOperator: true,
            operatorId: "other-operator",
            evidenceRef: "OTHER-REF",
            recoveryNote: "Conflicting note",
            unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve",
            confirmedNoKnownUnpersistedUsage: true,
            isOwnerProcessConfirmedDead: (ownerId) => ownerId === deadOwner,
          }),
        ).toThrow(UsageLedgerConflictError);

        // 4. Subsequent separately authorized operation now succeeds while RM7.216128 commitment stays intact!
        const admittedAfterRecovery = restartedGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          runId: randomUUID(),
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256_B,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        });
        expect(admittedAfterRecovery.ok).toBe(true);
        if (admittedAfterRecovery.ok) {
          expect(admittedAfterRecovery.monthlyCommittedAfterMicroMyr).toBe(7_216_128 * 2);
        }
      } finally {
        restarted.close();
      }
    });
  });

  describe("OBS-54-04 — Total authorized monthly ceiling vs. remaining local headroom", () => {
    it("verifies RM2 existing + RM8 ceiling refuses RM7.216128, never auto-raises persisted policy, and RM10 authorized ceiling admits RM7.216128 cleanly", async () => {
      const fixedNow = () => new Date("2026-12-13T19:00:00.000Z");
      const confirmed = makeFourLeafBlueprint();

      // Seed RM2.00 (2,000,000 micro-MYR) of existing measured vision expenditure in 2026-12
      const visionGuard = new VisionExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 8_000_000, // Initial persisted policy = RM8 total ceiling
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
      });
      const vAttemptId = randomUUID();
      const vRes = visionGuard.reserveBeforeDispatch({
        attemptId: vAttemptId,
        jobId: randomUUID(),
        prospectiveSourceId: randomUUID(),
        regionId: "p1-r1",
        visualAssetId: randomUUID(),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "exp07-prompt-v2",
        responseSchemaVersion: "exp07-response-v2",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 2_000_000,
      });
      expect(vRes.ok).toBe(true);
      expect(visionGuard.claimDispatch(vAttemptId).ok).toBe(true);
      expect(
        visionGuard.settleAttempt({
          attemptId: vAttemptId,
          accountingState: "measured",
          returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          inputTokenCount: 1000,
          cachedInputTokenCount: 0,
          outputTokenCount: 500,
          thinkingTokenCount: 100,
          totalTokenCount: 1600,
          modalityDetails: null,
          measuredMicroMyr: 2_000_000,
          outcomeCategory: "validated-observation",
        }).ok,
      ).toBe(true);
      expect(local.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(2_000_000);

      // 1. Misconfigured RM8 total ceiling -> remaining headroom = RM6.00 < RM7.216128 -> REFUSED!
      let sdkCalls = 0;
      const envRm8 = parseEnv({
        NODE_ENV: "test",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-4-hydrogen",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "8000000",
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
      });
      const auth = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [firstRef],
      });
      const rtRm8 = createEducationalExamServiceRuntime({
        env: envRm8,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        liveAuthorization: auth,
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
        transportOverrideForTest: async () => {
          sdkCalls += 1;
          return makeValidWireResponse();
        },
      });
      await expect(
        createExamDraftGenerator(
          local.repositories,
          rtRm8.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("Monthly expenditure cap exceeded"),
      });
      expect(sdkCalls).toBe(0);

      // 2. Raising env to RM10 WITHOUT explicit operator policy update does NOT auto-raise persisted RM8!
      const envRm10 = parseEnv({
        NODE_ENV: "test",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-4-hydrogen",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "10000000",
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
      });
      const rtStillCappedAtRm8 = createEducationalExamServiceRuntime({
        env: envRm10,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        liveAuthorization: auth,
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
        transportOverrideForTest: async () => {
          sdkCalls += 1;
          return makeValidWireResponse();
        },
      });
      expect(
        local.usageLedger.getMonthlyBudgetPolicy("2026-12")?.authorizedMonthlyCapMicroMyr,
      ).toBe(8_000_000);
      await expect(
        createExamDraftGenerator(
          local.repositories,
          rtStillCappedAtRm8.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("Monthly expenditure cap exceeded"),
      });
      expect(sdkCalls).toBe(0);

      // 3. Explicit operator policy authorization raises total ceiling to RM10 -> RM10 - RM2 = RM8 headroom -> ADMITS RM7.216128!
      local.usageLedger.setAuthorizedMonthlyBudgetPolicy({
        accountingMonth: "2026-12",
        authorizedMonthlyCapMicroMyr: 10_000_000,
        authorizedByOperator: true,
        updatedAt: fixedNow().toISOString(),
      });
      const rtRm10Authorized = createEducationalExamServiceRuntime({
        env: envRm10,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        liveAuthorization: auth,
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
        transportOverrideForTest: async () => {
          sdkCalls += 1;
          return makeValidWireResponse();
        },
      });
      const draft = await createExamDraftGenerator(
        local.repositories,
        rtRm10Authorized.generation,
      )({
        blueprint: confirmed,
        instructionalReferences: [firstRef],
      });
      expect(draft.kind).toBe("exam");
      expect(sdkCalls).toBe(1);
    });
  });

  describe("PF-05.4-B-R2 — Exact original selection binding (OBS-54-02) & fail-closed late settlement (OBS-54-03)", () => {
    function makeLiveEnv() {
      return parseEnv({
        NODE_ENV: "test",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-4-hydrogen",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
      });
    }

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

    it("OBS-54-02 (R2): rejects native-segment+chart, whole-document, different-source-same-text, and forged contexts without consuming authorization, then succeeds on exact approved selection", async () => {
      const enriched = persistEnrichedSource(local);
      const nativeRef = { documentId: enriched.id, segmentId: enriched.segments[0]!.id };
      const chartRef = { documentId: enriched.id, segmentId: enriched.segments[1]!.id };
      const wholeDocRef = { documentId: enriched.id };

      // Second distinct persisted document whose segment has IDENTICAL verbatim text to enriched.segments[0]
      const cloneDocId = idFor(950);
      const cloneSegId = idFor(951);
      local.repositories.sources.save({
        id: cloneDocId,
        fileName: "Clone with identical text.pdf",
        format: "pdf",
        status: "ready",
        segments: [
          {
            id: cloneSegId,
            text: enriched.segments[0]!.text,
            locator: { kind: "pdf-page", pageNumber: 1 },
          },
        ],
        warnings: [],
      });

      const confirmed = makeFourLeafBlueprint();
      const pilotAuth = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [nativeRef],
      });

      const loopback = await startLoopbackGeminiServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeValidWireResponse()));
      });

      try {
        const runtime = createEducationalExamServiceRuntime({
          env: makeLiveEnv(),
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          liveAuthorization: pilotAuth,
          testEndpointBaseUrl: loopback.baseUrl,
          coordinator: new VisionExecutionCoordinator(),
          now: () => new Date("2026-12-13T20:00:00.000Z"),
        });
        const generate = createExamDraftGenerator(local.repositories, runtime.generation);

        // 1. Original failing case A: approved native segment + excluded chart (same native-text projection!) -> REJECTED
        await expect(
          generate({
            blueprint: confirmed,
            instructionalReferences: [nativeRef, chartRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("Original instructional reference selection"),
        });

        // 2. Original failing case B: whole-document selection when only 1 native segment was approved -> REJECTED
        await expect(
          generate({
            blueprint: confirmed,
            instructionalReferences: [wholeDocRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("Original instructional reference selection"),
        });

        // 3. Different source selection with identical projected text -> REJECTED
        await expect(
          generate({
            blueprint: confirmed,
            instructionalReferences: [{ documentId: cloneDocId, segmentId: cloneSegId }],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("Original instructional reference selection"),
        });

        // 4. Forged / cloned / mutated SourceContext passed directly to runtime.generation -> REJECTED
        const realContext = resolveInstructionalContext(
          [nativeRef],
          local.repositories.sources,
          confirmed.structuralSourceReferences,
        );
        const forgedClone = structuredClone(realContext);
        await expect(
          runtime.generation.generateExam({
            blueprint: confirmed,
            instructionalSources: forgedClone,
          }),
        ).rejects.toMatchObject({
          code: "INVALID_INPUT",
          message: expect.stringContaining("intact instructional context"),
        });

        // 5. Modified blueprint -> REJECTED
        await expect(
          generate({
            blueprint: { ...confirmed, title: "Tampered Title" },
            instructionalReferences: [nativeRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("blueprint contents differ"),
        });

        // Confirm ALL rejected requests had ZERO side effects:
        // zero reservations, authorization still unconsumed, zero SDK requests, zero saved exams
        expect(local.usageLedger.listForMonth("2026-12")).toHaveLength(0);
        expect(local.usageLedger.listForAuthorization(pilotAuth.authorizationId)).toHaveLength(0);
        expect(loopback.requests).toHaveLength(0);
        expect(countSavedAssessments()).toBe(0);

        // 6. Duplicate references are rejected per canonical `SourceReferenceListSchema` (zero side effects)
        await expect(
          generate({
            blueprint: confirmed,
            instructionalReferences: [
              {
                documentId: nativeRef.documentId.toUpperCase(),
                segmentId: nativeRef.segmentId.toUpperCase(),
              },
              nativeRef,
            ],
          }),
        ).rejects.toMatchObject({ code: "INVALID_INPUT" });
        expect(local.usageLedger.listForAuthorization(pilotAuth.authorizationId)).toHaveLength(0);
        expect(loopback.requests).toHaveLength(0);

        // 7. Equivalent canonical reference (case-insensitive uppercase UUIDs) matches documented
        //    canonical semantics and consumes the unused authorization cleanly ONCE!
        const saved = await generate({
          blueprint: confirmed,
          instructionalReferences: [
            {
              documentId: nativeRef.documentId.toUpperCase(),
              segmentId: nativeRef.segmentId.toUpperCase(),
            },
          ],
        });
        expect(saved.kind).toBe("exam");
        expect(loopback.requests).toHaveLength(1);
        expect(countSavedAssessments()).toBe(1);
        expect(local.usageLedger.listForAuthorization(pilotAuth.authorizationId)).toHaveLength(1);

        // Verify privacy isolation: zero excluded chart/AI text or raw selection metadata leaked to wire
        const rawWire = JSON.stringify(loopback.requests[0]!.body);
        expect(rawWire).not.toContain("Visual estimate");
        expect(rawWire).not.toContain("Running header");
        expect(rawWire).not.toContain(enriched.segments[1]!.id);

        // Authorization is now durably consumed; exact selection cannot run a second time
        await expect(
          generate({
            blueprint: confirmed,
            instructionalReferences: [nativeRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("already been consumed"),
        });
        expect(loopback.requests).toHaveLength(1);
      } finally {
        await loopback.close();
      }
    });

    it("OBS-54-02 (R2): rejects modified persisted evidence even when exact original selection matches", async () => {
      const enriched = persistEnrichedSource(local);
      const nativeRef = { documentId: enriched.id, segmentId: enriched.segments[0]!.id };
      const confirmed = makeFourLeafBlueprint();
      const pilotAuth = issuePilotAuth({
        blueprint: confirmed,
        instructionalReferences: [nativeRef],
      });

      let sdkCalls = 0;
      const runtime = createEducationalExamServiceRuntime({
        env: makeLiveEnv(),
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        liveAuthorization: pilotAuth,
        coordinator: new VisionExecutionCoordinator(),
        now: () => new Date("2026-12-13T20:05:00.000Z"),
        transportOverrideForTest: async () => {
          sdkCalls += 1;
          return makeValidWireResponse();
        },
      });

      const tampered = structuredClone(enriched);
      tampered.segments[0]!.text = "TAMPERED PERSISTED EVIDENCE TEXT";
      const rawDb = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"));
      try {
        rawDb
          .prepare("UPDATE source_documents SET payload = ? WHERE id = ?")
          .run(JSON.stringify(tampered), enriched.id);
      } finally {
        rawDb.close();
      }

      await expect(
        createExamDraftGenerator(
          local.repositories,
          runtime.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [nativeRef],
        }),
      ).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        message: expect.stringContaining("does not match the authorized pilot evidence"),
      });
      expect(sdkCalls).toBe(0);
      expect(local.usageLedger.listForMonth("2026-12")).toHaveLength(0);
      expect(countSavedAssessments()).toBe(0);
    });

    it("OBS-54-03 (R2): retains durable transport exclusion and blocks both exam and vision across connections when SQLite rejects late 9,487,125 micro-MYR overage reconciliation, then retries idempotently without re-dispatch", async () => {
      const connA = openLocalPersistence(root);
      const connB = openLocalPersistence(root);
      const connVision = openLocalPersistence(root);
      const dbPath = path.join(root, ".data", "paperforge.sqlite");
      const confirmed = makeFourLeafBlueprint();
      const authA = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
      const authB = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
      const env = makeLiveEnv();
      const fixedNow = () => new Date("2026-12-13T21:00:00.000Z");

      // Exact reviewer usage producing 9,487,125 micro-MYR at RM4.50/USD:
      // 1,350,000 * $1.50/1M = $2.025000; (8,100 + 3,000) * $7.50/1M = $0.083250;
      // total = $2.108250 * 4.50 = RM 9.487125 = 9,487,125 micro-MYR (overage = 2,270,997 micro-MYR)
      const lateOverageResponse = makeValidWireResponse({
        usageMetadata: {
          promptTokenCount: 1_350_000,
          cachedContentTokenCount: 0,
          candidatesTokenCount: 8_100,
          thoughtsTokenCount: 3_000,
          totalTokenCount: 1_361_100,
        },
      });

      let finishLate!: (value: unknown) => void;
      const hungPromise = new Promise<unknown>((r) => {
        finishLate = r;
      });
      let sdkCallsA = 0;
      let sdkCallsB = 0;
      const diagnosticsA: EducationalExamProviderDiagnostic[] = [];

      try {
        const runtimeA = createEducationalExamServiceRuntime({
          env,
          usageLedger: connA.usageLedger,
          sources: connA.repositories.sources,
          liveAuthorization: authA,
          maxRequestDeadlineMs: 25,
          postAbortSettleGraceMs: 20,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          onProviderDiagnostic: (d) => diagnosticsA.push(d),
          transportOverrideForTest: async () => {
            sdkCallsA += 1;
            return hungPromise;
          },
        });
        const runtimeB = createEducationalExamServiceRuntime({
          env,
          usageLedger: connB.usageLedger,
          sources: connB.repositories.sources,
          liveAuthorization: authB,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            sdkCallsB += 1;
            return makeValidWireResponse();
          },
        });
        const visionGuard = new VisionExpenditureGuard({
          ledger: connVision.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });

        // 1. Request A times out past deadline and post-abort grace -> unsettled-after-abort, transport_state='active'
        await expect(
          createExamDraftGenerator(
            connA.repositories,
            runtimeA.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("deadline"),
        });
        const attemptAId = runtimeA.transportHandle!.getLastAttemptId()!;
        expect(connA.usageLedger.get(attemptAId)?.outcomeCategory).toBe("unsettled-after-abort");
        expect(connA.usageLedger.get(attemptAId)?.transportState).toBe("active");

        // 2. Inject SQLite failure specifically rejecting the late reconciliation write!
        const faultDb = new DatabaseSync(dbPath);
        try {
          faultDb.exec(`
            CREATE TRIGGER trg_test_reject_late_overage_reconcile
            BEFORE UPDATE ON ai_usage_attempts
            WHEN NEW.outcome_category = 'reservation-overage'
            BEGIN
              SELECT RAISE(ABORT, 'injected SQLite rejection on late reconciliation');
            END;
          `);
        } finally {
          faultDb.close();
        }

        // 3. Late overage response arrives while SQLite rejects reconciliation
        finishLate(lateOverageResponse);
        await runtimeA.transportHandle!.whenIdle();

        // Verify fail-closed state:
        // - Originating runtime halted locally
        // - SQLite STILL retains original 7,216,128 reservation, unsettled-after-abort, AND transport_state = 'active'!
        // - Pending settlement clearly distinguishes known unpersisted 9,487,125 usage (persistedToSqlite: false)
        // - Zero examination created!
        expect(runtimeA.transportHandle!.isServiceFaulted()).toBe(true);
        expect(runtimeA.transportHandle!.isOperationInFlight()).toBe(true);
        const afterFailedWrite = connB.usageLedger.get(attemptAId)!;
        expect(afterFailedWrite.accountingState).toBe("unknown-potentially-chargeable");
        expect(afterFailedWrite.outcomeCategory).toBe("unsettled-after-abort");
        expect(afterFailedWrite.effectiveMicroMyr).toBe(7_216_128);
        expect(afterFailedWrite.measuredMicroMyr).toBeNull();
        expect(afterFailedWrite.transportState).toBe("active");
        expect(afterFailedWrite.transportCompletedAt).toBeNull();
        expect(countSavedAssessments()).toBe(0);
        expect(runtimeA.transportHandle!.getPendingSettlementSummary(attemptAId)).toEqual({
          attemptId: attemptAId,
          stage: "late-reconciliation",
          accountingState: "measured",
          measuredMicroMyr: 9_487_125,
          outcomeCategory: "reservation-overage",
          persistedToSqlite: false,
        });
        expect(
          diagnosticsA.some((d) =>
            d.safeSummary.includes("failed to persist in SQLite; prior reservation"),
          ),
        ).toBe(true);

        // Direct completeAttemptTransport on unresolved unsettled-after-abort row MUST fail!
        expect(() =>
          connA.usageLedger.completeAttemptTransport({
            attemptId: attemptAId,
            ownerProcessId: runtimeA.expenditureGuard!.getOwnerProcessId(),
            completedAt: "2026-12-13T21:00:10.000Z",
            expectedOperationKind: "exam-generation",
          }),
        ).toThrow(UsageLedgerConflictError);

        // 4. Independent educational runtime on connB CANNOT dispatch!
        await expect(
          createExamDraftGenerator(
            connB.repositories,
            runtimeB.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("durably active in SQLite"),
        });
        expect(sdkCallsB).toBe(0);

        // 5. Shared Vision guard on connVision ALSO CANNOT bypass the unsettled educational halt!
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
        if (!blockedVision.ok) {
          expect(blockedVision.reason).toBe("ACCOUNTING_FAULTED");
        }

        // 6. Foreign owner (connB) CANNOT reconcile or release attempt A's ownership!
        const foreignRetry = runtimeB.expenditureGuard!.retryPendingSettlement(attemptAId);
        expect(foreignRetry.ok).toBe(false);
        if (!foreignRetry.ok) {
          expect(foreignRetry.reason).toBe("UNAUTHORIZED_OWNER");
        }
        expect(() =>
          connB.usageLedger.completeAttemptTransport({
            attemptId: attemptAId,
            ownerProcessId: runtimeB.expenditureGuard!.getOwnerProcessId(),
            completedAt: "2026-12-13T21:00:11.000Z",
            expectedOperationKind: "exam-generation",
          }),
        ).toThrow(UsageLedgerOwnershipError);

        // 7. Restart (reopened DB) retains unresolved accounting protection for BOTH exam and vision
        //    and refuses ordinary silent abandoned-transport recovery without explicit unsettledAccountingAction!
        const reopened = openLocalPersistence(root);
        try {
          expect(reopened.usageLedger.hasUnsettledActiveExamTransport()).toBe(true);
          expect(reopened.usageLedger.get(attemptAId)?.transportState).toBe("active");
          expect(() =>
            reopened.usageLedger.recoverAbandonedActiveTransport({
              attemptId: attemptAId,
              authorizedByOperator: true,
              operatorId: "ops-lead",
              evidenceRef: "INC-SILENT",
              recoveryNote: "Attempting silent recovery without unsettledAccountingAction",
              isOwnerProcessConfirmedDead: () => true,
            }),
          ).toThrow(UsageLedgerConflictError);
        } finally {
          reopened.close();
        }

        // 8. Clear the injected SQLite fault and perform owner-qualified idempotent retry (ZERO new provider calls!)
        const clearDb = new DatabaseSync(dbPath);
        try {
          clearDb.exec("DROP TRIGGER trg_test_reject_late_overage_reconcile;");
        } finally {
          clearDb.close();
        }

        const retry1 = runtimeA.transportHandle!.retryPendingSettlement(attemptAId);
        expect(retry1.ok).toBe(true);
        if (retry1.ok) {
          expect(retry1.record.accountingState).toBe("measured");
          expect(retry1.record.measuredMicroMyr).toBe(9_487_125);
          expect(retry1.record.effectiveMicroMyr).toBe(9_487_125);
          expect(retry1.record.overageMicroMyr).toBe(9_487_125 - 7_216_128);
          expect(retry1.record.outcomeCategory).toBe("reservation-overage");
          expect(retry1.record.transportState).toBe("completed");
          expect(retry1.record.transportCompletedAt).not.toBeNull();
        }
        expect(runtimeA.transportHandle!.getPendingSettlementSummary(attemptAId)).toBeNull();
        expect(sdkCallsA).toBe(1); // Zero duplicate provider dispatch!
        expect(countSavedAssessments()).toBe(0);

        // Duplicate retry is 100% idempotent (zero duplicate expenditure accounting!)
        const retry2 = runtimeA.transportHandle!.retryPendingSettlement(attemptAId);
        expect(retry2.ok).toBe(true);
        if (retry2.ok) {
          expect(retry2.record.measuredMicroMyr).toBe(9_487_125);
          expect(retry2.record.transportState).toBe("completed");
        }
        expect(connB.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(9_487_125);

        // 9. Durable reservation-overage halt is NOW active across ALL connections for BOTH exam AND vision!
        expect(connB.usageLedger.hasUnresolvedExceptionalFault()).toBe(true);
        expect(visionGuard.isFaulted()).toBe(true);
        const visionStillHalted = visionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r2",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(visionStillHalted.ok).toBe(false);
        if (!visionStillHalted.ok) {
          expect(visionStillHalted.reason).toBe("ACCOUNTING_FAULTED");
        }
        await expect(
          createExamDraftGenerator(
            connB.repositories,
            runtimeB.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("unresolved exceptional accounting fault"),
        });
        expect(sdkCallsB).toBe(0);
      } finally {
        connA.close();
        connB.close();
        connVision.close();
      }
    });

    it("OBS-54-03 (R2): audited abandoned-transport recovery for unsettled-after-abort escalates to durable halt when retain-exceptional-halt is chosen and preserves full financial commitment", () => {
      const deadOwner = `pid:999991:${randomUUID()}`;
      const attemptId = randomUUID();
      const fixedNow = () => new Date("2026-12-13T21:30:00.000Z");

      const deadGuard = new EducationalExamExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 25_000_000,
        ownerProcessId: deadOwner,
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
      });
      expect(
        deadGuard.reserveBeforeDispatch({
          attemptId,
          runId: randomUUID(),
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        }).ok,
      ).toBe(true);
      expect(deadGuard.claimDispatch(attemptId, { trackTransport: true }).ok).toBe(true);
      expect(
        deadGuard.settleAttempt({
          attemptId,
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
        }).ok,
      ).toBe(true);

      // Process terminates before late reconciliation succeeds -> restart cannot silently clear it!
      const restarted = openLocalPersistence(root);
      try {
        expect(() =>
          restarted.usageLedger.recoverAbandonedActiveTransport({
            attemptId,
            authorizedByOperator: true,
            operatorId: "ops-lead",
            evidenceRef: "INC-2026-12-13-02",
            recoveryNote: "Missing unsettledAccountingAction must fail.",
            isOwnerProcessConfirmedDead: (id) => id === deadOwner,
          }),
        ).toThrow(UsageLedgerConflictError);

        // Escalate with retain-exceptional-halt -> clears active transport lock, preserves 7,216,128
        // financial commitment, AND keeps shared durable accounting halt active pending invoice audit!
        const recovered = restarted.usageLedger.recoverAbandonedActiveTransport({
          attemptId,
          authorizedByOperator: true,
          operatorId: "ops-lead",
          evidenceRef: "INC-2026-12-13-02",
          recoveryNote:
            "Originating process died after failed late reconciliation; retaining shared halt pending invoice verification.",
          unsettledAccountingAction: "retain-exceptional-halt",
          isOwnerProcessConfirmedDead: (id) => id === deadOwner,
        });
        expect(recovered.transportState).toBe("recovered-abandoned");
        expect(recovered.outcomeCategory).toBe("unrepresentable-usage");
        expect(recovered.effectiveMicroMyr).toBe(7_216_128);
        expect(recovered.transportRecoveryAudit?.unsettledAccountingAction).toBe(
          "retain-exceptional-halt",
        );
        expect(restarted.usageLedger.hasUnresolvedExceptionalFault()).toBe(true);

        // Shared vision guard remains halted until audited reconcileExceptionalFault() records invoice!
        const visionGuard = new VisionExpenditureGuard({
          ledger: restarted.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        expect(visionGuard.isFaulted()).toBe(true);

        restarted.usageLedger.reconcileExceptionalFault({
          attemptId,
          authorizedByOperator: true,
          operatorId: "ops-lead",
          billingEvidenceRef: "GCP-INV-9487125",
          reconciliationNote: "Verified actual provider invoice of RM9.487125.",
          verifiedMicroMyr: 9_487_125,
        });
        expect(restarted.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);
        expect(visionGuard.isFaulted()).toBe(false);
        expect(restarted.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(
          9_487_125,
        );
      } finally {
        restarted.close();
      }
    });

    it("OBS-54-03 (R2): normal-path settlement failure also retains durable transport exclusion without creating an exam and recovers via idempotent retry", async () => {
      const dbPath = path.join(root, ".data", "paperforge.sqlite");
      const connA = openLocalPersistence(root);
      const connB = openLocalPersistence(root);
      const confirmed = makeFourLeafBlueprint();
      const authA = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
      const authB = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
      const env = makeLiveEnv();
      const fixedNow = () => new Date("2026-12-13T22:00:00.000Z");

      try {
        const runtimeA = createEducationalExamServiceRuntime({
          env,
          usageLedger: connA.usageLedger,
          sources: connA.repositories.sources,
          liveAuthorization: authA,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            // Inject SQLite settlement failure AFTER dispatch has been claimed, right before normal settlement!
            const faultDb = new DatabaseSync(dbPath);
            try {
              faultDb.exec(`
                CREATE TRIGGER trg_test_reject_normal_settlement
                BEFORE UPDATE ON ai_usage_attempts
                WHEN NEW.accounting_state = 'measured'
                BEGIN
                  SELECT RAISE(ABORT, 'injected SQLite rejection on normal settlement');
                END;
              `);
            } finally {
              faultDb.close();
            }
            return makeValidWireResponse();
          },
        });

        await expect(
          createExamDraftGenerator(
            connA.repositories,
            runtimeA.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("durable transport exclusion retained"),
        });

        const attemptAId = runtimeA.transportHandle!.getLastAttemptId()!;
        expect(connB.usageLedger.get(attemptAId)?.accountingState).toBe("reserved");
        expect(connB.usageLedger.get(attemptAId)?.transportState).toBe("active");
        expect(countSavedAssessments()).toBe(0);

        // Second runtime on connB is blocked while normal settlement remains unresolved
        const runtimeB = createEducationalExamServiceRuntime({
          env,
          usageLedger: connB.usageLedger,
          sources: connB.repositories.sources,
          liveAuthorization: authB,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => makeValidWireResponse(),
        });
        await expect(
          createExamDraftGenerator(
            connB.repositories,
            runtimeB.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("durably active in SQLite"),
        });

        // Clear fault and retry pending normal settlement idempotently -> commits measured 43,943 + completed!
        const clearDb = new DatabaseSync(dbPath);
        try {
          clearDb.exec("DROP TRIGGER trg_test_reject_normal_settlement;");
        } finally {
          clearDb.close();
        }

        const retried = runtimeA.transportHandle!.retryPendingSettlement(attemptAId);
        expect(retried.ok).toBe(true);
        if (retried.ok) {
          expect(retried.record.accountingState).toBe("measured");
          expect(retried.record.measuredMicroMyr).toBe(43_943);
          expect(retried.record.transportState).toBe("completed");
        }
        // Now connB with separate authB succeeds!
        const savedB = await createExamDraftGenerator(
          connB.repositories,
          runtimeB.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });
        expect(savedB.kind).toBe("exam");
      } finally {
        connA.close();
        connB.close();
      }
    });
  });

  describe("PF-05.4-B-R3 — Conservative shared dispatch interlock & audited recovery (OBS-54-03A / OBS-54-03B)", () => {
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
    const makeLiveEnv = (overrides: Record<string, string> = {}) =>
      parseEnv({
        NODE_ENV: "test",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-4-hydrogen",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
        ...overrides,
      });

    it("OBS-54-03A (Suite A): normal settlement double-write failure under RM10 ceiling blocks exam, new vision, and pre-reserved vision dispatch across connections and restarts until settlement retries", async () => {
      const dbPath = path.join(root, ".data", "paperforge.sqlite");
      const connA = openLocalPersistence(root);
      const connB = openLocalPersistence(root);
      const connVisionNew = openLocalPersistence(root);
      const connVisionPre = openLocalPersistence(root);
      const confirmed = makeFourLeafBlueprint();
      const authA = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
      const authB = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
      const env = makeLiveEnv({ PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "10000000" }); // RM10 total monthly ceiling
      const fixedNow = () => new Date("2026-12-14T08:00:00.000Z");

      // Exact measured educational overage: 9,487,125 micro-MYR vs 7,216,128 reserved under RM10 ceiling
      const normalOverageResponse = makeValidWireResponse({
        usageMetadata: {
          promptTokenCount: 1_350_000,
          cachedContentTokenCount: 0,
          candidatesTokenCount: 8_100,
          thoughtsTokenCount: 3_000,
          totalTokenCount: 1_361_100,
        },
      });

      let sdkCallsA = 0;
      let sdkCallsB = 0;

      try {
        // Pre-reserve a vision attempt BEFORE exam claims dispatch (100,000 + 7,216,128 <= 10,000,000)
        const preVisionGuard = new VisionExpenditureGuard({
          ledger: connVisionPre.usageLedger,
          availableMonthlyBudgetMicroMyr: 10_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const preVisionAttemptId = randomUUID();
        const preVisionRes = preVisionGuard.reserveBeforeDispatch({
          attemptId: preVisionAttemptId,
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r-pre",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(preVisionRes.ok).toBe(true);

        const runtimeA = createEducationalExamServiceRuntime({
          env,
          usageLedger: connA.usageLedger,
          sources: connA.repositories.sources,
          liveAuthorization: authA,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            sdkCallsA += 1;
            // Inject SQLite fault rejecting ALL exam-generation updates (BOTH measured settlement AND any fallback write!)
            const faultDb = new DatabaseSync(dbPath);
            try {
              faultDb.exec(`
                CREATE TRIGGER trg_test_reject_all_exam_settlement_writes
                BEFORE UPDATE ON ai_usage_attempts
                WHEN OLD.operation_kind = 'exam-generation'
                BEGIN
                  SELECT RAISE(ABORT, 'injected SQLite double-write rejection on exam settlement');
                END;
              `);
            } finally {
              faultDb.close();
            }
            return normalOverageResponse;
          },
        });

        // 1. Exam A reserves 7,216,128, claims dispatch (transport_state='active'), receives 9,487,125 overage,
        //    and SQLite rejects BOTH measured settlement AND any fallback write.
        await expect(
          createExamDraftGenerator(
            connA.repositories,
            runtimeA.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("durable transport exclusion retained"),
        });

        const attemptAId = runtimeA.transportHandle!.getLastAttemptId()!;
        const afterDoubleFailure = connB.usageLedger.get(attemptAId)!;
        expect(afterDoubleFailure.accountingState).toBe("reserved");
        expect(afterDoubleFailure.transportState).toBe("active");
        expect(afterDoubleFailure.reservedMicroMyr).toBe(7_216_128);
        expect(afterDoubleFailure.effectiveMicroMyr).toBe(7_216_128);
        expect(countSavedAssessments()).toBe(0);
        expect(runtimeA.transportHandle!.getPendingSettlementSummary(attemptAId)).toMatchObject({
          attemptId: attemptAId,
          measuredMicroMyr: 9_487_125,
          outcomeCategory: "reservation-overage",
          persistedToSqlite: false,
        });

        // 2. Second educational runtime on independent SQLite connection connB is REFUSED
        const runtimeB = createEducationalExamServiceRuntime({
          env,
          usageLedger: connB.usageLedger,
          sources: connB.repositories.sources,
          liveAuthorization: authB,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            sdkCallsB += 1;
            return makeValidWireResponse();
          },
        });
        await expect(
          createExamDraftGenerator(
            connB.repositories,
            runtimeB.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("durably active in SQLite"),
        });
        expect(sdkCallsB).toBe(0);

        // 3. New vision reservation on independent SQLite connection connVisionNew is REFUSED (OBS-54-03A!)
        const newVisionGuard = new VisionExpenditureGuard({
          ledger: connVisionNew.usageLedger,
          availableMonthlyBudgetMicroMyr: 10_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const refusedNewVision = newVisionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r-new",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 1_500_000,
        });
        expect(refusedNewVision.ok).toBe(false);
        if (!refusedNewVision.ok) {
          expect(refusedNewVision.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
        }

        // 4. Previously reserved vision dispatch claim on connVisionPre is REFUSED and released cleanly!
        const refusedPreVisionClaim = preVisionGuard.claimDispatch(preVisionAttemptId, {
          trackTransport: true,
        });
        expect(refusedPreVisionClaim.ok).toBe(false);
        if (!refusedPreVisionClaim.ok) {
          expect(refusedPreVisionClaim.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
          expect(refusedPreVisionClaim.record?.accountingState).toBe("confirmed-not-dispatched");
          expect(refusedPreVisionClaim.record?.outcomeCategory).toBe("refused-before-dispatch");
          expect(refusedPreVisionClaim.record?.dispatchedAt).toBeNull();
          expect(refusedPreVisionClaim.record?.effectiveMicroMyr).toBe(0);
        }

        // 5. Protection survives runtime reconstruction & database reopening!
        const reopened = openLocalPersistence(root);
        try {
          expect(reopened.usageLedger.hasActiveExamTransport()).toBe(true);
          const reconstructedVision = new VisionExpenditureGuard({
            ledger: reopened.usageLedger,
            availableMonthlyBudgetMicroMyr: 10_000_000,
            coordinator: new VisionExecutionCoordinator(),
            now: fixedNow,
          });
          const blockedAfterReconstruction = reconstructedVision.reserveBeforeDispatch({
            attemptId: randomUUID(),
            jobId: randomUUID(),
            prospectiveSourceId: randomUUID(),
            regionId: "p1-r-reopen",
            visualAssetId: randomUUID(),
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exp07-prompt-v2",
            responseSchemaVersion: "exp07-response-v2",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 4.5,
            reservedMicroMyr: 500_000,
          });
          expect(blockedAfterReconstruction.ok).toBe(false);
          if (!blockedAfterReconstruction.ok) {
            expect(blockedAfterReconstruction.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
          }
        } finally {
          reopened.close();
        }

        // 6. Drop SQLite fault trigger and retry pending settlement -> commits 9,487,125 + reservation-overage
        //    durable halt + transport_state='completed' with ZERO additional provider call!
        const clearDb = new DatabaseSync(dbPath);
        try {
          clearDb.exec("DROP TRIGGER trg_test_reject_all_exam_settlement_writes;");
        } finally {
          clearDb.close();
        }

        const retried = runtimeA.transportHandle!.retryPendingSettlement(attemptAId);
        expect(retried.ok).toBe(true);
        if (retried.ok) {
          expect(retried.record.accountingState).toBe("measured");
          expect(retried.record.measuredMicroMyr).toBe(9_487_125);
          expect(retried.record.effectiveMicroMyr).toBe(9_487_125);
          expect(retried.record.overageMicroMyr).toBe(9_487_125 - 7_216_128);
          expect(retried.record.outcomeCategory).toBe("reservation-overage");
          expect(retried.record.transportState).toBe("completed");
        }
        expect(sdkCallsA).toBe(1);
        expect(countSavedAssessments()).toBe(0);
        expect(connB.usageLedger.hasActiveExamTransport()).toBe(false);
        expect(connB.usageLedger.hasUnresolvedExceptionalFault()).toBe(true);
        expect(newVisionGuard.isFaulted()).toBe(true);

        // Durable reservation-overage halt now refuses both vision and exam across all connections!
        const haltedVision = newVisionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r-post-halt",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(haltedVision.ok).toBe(false);
        if (!haltedVision.ok) {
          expect(haltedVision.reason).toBe("ACCOUNTING_FAULTED");
        }
      } finally {
        connA.close();
        connB.close();
        connVisionNew.close();
        connVisionPre.close();
      }
    });

    it("OBS-54-03A (Suite B): ordinary active educational execution temporarily pauses vision without permanent faults, releases on settlement, and allows already-dispatched vision settlement", async () => {
      const connExam = openLocalPersistence(root);
      const connVision = openLocalPersistence(root);
      const confirmed = makeFourLeafBlueprint();
      const auth = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
      const env = makeLiveEnv({ PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "15000000" });
      const fixedNow = () => new Date("2026-12-14T08:10:00.000Z");

      let notifyEnteredTransport!: () => void;
      const enteredTransport = new Promise<void>((r) => {
        notifyEnteredTransport = r;
      });
      let releaseExamTransport!: () => void;
      const examGate = new Promise<void>((r) => {
        releaseExamTransport = r;
      });

      try {
        const visionGuard = new VisionExpenditureGuard({
          ledger: connVision.usageLedger,
          availableMonthlyBudgetMicroMyr: 15_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });

        const runtimeExam = createEducationalExamServiceRuntime({
          env,
          usageLedger: connExam.usageLedger,
          sources: connExam.repositories.sources,
          liveAuthorization: auth,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            notifyEnteredTransport();
            await examGate;
            return makeValidWireResponse();
          },
        });

        const examPromise = createExamDraftGenerator(
          connExam.repositories,
          runtimeExam.generation,
        )({
          blueprint: confirmed,
          instructionalReferences: [firstRef],
        });

        await enteredTransport;

        // While exam transport is active: temporary exclusion (CONCURRENT_OPERATION_ACTIVE), NOT permanent fault!
        expect(connVision.usageLedger.hasActiveExamTransport()).toBe(true);
        expect(connVision.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);
        expect(visionGuard.isFaulted()).toBe(false);

        const pausedVision = visionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r-paused",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(pausedVision.ok).toBe(false);
        if (!pausedVision.ok) {
          expect(pausedVision.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
        }
        expect(visionGuard.isFaulted()).toBe(false);

        // Release exam -> settles normally and releases temporary exclusion
        releaseExamTransport();
        const savedExam = await examPromise;
        expect(savedExam.kind).toBe("exam");
        expect(connVision.usageLedger.hasActiveExamTransport()).toBe(false);
        expect(connVision.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);
        expect(visionGuard.isFaulted()).toBe(false);

        // Vision now reserves, dispatches, and settles cleanly under remaining monthly budget!
        const resumedVisionId = randomUUID();
        const resumedRes = visionGuard.reserveBeforeDispatch({
          attemptId: resumedVisionId,
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r-resumed",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(resumedRes.ok).toBe(true);
        const resumedClaim = visionGuard.claimDispatch(resumedVisionId, { trackTransport: true });
        expect(resumedClaim.ok).toBe(true);
        const resumedSettle = visionGuard.settleAttempt({
          attemptId: resumedVisionId,
          accountingState: "measured",
          returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          inputTokenCount: 1_000,
          cachedInputTokenCount: 0,
          outputTokenCount: 200,
          thinkingTokenCount: 50,
          totalTokenCount: 1_250,
          modalityDetails: null,
          measuredMicroMyr: 15_188,
          outcomeCategory: "validated-observation",
        });
        expect(resumedSettle.ok).toBe(true);
        if (resumedSettle.ok) {
          expect(resumedSettle.record.transportState).toBe("completed");
        }
        expect(connExam.usageLedger.hasActiveVisionTransport()).toBe(false);
      } finally {
        connExam.close();
        connVision.close();
      }
    });

    it("OBS-54-03A (Suite C): cross-operation admission races serialize safely across two independent SQLite connections in all orderings", () => {
      const connExam = openLocalPersistence(root);
      const connVision = openLocalPersistence(root);
      const fixedNow = () => new Date("2026-12-14T08:20:00.000Z");

      try {
        const examGuard = new EducationalExamExpenditureGuard({
          ledger: connExam.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const visionGuard = new VisionExpenditureGuard({
          ledger: connVision.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });

        // Ordering 1: Vision claims dispatch BEFORE educational reserve/dispatch
        const visId1 = randomUUID();
        expect(
          visionGuard.reserveBeforeDispatch({
            attemptId: visId1,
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
          }).ok,
        ).toBe(true);
        expect(visionGuard.claimDispatch(visId1, { trackTransport: true }).ok).toBe(true);
        expect(connExam.usageLedger.hasActiveVisionTransport()).toBe(true);

        const examBlockedByVision = examGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          runId: randomUUID(),
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        });
        expect(examBlockedByVision.ok).toBe(false);
        if (!examBlockedByVision.ok) {
          expect(examBlockedByVision.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
        }

        // Settling already-dispatched vision attempt works and releases interlock
        const visSettled1 = visionGuard.settleAttempt({
          attemptId: visId1,
          accountingState: "measured",
          returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          inputTokenCount: 1_000,
          cachedInputTokenCount: 0,
          outputTokenCount: 100,
          thinkingTokenCount: 0,
          totalTokenCount: 1_100,
          modalityDetails: null,
          measuredMicroMyr: 10_125,
          outcomeCategory: "validated-observation",
        });
        expect(visSettled1.ok).toBe(true);
        visionGuard.markTransportCompleted(visId1);
        expect(connExam.usageLedger.hasActiveVisionTransport()).toBe(false);

        // Ordering 2: Vision reserves BEFORE exam claims dispatch -> exam claims dispatch first ->
        //             vision dispatch claim is refused (CONCURRENT_OPERATION_ACTIVE) and released cleanly!
        const visId2 = randomUUID();
        expect(
          visionGuard.reserveBeforeDispatch({
            attemptId: visId2,
            jobId: randomUUID(),
            prospectiveSourceId: randomUUID(),
            regionId: "p1-r2",
            visualAssetId: randomUUID(),
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exp07-prompt-v2",
            responseSchemaVersion: "exp07-response-v2",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 4.5,
            reservedMicroMyr: 100_000,
          }).ok,
        ).toBe(true);

        const examId2 = randomUUID();
        const examAuth2 = randomUUID();
        expect(
          examGuard.reserveBeforeDispatch({
            attemptId: examId2,
            runId: randomUUID(),
            authorizationId: examAuth2,
            authorizationBindingSha256: TEST_BINDING_SHA256,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exam-prompt-v1",
            responseSchemaVersion: "exam-leaves-v1",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 4.5,
            reservedMicroMyr: 7_216_128,
          }).ok,
        ).toBe(true);
        expect(
          examGuard.claimDispatch(examId2, {
            trackTransport: true,
            expectedAuthorizationId: examAuth2,
            expectedAuthorizationBindingSha256: TEST_BINDING_SHA256,
          }).ok,
        ).toBe(true);

        // Pre-reserved vision dispatch claim is refused cleanly without latching a permanent fault
        const visClaimRefused = visionGuard.claimDispatch(visId2, { trackTransport: true });
        expect(visClaimRefused.ok).toBe(false);
        if (!visClaimRefused.ok) {
          expect(visClaimRefused.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
          expect(visClaimRefused.record?.accountingState).toBe("confirmed-not-dispatched");
          expect(visClaimRefused.record?.dispatchedAt).toBeNull();
        }
        expect(visionGuard.isFaulted()).toBe(false);

        // Ordering 3: Exam claims dispatch BEFORE vision reserve -> vision reserve refused until exam settles
        const visBlockedByExam = visionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r3",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(visBlockedByExam.ok).toBe(false);
        if (!visBlockedByExam.ok) {
          expect(visBlockedByExam.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
        }

        // Already-dispatched exam settles and completes -> vision immediately allowed again
        expect(
          examGuard.settleAttemptAndCompleteTransport({
            attemptId: examId2,
            accountingState: "measured",
            returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
            inputTokenCount: 1_000,
            cachedInputTokenCount: 0,
            outputTokenCount: 500,
            thinkingTokenCount: 100,
            totalTokenCount: 1_600,
            modalityDetails: null,
            measuredMicroMyr: 27_000,
            outcomeCategory: "validated-observation",
          }).ok,
        ).toBe(true);

        const visAfterExamSettle = visionGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r4",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(visAfterExamSettle.ok).toBe(true);
      } finally {
        connExam.close();
        connVision.close();
      }
    });

    it("OBS-54-03B (Suite D): restart after failed normal settlement enforces audited recovery dispositions consistently on recovered-abandoned-reservation and raw reserved rows, and rolls back failed recovery writes", () => {
      const dbPath = path.join(root, ".data", "paperforge.sqlite");
      const deadOwner = `pid:888881:${randomUUID()}`;
      const fixedNow = () => new Date("2026-12-14T08:30:00.000Z");

      // Sub-case D1: Process crashes after failed normal settlement -> recoverAbandonedReservations() produces
      //              recovered-abandoned-reservation + transport_state='active' -> retain-exceptional-halt
      //              MUST actually write outcome_category='unrepresentable-usage' and block shared admission!
      const attemptId1 = randomUUID();
      const deadGuard = new EducationalExamExpenditureGuard({
        ledger: local.usageLedger,
        availableMonthlyBudgetMicroMyr: 20_000_000,
        ownerProcessId: deadOwner,
        coordinator: new VisionExecutionCoordinator(),
        now: fixedNow,
      });
      expect(
        deadGuard.reserveBeforeDispatch({
          attemptId: attemptId1,
          runId: randomUUID(),
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exam-prompt-v1",
          responseSchemaVersion: "exam-leaves-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 7_216_128,
        }).ok,
      ).toBe(true);
      expect(deadGuard.claimDispatch(attemptId1, { trackTransport: true }).ok).toBe(true);

      // Simulate failed normal settlement retaining pendingSettlements in deadGuard:
      const faultDb = new DatabaseSync(dbPath);
      try {
        faultDb.exec(`
          CREATE TRIGGER trg_test_fail_d1_settle
          BEFORE UPDATE ON ai_usage_attempts
          WHEN OLD.attempt_id = '${attemptId1}'
          BEGIN
            SELECT RAISE(ABORT, 'injected SQLite failure on D1 normal settlement');
          END;
        `);
      } finally {
        faultDb.close();
      }
      const failedSettle = deadGuard.settleAttemptAndCompleteTransport({
        attemptId: attemptId1,
        accountingState: "measured",
        returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
        inputTokenCount: 1_350_000,
        cachedInputTokenCount: 0,
        outputTokenCount: 8_100,
        thinkingTokenCount: 3_000,
        totalTokenCount: 1_361_100,
        modalityDetails: null,
        measuredMicroMyr: 9_487_125,
        outcomeCategory: "reservation-overage",
      });
      expect(failedSettle.ok).toBe(false);
      // Confirm owner guard with known unpersisted usage refuses confirm-usage-unavailable-and-preserve-reserve!
      expect(() =>
        deadGuard.recoverAbandonedActiveTransport({
          attemptId: attemptId1,
          authorizedByOperator: true,
          operatorId: "ops-lead",
          evidenceRef: "INC-D1-IN-MEM",
          recoveryNote: "Must not discard known unpersisted usage",
          unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve",
          confirmedNoKnownUnpersistedUsage: true,
          isOwnerProcessConfirmedDead: () => true,
        }),
      ).toThrow(UsageLedgerConflictError);

      // Clear settlement trigger; simulate process termination and restart on reopened DB
      const clearSettleDb = new DatabaseSync(dbPath);
      try {
        clearSettleDb.exec("DROP TRIGGER trg_test_fail_d1_settle;");
      } finally {
        clearSettleDb.close();
      }

      const restarted = openLocalPersistence(root);
      try {
        // Restart runs recoverAbandonedReservations -> accounting_state='unknown-potentially-chargeable',
        // outcome_category='recovered-abandoned-reservation', transport_state STILL 'active'!
        const startupRecovery = restarted.usageLedger.recoverAbandonedReservations({
          currentOwnerProcessId: `pid:888882:${randomUUID()}`,
          isOwnerProcessConfirmedDead: (id) => id === deadOwner,
          recoveredAt: "2026-12-14T08:31:00.000Z",
        });
        expect(startupRecovery.recovered.map((r) => r.attemptId)).toContain(attemptId1);
        const afterRestartRow = restarted.usageLedger.get(attemptId1)!;
        expect(afterRestartRow.accountingState).toBe("unknown-potentially-chargeable");
        expect(afterRestartRow.outcomeCategory).toBe("recovered-abandoned-reservation");
        expect(afterRestartRow.effectiveMicroMyr).toBe(7_216_128);
        expect(afterRestartRow.transportState).toBe("active");

        // Ordinary recovery without unsettledAccountingAction MUST FAIL on recovered-abandoned-reservation!
        expect(() =>
          restarted.usageLedger.recoverAbandonedActiveTransport({
            attemptId: attemptId1,
            authorizedByOperator: true,
            operatorId: "ops-lead",
            evidenceRef: "INC-D1-SILENT",
            recoveryNote: "Attempting silent recovery on recovered-abandoned-reservation",
            isOwnerProcessConfirmedDead: (id) => id === deadOwner,
          }),
        ).toThrow(UsageLedgerConflictError);

        // Failed recovery transaction MUST roll back cleanly without releasing transport_state='active'!
        const failRecoveryDb = new DatabaseSync(dbPath);
        try {
          failRecoveryDb.exec(`
            CREATE TRIGGER trg_test_fail_recovery_tx
            BEFORE UPDATE ON ai_usage_attempts
            WHEN OLD.attempt_id = '${attemptId1}'
            BEGIN
              SELECT RAISE(ABORT, 'injected SQLite failure during recovery transaction');
            END;
          `);
        } finally {
          failRecoveryDb.close();
        }
        expect(() =>
          restarted.usageLedger.recoverAbandonedActiveTransport({
            attemptId: attemptId1,
            authorizedByOperator: true,
            operatorId: "ops-lead",
            evidenceRef: "INC-D1-TXFAIL",
            recoveryNote: "Should roll back without clearing active transport",
            unsettledAccountingAction: "retain-exceptional-halt",
            isOwnerProcessConfirmedDead: (id) => id === deadOwner,
          }),
        ).toThrow();
        const afterRollback = restarted.usageLedger.get(attemptId1)!;
        expect(afterRollback.transportState).toBe("active");
        expect(afterRollback.outcomeCategory).toBe("recovered-abandoned-reservation");
        expect(afterRollback.transportRecoveryAudit).toBeNull();

        const clearRecoveryDb = new DatabaseSync(dbPath);
        try {
          clearRecoveryDb.exec("DROP TRIGGER trg_test_fail_recovery_tx;");
        } finally {
          clearRecoveryDb.close();
        }

        // Explicit retain-exceptional-halt on recovered-abandoned-reservation MUST ACTUALLY write
        // durable outcome_category='unrepresentable-usage' and block shared exam + vision admission!
        const recoveredWithHalt = restarted.usageLedger.recoverAbandonedActiveTransport({
          attemptId: attemptId1,
          authorizedByOperator: true,
          operatorId: "ops-lead",
          evidenceRef: "INC-D1-HALT",
          recoveryNote:
            "Originating process died after failed normal settlement; retaining durable exceptional halt.",
          unsettledAccountingAction: "retain-exceptional-halt",
          isOwnerProcessConfirmedDead: (id) => id === deadOwner,
          recoveredAt: "2026-12-14T08:32:00.000Z",
        });
        expect(recoveredWithHalt.transportState).toBe("recovered-abandoned");
        expect(recoveredWithHalt.accountingState).toBe("unknown-potentially-chargeable");
        expect(recoveredWithHalt.outcomeCategory).toBe("unrepresentable-usage");
        expect(recoveredWithHalt.effectiveMicroMyr).toBe(7_216_128);
        expect(recoveredWithHalt.transportRecoveryAudit).toMatchObject({
          operatorId: "ops-lead",
          evidenceRef: "INC-D1-HALT",
          unsettledAccountingAction: "retain-exceptional-halt",
          financialCommitmentPreservedMicroMyr: 7_216_128,
        });
        expect(restarted.usageLedger.hasUnresolvedExceptionalFault()).toBe(true);

        // Shared vision + exam admission remain blocked by the real durable halt!
        const visionAfterHalt = new VisionExpenditureGuard({
          ledger: restarted.usageLedger,
          availableMonthlyBudgetMicroMyr: 20_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        expect(visionAfterHalt.isFaulted()).toBe(true);
        const visBlocked = visionAfterHalt.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r-halt",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(visBlocked.ok).toBe(false);
        if (!visBlocked.ok) {
          expect(visBlocked.reason).toBe("ACCOUNTING_FAULTED");
        }

        // Reconcile D1 fault so we can also test Sub-case D2 (raw 'reserved' + 'active' direct recovery)
        restarted.usageLedger.reconcileExceptionalFault({
          attemptId: attemptId1,
          authorizedByOperator: true,
          operatorId: "ops-lead",
          billingEvidenceRef: "GCP-INV-D1",
          reconciliationNote: "Verified actual billing RM9.487125 for D1.",
          verifiedMicroMyr: 9_487_125,
        });
        expect(restarted.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);

        // Sub-case D2: Direct recovery on raw 'reserved' + 'active' (without running recoverAbandonedReservations first)
        const deadOwner2 = `pid:888883:${randomUUID()}`;
        const attemptId2 = randomUUID();
        const deadGuard2 = new EducationalExamExpenditureGuard({
          ledger: restarted.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          ownerProcessId: deadOwner2,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        expect(
          deadGuard2.reserveBeforeDispatch({
            attemptId: attemptId2,
            runId: randomUUID(),
            authorizationId: randomUUID(),
            authorizationBindingSha256: TEST_BINDING_SHA256_B,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exam-prompt-v1",
            responseSchemaVersion: "exam-leaves-v1",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 4.5,
            reservedMicroMyr: 7_216_128,
          }).ok,
        ).toBe(true);
        expect(deadGuard2.claimDispatch(attemptId2, { trackTransport: true }).ok).toBe(true);

        // Raw 'reserved' + 'active' also refuses silent recovery without unsettledAccountingAction!
        expect(() =>
          restarted.usageLedger.recoverAbandonedActiveTransport({
            attemptId: attemptId2,
            authorizedByOperator: true,
            operatorId: "ops-lead",
            evidenceRef: "INC-D2-SILENT",
            recoveryNote: "Must refuse silent recovery on raw reserved+active",
            isOwnerProcessConfirmedDead: (id) => id === deadOwner2,
          }),
        ).toThrow(UsageLedgerConflictError);

        // Explicit retain-exceptional-halt on raw 'reserved' + 'active' atomically creates durable halt!
        const recoveredRawHalt = restarted.usageLedger.recoverAbandonedActiveTransport({
          attemptId: attemptId2,
          authorizedByOperator: true,
          operatorId: "ops-lead",
          evidenceRef: "INC-D2-HALT",
          recoveryNote: "Process died mid-flight; retaining durable exceptional halt.",
          unsettledAccountingAction: "retain-exceptional-halt",
          isOwnerProcessConfirmedDead: (id) => id === deadOwner2,
          recoveredAt: "2026-12-14T08:35:00.000Z",
        });
        expect(recoveredRawHalt.transportState).toBe("recovered-abandoned");
        expect(recoveredRawHalt.accountingState).toBe("unknown-potentially-chargeable");
        expect(recoveredRawHalt.outcomeCategory).toBe("unrepresentable-usage");
        expect(recoveredRawHalt.effectiveMicroMyr).toBe(7_216_128);
        expect(recoveredRawHalt.settledAt).toBe("2026-12-14T08:35:00.000Z");
        expect(restarted.usageLedger.hasUnresolvedExceptionalFault()).toBe(true);
      } finally {
        restarted.close();
      }
    });
  });

  describe("PF-05.4-B-R4 — Atomic vision post-grace late settlement & cross-operation interlock (OBS-54-03C)", () => {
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

    const makeLiveEnv = (overrides: Record<string, string> = {}) =>
      parseEnv({
        NODE_ENV: "test",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-4-hydrogen",
        GEMINI_API_KEY: SYNTHETIC_API_KEY,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "10000000",
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
        ...overrides,
      });

    function makeSyntheticVisionPng(width = 48, height = 36) {
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#1d4ed8";
      ctx.fillRect(8, 8, Math.max(4, width - 16), Math.max(4, height - 16));
      const buf = canvas.toBuffer("image/png");
      const pngBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      const sha256 = createHash("sha256").update(pngBytes).digest("hex");
      return {
        pngBytes,
        widthPx: width,
        heightPx: height,
        byteLength: pngBytes.byteLength,
        sha256,
      };
    }

    function makeVisionInput(
      png: ReturnType<typeof makeSyntheticVisionPng>,
      overrides: Partial<VerifiedVisualExtractionInput> = {},
    ): VerifiedVisualExtractionInput {
      return {
        jobId: randomUUID(),
        prospectiveSourceId: randomUUID(),
        unresolvedVisualId: randomUUID(),
        regionId: "p1-r1-diagram",
        visualAssetId: randomUUID(),
        visualKind: "embedded-image",
        provenance: {
          kind: "pdf",
          pageNumber: 1,
          granularity: "region",
          regionId: "p1-r1-diagram",
          bounds: { x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.55 },
        },
        pngBytes: png.pngBytes,
        mimeType: "image/png",
        widthPx: png.widthPx,
        heightPx: png.heightPx,
        byteLength: png.byteLength,
        sha256: png.sha256,
        approach: "crop-only",
        liveInferenceAuthorization: {
          authorized: true,
          purpose: "synthetic-r4-vision-late-settlement-test",
        },
        ...overrides,
      };
    }

    const VALID_VISION_PAYLOAD_TEXT = JSON.stringify({
      regionId: "p1-r1-diagram",
      contentClassification: "diagram",
      newlyRecoveredText: ["Input", "Output"],
      handwrittenText: [],
      mathematicalExpressions: [],
      tables: [],
      observableComponents: [
        { id: "c1", label: "Input", componentType: "block", approximatedValue: null },
      ],
      observableRelationships: [],
      optionalInterpretation: null,
      unreadableOrUncertain: [],
      extractionLimitations: [],
      chartObservations: [],
    });

    // Exact usage yielding 5,437,125 micro-MYR at RM4.50/USD:
    // 800,000 * $1.50/1M = $1.200000 (5,400,000 micro-MYR)
    // (900 + 200) * $7.50/1M = $0.008250 (37,125 micro-MYR) -> total = 5,437,125 micro-MYR
    const LATE_MEASURED_5_437_125_BODY = JSON.stringify({
      candidates: [
        {
          content: { role: "model", parts: [{ text: VALID_VISION_PAYLOAD_TEXT }] },
          finishReason: "STOP",
        },
      ],
      modelVersion: "gemini-4-hydrogen-2026-12",
      usageMetadata: {
        promptTokenCount: 800_000,
        cachedContentTokenCount: 0,
        candidatesTokenCount: 900,
        thoughtsTokenCount: 200,
        totalTokenCount: 801_100,
      },
    });

    function createGatedLoopbackSdkTransport(baseUrl: string, onAbort?: () => void) {
      const sdkClient = new GoogleGenAI({
        vertexai: false,
        apiKey: SYNTHETIC_API_KEY,
        apiVersion: "v1beta",
        httpOptions: { baseUrl },
      });
      // Executes a real @google/genai HTTP request to the loopback server without forwarding the
      // local AbortSignal so the test can deterministically hold the response past abort grace.
      return async ({ abortSignal }: { abortSignal: AbortSignal }) => {
        if (onAbort) abortSignal.addEventListener("abort", onAbort, { once: true });
        return await sdkClient.models.generateContent({
          model: GEMINI_4_HYDROGEN_MODEL_ID,
          contents: [{ role: "user", parts: [{ text: "synthetic-gated-vision-loopback" }] }],
          config: {
            responseMimeType: "application/json",
            httpOptions: { retryOptions: { attempts: 1 } },
          },
        });
      };
    }

    it("OBS-54-03C (Suite A): reconciles 5,437,125 micro-MYR post-grace vision usage atomically before transport release and refuses 7,216,128 micro-MYR exam under RM10 ceiling", async () => {
      const connVision = openLocalPersistence(root);
      const connExam = openLocalPersistence(root);
      const png = makeSyntheticVisionPng();
      const confirmed = makeFourLeafBlueprint();
      const auth = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
      const env = makeLiveEnv({ PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "10000000" }); // RM10 ceiling
      const fixedNow = () => new Date("2026-12-14T10:00:00.000Z");

      let releaseLoopbackVision!: () => void;
      const visionGate = new Promise<void>((r) => {
        releaseLoopbackVision = r;
      });
      let visionHttpCalls = 0;
      let examSdkCalls = 0;

      const visionLoopback = await startLoopbackGeminiServer(async (_req, res) => {
        visionHttpCalls += 1;
        await visionGate;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(LATE_MEASURED_5_437_125_BODY);
      });

      try {
        const visionGuard = new VisionExpenditureGuard({
          ledger: connVision.usageLedger,
          availableMonthlyBudgetMicroMyr: 10_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const visionService = new GeminiVisualExtractionService({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          usdToMyrRate: 4.5,
          expenditureGuard: visionGuard,
          maxRequestDeadlineMs: 1_000,
          postAbortSettleGraceMs: 20,
          transportOverrideForTest: createGatedLoopbackSdkTransport(visionLoopback.baseUrl),
        });

        const examRuntime = createEducationalExamServiceRuntime({
          env,
          usageLedger: connExam.usageLedger,
          sources: connExam.repositories.sources,
          liveAuthorization: auth,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            examSdkCalls += 1;
            return makeValidWireResponse();
          },
        });

        // 1. Vision request exceeds deadline AND post-abort grace -> unsettled-after-abort, transport_state='active'
        const visionAttemptId = randomUUID();
        const visionOut = await visionService.extractVisual(
          makeVisionInput(png, { attemptId: visionAttemptId }),
        );
        expect(visionOut.status).toBe("accounting-or-operational-failure");
        expect(visionHttpCalls).toBe(1);

        const hungRow = connExam.usageLedger.get(visionAttemptId)!;
        expect(hungRow.accountingState).toBe("unknown-potentially-chargeable");
        expect(hungRow.outcomeCategory).toBe("unsettled-after-abort");
        expect(hungRow.transportState).toBe("active");
        expect(hungRow.reservedMicroMyr).toBeGreaterThan(0);
        expect(hungRow.effectiveMicroMyr).toBe(hungRow.reservedMicroMyr);

        // 2. While vision transport remains active, educational dispatch on connExam is BLOCKED!
        await expect(
          createExamDraftGenerator(
            connExam.repositories,
            examRuntime.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("visual extraction transport"),
        });
        expect(examSdkCalls).toBe(0);

        // 3. Release gated loopback vision response (5,437,125 micro-MYR) -> reconciled atomically BEFORE transport release!
        releaseLoopbackVision();
        await visionService.flushPendingOperationsForTest();

        const reconciledRow = connExam.usageLedger.get(visionAttemptId)!;
        expect(reconciledRow.accountingState).toBe("measured");
        expect(reconciledRow.measuredMicroMyr).toBe(5_437_125);
        expect(reconciledRow.effectiveMicroMyr).toBe(5_437_125);
        expect(reconciledRow.overageMicroMyr).toBe(5_437_125 - hungRow.reservedMicroMyr);
        expect(reconciledRow.outcomeCategory).toBe("timeout");
        expect(reconciledRow.transportState).toBe("completed");
        expect(reconciledRow.transportCompletedAt).not.toBeNull();
        expect(visionService.isOperationInFlight()).toBe(false);
        expect(connExam.usageLedger.hasActiveVisionTransport()).toBe(false);
        expect(connExam.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(5_437_125);

        // 4. Subsequent educational request (7,216,128 micro-MYR) MUST be REFUSED under RM10 ceiling
        //    (5,437,125 + 7,216,128 = 12,653,253 > 10,000,000)!
        await expect(
          createExamDraftGenerator(
            connExam.repositories,
            examRuntime.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("Monthly expenditure cap exceeded"),
        });
        expect(examSdkCalls).toBe(0);
        expect(visionHttpCalls).toBe(1); // Zero second vision provider request!
        expect(countSavedAssessments()).toBe(0);
      } finally {
        await visionLoopback.close();
        connVision.close();
        connExam.close();
      }
    });

    it("OBS-54-03C (Suite B): post-grace unrepresentable vision usage produces the same durable exceptional halt as an equivalent on-time response before releasing transport", async () => {
      const png = makeSyntheticVisionPng();
      const fixedNow = () => new Date("2026-12-14T10:10:00.000Z");
      // Raw JSON numeric overflow (1e309 -> Infinity) producing unrepresentable-usage halt!
      const unrepresentableRawJson =
        '{"candidates":[{"content":{"role":"model","parts":[{"text":"{}"}]},"finishReason":"STOP"}],"modelVersion":"gemini-4-hydrogen-2026-12","usageMetadata":{"promptTokenCount":1e309,"cachedContentTokenCount":0,"candidatesTokenCount":10,"thoughtsTokenCount":0,"totalTokenCount":1e309}}';

      let releaseLate!: () => void;
      const lateGate = new Promise<void>((r) => {
        releaseLate = r;
      });
      let mode: "on-time" | "post-grace" = "on-time";
      const loopback = await startLoopbackGeminiServer(async (_req, res) => {
        if (mode === "post-grace") {
          await lateGate;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(unrepresentableRawJson);
      });

      const rootOnTime = mkdtempSync(path.join(tmpdir(), "paperforge-r4-ontime-"));
      const connOnTime = openLocalPersistence(rootOnTime);
      const connLateVision = openLocalPersistence(root);
      const connLateExam = openLocalPersistence(root);

      try {
        // 1. On-time baseline
        const onTimeGuard = new VisionExpenditureGuard({
          ledger: connOnTime.usageLedger,
          availableMonthlyBudgetMicroMyr: 10_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const onTimeService = new GeminiVisualExtractionService({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          usdToMyrRate: 4.5,
          expenditureGuard: onTimeGuard,
          testEndpointBaseUrl: loopback.baseUrl,
        });
        const onTimeAttemptId = randomUUID();
        const onTimeOut = await onTimeService.extractVisual(
          makeVisionInput(png, { attemptId: onTimeAttemptId }),
        );
        expect(onTimeOut.status).toBe("accounting-or-operational-failure");
        const onTimeRow = connOnTime.usageLedger.get(onTimeAttemptId)!;
        expect(onTimeRow.outcomeCategory).toBe("unrepresentable-usage");
        expect(onTimeRow.accountingState).toBe("unknown-potentially-chargeable");
        expect(onTimeRow.transportState).toBe("completed");
        expect(connOnTime.usageLedger.hasUnresolvedExceptionalFault()).toBe(true);

        // 2. Post-grace late unrepresentable response
        mode = "post-grace";
        const lateGuard = new VisionExpenditureGuard({
          ledger: connLateVision.usageLedger,
          availableMonthlyBudgetMicroMyr: 10_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const lateService = new GeminiVisualExtractionService({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          usdToMyrRate: 4.5,
          expenditureGuard: lateGuard,
          maxRequestDeadlineMs: 1_000,
          postAbortSettleGraceMs: 20,
          transportOverrideForTest: createGatedLoopbackSdkTransport(loopback.baseUrl),
        });
        const lateAttemptId = randomUUID();
        const lateOut = await lateService.extractVisual(
          makeVisionInput(png, { attemptId: lateAttemptId }),
        );
        expect(lateOut.status).toBe("accounting-or-operational-failure");
        expect(connLateExam.usageLedger.get(lateAttemptId)?.transportState).toBe("active");

        releaseLate();
        await lateService.flushPendingOperationsForTest();

        const lateRow = connLateExam.usageLedger.get(lateAttemptId)!;
        expect(lateRow.accountingState).toBe(onTimeRow.accountingState);
        expect(lateRow.outcomeCategory).toBe(onTimeRow.outcomeCategory);
        expect(lateRow.outcomeCategory).toBe("unrepresentable-usage");
        expect(lateRow.effectiveMicroMyr).toBeGreaterThanOrEqual(lateRow.reservedMicroMyr);
        expect(lateRow.transportState).toBe("completed");
        expect(connLateExam.usageLedger.hasUnresolvedExceptionalFault()).toBe(true);

        // Durable halt blocks subsequent educational dispatch on independent connection!
        const confirmed = makeFourLeafBlueprint();
        const auth = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
        const examRuntime = createEducationalExamServiceRuntime({
          env: makeLiveEnv({ PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000" }),
          usageLedger: connLateExam.usageLedger,
          sources: connLateExam.repositories.sources,
          liveAuthorization: auth,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => makeValidWireResponse(),
        });
        await expect(
          createExamDraftGenerator(
            connLateExam.repositories,
            examRuntime.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("unresolved exceptional accounting fault"),
        });
      } finally {
        await loopback.close();
        connOnTime.close();
        connLateVision.close();
        connLateExam.close();
        rmSync(rootOnTime, { recursive: true, force: true });
      }
    });

    it("OBS-54-03C (Suite C): retains active vision transport when SQLite rejects late settlement, blocks exam across connections and restarts, and resolves idempotently via retry without re-dispatch", async () => {
      const dbPath = path.join(root, ".data", "paperforge.sqlite");
      const connVision = openLocalPersistence(root);
      const connForeign = openLocalPersistence(root);
      const connExam = openLocalPersistence(root);
      const png = makeSyntheticVisionPng();
      const confirmed = makeFourLeafBlueprint();
      const auth = issuePilotAuth({ blueprint: confirmed, instructionalReferences: [firstRef] });
      const env = makeLiveEnv({ PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "10000000" });
      const fixedNow = () => new Date("2026-12-14T10:20:00.000Z");

      let releaseLate!: () => void;
      const lateGate = new Promise<void>((r) => {
        releaseLate = r;
      });
      let visionHttpCalls = 0;
      let examSdkCalls = 0;
      const loopback = await startLoopbackGeminiServer(async (_req, res) => {
        visionHttpCalls += 1;
        await lateGate;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(LATE_MEASURED_5_437_125_BODY);
      });

      try {
        const visionGuard = new VisionExpenditureGuard({
          ledger: connVision.usageLedger,
          availableMonthlyBudgetMicroMyr: 10_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const foreignVisionGuard = new VisionExpenditureGuard({
          ledger: connForeign.usageLedger,
          availableMonthlyBudgetMicroMyr: 10_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const visionService = new GeminiVisualExtractionService({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          usdToMyrRate: 4.5,
          expenditureGuard: visionGuard,
          maxRequestDeadlineMs: 1_000,
          postAbortSettleGraceMs: 20,
          transportOverrideForTest: createGatedLoopbackSdkTransport(loopback.baseUrl),
        });

        const visionAttemptId = randomUUID();
        await visionService.extractVisual(makeVisionInput(png, { attemptId: visionAttemptId }));
        const reservedBeforeFail = connExam.usageLedger.get(visionAttemptId)!.reservedMicroMyr;

        // Inject SQLite fault rejecting late measured settlement on this vision attempt!
        const faultDb = new DatabaseSync(dbPath);
        try {
          faultDb.exec(`
            CREATE TRIGGER trg_test_reject_late_vision_reconcile
            BEFORE UPDATE ON ai_usage_attempts
            WHEN OLD.attempt_id = '${visionAttemptId}' AND NEW.accounting_state = 'measured'
            BEGIN
              SELECT RAISE(ABORT, 'injected SQLite failure on late vision reconciliation');
            END;
          `);
        } finally {
          faultDb.close();
        }

        // Release late response -> SQLite rejects reconciliation -> durable transport MUST STAY ACTIVE!
        releaseLate();
        await visionService.flushPendingOperationsForTest();

        const afterFailedRow = connExam.usageLedger.get(visionAttemptId)!;
        expect(afterFailedRow.transportState).toBe("active");
        expect(afterFailedRow.accountingState).toBe("unknown-potentially-chargeable");
        expect(afterFailedRow.outcomeCategory).toBe("unsettled-after-abort");
        expect(afterFailedRow.effectiveMicroMyr).toBe(reservedBeforeFail);
        expect(visionService.isOperationInFlight()).toBe(true);
        expect(visionService.isServiceFaulted()).toBe(true);
        expect(visionService.getPendingSettlementSummary(visionAttemptId)).toMatchObject({
          attemptId: visionAttemptId,
          stage: "late-reconciliation",
          accountingState: "measured",
          measuredMicroMyr: 5_437_125,
          persistedToSqlite: false,
        });

        // Direct completeAttemptTransport on unresolved vision row MUST be refused!
        expect(() =>
          connVision.usageLedger.completeAttemptTransport({
            attemptId: visionAttemptId,
            ownerProcessId: visionGuard.getOwnerProcessId(),
            completedAt: "2026-12-14T10:20:05.000Z",
            expectedOperationKind: "vision",
          }),
        ).toThrow(UsageLedgerConflictError);

        // Foreign vision guard cannot retry or release ownership!
        const foreignRetry = foreignVisionGuard.retryPendingSettlement(visionAttemptId);
        expect(foreignRetry.ok).toBe(false);
        if (!foreignRetry.ok) {
          expect(foreignRetry.reason).toBe("UNAUTHORIZED_OWNER");
        }

        // Educational dispatch across independent SQLite connection AND after DB reopening stays BLOCKED!
        const examRuntime = createEducationalExamServiceRuntime({
          env,
          usageLedger: connExam.usageLedger,
          sources: connExam.repositories.sources,
          liveAuthorization: auth,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
          transportOverrideForTest: async () => {
            examSdkCalls += 1;
            return makeValidWireResponse();
          },
        });
        await expect(
          createExamDraftGenerator(
            connExam.repositories,
            examRuntime.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("visual extraction transport"),
        });

        const reopened = openLocalPersistence(root);
        try {
          expect(reopened.usageLedger.hasActiveVisionTransport()).toBe(true);
          // Reconstructed runtime cannot bypass active vision transport protection
          const reconstructedExam = createEducationalExamServiceRuntime({
            env,
            usageLedger: reopened.usageLedger,
            sources: reopened.repositories.sources,
            liveAuthorization: auth,
            coordinator: new VisionExecutionCoordinator(),
            now: fixedNow,
            transportOverrideForTest: async () => {
              examSdkCalls += 1;
              return makeValidWireResponse();
            },
          });
          await expect(
            createExamDraftGenerator(
              reopened.repositories,
              reconstructedExam.generation,
            )({
              blueprint: confirmed,
              instructionalReferences: [firstRef],
            }),
          ).rejects.toMatchObject({
            code: "PROVIDER_UNAVAILABLE",
            message: expect.stringContaining("visual extraction transport"),
          });

          // Silent abandoned-transport recovery on unresolved vision attempt is ALSO refused!
          expect(() =>
            reopened.usageLedger.recoverAbandonedActiveTransport({
              attemptId: visionAttemptId,
              authorizedByOperator: true,
              operatorId: "ops-lead",
              evidenceRef: "INC-VIS-SILENT",
              recoveryNote: "Attempting silent recovery on unresolved vision row",
              isOwnerProcessConfirmedDead: () => true,
            }),
          ).toThrow(UsageLedgerConflictError);
        } finally {
          reopened.close();
        }
        expect(examSdkCalls).toBe(0);

        // Remove SQLite fault and retry settlement -> commits 5,437,125 + completed with ZERO new SDK call!
        const clearDb = new DatabaseSync(dbPath);
        try {
          clearDb.exec("DROP TRIGGER trg_test_reject_late_vision_reconcile;");
        } finally {
          clearDb.close();
        }

        const retry1 = visionService.retryPendingSettlement(visionAttemptId);
        expect(retry1.ok).toBe(true);
        if (retry1.ok) {
          expect(retry1.record.accountingState).toBe("measured");
          expect(retry1.record.measuredMicroMyr).toBe(5_437_125);
          expect(retry1.record.effectiveMicroMyr).toBe(5_437_125);
          expect(retry1.record.transportState).toBe("completed");
        }
        expect(visionService.getPendingSettlementSummary(visionAttemptId)).toBeNull();
        expect(visionHttpCalls).toBe(1);

        // Duplicate retry is idempotent (zero duplicate expenditure)
        const retry2 = visionService.retryPendingSettlement(visionAttemptId);
        expect(retry2.ok).toBe(true);
        expect(connExam.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(5_437_125);

        // Subsequent educational request is STILL refused under RM10 ceiling (5,437,125 + 7,216,128 > 10,000,000)!
        await expect(
          createExamDraftGenerator(
            connExam.repositories,
            examRuntime.generation,
          )({
            blueprint: confirmed,
            instructionalReferences: [firstRef],
          }),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("Monthly expenditure cap exceeded"),
        });
        expect(examSdkCalls).toBe(0);
      } finally {
        await loopback.close();
        connVision.close();
        connForeign.close();
        connExam.close();
      }
    });

    it("OBS-54-03C (Suite D): preserves normal vision settlement, within-grace late settlement, missing-usage conservative late settlement, and non-application of late content", async () => {
      const connVision1 = openLocalPersistence(root);
      const connVision2 = openLocalPersistence(root);
      const png = makeSyntheticVisionPng();
      const fixedNow = () => new Date("2026-12-14T10:30:00.000Z");

      let releaseWithinGrace!: () => void;
      const withinGraceGate = new Promise<void>((resolve) => {
        releaseWithinGrace = resolve;
      });
      let releaseMissingUsage!: () => void;
      const missingUsageGate = new Promise<void>((r) => {
        releaseMissingUsage = r;
      });
      let mode: "normal" | "within-grace" | "post-grace-missing-usage" = "normal";
      const loopback = await startLoopbackGeminiServer(async (_req, res) => {
        if (mode === "within-grace") {
          await withinGraceGate;
        } else if (mode === "post-grace-missing-usage") {
          await missingUsageGate;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        if (mode === "post-grace-missing-usage") {
          res.end(
            JSON.stringify({
              candidates: [
                {
                  content: { role: "model", parts: [{ text: VALID_VISION_PAYLOAD_TEXT }] },
                  finishReason: "STOP",
                },
              ],
              modelVersion: "gemini-4-hydrogen-2026-12",
              // Intentionally omit usageMetadata!
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: { role: "model", parts: [{ text: VALID_VISION_PAYLOAD_TEXT }] },
                finishReason: "STOP",
              },
            ],
            modelVersion: "gemini-4-hydrogen-2026-12",
            usageMetadata: {
              promptTokenCount: 1_000,
              cachedContentTokenCount: 0,
              candidatesTokenCount: 200,
              thoughtsTokenCount: 50,
              totalTokenCount: 1_250,
            },
          }),
        );
      });

      try {
        const guard1 = new VisionExpenditureGuard({
          ledger: connVision1.usageLedger,
          availableMonthlyBudgetMicroMyr: 20_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const guard2 = new VisionExpenditureGuard({
          ledger: connVision2.usageLedger,
          availableMonthlyBudgetMicroMyr: 20_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });

        // 1. Normal successful vision request settles measured + completed atomically
        const normalSvc = new GeminiVisualExtractionService({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          usdToMyrRate: 4.5,
          expenditureGuard: guard1,
          testEndpointBaseUrl: loopback.baseUrl,
        });
        const normalId = randomUUID();
        const normalOut = await normalSvc.extractVisual(
          makeVisionInput(png, { attemptId: normalId }),
        );
        expect(normalOut.status).toBe("validated-observation");
        const normalRow = connVision1.usageLedger.get(normalId)!;
        expect(normalRow.accountingState).toBe("measured");
        expect(normalRow.measuredMicroMyr).toBe(15_188);
        expect(normalRow.transportState).toBe("completed");

        // 2. Within-grace late response discards visual content (returns timeout) while settling measured + completed
        mode = "within-grace";
        const withinGraceSvc = new GeminiVisualExtractionService({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          usdToMyrRate: 4.5,
          expenditureGuard: guard1,
          maxRequestDeadlineMs: 1_000,
          postAbortSettleGraceMs: 400,
          transportOverrideForTest: createGatedLoopbackSdkTransport(
            loopback.baseUrl,
            releaseWithinGrace,
          ),
        });
        const withinGraceId = randomUUID();
        const withinGraceOut = await withinGraceSvc.extractVisual(
          makeVisionInput(png, { attemptId: withinGraceId }),
        );
        expect(withinGraceOut.status).toBe("timeout");
        const withinGraceRow = connVision1.usageLedger.get(withinGraceId)!;
        expect(withinGraceRow.accountingState).toBe("measured");
        expect(withinGraceRow.measuredMicroMyr).toBe(15_188);
        expect(withinGraceRow.outcomeCategory).toBe("timeout");
        expect(withinGraceRow.transportState).toBe("completed");

        // 3. Post-grace late response with MISSING usage preserves conservative reserve (NEVER measured) and never applies visual content
        mode = "post-grace-missing-usage";
        const postGraceSvc = new GeminiVisualExtractionService({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          usdToMyrRate: 4.5,
          expenditureGuard: guard1,
          maxRequestDeadlineMs: 1_000,
          postAbortSettleGraceMs: 20,
          transportOverrideForTest: createGatedLoopbackSdkTransport(loopback.baseUrl),
        });
        const missingUsageId = randomUUID();
        const missingOut = await postGraceSvc.extractVisual(
          makeVisionInput(png, { attemptId: missingUsageId }),
        );
        expect(missingOut.status).toBe("accounting-or-operational-failure");

        // Same-operation vision request on separate connection remains permitted under document/monthly caps
        const peerVisionRes = guard2.reserveBeforeDispatch({
          attemptId: randomUUID(),
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          regionId: "p1-r-peer",
          visualAssetId: randomUUID(),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
        });
        expect(peerVisionRes.ok).toBe(true);
        if (peerVisionRes.ok) {
          guard2.settleAttempt({
            attemptId: peerVisionRes.record.attemptId,
            accountingState: "confirmed-not-dispatched",
            outcomeCategory: "cancelled-before-dispatch",
          });
        }

        releaseMissingUsage();
        await postGraceSvc.flushPendingOperationsForTest();

        const missingRow = connVision1.usageLedger.get(missingUsageId)!;
        expect(missingRow.accountingState).toBe("unknown-potentially-chargeable");
        expect(missingRow.measuredMicroMyr).toBeNull();
        expect(missingRow.effectiveMicroMyr).toBe(missingRow.reservedMicroMyr);
        expect(missingRow.outcomeCategory).toBe("timeout");
        expect(missingRow.transportState).toBe("completed");
      } finally {
        await loopback.close();
        connVision1.close();
        connVision2.close();
      }
    });
  });

  describe("PF-06.4C.2 — Targeted safety regressions (outbound validation, atomic source re-verification, failed interim accounting + late settlement, cross-operation exclusion)", () => {
    function buildAuthorizedOutboundRequest(blueprint: ExamBlueprint, abortSignal: AbortSignal) {
      const admittedContext = preparePilotEvidence(
        resolveInstructionalContext(
          [firstRef],
          local.repositories.sources,
          blueprint.structuralSourceReferences,
        ),
      );
      const prompt = buildGeminiExamPrompt({
        blueprint,
        instructionalSources: admittedContext,
      });
      return {
        model: GEMINI_4_HYDROGEN_MODEL_ID,
        contents: prompt.contents,
        config: {
          systemInstruction: prompt.systemInstruction,
          responseMimeType: "application/json",
          responseJsonSchema: buildGeminiExamResponseSchema(),
          candidateCount: 1 as const,
          maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          httpOptions: {
            timeout: GEMINI_EXAM_DEADLINE_MS,
            retryOptions: { attempts: 1 as const },
          },
          abortSignal,
        },
      };
    }

    it("rejects unauthorized outbound request config fields, getters, schema tampering, and pre-dispatch mutation with zero HTTP dispatch", async () => {
      const blueprint = makeFourLeafBlueprint();
      const auth = issuePilotAuth({ blueprint });
      const loopback = await startLoopbackGeminiServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeValidWireResponse()));
      });

      try {
        const guard = new EducationalExamExpenditureGuard({
          ledger: local.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          now: () => new Date("2026-12-22T09:00:00.000Z"),
        });
        const handle = createGuardedHydrogenExamTransport({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          modelId: GEMINI_4_HYDROGEN_MODEL_ID,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          expenditureGuard: guard,
          sources: local.repositories.sources,
          authorization: auth,
          testEndpointBaseUrl: loopback.baseUrl,
        });

        const baseReq = buildAuthorizedOutboundRequest(blueprint, new AbortController().signal);

        // 1a. Unknown generation-affecting config field (`tools`, `temperature`)
        await expect(
          handle.transport({
            ...baseReq,
            config: {
              ...baseReq.config,
              tools: [{ googleSearch: {} }],
            } as unknown as typeof baseReq.config,
          }),
        ).rejects.toMatchObject({ code: "INVALID_INPUT" });

        // 1b. Unauthorized thinkingConfig field (`includeThoughts`)
        await expect(
          handle.transport({
            ...baseReq,
            config: {
              ...baseReq.config,
              thinkingConfig: {
                thinkingLevel: ThinkingLevel.LOW,
                includeThoughts: true,
              } as unknown as typeof baseReq.config.thinkingConfig,
            },
          }),
        ).rejects.toMatchObject({ code: "INVALID_INPUT" });

        // 1c. Tampered responseJsonSchema
        const tamperedSchema = structuredClone(baseReq.config.responseJsonSchema) as Record<
          string,
          unknown
        >;
        tamperedSchema.additionalProperties = true;
        await expect(
          handle.transport({
            ...baseReq,
            config: {
              ...baseReq.config,
              responseJsonSchema:
                tamperedSchema as unknown as typeof baseReq.config.responseJsonSchema,
            },
          }),
        ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });

        // 1d. Getter property on request object
        const getterReq = { ...baseReq };
        Object.defineProperty(getterReq, "contents", {
          enumerable: true,
          configurable: true,
          get() {
            return baseReq.contents;
          },
        });
        await expect(handle.transport(getterReq)).rejects.toMatchObject({
          code: "INVALID_INPUT",
        });

        // Zero reservations and zero HTTP calls for all pre-reservation rejections.
        expect(loopback.requests).toHaveLength(0);
        expect(local.usageLedger.listForAuthorization(auth.authorizationId)).toHaveLength(0);

        // 1e. Caller mutates request object AFTER reservation, BEFORE dispatch commitment.
        const mutableReq = buildAuthorizedOutboundRequest(blueprint, new AbortController().signal);
        const mutateHandle = createGuardedHydrogenExamTransport({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          modelId: GEMINI_4_HYDROGEN_MODEL_ID,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          expenditureGuard: guard,
          sources: local.repositories.sources,
          authorization: auth,
          testEndpointBaseUrl: loopback.baseUrl,
          beforeDispatchForTest: () => {
            (mutableReq as { contents: string }).contents = `${mutableReq.contents}\nTAMPERED`;
          },
        });

        await expect(mutateHandle.transport(mutableReq)).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
        });
        expect(loopback.requests).toHaveLength(0);
        expect(guard.isFaulted()).toBe(false);
        const attempts = local.usageLedger.listForAuthorization(auth.authorizationId);
        expect(attempts).toHaveLength(1);
        expect(attempts[0]!.accountingState).toBe("confirmed-not-dispatched");
        expect(attempts[0]!.transportState).toBe("not-dispatched");
        expect(attempts[0]!.dispatchedAt).toBeNull();
      } finally {
        await loopback.close();
      }
    });

    it("detects persisted instructional evidence mutation atomically inside claimDispatch without latching a permanent fault or dispatching HTTP", async () => {
      const blueprint = makeFourLeafBlueprint();
      const auth = issuePilotAuth({ blueprint });
      const loopback = await startLoopbackGeminiServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeValidWireResponse()));
      });

      try {
        const guard = new EducationalExamExpenditureGuard({
          ledger: local.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          now: () => new Date("2026-12-22T09:05:00.000Z"),
        });
        const handle = createGuardedHydrogenExamTransport({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          modelId: GEMINI_4_HYDROGEN_MODEL_ID,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          expenditureGuard: guard,
          sources: local.repositories.sources,
          authorization: auth,
          testEndpointBaseUrl: loopback.baseUrl,
          beforeDispatchForTest: () => {
            // Mutate the persisted instructional document in SQLite AFTER reservation, BEFORE claimDispatch!
            const tamperedNotes = {
              ...notes,
              segments: notes.segments.map((seg, idx) =>
                idx === 0 ? { ...seg, text: `${seg.text} [MUTATED_BEFORE_DISPATCH]` } : seg,
              ),
            };
            local.repositories.sources.save(tamperedNotes);
          },
        });

        const req = buildAuthorizedOutboundRequest(blueprint, new AbortController().signal);
        await expect(handle.transport(req)).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
        });

        expect(loopback.requests).toHaveLength(0);
        expect(guard.isFaulted()).toBe(false);
        expect(local.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);
        const attempts = local.usageLedger.listForAuthorization(auth.authorizationId);
        expect(attempts).toHaveLength(1);
        expect(attempts[0]!.accountingState).toBe("confirmed-not-dispatched");
        expect(attempts[0]!.transportState).toBe("not-dispatched");
        expect(attempts[0]!.dispatchedAt).toBeNull();
      } finally {
        await loopback.close();
      }
    });

    it("recovers cleanly when interim unsettled-after-abort accounting write fails and late measured usage subsequently arrives", async () => {
      const blueprint = makeFourLeafBlueprint();
      const auth1 = issuePilotAuth({ blueprint });
      let releaseLateResponse!: () => void;
      const lateGate = new Promise<void>((resolve) => {
        releaseLateResponse = resolve;
      });
      let serverMode: "hung-then-late" | "fast" = "hung-then-late";

      const loopback = await startLoopbackGeminiServer(async (_req, res) => {
        if (serverMode === "hung-then-late") {
          await lateGate;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeValidWireResponse()));
      });

      const faultDb = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"));
      const triggerName = "pf064c2_block_interim_unsettled_write";
      try {
        const coordinator = new VisionExecutionCoordinator();
        const guard = new EducationalExamExpenditureGuard({
          ledger: local.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          coordinator,
          now: () => new Date("2026-12-22T09:10:00.000Z"),
        });

        // Inject a SQLite trigger that fails ONLY the interim `unsettled-after-abort` write.
        faultDb.exec(`
          CREATE TRIGGER ${triggerName}
          BEFORE UPDATE OF outcome_category ON ai_usage_attempts
          WHEN NEW.outcome_category = 'unsettled-after-abort'
          BEGIN
            SELECT RAISE(ABORT, 'simulated interim unsettled-after-abort SQLite failure');
          END;
        `);

        const lateSdkTransport = async ({
          request,
        }: {
          readonly request: Parameters<typeof handle1.transport>[0];
        }) => {
          const client = new GoogleGenAI({
            vertexai: false,
            apiKey: SYNTHETIC_API_KEY,
            apiVersion: "v1beta",
            httpOptions: {
              baseUrl: loopback.baseUrl,
              retryOptions: { attempts: 1 },
            },
          });
          // Intentionally ignore abortSignal and short timeout so the transport simulates a hung
          // SDK call that resolves AFTER the post-abort grace period.
          const {
            abortSignal: _ignored,
            httpOptions: _ignoredHttp,
            ...restConfig
          } = request.config;
          return client.models.generateContent({
            model: request.model,
            contents: request.contents,
            config: {
              ...restConfig,
              httpOptions: { retryOptions: { attempts: 1 } },
            },
          });
        };

        const handle1 = createGuardedHydrogenExamTransport({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          modelId: GEMINI_4_HYDROGEN_MODEL_ID,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          expenditureGuard: guard,
          sources: local.repositories.sources,
          authorization: auth1,
          maxRequestDeadlineMs: 25,
          postAbortSettleGraceMs: 25,
          transportOverrideForTest: lateSdkTransport,
        });

        const req1 = buildAuthorizedOutboundRequest(blueprint, new AbortController().signal);
        await expect(handle1.transport(req1)).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
        });

        const attemptId1 = handle1.getLastAttemptId()!;
        const interimRow = local.usageLedger.get(attemptId1)!;
        // Because the interim write failed, the row stayed `reserved` + `active`, and the
        // recoverable attempt fault was latched.
        expect(interimRow.accountingState).toBe("reserved");
        expect(interimRow.transportState).toBe("active");
        expect(guard.isFaulted()).toBe(true);

        // Lift the SQLite fault and release the late provider response containing measured usage.
        faultDb.exec(`DROP TRIGGER IF EXISTS ${triggerName};`);
        releaseLateResponse();
        await handle1.whenIdle();

        // Late completion must settle directly from `reserved` -> `measured` + `completed` AND
        // automatically clear the recoverable attempt fault.
        const settledRow = local.usageLedger.get(attemptId1)!;
        expect(settledRow.accountingState).toBe("measured");
        expect(settledRow.measuredMicroMyr).toBeGreaterThan(0);
        expect(settledRow.outcomeCategory).toBe("timeout");
        expect(settledRow.transportState).toBe("completed");
        expect(guard.isFaulted()).toBe(false);
        expect(local.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);

        // Subsequent authorized exam generation succeeds immediately with zero operator recovery.
        serverMode = "fast";
        const auth2 = issuePilotAuth({ blueprint });
        const handle2 = createGuardedHydrogenExamTransport({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          modelId: GEMINI_4_HYDROGEN_MODEL_ID,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          expenditureGuard: guard,
          sources: local.repositories.sources,
          authorization: auth2,
          testEndpointBaseUrl: loopback.baseUrl,
        });
        const req2 = buildAuthorizedOutboundRequest(blueprint, new AbortController().signal);
        const response2 = await handle2.transport(req2);
        expect(response2.candidates).toHaveLength(1);
        expect(local.usageLedger.get(handle2.getLastAttemptId()!)?.accountingState).toBe(
          "measured",
        );
      } finally {
        try {
          faultDb.exec(`DROP TRIGGER IF EXISTS ${triggerName};`);
        } catch {
          // ignore
        }
        faultDb.close();
        await loopback.close();
      }
    });

    it("enforces bidirectional cross-operation exclusion across exam-generation, blueprint-extraction, vision, and slide-generation", async () => {
      const blueprint = makeFourLeafBlueprint();
      const fixedNow = () => new Date("2026-12-22T09:15:00.000Z");
      const loopback = await startLoopbackGeminiServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeValidWireResponse()));
      });

      try {
        // Case A: Durably active blueprint-extraction transport blocks exam-generation pre-reservation
        const bpGuard = new BlueprintExtractionExpenditureGuard({
          ledger: local.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const bpAttemptId = randomUUID();
        const bpRunId = randomUUID();
        const bpRes = bpGuard.reserveBeforeDispatch({
          attemptId: bpAttemptId,
          runId: bpRunId,
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "bp-prompt-v1",
          responseSchemaVersion: "bp-schema-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          reservedMicroMyr: 1_000_000,
        });
        expect(bpRes.ok).toBe(true);
        const bpClaim = bpGuard.claimDispatch(bpAttemptId, { trackTransport: true });
        expect(bpClaim.ok).toBe(true);

        const examGuard = new EducationalExamExpenditureGuard({
          ledger: local.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const auth = issuePilotAuth({ blueprint });
        const examHandle = createGuardedHydrogenExamTransport({
          liveEnabled: true,
          apiKey: SYNTHETIC_API_KEY,
          modelId: GEMINI_4_HYDROGEN_MODEL_ID,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          expenditureGuard: examGuard,
          sources: local.repositories.sources,
          authorization: auth,
          testEndpointBaseUrl: loopback.baseUrl,
        });

        await expect(
          examHandle.transport(
            buildAuthorizedOutboundRequest(blueprint, new AbortController().signal),
          ),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("blueprint extraction transport"),
        });
        expect(loopback.requests).toHaveLength(0);
        expect(local.usageLedger.listForAuthorization(auth.authorizationId)).toHaveLength(0);

        // Settle blueprint transport -> exam-generation is unblocked
        const bpSettled = bpGuard.settleAttemptAndCompleteTransport({
          attemptId: bpAttemptId,
          accountingState: "measured",
          returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
          inputTokenCount: 100,
          cachedInputTokenCount: 0,
          outputTokenCount: 50,
          thinkingTokenCount: 0,
          totalTokenCount: 150,
          modalityDetails: null,
          measuredMicroMyr: 2_000,
          outcomeCategory: "provider-response-received",
        });
        expect(bpSettled).toMatchObject({ ok: true });

        // Case B: Durably active slide-generation transport also blocks exam-generation pre-reservation
        const slideGuard = new EducationalExamExpenditureGuard({
          ledger: local.usageLedger,
          operationKind: "slide-generation",
          availableMonthlyBudgetMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
        const slideAttemptId = randomUUID();
        const slideRes = slideGuard.reserveBeforeDispatch({
          attemptId: slideAttemptId,
          runId: randomUUID(),
          authorizationId: randomUUID(),
          authorizationBindingSha256: TEST_BINDING_SHA256_B,
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "slide-prompt-v1",
          responseSchemaVersion: "slide-schema-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          reservedMicroMyr: 1_000_000,
        });
        expect(slideRes.ok).toBe(true);
        expect(slideGuard.claimDispatch(slideAttemptId, { trackTransport: true }).ok).toBe(true);

        await expect(
          examHandle.transport(
            buildAuthorizedOutboundRequest(blueprint, new AbortController().signal),
          ),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: expect.stringContaining("live AI provider transport"),
        });
        expect(loopback.requests).toHaveLength(0);
        expect(local.usageLedger.listForAuthorization(auth.authorizationId)).toHaveLength(0);

        expect(
          slideGuard.settleAttemptAndCompleteTransport({
            attemptId: slideAttemptId,
            accountingState: "measured",
            returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
            inputTokenCount: 100,
            cachedInputTokenCount: 0,
            outputTokenCount: 50,
            thinkingTokenCount: 0,
            totalTokenCount: 150,
            modalityDetails: null,
            measuredMicroMyr: 2_000,
            outcomeCategory: "provider-response-received",
          }).ok,
        ).toBe(true);

        // Case C: Durably active exam-generation transport blocks BOTH blueprint-extraction AND vision
        const activeExamAttemptId = randomUUID();
        const examRes = examGuard.reserveBeforeDispatch({
          attemptId: activeExamAttemptId,
          runId: randomUUID(),
          authorizationId: randomUUID(),
          authorizationBindingSha256: "c".repeat(64),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: GEMINI_EXAM_PROMPT_VERSION,
          responseSchemaVersion: GEMINI_EXAM_SCHEMA_VERSION,
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          reservedMicroMyr: 7_216_128,
        });
        expect(examRes.ok).toBe(true);
        expect(examGuard.claimDispatch(activeExamAttemptId, { trackTransport: true }).ok).toBe(
          true,
        );

        const blockedBp = bpGuard.reserveBeforeDispatch({
          attemptId: randomUUID(),
          runId: randomUUID(),
          authorizationId: randomUUID(),
          authorizationBindingSha256: "d".repeat(64),
          requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
          promptVersion: "bp-prompt-v1",
          responseSchemaVersion: "bp-schema-v1",
          pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          reservedMicroMyr: 1_000_000,
        });
        expect(blockedBp.ok).toBe(false);

        const visionGuard = new VisionExpenditureGuard({
          ledger: local.usageLedger,
          availableMonthlyBudgetMicroMyr: 25_000_000,
          coordinator: new VisionExecutionCoordinator(),
          now: fixedNow,
        });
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
          usdToMyrRate: EDUCATIONAL_PILOT_CONSERVATIVE_USD_TO_MYR,
          reservedMicroMyr: 100_000,
        });
        expect(blockedVision.ok).toBe(false);

        // Settle exam transport -> authorized live exam request now succeeds cleanly!
        expect(
          examGuard.settleAttemptAndCompleteTransport({
            attemptId: activeExamAttemptId,
            accountingState: "measured",
            returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
            inputTokenCount: 200,
            cachedInputTokenCount: 0,
            outputTokenCount: 100,
            thinkingTokenCount: 0,
            totalTokenCount: 300,
            modalityDetails: null,
            measuredMicroMyr: 4_000,
            outcomeCategory: "provider-response-received",
          }).ok,
        ).toBe(true);

        const finalRes = await examHandle.transport(
          buildAuthorizedOutboundRequest(blueprint, new AbortController().signal),
        );
        expect(finalRes.candidates).toHaveLength(1);
        expect(loopback.requests).toHaveLength(1);
      } finally {
        await loopback.close();
      }
    });
  });
});
