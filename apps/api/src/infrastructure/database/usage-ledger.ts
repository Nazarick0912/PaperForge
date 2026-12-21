import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { SourceDocumentSchema, type SourceDocument } from "@paperforge/shared";
import { z } from "zod";
import {
  EDUCATIONAL_EXAM_EXPENDITURE_LIMITS,
  formatUtcAccountingMonth,
  isValidReturnedModelVersionForRequestedModel,
  MAX_MODALITY_DETAILS_ENTRIES,
  MAX_MODALITY_DETAILS_JSON_BYTES,
  MAX_REPRESENTABLE_MICRO_MYR,
  MAX_REPRESENTABLE_TOKEN_COUNT,
  RECOGNIZED_PROVIDER_MODALITIES,
  VISION_EXPENDITURE_LIMITS,
  type ModalityTokenDetail,
} from "../../services/documents/vision/pricing.js";
import { PrivateFileKeySchema, type PrivateFileKey } from "../storage/index.js";

const UuidV4Schema = z.uuidv4();
const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
const AccountingMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const NonNegIntSchema = z.number().int().nonnegative();
const RepresentableMicroMyrSchema = z.number().int().nonnegative().max(MAX_REPRESENTABLE_MICRO_MYR);
const RepresentableTokenCountSchema = z
  .number()
  .int()
  .nonnegative()
  .max(MAX_REPRESENTABLE_TOKEN_COUNT);
const PositiveFiniteSchema = z.number().finite().positive();

export const USAGE_OPERATION_KINDS = [
  "vision",
  "exam-generation",
  "blueprint-extraction",
  "slide-generation",
] as const;
export type UsageOperationKind = (typeof USAGE_OPERATION_KINDS)[number];
export type EducationalRunOperationKind =
  "exam-generation" | "blueprint-extraction" | "slide-generation";

function isEducationalRunOperationKind(
  operationKind: UsageOperationKind,
): operationKind is EducationalRunOperationKind {
  return (
    operationKind === "exam-generation" ||
    operationKind === "blueprint-extraction" ||
    operationKind === "slide-generation"
  );
}

function formatEducationalOperationLabel(
  operationKind: UsageOperationKind,
  capitalize = false,
): string {
  const lower =
    operationKind === "blueprint-extraction"
      ? "blueprint extraction"
      : operationKind === "slide-generation"
        ? "slide generation"
        : "educational examination";
  return capitalize ? `${lower.slice(0, 1).toUpperCase()}${lower.slice(1)}` : lower;
}

export const USAGE_ATTEMPT_ACCOUNTING_STATES = [
  "reserved",
  "measured",
  "unknown-potentially-chargeable",
  "confirmed-not-dispatched",
] as const;

export type UsageAttemptAccountingState = (typeof USAGE_ATTEMPT_ACCOUNTING_STATES)[number];

/**
 * Durable provider transport lifecycle decoupled from financial `accounting_state` (`OBS-54-03`).
 *
 * - `not-dispatched`: reservation created before `claimAttemptDispatch` (`dispatched_at IS NULL`).
 * - `active`: exclusive dispatch claimed; provider request may still be executing remotely even if
 *   a caller cancelled, a local deadline or abort grace expired, or the originating process crashed.
 * - `completed`: originating owner observed authoritative underlying transport completion.
 * - `recovered-abandoned`: operator explicitly cleared abandoned dispatch exclusion after confirming
 *   the originating process terminated, preserving all financial commitments and audit evidence.
 */
export const USAGE_TRANSPORT_STATES = [
  "not-dispatched",
  "active",
  "completed",
  "recovered-abandoned",
] as const;

export type UsageTransportState = (typeof USAGE_TRANSPORT_STATES)[number];

export type UnsettledTransportRecoveryAction =
  "retain-exceptional-halt" | "confirm-usage-unavailable-and-preserve-reserve";

export interface TransportRecoveryAuditRecord {
  readonly operatorId: string;
  readonly evidenceRef: string;
  readonly recoveryNote: string;
  readonly ownerProcessId: string;
  readonly ownerConfirmedDead: boolean;
  readonly recoveredAt: string;
  readonly financialCommitmentPreservedMicroMyr: number;
  readonly unsettledAccountingAction?: UnsettledTransportRecoveryAction;
  readonly confirmedNoKnownUnpersistedUsage?: boolean;
}

export interface CompleteAttemptTransportInput {
  readonly attemptId: string;
  readonly ownerProcessId: string;
  readonly completedAt: string;
  readonly expectedOperationKind?: UsageOperationKind;
}

export interface RecoverAbandonedActiveTransportInput {
  readonly attemptId: string;
  /** Must be explicitly true so abandoned transport exclusion cannot expire automatically. */
  readonly authorizedByOperator: true;
  readonly operatorId: string;
  readonly evidenceRef: string;
  readonly recoveryNote: string;
  readonly currentOwnerProcessId?: string;
  readonly isOwnerProcessConfirmedDead: (ownerProcessId: string) => boolean;
  readonly recoveredAt?: string;
  /**
   * Required when recovering an abandoned active educational transport whose accounting remains
   * unresolved (`accounting_state = 'reserved'` or non-exceptional `unknown-potentially-chargeable`
   * such as `'recovered-abandoned-reservation'` or `'unsettled-after-abort'`), so ordinary
   * abandoned-transport recovery cannot silently clear a known or unresolved accounting issue.
   */
  readonly unsettledAccountingAction?: UnsettledTransportRecoveryAction;
  /**
   * Required alongside `unsettledAccountingAction: "confirm-usage-unavailable-and-preserve-reserve"`
   * to explicitly attest that no known unpersisted provider usage is being discarded while
   * preserving the full conservative financial commitment.
   */
  readonly confirmedNoKnownUnpersistedUsage?: boolean;
}

/**
 * Closed set of application-controlled outcome categories persisted in SQLite.
 * Prevents arbitrary provider-controlled strings from entering accounting rows directly.
 */
export const USAGE_OUTCOME_CATEGORIES = [
  "validated-observation",
  "provider-response-received",
  "invalid-provider-output",
  "unrecognized-model-version",
  "unrepresentable-usage",
  "reservation-overage",
  "provider-error",
  "auth-failure",
  "quota-or-billing-failure",
  "timeout",
  "cancelled-before-dispatch",
  "refused-before-dispatch",
  "cancelled-after-dispatch",
  "unsettled-after-abort",
  "recovered-abandoned-reservation",
] as const;

export type UsageOutcomeCategory = (typeof USAGE_OUTCOME_CATEGORIES)[number];

/**
 * Exceptional accounting outcomes that trigger a durable fail-closed halt in SQLite across
 * restarts, guard replacements, month rollovers, operations, and unrelated jobs until explicitly
 * reconciled. Ordinary unknown-potentially-chargeable outcomes (HTTP 503, timeout, post-dispatch
 * cancel, missing usage, dead-owner abandoned recovery) are NOT in this set.
 */
export const EXCEPTIONAL_HALT_OUTCOME_CATEGORIES = [
  "unrepresentable-usage",
  "reservation-overage",
] as const;

const EXCEPTIONAL_HALT_OUTCOME_SET: ReadonlySet<string> = new Set(
  EXCEPTIONAL_HALT_OUTCOME_CATEGORIES,
);

export interface VisionFaultReconciliationRecord {
  readonly attemptId: string;
  readonly operatorId: string;
  readonly billingEvidenceRef: string;
  readonly reconciliationNote: string;
  readonly verifiedMicroMyr: number;
  readonly adjustmentMicroMyr: number;
  readonly reconciledAt: string;
}

export interface ReconcileExceptionalFaultInput {
  readonly attemptId: string;
  /** Must be explicitly true to prevent accidental or unaudited fault clearing. */
  readonly authorizedByOperator: true;
  readonly operatorId: string;
  readonly billingEvidenceRef: string;
  readonly reconciliationNote: string;
  readonly verifiedMicroMyr: number;
  /**
   * Required when `verifiedMicroMyr === 0` so zero-cost settlements cannot be fabricated without
   * explicit operator confirmation alongside billing evidence.
   */
  readonly confirmedZeroChargeEvidence?: boolean;
  readonly reconciledAt?: string;
}

const UsageOutcomeCategorySchema = z.enum(USAGE_OUTCOME_CATEGORIES);

export interface UsageAttemptModalityDetails {
  readonly promptTokensDetails: readonly ModalityTokenDetail[] | null;
  readonly candidatesTokensDetails: readonly ModalityTokenDetail[] | null;
}

export interface MonthlyExpenditurePolicyRecord {
  readonly accountingMonth: string;
  readonly authorizedMonthlyCapMicroMyr: number;
  readonly updatedAt: string;
}

export interface SetAuthorizedMonthlyBudgetPolicyInput {
  readonly accountingMonth: string;
  readonly authorizedMonthlyCapMicroMyr: number;
  /** Must be explicitly true so monthly ceilings cannot be raised implicitly by process env drift. */
  readonly authorizedByOperator: true;
  readonly updatedAt?: string;
}

export interface UsageAttemptRecord {
  readonly attemptId: string;
  readonly operationKind: UsageOperationKind;
  readonly jobId: string;
  /** Stable single-use pilot authorization UUIDv4 for `'exam-generation'` (`null` for `'vision'`). */
  readonly authorizationId: string | null;
  /** Immutable canonical SHA-256 digest of bound pilot authorization parameters (`null` for `'vision'` or pre-v7 rows). */
  readonly authorizationBindingSha256: string | null;
  readonly prospectiveSourceId: string | null;
  readonly finalizedSourceId: string | null;
  readonly regionId: string | null;
  readonly visualAssetId: string | null;
  readonly ownerProcessId: string;
  readonly requestedModel: string;
  readonly returnedModelVersion: string | null;
  readonly promptVersion: string;
  readonly responseSchemaVersion: string;
  readonly accountingMonth: string;
  readonly pricingVersion: string;
  readonly usdToMyrRate: number;
  readonly reservedMicroMyr: number;
  readonly accountingState: UsageAttemptAccountingState;
  readonly transportState: UsageTransportState;
  readonly transportCompletedAt: string | null;
  readonly transportRecoveryAudit: TransportRecoveryAuditRecord | null;
  readonly inputTokenCount: number | null;
  readonly cachedInputTokenCount: number | null;
  readonly outputTokenCount: number | null;
  readonly thinkingTokenCount: number | null;
  readonly totalTokenCount: number | null;
  readonly modalityDetails: UsageAttemptModalityDetails | null;
  readonly measuredMicroMyr: number | null;
  readonly effectiveMicroMyr: number;
  readonly overageMicroMyr: number;
  readonly outcomeCategory: UsageOutcomeCategory | null;
  readonly createdAt: string;
  readonly dispatchedAt: string | null;
  readonly settledAt: string | null;
  readonly authorizedLimits: UsageAdmissionLimits | null;
  readonly authorizedRunLimits: EducationalRunAdmissionLimits | null;
  readonly reconciliation: VisionFaultReconciliationRecord | null;
}

/** Backward-compatible alias for shared `UsageAttemptRecord`. */
export type VisionUsageAttemptRecord = UsageAttemptRecord;

export interface UsageAdmissionLimits {
  readonly effectiveMonthlyCapMicroMyr: number;
  readonly perDocumentCapMicroMyr: number;
  readonly maxAttemptsPerDocument: number;
}

export interface EducationalRunAdmissionLimits {
  readonly effectiveMonthlyCapMicroMyr: number;
  readonly perRunCapMicroMyr: number;
  readonly maxAttemptsPerRun: number;
}

export interface ReserveUsageAttemptInput {
  readonly attemptId: string;
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly regionId: string;
  readonly visualAssetId: string;
  readonly ownerProcessId: string;
  readonly requestedModel: string;
  readonly promptVersion: string;
  readonly responseSchemaVersion: string;
  readonly accountingMonth: string;
  readonly pricingVersion: string;
  readonly usdToMyrRate: number;
  readonly reservedMicroMyr: number;
  readonly createdAt: string;
  readonly limits: UsageAdmissionLimits;
  /**
   * When true, atomically inserts or tightens `ai_monthly_expenditure_policy` for `accountingMonth`
   * inside the same `BEGIN IMMEDIATE` transaction so inconsistent multi-process ceilings converge
   * to the stricter funded cap.
   */
  readonly persistMonthlyPolicyCeiling?: boolean;
}

export interface ReserveExamUsageAttemptInput {
  readonly operationKind?: Exclude<UsageOperationKind, "vision">;
  readonly attemptId: string;
  readonly runId: string;
  /** Stable owner-issued single-use pilot authorization UUIDv4 bound 1:1 with `runId`. */
  readonly authorizationId: string;
  /** Canonical 64-char lowercase hex SHA-256 binding approved blueprint, admitted evidence, model, and reserve cap. */
  readonly authorizationBindingSha256: string;
  readonly ownerProcessId: string;
  readonly requestedModel: string;
  readonly promptVersion: string;
  readonly responseSchemaVersion: string;
  readonly accountingMonth: string;
  readonly pricingVersion: string;
  readonly usdToMyrRate: number;
  readonly reservedMicroMyr: number;
  readonly createdAt: string;
  readonly limits: EducationalRunAdmissionLimits;
  readonly persistMonthlyPolicyCeiling?: boolean;
}

export type ClaimAttemptDispatchRefusalReason =
  | "DURABLE_ACCOUNTING_FAULT"
  | "MISSING_AUTHORIZED_LIMITS"
  | "ACCOUNTING_MONTH_ROLLOVER"
  | "CONCURRENT_OPERATION_ACTIVE"
  | "AUTHORIZATION_ALREADY_CONSUMED"
  | "AUTHORIZATION_BINDING_MISMATCH"
  | "SOURCE_AUTHORITY_INVALID"
  | "JOB_OPERATION_MISMATCH"
  | "JOB_SOURCE_MISMATCH"
  | "MONTHLY_BUDGET_EXCEEDED"
  | "DOCUMENT_BUDGET_EXCEEDED"
  | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED"
  | "RUN_BUDGET_EXCEEDED"
  | "RUN_ATTEMPT_LIMIT_EXCEEDED";

export interface ClaimAttemptDispatchInput {
  readonly attemptId: string;
  readonly ownerProcessId: string;
  readonly dispatchedAt: string;
  /** Optional operation check preventing cross-operation dispatch claims. */
  readonly expectedOperationKind?: UsageOperationKind;
  /** Optional pilot authorization UUIDv4 verified against the reserved educational attempt before dispatch. */
  readonly expectedAuthorizationId?: string;
  /** Optional canonical authorization binding SHA-256 verified against the reserved educational attempt before dispatch. */
  readonly expectedAuthorizationBindingSha256?: string;
  /**
   * Optional current caller/guard vision limits. Applied ONLY when equally restrictive or stricter
   * than the reservation's stored `authorizedLimits`; can never elevate stored reservation limits.
   */
  readonly limits?: UsageAdmissionLimits;
  /**
   * Optional current caller/guard educational run limits. Applied ONLY when equally restrictive or
   * stricter than the reservation's stored `authorizedRunLimits`.
   */
  readonly runLimits?: EducationalRunAdmissionLimits;
  /**
   * Optional synchronous transactional authority verification callback executed INSIDE the same
   * SQLite `BEGIN IMMEDIATE` transaction as dispatch claiming (`PF-06.2B-R2`).
   *
   * Receives a source reader bound directly to the active SQLite transaction handle (no nested
   * transaction). Returning `{ ok: false, message }` refuses dispatch atomically before
   * `dispatched_at` is stamped; throwing a storage error rolls back the transaction fail-closed.
   */
  readonly verifyAuthorityInTx?: (tx: {
    readonly getPersistedSourceDocument: (
      sourceId: string,
    ) =>
      | { readonly document: SourceDocument; readonly originalFileKey: PrivateFileKey | null }
      | undefined;
  }) => { readonly ok: true } | { readonly ok: false; readonly message: string };
}

export type ClaimAttemptDispatchResult =
  | {
      readonly ok: true;
      readonly record: UsageAttemptRecord;
      readonly monthlyCommittedMicroMyr: number;
      readonly documentCommittedMicroMyr: number;
      readonly documentAttempts: number;
      readonly runCommittedMicroMyr: number;
      readonly runAttempts: number;
    }
  | {
      readonly ok: false;
      readonly reason: ClaimAttemptDispatchRefusalReason;
      readonly message: string;
      readonly monthlyCommittedMicroMyr: number;
      readonly documentCommittedMicroMyr: number;
      readonly documentAttempts: number;
      readonly runCommittedMicroMyr: number;
      readonly runAttempts: number;
    };

export type ReserveUsageAttemptResult =
  | {
      readonly ok: true;
      readonly record: UsageAttemptRecord;
      readonly monthlyCommittedAfterMicroMyr: number;
      readonly documentCommittedAfterMicroMyr: number;
      readonly documentAttemptsAfter: number;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "DURABLE_ACCOUNTING_FAULT"
        | "CONCURRENT_OPERATION_ACTIVE"
        | "DUPLICATE_ATTEMPT_ID"
        | "JOB_OPERATION_MISMATCH"
        | "JOB_SOURCE_MISMATCH"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "DOCUMENT_BUDGET_EXCEEDED"
        | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED";
      readonly message: string;
      readonly monthlyCommittedMicroMyr: number;
      readonly documentCommittedMicroMyr: number;
      readonly documentAttempts: number;
    };

export type ReserveExamUsageAttemptResult =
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
        | "DURABLE_ACCOUNTING_FAULT"
        | "DUPLICATE_ATTEMPT_ID"
        | "AUTHORIZATION_ALREADY_CONSUMED"
        | "AUTHORIZATION_BINDING_MISMATCH"
        | "CONCURRENT_OPERATION_ACTIVE"
        | "JOB_OPERATION_MISMATCH"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "RUN_BUDGET_EXCEEDED"
        | "RUN_ATTEMPT_LIMIT_EXCEEDED";
      readonly message: string;
      readonly monthlyCommittedMicroMyr: number;
      readonly runCommittedMicroMyr: number;
      readonly runAttempts: number;
    };

export type ReserveBlueprintExtractionUsageAttemptInput = ReserveExamUsageAttemptInput;
export type ReserveBlueprintExtractionUsageAttemptResult = ReserveExamUsageAttemptResult;

export type SettleUsageAttemptInput =
  | {
      readonly attemptId: string;
      readonly ownerProcessId: string;
      readonly expectedOperationKind?: UsageOperationKind;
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
      readonly settledAt: string;
    }
  | {
      readonly attemptId: string;
      readonly ownerProcessId: string;
      readonly expectedOperationKind?: UsageOperationKind;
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
      readonly settledAt: string;
    }
  | {
      readonly attemptId: string;
      readonly ownerProcessId: string;
      readonly expectedOperationKind?: UsageOperationKind;
      readonly accountingState: "confirmed-not-dispatched";
      readonly outcomeCategory: UsageOutcomeCategory;
      readonly settledAt: string;
    };

export type ReconcileLateUnsettledAttemptInput = Exclude<
  SettleUsageAttemptInput,
  { readonly accountingState: "confirmed-not-dispatched" }
>;

