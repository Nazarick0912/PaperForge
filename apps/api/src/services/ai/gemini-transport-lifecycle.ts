import { performance } from "node:perf_hooks";
import { sanitizeVisionSecrets } from "../../config/env.js";
import type {
  UsageAttemptRecord,
  UsageOperationKind,
  UsageOutcomeCategory,
} from "../../infrastructure/database/usage-ledger.js";
import { OFFICIAL_GEMINI_API_BASE_URL } from "../documents/vision/gemini-provider.js";
import type { ProductionModelPricingSpec } from "../documents/vision/pricing.js";
import {
  classifyProviderDispatchFailure,
  type VisionProviderFailureCategory,
  type VisionProviderFailureSubtype,
} from "../documents/vision/provider-diagnostics.js";
import { ServiceError } from "../errors.js";
import type { FrozenAuthorizedBlueprintOutboundRequest } from "./blueprint-authorization.js";
import type {
  EducationalExpenditureGuard,
  SettleEducationalExecutionResult,
} from "./educational-accounting.js";
import type { FrozenAuthorizedExamOutboundRequest } from "./exam-authorization.js";
import { evaluateGeminiResponseAccounting, type RawGeminiSdkResponseLike } from "./gemini-usage.js";

const DEFAULT_POST_ABORT_SETTLE_GRACE_MS = 2_000;

/** Conservative settlement for a dispatched attempt whose usage was never observed. */
const UNOBSERVED_USAGE = {
  accountingState: "unknown-potentially-chargeable",
  returnedModelVersion: null,
  inputTokenCount: null,
  cachedInputTokenCount: null,
  outputTokenCount: null,
  thinkingTokenCount: null,
  totalTokenCount: null,
  modalityDetails: null,
  knownLowerBoundMicroMyr: 0,
} as const;

