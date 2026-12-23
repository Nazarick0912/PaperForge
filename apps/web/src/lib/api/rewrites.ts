import {
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamQuestionRewriteResponseSchema,
  QuizQuestionRewriteResponseSchema,
  type QuestionRewriteRequest,
} from "@paperforge/shared";

import { apiRequest, COMPATIBLE_MODEL_TIMEOUT_MS } from "./client";

function rewritePath(kind: "exams" | "quizzes", assessmentId: string, questionId: string) {
  return `/api/v1/${kind}/assessments/${encodeURIComponent(assessmentId)}/questions/${encodeURIComponent(questionId)}/rewrite`;
}

export function rewriteExamQuestion(
  assessmentId: string,
  questionId: string,
  input: QuestionRewriteRequest,
  signal?: AbortSignal,
) {
  return apiRequest({
    path: rewritePath("exams", assessmentId, questionId),
    method: "POST",
    headers: { [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE },
    body: input,
    schema: ExamQuestionRewriteResponseSchema.refine(
      (result) => result.questionId.toLowerCase() === questionId.toLowerCase(),
    ),
    timeoutMs: COMPATIBLE_MODEL_TIMEOUT_MS,
    signal,
  });
}

export function rewriteQuizQuestion(
  assessmentId: string,
  questionId: string,
  input: QuestionRewriteRequest,
  signal?: AbortSignal,
) {
  return apiRequest({
    path: rewritePath("quizzes", assessmentId, questionId),
    method: "POST",
    headers: { "X-PaperForge-Intent": "quiz-generation" },
    body: input,
    schema: QuizQuestionRewriteResponseSchema.refine(
      (result) => result.questionId.toLowerCase() === questionId.toLowerCase(),
    ),
    timeoutMs: COMPATIBLE_MODEL_TIMEOUT_MS,
    signal,
  });
}
