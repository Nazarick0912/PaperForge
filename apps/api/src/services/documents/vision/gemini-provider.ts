import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { GoogleGenAI, MediaResolution, ThinkingLevel } from "@google/genai";
import type {
  UsageAttemptModalityDetails,
  UsageOutcomeCategory,
  VisionUsageAttemptRecord,
} from "../../../infrastructure/database/usage-ledger.js";
import type {
  GuardVisionAtomicSettleInput,
  PendingVisionSettlementSummary,
  SettleVisionExecutionResult,
  VisionExpenditureGuard,
} from "./accounting.js";
import {
  evaluateMeasuredUsageExpenditure,
  evaluateReturnedModelVersion,
  GEMINI_4_HYDROGEN_MODEL_ID,
  projectConservativeRequestExpenditure,
  resolveProductionModelPricing,
  type ProductionModelPricingSpec,
  type RawModalityTokenDetailInput,
} from "./pricing.js";
import {
  buildProductionUserPromptV2,
  getProductionSystemInstruction,
  VISION_PROMPT_VERSION_V2,
} from "./prompt-v2.js";
import {
  classifyProviderDispatchFailure,
  emitDefaultVisionProviderDiagnostic,
  emitVisionProviderDiagnosticSafely,
  type VisionProviderDiagnosticSink,
  type VisionProviderFailureDiagnostic,
} from "./provider-diagnostics.js";
import {
  buildResponseJsonSchemaV2,
  normalizeProviderFinishReason,
  validateVisualResponseV2Strict,
  VISION_RESPONSE_SCHEMA_VERSION_V2,
  type VisionValidationDiagnostic,
} from "./response-v2.js";
import {
  verifyVisualExtractionInput,
  VISION_REQUEST_LIMITS,
  type VerifiedVisualExtractionInput,
  type VisionAccountingOutcome,
  type VisionAttemptUsageSummary,
  type VisionExtractionOutcome,
  type VisionExtractionProvenance,
  type VisualExtractionService,
} from "./types.js";

export const OFFICIAL_GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com" as const;
export const GEMINI_API_VERSION = "v1beta" as const;
export const GEMINI_PRODUCTION_MAX_OUTPUT_TOKENS = 2048 as const;
export const GEMINI_PRODUCTION_TEMPERATURE = 0 as const;

const DEFAULT_POST_ABORT_SETTLE_GRACE_MS = 2_000;
/** Conservative framing margin added to exact JSON envelope measurement for SDK field variance. */
const SDK_REQUEST_FRAMING_MARGIN_BYTES = 128;

export interface GeminiVisualExtractionServiceOptions {
  /** Must be explicitly true (mapped from PAPERFORGE_VISION_MODE=live + PAPERFORGE_GEMINI_LIVE_ENABLED=true). */
  readonly liveEnabled: boolean;
  /** Explicit server-side API key (never reads ambient GOOGLE_API_KEY / GEMINI_API_KEY fallback). */
  readonly apiKey?: string | null;
  /** Model identifier; defaults to verified `gemini-4-hydrogen`. Unpriced models are refused. */
  readonly modelId?: string;
  /** Explicit operator-configured USD-to-MYR accounting rate. */
  readonly usdToMyrRate?: number;
  /** Durable transactional SQLite-backed expenditure guard. */
  readonly expenditureGuard: VisionExpenditureGuard;
  /**
   * Controlled test-only dependency-injection override strictly restricted to loopback
   * `http://127.0.0.1:<port>` for offline local HTTP transport verification.
   */
  readonly testEndpointBaseUrl?: string;
  /** Optional override for per-request deadline (clamped <= 45,000 ms; useful in deterministic tests). */
  readonly maxRequestDeadlineMs?: number;
  /** Optional override for serialized request byte ceiling (clamped <= 15 MiB; useful in deterministic tests). */
  readonly maxSerializedRequestBytes?: number;
  /** Optional override for post-abort settle wait before latching fail-closed fault (default 2000 ms). */
  readonly postAbortSettleGraceMs?: number;
  /** Optional test hook executed after reservation commit and immediately before SDK dispatch. */
  readonly beforeDispatchForTest?: (attemptId: string) => void | Promise<void>;
  /** Optional test-only low-level generateContent override to test unsettled/hung promises deterministically. */
  readonly transportOverrideForTest?: (params: {
    readonly abortSignal: AbortSignal;
    readonly timeoutMs: number;
  }) => Promise<unknown>;
  /**
   * Optional backend-private sink for sanitized provider failure diagnostics (`OBS-P044-015`).
   * Defaults to single-line structured JSON on stderr via `emitDefaultVisionProviderDiagnostic`.
   */
  readonly onProviderDiagnostic?: VisionProviderDiagnosticSink;
}

