import {
  EXCEPTIONAL_HALT_OUTCOME_CATEGORIES,
  UsageLedgerConflictError,
  UsageLedgerOwnershipError,
  type ClaimAttemptDispatchInput,
  type EducationalRunAdmissionLimits,
  type ReconcileExceptionalFaultInput,
  type ReconcileLateUnsettledAndCompleteTransportInput,
  type ReconcileLateUnsettledAttemptInput,
  type RecoverAbandonedActiveTransportInput,
  type SettleAndCompleteAttemptTransportInput,
  type SettleUsageAttemptInput,
  type UsageAccountingSummary,
  type UsageAttemptModalityDetails,
  type UsageAttemptRecord,
  type UsageLedgerRepository,
  type UsageOutcomeCategory,
  type VisionFaultReconciliationRecord,
} from "../../infrastructure/database/usage-ledger.js";
import {
  createExecutionOwnerProcessId,
  isPriorOwnerProcessConfirmedDead,
  type VisionExecutionCoordinator,
} from "../documents/vision/accounting.js";
import {
  EDUCATIONAL_EXAM_EXPENDITURE_LIMITS,
  formatUtcAccountingMonth,
} from "../documents/vision/pricing.js";
import { getSharedEducationalExamExecutionCoordinator } from "./exam-accounting.js";

/**
 * Shares the process-wide educational execution coordinator for a given SQLite storage identity
 * with `EducationalExamExpenditureGuard` so in-process exam generation and blueprint extraction
 * mutually exclude each other alongside SQLite's durable cross-operation exclusion.
 */
export function getSharedBlueprintExtractionExecutionCoordinator(
  storageIdentity: string,
): VisionExecutionCoordinator {
  return getSharedEducationalExamExecutionCoordinator(storageIdentity);
}

export interface BlueprintExtractionExpenditureGuardOptions {
  readonly ledger: UsageLedgerRepository;
  /**
   * Operator-configured **total authorized funded monthly expenditure ceiling** in micro-MYR
   * (`1..30,000,000` / RM30 max) for the current UTC month — NOT incremental remaining headroom.
   */
  readonly availableMonthlyBudgetMicroMyr: number;
  /** Provisional single-request blueprint extraction run cap in micro-MYR (1..8,000,000; default RM8). */
  readonly perRunCapMicroMyr?: number;
  /** Maximum potentially chargeable attempts per blueprint extraction run (1..1; default 1). */
  readonly maxAttemptsPerRun?: number;
  readonly ownerProcessId?: string;
  /** Optional explicit coordinator override for isolated multi-process simulation tests. */
  readonly coordinator?: VisionExecutionCoordinator;
  readonly now?: () => Date;
}

export interface ReserveBlueprintExtractionExecutionInput {
  readonly attemptId: string;
  readonly runId: string;
  /** Stable owner-issued single-use pilot authorization UUIDv4 bound 1:1 with `runId`. */
  readonly authorizationId: string;
  /** Canonical 64-char lowercase hex SHA-256 binding approved source, evidence, model, guidance, and reserve cap. */
  readonly authorizationBindingSha256: string;
  readonly requestedModel: string;
  readonly promptVersion: string;
  readonly responseSchemaVersion: string;
  readonly pricingVersion: string;
  readonly usdToMyrRate: number;
  readonly reservedMicroMyr: number;
}

export type ReserveBlueprintExtractionExecutionResult =
  | {
      readonly ok: true;
      readonly record: UsageAttemptRecord;
      readonly monthlyCommittedAfterMicroMyr: number;
      readonly runCommittedAfterMicroMyr: number;
      readonly runAttemptsAfter: number;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "ACCOUNTING_FAULTED"
        | "CONCURRENT_LOCAL_REQUEST_ACTIVE"
        | "CONCURRENT_OPERATION_ACTIVE"
        | "AUTHORIZATION_ALREADY_CONSUMED"
        | "AUTHORIZATION_BINDING_MISMATCH"
        | "DUPLICATE_ATTEMPT_ID"
        | "JOB_OPERATION_MISMATCH"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "RUN_BUDGET_EXCEEDED"
        | "RUN_ATTEMPT_LIMIT_EXCEEDED"
        | "ACCOUNTING_STORAGE_ERROR"
        | "ACCOUNTING_UNCERTAIN";
      readonly message: string;
    };

export type ClaimBlueprintExtractionDispatchResult =
  | {
      readonly ok: true;
      readonly record: UsageAttemptRecord;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "ACCOUNTING_FAULTED"
        | "ACCOUNTING_MONTH_ROLLOVER"
        | "CONCURRENT_OPERATION_ACTIVE"
        | "AUTHORIZATION_ALREADY_CONSUMED"
        | "AUTHORIZATION_BINDING_MISMATCH"
        | "SOURCE_AUTHORITY_INVALID"
        | "JOB_OPERATION_MISMATCH"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "RUN_BUDGET_EXCEEDED"
        | "RUN_ATTEMPT_LIMIT_EXCEEDED"
        | "UNAUTHORIZED_OWNER"
        | "CONFLICTING_DISPATCH"
        | "SETTLEMENT_PERSISTENCE_FAILED"
        | "ACCOUNTING_UNCERTAIN";
      readonly message: string;
      readonly record: UsageAttemptRecord | null;
    };