export type SettleAndCompleteAttemptTransportInput = Exclude<
  SettleUsageAttemptInput,
  { readonly accountingState: "confirmed-not-dispatched" }
> & {
  readonly transportCompletedAt?: string;
};

export type ReconcileLateUnsettledAndCompleteTransportInput = ReconcileLateUnsettledAttemptInput & {
  readonly transportCompletedAt?: string;
};

export interface UsageAccountingSummary {
  readonly committedMicroMyr: number;
  readonly measuredMicroMyr: number;
  readonly reservedOrUnknownMicroMyr: number;
  readonly overageMicroMyr: number;
  readonly activeAttemptCount: number;
  readonly reservedCount: number;
  readonly measuredCount: number;
  readonly unknownChargeableCount: number;
  readonly confirmedNotDispatchedCount: number;
}

export class UsageLedgerConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageLedgerConflictError";
  }
}

export class UsageLedgerOwnershipError extends UsageLedgerConflictError {
  constructor(message: string) {
    super(message);
    this.name = "UsageLedgerOwnershipError";
  }
}

export class UsageLedgerDispatchRefusedError extends UsageLedgerConflictError {
  public readonly reason: ClaimAttemptDispatchRefusalReason;

  constructor(reason: ClaimAttemptDispatchRefusalReason, message: string) {
    super(message);
    this.name = "UsageLedgerDispatchRefusedError";
    this.reason = reason;
  }
}

const UnsettledTransportRecoveryActionSchema = z.enum([
  "retain-exceptional-halt",
  "confirm-usage-unavailable-and-preserve-reserve",
]);

const TransportRecoveryAuditJsonSchema = z.strictObject({
  operatorId: z.string().min(1).max(256),
  evidenceRef: z.string().min(1).max(256),
  recoveryNote: z.string().min(1).max(512),
  ownerProcessId: z.string().min(1),
  ownerConfirmedDead: z.literal(true),
  recoveredAt: z.string().min(1),
  financialCommitmentPreservedMicroMyr: RepresentableMicroMyrSchema,
  unsettledAccountingAction: UnsettledTransportRecoveryActionSchema.optional(),
  confirmedNoKnownUnpersistedUsage: z.literal(true).optional(),
});

const RawAttemptRowSchema = z.object({
  attempt_id: UuidV4Schema,
  operation_kind: z.enum(USAGE_OPERATION_KINDS),
  job_id: UuidV4Schema,
  authorization_id: UuidV4Schema.nullable(),
  authorization_binding_sha256: Sha256HexSchema.nullable(),
  prospective_source_id: UuidV4Schema.nullable(),
  finalized_source_id: UuidV4Schema.nullable(),
  region_id: z.string().min(1).nullable(),
  visual_asset_id: UuidV4Schema.nullable(),
  owner_process_id: z.string().min(1),
  requested_model: z.string().min(1),
  returned_model_version: z.string().nullable(),
  prompt_version: z.string().min(1),
  response_schema_version: z.string().min(1),
  accounting_month: AccountingMonthSchema,
  pricing_version: z.string().min(1),
  usd_to_myr_rate: PositiveFiniteSchema,
  reserved_micro_myr: RepresentableMicroMyrSchema,
  accounting_state: z.enum(USAGE_ATTEMPT_ACCOUNTING_STATES),
  transport_state: z.enum(USAGE_TRANSPORT_STATES),
  transport_completed_at: z.string().nullable(),
  transport_recovery_audit_json: z.string().nullable(),
  input_token_count: RepresentableTokenCountSchema.nullable(),
  cached_input_token_count: RepresentableTokenCountSchema.nullable(),
  output_token_count: RepresentableTokenCountSchema.nullable(),
  thinking_token_count: RepresentableTokenCountSchema.nullable(),
  total_token_count: RepresentableTokenCountSchema.nullable(),
  modality_details_json: z.string().nullable(),
  measured_micro_myr: RepresentableMicroMyrSchema.nullable(),
  effective_micro_myr: RepresentableMicroMyrSchema,
  overage_micro_myr: RepresentableMicroMyrSchema,
  outcome_category: UsageOutcomeCategorySchema.nullable(),
  created_at: z.string().min(1),
  dispatched_at: z.string().nullable(),
  settled_at: z.string().nullable(),
  authorized_monthly_cap_micro_myr: NonNegIntSchema.max(
    VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr,
  ).nullable(),
  authorized_document_cap_micro_myr: NonNegIntSchema.max(
    VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr,
  ).nullable(),
  authorized_max_attempts_per_document: z
    .number()
    .int()
    .positive()
    .max(VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument)
    .nullable(),
  authorized_run_cap_micro_myr: z
    .number()
    .int()
    .positive()
    .max(EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr)
    .nullable(),
  authorized_max_attempts_per_run: z
    .number()
    .int()
    .positive()
    .max(EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.maxAttemptsPerRun)
    .nullable(),
});

const RawMonthlyPolicyRowSchema = z.object({
  accounting_month: AccountingMonthSchema,
  authorized_monthly_cap_micro_myr: z
    .number()
    .int()
    .positive()
    .max(VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr),
  updated_at: z.string().min(1),
});

const DistinctOperationRowSchema = z.object({
  operation_kind: z.enum(USAGE_OPERATION_KINDS),
});

const InFlightExamRowSchema = z.object({
  attempt_id: UuidV4Schema,
  operation_kind: z.enum(USAGE_OPERATION_KINDS),
  owner_process_id: z.string().min(1),
  accounting_state: z.enum(USAGE_ATTEMPT_ACCOUNTING_STATES),
  transport_state: z.enum(USAGE_TRANSPORT_STATES),
});

const ConsumedAuthorizationRowSchema = z.object({
  attempt_id: UuidV4Schema,
  accounting_state: z.enum(USAGE_ATTEMPT_ACCOUNTING_STATES),
  transport_state: z.enum(USAGE_TRANSPORT_STATES),
});

const AuthorizationBindingRowSchema = z.object({
  attempt_id: UuidV4Schema,
  operation_kind: z.enum(USAGE_OPERATION_KINDS),
  job_id: UuidV4Schema,
  authorization_id: UuidV4Schema.nullable(),
  authorization_binding_sha256: Sha256HexSchema.nullable(),
});

const ModalityEntrySchema = z.strictObject({
  modality: z.enum(RECOGNIZED_PROVIDER_MODALITIES),
  tokenCount: RepresentableTokenCountSchema,
});

const ModalityDetailsJsonSchema = z.strictObject({
  promptTokensDetails: z.array(ModalityEntrySchema).max(MAX_MODALITY_DETAILS_ENTRIES).nullable(),
  candidatesTokensDetails: z
    .array(ModalityEntrySchema)
    .max(MAX_MODALITY_DETAILS_ENTRIES)
    .nullable(),
});

const DistinctSourceRowSchema = z.object({
  prospective_source_id: UuidV4Schema,
});

const DistinctJobRowSchema = z.object({
  job_id: UuidV4Schema,
});

const SumRowSchema = z.object({
  committed: z.number().int().nonnegative(),
  attempt_count: z.number().int().nonnegative(),
});

const RawReconciliationRowSchema = z.object({
  attempt_id: UuidV4Schema,
  operator_id: z.string().min(1).max(256),
  billing_evidence_ref: z.string().min(1).max(256),
  reconciliation_note: z.string().min(1).max(512),
  verified_micro_myr: RepresentableMicroMyrSchema,
  adjustment_micro_myr: z.number().int(),
  reconciled_at: z.string().min(1),
});

function parseMonthlyPolicyRow(raw: unknown): MonthlyExpenditurePolicyRecord {
  const row = RawMonthlyPolicyRowSchema.parse(raw);
  return {
    accountingMonth: row.accounting_month,
    authorizedMonthlyCapMicroMyr: row.authorized_monthly_cap_micro_myr,
    updatedAt: row.updated_at,
  };
}

function parseIsoTimestampToUtcMonth(timestamp: string, label: string): string {
  const parsedMs = Date.parse(timestamp);
  if (!Number.isFinite(parsedMs)) {
    throw new Error(`${label} must be a valid ISO-8601 timestamp.`);
  }
  return formatUtcAccountingMonth(new Date(parsedMs));
}

function parseReconciliationRow(raw: unknown): VisionFaultReconciliationRecord {
  const row = RawReconciliationRowSchema.parse(raw);
  return {
    attemptId: row.attempt_id,
    operatorId: row.operator_id,
    billingEvidenceRef: row.billing_evidence_ref,
    reconciliationNote: row.reconciliation_note,
    verifiedMicroMyr: row.verified_micro_myr,
    adjustmentMicroMyr: row.adjustment_micro_myr,
    reconciledAt: row.reconciled_at,
  };
}

function parseRow(
  raw: unknown,
  reconciliation: VisionFaultReconciliationRecord | null = null,
): UsageAttemptRecord {
  const row = RawAttemptRowSchema.parse(raw);
  const modalityDetails =
    row.modality_details_json !== null
      ? ModalityDetailsJsonSchema.parse(JSON.parse(row.modality_details_json))
      : null;
  const transportRecoveryAudit =
    row.transport_recovery_audit_json !== null
      ? TransportRecoveryAuditJsonSchema.parse(JSON.parse(row.transport_recovery_audit_json))
      : null;

  let authorizedLimits: UsageAdmissionLimits | null = null;
  let authorizedRunLimits: EducationalRunAdmissionLimits | null = null;

  if (row.operation_kind === "vision") {
    if (row.authorization_id !== null || row.authorization_binding_sha256 !== null) {
      throw new Error(
        `Vision usage attempt "${row.attempt_id}" must not carry educational pilot authorization columns.`,
      );
    }
    if (
      row.prospective_source_id === null ||
      row.region_id === null ||
      row.visual_asset_id === null
    ) {
      throw new Error(
        `Vision usage attempt "${row.attempt_id}" is missing required visual identity fields.`,
      );
    }
    if (row.authorized_run_cap_micro_myr !== null || row.authorized_max_attempts_per_run !== null) {
      throw new Error(
        `Vision usage attempt "${row.attempt_id}" must not carry educational run-limit columns.`,
      );
    }
    const hasMonthly = row.authorized_monthly_cap_micro_myr !== null;
    const hasDoc = row.authorized_document_cap_micro_myr !== null;
    const hasAttempts = row.authorized_max_attempts_per_document !== null;
    if (hasMonthly !== hasDoc || hasMonthly !== hasAttempts) {
      throw new Error(
        `Inconsistent reservation authorized-limit columns on usage attempt "${row.attempt_id}".`,
      );
    }
    if (
      row.authorized_monthly_cap_micro_myr !== null &&
      row.authorized_document_cap_micro_myr !== null &&
      row.authorized_max_attempts_per_document !== null
    ) {
      authorizedLimits = {
        effectiveMonthlyCapMicroMyr: row.authorized_monthly_cap_micro_myr,
        perDocumentCapMicroMyr: row.authorized_document_cap_micro_myr,
        maxAttemptsPerDocument: row.authorized_max_attempts_per_document,
      };
    }
  } else {
    if (row.authorization_id === null) {
      throw new Error(
        `Educational exam usage attempt "${row.attempt_id}" is missing required authorization_id.`,
      );
    }
    if (
      row.prospective_source_id !== null ||
      row.finalized_source_id !== null ||
      row.region_id !== null ||
      row.visual_asset_id !== null
    ) {
      throw new Error(
        `Educational exam usage attempt "${row.attempt_id}" must not carry vision-specific identity fields.`,
      );
    }
    if (
      row.authorized_document_cap_micro_myr !== null ||
      row.authorized_max_attempts_per_document !== null
    ) {
      throw new Error(
        `Educational exam usage attempt "${row.attempt_id}" must not carry vision document-limit columns.`,
      );
    }
    if (
      row.authorized_monthly_cap_micro_myr === null ||
      row.authorized_monthly_cap_micro_myr < 1 ||
      row.authorized_run_cap_micro_myr === null ||
      row.authorized_max_attempts_per_run === null
    ) {
      throw new Error(
        `Educational exam usage attempt "${row.attempt_id}" is missing required immutable run-limit columns.`,
      );
    }
    authorizedRunLimits = {
      effectiveMonthlyCapMicroMyr: row.authorized_monthly_cap_micro_myr,
      perRunCapMicroMyr: row.authorized_run_cap_micro_myr,
      maxAttemptsPerRun: row.authorized_max_attempts_per_run,
    };
  }

  return {
    attemptId: row.attempt_id,
    operationKind: row.operation_kind,
    jobId: row.job_id,
    authorizationId: row.authorization_id,
    authorizationBindingSha256: row.authorization_binding_sha256,
    prospectiveSourceId: row.prospective_source_id,
    finalizedSourceId: row.finalized_source_id,
    regionId: row.region_id,
    visualAssetId: row.visual_asset_id,
    ownerProcessId: row.owner_process_id,
    requestedModel: row.requested_model,
    returnedModelVersion: row.returned_model_version,
    promptVersion: row.prompt_version,
    responseSchemaVersion: row.response_schema_version,
    accountingMonth: row.accounting_month,
    pricingVersion: row.pricing_version,
    usdToMyrRate: row.usd_to_myr_rate,
    reservedMicroMyr: row.reserved_micro_myr,
    accountingState: row.accounting_state,
    transportState: row.transport_state,
    transportCompletedAt: row.transport_completed_at,
    transportRecoveryAudit,
    inputTokenCount: row.input_token_count,
    cachedInputTokenCount: row.cached_input_token_count,
    outputTokenCount: row.output_token_count,
    thinkingTokenCount: row.thinking_token_count,
    totalTokenCount: row.total_token_count,
    modalityDetails,
    measuredMicroMyr: row.measured_micro_myr,
    effectiveMicroMyr: row.effective_micro_myr,
    overageMicroMyr: row.overage_micro_myr,
    outcomeCategory: row.outcome_category,
    createdAt: row.created_at,
    dispatchedAt: row.dispatched_at,
    settledAt: row.settled_at,
    authorizedLimits,
    authorizedRunLimits,
    reconciliation,
  };
}

function assertSafeAggregateMicroMyr(value: bigint, label: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`Aggregate ${label} exceeded safe JavaScript integer range.`);
  }
  return Number(value);
}

function summarizeRecords(records: readonly VisionUsageAttemptRecord[]): UsageAccountingSummary {
  let committedMicroMyrBig = 0n;
  let measuredMicroMyrBig = 0n;
  let reservedOrUnknownMicroMyrBig = 0n;
  let overageMicroMyrBig = 0n;
  let activeAttemptCount = 0;
  let reservedCount = 0;
  let measuredCount = 0;
  let unknownChargeableCount = 0;
  let confirmedNotDispatchedCount = 0;

  for (const record of records) {
    if (record.accountingState === "confirmed-not-dispatched") {
      confirmedNotDispatchedCount += 1;
      continue;
    }
    activeAttemptCount += 1;
    const effectiveBig = BigInt(
      record.reconciliation !== null
        ? record.reconciliation.verifiedMicroMyr
        : record.effectiveMicroMyr,
    );
    const reservedBig = BigInt(record.reservedMicroMyr);
    const overageBig =
      record.reconciliation !== null
        ? effectiveBig > reservedBig
          ? effectiveBig - reservedBig
          : 0n
        : BigInt(record.overageMicroMyr);
    committedMicroMyrBig += effectiveBig;
    overageMicroMyrBig += overageBig;
    if (record.accountingState === "measured" || record.reconciliation !== null) {
      measuredCount += 1;
      measuredMicroMyrBig += effectiveBig;
    } else if (record.accountingState === "reserved") {
      reservedCount += 1;
      reservedOrUnknownMicroMyrBig += effectiveBig;
    } else {
      unknownChargeableCount += 1;
      reservedOrUnknownMicroMyrBig += effectiveBig;
    }
  }

  return {
    committedMicroMyr: assertSafeAggregateMicroMyr(committedMicroMyrBig, "committedMicroMyr"),
    measuredMicroMyr: assertSafeAggregateMicroMyr(measuredMicroMyrBig, "measuredMicroMyr"),
    reservedOrUnknownMicroMyr: assertSafeAggregateMicroMyr(
      reservedOrUnknownMicroMyrBig,
      "reservedOrUnknownMicroMyr",
    ),
    overageMicroMyr: assertSafeAggregateMicroMyr(overageMicroMyrBig, "overageMicroMyr"),
    activeAttemptCount,
    reservedCount,
    measuredCount,
    unknownChargeableCount,
    confirmedNotDispatchedCount,
  };
}

function serializeModalityDetails(details: UsageAttemptModalityDetails | null): string | null {
  if (details === null) {
    return null;
  }
  const parsed = ModalityDetailsJsonSchema.parse(details);
  const serialized = JSON.stringify(parsed);
  if (Buffer.byteLength(serialized, "utf8") > MAX_MODALITY_DETAILS_JSON_BYTES * 2) {
    throw new Error("Serialized modality details exceeded maximum allowed byte size.");
  }
  return serialized;
}

function assertValidPersistedReturnedModelVersion(
  returnedModelVersion: string | null,
  requestedModel: string,
): string | null {
  if (returnedModelVersion === null) {
    return null;
  }
  if (!isValidReturnedModelVersionForRequestedModel(returnedModelVersion, requestedModel)) {
    throw new Error(
      "Returned model version failed repository validation for the configured requested model.",
    );
  }
  return returnedModelVersion;
}

function sameNullableValue<T>(a: T | null, b: T | null): boolean {
  return a === b;
}

function settlementMatchesExisting(
  existing: VisionUsageAttemptRecord,
  input: SettleUsageAttemptInput,
): boolean {
  if (existing.accountingState !== input.accountingState) {
    return false;
  }
  if (existing.outcomeCategory !== input.outcomeCategory) {
    return false;
  }
  if (input.accountingState === "confirmed-not-dispatched") {
    return existing.effectiveMicroMyr === 0;
  }
  if (input.accountingState === "measured") {
    return (
      sameNullableValue(existing.returnedModelVersion, input.returnedModelVersion) &&
      existing.inputTokenCount === input.inputTokenCount &&
      existing.cachedInputTokenCount === input.cachedInputTokenCount &&
      existing.outputTokenCount === input.outputTokenCount &&
      existing.thinkingTokenCount === input.thinkingTokenCount &&
      sameNullableValue(existing.totalTokenCount, input.totalTokenCount) &&
      existing.measuredMicroMyr === input.measuredMicroMyr &&
      existing.effectiveMicroMyr === input.measuredMicroMyr
    );
  }
  const expectedEffective = Math.max(existing.reservedMicroMyr, input.knownLowerBoundMicroMyr);
  return (
    sameNullableValue(existing.returnedModelVersion, input.returnedModelVersion) &&
    sameNullableValue(existing.inputTokenCount, input.inputTokenCount) &&
    sameNullableValue(existing.cachedInputTokenCount, input.cachedInputTokenCount) &&
    sameNullableValue(existing.outputTokenCount, input.outputTokenCount) &&
    sameNullableValue(existing.thinkingTokenCount, input.thinkingTokenCount) &&
    sameNullableValue(existing.totalTokenCount, input.totalTokenCount) &&
    existing.effectiveMicroMyr === expectedEffective
  );
}