function validateBaseUrl(testEndpointBaseUrl: string | undefined): string {
  if (testEndpointBaseUrl === undefined) {
    return OFFICIAL_GEMINI_API_BASE_URL;
  }
  let parsed: URL;
  try {
    parsed = new URL(testEndpointBaseUrl);
  } catch {
    throw new RangeError("testEndpointBaseUrl must be a valid loopback HTTP URL.");
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || parsed.port.length === 0) {
    throw new RangeError(
      'testEndpointBaseUrl is restricted strictly to loopback "http://127.0.0.1:<port>".',
    );
  }
  if (
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new RangeError(
      "testEndpointBaseUrl must not include credentials, query strings, or fragments.",
    );
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "")}`;
}

function toAccountingOutcome(record: VisionUsageAttemptRecord): VisionAccountingOutcome {
  return {
    recorded: true,
    attemptId: record.attemptId,
    accountingMonth: record.accountingMonth,
    accountingState: record.accountingState,
    pricingVersion: record.pricingVersion,
    usdToMyrRate: record.usdToMyrRate,
    reservedMicroMyr: record.reservedMicroMyr,
    measuredMicroMyr: record.measuredMicroMyr,
    effectiveMicroMyr: record.effectiveMicroMyr,
    overageMicroMyr: record.overageMicroMyr,
  };
}

interface RawSdkResponseLike {
  readonly text?: unknown;
  readonly modelVersion?: unknown;
  readonly candidates?: readonly {
    readonly finishReason?: unknown;
    readonly content?: { readonly parts?: readonly { readonly text?: unknown }[] };
  }[];
  readonly usageMetadata?: {
    readonly promptTokenCount?: unknown;
    readonly cachedContentTokenCount?: unknown;
    readonly candidatesTokenCount?: unknown;
    readonly thoughtsTokenCount?: unknown;
    readonly toolUsePromptTokenCount?: unknown;
    readonly totalTokenCount?: unknown;
    readonly initialPromptTokenCount?: unknown;
    readonly trafficType?: unknown;
    readonly promptTokensDetails?: unknown;
    readonly candidatesTokensDetails?: unknown;
    readonly cacheTokensDetails?: unknown;
    readonly toolUsePromptTokensDetails?: unknown;
  };
}

function readOptionalNumberField(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === "number" ? value : Number.NaN;
}

function hasNonEmptyCandidateText(
  candidates: RawSdkResponseLike["candidates"],
  rawText: string | null,
): boolean {
  if (rawText !== null && rawText.trim().length > 0) {
    return true;
  }
  if (!Array.isArray(candidates)) {
    return false;
  }
  for (const candidate of candidates) {
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts)) {
      continue;
    }
    for (const part of parts) {
      if (typeof part?.text === "string" && part.text.trim().length > 0) {
        return true;
      }
    }
  }
  return false;
}

type EvaluatedVisionSettlementPayload =
  | Omit<
      Extract<GuardVisionAtomicSettleInput, { readonly accountingState: "measured" }>,
      "attemptId"
    >
  | Omit<
      Extract<
        GuardVisionAtomicSettleInput,
        { readonly accountingState: "unknown-potentially-chargeable" }
      >,
      "attemptId"
    >;

interface EvaluatedVisionResponseAccounting {
  readonly returnedModelVersion: string | null;
  readonly modelVersionUnrecognized: boolean;
  readonly finishReason: ReturnType<typeof normalizeProviderFinishReason>;
  readonly rawText: string | null;
  readonly usageEval: ReturnType<typeof evaluateMeasuredUsageExpenditure>;
  readonly modalityDetails: UsageAttemptModalityDetails | null;
  readonly buildSettlement: (
    outcomeCategory: UsageOutcomeCategory,
  ) => EvaluatedVisionSettlementPayload;
}

/**
 * Shared vision response accounting evaluation used by BOTH on-time/within-grace responses AND
 * post-grace late responses (`OBS-54-03C`) so late reconciliation enforces the exact same pricing,
 * model-attribution, double-count prevention, and unrepresentable-usage halt policy as on-time responses.
 */
function evaluateVisionResponseAccounting(params: {
  readonly rawResponse: RawSdkResponseLike;
  readonly modelId: string;
  readonly pricing: ProductionModelPricingSpec;
  readonly usdToMyrRate: number;
}): EvaluatedVisionResponseAccounting {
  const { rawResponse, modelId, pricing, usdToMyrRate } = params;
  const modelVersionEval = evaluateReturnedModelVersion(rawResponse.modelVersion, modelId);
  const returnedModelVersion = modelVersionEval.normalized;
  const modelVersionUnrecognized = modelVersionEval.status === "unrecognized";

  const firstCandidate = Array.isArray(rawResponse.candidates)
    ? rawResponse.candidates[0]
    : undefined;
  const finishReason = normalizeProviderFinishReason(firstCandidate?.finishReason);
  const rawText = typeof rawResponse.text === "string" ? rawResponse.text : null;
  const rawUsage = rawResponse.usageMetadata;

  const usageEval = evaluateMeasuredUsageExpenditure({
    usage: rawUsage
      ? {
          promptTokenCount: readOptionalNumberField(rawUsage.promptTokenCount),
          cachedContentTokenCount: readOptionalNumberField(rawUsage.cachedContentTokenCount),
          candidatesTokenCount: readOptionalNumberField(rawUsage.candidatesTokenCount),
          thoughtsTokenCount: readOptionalNumberField(rawUsage.thoughtsTokenCount),
          toolUsePromptTokenCount: readOptionalNumberField(rawUsage.toolUsePromptTokenCount),
          totalTokenCount: readOptionalNumberField(rawUsage.totalTokenCount),
          initialPromptTokenCount: readOptionalNumberField(rawUsage.initialPromptTokenCount),
          trafficType: rawUsage.trafficType,
          promptTokensDetails: rawUsage.promptTokensDetails as
            readonly RawModalityTokenDetailInput[] | null | undefined,
          candidatesTokensDetails: rawUsage.candidatesTokensDetails as
            readonly RawModalityTokenDetailInput[] | null | undefined,
          cacheTokensDetails: rawUsage.cacheTokensDetails as
            readonly RawModalityTokenDetailInput[] | null | undefined,
          toolUsePromptTokensDetails: rawUsage.toolUsePromptTokensDetails as
            readonly RawModalityTokenDetailInput[] | null | undefined,
        }
      : null,
    pricing,
    usdToMyrRate,
    rawTextPresent: hasNonEmptyCandidateText(rawResponse.candidates, rawText),
  });

  const validatedPromptDetails = usageEval.complete
    ? usageEval.usage.promptTokensDetails
    : usageEval.partialUsage.promptTokensDetails;
  const validatedCandidateDetails = usageEval.complete
    ? usageEval.usage.candidatesTokensDetails
    : usageEval.partialUsage.candidatesTokensDetails;

  const modalityDetails: UsageAttemptModalityDetails | null =
    validatedPromptDetails !== null || validatedCandidateDetails !== null
      ? {
          promptTokensDetails: validatedPromptDetails,
          candidatesTokensDetails: validatedCandidateDetails,
        }
      : null;

  const buildSettlement = (
    outcomeCategory: UsageOutcomeCategory,
  ): EvaluatedVisionSettlementPayload => {
    if (usageEval.unrepresentable) {
      return {
        accountingState: "unknown-potentially-chargeable",
        returnedModelVersion: null,
        inputTokenCount: usageEval.partialUsage.inputTokenCount,
        cachedInputTokenCount: usageEval.partialUsage.cachedInputTokenCount,
        outputTokenCount: usageEval.partialUsage.outputTokenCount,
        thinkingTokenCount: usageEval.partialUsage.thinkingTokenCount,
        totalTokenCount: usageEval.partialUsage.totalTokenCount,
        modalityDetails,
        knownLowerBoundMicroMyr: usageEval.knownLowerBoundMicroMyr,
        outcomeCategory: "unrepresentable-usage",
      };
    }
    if (usageEval.complete && !modelVersionUnrecognized) {
      return {
        accountingState: "measured",
        returnedModelVersion,
        inputTokenCount: usageEval.usage.inputTokenCount,
        cachedInputTokenCount: usageEval.usage.cachedInputTokenCount,
        outputTokenCount: usageEval.usage.outputTokenCount,
        thinkingTokenCount: usageEval.usage.thinkingTokenCount,
        totalTokenCount: usageEval.usage.totalTokenCount,
        modalityDetails,
        measuredMicroMyr: usageEval.measuredMicroMyr,
        outcomeCategory,
      };
    }
    return {
      accountingState: "unknown-potentially-chargeable",
      returnedModelVersion: null,
      inputTokenCount: usageEval.complete
        ? usageEval.usage.inputTokenCount
        : usageEval.partialUsage.inputTokenCount,
      cachedInputTokenCount: usageEval.complete
        ? usageEval.usage.cachedInputTokenCount
        : usageEval.partialUsage.cachedInputTokenCount,
      outputTokenCount: usageEval.complete
        ? usageEval.usage.outputTokenCount
        : usageEval.partialUsage.outputTokenCount,
      thinkingTokenCount: usageEval.complete
        ? usageEval.usage.thinkingTokenCount
        : usageEval.partialUsage.thinkingTokenCount,
      totalTokenCount: usageEval.complete
        ? usageEval.usage.totalTokenCount
        : usageEval.partialUsage.totalTokenCount,
      modalityDetails,
      knownLowerBoundMicroMyr: usageEval.complete
        ? usageEval.measuredMicroMyr
        : usageEval.knownLowerBoundMicroMyr,
      outcomeCategory,
    };
  };

  return {
    returnedModelVersion,
    modelVersionUnrecognized,
    finishReason,
    rawText,
    usageEval,
    modalityDetails,
    buildSettlement,
  };
}

/**
 * Production backend-private Gemini visual extraction service (`PF-04.4-B2`).
 *
 * Operational guarantees:
 * - Pinned model `gemini-4-hydrogen`, `ThinkingLevel.LOW`, `MEDIA_RESOLUTION_HIGH`, `temperature: 0`,
 *   `maxOutputTokens: 2048`, `responseMimeType: "application/json"`, `retryOptions: { attempts: 1 }`.
 * - Explicitly pins `vertexai: false`, `apiVersion: "v1beta"`, explicit `apiKey`, and explicit
 *   `httpOptions.baseUrl` so ambient SDK env variables cannot silently redirect requests or credentials.
 * - Requires BOTH server-side live configuration AND explicit per-invocation authorization.
 * - Reserves conservative micro-MYR expenditure in SQLite `BEGIN IMMEDIATE` BEFORE dispatch and
 *   settles measured or unknown-potentially-chargeable expenditure idempotently afterward.
 * - Keeps the local provider execution slot occupied until the underlying SDK operation settles
 *   (or latches fail-closed unavailable if a broken transport fails to settle after abort).
 *
 * Documented limitation:
 * Local cancellation via `AbortSignal` or local deadline timeout cannot confirm that remote Gemini
 * inference stopped before billing; post-dispatch cancellations and timeouts therefore retain the
 * conservative reservation as `unknown-potentially-chargeable`.
 */
export class GeminiVisualExtractionService implements VisualExtractionService {
  public readonly providerKind = "live-gemini" as const;
  public readonly providerName = "@google/genai" as const;

  private readonly liveEnabled: boolean;
  private readonly apiKey: string | null;
  private readonly modelId: string;
  private readonly pricing: ProductionModelPricingSpec | null;
  private readonly usdToMyrRate: number | undefined;
  private readonly expenditureGuard: VisionExpenditureGuard;
  private readonly baseUrl: string;
  private readonly maxRequestDeadlineMs: number;
  private readonly maxSerializedRequestBytes: number;
  private readonly postAbortSettleGraceMs: number;
  private readonly beforeDispatchForTest?: (attemptId: string) => void | Promise<void>;
  private readonly transportOverrideForTest?: GeminiVisualExtractionServiceOptions["transportOverrideForTest"];
  private readonly onProviderDiagnostic: VisionProviderDiagnosticSink;

  private readonly systemInstruction: string;
  private readonly systemInstructionUtf8Bytes: number;
  private readonly responseJsonSchema: Record<string, unknown>;
  private readonly responseSchemaUtf8Bytes: number;

  private client: GoogleGenAI | null = null;
  private readonly pendingLateOperations = new Set<Promise<void>>();

  constructor(options: GeminiVisualExtractionServiceOptions) {
    this.liveEnabled = options.liveEnabled;
    const trimmedKey = options.apiKey?.trim() ?? "";
    this.apiKey = trimmedKey.length > 0 ? trimmedKey : null;
    this.modelId = (options.modelId ?? GEMINI_4_HYDROGEN_MODEL_ID).trim();
    this.pricing = resolveProductionModelPricing(this.modelId);
    this.usdToMyrRate = options.usdToMyrRate;
    this.expenditureGuard = options.expenditureGuard;
    this.baseUrl = validateBaseUrl(options.testEndpointBaseUrl);

    const requestedDeadline =
      options.maxRequestDeadlineMs ?? VISION_REQUEST_LIMITS.perRequestDeadlineMs;
    if (
      !Number.isSafeInteger(requestedDeadline) ||
      requestedDeadline < 1 ||
      requestedDeadline > VISION_REQUEST_LIMITS.perRequestDeadlineMs
    ) {
      throw new RangeError(
        `maxRequestDeadlineMs must be an integer between 1 and ${VISION_REQUEST_LIMITS.perRequestDeadlineMs}.`,
      );
    }
    this.maxRequestDeadlineMs = requestedDeadline;
    const requestedMaxSerializedBytes =
      options.maxSerializedRequestBytes ?? VISION_REQUEST_LIMITS.maxSerializedRequestBytes;
    if (
      !Number.isSafeInteger(requestedMaxSerializedBytes) ||
      requestedMaxSerializedBytes < 1 ||
      requestedMaxSerializedBytes > VISION_REQUEST_LIMITS.maxSerializedRequestBytes
    ) {
      throw new RangeError(
        `maxSerializedRequestBytes must be an integer between 1 and ${VISION_REQUEST_LIMITS.maxSerializedRequestBytes}.`,
      );
    }
    this.maxSerializedRequestBytes = requestedMaxSerializedBytes;
    this.postAbortSettleGraceMs =
      options.postAbortSettleGraceMs ?? DEFAULT_POST_ABORT_SETTLE_GRACE_MS;
    this.beforeDispatchForTest = options.beforeDispatchForTest;
    this.transportOverrideForTest = options.transportOverrideForTest;
    this.onProviderDiagnostic = options.onProviderDiagnostic ?? emitDefaultVisionProviderDiagnostic;

    this.systemInstruction = getProductionSystemInstruction(VISION_PROMPT_VERSION_V2);
    this.systemInstructionUtf8Bytes = Buffer.byteLength(this.systemInstruction, "utf8");
    this.responseJsonSchema = buildResponseJsonSchemaV2();
    this.responseSchemaUtf8Bytes = Buffer.byteLength(
      JSON.stringify(this.responseJsonSchema),
      "utf8",
    );
  }

  public isOperationInFlight(): boolean {
    return this.expenditureGuard.hasActiveTransport();
  }

  public isServiceFaulted(): boolean {
    return this.expenditureGuard.isFaulted();
  }

  public retryPendingSettlement(attemptId: string): SettleVisionExecutionResult {
    return this.expenditureGuard.retryPendingSettlement(attemptId);
  }

  public getPendingSettlementSummary(attemptId: string): PendingVisionSettlementSummary | null {
    return this.expenditureGuard.getPendingSettlementSummary(attemptId);
  }

  public async flushPendingOperationsForTest(): Promise<void> {
    while (this.pendingLateOperations.size > 0) {
      await Promise.allSettled([...this.pendingLateOperations]);
    }
  }

  private trackPendingLateOperation(promise: Promise<void>): void {
    const tracked = promise.finally(() => {
      this.pendingLateOperations.delete(tracked);
    });
    this.pendingLateOperations.add(tracked);
  }

  private getOrCreateClient(): GoogleGenAI {
    if (this.client !== null) {
      return this.client;
    }
    if (!this.apiKey) {
      throw new Error("GEMINI_API_KEY is required to construct GoogleGenAI client.");
    }
    // Explicitly pin vertexai, apiKey, apiVersion, and baseUrl to block ambient SDK env fallbacks.
    this.client = new GoogleGenAI({
      vertexai: false,
      apiKey: this.apiKey,
      apiVersion: GEMINI_API_VERSION,
      httpOptions: {
        baseUrl: this.baseUrl,
      },
    });
    return this.client;
  }

  public async extractVisual(
    input: VerifiedVisualExtractionInput,
  ): Promise<VisionExtractionOutcome> {
    const receivedAtMs = performance.now();
    const effectiveDeadlineMs =
      input.remainingIngestionDeadlineMs !== undefined
        ? Math.min(this.maxRequestDeadlineMs, Math.floor(input.remainingIngestionDeadlineMs))
        : this.maxRequestDeadlineMs;
    const deadlineAtMs = receivedAtMs + effectiveDeadlineMs;
    const notReservedAccounting: VisionAccountingOutcome = {
      recorded: false,
      state: "not-reserved",
    };

    // 1. Fail-closed checks against shared accounting fault state and shared active local dispatch/transport.
    if (this.expenditureGuard.isFaulted()) {
      return {
        status: "accounting-or-operational-failure",
        dispatched: false,
        reason: "ACCOUNTING_FAULTED",
        message:
          this.expenditureGuard.getFaultReason() ??
          "Vision extraction service is halted due to an unresolved accounting fault.",
        accounting: notReservedAccounting,
      };
    }

    if (this.expenditureGuard.hasActiveLocalDispatch()) {
      return {
        status: "expenditure-limit-refused",
        reason: "CONCURRENT_LOCAL_REQUEST_ACTIVE",
        message: this.expenditureGuard.hasActiveTransport()
          ? "An earlier visual extraction provider transport is still active; concurrent local dispatch is refused."
          : "Another local visual extraction operation is currently active.",
        accounting: notReservedAccounting,
      };
    }

    // 2. Explicit server configuration AND per-invocation authorization gates (before reservation!).
    if (!this.liveEnabled) {
      return {
        status: "provider-unavailable-or-auth",
        code: "LIVE_NOT_AUTHORIZED",
        message: "Live Gemini visual extraction is disabled in server configuration.",
        accounting: notReservedAccounting,
      };
    }

    if (
      input.liveInferenceAuthorization?.authorized !== true ||
      input.liveInferenceAuthorization.purpose.trim().length === 0
    ) {
      return {
        status: "provider-unavailable-or-auth",
        code: "LIVE_NOT_AUTHORIZED",
        message:
          "Live Gemini visual extraction requires explicit invocation-level authorization (API key presence alone never authorizes inference).",
        accounting: notReservedAccounting,
      };
    }

    if (!this.apiKey) {
      return {
        status: "provider-unavailable-or-auth",
        code: "CREDENTIALS_MISSING_OR_INVALID",
        message: "Server-side GEMINI_API_KEY is missing.",
        accounting: notReservedAccounting,
      };
    }

    if (!this.pricing) {
      return {
        status: "provider-unavailable-or-auth",
        code: "MODEL_NOT_SUPPORTED",
        message: `Requested model "${this.modelId}" is not in the verified priced model registry; refusing silent substitution.`,
        accounting: notReservedAccounting,
      };
    }

    if (
      this.usdToMyrRate === undefined ||
      !Number.isFinite(this.usdToMyrRate) ||
      this.usdToMyrRate < 0.01 ||
      this.usdToMyrRate > 1000
    ) {
      return {
        status: "provider-unavailable-or-auth",
        code: "PROVIDER_UNAVAILABLE",
        message:
          "Valid operator-configured USD-to-MYR accounting rate is required for live Gemini extraction.",
        accounting: notReservedAccounting,
      };
    }

    // 3. Verify cancellation and remaining ingestion deadline BEFORE verifying/reserving.
    if (input.signal?.aborted) {
      return {
        status: "cancelled",
        stage: "before-dispatch",
        message: "Visual extraction was cancelled before expenditure reservation.",
        accounting: notReservedAccounting,
      };
    }

    if (!Number.isFinite(effectiveDeadlineMs) || effectiveDeadlineMs <= 0) {
      return {
        status: "timeout",
        deadlineMs: 0,
        message: "Remaining ingestion deadline expired before visual extraction dispatch.",
        accounting: notReservedAccounting,
      };
    }

    // 4. Strictly validate verified visual input bytes, dimensions, SHA-256, and provenance BEFORE reservation.
    const inputCheck = verifyVisualExtractionInput(input);
    if (!inputCheck.ok) {
      return {
        status: "input-validation-failed",
        message: "Verified visual extraction input failed pre-dispatch validation.",
        diagnostics: inputCheck.diagnostics,
        accounting: { recorded: false, state: "not-reserved" },
      };
    }

    // 5. Build prompt and enforce complete serialized request bounds (including Base64 expansion).
    const visualKind =
      input.visualKind ?? (input.approach === "full-page" ? "full-page" : "mixed-visual");
    const userPrompt = buildProductionUserPromptV2({
      regionId: input.regionId,
      visualKind,
      provenance: inputCheck.verifiedProvenance,
      approach: input.approach,
      ...(input.nearbyCaption !== undefined ? { nearbyCaption: input.nearbyCaption } : {}),
      ...(input.relevantNativeContext !== undefined
        ? { relevantNativeContext: input.relevantNativeContext }
        : {}),
    });
    const userPromptUtf8Bytes = Buffer.byteLength(userPrompt, "utf8");
    if (userPromptUtf8Bytes > VISION_REQUEST_LIMITS.maxUserPromptUtf8Bytes) {
      return {
        status: "input-validation-failed",
        message: `Assembled user prompt (${userPromptUtf8Bytes} bytes) exceeds the ${VISION_REQUEST_LIMITS.maxUserPromptUtf8Bytes}-byte limit.`,
        diagnostics: ["Assembled user prompt exceeded configured byte limit."],
        accounting: { recorded: false, state: "not-reserved" },
      };
    }

    const imageBase64 = Buffer.from(
      input.pngBytes.buffer,
      input.pngBytes.byteOffset,
      input.pngBytes.byteLength,
    ).toString("base64");
    // Measure exact JSON-escaped outgoing request envelope WITHOUT duplicating the Base64 image buffer.
    // Base64 uses only [A-Za-z0-9+/=], none of which expand under JSON string escaping.
    const wireEnvelopeWithoutImageData = {
      contents: [
        {
          role: "user",
          parts: [
            { text: userPrompt },
            {
              inlineData: {
                mimeType: "image/png",
                data: "",
              },
            },
          ],
        },
      ],
      systemInstruction: {
        parts: [{ text: this.systemInstruction }],
      },
      generationConfig: {
        temperature: GEMINI_PRODUCTION_TEMPERATURE,
        maxOutputTokens: GEMINI_PRODUCTION_MAX_OUTPUT_TOKENS,
        responseMimeType: "application/json",
        responseJsonSchema: this.responseJsonSchema,
        mediaResolution: MediaResolution.MEDIA_RESOLUTION_HIGH,
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.LOW,
        },
      },
    };
    const measuredSerializedRequestBytes =
      Buffer.byteLength(JSON.stringify(wireEnvelopeWithoutImageData), "utf8") +
      Buffer.byteLength(imageBase64, "utf8") +
      SDK_REQUEST_FRAMING_MARGIN_BYTES;
    if (measuredSerializedRequestBytes > this.maxSerializedRequestBytes) {
      return {
        status: "input-validation-failed",
        message: `Serialized multimodal request (~${measuredSerializedRequestBytes} bytes including JSON escaping and Base64 image expansion) exceeds the ${this.maxSerializedRequestBytes}-byte limit.`,
        diagnostics: ["Serialized multimodal request exceeded configured byte limit."],
        accounting: { recorded: false, state: "not-reserved" },
      };
    }

    // 6. Compute conservative pre-dispatch reservation and commit durably in SQLite BEGIN IMMEDIATE.
    const projection = projectConservativeRequestExpenditure({
      systemInstructionUtf8Bytes: this.systemInstructionUtf8Bytes,
      userPromptUtf8Bytes,
      responseSchemaUtf8Bytes: this.responseSchemaUtf8Bytes,
      imageWidthPx: input.widthPx,
      imageHeightPx: input.heightPx,
      mediaResolution: MediaResolution.MEDIA_RESOLUTION_HIGH,
      maxOutputTokens: GEMINI_PRODUCTION_MAX_OUTPUT_TOKENS,
      thinkingLevel: ThinkingLevel.LOW,
      pricing: this.pricing,
      usdToMyrRate: this.usdToMyrRate,
    });

    const attemptId = input.attemptId ?? randomUUID();
    const reservation = this.expenditureGuard.reserveBeforeDispatch({
      attemptId,
      jobId: input.jobId,
      prospectiveSourceId: input.prospectiveSourceId,
      regionId: input.regionId,
      visualAssetId: input.visualAssetId,
      requestedModel: this.modelId,
      promptVersion: VISION_PROMPT_VERSION_V2,
      responseSchemaVersion: VISION_RESPONSE_SCHEMA_VERSION_V2,
      pricingVersion: projection.pricingVersion,
      usdToMyrRate: this.usdToMyrRate,
      reservedMicroMyr: projection.reservedMicroMyr,
    });

    if (!reservation.ok) {
      if (
        reservation.reason === "ACCOUNTING_FAULTED" ||
        reservation.reason === "ACCOUNTING_STORAGE_ERROR" ||
        reservation.reason === "ACCOUNTING_UNCERTAIN"
      ) {
        return {
          status: "accounting-or-operational-failure",
          dispatched: false,
          reason: reservation.reason,
          message: reservation.message,
          accounting: notReservedAccounting,
        };
      }
      return {
        status: "expenditure-limit-refused",
        reason: reservation.reason,
        message: reservation.message,
        accounting: notReservedAccounting,
      };
    }

    const baseProvenance: VisionExtractionProvenance = {
      providerKind: "live-gemini",
      providerName: this.providerName,
      isMockDerived: false,
      requestedModel: this.modelId,
      returnedModelVersion: null,
      promptVersion: VISION_PROMPT_VERSION_V2,
      responseSchemaVersion: VISION_RESPONSE_SCHEMA_VERSION_V2,
      approach: input.approach,
      jobId: input.jobId,
      prospectiveSourceId: input.prospectiveSourceId,
      unresolvedVisualId: input.unresolvedVisualId,
      regionId: input.regionId,
      visualAssetId: input.visualAssetId,
      sourceProvenance: inputCheck.verifiedProvenance,
      imageSha256: inputCheck.normalizedSha256,
      imageWidthPx: input.widthPx,
      imageHeightPx: input.heightPx,
      imageByteLength: input.byteLength,
    };

    const settleNotDispatched = (
      outcomeCategory: UsageOutcomeCategory,
    ):
      | { readonly ok: true; readonly accounting: VisionAccountingOutcome }
      | { readonly ok: false; readonly failure: VisionExtractionOutcome } => {
      const settled = this.expenditureGuard.settleAttempt({
        attemptId,
        accountingState: "confirmed-not-dispatched",
        outcomeCategory,
      });
      if (!settled.ok) {
        return {
          ok: false,
          failure: {
            status: "accounting-or-operational-failure",
            dispatched: false,
            reason: "SETTLEMENT_PERSISTENCE_FAILED",
            message: settled.message,
            provenance: baseProvenance,
            accounting: {
              recorded: false,
              state: "persistence-failed",
              attemptId,
              message: settled.message,
            },
          },
        };
      }
      return { ok: true, accounting: toAccountingOutcome(settled.record) };
    };

    // 7. An unused reservation can only be released before the dispatch claim.
    if (this.beforeDispatchForTest) {
      await this.beforeDispatchForTest(attemptId);
    }
    if (input.signal?.aborted) {
      const release = settleNotDispatched("cancelled-before-dispatch");
      if (!release.ok) {
        return release.failure;
      }
      return {
        status: "cancelled",
        stage: "before-dispatch",
        message: "Visual extraction was cancelled after reservation and confirmed before dispatch.",
        provenance: baseProvenance,
        accounting: release.accounting,
      };
    }
    if (performance.now() >= deadlineAtMs) {
      const release = settleNotDispatched("timeout");
      if (!release.ok) {
        return release.failure;
      }
      return {
        status: "timeout",
        deadlineMs: 0,
        message: "Remaining ingestion deadline expired before visual extraction dispatch.",
        provenance: baseProvenance,
        accounting: release.accounting,
      };
    }

    // 8. Atomically revalidate durable faults and effective expenditure limits, claim exclusive
    //    dispatch ownership, and acquire the shared transport slot BEFORE calling the SDK.
    const dispatchClaim = this.expenditureGuard.claimDispatch(attemptId, { trackTransport: true });
    if (!dispatchClaim.ok) {
      if (
        dispatchClaim.reason === "MONTHLY_BUDGET_EXCEEDED" ||
        dispatchClaim.reason === "DOCUMENT_BUDGET_EXCEEDED" ||
        dispatchClaim.reason === "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED" ||
        dispatchClaim.reason === "CONCURRENT_OPERATION_ACTIVE" ||
        dispatchClaim.reason === "ACCOUNTING_MONTH_ROLLOVER" ||
        dispatchClaim.reason === "JOB_OPERATION_MISMATCH" ||
        dispatchClaim.reason === "JOB_SOURCE_MISMATCH"
      ) {
        return {
          status: "expenditure-limit-refused",
          reason: dispatchClaim.reason,
          message: dispatchClaim.message,
          accounting:
            dispatchClaim.record !== null
              ? toAccountingOutcome(dispatchClaim.record)
              : {
                  recorded: false,
                  state: "persistence-failed",
                  attemptId,
                  message: dispatchClaim.message,
                },
        };
      }

      const failureReason =
        dispatchClaim.reason === "ACCOUNTING_FAULTED"
          ? "ACCOUNTING_FAULTED"
          : dispatchClaim.reason === "SETTLEMENT_PERSISTENCE_FAILED"
            ? "SETTLEMENT_PERSISTENCE_FAILED"
            : "ACCOUNTING_UNCERTAIN";
      return {
        status: "accounting-or-operational-failure",
        dispatched: false,
        reason: failureReason,
        message: dispatchClaim.message,
        provenance: baseProvenance,
        accounting:
          dispatchClaim.record !== null
            ? toAccountingOutcome(dispatchClaim.record)
            : {
                recorded: false,
                state: "persistence-failed",
                attemptId,
                message: dispatchClaim.message,
              },
      };
    }

    // 9. Execute single generateContent call while holding shared transport ownership until actual settlement.
    const startedAtMs = performance.now();
    const combinedController = new AbortController();
    let timedOutLocally = false;
    let cancelledByCaller = false;

    const onCallerAbort = (): void => {
      cancelledByCaller = true;
      combinedController.abort(new Error("Caller cancelled visual extraction request."));
    };
    if (input.signal) {
      if (input.signal.aborted) {
        onCallerAbort();
      } else {
        input.signal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }

    const remainingMs = Math.max(0, Math.floor(deadlineAtMs - performance.now()));
    const deadlineTimer = setTimeout(() => {
      timedOutLocally = true;
      combinedController.abort(
        new Error(`Visual extraction request exceeded ${effectiveDeadlineMs}ms deadline.`),
      );
    }, remainingMs);
    deadlineTimer.unref();

    let underlyingSettled = false;
    let rawResponse: RawSdkResponseLike | null = null;
    let dispatchError: unknown = null;
    let hungAfterAbort = false;

    const underlyingOutcomePromise: Promise<
      | { readonly kind: "resolved"; readonly value: unknown }
      | { readonly kind: "rejected"; readonly error: unknown }
    > = (async () => {
      if (remainingMs === 0) {
        timedOutLocally = true;
        return null;
      }
      if (this.transportOverrideForTest) {
        return await this.transportOverrideForTest({
          abortSignal: combinedController.signal,
          timeoutMs: remainingMs,
        });
      }
      const ai = this.getOrCreateClient();
      const sdkTimeoutMs = Math.floor(deadlineAtMs - performance.now());
      if (sdkTimeoutMs <= 0) {
        timedOutLocally = true;
        return null;
      }
      return await ai.models.generateContent({
        model: this.modelId,
        contents: [
          {
            role: "user",
            parts: [
              { text: userPrompt },
              {
                inlineData: {
                  mimeType: "image/png",
                  data: imageBase64,
                },
              },
            ],
          },
        ],
        config: {
          systemInstruction: this.systemInstruction,
          temperature: GEMINI_PRODUCTION_TEMPERATURE,
          maxOutputTokens: GEMINI_PRODUCTION_MAX_OUTPUT_TOKENS,
          responseMimeType: "application/json",
          responseJsonSchema: this.responseJsonSchema,
          mediaResolution: MediaResolution.MEDIA_RESOLUTION_HIGH,
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.LOW,
          },
          abortSignal: combinedController.signal,
          httpOptions: {
            timeout: sdkTimeoutMs,
            retryOptions: { attempts: 1 },
          },
        },
      });
    })().then(
      (value) => {
        underlyingSettled = true;
        return { kind: "resolved" as const, value };
      },
      (error: unknown) => {
        underlyingSettled = true;
        return { kind: "rejected" as const, error };
      },
    );

    // Wait for underlying SDK promise to settle; if abort fires and the transport ignores AbortSignal
    // past postAbortSettleGraceMs, settle conservatively while KEEPING durable + local transport
    // ownership held until underlyingOutcomePromise completes AND late accounting commits atomically!
    const postAbortGuardPromise = new Promise<"HUNG_AFTER_ABORT">((resolve) => {
      const startGrace = (): void => {
        const graceTimer = setTimeout(() => {
          if (!underlyingSettled) {
            resolve("HUNG_AFTER_ABORT");
          }
        }, this.postAbortSettleGraceMs);
        graceTimer.unref();
      };
      if (combinedController.signal.aborted) {
        startGrace();
      } else {
        combinedController.signal.addEventListener("abort", startGrace, { once: true });
      }
    });

    try {
      const outcome = await Promise.race([
        underlyingOutcomePromise,
        postAbortGuardPromise.then(() => ({ kind: "hung" as const })),
      ]);

      if (outcome.kind === "resolved") {
        rawResponse = outcome.value as RawSdkResponseLike;
      } else if (outcome.kind === "rejected") {
        dispatchError = outcome.error;
      } else {
        hungAfterAbort = true;
      }
    } finally {
      clearTimeout(deadlineTimer);
      if (input.signal) {
        input.signal.removeEventListener("abort", onCallerAbort);
      }
    }

    const completedAtMs = performance.now();
    const elapsedMs = Number((completedAtMs - receivedAtMs).toFixed(2));
    const durationMs = Number((completedAtMs - startedAtMs).toFixed(2));
    // Authoritative boundary evaluation (does not rely solely on setTimeout callback ordering):
    // Deterministic precedence: caller cancellation > local deadline > late provider completion.
    const callerCancelled = cancelledByCaller || Boolean(input.signal?.aborted);
    const deadlineExceeded = timedOutLocally || completedAtMs >= deadlineAtMs;

    // 10. Handle hung transport, rejected transport, or missing response -> retain conservative reservation!
    // Never propagate raw provider error messages, headers, or response fragments into returned messages.
    if (hungAfterAbort || dispatchError !== null || rawResponse === null) {
      let classified: ReturnType<typeof classifyProviderDispatchFailure> | null;
      try {
        classified = classifyProviderDispatchFailure({
          error: dispatchError,
          hungAfterAbort,
          callerCancelled,
          deadlineExceeded,
          attemptId,
          jobId: input.jobId,
          prospectiveSourceId: input.prospectiveSourceId,
          regionId: input.regionId,
          visualAssetId: input.visualAssetId,
          providerName: this.providerName,
          requestedModel: this.modelId,
          dispatchDurationMs: durationMs,
        });
      } catch {
        classified = null;
      }

      const outcomeCategory: UsageOutcomeCategory =
        classified?.outcomeCategory ??
        (hungAfterAbort
          ? "unsettled-after-abort"
          : callerCancelled
            ? "cancelled-after-dispatch"
            : deadlineExceeded
              ? "timeout"
              : "provider-error");

      const settled = hungAfterAbort
        ? this.expenditureGuard.settleAttempt({
            attemptId,
            accountingState: "unknown-potentially-chargeable",
            returnedModelVersion: null,
            inputTokenCount: null,
            cachedInputTokenCount: null,
            outputTokenCount: null,
            thinkingTokenCount: null,
            totalTokenCount: null,
            modalityDetails: null,
            knownLowerBoundMicroMyr: 0,
            outcomeCategory,
          })
        : this.expenditureGuard.settleAttemptAndCompleteTransport({
            attemptId,
            accountingState: "unknown-potentially-chargeable",
            returnedModelVersion: null,
            inputTokenCount: null,
            cachedInputTokenCount: null,
            outputTokenCount: null,
            thinkingTokenCount: null,
            totalTokenCount: null,
            modalityDetails: null,
            knownLowerBoundMicroMyr: 0,
            outcomeCategory,
          });

      if (hungAfterAbort) {
        // Keep durable `transport_state = 'active'` and local `activeTransport` HELD until the
        // underlying SDK request genuinely settles AND late usage accounting commits atomically
        // with transport completion (`OBS-54-03C`). Never apply late visual content to ingestion.
        const initialUnsettledCommitted = settled.ok;
        const pricingSpec = this.pricing;
        const fxRate = this.usdToMyrRate;
        const lateOutcomeCategory: UsageOutcomeCategory = callerCancelled
          ? "cancelled-after-dispatch"
          : "timeout";

        const lateCompletionPromise = underlyingOutcomePromise.then((lateOutcome) => {
          const commitLateSettlement = (
            payload: GuardVisionAtomicSettleInput,
          ): SettleVisionExecutionResult =>
            initialUnsettledCommitted
              ? this.expenditureGuard.reconcileLateUnsettledAttemptAndCompleteTransport(payload)
              : this.expenditureGuard.settleAttemptAndCompleteTransport(payload);

          if (
            lateOutcome.kind === "resolved" &&
            typeof lateOutcome.value === "object" &&
            lateOutcome.value !== null
          ) {
            try {
              const lateEval = evaluateVisionResponseAccounting({
                rawResponse: lateOutcome.value as RawSdkResponseLike,
                modelId: this.modelId,
                pricing: pricingSpec,
                usdToMyrRate: fxRate,
              });
              commitLateSettlement({
                attemptId,
                ...lateEval.buildSettlement(lateOutcomeCategory),
              });
            } catch {
              this.expenditureGuard.latchAccountingFault(
                "Unexpected error while reconciling late vision provider response; durable transport exclusion retained and vision accounting halted fail-closed.",
              );
            }
            return;
          }

          // Underlying hung request finished without a usable response object (late network error
          // or abort rejection): atomically settle conservatively and complete transport ownership.
          commitLateSettlement({
            attemptId,
            accountingState: "unknown-potentially-chargeable",
            returnedModelVersion: null,
            inputTokenCount: null,
            cachedInputTokenCount: null,
            outputTokenCount: null,
            thinkingTokenCount: null,
            totalTokenCount: null,
            modalityDetails: null,
            knownLowerBoundMicroMyr: 0,
            outcomeCategory: lateOutcomeCategory,
          });
        });
        this.trackPendingLateOperation(lateCompletionPromise);
      }

      const providerDiagnostic: VisionProviderFailureDiagnostic | undefined =
        classified?.diagnostic;
      if (providerDiagnostic !== undefined) {
        emitVisionProviderDiagnosticSafely(providerDiagnostic, this.onProviderDiagnostic);
      }

      if (!settled.ok) {
        return {
          status: "accounting-or-operational-failure",
          dispatched: true,
          reason: "SETTLEMENT_PERSISTENCE_FAILED",
          message: settled.message,
          ...(providerDiagnostic !== undefined ? { providerDiagnostic } : {}),
          provenance: baseProvenance,
          accounting: {
            recorded: false,
            state: "persistence-failed",
            attemptId,
            message: settled.message,
          },
        };
      }

      const accounting = toAccountingOutcome(settled.record);

      if (hungAfterAbort) {
        return {
          status: "accounting-or-operational-failure",
          dispatched: true,
          reason: "OPERATIONAL_FAILURE",
          message:
            "Underlying Gemini provider transport did not settle within the post-abort grace period; conservative expenditure reservation was retained and shared transport ownership remains held until the underlying operation completes.",
          ...(providerDiagnostic !== undefined ? { providerDiagnostic } : {}),
          provenance: baseProvenance,
          accounting,
        };
      }

      if (callerCancelled) {
        return {
          status: "cancelled",
          stage: "after-possible-dispatch",
          message:
            "Visual extraction was cancelled after dispatch initiated; remote inference cessation cannot be confirmed locally, so conservative expenditure reservation was retained.",
          ...(providerDiagnostic !== undefined ? { providerDiagnostic } : {}),
          provenance: baseProvenance,
          accounting,
        };
      }

      if (deadlineExceeded || classified?.failureCategory === "timeout") {
        return {
          status: "timeout",
          deadlineMs: effectiveDeadlineMs,
          message: `Visual extraction timed out after ${effectiveDeadlineMs}ms (${elapsedMs}ms elapsed); conservative expenditure reservation retained.`,
          ...(providerDiagnostic !== undefined ? { providerDiagnostic } : {}),
          provenance: baseProvenance,
          accounting,
        };
      }

      const httpStatus = classified?.httpStatus ?? undefined;
      const httpSuffix = httpStatus !== undefined ? ` (HTTP ${httpStatus})` : "";

      if (classified?.failureCategory === "quota-or-billing") {
        return {
          status: "quota-or-billing-failure",
          message: `Gemini provider rejected visual extraction due to quota, rate-limit, or billing constraints${httpSuffix}.`,
          ...(httpStatus !== undefined ? { httpStatus } : {}),
          ...(providerDiagnostic !== undefined ? { providerDiagnostic } : {}),
          provenance: baseProvenance,
          accounting,
        };
      }

      if (classified?.failureCategory === "auth-or-permission") {
        return {
          status: "provider-unavailable-or-auth",
          code: "CREDENTIALS_MISSING_OR_INVALID",
          message: `Gemini provider rejected credentials or authorization for visual extraction${httpSuffix}.`,
          ...(httpStatus !== undefined ? { httpStatus } : {}),
          ...(providerDiagnostic !== undefined ? { providerDiagnostic } : {}),
          provenance: baseProvenance,
          accounting,
        };
      }

      if (classified?.failureCategory === "model-or-route-not-found") {
        const isModelUnsupported = classified.failureSubtype === "model-not-found-or-unsupported";
        return {
          status: "provider-unavailable-or-auth",
          code: isModelUnsupported ? "MODEL_NOT_SUPPORTED" : "PROVIDER_ERROR",
          message: classified.safeSummary,
          ...(httpStatus !== undefined ? { httpStatus } : {}),
          ...(providerDiagnostic !== undefined ? { providerDiagnostic } : {}),
          provenance: baseProvenance,
          accounting,
        };
      }

      if (classified?.failureCategory === "request-rejected") {
        return {
          status: "provider-unavailable-or-auth",
          code: "PROVIDER_ERROR",
          message: classified.safeSummary,
          ...(httpStatus !== undefined ? { httpStatus } : {}),
          ...(providerDiagnostic !== undefined ? { providerDiagnostic } : {}),
          provenance: baseProvenance,
          accounting,
        };
      }

      return {
        status: "provider-unavailable-or-auth",
        code: "PROVIDER_UNAVAILABLE",
        message:
          classified?.safeSummary ??
          `Gemini provider request failed without retrying${httpSuffix}.`,
        ...(httpStatus !== undefined ? { httpStatus } : {}),
        ...(providerDiagnostic !== undefined ? { providerDiagnostic } : {}),
        provenance: baseProvenance,
        accounting,
      };
    }

    // 11. Validate provider metadata conservatively and evaluate usage + response independently.
    // Wrapped defensively so unrepresentable or malformed responses NEVER escape unhandled or leave
    // an active reservation behind.
    try {
      const evaluated = evaluateVisionResponseAccounting({
        rawResponse,
        modelId: this.modelId,
        pricing: this.pricing,
        usdToMyrRate: this.usdToMyrRate,
      });
      const {
        returnedModelVersion,
        modelVersionUnrecognized,
        finishReason,
        rawText,
        usageEval,
        modalityDetails,
      } = evaluated;

      const finalProvenance: VisionExtractionProvenance = {
        ...baseProvenance,
        returnedModelVersion,
      };

      // 11a. Unrepresentable usage metadata (OBS-P044-009): persist exceptional outcome durably
      // in SQLite atomically with transport completion so the accounting halt survives guard/provider
      // replacement, connection reload, UTC month rollover, and full process restart until reconciled.
      if (usageEval.unrepresentable) {
        const faultMessage =
          "Provider reported unrepresentable usage metadata exceeding safe accounting bounds; conservative reservation retained and vision accounting halted fail-closed pending operator reconciliation.";
        const settledUnrep = this.expenditureGuard.settleAttemptAndCompleteTransport({
          attemptId,
          ...evaluated.buildSettlement("unrepresentable-usage"),
        });

        if (!settledUnrep.ok) {
          this.expenditureGuard.latchAccountingFault(faultMessage);
          return {
            status: "accounting-or-operational-failure",
            dispatched: true,
            reason: "SETTLEMENT_PERSISTENCE_FAILED",
            message: settledUnrep.message,
            provenance: finalProvenance,
            accounting: {
              recorded: false,
              state: "persistence-failed",
              attemptId,
              message: settledUnrep.message,
            },
          };
        }

        return {
          status: "accounting-or-operational-failure",
          dispatched: true,
          reason: "UNREPRESENTABLE_USAGE_METADATA",
          message: faultMessage,
          provenance: finalProvenance,
          accounting: toAccountingOutcome(settledUnrep.record),
        };
      }

      // 11b. Cancellation / deadline precedence over late provider completion (OBS-P044-008):
      // Atomically settle late trustworthy measured usage (or conservative reserve) + complete
      // transport ownership independently, without ever restoring extraction success.
      if (callerCancelled || deadlineExceeded) {
        const lateOutcomeCategory: UsageOutcomeCategory = callerCancelled
          ? "cancelled-after-dispatch"
          : "timeout";
        const settledLate = this.expenditureGuard.settleAttemptAndCompleteTransport({
          attemptId,
          ...evaluated.buildSettlement(lateOutcomeCategory),
        });

        if (!settledLate.ok) {
          return {
            status: "accounting-or-operational-failure",
            dispatched: true,
            reason: "SETTLEMENT_PERSISTENCE_FAILED",
            message: settledLate.message,
            provenance: finalProvenance,
            accounting: {
              recorded: false,
              state: "persistence-failed",
              attemptId,
              message: settledLate.message,
            },
          };
        }

        const lateAccounting = toAccountingOutcome(settledLate.record);
        let lateDiagnostic: VisionProviderFailureDiagnostic | undefined;
        try {
          lateDiagnostic = classifyProviderDispatchFailure({
            error: null,
            hungAfterAbort: false,
            callerCancelled,
            deadlineExceeded,
            attemptId,
            jobId: input.jobId,
            prospectiveSourceId: input.prospectiveSourceId,
            regionId: input.regionId,
            visualAssetId: input.visualAssetId,
            providerName: this.providerName,
            requestedModel: this.modelId,
            dispatchDurationMs: durationMs,
          }).diagnostic;
          emitVisionProviderDiagnosticSafely(lateDiagnostic, this.onProviderDiagnostic);
        } catch {
          lateDiagnostic = undefined;
        }
        if (callerCancelled) {
          return {
            status: "cancelled",
            stage: "after-possible-dispatch",
            message:
              "Visual extraction was cancelled after dispatch; late provider completion was discarded while usage accounting was settled independently.",
            ...(lateDiagnostic !== undefined ? { providerDiagnostic: lateDiagnostic } : {}),
            provenance: finalProvenance,
            accounting: lateAccounting,
          };
        }

        return {
          status: "timeout",
          deadlineMs: effectiveDeadlineMs,
          message: `Visual extraction exceeded the ${effectiveDeadlineMs}ms deadline (${elapsedMs}ms elapsed); late provider completion was discarded while usage accounting was settled independently.`,
          ...(lateDiagnostic !== undefined ? { providerDiagnostic: lateDiagnostic } : {}),
          provenance: finalProvenance,
          accounting: lateAccounting,
        };
      }

      // 12. Normal in-budget completion: validate strict v2 payload and atomically settle accounting
      //     + transport completion independently.
      const validation = validateVisualResponseV2Strict({
        rawText,
        expectedRegionId: input.regionId,
        finishReason,
      });

      const outcomeCategory: UsageOutcomeCategory = modelVersionUnrecognized
        ? "unrecognized-model-version"
        : validation.ok
          ? "validated-observation"
          : "invalid-provider-output";

      const settled = this.expenditureGuard.settleAttemptAndCompleteTransport({
        attemptId,
        ...evaluated.buildSettlement(outcomeCategory),
      });

      if (!settled.ok) {
        return {
          status: "accounting-or-operational-failure",
          dispatched: true,
          reason: "SETTLEMENT_PERSISTENCE_FAILED",
          message: settled.message,
          provenance: finalProvenance,
          accounting: {
            recorded: false,
            state: "persistence-failed",
            attemptId,
            message: settled.message,
          },
        };
      }

      const accounting = toAccountingOutcome(settled.record);
      const usageSummary: VisionAttemptUsageSummary = {
        durationMs,
        finishReason,
        inputTokenCount: usageEval.complete
          ? usageEval.usage.inputTokenCount
          : usageEval.partialUsage.inputTokenCount,
        cachedInputTokenCount: usageEval.complete
          ? usageEval.usage.cachedInputTokenCount
          : usageEval.partialUsage.cachedInputTokenCount,
        outputTokenCount: usageEval.complete
          ? usageEval.usage.outputTokenCount
          : usageEval.partialUsage.outputTokenCount,
        thinkingTokenCount: usageEval.complete
          ? usageEval.usage.thinkingTokenCount
          : usageEval.partialUsage.thinkingTokenCount,
        totalTokenCount: usageEval.complete
          ? usageEval.usage.totalTokenCount
          : usageEval.partialUsage.totalTokenCount,
        modalityDetails,
        usageSource: "live-gemini-api",
      };

      if (modelVersionUnrecognized || !validation.ok) {
        const diagnostics: VisionValidationDiagnostic[] = [];
        if (modelVersionUnrecognized) {
          diagnostics.push({
            code: "UNRECOGNIZED_MODEL_VERSION",
            path: "<response.modelVersion>",
            message:
              "Provider returned an unrecognized or mismatched model version; observation rejected and conservative expenditure reserve retained.",
          });
        }
        if (!validation.ok) {
          diagnostics.push(...validation.diagnostics);
        }
        return {
          status: "invalid-provider-output",
          message: `Provider output failed strict validation (${diagnostics.length} issue(s)).`,
          finishReason,
          validationDiagnostics: diagnostics,
          provenance: finalProvenance,
          usage: usageSummary,
          accounting,
        };
      }

      const extractionWarnings: string[] = [...validation.warnings];
      const accountingWarnings: string[] = [];
      if (usageEval.complete) {
        accountingWarnings.push(...usageEval.warnings);
      } else {
        accountingWarnings.push(
          `Usage metadata incomplete (${usageEval.reason}); retained conservative expenditure reserve.`,
        );
      }
      const warnings: string[] = [...extractionWarnings, ...accountingWarnings];

      return {
        status: "validated-observation",
        observation: validation.payload,
        provenance: finalProvenance,
        usage: usageSummary,
        accounting,
        extractionWarnings,
        accountingWarnings,
        warnings,
      };
    } catch {
      const safeFaultMsg =
        "Unexpected error while validating or settling visual extraction response; conservative expenditure reservation retained and vision accounting halted fail-closed.";
      const fallbackSettled = this.expenditureGuard.settleAttemptAndCompleteTransport({
        attemptId,
        accountingState: "unknown-potentially-chargeable",
        returnedModelVersion: null,
        inputTokenCount: null,
        cachedInputTokenCount: null,
        outputTokenCount: null,
        thinkingTokenCount: null,
        totalTokenCount: null,
        modalityDetails: null,
        knownLowerBoundMicroMyr: 0,
        outcomeCategory: "unrepresentable-usage",
      });
      this.expenditureGuard.latchAccountingFault(safeFaultMsg);
      return {
        status: "accounting-or-operational-failure",
        dispatched: true,
        reason: "OPERATIONAL_FAILURE",
        message: safeFaultMsg,
        provenance: baseProvenance,
        accounting: fallbackSettled.ok
          ? toAccountingOutcome(fallbackSettled.record)
          : {
              recorded: false,
              state: "persistence-failed",
              attemptId,
              message: safeFaultMsg,
            },
      };
    }
  }
}
