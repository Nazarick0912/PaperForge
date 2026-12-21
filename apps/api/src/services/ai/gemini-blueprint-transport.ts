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
import type {
  BlueprintExtractionExpenditureGuard,
  PendingBlueprintSettlementSummary,
  SettleBlueprintExtractionExecutionResult,
} from "./blueprint-accounting.js";
import {
  cloneAndFreezeLiveBlueprintExtractionAuthorization,
  revalidatePersistedStructuralAuthorityForAuthorization,
  validateAndFreezeAuthorizedBlueprintOutboundRequest,
  type LiveBlueprintExtractionAuthorization,
  type ValidatedAuthorizedBlueprintOutboundSnapshot,
} from "./blueprint-authorization.js";
import type { InstructionalSourceReader } from "./evidence.js";
import { GEMINI_BLUEPRINT_PROMPT_VERSION } from "./gemini-blueprint-prompt.js";
import { GEMINI_BLUEPRINT_SCHEMA_VERSION } from "./gemini-blueprint-response.js";
import {
  BLUEPRINT_DEADLINE_ABORT_REASON,
  GEMINI_BLUEPRINT_DEADLINE_MS,
  type GeminiBlueprintTransport,
  type GeminiBlueprintTransportResponse,
} from "./gemini-blueprint.js";

export type { LiveBlueprintExtractionAuthorization };

const DEFAULT_POST_ABORT_SETTLE_GRACE_MS = 2_000;
const BLUEPRINT_DIAGNOSTIC_LOG_PREFIX = "[paperforge:blueprint-ai-diagnostic]" as const;

