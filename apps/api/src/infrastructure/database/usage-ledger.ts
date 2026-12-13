import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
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

const UuidV4Schema = z.uuidv4();
const AccountingMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const NonNegIntSchema = z.number().int().nonnegative();
const RepresentableMicroMyrSchema = z.number().int().nonnegative().max(MAX_REPRESENTABLE_MICRO_MYR);
const RepresentableTokenCountSchema = z
  .number()
  .int()
  .nonnegative()
  .max(MAX_REPRESENTABLE_TOKEN_COUNT);
const PositiveFiniteSchema = z.number().finite().positive();

export const USAGE_OPERATION_KINDS = ["vision", "exam-generation"] as const;
export type UsageOperationKind = (typeof USAGE_OPERATION_KINDS)[number];

export const USAGE_ATTEMPT_ACCOUNTING_STATES = [
  "reserved",
  "measured",
  "unknown-potentially-chargeable",
  "confirmed-not-dispatched",
] as const;

export type UsageAttemptAccountingState = (typeof USAGE_ATTEMPT_ACCOUNTING_STATES)[number];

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
  readonly attemptId: string;
  readonly runId: string;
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

const RawAttemptRowSchema = z.object({
  attempt_id: UuidV4Schema,
  operation_kind: z.enum(USAGE_OPERATION_KINDS),
  job_id: UuidV4Schema,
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
  owner_process_id: z.string().min(1),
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

  let authorizedLimits: UsageAdmissionLimits | null = null;
  let authorizedRunLimits: EducationalRunAdmissionLimits | null = null;

  if (row.operation_kind === "vision") {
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
  const listDistinctOperationsForJob = database.prepare(
    "SELECT DISTINCT operation_kind FROM ai_usage_attempts WHERE job_id = ?",
  );
  const listDistinctSourcesForJob = database.prepare(
    "SELECT DISTINCT prospective_source_id FROM ai_usage_attempts WHERE operation_kind = 'vision' AND job_id = ?",
  );
  const listDistinctJobsForSource = database.prepare(
    "SELECT DISTINCT job_id FROM ai_usage_attempts WHERE operation_kind = 'vision' AND prospective_source_id = ?",
  );
  const queryInFlightExamAttempt = database.prepare(`
    SELECT attempt_id, owner_process_id
    FROM ai_usage_attempts
    WHERE operation_kind = 'exam-generation'
      AND accounting_state = 'reserved'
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
  const queryRunTotals = database.prepare(`
    SELECT
      COALESCE(SUM(COALESCE(r.verified_micro_myr, a.effective_micro_myr)), 0) AS committed,
      COUNT(*) AS attempt_count
    FROM ai_usage_attempts a
    LEFT JOIN ai_usage_fault_reconciliations r ON r.attempt_id = a.attempt_id
    WHERE a.operation_kind = 'exam-generation'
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
      ?, 'vision', ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'reserved',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, 0, NULL, ?, NULL, NULL, ?, ?, ?, NULL, NULL
    )
  `);
  const insertExamReservation = database.prepare(`
    INSERT INTO ai_usage_attempts (
      attempt_id,
      operation_kind,
      job_id,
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
      ?, 'exam-generation', ?, NULL, NULL, NULL, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'reserved',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, 0, NULL, ?, NULL, NULL, ?, NULL, NULL, ?, ?
    )
  `);
  const markVisionDispatchedStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET dispatched_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND operation_kind = 'vision'
      AND accounting_state = 'reserved'
      AND dispatched_at IS NULL
      AND authorized_monthly_cap_micro_myr IS NOT NULL
      AND authorized_document_cap_micro_myr IS NOT NULL
      AND authorized_max_attempts_per_document IS NOT NULL
  `);
  const markExamDispatchedStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET dispatched_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND operation_kind = 'exam-generation'
      AND accounting_state = 'reserved'
      AND dispatched_at IS NULL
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

  return {
    storageIdentity,

    get(attemptId: string): UsageAttemptRecord | undefined {
      const validId = UuidV4Schema.parse(attemptId).toLowerCase();
      const row = getByAttemptId.get(validId);
      return row === undefined ? undefined : parseAttemptWithReconciliation(row);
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
     * Atomically verifies durable exceptional faults, database-level single in-flight exam
     * exclusivity, operation-scoped run limits, and the shared RM30 UTC monthly cap inside
     * `BEGIN IMMEDIATE` BEFORE any external educational provider dispatch.
     */
    reserveExamAttempt(input: ReserveExamUsageAttemptInput): ReserveExamUsageAttemptResult {
      const attemptId = UuidV4Schema.parse(input.attemptId).toLowerCase();
      const runId = UuidV4Schema.parse(input.runId).toLowerCase();
      const accountingMonth = AccountingMonthSchema.parse(input.accountingMonth);
      const reservedMicroMyr = NonNegIntSchema.parse(input.reservedMicroMyr);
      const usdToMyrRate = PositiveFiniteSchema.parse(input.usdToMyrRate);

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
        const runTotals = SumRowSchema.parse(queryRunTotals.get(runId));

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

        const inFlightRaw = queryInFlightExamAttempt.get();
        if (inFlightRaw !== undefined) {
          const active = InFlightExamRowSchema.parse(inFlightRaw);
          return {
            ok: false,
            reason: "CONCURRENT_OPERATION_ACTIVE",
            message: `An educational examination generation attempt ("${active.attempt_id}") is already in flight in SQLite; only one live pilot attempt may be active at a time.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        if (hasConflictingOperationForJob(runId, "exam-generation")) {
          return {
            ok: false,
            reason: "JOB_OPERATION_MISMATCH",
            message: "Run identity is already durably bound to a non-educational AI operation.",
            monthlyCommittedMicroMyr: monthTotals.committed,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        if (runTotals.attempt_count + 1 > maxAttemptsPerRun) {
          return {
            ok: false,
            reason: "RUN_ATTEMPT_LIMIT_EXCEEDED",
            message: `Educational generation run attempt cap reached (${runTotals.attempt_count}/${maxAttemptsPerRun} attempts used).`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            runCommittedMicroMyr: runTotals.committed,
            runAttempts: runTotals.attempt_count,
          };
        }

        if (runTotals.committed + reservedMicroMyr > perRunCapMicroMyr) {
          return {
            ok: false,
            reason: "RUN_BUDGET_EXCEEDED",
            message: `Educational generation run expenditure cap exceeded (${runTotals.committed} + ${reservedMicroMyr} > ${perRunCapMicroMyr} micro-MYR).`,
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

        insertExamReservation.run(
          attemptId,
          runId,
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
        if (existing.dispatchedAt !== null) {
          throw new UsageLedgerConflictError(
            `Usage attempt "${validId}" has already been claimed for dispatch; duplicate dispatch claims are prohibited.`,
          );
        }
        if (existing.operationKind === "vision" && suppliedRunLimits !== undefined) {
          throw new Error(
            `Cannot supply educational runLimits when claiming dispatch for vision attempt "${validId}".`,
          );
        }
        if (existing.operationKind === "exam-generation" && suppliedVisionLimits !== undefined) {
          throw new Error(
            `Cannot supply vision document limits when claiming dispatch for educational attempt "${validId}".`,
          );
        }

        const monthTotals = SumRowSchema.parse(queryMonthTotals.get(existing.accountingMonth));
        const docTotals =
          existing.operationKind === "vision" && existing.prospectiveSourceId !== null
            ? SumRowSchema.parse(queryDocumentTotals.get(existing.prospectiveSourceId))
            : { committed: 0, attempt_count: 0 };
        const runTotals =
          existing.operationKind === "exam-generation"
            ? SumRowSchema.parse(queryRunTotals.get(existing.jobId))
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
        if (existing.authorizedRunLimits === null) {
          return {
            ok: false,
            reason: "MISSING_AUTHORIZED_LIMITS",
            message: `Educational usage attempt "${validId}" lacks recorded run admission limits and cannot be authorized for dispatch.`,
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

        if (hasConflictingOperationForJob(existing.jobId, "exam-generation")) {
          return {
            ok: false,
            reason: "JOB_OPERATION_MISMATCH",
            message: "Educational generation run is durably bound to a conflicting AI operation.",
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

        const updateResult = markExamDispatchedStmt.run(
          input.dispatchedAt,
          validId,
          input.ownerProcessId,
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
          if (existing.dispatchedAt !== null) {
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

        if (input.accountingState === "measured") {
          const measuredMicroMyr = RepresentableMicroMyrSchema.parse(input.measuredMicroMyr);
          const overageMicroMyr = Math.max(0, measuredMicroMyr - existing.reservedMicroMyr);
          const updateResult = settleOwnedStmt.run(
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
        const updateResult = settleOwnedStmt.run(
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
     * is confirmed terminated. Never reclaims a reservation solely due to elapsed wall-clock time
     * and never clears unresolved exceptional accounting faults.
     */
    recoverAbandonedReservations(params: {
      readonly currentOwnerProcessId: string;
      readonly isOwnerProcessConfirmedDead: (ownerProcessId: string) => boolean;
      readonly recoveredAt?: string;
    }): {
      readonly recovered: readonly UsageAttemptRecord[];
      readonly stillOwnedOrUnconfirmed: readonly UsageAttemptRecord[];
      readonly unresolvedExceptionalFaultCount: number;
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

        return {
          recovered,
          stillOwnedOrUnconfirmed,
          unresolvedExceptionalFaultCount: countUnresolvedFaults(),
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
