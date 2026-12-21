import { randomUUID } from "node:crypto";
import {
  UsageLedgerConflictError,
  UsageLedgerDispatchRefusedError,
  UsageLedgerOwnershipError,
  type ClaimAttemptDispatchRefusalReason,
  type ReconcileExceptionalFaultInput,
  type ReconcileLateUnsettledAndCompleteTransportInput,
  type RecoverAbandonedActiveTransportInput,
  type SettleAndCompleteAttemptTransportInput,
  type SettleUsageAttemptInput,
  type UsageAccountingSummary,
  type UsageAttemptModalityDetails,
  type UsageOutcomeCategory,
  type VisionFaultReconciliationRecord,
  type VisionUsageAttemptRecord,
  type VisionUsageLedgerRepository,
} from "../../../infrastructure/database/usage-ledger.js";
import { formatUtcAccountingMonth, VISION_EXPENDITURE_LIMITS } from "./pricing.js";

export function createExecutionOwnerProcessId(pid: number = process.pid): string {
  return `pid:${pid}:${randomUUID()}`;
}

export const createVisionOwnerProcessId = createExecutionOwnerProcessId;

export function parsePidFromOwnerProcessId(ownerProcessId: string): number | null {
  const match = /^pid:([1-9]\d*):[0-9a-f-]{36}$/i.exec(ownerProcessId);
  if (!match) {
    return null;
  }
  const pid = Number.parseInt(match[1]!, 10);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

/**
 * Conservatively determines whether a prior owning process is confirmed dead via OS signal 0.
 * Returns true ONLY when the OS confirms ESRCH (no such process) for a different PID.
 * Never infers process death from wall-clock elapsed time.
 */
export function isPriorOwnerProcessConfirmedDead(
  ownerProcessId: string,
  currentPid: number = process.pid,
): boolean {
  const pid = parsePidFromOwnerProcessId(ownerProcessId);
  if (pid === null || pid === currentPid) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
    return code === "ESRCH";
  }
}

interface OwnedSlotToken {
  readonly attemptId: string;
  readonly ownerProcessId: string;
}

/**
 * Process-local shared coordination boundary keyed by SQLite storage identity.
 *
 * Separates:
 * 1. `activeReservation` — in-progress reserve/settle lifecycle for one attempt.
 * 2. `activeTransport` — actual underlying SDK network transport lifetime (NOT released merely
 *    because a caller cancels, a local deadline expires, or accounting settles).
 * 3. `accountingFaulted` — fail-closed latch shared across replacement guards/providers whenever
 *    accounting durability or representability is compromised.
 *
 * Guarantee scope: enforces single active visual dispatch and shared fail-closed fault retention
 * across all guard and provider instances inside the same Node.js application process sharing a
 * local SQLite database. Cross-connection / cross-process expenditure caps and owner-qualified
 * mutations are enforced transactionally by SQLite `BEGIN IMMEDIATE` (not a cross-host coordinator).
 */
export class VisionExecutionCoordinator {
  private activeReservation: OwnedSlotToken | null = null;
  private activeTransport: OwnedSlotToken | null = null;
  private accountingFaulted = false;
  private faultReason: string | null = null;
  private recoverableFaultAttemptId: string | null = null;

  public isFaulted(): boolean {
    return this.accountingFaulted;
  }

  public getFaultReason(): string | null {
    return this.faultReason;
  }

  public latchAccountingFault(reason: string): void {
    this.accountingFaulted = true;
    this.faultReason = reason;
    this.recoverableFaultAttemptId = null;
  }

  /**
   * Latches a local accounting fault associated specifically with one attempt's transient
   * settlement or interim-write persistence failure (`PF062B-02`). If a permanent fault or a
   * fault from a different attempt is already latched, escalates to permanent fail-closed.
   */
  public latchRecoverableAttemptFault(reason: string, attemptId: string): void {
    const normalizedId = attemptId.toLowerCase();
    if (!this.accountingFaulted) {
      this.accountingFaulted = true;
      this.faultReason = reason;
      this.recoverableFaultAttemptId = normalizedId;
      return;
    }
    this.faultReason = reason;
    if (this.recoverableFaultAttemptId !== normalizedId) {
      this.recoverableFaultAttemptId = null;
    }
  }

