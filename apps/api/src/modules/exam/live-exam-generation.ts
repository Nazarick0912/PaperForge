import { ownerKey } from "../../infrastructure/database/ownership.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ExamAssessmentSchema,
  calculateExamAssessmentMarks,
  type ApiErrorCode,
  type ExamAssessment,
  type ExamGenerationAiUnavailableReason,
  type ExamGenerationCapabilitiesResponse,
  type ExamGenerationExecutionMetadata,
  type ExamGenerationProvenance,
  type ExamQuestionItem,
  type GenerateExamAssessmentResponse,
  type GeneratedExamAssessmentSummary,
  type SourceReference,
} from "@paperforge/shared";
import {
  resolveEducationalExamRuntimeConfig,
  sanitizeVisionSecrets,
  type AppEnv,
} from "../../config/env.js";
import type { ExamBlueprintLifecycleRepository } from "../../infrastructure/database/exam-blueprint-lifecycle.js";
import type {
  ExamAssessmentProvenanceRecord,
  createRepositories,
} from "../../infrastructure/database/repositories.js";
import type {
  UsageAttemptRecord,
  UsageLedgerRepository,
} from "../../infrastructure/database/usage-ledger.js";
import {
  getSharedEducationalExamExecutionCoordinator,
  type PendingExamSettlementSummary,
  type SettleEducationalExamExecutionResult,
} from "../../services/ai/exam-accounting.js";
import {
  cloneAndFreezeLiveEducationalExamAuthorization,
  computeAdmittedEvidenceFingerprintSha256,
  computeBlueprintFingerprintSha256,
  computeRequestMaterialFingerprintSha256,
  type LiveEducationalExamAuthorization,
} from "../../services/ai/exam-authorization.js";
import { createEducationalExamServiceRuntime } from "../../services/ai/exam-runtime.js";
import {
  canonicalizeInstructionalSelection,
  preparePilotEvidence,
  resolveInstructionalContext,
  type InstructionalSourceReader,
} from "../../services/ai/evidence.js";
import {
  buildGeminiExamPrompt,
  GEMINI_EXAM_PROMPT_VERSION,
} from "../../services/ai/gemini-exam-prompt.js";
import { GEMINI_EXAM_SCHEMA_VERSION } from "../../services/ai/gemini-exam-response.js";
import type {
  EducationalExamProviderDiagnosticSink,
  GuardedHydrogenExamTransportHandle,
  GuardedHydrogenExamTransportOptions,
} from "../../services/ai/gemini-exam-transport.js";
import { GEMINI_EXAM_MAX_OUTPUT_TOKENS } from "../../services/ai/gemini-exam.js";
import type { VisionExecutionCoordinator } from "../../services/documents/vision/accounting.js";
import {
  formatUtcAccountingMonth,
  projectConservativeEducationalExamExpenditure,
  resolveProductionModelPricing,
} from "../../services/documents/vision/pricing.js";
import { ServiceError } from "../../services/errors.js";
import { createExamDraftGenerator, MAX_GENERATION_REQUEST_BYTES } from "./generate-exam-draft.js";

const MAX_COMPLETED_LIVE_GENERATIONS = 200;
// The operator record includes the full selection plus fingerprints and dispatch limits.
const MAX_AUTHORIZATION_FILE_BYTES = 2 * MAX_GENERATION_REQUEST_BYTES;
const MAX_RECOVERED_SETTLEMENT_HANDLES = 200;

export type { PendingExamSettlementSummary, SettleEducationalExamExecutionResult };

type AssessmentRepository = ReturnType<typeof createRepositories>["assessments"];

interface CompletedLiveGenerationRecoveryEntry {
  readonly requestId: string;
  readonly requestFingerprint: string;
  readonly blueprintId: string;
  readonly assessmentId: string;
  readonly execution: ExamGenerationExecutionMetadata;
  readonly createdAtMs: number;
}

export class LiveExamGenerationHttpError extends Error {
  readonly status: 400 | 403 | 404 | 408 | 409 | 422 | 500 | 503;
  readonly errorCode: ApiErrorCode;

  constructor(
    status: 400 | 403 | 404 | 408 | 409 | 422 | 500 | 503,
    errorCode: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LiveExamGenerationHttpError";
    this.status = status;
    this.errorCode = errorCode;
  }
}

export interface LiveExamGenerationCapabilitiesQuery {
  readonly blueprintId?: string;
  readonly instructionalReferences?: readonly SourceReference[];
}

export interface LiveExamGenerationController {
  getCapabilities(query?: LiveExamGenerationCapabilitiesQuery): ExamGenerationCapabilitiesResponse;
  generateWithGemini(input: {
    readonly blueprintId: string;
    readonly instructionalReferences: readonly SourceReference[];
    readonly requestId: string;
    readonly signal?: AbortSignal;
  }): Promise<GenerateExamAssessmentResponse>;
  /**
   * Strict recovery-only lookup for an already committed live Gemini examination draft bound to a
   * logical `requestId`. Synchronous by design: has zero execution path into new generation
   * admission, expenditure reservation, dispatch claiming, authorization consumption, or SDK calls.
   */
  recoverCommittedGeneration(input: {
    readonly blueprintId: string;
    readonly instructionalReferences: readonly SourceReference[];
    readonly requestId: string;
  }): GenerateExamAssessmentResponse;
  /**
   * Lists non-secret summaries of any failed examination expenditure settlements currently
   * retained in memory on this server-side controller pending SQLite recovery.
   */
  listPendingSettlements(): readonly PendingExamSettlementSummary[];
  /**
   * Returns non-secret metadata for a retained failed settlement by `attemptId`, or `null` if no
   * unpersisted settlement payload is currently retained for that attempt.
   */
  getPendingSettlementSummary(attemptId: string): PendingExamSettlementSummary | null;
  /**
   * Narrowly scoped, owner-qualified, idempotent server-side settlement recovery for an attempt
   * whose durable SQLite settlement failed. Reuses the originating guarded transport handle and
   * `retryPendingSettlement()` without dispatching any provider request or creating an assessment.
   */
  retryPendingSettlement(attemptId: string): SettleEducationalExamExecutionResult;
  whenIdle(): Promise<void>;
}

