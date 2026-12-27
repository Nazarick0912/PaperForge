import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { migrate } from "../src/infrastructure/database/migrations.js";
import {
  createUsageLedgerRepository,
  UsageLedgerConflictError,
} from "../src/infrastructure/database/usage-ledger.js";

const now = "2026-12-10T10:00:00.000Z";

function dispatchExam(db: DatabaseSync) {
  migrate(db);
  const ledger = createUsageLedgerRepository(db);
  const attemptId = randomUUID();
  const ownerProcessId = "exam-worker";
  const reservation = ledger.reserveExamAttempt({
    attemptId,
    ownerProcessId,
    runId: randomUUID(),
    authorizationId: randomUUID(),
    authorizationBindingSha256: "a".repeat(64),
    requestedModel: "gemini-4-hydrogen",
    promptVersion: "exam-prompt-v1",
    responseSchemaVersion: "exam-leaves-v1",
    pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
    usdToMyrRate: 4.5,
    accountingMonth: "2026-12",
    reservedMicroMyr: 10,
    createdAt: now,
    limits: { effectiveMonthlyCapMicroMyr: 100, perRunCapMicroMyr: 100, maxAttemptsPerRun: 1 },
  });
  expect(reservation.ok).toBe(true);
  ledger.markAttemptDispatched(attemptId, ownerProcessId, now);
  const usage = {
    attemptId,
    ownerProcessId,
    settledAt: now,
    returnedModelVersion: null,
    inputTokenCount: 8,
    cachedInputTokenCount: 0,
    outputTokenCount: 2,
    thinkingTokenCount: 0,
    totalTokenCount: 10,
    modalityDetails: null,
    outcomeCategory: "provider-response-received",
  } as const;
  return {
    ledger,
    attemptId,
    measured: { ...usage, accountingState: "measured", measuredMicroMyr: 5 },
    unknown: {
      ...usage,
      accountingState: "unknown-potentially-chargeable",
      knownLowerBoundMicroMyr: 20,
    },
  } as const;
}

const details = {
  promptTokensDetails: [
    { modality: "TEXT", tokenCount: 5 },
    { modality: "IMAGE", tokenCount: 3 },
  ],
  candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 2 }],
} as const;

it.each(["measured", "unknown"] as const)("compares %s modality breakdowns on retry", (kind) => {
  using db = new DatabaseSync(":memory:");
  const attempt = dispatchExam(db);
  const { ledger, attemptId } = attempt;
  const input = { ...attempt[kind], modalityDetails: details };
  const committed = ledger.settleAttempt(input);
  const changed = {
    ...details,
    promptTokensDetails: [{ modality: "TEXT", tokenCount: 8 }],
  } as const;
  expect(() => ledger.settleAttempt({ ...input, modalityDetails: changed })).toThrow(
    UsageLedgerConflictError,
  );
  expect(() =>
    ledger.settleAttempt({
      ...input,
      modalityDetails: {
        ...details,
        candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 2 }],
      },
    }),
  ).toThrow(UsageLedgerConflictError);
  expect(
    ledger.settleAttempt({
      ...input,
      modalityDetails: {
        candidatesTokensDetails: [{ tokenCount: 2, modality: "TEXT" }],
        promptTokensDetails: [...details.promptTokensDetails].reverse(),
      },
    }),
  ).toEqual(committed);
  expect(ledger.get(attemptId)).toEqual(committed);
});

it.each(["measured", "unknown"] as const)("preserves null %s modality details", (kind) => {
  using db = new DatabaseSync(":memory:");
  const attempt = dispatchExam(db);
  const input = attempt[kind];
  const committed = attempt.ledger.settleAttempt(input);
  expect(attempt.ledger.settleAttempt(input)).toEqual(committed);
  expect(() => attempt.ledger.settleAttempt({ ...input, modalityDetails: details })).toThrow(
    UsageLedgerConflictError,
  );
});

it.each([
  "reconcileLateUnsettledAttempt",
  "reconcileLateUnsettledAttemptAndCompleteTransport",
] as const)("%s keeps an earlier higher bound on retry", (method) => {
  using db = new DatabaseSync(":memory:");
  const { ledger, attemptId, unknown } = dispatchExam(db);
  ledger.settleAttempt({ ...unknown, outcomeCategory: "unsettled-after-abort" });
  const late = { ...unknown, knownLowerBoundMicroMyr: 5, outcomeCategory: "timeout" } as const;
  const committed = ledger[method](late);
  expect(committed.effectiveMicroMyr).toBe(20);
  expect(ledger[method](late)).toEqual(committed);
  expect(ledger[method]({ ...late, knownLowerBoundMicroMyr: 20 })).toEqual(committed);
  expect(() => ledger[method]({ ...late, knownLowerBoundMicroMyr: 21 })).toThrow(
    UsageLedgerConflictError,
  );
  expect(() => ledger[method]({ ...late, modalityDetails: details })).toThrow(
    UsageLedgerConflictError,
  );
  expect(() => ledger.settleAttempt(late)).toThrow(UsageLedgerConflictError);
  expect(() => ledger.settleAttemptAndCompleteTransport(late)).toThrow(UsageLedgerConflictError);
  expect(ledger.get(attemptId)).toEqual(committed);
});

it.each([
  ["measured", 5],
  ["reconciled", 7],
  ["reserved", 10],
  ["preserve", 20],
  ["halt", 20],
] as const)("audits the committed cost after %s transport recovery", (state, expected) => {
  using db = new DatabaseSync(":memory:");
  const { ledger, attemptId, measured, unknown } = dispatchExam(db);
  if (state === "measured") {
    ledger.settleAttempt(measured);
  } else if (state === "reconciled") {
    ledger.settleAttempt({ ...unknown, outcomeCategory: "reservation-overage" });
    ledger.reconcileExceptionalFault({
      attemptId,
      authorizedByOperator: true,
      operatorId: "operator",
      billingEvidenceRef: "invoice",
      reconciliationNote: "Verified charge",
      verifiedMicroMyr: 7,
    });
  } else if (state !== "reserved") {
    ledger.settleAttempt({ ...unknown, outcomeCategory: "unsettled-after-abort" });
  }
  const recovered = ledger.recoverAbandonedActiveTransport({
    attemptId,
    authorizedByOperator: true,
    operatorId: "operator",
    evidenceRef: "exit-log",
    recoveryNote: "Worker terminated",
    isOwnerProcessConfirmedDead: (owner) => owner === measured.ownerProcessId,
    ...(state === "halt" ? { unsettledAccountingAction: "retain-exceptional-halt" } : {}),
    ...(state === "preserve" || state === "reserved"
      ? {
          unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve",
          confirmedNoKnownUnpersistedUsage: true,
        }
      : {}),
  });
  expect(recovered.transportState).toBe("recovered-abandoned");
  expect(recovered.effectiveMicroMyr).toBe(state === "reconciled" ? 20 : expected);
  expect(ledger.getMonthlySummary("2026-12").committedMicroMyr).toBe(expected);
  expect(recovered.transportRecoveryAudit?.financialCommitmentPreservedMicroMyr).toBe(expected);
});
