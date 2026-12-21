import {
  resolveBlueprintExtractionRuntimeConfig,
  type AppEnv,
  type SafeBlueprintExtractionConfigSnapshot,
} from "../../config/env.js";
import type {
  UsageAttemptRecord,
  UsageLedgerRepository,
} from "../../infrastructure/database/usage-ledger.js";
import {
  isPriorOwnerProcessConfirmedDead,
  type VisionExecutionCoordinator,
} from "../documents/vision/accounting.js";
import { formatUtcAccountingMonth } from "../documents/vision/pricing.js";
import { ServiceError } from "../errors.js";
import { BlueprintExtractionExpenditureGuard } from "./blueprint-accounting.js";
import {
  cloneAndFreezeLiveBlueprintExtractionAuthorization,
  verifyBlueprintRequestAgainstAuthorization,
  type LiveBlueprintExtractionAuthorization,
} from "./blueprint-authorization.js";
import type { InstructionalSourceReader } from "./evidence.js";
import {
  createGuardedHydrogenBlueprintTransport,
  type BlueprintExtractionProviderDiagnosticSink,
  type GuardedHydrogenBlueprintTransportHandle,
  type GuardedHydrogenBlueprintTransportOptions,
} from "./gemini-blueprint-transport.js";
import {
  createGeminiBlueprintExtractor,
  getActiveBlueprintExtractionSupplementalOverride,
  type GeminiBlueprintUsage,
} from "./gemini-blueprint.js";
import type { ExamBlueprintExtractor } from "./index.js";
import { createOfflineBlueprintExtractor } from "./offline-blueprint-extractor.js";

export interface CreateBlueprintExtractionServiceRuntimeOptions {
  readonly env: AppEnv;
  readonly usageLedger: UsageLedgerRepository;
  /**
   * Authoritative persisted source reader. Required when `PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true`
   * so pilot authorization structural evidence fingerprints are re-verified directly against SQLite
   * before reserving or dispatching.
   */
  readonly sources?: InstructionalSourceReader;
  /**
   * Explicit single-use, material-bound authorization required for live Hydrogen blueprint
   * extraction dispatch (distinct from vision and exam-generation authorizations, bound to
   * structural source, persisted evidence, request material, supplemental admission mode,
   * guidance, model, and max reservation, and durably consumed in SQLite under
   * `operation_kind = 'blueprint-extraction'`).
   */
  readonly liveAuthorization?: LiveBlueprintExtractionAuthorization | null;
  /**
   * Explicit supplemental evidence admission requested by the caller. Must match
   * `liveAuthorization.admitSupplementalEvidence` when live mode is active; defaults to
   * `liveAuthorization?.admitSupplementalEvidence ?? false`.
   */
  readonly admitSupplementalEvidence?: boolean;
  /**
   * Programmatic loopback-only test override (`http://127.0.0.1:<port>`) passed strictly by
   * offline verification/test harnesses. Never read from process.env.
   */
  readonly testEndpointBaseUrl?: string;
  readonly maxRequestDeadlineMs?: number;
  readonly postAbortSettleGraceMs?: number;
  readonly beforeDispatchForTest?: GuardedHydrogenBlueprintTransportOptions["beforeDispatchForTest"];
  readonly transportOverrideForTest?: GuardedHydrogenBlueprintTransportOptions["transportOverrideForTest"];
  readonly allocateAttemptId?: () => string;
  readonly allocateId?: () => string;
  readonly ownerProcessId?: string;
  readonly coordinator?: VisionExecutionCoordinator;
  readonly now?: () => Date;
  readonly onUsage?: (usage: GeminiBlueprintUsage) => void;
  readonly onSettlement?: (record: UsageAttemptRecord) => void;
  readonly onProviderDiagnostic?: BlueprintExtractionProviderDiagnosticSink;
  /**
   * Optional read-only observer of raw decoded text returned by the guarded provider transport
   * (e.g., for server-side output privacy validation before candidate staging). Never mutates the
   * outbound request or transport settlement behavior.
   */
  readonly onProviderResponseText?: (text: string) => void;
}

