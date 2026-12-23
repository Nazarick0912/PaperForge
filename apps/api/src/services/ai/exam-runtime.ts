import { randomUUID } from "node:crypto";
import { configuredModel } from "./openai-compatible-client.js";
import type { StructuredModelClient } from "./structured-model.js";
import { buildGeminiExamPrompt } from "./gemini-exam-prompt.js";
import {
  buildGeminiExamResponseSchema,
  convertGeminiExamResponse,
} from "./gemini-exam-response.js";
import {
  resolveEducationalExamRuntimeConfig,
  type AppEnv,
  type SafeEducationalExamConfigSnapshot,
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
import { EducationalExamExpenditureGuard } from "./exam-accounting.js";
import {
  cloneAndFreezeLiveEducationalExamAuthorization,
  verifyEducationalRequestAgainstAuthorization,
  type LiveEducationalExamAuthorization,
} from "./exam-authorization.js";
import { missedSources } from "./passage-packing.js";
import { checkGenerationCancellation } from "./operation.js";
import type { InstructionalSourceReader } from "./evidence.js";
import {
  createGuardedHydrogenExamTransport,
  type EducationalExamProviderDiagnosticSink,
  type GuardedHydrogenExamTransportHandle,
  type GuardedHydrogenExamTransportOptions,
} from "./gemini-exam-transport.js";
import { createGeminiExamGeneration, type GeminiExamUsage } from "./gemini-exam.js";
import type { ExamGenerationService } from "./index.js";
import { createMockExamGeneration } from "./mock-exam.js";

export interface CreateEducationalExamServiceRuntimeOptions {
  readonly env: AppEnv;
  readonly client?: StructuredModelClient;
  readonly usageLedger: UsageLedgerRepository;
  /**
   * Authoritative persisted instructional source reader. Required when `AI_PROVIDER="gemini"` so
   * pilot authorization evidence fingerprints are re-verified directly against SQLite before
   * reserving or dispatching.
   */
  readonly sources?: InstructionalSourceReader;
  /**
   * Explicit single-use, material-bound authorization required for live Hydrogen dispatch
   * (distinct from vision authorization, bound to blueprint, persisted evidence, model, and
   * max reservation, and durably consumed in SQLite on dispatch).
   */
  readonly liveAuthorization?: LiveEducationalExamAuthorization | null;
  /**
   * Programmatic loopback-only test override (`http://127.0.0.1:<port>`) passed strictly by
   * offline verification/test harnesses. Never read from process.env.
   */
  readonly testEndpointBaseUrl?: string;
  readonly maxRequestDeadlineMs?: number;
  readonly postAbortSettleGraceMs?: number;
  readonly beforeDispatchForTest?: GuardedHydrogenExamTransportOptions["beforeDispatchForTest"];
  readonly transportOverrideForTest?: GuardedHydrogenExamTransportOptions["transportOverrideForTest"];
  readonly allocateAttemptId?: () => string;
  readonly allocateId?: () => string;
  readonly ownerProcessId?: string;
  readonly coordinator?: VisionExecutionCoordinator;
  readonly now?: () => Date;
  readonly onUsage?: (usage: GeminiExamUsage) => void;
  readonly onSettlement?: (record: UsageAttemptRecord) => void;
  readonly onProviderDiagnostic?: EducationalExamProviderDiagnosticSink;
}

export interface EducationalExamServiceRuntime {
  readonly provider: SafeEducationalExamConfigSnapshot["provider"];
  readonly generation: Pick<ExamGenerationService, "generateExam">;
  readonly safeConfig: SafeEducationalExamConfigSnapshot;
  readonly expenditureGuard?: EducationalExamExpenditureGuard;
  readonly transportHandle?: GuardedHydrogenExamTransportHandle;
  /** Non-secret stable single-use authorization UUIDv4 bound to this live runtime, when valid. */
  readonly authorizationId?: string;
}

/**
 * Composes PaperForge's educational examination generation service from validated environment
 * configuration and the shared SQLite expenditure ledger (`PF-05.4-B` / `PF-05.4-B-R1`).
 *
 * Guarantees:
 * - Mock remains the default (`AI_PROVIDER=mock`), requiring zero credentials and zero ledger rows.
 * - Vision live configuration never enables live educational examination dispatch.
 * - `PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR` sets the **total authorized funded monthly ceiling**
 *   for the current UTC month (NOT incremental remaining headroom); `enforceMonthlyBudgetCeiling()`
 *   converges competing processes to the stricter persisted monthly ceiling and never raises it.
 * - When `AI_PROVIDER="gemini"`, live generation cannot bypass the shared SQLite expenditure guard,
 *   recovers dead-owner un-dispatched reservations while preserving durable exclusion for active
 *   transports across restarts, freezes and enforces single-use material-bound pilot authorization
 *   against authoritative persisted evidence, and NEVER silently substitutes mocks if configuration,
 *   authorization, or live dispatch fails.
 */
export function createEducationalExamServiceRuntime(
  options: CreateEducationalExamServiceRuntimeOptions,
): EducationalExamServiceRuntime {
  const resolved = resolveEducationalExamRuntimeConfig(options.env);

  if (resolved.provider === "openai-compatible") {
    const model = options.client ?? configuredModel(options.env);
    return {
      provider: model.provider,
      safeConfig: resolved.safeSnapshot,
      generation: {
        async generateExam(input, options) {
          const plan = buildGeminiExamPrompt(input, { leaves: 64, sections: 16, nodes: 200 });
          const generate = (repair = "") =>
            model.generate({
              schemaName: "exam",
              systemInstruction: plan.systemInstruction + repair,
              userText: plan.contents,
              jsonSchema: buildGeminiExamResponseSchema(),
              maxTextBytes: 256 * 1024,
              signal: options?.signal,
            });
          const exam = convertGeminiExamResponse((await generate()).text, plan, randomUUID);
          const missed = missedSources(plan.passages, plan.slots.size, exam.sourceReferences);
          if (missed.length) {
            try {
              const retry = convertGeminiExamResponse(
                (
                  await generate(
                    "\nRevise the full exam. You missed sources " +
                      missed.join(", ") +
                      ". Meet the per-source targets using supported citations.",
                  )
                ).text,
                plan,
                randomUUID,
              );
              if (
                missedSources(plan.passages, plan.slots.size, retry.sourceReferences).length <
                missed.length
              )
                return retry;
            } catch {
              checkGenerationCancellation(options?.signal);
            }
          }
          return exam;
        },
      },
    };
  }
  if (resolved.provider === "mock") {
    return {
      provider: "mock",
      generation: createMockExamGeneration(),
      safeConfig: resolved.safeSnapshot,
    };
  }

  // Never silently substitute mock when AI_PROVIDER="gemini" has incomplete/invalid live settings.
  if (
    !resolved.geminiLiveEnabled ||
    !resolved.geminiApiKey ||
    resolved.usdToMyrRate === undefined ||
    resolved.availableBudgetMicroMyr === undefined
  ) {
    return {
      provider: "gemini",
      safeConfig: resolved.safeSnapshot,
      generation: {
        async generateExam() {
          throw new ServiceError(
            "PROVIDER_UNAVAILABLE",
            "Live Gemini educational examination configuration is incomplete or disabled; refusing dispatch and refusing mock substitution.",
          );
        },
      },
    };
  }

  const now = options.now ?? (() => new Date());
  const frozenAuthResult = cloneAndFreezeLiveEducationalExamAuthorization(
    options.liveAuthorization ?? null,
  );
  const frozenAuthorization = frozenAuthResult.ok ? frozenAuthResult.snapshot.authorization : null;

  // Immediately tighten/record the persisted UTC total monthly ceiling so processes with
  // inconsistent monthly ceiling settings converge to the lower authorized cap before any request.
  options.usageLedger.enforceMonthlyBudgetCeiling(
    formatUtcAccountingMonth(now()),
    resolved.availableBudgetMicroMyr,
    now().toISOString(),
  );

  const expenditureGuard = new EducationalExamExpenditureGuard({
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

  const transportHandle = createGuardedHydrogenExamTransport({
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

  const innerGeneration = createGeminiExamGeneration({
    model: resolved.modelId,
    transport: transportHandle.transport,
    ...(options.onUsage !== undefined ? { onUsage: options.onUsage } : {}),
    ...(options.allocateId !== undefined ? { allocateId: options.allocateId } : {}),
  });

  const sources = options.sources;
  const generation: Pick<ExamGenerationService, "generateExam"> = {
    async generateExam(input, callOptions) {
      if (!frozenAuthResult.ok) {
        throw new ServiceError("PROVIDER_UNAVAILABLE", frozenAuthResult.message);
      }
      if (sources === undefined) {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Authoritative persisted instructional source reader is required to verify live educational pilot authorization.",
        );
      }
      verifyEducationalRequestAgainstAuthorization({
        authorization: frozenAuthResult.snapshot.authorization,
        blueprint: input.blueprint,
        incomingContext: input.instructionalSources,
        sources,
      });
      return innerGeneration.generateExam(input, callOptions);
    },
  };

  return {
    provider: "gemini",
    generation,
    safeConfig: resolved.safeSnapshot,
    expenditureGuard,
    transportHandle,
    ...(frozenAuthorization !== null
      ? { authorizationId: frozenAuthorization.authorizationId }
      : {}),
  };
}
