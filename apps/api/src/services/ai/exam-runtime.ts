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
  createGuardedHydrogenExamTransport,
  type EducationalExamProviderDiagnosticSink,
  type GuardedHydrogenExamTransportHandle,
  type GuardedHydrogenExamTransportOptions,
  type LiveEducationalExamAuthorization,
} from "./gemini-exam-transport.js";
import { createGeminiExamGeneration, type GeminiExamUsage } from "./gemini-exam.js";
import type { ExamGenerationService } from "./index.js";
import { createMockExamGeneration } from "./mock-exam.js";

export interface CreateEducationalExamServiceRuntimeOptions {
  readonly env: AppEnv;
  readonly usageLedger: UsageLedgerRepository;
  /**
   * Explicit authorization required for live Hydrogen dispatch (distinct from vision authorization
   * and requiring confirmation that only synthetic instructional material is used).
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
  readonly allocateRunId?: () => string;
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
  readonly provider: "mock" | "gemini";
  readonly generation: Pick<ExamGenerationService, "generateExam">;
  readonly safeConfig: SafeEducationalExamConfigSnapshot;
  readonly expenditureGuard?: EducationalExamExpenditureGuard;
  readonly transportHandle?: GuardedHydrogenExamTransportHandle;
}

/**
 * Composes PaperForge's educational examination generation service from validated environment
 * configuration and the shared SQLite expenditure ledger (`PF-05.4-B`).
 *
 * Guarantees:
 * - Mock remains the default (`AI_PROVIDER=mock`), requiring zero credentials and zero ledger rows.
 * - Vision live configuration never enables live educational examination dispatch.
 * - When `AI_PROVIDER="gemini"`, live generation cannot bypass the shared SQLite expenditure guard,
 *   synchronizes the stricter persisted monthly budget ceiling, recovers dead-owner abandoned
 *   reservations, requires explicit educational authorization, and NEVER silently substitutes mocks
 *   if configuration or live dispatch fails.
 */
export function createEducationalExamServiceRuntime(
  options: CreateEducationalExamServiceRuntimeOptions,
): EducationalExamServiceRuntime {
  const resolved = resolveEducationalExamRuntimeConfig(options.env);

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

  // Immediately tighten/record the persisted UTC monthly ceiling so processes with inconsistent
  // funded headroom converge to the lower ceiling before any request executes.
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

  // Conservatively recover reservations left behind by confirmed-dead prior processes.
  expenditureGuard.recoverAbandonedReservations(isPriorOwnerProcessConfirmedDead);

  const transportHandle = createGuardedHydrogenExamTransport({
    liveEnabled: resolved.geminiLiveEnabled,
    authorization: options.liveAuthorization ?? null,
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
    ...(options.allocateRunId !== undefined ? { allocateRunId: options.allocateRunId } : {}),
    ...(options.allocateAttemptId !== undefined
      ? { allocateAttemptId: options.allocateAttemptId }
      : {}),
    ...(options.onSettlement !== undefined ? { onSettlement: options.onSettlement } : {}),
    ...(options.onProviderDiagnostic !== undefined
      ? { onProviderDiagnostic: options.onProviderDiagnostic }
      : {}),
  });

  const generation = createGeminiExamGeneration({
    model: resolved.modelId,
    transport: transportHandle.transport,
    ...(options.onUsage !== undefined ? { onUsage: options.onUsage } : {}),
    ...(options.allocateId !== undefined ? { allocateId: options.allocateId } : {}),
  });

  return {
    provider: "gemini",
    generation,
    safeConfig: resolved.safeSnapshot,
    expenditureGuard,
    transportHandle,
  };
}