export interface BlueprintExtractionProviderDiagnostic {
  readonly event: "blueprint-extraction-provider-failure";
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

export type BlueprintExtractionProviderDiagnosticSink = (
  diagnostic: BlueprintExtractionProviderDiagnostic,
) => void;

export interface GuardedHydrogenBlueprintTransportOptions {
  /** Must be explicitly true (mapped from PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true). */
  readonly liveEnabled: boolean;
  /**
   * Explicit single-use, material-bound operator authorization distinct from vision and
   * exam-generation authorizations. Deep-cloned and frozen at construction time.
   */
  readonly authorization?: LiveBlueprintExtractionAuthorization | null;
  /** Authoritative persisted source reader used to re-verify structural evidence before dispatch. */
  readonly sources?: InstructionalSourceReader;
  /** Explicit server-side Gemini Developer API key (never reads ambient env vars). */
  readonly apiKey?: string | null;
  /** Pinned priced model identifier (defaults to `gemini-4-hydrogen`; unpriced models refused). */
  readonly modelId?: string;
  /** Explicit operator-configured USD-to-MYR accounting rate (0.01..1000). */
  readonly usdToMyrRate?: number;
  /** Shared transactional SQLite-backed blueprint extraction expenditure guard. */
  readonly expenditureGuard: BlueprintExtractionExpenditureGuard;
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
  /** Optional test hook executed after reservation commit and immediately before dispatch claim. */
  readonly beforeDispatchForTest?: (attemptId: string, runId: string) => void | Promise<void>;
  /** Optional test-only low-level transport override for deterministic cancellation/hang/late tests. */
  readonly transportOverrideForTest?: (params: {
    readonly request: Parameters<GeminiBlueprintTransport>[0];
    readonly abortSignal: AbortSignal;
    readonly timeoutMs: number;
  }) => Promise<unknown>;
  /** Optional observer receiving persisted ledger records after settlement (never prompts/responses/keys). */
  readonly onSettlement?: (record: UsageAttemptRecord) => void;
  /** Optional backend-private sink for sanitized failure diagnostics. */
  readonly onProviderDiagnostic?: BlueprintExtractionProviderDiagnosticSink;
}

export interface GuardedHydrogenBlueprintTransportHandle {
  readonly transport: GeminiBlueprintTransport;
  readonly modelId: string;
  readonly isOperationInFlight: () => boolean;
  readonly isServiceFaulted: () => boolean;
  readonly getLastAttemptId: () => string | null;
  readonly getLastRunId: () => string | null;
  /** Owner-qualified, idempotent retry for any failed durable settlement without re-dispatching. */
  readonly retryPendingSettlement: (attemptId: string) => SettleBlueprintExtractionExecutionResult;
  /** Inspects any known usage retained in memory only because durable SQLite persistence failed. */
  readonly getPendingSettlementSummary: (
    attemptId: string,
  ) => PendingBlueprintSettlementSummary | null;
  /** Resolves once any background post-abort transport settlement completes. */
  readonly whenIdle: () => Promise<void>;
}

interface RawBlueprintSdkResponseLike {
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

function hasVisibleCandidateText(response: RawBlueprintSdkResponseLike): boolean {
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

function emitDefaultBlueprintDiagnostic(diagnostic: BlueprintExtractionProviderDiagnostic): void {
  process.stderr.write(`${BLUEPRINT_DIAGNOSTIC_LOG_PREFIX} ${JSON.stringify(diagnostic)}\n`);
}

function emitBlueprintDiagnosticSafely(
  diagnostic: BlueprintExtractionProviderDiagnostic,
  sink: BlueprintExtractionProviderDiagnosticSink,
  apiKey: string | null,
): void {
  try {
    const sanitized: BlueprintExtractionProviderDiagnostic = {
      ...diagnostic,
      safeSummary: sanitizeVisionSecrets(diagnostic.safeSummary, apiKey),
    };
    sink(sanitized);
  } catch {
    // Diagnostic sinks must never break transport control flow or leak errors.
  }
}

function buildBlueprintSafeSummary(
  category: VisionProviderFailureCategory,
  subtype: VisionProviderFailureSubtype,
  httpStatus: number | null,
): string {
  const suffix = httpStatus !== null ? ` (HTTP ${httpStatus})` : "";
  switch (category) {
    case "request-rejected":
      switch (subtype) {
        case "schema-complexity-rejected":
          return `Gemini provider rejected the blueprint extraction request due to structured-output schema complexity${suffix}.`;
        case "unsupported-request-parameter":
          return `Gemini provider rejected an unsupported blueprint extraction request parameter${suffix}.`;
        case "precondition-or-region-restricted":
          return `Gemini provider rejected the blueprint extraction request due to an account or region precondition${suffix}.`;
        default:
          return `Gemini provider rejected the blueprint extraction request${suffix}.`;
      }
    case "auth-or-permission":
      return subtype === "permission-denied"
        ? `Gemini provider denied permission for blueprint extraction${suffix}.`
        : `Gemini provider rejected credentials or authorization for blueprint extraction${suffix}.`;
    case "model-or-route-not-found":
      return subtype === "model-not-found-or-unsupported"
        ? `Gemini provider reported the requested blueprint extraction model is unavailable or unsupported${suffix}.`
        : `Gemini provider returned not found for the blueprint extraction endpoint${suffix}.`;
    case "quota-or-billing":
      return subtype === "billing-or-payment-required"
        ? `Gemini provider rejected blueprint extraction due to billing or payment constraints${suffix}.`
        : `Gemini provider rejected blueprint extraction due to quota or rate-limit constraints${suffix}.`;
    case "provider-server-error":
      return subtype === "provider-service-unavailable"
        ? `Gemini provider was temporarily unavailable${suffix}.`
        : `Gemini provider encountered a server-side failure${suffix}.`;
    case "network-or-transport":
      return `Network or transport error while contacting Gemini provider (${subtype}).`;
    case "timeout":
      return subtype === "hung-after-abort"
        ? "Gemini provider blueprint extraction transport remained unsettled after abort grace period."
        : "Gemini provider blueprint extraction request timed out before returning a response.";
    case "cancelled":
      return subtype === "hung-after-abort"
        ? "Gemini provider blueprint extraction transport remained unsettled after caller cancellation."
        : "Gemini provider blueprint extraction request was cancelled after dispatch.";
    case "unknown-provider-failure":
      return subtype === "malformed-error-response"
        ? `Gemini provider returned a malformed error response${suffix}.`
        : `Gemini provider blueprint extraction request failed with an unclassified error${suffix}.`;
  }
}

/**
 * Constructs a guarded, production-compatible Hydrogen `@google/genai` SDK transport for
 * `createGeminiBlueprintExtractor` (`PF-06.2B`).
 *
 * Guarantees:
 * - Pins `vertexai: false`, `apiVersion: "v1beta"`, explicit server-side `apiKey`, explicit
 *   `httpOptions.baseUrl`, single attempt (`retryOptions: { attempts: 1 }`), zero hidden retries,
 *   and zero automatic model substitution.
 * - Requires explicit blueprint live enablement (`liveEnabled: true`) AND single-use,
 *   material-bound `LiveBlueprintExtractionAuthorization` distinct from vision and exam-generation
 *   authorizations.
 * - Re-verifies authoritative persisted structural evidence and outbound request material
 *   fingerprints before reserving or dispatching.
 * - Reserves conservative micro-MYR exposure in SQLite `BEGIN IMMEDIATE` under
 *   `operation_kind = 'blueprint-extraction'` and enforces durable cross-operation transport
 *   exclusion (`vision` <-> `exam-generation` <-> `blueprint-extraction`).
 * - Tracks underlying transport settlement independently of `createGeminiBlueprintExtractor`'s
 *   caller-facing deadline race or `onUsage` callback, settling late responses and failures
 *   atomically with transport release.
 */
export function createGuardedHydrogenBlueprintTransport(
  options: GuardedHydrogenBlueprintTransportOptions,
): GuardedHydrogenBlueprintTransportHandle {
  const liveEnabled = options.liveEnabled;
  const frozenAuthorizationResult = cloneAndFreezeLiveBlueprintExtractionAuthorization(
    options.authorization ?? null,
  );
  const sources = options.sources;
  const trimmedKey = options.apiKey?.trim() ?? "";
  const apiKey = trimmedKey.length > 0 ? trimmedKey : null;
  const modelId = (options.modelId ?? GEMINI_4_HYDROGEN_MODEL_ID).trim();
  const pricing: ProductionModelPricingSpec | null = resolveProductionModelPricing(modelId);
  const usdToMyrRate = options.usdToMyrRate;
  const expenditureGuard = options.expenditureGuard;
  const allocateAttemptId = options.allocateAttemptId ?? randomUUID;
  const baseUrl = validateBaseUrl(options.testEndpointBaseUrl);

  const requestedDeadline = options.maxRequestDeadlineMs ?? GEMINI_BLUEPRINT_DEADLINE_MS;
  if (
    !Number.isSafeInteger(requestedDeadline) ||
    requestedDeadline < 1 ||
    requestedDeadline > GEMINI_BLUEPRINT_DEADLINE_MS
  ) {
    throw new RangeError(
      `maxRequestDeadlineMs must be an integer between 1 and ${GEMINI_BLUEPRINT_DEADLINE_MS}.`,
    );
  }
  const maxRequestDeadlineMs = requestedDeadline;
  const postAbortSettleGraceMs =
    options.postAbortSettleGraceMs ?? DEFAULT_POST_ABORT_SETTLE_GRACE_MS;
  if (!Number.isSafeInteger(postAbortSettleGraceMs) || postAbortSettleGraceMs < 0) {
    throw new RangeError("postAbortSettleGraceMs must be a non-negative integer.");
  }

  const onSettlement = options.onSettlement;
  const onProviderDiagnostic = options.onProviderDiagnostic ?? emitDefaultBlueprintDiagnostic;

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
    readonly rawResponse: RawBlueprintSdkResponseLike;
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

  const runTransport: GeminiBlueprintTransport = async (request) => {
    const rawConfig =
      typeof request === "object" && request !== null && "config" in request
        ? (request as { readonly config?: { readonly abortSignal?: unknown } }).config
        : undefined;
    const callerSignal =
      rawConfig !== undefined &&
      rawConfig !== null &&
      typeof rawConfig === "object" &&
      rawConfig.abortSignal instanceof AbortSignal
        ? rawConfig.abortSignal
        : null;
    if (callerSignal === null) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Blueprint extraction transport requires a valid AbortSignal in request.config.abortSignal.",
      );
    }

    // 1. Validate blueprint extraction configuration, authorization, and guard health BEFORE reserving.
    if (callerSignal.aborted) {
      if (callerSignal.reason === BLUEPRINT_DEADLINE_ABORT_REASON) {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini blueprint extraction request reached its deadline.",
        );
      }
      throw new ServiceError("CANCELLED", "Blueprint extraction was cancelled.");
    }