export type CompleteBlueprintExtractionTransportResult =
  | {
      readonly ok: true;
      readonly record: UsageAttemptRecord;
    }
  | {
      readonly ok: false;
      readonly reason:
        "UNAUTHORIZED_OWNER" | "CONFLICTING_TRANSPORT_COMPLETION" | "TRANSPORT_PERSISTENCE_FAILED";
      readonly message: string;
    };

export type SettleBlueprintExtractionExecutionResult =
  | {
      readonly ok: true;
      readonly record: UsageAttemptRecord;
    }
  | {
      readonly ok: false;
      readonly reason:
        "UNAUTHORIZED_OWNER" | "CONFLICTING_SETTLEMENT" | "SETTLEMENT_PERSISTENCE_FAILED";
      readonly message: string;
    };

type GuardSettleAttemptInput =
  | {
      readonly attemptId: string;
      readonly accountingState: "measured";
      readonly returnedModelVersion: string | null;
      readonly inputTokenCount: number;
      readonly cachedInputTokenCount: number;
      readonly outputTokenCount: number;
      readonly thinkingTokenCount: number;
      readonly totalTokenCount: number | null;
      readonly modalityDetails: UsageAttemptModalityDetails | null;
      readonly measuredMicroMyr: number;
      readonly outcomeCategory: UsageOutcomeCategory;
    }
  | {
      readonly attemptId: string;
      readonly accountingState: "unknown-potentially-chargeable";
      readonly returnedModelVersion: string | null;
      readonly inputTokenCount: number | null;
      readonly cachedInputTokenCount: number | null;
      readonly outputTokenCount: number | null;
      readonly thinkingTokenCount: number | null;
      readonly totalTokenCount: number | null;
      readonly modalityDetails: UsageAttemptModalityDetails | null;
      readonly knownLowerBoundMicroMyr: number;
      readonly outcomeCategory: UsageOutcomeCategory;
    }
  | {
      readonly attemptId: string;
      readonly accountingState: "confirmed-not-dispatched";
      readonly outcomeCategory: UsageOutcomeCategory;
    };

type GuardLateReconcileInput = Exclude<
  GuardSettleAttemptInput,
  { readonly accountingState: "confirmed-not-dispatched" }
>;

export interface PendingBlueprintSettlementSummary {
  readonly attemptId: string;
  readonly stage: "normal-settlement" | "late-reconciliation";
  readonly accountingState: "measured" | "unknown-potentially-chargeable";
  readonly measuredMicroMyr: number | null;
  readonly outcomeCategory: UsageOutcomeCategory;
  readonly persistedToSqlite: false;
}

type PendingBlueprintSettlementEntry =
  | {
      readonly stage: "normal-settlement";
      readonly input: GuardLateReconcileInput;
    }
  | {
      readonly stage: "late-reconciliation";
      readonly input: GuardLateReconcileInput;
    };

const EXCEPTIONAL_HALT_OUTCOME_SET: ReadonlySet<string> = new Set(
  EXCEPTIONAL_HALT_OUTCOME_CATEGORIES,
);

/**
 * Transactional SQLite-backed expenditure guard for live Gemini blueprint extraction (`PF-06.2B`).
 *
 * Records all attempts strictly under `operation_kind = 'blueprint-extraction'` and participates
 * in the shared RM30 UTC monthly ledger, durable cross-operation active-transport exclusion
 * (`vision` <-> `exam-generation` <-> `blueprint-extraction`), atomic settlement + transport
 * completion, late-response reconciliation, and audited operator recovery.
 */
export class BlueprintExtractionExpenditureGuard {
  private readonly ledger: UsageLedgerRepository;
  private readonly coordinator: VisionExecutionCoordinator;
  private readonly effectiveMonthlyCapMicroMyr: number;
  private readonly perRunCapMicroMyr: number;
  private readonly maxAttemptsPerRun: number;
  private readonly ownerProcessId: string;
  private readonly now: () => Date;
  private readonly pendingSettlements = new Map<string, PendingBlueprintSettlementEntry>();