export interface CreateLiveExamGenerationControllerOptions {
  readonly env: AppEnv;
  readonly usageLedger: UsageLedgerRepository;
  readonly sources: InstructionalSourceReader;
  readonly blueprintLifecycle: Pick<
    ExamBlueprintLifecycleRepository,
    "getConfirmation" | "getDraft"
  >;
  readonly assessments: Pick<
    AssessmentRepository,
    "create" | "createGeneratedExam" | "getExamWithProvenance"
  >;
  /**
   * Server-owned, operator-issued single-use authorizations bound to confirmed blueprints and
   * synthetic instructional materials. Never populated from browser HTTP requests.
   */
  readonly authorizations?: readonly LiveEducationalExamAuthorization[];
  /**
   * Optional dynamic server-side authorization provider (e.g., reloading a server-managed operator
   * file or in-memory test registry). Each returned record is validated and frozen before use.
   */
  readonly listAuthorizations?: () => readonly LiveEducationalExamAuthorization[];
  /**
   * Programmatic loopback-only test override (`http://127.0.0.1:<port>`) passed strictly by
   * offline verification/test harnesses. Never read from process.env or HTTP requests.
   */
  readonly testEndpointBaseUrl?: string;
  readonly beforeDispatchForTest?: GuardedHydrogenExamTransportOptions["beforeDispatchForTest"];
  readonly transportOverrideForTest?: GuardedHydrogenExamTransportOptions["transportOverrideForTest"];
  readonly maxRequestDeadlineMs?: number;
  readonly postAbortSettleGraceMs?: number;
  readonly allocateAttemptId?: () => string;
  readonly allocateId?: () => string;
  readonly ownerProcessId?: string;
  readonly coordinator?: VisionExecutionCoordinator;
  readonly now?: () => Date;
  readonly onSettlement?: (record: UsageAttemptRecord) => void;
  readonly onProviderDiagnostic?: EducationalExamProviderDiagnosticSink;
}

function countAssessmentLeaves(items: readonly ExamQuestionItem[]): number {
  let count = 0;
  for (const item of items) {
    if (item.kind === "question") {
      count += 1;
    } else {
      count += countAssessmentLeaves(item.children);
    }
  }
  return count;
}

function collectAssessmentSourceDocumentIds(assessment: ExamAssessment): Set<string> {
  const ids = new Set<string>();
  const record = (refs: readonly SourceReference[]) => {
    for (const ref of refs) {
      ids.add(ref.documentId.toLowerCase());
    }
  };
  const visit = (item: ExamQuestionItem) => {
    record(item.sourceReferences);
    if (item.kind === "group") {
      for (const child of item.children) {
        visit(child);
      }
    }
  };
  record(assessment.sourceReferences);
  for (const section of assessment.sections) {
    for (const item of section.items) {
      visit(item);
    }
  }
  return ids;
}

export function summarizeExamAssessment(
  assessment: ExamAssessment,
  provenance?: Pick<ExamAssessmentProvenanceRecord, "generationMode">,
): GeneratedExamAssessmentSummary {
  const marks = calculateExamAssessmentMarks(assessment);
  const leafCount = assessment.sections.reduce(
    (total, section) => total + countAssessmentLeaves(section.items),
    0,
  );
  const instructionalSourceCount = collectAssessmentSourceDocumentIds(assessment).size;
  const generationProvenance: ExamGenerationProvenance = provenance?.generationMode ?? "unknown";
  return {
    assessmentId: assessment.id,
    ...(assessment.blueprintId !== undefined ? { blueprintId: assessment.blueprintId } : {}),
    title: assessment.title,
    isMockGenerated: generationProvenance === "mock",
    generationProvenance,
    sectionCount: assessment.sections.length,
    leafCount,
    offeredMarksHundredths: marks.offeredMarksHundredths,
    requiredMarksHundredths: marks.requiredMarksHundredths,
    instructionalSourceCount,
  };
}

/**
 * Loads operator-issued single-use `LiveEducationalExamAuthorization` records from a server-local
 * JSON file (accepting either a single authorization object, an array, or `{ authorizations: [...] }`).
 * Invalid or malformed entries are ignored fail-closed; throws if the file cannot be read or parsed.
 */
export function loadOperatorExamAuthorizationsFromFile(
  filePath: string,
): readonly LiveEducationalExamAuthorization[] {
  const rawBytes = readFileSync(filePath);
  if (rawBytes.byteLength > MAX_AUTHORIZATION_FILE_BYTES) {
    throw new Error(
      `Operator examination authorization file exceeds ${MAX_AUTHORIZATION_FILE_BYTES} bytes.`,
    );
  }
  const parsedJson = JSON.parse(rawBytes.toString("utf8")) as unknown;
  const rawItems: unknown[] = Array.isArray(parsedJson)
    ? parsedJson
    : typeof parsedJson === "object" &&
        parsedJson !== null &&
        "authorizations" in parsedJson &&
        Array.isArray((parsedJson as { authorizations: unknown }).authorizations)
      ? (parsedJson as { authorizations: unknown[] }).authorizations
      : [parsedJson];

  const valid: LiveEducationalExamAuthorization[] = [];
  for (const item of rawItems) {
    const frozen = cloneAndFreezeLiveEducationalExamAuthorization(item);
    if (frozen.ok) {
      valid.push(frozen.snapshot.authorization);
    }
  }
  return Object.freeze(valid);
}

function formatMyrFromMicroMyr(microMyr: number): string {
  return `RM${(microMyr / 1_000_000).toFixed(2)}`;
}

function normalizeCanonicalReferences(
  references: readonly SourceReference[],
): readonly SourceReference[] {
  return canonicalizeInstructionalSelection(references).map((ref) =>
    ref.segmentId !== undefined
      ? { documentId: ref.documentId.toLowerCase(), segmentId: ref.segmentId.toLowerCase() }
      : { documentId: ref.documentId.toLowerCase() },
  );
}

function areCanonicalSelectionsEqual(
  actual: readonly SourceReference[],
  expected: readonly SourceReference[],
): boolean {
  if (actual.length !== expected.length) {
    return false;
  }
  for (let i = 0; i < actual.length; i += 1) {
    const a = actual[i]!;
    const b = expected[i]!;
    if (
      a.documentId.toLowerCase() !== b.documentId.toLowerCase() ||
      (a.segmentId?.toLowerCase() ?? null) !== (b.segmentId?.toLowerCase() ?? null)
    ) {
      return false;
    }
  }
  return true;
}

function computeLiveGenerationRecoveryFingerprint(input: {
  readonly blueprintId: string;
  readonly instructionalReferences: readonly SourceReference[];
}): string {
  const canonicalRefs = normalizeCanonicalReferences(input.instructionalReferences);
  return createHash("sha256")
    .update(
      JSON.stringify({
        mode: "live-gemini",
        blueprintId: input.blueprintId.toLowerCase(),
        instructionalReferences: canonicalRefs,
      }),
    )
    .digest("hex");
}

function isAuthorizationConsumed(
  usageLedger: UsageLedgerRepository,
  authorizationId: string,
): boolean {
  const priorAttempts = usageLedger.listForAuthorization(authorizationId);
  return priorAttempts.some(
    (attempt) =>
      attempt.accountingState !== "confirmed-not-dispatched" ||
      attempt.transportState !== "not-dispatched",
  );
}

