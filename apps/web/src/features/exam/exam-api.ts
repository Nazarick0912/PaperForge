import {
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintExtractionRequestSchema,
  ExamBlueprintExtractionResponseSchema,
  type ExamBlueprintExtractionResponse,
} from "@paperforge/shared";
import { apiRequest } from "../../lib/api/client";
import { ApiClientError } from "../../lib/api/errors";

const EXTRACTION_TIMEOUT_MS = 35_000;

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
