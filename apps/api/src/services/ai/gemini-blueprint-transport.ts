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
import { createGeminiDeveloperClient } from "./gemini-client.js";
import {
  createGeminiTransportLifecycle,
  readCallerAbortSignal,
  resolveGeminiTransportBaseUrl,
  type GeminiTransportDiagnostic,
  type GeminiTransportProfile,
} from "./gemini-transport-lifecycle.js";

export type { LiveBlueprintExtractionAuthorization };

const BLUEPRINT_DIAGNOSTIC_LOG_PREFIX = "[paperforge:blueprint-ai-diagnostic]" as const;

export type BlueprintExtractionProviderDiagnostic =
  GeminiTransportDiagnostic<"blueprint-extraction-provider-failure">;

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

function emitDefaultBlueprintDiagnostic(diagnostic: BlueprintExtractionProviderDiagnostic): void {
  process.stderr.write(`${BLUEPRINT_DIAGNOSTIC_LOG_PREFIX} ${JSON.stringify(diagnostic)}\n`);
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

const BLUEPRINT_TRANSPORT_PROFILE: GeminiTransportProfile<"blueprint-extraction-provider-failure"> =
  {
    failureEvent: "blueprint-extraction-provider-failure",
    regionId: "blueprint-extraction",
    isCallerDeadline: (signal) => signal.reason === BLUEPRINT_DEADLINE_ABORT_REASON,
    buildSafeSummary: buildBlueprintSafeSummary,
    messages: {
      callerAbort: "Caller cancelled blueprint extraction request.",
      deadlineAbort: (deadlineMs) =>
        `Blueprint extraction request exceeded ${deadlineMs}ms deadline.`,
      cancelled: "Blueprint extraction was cancelled.",
      deadlineReached: "The Gemini blueprint extraction request reached its deadline.",
      requestFailed: "The Gemini blueprint extraction request failed.",
      cancelledResponseDiscarded:
        "Blueprint extraction was cancelled after dispatch; late provider response was discarded while usage accounting settled independently.",
      lateResponseDiscarded:
        "Blueprint extraction exceeded its deadline; late provider response was discarded while usage accounting settled independently.",
      lateUsageNotPersisted:
        "Late blueprint provider usage was observed locally but failed to persist in SQLite; prior reservation and durable active-transport exclusion remain retained fail-closed pending reconciliation retry or audited recovery.",
      lateTerminationNotPersisted:
        "Late blueprint provider termination failed to persist conservative settlement in SQLite; prior reservation and durable active-transport exclusion remain retained fail-closed pending reconciliation retry or audited recovery.",
      lateReconciliationFault:
        "Unexpected error while reconciling late blueprint provider response; durable transport exclusion retained and accounting halted fail-closed.",
      unrepresentableUsage:
        "Gemini returned unrepresentable blueprint extraction usage metadata; conservative reservation retained and accounting halted pending operator reconciliation.",
      unrecognizedModelVersion:
        "Gemini returned an unrecognized or mismatched model version; blueprint extraction rejected and conservative reservation retained.",
      settlementFault:
        "Unexpected error while settling blueprint extraction response; conservative reservation retained and accounting halted fail-closed.",
    },
  };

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
  const baseUrl = resolveGeminiTransportBaseUrl(options.testEndpointBaseUrl);
  const lifecycle = createGeminiTransportLifecycle({
    profile: BLUEPRINT_TRANSPORT_PROFILE,
    expenditureGuard,
    modelId,
    apiKey,
    deadlineCeilingMs: GEMINI_BLUEPRINT_DEADLINE_MS,
    maxRequestDeadlineMs: options.maxRequestDeadlineMs,
    postAbortSettleGraceMs: options.postAbortSettleGraceMs,
    onSettlement: options.onSettlement,
    onProviderDiagnostic: options.onProviderDiagnostic ?? emitDefaultBlueprintDiagnostic,
  });

  let client: GoogleGenAI | null = null;
  let lastAttemptId: string | null = null;
  let lastRunId: string | null = null;

  const runTransport: GeminiBlueprintTransport = async (request) => {
    const callerSignal = readCallerAbortSignal(request);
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

    // 4. Optional deterministic staging hook, client preparation, and pre-dispatch cancellation check.
    if (options.beforeDispatchForTest) {
      try {
        await options.beforeDispatchForTest(attemptId, runId);
      } catch {
        lifecycle.releaseBeforeDispatch(attemptId, "refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Blueprint extraction request was aborted before provider dispatch.",
        );
      }
    }

    if (callerSignal.aborted) {
      if (callerSignal.reason === BLUEPRINT_DEADLINE_ABORT_REASON) {
        lifecycle.releaseBeforeDispatch(attemptId, "refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini blueprint extraction request reached its deadline.",
        );
      }
      lifecycle.releaseBeforeDispatch(attemptId, "cancelled-before-dispatch");
      throw new ServiceError("CANCELLED", "Blueprint extraction was cancelled.");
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
      lifecycle.releaseBeforeDispatch(attemptId, "refused-before-dispatch");
      if (error instanceof ServiceError) {
        throw error;
      }
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Blueprint extraction authorization re-verification failed before provider dispatch.",
        { cause: error },
      );
    }

    if (callerSignal.aborted) {
      if (callerSignal.reason === BLUEPRINT_DEADLINE_ABORT_REASON) {
        lifecycle.releaseBeforeDispatch(attemptId, "refused-before-dispatch");
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini blueprint extraction request reached its deadline.",
        );
      }
      lifecycle.releaseBeforeDispatch(attemptId, "cancelled-before-dispatch");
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
              request: detachedRequest as Parameters<GeminiBlueprintTransport>[0],
              abortSignal: detachedRequest.config.abortSignal,
              timeoutMs: detachedRequest.config.httpOptions.timeout,
            })
          : sdkClient!.models.generateContent(detachedRequest),
    });
    return rawResponse as GenerateContentResponse as GeminiBlueprintTransportResponse;
  };

  const transport: GeminiBlueprintTransport = (request) => lifecycle.track(runTransport(request));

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