  constructor(options: BlueprintExtractionExpenditureGuardOptions) {
    if (
      !Number.isSafeInteger(options.availableMonthlyBudgetMicroMyr) ||
      options.availableMonthlyBudgetMicroMyr < 1 ||
      options.availableMonthlyBudgetMicroMyr >
        EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr
    ) {
      throw new RangeError(
        `availableMonthlyBudgetMicroMyr (${String(options.availableMonthlyBudgetMicroMyr)}) must be an integer between 1 and ${EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr}.`,
      );
    }

    const perRunCap =
      options.perRunCapMicroMyr ?? EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr;
    if (
      !Number.isSafeInteger(perRunCap) ||
      perRunCap < 1 ||
      perRunCap > EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr
    ) {
      throw new RangeError(
        `perRunCapMicroMyr (${String(perRunCap)}) must be an integer between 1 and ${EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr}.`,
      );
    }

    const maxAttempts =
      options.maxAttemptsPerRun ?? EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.maxAttemptsPerRun;
    if (
      !Number.isSafeInteger(maxAttempts) ||
      maxAttempts < 1 ||
      maxAttempts > EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.maxAttemptsPerRun
    ) {
      throw new RangeError(
        `maxAttemptsPerRun (${String(maxAttempts)}) must be an integer between 1 and ${EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.maxAttemptsPerRun}.`,
      );
    }

    this.ledger = options.ledger;
    this.coordinator =
      options.coordinator ??
      getSharedBlueprintExtractionExecutionCoordinator(options.ledger.storageIdentity);
    this.effectiveMonthlyCapMicroMyr = options.availableMonthlyBudgetMicroMyr;
    this.perRunCapMicroMyr = perRunCap;
    this.maxAttemptsPerRun = maxAttempts;
    this.ownerProcessId = options.ownerProcessId ?? createExecutionOwnerProcessId();
    this.now = options.now ?? (() => new Date());
  }

  public getOwnerProcessId(): string {
    return this.ownerProcessId;
  }

  public getLimits(): EducationalRunAdmissionLimits & {
    readonly maxConcurrentRequests: number;
  } {
    return {
      effectiveMonthlyCapMicroMyr: this.effectiveMonthlyCapMicroMyr,
      perRunCapMicroMyr: this.perRunCapMicroMyr,
      maxAttemptsPerRun: this.maxAttemptsPerRun,
      maxConcurrentRequests: EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.maxConcurrentRequests,
    };
  }

  public isFaulted(): boolean {
    if (this.coordinator.isFaulted()) {
      return true;
    }
    try {
      return this.ledger.hasUnresolvedExceptionalFault();
    } catch {
      return true;
    }
  }

  public getFaultReason(): string | null {
    if (this.coordinator.isFaulted()) {
      return this.coordinator.getFaultReason();
    }
    try {
      const faults = this.ledger.listUnresolvedExceptionalFaults();
      if (faults.length > 0) {
        return `AI expenditure accounting is halted due to ${faults.length} unresolved exceptional accounting fault(s) in SQLite pending operator reconciliation.`;
      }
      return null;
    } catch {
      return "Unable to inspect durable AI accounting fault state in SQLite; accounting halted fail-closed.";
    }
  }

  public latchAccountingFault(reason: string): void {
    this.coordinator.latchAccountingFault(reason);
  }

  private maybeClearRecoverableFaultAfterSettlement(record: UsageAttemptRecord): void {
    if (record.transportState !== "completed" || this.pendingSettlements.size > 0) {
      return;
    }
    if (
      record.outcomeCategory !== null &&
      EXCEPTIONAL_HALT_OUTCOME_SET.has(record.outcomeCategory)
    ) {
      return;
    }
    try {
      if (this.ledger.hasUnresolvedExceptionalFault()) {
        return;
      }
      this.coordinator.clearRecoverableAttemptFault(record.attemptId);
    } catch {
      // Never clear local fault latch if durable fault inspection fails.
    }
  }

  public hasActiveLocalDispatch(): boolean {
    return this.coordinator.hasActiveExecution();
  }

  public hasActiveLocalTransport(): boolean {
    return this.coordinator.hasActiveTransport();
  }

  public hasDurableActiveTransport(): boolean {
    try {
      return this.ledger.hasActiveTransport("blueprint-extraction");
    } catch {
      return true;
    }
  }

  public hasAnyDurableActiveTransport(): boolean {
    try {
      return this.ledger.hasActiveTransport();
    } catch {
      return true;
    }
  }

  public hasActiveTransport(): boolean {
    return this.coordinator.hasActiveTransport() || this.hasDurableActiveTransport();
  }

  public listActiveTransports(): readonly UsageAttemptRecord[] {
    return this.ledger.listActiveTransports("blueprint-extraction");
  }

  public getActiveAttemptId(): string | null {
    return this.coordinator.getActiveAttemptId();
  }

  public listUnresolvedExceptionalFaults(): readonly UsageAttemptRecord[] {
    return this.ledger.listUnresolvedExceptionalFaults();
  }

  public reconcileExceptionalFault(input: Omit<ReconcileExceptionalFaultInput, "reconciledAt">): {
    readonly reconciliation: VisionFaultReconciliationRecord;
    readonly remainingUnresolvedFaultCount: number;
  } {
    return this.ledger.reconcileExceptionalFault({
      ...input,
      reconciledAt: this.now().toISOString(),
    });
  }