export interface GeminiTransportDiagnostic<Event extends string> {
  readonly event: Event;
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

/** Wording and abort interpretation that differ between guarded Gemini operations. */
export interface GeminiTransportProfile<Event extends string> {
  readonly failureEvent: Event;
  readonly regionId: string;
  /** True when an aborted caller signal means the caller's own deadline expired, not a cancellation. */
  readonly isCallerDeadline: (abortedSignal: AbortSignal) => boolean;
  readonly buildSafeSummary: (
    category: VisionProviderFailureCategory,
    subtype: VisionProviderFailureSubtype,
    httpStatus: number | null,
  ) => string;
  readonly messages: {
    readonly callerAbort: string;
    readonly deadlineAbort: (deadlineMs: number) => string;
    readonly cancelled: string;
    readonly deadlineReached: string;
    readonly requestFailed: string;
    readonly cancelledResponseDiscarded: string;
    readonly lateResponseDiscarded: string;
    readonly lateUsageNotPersisted: string;
    readonly lateTerminationNotPersisted: string;
    readonly lateReconciliationFault: string;
    readonly unrepresentableUsage: string;
    readonly unrecognizedModelVersion: string;
    readonly settlementFault: string;
  };
}

type SettlementGuard = Pick<
  EducationalExpenditureGuard<Exclude<UsageOperationKind, "vision">>,
  | "settleAttempt"
  | "settleAttemptAndCompleteTransport"
  | "settleLateCompletionAndCompleteTransport"
  | "latchAccountingFault"
>;

interface GeminiTransportLifecycleOptions<Event extends string> {
  readonly profile: GeminiTransportProfile<Event>;
  readonly expenditureGuard: SettlementGuard;
  readonly modelId: string;
  readonly apiKey: string | null;
  readonly deadlineCeilingMs: number;
  readonly maxRequestDeadlineMs: number | undefined;
  readonly postAbortSettleGraceMs: number | undefined;
  readonly onSettlement: ((record: UsageAttemptRecord) => void) | undefined;
  readonly onProviderDiagnostic: (diagnostic: GeminiTransportDiagnostic<Event>) => void;
}

type DetachedGeminiRequest = ReturnType<typeof buildDetachedRequest>;

interface ClaimedGeminiAttempt {
  readonly attemptId: string;
  readonly runId: string;
  readonly callerSignal: AbortSignal;
  readonly snapshot: FrozenAuthorizedExamOutboundRequest | FrozenAuthorizedBlueprintOutboundRequest;
  readonly pricing: ProductionModelPricingSpec;
  readonly usdToMyrRate: number;
  readonly reservedMicroMyr: number;
  readonly send: (request: DetachedGeminiRequest) => Promise<unknown>;
}

export function resolveGeminiTransportBaseUrl(testEndpointBaseUrl: string | undefined): string {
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

export function readCallerAbortSignal(request: unknown): AbortSignal | null {
  const config =
    typeof request === "object" && request !== null && "config" in request
      ? request.config
      : undefined;
  return typeof config === "object" &&
    config !== null &&
    "abortSignal" in config &&
    config.abortSignal instanceof AbortSignal
    ? config.abortSignal
    : null;
}

function buildDetachedRequest(
  snapshot: ClaimedGeminiAttempt["snapshot"],
  abortSignal: AbortSignal,
  timeoutMs: number,
) {
  return {
    model: snapshot.model,
    contents: snapshot.contents,
    config: {
      systemInstruction: snapshot.config.systemInstruction,
      responseMimeType: snapshot.config.responseMimeType,
      responseJsonSchema: structuredClone(snapshot.config.responseJsonSchema),
      candidateCount: snapshot.config.candidateCount,
      maxOutputTokens: snapshot.config.maxOutputTokens,
      thinkingConfig: {
        thinkingLevel: snapshot.config.thinkingConfig.thinkingLevel,
      },
      abortSignal,
      httpOptions: {
        timeout: timeoutMs,
        retryOptions: { attempts: 1 as const },
      },
    },
  };
}

/**
 * Settlement and late-response lifecycle shared by the guarded Gemini transports. Each transport
 * validates, authorizes, reserves and claims its own attempt, then hands the claimed attempt to
 * `dispatchAndSettle`.
 */
export function createGeminiTransportLifecycle<Event extends string>(
  options: GeminiTransportLifecycleOptions<Event>,
) {
  const { profile, expenditureGuard, modelId, apiKey, onSettlement, onProviderDiagnostic } =
    options;
  const { messages } = profile;

  const maxRequestDeadlineMs = options.maxRequestDeadlineMs ?? options.deadlineCeilingMs;
  if (
    !Number.isSafeInteger(maxRequestDeadlineMs) ||
    maxRequestDeadlineMs < 1 ||
    maxRequestDeadlineMs > options.deadlineCeilingMs
  ) {
    throw new RangeError(
      `maxRequestDeadlineMs must be an integer between 1 and ${options.deadlineCeilingMs}.`,
    );
  }
  const postAbortSettleGraceMs =
    options.postAbortSettleGraceMs ?? DEFAULT_POST_ABORT_SETTLE_GRACE_MS;
  if (!Number.isSafeInteger(postAbortSettleGraceMs) || postAbortSettleGraceMs < 0) {
    throw new RangeError("postAbortSettleGraceMs must be a non-negative integer.");
  }

  const pendingOperations = new Set<Promise<void>>();

  function track<T>(operation: Promise<T>): Promise<T> {
    const tracked = operation.then(
      () => undefined,
      () => undefined,
    );
    pendingOperations.add(tracked);
    void tracked.finally(() => {
      pendingOperations.delete(tracked);
    });
    return operation;
  }

  async function whenIdle(): Promise<void> {
    while (pendingOperations.size > 0) {
      await Promise.allSettled([...pendingOperations]);
    }
  }

  function notifySettlement(record: UsageAttemptRecord): void {
    try {
      onSettlement?.(record);
    } catch {
      // Observers must never break settled accounting state.
    }
  }

  function releaseBeforeDispatch(attemptId: string, outcomeCategory: UsageOutcomeCategory): void {
    const released = expenditureGuard.settleAttempt({
      attemptId,
      accountingState: "confirmed-not-dispatched",
      outcomeCategory,
    });
    if (released.ok) {
      notifySettlement(released.record);
    }
  }

  /**
   * Executes ONE SDK request for an attempt whose dispatch claim has just committed, never holding
   * a SQLite transaction open. Call it synchronously after the claim: `send` is invoked before this
   * function first awaits, so nothing can run between the claim and SDK I/O.
   */
  async function dispatchAndSettle(
    attempt: ClaimedGeminiAttempt,
  ): Promise<RawGeminiSdkResponseLike> {
    const { attemptId, runId, callerSignal, snapshot } = attempt;
    const requestedTimeout = snapshot.config.httpOptions.timeout ?? maxRequestDeadlineMs;
    const effectiveDeadlineMs = Math.max(
      1,
      Math.min(maxRequestDeadlineMs, Math.floor(requestedTimeout)),
    );
    const startedAtMs = performance.now();
    const deadlineAtMs = startedAtMs + effectiveDeadlineMs;
    const combinedController = new AbortController();
    let timedOutLocally = false;
    let cancelledByCaller = false;

    const abortForDeadline = (): void => {
      timedOutLocally = true;
      combinedController.abort(new Error(messages.deadlineAbort(effectiveDeadlineMs)));
    };
    const onCallerAbort = (): void => {
      if (profile.isCallerDeadline(callerSignal)) {
        abortForDeadline();
        return;
      }
      cancelledByCaller = true;
      combinedController.abort(new Error(messages.callerAbort));
    };
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }

    const deadlineTimer = setTimeout(abortForDeadline, effectiveDeadlineMs);
    deadlineTimer.unref();

    let underlyingSettled = false;
    let rawResponse: RawGeminiSdkResponseLike | null = null;
    let dispatchError: unknown = null;
    let hungAfterAbort = false;

    const request = buildDetachedRequest(snapshot, combinedController.signal, effectiveDeadlineMs);
    const underlyingPromise = (async () => await attempt.send(request))();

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
    const callerDeadlineReached = callerSignal.aborted && profile.isCallerDeadline(callerSignal);
    const callerCancelled = cancelledByCaller || (callerSignal.aborted && !callerDeadlineReached);
    const deadlineExceeded =
      timedOutLocally || callerDeadlineReached || completedAtMs >= deadlineAtMs;

    const evaluateAccounting = (response: RawGeminiSdkResponseLike, isLate: boolean) =>
      evaluateGeminiResponseAccounting({
        modelId,
        rawResponse: response,
        pricingSpec: attempt.pricing,
        fxRate: attempt.usdToMyrRate,
        reservedMicroMyr: attempt.reservedMicroMyr,
        isLate,
        callerCancelled,
      });

    const emitDiagnostic = (
      failure: Pick<
        GeminiTransportDiagnostic<Event>,
        "failureCategory" | "httpStatus" | "failureSubtype" | "safeSummary"
      >,
      timestamp = new Date().toISOString(),
    ): void => {
      try {
        onProviderDiagnostic({
          event: profile.failureEvent,
          timestamp,
          attemptId,
          runId,
          providerName: "@google/genai",
          requestedModel: modelId,
          failureCategory: failure.failureCategory,
          httpStatus: failure.httpStatus,
          failureSubtype: failure.failureSubtype,
          dispatchDurationMs: durationMs,
          safeSummary: sanitizeVisionSecrets(failure.safeSummary, apiKey),
        });
      } catch {
        // Diagnostic sinks must never break transport control flow or leak errors.
      }
    };

    const emitLatePersistenceFailure = (safeSummary: string): void => {
      emitDiagnostic({
        failureCategory: "unknown-provider-failure",
        httpStatus: null,
        failureSubtype: "none",
        safeSummary,
      });
    };

    // Settle hung, failed, or missing-response dispatches conservatively without releasing reserve.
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
          regionId: profile.regionId,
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

      let settled: SettleEducationalExecutionResult;
      if (hungAfterAbort) {
        settled = expenditureGuard.settleAttempt({
          attemptId,
          ...UNOBSERVED_USAGE,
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
              const lateEval = evaluateAccounting(
                lateOutcome.value as RawGeminiSdkResponseLike,
                true,
              );
              const lateSettled = expenditureGuard.settleLateCompletionAndCompleteTransport({
                attemptId,
                ...lateEval.settlement,
              });
              if (lateSettled.ok) {
                notifySettlement(lateSettled.record);
              } else {
                emitLatePersistenceFailure(messages.lateUsageNotPersisted);
              }
            } catch {
              expenditureGuard.latchAccountingFault(messages.lateReconciliationFault);
            }
            return;
          }

          // Underlying hung request finished without a usable response object (e.g., late network
          // abort/rejection): atomically transition to conservative `timeout` / `cancelled-after-dispatch`
          // + `transport_state = 'completed'` independently of whether the interim write succeeded.
          // If SQLite write fails, durable `transport_state = 'active'` remains retained fail-closed.
          const lateRejectionSettled = expenditureGuard.settleLateCompletionAndCompleteTransport({
            attemptId,
            ...UNOBSERVED_USAGE,
            outcomeCategory: callerCancelled ? "cancelled-after-dispatch" : "timeout",
          });
          if (lateRejectionSettled.ok) {
            notifySettlement(lateRejectionSettled.record);
          } else {
            emitLatePersistenceFailure(messages.lateTerminationNotPersisted);
          }
        });
        void track(lateCompletionPromise);
      } else {
        // Underlying SDK promise has authoritatively settled with error/no-response: commit
        // conservative settlement AND transport completion atomically. On SQLite failure, durable
        // and local transport ownership remain HELD fail-closed.
        settled = expenditureGuard.settleAttemptAndCompleteTransport({
          attemptId,
          ...UNOBSERVED_USAGE,
          outcomeCategory,
        });
        if (settled.ok) {
          notifySettlement(settled.record);
        }
      }

