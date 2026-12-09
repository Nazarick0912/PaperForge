import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  openLocalPersistence,
  UsageLedgerConflictError,
  UsageLedgerDispatchRefusedError,
  UsageLedgerOwnershipError,
} from "../src/infrastructure/database/index.js";
import { createVisionUsageLedgerRepository } from "../src/infrastructure/database/usage-ledger.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import {
  createVisionOwnerProcessId,
  VisionExecutionCoordinator,
  VisionExpenditureGuard,
} from "../src/services/documents/vision/accounting.js";
import {
  computeConservativeMicroMyr,
  evaluateMeasuredUsageExpenditure,
  formatUtcAccountingMonth,
  GEMINI_4_HYDROGEN_MODEL_ID,
  GEMINI_4_HYDROGEN_PRICING_VERSION,
  projectConservativeRequestExpenditure,
  resolveProductionModelPricing,
  VISION_EXPENDITURE_LIMITS,
} from "../src/services/documents/vision/pricing.js";

describe("Vision pricing, FX conversion, and measured usage evaluation (PF-04.4-B2)", () => {
  it("resolves verified gemini-4-hydrogen pricing and refuses unpriced models", () => {
    const pricing = resolveProductionModelPricing("gemini-4-hydrogen");
    expect(pricing).not.toBeNull();
    expect(pricing!.modelId).toBe(GEMINI_4_HYDROGEN_MODEL_ID);
    expect(pricing!.pricingVersion).toBe(GEMINI_4_HYDROGEN_PRICING_VERSION);
    expect(pricing!.inputUsdPer1M).toBe(1.5);
    expect(pricing!.cachedInputUsdPer1M).toBe(0.075);
    expect(pricing!.outputAndThinkingUsdPer1M).toBe(7.5);

    expect(resolveProductionModelPricing("models/gemini-4-hydrogen")?.modelId).toBe(
      GEMINI_4_HYDROGEN_MODEL_ID,
    );
    expect(resolveProductionModelPricing("gemini-unlisted-99")).toBeNull();
    expect(resolveProductionModelPricing("")).toBeNull();
  });

  it("rounds micro-MYR expenditure conservatively upward using exact BigInt arithmetic", () => {
    const pricing = resolveProductionModelPricing(GEMINI_4_HYDROGEN_MODEL_ID)!;

    // 1M uncached input tokens @ $1.50/1M * 5.00 MYR/USD = RM 7.500000 = 7,500,000 micro-MYR
    expect(
      computeConservativeMicroMyr({
        uncachedInputTokens: 1_000_000,
        cachedInputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        pricing,
        usdToMyrRate: 5.0,
      }).microMyr,
    ).toBe(7_500_000);

    // 1 uncached input token @ $1.50/1M * 5.00 MYR/USD = 7.5 micro-MYR -> rounds UP to 8 micro-MYR
    expect(
      computeConservativeMicroMyr({
        uncachedInputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        pricing,
        usdToMyrRate: 5.0,
      }).microMyr,
    ).toBe(8);

    // Explicit zero tokens -> 0 micro-MYR
    expect(
      computeConservativeMicroMyr({
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        pricing,
        usdToMyrRate: 5.0,
      }).microMyr,
    ).toBe(0);

    // Rejects negative/non-finite inputs
    expect(() =>
      computeConservativeMicroMyr({
        uncachedInputTokens: -1,
        cachedInputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        pricing,
        usdToMyrRate: 5.0,
      }),
    ).toThrow(RangeError);
    expect(() =>
      computeConservativeMicroMyr({
        uncachedInputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        pricing,
        usdToMyrRate: Number.NaN,
      }),
    ).toThrow(RangeError);
  });

  it("projects conservative pre-dispatch reservations without assuming 3 chars/token or cache discounts", () => {
    const pricing = resolveProductionModelPricing(GEMINI_4_HYDROGEN_MODEL_ID)!;
    const projection = projectConservativeRequestExpenditure({
      systemInstructionUtf8Bytes: 2400,
      userPromptUtf8Bytes: 1200,
      responseSchemaUtf8Bytes: 4000,
      imageWidthPx: 1200,
      imageHeightPx: 900,
      mediaResolution: "MEDIA_RESOLUTION_HIGH",
      maxOutputTokens: 2048,
      thinkingLevel: "LOW",
      pricing,
      usdToMyrRate: 5.0,
    });

    // Text/schema at conservative 2 bytes/token = 3800 + overhead 512 + 4 tiles * 1120 = 4480 -> 8792 input tokens
    expect(projection.estimatedInputTextAndSchemaTokens).toBe(3800);
    expect(projection.estimatedInputImageTokens).toBe(4480);
    expect(projection.projectedInputTokens).toBe(3800 + 4480 + 512);
    expect(projection.projectedOutputTokens).toBe(2048);
    expect(projection.provisionalThinkingTokens).toBe(2048);
    expect(projection.reservedMicroMyr).toBeGreaterThan(200_000); // > RM0.20 conservative reserve
    expect(projection.assumptionsNote).toContain("not an absolute provider ceiling");
  });

  it("evaluates measured usage accurately, handles explicit zeros, avoids double counting, and retains unknown reserves for missing/contradictory usage", () => {
    const pricing = resolveProductionModelPricing(GEMINI_4_HYDROGEN_MODEL_ID)!;

    // 1. Valid complete usage with cached input + thinking + modality details (no double-counting!)
    const complete = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 2000,
        cachedContentTokenCount: 500,
        candidatesTokenCount: 400,
        thoughtsTokenCount: 300,
        totalTokenCount: 2700,
        promptTokensDetails: [
          { modality: "TEXT", tokenCount: 880 },
          { modality: "IMAGE", tokenCount: 1120 },
        ],
        candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 400 }],
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(complete.complete).toBe(true);
    if (complete.complete) {
      // uncachedIn=1500 @ 1.50 = 2250e-6 USD; cachedIn=500 @ 0.075 = 37.5e-6 USD; out+think=700 @ 7.50 = 5250e-6 USD
      // total = 7537.5e-6 USD * 5.0 = 37687.5 micro-MYR -> ceil = 37688 micro-MYR
      expect(complete.measuredMicroMyr).toBe(37_688);
      expect(complete.usage.promptTokensDetails).toHaveLength(2);
    }

    // 2. Explicit zero output and thinking tokens (e.g. empty blocked response) -> complete and valid!
    const explicitZeros = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 1000,
        cachedContentTokenCount: 0,
        candidatesTokenCount: 0,
        thoughtsTokenCount: 0,
        totalTokenCount: 1000,
      },
      pricing,
      usdToMyrRate: 5.0,
      rawTextPresent: false,
    });
    expect(explicitZeros.complete).toBe(true);
    if (explicitZeros.complete) {
      // 1000 * 1.50 / 1M * 5.0 = 7500 micro-MYR
      expect(explicitZeros.measuredMicroMyr).toBe(7_500);
    }

    // 3. Missing usageMetadata -> incomplete, unknown reserve
    const missing = evaluateMeasuredUsageExpenditure({
      usage: null,
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(missing.complete).toBe(false);

    // 4. Partial usage omitting candidatesTokenCount when raw text exists -> incomplete (never assumed 0!)
    const partialNoOut = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 1500,
        totalTokenCount: 2200,
      },
      pricing,
      usdToMyrRate: 5.0,
      rawTextPresent: true,
    });
    expect(partialNoOut.complete).toBe(false);
    if (!partialNoOut.complete) {
      // Lower bound prices 1500 in + 700 unexplained total gap at output rate
      expect(partialNoOut.knownLowerBoundMicroMyr).toBeGreaterThan(35_000);
    }

    // 5. Missing thoughtsTokenCount when totalTokenCount > prompt + candidates -> incomplete!
    const missingThoughts = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 1000,
        candidatesTokenCount: 300,
        totalTokenCount: 1800,
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(missingThoughts.complete).toBe(false);

    // 6. Contradictory cached > prompt -> incomplete!
    const badCached = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 1000,
        cachedContentTokenCount: 1200,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 100,
        totalTokenCount: 1300,
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(badCached.complete).toBe(false);

    // 7. Contradictory modality subtotal > promptTokenCount -> incomplete!
    const badModality = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 1000,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 0,
        totalTokenCount: 1200,
        promptTokensDetails: [{ modality: "IMAGE", tokenCount: 1500 }],
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(badModality.complete).toBe(false);

    // 8. Negative token count -> incomplete!
    const negTokens = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: -5,
        candidatesTokenCount: 100,
        thoughtsTokenCount: 0,
        totalTokenCount: 95,
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(negTokens.complete).toBe(false);
    expect(negTokens.unrepresentable).toBe(false);

    // 9. OBS-P044-009: Number.MAX_SAFE_INTEGER, aggregate overflow, modality overflow, monetary conversion overflow, fractional & non-finite counts NEVER throw!
    const maxSafeInt = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 1000,
        candidatesTokenCount: Number.MAX_SAFE_INTEGER,
        thoughtsTokenCount: 0,
        totalTokenCount: Number.MAX_SAFE_INTEGER,
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(maxSafeInt.complete).toBe(false);
    expect(maxSafeInt.unrepresentable).toBe(true);

    const fractional = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 1000,
        candidatesTokenCount: 12.5,
        thoughtsTokenCount: 0,
        totalTokenCount: 1012.5,
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(fractional.complete).toBe(false);
    expect(fractional.unrepresentable).toBe(false);

    const nonFiniteNegAndNan = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: Number.NEGATIVE_INFINITY,
        candidatesTokenCount: Number.NaN,
        thoughtsTokenCount: 0,
        totalTokenCount: 100,
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(nonFiniteNegAndNan.complete).toBe(false);
    expect(nonFiniteNegAndNan.unrepresentable).toBe(false);

    // String-valued counts MUST NOT be coerced to valid numbers (ordinary malformed, non-overflow)
    const stringValued = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: "1000" as unknown as number,
        candidatesTokenCount: "200" as unknown as number,
        thoughtsTokenCount: 0,
        totalTokenCount: 1200,
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(stringValued.complete).toBe(false);
    expect(stringValued.unrepresentable).toBe(false);

    // OBS-P044-009-B: positive numeric overflow (+Infinity parsed from raw JSON 1e309) and finite values
    // exceeding MAX_REPRESENTABLE_TOKEN_COUNT MUST be classified as unrepresentable across all token
    // fields and modality token counts!
    for (const overflowUsage of [
      {
        promptTokenCount: Number.POSITIVE_INFINITY,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 0,
        totalTokenCount: 1200,
      },
      {
        promptTokenCount: 1000,
        cachedContentTokenCount: Number.POSITIVE_INFINITY,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 0,
        totalTokenCount: 1200,
      },
      {
        promptTokenCount: 1000,
        candidatesTokenCount: Number.POSITIVE_INFINITY,
        thoughtsTokenCount: 0,
        totalTokenCount: Number.POSITIVE_INFINITY,
      },
      {
        promptTokenCount: 1000,
        candidatesTokenCount: 200,
        thoughtsTokenCount: Number.POSITIVE_INFINITY,
        totalTokenCount: Number.POSITIVE_INFINITY,
      },
      {
        promptTokenCount: 1000,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 0,
        totalTokenCount: Number.POSITIVE_INFINITY,
      },
      {
        promptTokenCount: 1_000_000_001,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 0,
        totalTokenCount: 1_000_000_201,
      },
      {
        promptTokenCount: 1000,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 0,
        totalTokenCount: 1200,
        promptTokensDetails: [{ modality: "IMAGE", tokenCount: Number.POSITIVE_INFINITY }],
      },
      {
        promptTokenCount: 1000,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 0,
        totalTokenCount: 1200,
        candidatesTokensDetails: [{ modality: "TEXT", tokenCount: Number.POSITIVE_INFINITY }],
      },
    ]) {
      const evaluated = evaluateMeasuredUsageExpenditure({
        usage: overflowUsage,
        pricing,
        usdToMyrRate: 5.0,
      });
      expect(evaluated.complete).toBe(false);
      expect(evaluated.unrepresentable).toBe(true);
    }

    const aggregateOverflow = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 600_000_000,
        candidatesTokenCount: 600_000_000,
        thoughtsTokenCount: 0,
        totalTokenCount: null,
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(aggregateOverflow.complete).toBe(false);
    expect(aggregateOverflow.unrepresentable).toBe(true);

    const modalityOverflow = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 1000,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 0,
        totalTokenCount: 1200,
        promptTokensDetails: [
          { modality: "TEXT", tokenCount: 600_000_000 },
          { modality: "IMAGE", tokenCount: 600_000_000 },
        ],
      },
      pricing,
      usdToMyrRate: 5.0,
    });
    expect(modalityOverflow.complete).toBe(false);
    expect(modalityOverflow.unrepresentable).toBe(true);

    // Valid token count (500M <= 1B) whose monetary conversion at FX=1000 exceeds MAX_REPRESENTABLE_MICRO_MYR (1e12)
    const monetaryOverflow = evaluateMeasuredUsageExpenditure({
      usage: {
        promptTokenCount: 1000,
        candidatesTokenCount: 500_000_000,
        thoughtsTokenCount: 0,
        totalTokenCount: 500_001_000,
      },
      pricing,
      usdToMyrRate: 1000,
    });
    expect(monetaryOverflow.complete).toBe(false);
    expect(monetaryOverflow.unrepresentable).toBe(true);
    if (!monetaryOverflow.complete) {
      expect(monetaryOverflow.knownLowerBoundMicroMyr).toBe(0);
    }

    // 10. OBS-P044-009-B (R3): Exceptional overflow precedence over ordinary malformed/incomplete entries
    // across top-level fields, both modality arrays, aggregate sums, monetary bounds, and >16 entry caps.
    const mixedOverflowCases: ReadonlyArray<{
      readonly label: string;
      readonly usdToMyrRate?: number;
      readonly usage: Parameters<typeof evaluateMeasuredUsageExpenditure>[0]["usage"];
    }> = [
      {
        label:
          "malformed recognized prompt modality (-1) followed by positive overflow (+Infinity)",
        usage: {
          promptTokenCount: 1650,
          candidatesTokenCount: 320,
          thoughtsTokenCount: 180,
          totalTokenCount: 2150,
          promptTokensDetails: [
            { modality: "TEXT", tokenCount: -1 },
            { modality: "IMAGE", tokenCount: Number.POSITIVE_INFINITY },
          ],
        },
      },
      {
        label: "reversed entry order (+Infinity followed by -1)",
        usage: {
          promptTokenCount: 1650,
          candidatesTokenCount: 320,
          thoughtsTokenCount: 180,
          totalTokenCount: 2150,
          promptTokensDetails: [
            { modality: "IMAGE", tokenCount: Number.POSITIVE_INFINITY },
            { modality: "TEXT", tokenCount: -1 },
          ],
        },
      },
      {
        label: "unknown modality followed by recognized positive overflow",
        usage: {
          promptTokenCount: 1650,
          candidatesTokenCount: 320,
          thoughtsTokenCount: 180,
          totalTokenCount: 2150,
          promptTokensDetails: [
            { modality: "HOLOGRAM", tokenCount: 10 },
            { modality: "IMAGE", tokenCount: Number.POSITIVE_INFINITY },
          ],
        },
      },
      {
        label: "unknown modality WITH positive overflow on same entry",
        usage: {
          promptTokenCount: 1650,
          candidatesTokenCount: 320,
          thoughtsTokenCount: 180,
          totalTokenCount: 2150,
          promptTokensDetails: [{ modality: "HOLOGRAM", tokenCount: Number.POSITIVE_INFINITY }],
        },
      },
      {
        label: "null modality entry followed by recognized positive overflow",
        usage: {
          promptTokenCount: 1650,
          candidatesTokenCount: 320,
          thoughtsTokenCount: 180,
          totalTokenCount: 2150,
          promptTokensDetails: [
            null as unknown as { modality: string; tokenCount: number },
            { modality: "IMAGE", tokenCount: Number.POSITIVE_INFINITY },
          ],
        },
      },
      {
        label: "malformed candidate modality followed by candidate positive overflow",
        usage: {
          promptTokenCount: 1650,
          candidatesTokenCount: 320,
          thoughtsTokenCount: 180,
          totalTokenCount: 2150,
          candidatesTokensDetails: [
            { modality: "TEXT", tokenCount: -5 },
            { modality: "TEXT", tokenCount: Number.POSITIVE_INFINITY },
          ],
        },
      },
      {
        label: "malformed prompt modality entry masking modality subtotal overflow",
        usage: {
          promptTokenCount: 1650,
          candidatesTokenCount: 320,
          thoughtsTokenCount: 180,
          totalTokenCount: 2150,
          promptTokensDetails: [
            { modality: "TEXT", tokenCount: -1 },
            { modality: "TEXT", tokenCount: 600_000_000 },
            { modality: "IMAGE", tokenCount: 600_000_000 },
          ],
        },
      },
      {
        label: "mixed ordinary malformed and exceptional top-level token fields",
        usage: {
          promptTokenCount: -1,
          cachedContentTokenCount: Number.NaN,
          candidatesTokenCount: Number.POSITIVE_INFINITY,
          thoughtsTokenCount: 12.5,
          totalTokenCount: "200" as unknown as number,
        },
      },
      {
        label: "aggregate top-level overflow combined with malformed thoughtsTokenCount",
        usage: {
          promptTokenCount: 600_000_000,
          candidatesTokenCount: 600_000_000,
          thoughtsTokenCount: -1,
          totalTokenCount: null,
        },
      },
      {
        label: "aggregate top-level overflow combined with malformed promptTokensDetails",
        usage: {
          promptTokenCount: 600_000_000,
          candidatesTokenCount: 600_000_000,
          thoughtsTokenCount: 0,
          totalTokenCount: null,
          promptTokensDetails: [{ modality: "TEXT", tokenCount: -1 }],
        },
      },
      {
        label: "monetary representability overflow combined with malformed promptTokenCount",
        usdToMyrRate: 1000,
        usage: {
          promptTokenCount: -1,
          candidatesTokenCount: 500_000_000,
          thoughtsTokenCount: 0,
          totalTokenCount: null,
        },
      },
      {
        label:
          "modality array exceeding MAX_MODALITY_DETAILS_ENTRIES (17 entries hiding 1e309 past bound)",
        usage: {
          promptTokenCount: 1650,
          candidatesTokenCount: 320,
          thoughtsTokenCount: 180,
          totalTokenCount: 2150,
          promptTokensDetails: [
            ...Array.from({ length: 16 }, () => ({ modality: "TEXT", tokenCount: 10 })),
            { modality: "IMAGE", tokenCount: Number.POSITIVE_INFINITY },
          ],
        },
      },
    ];

    for (const testCase of mixedOverflowCases) {
      const evaluated = evaluateMeasuredUsageExpenditure({
        usage: testCase.usage,
        pricing,
        usdToMyrRate: testCase.usdToMyrRate ?? 5.0,
      });
      expect(evaluated.complete, testCase.label).toBe(false);
      expect(evaluated.unrepresentable, testCase.label).toBe(true);
    }

    // Ordinary malformed-only modality responses within bounds MUST remain non-exceptional (unrepresentable: false)
    for (const malformedOnlyUsage of [
      {
        promptTokenCount: 1650,
        candidatesTokenCount: 320,
        thoughtsTokenCount: 180,
        totalTokenCount: 2150,
        promptTokensDetails: [
          { modality: "TEXT", tokenCount: -1 },
          { modality: "IMAGE", tokenCount: 1120 },
        ],
      },
      {
        promptTokenCount: 1650,
        candidatesTokenCount: 320,
        thoughtsTokenCount: 180,
        totalTokenCount: 2150,
        promptTokensDetails: [{ modality: "HOLOGRAM", tokenCount: 500 }],
      },
      {
        promptTokenCount: 1650,
        candidatesTokenCount: 320,
        thoughtsTokenCount: 180,
        totalTokenCount: 2150,
        candidatesTokensDetails: [
          null as unknown as { modality: string; tokenCount: number },
          { modality: "TEXT", tokenCount: 320 },
        ],
      },
    ]) {
      const evaluated = evaluateMeasuredUsageExpenditure({
        usage: malformedOnlyUsage,
        pricing,
        usdToMyrRate: 5.0,
      });
      expect(evaluated.complete).toBe(false);
      expect(evaluated.unrepresentable).toBe(false);
    }
  });
});

