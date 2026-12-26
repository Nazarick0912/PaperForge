import {
  ConfirmExamBlueprintDraftRequestSchema,
  ConfirmExamBlueprintResponseSchema,
  CreateExamBlueprintDraftRequestSchema,
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintDraftDetailResponseSchema,
  ExamBlueprintDraftListResponseSchema,
  ExamBlueprintExtractionCapabilitiesResponseSchema,
  ExamBlueprintExtractionRequestSchema,
  ExamBlueprintExtractionRecoveryRequestSchema,
  RecoverGeneratedExamRequestSchema,
  ExamBlueprintExtractionResponseSchema,
  ExamGenerationCapabilitiesResponseSchema,
  GenerateExamAssessmentRequestSchema,
  GenerateExamAssessmentResponseSchema,
  SaveExamBlueprintDraftRequestSchema,
  type ConfirmExamBlueprintResponse,
  type ExamBlueprintDraftDetailResponse,
  type ExamBlueprintDraftListResponse,
  type ExamBlueprintExtractionCapabilitiesResponse,
  type ExamBlueprintExtractionMode,
  type ExamBlueprintExtractionResponse,
  type ExamBlueprintReviewDecisionInput,
  type ExamBlueprintWorkingDraft,
  type ExamGenerationCapabilitiesResponse,
  type ExamGenerationMode,
  type GenerateExamAssessmentRequest,
  type GenerateExamAssessmentResponse,
  type SourceReference,
} from "@paperforge/shared";
import { apiRequest, COMPATIBLE_MODEL_TIMEOUT_MS } from "./client";
import { ApiClientError } from "./errors";

const EXTRACTION_TIMEOUT_MS = 35_000;
const AI_EXTRACTION_TIMEOUT_MS = 65_000;
const AI_GENERATION_TIMEOUT_MS = 65_000;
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
  readonly recoverOnly?: boolean;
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
    ...(mode !== "offline" && options?.requestId !== undefined
      ? { requestId: options.requestId }
      : {}),
  });

  const response = await apiRequest({
    path: options?.recoverOnly
      ? "/api/v1/exams/blueprint-candidates/recover"
      : "/api/v1/exams/blueprint-candidates/extract",
    method: "POST",
    headers: {
      [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
    },
    body: options?.recoverOnly
      ? ExamBlueprintExtractionRecoveryRequestSchema.parse({
          documentId,
          requestId: payload.requestId,
          guidance: payload.guidance,
        })
      : payload,
    schema: ExamBlueprintExtractionResponseSchema,
    signal,
    timeoutMs:
      mode === "openai-compatible"
        ? COMPATIBLE_MODEL_TIMEOUT_MS
        : mode === "live-gemini"
          ? AI_EXTRACTION_TIMEOUT_MS
          : EXTRACTION_TIMEOUT_MS,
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
  readonly title?: string;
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
    ...(options?.title !== undefined ? { title: options.title } : {}),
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

export async function getExamGenerationCapabilities(
  input?: {
    readonly blueprintId?: string;
    readonly instructionalReferences?: readonly SourceReference[];
  },
  signal?: AbortSignal,
): Promise<ExamGenerationCapabilitiesResponse> {
  const params = new URLSearchParams();
  if (input?.blueprintId) {
    params.append("blueprintId", input.blueprintId);
    if (input.instructionalReferences && input.instructionalReferences.length > 0) {
      for (const ref of input.instructionalReferences) {
        params.append(
          "ref",
          ref.segmentId !== undefined ? `${ref.documentId}:${ref.segmentId}` : ref.documentId,
        );
      }
    }
  }
  const queryString = params.toString();
  // A large page selection can exceed a browser or proxy's request-line limit.
  if (queryString.length > 7500 && input?.blueprintId) {
    return apiRequest({
      path: "/api/v1/exams/generation/capabilities",
      method: "POST",
      headers: { [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE },
      body: {
        blueprintId: input.blueprintId,
        instructionalReferences: input.instructionalReferences,
      },
      schema: ExamGenerationCapabilitiesResponseSchema,
      signal,
      timeoutMs: LIFECYCLE_TIMEOUT_MS,
    });
  }
  const path =
    queryString.length > 0
      ? `/api/v1/exams/generation/capabilities?${queryString}`
      : "/api/v1/exams/generation/capabilities";

  return apiRequest({
    path,
    method: "GET",
    schema: ExamGenerationCapabilitiesResponseSchema,
    signal,
    timeoutMs: LIFECYCLE_TIMEOUT_MS,
  });
}

export async function generateExamAssessment(
  input: {
    readonly instructionalReferences: readonly SourceReference[];
    readonly recoverOnly?: boolean;
    readonly externalProviderAcknowledged?: boolean;
    readonly requestId?: string;
  } & (
    | {
        readonly blueprintId: string;
        readonly plan?: never;
        readonly mode?: ExamGenerationMode;
      }
    | {
        readonly blueprintId?: never;
        readonly plan: NonNullable<GenerateExamAssessmentRequest["plan"]>;
        readonly mode?: Exclude<ExamGenerationMode, "live-gemini">;
      }
  ),
  signal?: AbortSignal,
): Promise<GenerateExamAssessmentResponse> {
  const mode: ExamGenerationMode = input.mode ?? "mock";
  const payload = GenerateExamAssessmentRequestSchema.parse({
    blueprintId: input.blueprintId,
    plan: input.plan,
    instructionalReferences: input.instructionalReferences,
    mode,
    ...(mode === "live-gemini" && input.externalProviderAcknowledged !== undefined
      ? { externalProviderAcknowledged: input.externalProviderAcknowledged }
      : {}),
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
  });

  const response = await apiRequest({
    path: input.recoverOnly ? "/api/v1/exams/generate/recover" : "/api/v1/exams/generate",
    method: "POST",
    headers: {
      [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
    },
    body: input.recoverOnly
      ? RecoverGeneratedExamRequestSchema.parse({
          blueprintId: payload.blueprintId,
          instructionalReferences: payload.instructionalReferences,
          requestId: payload.requestId,
        })
      : payload,
    schema: GenerateExamAssessmentResponseSchema,
    signal,
    timeoutMs:
      mode === "openai-compatible"
        ? COMPATIBLE_MODEL_TIMEOUT_MS
        : mode === "live-gemini"
          ? AI_GENERATION_TIMEOUT_MS
          : EXTRACTION_TIMEOUT_MS,
  });

  if (response.mode !== mode) {
    throw new ApiClientError({
      kind: "validation",
      message: "PaperForge returned an examination draft with an unexpected generation mode.",
    });
  }

  if (
    payload.blueprintId !== undefined &&
    response.assessment.blueprintId !== undefined &&
    response.assessment.blueprintId.toLowerCase() !== payload.blueprintId.toLowerCase()
  ) {
    throw new ApiClientError({
      kind: "validation",
      message: "PaperForge returned an examination draft for a different confirmed blueprint.",
    });
  }

  return response;
}
