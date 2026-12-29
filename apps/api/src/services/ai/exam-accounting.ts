import type {
  ReserveExamUsageAttemptInput,
  ReserveExamUsageAttemptResult,
  UsageAccountingSummary,
} from "../../infrastructure/database/usage-ledger.js";
import {
  EducationalExpenditureGuard,
  type EducationalExpenditureGuardOptions,
  type EducationalGuardProfile,
} from "./educational-accounting.js";

export {
  getSharedEducationalExamExecutionCoordinator,
  type ClaimEducationalDispatchResult as ClaimEducationalExamDispatchResult,
  type CompleteEducationalTransportResult as CompleteEducationalExamTransportResult,
  type PendingEducationalSettlementSummary as PendingExamSettlementSummary,
  type ReserveEducationalExecutionInput as ReserveEducationalExamExecutionInput,
  type ReserveEducationalExecutionResult as ReserveEducationalExamExecutionResult,
  type SettleEducationalExecutionResult as SettleEducationalExamExecutionResult,
} from "./educational-accounting.js";

type EducationalOperationKind = "exam-generation" | "slide-generation";

export interface EducationalExamExpenditureGuardOptions extends EducationalExpenditureGuardOptions {
  readonly operationKind?: EducationalOperationKind;
}

const EXAM_GUARD_PROFILE: EducationalGuardProfile = {
  label: "educational",
  sentenceLabel: "Educational",
  activity: "educational examination",
  sentenceActivity: "Educational examination",
  localTransport: "educational examination transport",
  localSlot: "educational examination slot",
  retainedAttempt: "attempt",
  retryInspection: "reconciliation retry",
  retryRecoversLocalState: false,
};

/**
 * Expenditure guard for educational examination generation (`PF-05.4-B`) and, when selected through
 * `operationKind`, slide generation.
 */
export class EducationalExamExpenditureGuard extends EducationalExpenditureGuard<EducationalOperationKind> {
  constructor(options: EducationalExamExpenditureGuardOptions) {
    super(options, options.operationKind ?? "exam-generation", EXAM_GUARD_PROFILE);
  }

  protected reserveInLedger(
    input: Omit<ReserveExamUsageAttemptInput, "operationKind">,
  ): ReserveExamUsageAttemptResult {
    return this.ledger.reserveExamAttempt({ ...input, operationKind: this.operationKind });
  }

  public describeAnyDurableActiveTransportConflict(): string | null {
    try {
      const active = this.ledger.listActiveTransports();
      if (active.length === 0) {
        return null;
      }
      if (active.some((record) => record.operationKind === "vision")) {
        return "Another visual extraction transport is still durably active in SQLite; concurrent educational examination dispatch is refused until observed completion or audited operator recovery.";
      }
      if (active.some((record) => record.operationKind === "blueprint-extraction")) {
        return "Another blueprint extraction transport is still durably active in SQLite; concurrent educational examination dispatch is refused until observed completion or audited operator recovery.";
      }
      if (active.some((record) => record.operationKind === "exam-generation")) {
        return "Another educational examination transport is still durably active in SQLite; concurrent educational examination dispatch is refused until observed completion or audited operator recovery.";
      }
      return "Another live AI provider transport is still durably active in SQLite; concurrent educational examination dispatch is refused until observed completion or audited operator recovery.";
    } catch {
      return "Unable to inspect durable AI transport state in SQLite; concurrent educational examination dispatch is refused fail-closed.";
    }
  }

  public markTransportCompleted(attemptId: string): void {
    this.completeTransport(attemptId);
  }

  public getRunSummary(runId: string): UsageAccountingSummary {
    return this.ledger.getRunSummary(runId);
  }
}
