import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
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
  "invalid-provider-output",
  "unrecognized-model-version",
  "unrepresentable-usage",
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
 * restarts, guard replacements, month rollovers, and unrelated jobs until explicitly reconciled.
 * Ordinary unknown-potentially-chargeable outcomes (HTTP 503, timeout, post-dispatch cancel,
 * missing usage, dead-owner abandoned recovery) are NOT in this set.
 */
export const EXCEPTIONAL_HALT_OUTCOME_CATEGORIES = ["unrepresentable-usage"] as const;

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

export interface VisionUsageAttemptRecord {
  readonly attemptId: string;
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly finalizedSourceId: string | null;
  readonly regionId: string;
  readonly visualAssetId: string;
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
  readonly reconciliation: VisionFaultReconciliationRecord | null;
}

export interface UsageAdmissionLimits {
  readonly effectiveMonthlyCapMicroMyr: number;
  readonly perDocumentCapMicroMyr: number;
  readonly maxAttemptsPerDocument: number;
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
}

export type ClaimAttemptDispatchRefusalReason =
  | "DURABLE_ACCOUNTING_FAULT"
  | "MISSING_AUTHORIZED_LIMITS"
  | "JOB_SOURCE_MISMATCH"
  | "MONTHLY_BUDGET_EXCEEDED"
  | "DOCUMENT_BUDGET_EXCEEDED"
  | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED";

export interface ClaimAttemptDispatchInput {
  readonly attemptId: string;
  readonly ownerProcessId: string;
  readonly dispatchedAt: string;
  /**
   * Optional current caller/guard limits. Applied ONLY when equally restrictive or stricter than
   * the reservation's stored `authorizedLimits`; can never elevate stored reservation limits.
   */
  readonly limits?: UsageAdmissionLimits;
}

export type ClaimAttemptDispatchResult =
  | {
      readonly ok: true;
      readonly record: VisionUsageAttemptRecord;
      readonly monthlyCommittedMicroMyr: number;
      readonly documentCommittedMicroMyr: number;
      readonly documentAttempts: number;
    }
  | {
      readonly ok: false;
      readonly reason: ClaimAttemptDispatchRefusalReason;
      readonly message: string;
      readonly monthlyCommittedMicroMyr: number;
      readonly documentCommittedMicroMyr: number;
      readonly documentAttempts: number;
    };

export type ReserveUsageAttemptResult =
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
        | "DURABLE_ACCOUNTING_FAULT"
        | "DUPLICATE_ATTEMPT_ID"
        | "JOB_SOURCE_MISMATCH"
        | "MONTHLY_BUDGET_EXCEEDED"
        | "DOCUMENT_BUDGET_EXCEEDED"
        | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED";
      readonly message: string;
      readonly monthlyCommittedMicroMyr: number;
      readonly documentCommittedMicroMyr: number;
      readonly documentAttempts: number;
    };

