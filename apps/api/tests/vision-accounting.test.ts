import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  openLocalPersistence,
  UsageLedgerConflictError,
} from "../src/infrastructure/database/index.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import {
  createVisionOwnerProcessId,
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

      const docA = randomUUID();
      const attempt1 = randomUUID();

      // 1. Reserve 1,000,000 micro-MYR (RM1.00)
      const r1 = guard.reserveBeforeDispatch(
        makeReserveInput({
          attemptId: attempt1,
          prospectiveSourceId: docA,
          reservedMicroMyr: 1_000_000,
        }),
      );
      expect(r1.ok).toBe(true);
      expect(guard.hasActiveLocalDispatch()).toBe(true);

      // Concurrent local dispatch rejected while attempt1 active
      const concurrent = guard.reserveBeforeDispatch(
        makeReserveInput({ prospectiveSourceId: docA, reservedMicroMyr: 100_000 }),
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
        makeReserveInput({ attemptId: attempt1, prospectiveSourceId: docA, reservedMicroMyr: 100 }),
      );
      expect(dup.ok).toBe(false);
      if (!dup.ok) {
        expect(dup.reason).toBe("DUPLICATE_ATTEMPT_ID");
      }

      // Exact per-document boundary: +1,000,000 fits exactly at 2,000,000; +1 over fails!
      const overDoc = guard.reserveBeforeDispatch(
        makeReserveInput({ prospectiveSourceId: docA, reservedMicroMyr: 1_000_001 }),
      );
      expect(overDoc.ok).toBe(false);
      if (!overDoc.ok) {
        expect(overDoc.reason).toBe("DOCUMENT_BUDGET_EXCEEDED");
      }

      const exactDoc = guard.reserveBeforeDispatch(
        makeReserveInput({ prospectiveSourceId: docA, reservedMicroMyr: 1_000_000 }),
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
      const docB = randomUUID();
      const overMonth = guard.reserveBeforeDispatch(
        makeReserveInput({ prospectiveSourceId: docB, reservedMicroMyr: 500_001 }),
      );
      expect(overMonth.ok).toBe(false);
      if (!overMonth.ok) {
        expect(overMonth.reason).toBe("MONTHLY_BUDGET_EXCEEDED");
      }

      const exactMonth = guard.reserveBeforeDispatch(
        makeReserveInput({ prospectiveSourceId: docB, reservedMicroMyr: 500_000 }),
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
        makeReserveInput({ prospectiveSourceId: docA, reservedMicroMyr: 1 }),
      );
      expect(docAAfterRollover.ok).toBe(false);
      if (!docAAfterRollover.ok) {
        expect(docAAfterRollover.reason).toBe("DOCUMENT_BUDGET_EXCEEDED");
      }

      // Test 20-attempt per-document limit on fresh docC in 2027-01
      const docC = randomUUID();
      for (let i = 0; i < 20; i += 1) {
        const res = guard.reserveBeforeDispatch(
          makeReserveInput({ prospectiveSourceId: docC, reservedMicroMyr: 10_000 }),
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
        makeReserveInput({ prospectiveSourceId: docC, reservedMicroMyr: 10_000 }),
      );
      expect(attempt21.ok).toBe(false);
      if (!attempt21.ok) {
        expect(attempt21.reason).toBe("DOCUMENT_ATTEMPT_LIMIT_EXCEEDED");
      }
    } finally {
      store.close();
    }
  });

  it("keeps dispatch month across UTC rollover, tracks overages, allows idempotent settlement, rejects conflicting settlement, and prevents releasing dispatched reservations", () => {
    const store = openLocalPersistence(root);
    try {
      let currentNow = new Date("2026-12-31T23:59:55.000Z");
      const guard = new VisionExpenditureGuard({
        ledger: store.usageLedger,
        availableMonthlyBudgetMicroMyr: 10_000_000,
        now: () => currentNow,
      });

      const docId = randomUUID();
      // 1. Confirmed-not-dispatched before dispatch releases budget and attempt slot
      const preAbortId = randomUUID();
      const preRes = guard.reserveBeforeDispatch(
        makeReserveInput({
          attemptId: preAbortId,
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
      const sharedDoc = randomUUID();
      const fixedNow = () => new Date("2026-12-06T12:00:00.000Z");
      const guard1 = new VisionExpenditureGuard({
        ledger: conn1.usageLedger,
        availableMonthlyBudgetMicroMyr: 1_500_000,
        now: fixedNow,
      });
      const guard2 = new VisionExpenditureGuard({
        ledger: conn2.usageLedger,
        availableMonthlyBudgetMicroMyr: 1_500_000,
        now: fixedNow,
      });

      const r1 = guard1.reserveBeforeDispatch(
        makeReserveInput({ prospectiveSourceId: sharedDoc, reservedMicroMyr: 900_000 }),
      );
      expect(r1.ok).toBe(true);

      // Second independent connection sees conn1's committed reservation and refuses 700,000 (900k+700k > 1.5M)
      const r2 = guard2.reserveBeforeDispatch(
        makeReserveInput({ prospectiveSourceId: sharedDoc, reservedMicroMyr: 700_000 }),
      );
      expect(r2.ok).toBe(false);
      if (!r2.ok) {
        expect(r2.reason).toBe("MONTHLY_BUDGET_EXCEEDED");
      }

      // Smaller 600,000 reservation from conn2 fits exact 1,500,000 cap
      const r3 = guard2.reserveBeforeDispatch(
        makeReserveInput({ prospectiveSourceId: sharedDoc, reservedMicroMyr: 600_000 }),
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

    // First process session reserves attempts and exits without settling
    const first = openLocalPersistence(root);
    try {
      const deadGuard = new VisionExpenditureGuard({
        ledger: first.usageLedger,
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

      // Subsequent dispatch MUST be refused while faulted!
      const blockedAfterFault = guard.reserveBeforeDispatch(makeReserveInput());
      expect(blockedAfterFault.ok).toBe(false);
      if (!blockedAfterFault.ok) {
        expect(blockedAfterFault.reason).toBe("ACCOUNTING_FAULTED");
      }
    } finally {
      try {
        store.close();
      } catch {
        // Already closed in test
      }
    }

    // 2. Database error BEFORE reservation with clean rollback (no row inserted) refuses dispatch without corrupting ledger
    const store2 = openLocalPersistence(root);
    try {
      const dbPath = path.join(root, ".data", "paperforge.sqlite");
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
    }
  });
});