  /**
   * Clears the local accounting fault latch ONLY when it was exclusively latched as a recoverable
   * persistence fault for `attemptId` and that exact attempt has now committed cleanly to SQLite.
   */
  public clearRecoverableAttemptFault(attemptId: string): boolean {
    const normalizedId = attemptId.toLowerCase();
    if (this.accountingFaulted && this.recoverableFaultAttemptId === normalizedId) {
      this.accountingFaulted = false;
      this.faultReason = null;
      this.recoverableFaultAttemptId = null;
      return true;
    }
    return false;
  }

  public hasActiveReservation(): boolean {
    return this.activeReservation !== null;
  }

  public hasActiveTransport(): boolean {
    return this.activeTransport !== null;
  }

  public hasActiveExecution(): boolean {
    return this.activeReservation !== null || this.activeTransport !== null;
  }

  public getActiveAttemptId(): string | null {
    return this.activeReservation?.attemptId ?? this.activeTransport?.attemptId ?? null;
  }

  public tryBeginReservation(attemptId: string, ownerProcessId: string): boolean {
    if (
      this.accountingFaulted ||
      this.activeReservation !== null ||
      this.activeTransport !== null
    ) {
      return false;
    }
    this.activeReservation = {
      attemptId: attemptId.toLowerCase(),
      ownerProcessId,
    };
    return true;
  }

  public releaseUncommittedReservation(attemptId: string, ownerProcessId: string): void {
    if (
      this.activeReservation !== null &&
      this.activeReservation.attemptId === attemptId.toLowerCase() &&
      this.activeReservation.ownerProcessId === ownerProcessId
    ) {
      this.activeReservation = null;
    }
  }

  public isReservationOwnedBy(attemptId: string, ownerProcessId: string): boolean {
    return (
      this.activeReservation !== null &&
      this.activeReservation.attemptId === attemptId.toLowerCase() &&
      this.activeReservation.ownerProcessId === ownerProcessId
    );
  }

  public markTransportStarted(attemptId: string, ownerProcessId: string): void {
    const normalizedId = attemptId.toLowerCase();
    if (!this.isReservationOwnedBy(normalizedId, ownerProcessId)) {
      throw new UsageLedgerOwnershipError(
        "Cannot start provider transport without owning the active shared reservation.",
      );
    }
    if (this.activeTransport !== null) {
      throw new UsageLedgerConflictError(
        "Cannot start provider transport while another underlying transport remains active.",
      );
    }
    this.activeTransport = { attemptId: normalizedId, ownerProcessId };
  }

  public releaseReservationOnSettlement(attemptId: string, ownerProcessId: string): void {
    const normalizedId = attemptId.toLowerCase();
    if (
      this.activeReservation !== null &&
      this.activeReservation.attemptId === normalizedId &&
      this.activeReservation.ownerProcessId === ownerProcessId
    ) {
      this.activeReservation = null;
    }
  }

  public markTransportCompleted(attemptId: string, ownerProcessId: string): void {
    const normalizedId = attemptId.toLowerCase();
    if (
      this.activeTransport !== null &&
      this.activeTransport.attemptId === normalizedId &&
      this.activeTransport.ownerProcessId === ownerProcessId
    ) {
      this.activeTransport = null;
    }
  }
}

const SHARED_COORDINATORS_BY_STORAGE = new Map<string, VisionExecutionCoordinator>();

/**
 * Returns the process-wide shared execution coordinator for a given SQLite database identity,
 * ensuring multiple or replacement guards/providers targeting the same local database share one
 * active dispatch slot and one fail-closed accounting fault state.
 */
export function getSharedVisionExecutionCoordinator(
  storageIdentity: string,
): VisionExecutionCoordinator {
  let existing = SHARED_COORDINATORS_BY_STORAGE.get(storageIdentity);
  if (existing === undefined) {
    existing = new VisionExecutionCoordinator();
    SHARED_COORDINATORS_BY_STORAGE.set(storageIdentity, existing);
  }
  return existing;
}

export interface VisionExpenditureGuardOptions {
  readonly ledger: VisionUsageLedgerRepository;
  /**
   * Operator-configured **total authorized funded monthly expenditure ceiling** in micro-MYR
   * (`1..30,000,000` / RM30 max) for the current UTC month — NOT incremental remaining headroom.
   *
   * Participates in the shared application-wide UTC monthly ledger alongside educational
   * generation and converges to the stricter cap in `ai_monthly_expenditure_policy`. Remaining
   * local ledger headroom equals `min(this ceiling, persisted policy) - existing UTC-month commitments`.
   */
  readonly availableMonthlyBudgetMicroMyr: number;
  readonly perDocumentCapMicroMyr?: number;
  readonly maxAttemptsPerDocument?: number;
  readonly ownerProcessId?: string;
  /**
   * Optional explicit coordinator override (primarily for isolated multi-process simulation tests).
   * Defaults to the process-wide shared coordinator keyed by `ledger.storageIdentity`.
   */
  readonly coordinator?: VisionExecutionCoordinator;
  readonly now?: () => Date;
}

