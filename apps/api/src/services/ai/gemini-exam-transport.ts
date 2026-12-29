import { createGeminiDeveloperClient } from "./gemini-client.js";
import { randomUUID } from "node:crypto";
import type { GoogleGenAI, GenerateContentResponse } from "@google/genai";
import type { UsageAttemptRecord } from "../../infrastructure/database/usage-ledger.js";
import {
  GEMINI_4_HYDROGEN_MODEL_ID,
  projectConservativeEducationalExamExpenditure,
  resolveProductionModelPricing,
  type ProductionModelPricingSpec,
} from "../documents/vision/pricing.js";
import type {
  VisionProviderFailureCategory,
  VisionProviderFailureSubtype,
} from "../documents/vision/provider-diagnostics.js";
import { ServiceError } from "../errors.js";
import type {
  EducationalExamExpenditureGuard,
  PendingExamSettlementSummary,
  SettleEducationalExamExecutionResult,
} from "./exam-accounting.js";
import {
  cloneAndFreezeLiveEducationalExamAuthorization,
  revalidatePersistedExamEvidenceForAuthorization,
  validateAndFreezeAuthorizedExamOutboundRequest,
  type LiveEducationalExamAuthorization,
  type ValidatedAuthorizedExamOutboundSnapshot,
} from "./exam-authorization.js";
import type { InstructionalSourceReader } from "./evidence.js";
import { GEMINI_EXAM_PROMPT_VERSION } from "./gemini-exam-prompt.js";
import { GEMINI_EXAM_SCHEMA_VERSION } from "./gemini-exam-response.js";
import {
  GEMINI_EXAM_DEADLINE_MS,
  type GeminiExamTransport,
  type GeminiExamTransportResponse,
} from "./gemini-exam.js";
import {
  createGeminiTransportLifecycle,
  readCallerAbortSignal,
  resolveGeminiTransportBaseUrl,
  type GeminiTransportDiagnostic,
  type GeminiTransportProfile,
} from "./gemini-transport-lifecycle.js";

export type { LiveEducationalExamAuthorization };

const EDUCATIONAL_DIAGNOSTIC_LOG_PREFIX = "[paperforge:exam-ai-diagnostic]" as const;

export type EducationalExamProviderDiagnostic =
  GeminiTransportDiagnostic<"educational-exam-provider-failure">;

export type EducationalExamProviderDiagnosticSink = (
  diagnostic: EducationalExamProviderDiagnostic,
) => void;

export interface GuardedHydrogenExamTransportOptions {
  /** Must be explicitly true (mapped from AI_PROVIDER="gemini" + PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=true). */
  readonly liveEnabled: boolean;
  /**
   * Explicit single-use, material-bound operator authorization distinct from vision authorization.
   * Deep-cloned and frozen at construction time so subsequent mutation cannot alter dispatch bounds.
   */
  readonly authorization?: LiveEducationalExamAuthorization | null;
  /** Authoritative persisted instructional source reader used to re-verify evidence before dispatch. */
  readonly sources?: InstructionalSourceReader;
  /** Explicit server-side Gemini Developer API key (never reads ambient env vars). */
  readonly apiKey?: string | null;
  /** Pinned priced model identifier (defaults to `gemini-4-hydrogen`; unpriced models are refused). */
  readonly modelId?: string;
  /** Explicit operator-configured USD-to-MYR accounting rate (0.01..1000). */
  readonly usdToMyrRate?: number;
  /** Shared transactional SQLite-backed educational expenditure guard. */
  readonly expenditureGuard: EducationalExamExpenditureGuard;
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
  /** Owner-qualified, idempotent retry for any failed durable settlement without re-dispatching. */
  readonly retryPendingSettlement: (attemptId: string) => SettleEducationalExamExecutionResult;
  /** Inspects any known usage retained in memory only because durable SQLite persistence failed. */
  readonly getPendingSettlementSummary: (attemptId: string) => PendingExamSettlementSummary | null;
  /** Resolves once any background post-abort transport settlement completes (useful for deterministic tests). */
  readonly whenIdle: () => Promise<void>;
}