  public reserveBeforeDispatch(
    input: ReserveBlueprintExtractionExecutionInput,
  ): ReserveBlueprintExtractionExecutionResult {
    if (this.coordinator.isFaulted()) {
      return {
        ok: false,
        reason: "ACCOUNTING_FAULTED",
        message: `Blueprint extraction accounting is halted due to an unresolved accounting fault: ${this.coordinator.getFaultReason() ?? "accounting halted"}`,
      };
    }

    if (!this.coordinator.tryBeginReservation(input.attemptId, this.ownerProcessId)) {
      const activeId = this.coordinator.getActiveAttemptId();
      return {
        ok: false,
        reason: "CONCURRENT_LOCAL_REQUEST_ACTIVE",
        message: this.coordinator.hasActiveTransport()
          ? `Shared local AI transport is still active for attempt "${activeId ?? "unknown"}".`
          : `Shared local AI reservation slot is already occupied by attempt "${activeId ?? "unknown"}".`,
      };
    }

    const nowDate = this.now();
    const accountingMonth = formatUtcAccountingMonth(nowDate);
    const createdAt = nowDate.toISOString();

    try {
      const result = this.ledger.reserveBlueprintExtractionAttempt({
        attemptId: input.attemptId,
        runId: input.runId,
        authorizationId: input.authorizationId,
        authorizationBindingSha256: input.authorizationBindingSha256,
        ownerProcessId: this.ownerProcessId,
        requestedModel: input.requestedModel,
        promptVersion: input.promptVersion,
        responseSchemaVersion: input.responseSchemaVersion,
        accountingMonth,
        pricingVersion: input.pricingVersion,
        usdToMyrRate: input.usdToMyrRate,
        reservedMicroMyr: input.reservedMicroMyr,
        createdAt,
        limits: {
          effectiveMonthlyCapMicroMyr: this.effectiveMonthlyCapMicroMyr,
          perRunCapMicroMyr: this.perRunCapMicroMyr,
          maxAttemptsPerRun: this.maxAttemptsPerRun,
        },
        persistMonthlyPolicyCeiling: true,
      });

      if (!result.ok) {
        this.coordinator.releaseUncommittedReservation(input.attemptId, this.ownerProcessId);
        return {
          ok: false,
          reason:
            result.reason === "DURABLE_ACCOUNTING_FAULT" ? "ACCOUNTING_FAULTED" : result.reason,
          message: result.message,
        };
      }

      return {
        ok: true,
        record: result.record,
        monthlyCommittedAfterMicroMyr: result.monthlyCommittedAfterMicroMyr,
        runCommittedAfterMicroMyr: result.runCommittedAfterMicroMyr,
        runAttemptsAfter: result.runAttemptsAfter,
      };
    } catch {
      try {
        const persisted = this.ledger.get(input.attemptId);
        if (persisted === undefined) {
          this.coordinator.releaseUncommittedReservation(input.attemptId, this.ownerProcessId);
          return {
            ok: false,
            reason: "ACCOUNTING_STORAGE_ERROR",
            message:
              "Blueprint extraction expenditure reservation rolled back due to a local storage error before dispatch.",
          };
        }
        this.coordinator.releaseUncommittedReservation(input.attemptId, this.ownerProcessId);
        const uncertainMsg =
          "Blueprint extraction expenditure reservation outcome is uncertain after a local database error; accounting halted fail-closed.";
        this.latchAccountingFault(uncertainMsg);
        return {
          ok: false,
          reason: "ACCOUNTING_UNCERTAIN",
          message: uncertainMsg,
        };
      } catch {
        this.coordinator.releaseUncommittedReservation(input.attemptId, this.ownerProcessId);
        const uncertainMsg =
          "Unable to verify blueprint extraction expenditure reservation durability after a local database error; accounting halted fail-closed.";
        this.latchAccountingFault(uncertainMsg);
        return {
          ok: false,
          reason: "ACCOUNTING_UNCERTAIN",
          message: uncertainMsg,
        };
      }
    }
  }

  public getPersistedSourceDocument(sourceId: string) {
    if (typeof this.ledger.getPersistedSourceDocument !== "function") {
      throw new Error(
        "Authoritative SQLite source lookup is unavailable on the configured usage ledger.",
      );
    }
    return this.ledger.getPersistedSourceDocument(sourceId);
  }