function inImmediateTransaction<T>(database: DatabaseSync, fn: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    if (database.isTransaction) {
      database.exec("ROLLBACK");
    }
    throw error;
  }
}

function resolveDatabaseStorageIdentity(database: DatabaseSync): string {
  try {
    const rows = database.prepare("PRAGMA database_list").all() as readonly {
      readonly name?: unknown;
      readonly file?: unknown;
    }[];
    const mainRow = rows.find((row) => row.name === "main");
    if (mainRow && typeof mainRow.file === "string" && mainRow.file.trim().length > 0) {
      let canonical: string;
      try {
        canonical = realpathSync(mainRow.file);
      } catch {
        canonical = path.resolve(mainRow.file);
      }
      const normalized = process.platform === "win32" ? canonical.toLowerCase() : canonical;
      return `sqlite-file:${normalized}`;
    }
  } catch {
    // Fall back to unique in-memory identity when database_list is unavailable.
  }
  return `sqlite-memory:${randomUUID()}`;
}

export function createUsageLedgerRepository(database: DatabaseSync) {
  const storageIdentity = resolveDatabaseStorageIdentity(database);
  const getByAttemptId = database.prepare("SELECT * FROM ai_usage_attempts WHERE attempt_id = ?");
  const listByMonth = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE accounting_month = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listByOperationAndMonth = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE operation_kind = ? AND accounting_month = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listByProspectiveSource = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE operation_kind = 'vision' AND prospective_source_id = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listByJob = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE job_id = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listByExamRun = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE operation_kind = 'exam-generation' AND job_id = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listByBlueprintExtractionRun = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE operation_kind = 'blueprint-extraction' AND job_id = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listByAuthorizationId = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE authorization_id = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listBindingRowsForAuthorizationOrRun = database.prepare(`
    SELECT attempt_id, operation_kind, job_id, authorization_id, authorization_binding_sha256
    FROM ai_usage_attempts
    WHERE authorization_id = ?
       OR (operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation') AND job_id = ?)
  `);
  const listAllActiveTransports = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE transport_state = 'active' ORDER BY created_at ASC, rowid ASC",
  );
  const listActiveTransportsByOperation = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE operation_kind = ? AND transport_state = 'active' ORDER BY created_at ASC, rowid ASC",
  );
  const listDistinctOperationsForJob = database.prepare(
    "SELECT DISTINCT operation_kind FROM ai_usage_attempts WHERE job_id = ?",
  );
  const listDistinctSourcesForJob = database.prepare(
    "SELECT DISTINCT prospective_source_id FROM ai_usage_attempts WHERE operation_kind = 'vision' AND job_id = ?",
  );
  const listDistinctJobsForSource = database.prepare(
    "SELECT DISTINCT job_id FROM ai_usage_attempts WHERE operation_kind = 'vision' AND prospective_source_id = ?",
  );
  const queryInFlightEducationalAttempt = database.prepare(`
    SELECT attempt_id, operation_kind, owner_process_id, accounting_state, transport_state
    FROM ai_usage_attempts
    WHERE operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation')
      AND (accounting_state = 'reserved' OR transport_state = 'active')
    LIMIT 1
  `);
  const queryOtherInFlightEducationalAttempt = database.prepare(`
    SELECT attempt_id, operation_kind, owner_process_id, accounting_state, transport_state
    FROM ai_usage_attempts
    WHERE operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation')
      AND attempt_id != ?
      AND (accounting_state = 'reserved' OR transport_state = 'active')
    LIMIT 1
  `);
  const queryActiveExamTransport = database.prepare(`
    SELECT attempt_id, operation_kind, owner_process_id, accounting_state, transport_state
    FROM ai_usage_attempts
    WHERE operation_kind IN ('exam-generation', 'slide-generation')
      AND transport_state = 'active'
    LIMIT 1
  `);
  const queryActiveBlueprintExtractionTransport = database.prepare(`
    SELECT attempt_id, operation_kind, owner_process_id, accounting_state, transport_state
    FROM ai_usage_attempts
    WHERE operation_kind = 'blueprint-extraction'
      AND transport_state = 'active'
    LIMIT 1
  `);
  const queryActiveNonVisionTransport = database.prepare(`
    SELECT attempt_id, operation_kind, owner_process_id, accounting_state, transport_state
    FROM ai_usage_attempts
    WHERE operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation')
      AND transport_state = 'active'
    LIMIT 1
  `);
  const queryActiveVisionTransport = database.prepare(`
    SELECT attempt_id, operation_kind, owner_process_id, accounting_state, transport_state
    FROM ai_usage_attempts
    WHERE operation_kind = 'vision'
      AND transport_state = 'active'
    LIMIT 1
  `);
  const queryConsumedAuthorizationAttempt = database.prepare(`
    SELECT attempt_id, accounting_state, transport_state
    FROM ai_usage_attempts
    WHERE operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation')
      AND authorization_id = ?
      AND accounting_state != 'confirmed-not-dispatched'
    LIMIT 1
  `);
  const queryOtherConsumedAuthorizationAttempt = database.prepare(`
    SELECT attempt_id, accounting_state, transport_state
    FROM ai_usage_attempts
    WHERE operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation')
      AND authorization_id = ?
      AND attempt_id != ?
      AND accounting_state != 'confirmed-not-dispatched'
    LIMIT 1
  `);
  const listAllReserved = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE accounting_state = 'reserved' ORDER BY created_at ASC, rowid ASC",
  );
  const getMonthlyPolicyStmt = database.prepare(
    "SELECT * FROM ai_monthly_expenditure_policy WHERE accounting_month = ?",
  );
  const tightenMonthlyPolicyStmt = database.prepare(`
    INSERT INTO ai_monthly_expenditure_policy (
      accounting_month,
      authorized_monthly_cap_micro_myr,
      updated_at
    ) VALUES (?, ?, ?)
    ON CONFLICT(accounting_month) DO UPDATE SET
      authorized_monthly_cap_micro_myr = excluded.authorized_monthly_cap_micro_myr,
      updated_at = excluded.updated_at
    WHERE excluded.authorized_monthly_cap_micro_myr < ai_monthly_expenditure_policy.authorized_monthly_cap_micro_myr
  `);
  const upsertAuthorizedMonthlyPolicyStmt = database.prepare(`
    INSERT INTO ai_monthly_expenditure_policy (
      accounting_month,
      authorized_monthly_cap_micro_myr,
      updated_at
    ) VALUES (?, ?, ?)
    ON CONFLICT(accounting_month) DO UPDATE SET
      authorized_monthly_cap_micro_myr = excluded.authorized_monthly_cap_micro_myr,
      updated_at = excluded.updated_at
  `);
  const getReconciliationByAttemptId = database.prepare(
    "SELECT * FROM ai_usage_fault_reconciliations WHERE attempt_id = ?",
  );
  const insertReconciliationStmt = database.prepare(`
    INSERT INTO ai_usage_fault_reconciliations (
      attempt_id,
      operator_id,
      billing_evidence_ref,
      reconciliation_note,
      verified_micro_myr,
      adjustment_micro_myr,
      reconciled_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const listUnresolvedExceptionalFaultsStmt = database.prepare(`
    SELECT a.*
    FROM ai_usage_attempts a
    LEFT JOIN ai_usage_fault_reconciliations r ON r.attempt_id = a.attempt_id
    WHERE a.outcome_category IN ('unrepresentable-usage', 'reservation-overage')
      AND r.attempt_id IS NULL
    ORDER BY a.created_at ASC, a.rowid ASC
  `);
  const countUnresolvedExceptionalFaultsStmt = database.prepare(`
    SELECT COUNT(*) AS count
    FROM ai_usage_attempts a
    LEFT JOIN ai_usage_fault_reconciliations r ON r.attempt_id = a.attempt_id
    WHERE a.outcome_category IN ('unrepresentable-usage', 'reservation-overage')
      AND r.attempt_id IS NULL
  `);
  const countUnsettledActiveExamTransportsStmt = database.prepare(`
    SELECT COUNT(*) AS count
    FROM ai_usage_attempts
    WHERE operation_kind IN ('exam-generation', 'slide-generation')
      AND transport_state = 'active'
      AND accounting_state = 'unknown-potentially-chargeable'
  `);
  const countUnsettledActiveBlueprintExtractionTransportsStmt = database.prepare(`
    SELECT COUNT(*) AS count
    FROM ai_usage_attempts
    WHERE operation_kind = 'blueprint-extraction'
      AND transport_state = 'active'
      AND accounting_state = 'unknown-potentially-chargeable'
  `);
  const queryMonthTotals = database.prepare(`
    SELECT
      COALESCE(SUM(COALESCE(r.verified_micro_myr, a.effective_micro_myr)), 0) AS committed,
      COUNT(*) AS attempt_count
    FROM ai_usage_attempts a
    LEFT JOIN ai_usage_fault_reconciliations r ON r.attempt_id = a.attempt_id
    WHERE a.accounting_month = ?
      AND a.accounting_state != 'confirmed-not-dispatched'
  `);
  const queryDocumentTotals = database.prepare(`
    SELECT
      COALESCE(SUM(COALESCE(r.verified_micro_myr, a.effective_micro_myr)), 0) AS committed,
      COUNT(*) AS attempt_count
    FROM ai_usage_attempts a
    LEFT JOIN ai_usage_fault_reconciliations r ON r.attempt_id = a.attempt_id
    WHERE a.operation_kind = 'vision'
      AND a.prospective_source_id = ?
      AND a.accounting_state != 'confirmed-not-dispatched'
  `);
  const queryRunTotalsByOperation = database.prepare(`
    SELECT
      COALESCE(SUM(COALESCE(r.verified_micro_myr, a.effective_micro_myr)), 0) AS committed,
      COUNT(*) AS attempt_count
    FROM ai_usage_attempts a
    LEFT JOIN ai_usage_fault_reconciliations r ON r.attempt_id = a.attempt_id
    WHERE a.operation_kind = ?
      AND a.job_id = ?
      AND a.accounting_state != 'confirmed-not-dispatched'
  `);
  const parseAttemptWithReconciliation = (raw: unknown): UsageAttemptRecord => {
    const base = parseRow(raw);
    const recRaw = getReconciliationByAttemptId.get(base.attemptId);
    if (recRaw === undefined) {
      return base;
    }
    return {
      ...base,
      reconciliation: parseReconciliationRow(recRaw),
    };
  };
  const countUnresolvedFaults = (): number => {
    const row = z
      .object({ count: NonNegIntSchema })
      .parse(countUnresolvedExceptionalFaultsStmt.get());
    return row.count;
  };
  const countUnsettledActiveExamTransports = (): number => {
    const row = z
      .object({ count: NonNegIntSchema })
      .parse(countUnsettledActiveExamTransportsStmt.get());
    return row.count;
  };
  const countUnsettledActiveBlueprintExtractionTransports = (): number => {
    const row = z
      .object({ count: NonNegIntSchema })
      .parse(countUnsettledActiveBlueprintExtractionTransportsStmt.get());
    return row.count;
  };
  const isUnresolvedDispatchedAccounting = (record: UsageAttemptRecord): boolean => {
    if (record.dispatchedAt === null) {
      return false;
    }
    if (record.accountingState === "reserved") {
      return true;
    }
    if (record.accountingState === "unknown-potentially-chargeable") {
      return (
        record.outcomeCategory === null || !EXCEPTIONAL_HALT_OUTCOME_SET.has(record.outcomeCategory)
      );
    }
    return false;
  };
  const resolveAuthoritativeMonthlyCapInTx = (
    accountingMonth: string,
    callerCap: number,
    persistCeiling: boolean,
    updatedAt: string,
  ): number => {
    if (persistCeiling && callerCap >= 1) {
      tightenMonthlyPolicyStmt.run(accountingMonth, callerCap, updatedAt);
    }
    const persistedRaw = getMonthlyPolicyStmt.get(accountingMonth);
    if (persistedRaw === undefined) {
      return callerCap;
    }
    const persisted = parseMonthlyPolicyRow(persistedRaw);
    return Math.min(callerCap, persisted.authorizedMonthlyCapMicroMyr);
  };
  const hasConflictingOperationForJob = (
    jobId: string,
    expectedOperation: UsageOperationKind,
  ): boolean => {
    const ops = listDistinctOperationsForJob
      .all(jobId)
      .map((row) => DistinctOperationRowSchema.parse(row).operation_kind);
    return ops.some((op) => op !== expectedOperation);
  };
  const insertVisionReservation = database.prepare(`
    INSERT INTO ai_usage_attempts (
      attempt_id,
      operation_kind,
      job_id,
      authorization_id,
      authorization_binding_sha256,
      prospective_source_id,
      finalized_source_id,
      region_id,
      visual_asset_id,
      owner_process_id,
      requested_model,
      returned_model_version,
      prompt_version,
      response_schema_version,
      accounting_month,
      pricing_version,
      usd_to_myr_rate,
      reserved_micro_myr,
      accounting_state,
      transport_state,
      transport_completed_at,
      transport_recovery_audit_json,
      input_token_count,
      cached_input_token_count,
      output_token_count,
      thinking_token_count,
      total_token_count,
      modality_details_json,
      measured_micro_myr,
      effective_micro_myr,
      overage_micro_myr,
      outcome_category,
      created_at,
      dispatched_at,
      settled_at,
      authorized_monthly_cap_micro_myr,
      authorized_document_cap_micro_myr,
      authorized_max_attempts_per_document,
      authorized_run_cap_micro_myr,
      authorized_max_attempts_per_run
    ) VALUES (
      ?, 'vision', ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'reserved',
      'not-dispatched', NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, 0, NULL, ?, NULL, NULL, ?, ?, ?, NULL, NULL
    )
  `);
  const insertEducationalRunReservation = database.prepare(`
    INSERT INTO ai_usage_attempts (
      attempt_id,
      operation_kind,
      job_id,
      authorization_id,
      authorization_binding_sha256,
      prospective_source_id,
      finalized_source_id,
      region_id,
      visual_asset_id,
      owner_process_id,
      requested_model,
      returned_model_version,
      prompt_version,
      response_schema_version,
      accounting_month,
      pricing_version,
      usd_to_myr_rate,
      reserved_micro_myr,
      accounting_state,
      transport_state,
      transport_completed_at,
      transport_recovery_audit_json,
      input_token_count,
      cached_input_token_count,
      output_token_count,
      thinking_token_count,
      total_token_count,
      modality_details_json,
      measured_micro_myr,
      effective_micro_myr,
      overage_micro_myr,
      outcome_category,
      created_at,
      dispatched_at,
      settled_at,
      authorized_monthly_cap_micro_myr,
      authorized_document_cap_micro_myr,
      authorized_max_attempts_per_document,
      authorized_run_cap_micro_myr,
      authorized_max_attempts_per_run
    ) VALUES (
      ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'reserved',
      'not-dispatched', NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, 0, NULL, ?, NULL, NULL, ?, NULL, NULL, ?, ?
    )
  `);
  const markVisionDispatchedStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET dispatched_at = ?, transport_state = 'active'
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND operation_kind = 'vision'
      AND accounting_state = 'reserved'
      AND dispatched_at IS NULL
      AND transport_state = 'not-dispatched'
      AND authorized_monthly_cap_micro_myr IS NOT NULL
      AND authorized_document_cap_micro_myr IS NOT NULL
      AND authorized_max_attempts_per_document IS NOT NULL
  `);
  const markEducationalRunDispatchedStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET dispatched_at = ?, transport_state = 'active'
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND operation_kind = ?
      AND accounting_state = 'reserved'
      AND dispatched_at IS NULL
      AND transport_state = 'not-dispatched'
      AND authorization_id IS NOT NULL
      AND authorization_binding_sha256 IS NOT NULL
      AND authorized_monthly_cap_micro_myr IS NOT NULL
      AND authorized_run_cap_micro_myr IS NOT NULL
      AND authorized_max_attempts_per_run IS NOT NULL
  `);
  const settleOwnedStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      returned_model_version = ?,
      accounting_state = ?,
      input_token_count = ?,
      cached_input_token_count = ?,
      output_token_count = ?,
      thinking_token_count = ?,
      total_token_count = ?,
      modality_details_json = ?,
      measured_micro_myr = ?,
      effective_micro_myr = ?,
      overage_micro_myr = ?,
      outcome_category = ?,
      settled_at = ?
    WHERE attempt_id = ? AND owner_process_id = ? AND accounting_state = 'reserved'
  `);
  const settleOwnedVisionCompletedTransportStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      returned_model_version = ?,
      accounting_state = ?,
      input_token_count = ?,
      cached_input_token_count = ?,
      output_token_count = ?,
      thinking_token_count = ?,
      total_token_count = ?,
      modality_details_json = ?,
      measured_micro_myr = ?,
      effective_micro_myr = ?,
      overage_micro_myr = ?,
      outcome_category = ?,
      settled_at = ?,
      transport_state = 'completed',
      transport_completed_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND operation_kind = 'vision'
      AND accounting_state = 'reserved'
      AND dispatched_at IS NOT NULL
      AND transport_state = 'active'
  `);
  const settleOwnedAndCompleteTransportStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      returned_model_version = ?,
      accounting_state = ?,
      input_token_count = ?,
      cached_input_token_count = ?,
      output_token_count = ?,
      thinking_token_count = ?,
      total_token_count = ?,
      modality_details_json = ?,
      measured_micro_myr = ?,
      effective_micro_myr = ?,
      overage_micro_myr = ?,
      outcome_category = ?,
      settled_at = ?,
      transport_state = 'completed',
      transport_completed_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND accounting_state = 'reserved'
      AND dispatched_at IS NOT NULL
      AND transport_state = 'active'
  `);
  const reconcileLateUnsettledAndCompleteTransportStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      returned_model_version = ?,
      accounting_state = ?,
      input_token_count = ?,
      cached_input_token_count = ?,
      output_token_count = ?,
      thinking_token_count = ?,
      total_token_count = ?,
      modality_details_json = ?,
      measured_micro_myr = ?,
      effective_micro_myr = ?,
      overage_micro_myr = ?,
      outcome_category = ?,
      settled_at = ?,
      transport_state = 'completed',
      transport_completed_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND accounting_state = 'unknown-potentially-chargeable'
      AND outcome_category = 'unsettled-after-abort'
      AND dispatched_at IS NOT NULL
      AND transport_state = 'active'
  `);
  const completeOwnedTransportStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      transport_state = 'completed',
      transport_completed_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND dispatched_at IS NOT NULL
      AND transport_state = 'active'
  `);
  const recoverActiveTransportOnlyStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      transport_state = 'recovered-abandoned',
      transport_completed_at = ?,
      transport_recovery_audit_json = ?
    WHERE attempt_id = ?
      AND dispatched_at IS NOT NULL
      AND transport_state = 'active'
      AND accounting_state != 'reserved'
  `);
  const recoverActiveTransportRetainHaltStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      accounting_state = 'unknown-potentially-chargeable',
      outcome_category = 'unrepresentable-usage',
      measured_micro_myr = NULL,
      effective_micro_myr = ?,
      settled_at = COALESCE(settled_at, ?),
      transport_state = 'recovered-abandoned',
      transport_completed_at = ?,
      transport_recovery_audit_json = ?
    WHERE attempt_id = ?
      AND dispatched_at IS NOT NULL
      AND transport_state = 'active'
      AND (
        accounting_state = 'reserved'
        OR (
          accounting_state = 'unknown-potentially-chargeable'
          AND (
            outcome_category IS NULL
            OR outcome_category NOT IN ('unrepresentable-usage', 'reservation-overage')
          )
        )
      )
  `);
  const recoverActiveTransportPreserveReserveStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      effective_micro_myr = ?,
      settled_at = COALESCE(settled_at, ?),
      transport_state = 'recovered-abandoned',
      transport_completed_at = ?,
      transport_recovery_audit_json = ?
    WHERE attempt_id = ?
      AND dispatched_at IS NOT NULL
      AND transport_state = 'active'
      AND accounting_state = 'unknown-potentially-chargeable'
  `);
  const recoverActiveTransportAndReservedStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      returned_model_version = NULL,
      accounting_state = 'unknown-potentially-chargeable',
      input_token_count = NULL,
      cached_input_token_count = NULL,
      output_token_count = NULL,
      thinking_token_count = NULL,
      total_token_count = NULL,
      modality_details_json = NULL,
      measured_micro_myr = NULL,
      effective_micro_myr = ?,
      overage_micro_myr = 0,
      outcome_category = 'recovered-abandoned-reservation',
      settled_at = ?,
      transport_state = 'recovered-abandoned',
      transport_completed_at = ?,
      transport_recovery_audit_json = ?
    WHERE attempt_id = ?
      AND dispatched_at IS NOT NULL
      AND transport_state = 'active'
      AND accounting_state = 'reserved'
  `);
  const reconcileLateUnsettledStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      returned_model_version = ?,
      accounting_state = ?,
      input_token_count = ?,
      cached_input_token_count = ?,
      output_token_count = ?,
      thinking_token_count = ?,
      total_token_count = ?,
      modality_details_json = ?,
      measured_micro_myr = ?,
      effective_micro_myr = ?,
      overage_micro_myr = ?,
      outcome_category = ?,
      settled_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND accounting_state = 'unknown-potentially-chargeable'
      AND outcome_category = 'unsettled-after-abort'
  `);
  const releaseOwnedNotDispatchedStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      returned_model_version = NULL,
      accounting_state = 'confirmed-not-dispatched',
      input_token_count = NULL,
      cached_input_token_count = NULL,
      output_token_count = NULL,
      thinking_token_count = NULL,
      total_token_count = NULL,
      modality_details_json = NULL,
      measured_micro_myr = NULL,
      effective_micro_myr = 0,
      overage_micro_myr = 0,
      outcome_category = ?,
      settled_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND accounting_state = 'reserved'
      AND dispatched_at IS NULL
      AND transport_state = 'not-dispatched'
  `);
  const recoverDeadOwnerStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET
      returned_model_version = NULL,
      accounting_state = 'unknown-potentially-chargeable',
      input_token_count = NULL,
      cached_input_token_count = NULL,
      output_token_count = NULL,
      thinking_token_count = NULL,
      total_token_count = NULL,
      modality_details_json = NULL,
      measured_micro_myr = NULL,
      effective_micro_myr = ?,
      overage_micro_myr = 0,
      outcome_category = 'recovered-abandoned-reservation',
      settled_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND accounting_state = 'reserved'
  `);
  const hasFinalizedSourceStmt = database.prepare("SELECT id FROM source_documents WHERE id = ?");
  const hasSourceDocumentsTable =
    database
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'source_documents'")
      .get() !== undefined;
  const selectSourceDocumentForAuthorityStmt = hasSourceDocumentsTable
    ? database.prepare("SELECT payload, original_file_key FROM source_documents WHERE id = ?")
    : undefined;
  const PersistedSourceAuthorityRowSchema = z.object({
    payload: z.string(),
    original_file_key: PrivateFileKeySchema.nullable(),
  });
  const getPersistedSourceDocumentInTx = (
    sourceId: string,
  ):
    | { readonly document: SourceDocument; readonly originalFileKey: PrivateFileKey | null }
    | undefined => {
    if (selectSourceDocumentForAuthorityStmt === undefined) {
      return undefined;
    }
    const parsedId = UuidV4Schema.safeParse(sourceId);
    if (!parsedId.success) {
      return undefined;
    }
    const row = selectSourceDocumentForAuthorityStmt.get(parsedId.data);
    if (row === undefined) {
      return undefined;
    }
    const { payload, original_file_key: originalFileKey } =
      PersistedSourceAuthorityRowSchema.parse(row);
    return {
      document: SourceDocumentSchema.parse(JSON.parse(payload)),
      originalFileKey,
    };
  };
  const associateFinalizedSourceStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET finalized_source_id = ?
    WHERE operation_kind = 'vision'
      AND prospective_source_id = ?
      AND (finalized_source_id IS NULL OR finalized_source_id = ?)
  `);

  const validateAdmissionLimits = (limits: UsageAdmissionLimits): UsageAdmissionLimits => {
    const effectiveMonthlyCapMicroMyr = NonNegIntSchema.parse(limits.effectiveMonthlyCapMicroMyr);
    const perDocumentCapMicroMyr = NonNegIntSchema.parse(limits.perDocumentCapMicroMyr);
    const maxAttemptsPerDocument = z.number().int().positive().parse(limits.maxAttemptsPerDocument);

    if (effectiveMonthlyCapMicroMyr > VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr) {
      throw new Error(
        `effectiveMonthlyCapMicroMyr (${effectiveMonthlyCapMicroMyr}) exceeds approved RM30 monthly cap (${VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr}).`,
      );
    }
    if (perDocumentCapMicroMyr > VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr) {
      throw new Error(
        `perDocumentCapMicroMyr (${perDocumentCapMicroMyr}) exceeds approved RM2 per-document cap (${VISION_EXPENDITURE_LIMITS.perDocumentCapMicroMyr}).`,
      );
    }
    if (maxAttemptsPerDocument > VISION_EXPENDITURE_LIMITS.maxAttemptsPerDocument) {
      throw new Error(
        `maxAttemptsPerDocument (${maxAttemptsPerDocument}) exceeds approved 20-attempt cap.`,
      );
    }

    return {
      effectiveMonthlyCapMicroMyr,
      perDocumentCapMicroMyr,
      maxAttemptsPerDocument,
    };
  };

  const validateEducationalRunLimits = (
    limits: EducationalRunAdmissionLimits,
  ): EducationalRunAdmissionLimits => {
    const effectiveMonthlyCapMicroMyr = z
      .number()
      .int()
      .positive()
      .parse(limits.effectiveMonthlyCapMicroMyr);
    const perRunCapMicroMyr = z.number().int().positive().parse(limits.perRunCapMicroMyr);
    const maxAttemptsPerRun = z.number().int().positive().parse(limits.maxAttemptsPerRun);

    if (
      effectiveMonthlyCapMicroMyr >
      EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr
    ) {
      throw new Error(
        `effectiveMonthlyCapMicroMyr (${effectiveMonthlyCapMicroMyr}) exceeds approved RM30 monthly cap (${EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr}).`,
      );
    }
    if (perRunCapMicroMyr > EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr) {
      throw new Error(
        `perRunCapMicroMyr (${perRunCapMicroMyr}) exceeds approved RM8 per-run cap (${EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr}).`,
      );
    }
    if (maxAttemptsPerRun > EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.maxAttemptsPerRun) {
      throw new Error(
        `maxAttemptsPerRun (${maxAttemptsPerRun}) exceeds approved ${EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.maxAttemptsPerRun}-attempt per-run cap.`,
      );
    }

    return {
      effectiveMonthlyCapMicroMyr,
      perRunCapMicroMyr,
      maxAttemptsPerRun,
    };
  };

  const reserveEducationalRunAttempt = (
    operationKind: EducationalRunOperationKind,
    input: ReserveExamUsageAttemptInput,
  ): ReserveExamUsageAttemptResult => {
    const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
    const runId = UuidV4Schema.parse(input.runId).toLowerCase();
    const authorizationId = UuidV4Schema.parse(input.authorizationId).toLowerCase();
    const authorizationBindingSha256 = Sha256HexSchema.parse(
      input.authorizationBindingSha256.toLowerCase(),
    );
    const accountingMonth = AccountingMonthSchema.parse(input.accountingMonth);
    const reservedMicroMyr = NonNegIntSchema.parse(input.reservedMicroMyr);
    const usdToMyrRate = PositiveFiniteSchema.parse(input.usdToMyrRate);
    const opLabel = formatEducationalOperationLabel(operationKind, true);

    if (input.ownerProcessId.trim().length === 0) {
      throw new Error("ownerProcessId must be a non-empty string.");
    }
    const {
      effectiveMonthlyCapMicroMyr: callerMonthlyCap,
      perRunCapMicroMyr,
      maxAttemptsPerRun,
    } = validateEducationalRunLimits(input.limits);

    return inImmediateTransaction(database, (): ReserveExamUsageAttemptResult => {
      const effectiveMonthlyCap = resolveAuthoritativeMonthlyCapInTx(
        accountingMonth,
        callerMonthlyCap,
        input.persistMonthlyPolicyCeiling === true,
        input.createdAt,
      );
      const monthTotals = SumRowSchema.parse(queryMonthTotals.get(accountingMonth));
      const runTotals = SumRowSchema.parse(queryRunTotalsByOperation.get(operationKind, runId));

      const unresolvedFaultCount = countUnresolvedFaults();
      if (unresolvedFaultCount > 0) {
        return {
          ok: false,
          reason: "DURABLE_ACCOUNTING_FAULT",
          message: `AI expenditure accounting is halted due to ${unresolvedFaultCount} unresolved exceptional accounting fault(s) in SQLite pending operator reconciliation.`,
          monthlyCommittedMicroMyr: monthTotals.committed,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      }

      if (getByAttemptId.get(attemptId) !== undefined) {
        return {
          ok: false,
          reason: "DUPLICATE_ATTEMPT_ID",
          message: `Usage attempt "${attemptId}" has already been reserved or settled.`,
          monthlyCommittedMicroMyr: monthTotals.committed,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      }

      if (hasConflictingOperationForJob(runId, operationKind)) {
        return {
          ok: false,
          reason: "JOB_OPERATION_MISMATCH",
          message: `Run identity is already durably bound to a different AI operation (expected ${operationKind}).`,
          monthlyCommittedMicroMyr: monthTotals.committed,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      }

      // Durable 1:1 authorizationId <-> (runId, authorizationBindingSha256, operationKind) binding across ALL
      // historical rows (including confirmed-not-dispatched) so material, runId, or operation can never drift.
      const priorBindingRows = listBindingRowsForAuthorizationOrRun
        .all(authorizationId, runId)
        .map((row) => AuthorizationBindingRowSchema.parse(row));
      for (const prior of priorBindingRows) {
        const priorJob = prior.job_id.toLowerCase();
        const priorAuth = prior.authorization_id?.toLowerCase() ?? null;
        const priorBinding = prior.authorization_binding_sha256?.toLowerCase() ?? null;
        if (
          prior.operation_kind !== operationKind ||
          priorJob !== runId ||
          priorAuth !== authorizationId ||
          priorBinding !== authorizationBindingSha256
        ) {
          return {
            ok: false,
            reason: "AUTHORIZATION_BINDING_MISMATCH",
            message: `${opLabel} pilot authorization "${authorizationId}" or run "${runId}" is already durably bound to a different run or material fingerprint.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }
      }

      // Durable single-use authorization consumption check (backed by idx_ai_usage_attempts_single_use_authorization).
      const consumedRaw = queryConsumedAuthorizationAttempt.get(authorizationId);
      if (consumedRaw !== undefined) {
        const consumed = ConsumedAuthorizationRowSchema.parse(consumedRaw);
        return {
          ok: false,
          reason: "AUTHORIZATION_ALREADY_CONSUMED",
          message: `Single-use ${opLabel.toLowerCase()} pilot authorization "${authorizationId}" has already been consumed by attempt "${consumed.attempt_id}" (${consumed.accounting_state}/${consumed.transport_state}); issue a new pilot authorization for any subsequent request.`,
          monthlyCommittedMicroMyr: monthTotals.committed,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      }

      // Durable single-in-flight protection across both pending reservations AND active provider
      // transports across exam-generation and blueprint-extraction (even after local deadline/grace
      // expiration or process restart).
      const inFlightRaw = queryInFlightEducationalAttempt.get();
      if (inFlightRaw !== undefined) {
        const active = InFlightExamRowSchema.parse(inFlightRaw);
        const detail =
          active.transport_state === "active"
            ? `underlying provider transport is still active (accounting=${active.accounting_state})`
            : `reservation is pending dispatch`;
        return {
          ok: false,
          reason: "CONCURRENT_OPERATION_ACTIVE",
          message: `An active ${active.operation_kind} attempt ("${active.attempt_id}") is already in flight in SQLite (${detail}); only one live pilot attempt may be active at a time.`,
          monthlyCommittedMicroMyr: monthTotals.committed,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      }

      const activeVisionRaw = queryActiveVisionTransport.get();
      if (activeVisionRaw !== undefined) {
        const activeVision = InFlightExamRowSchema.parse(activeVisionRaw);
        return {
          ok: false,
          reason: "CONCURRENT_OPERATION_ACTIVE",
          message: `${opLabel} admission is temporarily paused while visual extraction transport "${activeVision.attempt_id}" is active in SQLite.`,
          monthlyCommittedMicroMyr: monthTotals.committed,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      }

      if (runTotals.attempt_count + 1 > maxAttemptsPerRun) {
        return {
          ok: false,
          reason: "RUN_ATTEMPT_LIMIT_EXCEEDED",
          message: `${opLabel} run attempt cap reached (${runTotals.attempt_count}/${maxAttemptsPerRun} attempts used).`,
          monthlyCommittedMicroMyr: monthTotals.committed,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      }

      if (runTotals.committed + reservedMicroMyr > perRunCapMicroMyr) {
        return {
          ok: false,
          reason: "RUN_BUDGET_EXCEEDED",
          message: `${opLabel} run expenditure cap exceeded (${runTotals.committed} + ${reservedMicroMyr} > ${perRunCapMicroMyr} micro-MYR).`,
          monthlyCommittedMicroMyr: monthTotals.committed,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      }

      if (monthTotals.committed + reservedMicroMyr > effectiveMonthlyCap) {
        return {
          ok: false,
          reason: "MONTHLY_BUDGET_EXCEEDED",
          message: `Monthly expenditure cap exceeded (${monthTotals.committed} + ${reservedMicroMyr} > ${effectiveMonthlyCap} micro-MYR for ${accountingMonth}).`,
          monthlyCommittedMicroMyr: monthTotals.committed,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      }

      insertEducationalRunReservation.run(
        attemptId,
        operationKind,
        runId,
        authorizationId,
        authorizationBindingSha256,
        input.ownerProcessId,
        input.requestedModel,
        input.promptVersion,
        input.responseSchemaVersion,
        accountingMonth,
        input.pricingVersion,
        usdToMyrRate,
        reservedMicroMyr,
        reservedMicroMyr,
        input.createdAt,
        effectiveMonthlyCap,
        perRunCapMicroMyr,
        maxAttemptsPerRun,
      );

      const inserted = parseRow(getByAttemptId.get(attemptId));
      return {
        ok: true,
        record: inserted,
        monthlyCommittedAfterMicroMyr: monthTotals.committed + reservedMicroMyr,
        runCommittedAfterMicroMyr: runTotals.committed + reservedMicroMyr,
        runAttemptsAfter: runTotals.attempt_count + 1,
      };
    });
  };

  return {
    storageIdentity,

    get(attemptId: string): UsageAttemptRecord | undefined {
      const validId = UuidV4Schema.parse(attemptId).toLowerCase();
      const row = getByAttemptId.get(validId);
      return row === undefined ? undefined : parseAttemptWithReconciliation(row);
    },

    getPersistedSourceDocument(
      sourceId: string,
    ):
      | { readonly document: SourceDocument; readonly originalFileKey: PrivateFileKey | null }
      | undefined {
      return getPersistedSourceDocumentInTx(sourceId);
    },

    listForMonth(accountingMonth: string): readonly UsageAttemptRecord[] {
      const month = AccountingMonthSchema.parse(accountingMonth);
      return listByMonth.all(month).map(parseAttemptWithReconciliation);
    },

    listForOperationAndMonth(
      operationKind: UsageOperationKind,
      accountingMonth: string,
    ): readonly UsageAttemptRecord[] {
      const op = z.enum(USAGE_OPERATION_KINDS).parse(operationKind);
      const month = AccountingMonthSchema.parse(accountingMonth);
      return listByOperationAndMonth.all(op, month).map(parseAttemptWithReconciliation);
    },

    listForProspectiveSource(prospectiveSourceId: string): readonly UsageAttemptRecord[] {
      const id = UuidV4Schema.parse(prospectiveSourceId).toLowerCase();
      return listByProspectiveSource.all(id).map(parseAttemptWithReconciliation);
    },

    listForJob(jobId: string): readonly UsageAttemptRecord[] {
      const id = UuidV4Schema.parse(jobId).toLowerCase();
      return listByJob.all(id).map(parseAttemptWithReconciliation);
    },

    listForRun(runId: string): readonly UsageAttemptRecord[] {
      const id = UuidV4Schema.parse(runId).toLowerCase();
      return listByExamRun.all(id).map(parseAttemptWithReconciliation);
    },

    listForBlueprintExtractionRun(runId: string): readonly UsageAttemptRecord[] {
      const id = UuidV4Schema.parse(runId).toLowerCase();
      return listByBlueprintExtractionRun.all(id).map(parseAttemptWithReconciliation);
    },

    listForAuthorization(authorizationId: string): readonly UsageAttemptRecord[] {
      const id = UuidV4Schema.parse(authorizationId).toLowerCase();
      return listByAuthorizationId.all(id).map(parseAttemptWithReconciliation);
    },

    listActiveTransports(operationKind?: UsageOperationKind): readonly UsageAttemptRecord[] {
      if (operationKind === undefined) {
        return listAllActiveTransports.all().map(parseAttemptWithReconciliation);
      }
      const op = z.enum(USAGE_OPERATION_KINDS).parse(operationKind);
      return listActiveTransportsByOperation.all(op).map(parseAttemptWithReconciliation);
    },

    hasActiveTransport(operationKind?: UsageOperationKind): boolean {
      return this.listActiveTransports(operationKind).length > 0;
    },

    listReserved(): readonly UsageAttemptRecord[] {
      return listAllReserved.all().map(parseAttemptWithReconciliation);
    },

    getMonthlyBudgetPolicy(accountingMonth: string): MonthlyExpenditurePolicyRecord | undefined {
      const month = AccountingMonthSchema.parse(accountingMonth);
      const row = getMonthlyPolicyStmt.get(month);
      return row === undefined ? undefined : parseMonthlyPolicyRow(row);
    },

    /**
     * Atomically inserts or tightens the persisted monthly ceiling for `accountingMonth`.
     * Never silently raises an existing lower ceiling when processes provide inconsistent caps.
     */
    enforceMonthlyBudgetCeiling(
      accountingMonth: string,
      maxMonthlyCapMicroMyr: number,
      updatedAt: string = new Date().toISOString(),
    ): { readonly policy: MonthlyExpenditurePolicyRecord; readonly tightened: boolean } {
      const month = AccountingMonthSchema.parse(accountingMonth);
      const cap = z
        .number()
        .int()
        .min(1)
        .max(VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr)
        .parse(maxMonthlyCapMicroMyr);
      parseIsoTimestampToUtcMonth(updatedAt, "updatedAt");

      return inImmediateTransaction(database, () => {
        const beforeRaw = getMonthlyPolicyStmt.get(month);
        const beforeCap =
          beforeRaw === undefined
            ? null
            : parseMonthlyPolicyRow(beforeRaw).authorizedMonthlyCapMicroMyr;
        tightenMonthlyPolicyStmt.run(month, cap, updatedAt);
        const after = parseMonthlyPolicyRow(getMonthlyPolicyStmt.get(month));
        return {
          policy: after,
          tightened: beforeCap === null || after.authorizedMonthlyCapMicroMyr < beforeCap,
        };
      });
    },

    /**
     * Explicit operator policy update (required to raise a previously tightened monthly ceiling,
     * always bounded <= RM30).
     */
    setAuthorizedMonthlyBudgetPolicy(
      input: SetAuthorizedMonthlyBudgetPolicyInput,
    ): MonthlyExpenditurePolicyRecord {
      if (input.authorizedByOperator !== true) {
        throw new UsageLedgerOwnershipError(
          "Updating the persisted monthly expenditure policy requires explicit operator authorization.",
        );
      }
      const month = AccountingMonthSchema.parse(input.accountingMonth);
      const cap = z
        .number()
        .int()
        .min(1)
        .max(VISION_EXPENDITURE_LIMITS.monthlyApplicationCapMicroMyr)
        .parse(input.authorizedMonthlyCapMicroMyr);
      const updatedAt = input.updatedAt ?? new Date().toISOString();
      parseIsoTimestampToUtcMonth(updatedAt, "updatedAt");

      return inImmediateTransaction(database, () => {
        upsertAuthorizedMonthlyPolicyStmt.run(month, cap, updatedAt);
        return parseMonthlyPolicyRow(getMonthlyPolicyStmt.get(month));
      });
    },

    hasUnresolvedExceptionalFault(): boolean {
      return countUnresolvedFaults() > 0;
    },

    hasUnsettledActiveExamTransport(): boolean {
      return countUnsettledActiveExamTransports() > 0;
    },

    hasUnsettledActiveBlueprintExtractionTransport(): boolean {
      return countUnsettledActiveBlueprintExtractionTransports() > 0;
    },

    hasActiveExamTransport(): boolean {
      return queryActiveExamTransport.get() !== undefined;
    },

    hasActiveBlueprintExtractionTransport(): boolean {
      return queryActiveBlueprintExtractionTransport.get() !== undefined;
    },

    hasActiveVisionTransport(): boolean {
      return queryActiveVisionTransport.get() !== undefined;
    },

    listUnresolvedExceptionalFaults(): readonly UsageAttemptRecord[] {
      return listUnresolvedExceptionalFaultsStmt.all().map(parseAttemptWithReconciliation);
    },

    getReconciliation(attemptId: string): VisionFaultReconciliationRecord | undefined {
      const validId = UuidV4Schema.parse(attemptId).toLowerCase();
      const row = getReconciliationByAttemptId.get(validId);
      return row === undefined ? undefined : parseReconciliationRow(row);
    },

    getMonthlySummary(accountingMonth: string): UsageAccountingSummary {
      return summarizeRecords(this.listForMonth(accountingMonth));
    },

    getOperationMonthlySummary(
      operationKind: UsageOperationKind,
      accountingMonth: string,
    ): UsageAccountingSummary {
      return summarizeRecords(this.listForOperationAndMonth(operationKind, accountingMonth));
    },

    getDocumentSummary(prospectiveSourceId: string): UsageAccountingSummary {
      return summarizeRecords(this.listForProspectiveSource(prospectiveSourceId));
    },

    getRunSummary(runId: string): UsageAccountingSummary {
      return summarizeRecords(this.listForRun(runId));
    },

    getBlueprintExtractionRunSummary(runId: string): UsageAccountingSummary {
      return summarizeRecords(this.listForBlueprintExtractionRun(runId));
    },

    /**
     * Atomically verifies durable job-to-source 1:1 identity binding and expenditure caps, then
     * inserts a durable `'reserved'` vision row inside `BEGIN IMMEDIATE` BEFORE external dispatch.
     */
    reserveAttempt(input: ReserveUsageAttemptInput): ReserveUsageAttemptResult {
      const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      const jobId = UuidV4Schema.parse(input.jobId).toLowerCase();
      const prospectiveSourceId = UuidV4Schema.parse(input.prospectiveSourceId).toLowerCase();
      const visualAssetId = UuidV4Schema.parse(input.visualAssetId).toLowerCase();
      const accountingMonth = AccountingMonthSchema.parse(input.accountingMonth);
      const reservedMicroMyr = NonNegIntSchema.parse(input.reservedMicroMyr);
      const usdToMyrRate = PositiveFiniteSchema.parse(input.usdToMyrRate);

      if (input.regionId.trim().length === 0) {
        throw new Error("regionId must be a non-empty string.");
      }
      if (input.ownerProcessId.trim().length === 0) {
        throw new Error("ownerProcessId must be a non-empty string.");
      }
      const {
        effectiveMonthlyCapMicroMyr: callerMonthlyCap,
        perDocumentCapMicroMyr: perDocumentCap,
        maxAttemptsPerDocument,
      } = validateAdmissionLimits(input.limits);

      return inImmediateTransaction(database, (): ReserveUsageAttemptResult => {
        const effectiveMonthlyCap = resolveAuthoritativeMonthlyCapInTx(
          accountingMonth,
          callerMonthlyCap,
          input.persistMonthlyPolicyCeiling === true,
          input.createdAt,
        );
        const monthTotals = SumRowSchema.parse(queryMonthTotals.get(accountingMonth));
        const docTotals = SumRowSchema.parse(queryDocumentTotals.get(prospectiveSourceId));

        // Authoritative durable halt check inside BEGIN IMMEDIATE: prevents bypass across
        // restarts, guard/connection replacement, operations, month rollover, or unrelated jobs.
        const unresolvedFaultCount = countUnresolvedFaults();
        if (unresolvedFaultCount > 0) {
          return {
            ok: false,
            reason: "DURABLE_ACCOUNTING_FAULT",
            message: `AI expenditure accounting is halted due to ${unresolvedFaultCount} unresolved exceptional accounting fault(s) in SQLite pending operator reconciliation.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
          };
        }

        const activeNonVisionRaw = queryActiveNonVisionTransport.get();
        if (activeNonVisionRaw !== undefined) {
          const activeNonVision = InFlightExamRowSchema.parse(activeNonVisionRaw);
          const operationLabel = formatEducationalOperationLabel(activeNonVision.operation_kind);
          if (activeNonVision.accounting_state === "unknown-potentially-chargeable") {
            return {
              ok: false,
              reason: "DURABLE_ACCOUNTING_FAULT",
              message: `AI expenditure accounting is halted across live operations while ${operationLabel} attempt "${activeNonVision.attempt_id}" has an unsettled active transport pending reconciliation or audited recovery.`,
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: docTotals.committed,
              documentAttempts: docTotals.attempt_count,
            };
          }
          return {
            ok: false,
            reason: "CONCURRENT_OPERATION_ACTIVE",
            message: `Visual extraction admission is temporarily paused while ${operationLabel} transport "${activeNonVision.attempt_id}" is active in SQLite.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
          };
        }

        if (getByAttemptId.get(attemptId) !== undefined) {
          return {
            ok: false,
            reason: "DUPLICATE_ATTEMPT_ID",
            message: `Usage attempt "${attemptId}" has already been reserved or settled.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
          };
        }

        if (hasConflictingOperationForJob(jobId, "vision")) {
          return {
            ok: false,
            reason: "JOB_OPERATION_MISMATCH",
            message: "Job identity is already durably bound to a non-vision AI operation.",
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
          };
        }

        // Durable 1:1 jobId <-> prospectiveSourceId identity binding (case-insensitive across all months/states).
        const existingSourcesForJob = listDistinctSourcesForJob
          .all(jobId)
          .map((row) => DistinctSourceRowSchema.parse(row));
        const boundSourceForJob =
          existingSourcesForJob.length > 0
            ? existingSourcesForJob[0]!.prospective_source_id.toLowerCase()
            : null;
        if (
          existingSourcesForJob.length > 1 ||
          (boundSourceForJob !== null && boundSourceForJob !== prospectiveSourceId)
        ) {
          const establishedDocTotals =
            boundSourceForJob !== null
              ? SumRowSchema.parse(queryDocumentTotals.get(boundSourceForJob))
              : docTotals;
          return {
            ok: false,
            reason: "JOB_SOURCE_MISMATCH",
            message:
              "Ingestion job is already durably bound to a different prospective source identity.",
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: establishedDocTotals.committed,
            documentAttempts: establishedDocTotals.attempt_count,
          };
        }

        const existingJobsForSource = listDistinctJobsForSource
          .all(prospectiveSourceId)
          .map((row) => DistinctJobRowSchema.parse(row));
        const boundJobForSource =
          existingJobsForSource.length > 0 ? existingJobsForSource[0]!.job_id.toLowerCase() : null;
        if (
          existingJobsForSource.length > 1 ||
          (boundJobForSource !== null && boundJobForSource !== jobId)
        ) {
          return {
            ok: false,
            reason: "JOB_SOURCE_MISMATCH",
            message:
              "Prospective source identity is already durably bound to a different ingestion job.",
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
          };
        }

        if (docTotals.attempt_count + 1 > maxAttemptsPerDocument) {
          return {
            ok: false,
            reason: "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED",
            message: `Document attempt cap reached (${docTotals.attempt_count}/${maxAttemptsPerDocument} attempts used).`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
          };
        }

        if (docTotals.committed + reservedMicroMyr > perDocumentCap) {
          return {
            ok: false,
            reason: "DOCUMENT_BUDGET_EXCEEDED",
            message: `Per-document expenditure cap exceeded (${docTotals.committed} + ${reservedMicroMyr} > ${perDocumentCap} micro-MYR).`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
          };
        }

        if (monthTotals.committed + reservedMicroMyr > effectiveMonthlyCap) {
          return {
            ok: false,
            reason: "MONTHLY_BUDGET_EXCEEDED",
            message: `Monthly expenditure cap exceeded (${monthTotals.committed} + ${reservedMicroMyr} > ${effectiveMonthlyCap} micro-MYR for ${accountingMonth}).`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
          };
        }

        insertVisionReservation.run(
          attemptId,
          jobId,
          prospectiveSourceId,
          input.regionId,
          visualAssetId,
          input.ownerProcessId,
          input.requestedModel,
          input.promptVersion,
          input.responseSchemaVersion,
          accountingMonth,
          input.pricingVersion,
          usdToMyrRate,
          reservedMicroMyr,
          reservedMicroMyr,
          input.createdAt,
          effectiveMonthlyCap,
          perDocumentCap,
          maxAttemptsPerDocument,
        );

        const inserted = parseRow(getByAttemptId.get(attemptId));
        return {
          ok: true,
          record: inserted,
          monthlyCommittedAfterMicroMyr: monthTotals.committed + reservedMicroMyr,
          documentCommittedAfterMicroMyr: docTotals.committed + reservedMicroMyr,
          documentAttemptsAfter: docTotals.attempt_count + 1,
        };
      });
    },

    /**
     * Atomically verifies durable exceptional faults, immutable 1:1 authorization-to-run/material
     * binding, single-use authorization consumption, database-level single in-flight educational
     * exclusivity (across both pending reservations and active provider transports, and across
     * exam-generation, blueprint-extraction, and active vision transports), operation-scoped
     * run limits, and the shared RM30 UTC monthly ceiling inside `BEGIN IMMEDIATE` BEFORE any
     * external provider dispatch.
     */
    reserveExamAttempt(input: ReserveExamUsageAttemptInput): ReserveExamUsageAttemptResult {
      const operationKind = z
        .enum(["exam-generation", "slide-generation"])
        .parse(input.operationKind ?? "exam-generation");
      return reserveEducationalRunAttempt(operationKind, input);
    },

    reserveBlueprintExtractionAttempt(
      input: ReserveBlueprintExtractionUsageAttemptInput,
    ): ReserveBlueprintExtractionUsageAttemptResult {
      return reserveEducationalRunAttempt("blueprint-extraction", input);
    },

    /**
     * Owner-qualified single-use dispatch claim inside `BEGIN IMMEDIATE` that revalidates:
     * 1. Attempt existence, operation identity, and owner authorization.
     * 2. Pending `'reserved'` state with `dispatched_at IS NULL`.
     * 3. UTC-month alignment (`existing.accountingMonth === dispatchMonth`): a reservation from
     *    a previous UTC month never authorizes a new dispatch without fresh re-admission.
     * 4. Stored immutable admission limits and persisted monthly expenditure policy.
     * 5. Absence of unresolved durable exceptional accounting faults across all operations.
     * 6. Recomputed reconciled shared monthly total and operation-specific caps.
     *
     * Stamps `dispatched_at` ONLY when every condition remains satisfied. On refusal, preserves
     * `dispatched_at = NULL` without mutating or rolling back any separate settlement.
     */
    claimAttemptDispatch(input: ClaimAttemptDispatchInput): ClaimAttemptDispatchResult {
      const validId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      if (input.ownerProcessId.trim().length === 0) {
        throw new Error("ownerProcessId is required to claim dispatch.");
      }
      if (input.dispatchedAt.trim().length === 0) {
        throw new Error("dispatchedAt is required to claim dispatch.");
      }
      const dispatchMonth = parseIsoTimestampToUtcMonth(input.dispatchedAt, "dispatchedAt");
      const suppliedVisionLimits =
        input.limits !== undefined ? validateAdmissionLimits(input.limits) : undefined;
      const suppliedRunLimits =
        input.runLimits !== undefined ? validateEducationalRunLimits(input.runLimits) : undefined;
      const expectedAuthorizationId =
        input.expectedAuthorizationId !== undefined
          ? UuidV4Schema.parse(input.expectedAuthorizationId).toLowerCase()
          : undefined;
      const expectedAuthorizationBindingSha256 =
        input.expectedAuthorizationBindingSha256 !== undefined
          ? Sha256HexSchema.parse(input.expectedAuthorizationBindingSha256.toLowerCase())
          : undefined;

      return inImmediateTransaction(database, (): ClaimAttemptDispatchResult => {
        const existingRaw = getByAttemptId.get(validId);
        if (existingRaw === undefined) {
          throw new Error(`Cannot mark unknown usage attempt "${validId}" as dispatched.`);
        }
        const existing = parseRow(existingRaw);
        if (
          input.expectedOperationKind !== undefined &&
          existing.operationKind !== input.expectedOperationKind
        ) {
          throw new UsageLedgerOwnershipError(
            `Usage attempt "${validId}" belongs to operation "${existing.operationKind}", not "${input.expectedOperationKind}".`,
          );
        }
        if (existing.ownerProcessId !== input.ownerProcessId) {
          throw new UsageLedgerOwnershipError(
            `Foreign owner is not authorized to claim dispatch for usage attempt "${validId}".`,
          );
        }
        if (existing.accountingState !== "reserved") {
          throw new UsageLedgerConflictError(
            `Cannot mark settled usage attempt "${validId}" (${existing.accountingState}) as dispatched.`,
          );
        }
        if (existing.dispatchedAt !== null || existing.transportState !== "not-dispatched") {
          throw new UsageLedgerConflictError(
            `Usage attempt "${validId}" has already been claimed for dispatch; duplicate dispatch claims are prohibited.`,
          );
        }
        if (existing.operationKind === "vision" && suppliedRunLimits !== undefined) {
          throw new Error(
            `Cannot supply educational runLimits when claiming dispatch for vision attempt "${validId}".`,
          );
        }
        if (
          isEducationalRunOperationKind(existing.operationKind) &&
          suppliedVisionLimits !== undefined
        ) {
          throw new Error(
            `Cannot supply vision document limits when claiming dispatch for ${existing.operationKind} attempt "${validId}".`,
          );
        }

        const monthTotals = SumRowSchema.parse(queryMonthTotals.get(existing.accountingMonth));
        const docTotals =
          existing.operationKind === "vision" && existing.prospectiveSourceId !== null
            ? SumRowSchema.parse(queryDocumentTotals.get(existing.prospectiveSourceId))
            : { committed: 0, attempt_count: 0 };
        const runTotals = isEducationalRunOperationKind(existing.operationKind)
          ? SumRowSchema.parse(
              queryRunTotalsByOperation.get(existing.operationKind, existing.jobId),
            )
          : { committed: 0, attempt_count: 0 };

        const persistedPolicyRaw = getMonthlyPolicyStmt.get(existing.accountingMonth);
        const persistedMonthlyCap =
          persistedPolicyRaw === undefined
            ? null
            : parseMonthlyPolicyRow(persistedPolicyRaw).authorizedMonthlyCapMicroMyr;

        if (existing.accountingMonth !== dispatchMonth) {
          return {
            ok: false,
            reason: "ACCOUNTING_MONTH_ROLLOVER",
            message: `Usage attempt "${validId}" was reserved in UTC month ${existing.accountingMonth} and cannot authorize a new dispatch in ${dispatchMonth} without fresh re-admission.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        if (existing.operationKind === "vision") {
          // Legacy historical reservations from pre-v5 databases without stored admission-limit
          // metadata must never automatically receive dispatch authorization under permissive defaults.
          if (existing.authorizedLimits === null || existing.prospectiveSourceId === null) {
            return {
              ok: false,
              reason: "MISSING_AUTHORIZED_LIMITS",
              message: `Usage attempt "${validId}" lacks recorded reservation admission limits and cannot be authorized for dispatch.`,
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: docTotals.committed,
              documentAttempts: docTotals.attempt_count,
              runCommittedMicroMyr: 0,
              runAttempts: 0,
            };
          }

          const storedLimits = existing.authorizedLimits;
          let effectiveMonthlyCapMicroMyr =
            suppliedVisionLimits !== undefined
              ? Math.min(
                  storedLimits.effectiveMonthlyCapMicroMyr,
                  suppliedVisionLimits.effectiveMonthlyCapMicroMyr,
                )
              : storedLimits.effectiveMonthlyCapMicroMyr;
          if (persistedMonthlyCap !== null) {
            effectiveMonthlyCapMicroMyr = Math.min(
              effectiveMonthlyCapMicroMyr,
              persistedMonthlyCap,
            );
          }
          const perDocumentCapMicroMyr =
            suppliedVisionLimits !== undefined
              ? Math.min(
                  storedLimits.perDocumentCapMicroMyr,
                  suppliedVisionLimits.perDocumentCapMicroMyr,
                )
              : storedLimits.perDocumentCapMicroMyr;
          const maxAttemptsPerDocument =
            suppliedVisionLimits !== undefined
              ? Math.min(
                  storedLimits.maxAttemptsPerDocument,
                  suppliedVisionLimits.maxAttemptsPerDocument,
                )
              : storedLimits.maxAttemptsPerDocument;

          const unresolvedFaultCount = countUnresolvedFaults();
          if (unresolvedFaultCount > 0) {
            return {
              ok: false,
              reason: "DURABLE_ACCOUNTING_FAULT",
              message: `AI expenditure accounting is halted due to ${unresolvedFaultCount} unresolved exceptional accounting fault(s) in SQLite pending operator reconciliation.`,
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: docTotals.committed,
              documentAttempts: docTotals.attempt_count,
              runCommittedMicroMyr: 0,
              runAttempts: 0,
            };
          }

          const activeNonVisionRaw = queryActiveNonVisionTransport.get();
          if (activeNonVisionRaw !== undefined) {
            const activeNonVision = InFlightExamRowSchema.parse(activeNonVisionRaw);
            const operationLabel = formatEducationalOperationLabel(activeNonVision.operation_kind);
            if (activeNonVision.accounting_state === "unknown-potentially-chargeable") {
              return {
                ok: false,
                reason: "DURABLE_ACCOUNTING_FAULT",
                message: `AI expenditure accounting is halted across live operations while ${operationLabel} attempt "${activeNonVision.attempt_id}" has an unsettled active transport pending reconciliation or audited recovery.`,
                monthlyCommittedMicroMyr: monthTotals.committed,
                documentCommittedMicroMyr: docTotals.committed,
                documentAttempts: docTotals.attempt_count,
                runCommittedMicroMyr: 0,
                runAttempts: 0,
              };
            }
            return {
              ok: false,
              reason: "CONCURRENT_OPERATION_ACTIVE",
              message: `Visual extraction dispatch is temporarily paused while ${operationLabel} transport "${activeNonVision.attempt_id}" is active in SQLite.`,
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: docTotals.committed,
              documentAttempts: docTotals.attempt_count,
              runCommittedMicroMyr: 0,
              runAttempts: 0,
            };
          }

          if (hasConflictingOperationForJob(existing.jobId, "vision")) {
            return {
              ok: false,
              reason: "JOB_OPERATION_MISMATCH",
              message: "Ingestion job is durably bound to a conflicting AI operation.",
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: docTotals.committed,
              documentAttempts: docTotals.attempt_count,
              runCommittedMicroMyr: 0,
              runAttempts: 0,
            };
          }

          const existingSourcesForJob = listDistinctSourcesForJob
            .all(existing.jobId)
            .map((row) => DistinctSourceRowSchema.parse(row));
          const boundSourceForJob =
            existingSourcesForJob.length > 0
              ? existingSourcesForJob[0]!.prospective_source_id.toLowerCase()
              : null;
          if (
            existingSourcesForJob.length > 1 ||
            (boundSourceForJob !== null &&
              boundSourceForJob !== existing.prospectiveSourceId.toLowerCase())
          ) {
            const establishedDocTotals =
              boundSourceForJob !== null
                ? SumRowSchema.parse(queryDocumentTotals.get(boundSourceForJob))
                : docTotals;
            return {
              ok: false,
              reason: "JOB_SOURCE_MISMATCH",
              message:
                "Ingestion job is durably bound to a conflicting prospective source identity.",
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: establishedDocTotals.committed,
              documentAttempts: establishedDocTotals.attempt_count,
              runCommittedMicroMyr: 0,
              runAttempts: 0,
            };
          }

          const existingJobsForSource = listDistinctJobsForSource
            .all(existing.prospectiveSourceId)
            .map((row) => DistinctJobRowSchema.parse(row));
          const boundJobForSource =
            existingJobsForSource.length > 0
              ? existingJobsForSource[0]!.job_id.toLowerCase()
              : null;
          if (
            existingJobsForSource.length > 1 ||
            (boundJobForSource !== null && boundJobForSource !== existing.jobId.toLowerCase())
          ) {
            return {
              ok: false,
              reason: "JOB_SOURCE_MISMATCH",
              message:
                "Prospective source identity is durably bound to a conflicting ingestion job.",
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: docTotals.committed,
              documentAttempts: docTotals.attempt_count,
              runCommittedMicroMyr: 0,
              runAttempts: 0,
            };
          }

          if (docTotals.attempt_count > maxAttemptsPerDocument) {
            return {
              ok: false,
              reason: "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED",
              message: `Document attempt cap exceeded at dispatch (${docTotals.attempt_count}/${maxAttemptsPerDocument} attempts committed).`,
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: docTotals.committed,
              documentAttempts: docTotals.attempt_count,
              runCommittedMicroMyr: 0,
              runAttempts: 0,
            };
          }

          if (docTotals.committed > perDocumentCapMicroMyr) {
            return {
              ok: false,
              reason: "DOCUMENT_BUDGET_EXCEEDED",
              message: `Per-document expenditure cap exceeded at dispatch (${docTotals.committed} > ${perDocumentCapMicroMyr} micro-MYR including this reservation).`,
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: docTotals.committed,
              documentAttempts: docTotals.attempt_count,
              runCommittedMicroMyr: 0,
              runAttempts: 0,
            };
          }

          if (monthTotals.committed > effectiveMonthlyCapMicroMyr) {
            return {
              ok: false,
              reason: "MONTHLY_BUDGET_EXCEEDED",
              message: `Monthly expenditure cap exceeded at dispatch (${monthTotals.committed} > ${effectiveMonthlyCapMicroMyr} micro-MYR for ${existing.accountingMonth} including this reservation).`,
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: docTotals.committed,
              documentAttempts: docTotals.attempt_count,
              runCommittedMicroMyr: 0,
              runAttempts: 0,
            };
          }

          const updateResult = markVisionDispatchedStmt.run(
            input.dispatchedAt,
            validId,
            input.ownerProcessId,
          );
          if (updateResult.changes !== 1) {
            throw new UsageLedgerConflictError(
              `Failed to claim exclusive dispatch ownership for usage attempt "${validId}".`,
            );
          }

          return {
            ok: true,
            record: parseRow(getByAttemptId.get(validId)),
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
            runCommittedMicroMyr: 0,
            runAttempts: 0,
          };
        }

        // Exam-generation dispatch claim revalidation
        if (
          existing.authorizedRunLimits === null ||
          existing.authorizationId === null ||
          existing.authorizationBindingSha256 === null
        ) {
          return {
            ok: false,
            reason: "MISSING_AUTHORIZED_LIMITS",
            message: `Educational usage attempt "${validId}" lacks recorded run admission limits or immutable pilot authorization binding and cannot be authorized for dispatch.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        if (
          (expectedAuthorizationId !== undefined &&
            existing.authorizationId.toLowerCase() !== expectedAuthorizationId) ||
          (expectedAuthorizationBindingSha256 !== undefined &&
            existing.authorizationBindingSha256.toLowerCase() !==
              expectedAuthorizationBindingSha256)
        ) {
          return {
            ok: false,
            reason: "AUTHORIZATION_BINDING_MISMATCH",
            message: `Educational usage attempt "${validId}" does not match the expected single-use pilot authorization binding.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        const otherConsumedRaw = queryOtherConsumedAuthorizationAttempt.get(
          existing.authorizationId.toLowerCase(),
          validId,
        );
        if (otherConsumedRaw !== undefined) {
          const consumed = ConsumedAuthorizationRowSchema.parse(otherConsumedRaw);
          return {
            ok: false,
            reason: "AUTHORIZATION_ALREADY_CONSUMED",
            message: `Single-use educational pilot authorization "${existing.authorizationId}" is already consumed by attempt "${consumed.attempt_id}".`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        const otherInFlightRaw = queryOtherInFlightEducationalAttempt.get(validId);
        if (otherInFlightRaw !== undefined) {
          const active = InFlightExamRowSchema.parse(otherInFlightRaw);
          return {
            ok: false,
            reason: "CONCURRENT_OPERATION_ACTIVE",
            message: `Another ${active.operation_kind} attempt ("${active.attempt_id}") is already active in SQLite (${active.accounting_state}/${active.transport_state}).`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        const activeVisionRaw = queryActiveVisionTransport.get();
        if (activeVisionRaw !== undefined) {
          const activeVision = InFlightExamRowSchema.parse(activeVisionRaw);
          return {
            ok: false,
            reason: "CONCURRENT_OPERATION_ACTIVE",
            message: `${formatEducationalOperationLabel(existing.operationKind, true)} dispatch is temporarily paused while visual extraction transport "${activeVision.attempt_id}" is active in SQLite.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        const storedRunLimits = existing.authorizedRunLimits;
        let effectiveMonthlyCapMicroMyr =
          suppliedRunLimits !== undefined
            ? Math.min(
                storedRunLimits.effectiveMonthlyCapMicroMyr,
                suppliedRunLimits.effectiveMonthlyCapMicroMyr,
              )
            : storedRunLimits.effectiveMonthlyCapMicroMyr;
        if (persistedMonthlyCap !== null) {
          effectiveMonthlyCapMicroMyr = Math.min(effectiveMonthlyCapMicroMyr, persistedMonthlyCap);
        }
        const perRunCapMicroMyr =
          suppliedRunLimits !== undefined
            ? Math.min(storedRunLimits.perRunCapMicroMyr, suppliedRunLimits.perRunCapMicroMyr)
            : storedRunLimits.perRunCapMicroMyr;
        const maxAttemptsPerRun =
          suppliedRunLimits !== undefined
            ? Math.min(storedRunLimits.maxAttemptsPerRun, suppliedRunLimits.maxAttemptsPerRun)
            : storedRunLimits.maxAttemptsPerRun;

        const unresolvedFaultCount = countUnresolvedFaults();
        if (unresolvedFaultCount > 0) {
          return {
            ok: false,
            reason: "DURABLE_ACCOUNTING_FAULT",
            message: `AI expenditure accounting is halted due to ${unresolvedFaultCount} unresolved exceptional accounting fault(s) in SQLite pending operator reconciliation.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        if (hasConflictingOperationForJob(existing.jobId, existing.operationKind)) {
          return {
            ok: false,
            reason: "JOB_OPERATION_MISMATCH",
            message: `Run is durably bound to a conflicting AI operation (expected ${existing.operationKind}).`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        if (runTotals.attempt_count > maxAttemptsPerRun) {
          return {
            ok: false,
            reason: "RUN_ATTEMPT_LIMIT_EXCEEDED",
            message: `Educational generation run attempt cap exceeded at dispatch (${runTotals.attempt_count}/${maxAttemptsPerRun} attempts committed).`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        if (runTotals.committed > perRunCapMicroMyr) {
          return {
            ok: false,
            reason: "RUN_BUDGET_EXCEEDED",
            message: `Educational generation run expenditure cap exceeded at dispatch (${runTotals.committed} > ${perRunCapMicroMyr} micro-MYR including this reservation).`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        if (monthTotals.committed > effectiveMonthlyCapMicroMyr) {
          return {
            ok: false,
            reason: "MONTHLY_BUDGET_EXCEEDED",
            message: `Monthly expenditure cap exceeded at dispatch (${monthTotals.committed} > ${effectiveMonthlyCapMicroMyr} micro-MYR for ${existing.accountingMonth} including this reservation).`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: 0,
            documentAttempts: 0,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        // Execute any transactional source-authority verification INSIDE this exact BEGIN IMMEDIATE
        // transaction so no separate SQLite connection can delete or amend persisted source rows
        // between authority verification and the irreversible dispatch stamp (`PF-06.2B-R2`).
        if (input.verifyAuthorityInTx !== undefined) {
          const authorityCheck = input.verifyAuthorityInTx({
            getPersistedSourceDocument: getPersistedSourceDocumentInTx,
          });
          if (!authorityCheck.ok) {
            return {
              ok: false,
              reason: "SOURCE_AUTHORITY_INVALID",
              message: authorityCheck.message,
              monthlyCommittedMicroMyr: monthTotals.committed,
              documentCommittedMicroMyr: 0,
              documentAttempts: 0,
              runCommittedMicroMyr: runTotals.committed,
              runAttempts: runTotals.attempt_count,
            };
          }
        }

        const updateResult = markEducationalRunDispatchedStmt.run(
          input.dispatchedAt,
          validId,
          input.ownerProcessId,
          existing.operationKind,
        );
        if (updateResult.changes !== 1) {
          throw new UsageLedgerConflictError(
            `Failed to claim exclusive dispatch ownership for educational usage attempt "${validId}".`,
          );
        }

        return {
          ok: true,
          record: parseRow(getByAttemptId.get(validId)),
          monthlyCommittedMicroMyr: monthTotals.committed,
          documentCommittedMicroMyr: 0,
          documentAttempts: 0,
          runCommittedMicroMyr: runTotals.committed,
          runAttempts: runTotals.attempt_count,
        };
      });
    },

    /**
     * Throwing wrapper around `claimAttemptDispatch()` enforcing the reservation's stored
     * `authorizedLimits` (never falling back to permissive global defaults when `limits` is omitted).
     */
    markAttemptDispatched(
      attemptId: string,
      ownerProcessId: string,
      dispatchedAt: string,
      limits?: UsageAdmissionLimits,
    ): UsageAttemptRecord {
      const claimed = this.claimAttemptDispatch({
        attemptId,
        ownerProcessId,
        dispatchedAt,
        ...(limits !== undefined ? { limits } : {}),
      });
      if (!claimed.ok) {
        throw new UsageLedgerDispatchRefusedError(claimed.reason, claimed.message);
      }
      return claimed.record;
    },

    /**
     * Owner-qualified idempotent settlement inside `BEGIN IMMEDIATE`.
     * Refuses foreign owners, cross-operation settlement, conflicting re-settlements, and releasing
     * a reservation as `confirmed-not-dispatched` once `dispatched_at` has been stamped.
     */
    settleAttempt(input: SettleUsageAttemptInput): UsageAttemptRecord {
      const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      if (input.ownerProcessId.trim().length === 0) {
        throw new Error("ownerProcessId is required to settle a usage attempt.");
      }
      const outcomeCategory = UsageOutcomeCategorySchema.parse(input.outcomeCategory);

      return inImmediateTransaction(database, () => {
        const existingRaw = getByAttemptId.get(attemptId);
        if (existingRaw === undefined) {
          throw new Error(`Cannot settle unknown usage attempt "${attemptId}".`);
        }
        const existing = parseRow(existingRaw);

        if (
          input.expectedOperationKind !== undefined &&
          existing.operationKind !== input.expectedOperationKind
        ) {
          throw new UsageLedgerOwnershipError(
            `Usage attempt "${attemptId}" belongs to operation "${existing.operationKind}", not "${input.expectedOperationKind}".`,
          );
        }

        if (existing.ownerProcessId !== input.ownerProcessId) {
          throw new UsageLedgerOwnershipError(
            `Foreign owner is not authorized to settle or release usage attempt "${attemptId}".`,
          );
        }

        const validatedReturnedModelVersion =
          input.accountingState === "confirmed-not-dispatched"
            ? null
            : assertValidPersistedReturnedModelVersion(
                input.returnedModelVersion,
                existing.requestedModel,
              );

        if (existing.accountingState !== "reserved") {
          if (settlementMatchesExisting(existing, input)) {
            return existing;
          }
          throw new UsageLedgerConflictError(
            `Conflicting repeated settlement for usage attempt "${attemptId}" (already "${existing.accountingState}").`,
          );
        }

        if (input.accountingState === "confirmed-not-dispatched") {
          if (existing.dispatchedAt !== null || existing.transportState !== "not-dispatched") {
            throw new UsageLedgerConflictError(
              `Cannot release usage attempt "${attemptId}" as confirmed-not-dispatched after dispatch was initiated.`,
            );
          }
          const releaseResult = releaseOwnedNotDispatchedStmt.run(
            outcomeCategory,
            input.settledAt,
            attemptId,
            input.ownerProcessId,
          );
          if (releaseResult.changes !== 1) {
            throw new UsageLedgerConflictError(
              `Failed to release usage attempt "${attemptId}" as confirmed-not-dispatched.`,
            );
          }
          return parseRow(getByAttemptId.get(attemptId));
        }

        // Vision maintains backward-compatible settlement completion when dispatched and not hung
        // past abort grace; educational examination transport completion is strictly decoupled and
        // MUST happen through owner-qualified `completeAttemptTransport()` after observed I/O end.
        const autoCompleteVisionTransport =
          existing.operationKind === "vision" &&
          existing.dispatchedAt !== null &&
          existing.transportState === "active" &&
          outcomeCategory !== "unsettled-after-abort";

        if (input.accountingState === "measured") {
          const measuredMicroMyr = RepresentableMicroMyrSchema.parse(input.measuredMicroMyr);
          const overageMicroMyr = Math.max(0, measuredMicroMyr - existing.reservedMicroMyr);
          const updateResult = autoCompleteVisionTransport
            ? settleOwnedVisionCompletedTransportStmt.run(
                validatedReturnedModelVersion,
                "measured",
                RepresentableTokenCountSchema.parse(input.inputTokenCount),
                RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
                RepresentableTokenCountSchema.parse(input.outputTokenCount),
                RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
                input.totalTokenCount === null
                  ? null
                  : RepresentableTokenCountSchema.parse(input.totalTokenCount),
                serializeModalityDetails(input.modalityDetails),
                measuredMicroMyr,
                measuredMicroMyr,
                overageMicroMyr,
                outcomeCategory,
                input.settledAt,
                input.settledAt,
                attemptId,
                input.ownerProcessId,
              )
            : settleOwnedStmt.run(
                validatedReturnedModelVersion,
                "measured",
                RepresentableTokenCountSchema.parse(input.inputTokenCount),
                RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
                RepresentableTokenCountSchema.parse(input.outputTokenCount),
                RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
                input.totalTokenCount === null
                  ? null
                  : RepresentableTokenCountSchema.parse(input.totalTokenCount),
                serializeModalityDetails(input.modalityDetails),
                measuredMicroMyr,
                measuredMicroMyr,
                overageMicroMyr,
                outcomeCategory,
                input.settledAt,
                attemptId,
                input.ownerProcessId,
              );
          if (updateResult.changes !== 1) {
            throw new UsageLedgerConflictError(
              `Failed to settle usage attempt "${attemptId}" under owner qualification.`,
            );
          }
          return parseRow(getByAttemptId.get(attemptId));
        }

        const lowerBound = RepresentableMicroMyrSchema.parse(input.knownLowerBoundMicroMyr);
        const effectiveMicroMyr = Math.max(existing.reservedMicroMyr, lowerBound);
        const overageMicroMyr = Math.max(0, effectiveMicroMyr - existing.reservedMicroMyr);
        const updateResult = autoCompleteVisionTransport
          ? settleOwnedVisionCompletedTransportStmt.run(
              validatedReturnedModelVersion,
              "unknown-potentially-chargeable",
              input.inputTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.inputTokenCount),
              input.cachedInputTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
              input.outputTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.outputTokenCount),
              input.thinkingTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
              input.totalTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.totalTokenCount),
              serializeModalityDetails(input.modalityDetails),
              null,
              effectiveMicroMyr,
              overageMicroMyr,
              outcomeCategory,
              input.settledAt,
              input.settledAt,
              attemptId,
              input.ownerProcessId,
            )
          : settleOwnedStmt.run(
              validatedReturnedModelVersion,
              "unknown-potentially-chargeable",
              input.inputTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.inputTokenCount),
              input.cachedInputTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
              input.outputTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.outputTokenCount),
              input.thinkingTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
              input.totalTokenCount === null
                ? null
                : RepresentableTokenCountSchema.parse(input.totalTokenCount),
              serializeModalityDetails(input.modalityDetails),
              null,
              effectiveMicroMyr,
              overageMicroMyr,
              outcomeCategory,
              input.settledAt,
              attemptId,
              input.ownerProcessId,
            );
        if (updateResult.changes !== 1) {
          throw new UsageLedgerConflictError(
            `Failed to settle usage attempt "${attemptId}" under owner qualification.`,
          );
        }
        return parseRow(getByAttemptId.get(attemptId));
      });
    },

    /**
     * Atomically commits financial settlement AND releases durable transport ownership inside a
     * single `BEGIN IMMEDIATE` transaction (`OBS-54-03`).
     *
     * Guarantees: if the SQLite settlement write fails for any reason, the transaction rolls back
     * and `transport_state` remains `'active'`. Idempotent for matching repeated calls.
     */
    settleAttemptAndCompleteTransport(
      input: SettleAndCompleteAttemptTransportInput,
    ): UsageAttemptRecord {
      const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      if (input.ownerProcessId.trim().length === 0) {
        throw new Error("ownerProcessId is required to settle and complete a usage attempt.");
      }
      const outcomeCategory = UsageOutcomeCategorySchema.parse(input.outcomeCategory);
      const completedAt = input.transportCompletedAt ?? input.settledAt;
      parseIsoTimestampToUtcMonth(completedAt, "transportCompletedAt");

      return inImmediateTransaction(database, () => {
        const existingRaw = getByAttemptId.get(attemptId);
        if (existingRaw === undefined) {
          throw new Error(`Cannot settle unknown usage attempt "${attemptId}".`);
        }
        const existing = parseAttemptWithReconciliation(existingRaw);

        if (
          input.expectedOperationKind !== undefined &&
          existing.operationKind !== input.expectedOperationKind
        ) {
          throw new UsageLedgerOwnershipError(
            `Usage attempt "${attemptId}" belongs to operation "${existing.operationKind}", not "${input.expectedOperationKind}".`,
          );
        }
        if (existing.ownerProcessId !== input.ownerProcessId) {
          throw new UsageLedgerOwnershipError(
            `Foreign owner is not authorized to settle or release usage attempt "${attemptId}".`,
          );
        }

        const validatedReturnedModelVersion = assertValidPersistedReturnedModelVersion(
          input.returnedModelVersion,
          existing.requestedModel,
        );

        if (existing.accountingState !== "reserved") {
          if (!settlementMatchesExisting(existing, input)) {
            throw new UsageLedgerConflictError(
              `Conflicting repeated settlement for usage attempt "${attemptId}" (already "${existing.accountingState}").`,
            );
          }
          if (existing.transportState === "completed") {
            return existing;
          }
          if (existing.transportState !== "active" || existing.dispatchedAt === null) {
            throw new UsageLedgerConflictError(
              `Cannot complete transport ownership for settled usage attempt "${attemptId}" from state "${existing.transportState}".`,
            );
          }
          const completeResult = completeOwnedTransportStmt.run(
            completedAt,
            attemptId,
            input.ownerProcessId,
          );
          if (completeResult.changes !== 1) {
            throw new UsageLedgerConflictError(
              `Failed to complete durable transport ownership for usage attempt "${attemptId}".`,
            );
          }
          return parseAttemptWithReconciliation(getByAttemptId.get(attemptId));
        }

        if (existing.dispatchedAt === null || existing.transportState !== "active") {
          throw new UsageLedgerConflictError(
            `Cannot atomically settle and complete transport for usage attempt "${attemptId}" from state "${existing.transportState}".`,
          );
        }

        if (input.accountingState === "measured") {
          const measuredMicroMyr = RepresentableMicroMyrSchema.parse(input.measuredMicroMyr);
          const overageMicroMyr = Math.max(0, measuredMicroMyr - existing.reservedMicroMyr);
          const updateResult = settleOwnedAndCompleteTransportStmt.run(
            validatedReturnedModelVersion,
            "measured",
            RepresentableTokenCountSchema.parse(input.inputTokenCount),
            RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
            RepresentableTokenCountSchema.parse(input.outputTokenCount),
            RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
            input.totalTokenCount === null
              ? null
              : RepresentableTokenCountSchema.parse(input.totalTokenCount),
            serializeModalityDetails(input.modalityDetails),
            measuredMicroMyr,
            measuredMicroMyr,
            overageMicroMyr,
            outcomeCategory,
            input.settledAt,
            completedAt,
            attemptId,
            input.ownerProcessId,
          );
          if (updateResult.changes !== 1) {
            throw new UsageLedgerConflictError(
              `Failed to atomically settle and complete usage attempt "${attemptId}".`,
            );
          }
          return parseAttemptWithReconciliation(getByAttemptId.get(attemptId));
        }

        const lowerBound = RepresentableMicroMyrSchema.parse(input.knownLowerBoundMicroMyr);
        const effectiveMicroMyr = Math.max(existing.reservedMicroMyr, lowerBound);
        const overageMicroMyr = Math.max(0, effectiveMicroMyr - existing.reservedMicroMyr);
        const updateResult = settleOwnedAndCompleteTransportStmt.run(
          validatedReturnedModelVersion,
          "unknown-potentially-chargeable",
          input.inputTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.inputTokenCount),
          input.cachedInputTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
          input.outputTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.outputTokenCount),
          input.thinkingTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
          input.totalTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.totalTokenCount),
          serializeModalityDetails(input.modalityDetails),
          null,
          effectiveMicroMyr,
          overageMicroMyr,
          outcomeCategory,
          input.settledAt,
          completedAt,
          attemptId,
          input.ownerProcessId,
        );
        if (updateResult.changes !== 1) {
          throw new UsageLedgerConflictError(
            `Failed to atomically settle and complete usage attempt "${attemptId}".`,
          );
        }
        return parseAttemptWithReconciliation(getByAttemptId.get(attemptId));
      });
    },

    /**
     * Owner-qualified, idempotent completion of durable provider transport ownership (`OBS-54-03`).
     *
     * Must be invoked ONLY after the underlying provider SDK/HTTP promise has authoritatively
     * settled AND financial accounting is resolved (refuses releasing `'exam-generation'` ownership
     * while `accounting_state = 'reserved'` or `outcome_category = 'unsettled-after-abort'`).
     * Never alters financial settlement columns and cannot release another attempt's ownership.
     */
    completeAttemptTransport(input: CompleteAttemptTransportInput): UsageAttemptRecord {
      const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      if (input.ownerProcessId.trim().length === 0) {
        throw new Error("ownerProcessId is required to complete attempt transport ownership.");
      }
      parseIsoTimestampToUtcMonth(input.completedAt, "completedAt");

      return inImmediateTransaction(database, () => {
        const existingRaw = getByAttemptId.get(attemptId);
        if (existingRaw === undefined) {
          throw new Error(`Cannot complete transport for unknown usage attempt "${attemptId}".`);
        }
        const existing = parseAttemptWithReconciliation(existingRaw);

        if (
          input.expectedOperationKind !== undefined &&
          existing.operationKind !== input.expectedOperationKind
        ) {
          throw new UsageLedgerOwnershipError(
            `Usage attempt "${attemptId}" belongs to operation "${existing.operationKind}", not "${input.expectedOperationKind}".`,
          );
        }
        if (existing.ownerProcessId !== input.ownerProcessId) {
          throw new UsageLedgerOwnershipError(
            `Foreign owner is not authorized to release transport ownership for usage attempt "${attemptId}".`,
          );
        }
        if (existing.transportState === "completed") {
          return existing;
        }
        if (existing.transportState !== "active" || existing.dispatchedAt === null) {
          throw new UsageLedgerConflictError(
            `Cannot mark usage attempt "${attemptId}" transport completed from state "${existing.transportState}".`,
          );
        }
        if (isUnresolvedDispatchedAccounting(existing)) {
          throw new UsageLedgerConflictError(
            `Cannot release durable transport ownership for ${existing.operationKind} attempt "${attemptId}" while accounting settlement is unresolved (${existing.accountingState}/${existing.outcomeCategory ?? "null"}); commit financial settlement first.`,
          );
        }

        const updateResult = completeOwnedTransportStmt.run(
          input.completedAt,
          attemptId,
          input.ownerProcessId,
        );
        if (updateResult.changes !== 1) {
          throw new UsageLedgerConflictError(
            `Failed to complete durable transport ownership for usage attempt "${attemptId}".`,
          );
        }
        return parseAttemptWithReconciliation(getByAttemptId.get(attemptId));
      });
    },

    /**
     * Explicit, audited operator recovery for an active provider transport left behind by a
     * confirmed-terminated originating process (`OBS-54-03` / `OBS-54-03B`).
     *
     * Because application restart does not prove remote provider completion or whether normal/late
     * accounting settlement failed before process death, this operation:
     * - Never expires exclusion by elapsed wall-clock time.
     * - Requires explicit operator authorization (`authorizedByOperator: true`), operator identity,
     *   evidence reference, recovery note, and confirmed-dead originating process.
     * - Preserves all financial commitments and existing exceptional accounting halts.
     * - For EVERY dispatched educational attempt whose accounting remains unresolved (`reserved`,
     *   `recovered-abandoned-reservation`, `unsettled-after-abort`, or any other non-exceptional
     *   `unknown-potentially-chargeable` state), refuses silent recovery unless an explicit
     *   `unsettledAccountingAction` is supplied:
     *   - `"retain-exceptional-halt"`: atomically commits `accounting_state = 'unknown-potentially-chargeable'`,
     *     `outcome_category = 'unrepresentable-usage'`, preserved reserve, and `transport_state = 'recovered-abandoned'`,
     *     then verifies an unresolved durable exceptional halt exists before `COMMIT`.
     *   - `"confirm-usage-unavailable-and-preserve-reserve"`: requires explicit operator attestation
     *     `confirmedNoKnownUnpersistedUsage: true`, preserves conservative reserve in
     *     `'unknown-potentially-chargeable'` (never `'measured'`), and records residual billing
     *     uncertainty in immutable audit metadata.
     * - Never commits an audit record claiming `retain-exceptional-halt` without an actual
     *   unresolved durable exceptional halt in SQLite.
     * - Transitions `transport_state` from `'active'` to `'recovered-abandoned'` atomically; any
     *   failed write rolls back completely without releasing protection.
     */
    recoverAbandonedActiveTransport(
      input: RecoverAbandonedActiveTransportInput,
    ): UsageAttemptRecord {
      if (input.authorizedByOperator !== true) {
        throw new UsageLedgerOwnershipError(
          "Recovering an abandoned active transport requires explicit operator authorization.",
        );
      }
      const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      const operatorId = z.string().trim().min(1).max(256).parse(input.operatorId);
      const evidenceRef = z.string().trim().min(1).max(256).parse(input.evidenceRef);
      const recoveryNote = z.string().trim().min(1).max(512).parse(input.recoveryNote);
      const unsettledAccountingAction =
        input.unsettledAccountingAction !== undefined
          ? UnsettledTransportRecoveryActionSchema.parse(input.unsettledAccountingAction)
          : undefined;
      const confirmedNoKnownUnpersistedUsage =
        input.confirmedNoKnownUnpersistedUsage === true ? true : undefined;
      if (
        confirmedNoKnownUnpersistedUsage === true &&
        unsettledAccountingAction !== "confirm-usage-unavailable-and-preserve-reserve"
      ) {
        throw new UsageLedgerConflictError(
          `confirmedNoKnownUnpersistedUsage is only valid with unsettledAccountingAction "confirm-usage-unavailable-and-preserve-reserve".`,
        );
      }
      const recoveredAt = input.recoveredAt ?? new Date().toISOString();
      parseIsoTimestampToUtcMonth(recoveredAt, "recoveredAt");

      return inImmediateTransaction(database, () => {
        const existingRaw = getByAttemptId.get(attemptId);
        if (existingRaw === undefined) {
          throw new Error(
            `Cannot recover abandoned transport for unknown usage attempt "${attemptId}".`,
          );
        }
        const existing = parseAttemptWithReconciliation(existingRaw);

        if (existing.transportState === "recovered-abandoned") {
          const audit = existing.transportRecoveryAudit;
          if (
            audit !== null &&
            audit.operatorId === operatorId &&
            audit.evidenceRef === evidenceRef &&
            audit.recoveryNote === recoveryNote &&
            audit.unsettledAccountingAction === unsettledAccountingAction &&
            audit.confirmedNoKnownUnpersistedUsage === confirmedNoKnownUnpersistedUsage
          ) {
            return existing;
          }
          throw new UsageLedgerConflictError(
            `Conflicting repeated abandoned-transport recovery for usage attempt "${attemptId}".`,
          );
        }

        if (existing.transportState !== "active" || existing.dispatchedAt === null) {
          throw new UsageLedgerConflictError(
            `Usage attempt "${attemptId}" does not have an active transport to recover (transportState="${existing.transportState}").`,
          );
        }

        if (
          input.currentOwnerProcessId !== undefined &&
          existing.ownerProcessId === input.currentOwnerProcessId
        ) {
          throw new UsageLedgerConflictError(
            `Cannot recover active transport "${attemptId}" owned by the current live process.`,
          );
        }
        if (!input.isOwnerProcessConfirmedDead(existing.ownerProcessId)) {
          throw new UsageLedgerConflictError(
            `Cannot recover active transport "${attemptId}" because originating process "${existing.ownerProcessId}" is not confirmed terminated.`,
          );
        }

        const unresolvedDispatchedAccounting = isUnresolvedDispatchedAccounting(existing);
        const alreadyExceptionalFault =
          existing.outcomeCategory !== null &&
          EXCEPTIONAL_HALT_OUTCOME_SET.has(existing.outcomeCategory);

        if (unresolvedDispatchedAccounting) {
          if (unsettledAccountingAction === undefined) {
            throw new UsageLedgerConflictError(
              `Cannot silently recover abandoned active ${existing.operationKind} transport "${attemptId}" with unresolved accounting (${existing.accountingState}/${existing.outcomeCategory ?? "null"}); specify unsettledAccountingAction ("retain-exceptional-halt" or "confirm-usage-unavailable-and-preserve-reserve").`,
            );
          }
          if (
            unsettledAccountingAction === "confirm-usage-unavailable-and-preserve-reserve" &&
            confirmedNoKnownUnpersistedUsage !== true
          ) {
            throw new UsageLedgerConflictError(
              `Recovering unresolved active ${existing.operationKind} transport "${attemptId}" with "confirm-usage-unavailable-and-preserve-reserve" requires explicit confirmedNoKnownUnpersistedUsage: true operator attestation confirming no known unpersisted usage is being discarded.`,
            );
          }
        } else if (alreadyExceptionalFault) {
          if (unsettledAccountingAction === "confirm-usage-unavailable-and-preserve-reserve") {
            throw new UsageLedgerConflictError(
              `Cannot apply "confirm-usage-unavailable-and-preserve-reserve" to attempt "${attemptId}" because it already holds exceptional accounting fault "${existing.outcomeCategory}".`,
            );
          }
          if (
            unsettledAccountingAction === "retain-exceptional-halt" &&
            existing.reconciliation !== null
          ) {
            throw new UsageLedgerConflictError(
              `Cannot record "retain-exceptional-halt" for attempt "${attemptId}" because its exceptional accounting fault has already been reconciled.`,
            );
          }
        } else if (unsettledAccountingAction === "retain-exceptional-halt") {
          throw new UsageLedgerConflictError(
            `Cannot record "retain-exceptional-halt" for attempt "${attemptId}" (${existing.operationKind}/${existing.accountingState}/${existing.outcomeCategory ?? "null"}) because no unresolved exceptional accounting halt would be active.`,
          );
        } else if (
          unsettledAccountingAction === "confirm-usage-unavailable-and-preserve-reserve" &&
          confirmedNoKnownUnpersistedUsage !== true
        ) {
          throw new UsageLedgerConflictError(
            `Recovering active transport "${attemptId}" with "confirm-usage-unavailable-and-preserve-reserve" requires explicit confirmedNoKnownUnpersistedUsage: true operator attestation.`,
          );
        }

        const preservedMicroMyr =
          existing.accountingState === "reserved"
            ? existing.reservedMicroMyr
            : existing.reconciliation !== null
              ? existing.reconciliation.verifiedMicroMyr
              : Math.max(existing.reservedMicroMyr, existing.effectiveMicroMyr);

        const auditRecord: TransportRecoveryAuditRecord = {
          operatorId,
          evidenceRef,
          recoveryNote,
          ownerProcessId: existing.ownerProcessId,
          ownerConfirmedDead: true,
          recoveredAt,
          financialCommitmentPreservedMicroMyr: preservedMicroMyr,
          ...(unsettledAccountingAction !== undefined ? { unsettledAccountingAction } : {}),
          ...(confirmedNoKnownUnpersistedUsage === true
            ? { confirmedNoKnownUnpersistedUsage: true }
            : {}),
        };
        const auditJson = JSON.stringify(TransportRecoveryAuditJsonSchema.parse(auditRecord));

        const conservativeEffectiveMicroMyr = Math.max(
          existing.reservedMicroMyr,
          existing.effectiveMicroMyr,
        );

        const updateResult =
          unresolvedDispatchedAccounting && unsettledAccountingAction === "retain-exceptional-halt"
            ? recoverActiveTransportRetainHaltStmt.run(
                conservativeEffectiveMicroMyr,
                recoveredAt,
                recoveredAt,
                auditJson,
                attemptId,
              )
            : existing.accountingState === "reserved"
              ? recoverActiveTransportAndReservedStmt.run(
                  conservativeEffectiveMicroMyr,
                  recoveredAt,
                  recoveredAt,
                  auditJson,
                  attemptId,
                )
              : unresolvedDispatchedAccounting &&
                  unsettledAccountingAction === "confirm-usage-unavailable-and-preserve-reserve"
                ? recoverActiveTransportPreserveReserveStmt.run(
                    conservativeEffectiveMicroMyr,
                    recoveredAt,
                    recoveredAt,
                    auditJson,
                    attemptId,
                  )
                : recoverActiveTransportOnlyStmt.run(recoveredAt, auditJson, attemptId);

        if (updateResult.changes !== 1) {
          throw new UsageLedgerConflictError(
            `Failed to recover abandoned active transport for usage attempt "${attemptId}".`,
          );
        }

        const updated = parseAttemptWithReconciliation(getByAttemptId.get(attemptId));

        if (unsettledAccountingAction === "retain-exceptional-halt") {
          if (
            updated.outcomeCategory === null ||
            !EXCEPTIONAL_HALT_OUTCOME_SET.has(updated.outcomeCategory) ||
            updated.reconciliation !== null ||
            countUnresolvedFaults() === 0
          ) {
            throw new UsageLedgerConflictError(
              `Audited recovery with "retain-exceptional-halt" failed to establish an unresolved durable exceptional halt for attempt "${attemptId}".`,
            );
          }
        }
        if (unsettledAccountingAction === "confirm-usage-unavailable-and-preserve-reserve") {
          if (
            updated.accountingState !== "unknown-potentially-chargeable" ||
            updated.measuredMicroMyr !== null ||
            updated.effectiveMicroMyr < existing.reservedMicroMyr
          ) {
            throw new UsageLedgerConflictError(
              `Audited recovery with "confirm-usage-unavailable-and-preserve-reserve" failed to preserve conservative reserve for attempt "${attemptId}".`,
            );
          }
        }

        return updated;
      });
    },

    /**
     * Atomically commits late-response usage reconciliation (including any full measured overage
     * and durable exceptional accounting halt) AND releases durable transport ownership inside one
     * `BEGIN IMMEDIATE` transaction (`OBS-54-03`).
     *
     * Guarantees: if the SQLite reconciliation write fails, the transaction rolls back completely,
     * preserving `outcome_category = 'unsettled-after-abort'`, the prior financial commitment, and
     * `transport_state = 'active'` across all SQLite connections and restarts. Idempotent for
     * duplicate retries with matching settlement data.
     */
    reconcileLateUnsettledAttemptAndCompleteTransport(
      input: ReconcileLateUnsettledAndCompleteTransportInput,
    ): UsageAttemptRecord {
      const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      if (input.ownerProcessId.trim().length === 0) {
        throw new Error(
          "ownerProcessId is required to reconcile and complete a late unsettled usage attempt.",
        );
      }
      const outcomeCategory = UsageOutcomeCategorySchema.parse(input.outcomeCategory);
      const completedAt = input.transportCompletedAt ?? input.settledAt;
      parseIsoTimestampToUtcMonth(completedAt, "transportCompletedAt");

      return inImmediateTransaction(database, () => {
        const existingRaw = getByAttemptId.get(attemptId);
        if (existingRaw === undefined) {
          throw new Error(`Cannot reconcile unknown usage attempt "${attemptId}".`);
        }
        const existing = parseAttemptWithReconciliation(existingRaw);

        if (
          input.expectedOperationKind !== undefined &&
          existing.operationKind !== input.expectedOperationKind
        ) {
          throw new UsageLedgerOwnershipError(
            `Usage attempt "${attemptId}" belongs to operation "${existing.operationKind}", not "${input.expectedOperationKind}".`,
          );
        }
        if (existing.ownerProcessId !== input.ownerProcessId) {
          throw new UsageLedgerOwnershipError(
            `Foreign owner is not authorized to reconcile late usage attempt "${attemptId}".`,
          );
        }

        const validatedReturnedModelVersion = assertValidPersistedReturnedModelVersion(
          input.returnedModelVersion,
          existing.requestedModel,
        );

        if (
          existing.accountingState !== "unknown-potentially-chargeable" ||
          existing.outcomeCategory !== "unsettled-after-abort"
        ) {
          if (!settlementMatchesExisting(existing, input)) {
            throw new UsageLedgerConflictError(
              `Cannot apply late unsettled reconciliation to usage attempt "${attemptId}" (${existing.accountingState}/${existing.outcomeCategory ?? "null"}).`,
            );
          }
          if (existing.transportState === "completed") {
            return existing;
          }
          if (existing.transportState !== "active" || existing.dispatchedAt === null) {
            throw new UsageLedgerConflictError(
              `Cannot complete transport ownership for reconciled usage attempt "${attemptId}" from state "${existing.transportState}".`,
            );
          }
          const completeResult = completeOwnedTransportStmt.run(
            completedAt,
            attemptId,
            input.ownerProcessId,
          );
          if (completeResult.changes !== 1) {
            throw new UsageLedgerConflictError(
              `Failed to complete durable transport ownership for usage attempt "${attemptId}".`,
            );
          }
          return parseAttemptWithReconciliation(getByAttemptId.get(attemptId));
        }

        if (existing.dispatchedAt === null || existing.transportState !== "active") {
          throw new UsageLedgerConflictError(
            `Cannot atomically reconcile and complete late transport for usage attempt "${attemptId}" from state "${existing.transportState}".`,
          );
        }

        if (input.accountingState === "measured") {
          const measuredMicroMyr = RepresentableMicroMyrSchema.parse(input.measuredMicroMyr);
          const overageMicroMyr = Math.max(0, measuredMicroMyr - existing.reservedMicroMyr);
          const updateResult = reconcileLateUnsettledAndCompleteTransportStmt.run(
            validatedReturnedModelVersion,
            "measured",
            RepresentableTokenCountSchema.parse(input.inputTokenCount),
            RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
            RepresentableTokenCountSchema.parse(input.outputTokenCount),
            RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
            input.totalTokenCount === null
              ? null
              : RepresentableTokenCountSchema.parse(input.totalTokenCount),
            serializeModalityDetails(input.modalityDetails),
            measuredMicroMyr,
            measuredMicroMyr,
            overageMicroMyr,
            outcomeCategory,
            input.settledAt,
            completedAt,
            attemptId,
            input.ownerProcessId,
          );
          if (updateResult.changes !== 1) {
            throw new UsageLedgerConflictError(
              `Failed to atomically reconcile and complete late unsettled usage attempt "${attemptId}".`,
            );
          }
          return parseAttemptWithReconciliation(getByAttemptId.get(attemptId));
        }

        const lowerBound = RepresentableMicroMyrSchema.parse(input.knownLowerBoundMicroMyr);
        const effectiveMicroMyr = Math.max(
          existing.reservedMicroMyr,
          existing.effectiveMicroMyr,
          lowerBound,
        );
        const overageMicroMyr = Math.max(0, effectiveMicroMyr - existing.reservedMicroMyr);
        const updateResult = reconcileLateUnsettledAndCompleteTransportStmt.run(
          validatedReturnedModelVersion,
          "unknown-potentially-chargeable",
          input.inputTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.inputTokenCount),
          input.cachedInputTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
          input.outputTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.outputTokenCount),
          input.thinkingTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
          input.totalTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.totalTokenCount),
          serializeModalityDetails(input.modalityDetails),
          null,
          effectiveMicroMyr,
          overageMicroMyr,
          outcomeCategory,
          input.settledAt,
          completedAt,
          attemptId,
          input.ownerProcessId,
        );
        if (updateResult.changes !== 1) {
          throw new UsageLedgerConflictError(
            `Failed to atomically reconcile and complete late unsettled usage attempt "${attemptId}".`,
          );
        }
        return parseAttemptWithReconciliation(getByAttemptId.get(attemptId));
      });
    },

    /**
     * Narrowly scoped owner-qualified late-response settlement ONLY for attempts previously marked
     * `unknown-potentially-chargeable` with `outcome_category = 'unsettled-after-abort'`.
     * Records late trustworthy measured usage or upgrades to an exceptional halt when late usage
     * is unrepresentable or exceeds the conservative reservation.
     */
    reconcileLateUnsettledAttempt(input: ReconcileLateUnsettledAttemptInput): UsageAttemptRecord {
      const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      if (input.ownerProcessId.trim().length === 0) {
        throw new Error("ownerProcessId is required to reconcile a late unsettled usage attempt.");
      }
      const outcomeCategory = UsageOutcomeCategorySchema.parse(input.outcomeCategory);

      return inImmediateTransaction(database, () => {
        const existingRaw = getByAttemptId.get(attemptId);
        if (existingRaw === undefined) {
          throw new Error(`Cannot reconcile unknown usage attempt "${attemptId}".`);
        }
        const existing = parseRow(existingRaw);

        if (
          input.expectedOperationKind !== undefined &&
          existing.operationKind !== input.expectedOperationKind
        ) {
          throw new UsageLedgerOwnershipError(
            `Usage attempt "${attemptId}" belongs to operation "${existing.operationKind}", not "${input.expectedOperationKind}".`,
          );
        }
        if (existing.ownerProcessId !== input.ownerProcessId) {
          throw new UsageLedgerOwnershipError(
            `Foreign owner is not authorized to reconcile late usage attempt "${attemptId}".`,
          );
        }

        const validatedReturnedModelVersion = assertValidPersistedReturnedModelVersion(
          input.returnedModelVersion,
          existing.requestedModel,
        );

        if (
          existing.accountingState !== "unknown-potentially-chargeable" ||
          existing.outcomeCategory !== "unsettled-after-abort"
        ) {
          if (settlementMatchesExisting(existing, input)) {
            return existing;
          }
          throw new UsageLedgerConflictError(
            `Cannot apply late unsettled reconciliation to usage attempt "${attemptId}" (${existing.accountingState}/${existing.outcomeCategory ?? "null"}).`,
          );
        }

        if (input.accountingState === "measured") {
          const measuredMicroMyr = RepresentableMicroMyrSchema.parse(input.measuredMicroMyr);
          const overageMicroMyr = Math.max(0, measuredMicroMyr - existing.reservedMicroMyr);
          const updateResult = reconcileLateUnsettledStmt.run(
            validatedReturnedModelVersion,
            "measured",
            RepresentableTokenCountSchema.parse(input.inputTokenCount),
            RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
            RepresentableTokenCountSchema.parse(input.outputTokenCount),
            RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
            input.totalTokenCount === null
              ? null
              : RepresentableTokenCountSchema.parse(input.totalTokenCount),
            serializeModalityDetails(input.modalityDetails),
            measuredMicroMyr,
            measuredMicroMyr,
            overageMicroMyr,
            outcomeCategory,
            input.settledAt,
            attemptId,
            input.ownerProcessId,
          );
          if (updateResult.changes !== 1) {
            throw new UsageLedgerConflictError(
              `Failed to reconcile late unsettled usage attempt "${attemptId}".`,
            );
          }
          return parseRow(getByAttemptId.get(attemptId));
        }

        const lowerBound = RepresentableMicroMyrSchema.parse(input.knownLowerBoundMicroMyr);
        const effectiveMicroMyr = Math.max(
          existing.reservedMicroMyr,
          existing.effectiveMicroMyr,
          lowerBound,
        );
        const overageMicroMyr = Math.max(0, effectiveMicroMyr - existing.reservedMicroMyr);
        const updateResult = reconcileLateUnsettledStmt.run(
          validatedReturnedModelVersion,
          "unknown-potentially-chargeable",
          input.inputTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.inputTokenCount),
          input.cachedInputTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.cachedInputTokenCount),
          input.outputTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.outputTokenCount),
          input.thinkingTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.thinkingTokenCount),
          input.totalTokenCount === null
            ? null
            : RepresentableTokenCountSchema.parse(input.totalTokenCount),
          serializeModalityDetails(input.modalityDetails),
          null,
          effectiveMicroMyr,
          overageMicroMyr,
          outcomeCategory,
          input.settledAt,
          attemptId,
          input.ownerProcessId,
        );
        if (updateResult.changes !== 1) {
          throw new UsageLedgerConflictError(
            `Failed to reconcile late unsettled usage attempt "${attemptId}".`,
          );
        }
        return parseRow(getByAttemptId.get(attemptId));
      });
    },

    /**
     * Conservatively transitions abandoned `'reserved'` attempts into `'unknown-potentially-chargeable'`
     * (preserving `effective_micro_myr = reserved_micro_myr`) ONLY when the owning process/instance
     * is confirmed terminated. Never reclaims a reservation solely due to elapsed wall-clock time,
     * never clears unresolved exceptional accounting faults, and NEVER clears `transport_state = 'active'`
     * on already-dispatched attempts (because restart alone does not prove remote provider completion;
     * explicit audited `recoverAbandonedActiveTransport()` is required to clear active transport exclusion).
     */
    recoverAbandonedReservations(params: {
      readonly currentOwnerProcessId: string;
      readonly isOwnerProcessConfirmedDead: (ownerProcessId: string) => boolean;
      readonly recoveredAt?: string;
    }): {
      readonly recovered: readonly UsageAttemptRecord[];
      readonly stillOwnedOrUnconfirmed: readonly UsageAttemptRecord[];
      readonly unresolvedExceptionalFaultCount: number;
      readonly activeTransportsPendingOperatorRecovery: readonly UsageAttemptRecord[];
    } {
      const recoveredAt = params.recoveredAt ?? new Date().toISOString();
      return inImmediateTransaction(database, () => {
        const reservedRows = listAllReserved.all().map(parseAttemptWithReconciliation);
        const recovered: UsageAttemptRecord[] = [];
        const stillOwnedOrUnconfirmed: UsageAttemptRecord[] = [];

        for (const row of reservedRows) {
          if (row.ownerProcessId === params.currentOwnerProcessId) {
            stillOwnedOrUnconfirmed.push(row);
            continue;
          }
          if (!params.isOwnerProcessConfirmedDead(row.ownerProcessId)) {
            stillOwnedOrUnconfirmed.push(row);
            continue;
          }
          recoverDeadOwnerStmt.run(
            row.reservedMicroMyr,
            recoveredAt,
            row.attemptId,
            row.ownerProcessId,
          );
          recovered.push(parseAttemptWithReconciliation(getByAttemptId.get(row.attemptId)));
        }

        const activeTransportsPendingOperatorRecovery = listAllActiveTransports
          .all()
          .map(parseAttemptWithReconciliation)
          .filter((row) => row.ownerProcessId !== params.currentOwnerProcessId);

        return {
          recovered,
          stillOwnedOrUnconfirmed,
          unresolvedExceptionalFaultCount: countUnresolvedFaults(),
          activeTransportsPendingOperatorRecovery,
        };
      });
    },

    /**
     * Explicit, audited operator reconciliation for an exceptional accounting fault
     * (`outcome_category` in `EXCEPTIONAL_HALT_OUTCOME_CATEGORIES`).
     *
     * Guarantees:
     * - Preserves the original `ai_usage_attempts` row verbatim (reservation, exceptional outcome,
     *   pricing version, FX rate, timestamps are never overwritten or deleted).
     * - Records an immutable audit entry in `ai_usage_fault_reconciliations` with verified
     *   provider billing evidence and exact micro-MYR adjustment.
     * - Refuses unaudited calls, missing evidence, or unconfirmed zero-cost settlements.
     * - Idempotent for identical repeated reconciliation; rejects conflicting re-reconciliation.
     * - Clears the durable halt ONLY when zero unresolved exceptional faults remain.
     */
    reconcileExceptionalFault(input: ReconcileExceptionalFaultInput): {
      readonly reconciliation: VisionFaultReconciliationRecord;
      readonly remainingUnresolvedFaultCount: number;
    } {
      if (input.authorizedByOperator !== true) {
        throw new UsageLedgerOwnershipError(
          "Exceptional accounting fault reconciliation requires explicit operator authorization.",
        );
      }
      const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      const operatorId = z.string().trim().min(1).max(256).parse(input.operatorId);
      const billingEvidenceRef = z.string().trim().min(1).max(256).parse(input.billingEvidenceRef);
      const reconciliationNote = z.string().trim().min(1).max(512).parse(input.reconciliationNote);
      const verifiedMicroMyr = RepresentableMicroMyrSchema.parse(input.verifiedMicroMyr);
      if (verifiedMicroMyr === 0 && input.confirmedZeroChargeEvidence !== true) {
        throw new UsageLedgerConflictError(
          "Zero-cost fault reconciliation requires explicit confirmedZeroChargeEvidence: true alongside authoritative provider billing evidence.",
        );
      }
      const reconciledAt = input.reconciledAt ?? new Date().toISOString();

      return inImmediateTransaction(database, () => {
        const attemptRaw = getByAttemptId.get(attemptId);
        if (attemptRaw === undefined) {
          throw new Error(`Cannot reconcile unknown usage attempt "${attemptId}".`);
        }
        const attempt = parseRow(attemptRaw);
        if (
          attempt.outcomeCategory === null ||
          !EXCEPTIONAL_HALT_OUTCOME_SET.has(attempt.outcomeCategory)
        ) {
          throw new UsageLedgerConflictError(
            `Usage attempt "${attemptId}" is not an exceptional accounting fault (outcomeCategory="${attempt.outcomeCategory ?? "null"}").`,
          );
        }

        const existingRaw = getReconciliationByAttemptId.get(attemptId);
        if (existingRaw !== undefined) {
          const existing = parseReconciliationRow(existingRaw);
          if (
            existing.operatorId === operatorId &&
            existing.billingEvidenceRef === billingEvidenceRef &&
            existing.reconciliationNote === reconciliationNote &&
            existing.verifiedMicroMyr === verifiedMicroMyr
          ) {
            return {
              reconciliation: existing,
              remainingUnresolvedFaultCount: countUnresolvedFaults(),
            };
          }
          throw new UsageLedgerConflictError(
            `Conflicting repeated reconciliation for exceptional usage attempt "${attemptId}".`,
          );
        }

        const adjustmentMicroMyr = verifiedMicroMyr - attempt.effectiveMicroMyr;
        insertReconciliationStmt.run(
          attemptId,
          operatorId,
          billingEvidenceRef,
          reconciliationNote,
          verifiedMicroMyr,
          adjustmentMicroMyr,
          reconciledAt,
        );

        return {
          reconciliation: parseReconciliationRow(getReconciliationByAttemptId.get(attemptId)),
          remainingUnresolvedFaultCount: countUnresolvedFaults(),
        };
      });
    },

    /**
     * Narrow B3 handoff boundary: associates persisted vision usage attempts with a finalized
     * `source_documents` row ONLY when the finalized ID matches `prospectiveSourceId` and
     * without rewriting any historical expenditure, token, or accounting state fields.
     */
    associateFinalizedSource(prospectiveSourceId: string, finalizedSourceId: string): number {
      const prospective = UuidV4Schema.parse(prospectiveSourceId);
      const finalized = UuidV4Schema.parse(finalizedSourceId);
      if (prospective.toLowerCase() !== finalized.toLowerCase()) {
        throw new UsageLedgerConflictError(
          `Cannot associate prospective source "${prospective}" with mismatched finalized source "${finalized}".`,
        );
      }

      return inImmediateTransaction(database, () => {
        const sourceExists = hasFinalizedSourceStmt.get(finalized);
        if (sourceExists === undefined) {
          throw new Error(`Finalized source "${finalized}" does not exist in source_documents.`);
        }
        const existingRows = listByProspectiveSource.all(prospective).map((row) => parseRow(row));
        for (const row of existingRows) {
          if (
            row.finalizedSourceId !== null &&
            row.finalizedSourceId.toLowerCase() !== finalized.toLowerCase()
          ) {
            throw new UsageLedgerConflictError(
              `Usage attempt "${row.attemptId}" is already linked to a different finalized source.`,
            );
          }
        }
        const result = associateFinalizedSourceStmt.run(finalized, prospective, finalized);
        return Number(result.changes);
      });
    },
  };
}

/** Backward-compatible alias pointing to `createUsageLedgerRepository`. */
export const createVisionUsageLedgerRepository = createUsageLedgerRepository;

export type UsageLedgerRepository = ReturnType<typeof createUsageLedgerRepository>;
export type VisionUsageLedgerRepository = UsageLedgerRepository;
