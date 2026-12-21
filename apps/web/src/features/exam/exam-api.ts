import {
  ConfirmExamBlueprintDraftRequestSchema,
  ConfirmExamBlueprintResponseSchema,
  ConfirmedExamBlueprintDetailResponseSchema,
  ConfirmedExamBlueprintListResponseSchema,
  CreateExamBlueprintDraftRequestSchema,
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintDraftDetailResponseSchema,
  ExamBlueprintDraftListResponseSchema,
  ExamBlueprintExtractionCapabilitiesResponseSchema,
  ExamBlueprintExtractionRecoveryRequestSchema,
  ExamBlueprintExtractionRequestSchema,
  ExamBlueprintExtractionResponseSchema,
  GenerateExamAssessmentRequestSchema,
  GenerateExamAssessmentResponseSchema,
  GeneratedExamAssessmentDetailResponseSchema,
  GeneratedExamAssessmentListResponseSchema,
  SaveExamBlueprintDraftRequestSchema,
  type ConfirmExamBlueprintResponse,
  type ConfirmedExamBlueprintDetailResponse,
  type ConfirmedExamBlueprintListResponse,
  type ExamBlueprintDraftDetailResponse,
  type ExamBlueprintDraftListResponse,
  type ExamBlueprintExtractionCapabilitiesResponse,
  type ExamBlueprintExtractionMode,
  type ExamBlueprintExtractionResponse,
  type ExamBlueprintReviewDecisionInput,
  type ExamBlueprintWorkingDraft,
  type GenerateExamAssessmentResponse,
  type GeneratedExamAssessmentDetailResponse,
  type GeneratedExamAssessmentListResponse,
  type SourceReference,
} from "@paperforge/shared";
import { apiRequest } from "../../lib/api/client";
import { ApiClientError } from "../../lib/api/errors";

const EXTRACTION_TIMEOUT_MS = 35_000;
const AI_EXTRACTION_TIMEOUT_MS = 65_000;
const LIFECYCLE_TIMEOUT_MS = 15_000;

