import { APPROVED_MONTHLY_APPLICATION_CAP_MICROMYR } from "../../../config/env.js";

/** One MYR expressed in integer micro-MYR (10^-6 MYR). */
export const MICRO_MYR_PER_MYR = 1_000_000;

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
  const rate = assertValidUsdToMyrRate(params.usdToMyrRate);

  // Convert FX rate upward to exact micro-MYR per USD (6 decimal places) so conversion is never under-rounded.
  const usdToMyrMicro = BigInt(Math.ceil(rate * MICRO_MYR_PER_MYR));

  const totalMicroUsdTimes1M =
    uncachedIn * params.pricing.inputMicroUsdPer1M +
    cachedIn * params.pricing.cachedInputMicroUsdPer1M +
    (out + thinking) * params.pricing.outputAndThinkingMicroUsdPer1M;

  const microUsd = ceilDivBigInt(totalMicroUsdTimes1M, 1_000_000n);
  const microMyrBig = ceilDivBigInt(totalMicroUsdTimes1M * usdToMyrMicro, 1_000_000_000_000n);

  if (microMyrBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Calculated expenditure exceeds JavaScript safe integer micro-MYR range.");
  }

  return {
    microMyr: Number(microMyrBig),
    estimatedUsd: Number(microUsd) / 1_000_000,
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
      readonly usage: ValidatedMeasuredUsage;
      readonly measuredMicroMyr: number;
      readonly estimatedUsd: number;
      readonly warnings: readonly string[];
    }
  | {
      readonly complete: false;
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

function parseOptionalTokenField(
  raw: number | null | undefined,
):
  | { readonly present: false }
  | { readonly present: true; readonly valid: boolean; readonly value: number } {
  if (raw === undefined || raw === null) {
    return { present: false };
  }
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) {
    return { present: true, valid: true, value: raw };
  }
  return { present: true, valid: false, value: NaN };
}

function validateModalityDetails(raw: readonly RawModalityTokenDetailInput[] | null | undefined):
  | {
      readonly ok: true;
      readonly details: readonly ModalityTokenDetail[] | null;
      readonly sum: number;
    }
  | { readonly ok: false; readonly reason: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, details: null, sum: 0 };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, reason: "Provider modality token details must be an array when present." };
  }
  if (raw.length > MAX_MODALITY_DETAILS_ENTRIES) {
    return {
      ok: false,
      reason: `Provider modality token details exceeded maximum allowed entry count (${MAX_MODALITY_DETAILS_ENTRIES}).`,
    };
  }
  const normalized: ModalityTokenDetail[] = [];
  let sum = 0;
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      return {
        ok: false,
        reason: "Provider modality token detail entry was malformed.",
      };
    }
    const modality = normalizeProviderModality(entry.modality);
    if (
      modality === null ||
      typeof entry.tokenCount !== "number" ||
      !Number.isSafeInteger(entry.tokenCount) ||
      entry.tokenCount < 0
    ) {
      return {
        ok: false,
        reason:
          "Provider modality token detail contained an unrecognized modality or invalid token count.",
      };
    }
    normalized.push({ modality, tokenCount: entry.tokenCount });
    sum += entry.tokenCount;
  }
  if (normalized.length > 0) {
    const jsonBytes = Buffer.byteLength(JSON.stringify(normalized), "utf8");
    if (jsonBytes > MAX_MODALITY_DETAILS_JSON_BYTES) {
      return {
        ok: false,
        reason: "Provider modality token details exceeded serialized size limit.",
      };
    }
  }
  return { ok: true, details: normalized.length > 0 ? normalized : null, sum };
}

