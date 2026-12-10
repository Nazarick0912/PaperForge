import { APPROVED_MONTHLY_APPLICATION_CAP_MICROMYR } from "../../../config/env.js";

/** One MYR expressed in integer micro-MYR (10^-6 MYR). */
export const MICRO_MYR_PER_MYR = 1_000_000;

/**
 * Maximum single-attempt expenditure safely representable across JavaScript safe integers,
 * SQLite signed 64-bit integers, and multi-attempt aggregate summaries (RM 1,000,000 = 10^12 micro-MYR).
 * Leaves >9,000x headroom below Number.MAX_SAFE_INTEGER (9.007e15) for aggregate SUM queries.
 */
export const MAX_REPRESENTABLE_MICRO_MYR = 1_000_000_000_000;

/**
 * Maximum single-field or aggregate token count safely representable for a single attempt (10^9 tokens).
 * Any provider-reported value or aggregate exceeding this bound is treated as unrepresentable without throwing.
 */
export const MAX_REPRESENTABLE_TOKEN_COUNT = 1_000_000_000;

/**
 * Approved project expenditure controls (PF-04.4-B2).
 *
 * The RM35 provider ceiling is externally managed by the operator in Google Cloud / AI Studio
 * and is documented here for reference only; the application enforces RM30/month, RM2/document,
 * 20 attempts/document, and 1 concurrent local visual request.
 */
export const VISION_EXPENDITURE_LIMITS = Object.freeze({
  monthlyApplicationCapMicroMyr: APPROVED_MONTHLY_APPLICATION_CAP_MICROMYR, // RM30.00
  perDocumentCapMicroMyr: 2_000_000, // RM2.00
  maxAttemptsPerDocument: 20,
  maxConcurrentLocalRequests: 1,
  externalProviderCeilingMicroMyr: 35_000_000, // RM35.00 (externally managed)
} as const);

export const GEMINI_4_HYDROGEN_MODEL_ID = "gemini-4-hydrogen" as const;
export const GEMINI_4_HYDROGEN_PRICING_VERSION =
  "gemini-4-hydrogen-paid-standard-2026-12-06" as const;

export interface ProductionModelPricingSpec {
  readonly modelId: string;
  readonly pricingVersion: string;
  readonly tier: "paid-standard";
  /** Micro-USD per 1,000,000 uncached input tokens ($1.50 = 1,500,000 micro-USD). */
  readonly inputMicroUsdPer1M: bigint;
  /** Micro-USD per 1,000,000 cached input tokens ($0.075 = 75,000 micro-USD). */
  readonly cachedInputMicroUsdPer1M: bigint;
  /** Micro-USD per 1,000,000 output + thinking tokens ($7.50 = 7,500,000 micro-USD). */
  readonly outputAndThinkingMicroUsdPer1M: bigint;
  readonly inputUsdPer1M: number;
  readonly cachedInputUsdPer1M: number;
  readonly outputAndThinkingUsdPer1M: number;
  readonly verifiedDate: string;
  readonly sourceNote: string;
}

/**
 * Verified public Google Gemini API global paid-standard pricing registry.
 * Unlisted models are refused rather than substituted or assumed free.
 */
export const PRODUCTION_MODEL_PRICING_REGISTRY: Readonly<
  Record<string, ProductionModelPricingSpec>
> = Object.freeze({
  [GEMINI_4_HYDROGEN_MODEL_ID]: Object.freeze({
    modelId: GEMINI_4_HYDROGEN_MODEL_ID,
    pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
    tier: "paid-standard",
    inputMicroUsdPer1M: 1_500_000n,
    cachedInputMicroUsdPer1M: 75_000n,
    outputAndThinkingMicroUsdPer1M: 7_500_000n,
    inputUsdPer1M: 1.5,
    cachedInputUsdPer1M: 0.075,
    outputAndThinkingUsdPer1M: 7.5,
    verifiedDate: "2026-12-06",
    sourceNote:
      "Public Google Gemini API global standard pay-as-you-go pricing: $1.50/1M input, $0.075/1M cached input, $7.50/1M output including thinking tokens (regional non-global endpoints carry higher rates; laboratory verified 2026-12-04, re-verified 2026-12-06).",
  }),
});