export interface ReserveVisionExecutionInput {
  readonly attemptId: string;
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly regionId: string;
  readonly visualAssetId: string;
  readonly requestedModel: string;
  readonly promptVersion: string;
  readonly responseSchemaVersion: string;
  readonly pricingVersion: string;
  readonly usdToMyrRate: number;
  readonly reservedMicroMyr: number;
}

export type ReserveVisionExecutionResult =
  | {
      readonly ok: true;
      readonly record: VisionUsageAttemptRecord;
      readonly monthlyCommittedAfterMicroMyr: number;
      readonly documentCommittedAfterMicroMyr: number;
      readonly documentAttemptsAfter: number;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "ACCOUNTING_FAULTED"
        | "CONCURRENT_LOCAL_REQUEST_ACTIVE"
        | "CONCURRENT_OPERATION_ACTIVE"
        | "DUPLICATE_ATTEMPT_ID"
        | "JOB_OPERATION_MISMATCH"
        | "JOB_SOURCE_MISMATCH"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "DOCUMENT_BUDGET_EXCEEDED"
        | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED"
        | "ACCOUNTING_STORAGE_ERROR"
        | "ACCOUNTING_UNCERTAIN";
      readonly message: string;
    };

export type ClaimVisionDispatchResult =
  | {
      readonly ok: true;
      readonly record: VisionUsageAttemptRecord;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "ACCOUNTING_FAULTED"
        | "ACCOUNTING_MONTH_ROLLOVER"
        | "CONCURRENT_OPERATION_ACTIVE"
        | "JOB_OPERATION_MISMATCH"
        | "JOB_SOURCE_MISMATCH"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "DOCUMENT_BUDGET_EXCEEDED"
        | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED"
        | "UNAUTHORIZED_OWNER"
        | "CONFLICTING_DISPATCH"
        | "SETTLEMENT_PERSISTENCE_FAILED"
        | "ACCOUNTING_UNCERTAIN";
      readonly message: string;
      readonly record: VisionUsageAttemptRecord | null;
    };

export type SettleVisionExecutionResult =
  | {
      readonly ok: true;
      readonly record: VisionUsageAttemptRecord;
    }
  | {
      readonly ok: false;
      readonly reason:
        "UNAUTHORIZED_OWNER" | "CONFLICTING_SETTLEMENT" | "SETTLEMENT_PERSISTENCE_FAILED";
      readonly message: string;
    };

export type GuardVisionAtomicSettleInput =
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
    };

export interface PendingVisionSettlementSummary {
  readonly attemptId: string;
  readonly stage: "normal-settlement" | "late-reconciliation";
  readonly accountingState: "measured" | "unknown-potentially-chargeable";
  readonly measuredMicroMyr: number | null;
  readonly outcomeCategory: UsageOutcomeCategory;
  /** Explicitly false while SQLite persistence has not succeeded. */
  readonly persistedToSqlite: false;
}

interface PendingVisionSettlement {
  readonly stage: "normal-settlement" | "late-reconciliation";
  readonly input: GuardVisionAtomicSettleInput;
}

/**
 * Transactional SQLite-backed expenditure guard enforcing:
 * - RM30/month (or lower operator-configured total authorized funded monthly ceiling) UTC monthly cap
 * - RM2/document cumulative cap (independent of UTC month rollover)
 * - 20 potentially chargeable attempts/document cap
 * - Durable 1:1 job-to-prospective-source identity binding
 * - Process-wide shared single active visual dispatch slot & underlying transport ownership
 * - Owner-qualified pre-dispatch reservation, single-use dispatch claim, and idempotent settlement
 * - Shared fail-closed fault latch across replacement guards/providers
 */
export class VisionExpenditureGuard {
  private readonly ledger: VisionUsageLedgerRepository;
  private readonly coordinator: VisionExecutionCoordinator;
  private readonly effectiveMonthlyCapMicroMyr: number;
  private readonly perDocumentCapMicroMyr: number;
  private readonly maxAttemptsPerDocument: number;
  private readonly ownerProcessId: string;
  private readonly now: () => Date;
  private readonly pendingSettlements = new Map<string, PendingVisionSettlement>();