export function createLiveExamGenerationController(
  options: CreateLiveExamGenerationControllerOptions,
): LiveExamGenerationController {
  const now = options.now ?? (() => new Date());
  const resolved = resolveEducationalExamRuntimeConfig(options.env);
  const sharedCoordinator =
    options.coordinator ??
    getSharedEducationalExamExecutionCoordinator(options.usageLedger.storageIdentity);
  const activeSettlements = new Set<Promise<void>>();
  const inFlightRequests = new Map<
    string,
    { readonly blueprintId: string; readonly requestFingerprint: string }
  >();
  const completedRequests = new Map<string, CompletedLiveGenerationRecoveryEntry>();
  const retainedPendingSettlements = new Map<
    string,
    {
      readonly attemptId: string;
      readonly transportHandle: GuardedHydrogenExamTransportHandle;
    }
  >();
  const recoveredSettlementHandles = new Map<string, GuardedHydrogenExamTransportHandle>();
  let localGenerationActive = false;

  const isLiveConfigured =
    resolved.provider === "gemini" &&
    resolved.geminiLiveEnabled &&
    Boolean(resolved.geminiApiKey) &&
    resolved.usdToMyrRate !== undefined &&
    resolved.availableBudgetMicroMyr !== undefined;

  const pricing = resolveProductionModelPricing(resolved.modelId);
  const conservativeProjection =
    isLiveConfigured && pricing !== null && resolved.usdToMyrRate !== undefined
      ? projectConservativeEducationalExamExpenditure({
          maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS,
          pricing,
          usdToMyrRate: resolved.usdToMyrRate,
        })
      : null;

  function recordCompletedRequest(entry: CompletedLiveGenerationRecoveryEntry): void {
    const key = ownerKey(entry.requestId.toLowerCase());
    if (!completedRequests.has(key) && completedRequests.size >= MAX_COMPLETED_LIVE_GENERATIONS) {
      const oldestKey = completedRequests.keys().next().value;
      if (oldestKey !== undefined) {
        completedRequests.delete(oldestKey);
      }
    }
    completedRequests.set(key, entry);
  }

  function recordRecoveredSettlementHandle(
    attemptKey: string,
    transportHandle: GuardedHydrogenExamTransportHandle,
  ): void {
    if (
      !recoveredSettlementHandles.has(attemptKey) &&
      recoveredSettlementHandles.size >= MAX_RECOVERED_SETTLEMENT_HANDLES
    ) {
      const oldestKey = recoveredSettlementHandles.keys().next().value;
      if (oldestKey !== undefined) {
        recoveredSettlementHandles.delete(oldestKey);
      }
    }
    recoveredSettlementHandles.set(attemptKey, transportHandle);
  }

  function retainPendingSettlementIfPresent(
    transportHandle: GuardedHydrogenExamTransportHandle | undefined,
  ): void {
    const attemptId = transportHandle?.getLastAttemptId() ?? null;
    if (!attemptId || !transportHandle) {
      return;
    }
    const key = attemptId.toLowerCase();
    const pendingSummary = transportHandle.getPendingSettlementSummary(key);
    if (pendingSummary !== null) {
      retainedPendingSettlements.set(key, { attemptId: key, transportHandle });
      recoveredSettlementHandles.delete(key);
    } else if (retainedPendingSettlements.get(key)?.transportHandle === transportHandle) {
      retainedPendingSettlements.delete(key);
    }
  }

  function notifyRecoveredSettlementSafely(record: UsageAttemptRecord): void {
    if (!options.onSettlement) {
      return;
    }
    try {
      options.onSettlement(record);
    } catch {
      // Diagnostic/accounting observer callbacks must never corrupt committed SQLite settlement.
    }
  }

  function listPendingSettlements(): readonly PendingExamSettlementSummary[] {
    const summaries: PendingExamSettlementSummary[] = [];
    for (const [key, entry] of retainedPendingSettlements.entries()) {
      const summary = entry.transportHandle.getPendingSettlementSummary(entry.attemptId);
      if (summary === null) {
        retainedPendingSettlements.delete(key);
        continue;
      }
      summaries.push({ ...summary });
    }
    return summaries;
  }

  function getPendingSettlementSummary(attemptId: string): PendingExamSettlementSummary | null {
    const key = attemptId.trim().toLowerCase();
    if (key.length === 0) {
      return null;
    }
    const entry = retainedPendingSettlements.get(key);
    if (entry === undefined) {
      return null;
    }
    const summary = entry.transportHandle.getPendingSettlementSummary(entry.attemptId);
    if (summary === null) {
      retainedPendingSettlements.delete(key);
      return null;
    }
    return { ...summary };
  }

  function retryPendingSettlement(attemptId: string): SettleEducationalExamExecutionResult {
    const key = attemptId.trim().toLowerCase();
    if (key.length === 0) {
      return {
        ok: false,
        reason: "CONFLICTING_SETTLEMENT",
        message: "Supply a non-empty attemptId to retry a retained examination settlement.",
      };
    }

    const retained = retainedPendingSettlements.get(key);
    if (retained !== undefined) {
      const result = retained.transportHandle.retryPendingSettlement(retained.attemptId);
      if (result.ok) {
        retainedPendingSettlements.delete(key);
        recordRecoveredSettlementHandle(key, retained.transportHandle);
        notifyRecoveredSettlementSafely(result.record);
        return result;
      }
      if (retained.transportHandle.getPendingSettlementSummary(retained.attemptId) === null) {
        retainedPendingSettlements.delete(key);
      }
      return result;
    }

    const recoveredHandle = recoveredSettlementHandles.get(key);
    if (recoveredHandle !== undefined) {
      return recoveredHandle.retryPendingSettlement(key);
    }

    try {
      const existing = options.usageLedger.get(key);
      if (existing === undefined) {
        return {
          ok: false,
          reason: "CONFLICTING_SETTLEMENT",
          message: `Cannot retry settlement for unknown educational usage attempt "${attemptId}".`,
        };
      }
      if (
        existing.transportState === "active" ||
        existing.accountingState === "reserved" ||
        existing.outcomeCategory === "unsettled-after-abort"
      ) {
        return {
          ok: false,
          reason: "CONFLICTING_SETTLEMENT",
          message: `No retained pending settlement payload exists in this controller for active or unsettled attempt "${attemptId}" (${existing.accountingState}/${existing.transportState}). If the originating process terminated, use audited operator recovery (recoverAbandonedActiveTransport) to preserve conservative accounting.`,
        };
      }
      return {
        ok: false,
        reason: "CONFLICTING_SETTLEMENT",
        message: `No retained pending settlement exists on this controller for attempt "${attemptId}" (${existing.accountingState}/${existing.transportState}).`,
      };
    } catch {
      return {
        ok: false,
        reason: "SETTLEMENT_PERSISTENCE_FAILED",
        message:
          "Unable to inspect durable settlement state in SQLite during reconciliation retry; accounting remains halted fail-closed.",
      };
    }
  }

  function getValidatedAuthorizations(): readonly LiveEducationalExamAuthorization[] {
    const rawList = options.listAuthorizations
      ? options.listAuthorizations()
      : (options.authorizations ?? []);
    const validated: LiveEducationalExamAuthorization[] = [];
    for (const item of rawList) {
      const frozen = cloneAndFreezeLiveEducationalExamAuthorization(item);
      if (frozen.ok) {
        validated.push(frozen.snapshot.authorization);
      }
    }
    return validated;
  }

  function computeRemainingMonthlyAllowanceMicroMyr(): number {
    const configuredCap = resolved.availableBudgetMicroMyr ?? 0;
    const month = formatUtcAccountingMonth(now());
    const policy = options.usageLedger.getMonthlyBudgetPolicy(month);
    const effectiveCap =
      policy !== undefined
        ? Math.min(configuredCap, policy.authorizedMonthlyCapMicroMyr)
        : configuredCap;
    const summary = options.usageLedger.getMonthlySummary(month);
    return Math.max(0, effectiveCap - summary.committedMicroMyr);
  }

  function isAccountingFaulted(): boolean {
    if (sharedCoordinator.isFaulted()) {
      return true;
    }
    try {
      return options.usageLedger.hasUnresolvedExceptionalFault();
    } catch {
      return true;
    }
  }

  function hasActiveLiveOperation(): boolean {
    if (
      localGenerationActive ||
      activeSettlements.size > 0 ||
      retainedPendingSettlements.size > 0 ||
      sharedCoordinator.hasActiveExecution() ||
      sharedCoordinator.hasActiveTransport()
    ) {
      return true;
    }
    try {
      return (
        options.usageLedger.hasActiveTransport() || options.usageLedger.listReserved().length > 0
      );
    } catch {
      return true;
    }
  }

  type SelectionEvaluation =
    | { readonly state: "blueprint-not-found" }
    | { readonly state: "blueprint-not-confirmed" }
    | { readonly state: "selection-required" }
    | { readonly state: "structural-source-overlap" }
    | { readonly state: "source-not-found" }
    | { readonly state: "source-unusable"; readonly message: string }
    | {
        readonly state: "ok";
        readonly confirmedBlueprint: NonNullable<
          ReturnType<ExamBlueprintLifecycleRepository["getConfirmation"]>
        >;
        readonly matchingValidUnused: readonly LiveEducationalExamAuthorization[];
        readonly matchingConsumedCount: number;
        readonly matchingStaleEvidenceCount: number;
      };

  function evaluateSelectionAuthorizations(
    blueprintId: string,
    instructionalReferences: readonly SourceReference[] | undefined,
  ): SelectionEvaluation {
    const normalizedBlueprintId = blueprintId.toLowerCase();
    const confirmed = options.blueprintLifecycle.getConfirmation(normalizedBlueprintId);
    if (!confirmed) {
      const unconfirmedDraft = options.blueprintLifecycle.getDraft(normalizedBlueprintId);
      if (unconfirmedDraft) {
        return { state: "blueprint-not-confirmed" };
      }
      return { state: "blueprint-not-found" };
    }

    if (instructionalReferences === undefined || instructionalReferences.length === 0) {
      return { state: "selection-required" };
    }

    const structuralDocIds = new Set(
      confirmed.blueprint.structuralSourceReferences.map((ref) => ref.documentId.toLowerCase()),
    );
    const instructionalDocIds = new Set(
      instructionalReferences.map((ref) => ref.documentId.toLowerCase()),
    );
    for (const docId of instructionalDocIds) {
      if (structuralDocIds.has(docId)) {
        return { state: "structural-source-overlap" };
      }
    }

    for (const docId of instructionalDocIds) {
      const saved = options.sources.get(docId);
      if (!saved) {
        return { state: "source-not-found" };
      }
      if (saved.document.status === "unusable") {
        return {
          state: "source-unusable",
          message:
            "An unusable source document cannot be used as instructional content for examination generation.",
        };
      }
    }

    const canonicalRefs = normalizeCanonicalReferences(instructionalReferences);
    const matchingCandidates = getValidatedAuthorizations().filter(
      (auth) =>
        auth.blueprintId.toLowerCase() === confirmed.blueprintId.toLowerCase() &&
        auth.modelId === resolved.modelId &&
        areCanonicalSelectionsEqual(auth.instructionalReferences, canonicalRefs),
    );

    if (matchingCandidates.length === 0) {
      return {
        state: "ok",
        confirmedBlueprint: confirmed,
        matchingValidUnused: [],
        matchingConsumedCount: 0,
        matchingStaleEvidenceCount: 0,
      };
    }

    let admittedContext;
    try {
      admittedContext = preparePilotEvidence(
        resolveInstructionalContext(
          canonicalRefs,
          options.sources,
          confirmed.blueprint.structuralSourceReferences,
        ),
      );
    } catch (error) {
      if (error instanceof ServiceError && error.code === "SOURCE_UNUSABLE") {
        return { state: "source-unusable", message: error.message };
      }
      return {
        state: "ok",
        confirmedBlueprint: confirmed,
        matchingValidUnused: [],
        matchingConsumedCount: 0,
        matchingStaleEvidenceCount: matchingCandidates.length,
      };
    }

    const blueprintFingerprint = computeBlueprintFingerprintSha256(confirmed.blueprint);
    const admittedEvidenceFingerprint = computeAdmittedEvidenceFingerprintSha256(admittedContext);
    const verifiedPrompt = buildGeminiExamPrompt({
      blueprint: confirmed.blueprint,
      instructionalSources: admittedContext,
    });
    const verifiedRequestMaterialHash = computeRequestMaterialFingerprintSha256({
      promptVersion: GEMINI_EXAM_PROMPT_VERSION,
      responseSchemaVersion: GEMINI_EXAM_SCHEMA_VERSION,
      systemInstruction: verifiedPrompt.systemInstruction,
      contents: verifiedPrompt.contents,
    });

    const matchingValidUnused: LiveEducationalExamAuthorization[] = [];
    let matchingConsumedCount = 0;
    let matchingStaleEvidenceCount = 0;

    for (const auth of matchingCandidates) {
      if (isAuthorizationConsumed(options.usageLedger, auth.authorizationId)) {
        matchingConsumedCount += 1;
        continue;
      }

      if (
        auth.blueprintFingerprintSha256.toLowerCase() !== blueprintFingerprint ||
        auth.admittedEvidenceFingerprintSha256.toLowerCase() !== admittedEvidenceFingerprint ||
        auth.requestMaterialFingerprintSha256.toLowerCase() !== verifiedRequestMaterialHash
      ) {
        matchingStaleEvidenceCount += 1;
        continue;
      }

      matchingValidUnused.push(auth);
    }

    return {
      state: "ok",
      confirmedBlueprint: confirmed,
      matchingValidUnused,
      matchingConsumedCount,
      matchingStaleEvidenceCount,
    };
  }

  function makeUnavailable(
    code: ExamGenerationAiUnavailableReason,
    message: string,
    extra?: Partial<ExamGenerationCapabilitiesResponse>,
  ): ExamGenerationCapabilitiesResponse {
    return {
      defaultMode: "mock",
      liveEnabled: isLiveConfigured,
      liveAvailable: false,
      unavailableCode: code,
      unavailableMessage: message,
      ...(isLiveConfigured ? { modelId: resolved.modelId } : {}),
      ...(isLiveConfigured ? { maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS } : {}),
      ...(conservativeProjection !== null
        ? { conservativeReservationMicroMyr: conservativeProjection.reservedMicroMyr }
        : {}),
      requiresExternalDisclosure: true,
      ...extra,
    };
  }

  function getCapabilities(
    query?: LiveExamGenerationCapabilitiesQuery,
  ): ExamGenerationCapabilitiesResponse {
    if (!isLiveConfigured || conservativeProjection === null) {
      return makeUnavailable(
        "disabled",
        "Live Gemini examination generation is disabled on this server. Offline deterministic mock generation remains the default.",
      );
    }

    const remainingMonthlyAllowanceMicroMyr = computeRemainingMonthlyAllowanceMicroMyr();

    if (isAccountingFaulted()) {
      return makeUnavailable(
        "accounting-faulted",
        "Live Gemini examination generation is paused pending expenditure accounting reconciliation.",
        { remainingMonthlyAllowanceMicroMyr },
      );
    }

    if (hasActiveLiveOperation()) {
      return makeUnavailable(
        "active-operation",
        "Another live AI operation is currently active or settling. Wait until it finishes before starting live examination generation.",
        { remainingMonthlyAllowanceMicroMyr },
      );
    }

    if (
      conservativeProjection.reservedMicroMyr > resolved.runCapMicroMyr ||
      remainingMonthlyAllowanceMicroMyr < conservativeProjection.reservedMicroMyr
    ) {
      return makeUnavailable(
        "insufficient-budget",
        `Insufficient remaining monthly expenditure allowance (${formatMyrFromMicroMyr(remainingMonthlyAllowanceMicroMyr)} remaining; ${formatMyrFromMicroMyr(conservativeProjection.reservedMicroMyr)} conservative reservation required).`,
        { remainingMonthlyAllowanceMicroMyr },
      );
    }

    if (query?.blueprintId === undefined) {
      const anyValidUnused = getValidatedAuthorizations().some(
        (auth) =>
          auth.modelId === resolved.modelId &&
          !isAuthorizationConsumed(options.usageLedger, auth.authorizationId) &&
          conservativeProjection.reservedMicroMyr <= auth.maxReservedMicroMyr,
      );
      if (!anyValidUnused) {
        return makeUnavailable(
          "authorization-unavailable",
          "No unused server-side synthetic authorization is currently registered for live Gemini examination generation.",
          { remainingMonthlyAllowanceMicroMyr },
        );
      }
      return {
        defaultMode: "mock",
        liveEnabled: true,
        liveAvailable: true,
        modelId: resolved.modelId,
        maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS,
        conservativeReservationMicroMyr: conservativeProjection.reservedMicroMyr,
        remainingMonthlyAllowanceMicroMyr,
        requiresExternalDisclosure: true,
      };
    }

    const evaluation = evaluateSelectionAuthorizations(
      query.blueprintId,
      query.instructionalReferences,
    );

    if (evaluation.state === "blueprint-not-found") {
      return makeUnavailable(
        "blueprint-not-found",
        "The confirmed examination blueprint was not found.",
        {
          remainingMonthlyAllowanceMicroMyr,
          selectionAuthorization: {
            authorized: false,
            reason: "The selected confirmed examination blueprint was not found in local storage.",
          },
        },
      );
    }
    if (evaluation.state === "blueprint-not-confirmed") {
      return makeUnavailable(
        "blueprint-not-confirmed",
        "This examination blueprint draft has not been confirmed yet. Confirm a saved revision before generating an examination.",
        {
          remainingMonthlyAllowanceMicroMyr,
          selectionAuthorization: {
            authorized: false,
            reason: "Only immutable confirmed examination blueprints may be authorized.",
          },
        },
      );
    }
    if (evaluation.state === "selection-required") {
      return makeUnavailable(
        "selection-required",
        "Select saved instructional sources to check live generation authorization.",
        {
          remainingMonthlyAllowanceMicroMyr,
          selectionAuthorization: {
            authorized: false,
            reason: "Instructional source selection is required to verify authorization.",
          },
        },
      );
    }
    if (evaluation.state === "structural-source-overlap") {
      return makeUnavailable(
        "structural-source-overlap",
        "The past examination paper used as the blueprint structural source cannot be selected as instructional content.",
        {
          remainingMonthlyAllowanceMicroMyr,
          selectionAuthorization: {
            authorized: false,
            reason: "Structural past-paper sources cannot be selected as instructional content.",
          },
        },
      );
    }
    if (evaluation.state === "source-not-found") {
      return makeUnavailable(
        "source-not-found",
        "One or more selected instructional sources were not found.",
        {
          remainingMonthlyAllowanceMicroMyr,
          selectionAuthorization: {
            authorized: false,
            reason: "One or more selected instructional sources could not be found.",
          },
        },
      );
    }
    if (evaluation.state === "source-unusable") {
      return makeUnavailable("source-unusable", evaluation.message, {
        remainingMonthlyAllowanceMicroMyr,
        selectionAuthorization: {
          authorized: false,
          reason: "Choose readable teaching material.",
        },
      });
    }

    if (evaluation.matchingValidUnused.length === 0) {
      if (evaluation.matchingStaleEvidenceCount > 0) {
        return makeUnavailable(
          "source-evidence-changed",
          "Persisted instructional evidence or blueprint state no longer matches the server-side authorization.",
          {
            remainingMonthlyAllowanceMicroMyr,
            selectionAuthorization: {
              authorized: false,
              reason: "Persisted evidence changed after server-side authorization was issued.",
            },
          },
        );
      }
      if (evaluation.matchingConsumedCount > 0) {
        return makeUnavailable(
          "authorization-already-consumed",
          "The single-use server-side synthetic authorization for this blueprint and instructional selection has already been used. Offline mock generation remains available.",
          {
            remainingMonthlyAllowanceMicroMyr,
            selectionAuthorization: {
              authorized: false,
              reason: "Single-use operator authorization for this selection was already consumed.",
            },
          },
        );
      }
      return makeUnavailable(
        "authorization-unavailable",
        "This confirmed blueprint and instructional source selection does not have a server-side synthetic authorization for live Gemini generation.",
        {
          remainingMonthlyAllowanceMicroMyr,
          selectionAuthorization: {
            authorized: false,
            reason:
              "No server-side synthetic authorization matches this blueprint and instructional selection.",
          },
        },
      );
    }

    const eligibleAuth = evaluation.matchingValidUnused.find(
      (auth) => conservativeProjection.reservedMicroMyr <= auth.maxReservedMicroMyr,
    );
    if (!eligibleAuth) {
      return makeUnavailable(
        "insufficient-budget",
        "The server-side authorization reservation ceiling is lower than the required conservative reservation.",
        {
          remainingMonthlyAllowanceMicroMyr,
          selectionAuthorization: {
            authorized: false,
            reason: "Authorization reservation ceiling is below the conservative reserve.",
          },
        },
      );
    }

    return {
      defaultMode: "mock",
      liveEnabled: true,
      liveAvailable: true,
      modelId: resolved.modelId,
      maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS,
      conservativeReservationMicroMyr: conservativeProjection.reservedMicroMyr,
      remainingMonthlyAllowanceMicroMyr,
      requiresExternalDisclosure: true,
      selectionAuthorization: {
        authorized: true,
      },
    };
  }

  function lookupCompletedRecovery(input: {
    readonly blueprintId: string;
    readonly instructionalReferences: readonly SourceReference[];
    readonly requestId: string;
  }): GenerateExamAssessmentResponse | undefined {
    const normalizedBlueprintId = input.blueprintId.toLowerCase();
    const normalizedRequestId = input.requestId.toLowerCase();
    const requestFingerprint = computeLiveGenerationRecoveryFingerprint({
      blueprintId: normalizedBlueprintId,
      instructionalReferences: input.instructionalReferences,
    });

    const active = inFlightRequests.get(ownerKey(normalizedRequestId));
    if (active !== undefined) {
      if (active.requestFingerprint !== requestFingerprint) {
        throw new LiveExamGenerationHttpError(
          409,
          "HTTP_ERROR",
          "This generation request ID belongs to a different blueprint or instructional source selection.",
        );
      }
      throw new LiveExamGenerationHttpError(
        409,
        "HTTP_ERROR",
        "A live Gemini examination generation with this request ID is already in progress. Wait for it to finish before recovering the result.",
      );
    }

    const completed = completedRequests.get(ownerKey(normalizedRequestId));
    if (completed === undefined) {
      return undefined;
    }

    if (
      completed.blueprintId !== normalizedBlueprintId ||
      completed.requestFingerprint !== requestFingerprint
    ) {
      throw new LiveExamGenerationHttpError(
        409,
        "HTTP_ERROR",
        "This generation request ID was already used for a different blueprint or instructional source selection.",
      );
    }

    let persisted;
    try {
      persisted = options.assessments.getExamWithProvenance(completed.assessmentId);
    } catch {
      // Preserve the authoritative recovery record on transient SQLite read failures so the caller
      // can safely retry recovery without ever triggering a new provider request.
      throw new LiveExamGenerationHttpError(
        500,
        "INTERNAL_ERROR",
        "The previously committed live examination draft could not be loaded. Retry recovery; no new provider request was sent.",
      );
    }

    if (!persisted) {
      throw new LiveExamGenerationHttpError(
        404,
        "NOT_FOUND",
        "The previously committed live examination draft was not found in local storage. No new provider request was sent.",
      );
    }

    if (persisted.provenance?.generationMode !== "live-gemini") {
      throw new LiveExamGenerationHttpError(
        409,
        "HTTP_ERROR",
        "The persisted assessment associated with this request ID does not carry live Gemini provenance. No new provider request was sent.",
      );
    }

    return {
      mode: "live-gemini",
      deduplicated: true,
      assessment: persisted.assessment,
      summary: summarizeExamAssessment(persisted.assessment, persisted.provenance),
      execution: structuredClone(completed.execution),
    };
  }

  function recoverCommittedGeneration(input: {
    readonly blueprintId: string;
    readonly instructionalReferences: readonly SourceReference[];
    readonly requestId: string;
  }): GenerateExamAssessmentResponse {
    if (!isLiveConfigured || conservativeProjection === null) {
      throw new LiveExamGenerationHttpError(
        503,
        "HTTP_ERROR",
        "Live Gemini examination generation is disabled on this server. Offline deterministic mock generation remains available; no new provider request was sent.",
      );
    }

    const recovered = lookupCompletedRecovery(input);
    if (recovered !== undefined) {
      return recovered;
    }

    // Strict recovery-only boundary: NEVER admit, reserve, consume authorization, or dispatch Gemini.
    throw new LiveExamGenerationHttpError(
      404,
      "NOT_FOUND",
      "No recoverable committed live Gemini examination draft is available for this request ID. The original request may not have reached the server, may have failed or been cancelled before persistence, or may have been cleared by a server restart. No new provider request was sent.",
    );
  }

  async function generateWithGemini(input: {
    readonly blueprintId: string;
    readonly instructionalReferences: readonly SourceReference[];
    readonly requestId: string;
    readonly signal?: AbortSignal;
  }): Promise<GenerateExamAssessmentResponse> {
    if (!isLiveConfigured || conservativeProjection === null) {
      throw new LiveExamGenerationHttpError(
        503,
        "HTTP_ERROR",
        "Live Gemini examination generation is disabled on this server. Offline deterministic mock generation remains the default and will not be silently substituted.",
      );
    }

    const normalizedBlueprintId = input.blueprintId.toLowerCase();
    const normalizedRequestId = input.requestId.toLowerCase();
    const requestFingerprint = computeLiveGenerationRecoveryFingerprint({
      blueprintId: normalizedBlueprintId,
      instructionalReferences: input.instructionalReferences,
    });

    // Idempotent committed-result recovery and in-flight protection BEFORE checking faults/budget/auth
    // so an already-committed live generation can always be safely recovered by its requestId.
    const recovered = lookupCompletedRecovery({
      blueprintId: normalizedBlueprintId,
      instructionalReferences: input.instructionalReferences,
      requestId: normalizedRequestId,
    });
    if (recovered !== undefined) {
      return recovered;
    }

    if (isAccountingFaulted()) {
      throw new LiveExamGenerationHttpError(
        503,
        "HTTP_ERROR",
        "Live Gemini examination generation is halted pending expenditure accounting reconciliation.",
      );
    }

    if (hasActiveLiveOperation()) {
      throw new LiveExamGenerationHttpError(
        409,
        "HTTP_ERROR",
        "Another live AI operation is currently active or settling. Wait until it completes before requesting live examination generation.",
      );
    }

    const remainingMonthlyAllowanceMicroMyr = computeRemainingMonthlyAllowanceMicroMyr();
    if (
      conservativeProjection.reservedMicroMyr > resolved.runCapMicroMyr ||
      remainingMonthlyAllowanceMicroMyr < conservativeProjection.reservedMicroMyr
    ) {
      throw new LiveExamGenerationHttpError(
        503,
        "HTTP_ERROR",
        `Insufficient remaining monthly expenditure allowance (${formatMyrFromMicroMyr(remainingMonthlyAllowanceMicroMyr)} remaining; ${formatMyrFromMicroMyr(conservativeProjection.reservedMicroMyr)} conservative reservation required).`,
      );
    }

    const evaluation = evaluateSelectionAuthorizations(
      normalizedBlueprintId,
      input.instructionalReferences,
    );
    if (evaluation.state === "blueprint-not-found") {
      throw new LiveExamGenerationHttpError(
        404,
        "NOT_FOUND",
        "The confirmed examination blueprint was not found.",
      );
    }
    if (evaluation.state === "blueprint-not-confirmed") {
      throw new LiveExamGenerationHttpError(
        422,
        "HTTP_ERROR",
        "This examination blueprint draft has not been confirmed yet. Confirm a saved revision before generating an examination.",
      );
    }
    if (evaluation.state === "selection-required") {
      throw new LiveExamGenerationHttpError(
        400,
        "VALIDATION_ERROR",
        "Select at least one instructional source.",
      );
    }
    if (evaluation.state === "structural-source-overlap") {
      throw new LiveExamGenerationHttpError(
        422,
        "HTTP_ERROR",
        "The past examination paper used as the blueprint structural source cannot be selected as instructional content.",
      );
    }
    if (evaluation.state === "source-not-found") {
      throw new LiveExamGenerationHttpError(
        404,
        "NOT_FOUND",
        "One or more selected instructional sources were not found.",
      );
    }
    if (evaluation.state === "source-unusable") {
      throw new LiveExamGenerationHttpError(422, "HTTP_ERROR", evaluation.message);
    }

    if (evaluation.matchingValidUnused.length === 0) {
      if (evaluation.matchingStaleEvidenceCount > 0) {
        throw new LiveExamGenerationHttpError(
          403,
          "HTTP_ERROR",
          "Persisted instructional evidence or blueprint state has changed since operator authorization was issued; refusing live examination generation.",
        );
      }
      if (evaluation.matchingConsumedCount > 0) {
        throw new LiveExamGenerationHttpError(
          403,
          "HTTP_ERROR",
          "The single-use server-side synthetic authorization for this blueprint and instructional selection has already been consumed, and no recoverable committed draft is available for this request ID. Offline mock generation remains available.",
        );
      }
      throw new LiveExamGenerationHttpError(
        403,
        "HTTP_ERROR",
        "No valid server-side operator authorization for synthetic live Gemini examination generation exists for this blueprint and instructional selection.",
      );
    }

    const matchedAuthorization = evaluation.matchingValidUnused.find(
      (auth) => conservativeProjection.reservedMicroMyr <= auth.maxReservedMicroMyr,
    );
    if (!matchedAuthorization) {
      throw new LiveExamGenerationHttpError(
        503,
        "HTTP_ERROR",
        "The required conservative reservation exceeds the operator authorization ceiling; refusing live examination generation.",
      );
    }

    if (input.signal?.aborted) {
      throw new LiveExamGenerationHttpError(
        408,
        "HTTP_ERROR",
        "Live Gemini examination generation was cancelled before dispatch.",
      );
    }

    const confirmed = evaluation.confirmedBlueprint;
    const runtime = createEducationalExamServiceRuntime({
      env: options.env,
      usageLedger: options.usageLedger,
      sources: options.sources,
      liveAuthorization: matchedAuthorization,
      coordinator: sharedCoordinator,
      ...(options.testEndpointBaseUrl !== undefined
        ? { testEndpointBaseUrl: options.testEndpointBaseUrl }
        : {}),
      ...(options.beforeDispatchForTest !== undefined
        ? { beforeDispatchForTest: options.beforeDispatchForTest }
        : {}),
      ...(options.transportOverrideForTest !== undefined
        ? { transportOverrideForTest: options.transportOverrideForTest }
        : {}),
      ...(options.maxRequestDeadlineMs !== undefined
        ? { maxRequestDeadlineMs: options.maxRequestDeadlineMs }
        : {}),
      ...(options.postAbortSettleGraceMs !== undefined
        ? { postAbortSettleGraceMs: options.postAbortSettleGraceMs }
        : {}),
      ...(options.allocateAttemptId !== undefined
        ? { allocateAttemptId: options.allocateAttemptId }
        : {}),
      ...(options.allocateId !== undefined ? { allocateId: options.allocateId } : {}),
      ...(options.ownerProcessId !== undefined ? { ownerProcessId: options.ownerProcessId } : {}),
      ...(options.onSettlement !== undefined ? { onSettlement: options.onSettlement } : {}),
      ...(options.onProviderDiagnostic !== undefined
        ? { onProviderDiagnostic: options.onProviderDiagnostic }
        : {}),
      now,
    });

    let committedAssessment: ExamAssessment | undefined;
    let committedProvenance: ExamAssessmentProvenanceRecord | undefined;
    let committedExecution: ExamGenerationExecutionMetadata | undefined;

    const generator = createExamDraftGenerator(
      {
        sources: options.sources,
        assessments: {
          create(value) {
            const exam = ExamAssessmentSchema.parse(value);
            if (
              exam.blueprintId === undefined ||
              exam.blueprintId.toLowerCase() !== confirmed.blueprintId.toLowerCase()
            ) {
              throw new ServiceError(
                "INVALID_OUTPUT",
                "The generated exam must remain bound to the confirmed blueprint.",
              );
            }
            const provenance = options.assessments.createGeneratedExam({
              assessment: exam,
              generationMode: "live-gemini",
              confirmedBlueprintId: confirmed.blueprintId,
              createdAt: now().toISOString(),
            });

            // Authoritative completion boundary: immediately record committed identity and
            // execution metadata right after SQLite COMMIT, BEFORE any post-commit read,
            // cancellation check, or HTTP response serialization.
            const attemptId = runtime.transportHandle?.getLastAttemptId() ?? null;
            let measuredMicroMyr: number | undefined;
            try {
              const attemptRecord = attemptId ? options.usageLedger.get(attemptId) : undefined;
              if (
                attemptRecord?.measuredMicroMyr !== null &&
                attemptRecord?.measuredMicroMyr !== undefined
              ) {
                measuredMicroMyr = attemptRecord.measuredMicroMyr;
              }
            } catch {
              // Best-effort non-secret metadata read; never disturb committed recovery registration.
            }
            const execution: ExamGenerationExecutionMetadata = {
              mode: "live-gemini",
              modelId: resolved.modelId,
              promptVersion: GEMINI_EXAM_PROMPT_VERSION,
              responseSchemaVersion: GEMINI_EXAM_SCHEMA_VERSION,
              ...(attemptId !== null ? { attemptId } : {}),
              ...(measuredMicroMyr !== undefined ? { measuredMicroMyr } : {}),
            };

            committedAssessment = exam;
            committedProvenance = provenance;
            committedExecution = execution;

            recordCompletedRequest({
              requestId: normalizedRequestId,
              requestFingerprint,
              blueprintId: confirmed.blueprintId.toLowerCase(),
              assessmentId: exam.id,
              execution,
              createdAtMs: now().getTime(),
            });
          },
        },
      },
      runtime.generation,
    );

    localGenerationActive = true;
    inFlightRequests.set(ownerKey(normalizedRequestId), {
      blueprintId: normalizedBlueprintId,
      requestFingerprint,
    });
    try {
      const assessment = await generator(
        {
          blueprint: confirmed.blueprint,
          instructionalReferences: input.instructionalReferences,
        },
        { pilot: true, signal: input.signal },
      );

      if (input.signal?.aborted) {
        throw new LiveExamGenerationHttpError(
          408,
          "HTTP_ERROR",
          committedAssessment !== undefined
            ? "The live examination draft was committed, but response delivery was cancelled. Use recovery with the same requestId to retrieve it without re-dispatching."
            : "Live Gemini examination generation was cancelled. No automatic retry was performed.",
        );
      }

      const finalAssessment = committedAssessment ?? assessment;
      return {
        mode: "live-gemini",
        deduplicated: false,
        assessment: finalAssessment,
        summary: summarizeExamAssessment(finalAssessment, committedProvenance),
        ...(committedExecution !== undefined
          ? { execution: structuredClone(committedExecution) }
          : {}),
      };
    } catch (error) {
      if (error instanceof LiveExamGenerationHttpError) {
        throw error;
      }

      if (committedAssessment !== undefined) {
        throw new LiveExamGenerationHttpError(
          500,
          "INTERNAL_ERROR",
          "The live examination draft was committed, but response preparation failed. Use recovery with the same requestId to retrieve it without re-dispatching.",
        );
      }

      const attemptId = runtime.transportHandle?.getLastAttemptId() ?? null;
      let attemptRecord: UsageAttemptRecord | undefined;
      try {
        attemptRecord = attemptId ? options.usageLedger.get(attemptId) : undefined;
      } catch {
        attemptRecord = undefined;
      }
      const rawMessage = sanitizeVisionSecrets(
        error instanceof Error ? error.message : "Live Gemini examination generation failed.",
        resolved.geminiApiKey,
      );

      if (input.signal?.aborted) {
        throw new LiveExamGenerationHttpError(
          408,
          "HTTP_ERROR",
          "Live Gemini examination generation was cancelled. No automatic retry was performed; any dispatched provider request is settling safely.",
        );
      }

      if (error instanceof ServiceError) {
        if (error.code === "CANCELLED") {
          const isTimeout =
            attemptRecord?.outcomeCategory === "timeout" || /timed out|deadline/i.test(rawMessage);
          throw new LiveExamGenerationHttpError(
            408,
            "HTTP_ERROR",
            isTimeout
              ? "Live Gemini examination generation timed out before completion. No automatic retry was performed; any dispatched provider request is settling safely."
              : "Live Gemini examination generation was cancelled. No automatic retry was performed.",
          );
        }

        if (error.code === "INVALID_OUTPUT") {
          throw new LiveExamGenerationHttpError(
            422,
            "HTTP_ERROR",
            `Gemini returned an invalid or non-conformant examination response (${rawMessage}). No assessment was persisted and no automatic retry was performed.`,
          );
        }

        if (error.code === "INVALID_INPUT") {
          throw new LiveExamGenerationHttpError(400, "VALIDATION_ERROR", rawMessage);
        }

        if (error.code === "SOURCE_UNUSABLE" || error.code === "UNSUPPORTED_FORMAT") {
          throw new LiveExamGenerationHttpError(422, "HTTP_ERROR", rawMessage);
        }

        if (error.code === "PROVIDER_UNAVAILABLE") {
          if (
            runtime.transportHandle?.isServiceFaulted() ||
            isAccountingFaulted() ||
            /reconciliation|accounting fault|uncertain/i.test(rawMessage)
          ) {
            throw new LiveExamGenerationHttpError(
              503,
              "HTTP_ERROR",
              "Live Gemini examination generation encountered an expenditure accounting uncertainty and was halted safely. No automatic retry was performed.",
            );
          }
          if (/concurrent|another.*active|already active/i.test(rawMessage)) {
            throw new LiveExamGenerationHttpError(
              409,
              "HTTP_ERROR",
              "Another live AI operation is currently active. Wait until it completes before retrying.",
            );
          }
          if (/budget|allowance|cap|reservation/i.test(rawMessage)) {
            throw new LiveExamGenerationHttpError(503, "HTTP_ERROR", rawMessage);
          }
          if (/authorization|fingerprint|changed since|source authority/i.test(rawMessage)) {
            throw new LiveExamGenerationHttpError(403, "HTTP_ERROR", rawMessage);
          }
          if (/timed out|deadline|timeout/i.test(rawMessage)) {
            throw new LiveExamGenerationHttpError(
              408,
              "HTTP_ERROR",
              "Live Gemini examination generation timed out before completion. No automatic retry was performed.",
            );
          }
          throw new LiveExamGenerationHttpError(
            503,
            "HTTP_ERROR",
            `Gemini provider error: ${rawMessage} No automatic retry was performed.`,
          );
        }
      }

      throw new LiveExamGenerationHttpError(
        500,
        "INTERNAL_ERROR",
        "Live Gemini examination generation failed unexpectedly. No automatic retry was performed.",
      );
    } finally {
      localGenerationActive = false;
      inFlightRequests.delete(ownerKey(normalizedRequestId));
      const transportHandle = runtime.transportHandle;
      retainPendingSettlementIfPresent(transportHandle);
      const idlePromise = transportHandle?.whenIdle();
      if (idlePromise) {
        const tracked = idlePromise
          .catch(() => undefined)
          .then(() => {
            retainPendingSettlementIfPresent(transportHandle);
          });
        activeSettlements.add(tracked);
        void tracked.finally(() => {
          activeSettlements.delete(tracked);
        });
      }
    }
  }

  return {
    getCapabilities,
    generateWithGemini,
    recoverCommittedGeneration,
    listPendingSettlements,
    getPendingSettlementSummary,
    retryPendingSettlement,
    async whenIdle() {
      while (activeSettlements.size > 0) {
        await Promise.allSettled([...activeSettlements]);
      }
    },
  };
}