/**
 * Independently validates provider usage metadata without inventing zeros for missing/contradictory
 * fields and without double-counting cached tokens, thinking tokens, or modality subtotals.
 *
 * When trustworthy complete accounting cannot be established, returns `complete: false` together
 * with a conservative `knownLowerBoundMicroMyr` so settlement retains `max(reserved, lowerBound)`
 * as `unknown-potentially-chargeable`.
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
    inputTokenCount: promptField.present && promptField.valid ? promptField.value : null,
    cachedInputTokenCount: cachedField.present && cachedField.valid ? cachedField.value : null,
    outputTokenCount: outputField.present && outputField.valid ? outputField.value : null,
    thinkingTokenCount: thinkingField.present && thinkingField.valid ? thinkingField.value : null,
    totalTokenCount: totalField.present && totalField.valid ? totalField.value : null,
    promptTokensDetails: promptModality.ok ? promptModality.details : null,
    candidatesTokensDetails: candidatesModality.ok ? candidatesModality.details : null,
  };

  const computeKnownLowerBound = (): number => {
    const knownIn = partialUsage.inputTokenCount ?? 0;
    const knownCached = Math.min(knownIn, partialUsage.cachedInputTokenCount ?? 0);
    const knownUncached = Math.max(0, knownIn - knownCached);
    const knownOut = partialUsage.outputTokenCount ?? 0;
    const knownThink = partialUsage.thinkingTokenCount ?? 0;
    let extraUnattributedOut = 0;
    if (partialUsage.totalTokenCount !== null) {
      const accounted = knownIn + knownOut + knownThink;
      if (partialUsage.totalTokenCount > accounted) {
        // Conservatively price unexplained totalTokenCount excess at output/thinking rate.
        extraUnattributedOut = partialUsage.totalTokenCount - accounted;
      }
    }
    return computeConservativeMicroMyr({
      uncachedInputTokens: knownUncached,
      cachedInputTokens: knownCached,
      outputTokens: knownOut + extraUnattributedOut,
      thinkingTokens: knownThink,
      pricing: params.pricing,
      usdToMyrRate: params.usdToMyrRate,
    }).microMyr;
  };

  if (
    (promptField.present && !promptField.valid) ||
    (cachedField.present && !cachedField.valid) ||
    (outputField.present && !outputField.valid) ||
    (thinkingField.present && !thinkingField.valid) ||
    (totalField.present && !totalField.valid)
  ) {
    return {
      complete: false,
      reason: "Provider usageMetadata contained negative, non-integer, or unsafe token counts.",
      knownLowerBoundMicroMyr: computeKnownLowerBound(),
      partialUsage,
    };
  }

  if (!promptModality.ok) {
    return {
      complete: false,
      reason: promptModality.reason,
      knownLowerBoundMicroMyr: computeKnownLowerBound(),
      partialUsage,
    };
  }
  if (!candidatesModality.ok) {
    return {
      complete: false,
      reason: candidatesModality.reason,
      knownLowerBoundMicroMyr: computeKnownLowerBound(),
      partialUsage,
    };
  }

  if (!promptField.present) {
    return {
      complete: false,
      reason: "Provider usageMetadata omitted promptTokenCount.",
      knownLowerBoundMicroMyr: computeKnownLowerBound(),
      partialUsage,
    };
  }

  if (!outputField.present) {
    // Do not treat omitted candidatesTokenCount as zero when text exists or total > prompt.
    const totalExceedsPrompt =
      totalField.present &&
      totalField.value > promptField.value + (thinkingField.present ? thinkingField.value : 0);
    if (params.rawTextPresent || totalExceedsPrompt || !totalField.present) {
      return {
        complete: false,
        reason:
          "Provider usageMetadata omitted candidatesTokenCount; refusing to assume zero output tokens.",
        knownLowerBoundMicroMyr: computeKnownLowerBound(),
        partialUsage,
      };
    }
  }

  const inputTokenCount = promptField.value;
  const outputTokenCount = outputField.present ? outputField.value : 0;
  // Per Gemini API semantics, omitted cachedContentTokenCount indicates no cached input tokens.
  const cachedInputTokenCount = cachedField.present ? cachedField.value : 0;

  if (cachedInputTokenCount > inputTokenCount) {
    return {
      complete: false,
      reason: `Contradictory usageMetadata: cachedContentTokenCount (${cachedInputTokenCount}) exceeds promptTokenCount (${inputTokenCount}).`,
      knownLowerBoundMicroMyr: computeKnownLowerBound(),
      partialUsage,
    };
  }

  if (promptModality.details !== null && promptModality.sum > inputTokenCount) {
    return {
      complete: false,
      reason: `Contradictory usageMetadata: promptTokensDetails sum (${promptModality.sum}) exceeds promptTokenCount (${inputTokenCount}).`,
      knownLowerBoundMicroMyr: computeKnownLowerBound(),
      partialUsage,
    };
  }

  if (candidatesModality.details !== null && candidatesModality.sum > outputTokenCount) {
    return {
      complete: false,
      reason: `Contradictory usageMetadata: candidatesTokensDetails sum (${candidatesModality.sum}) exceeds candidatesTokenCount (${outputTokenCount}).`,
      knownLowerBoundMicroMyr: computeKnownLowerBound(),
      partialUsage,
    };
  }

  const warnings: string[] = [];
  let thinkingTokenCount: number;
  if (thinkingField.present) {
    thinkingTokenCount = thinkingField.value;
  } else if (totalField.present) {
    const gap = totalField.value - (inputTokenCount + outputTokenCount);
    if (gap > 0) {
      return {
        complete: false,
        reason: `Incomplete usageMetadata: totalTokenCount (${totalField.value}) exceeds promptTokenCount + candidatesTokenCount (${inputTokenCount + outputTokenCount}) while thoughtsTokenCount is absent.`,
        knownLowerBoundMicroMyr: computeKnownLowerBound(),
        partialUsage,
      };
    }
    thinkingTokenCount = 0;
  } else {
    // Neither thoughtsTokenCount nor totalTokenCount is present; cannot distinguish zero thinking from omitted thinking.
    return {
      complete: false,
      reason: "Incomplete usageMetadata: both thoughtsTokenCount and totalTokenCount are absent.",
      knownLowerBoundMicroMyr: computeKnownLowerBound(),
      partialUsage,
    };
  }

  if (totalField.present) {
    const accountedTotal = inputTokenCount + outputTokenCount + thinkingTokenCount;
    if (totalField.value !== accountedTotal) {
      return {
        complete: false,
        reason: `Contradictory usageMetadata: totalTokenCount (${totalField.value}) does not match prompt + candidates + thoughts (${accountedTotal}).`,
        knownLowerBoundMicroMyr: computeKnownLowerBound(),
        partialUsage,
      };
    }
  } else {
    warnings.push(
      "Provider usageMetadata omitted totalTokenCount; verified from explicit prompt, candidate, and thinking counts.",
    );
  }

  const uncachedInputTokens = inputTokenCount - cachedInputTokenCount;
  const { microMyr, estimatedUsd } = computeConservativeMicroMyr({
    uncachedInputTokens,
    cachedInputTokens: cachedInputTokenCount,
    outputTokens: outputTokenCount,
    thinkingTokens: thinkingTokenCount,
    pricing: params.pricing,
    usdToMyrRate: params.usdToMyrRate,
  });

  return {
    complete: true,
    usage: {
      inputTokenCount,
      cachedInputTokenCount,
      outputTokenCount,
      thinkingTokenCount,
      totalTokenCount: totalField.present ? totalField.value : null,
      promptTokensDetails: promptModality.details,
      candidatesTokensDetails: candidatesModality.details,
    },
    measuredMicroMyr: microMyr,
    estimatedUsd,
    warnings,
  };
}