  constructor(options: VisionExpenditureGuardOptions) {
    if (
      !Number.isSafeInteger(options.availableMonthlyBudgetMicroMyr) ||
      options.availableMonthlyBudgetMicroMyr < 1 ||
      options.availableMonthlyBudgetMicroMyr >
        VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr
    ) {
      throw new RangeError(
        `availableMonthlyBudgetMicroMyr (${String(options.availableMonthlyBudgetMicroMyr)}) must be an integer between 1 and ${VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr}.`,
      );
    }

    const perDocCap =
      options.perDocumentCapMicroMyr ?? VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr;
    if (
      !Number.isSafeInteger(perDocCap) ||
      perDocCap < 1 ||
      perDocCap > VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr
    ) {
      throw new RangeError(
        `perDocumentCapMicroMyr (${String(perDocCap)}) must be an integer between 1 and ${VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr}.`,
      );
    }

    const maxAttempts =
      options.maxAttemptsPerDocument ?? VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument;
    if (
      !Number.isSafeInteger(maxAttempts) ||
      maxAttempts < 1 ||
      maxAttempts > VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument
    ) {
      throw new RangeError(
        `maxAttemptsPerDocument (${String(maxAttempts)}) must be an integer between 1 and ${VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument}.`,
      );
    }

    this.ledger = options.ledger;
    this.coordinator =
      options.coordinator ?? getSharedVisionExecutionCoordinator(options.ledger.storageIdentity);
    this.effectiveMonthlyCapMicroMyr = options.availableMonthlyBudgetMicroMyr;
    this.perDocumentCapMicroMyr = perDocCap;
    this.maxAttemptsPerDocument = maxAttempts;
    this.ownerProcessId = options.ownerProcessId ?? createVisionOwnerProcessId();
    this.now = options.now ?? (() => new Date());
  }

  public getOwnerProcessId(): string {
    return this.ownerProcessId;
  }