    if (expenditureGuard.isFaulted()) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        expenditureGuard.getFaultReason() ??
          "Blueprint extraction is halted due to an unresolved accounting fault.",
      );
    }

    if (expenditureGuard.hasActiveLocalDispatch()) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        expenditureGuard.hasActiveLocalTransport()
          ? "An earlier local AI transport is still active; concurrent blueprint extraction dispatch is refused."
          : "Another local AI reservation is already active.",
      );
    }

    if (expenditureGuard.hasAnyDurableActiveTransport()) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Another live AI provider transport is still durably active in SQLite; concurrent blueprint extraction dispatch is refused until observed completion or audited operator recovery.",
      );
    }

    if (!liveEnabled) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Live Gemini blueprint extraction is disabled in server configuration.",
      );
    }

    if (!pricing) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        `Requested model "${modelId}" is not in the verified priced model registry; refusing silent substitution.`,
      );
    }

    if (!frozenAuthorizationResult.ok) {
      throw new ServiceError("PROVIDER_UNAVAILABLE", frozenAuthorizationResult.message);
    }
    const { authorization, bindingSha256 } = frozenAuthorizationResult.snapshot;

    if (sources === undefined) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Authoritative persisted source reader is required to verify live blueprint extraction authorization.",
      );
    }

    if (!apiKey) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Server-side GEMINI_API_KEY is required for live blueprint extraction.",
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
        "Valid operator-configured USD-to-MYR accounting rate is required for live blueprint extraction.",
      );
    }

    if (modelId !== authorization.modelId) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        `Transport model "${modelId}" does not match authorized blueprint pilot model "${authorization.modelId}"; refusing dispatch.`,
      );
    }

    // 2. Recursively validate the complete permitted outbound request structure, reject any unknown
    //    generation-affecting fields, construct an application-owned detached frozen snapshot, and
    //    verify authoritative persisted SQLite structural evidence BEFORE reserving (`PF-06.2B-R3`).
    //    External/in-memory source readers are NEVER substituted when SQLite lacks the row.
    const initialValidated = validateAndFreezeAuthorizedBlueprintOutboundRequest({
      rawRequest: request,
      pinnedModelId: authorization.modelId,
      maxSyncOutputTokens: pricing.maxSyncOutputTokens,
      supportedThinkingLevels: pricing.supportedThinkingLevels,
      authorization,
    });
    const persistedLedgerSourceReader: InstructionalSourceReader = {
      get(sourceId: string) {
        return expenditureGuard.getPersistedSourceDocument(sourceId);
      },
    };
    const initialPersistedAuthority = revalidatePersistedStructuralAuthorityForAuthorization({
      authorization,
      sources: persistedLedgerSourceReader,
    });
    if (
      initialValidated.requestMaterialHash !== initialPersistedAuthority.verifiedRequestMaterialHash
    ) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Outbound blueprint extraction request material does not match authoritative persisted structural source material; refusing dispatch.",
      );
    }

    // 3. Compute conservative ceiling-based reservation (never lowered to fit caps) and verify
    //    against BOTH authorization.maxReservedMicroMyr and shared SQLite ledger limits.
    const projection = projectConservativeEducationalExamExpenditure({
      maxOutputTokens: initialValidated.snapshot.config.maxOutputTokens,
      pricing,
      usdToMyrRate,
    });
    if (projection.reservedMicroMyr > authorization.maxReservedMicroMyr) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        `Conservative reservation (${projection.reservedMicroMyr} micro-MYR) exceeds authorized maximum reservation (${authorization.maxReservedMicroMyr} micro-MYR); refusing dispatch without lowering reservation.`,
      );
    }

    const runId = authorization.runId;
    const attemptId = allocateAttemptId();
    const reservation = expenditureGuard.reserveBeforeDispatch({
      attemptId,
      runId,
      authorizationId: authorization.authorizationId,
      authorizationBindingSha256: bindingSha256,
      requestedModel: modelId,
      promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
      responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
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

    // 4. Optional deterministic staging hook, client preparation, and pre-dispatch cancellation check.
    if (options.beforeDispatchForTest) {
      try {
        await options.beforeDispatchForTest(attemptId, runId);
      } catch {
        releaseBeforeDispatch("refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Blueprint extraction request was aborted before provider dispatch.",
        );
      }
    }

    if (callerSignal.aborted) {
      if (callerSignal.reason === BLUEPRINT_DEADLINE_ABORT_REASON) {
        releaseBeforeDispatch("refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini blueprint extraction request reached its deadline.",
        );
      }
      releaseBeforeDispatch("cancelled-before-dispatch");
      throw new ServiceError("CANCELLED", "Blueprint extraction was cancelled.");
    }

    let sdkClient: GoogleGenAI | null = null;
    if (!options.transportOverrideForTest) {
      try {
        sdkClient = getOrCreateClient();
      } catch {
        releaseBeforeDispatch("refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Failed to initialize Gemini SDK client before blueprint extraction dispatch.",
        );
      }
    }

    // 5. Synchronous final outbound snapshot validation followed by ONE atomic SQLite
    //    `BEGIN IMMEDIATE` transaction that verifies authoritative persisted structural source
    //    evidence AND claims exclusive dispatch ownership (`PF-06.2B-R2`).
    //    Zero awaits occur between final outbound snapshot validation, atomic dispatch commitment,
    //    and SDK invocation, and no SQLite transaction is ever held open across provider I/O.
    let finalValidated: ValidatedAuthorizedBlueprintOutboundSnapshot;
    try {
      finalValidated = validateAndFreezeAuthorizedBlueprintOutboundRequest({
        rawRequest: request,
        pinnedModelId: authorization.modelId,
        maxSyncOutputTokens: pricing.maxSyncOutputTokens,
        supportedThinkingLevels: pricing.supportedThinkingLevels,
        authorization,
      });
      if (finalValidated.requestMaterialHash !== initialValidated.requestMaterialHash) {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Outbound blueprint extraction request material changed after reservation; refusing dispatch.",
        );
      }
    } catch (error) {
      releaseBeforeDispatch("refused-before-dispatch");
      if (error instanceof ServiceError) {
        throw error;
      }
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Blueprint extraction authorization re-verification failed before provider dispatch.",
        { cause: error },
      );
    }

    const finalSnapshot = finalValidated.snapshot;

    if (callerSignal.aborted) {
      if (callerSignal.reason === BLUEPRINT_DEADLINE_ABORT_REASON) {
        releaseBeforeDispatch("refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini blueprint extraction request reached its deadline.",
        );
      }
      releaseBeforeDispatch("cancelled-before-dispatch");
      throw new ServiceError("CANCELLED", "Blueprint extraction was cancelled.");
    }

    // Atomically inside ONE SQLite `BEGIN IMMEDIATE` transaction:
    // 1. Revalidate durable faults, single-use authorization consumption, cross-operation
    //    active-transport exclusion, UTC month rollover, persisted monthly ceiling, and run limits.
    // 2. Read authoritative persisted structural evidence directly from the active transaction and
    //    verify source identity, evidence fingerprint, and exact outbound request material match.
    // 3. Stamp `dispatched_at` + `transport_state = 'active'` and commit atomically before I/O.
    const dispatchClaim = expenditureGuard.claimDispatch(attemptId, {
      trackTransport: true,
      expectedAuthorizationId: authorization.authorizationId,
      expectedAuthorizationBindingSha256: bindingSha256,
      verifyAuthorityInTx: (tx) => {
        let storageError: unknown = null;
        // Unconditional persisted-source authority invariant (`PF-06.2B-R3`):
        // authoritative structural evidence MUST come exclusively from SQLite inside this
        // `BEGIN IMMEDIATE` claim transaction, with zero fallback to external or cached readers.
        const txSourceReader: InstructionalSourceReader = {
          get(sourceId: string) {
            try {
              return tx.getPersistedSourceDocument(sourceId);
            } catch (error) {
              storageError = error;
              throw error;
            }
          },
        };
        try {
          const finalPersistedAuthority = revalidatePersistedStructuralAuthorityForAuthorization({
            authorization,
            sources: txSourceReader,
          });
          if (
            finalValidated.requestMaterialHash !==
            finalPersistedAuthority.verifiedRequestMaterialHash
          ) {
            return {
              ok: false,
              message:
                "Outbound blueprint extraction request material no longer matches authoritative persisted structural source material; refusing dispatch.",
            };
          }
          return { ok: true };
        } catch (error) {
          if (storageError !== null) {
            // Propagate raw SQLite / storage failures so the transaction rolls back fail-closed
            // as ACCOUNTING_UNCERTAIN rather than masking a database fault as source refusal.
            throw storageError;
          }
          if (error instanceof ServiceError) {
            return { ok: false, message: error.message };
          }
          throw error;
        }
      },
    });
    if (!dispatchClaim.ok) {
      if (dispatchClaim.record !== null) {
        notifySettlement(dispatchClaim.record);
      }
      throw new ServiceError("PROVIDER_UNAVAILABLE", dispatchClaim.message);
    }

    // 6. Execute ONE SDK request strictly from the application-owned, detached, deeply frozen
    //    `finalSnapshot` while never holding a SQLite transaction open.
    const requestedTimeout = finalSnapshot.config.httpOptions.timeout ?? maxRequestDeadlineMs;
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
      if (callerSignal.reason === BLUEPRINT_DEADLINE_ABORT_REASON) {
        timedOutLocally = true;
        combinedController.abort(
          new Error(`Blueprint extraction request exceeded ${effectiveDeadlineMs}ms deadline.`),
        );
        return;
      }
      cancelledByCaller = true;
      combinedController.abort(new Error("Caller cancelled blueprint extraction request."));
    };
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }

    const deadlineTimer = setTimeout(() => {
      timedOutLocally = true;
      combinedController.abort(
        new Error(`Blueprint extraction request exceeded ${effectiveDeadlineMs}ms deadline.`),
      );
    }, effectiveDeadlineMs);
    deadlineTimer.unref();

    let underlyingSettled = false;
    let rawResponse: RawBlueprintSdkResponseLike | null = null;
    let dispatchError: unknown = null;
    let hungAfterAbort = false;

    const detachedSdkConfig = {
      systemInstruction: finalSnapshot.config.systemInstruction,
      responseMimeType: finalSnapshot.config.responseMimeType,
      responseJsonSchema: structuredClone(finalSnapshot.config.responseJsonSchema),
      candidateCount: finalSnapshot.config.candidateCount,
      maxOutputTokens: finalSnapshot.config.maxOutputTokens,
      thinkingConfig: {
        thinkingLevel: finalSnapshot.config.thinkingConfig.thinkingLevel,
      },
      abortSignal: combinedController.signal,
      httpOptions: {
        timeout: effectiveDeadlineMs,
        retryOptions: { attempts: 1 as const },
      },
    };

    const underlyingPromise: Promise<unknown> = (async () => {
      if (options.transportOverrideForTest) {
        return await options.transportOverrideForTest({
          request: {
            model: finalSnapshot.model,
            contents: finalSnapshot.contents,
            config: detachedSdkConfig,
          } as Parameters<GeminiBlueprintTransport>[0],
          abortSignal: combinedController.signal,
          timeoutMs: effectiveDeadlineMs,
        });
      }
      return await sdkClient!.models.generateContent({
        model: finalSnapshot.model,
        contents: finalSnapshot.contents,
        config: detachedSdkConfig,
      });
    })();

    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const postAbortGuardPromise = new Promise<"HUNG_AFTER_ABORT">((resolve) => {
      const startGrace = (): void => {
        graceTimer = setTimeout(() => {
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

    // Decoupled durable transport lifecycle: NEVER release SQLite `transport_state = 'active'`
    // merely because a caller deadline or abort grace expired. Release durable + local transport
    // ownership ONLY after `underlyingOutcomePromise` authoritatively settles AND financial
    // settlement / late usage reconciliation has been durably persisted in SQLite.
    const underlyingOutcomePromise = underlyingPromise.then(
      (value) => {
        underlyingSettled = true;
        return { kind: "resolved" as const, value };
      },
      (error) => {
        underlyingSettled = true;
        return { kind: "rejected" as const, error };
      },
    );

    try {
      const outcome = await Promise.race([
        underlyingOutcomePromise,
        postAbortGuardPromise.then(() => ({ kind: "hung" as const })),
      ]);

      if (outcome.kind === "resolved") {
        rawResponse = outcome.value as RawBlueprintSdkResponseLike;
      } else if (outcome.kind === "rejected") {
        dispatchError = outcome.error;
      } else {
        hungAfterAbort = true;
      }
    } finally {
      clearTimeout(deadlineTimer);
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
      }
      callerSignal.removeEventListener("abort", onCallerAbort);
    }

    const completedAtMs = performance.now();
    const durationMs = Number((completedAtMs - startedAtMs).toFixed(2));
    const callerCancelled =
      cancelledByCaller ||
      (callerSignal.aborted && callerSignal.reason !== BLUEPRINT_DEADLINE_ABORT_REASON);
    const deadlineExceeded =
      timedOutLocally ||
      (callerSignal.aborted && callerSignal.reason === BLUEPRINT_DEADLINE_ABORT_REASON) ||
      completedAtMs >= deadlineAtMs;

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
          regionId: "blueprint-extraction",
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

      let settled: SettleBlueprintExtractionExecutionResult;
      if (hungAfterAbort) {
        settled = expenditureGuard.settleAttempt({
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
        // Keep SQLite `transport_state = 'active'` and local transport lock HELD until the
        // underlying SDK request genuinely completes AND durable late usage reconciliation
        // commits atomically with transport release.
        const lateCompletionPromise = underlyingOutcomePromise.then((lateOutcome) => {
          if (
            lateOutcome.kind === "resolved" &&
            typeof lateOutcome.value === "object" &&
            lateOutcome.value !== null
          ) {
            try {
              const lateEval = evaluateResponseAccounting({
                rawResponse: lateOutcome.value as RawBlueprintSdkResponseLike,
                pricingSpec: pricing,
                fxRate: usdToMyrRate,
                reservedMicroMyr: projection.reservedMicroMyr,
                isLate: true,
                callerCancelled,
              });
              const lateSettled = expenditureGuard.settleLateCompletionAndCompleteTransport({
                attemptId,
                ...lateEval.settlement,
              });
              if (lateSettled.ok) {
                notifySettlement(lateSettled.record);
              } else {
                emitBlueprintDiagnosticSafely(
                  {
                    event: "blueprint-extraction-provider-failure",
                    timestamp: new Date().toISOString(),
                    attemptId,
                    runId,
                    providerName: "@google/genai",
                    requestedModel: modelId,
                    failureCategory: "unknown-provider-failure",
                    httpStatus: null,
                    failureSubtype: "none",
                    dispatchDurationMs: durationMs,
                    safeSummary:
                      "Late blueprint provider usage was observed locally but failed to persist in SQLite; prior reservation and durable active-transport exclusion remain retained fail-closed pending reconciliation retry or audited recovery.",
                  },
                  onProviderDiagnostic,
                  apiKey,
                );
              }
            } catch {
              expenditureGuard.latchAccountingFault(
                "Unexpected error while reconciling late blueprint provider response; durable transport exclusion retained and accounting halted fail-closed.",
              );
            }
            return;
          }

          const lateRejectionSettled = expenditureGuard.settleLateCompletionAndCompleteTransport({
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
            outcomeCategory: callerCancelled ? "cancelled-after-dispatch" : "timeout",
          });
          if (lateRejectionSettled.ok) {
            notifySettlement(lateRejectionSettled.record);
          } else {
            emitBlueprintDiagnosticSafely(
              {
                event: "blueprint-extraction-provider-failure",
                timestamp: new Date().toISOString(),
                attemptId,
                runId,
                providerName: "@google/genai",
                requestedModel: modelId,
                failureCategory: "unknown-provider-failure",
                httpStatus: null,
                failureSubtype: "none",
                dispatchDurationMs: durationMs,
                safeSummary:
                  "Late blueprint provider termination failed to persist conservative settlement in SQLite; prior reservation and durable active-transport exclusion remain retained fail-closed pending reconciliation retry or audited recovery.",
              },
              onProviderDiagnostic,
              apiKey,
            );
          }
        });
        trackPendingOperation(lateCompletionPromise);
      } else {
        settled = expenditureGuard.settleAttemptAndCompleteTransport({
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
      }

      if (classified !== null) {
        emitBlueprintDiagnosticSafely(
          {
            event: "blueprint-extraction-provider-failure",
            timestamp: classified.diagnostic.timestamp,
            attemptId,
            runId,
            providerName: "@google/genai",
            requestedModel: modelId,
            failureCategory: classified.failureCategory,
            httpStatus: classified.httpStatus,
            failureSubtype: classified.failureSubtype,
            dispatchDurationMs: durationMs,
            safeSummary: buildBlueprintSafeSummary(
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
        throw new ServiceError("CANCELLED", "Blueprint extraction was cancelled.");
      }
      if (deadlineExceeded || classified?.failureCategory === "timeout") {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini blueprint extraction request reached its deadline.",
        );
      }
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        classified !== null
          ? buildBlueprintSafeSummary(
              classified.failureCategory,
              classified.failureSubtype,
              classified.httpStatus,
            )
          : "The Gemini blueprint extraction request failed.",
      );
    }

    // 8. Provider returned a response (underlying transport has authoritatively completed): evaluate
    //    model attribution & usage, and atomically commit financial accounting + transport completion
    //    inside one SQLite transaction independently of downstream blueprint validation.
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

      const settled = expenditureGuard.settleAttemptAndCompleteTransport({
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
          "Gemini returned unrepresentable blueprint extraction usage metadata; conservative reservation retained and accounting halted pending operator reconciliation.",
        );
      }

      if (callerCancelled) {
        emitBlueprintDiagnosticSafely(
          {
            event: "blueprint-extraction-provider-failure",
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
              "Blueprint extraction was cancelled after dispatch; late provider response was discarded while usage accounting settled independently.",
          },
          onProviderDiagnostic,
          apiKey,
        );
        throw new ServiceError("CANCELLED", "Blueprint extraction was cancelled.");
      }

      if (deadlineExceeded) {
        emitBlueprintDiagnosticSafely(
          {
            event: "blueprint-extraction-provider-failure",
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
              "Blueprint extraction exceeded its deadline; late provider response was discarded while usage accounting settled independently.",
          },
          onProviderDiagnostic,
          apiKey,
        );
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini blueprint extraction request reached its deadline.",
        );
      }

      if (evaluated.modelVersionUnrecognized) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "Gemini returned an unrecognized or mismatched model version; blueprint extraction rejected and conservative reservation retained.",
        );
      }

      return rawResponse as GenerateContentResponse as GeminiBlueprintTransportResponse;
    } catch (error) {
      if (error instanceof ServiceError) {
        throw error;
      }
      const safeFaultMsg =
        "Unexpected error while settling blueprint extraction response; conservative reservation retained and accounting halted fail-closed.";
      const fallback = expenditureGuard.settleAttemptAndCompleteTransport({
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

  const transport: GeminiBlueprintTransport = (request) => {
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
    retryPendingSettlement: (attemptId: string) =>
      expenditureGuard.retryPendingSettlement(attemptId),
    getPendingSettlementSummary: (attemptId: string) =>
      expenditureGuard.getPendingSettlementSummary(attemptId),
    whenIdle: async () => {
      while (pendingOperations.size > 0) {
        await Promise.allSettled([...pendingOperations]);
      }
    },
  };
}
