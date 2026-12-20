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
const LIFECYCLE_TIMEOUT_MS = 15_000;

export async function extractExamBlueprintCandidate(
  documentId: string,
  signal: AbortSignal,
): Promise<ExamBlueprintExtractionResponse> {
  const payload = ExamBlueprintExtractionRequestSchema.parse({
    documentId,
    mode: "offline",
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
    timeoutMs: EXTRACTION_TIMEOUT_MS,
  });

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

export async function createExamBlueprintDraft(
  documentId: string,
  signal?: AbortSignal,
): Promise<ExamBlueprintDraftDetailResponse> {
  const payload = CreateExamBlueprintDraftRequestSchema.parse({
    documentId,
    mode: "offline",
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