  public isFaulted(): boolean {
    if (this.coordinator.isFaulted()) {
      return true;
    }
    try {
      return (
        this.ledger.hasUnresolvedExceptionalFault() || this.ledger.hasUnsettledActiveExamTransport()
      );
    } catch {
      // Fail closed if durable fault inspection cannot access SQLite.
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
        return `Vision expenditure accounting is halted due to ${faults.length} unresolved exceptional accounting fault(s) in SQLite pending operator reconciliation.`;
      }
      if (this.ledger.hasUnsettledActiveExamTransport()) {
        return "AI expenditure accounting is halted across live operations while an educational examination attempt has an unsettled active transport pending reconciliation or audited recovery.";
      }
      return null;
    } catch {
      return "Unable to inspect durable vision accounting fault state in SQLite; accounting halted fail-closed.";
    }
  }

  public listUnresolvedExceptionalFaults(): readonly VisionUsageAttemptRecord[] {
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

  public hasActiveLocalDispatch(): boolean {
    return this.coordinator.hasActiveExecution();
  }

  public hasActiveTransport(): boolean {
    return this.coordinator.hasActiveTransport();
  }

  public getActiveAttemptId(): string | null {
    return this.coordinator.getActiveAttemptId();
  }

  public getLimits() {
    return {
      effectiveMonthlyCapMicroMyr: this.effectiveMonthlyCapMicroMyr,
      perDocumentCapMicroMyr: this.perDocumentCapMicroMyr,
      maxAttemptsPerDocument: this.maxAttemptsPerDocument,
      maxConcurrentLocalRequests: VISION_EXPENDITURE_LIMITS.maxConcurrentLocalRequests,
    };
  }

  /**
   * Fails closed and latches the shared coordinator unavailable across all guard/provider instances
   * sharing this database whenever accounting durability or representability is compromised.
   */
  public latchAccountingFault(reason: string): void {
    this.coordinator.latchAccountingFault(reason);
  }

  public reserveBeforeDispatch(input: ReserveVisionExecutionInput): ReserveVisionExecutionResult {
    if (this.coordinator.isFaulted()) {
      return {
        ok: false,
        reason: "ACCOUNTING_FAULTED",
        message: `Vision expenditure guard is halted due to an unresolved accounting fault: ${this.coordinator.getFaultReason() ?? "accounting halted"}`,
      };
    }

    if (!this.coordinator.tryBeginReservation(input.attemptId, this.ownerProcessId)) {
      const activeId = this.coordinator.getActiveAttemptId();
      return {
        ok: false,
        reason: "CONCURRENT_LOCAL_REQUEST_ACTIVE",
        message: this.coordinator.hasActiveTransport()
          ? `Shared local visual extraction transport is still active for attempt "${activeId ?? "unknown"}".`
          : `Shared local visual extraction slot is already occupied by attempt "${activeId ?? "unknown"}".`,
      };
    }

    const nowDate = this.now();
    const accountingMonth = formatUtcAccountingMonth(nowDate);
    const createdAt = nowDate.toISOString();

    try {
      const result = this.ledger.reserveAttempt({
        attemptId: input.attemptId,
        jobId: input.jobId,
        prospectiveSourceId: input.prospectiveSourceId,
        regionId: input.regionId,
        visualAssetId: input.visualAssetId,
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
          perDocumentCapMicroMyr: this.perDocumentCapMicroMyr,
          maxAttemptsPerDocument: this.maxAttemptsPerDocument,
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
        documentCommittedAfterMicroMyr: result.documentCommittedAfterMicroMyr,
        documentAttemptsAfter: result.documentAttemptsAfter,
      };
    } catch {
      // Verify whether the reservation rolled back cleanly or ended in an uncertain state.
      try {
        const persisted = this.ledger.get(input.attemptId);
        if (persisted === undefined) {
          this.coordinator.releaseUncommittedReservation(input.attemptId, this.ownerProcessId);
          return {
            ok: false,
            reason: "ACCOUNTING_STORAGE_ERROR",
            message:
              "Expenditure reservation rolled back due to a local storage error before dispatch.",
          };
        }
        // Row exists despite error -> uncertain reservation outcome; fail closed on shared coordinator!
        this.coordinator.releaseUncommittedReservation(input.attemptId, this.ownerProcessId);
        const uncertainMsg =
          "Expenditure reservation outcome is uncertain after a local database error; vision accounting halted fail-closed.";
        this.latchAccountingFault(uncertainMsg);
        return {
          ok: false,
          reason: "ACCOUNTING_UNCERTAIN",
          message: uncertainMsg,
        };
      } catch {
        this.coordinator.releaseUncommittedReservation(input.attemptId, this.ownerProcessId);
        const uncertainMsg =
          "Unable to verify expenditure reservation durability after a local database error; vision accounting halted fail-closed.";
        this.latchAccountingFault(uncertainMsg);
        return {
          ok: false,
          reason: "ACCOUNTING_UNCERTAIN",
          message: uncertainMsg,
        };
      }
    }
  }

  /**
   * Owner-qualified single-use dispatch claim that atomically revalidates durable exceptional
   * accounting faults, reconciled document/monthly expenditure caps (using this guard's trusted
   * immutable limits without double-counting the pending reservation), attempt limits, and 1:1
   * job/source identity before stamping `dispatched_at`.
   *
   * On refusal BEFORE dispatch authorization (`dispatched_at` confirmed `NULL`):
   * - Releases the confirmed-undispatched reservation in its own committed `settleAttempt()`
   *   transaction (`accounting_state = 'confirmed-not-dispatched'`, `effective_micro_myr = 0`,
   *   `outcome_category = 'refused-before-dispatch'`).
   * - Releases local reservation ownership safely without acquiring transport ownership.
   *
   * On uncertain storage/transaction failure:
   * - NEVER releases as `confirmed-not-dispatched` (dispatch state cannot be proven).
   * - Latches fail-closed accounting fault and preserves conservative accounting.
   */
  public claimDispatch(
    attemptId: string,
    options?: { readonly trackTransport?: boolean },
  ): ClaimVisionDispatchResult {
    if (!this.coordinator.isReservationOwnedBy(attemptId, this.ownerProcessId)) {
      return {
        ok: false,
        reason: "UNAUTHORIZED_OWNER",
        message: `Cannot claim dispatch for attempt "${attemptId}" without owning its active shared reservation.`,
        record: null,
      };
    }

    const releaseRefusedBeforeDispatch = (
      refusalReason:
        | "ACCOUNTING_FAULTED"
        | "ACCOUNTING_MONTH_ROLLOVER"
        | "CONCURRENT_OPERATION_ACTIVE"
        | "JOB_OPERATION_MISMATCH"
        | "JOB_SOURCE_MISMATCH"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "DOCUMENT_BUDGET_EXCEEDED"
        | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED",
      refusalMessage: string,
    ): ClaimVisionDispatchResult => {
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
      const faultMessage = `Vision expenditure guard is halted due to an unresolved accounting fault: ${this.coordinator.getFaultReason() ?? "accounting halted"}`;
      return releaseRefusedBeforeDispatch("ACCOUNTING_FAULTED", faultMessage);
    }

    let claimed: ReturnType<VisionUsageLedgerRepository["claimAttemptDispatch"]>;
    try {
      claimed = this.ledger.claimAttemptDispatch({
        attemptId,
        ownerProcessId: this.ownerProcessId,
        dispatchedAt: this.now().toISOString(),
        expectedOperationKind: "vision",
        limits: {
          effectiveMonthlyCapMicroMyr: this.effectiveMonthlyCapMicroMyr,
          perDocumentCapMicroMyr: this.perDocumentCapMicroMyr,
          maxAttemptsPerDocument: this.maxAttemptsPerDocument,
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
        "Unable to confirm exclusive dispatch-claim outcome due to a local database error; conservative expenditure reservation preserved and vision accounting halted fail-closed.";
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
        claimed.reason === "AUTHORIZATION_ALREADY_CONSUMED" ||
        claimed.reason === "AUTHORIZATION_BINDING_MISMATCH" ||
        claimed.reason === "SOURCE_AUTHORITY_INVALID" ||
        claimed.reason === "RUN_BUDGET_EXCEEDED" ||
        claimed.reason === "RUN_ATTEMPT_LIMIT_EXCEEDED"
      ) {
        // Legacy pre-v5 reservation without trustworthy recorded limits (or unexpected run-limit
        // refusal on vision): fail closed and preserve conservative reservation state rather than
        // releasing as confirmed-not-dispatched.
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
        // Dispatch stamp already committed in SQLite -> NEVER release as confirmed-not-dispatched!
        const uncertainMsg =
          "Unable to acquire local transport tracking after dispatch claim committed; conservative expenditure reservation preserved and vision accounting halted fail-closed.";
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

  /**
   * Throwing wrapper around `claimDispatch()` preserving compatibility with callers expecting
   * exceptions on unauthorized, duplicate, or refused dispatch claims. On refusal, the confirmed-
   * undispatched release has already committed in its own transaction before throwing.
   */
  public markDispatched(
    attemptId: string,
    options?: { readonly trackTransport?: boolean },
  ): VisionUsageAttemptRecord {
    const claimed = this.claimDispatch(attemptId, options);
    if (claimed.ok) {
      return claimed.record;
    }
    if (claimed.reason === "UNAUTHORIZED_OWNER") {
      throw new UsageLedgerOwnershipError(claimed.message);
    }
    if (
      claimed.reason === "ACCOUNTING_FAULTED" ||
      claimed.reason === "ACCOUNTING_MONTH_ROLLOVER" ||
      claimed.reason === "CONCURRENT_OPERATION_ACTIVE" ||
      claimed.reason === "JOB_OPERATION_MISMATCH" ||
      claimed.reason === "JOB_SOURCE_MISMATCH" ||
      claimed.reason === "MONTHLY_BUDGET_EXCEEDED" ||
      claimed.reason === "DOCUMENT_BUDGET_EXCEEDED" ||
      claimed.reason === "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED"
    ) {
      const repoReason: ClaimAttemptDispatchRefusalReason =
        claimed.reason === "ACCOUNTING_FAULTED" ? "DURABLE_ACCOUNTING_FAULT" : claimed.reason;
      throw new UsageLedgerDispatchRefusedError(repoReason, claimed.message);
    }
    if (claimed.reason === "CONFLICTING_DISPATCH") {
      throw new UsageLedgerConflictError(claimed.message);
    }
    throw new Error(claimed.message);
  }

  /**
   * Releases local underlying transport ownership ONLY when durable SQLite accounting is already
   * settled/completed (never bypasses unresolved `'reserved'` or `'unsettled-after-abort'`
   * reconciliation).
   */
  public markTransportCompleted(attemptId: string): void {
    try {
      const existing = this.ledger.get(attemptId);
      if (
        existing !== undefined &&
        existing.operationKind === "vision" &&
        existing.ownerProcessId === this.ownerProcessId &&
        existing.transportState === "active"
      ) {
        if (
          existing.accountingState === "reserved" ||
          existing.outcomeCategory === "unsettled-after-abort"
        ) {
          // NEVER release local or durable transport ownership while accounting is unresolved!
          return;
        }
        this.ledger.completeAttemptTransport({
          attemptId,
          ownerProcessId: this.ownerProcessId,
          completedAt: this.now().toISOString(),
          expectedOperationKind: "vision",
        });
      }
      this.coordinator.markTransportCompleted(attemptId, this.ownerProcessId);
    } catch {
      // Fail closed: keep transport ownership held if SQLite verification/completion fails.
    }
  }

  /**
   * Atomically commits vision financial settlement AND releases durable + local transport ownership
   * inside one SQLite `BEGIN IMMEDIATE` transaction (`OBS-54-03C`).
   *
   * On SQLite persistence failure:
   * - Retains durable `transport_state = 'active'` and local `activeTransport` ownership.
   * - Latches local fail-closed accounting fault.
   * - Retains the unpersisted settlement payload for owner-qualified idempotent `retryPendingSettlement()`.
   */
  public settleAttemptAndCompleteTransport(
    input: GuardVisionAtomicSettleInput,
  ): SettleVisionExecutionResult {
    const attemptKey = input.attemptId.toLowerCase();
    const settledAt = this.now().toISOString();
    const payload: SettleAndCompleteAttemptTransportInput = {
      ...input,
      ownerProcessId: this.ownerProcessId,
      expectedOperationKind: "vision",
      settledAt,
      transportCompletedAt: settledAt,
    };

    try {
      const record = this.ledger.settleAttemptAndCompleteTransport(payload);
      this.pendingSettlements.delete(attemptKey);
      this.coordinator.releaseReservationOnSettlement(record.attemptId, this.ownerProcessId);
      this.coordinator.markTransportCompleted(record.attemptId, this.ownerProcessId);
      return { ok: true, record };
    } catch (error) {
      if (error instanceof UsageLedgerOwnershipError) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message: "Foreign guard is not authorized to settle or release this usage attempt.",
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
      this.coordinator.releaseReservationOnSettlement(input.attemptId, this.ownerProcessId);
      const faultMsg =
        "Failed to persist vision expenditure settlement in SQLite; durable transport exclusion retained and vision accounting halted fail-closed.";
      this.latchAccountingFault(faultMsg);
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  /**
   * Atomically reconciles late post-grace vision usage (measured expenditure, unrepresentable-usage
   * exceptional halt, or conservative reserve retention) AND releases durable + local transport
   * ownership inside ONE SQLite `BEGIN IMMEDIATE` transaction (`OBS-54-03C`).
   *
   * On SQLite persistence failure:
   * - Rolls back cleanly so `outcome_category = 'unsettled-after-abort'`, recorded conservative
   *   commitment, and `transport_state = 'active'` remain durably persisted across connections and restarts.
   * - Retains local `activeTransport` and latches fail-closed accounting fault.
   * - Retains the unpersisted observation for owner-qualified idempotent `retryPendingSettlement()`.
   */
  public reconcileLateUnsettledAttemptAndCompleteTransport(
    input: GuardVisionAtomicSettleInput,
  ): SettleVisionExecutionResult {
    const attemptKey = input.attemptId.toLowerCase();
    const settledAt = this.now().toISOString();
    const payload: ReconcileLateUnsettledAndCompleteTransportInput = {
      ...input,
      ownerProcessId: this.ownerProcessId,
      expectedOperationKind: "vision",
      settledAt,
      transportCompletedAt: settledAt,
    };

    try {
      const record = this.ledger.reconcileLateUnsettledAttemptAndCompleteTransport(payload);
      this.pendingSettlements.delete(attemptKey);
      this.coordinator.markTransportCompleted(record.attemptId, this.ownerProcessId);
      return { ok: true, record };
    } catch (error) {
      if (error instanceof UsageLedgerOwnershipError) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message: "Foreign guard is not authorized to reconcile this late vision usage attempt.",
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
        "Failed to persist late vision expenditure settlement in SQLite; durable transport exclusion retained and vision accounting halted fail-closed.";
      this.latchAccountingFault(faultMsg);
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  /**
   * Owner-qualified, idempotent retry of a previously failed durable vision settlement or late
   * usage reconciliation without issuing another provider request (`OBS-54-03C`).
   */
  public retryPendingSettlement(attemptId: string): SettleVisionExecutionResult {
    const attemptKey = attemptId.toLowerCase();
    const pending = this.pendingSettlements.get(attemptKey);
    if (pending !== undefined) {
      let useLateReconcile = pending.stage === "late-reconciliation";
      if (!useLateReconcile) {
        try {
          const current = this.ledger.get(attemptKey);
          if (
            current !== undefined &&
            current.accountingState === "unknown-potentially-chargeable" &&
            current.outcomeCategory === "unsettled-after-abort"
          ) {
            useLateReconcile = true;
          }
        } catch {
          // Proceed with original stage so persistence error is reported fail-closed.
        }
      }
      return useLateReconcile
        ? this.reconcileLateUnsettledAttemptAndCompleteTransport(pending.input)
        : this.settleAttemptAndCompleteTransport(pending.input);
    }

    try {
      const existing = this.ledger.get(attemptKey);
      if (existing === undefined) {
        return {
          ok: false,
          reason: "CONFLICTING_SETTLEMENT",
          message: `Cannot retry settlement for unknown vision usage attempt "${attemptId}".`,
        };
      }
      if (existing.operationKind !== "vision" || existing.ownerProcessId !== this.ownerProcessId) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message:
            "Foreign guard is not authorized to retry settlement for this vision usage attempt.",
        };
      }
      if (
        existing.accountingState !== "reserved" &&
        existing.outcomeCategory !== "unsettled-after-abort" &&
        existing.transportState === "completed"
      ) {
        return { ok: true, record: existing };
      }
      return {
        ok: false,
        reason: "CONFLICTING_SETTLEMENT",
        message: `No retained pending settlement payload exists in this owner guard for vision attempt "${attemptId}" (${existing.accountingState}/${existing.transportState}).`,
      };
    } catch {
      const faultMsg =
        "Unable to inspect durable vision settlement state in SQLite during reconciliation retry; accounting remains halted fail-closed.";
      this.latchAccountingFault(faultMsg);
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  public getPendingSettlementSummary(attemptId: string): PendingVisionSettlementSummary | null {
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

  public recoverAbandonedActiveTransport(
    input: Omit<
      RecoverAbandonedActiveTransportInput,
      "currentOwnerProcessId" | "isOwnerProcessConfirmedDead" | "recoveredAt"
    > & {
      readonly isOwnerProcessConfirmedDead?: (ownerProcessId: string) => boolean;
    },
  ): VisionUsageAttemptRecord {
    const attemptKey = input.attemptId.toLowerCase();
    if (
      input.unsettledAccountingAction === "confirm-usage-unavailable-and-preserve-reserve" &&
      this.pendingSettlements.has(attemptKey)
    ) {
      throw new UsageLedgerConflictError(
        `Cannot apply "confirm-usage-unavailable-and-preserve-reserve" to vision attempt "${input.attemptId}" because known unpersisted provider usage is retained in memory; use retryPendingSettlement() or "retain-exceptional-halt".`,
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

  public settleAttempt(
    input:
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
        },
  ): SettleVisionExecutionResult {
    const settledAt = this.now().toISOString();
    const payload: SettleUsageAttemptInput = {
      ...input,
      ownerProcessId: this.ownerProcessId,
      expectedOperationKind: "vision",
      settledAt,
    };

    try {
      const record = this.ledger.settleAttempt(payload);
      // Releases ONLY reservation lifecycle slot; activeTransport stays held until markTransportCompleted()!
      this.coordinator.releaseReservationOnSettlement(record.attemptId, this.ownerProcessId);
      return { ok: true, record };
    } catch (error) {
      if (error instanceof UsageLedgerOwnershipError) {
        return {
          ok: false,
          reason: "UNAUTHORIZED_OWNER",
          message: "Foreign guard is not authorized to settle or release this usage attempt.",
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
        "Failed to persist expenditure settlement in SQLite; vision accounting halted fail-closed.";
      this.latchAccountingFault(faultMsg);
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: faultMsg,
      };
    }
  }

  /**
   * Conservative startup recovery: transitions leftover `'reserved'` rows belonging to
   * confirmed-terminated prior processes into `'unknown-potentially-chargeable'` while keeping
   * their original `reservedMicroMyr` committed.
   */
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

  public getAttempt(attemptId: string): VisionUsageAttemptRecord | undefined {
    return this.ledger.get(attemptId);
  }

  public getMonthlySummary(
    accountingMonth: string = formatUtcAccountingMonth(this.now()),
  ): UsageAccountingSummary {
    return this.ledger.getMonthlySummary(accountingMonth);
  }

  public getDocumentSummary(prospectiveSourceId: string): UsageAccountingSummary {
    return this.ledger.getDocumentSummary(prospectiveSourceId);
  }

  public associateFinalizedSource(prospectiveSourceId: string, finalizedSourceId: string): number {
    return this.ledger.associateFinalizedSource(prospectiveSourceId, finalizedSourceId);
  }
}
