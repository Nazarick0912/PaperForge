import {
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  AssessmentIdSchema,
  DocumentMetadataResponseSchema,
  DocumentMetadataUpdateSchema,
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  checkQuizGenerationConformity,
  type QuizAssessment,
  type QuizGenerationConfig,
} from "@paperforge/shared";

import { apiRequest, COMPATIBLE_MODEL_TIMEOUT_MS } from "./client";
import { ApiClientError } from "./errors";

const QUIZ_GENERATION_TIMEOUT_MS = 35_000;

export function setGeneratedQuizCourse(id: string, courseCode: string, signal: AbortSignal) {
  const assessmentId = AssessmentIdSchema.parse(id);
  return apiRequest({
    path: "/api/v1/assessments/" + assessmentId,
    method: "PATCH",
    headers: { [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE },
    body: DocumentMetadataUpdateSchema.parse({ courseCode: courseCode || null }),
    schema: DocumentMetadataResponseSchema.refine(
      (meta) => meta.id.toLowerCase() === assessmentId.toLowerCase(),
    ),
    signal,
  });
}

export async function requestQuizGeneration(
  config: QuizGenerationConfig,
  signal: AbortSignal,
  generator: "mock" | "openai-compatible",
): Promise<QuizAssessment> {
  const payload = QuizGenerationConfigSchema.parse(config);

  const quiz = await apiRequest({
    path: "/api/v1/quizzes/generate",
    method: "POST",
    headers: {
      "X-PaperForge-Intent": "quiz-generation",
      "X-PaperForge-Generator": generator,
    },
    body: payload,
    schema: QuizAssessmentSchema,
    signal,
    timeoutMs:
      generator === "openai-compatible" ? COMPATIBLE_MODEL_TIMEOUT_MS : QUIZ_GENERATION_TIMEOUT_MS,
  });

  if (!checkQuizGenerationConformity(quiz, payload).conforms) {
    throw new ApiClientError({
      kind: "validation",
      message: "The returned quiz does not match the validated settings.",
    });
  }

  return quiz;
}
