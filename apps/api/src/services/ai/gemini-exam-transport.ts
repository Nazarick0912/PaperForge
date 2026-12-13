import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { GoogleGenAI, type GenerateContentResponse } from "@google/genai";
import { sanitizeVisionSecrets } from "../../config/env.js";
import type {
  UsageAttemptModalityDetails,
  UsageAttemptRecord,
  UsageOutcomeCategory,
} from "../../infrastructure/database/usage-ledger.js";
import {
  GEMINI_API_VERSION,
  OFFICIAL_GEMINI_API_BASE_URL,
} from "../documents/vision/gemini-provider.js";
import {
  evaluateMeasuredUsageExpenditure,
  evaluateReturnedModelVersion,
  GEMINI_4_HYDROGEN_MODEL_ID,
  projectConservativeEducationalExamExpenditure,
  resolveProductionModelPricing,
  type ProductionModelPricingSpec,
  type RawModalityTokenDetailInput,
} from "../documents/vision/pricing.js";
import {
  classifyProviderDispatchFailure,
  type VisionProviderFailureCategory,
  type VisionProviderFailureSubtype,
} from "../documents/vision/provider-diagnostics.js";
import { ServiceError } from "../errors.js";
import type { EducationalExamExpenditureGuard } from "./exam-accounting.js";
import { GEMINI_EXAM_PROMPT_VERSION } from "./gemini-exam-prompt.js";
import { GEMINI_EXAM_SCHEMA_VERSION } from "./gemini-exam-response.js";
import {
  GEMINI_EXAM_DEADLINE_MS,
  GEMINI_EXAM_MAX_OUTPUT_TOKENS,
  MAX_GEMINI_EXAM_REQUEST_BYTES,
  type GeminiExamTransport,
  type GeminiExamTransportResponse,
} from "./gemini-exam.js";

const DEFAULT_POST_ABORT_SETTLE_GRACE_MS = 2_000;
const EDUCATIONAL_DIAGNOSTIC_LOG_PREFIX = "[paperforge:exam-ai-diagnostic]" as const;

export interface LiveEducationalExamAuthorization {
  /** Must be explicitly true; vision authorization or API key presence never authorizes exam dispatch. */
  readonly authorized: true;
  readonly purpose: string;
  /** Explicitly confirms only synthetic instructional material is used during the live pilot. */
  readonly syntheticInstructionalMaterialConfirmed: true;
}

export interface EducationalExamProviderDiagnostic {
  readonly event: "educational-exam-provider-failure";
  readonly timestamp: string;
  readonly attemptId: string | null;
  readonly runId: string;
  readonly providerName: "@google/genai";
  readonly requestedModel: string;
  readonly failureCategory: VisionProviderFailureCategory;
  readonly httpStatus: number | null;
  readonly failureSubtype: VisionProviderFailureSubtype;
  readonly dispatchDurationMs: number | null;
  readonly safeSummary: string;
}

export type EducationalExamProviderDiagnosticSink = (
  diagnostic: EducationalExamProviderDiagnostic,
) => void;

export interface GuardedHydrogenExamTransportOptions {
  /** Must be explicitly true (mapped from AI_PROVIDER="gemini" + PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=true). */
  readonly liveEnabled: boolean;
  /** Explicit per-runtime authorization distinct from vision authorization. */
  readonly authorization?: LiveEducationalExamAuthorization | null;
  /** Explicit server-side Gemini Developer API key (never reads ambient env vars). */
  readonly apiKey?: string | null;
  /** Pinned priced model identifier (defaults to `gemini-4-hydrogen`; unpriced models are refused). */
  readonly modelId?: string;
  /** Explicit operator-configured USD-to-MYR accounting rate (0.01..1000). */
  readonly usdToMyrRate?: number;
  /** Shared transactional SQLite-backed educational expenditure guard. */
  readonly expenditureGuard: EducationalExamExpenditureGuard;
  /** Optional deterministic run ID allocator (defaults to a fresh UUIDv4 per request). */
  readonly allocateRunId?: () => string;
  /** Optional deterministic attempt ID allocator (defaults to a fresh UUIDv4 per request). */
  readonly allocateAttemptId?: () => string;
  /**
   * Controlled test-only dependency-injection override strictly restricted to loopback
   * `http://127.0.0.1:<port>` for offline local HTTP transport verification.
   */
  readonly testEndpointBaseUrl?: string;
  /** Optional override for per-request deadline (clamped 1..60,000 ms for deterministic tests). */
  readonly maxRequestDeadlineMs?: number;
  /** Optional override for post-abort settle wait (default 2,000 ms). */
  readonly postAbortSettleGraceMs?: number;
  /** Optional test hook executed after reservation commit and immediately before SDK dispatch. */
  readonly beforeDispatchForTest?: (attemptId: string, runId: string) => void | Promise<void>;
  /** Optional test-only low-level transport override for deterministic cancellation/hang tests. */
  readonly transportOverrideForTest?: (params: {
    readonly request: Parameters<GeminiExamTransport>[0];
    readonly abortSignal: AbortSignal;
    readonly timeoutMs: number;
  }) => Promise<unknown>;
  /** Optional observer receiving persisted ledger records after settlement (never prompts/responses/keys). */
  readonly onSettlement?: (record: UsageAttemptRecord) => void;
  /** Optional backend-private sink for sanitized failure diagnostics. */
  readonly onProviderDiagnostic?: EducationalExamProviderDiagnosticSink;
}