export type SettleUsageAttemptInput =
  | {
      readonly attemptId: string;
      readonly ownerProcessId: string;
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
      readonly accountingState: "confirmed-not-dispatched";
      readonly outcomeCategory: UsageOutcomeCategory;
      readonly settledAt: string;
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

const RawAttemptRowSchema = z.object({
  attempt_id: UuidV4Schema,
  job_id: UuidV4Schema,
  prospective_source_id: UuidV4Schema,
  finalized_source_id: UuidV4Schema.nullable(),
  region_id: z.string().min(1),
  visual_asset_id: UuidV4Schema,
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
): VisionUsageAttemptRecord {
  const row = RawAttemptRowSchema.parse(raw);
  const modalityDetails =
    row.modality_details_json !== null
      ? ModalityDetailsJsonSchema.parse(JSON.parse(row.modality_details_json))
      : null;
  const hasMonthly = row.authorized_monthly_cap_micro_myr !== null;
  const hasDoc = row.authorized_document_cap_micro_myr !== null;
  const hasAttempts = row.authorized_max_attempts_per_document !== null;
  if (hasMonthly !== hasDoc || hasMonthly !== hasAttempts) {
    throw new Error(
      `Inconsistent reservation authorized-limit columns on usage attempt "${row.attempt_id}".`,
    );
  }
  const authorizedLimits: UsageAdmissionLimits | null =
    row.authorized_monthly_cap_micro_myr !== null &&
    row.authorized_document_cap_micro_myr !== null &&
    row.authorized_max_attempts_per_document !== null
      ? {
          effectiveMonthlyCapMicroMyr: row.authorized_monthly_cap_micro_myr,
          perDocumentCapMicroMyr: row.authorized_document_cap_micro_myr,
          maxAttemptsPerDocument: row.authorized_max_attempts_per_document,
        }
      : null;
  return {
    attemptId: row.attempt_id,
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

export function createVisionUsageLedgerRepository(database: DatabaseSync) {
  const storageIdentity = resolveDatabaseStorageIdentity(database);
  const getByAttemptId = database.prepare("SELECT * FROM ai_usage_attempts WHERE attempt_id = ?");
  const listByMonth = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE accounting_month = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listByProspectiveSource = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE prospective_source_id = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listByJob = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE job_id = ? ORDER BY created_at ASC, rowid ASC",
  );
  const listDistinctSourcesForJob = database.prepare(
    "SELECT DISTINCT prospective_source_id FROM ai_usage_attempts WHERE job_id = ?",
  );
  const listDistinctJobsForSource = database.prepare(
    "SELECT DISTINCT job_id FROM ai_usage_attempts WHERE prospective_source_id = ?",
  );
  const listAllReserved = database.prepare(
    "SELECT * FROM ai_usage_attempts WHERE accounting_state = 'reserved' ORDER BY created_at ASC, rowid ASC",
  );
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
    WHERE a.outcome_category = 'unrepresentable-usage'
      AND r.attempt_id IS NULL
    ORDER BY a.created_at ASC, a.rowid ASC
  `);
  const countUnresolvedExceptionalFaultsStmt = database.prepare(`
    SELECT COUNT(*) AS count
    FROM ai_usage_attempts a
    LEFT JOIN ai_usage_fault_reconciliations r ON r.attempt_id = a.attempt_id
    WHERE a.outcome_category = 'unrepresentable-usage'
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
    WHERE a.prospective_source_id = ?
      AND a.accounting_state != 'confirmed-not-dispatched'
  `);
  const parseAttemptWithReconciliation = (raw: unknown): VisionUsageAttemptRecord => {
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
  const insertReservation = database.prepare(`
    INSERT INTO ai_usage_attempts (
      attempt_id,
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
      authorized_max_attempts_per_document
    ) VALUES (
      ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'reserved',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, 0, NULL, ?, NULL, NULL, ?, ?, ?
    )
  `);
  const markDispatchedStmt = database.prepare(`
    UPDATE ai_usage_attempts
    SET dispatched_at = ?
    WHERE attempt_id = ?
      AND owner_process_id = ?
      AND accounting_state = 'reserved'
      AND dispatched_at IS NULL
      AND authorized_monthly_cap_micro_myr IS NOT NULL
      AND authorized_document_cap_micro_myr IS NOT NULL
      AND authorized_max_attempts_per_document IS NOT NULL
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
    WHERE prospective_source_id = ?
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

  return {
    storageIdentity,

    get(attemptId: string): VisionUsageAttemptRecord | undefined {
      const validId = UuidV4Schema.parse(attemptId).toLowerCase();
      const row = getByAttemptId.get(validId);
      return row === undefined ? undefined : parseAttemptWithReconciliation(row);
    },

    listForMonth(accountingMonth: string): readonly VisionUsageAttemptRecord[] {
      const month = AccountingMonthSchema.parse(accountingMonth);
      return listByMonth.all(month).map(parseAttemptWithReconciliation);
    },

    listForProspectiveSource(prospectiveSourceId: string): readonly VisionUsageAttemptRecord[] {
      const id = UuidV4Schema.parse(prospectiveSourceId).toLowerCase();
      return listByProspectiveSource.all(id).map(parseAttemptWithReconciliation);
    },

    listForJob(jobId: string): readonly VisionUsageAttemptRecord[] {
      const id = UuidV4Schema.parse(jobId).toLowerCase();
      return listByJob.all(id).map(parseAttemptWithReconciliation);
    },

    listReserved(): readonly VisionUsageAttemptRecord[] {
      return listAllReserved.all().map(parseAttemptWithReconciliation);
    },

    hasUnresolvedExceptionalFault(): boolean {
      return countUnresolvedFaults() > 0;
    },

    listUnresolvedExceptionalFaults(): readonly VisionUsageAttemptRecord[] {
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

    getDocumentSummary(prospectiveSourceId: string): UsageAccountingSummary {
      return summarizeRecords(this.listForProspectiveSource(prospectiveSourceId));
    },

    /**
     * Atomically verifies durable job-to-source 1:1 identity binding and expenditure caps, then
     * inserts a durable `'reserved'` row inside `BEGIN IMMEDIATE` BEFORE any external network dispatch.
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
        effectiveMonthlyCapMicroMyr: effectiveMonthlyCap,
        perDocumentCapMicroMyr: perDocumentCap,
        maxAttemptsPerDocument,
      } = validateAdmissionLimits(input.limits);

      return inImmediateTransaction(database, (): ReserveUsageAttemptResult => {
        const monthTotals = SumRowSchema.parse(queryMonthTotals.get(accountingMonth));
        const docTotals = SumRowSchema.parse(queryDocumentTotals.get(prospectiveSourceId));

        // Authoritative durable halt check inside BEGIN IMMEDIATE: prevents bypass across
        // restarts, guard/connection replacement, month rollover, or unrelated jobs/sources.
        const unresolvedFaultCount = countUnresolvedFaults();
        if (unresolvedFaultCount > 0) {
          return {
            ok: false,
            reason: "DURABLE_ACCOUNTING_FAULT",
            message: `Vision expenditure accounting is halted due to ${unresolvedFaultCount} unresolved exceptional accounting fault(s) in SQLite pending operator reconciliation.`,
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

        insertReservation.run(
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
     * Owner-qualified single-use dispatch claim inside `BEGIN IMMEDIATE` that revalidates:
     * 1. Attempt existence and owner authorization.
     * 2. Pending `'reserved'` state with `dispatched_at IS NULL`.
     * 3. Presence of stored immutable `authorizedLimits` persisted during reservation (legacy
     *    pre-v5 pending reservations lacking stored limits are refused conservatively).
     * 4. Absence of unresolved durable exceptional accounting faults.
     * 5. Recomputed reconciled monthly (UTC month of the reservation) and cumulative document
     *    expenditure and attempt limits against `min(storedAuthorizedLimits, suppliedLimits)`
     *    (callers can tighten limits, never elevate stored limits, and omitting limits uses the
     *    stored limits directly without double-counting the pending reservation).
     * 6. Durable 1:1 `job_id <-> prospective_source_id` identity binding.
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
      const suppliedLimits =
        input.limits !== undefined ? validateAdmissionLimits(input.limits) : undefined;

      return inImmediateTransaction(database, (): ClaimAttemptDispatchResult => {
        const existingRaw = getByAttemptId.get(validId);
        if (existingRaw === undefined) {
          throw new Error(`Cannot mark unknown usage attempt "${validId}" as dispatched.`);
        }
        const existing = parseRow(existingRaw);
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

        // Recompute applicable monthly (reservation's UTC month) and cumulative document totals
        // using reconciled verified amounts. Because `existing` is already in `'reserved'` state,
        // its reserved micro-MYR and attempt count are already included — do not count it twice.
        const monthTotals = SumRowSchema.parse(queryMonthTotals.get(existing.accountingMonth));
        const docTotals = SumRowSchema.parse(queryDocumentTotals.get(existing.prospectiveSourceId));

        // Legacy historical reservations from pre-v5 databases without stored admission-limit
        // metadata must never automatically receive dispatch authorization under permissive defaults.
        if (existing.authorizedLimits === null) {
          return {
            ok: false,
            reason: "MISSING_AUTHORIZED_LIMITS",
            message: `Usage attempt "${validId}" lacks recorded reservation admission limits and cannot be authorized for dispatch.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
          };
        }

        const storedLimits = existing.authorizedLimits;
        const effectiveMonthlyCapMicroMyr =
          suppliedLimits !== undefined
            ? Math.min(
                storedLimits.effectiveMonthlyCapMicroMyr,
                suppliedLimits.effectiveMonthlyCapMicroMyr,
              )
            : storedLimits.effectiveMonthlyCapMicroMyr;
        const perDocumentCapMicroMyr =
          suppliedLimits !== undefined
            ? Math.min(storedLimits.perDocumentCapMicroMyr, suppliedLimits.perDocumentCapMicroMyr)
            : storedLimits.perDocumentCapMicroMyr;
        const maxAttemptsPerDocument =
          suppliedLimits !== undefined
            ? Math.min(storedLimits.maxAttemptsPerDocument, suppliedLimits.maxAttemptsPerDocument)
            : storedLimits.maxAttemptsPerDocument;

        const unresolvedFaultCount = countUnresolvedFaults();
        if (unresolvedFaultCount > 0) {
          return {
            ok: false,
            reason: "DURABLE_ACCOUNTING_FAULT",
            message: `Vision expenditure accounting is halted due to ${unresolvedFaultCount} unresolved exceptional accounting fault(s) in SQLite pending operator reconciliation.`,
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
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
            message: "Ingestion job is durably bound to a conflicting prospective source identity.",
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: establishedDocTotals.committed,
            documentAttempts: establishedDocTotals.attempt_count,
          };
        }

        const existingJobsForSource = listDistinctJobsForSource
          .all(existing.prospectiveSourceId)
          .map((row) => DistinctJobRowSchema.parse(row));
        const boundJobForSource =
          existingJobsForSource.length > 0 ? existingJobsForSource[0]!.job_id.toLowerCase() : null;
        if (
          existingJobsForSource.length > 1 ||
          (boundJobForSource !== null && boundJobForSource !== existing.jobId.toLowerCase())
        ) {
          return {
            ok: false,
            reason: "JOB_SOURCE_MISMATCH",
            message: "Prospective source identity is durably bound to a conflicting ingestion job.",
            monthlyCommittedMicroMyr: monthTotals.committed,
            documentCommittedMicroMyr: docTotals.committed,
            documentAttempts: docTotals.attempt_count,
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
          };
        }

        const updateResult = markDispatchedStmt.run(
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
    ): VisionUsageAttemptRecord {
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
     * Refuses foreign owners, refuses conflicting re-settlements, and refuses releasing a
     * reservation as `confirmed-not-dispatched` once `dispatched_at` has been stamped.
     */
    settleAttempt(input: SettleUsageAttemptInput): VisionUsageAttemptRecord {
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
      readonly recovered: readonly VisionUsageAttemptRecord[];
      readonly stillOwnedOrUnconfirmed: readonly VisionUsageAttemptRecord[];
      readonly unresolvedExceptionalFaultCount: number;
    } {
      const recoveredAt = params.recoveredAt ?? new Date().toISOString();
      return inImmediateTransaction(database, () => {
        const reservedRows = listAllReserved.all().map(parseAttemptWithReconciliation);
        const recovered: VisionUsageAttemptRecord[] = [];
        const stillOwnedOrUnconfirmed: VisionUsageAttemptRecord[] = [];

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
     * (`outcome_category = 'unrepresentable-usage'`).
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
        if (attempt.outcomeCategory !== "unrepresentable-usage") {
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
     * Narrow B3 handoff boundary: associates persisted usage attempts with a finalized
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

export type VisionUsageLedgerRepository = ReturnType<typeof createVisionUsageLedgerRepository>;