export async function getExamBlueprintExtractionCapabilities(
  documentId?: string,
  signal?: AbortSignal,
): Promise<ExamBlueprintExtractionCapabilitiesResponse> {
  const query = documentId ? `?documentId=${encodeURIComponent(documentId)}` : "";
  return apiRequest({
    path: `/api/v1/exams/blueprint-extraction/capabilities${query}`,
    method: "GET",
    schema: ExamBlueprintExtractionCapabilitiesResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}

export interface ExtractExamBlueprintOptions {
  readonly mode?: ExamBlueprintExtractionMode;
  readonly guidance?: string;
  readonly externalProviderAcknowledged?: boolean;
  readonly requestId?: string;
}

export async function extractExamBlueprintCandidate(
  documentId: string,
  signal: AbortSignal,
  options?: ExtractExamBlueprintOptions,
): Promise<ExamBlueprintExtractionResponse> {
  const mode: ExamBlueprintExtractionMode = options?.mode ?? "offline";
  const trimmedGuidance = options?.guidance?.trim();
  const payload = ExamBlueprintExtractionRequestSchema.parse({
    documentId,
    mode,
    ...(trimmedGuidance ? { guidance: trimmedGuidance } : {}),
    ...(options?.externalProviderAcknowledged !== undefined
      ? { externalProviderAcknowledged: options.externalProviderAcknowledged }
      : {}),
    ...(mode === "live-gemini" && options?.requestId !== undefined
      ? { requestId: options.requestId }
      : {}),
  });

  const response = await apiRequest({
    path: "/api/v1/exams/blueprint-candidates/extract",
    method: "POST",
    headers: {
      [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
    },
    body: payload,
    schema: ExamBlueprintExtractionResponseSchema,
    signal,
    timeoutMs: mode === "live-gemini" ? AI_EXTRACTION_TIMEOUT_MS : EXTRACTION_TIMEOUT_MS,
  });

  if (response.mode !== mode) {
    throw new ApiClientError({
      kind: "validation",
      message: "PaperForge returned a blueprint candidate with an unexpected extraction mode.",
    });
  }

  const [rootReference] = response.candidate.structuralSourceReferences;
  if (
    response.candidate.structuralSourceReferences.length !== 1 ||
    rootReference?.documentId.toLowerCase() !== payload.documentId.toLowerCase() ||
    rootReference.segmentId !== undefined
  ) {
    throw new ApiClientError({
      kind: "validation",
      message: "PaperForge returned a blueprint candidate for a different source document.",
    });
  }

  return response;
}

export async function recoverExamBlueprintCandidate(
  documentId: string,
  requestId: string,
  signal: AbortSignal,
  options?: { readonly guidance?: string },
): Promise<ExamBlueprintExtractionResponse> {
  const trimmedGuidance = options?.guidance?.trim();
  const payload = ExamBlueprintExtractionRecoveryRequestSchema.parse({
    documentId,
    requestId,
    ...(trimmedGuidance ? { guidance: trimmedGuidance } : {}),
  });

  const response = await apiRequest({
    path: "/api/v1/exams/blueprint-candidates/recover",
    method: "POST",
    headers: {
      [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
    },
    body: payload,
    schema: ExamBlueprintExtractionResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });

  if (response.mode !== "live-gemini") {
    throw new ApiClientError({
      kind: "validation",
      message: "PaperForge returned a recovered candidate with an unexpected extraction mode.",
    });
  }

  const [rootReference] = response.candidate.structuralSourceReferences;
  if (
    response.candidate.structuralSourceReferences.length !== 1 ||
    rootReference?.documentId.toLowerCase() !== payload.documentId.toLowerCase() ||
    rootReference.segmentId !== undefined
  ) {
    throw new ApiClientError({
      kind: "validation",
      message:
        "PaperForge returned a recovered blueprint candidate for a different source document.",
    });
  }

  return response;
}

export async function listExamBlueprintDrafts(
  signal?: AbortSignal,
): Promise<ExamBlueprintDraftListResponse> {
  return apiRequest({
    path: "/api/v1/exams/blueprint-drafts",
    method: "GET",
    schema: ExamBlueprintDraftListResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}

export interface CreateExamBlueprintDraftOptions {
  readonly mode?: ExamBlueprintExtractionMode;
  readonly stagedCandidateId?: string;
}

export async function createExamBlueprintDraft(
  documentId: string,
  signal?: AbortSignal,
  options?: CreateExamBlueprintDraftOptions,
): Promise<ExamBlueprintDraftDetailResponse> {
  const mode: ExamBlueprintExtractionMode = options?.mode ?? "offline";
  const payload = CreateExamBlueprintDraftRequestSchema.parse({
    documentId,
    mode,
    ...(options?.stagedCandidateId !== undefined
      ? { stagedCandidateId: options.stagedCandidateId }
      : {}),
  });

  return apiRequest({
    path: "/api/v1/exams/blueprint-drafts",
    method: "POST",
    headers: {
      [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
    },
    body: payload,
    schema: ExamBlueprintDraftDetailResponseSchema,
    signal,
    timeoutMs: EXTRACTION_TIMEOUT_MS,
  });
}

export async function getExamBlueprintDraft(
  draftId: string,
  signal?: AbortSignal,
): Promise<ExamBlueprintDraftDetailResponse> {
  return apiRequest({
    path: `/api/v1/exams/blueprint-drafts/${encodeURIComponent(draftId)}`,
    method: "GET",
    schema: ExamBlueprintDraftDetailResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}

export async function saveExamBlueprintDraft(
  draftId: string,
  input: {
    readonly expectedRevision: number;
    readonly workingDraft: ExamBlueprintWorkingDraft;
    readonly reviewDecisions: readonly ExamBlueprintReviewDecisionInput[];
  },
  signal?: AbortSignal,
): Promise<ExamBlueprintDraftDetailResponse> {
  const payload = SaveExamBlueprintDraftRequestSchema.parse(input);
  return apiRequest({
    path: `/api/v1/exams/blueprint-drafts/${encodeURIComponent(draftId)}`,
    method: "PUT",
    headers: {
      [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
    },
    body: payload,
    schema: ExamBlueprintDraftDetailResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}

export async function confirmExamBlueprintDraft(
  draftId: string,
  expectedRevision: number,
  signal?: AbortSignal,
): Promise<ConfirmExamBlueprintResponse> {
  const payload = ConfirmExamBlueprintDraftRequestSchema.parse({ expectedRevision });
  return apiRequest({
    path: `/api/v1/exams/blueprint-drafts/${encodeURIComponent(draftId)}/confirm`,
    method: "POST",
    headers: {
      [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
    },
    body: payload,
    schema: ConfirmExamBlueprintResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}

export async function listConfirmedExamBlueprints(
  signal?: AbortSignal,
): Promise<ConfirmedExamBlueprintListResponse> {
  return apiRequest({
    path: "/api/v1/exams/blueprints",
    method: "GET",
    schema: ConfirmedExamBlueprintListResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}

export async function getConfirmedExamBlueprint(
  blueprintId: string,
  signal?: AbortSignal,
): Promise<ConfirmedExamBlueprintDetailResponse> {
  return apiRequest({
    path: `/api/v1/exams/blueprints/${encodeURIComponent(blueprintId)}`,
    method: "GET",
    schema: ConfirmedExamBlueprintDetailResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}

export async function generateExamAssessment(
  input: {
    readonly blueprintId: string;
    readonly instructionalReferences: readonly SourceReference[];
    readonly requestId?: string;
  },
  signal?: AbortSignal,
): Promise<GenerateExamAssessmentResponse> {
  const payload = GenerateExamAssessmentRequestSchema.parse({
    blueprintId: input.blueprintId,
    instructionalReferences: input.instructionalReferences,
    mode: "mock",
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
  });

  return apiRequest({
    path: "/api/v1/exams/generate",
    method: "POST",
    headers: {
      [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
    },
    body: payload,
    schema: GenerateExamAssessmentResponseSchema,
    signal,
    timeoutMs: EXTRACTION_TIMEOUT_MS,
  });
}

export async function listGeneratedExamAssessments(
  blueprintId?: string,
  signal?: AbortSignal,
): Promise<GeneratedExamAssessmentListResponse> {
  const query = blueprintId ? `?blueprintId=${encodeURIComponent(blueprintId)}` : "";
  return apiRequest({
    path: `/api/v1/exams/assessments${query}`,
    method: "GET",
    schema: GeneratedExamAssessmentListResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}

export async function getGeneratedExamAssessment(
  assessmentId: string,
  signal?: AbortSignal,
): Promise<GeneratedExamAssessmentDetailResponse> {
  return apiRequest({
    path: `/api/v1/exams/assessments/${encodeURIComponent(assessmentId)}`,
    method: "GET",
    schema: GeneratedExamAssessmentDetailResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}