export interface GuardedHydrogenExamTransportHandle {
  readonly transport: GeminiExamTransport;
  readonly modelId: string;
  readonly isOperationInFlight: () => boolean;
  readonly isServiceFaulted: () => boolean;
  readonly getLastAttemptId: () => string | null;
  readonly getLastRunId: () => string | null;
  /** Resolves once any background post-abort transport settlement completes (useful for deterministic tests). */
  readonly whenIdle: () => Promise<void>;
}

interface RawExamSdkResponseLike {
  readonly text?: unknown;
  readonly modelVersion?: unknown;
  readonly automaticFunctionCallingHistory?: unknown;
  readonly promptFeedback?: unknown;
  readonly candidates?: readonly {
    readonly finishReason?: unknown;
    readonly content?: {
      readonly parts?: readonly {
        readonly text?: unknown;
        readonly thought?: unknown;
      }[];
    };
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

function readOptionalNumberField(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === "number" ? value : Number.NaN;
}

function hasVisibleCandidateText(response: RawExamSdkResponseLike): boolean {
  if (typeof response.text === "string" && response.text.trim().length > 0) {
    return true;
  }
  if (!Array.isArray(response.candidates)) {
    return false;
  }
  for (const candidate of response.candidates) {
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts)) {
      continue;
    }
    for (const part of parts) {
      if (part?.thought === true) {
        continue;
      }
      if (typeof part?.text === "string" && part.text.trim().length > 0) {
        return true;
      }
    }
  }
  return false;
}

function emitDefaultEducationalDiagnostic(diagnostic: EducationalExamProviderDiagnostic): void {
  process.stderr.write(`${EDUCATIONAL_DIAGNOSTIC_LOG_PREFIX} ${JSON.stringify(diagnostic)}\n`);
}

function emitEducationalDiagnosticSafely(
  diagnostic: EducationalExamProviderDiagnostic,
  sink: EducationalExamProviderDiagnosticSink,
  apiKey: string | null,
): void {
  try {
    const sanitized: EducationalExamProviderDiagnostic = {
      ...diagnostic,
      safeSummary: sanitizeVisionSecrets(diagnostic.safeSummary, apiKey),
    };
    sink(sanitized);
  } catch {
    // Diagnostic sinks must never break transport control flow or leak errors.
  }
}

function buildEducationalSafeSummary(
  category: VisionProviderFailureCategory,
  subtype: VisionProviderFailureSubtype,
  httpStatus: number | null,
): string {
  const suffix = httpStatus !== null ? ` (HTTP ${httpStatus})` : "";
  switch (category) {
    case "request-rejected":
      switch (subtype) {
        case "schema-complexity-rejected":
          return `Gemini provider rejected the educational examination request due to structured-output schema complexity${suffix}.`;
        case "unsupported-request-parameter":
          return `Gemini provider rejected an unsupported educational examination request parameter${suffix}.`;
        case "precondition-or-region-restricted":
          return `Gemini provider rejected the educational examination request due to an account or region precondition${suffix}.`;
        default:
          return `Gemini provider rejected the educational examination request${suffix}.`;
      }
    case "auth-or-permission":
      return subtype === "permission-denied"
        ? `Gemini provider denied permission for educational examination generation${suffix}.`
        : `Gemini provider rejected credentials or authorization for educational examination generation${suffix}.`;
    case "model-or-route-not-found":
      return subtype === "model-not-found-or-unsupported"
        ? `Gemini provider reported the requested educational model is unavailable or unsupported${suffix}.`
        : `Gemini provider returned not found for the educational generation endpoint${suffix}.`;
    case "quota-or-billing":
      return subtype === "billing-or-payment-required"
        ? `Gemini provider rejected educational generation due to billing or payment constraints${suffix}.`
        : `Gemini provider rejected educational generation due to quota or rate-limit constraints${suffix}.`;
    case "provider-server-error":
      return subtype === "provider-service-unavailable"
        ? `Gemini provider was temporarily unavailable${suffix}.`
        : `Gemini provider encountered a server-side failure${suffix}.`;
    case "network-or-transport":
      return `Network or transport error while contacting Gemini provider (${subtype}).`;
    case "timeout":
      return subtype === "hung-after-abort"
        ? "Gemini provider transport remained unsettled after abort grace period."
        : "Gemini provider request timed out before returning a response.";
    case "cancelled":
      return subtype === "hung-after-abort"
        ? "Gemini provider transport remained unsettled after caller cancellation."
        : "Gemini provider request was cancelled after dispatch.";
    case "unknown-provider-failure":
      return subtype === "malformed-error-response"
        ? `Gemini provider returned a malformed error response${suffix}.`
        : `Gemini provider request failed with an unclassified error${suffix}.`;
  }
}

