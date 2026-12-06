import { randomUUID } from "node:crypto";
import {
  UsageLedgerConflictError,
  type SettleUsageAttemptInput,
  type UsageAccountingSummary,
  type UsageAttemptModalityDetails,
  type UsageOutcomeCategory,
  type VisionUsageAttemptRecord,
  type VisionUsageLedgerRepository,
} from "../../../infrastructure/database/usage-ledger.js";
import { formatUtcAccountingMonth, VISION_EXPENDITURE_LIMITS } from "./pricing.js";

export function createVisionOwnerProcessId(pid: number = process.pid): string {
  return `pid:${pid}:${randomUUID()}`;
}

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

export interface VisionExpenditureGuardOptions {
  readonly ledger: VisionUsageLedgerRepository;
  /**
   * Operator-configured available local monthly expenditure cap in micro-MYR.
   * Must be within 1..30,000,000 (RM30) and reflect remaining external provider headroom.
   * Local ledger expenditure is NOT double-subtracted from this ceiling.
   */
  readonly availableMonthlyBudgetMicroMyr: number;
  readonly perDocumentCapMicroMyr?: number;
  readonly maxAttemptsPerDocument?: number;
  readonly ownerProcessId?: string;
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
        | "DUPLICATE_ATTEMPT_ID"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "DOCUMENT_BUDGET_EXCEEDED"
        | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED"
        | "ACCOUNTING_STORAGE_ERROR"
        | "ACCOUNTING_UNCERTAIN";
      readonly message: string;
    };

export type SettleVisionExecutionResult =
  | {
      readonly ok: true;
      readonly record: VisionUsageAttemptRecord;
    }
  | {
      readonly ok: false;
      readonly reason: "CONFLICTING_SETTLEMENT" | "SETTLEMENT_PERSISTENCE_FAILED";
      readonly message: string;
    };

/**
 * Transactional SQLite-backed expenditure guard enforcing:
 * - RM30/month (or lower operator-configured available headroom) UTC monthly cap
 * - RM2/document cumulative cap (independent of UTC month rollover)
 * - 20 potentially chargeable attempts/document cap
 * - 1 active local visual dispatch at a time
 * - Pre-dispatch durable reservation and idempotent measured/unknown-usage settlement
 * - Fail-closed halt whenever reservation durability or settlement persistence fails
 */
export class VisionExpenditureGuard {
  private readonly ledger: VisionUsageLedgerRepository;
  private readonly effectiveMonthlyCapMicroMyr: number;
  private readonly perDocumentCapMicroMyr: number;
  private readonly maxAttemptsPerDocument: number;
  private readonly ownerProcessId: string;
  private readonly now: () => Date;

  private activeAttemptId: string | null = null;
  private accountingFaulted = false;
  private faultReason: string | null = null;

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
    return this.accountingFaulted;
  }

  public getFaultReason(): string | null {
    return this.faultReason;
  }

  public hasActiveLocalDispatch(): boolean {
    return this.activeAttemptId !== null;
  }

  public getActiveAttemptId(): string | null {
    return this.activeAttemptId;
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
   * Fails closed and latches the guard unavailable if the underlying provider operation
   * cannot safely settle (e.g., abandoned promise or unrecoverable operational fault).
   */
  public latchAccountingFault(reason: string): void {
    this.accountingFaulted = true;
    this.faultReason = reason;
  }

  public reserveBeforeDispatch(input: ReserveVisionExecutionInput): ReserveVisionExecutionResult {
    if (this.accountingFaulted) {
      return {
        ok: false,
        reason: "ACCOUNTING_FAULTED",
        message: `Vision expenditure guard is halted due to unresolved accounting fault: ${this.faultReason ?? "unknown"}`,
      };
    }

    if (this.activeAttemptId !== null) {
      return {
        ok: false,
        reason: "CONCURRENT_LOCAL_REQUEST_ACTIVE",
        message: `Local visual extraction slot is already occupied by attempt "${this.activeAttemptId}".`,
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
      });

      if (!result.ok) {
        return {
          ok: false,
          reason: result.reason,
          message: result.message,
        };
      }

      this.activeAttemptId = result.record.attemptId;
      return {
        ok: true,
        record: result.record,
        monthlyCommittedAfterMicroMyr: result.monthlyCommittedAfterMicroMyr,
        documentCommittedAfterMicroMyr: result.documentCommittedAfterMicroMyr,
        documentAttemptsAfter: result.documentAttemptsAfter,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // Verify whether the reservation rolled back cleanly or ended in an uncertain state.
      try {
        const persisted = this.ledger.get(input.attemptId);
        if (persisted === undefined) {
          return {
            ok: false,
            reason: "ACCOUNTING_STORAGE_ERROR",
            message: `Expenditure reservation rolled back before dispatch: ${detail}`,
          };
        }
        // Row exists despite error -> uncertain reservation outcome; fail closed!
        this.latchAccountingFault(
          `Reservation outcome for attempt "${input.attemptId}" is uncertain after database error (${detail}).`,
        );
        return {
          ok: false,
          reason: "ACCOUNTING_UNCERTAIN",
          message: this.faultReason!,
        };
      } catch (probeError) {
        const probeDetail = probeError instanceof Error ? probeError.message : String(probeError);
        this.latchAccountingFault(
          `Unable to verify expenditure reservation state for attempt "${input.attemptId}" (${detail}; verify error: ${probeDetail}).`,
        );
        return {
          ok: false,
          reason: "ACCOUNTING_UNCERTAIN",
          message: this.faultReason!,
        };
      }
    }
  }

  public markDispatched(attemptId: string): VisionUsageAttemptRecord {
    if (this.activeAttemptId?.toLowerCase() !== attemptId.toLowerCase()) {
      throw new Error(
        `Cannot mark attempt "${attemptId}" dispatched without holding its active local reservation.`,
      );
    }
    return this.ledger.markAttemptDispatched(attemptId, this.now().toISOString());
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
      settledAt,
    };

    try {
      const record = this.ledger.settleAttempt(payload);
      if (this.activeAttemptId?.toLowerCase() === record.attemptId.toLowerCase()) {
        this.activeAttemptId = null;
      }
      return { ok: true, record };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (error instanceof UsageLedgerConflictError) {
        return {
          ok: false,
          reason: "CONFLICTING_SETTLEMENT",
          message: detail,
        };
      }
      this.latchAccountingFault(
        `Failed to persist settlement for attempt "${input.attemptId}": ${detail}`,
      );
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message: this.faultReason!,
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