describe("SQLite v3 transactional expenditure guard and durability (PF-04.4-B2)", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-vision-accounting-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function makeReserveInput(
    overrides: Partial<Parameters<VisionExpenditureGuard["reserveBeforeDispatch"]>[0]> = {},
  ) {
    return {
      attemptId: randomUUID(),
      jobId: randomUUID(),
      prospectiveSourceId: randomUUID(),
      regionId: "p1-r1",
      visualAssetId: randomUUID(),
      requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
      promptVersion: "exp07-prompt-v2",
      responseSchemaVersion: "exp07-response-v2",
      pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
      usdToMyrRate: 5.0,
      reservedMicroMyr: 100_000,
      ...overrides,
    };
  }

  // The real SQLite reservation and settlement transactions have varied in duration on Windows CI, exceeding 11 seconds once.
  it("enforces exact monthly boundary, exact per-document boundary, 20-attempt limit, no duplicate attemptId, and local single-concurrency", () => {
    const store = openLocalPersistence(root);
    try {
      let currentNow = new Date("2026-12-06T10:00:00.000Z");
      const guard = new VisionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 2_500_000, // RM2.50 available monthly cap
        perDocumentCapMicroMyr: VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr, // RM2.00
        maxAttemptsPerDocument: VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument, // 20
        now: () => currentNow,
      });

      const jobA = randomUUID();
      const docA = randomUUID();
      const attempt1 = randomUUID();

      // 1. Reserve 1,000,000 micro-MYR (RM1.00)
      const r1 = guard.reserveBeforeDispatch(
        makeReserveInput({
          attemptId: attempt1,
          jobId: jobA,
          prospectiveSourceId: docA,
          reservedMicroMyr: 1_000_000,
        }),
      );
      expect(r1.ok).toBe(true);
      expect(guard.hasActiveLocalDispatch()).toBe(true);

      // Concurrent local dispatch rejected while attempt1 active
      const concurrent = guard.reserveBeforeDispatch(
        makeReserveInput({ jobId: jobA, prospectiveSourceId: docA, reservedMicroMyr: 100_000 }),
      );
      expect(concurrent.ok).toBe(false);
      if (!concurrent.ok) {
        expect(concurrent.reason).toBe("CONCURRENT_LOCAL_REQUEST_ACTIVE");
      }

      // Settle attempt1 as measured at 1,000,000 micro-MYR
      guard.markDispatched(attempt1);
      const s1 = guard.settleAttempt({
        attemptId: attempt1,
        accountingState: "measured",
        returnedModelVersion: "gemini-4-hydrogen-001",
        inputTokenCount: 2000,
        cachedInputTokenCount: 0,
        outputTokenCount: 500,
        thinkingTokenCount: 200,
        totalTokenCount: 2700,
        modalityDetails: null,
        measuredMicroMyr: 1_000_000,
        outcomeCategory: "validated-observation",
      });
      expect(s1.ok).toBe(true);
      expect(guard.hasActiveLocalDispatch()).toBe(false);

      // Duplicate attemptId rejected even after settlement
      const dup = guard.reserveBeforeDispatch(
        makeReserveInput({
          attemptId: attempt1,
          jobId: jobA,
          prospectiveSourceId: docA,
          reservedMicroMyr: 100,
        }),
      );
      expect(dup.ok).toBe(false);
      if (!dup.ok) {
        expect(dup.reason).toBe("DUPLICATE_ATTEMPT_ID");
      }

      // Exact per-document boundary: +1,000,000 fits exactly at 2,000,000; +1 over fails!
      const overDoc = guard.reserveBeforeDispatch(
        makeReserveInput({ jobId: jobA, prospectiveSourceId: docA, reservedMicroMyr: 1_000_001 }),
      );
      expect(overDoc.ok).toBe(false);
      if (!overDoc.ok) {
        expect(overDoc.reason).toBe("DOCUMENT_BUDGET_EXCEEDED");
      }

      const exactDoc = guard.reserveBeforeDispatch(
        makeReserveInput({ jobId: jobA, prospectiveSourceId: docA, reservedMicroMyr: 1_000_000 }),
      );
      expect(exactDoc.ok).toBe(true);
      if (exactDoc.ok) {
        guard.markDispatched(exactDoc.record.attemptId);
        expect(
          guard.settleAttempt({
            attemptId: exactDoc.record.attemptId,
            accountingState: "unknown-potentially-chargeable",
            returnedModelVersion: null,
            inputTokenCount: null,
            cachedInputTokenCount: null,
            outputTokenCount: null,
            thinkingTokenCount: null,
            totalTokenCount: null,
            modalityDetails: null,
            knownLowerBoundMicroMyr: 0,
            outcomeCategory: "timeout",
          }).ok,
        ).toBe(true);
      }

      // Exact monthly boundary on a NEW document docB: monthly committed = 2,000,000; +500,001 fails, +500,000 succeeds!
      const jobB = randomUUID();
      const docB = randomUUID();
      const overMonth = guard.reserveBeforeDispatch(
        makeReserveInput({ jobId: jobB, prospectiveSourceId: docB, reservedMicroMyr: 500_001 }),
      );
      expect(overMonth.ok).toBe(false);
      if (!overMonth.ok) {
        expect(overMonth.reason).toBe("MONTHLY_BUDGET_EXCEEDED");
      }

      const exactMonth = guard.reserveBeforeDispatch(
        makeReserveInput({ jobId: jobB, prospectiveSourceId: docB, reservedMicroMyr: 500_000 }),
      );
      expect(exactMonth.ok).toBe(true);
      if (exactMonth.ok) {
        guard.markDispatched(exactMonth.record.attemptId);
        guard.settleAttempt({
          attemptId: exactMonth.record.attemptId,
          accountingState: "measured",
          returnedModelVersion: "gemini-4-hydrogen-001",
          inputTokenCount: 1000,
          cachedInputTokenCount: 0,
          outputTokenCount: 100,
          thinkingTokenCount: 0,
          totalTokenCount: 1100,
          modalityDetails: null,
          measuredMicroMyr: 500_000,
          outcomeCategory: "invalid-provider-output", // usage accounted even when validation fails!
        });
      }

      // Advance into next UTC month: monthly cap resets for 2027-01, while docA remains capped at RM2!
      currentNow = new Date("2027-01-01T00:00:05.000Z");
      expect(formatUtcAccountingMonth(currentNow)).toBe("2027-01");
      const docAAfterRollover = guard.reserveBeforeDispatch(
        makeReserveInput({ jobId: jobA, prospectiveSourceId: docA, reservedMicroMyr: 1 }),
      );
      expect(docAAfterRollover.ok).toBe(false);
      if (!docAAfterRollover.ok) {
        expect(docAAfterRollover.reason).toBe("DOCUMENT_BUDGET_EXCEEDED");
      }

      // Test 20-attempt per-document limit on fresh docC in 2027-01
      const jobC = randomUUID();
      const docC = randomUUID();
      for (let i = 0; i < 20; i += 1) {
        const res = guard.reserveBeforeDispatch(
          makeReserveInput({ jobId: jobC, prospectiveSourceId: docC, reservedMicroMyr: 10_000 }),
        );
        expect(res.ok).toBe(true);
        if (res.ok) {
          guard.markDispatched(res.record.attemptId);
          guard.settleAttempt({
            attemptId: res.record.attemptId,
            accountingState: "measured",
            returnedModelVersion: "gemini-4-hydrogen-001",
            inputTokenCount: 100,
            cachedInputTokenCount: 0,
            outputTokenCount: 50,
            thinkingTokenCount: 0,
            totalTokenCount: 150,
            modalityDetails: null,
            measuredMicroMyr: 10_000,
            outcomeCategory: "validated-observation",
          });
        }
      }
      const attempt21 = guard.reserveBeforeDispatch(
        makeReserveInput({ jobId: jobC, prospectiveSourceId: docC, reservedMicroMyr: 10_000 }),
      );
      expect(attempt21.ok).toBe(false);
      if (!attempt21.ok) {
        expect(attempt21.reason).toBe("DOCUMENT_ATTEMPT_LIMIT_EXCEEDED");
      }
    } finally {
      store.close();
    }
  }, 30_000);

  it("keeps dispatch month across UTC rollover, tracks overages, allows idempotent settlement, rejects conflicting settlement, and prevents releasing dispatched reservations", () => {
    const store = openLocalPersistence(root);
    try {
      let currentNow = new Date("2026-12-31T23:59:55.000Z");
      const guard = new VisionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 10_000_000,
        now: () => currentNow,
      });

      const jobId = randomUUID();
      const docId = randomUUID();
      // 1. Confirmed-not-dispatched before dispatch releases budget and attempt slot
      const preAbortId = randomUUID();
      const preRes = guard.reserveBeforeDispatch(
        makeReserveInput({
          attemptId: preAbortId,
          jobId,
          prospectiveSourceId: docId,
          reservedMicroMyr: 500_000,
        }),
      );
      expect(preRes.ok).toBe(true);
      const preSettle = guard.settleAttempt({
        attemptId: preAbortId,
        accountingState: "confirmed-not-dispatched",
        outcomeCategory: "cancelled-before-dispatch",
      });
      expect(preSettle.ok).toBe(true);
      if (preSettle.ok) {
        expect(preSettle.record.effectiveMicroMyr).toBe(0);
      }
      expect(guard.getDocumentSummary(docId).activeAttemptCount).toBe(0);
      expect(guard.getDocumentSummary(docId).confirmedNotDispatchedCount).toBe(1);

      // 2. Reserve in 2026-12, dispatch, roll over into 2027-01, settle with overage > reserve
      const overageId = randomUUID();
      const res = guard.reserveBeforeDispatch(
        makeReserveInput({
          attemptId: overageId,
          jobId,
          prospectiveSourceId: docId,
          reservedMicroMyr: 100_000,
        }),
      );
      expect(res.ok).toBe(true);
      guard.markDispatched(overageId);

      // Cannot release as confirmed-not-dispatched once dispatched!
      const illegalRelease = guard.settleAttempt({
        attemptId: overageId,
        accountingState: "confirmed-not-dispatched",
        outcomeCategory: "cancelled-after-dispatch",
      });
      expect(illegalRelease.ok).toBe(false);
      if (!illegalRelease.ok) {
        expect(illegalRelease.reason).toBe("CONFLICTING_SETTLEMENT");
      }

      // Roll clock into 2027-01 before settling
      currentNow = new Date("2027-01-01T00:00:10.000Z");
      const settlementPayload = {
        attemptId: overageId,
        accountingState: "measured" as const,
        returnedModelVersion: "gemini-4-hydrogen-001",
        inputTokenCount: 3000,
        cachedInputTokenCount: 0,
        outputTokenCount: 1800,
        thinkingTokenCount: 2500,
        totalTokenCount: 7300,
        modalityDetails: null,
        measuredMicroMyr: 185_000, // 85,000 overage above 100,000 reserve
        outcomeCategory: "validated-observation" as const,
      };
      const settled = guard.settleAttempt(settlementPayload);
      expect(settled.ok).toBe(true);
      if (settled.ok) {
        expect(settled.record.accountingMonth).toBe("2026-12"); // stayed in dispatch month!
        expect(settled.record.effectiveMicroMyr).toBe(185_000);
        expect(settled.record.overageMicroMyr).toBe(85_000);
      }
      expect(guard.getMonthlySummary("2026-12").committedMicroMyr).toBe(185_000);
      expect(guard.getMonthlySummary("2026-12").overageMicroMyr).toBe(85_000);
      expect(guard.getMonthlySummary("2027-01").committedMicroMyr).toBe(0);

      // Idempotent repeated identical settlement succeeds without rewriting
      const idempotent = guard.settleAttempt(settlementPayload);
      expect(idempotent.ok).toBe(true);

      // Conflicting repeated settlement fails cleanly and leaves stored record untouched
      const conflict = guard.settleAttempt({
        ...settlementPayload,
        measuredMicroMyr: 50_000,
      });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.reason).toBe("CONFLICTING_SETTLEMENT");
      }
      expect(guard.getAttempt(overageId)?.measuredMicroMyr).toBe(185_000);
    } finally {
      store.close();
    }
  });

  it("prevents competing independent SQLite connections from exceeding the same cap via BEGIN IMMEDIATE", () => {
    const conn1 = openLocalPersistence(root);
    const conn2 = openLocalPersistence(root);
    try {
      const sharedJob = randomUUID();
      const sharedDoc = randomUUID();
      const fixedNow = () => new Date("2026-12-06T12:00:00.000Z");
      // Separate coordinators simulate two independent OS processes competing on the same SQLite DB.
      const guard1 = new VisionExpenditureGuard({
        ledger: conn1.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 1_500_000,
        now: fixedNow,
      });
      const guard2 = new VisionExpenditureGuard({
        ledger: conn2.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 1_500_000,
        now: fixedNow,
      });

      const r1 = guard1.reserveBeforeDispatch(
        makeReserveInput({
          jobId: sharedJob,
          prospectiveSourceId: sharedDoc,
          reservedMicroMyr: 900_000,
        }),
      );
      expect(r1.ok).toBe(true);

      // Second independent connection sees conn1's committed reservation and refuses 700,000 (900k+700k > 1.5M)
      const r2 = guard2.reserveBeforeDispatch(
        makeReserveInput({
          jobId: sharedJob,
          prospectiveSourceId: sharedDoc,
          reservedMicroMyr: 700_000,
        }),
      );
      expect(r2.ok).toBe(false);
      if (!r2.ok) {
        expect(r2.reason).toBe("MONTHLY_BUDGET_EXCEEDED");
      }

      // Smaller 600,000 reservation from conn2 fits exact 1,500,000 cap
      const r3 = guard2.reserveBeforeDispatch(
        makeReserveInput({
          jobId: sharedJob,
          prospectiveSourceId: sharedDoc,
          reservedMicroMyr: 600_000,
        }),
      );
      expect(r3.ok).toBe(true);
      expect(conn1.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(1_500_000);
    } finally {
      conn1.close();
      conn2.close();
    }
  });

  it("handles restart recovery conservatively by owner death (not wall-clock), preserves unfinalized usage, and supports optional finalized-source association", () => {
    const deadOwnerId = createVisionOwnerProcessId(999_991);
    const aliveOwnerId = createVisionOwnerProcessId(process.pid);
    const { sources } = createServiceFixtures();
    const unfinalizedDocId = randomUUID();
    const finalizedDocId = sources.instructional.id;
    const abandonedAttemptId = randomUUID();
    const liveAttemptId = randomUUID();

    // Two prior process sessions reserve attempts independently and exit without settling
    const first = openLocalPersistence(root);
    try {
      const deadGuard = new VisionExpenditureGuard({
        ledger: first.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 5_000_000,
        ownerProcessId: deadOwnerId,
        now: () => new Date("2026-12-06T12:00:00.000Z"),
      });
      expect(
        deadGuard.reserveBeforeDispatch(
          makeReserveInput({
            attemptId: abandonedAttemptId,
            prospectiveSourceId: unfinalizedDocId,
            reservedMicroMyr: 250_000,
          }),
        ).ok,
      ).toBe(true);

      const aliveGuard = new VisionExpenditureGuard({
        ledger: first.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 5_000_000,
        ownerProcessId: aliveOwnerId,
        now: () => new Date("2026-12-06T12:00:00.000Z"),
      });
      expect(
        aliveGuard.reserveBeforeDispatch(
          makeReserveInput({
            attemptId: liveAttemptId,
            prospectiveSourceId: finalizedDocId,
            reservedMicroMyr: 300_000,
          }),
        ).ok,
      ).toBe(true);
    } finally {
      first.close();
    }

    // Reopen after restart: recover ONLY confirmed-dead owner, keep alive owner untouched!
    const reopened = openLocalPersistence(root);
    try {
      const restartedGuard = new VisionExpenditureGuard({
        ledger: reopened.usageLedger,
        availableMonthlyBudgetMicroMyr: 5_000_000,
        ownerProcessId: createVisionOwnerProcessId(process.pid),
        now: () => new Date("2026-12-06T14:00:00.000Z"),
      });

      const recovery = restartedGuard.recoverAbandonedReservations(
        (ownerId) => ownerId === deadOwnerId,
      );
      expect(recovery.recovered).toHaveLength(1);
      expect(recovery.recovered[0]!.attemptId).toBe(abandonedAttemptId);
      expect(recovery.recovered[0]!.accountingState).toBe("unknown-potentially-chargeable");
      expect(recovery.recovered[0]!.effectiveMicroMyr).toBe(250_000);
      expect(recovery.recovered[0]!.finalizedSourceId).toBeNull(); // unfinalized source preserved!

      expect(recovery.stillOwnedOrUnconfirmed).toHaveLength(1);
      expect(recovery.stillOwnedOrUnconfirmed[0]!.attemptId).toBe(liveAttemptId);
      expect(recovery.stillOwnedOrUnconfirmed[0]!.accountingState).toBe("reserved");

      // Both attempts continue counting against monthly cap conservatively
      expect(restartedGuard.getMonthlySummary("2026-12").committedMicroMyr).toBe(550_000);

      // Finalize source_documents row and associate finalized_source_id without rewriting expenditure
      reopened.repositories.sources.save(sources.instructional);
      expect(() => restartedGuard.associateFinalizedSource(finalizedDocId, randomUUID())).toThrow(
        UsageLedgerConflictError,
      );

      const linkedCount = restartedGuard.associateFinalizedSource(finalizedDocId, finalizedDocId);
      expect(linkedCount).toBe(1);
      const linkedAttempt = restartedGuard.getAttempt(liveAttemptId)!;
      expect(linkedAttempt.finalizedSourceId).toBe(finalizedDocId);
      expect(linkedAttempt.effectiveMicroMyr).toBe(300_000);
    } finally {
      reopened.close();
    }
  });

  it("refuses dispatch on database failure before reservation and latches fail-closed on uncertain reservation or settlement persistence failure", () => {
    const store = openLocalPersistence(root);
    try {
      const guard = new VisionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 5_000_000,
        now: () => new Date("2026-12-06T12:00:00.000Z"),
      });

      // 1. Reserve cleanly, then close database to simulate settlement persistence failure
      const attemptId = randomUUID();
      const reserved = guard.reserveBeforeDispatch(makeReserveInput({ attemptId }));
      expect(reserved.ok).toBe(true);
      guard.markDispatched(attemptId);
      store.close();

      const failedSettle = guard.settleAttempt({
        attemptId,
        accountingState: "measured",
        returnedModelVersion: "gemini-4-hydrogen-001",
        inputTokenCount: 1000,
        cachedInputTokenCount: 0,
        outputTokenCount: 100,
        thinkingTokenCount: 0,
        totalTokenCount: 1100,
        modalityDetails: null,
        measuredMicroMyr: 10_000,
        outcomeCategory: "validated-observation",
      });
      expect(failedSettle.ok).toBe(false);
      if (!failedSettle.ok) {
        expect(failedSettle.reason).toBe("SETTLEMENT_PERSISTENCE_FAILED");
      }
      expect(guard.isFaulted()).toBe(true);

      // Subsequent dispatch MUST be refused while faulted, EVEN through a brand-new replacement guard!
      const blockedAfterFault = guard.reserveBeforeDispatch(makeReserveInput());
      expect(blockedAfterFault.ok).toBe(false);
      if (!blockedAfterFault.ok) {
        expect(blockedAfterFault.reason).toBe("ACCOUNTING_FAULTED");
      }

      const reopenedAfterFault = openLocalPersistence(root);
      try {
        const replacementGuard = new VisionExpenditureGuard({
          ledger: reopenedAfterFault.usageLedger,
          availableMonthlyBudgetMicroMyr: 5_000_000,
        });
        expect(replacementGuard.isFaulted()).toBe(true);
        const replacementBlocked = replacementGuard.reserveBeforeDispatch(makeReserveInput());
        expect(replacementBlocked.ok).toBe(false);
        if (!replacementBlocked.ok) {
          expect(replacementBlocked.reason).toBe("ACCOUNTING_FAULTED");
        }
      } finally {
        reopenedAfterFault.close();
      }
    } finally {
      try {
        store.close();
      } catch {
        // Already closed in test
      }
    }

    // 2. Database error BEFORE reservation with clean rollback (no row inserted) refuses dispatch without corrupting ledger
    const root2 = mkdtempSync(path.join(tmpdir(), "paperforge-vision-accounting-rollback-"));
    const store2 = openLocalPersistence(root2);
    try {
      const dbPath = path.join(root2, ".data", "paperforge.sqlite");
      const rawDb = new DatabaseSync(dbPath);
      // Add temporary failing trigger to force clean ROLLBACK on INSERT
      rawDb.exec(`
        CREATE TRIGGER fail_usage_insert BEFORE INSERT ON ai_usage_attempts
        BEGIN
          SELECT RAISE(ABORT, 'simulated pre-commit write failure');
        END;
      `);
      rawDb.close();

      const guard2 = new VisionExpenditureGuard({
        ledger: store2.usageLedger,
        availableMonthlyBudgetMicroMyr: 5_000_000,
      });
      const failedAttemptId = randomUUID();
      const res = guard2.reserveBeforeDispatch(makeReserveInput({ attemptId: failedAttemptId }));
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe("ACCOUNTING_STORAGE_ERROR");
      }
      expect(store2.usageLedger.get(failedAttemptId)).toBeUndefined();
      expect(guard2.isFaulted()).toBe(false);

      // 3. Uncertain reservation outcome (ledger throws AND verification probe fails) latches ACCOUNTING_UNCERTAIN
      const rawDb2 = new DatabaseSync(dbPath);
      rawDb2.exec("DROP TRIGGER fail_usage_insert;");
      rawDb2.close();
      store2.close();

      const uncertain = guard2.reserveBeforeDispatch(makeReserveInput());
      expect(uncertain.ok).toBe(false);
      if (!uncertain.ok) {
        expect(uncertain.reason).toBe("ACCOUNTING_UNCERTAIN");
      }
      expect(guard2.isFaulted()).toBe(true);
    } finally {
      try {
        store2.close();
      } catch {
        // Already closed in test
      }
      rmSync(root2, { recursive: true, force: true });
    }
  });

  it("OBS-P044-006: binds jobId and prospectiveSourceId 1:1 across monetary refusals, 20-attempt cap, UUID casing, month rollover, and concurrent connections", () => {
    const conn1 = openLocalPersistence(root);
    const conn2 = openLocalPersistence(root);
    try {
      let currentNow = new Date("2026-12-06T10:00:00.000Z");
      const guard = new VisionExpenditureGuard({
        ledger: conn1.usageLedger,
        availableMonthlyBudgetMicroMyr: 10_000_000,
        now: () => currentNow,
      });

      const job1 = randomUUID();
      const source1 = randomUUID();

      // 1. Legitimate sequential attempts with same (job1, source1) succeed up to RM2.00 cap
      for (let i = 0; i < 2; i += 1) {
        const res = guard.reserveBeforeDispatch(
          makeReserveInput({
            jobId: i === 0 ? job1 : job1.toUpperCase(), // UUID casing equivalence
            prospectiveSourceId: i === 0 ? source1 : source1.toUpperCase(),
            reservedMicroMyr: 1_000_000,
          }),
        );
        expect(res.ok).toBe(true);
        if (res.ok) {
          guard.markDispatched(res.record.attemptId);
          expect(
            guard.settleAttempt({
              attemptId: res.record.attemptId,
              accountingState: "measured",
              returnedModelVersion: "gemini-4-hydrogen-001",
              inputTokenCount: 1000,
              cachedInputTokenCount: 0,
              outputTokenCount: 200,
              thinkingTokenCount: 0,
              totalTokenCount: 1200,
              modalityDetails: null,
              measuredMicroMyr: 1_000_000,
              outcomeCategory: "validated-observation",
            }).ok,
          ).toBe(true);
        }
      }

      // Monetary refusal on (job1, source1)
      const capHit = guard.reserveBeforeDispatch(
        makeReserveInput({ jobId: job1, prospectiveSourceId: source1, reservedMicroMyr: 1 }),
      );
      expect(capHit.ok).toBe(false);
      if (!capHit.ok) expect(capHit.reason).toBe("DOCUMENT_BUDGET_EXCEEDED");

      // Reassigning job1 to a new prospectiveSourceId after monetary refusal MUST be refused (including uppercase job1)!
      const swappedAfterBudget = guard.reserveBeforeDispatch(
        makeReserveInput({
          jobId: job1.toUpperCase(),
          prospectiveSourceId: randomUUID(),
          reservedMicroMyr: 18_550,
        }),
      );
      expect(swappedAfterBudget.ok).toBe(false);
      if (!swappedAfterBudget.ok) expect(swappedAfterBudget.reason).toBe("JOB_SOURCE_MISMATCH");

      // Reverse reassignment (different jobId attempting to bind existing source1) MUST be refused!
      const reverseSwap = guard.reserveBeforeDispatch(
        makeReserveInput({
          jobId: randomUUID(),
          prospectiveSourceId: source1.toUpperCase(),
          reservedMicroMyr: 100,
        }),
      );
      expect(reverseSwap.ok).toBe(false);
      if (!reverseSwap.ok) expect(reverseSwap.reason).toBe("JOB_SOURCE_MISMATCH");

      // Month rollover cannot reset the durable job1 -> source1 binding
      currentNow = new Date("2027-01-02T00:00:00.000Z");
      const swappedAfterRollover = guard.reserveBeforeDispatch(
        makeReserveInput({
          jobId: job1,
          prospectiveSourceId: randomUUID(),
          reservedMicroMyr: 10_000,
        }),
      );
      expect(swappedAfterRollover.ok).toBe(false);
      if (!swappedAfterRollover.ok) expect(swappedAfterRollover.reason).toBe("JOB_SOURCE_MISMATCH");

      // Independent SQLite connection cannot establish a contradictory binding for job1
      const otherProcGuard = new VisionExpenditureGuard({
        ledger: conn2.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 10_000_000,
        now: () => currentNow,
      });
      const crossConnSwap = otherProcGuard.reserveBeforeDispatch(
        makeReserveInput({
          jobId: job1,
          prospectiveSourceId: randomUUID(),
          reservedMicroMyr: 10_000,
        }),
      );
      expect(crossConnSwap.ok).toBe(false);
      if (!crossConnSwap.ok) expect(crossConnSwap.reason).toBe("JOB_SOURCE_MISMATCH");

      // 2. 20-attempt limit: holding job2 constant and swapping source after 20 attempts MUST fail!
      const job2 = randomUUID();
      const source2 = randomUUID();
      for (let i = 0; i < 20; i += 1) {
        const r = guard.reserveBeforeDispatch(
          makeReserveInput({
            jobId: job2,
            prospectiveSourceId: source2,
            reservedMicroMyr: 10_000,
          }),
        );
        expect(r.ok).toBe(true);
        if (r.ok) {
          guard.markDispatched(r.record.attemptId);
          expect(
            guard.settleAttempt({
              attemptId: r.record.attemptId,
              accountingState: "measured",
              returnedModelVersion: "gemini-4-hydrogen-001",
              inputTokenCount: 100,
              cachedInputTokenCount: 0,
              outputTokenCount: 50,
              thinkingTokenCount: 0,
              totalTokenCount: 150,
              modalityDetails: null,
              measuredMicroMyr: 10_000,
              outcomeCategory: "validated-observation",
            }).ok,
          ).toBe(true);
        }
      }
      const attempt21Swap = guard.reserveBeforeDispatch(
        makeReserveInput({
          jobId: job2,
          prospectiveSourceId: randomUUID(),
          reservedMicroMyr: 10_000,
        }),
      );
      expect(attempt21Swap.ok).toBe(false);
      if (!attempt21Swap.ok) expect(attempt21Swap.reason).toBe("JOB_SOURCE_MISMATCH");
      expect(conn1.usageLedger.listForJob(job2)).toHaveLength(20);

      // 3. Fresh reimport with new (job3, source3) succeeds cleanly!
      const freshReimport = guard.reserveBeforeDispatch(
        makeReserveInput({
          jobId: randomUUID(),
          prospectiveSourceId: randomUUID(),
          reservedMicroMyr: 50_000,
        }),
      );
      expect(freshReimport.ok).toBe(true);
    } finally {
      conn1.close();
      conn2.close();
    }
  }, 20_000);

  it("OBS-P044-007: enforces shared dispatch slot across guards, owner-qualified dispatch/settlement, single-use dispatch claim, and foreign rejection", () => {
    const connA = openLocalPersistence(root);
    const connB = openLocalPersistence(root);
    try {
      const guardA = new VisionExpenditureGuard({
        ledger: connA.usageLedger,
        availableMonthlyBudgetMicroMyr: 10_000_000,
      });
      // Second guard on same SQLite DB automatically shares the process-wide coordinator!
      const guardB = new VisionExpenditureGuard({
        ledger: connB.usageLedger,
        availableMonthlyBudgetMicroMyr: 10_000_000,
      });

      const attemptA = randomUUID();
      const resA = guardA.reserveBeforeDispatch(makeReserveInput({ attemptId: attemptA }));
      expect(resA.ok).toBe(true);

      // 1. Second guard sharing the same DB cannot reserve concurrently
      const resB = guardB.reserveBeforeDispatch(makeReserveInput());
      expect(resB.ok).toBe(false);
      if (!resB.ok) expect(resB.reason).toBe("CONCURRENT_LOCAL_REQUEST_ACTIVE");

      // 2. Foreign guard / foreign owner CANNOT claim dispatch for attemptA (even via repository directly!)
      expect(() => guardB.markDispatched(attemptA)).toThrow(UsageLedgerOwnershipError);
      expect(() =>
        connB.usageLedger.markAttemptDispatched(
          attemptA,
          guardB.getOwnerProcessId(),
          new Date().toISOString(),
        ),
      ).toThrow(UsageLedgerOwnershipError);

      // 3. Foreign guard CANNOT settle or release attemptA at zero!
      const foreignRelease = guardB.settleAttempt({
        attemptId: attemptA,
        accountingState: "confirmed-not-dispatched",
        outcomeCategory: "cancelled-before-dispatch",
      });
      expect(foreignRelease.ok).toBe(false);
      if (!foreignRelease.ok) expect(foreignRelease.reason).toBe("UNAUTHORIZED_OWNER");

      expect(() =>
        connB.usageLedger.settleAttempt({
          attemptId: attemptA,
          ownerProcessId: guardB.getOwnerProcessId(),
          accountingState: "confirmed-not-dispatched",
          outcomeCategory: "cancelled-before-dispatch",
          settledAt: new Date().toISOString(),
        }),
      ).toThrow(UsageLedgerOwnershipError);

      // Genuine owner's row is STILL untouched ('reserved', dispatchedAt null)!
      const untouched = connA.usageLedger.get(attemptA)!;
      expect(untouched.accountingState).toBe("reserved");
      expect(untouched.dispatchedAt).toBeNull();

      // 4. True owner claims dispatch ONCE with transport tracking; duplicate claim throws UsageLedgerConflictError!
      guardA.markDispatched(attemptA, { trackTransport: true });
      expect(() => guardA.markDispatched(attemptA)).toThrow(UsageLedgerConflictError);

      // 5. True owner settles SQLite row cleanly while underlying transport is STILL active -> guardB remains blocked!
      const ownerSettle = guardA.settleAttempt({
        attemptId: attemptA,
        accountingState: "unknown-potentially-chargeable",
        returnedModelVersion: null,
        inputTokenCount: null,
        cachedInputTokenCount: null,
        outputTokenCount: null,
        thinkingTokenCount: null,
        totalTokenCount: null,
        modalityDetails: null,
        knownLowerBoundMicroMyr: 0,
        outcomeCategory: "timeout",
      });
      expect(ownerSettle.ok).toBe(true);
      expect(guardB.hasActiveTransport()).toBe(true);
      const blockedWhileTransportActive = guardB.reserveBeforeDispatch(makeReserveInput());
      expect(blockedWhileTransportActive.ok).toBe(false);
      if (!blockedWhileTransportActive.ok) {
        expect(blockedWhileTransportActive.reason).toBe("CONCURRENT_LOCAL_REQUEST_ACTIVE");
      }

      // Foreign owner CANNOT release activeTransport!
      guardB.markTransportCompleted(attemptA);
      expect(guardB.hasActiveTransport()).toBe(true);

      // Genuine owner completes transport -> guardB can now reserve safely!
      guardA.markTransportCompleted(attemptA);
      expect(guardB.hasActiveTransport()).toBe(false);
      const afterTransportDone = guardB.reserveBeforeDispatch(makeReserveInput());
      expect(afterTransportDone.ok).toBe(true);
    } finally {
      connA.close();
      connB.close();
    }
  });

  it("OBS-P044-009-A: enforces durable SQLite exceptional fault halt across connections/restarts/months/jobs, preserves ordinary recovery, and supports audited multi-fault reconciliation", () => {
    const conn1 = openLocalPersistence(root);
    const conn2 = openLocalPersistence(root);
    try {
      let currentNow = new Date("2026-12-06T12:00:00.000Z");
      const guard1 = new VisionExpenditureGuard({
        ledger: conn1.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 10_000_000,
        now: () => currentNow,
      });

      // 1. Ordinary unknown-potentially-chargeable outcomes (timeout, provider-error, cancelled-after-dispatch,
      //    missing usage, confirmed-dead-owner abandoned recovery) MUST NOT trigger a durable halt!
      const deadOwnerId = createVisionOwnerProcessId(999_992);
      const deadGuard = new VisionExpenditureGuard({
        ledger: conn1.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 10_000_000,
        ownerProcessId: deadOwnerId,
        now: () => currentNow,
      });
      const deadAttempt = randomUUID();
      expect(
        deadGuard.reserveBeforeDispatch(
          makeReserveInput({ attemptId: deadAttempt, reservedMicroMyr: 50_000 }),
        ).ok,
      ).toBe(true);
      const recoveryBeforeFault = guard1.recoverAbandonedReservations((id) => id === deadOwnerId);
      expect(recoveryBeforeFault.recovered).toHaveLength(1);
      expect(recoveryBeforeFault.unresolvedExceptionalFaultCount).toBe(0);

      for (const ordinaryOutcome of [
        "provider-error",
        "timeout",
        "cancelled-after-dispatch",
        "validated-observation",
      ] as const) {
        const ordinaryId = randomUUID();
        const r = guard1.reserveBeforeDispatch(
          makeReserveInput({ attemptId: ordinaryId, reservedMicroMyr: 50_000 }),
        );
        expect(r.ok).toBe(true);
        guard1.markDispatched(ordinaryId);
        expect(
          guard1.settleAttempt({
            attemptId: ordinaryId,
            accountingState: "unknown-potentially-chargeable",
            returnedModelVersion: null,
            inputTokenCount: null,
            cachedInputTokenCount: null,
            outputTokenCount: null,
            thinkingTokenCount: null,
            totalTokenCount: null,
            modalityDetails: null,
            knownLowerBoundMicroMyr: 0,
            outcomeCategory: ordinaryOutcome,
          }).ok,
        ).toBe(true);
      }
      expect(guard1.isFaulted()).toBe(false);
      expect(conn1.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);

      // 2. Record TWO exceptional unrepresentable-usage faults (fault1 via normal flow, fault2 via simulated concurrent prior failure)
      const fault1Id = randomUUID();
      const fault1Res = guard1.reserveBeforeDispatch(
        makeReserveInput({ attemptId: fault1Id, reservedMicroMyr: 200_265 }),
      );
      expect(fault1Res.ok).toBe(true);
      guard1.markDispatched(fault1Id);

      // Reserve fault2 from an independent connection before fault1 settles (simulating 2 unresolved faults in history)
      const fault2Id = randomUUID();
      const conn2PreFaultGuard = new VisionExpenditureGuard({
        ledger: conn2.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 10_000_000,
        now: () => currentNow,
      });
      expect(
        conn2PreFaultGuard.reserveBeforeDispatch(
          makeReserveInput({ attemptId: fault2Id, reservedMicroMyr: 150_000 }),
        ).ok,
      ).toBe(true);
      conn2PreFaultGuard.markDispatched(fault2Id);

      expect(
        guard1.settleAttempt({
          attemptId: fault1Id,
          accountingState: "unknown-potentially-chargeable",
          returnedModelVersion: null,
          inputTokenCount: 1000,
          cachedInputTokenCount: null,
          outputTokenCount: null,
          thinkingTokenCount: 0,
          totalTokenCount: null,
          modalityDetails: null,
          knownLowerBoundMicroMyr: 0,
          outcomeCategory: "unrepresentable-usage",
        }).ok,
      ).toBe(true);
      expect(
        conn2PreFaultGuard.settleAttempt({
          attemptId: fault2Id,
          accountingState: "unknown-potentially-chargeable",
          returnedModelVersion: null,
          inputTokenCount: 1000,
          cachedInputTokenCount: null,
          outputTokenCount: null,
          thinkingTokenCount: 0,
          totalTokenCount: null,
          modalityDetails: null,
          knownLowerBoundMicroMyr: 0,
          outcomeCategory: "unrepresentable-usage",
        }).ok,
      ).toBe(true);

      // 3. Independent fresh connection + fresh coordinator + next UTC month + unrelated job/source
      //    WITHOUT calling recoverAbandonedReservations() MUST STILL BE HALTED at BOTH guard and SQLite levels!
      currentNow = new Date("2027-02-01T00:05:00.000Z");
      const freshGuard = new VisionExpenditureGuard({
        ledger: conn2.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 10_000_000,
        now: () => currentNow,
      });
      expect(freshGuard.isFaulted()).toBe(true);
      expect(freshGuard.hasActiveTransport()).toBe(false);
      expect(freshGuard.listUnresolvedExceptionalFaults().map((r) => r.attemptId)).toEqual([
        fault1Id,
        fault2Id,
      ]);

      const blockedReserve = freshGuard.reserveBeforeDispatch(makeReserveInput());
      expect(blockedReserve.ok).toBe(false);
      if (!blockedReserve.ok) expect(blockedReserve.reason).toBe("ACCOUNTING_FAULTED");

      // Direct SQLite reserveAttempt() (bypassing guard) ALSO fails atomically inside BEGIN IMMEDIATE!
      const directSqlAttempt = randomUUID();
      const directSqlRes = conn2.usageLedger.reserveAttempt({
        attemptId: directSqlAttempt,
        jobId: randomUUID(),
        prospectiveSourceId: randomUUID(),
        regionId: "p1-r1",
        visualAssetId: randomUUID(),
        ownerProcessId: freshGuard.getOwnerProcessId(),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "exp07-prompt-v2",
        responseSchemaVersion: "exp07-response-v2",
        accountingMonth: "2027-02",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 5.0,
        reservedMicroMyr: 50_000,
        createdAt: currentNow.toISOString(),
        limits: {
          effectiveMonthlyCapMicroMyr: 10_000_000,
          perDocumentCapMicroMyr: 2_000_000,
          maxAttemptsPerDocument: 20,
        },
      });
      expect(directSqlRes.ok).toBe(false);
      if (!directSqlRes.ok) expect(directSqlRes.reason).toBe("DURABLE_ACCOUNTING_FAULT");
      expect(conn2.usageLedger.get(directSqlAttempt)).toBeUndefined();

      // Ordinary abandoned-reservation recovery MUST NOT clear exceptional faults!
      const recCheck = freshGuard.recoverAbandonedReservations();
      expect(recCheck.unresolvedExceptionalFaultCount).toBe(2);
      expect(freshGuard.isFaulted()).toBe(true);

      // 4. Operator reconciliation validation: reject unauthorized, unconfirmed zero-cost, and non-fault attempts!
      expect(() =>
        freshGuard.reconcileExceptionalFault({
          attemptId: fault1Id,
          authorizedByOperator: false as unknown as true,
          operatorId: "local-admin",
          billingEvidenceRef: "GCP-INV-2026-12-001",
          reconciliationNote: "Unauthorized check",
          verifiedMicroMyr: 350_000,
        }),
      ).toThrow(UsageLedgerOwnershipError);

      expect(() =>
        freshGuard.reconcileExceptionalFault({
          attemptId: fault1Id,
          authorizedByOperator: true,
          operatorId: "local-admin",
          billingEvidenceRef: "GCP-INV-2026-12-001",
          reconciliationNote: "Attempt unconfirmed zero",
          verifiedMicroMyr: 0,
        }),
      ).toThrow(UsageLedgerConflictError);

      expect(() =>
        freshGuard.reconcileExceptionalFault({
          attemptId: deadAttempt,
          authorizedByOperator: true,
          operatorId: "local-admin",
          billingEvidenceRef: "GCP-INV-2026-12-001",
          reconciliationNote: "Not an exceptional fault",
          verifiedMicroMyr: 50_000,
        }),
      ).toThrow(UsageLedgerConflictError);

      // 5. Reconcile fault1 with verified billing charge (350,000 micro-MYR, +149,735 adjustment):
      //    original row preserved verbatim, summary reflects verified charge, halt REMAINS ACTIVE due to fault2!
      const recon1 = freshGuard.reconcileExceptionalFault({
        attemptId: fault1Id,
        authorizedByOperator: true,
        operatorId: "local-admin",
        billingEvidenceRef: "GCP-BILLING-ROW-8821",
        reconciliationNote: "Verified actual token billing from Google Cloud Billing export.",
        verifiedMicroMyr: 350_000,
      });
      expect(recon1.remainingUnresolvedFaultCount).toBe(1);
      expect(recon1.reconciliation.adjustmentMicroMyr).toBe(350_000 - 200_265);

      // Idempotent exact repeated reconciliation succeeds; conflicting reconciliation throws!
      const recon1Again = freshGuard.reconcileExceptionalFault({
        attemptId: fault1Id,
        authorizedByOperator: true,
        operatorId: "local-admin",
        billingEvidenceRef: "GCP-BILLING-ROW-8821",
        reconciliationNote: "Verified actual token billing from Google Cloud Billing export.",
        verifiedMicroMyr: 350_000,
      });
      expect(recon1Again.reconciliation).toEqual(recon1.reconciliation);
      expect(() =>
        freshGuard.reconcileExceptionalFault({
          attemptId: fault1Id,
          authorizedByOperator: true,
          operatorId: "local-admin",
          billingEvidenceRef: "GCP-BILLING-ROW-8821",
          reconciliationNote: "Tampered lower amount",
          verifiedMicroMyr: 10_000,
        }),
      ).toThrow(UsageLedgerConflictError);

      // Original ai_usage_attempts row MUST stay immutable!
      const fault1AfterRecon = conn2.usageLedger.get(fault1Id)!;
      expect(fault1AfterRecon.reservedMicroMyr).toBe(200_265);
      expect(fault1AfterRecon.effectiveMicroMyr).toBe(200_265);
      expect(fault1AfterRecon.outcomeCategory).toBe("unrepresentable-usage");
      expect(fault1AfterRecon.pricingVersion).toBe(GEMINI_4_HYDROGEN_PRICING_VERSION);
      expect(fault1AfterRecon.usdToMyrRate).toBe(5.0);
      expect(fault1AfterRecon.reconciliation?.verifiedMicroMyr).toBe(350_000);

      // Halt MUST STILL BE ACTIVE because fault2 is unresolved!
      expect(freshGuard.isFaulted()).toBe(true);
      expect(freshGuard.reserveBeforeDispatch(makeReserveInput()).ok).toBe(false);

      // 6. Reconcile fault2 (explicit confirmed zero-charge evidence): halt clears & historical totals stay accurate!
      const recon2 = freshGuard.reconcileExceptionalFault({
        attemptId: fault2Id,
        authorizedByOperator: true,
        operatorId: "local-admin",
        billingEvidenceRef: "GCP-BILLING-ROW-8822",
        reconciliationNote:
          "Provider confirmed request errored before billing with zero tokens charged.",
        verifiedMicroMyr: 0,
        confirmedZeroChargeEvidence: true,
      });
      expect(recon2.remainingUnresolvedFaultCount).toBe(0);
      expect(recon2.reconciliation.adjustmentMicroMyr).toBe(-150_000);
      expect(freshGuard.isFaulted()).toBe(false);

      // Monthly Dec 2026 summary reflects 5 ordinary attempts (5*50k=250k) + fault1 reconciled (350k) + fault2 reconciled (0) = 600,000!
      expect(freshGuard.getMonthlySummary("2026-12").committedMicroMyr).toBe(600_000);

      // New reservation now succeeds cleanly!
      const resumed = freshGuard.reserveBeforeDispatch(
        makeReserveInput({ reservedMicroMyr: 50_000 }),
      );
      expect(resumed.ok).toBe(true);
    } finally {
      conn1.close();
      conn2.close();
    }
  });

  it("OBS-P044-009-A (R3): revalidates durable faults, reconciled document/monthly limits, exact boundaries, caller limit caps, foreign/duplicate claims, and uncertain transaction fail-closed semantics at dispatch claim", () => {
    const connA = openLocalPersistence(root);
    const connB = openLocalPersistence(root);
    let currentNow = new Date("2026-12-06T12:00:00.000Z");

    try {
      // 1. Pending reservation on Conn A + newly recorded exceptional fault on Conn B:
      //    markDispatched throws UsageLedgerDispatchRefusedError WITHOUT rolling back the
      //    confirmed-not-dispatched release, leaving dispatchedAt=null and no stale local slot.
      const guardA = new VisionExpenditureGuard({
        ledger: connA.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 10_000_000,
        now: () => currentNow,
      });
      const guardB = new VisionExpenditureGuard({
        ledger: connB.usageLedger,
        coordinator: new VisionExecutionCoordinator(),
        availableMonthlyBudgetMicroMyr: 10_000_000,
        now: () => currentNow,
      });

      const pendingA1 = randomUUID();
      expect(
        guardA.reserveBeforeDispatch(
          makeReserveInput({ attemptId: pendingA1, reservedMicroMyr: 200_000 }),
        ).ok,
      ).toBe(true);
      expect(connA.usageLedger.get(pendingA1)?.dispatchedAt).toBeNull();

      // Connection B commits an exceptional unrepresentable-usage fault while pendingA1 is undispatched
      const faultB1 = randomUUID();
      expect(
        guardB.reserveBeforeDispatch(
          makeReserveInput({ attemptId: faultB1, reservedMicroMyr: 180_000 }),
        ).ok,
      ).toBe(true);
      guardB.markDispatched(faultB1);
      expect(
        guardB.settleAttempt({
          attemptId: faultB1,
          accountingState: "unknown-potentially-chargeable",
          returnedModelVersion: null,
          inputTokenCount: 1000,
          cachedInputTokenCount: null,
          outputTokenCount: null,
          thinkingTokenCount: 0,
          totalTokenCount: null,
          modalityDetails: null,
          knownLowerBoundMicroMyr: 0,
          outcomeCategory: "unrepresentable-usage",
        }).ok,
      ).toBe(true);

      // Direct repository caller cannot bypass durable fault or inflate approved limits!
      expect(() =>
        connA.usageLedger.claimAttemptDispatch({
          attemptId: pendingA1,
          ownerProcessId: guardA.getOwnerProcessId(),
          dispatchedAt: currentNow.toISOString(),
          limits: {
            effectiveMonthlyCapMicroMyr:
              VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr + 1,
            perDocumentCapMicroMyr: VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr,
            maxAttemptsPerDocument: VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument,
          },
        }),
      ).toThrow();
      expect(() =>
        connA.usageLedger.markAttemptDispatched(
          pendingA1,
          guardA.getOwnerProcessId(),
          currentNow.toISOString(),
        ),
      ).toThrow(UsageLedgerDispatchRefusedError);

      // Guard's throwing markDispatched() commits confirmed-not-dispatched release BEFORE throwing!
      expect(() => guardA.markDispatched(pendingA1, { trackTransport: true })).toThrow(
        UsageLedgerDispatchRefusedError,
      );
      const releasedA1 = connA.usageLedger.get(pendingA1)!;
      expect(releasedA1.accountingState).toBe("confirmed-not-dispatched");
      expect(releasedA1.dispatchedAt).toBeNull();
      expect(releasedA1.effectiveMicroMyr).toBe(0);
      expect(releasedA1.outcomeCategory).toBe("refused-before-dispatch");
      expect(releasedA1.settledAt).not.toBeNull();
      expect(guardA.hasActiveLocalDispatch()).toBe(false);
      expect(guardA.hasActiveTransport()).toBe(false);
      expect(connA.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(180_000);

      // Reconcile faultB1 to 0 so subsequent budget-revalidation scenarios start fault-free
      guardB.reconcileExceptionalFault({
        attemptId: faultB1,
        authorizedByOperator: true,
        operatorId: "ops-admin",
        billingEvidenceRef: "GCP-INV-001",
        reconciliationNote: "Confirmed zero charge before proceeding to budget tests.",
        verifiedMicroMyr: 0,
        confirmedZeroChargeEvidence: true,
      });

      // 2. Cumulative document budget exceeded across UTC month boundary via reconciliation!
      const sharedJobId = randomUUID();
      const sharedDocId = randomUUID();
      const decPriorId = randomUUID();
      expect(
        guardB.reserveBeforeDispatch(
          makeReserveInput({
            attemptId: decPriorId,
            jobId: sharedJobId,
            prospectiveSourceId: sharedDocId,
            reservedMicroMyr: 200_000,
          }),
        ).ok,
      ).toBe(true);
      guardB.markDispatched(decPriorId);

      // Advance clock into next UTC month (2027-01); Conn A reserves pendingA2 on the same document!
      currentNow = new Date("2027-01-02T08:00:00.000Z");
      const pendingA2 = randomUUID();
      expect(
        guardA.reserveBeforeDispatch(
          makeReserveInput({
            attemptId: pendingA2,
            jobId: sharedJobId,
            prospectiveSourceId: sharedDocId,
            reservedMicroMyr: 200_000,
          }),
        ).ok,
      ).toBe(true);

      // Connection B settles decPriorId as unrepresentable-usage and reconciles it to RM1.90 (1,900,000),
      // so cumulative document committed = 1,900,000 + 200,000 = 2,100,000 > RM2.00!
      guardB.settleAttempt({
        attemptId: decPriorId,
        accountingState: "unknown-potentially-chargeable",
        returnedModelVersion: null,
        inputTokenCount: 1000,
        cachedInputTokenCount: null,
        outputTokenCount: null,
        thinkingTokenCount: 0,
        totalTokenCount: null,
        modalityDetails: null,
        knownLowerBoundMicroMyr: 0,
        outcomeCategory: "unrepresentable-usage",
      });
      guardB.reconcileExceptionalFault({
        attemptId: decPriorId,
        authorizedByOperator: true,
        operatorId: "ops-admin",
        billingEvidenceRef: "GCP-INV-002",
        reconciliationNote: "Verified charge of RM1.90 for December attempt.",
        verifiedMicroMyr: 1_900_000,
      });

      // Foreign owner claim still rejected without disturbing pendingA2!
      const foreignClaim = guardB.claimDispatch(pendingA2);
      expect(foreignClaim.ok).toBe(false);
      if (!foreignClaim.ok) expect(foreignClaim.reason).toBe("UNAUTHORIZED_OWNER");
      expect(connA.usageLedger.get(pendingA2)?.accountingState).toBe("reserved");

      // True owner claim revalidates cumulative document budget across month boundary and refuses!
      const docRefusedClaim = guardA.claimDispatch(pendingA2, { trackTransport: true });
      expect(docRefusedClaim.ok).toBe(false);
      if (!docRefusedClaim.ok) {
        expect(docRefusedClaim.reason).toBe("DOCUMENT_BUDGET_EXCEEDED");
        expect(docRefusedClaim.record?.accountingState).toBe("confirmed-not-dispatched");
        expect(docRefusedClaim.record?.dispatchedAt).toBeNull();
        expect(docRefusedClaim.record?.effectiveMicroMyr).toBe(0);
      }
      expect(guardA.hasActiveLocalDispatch()).toBe(false);
      expect(guardA.hasActiveTransport()).toBe(false);
      expect(connA.usageLedger.getDocumentSummary(sharedDocId).committedMicroMyr).toBe(1_900_000);

      // 3. Exact document cap boundary (1,900,000 + 100,000 === 2,000,000) MUST NOT double-count!
      const exactDocBoundaryId = randomUUID();
      expect(
        guardA.reserveBeforeDispatch(
          makeReserveInput({
            attemptId: exactDocBoundaryId,
            jobId: sharedJobId,
            prospectiveSourceId: sharedDocId,
            reservedMicroMyr: 100_000,
          }),
        ).ok,
      ).toBe(true);
      const exactDocClaim = guardA.claimDispatch(exactDocBoundaryId, { trackTransport: true });
      expect(exactDocClaim.ok).toBe(true);
      if (exactDocClaim.ok) {
        expect(exactDocClaim.record.dispatchedAt).not.toBeNull();
      }
      // Duplicate dispatch claim still rejected!
      const dupClaim = guardA.claimDispatch(exactDocBoundaryId);
      expect(dupClaim.ok).toBe(false);
      if (!dupClaim.ok) expect(dupClaim.reason).toBe("CONFLICTING_DISPATCH");
      guardA.markTransportCompleted(exactDocBoundaryId);
      guardA.settleAttempt({
        attemptId: exactDocBoundaryId,
        accountingState: "measured",
        returnedModelVersion: "gemini-4-hydrogen-2026-11",
        inputTokenCount: 100,
        cachedInputTokenCount: 0,
        outputTokenCount: 20,
        thinkingTokenCount: 0,
        totalTokenCount: 120,
        modalityDetails: null,
        measuredMicroMyr: 100_000,
        outcomeCategory: "validated-observation",
      });

      // 4. Exact 20th attempt boundary + exact monthly cap boundary MUST NOT double-count!
      const boundaryRoot = mkdtempSync(path.join(tmpdir(), "paperforge-r3-exact-boundary-"));
      const boundaryStore = openLocalPersistence(boundaryRoot);
      try {
        const boundaryGuard = new VisionExpenditureGuard({
          ledger: boundaryStore.usageLedger,
          coordinator: new VisionExecutionCoordinator(),
          availableMonthlyBudgetMicroMyr: 2_000_000, // Exact RM2.00 monthly cap
          perDocumentCapMicroMyr: 2_000_000, // Exact RM2.00 document cap
          maxAttemptsPerDocument: 20,
          now: () => new Date("2027-03-05T12:00:00.000Z"),
        });
        const bJob = randomUUID();
        const bDoc = randomUUID();
        for (let i = 0; i < 20; i += 1) {
          const aid = randomUUID();
          const r = boundaryGuard.reserveBeforeDispatch(
            makeReserveInput({
              attemptId: aid,
              jobId: bJob,
              prospectiveSourceId: bDoc,
              reservedMicroMyr: 100_000, // 20 * 100,000 === 2,000,000 exact!
            }),
          );
          expect(r.ok).toBe(true);
          const c = boundaryGuard.claimDispatch(aid);
          expect(c.ok).toBe(true);
          boundaryGuard.settleAttempt({
            attemptId: aid,
            accountingState: "measured",
            returnedModelVersion: "gemini-4-hydrogen-2026-11",
            inputTokenCount: 100,
            cachedInputTokenCount: 0,
            outputTokenCount: 20,
            thinkingTokenCount: 0,
            totalTokenCount: 120,
            modalityDetails: null,
            measuredMicroMyr: 100_000,
            outcomeCategory: "validated-observation",
          });
        }
        expect(boundaryStore.usageLedger.getDocumentSummary(bDoc).activeAttemptCount).toBe(20);
        expect(boundaryStore.usageLedger.getMonthlySummary("2027-03").committedMicroMyr).toBe(
          2_000_000,
        );
      } finally {
        boundaryStore.close();
        rmSync(boundaryRoot, { recursive: true, force: true });
      }

      // 5. Monthly cap exceeded via reconciliation on an UNRELATED document in the same UTC month!
      const monthlyRoot = mkdtempSync(path.join(tmpdir(), "paperforge-r3-monthly-reval-"));
      const mConnA = openLocalPersistence(monthlyRoot);
      const mConnB = openLocalPersistence(monthlyRoot);
      try {
        const mNow = new Date("2027-04-10T12:00:00.000Z");
        const mGuardA = new VisionExpenditureGuard({
          ledger: mConnA.usageLedger,
          coordinator: new VisionExecutionCoordinator(),
          availableMonthlyBudgetMicroMyr: 2_500_000, // RM2.50 monthly cap
          now: () => mNow,
        });
        const mGuardB = new VisionExpenditureGuard({
          ledger: mConnB.usageLedger,
          coordinator: new VisionExecutionCoordinator(),
          availableMonthlyBudgetMicroMyr: 2_500_000,
          now: () => mNow,
        });
        const doc1Attempt = randomUUID();
        expect(
          mGuardB.reserveBeforeDispatch(
            makeReserveInput({ attemptId: doc1Attempt, reservedMicroMyr: 200_000 }),
          ).ok,
        ).toBe(true);
        mGuardB.markDispatched(doc1Attempt);

        // Doc 2 reserves 200,000 while monthly committed is 200,000 -> total 400,000 <= 2,500,000
        const doc2Attempt = randomUUID();
        expect(
          mGuardA.reserveBeforeDispatch(
            makeReserveInput({ attemptId: doc2Attempt, reservedMicroMyr: 200_000 }),
          ).ok,
        ).toBe(true);

        // Connection B reconciles Doc 1 to RM2.40 -> monthly committed becomes 2,400,000 + 200,000 = 2,600,000 > 2,500,000!
        mGuardB.settleAttempt({
          attemptId: doc1Attempt,
          accountingState: "unknown-potentially-chargeable",
          returnedModelVersion: null,
          inputTokenCount: 1000,
          cachedInputTokenCount: null,
          outputTokenCount: null,
          thinkingTokenCount: 0,
          totalTokenCount: null,
          modalityDetails: null,
          knownLowerBoundMicroMyr: 0,
          outcomeCategory: "unrepresentable-usage",
        });
        mGuardB.reconcileExceptionalFault({
          attemptId: doc1Attempt,
          authorizedByOperator: true,
          operatorId: "ops-admin",
          billingEvidenceRef: "GCP-INV-003",
          reconciliationNote: "Verified RM2.40 charge on Doc 1.",
          verifiedMicroMyr: 2_400_000,
        });

        const monthRefused = mGuardA.claimDispatch(doc2Attempt, { trackTransport: true });
        expect(monthRefused.ok).toBe(false);
        if (!monthRefused.ok) {
          expect(monthRefused.reason).toBe("MONTHLY_BUDGET_EXCEEDED");
          expect(monthRefused.record?.accountingState).toBe("confirmed-not-dispatched");
          expect(monthRefused.record?.dispatchedAt).toBeNull();
          expect(monthRefused.record?.effectiveMicroMyr).toBe(0);
          expect(monthRefused.record?.outcomeCategory).toBe("refused-before-dispatch");
        }
        expect(mGuardA.hasActiveLocalDispatch()).toBe(false);
        expect(mConnA.usageLedger.getMonthlySummary("2027-04").committedMicroMyr).toBe(2_400_000);
      } finally {
        mConnA.close();
        mConnB.close();
        rmSync(monthlyRoot, { recursive: true, force: true });
      }

      // 6. Uncertain transaction failure during dispatch claim fails closed and preserves conservative reserve!
      const uncertainRoot = mkdtempSync(path.join(tmpdir(), "paperforge-r3-uncertain-"));
      const uStore = openLocalPersistence(uncertainRoot);
      try {
        const uGuard = new VisionExpenditureGuard({
          ledger: uStore.usageLedger,
          coordinator: new VisionExecutionCoordinator(),
          availableMonthlyBudgetMicroMyr: 10_000_000,
          now: () => new Date("2027-05-01T12:00:00.000Z"),
        });
        const uncertainAttempt = randomUUID();
        expect(
          uGuard.reserveBeforeDispatch(
            makeReserveInput({ attemptId: uncertainAttempt, reservedMicroMyr: 200_000 }),
          ).ok,
        ).toBe(true);

        // Close SQLite connection before claimDispatch to induce an uncertain storage error
        uStore.close();
        const uncertainOut = uGuard.claimDispatch(uncertainAttempt, { trackTransport: true });
        expect(uncertainOut.ok).toBe(false);
        if (!uncertainOut.ok) {
          expect(uncertainOut.reason).toBe("ACCOUNTING_UNCERTAIN");
          expect(uncertainOut.record).toBeNull();
        }
        expect(uGuard.isFaulted()).toBe(true);
        expect(uGuard.hasActiveTransport()).toBe(false);

        // Reopen SQLite and confirm the attempt was NEVER zeroed as confirmed-not-dispatched!
        const reopened = openLocalPersistence(uncertainRoot);
        try {
          const row = reopened.usageLedger.get(uncertainAttempt)!;
          expect(row.accountingState).toBe("reserved");
          expect(row.dispatchedAt).toBeNull();
          expect(row.effectiveMicroMyr).toBe(200_000);
        } finally {
          reopened.close();
        }
      } finally {
        try {
          uStore.close();
        } catch {
          // Already closed
        }
        rmSync(uncertainRoot, { recursive: true, force: true });
      }
    } finally {
      connA.close();
      connB.close();
    }
  }, 20_000);

  it("OBS-P044-009-A (R4): binds dispatch authorization to immutable reservation admission limits across repository/connection replacement, limit substitution, omitted limits, and stricter current limits", () => {
    const ownerA = createVisionOwnerProcessId();
    const ownerB = createVisionOwnerProcessId();

    const createMonthlyOverrunFixture = (
      monthlyCapAtReservation = 2_500_000,
      reconciledAmount = 2_400_000,
    ) => {
      const fixtureRoot = mkdtempSync(path.join(tmpdir(), "paperforge-r4-limit-binding-"));
      const store = openLocalPersistence(fixtureRoot);
      const priorId = randomUUID();
      const pendingId = randomUUID();

      const priorRes = store.usageLedger.reserveAttempt({
        attemptId: priorId,
        jobId: randomUUID(),
        prospectiveSourceId: randomUUID(),
        regionId: "p1-r0-prior",
        visualAssetId: randomUUID(),
        ownerProcessId: ownerB,
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "exp07-prompt-v2",
        responseSchemaVersion: "exp07-response-v2",
        accountingMonth: "2026-12",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 5.0,
        reservedMicroMyr: 200_000,
        createdAt: "2026-12-06T12:00:00.000Z",
        limits: {
          effectiveMonthlyCapMicroMyr: monthlyCapAtReservation,
          perDocumentCapMicroMyr: VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr,
          maxAttemptsPerDocument: VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument,
        },
      });
      expect(priorRes.ok).toBe(true);
      store.usageLedger.markAttemptDispatched(priorId, ownerB, "2026-12-06T12:00:00.100Z");

      const pendingRes = store.usageLedger.reserveAttempt({
        attemptId: pendingId,
        jobId: randomUUID(),
        prospectiveSourceId: randomUUID(),
        regionId: "p2-r1-pending",
        visualAssetId: randomUUID(),
        ownerProcessId: ownerA,
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "exp07-prompt-v2",
        responseSchemaVersion: "exp07-response-v2",
        accountingMonth: "2026-12",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 5.0,
        reservedMicroMyr: 200_000,
        createdAt: "2026-12-06T12:00:01.000Z",
        limits: {
          effectiveMonthlyCapMicroMyr: monthlyCapAtReservation,
          perDocumentCapMicroMyr: VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr,
          maxAttemptsPerDocument: VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument,
        },
      });
      expect(pendingRes.ok).toBe(true);
      if (pendingRes.ok) {
        expect(pendingRes.record.authorizedLimits).toEqual({
          effectiveMonthlyCapMicroMyr: monthlyCapAtReservation,
          perDocumentCapMicroMyr: VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr,
          maxAttemptsPerDocument: VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument,
        });
      }

      store.usageLedger.settleAttempt({
        attemptId: priorId,
        ownerProcessId: ownerB,
        accountingState: "unknown-potentially-chargeable",
        returnedModelVersion: null,
        inputTokenCount: 1000,
        cachedInputTokenCount: null,
        outputTokenCount: null,
        thinkingTokenCount: 0,
        totalTokenCount: null,
        modalityDetails: null,
        knownLowerBoundMicroMyr: 0,
        outcomeCategory: "unrepresentable-usage",
        settledAt: "2026-12-06T12:00:02.000Z",
      });
      store.usageLedger.reconcileExceptionalFault({
        attemptId: priorId,
        authorizedByOperator: true,
        operatorId: "ops-admin",
        billingEvidenceRef: "GCP-INV-R4-001",
        reconciliationNote: "Verified monthly charge.",
        verifiedMicroMyr: reconciledAmount,
        reconciledAt: "2026-12-06T12:00:03.000Z",
      });

      return { fixtureRoot, store, pendingId };
    };

    // 1–3 & 6: Original RM2.50 cap refusal, RM3.00 substitution refusal, omitted-limits refusal,
    //          AND survival across DB reopen + fresh repository instance replacement!
    {
      const { fixtureRoot, store, pendingId } = createMonthlyOverrunFixture(2_500_000, 2_400_000);
      try {
        // (1) Claim with original RM2.50 cap -> refused (2.60 > 2.50)
        const sameCap = store.usageLedger.claimAttemptDispatch({
          attemptId: pendingId,
          ownerProcessId: ownerA,
          dispatchedAt: "2026-12-06T12:00:04.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 2_500_000,
            perDocumentCapMicroMyr: VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr,
            maxAttemptsPerDocument: VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument,
          },
        });
        expect(sameCap.ok).toBe(false);
        if (!sameCap.ok) expect(sameCap.reason).toBe("MONTHLY_BUDGET_EXCEEDED");
        expect(store.usageLedger.get(pendingId)?.dispatchedAt).toBeNull();

        // (2) Claim with substituted RM3.00 cap -> STILL refused by stored RM2.50 cap!
        const raisedMonthly = store.usageLedger.claimAttemptDispatch({
          attemptId: pendingId,
          ownerProcessId: ownerA,
          dispatchedAt: "2026-12-06T12:00:04.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 3_000_000,
            perDocumentCapMicroMyr: VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr,
            maxAttemptsPerDocument: VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument,
          },
        });
        expect(raisedMonthly.ok).toBe(false);
        if (!raisedMonthly.ok) expect(raisedMonthly.reason).toBe("MONTHLY_BUDGET_EXCEEDED");
        expect(store.usageLedger.get(pendingId)?.dispatchedAt).toBeNull();

        // (3) Omitting limits on claimAttemptDispatch() and markAttemptDispatched() -> STILL refused!
        const omittedClaim = store.usageLedger.claimAttemptDispatch({
          attemptId: pendingId,
          ownerProcessId: ownerA,
          dispatchedAt: "2026-12-06T12:00:04.000Z",
        });
        expect(omittedClaim.ok).toBe(false);
        if (!omittedClaim.ok) expect(omittedClaim.reason).toBe("MONTHLY_BUDGET_EXCEEDED");

        expect(() =>
          store.usageLedger.markAttemptDispatched(pendingId, ownerA, "2026-12-06T12:00:04.000Z"),
        ).toThrow(UsageLedgerDispatchRefusedError);
        expect(store.usageLedger.get(pendingId)?.dispatchedAt).toBeNull();

        // (6) Close connection, reopen SQLite AND construct a brand-new repository on an independent DatabaseSync:
        //     stored authorizedLimits survive and STILL refuse RM3.00 / RM30.00 substitution and omitted limits!
        store.close();
        const reopened = openLocalPersistence(fixtureRoot);
        const rawDb = new DatabaseSync(path.join(fixtureRoot, ".data", "paperforge.sqlite"));
        try {
          const freshRepo = createVisionUsageLedgerRepository(rawDb);
          expect(reopened.usageLedger.get(pendingId)?.authorizedLimits).toEqual({
            effectiveMonthlyCapMicroMyr: 2_500_000,
            perDocumentCapMicroMyr: VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr,
            maxAttemptsPerDocument: VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument,
          });
          const afterReopenSubstituted = freshRepo.claimAttemptDispatch({
            attemptId: pendingId,
            ownerProcessId: ownerA,
            dispatchedAt: "2026-12-06T12:05:00.000Z",
            limits: {
              effectiveMonthlyCapMicroMyr: 30_000_000,
              perDocumentCapMicroMyr: 2_000_000,
              maxAttemptsPerDocument: 20,
            },
          });
          expect(afterReopenSubstituted.ok).toBe(false);
          if (!afterReopenSubstituted.ok) {
            expect(afterReopenSubstituted.reason).toBe("MONTHLY_BUDGET_EXCEEDED");
          }
          expect(() =>
            reopened.usageLedger.markAttemptDispatched(
              pendingId,
              ownerA,
              "2026-12-06T12:05:00.000Z",
            ),
          ).toThrow(UsageLedgerDispatchRefusedError);
          expect(freshRepo.get(pendingId)?.dispatchedAt).toBeNull();
        } finally {
          rawDb.close();
          reopened.close();
        }
      } finally {
        try {
          store.close();
        } catch {
          // Closed prior to reopen check
        }
        rmSync(fixtureRoot, { recursive: true, force: true });
      }
    }

    // 4 & 5: Raising per-document cap OR raising maxAttemptsPerDocument cannot bypass stored authorization!
    {
      const docFixtureRoot = mkdtempSync(path.join(tmpdir(), "paperforge-r4-doc-attempt-caps-"));
      const store = openLocalPersistence(docFixtureRoot);
      try {
        const jobId = randomUUID();
        const docId = randomUUID();
        const priorDocAttempt = randomUUID();
        const pendingDocCapAttempt = randomUUID();

        // Reserve prior attempt + pending attempt under strict RM0.50 (500,000) per-document cap
        expect(
          store.usageLedger.reserveAttempt({
            attemptId: priorDocAttempt,
            jobId,
            prospectiveSourceId: docId,
            regionId: "p1-r0",
            visualAssetId: randomUUID(),
            ownerProcessId: ownerB,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exp07-prompt-v2",
            responseSchemaVersion: "exp07-response-v2",
            accountingMonth: "2026-12",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 5.0,
            reservedMicroMyr: 200_000,
            createdAt: "2026-12-06T12:00:00.000Z",
            limits: {
              effectiveMonthlyCapMicroMyr: 10_000_000,
              perDocumentCapMicroMyr: 500_000,
              maxAttemptsPerDocument: 5,
            },
          }).ok,
        ).toBe(true);
        store.usageLedger.markAttemptDispatched(
          priorDocAttempt,
          ownerB,
          "2026-12-06T12:00:00.100Z",
        );

        expect(
          store.usageLedger.reserveAttempt({
            attemptId: pendingDocCapAttempt,
            jobId,
            prospectiveSourceId: docId,
            regionId: "p1-r1",
            visualAssetId: randomUUID(),
            ownerProcessId: ownerA,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exp07-prompt-v2",
            responseSchemaVersion: "exp07-response-v2",
            accountingMonth: "2026-12",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 5.0,
            reservedMicroMyr: 200_000,
            createdAt: "2026-12-06T12:00:01.000Z",
            limits: {
              effectiveMonthlyCapMicroMyr: 10_000_000,
              perDocumentCapMicroMyr: 500_000, // Stored RM0.50 per-document limit!
              maxAttemptsPerDocument: 5,
            },
          }).ok,
        ).toBe(true);

        // Prior attempt settles with measured overage 400,000 -> doc committed = 400k + 200k = 600k > 500k!
        store.usageLedger.settleAttempt({
          attemptId: priorDocAttempt,
          ownerProcessId: ownerB,
          accountingState: "measured",
          returnedModelVersion: "gemini-4-hydrogen-2026-11",
          inputTokenCount: 10_000,
          cachedInputTokenCount: 0,
          outputTokenCount: 8_667,
          thinkingTokenCount: 0,
          totalTokenCount: 18_667,
          modalityDetails: null,
          measuredMicroMyr: 400_000,
          outcomeCategory: "validated-observation",
          settledAt: "2026-12-06T12:00:02.000Z",
        });

        // (4) Substituting RM2.00 per-document cap or omitting limits CANNOT bypass stored RM0.50 cap!
        const raisedDocCap = store.usageLedger.claimAttemptDispatch({
          attemptId: pendingDocCapAttempt,
          ownerProcessId: ownerA,
          dispatchedAt: "2026-12-06T12:00:03.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 10_000_000,
            perDocumentCapMicroMyr: 2_000_000,
            maxAttemptsPerDocument: 20,
          },
        });
        expect(raisedDocCap.ok).toBe(false);
        if (!raisedDocCap.ok) expect(raisedDocCap.reason).toBe("DOCUMENT_BUDGET_EXCEEDED");
        expect(() =>
          store.usageLedger.markAttemptDispatched(
            pendingDocCapAttempt,
            ownerA,
            "2026-12-06T12:00:03.000Z",
          ),
        ).toThrow(UsageLedgerDispatchRefusedError);
        expect(store.usageLedger.get(pendingDocCapAttempt)?.dispatchedAt).toBeNull();

        // (5) Raising maxAttemptsPerDocument cannot bypass stored maxAttemptsPerDocument = 1!
        const attemptCapJob = randomUUID();
        const attemptCapDoc = randomUUID();
        const attempt1 = randomUUID();
        const attempt2 = randomUUID();
        expect(
          store.usageLedger.reserveAttempt({
            attemptId: attempt1,
            jobId: attemptCapJob,
            prospectiveSourceId: attemptCapDoc,
            regionId: "p1-r1",
            visualAssetId: randomUUID(),
            ownerProcessId: ownerA,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exp07-prompt-v2",
            responseSchemaVersion: "exp07-response-v2",
            accountingMonth: "2026-12",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 5.0,
            reservedMicroMyr: 100_000,
            createdAt: "2026-12-06T12:10:00.000Z",
            limits: {
              effectiveMonthlyCapMicroMyr: 10_000_000,
              perDocumentCapMicroMyr: 2_000_000,
              maxAttemptsPerDocument: 1, // Stored attempt cap = 1!
            },
          }).ok,
        ).toBe(true);

        // Concurrent caller reserves attempt2 on the same document with maxAttempts = 5 -> doc attempts = 2
        expect(
          store.usageLedger.reserveAttempt({
            attemptId: attempt2,
            jobId: attemptCapJob,
            prospectiveSourceId: attemptCapDoc,
            regionId: "p1-r2",
            visualAssetId: randomUUID(),
            ownerProcessId: ownerB,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exp07-prompt-v2",
            responseSchemaVersion: "exp07-response-v2",
            accountingMonth: "2026-12",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 5.0,
            reservedMicroMyr: 100_000,
            createdAt: "2026-12-06T12:10:01.000Z",
            limits: {
              effectiveMonthlyCapMicroMyr: 10_000_000,
              perDocumentCapMicroMyr: 2_000_000,
              maxAttemptsPerDocument: 5,
            },
          }).ok,
        ).toBe(true);

        // Substituting maxAttemptsPerDocument = 20 or omitting limits on attempt1 is refused (2 > stored 1)!
        const raisedAttemptCap = store.usageLedger.claimAttemptDispatch({
          attemptId: attempt1,
          ownerProcessId: ownerA,
          dispatchedAt: "2026-12-06T12:10:02.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 10_000_000,
            perDocumentCapMicroMyr: 2_000_000,
            maxAttemptsPerDocument: 20,
          },
        });
        expect(raisedAttemptCap.ok).toBe(false);
        if (!raisedAttemptCap.ok) {
          expect(raisedAttemptCap.reason).toBe("DOCUMENT_ATTEMPT_LIMIT_EXCEEDED");
        }
        expect(() =>
          store.usageLedger.markAttemptDispatched(attempt1, ownerA, "2026-12-06T12:10:02.000Z"),
        ).toThrow(UsageLedgerDispatchRefusedError);
        expect(store.usageLedger.get(attempt1)?.dispatchedAt).toBeNull();
      } finally {
        store.close();
        rmSync(docFixtureRoot, { recursive: true, force: true });
      }
    }

    // 7, 8, 9, 10: Stricter current limits respected, exact-boundary dispatch accepted,
    //              exceptional-fault revalidation intact, and foreign/duplicate claims rejected!
    {
      const strictRoot = mkdtempSync(path.join(tmpdir(), "paperforge-r4-stricter-and-exact-"));
      const store = openLocalPersistence(strictRoot);
      try {
        const jobId = randomUUID();
        const docId = randomUUID();
        const exactAttempt = randomUUID();

        // Reserve 500,000 under exact stored limits (monthly=500,000, doc=500,000, attempts=1)
        expect(
          store.usageLedger.reserveAttempt({
            attemptId: exactAttempt,
            jobId,
            prospectiveSourceId: docId,
            regionId: "p1-r1",
            visualAssetId: randomUUID(),
            ownerProcessId: ownerA,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exp07-prompt-v2",
            responseSchemaVersion: "exp07-response-v2",
            accountingMonth: "2026-12",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 5.0,
            reservedMicroMyr: 500_000,
            createdAt: "2026-12-06T12:20:00.000Z",
            limits: {
              effectiveMonthlyCapMicroMyr: 500_000,
              perDocumentCapMicroMyr: 500_000,
              maxAttemptsPerDocument: 1,
            },
          }).ok,
        ).toBe(true);

        // (7) Stricter current monthly limit (400,000 < 500,000) AND stricter doc limit (450,000 < 500,000) respected!
        const stricterMonth = store.usageLedger.claimAttemptDispatch({
          attemptId: exactAttempt,
          ownerProcessId: ownerA,
          dispatchedAt: "2026-12-06T12:20:01.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 400_000,
            perDocumentCapMicroMyr: 500_000,
            maxAttemptsPerDocument: 1,
          },
        });
        expect(stricterMonth.ok).toBe(false);
        if (!stricterMonth.ok) expect(stricterMonth.reason).toBe("MONTHLY_BUDGET_EXCEEDED");

        const stricterDoc = store.usageLedger.claimAttemptDispatch({
          attemptId: exactAttempt,
          ownerProcessId: ownerA,
          dispatchedAt: "2026-12-06T12:20:01.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 500_000,
            perDocumentCapMicroMyr: 450_000,
            maxAttemptsPerDocument: 1,
          },
        });
        expect(stricterDoc.ok).toBe(false);
        if (!stricterDoc.ok) expect(stricterDoc.reason).toBe("DOCUMENT_BUDGET_EXCEEDED");
        expect(store.usageLedger.get(exactAttempt)?.dispatchedAt).toBeNull();

        // (10a) Foreign owner still rejected
        expect(() =>
          store.usageLedger.markAttemptDispatched(exactAttempt, ownerB, "2026-12-06T12:20:01.000Z"),
        ).toThrow(UsageLedgerOwnershipError);

        // (8) Valid exact-boundary dispatch (500,000 === 500,000, 1 === 1) with omitted limits succeeds!
        const stamped = store.usageLedger.markAttemptDispatched(
          exactAttempt,
          ownerA,
          "2026-12-06T12:20:02.000Z",
        );
        expect(stamped.dispatchedAt).toBe("2026-12-06T12:20:02.000Z");

        // (10b) Duplicate dispatch claim still rejected
        expect(() =>
          store.usageLedger.markAttemptDispatched(exactAttempt, ownerA, "2026-12-06T12:20:03.000Z"),
        ).toThrow(UsageLedgerConflictError);

        // (9) Exceptional fault revalidation still blocks a pending reservation even when limits are omitted
        const pendingBeforeFault = randomUUID();
        expect(
          store.usageLedger.reserveAttempt({
            attemptId: pendingBeforeFault,
            jobId: randomUUID(),
            prospectiveSourceId: randomUUID(),
            regionId: "p2-r1",
            visualAssetId: randomUUID(),
            ownerProcessId: ownerB,
            requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
            promptVersion: "exp07-prompt-v2",
            responseSchemaVersion: "exp07-response-v2",
            accountingMonth: "2026-12",
            pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
            usdToMyrRate: 5.0,
            reservedMicroMyr: 100_000,
            createdAt: "2026-12-06T12:20:04.000Z",
            limits: {
              effectiveMonthlyCapMicroMyr: 10_000_000,
              perDocumentCapMicroMyr: 2_000_000,
              maxAttemptsPerDocument: 20,
            },
          }).ok,
        ).toBe(true);

        store.usageLedger.settleAttempt({
          attemptId: exactAttempt,
          ownerProcessId: ownerA,
          accountingState: "unknown-potentially-chargeable",
          returnedModelVersion: null,
          inputTokenCount: null,
          cachedInputTokenCount: null,
          outputTokenCount: null,
          thinkingTokenCount: null,
          totalTokenCount: null,
          modalityDetails: null,
          knownLowerBoundMicroMyr: 0,
          outcomeCategory: "unrepresentable-usage",
          settledAt: "2026-12-06T12:20:05.000Z",
        });

        const faultBlocked = store.usageLedger.claimAttemptDispatch({
          attemptId: pendingBeforeFault,
          ownerProcessId: ownerB,
          dispatchedAt: "2026-12-06T12:20:06.000Z",
        });
        expect(faultBlocked.ok).toBe(false);
        if (!faultBlocked.ok) expect(faultBlocked.reason).toBe("DURABLE_ACCOUNTING_FAULT");
        expect(store.usageLedger.get(pendingBeforeFault)?.dispatchedAt).toBeNull();
      } finally {
        store.close();
        rmSync(strictRoot, { recursive: true, force: true });
      }
    }
  });
});