export function resolveProductionModelPricing(modelId: string): ProductionModelPricingSpec | null {
  const normalized = modelId.replace(/^models\//, "").trim();
  if (normalized.length === 0) {
    return null;
  }
  return PRODUCTION_MODEL_PRICING_REGISTRY[normalized] ?? null;
}

/**
 * Recognized Gemini API `MediaModality` identifiers supported by `@google/genai@3.7.0`.
 * Arbitrary provider modality strings are never persisted into SQLite or returned in diagnostics.
 */
export const RECOGNIZED_PROVIDER_MODALITIES = [
  "MODALITY_UNSPECIFIED",
  "TEXT",
  "IMAGE",
  "VIDEO",
  "AUDIO",
  "DOCUMENT",
] as const;

export type RecognizedProviderModality = (typeof RECOGNIZED_PROVIDER_MODALITIES)[number];

export const MAX_MODALITY_DETAILS_ENTRIES = 16 as const;
export const MAX_MODALITY_DETAILS_JSON_BYTES = 1_024 as const;

const RECOGNIZED_MODALITY_SET: ReadonlySet<string> = new Set(RECOGNIZED_PROVIDER_MODALITIES);

export function normalizeProviderModality(raw: unknown): RecognizedProviderModality | null {
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw.trim().toUpperCase();
  return RECOGNIZED_MODALITY_SET.has(normalized)
    ? (normalized as RecognizedProviderModality)
    : null;
}

export type ReturnedModelVersionEvaluation =
  | { readonly status: "absent"; readonly normalized: null }
  | { readonly status: "recognized"; readonly normalized: string }
  | { readonly status: "unrecognized"; readonly normalized: null };

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Conservative validation policy for untrusted provider `modelVersion` metadata.
 *
 * Accepts ONLY:
 * - Absent (`null`, `undefined`, or empty string) -> `"absent"` (normalized `null`)
 * - Exact match to the configured priced `requestedModel` (optional `models/` prefix stripped), OR
 * - Legitimate version/snapshot suffix of that SAME configured model family:
 *   `<requestedModel>-(001|0001|YYYY-MM|YYYY-MM-DD|latest|preview|preview-MM-YYYY)`.
 *
 * Arbitrary strings, other model families, or malformed values evaluate as `"unrecognized"`
 * with `normalized: null` and are NEVER persisted into SQLite or echoed in diagnostics.
 */
export function evaluateReturnedModelVersion(
  raw: unknown,
  requestedModel: string,
): ReturnedModelVersionEvaluation {
  if (raw === null || raw === undefined) {
    return { status: "absent", normalized: null };
  }
  if (typeof raw !== "string") {
    return { status: "unrecognized", normalized: null };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { status: "absent", normalized: null };
  }
  const pricing = resolveProductionModelPricing(requestedModel);
  if (pricing === null) {
    return { status: "unrecognized", normalized: null };
  }
  const stripped = trimmed.replace(/^models\//, "");
  const baseModel = pricing.modelId;
  if (stripped === baseModel) {
    return { status: "recognized", normalized: baseModel };
  }
  const versionPattern = new RegExp(
    `^${escapeRegExp(baseModel)}-(?:[0-9]{3,4}|[0-9]{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12][0-9]|3[01]))?|latest|preview(?:-(?:0[1-9]|1[0-2])-[0-9]{4})?)$`,
  );
  if (versionPattern.test(stripped)) {
    return { status: "recognized", normalized: stripped };
  }
  return { status: "unrecognized", normalized: null };
}

export function isValidReturnedModelVersionForRequestedModel(
  value: string | null,
  requestedModel: string,
): boolean {
  if (value === null) {
    return true;
  }
  const evaluated = evaluateReturnedModelVersion(value, requestedModel);
  return evaluated.status === "recognized" && evaluated.normalized === value;
}

export function formatUtcAccountingMonth(date: Date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function assertValidUsdToMyrRate(rate: number): number {
  if (!Number.isFinite(rate) || rate < 0.01 || rate > 1000) {
    throw new RangeError(
      `USD-to-MYR accounting rate (${String(rate)}) must be a finite number between 0.01 and 1000.`,
    );
  }
  return rate;
}

function assertNonNegativeSafeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} (${String(value)}) must be a non-negative safe integer.`);
  }
  return value;
}

function ceilDivBigInt(numerator: bigint, denominator: bigint): bigint {
  if (numerator <= 0n) {
    return 0n;
  }
  return (numerator + denominator - 1n) / denominator;
}

/**
 * Exact BigInt ceiling conversion without JavaScript safe-integer overflow risk.
 * Used internally to evaluate untrusted provider usage before checking representability bounds.
 */
function computeConservativeMicroMyrBigInt(params: {
  readonly uncachedInputTokens: bigint;
  readonly cachedInputTokens: bigint;
  readonly outputTokens: bigint;
  readonly thinkingTokens: bigint;
  readonly pricing: ProductionModelPricingSpec;
  readonly usdToMyrRate: number;
}): { readonly microMyrBig: bigint; readonly microUsdBig: bigint } {
  const rate = assertValidUsdToMyrRate(params.usdToMyrRate);
  // Convert FX rate upward to exact micro-MYR per USD (6 decimal places) so conversion is never under-rounded.
  const usdToMyrMicro = BigInt(Math.ceil(rate * MICRO_MYR_PER_MYR));

  const totalMicroUsdTimes1M =
    params.uncachedInputTokens * params.pricing.inputMicroUsdPer1M +
    params.cachedInputTokens * params.pricing.cachedInputMicroUsdPer1M +
    (params.outputTokens + params.thinkingTokens) * params.pricing.outputAndThinkingMicroUsdPer1M;

  return {
    microUsdBig: ceilDivBigInt(totalMicroUsdTimes1M, 1_000_000n),
    microMyrBig: ceilDivBigInt(totalMicroUsdTimes1M * usdToMyrMicro, 1_000_000_000_000n),
  };
}

/**
 * Exact BigInt ceiling conversion from token counts + pricing + FX rate into integer micro-MYR.
 *
 * Unit check:
 *   tokens * microUsdPer1M [10^-6 USD / 10^6 tok] * usdToMyrMicro [10^-6 MYR / USD]
 *   = 10^-18 MYR -> divide by 10^12 -> integer micro-MYR (10^-6 MYR), rounded UP.
 */
export function computeConservativeMicroMyr(params: {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
  readonly pricing: ProductionModelPricingSpec;
  readonly usdToMyrRate: number;
}): { readonly microMyr: number; readonly estimatedUsd: number } {
  const uncachedIn = BigInt(
    assertNonNegativeSafeInt(params.uncachedInputTokens, "uncachedInputTokens"),
  );
  const cachedIn = BigInt(assertNonNegativeSafeInt(params.cachedInputTokens, "cachedInputTokens"));
  const out = BigInt(assertNonNegativeSafeInt(params.outputTokens, "outputTokens"));
  const thinking = BigInt(assertNonNegativeSafeInt(params.thinkingTokens, "thinkingTokens"));

  const { microMyrBig, microUsdBig } = computeConservativeMicroMyrBigInt({
    uncachedInputTokens: uncachedIn,
    cachedInputTokens: cachedIn,
    outputTokens: out,
    thinkingTokens: thinking,
    pricing: params.pricing,
    usdToMyrRate: params.usdToMyrRate,
  });

  if (microMyrBig > BigInt(MAX_REPRESENTABLE_MICRO_MYR)) {
    throw new RangeError("Calculated expenditure exceeds supported representable micro-MYR range.");
  }

  return {
    microMyr: Number(microMyrBig),
    estimatedUsd: Number(microUsdBig) / 1_000_000,
  };
}

/**
 * Provisional thinking-token allowances by ThinkingLevel for pre-dispatch estimation.
 * These are conservative operational estimation assumptions, NOT guaranteed provider-side maxima.
 */
const PROVISIONAL_THINKING_ALLOWANCE_BY_LEVEL: Readonly<Record<string, number>> = Object.freeze({
  MINIMAL: 512,
  LOW: 2048,
  MEDIUM: 8192,
  HIGH: 16384,
  XHIGH: 32768,
  THINKING_LEVEL_UNSPECIFIED: 8192,
});

/** Fixed conservative request framing/envelope overhead tokens (system/role/JSON schema wrapper). */
export const REQUEST_ENVELOPE_OVERHEAD_TOKENS = 512;

export interface ConservativeProjectionInput {
  readonly systemInstructionUtf8Bytes: number;
  readonly userPromptUtf8Bytes: number;
  readonly responseSchemaUtf8Bytes: number;
  readonly imageWidthPx: number;
  readonly imageHeightPx: number;
  readonly mediaResolution: string;
  readonly maxOutputTokens: number;
  readonly thinkingLevel: string;
  readonly pricing: ProductionModelPricingSpec;
  readonly usdToMyrRate: number;
}

export interface ConservativeProjectionResult {
  readonly estimatedInputTextAndSchemaTokens: number;
  readonly estimatedInputImageTokens: number;
  readonly estimatedRequestOverheadTokens: number;
  readonly projectedInputTokens: number;
  readonly projectedOutputTokens: number;
  readonly provisionalThinkingTokens: number;
  readonly reservedMicroMyr: number;
  readonly projectedEstimatedUsd: number;
  readonly pricingVersion: string;
  readonly usdToMyrRate: number;
  readonly assumptionsNote: string;
}

/**
 * Computes a conservative pre-dispatch reservation in integer micro-MYR (rounded upward).
 *
 * Key estimation assumptions (explicitly NOT an absolute billing guarantee):
 * - Uses 2 UTF-8 bytes/token (more conservative than 3 chars/token for math, LaTeX, JSON, and Unicode).
 * - Adds 512 fixed request-envelope overhead tokens.
 * - Uses the laboratory-informed tiling upper bound for MEDIA_RESOLUTION_HIGH (max(2048, tiles * 1120)).
 * - Never deducts speculative cache discounts.
 * - Includes maxOutputTokens plus a provisional thinking-token allowance (2048 tokens for LOW).
 */
export function projectConservativeRequestExpenditure(
  input: ConservativeProjectionInput,
): ConservativeProjectionResult {
  const sysBytes = assertNonNegativeSafeInt(
    input.systemInstructionUtf8Bytes,
    "systemInstructionUtf8Bytes",
  );
  const promptBytes = assertNonNegativeSafeInt(input.userPromptUtf8Bytes, "userPromptUtf8Bytes");
  const schemaBytes = assertNonNegativeSafeInt(
    input.responseSchemaUtf8Bytes,
    "responseSchemaUtf8Bytes",
  );
  const widthPx = assertNonNegativeSafeInt(input.imageWidthPx, "imageWidthPx");
  const heightPx = assertNonNegativeSafeInt(input.imageHeightPx, "imageHeightPx");
  if (widthPx <= 0 || heightPx <= 0) {
    throw new RangeError("Image dimensions must be positive integers for expenditure projection.");
  }
  const maxOutputTokens = assertNonNegativeSafeInt(input.maxOutputTokens, "maxOutputTokens");
  assertValidUsdToMyrRate(input.usdToMyrRate);

  const estimatedInputTextAndSchemaTokens = Math.ceil((sysBytes + promptBytes + schemaBytes) / 2);
  const tileCount = Math.max(1, Math.ceil(widthPx / 768) * Math.ceil(heightPx / 768));

  let estimatedInputImageTokens: number;
  switch (input.mediaResolution) {
    case "MEDIA_RESOLUTION_HIGH":
      estimatedInputImageTokens = Math.max(2048, tileCount * 1120);
      break;
    case "MEDIA_RESOLUTION_MEDIUM":
      estimatedInputImageTokens = Math.max(1024, tileCount * 560);
      break;
    case "MEDIA_RESOLUTION_LOW":
      estimatedInputImageTokens = Math.max(512, tileCount * 258);
      break;
    default:
      estimatedInputImageTokens = Math.max(2048, tileCount * 1120);
      break;
  }

  const estimatedRequestOverheadTokens = REQUEST_ENVELOPE_OVERHEAD_TOKENS;
  const projectedInputTokens =
    estimatedInputTextAndSchemaTokens + estimatedInputImageTokens + estimatedRequestOverheadTokens;
  const provisionalThinkingTokens =
    PROVISIONAL_THINKING_ALLOWANCE_BY_LEVEL[input.thinkingLevel.toUpperCase()] ?? 8192;

  const { microMyr, estimatedUsd } = computeConservativeMicroMyr({
    uncachedInputTokens: projectedInputTokens,
    cachedInputTokens: 0,
    outputTokens: maxOutputTokens,
    thinkingTokens: provisionalThinkingTokens,
    pricing: input.pricing,
    usdToMyrRate: input.usdToMyrRate,
  });

  return {
    estimatedInputTextAndSchemaTokens,
    estimatedInputImageTokens,
    estimatedRequestOverheadTokens,
    projectedInputTokens,
    projectedOutputTokens: maxOutputTokens,
    provisionalThinkingTokens,
    reservedMicroMyr: microMyr,
    projectedEstimatedUsd: estimatedUsd,
    pricingVersion: input.pricing.pricingVersion,
    usdToMyrRate: input.usdToMyrRate,
    assumptionsNote:
      `Conservative pre-dispatch estimate (not an absolute provider ceiling): ` +
      `in=${projectedInputTokens} tok (text/schema@2B/tok=${estimatedInputTextAndSchemaTokens}, ` +
      `img(${input.mediaResolution},tiles=${tileCount})=${estimatedInputImageTokens}, overhead=${estimatedRequestOverheadTokens}), ` +
      `out=${maxOutputTokens}, provisionalThinking(${input.thinkingLevel})=${provisionalThinkingTokens}, ` +
      `pricing=${input.pricing.pricingVersion}, FX=${input.usdToMyrRate} MYR/USD.`,
  };
}

export interface ModalityTokenDetail {
  readonly modality: RecognizedProviderModality;
  readonly tokenCount: number;
}

export interface RawModalityTokenDetailInput {
  readonly modality?: unknown;
  readonly tokenCount?: unknown;
}

export interface RawProviderUsageMetadata {
  readonly promptTokenCount?: number | null;
  readonly cachedContentTokenCount?: number | null;
  readonly candidatesTokenCount?: number | null;
  readonly thoughtsTokenCount?: number | null;
  readonly totalTokenCount?: number | null;
  readonly promptTokensDetails?: readonly RawModalityTokenDetailInput[] | null;
  readonly candidatesTokensDetails?: readonly RawModalityTokenDetailInput[] | null;
}

export interface ValidatedMeasuredUsage {
  readonly inputTokenCount: number;
  readonly cachedInputTokenCount: number;
  readonly outputTokenCount: number;
  readonly thinkingTokenCount: number;
  readonly totalTokenCount: number | null;
  readonly promptTokensDetails: readonly ModalityTokenDetail[] | null;
  readonly candidatesTokensDetails: readonly ModalityTokenDetail[] | null;
}

export type MeasuredUsageEvaluation =
  | {
      readonly complete: true;
      readonly unrepresentable: false;
      readonly usage: ValidatedMeasuredUsage;
      readonly measuredMicroMyr: number;
      readonly estimatedUsd: number;
      readonly warnings: readonly string[];
    }
  | {
      readonly complete: false;
      /**
       * True when provider-reported token counts, modality subtotals, or monetary conversion
       * exceed safe representable accounting bounds (must trigger fail-closed accounting fault
       * rather than silently clamping and allowing continued spending).
       */
      readonly unrepresentable: boolean;
      readonly reason: string;
      readonly knownLowerBoundMicroMyr: number;
      readonly partialUsage: {
        readonly inputTokenCount: number | null;
        readonly cachedInputTokenCount: number | null;
        readonly outputTokenCount: number | null;
        readonly thinkingTokenCount: number | null;
        readonly totalTokenCount: number | null;
        readonly promptTokensDetails: readonly ModalityTokenDetail[] | null;
        readonly candidatesTokensDetails: readonly ModalityTokenDetail[] | null;
      };
    };

type ParsedTokenField =
  | { readonly kind: "absent" }
  | { readonly kind: "valid"; readonly value: number; readonly big: bigint }
  | { readonly kind: "overflow" }
  | { readonly kind: "malformed" };

function parseOptionalTokenField(raw: unknown): ParsedTokenField {
  if (raw === undefined || raw === null) {
    return { kind: "absent" };
  }
  if (typeof raw !== "number") {
    return { kind: "malformed" };
  }
  // Raw JSON numerals exceeding IEEE-754 max finite (~1.7976931348623157e308, e.g. 1e309)
  // parse to +Infinity in JavaScript; classify positive numeric overflow as unrepresentable
  // BEFORE generic non-finite / malformed handling.
  if (raw === Number.POSITIVE_INFINITY) {
    return { kind: "overflow" };
  }
  if (!Number.isFinite(raw) || raw < 0) {
    return { kind: "malformed" };
  }
  // Treat any positive finite value above the representable token ceiling as overflow
  // BEFORE safe-integer checks so Number.MAX_SAFE_INTEGER, 1e20, and >1e9 values cannot
  // be downgraded to ordinary malformed usage.
  if (raw > MAX_REPRESENTABLE_TOKEN_COUNT) {
    return { kind: "overflow" };
  }
  if (!Number.isSafeInteger(raw)) {
    return { kind: "malformed" };
  }
  return { kind: "valid", value: raw, big: BigInt(raw) };
}

type ModalityValidationResult =
  | {
      readonly ok: true;
      readonly details: readonly ModalityTokenDetail[] | null;
      readonly sumBig: bigint;
    }
  | {
      readonly ok: false;
      readonly overflow: boolean;
      readonly reason: string;
      /** Conservative sum of valid non-negative counts observed within the bounded inspection pass. */
      readonly observedSumBig: bigint;
    };

/**
 * Bounded validation pass over provider modality token details (`<= MAX_MODALITY_DETAILS_ENTRIES`).
 *
 * Precedence guarantees:
 * 1. Never returns early on an ordinary malformed entry (null/non-object, unrecognized modality,
 *    negative/fractional/NaN/string tokenCount) before inspecting remaining bounded entries for
 *    positive overflow or modality subtotal overflow.
 * 2. Preserves strict O(MAX_MODALITY_DETAILS_ENTRIES) bounded inspection (no unrestricted traversal).
 * 3. If the array exceeds `MAX_MODALITY_DETAILS_ENTRIES`, uninspected entries could conceal
 *    exceptional expenditure; classifies conservatively as `overflow: true` (unrepresentable) so
 *    further spending is not silently authorized.
 */
function validateModalityDetails(
  raw: readonly RawModalityTokenDetailInput[] | null | undefined,
): ModalityValidationResult {
  if (raw === undefined || raw === null) {
    return { ok: true, details: null, sumBig: 0n };
  }
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      overflow: false,
      reason: "Provider modality token details must be an array when present.",
      observedSumBig: 0n,
    };
  }

  const exceedsEntryBound = raw.length > MAX_MODALITY_DETAILS_ENTRIES;
  const inspectCount = Math.min(raw.length, MAX_MODALITY_DETAILS_ENTRIES);

  const normalized: ModalityTokenDetail[] = [];
  let observedSumBig = 0n;
  const maxTokenBig = BigInt(MAX_REPRESENTABLE_TOKEN_COUNT);
  let overflowReason: string | null = null;
  let malformedReason: string | null = null;

  for (let i = 0; i < inspectCount; i += 1) {
    const entry = raw[i];
    if (typeof entry !== "object" || entry === null) {
      malformedReason ??= "Provider modality token detail entry was malformed.";
      continue;
    }

    // Always inspect tokenCount even if modality is unknown/malformed so an earlier malformed
    // modality entry cannot mask positive numeric overflow on the same or later entries.
    const parsedCount = parseOptionalTokenField(entry.tokenCount);
    if (parsedCount.kind === "overflow") {
      overflowReason ??=
        "Provider modality token count exceeded safe representable accounting bounds.";
    } else if (parsedCount.kind === "valid") {
      observedSumBig += parsedCount.big;
      if (observedSumBig > maxTokenBig) {
        overflowReason ??=
          "Provider modality token subtotal exceeded safe representable accounting bounds.";
      }
    } else {
      malformedReason ??=
        "Provider modality token detail contained an unrecognized modality or invalid token count.";
    }

    const modality = normalizeProviderModality(entry.modality);
    if (modality === null) {
      malformedReason ??=
        "Provider modality token detail contained an unrecognized modality or invalid token count.";
      continue;
    }

    if (parsedCount.kind === "valid") {
      normalized.push({ modality, tokenCount: parsedCount.value });
    }
  }

  if (overflowReason !== null) {
    return {
      ok: false,
      overflow: true,
      reason: overflowReason,
      observedSumBig,
    };
  }

  if (exceedsEntryBound) {
    return {
      ok: false,
      overflow: true,
      reason: `Provider modality token details exceeded maximum inspectable entry count (${MAX_MODALITY_DETAILS_ENTRIES}); uninspected entries cannot be ruled out as exceptional expenditure.`,
      observedSumBig,
    };
  }

  if (malformedReason !== null) {
    return {
      ok: false,
      overflow: false,
      reason: malformedReason,
      observedSumBig,
    };
  }

  if (normalized.length > 0) {
    const jsonBytes = Buffer.byteLength(JSON.stringify(normalized), "utf8");
    if (jsonBytes > MAX_MODALITY_DETAILS_JSON_BYTES) {
      return {
        ok: false,
        overflow: true,
        reason:
          "Provider modality token details exceeded serialized inspection size limit; treating conservatively as unrepresentable.",
        observedSumBig,
      };
    }
  }

  return { ok: true, details: normalized.length > 0 ? normalized : null, sumBig: observedSumBig };
}

/**
 * Independently validates provider usage metadata without inventing zeros for missing/contradictory
 * fields, without double-counting cached/thinking/modality subtotals, and without throwing on
 * extreme or unrepresentable numeric values (using checked BigInt arithmetic throughout).
 *
 * When trustworthy complete representable accounting cannot be established:
 * - Returns `complete: false, unrepresentable: false` for missing/partial/contradictory usage
 *   with a safely representable `knownLowerBoundMicroMyr`.
 * - Returns `complete: false, unrepresentable: true` when token counts, modality subtotals,
 *   aggregate totals, or monetary conversion exceed safe representable bounds so callers retain
 *   at least the conservative reserve AND halt accounting fail-closed pending reconciliation.
 */
export function evaluateMeasuredUsageExpenditure(params: {
  readonly usage: RawProviderUsageMetadata | null | undefined;
  readonly pricing: ProductionModelPricingSpec;
  readonly usdToMyrRate: number;
  readonly rawTextPresent?: boolean;
}): MeasuredUsageEvaluation {
  assertValidUsdToMyrRate(params.usdToMyrRate);

  const emptyPartial = {
    inputTokenCount: null,
    cachedInputTokenCount: null,
    outputTokenCount: null,
    thinkingTokenCount: null,
    totalTokenCount: null,
    promptTokensDetails: null,
    candidatesTokensDetails: null,
  };

  if (!params.usage) {
    return {
      complete: false,
      unrepresentable: false,
      reason: "Provider response omitted usageMetadata.",
      knownLowerBoundMicroMyr: 0,
      partialUsage: emptyPartial,
    };
  }

  const promptField = parseOptionalTokenField(params.usage.promptTokenCount);
  const cachedField = parseOptionalTokenField(params.usage.cachedContentTokenCount);
  const outputField = parseOptionalTokenField(params.usage.candidatesTokenCount);
  const thinkingField = parseOptionalTokenField(params.usage.thoughtsTokenCount);
  const totalField = parseOptionalTokenField(params.usage.totalTokenCount);

  const promptModality = validateModalityDetails(params.usage.promptTokensDetails);
  const candidatesModality = validateModalityDetails(params.usage.candidatesTokensDetails);

  const partialUsage = {
    inputTokenCount: promptField.kind === "valid" ? promptField.value : null,
    cachedInputTokenCount: cachedField.kind === "valid" ? cachedField.value : null,
    outputTokenCount: outputField.kind === "valid" ? outputField.value : null,
    thinkingTokenCount: thinkingField.kind === "valid" ? thinkingField.value : null,
    totalTokenCount: totalField.kind === "valid" ? totalField.value : null,
    promptTokensDetails: promptModality.ok ? promptModality.details : null,
    candidatesTokensDetails: candidatesModality.ok ? candidatesModality.details : null,
  };

  const maxMicroMyrBig = BigInt(MAX_REPRESENTABLE_MICRO_MYR);
  const maxTokenBig = BigInt(MAX_REPRESENTABLE_TOKEN_COUNT);

  const promptModalitySumBig = promptModality.ok
    ? promptModality.sumBig
    : promptModality.observedSumBig;
  const candidatesModalitySumBig = candidatesModality.ok
    ? candidatesModality.sumBig
    : candidatesModality.observedSumBig;

  const knownInTopBig = promptField.kind === "valid" ? promptField.big : 0n;
  const knownOutTopBig = outputField.kind === "valid" ? outputField.big : 0n;
  const knownThinkBig = thinkingField.kind === "valid" ? thinkingField.big : 0n;
  const knownCachedRawBig = cachedField.kind === "valid" ? cachedField.big : 0n;

  // Conservative effective input/output magnitudes across top-level, cached input, and bounded
  // modality subtotals (never double-counting valid subtotals, while ensuring aggregate/monetary
  // overflow takes precedence even when an unrelated top-level or modality field is malformed).
  const conservativeInPromptOrModBig =
    knownInTopBig > promptModalitySumBig ? knownInTopBig : promptModalitySumBig;
  const conservativeInBig =
    conservativeInPromptOrModBig > knownCachedRawBig
      ? conservativeInPromptOrModBig
      : knownCachedRawBig;
  const conservativeOutBig =
    knownOutTopBig > candidatesModalitySumBig ? knownOutTopBig : candidatesModalitySumBig;
  const conservativeAggregateBig = conservativeInBig + conservativeOutBig + knownThinkBig;

  const computeKnownLowerBoundChecked = (): {
    readonly representable: boolean;
    readonly microMyr: number;
  } => {
    const knownIn = conservativeInBig;
    const knownCached = knownCachedRawBig < knownIn ? knownCachedRawBig : knownIn;
    const knownUncached = knownIn - knownCached;
    const knownOut = conservativeOutBig;
    const knownThink = knownThinkBig;
    let extraUnattributedOut = 0n;
    if (partialUsage.totalTokenCount !== null) {
      const totalBig = BigInt(partialUsage.totalTokenCount);
      const accounted = knownIn + knownOut + knownThink;
      if (totalBig > accounted) {
        // Conservatively price unexplained totalTokenCount excess at output/thinking rate.
        extraUnattributedOut = totalBig - accounted;
      }
    }
    const { microMyrBig } = computeConservativeMicroMyrBigInt({
      uncachedInputTokens: knownUncached,
      cachedInputTokens: knownCached,
      outputTokens: knownOut + extraUnattributedOut,
      thinkingTokens: knownThink,
      pricing: params.pricing,
      usdToMyrRate: params.usdToMyrRate,
    });
    if (microMyrBig > maxMicroMyrBig) {
      return { representable: false, microMyr: 0 };
    }
    return { representable: true, microMyr: Number(microMyrBig) };
  };

  const buildIncomplete = (
    reason: string,
    forceUnrepresentable = false,
  ): MeasuredUsageEvaluation => {
    const lowerBound = computeKnownLowerBoundChecked();
    return {
      complete: false,
      unrepresentable: forceUnrepresentable || !lowerBound.representable,
      reason:
        !lowerBound.representable && !forceUnrepresentable
          ? "Calculated expenditure lower bound exceeded safe representable accounting range."
          : reason,
      knownLowerBoundMicroMyr: lowerBound.representable ? lowerBound.microMyr : 0,
      partialUsage,
    };
  };

  // 1. Exceptional overflow precedence across ALL top-level fields, bounded modality arrays,
  //    aggregate token calculations, and monetary representability BEFORE any ordinary malformed
  //    or incomplete classification.
  const anyFieldOverflow =
    promptField.kind === "overflow" ||
    cachedField.kind === "overflow" ||
    outputField.kind === "overflow" ||
    thinkingField.kind === "overflow" ||
    totalField.kind === "overflow" ||
    (!promptModality.ok && promptModality.overflow) ||
    (!candidatesModality.ok && candidatesModality.overflow);
  if (anyFieldOverflow) {
    return buildIncomplete(
      "Provider usageMetadata reported token counts or modality metadata exceeding safe representable accounting bounds.",
      true,
    );
  }

  if (conservativeAggregateBig > maxTokenBig) {
    return buildIncomplete(
      "Aggregate provider token count exceeded safe representable accounting bounds.",
      true,
    );
  }

  const preflightLowerBound = computeKnownLowerBoundChecked();
  if (!preflightLowerBound.representable) {
    return {
      complete: false,
      unrepresentable: true,
      reason: "Calculated monetary expenditure exceeded supported representable accounting range.",
      knownLowerBoundMicroMyr: 0,
      partialUsage,
    };
  }

  // 2. Check ordinary malformed (negative, fractional, -Infinity, NaN, non-numeric) token fields.
  if (
    promptField.kind === "malformed" ||
    cachedField.kind === "malformed" ||
    outputField.kind === "malformed" ||
    thinkingField.kind === "malformed" ||
    totalField.kind === "malformed"
  ) {
    return buildIncomplete(
      "Provider usageMetadata contained negative, fractional, non-finite, or malformed token counts.",
    );
  }

  if (!promptModality.ok) {
    return buildIncomplete(promptModality.reason);
  }
  if (!candidatesModality.ok) {
    return buildIncomplete(candidatesModality.reason);
  }

  if (promptField.kind !== "valid") {
    return buildIncomplete("Provider usageMetadata omitted promptTokenCount.");
  }

  if (outputField.kind !== "valid") {
    const thinkingBig = thinkingField.kind === "valid" ? thinkingField.big : 0n;
    const totalExceedsPrompt =
      totalField.kind === "valid" && totalField.big > promptField.big + thinkingBig;
    if (params.rawTextPresent || totalExceedsPrompt || totalField.kind !== "valid") {
      return buildIncomplete(
        "Provider usageMetadata omitted candidatesTokenCount; refusing to assume zero output tokens.",
      );
    }
  }

  const inputTokenCount = promptField.value;
  const inputBig = promptField.big;
  const outputTokenCount = outputField.kind === "valid" ? outputField.value : 0;
  const outputBig = outputField.kind === "valid" ? outputField.big : 0n;
  // Per Gemini API semantics, omitted cachedContentTokenCount indicates no cached input tokens.
  const cachedInputTokenCount = cachedField.kind === "valid" ? cachedField.value : 0;
  const cachedBig = cachedField.kind === "valid" ? cachedField.big : 0n;

  if (cachedBig > inputBig) {
    return buildIncomplete(
      `Contradictory usageMetadata: cachedContentTokenCount (${cachedInputTokenCount}) exceeds promptTokenCount (${inputTokenCount}).`,
    );
  }

  if (promptModality.details !== null && promptModality.sumBig > inputBig) {
    return buildIncomplete(
      "Contradictory usageMetadata: promptTokensDetails subtotal exceeds promptTokenCount.",
    );
  }

  if (candidatesModality.details !== null && candidatesModality.sumBig > outputBig) {
    return buildIncomplete(
      "Contradictory usageMetadata: candidatesTokensDetails subtotal exceeds candidatesTokenCount.",
    );
  }

  const warnings: string[] = [];
  let thinkingTokenCount: number;
  let thinkingBig: bigint;
  if (thinkingField.kind === "valid") {
    thinkingTokenCount = thinkingField.value;
    thinkingBig = thinkingField.big;
  } else if (totalField.kind === "valid") {
    const gapBig = totalField.big - (inputBig + outputBig);
    if (gapBig > 0n) {
      return buildIncomplete(
        "Incomplete usageMetadata: totalTokenCount exceeds promptTokenCount + candidatesTokenCount while thoughtsTokenCount is absent.",
      );
    }
    thinkingTokenCount = 0;
    thinkingBig = 0n;
  } else {
    return buildIncomplete(
      "Incomplete usageMetadata: both thoughtsTokenCount and totalTokenCount are absent.",
    );
  }

  // 3. Check aggregate token overflow in BigInt before checking totals or pricing.
  const accountedTotalBig = inputBig + outputBig + thinkingBig;
  if (accountedTotalBig > maxTokenBig) {
    return buildIncomplete(
      "Aggregate provider token count exceeded safe representable accounting bounds.",
      true,
    );
  }

  if (totalField.kind === "valid") {
    if (totalField.big !== accountedTotalBig) {
      return buildIncomplete(
        "Contradictory usageMetadata: totalTokenCount does not match prompt + candidates + thoughts.",
      );
    }
  } else {
    warnings.push(
      "Provider usageMetadata omitted totalTokenCount; verified from explicit prompt, candidate, and thinking counts.",
    );
  }

  // 4. Checked BigInt monetary conversion -> flag unrepresentable if cost exceeds MAX_REPRESENTABLE_MICRO_MYR!
  const uncachedInputBig = inputBig - cachedBig;
  const { microMyrBig, microUsdBig } = computeConservativeMicroMyrBigInt({
    uncachedInputTokens: uncachedInputBig,
    cachedInputTokens: cachedBig,
    outputTokens: outputBig,
    thinkingTokens: thinkingBig,
    pricing: params.pricing,
    usdToMyrRate: params.usdToMyrRate,
  });

  if (microMyrBig > maxMicroMyrBig) {
    return {
      complete: false,
      unrepresentable: true,
      reason: "Calculated monetary expenditure exceeded supported representable accounting range.",
      knownLowerBoundMicroMyr: 0,
      partialUsage,
    };
  }

  return {
    complete: true,
    unrepresentable: false,
    usage: {
      inputTokenCount,
      cachedInputTokenCount,
      outputTokenCount,
      thinkingTokenCount,
      totalTokenCount: totalField.kind === "valid" ? totalField.value : null,
      promptTokensDetails: promptModality.details,
      candidatesTokensDetails: candidatesModality.details,
    },
    measuredMicroMyr: Number(microMyrBig),
    estimatedUsd: Number(microUsdBig) / 1_000_000,
    warnings,
  };
}
