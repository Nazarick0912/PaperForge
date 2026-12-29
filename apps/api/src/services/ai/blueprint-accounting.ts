import type {
  ReserveBlueprintExtractionUsageAttemptResult,
  ReserveExamUsageAttemptInput,
  UsageAccountingSummary,
} from "../../infrastructure/database/usage-ledger.js";
import {
  EducationalExpenditureGuard,
  type EducationalExpenditureGuardOptions,
  type EducationalGuardProfile,
} from "./educational-accounting.js";

/**
 * Blueprint extraction uses the same coordinator as `EducationalExamExpenditureGuard` so in-process
 * exam generation and blueprint extraction mutually exclude each other alongside SQLite's durable
 * cross-operation exclusion.
 */
export {
  getSharedEducationalExamExecutionCoordinator as getSharedBlueprintExtractionExecutionCoordinator,
  type ClaimEducationalDispatchResult as ClaimBlueprintExtractionDispatchResult,
  type CompleteEducationalTransportResult as CompleteBlueprintExtractionTransportResult,
  type EducationalExpenditureGuardOptions as BlueprintExtractionExpenditureGuardOptions,
  type PendingEducationalSettlementSummary as PendingBlueprintSettlementSummary,
  type ReserveEducationalExecutionInput as ReserveBlueprintExtractionExecutionInput,
  type ReserveEducationalExecutionResult as ReserveBlueprintExtractionExecutionResult,
  type SettleEducationalExecutionResult as SettleBlueprintExtractionExecutionResult,
} from "./educational-accounting.js";

const BLUEPRINT_GUARD_PROFILE: EducationalGuardProfile = {
  label: "blueprint extraction",
  sentenceLabel: "Blueprint extraction",
  activity: "blueprint extraction",
  sentenceActivity: "Blueprint extraction",
  localTransport: "AI transport",
  localSlot: "AI reservation slot",
  retainedAttempt: "blueprint extraction attempt",
  retryInspection: "blueprint reconciliation retry",
  retryRecoversLocalState: true,
};

/**
 * Expenditure guard for live Gemini blueprint extraction (`PF-06.2B`). Records every attempt under
 * `operation_kind = 'blueprint-extraction'`.
 */
export class BlueprintExtractionExpenditureGuard extends EducationalExpenditureGuard<"blueprint-extraction"> {
  constructor(options: EducationalExpenditureGuardOptions) {
    super(options, "blueprint-extraction", BLUEPRINT_GUARD_PROFILE);
  }

  protected reserveInLedger(
    input: Omit<ReserveExamUsageAttemptInput, "operationKind">,
  ): ReserveBlueprintExtractionUsageAttemptResult {
    return this.ledger.reserveBlueprintExtractionAttempt(input);
  }

  public getRunSummary(runId: string): UsageAccountingSummary {
    return this.ledger.getBlueprintExtractionRunSummary(runId);
  }
}