function emitDefaultEducationalDiagnostic(diagnostic: EducationalExamProviderDiagnostic): void {
  process.stderr.write(`${EDUCATIONAL_DIAGNOSTIC_LOG_PREFIX} ${JSON.stringify(diagnostic)}\n`);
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

const EXAM_TRANSPORT_PROFILE: GeminiTransportProfile<"educational-exam-provider-failure"> = {
  failureEvent: "educational-exam-provider-failure",
  regionId: "exam-generation",
  // Every caller abort is a cancellation. Only this transport's own timer reports a deadline.
  isCallerDeadline: () => false,
  buildSafeSummary: buildEducationalSafeSummary,
  messages: {
    callerAbort: "Caller cancelled educational examination request.",
    deadlineAbort: (deadlineMs) =>
      `Educational examination request exceeded ${deadlineMs}ms deadline.`,
    cancelled: "Educational generation was cancelled.",
    deadlineReached: "The Gemini exam request reached its deadline.",
    requestFailed: "The Gemini exam request failed.",
    cancelledResponseDiscarded:
      "Educational generation was cancelled after dispatch; late provider response was discarded while usage accounting settled independently.",
    lateResponseDiscarded:
      "Educational generation exceeded its deadline; late provider response was discarded while usage accounting settled independently.",
    lateUsageNotPersisted:
      "Late provider usage was observed locally but failed to persist in SQLite; prior reservation and durable active-transport exclusion remain retained fail-closed pending reconciliation retry or audited recovery.",
    lateTerminationNotPersisted:
      "Late educational provider termination failed to persist conservative settlement in SQLite; prior reservation and durable active-transport exclusion remain retained fail-closed pending reconciliation retry or audited recovery.",
    lateReconciliationFault:
      "Unexpected error while reconciling late educational provider response; durable transport exclusion retained and accounting halted fail-closed.",
    unrepresentableUsage:
      "Gemini returned unrepresentable usage metadata; conservative reservation retained and accounting halted pending operator reconciliation.",
    unrecognizedModelVersion:
      "Gemini returned an unrecognized or mismatched model version; examination rejected and conservative reservation retained.",
    settlementFault:
      "Unexpected error while settling educational examination response; conservative reservation retained and accounting halted fail-closed.",
  },
};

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
  const frozenAuthorizationResult = cloneAndFreezeLiveEducationalExamAuthorization(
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
  const baseUrl = resolveGeminiTransportBaseUrl(options.testEndpointBaseUrl);
  const lifecycle = createGeminiTransportLifecycle({
    profile: EXAM_TRANSPORT_PROFILE,
    expenditureGuard,
    modelId,
    apiKey,
    deadlineCeilingMs: GEMINI_EXAM_DEADLINE_MS,
    maxRequestDeadlineMs: options.maxRequestDeadlineMs,
    postAbortSettleGraceMs: options.postAbortSettleGraceMs,
    onSettlement: options.onSettlement,
    onProviderDiagnostic: options.onProviderDiagnostic ?? emitDefaultEducationalDiagnostic,
  });

  let client: GoogleGenAI | null = null;
  let lastAttemptId: string | null = null;
  let lastRunId: string | null = null;

  const runTransport: GeminiExamTransport = async (request) => {
    const callerSignal = readCallerAbortSignal(request);
    if (callerSignal === null) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Educational examination transport requires a valid AbortSignal in request.config.abortSignal.",
      );
    }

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
        expenditureGuard.hasActiveLocalTransport()
          ? "An earlier educational examination transport is still active; concurrent dispatch is refused."
          : "Another local educational examination attempt is already active.",
      );
    }

    const activeDurableConflict = expenditureGuard.describeAnyDurableActiveTransportConflict();
    if (activeDurableConflict !== null) {
      throw new ServiceError("PROVIDER_UNAVAILABLE", activeDurableConflict);
    }

    if (!liveEnabled) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Live Gemini educational examination generation is disabled in server configuration.",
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
        "Authoritative persisted instructional source reader is required to verify live educational pilot authorization.",
      );
    }

    if (!apiKey) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Server-side GEMINI_API_KEY is required for live educational examination generation.",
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

    // 2. Recursively validate the complete permitted outbound request structure, reject unknown
    //    generation-affecting fields, construct an application-owned detached frozen snapshot, and
    //    re-verify authoritative persisted SQLite instructional evidence BEFORE reserving.
    if (modelId !== authorization.modelId) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        `Transport model "${modelId}" does not match authorized pilot model "${authorization.modelId}"; refusing dispatch.`,
      );
    }
    const initialValidated = validateAndFreezeAuthorizedExamOutboundRequest({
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
    revalidatePersistedExamEvidenceForAuthorization({
      authorization,
      sources: persistedLedgerSourceReader,
    });

    // 3. Compute conservative ceiling-based reservation (never lowered to fit caps) and verify
    //    against BOTH the pilot authorization maxReservedMicroMyr and shared SQLite ledger limits.
    const projection = projectConservativeEducationalExamExpenditure({
      maxOutputTokens: initialValidated.snapshot.config.maxOutputTokens,
      pricing,
      usdToMyrRate,
    });
    if (projection.reservedMicroMyr > authorization.maxReservedMicroMyr) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        `Conservative reservation (${projection.reservedMicroMyr} micro-MYR) exceeds authorized pilot maximum reservation (${authorization.maxReservedMicroMyr} micro-MYR); refusing dispatch without lowering reservation.`,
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

    // 4. Optional deterministic test hook, client preparation, and pre-dispatch cancellation check.
    if (options.beforeDispatchForTest) {
      try {
        await options.beforeDispatchForTest(attemptId, runId);
      } catch {
        lifecycle.releaseBeforeDispatch(attemptId, "refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Educational examination request was aborted before provider dispatch.",
        );
      }
    }

    if (callerSignal.aborted) {
      lifecycle.releaseBeforeDispatch(attemptId, "cancelled-before-dispatch");
      throw new ServiceError("CANCELLED", "Educational generation was cancelled.");
    }

    let sdkClient: GoogleGenAI | null = null;
    if (!options.transportOverrideForTest) {
      try {
        client ??= createGeminiDeveloperClient(apiKey, baseUrl);
        sdkClient = client;
      } catch {
        lifecycle.releaseBeforeDispatch(attemptId, "refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Failed to initialize Gemini SDK client before provider dispatch.",
        );
      }
    }

    // 5. Synchronous final outbound snapshot validation followed by ONE atomic SQLite
    //    `BEGIN IMMEDIATE` transaction that re-verifies authoritative persisted SQLite
    //    instructional evidence AND claims exclusive dispatch ownership (`PF-06.4C.2`).
    //    Zero awaits occur between final snapshot validation, dispatch commitment, and SDK I/O.
    let finalValidated: ValidatedAuthorizedExamOutboundSnapshot;
    try {
      finalValidated = validateAndFreezeAuthorizedExamOutboundRequest({
        rawRequest: request,
        pinnedModelId: authorization.modelId,
        maxSyncOutputTokens: pricing.maxSyncOutputTokens,
        supportedThinkingLevels: pricing.supportedThinkingLevels,
        authorization,
      });
      if (finalValidated.requestMaterialHash !== initialValidated.requestMaterialHash) {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Outbound examination request material changed after reservation; refusing dispatch.",
        );
      }
    } catch (error) {
      lifecycle.releaseBeforeDispatch(attemptId, "refused-before-dispatch");
      if (error instanceof ServiceError) {
        throw error;
      }
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Educational examination authorization re-verification failed before provider dispatch.",
        { cause: error },
      );
    }

    if (callerSignal.aborted) {
      lifecycle.releaseBeforeDispatch(attemptId, "cancelled-before-dispatch");
      throw new ServiceError("CANCELLED", "Educational generation was cancelled.");
    }

    const dispatchClaim = expenditureGuard.claimDispatch(attemptId, {
      trackTransport: true,
      expectedAuthorizationId: authorization.authorizationId,
      expectedAuthorizationBindingSha256: bindingSha256,
      verifyAuthorityInTx: (tx) => {
        let storageError: unknown = null;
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
          revalidatePersistedExamEvidenceForAuthorization({
            authorization,
            sources: txSourceReader,
          });
          return { ok: true };
        } catch (error) {
          if (storageError !== null) {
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
        lifecycle.notifySettlement(dispatchClaim.record);
      }
      throw new ServiceError("PROVIDER_UNAVAILABLE", dispatchClaim.message);
    }

    // 6. Execute ONE SDK request strictly from the application-owned, detached, deeply frozen
    //    final snapshot. Nothing may be awaited between the claim above and this call.
    const rawResponse = await lifecycle.dispatchAndSettle({
      attemptId,
      runId,
      callerSignal,
      snapshot: finalValidated.snapshot,
      pricing,
      usdToMyrRate,
      reservedMicroMyr: projection.reservedMicroMyr,
      send: (detachedRequest) =>
        options.transportOverrideForTest
          ? options.transportOverrideForTest({
              request: detachedRequest as Parameters<GeminiExamTransport>[0],
              abortSignal: detachedRequest.config.abortSignal,
              timeoutMs: detachedRequest.config.httpOptions.timeout,
            })
          : sdkClient!.models.generateContent(detachedRequest),
    });
    return rawResponse as GenerateContentResponse as GeminiExamTransportResponse;
  };

  const transport: GeminiExamTransport = (request) => lifecycle.track(runTransport(request));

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
    whenIdle: lifecycle.whenIdle,
  };
}