      const safeSummary =
        classified !== null
          ? profile.buildSafeSummary(
              classified.failureCategory,
              classified.failureSubtype,
              classified.httpStatus,
            )
          : messages.requestFailed;
      if (classified !== null) {
        emitDiagnostic(
          {
            failureCategory: classified.failureCategory,
            httpStatus: classified.httpStatus,
            failureSubtype: classified.failureSubtype,
            safeSummary,
          },
          classified.diagnostic.timestamp,
        );
      }

      if (!settled.ok) {
        throw new ServiceError("PROVIDER_UNAVAILABLE", settled.message);
      }
      if (callerCancelled) {
        throw new ServiceError("CANCELLED", messages.cancelled);
      }
      if (deadlineExceeded || classified?.failureCategory === "timeout") {
        throw new ServiceError("PROVIDER_UNAVAILABLE", messages.deadlineReached);
      }
      throw new ServiceError("PROVIDER_UNAVAILABLE", safeSummary);
    }

    // Provider returned a response (underlying transport has authoritatively completed): evaluate
    // model attribution & usage, and atomically commit financial accounting + transport completion
    // inside one SQLite transaction independently of downstream output validation.
    try {
      const evaluated = evaluateAccounting(rawResponse, callerCancelled || deadlineExceeded);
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
        throw new ServiceError("PROVIDER_UNAVAILABLE", messages.unrepresentableUsage);
      }

      if (callerCancelled) {
        emitDiagnostic({
          failureCategory: "cancelled",
          httpStatus: null,
          failureSubtype: "caller-cancelled",
          safeSummary: messages.cancelledResponseDiscarded,
        });
        throw new ServiceError("CANCELLED", messages.cancelled);
      }

      if (deadlineExceeded) {
        emitDiagnostic({
          failureCategory: "timeout",
          httpStatus: null,
          failureSubtype: "local-deadline-exceeded",
          safeSummary: messages.lateResponseDiscarded,
        });
        throw new ServiceError("PROVIDER_UNAVAILABLE", messages.deadlineReached);
      }

      if (evaluated.modelVersionUnrecognized) {
        throw new ServiceError("INVALID_OUTPUT", messages.unrecognizedModelVersion);
      }

      return rawResponse;
    } catch (error) {
      if (error instanceof ServiceError) {
        throw error;
      }
      const fallback = expenditureGuard.settleAttemptAndCompleteTransport({
        attemptId,
        ...UNOBSERVED_USAGE,
        outcomeCategory: "unrepresentable-usage",
      });
      if (fallback.ok) {
        notifySettlement(fallback.record);
      }
      expenditureGuard.latchAccountingFault(messages.settlementFault);
      throw new ServiceError("PROVIDER_UNAVAILABLE", messages.settlementFault);
    }
  }

  return { track, whenIdle, notifySettlement, releaseBeforeDispatch, dispatchAndSettle };
}