  public claimDispatch(
    attemptId: string,
    options?: {
      readonly trackTransport?: boolean;
      readonly expectedAuthorizationId?: string;
      readonly expectedAuthorizationBindingSha256?: string;
      readonly verifyAuthorityInTx?: ClaimAttemptDispatchInput["verifyAuthorityInTx"];
    },
  ): ClaimBlueprintExtractionDispatchResult {
    if (!this.coordinator.isReservationOwnedBy(attemptId, this.ownerProcessId)) {
      return {
        ok: false,
        reason: "UNAUTHORIZED_OWNER",
        message: `Cannot claim dispatch for blueprint extraction attempt "${attemptId}" without owning its active shared reservation.`,
        record: null,
      };
    }

    const releaseRefusedBeforeDispatch = (
      refusalReason:
        | "ACCOUNTING_FAULTED"
        | "ACCOUNTING_MONTH_ROLLOVER"
        | "CONCURRENT_OPERATION_ACTIVE"
        | "AUTHORIZATION_ALREADY_CONSUMED"
        | "AUTHORIZATION_BINDING_MISMATCH"
        | "SOURCE_AUTHORITY_INVALID"
        | "JOB_OPERATION_MISMATCH"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "RUN_BUDGET_EXCEEDED"
        | "RUN_ATTEMPT_LIMIT_EXCEEDED",
      refusalMessage: string,
    ): ClaimBlueprintExtractionDispatchResult => {
      const released = this.settleAttempt({
        attemptId,
        accountingState: "confirmed-not-dispatched",
        outcomeCategory: "refused-before-dispatch",
      });
      if (!released.ok) {
        if (released.reason === "CONFLICTING_SETTLEMENT") {
          return {
            ok: false,
            reason: "CONFLICTING_DISPATCH",
            message: released.message,
            record: null,
          };
        }
        return {
          ok: false,
          reason: "SETTLEMENT_PERSISTENCE_FAILED",
          message: released.message,
          record: null,
        };
      }
      return {
        ok: false,
        reason: refusalReason,
        message: refusalMessage,
        record: released.record,
      };
    };

    if (this.coordinator.isFaulted()) {
      const faultMessage = `Blueprint extraction accounting is halted due to an unresolved accounting fault: ${this.coordinator.getFaultReason() ?? "accounting halted"}`;
      return releaseRefusedBeforeDispatch("ACCOUNTING_FAULTED", faultMessage);
    }

    let claimed: ReturnType<UsageLedgerRepository["claimAttemptDispatch"]>;
    try {
      claimed = this.ledger.claimAttemptDispatch({
        attemptId,
        ownerProcessId: this.ownerProcessId,
        dispatchedAt: this.now().toISOString(),
        expectedOperationKind: "blueprint-extraction",
        ...(options?.expectedAuthorizationId !== undefined
          ? { expectedAuthorizationId: options.expectedAuthorizationId }
          : {}),
        ...(options?.expectedAuthorizationBindingSha256 !== undefined
          ? { expectedAuthorizationBindingSha256: options.expectedAuthorizationBindingSha256 }
          : {}),
        ...(options?.verifyAuthorityInTx !== undefined
          ? { verifyAuthorityInTx: options.verifyAuthorityInTx }
          : {}),
        runLimits: {
          effectiveMonthlyCapMicroMyr: this.effectiveMonthlyCapMicroMyr,
          perRunCapMicroMyr: this.perRunCapMicroMyr,
          maxAttemptsPerRun: this.maxAttemptsPerRun,
        },
      });
    } catch (error) {
      if (error instanceof UsageLedgerOwnershipError) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message: error.message,
          record: null,
        };
      }
      if (error instanceof UsageLedgerConflictError) {
        return {
          ok: false,
          reason: "CONFLICTING_DISPATCH",
          message: error.message,
          record: null,
        };
      }
      const uncertainMsg =
        "Unable to confirm exclusive blueprint extraction dispatch-claim outcome due to a local database error; conservative expenditure reservation preserved and accounting halted fail-closed.";
      this.latchAccountingFault(uncertainMsg);
      this.coordinator.releaseReservationOnSettlement(attemptId, this.ownerProcessId);
      return {
        ok: false,
        reason: "ACCOUNTING_UNCERTAIN",
        message: uncertainMsg,
        record: null,
      };
    }

    if (!claimed.ok) {
      if (
        claimed.reason === "MISSING_AUTHORIZED_LIMITS" ||
        claimed.reason === "JOB_SOURCE_MISMATCH" ||
        claimed.reason === "DOCUMENT_BUDGET_EXCEEDED" ||
        claimed.reason === "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED"
      ) {
        this.latchAccountingFault(claimed.message);
        this.coordinator.releaseReservationOnSettlement(attemptId, this.ownerProcessId);
        return {
          ok: false,
          reason: "ACCOUNTING_UNCERTAIN",
          message: claimed.message,
          record: null,
        };
      }
      const mappedReason =
        claimed.reason === "DURABLE_ACCOUNTING_FAULT" ? "ACCOUNTING_FAULTED" : claimed.reason;
      return releaseRefusedBeforeDispatch(mappedReason, claimed.message);
    }

    if (options?.trackTransport === true) {
      try {
        this.coordinator.markTransportStarted(attemptId, this.ownerProcessId);
      } catch {
        const uncertainMsg =
          "Unable to acquire local blueprint extraction transport tracking after dispatch claim committed; conservative expenditure reservation preserved and accounting halted fail-closed.";
        this.latchAccountingFault(uncertainMsg);
        return {
          ok: false,
          reason: "ACCOUNTING_UNCERTAIN",
          message: uncertainMsg,
          record: null,
        };
      }
    }

    return { ok: true, record: claimed.record };
  }

  public completeTransport(attemptId: string): CompleteBlueprintExtractionTransportResult {
    try {
      const record = this.ledger.completeAttemptTransport({
        attemptId,
        ownerProcessId: this.ownerProcessId,
        completedAt: this.now().toISOString(),
        expectedOperationKind: "blueprint-extraction",
      });
      this.coordinator.markTransportCompleted(record.attemptId, this.ownerProcessId);
      return { ok: true, record };
    } catch (error) {
      if (error instanceof UsageLedgerOwnershipError) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message: error.message,
        };
      }
      if (error instanceof UsageLedgerConflictError) {
        return {
          ok: false,
          reason: "CONFLICTING_TRANSPORT_COMPLETION",
          message: error.message,
        };
      }
      const faultMsg =
        "Failed to persist blueprint extraction provider transport completion in SQLite; durable exclusion retained and accounting halted fail-closed.";
      this.latchAccountingFault(faultMsg);
      return {
        ok: false,
        reason: "TRANSPORT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  public recoverAbandonedActiveTransport(
    input: Omit<
      RecoverAbandonedActiveTransportInput,
      "currentOwnerProcessId" | "isOwnerProcessConfirmedDead" | "recoveredAt"
    > & {
      readonly isOwnerProcessConfirmedDead?: (ownerProcessId: string) => boolean;
    },
  ): UsageAttemptRecord {
    const attemptKey = input.attemptId.toLowerCase();
    if (
      input.unsettledAccountingAction === "confirm-usage-unavailable-and-preserve-reserve" &&
      this.pendingSettlements.has(attemptKey)
    ) {
      throw new UsageLedgerConflictError(
        `Cannot apply "confirm-usage-unavailable-and-preserve-reserve" to blueprint extraction attempt "${input.attemptId}" because known unpersisted provider usage is retained in memory; use retryPendingSettlement() or "retain-exceptional-halt".`,
      );
    }
    return this.ledger.recoverAbandonedActiveTransport({
      attemptId: input.attemptId,
      authorizedByOperator: input.authorizedByOperator,
      operatorId: input.operatorId,
      evidenceRef: input.evidenceRef,
      recoveryNote: input.recoveryNote,
      ...(input.unsettledAccountingAction !== undefined
        ? { unsettledAccountingAction: input.unsettledAccountingAction }
        : {}),
      ...(input.confirmedNoKnownUnpersistedUsage !== undefined
        ? { confirmedNoKnownUnpersistedUsage: input.confirmedNoKnownUnpersistedUsage }
        : {}),
      currentOwnerProcessId: this.ownerProcessId,
      isOwnerProcessConfirmedDead:
        input.isOwnerProcessConfirmedDead ?? isPriorOwnerProcessConfirmedDead,
      recoveredAt: this.now().toISOString(),
    });
  }

  public settleAttemptAndCompleteTransport(
    input: GuardLateReconcileInput,
  ): SettleBlueprintExtractionExecutionResult {
    const attemptKey = input.attemptId.toLowerCase();
    const settledAt = this.now().toISOString();
    const payload: SettleAndCompleteAttemptTransportInput = {
      ...input,
      ownerProcessId: this.ownerProcessId,
      expectedOperationKind: "blueprint-extraction",
      settledAt,
      transportCompletedAt: settledAt,
    };

    try {
      const record = this.ledger.settleAttemptAndCompleteTransport(payload);
      this.pendingSettlements.delete(attemptKey);
      this.coordinator.releaseReservationOnSettlement(record.attemptId, this.ownerProcessId);
      this.coordinator.markTransportCompleted(record.attemptId, this.ownerProcessId);
      this.maybeClearRecoverableFaultAfterSettlement(record);
      return { ok: true, record };
    } catch (error) {
      if (error instanceof UsageLedgerOwnershipError) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message:
            "Foreign guard is not authorized to settle or release this blueprint extraction usage attempt.",
        };
      }
      if (error instanceof UsageLedgerConflictError) {
        return {
          ok: false,
          reason: "CONFLICTING_SETTLEMENT",
          message: error.message,
        };
      }
      this.pendingSettlements.set(attemptKey, { stage: "normal-settlement", input });
      const faultMsg =
        "Failed to persist blueprint extraction expenditure settlement in SQLite; durable transport exclusion retained and accounting halted fail-closed.";
      this.coordinator.latchRecoverableAttemptFault(faultMsg, input.attemptId);
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  public settleAttempt(input: GuardSettleAttemptInput): SettleBlueprintExtractionExecutionResult {
    const settledAt = this.now().toISOString();
    const payload: SettleUsageAttemptInput = {
      ...input,
      ownerProcessId: this.ownerProcessId,
      expectedOperationKind: "blueprint-extraction",
      settledAt,
    };

    try {
      const record = this.ledger.settleAttempt(payload);
      this.coordinator.releaseReservationOnSettlement(record.attemptId, this.ownerProcessId);
      return { ok: true, record };
    } catch (error) {
      if (error instanceof UsageLedgerOwnershipError) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message:
            "Foreign guard is not authorized to settle or release this blueprint extraction usage attempt.",
        };
      }
      if (error instanceof UsageLedgerConflictError) {
        return {
          ok: false,
          reason: "CONFLICTING_SETTLEMENT",
          message: error.message,
        };
      }
      this.coordinator.releaseReservationOnSettlement(input.attemptId, this.ownerProcessId);
      const faultMsg =
        "Failed to persist blueprint extraction expenditure settlement in SQLite; accounting halted fail-closed.";
      if (input.outcomeCategory === "unsettled-after-abort") {
        this.coordinator.latchRecoverableAttemptFault(faultMsg, input.attemptId);
      } else {
        this.latchAccountingFault(faultMsg);
      }
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  public reconcileLateUnsettledAttempt(
    input: GuardLateReconcileInput,
  ): SettleBlueprintExtractionExecutionResult {
    const settledAt = this.now().toISOString();
    const payload: ReconcileLateUnsettledAttemptInput = {
      ...input,
      ownerProcessId: this.ownerProcessId,
      expectedOperationKind: "blueprint-extraction",
      settledAt,
    };

    try {
      const record = this.ledger.reconcileLateUnsettledAttempt(payload);
      return { ok: true, record };
    } catch (error) {
      if (error instanceof UsageLedgerOwnershipError) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message:
            "Foreign guard is not authorized to reconcile this late blueprint extraction usage attempt.",
        };
      }
      if (error instanceof UsageLedgerConflictError) {
        return {
          ok: false,
          reason: "CONFLICTING_SETTLEMENT",
          message: error.message,
        };
      }
      const faultMsg =
        "Failed to persist late blueprint extraction expenditure settlement in SQLite; accounting halted fail-closed.";
      this.latchAccountingFault(faultMsg);
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  public reconcileLateUnsettledAttemptAndCompleteTransport(
    input: GuardLateReconcileInput,
  ): SettleBlueprintExtractionExecutionResult {
    const attemptKey = input.attemptId.toLowerCase();
    const settledAt = this.now().toISOString();
    const payload: ReconcileLateUnsettledAndCompleteTransportInput = {
      ...input,
      ownerProcessId: this.ownerProcessId,
      expectedOperationKind: "blueprint-extraction",
      settledAt,
      transportCompletedAt: settledAt,
    };

    try {
      const record = this.ledger.reconcileLateUnsettledAttemptAndCompleteTransport(payload);
      this.pendingSettlements.delete(attemptKey);
      this.coordinator.releaseReservationOnSettlement(record.attemptId, this.ownerProcessId);
      this.coordinator.markTransportCompleted(record.attemptId, this.ownerProcessId);
      this.maybeClearRecoverableFaultAfterSettlement(record);
      return { ok: true, record };
    } catch (error) {
      if (error instanceof UsageLedgerOwnershipError) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message:
            "Foreign guard is not authorized to reconcile this late blueprint extraction usage attempt.",
        };
      }
      if (error instanceof UsageLedgerConflictError) {
        return {
          ok: false,
          reason: "CONFLICTING_SETTLEMENT",
          message: error.message,
        };
      }
      this.pendingSettlements.set(attemptKey, { stage: "late-reconciliation", input });
      const faultMsg =
        "Failed to persist late blueprint extraction expenditure settlement in SQLite; durable transport exclusion retained and accounting halted fail-closed.";
      this.coordinator.latchRecoverableAttemptFault(faultMsg, input.attemptId);
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  /**
   * Atomically settles a late-completing blueprint extraction transport and completes its durable
   * transport exclusion independently of whether the interim `unsettled-after-abort` write
   * succeeded (`PF062B-02`).
   *
   * Inspects actual durable state and dispatches to:
   * - `settleAttemptAndCompleteTransport` when the attempt remains `reserved / active` (because an
   *   earlier interim timeout write failed and rolled back).
   * - `reconcileLateUnsettledAttemptAndCompleteTransport` when the attempt transitioned to
   *   `unsettled-after-abort / active` (or was already settled, preserving idempotency/conflicts).
   *
   * If SQLite inspection or persistence fails, retains the authoritative final settlement payload
   * in `pendingSettlements`, keeps durable and local active-transport exclusion held, and allows
   * recovery strictly through `retryPendingSettlement()` without re-dispatching.
   */
  public settleLateCompletionAndCompleteTransport(
    input: GuardLateReconcileInput,
    stage: "normal-settlement" | "late-reconciliation" = "late-reconciliation",
  ): SettleBlueprintExtractionExecutionResult {
    const attemptKey = input.attemptId.toLowerCase();
    let current: UsageAttemptRecord | undefined;
    try {
      current = this.ledger.get(attemptKey);
    } catch {
      this.pendingSettlements.set(attemptKey, { stage, input });
      const faultMsg =
        "Failed to inspect durable blueprint extraction state during late settlement in SQLite; durable transport exclusion retained and accounting halted fail-closed.";
      this.coordinator.latchRecoverableAttemptFault(faultMsg, input.attemptId);
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }

    if (current === undefined) {
      return {
        ok: false,
        reason: "CONFLICTING_SETTLEMENT",
        message: `Cannot reconcile unknown blueprint extraction usage attempt "${input.attemptId}".`,
      };
    }

    if (current.accountingState === "reserved") {
      const result = this.settleAttemptAndCompleteTransport(input);
      if (!result.ok && result.reason === "SETTLEMENT_PERSISTENCE_FAILED") {
        this.pendingSettlements.set(attemptKey, { stage, input });
      }
      return result;
    }

    const result = this.reconcileLateUnsettledAttemptAndCompleteTransport(input);
    if (!result.ok && result.reason === "SETTLEMENT_PERSISTENCE_FAILED") {
      this.pendingSettlements.set(attemptKey, { stage, input });
    }
    return result;
  }

  public retryPendingSettlement(attemptId: string): SettleBlueprintExtractionExecutionResult {
    const attemptKey = attemptId.toLowerCase();
    const pending = this.pendingSettlements.get(attemptKey);
    if (pending !== undefined) {
      return this.settleLateCompletionAndCompleteTransport(pending.input, pending.stage);
    }

    try {
      const existing = this.ledger.get(attemptKey);
      if (existing === undefined) {
        return {
          ok: false,
          reason: "CONFLICTING_SETTLEMENT",
          message: `Cannot retry settlement for unknown blueprint extraction usage attempt "${attemptId}".`,
        };
      }
      if (
        existing.operationKind !== "blueprint-extraction" ||
        existing.ownerProcessId !== this.ownerProcessId
      ) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message:
            "Foreign guard is not authorized to retry settlement for this blueprint extraction usage attempt.",
        };
      }
      if (
        existing.accountingState !== "reserved" &&
        existing.outcomeCategory !== "unsettled-after-abort" &&
        existing.transportState === "completed"
      ) {
        this.coordinator.releaseReservationOnSettlement(existing.attemptId, this.ownerProcessId);
        this.coordinator.markTransportCompleted(existing.attemptId, this.ownerProcessId);
        this.maybeClearRecoverableFaultAfterSettlement(existing);
        return { ok: true, record: existing };
      }
      return {
        ok: false,
        reason: "CONFLICTING_SETTLEMENT",
        message: `No retained pending settlement payload exists in this owner guard for blueprint extraction attempt "${attemptId}" (${existing.accountingState}/${existing.transportState}).`,
      };
    } catch {
      const faultMsg =
        "Unable to inspect durable settlement state in SQLite during blueprint reconciliation retry; accounting remains halted fail-closed.";
      this.coordinator.latchRecoverableAttemptFault(faultMsg, attemptId);
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  public getPendingSettlementSummary(attemptId: string): PendingBlueprintSettlementSummary | null {
    const pending = this.pendingSettlements.get(attemptId.toLowerCase());
    if (pending === undefined) {
      return null;
    }
    return {
      attemptId: pending.input.attemptId.toLowerCase(),
      stage: pending.stage,
      accountingState: pending.input.accountingState,
      measuredMicroMyr:
        pending.input.accountingState === "measured" ? pending.input.measuredMicroMyr : null,
      outcomeCategory: pending.input.outcomeCategory,
      persistedToSqlite: false,
    };
  }

  public recoverAbandonedReservations(
    isOwnerDead: (ownerProcessId: string) => boolean = (ownerId) =>
      isPriorOwnerProcessConfirmedDead(ownerId),
  ) {
    return this.ledger.recoverAbandonedReservations({
      currentOwnerProcessId: this.ownerProcessId,
      isOwnerProcessConfirmedDead: isOwnerDead,
      recoveredAt: this.now().toISOString(),
    });
  }

  public getAttempt(attemptId: string): UsageAttemptRecord | undefined {
    return this.ledger.get(attemptId);
  }

  public getMonthlySummary(
    accountingMonth: string = formatUtcAccountingMonth(this.now()),
  ): UsageAccountingSummary {
    return this.ledger.getMonthlySummary(accountingMonth);
  }

  public getRunSummary(runId: string): UsageAccountingSummary {
    return this.ledger.getBlueprintExtractionRunSummary(runId);
  }
}
