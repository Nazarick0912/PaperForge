import { createGeminiDeveloperClient } from "./gemini-client.js";
import { evaluateGeminiResponseAccounting, type RawGeminiSdkResponseLike } from "./gemini-usage.js";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { GoogleGenAI, GenerateContentResponse } from "@google/genai";
import { sanitizeVisionSecrets } from "../../config/env.js";
import type {
  UsageAttemptRecord,
  UsageOutcomeCategory,
} from "../../infrastructure/database/usage-ledger.js";
import { OFFICIAL_GEMINI_API_BASE_URL } from "../documents/vision/gemini-provider.js";
import {
  GEMINI_4_HYDROGEN_MODEL_ID,
  projectConservativeEducationalExamExpenditure,
  resolveProductionModelPricing,
  type ProductionModelPricingSpec,
} from "../documents/vision/pricing.js";
import {
  classifyProviderDispatchFailure,
  type VisionProviderFailureCategory,
  type VisionProviderFailureSubtype,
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

export type { LiveEducationalExamAuthorization };

const DEFAULT_POST_ABORT_SETTLE_GRACE_MS = 2_000;
const EDUCATIONAL_DIAGNOSTIC_LOG_PREFIX = "[paperforge:exam-ai-diagnostic]" as const;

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
    client = createGeminiDeveloperClient(apiKey, baseUrl);
    return client;
  }

  function notifySettlement(record: UsageAttemptRecord): void {
    try {
      onSettlement?.(record);
    } catch {
      // Observers must never break settled accounting state.
    }
  }

  const runTransport: GeminiExamTransport = async (request) => {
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
      releaseBeforeDispatch("refused-before-dispatch");
      if (error instanceof ServiceError) {
        throw error;
      }
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Educational examination authorization re-verification failed before provider dispatch.",
        { cause: error },
      );
    }

    const finalSnapshot = finalValidated.snapshot;

    if (callerSignal.aborted) {
      releaseBeforeDispatch("cancelled-before-dispatch");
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
    let rawResponse: RawGeminiSdkResponseLike | null = null;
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
          } as Parameters<GeminiExamTransport>[0],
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

    // Decoupled durable transport lifecycle (OBS-54-03): NEVER transition SQLite `transport_state`
    // out of `'active'` merely because a deadline or abort grace expired. Release durable + local
    // transport ownership ONLY after `underlyingOutcomePromise` has authoritatively settled AND
    // financial settlement / late usage reconciliation has been durably persisted.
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
        rawResponse = outcome.value as RawGeminiSdkResponseLike;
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

      let settled: SettleEducationalExamExecutionResult;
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
        // commits atomically with transport release. If SQLite rejects late reconciliation,
        // NEVER release durable or local transport ownership.
        const lateCompletionPromise = underlyingOutcomePromise.then((lateOutcome) => {
          if (
            lateOutcome.kind === "resolved" &&
            typeof lateOutcome.value === "object" &&
            lateOutcome.value !== null
          ) {
            try {
              const lateEval = evaluateGeminiResponseAccounting({
                modelId,
                rawResponse: lateOutcome.value as RawGeminiSdkResponseLike,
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
                emitEducationalDiagnosticSafely(
                  {
                    event: "educational-exam-provider-failure",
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
                      "Late provider usage was observed locally but failed to persist in SQLite; prior reservation and durable active-transport exclusion remain retained fail-closed pending reconciliation retry or audited recovery.",
                  },
                  onProviderDiagnostic,
                  apiKey,
                );
              }
            } catch {
              expenditureGuard.latchAccountingFault(
                "Unexpected error while reconciling late educational provider response; durable transport exclusion retained and accounting halted fail-closed.",
              );
            }
            return;
          }

          // Underlying hung request finished without a usable response object (e.g., late network
          // abort/rejection): atomically transition to conservative `timeout` / `cancelled-after-dispatch`
          // + `transport_state = 'completed'` independently of whether the interim write succeeded.
          // If SQLite write fails, durable `transport_state = 'active'` remains retained fail-closed.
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
            emitEducationalDiagnosticSafely(
              {
                event: "educational-exam-provider-failure",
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
                  "Late educational provider termination failed to persist conservative settlement in SQLite; prior reservation and durable active-transport exclusion remain retained fail-closed pending reconciliation retry or audited recovery.",
              },
              onProviderDiagnostic,
              apiKey,
            );
          }
        });
        trackPendingOperation(lateCompletionPromise);
      } else {
        // Underlying SDK promise has authoritatively settled with error/no-response: commit
        // conservative settlement AND transport completion atomically. On SQLite failure, durable
        // and local transport ownership remain HELD fail-closed.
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

    // 8. Provider returned a response (underlying transport has authoritatively completed): evaluate
    //    model attribution & usage, and atomically commit financial accounting + transport completion
    //    inside one SQLite transaction independently of educational output validation.
    try {
      const isLate = callerCancelled || deadlineExceeded;
      const evaluated = evaluateGeminiResponseAccounting({
        modelId,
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
        // NEVER release durable or local transport ownership when accounting persistence failed.
        // Shared cross-operation admission/dispatch exclusion relies directly on durable
        // `transport_state = 'active'` committed before dispatch — no fallback write is required
        // to keep educational and visual operations safely blocked across connections and restarts.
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