export interface BlueprintExtractionServiceRuntime {
  readonly mode: "offline" | "live-gemini";
  readonly extractor: ExamBlueprintExtractor;
  readonly safeConfig: SafeBlueprintExtractionConfigSnapshot;
  readonly expenditureGuard?: BlueprintExtractionExpenditureGuard;
  readonly transportHandle?: GuardedHydrogenBlueprintTransportHandle;
  /** Non-secret stable single-use authorization UUIDv4 bound to this live runtime, when valid. */
  readonly authorizationId?: string;
}

/**
 * Composes PaperForge's examination blueprint extraction service from validated environment
 * configuration and the shared SQLite expenditure ledger (`PF-06.2B`).
 *
 * Guarantees:
 * - Offline deterministic extraction remains the default (`PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED`
 *   unset or `false`), requiring zero credentials, zero ledger rows, and zero network dispatches.
 * - Vision live settings and exam-generation live settings NEVER enable live blueprint extraction.
 * - When `PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true`, live extraction cannot bypass the shared
 *   SQLite expenditure guard, cross-operation transport exclusion, or single-use material-bound
 *   authorization, and NEVER silently falls back to offline extraction on configuration,
 *   authorization, or provider failure.
 */
export function createBlueprintExtractionServiceRuntime(
  options: CreateBlueprintExtractionServiceRuntimeOptions,
): BlueprintExtractionServiceRuntime {
  const resolved = resolveBlueprintExtractionRuntimeConfig(options.env);

  if (resolved.mode === "offline") {
    return {
      mode: "offline",
      extractor: createOfflineBlueprintExtractor(),
      safeConfig: resolved.safeSnapshot,
    };
  }

  // Never silently substitute offline extraction when live blueprint extraction is enabled with
  // incomplete or invalid settings.
  if (
    !resolved.geminiLiveEnabled ||
    !resolved.geminiApiKey ||
    resolved.usdToMyrRate === undefined ||
    resolved.availableBudgetMicroMyr === undefined
  ) {
    return {
      mode: "live-gemini",
      safeConfig: resolved.safeSnapshot,
      extractor: {
        async extractBlueprintCandidate() {
          throw new ServiceError(
            "PROVIDER_UNAVAILABLE",
            "Live Gemini blueprint extraction configuration is incomplete or disabled; refusing dispatch and refusing silent offline fallback.",
          );
        },
      },
    };
  }

  const now = options.now ?? (() => new Date());
  const frozenAuthResult = cloneAndFreezeLiveBlueprintExtractionAuthorization(
    options.liveAuthorization ?? null,
  );
  const frozenAuthorization = frozenAuthResult.ok ? frozenAuthResult.snapshot.authorization : null;

  // Immediately tighten/record the persisted UTC total monthly ceiling so processes with
  // inconsistent ceilings converge to the lower authorized cap before any request.
  options.usageLedger.enforceMonthlyBudgetCeiling(
    formatUtcAccountingMonth(now()),
    resolved.availableBudgetMicroMyr,
    now().toISOString(),
  );

  const expenditureGuard = new BlueprintExtractionExpenditureGuard({
    ledger: options.usageLedger,
    availableMonthlyBudgetMicroMyr: resolved.availableBudgetMicroMyr,
    perRunCapMicroMyr: resolved.runCapMicroMyr,
    ...(options.ownerProcessId !== undefined ? { ownerProcessId: options.ownerProcessId } : {}),
    ...(options.coordinator !== undefined ? { coordinator: options.coordinator } : {}),
    now,
  });

  // Conservatively recover reservations left behind by confirmed-dead prior processes while
  // preserving durable `transport_state = 'active'` exclusion on already-dispatched attempts.
  expenditureGuard.recoverAbandonedReservations(isPriorOwnerProcessConfirmedDead);

  const transportHandle = createGuardedHydrogenBlueprintTransport({
    liveEnabled: resolved.geminiLiveEnabled,
    authorization: frozenAuthorization,
    ...(options.sources !== undefined ? { sources: options.sources } : {}),
    apiKey: resolved.geminiApiKey,
    modelId: resolved.modelId,
    usdToMyrRate: resolved.usdToMyrRate,
    expenditureGuard,
    ...(options.testEndpointBaseUrl !== undefined
      ? { testEndpointBaseUrl: options.testEndpointBaseUrl }
      : {}),
    ...(options.maxRequestDeadlineMs !== undefined
      ? { maxRequestDeadlineMs: options.maxRequestDeadlineMs }
      : {}),
    ...(options.postAbortSettleGraceMs !== undefined
      ? { postAbortSettleGraceMs: options.postAbortSettleGraceMs }
      : {}),
    ...(options.beforeDispatchForTest !== undefined
      ? { beforeDispatchForTest: options.beforeDispatchForTest }
      : {}),
    ...(options.transportOverrideForTest !== undefined
      ? { transportOverrideForTest: options.transportOverrideForTest }
      : {}),
    ...(options.allocateAttemptId !== undefined
      ? { allocateAttemptId: options.allocateAttemptId }
      : {}),
    ...(options.onSettlement !== undefined ? { onSettlement: options.onSettlement } : {}),
    ...(options.onProviderDiagnostic !== undefined
      ? { onProviderDiagnostic: options.onProviderDiagnostic }
      : {}),
  });

  const requestedAdmitSupplemental =
    options.admitSupplementalEvidence ?? frozenAuthorization?.admitSupplementalEvidence ?? false;

  const observedTransport: typeof transportHandle.transport =
    options.onProviderResponseText !== undefined
      ? async (request) => {
          const response = await transportHandle.transport(request);
          const parts = response.candidates?.[0]?.content?.parts;
          if (Array.isArray(parts)) {
            const text = parts
              .map((part) => (typeof part?.text === "string" ? part.text : ""))
              .join("");
            if (text.length > 0) {
              options.onProviderResponseText?.(text);
            }
          }
          return response;
        }
      : transportHandle.transport;

  const innerExtractor = createGeminiBlueprintExtractor({
    model: resolved.modelId,
    transport: observedTransport,
    admitSupplementalEvidence: requestedAdmitSupplemental,
    ...(options.maxRequestDeadlineMs !== undefined
      ? { deadlineMs: options.maxRequestDeadlineMs }
      : {}),
    ...(options.onUsage !== undefined ? { onUsage: options.onUsage } : {}),
    ...(options.allocateId !== undefined ? { allocateId: options.allocateId } : {}),
  });

  const sources = options.sources;
  const persistedLedgerSourceReader: InstructionalSourceReader = {
    get(sourceId: string) {
      return expenditureGuard.getPersistedSourceDocument(sourceId);
    },
  };
  const extractor: ExamBlueprintExtractor = {
    async extractBlueprintCandidate(input, callOptions) {
      if (!frozenAuthResult.ok) {
        throw new ServiceError("PROVIDER_UNAVAILABLE", frozenAuthResult.message);
      }
      if (sources === undefined) {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Authoritative persisted source reader is required to verify live blueprint extraction authorization.",
        );
      }
      const workflowSupplementalOverride = getActiveBlueprintExtractionSupplementalOverride(
        input.structuralSources,
      );
      if (
        workflowSupplementalOverride !== undefined &&
        workflowSupplementalOverride !==
          frozenAuthResult.snapshot.authorization.admitSupplementalEvidence
      ) {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Workflow supplemental evidence admission override does not match the authorized blueprint extraction pilot; refusing dispatch.",
        );
      }
      verifyBlueprintRequestAgainstAuthorization({
        authorization: frozenAuthResult.snapshot.authorization,
        incomingContext: input.structuralSources,
        ...(input.guidance !== undefined ? { guidance: input.guidance } : {}),
        admitSupplementalEvidence: requestedAdmitSupplemental,
        sources: persistedLedgerSourceReader,
      });
      return innerExtractor.extractBlueprintCandidate(input, callOptions);
    },
  };

  return {
    mode: "live-gemini",
    extractor,
    safeConfig: resolved.safeSnapshot,
    expenditureGuard,
    transportHandle,
    ...(frozenAuthorization !== null
      ? { authorizationId: frozenAuthorization.authorizationId }
      : {}),
  };
}