/**
 * Constructs a guarded, production-compatible Hydrogen `@google/genai` SDK transport for
 * `createGeminiExamGeneration`.
 *
 * Guarantees:
 * - Pins `vertexai: false`, `apiVersion: "v1beta"`, explicit server-side `apiKey`, explicit
 *   `httpOptions.baseUrl`, single attempt (`retryOptions: { attempts: 1 }`), no retries, and
 *   no automatic model substitution.
 * - Requires explicit live enablement AND explicit educational authorization confirming synthetic
 *   material (distinct from vision authorization).
 * - Reserves conservative micro-MYR exposure in SQLite `BEGIN IMMEDIATE` using the model's verified
 *   input ceiling (1,048,576 tokens) + configured combined output ceiling (4,096 tokens) before
 *   dispatch, and never holds a SQLite transaction open during remote provider I/O.
 * - Settles usage at the transport boundary independently of educational output validation,
 *   including blocked responses, invalid JSON, canonical/persistence rejection, cancellations,
 *   deadlines, and late provider completions.
 */
export function createGuardedHydrogenExamTransport(
  options: GuardedHydrogenExamTransportOptions,
): GuardedHydrogenExamTransportHandle {
  const liveEnabled = options.liveEnabled;
  const authorization = options.authorization ?? null;
  const trimmedKey = options.apiKey?.trim() ?? "";
  const apiKey = trimmedKey.length > 0 ? trimmedKey : null;
  const modelId = (options.modelId ?? GEMINI_4_HYDROGEN_MODEL_ID).trim();
  const pricing: ProductionModelPricingSpec | null = resolveProductionModelPricing(modelId);
  const usdToMyrRate = options.usdToMyrRate;
  const expenditureGuard = options.expenditureGuard;
  const allocateRunId = options.allocateRunId ?? randomUUID;
  const allocateAttemptId = options.allocateAttemptId ?? randomUUID;
  const baseUrl = validateBaseUrl(options.testEndpointBaseUrl);

  const requestedDeadline = options.maxRequestDeadlineMs ?? GEMINI_EXAM_DEADLINE_MS;
  if (
    !Number.isSafeInteger(requestedDeadline) ||
    requestedDeadline < 1 ||
    requestedDeadline > GEMINI_EXAM_DEADLINE_MS
  ) {
    throw new RangeError(
      `maxRequestDeadlineMs must be an integer between 1 and ${GEMINI_EXAM_DEADLINE_MS}.`,
    );
  }
  const maxRequestDeadlineMs = requestedDeadline;
  const postAbortSettleGraceMs =
    options.postAbortSettleGraceMs ?? DEFAULT_POST_ABORT_SETTLE_GRACE_MS;
  if (!Number.isSafeInteger(postAbortSettleGraceMs) || postAbortSettleGraceMs < 0) {
    throw new RangeError("postAbortSettleGraceMs must be a non-negative integer.");
  }

  const onSettlement = options.onSettlement;
  const onProviderDiagnostic = options.onProviderDiagnostic ?? emitDefaultEducationalDiagnostic;

  let client: GoogleGenAI | null = null;
  let lastAttemptId: string | null = null;
  let lastRunId: string | null = null;
  const pendingOperations = new Set<Promise<void>>();

  function trackPendingOperation(promise: Promise<unknown>): void {
    const tracked = promise.then(
      () => undefined,
      () => undefined,
    );
    pendingOperations.add(tracked);
    void tracked.finally(() => {
      pendingOperations.delete(tracked);
    });
  }

  function getOrCreateClient(): GoogleGenAI {
    if (client !== null) {
      return client;
    }
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required to construct GoogleGenAI client.");
    }
    client = new GoogleGenAI({
      vertexai: false,
      apiKey,
      apiVersion: GEMINI_API_VERSION,
      httpOptions: {
        baseUrl,
      },
    });
    return client;
  }

  function notifySettlement(record: UsageAttemptRecord): void {
    try {
      onSettlement?.(record);
    } catch {
      // Observers must never break settled accounting state.
    }
  }

  function evaluateResponseAccounting(params: {
    readonly rawResponse: RawExamSdkResponseLike;
    readonly pricingSpec: ProductionModelPricingSpec;
    readonly fxRate: number;
    readonly reservedMicroMyr: number;
    readonly isLate: boolean;
    readonly callerCancelled: boolean;
  }) {
    const modelVersionEval = evaluateReturnedModelVersion(params.rawResponse.modelVersion, modelId);
    const returnedModelVersion = modelVersionEval.normalized;
    const modelVersionUnrecognized = modelVersionEval.status === "unrecognized";

    const rawUsage = params.rawResponse.usageMetadata;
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
      pricing: params.pricingSpec,
      usdToMyrRate: params.fxRate,
      rawTextPresent: hasVisibleCandidateText(params.rawResponse),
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

    if (usageEval.unrepresentable) {
      return {
        modelVersionUnrecognized,
        usageUnrepresentable: true,
        settlement: {
          accountingState: "unknown-potentially-chargeable" as const,
          returnedModelVersion: null,
          inputTokenCount: usageEval.partialUsage.inputTokenCount,
          cachedInputTokenCount: usageEval.partialUsage.cachedInputTokenCount,
          outputTokenCount: usageEval.partialUsage.outputTokenCount,
          thinkingTokenCount: usageEval.partialUsage.thinkingTokenCount,
          totalTokenCount: usageEval.partialUsage.totalTokenCount,
          modalityDetails,
          knownLowerBoundMicroMyr: usageEval.knownLowerBoundMicroMyr,
          outcomeCategory: "unrepresentable-usage" as const,
        },
      };
    }

    if (modelVersionUnrecognized) {
      const lowerBound = usageEval.complete
        ? usageEval.measuredMicroMyr
        : usageEval.knownLowerBoundMicroMyr;
      const outcomeCategory: UsageOutcomeCategory =
        lowerBound > params.reservedMicroMyr ? "reservation-overage" : "unrecognized-model-version";
      return {
        modelVersionUnrecognized: true,
        usageUnrepresentable: false,
        settlement: {
          accountingState: "unknown-potentially-chargeable" as const,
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
          knownLowerBoundMicroMyr: lowerBound,
          outcomeCategory,
        },
      };
    }

    if (usageEval.complete) {
      const exceededReserve = usageEval.measuredMicroMyr > params.reservedMicroMyr;
      const outcomeCategory: UsageOutcomeCategory = exceededReserve
        ? "reservation-overage"
        : params.isLate
          ? params.callerCancelled
            ? "cancelled-after-dispatch"
            : "timeout"
          : "provider-response-received";
      return {
        modelVersionUnrecognized: false,
        usageUnrepresentable: false,
        settlement: {
          accountingState: "measured" as const,
          returnedModelVersion,
          inputTokenCount: usageEval.usage.inputTokenCount,
          cachedInputTokenCount: usageEval.usage.cachedInputTokenCount,
          outputTokenCount: usageEval.usage.outputTokenCount,
          thinkingTokenCount: usageEval.usage.thinkingTokenCount,
          totalTokenCount: usageEval.usage.totalTokenCount,
          modalityDetails,
          measuredMicroMyr: usageEval.measuredMicroMyr,
          outcomeCategory,
        },
      };
    }

    const lowerBound = usageEval.knownLowerBoundMicroMyr;
    const exceededReserve = lowerBound > params.reservedMicroMyr;
    const outcomeCategory: UsageOutcomeCategory = exceededReserve
      ? "reservation-overage"
      : params.isLate
        ? params.callerCancelled
          ? "cancelled-after-dispatch"
          : "timeout"
        : "provider-response-received";

    return {
      modelVersionUnrecognized: false,
      usageUnrepresentable: false,
      settlement: {
        accountingState: "unknown-potentially-chargeable" as const,
        returnedModelVersion,
        inputTokenCount: usageEval.partialUsage.inputTokenCount,
        cachedInputTokenCount: usageEval.partialUsage.cachedInputTokenCount,
        outputTokenCount: usageEval.partialUsage.outputTokenCount,
        thinkingTokenCount: usageEval.partialUsage.thinkingTokenCount,
        totalTokenCount: usageEval.partialUsage.totalTokenCount,
        modalityDetails,
        knownLowerBoundMicroMyr: lowerBound,
        outcomeCategory,
      },
    };
  }

  const runTransport: GeminiExamTransport = async (request) => {
    const callerSignal = request.config.abortSignal;

    // 1. Validate educational operation configuration, authorization, and guard health BEFORE reserving.
    if (callerSignal.aborted) {
      throw new ServiceError("CANCELLED", "Educational generation was cancelled.");
    }

    if (expenditureGuard.isFaulted()) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        expenditureGuard.getFaultReason() ??
          "Educational examination generation is halted due to an unresolved accounting fault.",
      );
    }

    if (expenditureGuard.hasActiveLocalDispatch()) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        expenditureGuard.hasActiveTransport()
          ? "An earlier educational examination transport is still active; concurrent dispatch is refused."
          : "Another local educational examination attempt is already active.",
      );
    }

    if (!liveEnabled) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Live Gemini educational examination generation is disabled in server configuration.",
      );
    }

    if (
      authorization?.authorized !== true ||
      authorization.purpose.trim().length === 0 ||
      authorization.syntheticInstructionalMaterialConfirmed !== true
    ) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Live Gemini educational examination generation requires explicit educational authorization confirming synthetic instructional material.",
      );
    }

    if (!apiKey) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Server-side GEMINI_API_KEY is required for live educational examination generation.",
      );
    }

    if (!pricing) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        `Requested model "${modelId}" is not in the verified priced model registry; refusing silent substitution.`,
      );
    }

    if (
      usdToMyrRate === undefined ||
      !Number.isFinite(usdToMyrRate) ||
      usdToMyrRate < 0.01 ||
      usdToMyrRate > 1000
    ) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Valid operator-configured USD-to-MYR accounting rate is required for live educational generation.",
      );
    }

    // 2. Validate bounded request parameters against the pinned model BEFORE reserving.
    const requestedModelNormalized = request.model.replace(/^models\//, "").trim();
    if (requestedModelNormalized !== modelId) {
      throw new ServiceError(
        "INVALID_INPUT",
        `Educational request model "${requestedModelNormalized}" does not match pinned model "${modelId}"; refusing automatic substitution.`,
      );
    }
    if (request.config.candidateCount !== 1) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Educational examination pilot permits exactly one candidate per request.",
      );
    }
    if (request.config.responseMimeType !== "application/json") {
      throw new ServiceError(
        "INVALID_INPUT",
        "Educational examination transport requires application/json structured output.",
      );
    }
    if (
      !Number.isSafeInteger(request.config.maxOutputTokens) ||
      request.config.maxOutputTokens < 1 ||
      request.config.maxOutputTokens > GEMINI_EXAM_MAX_OUTPUT_TOKENS ||
      request.config.maxOutputTokens > pricing.maxSyncOutputTokens
    ) {
      throw new ServiceError(
        "INVALID_INPUT",
        `Educational examination maxOutputTokens must be between 1 and ${GEMINI_EXAM_MAX_OUTPUT_TOKENS}.`,
      );
    }
    const thinkingLevel = request.config.thinkingConfig?.thinkingLevel;
    if (
      typeof thinkingLevel !== "string" ||
      !pricing.supportedThinkingLevels.includes(thinkingLevel.toUpperCase())
    ) {
      throw new ServiceError(
        "INVALID_INPUT",
        `Thinking level "${String(thinkingLevel ?? "unspecified")}" is not supported by pinned model "${modelId}".`,
      );
    }
    if (request.config.httpOptions?.retryOptions?.attempts !== 1) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Educational examination transport prohibits automatic SDK retries (attempts must equal 1).",
      );
    }
    const { abortSignal: _ignoredSignal, ...serializableConfig } = request.config;
    const serializedBytes = Buffer.byteLength(
      JSON.stringify({
        model: request.model,
        contents: request.contents,
        config: serializableConfig,
      }),
      "utf8",
    );
    if (serializedBytes > MAX_GEMINI_EXAM_REQUEST_BYTES) {
      throw new ServiceError("INVALID_INPUT", "The serialized Gemini exam request exceeds 32 KiB.");
    }

    // 3. Compute conservative ceiling-based reservation (never lowered to fit caps) and reserve in SQLite.
    const projection = projectConservativeEducationalExamExpenditure({
      maxOutputTokens: request.config.maxOutputTokens,
      pricing,
      usdToMyrRate,
    });

    const runId = allocateRunId();
    const attemptId = allocateAttemptId();
    const reservation = expenditureGuard.reserveBeforeDispatch({
      attemptId,
      runId,
      requestedModel: modelId,
      promptVersion: GEMINI_EXAM_PROMPT_VERSION,
      responseSchemaVersion: GEMINI_EXAM_SCHEMA_VERSION,
      pricingVersion: projection.pricingVersion,
      usdToMyrRate,
      reservedMicroMyr: projection.reservedMicroMyr,
    });

    if (!reservation.ok) {
      throw new ServiceError("PROVIDER_UNAVAILABLE", reservation.message);
    }
    lastAttemptId = attemptId;
    lastRunId = runId;

    const releaseBeforeDispatch = (outcomeCategory: UsageOutcomeCategory): void => {
      const released = expenditureGuard.settleAttempt({
        attemptId,
        accountingState: "confirmed-not-dispatched",
        outcomeCategory,
      });
      if (released.ok) {
        notifySettlement(released.record);
      }
    };

    // 4. Optional deterministic test hook, client preparation, and pre-dispatch cancellation check.
    if (options.beforeDispatchForTest) {
      try {
        await options.beforeDispatchForTest(attemptId, runId);
      } catch {
        releaseBeforeDispatch("refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Educational examination request was aborted before provider dispatch.",
        );
      }
    }

    if (callerSignal.aborted) {
      releaseBeforeDispatch("cancelled-before-dispatch");
      throw new ServiceError("CANCELLED", "Educational generation was cancelled.");
    }

    let sdkClient: GoogleGenAI | null = null;
    if (!options.transportOverrideForTest) {
      try {
        sdkClient = getOrCreateClient();
      } catch {
        releaseBeforeDispatch("refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Failed to initialize Gemini SDK client before provider dispatch.",
        );
      }
    }

    // 5. Atomically revalidate durable faults, UTC month rollover, persisted monthly ceiling, and
    //    run limits, stamp `dispatched_at`, and acquire local transport ownership BEFORE SDK I/O.
    const dispatchClaim = expenditureGuard.claimDispatch(attemptId, { trackTransport: true });
    if (!dispatchClaim.ok) {
      if (dispatchClaim.record !== null) {
        notifySettlement(dispatchClaim.record);
      }
      throw new ServiceError("PROVIDER_UNAVAILABLE", dispatchClaim.message);
    }

    // 6. Execute ONE SDK request while never holding a SQLite transaction open.
    const requestedTimeout = request.config.httpOptions?.timeout ?? maxRequestDeadlineMs;
    const effectiveDeadlineMs = Math.max(
      1,
      Math.min(maxRequestDeadlineMs, Math.floor(requestedTimeout)),
    );
    const startedAtMs = performance.now();
    const deadlineAtMs = startedAtMs + effectiveDeadlineMs;
    const combinedController = new AbortController();
    let timedOutLocally = false;
    let cancelledByCaller = false;

    const onCallerAbort = (): void => {
      cancelledByCaller = true;
      combinedController.abort(new Error("Caller cancelled educational examination request."));
    };
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }

    const deadlineTimer = setTimeout(() => {
      timedOutLocally = true;
      combinedController.abort(
        new Error(`Educational examination request exceeded ${effectiveDeadlineMs}ms deadline.`),
      );
    }, effectiveDeadlineMs);
    deadlineTimer.unref();

    let underlyingSettled = false;
    let rawResponse: RawExamSdkResponseLike | null = null;
    let dispatchError: unknown = null;
    let hungAfterAbort = false;

    const underlyingPromise: Promise<unknown> = (async () => {
      if (options.transportOverrideForTest) {
        return await options.transportOverrideForTest({
          request,
          abortSignal: combinedController.signal,
          timeoutMs: effectiveDeadlineMs,
        });
      }
      return await sdkClient!.models.generateContent({
        model: modelId,
        contents: request.contents,
        config: {
          systemInstruction: request.config.systemInstruction,
          responseMimeType: "application/json",
          responseJsonSchema: request.config.responseJsonSchema,
          candidateCount: 1,
          maxOutputTokens: request.config.maxOutputTokens,
          thinkingConfig: request.config.thinkingConfig,
          abortSignal: combinedController.signal,
          httpOptions: {
            timeout: effectiveDeadlineMs,
            retryOptions: { attempts: 1 },
          },
        },
      });
    })();

    const postAbortGuardPromise = new Promise<"HUNG_AFTER_ABORT">((resolve) => {
      const startGrace = (): void => {
        const graceTimer = setTimeout(() => {
          if (!underlyingSettled) {
            resolve("HUNG_AFTER_ABORT");
          }
        }, postAbortSettleGraceMs);
        graceTimer.unref();
      };
      if (combinedController.signal.aborted) {
        startGrace();
      } else {
        combinedController.signal.addEventListener("abort", startGrace, { once: true });
      }
    });

    // Ensure transport slot always releases when underlyingPromise truly settles (even after hang).
    const lateState: {
      handler: ((value: unknown) => void) | null;
      captured: { readonly value: unknown } | null;
    } = { handler: null, captured: null };
    const lifecyclePromise = underlyingPromise
      .then(
        (value) => {
          lateState.captured = { value };
          lateState.handler?.(value);
          return { kind: "resolved" as const, value };
        },
        (error) => ({ kind: "rejected" as const, error }),
      )
      .finally(() => {
        underlyingSettled = true;
        expenditureGuard.markTransportCompleted(attemptId);
      });

    try {
      const outcome = await Promise.race([
        lifecyclePromise,
        postAbortGuardPromise.then(() => ({ kind: "hung" as const })),
      ]);

      if (outcome.kind === "resolved") {
        rawResponse = outcome.value as RawExamSdkResponseLike;
      } else if (outcome.kind === "rejected") {
        dispatchError = outcome.error;
      } else {
        hungAfterAbort = true;
      }
    } finally {
      clearTimeout(deadlineTimer);
      callerSignal.removeEventListener("abort", onCallerAbort);
    }

    const completedAtMs = performance.now();
    const durationMs = Number((completedAtMs - startedAtMs).toFixed(2));
    const callerCancelled = cancelledByCaller || callerSignal.aborted;
    const deadlineExceeded = timedOutLocally || completedAtMs >= deadlineAtMs;

    // 7. Settle hung, failed, or missing-response dispatches conservatively without releasing reserve.
    if (hungAfterAbort || dispatchError !== null || rawResponse === null) {
      let classified: ReturnType<typeof classifyProviderDispatchFailure> | null;
      try {
        classified = classifyProviderDispatchFailure({
          error: dispatchError,
          hungAfterAbort,
          callerCancelled,
          deadlineExceeded,
          attemptId,
          jobId: runId,
          prospectiveSourceId: runId,
          regionId: "exam-generation",
          visualAssetId: runId,
          providerName: "@google/genai",
          requestedModel: modelId,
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

      const settled = expenditureGuard.settleAttempt({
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
      if (settled.ok) {
        notifySettlement(settled.record);
      }

      // If the transport hung past abort grace, register a background handler so any eventual late
      // provider response settles its observed usage (and halts on overage/unrepresentable usage)
      // while NEVER returning to the cancelled/timed-out examination caller.
      if (hungAfterAbort) {
        let lateHandled = false;
        const onLateValue = (lateValue: unknown) => {
          if (lateHandled) {
            return;
          }
          lateHandled = true;
          try {
            if (typeof lateValue !== "object" || lateValue === null) {
              return;
            }
            const lateEval = evaluateResponseAccounting({
              rawResponse: lateValue as RawExamSdkResponseLike,
              pricingSpec: pricing,
              fxRate: usdToMyrRate,
              reservedMicroMyr: projection.reservedMicroMyr,
              isLate: true,
              callerCancelled,
            });
            const lateSettled = expenditureGuard.reconcileLateUnsettledAttempt({
              attemptId,
              ...lateEval.settlement,
            });
            if (lateSettled.ok) {
              notifySettlement(lateSettled.record);
            }
          } catch {
            expenditureGuard.latchAccountingFault(
              "Unexpected error while reconciling late educational provider response; accounting halted fail-closed.",
            );
          }
        };
        lateState.handler = onLateValue;
        if (lateState.captured !== null) {
          onLateValue(lateState.captured.value);
        }
        trackPendingOperation(lifecyclePromise);
      }

      if (classified !== null) {
        emitEducationalDiagnosticSafely(
          {
            event: "educational-exam-provider-failure",
            timestamp: classified.diagnostic.timestamp,
            attemptId,
            runId,
            providerName: "@google/genai",
            requestedModel: modelId,
            failureCategory: classified.failureCategory,
            httpStatus: classified.httpStatus,
            failureSubtype: classified.failureSubtype,
            dispatchDurationMs: durationMs,
            safeSummary: buildEducationalSafeSummary(
              classified.failureCategory,
              classified.failureSubtype,
              classified.httpStatus,
            ),
          },
          onProviderDiagnostic,
          apiKey,
        );
      }

      if (!settled.ok) {
        throw new ServiceError("PROVIDER_UNAVAILABLE", settled.message);
      }
      if (callerCancelled) {
        throw new ServiceError("CANCELLED", "Educational generation was cancelled.");
      }
      if (deadlineExceeded || classified?.failureCategory === "timeout") {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini exam request reached its deadline.",
        );
      }
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        classified !== null
          ? buildEducationalSafeSummary(
              classified.failureCategory,
              classified.failureSubtype,
              classified.httpStatus,
            )
          : "The Gemini exam request failed.",
      );
    }

    // 8. Provider returned a response: evaluate model attribution & usage and settle independently
    //    of educational output validation.
    try {
      const isLate = callerCancelled || deadlineExceeded;
      const evaluated = evaluateResponseAccounting({
        rawResponse,
        pricingSpec: pricing,
        fxRate: usdToMyrRate,
        reservedMicroMyr: projection.reservedMicroMyr,
        isLate,
        callerCancelled,
      });

      const settled = expenditureGuard.settleAttempt({
        attemptId,
        ...evaluated.settlement,
      });

      if (!settled.ok) {
        throw new ServiceError("PROVIDER_UNAVAILABLE", settled.message);
      }
      notifySettlement(settled.record);

      if (evaluated.usageUnrepresentable) {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Gemini returned unrepresentable usage metadata; conservative reservation retained and accounting halted pending operator reconciliation.",
        );
      }

      if (callerCancelled) {
        emitEducationalDiagnosticSafely(
          {
            event: "educational-exam-provider-failure",
            timestamp: new Date().toISOString(),
            attemptId,
            runId,
            providerName: "@google/genai",
            requestedModel: modelId,
            failureCategory: "cancelled",
            httpStatus: null,
            failureSubtype: "caller-cancelled",
            dispatchDurationMs: durationMs,
            safeSummary:
              "Educational generation was cancelled after dispatch; late provider response was discarded while usage accounting settled independently.",
          },
          onProviderDiagnostic,
          apiKey,
        );
        throw new ServiceError("CANCELLED", "Educational generation was cancelled.");
      }

      if (deadlineExceeded) {
        emitEducationalDiagnosticSafely(
          {
            event: "educational-exam-provider-failure",
            timestamp: new Date().toISOString(),
            attemptId,
            runId,
            providerName: "@google/genai",
            requestedModel: modelId,
            failureCategory: "timeout",
            httpStatus: null,
            failureSubtype: "local-deadline-exceeded",
            dispatchDurationMs: durationMs,
            safeSummary:
              "Educational generation exceeded its deadline; late provider response was discarded while usage accounting settled independently.",
          },
          onProviderDiagnostic,
          apiKey,
        );
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini exam request reached its deadline.",
        );
      }

      if (evaluated.modelVersionUnrecognized) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "Gemini returned an unrecognized or mismatched model version; examination rejected and conservative reservation retained.",
        );
      }

      return rawResponse as GenerateContentResponse as GeminiExamTransportResponse;
    } catch (error) {
      if (error instanceof ServiceError) {
        throw error;
      }
      const safeFaultMsg =
        "Unexpected error while settling educational examination response; conservative reservation retained and accounting halted fail-closed.";
      const fallback = expenditureGuard.settleAttempt({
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
      if (fallback.ok) {
        notifySettlement(fallback.record);
      }
      expenditureGuard.latchAccountingFault(safeFaultMsg);
      throw new ServiceError("PROVIDER_UNAVAILABLE", safeFaultMsg);
    }
  };

  const transport: GeminiExamTransport = (request) => {
    const invocation = runTransport(request);
    trackPendingOperation(invocation);
    return invocation;
  };

  return {
    transport,
    modelId,
    isOperationInFlight: () => expenditureGuard.hasActiveTransport(),
    isServiceFaulted: () => expenditureGuard.isFaulted(),
    getLastAttemptId: () => lastAttemptId,
    getLastRunId: () => lastRunId,
    whenIdle: async () => {
      while (pendingOperations.size > 0) {
        await Promise.allSettled([...pendingOperations]);
      }
    },
  };
}
