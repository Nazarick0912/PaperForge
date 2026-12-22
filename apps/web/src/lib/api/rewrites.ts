import {
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamLeafQuestionSchema,
  QuizQuestionSchema,
} from "@paperforge/shared";

import { COMPATIBLE_MODEL_TIMEOUT_MS } from "./client";
import {
  QuestionRewriteSchema,
  sessionRequest,
  withMatchingId,
  type RewriteRequest,
} from "./overhaul-contracts";

const examRewriteSchema = QuestionRewriteSchema(ExamLeafQuestionSchema);
const quizRewriteSchema = QuestionRewriteSchema(QuizQuestionSchema);

function rewritePath(kind: "exams" | "quizzes", assessmentId: string, questionId: string) {
  return `/api/v1/${kind}/assessments/${encodeURIComponent(assessmentId)}/questions/${encodeURIComponent(questionId)}/rewrite`;
}

export function rewriteExamQuestion(
  assessmentId: string,
  questionId: string,
  input: RewriteRequest,
  signal?: AbortSignal,
) {
  return sessionRequest({
    path: rewritePath("exams", assessmentId, questionId),
    method: "POST",
    headers: { [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE },
    body: input,
    schema: withMatchingId(examRewriteSchema, (result) => result.questionId, questionId),
    timeoutMs: COMPATIBLE_MODEL_TIMEOUT_MS,
    signal,
  });
}

export function rewriteQuizQuestion(
  assessmentId: string,
  questionId: string,
  input: RewriteRequest,
  signal?: AbortSignal,
) {
  return sessionRequest({
    path: rewritePath("quizzes", assessmentId, questionId),
    method: "POST",
    headers: { "X-PaperForge-Intent": "quiz-generation" },
    body: input,
    schema: withMatchingId(quizRewriteSchema, (result) => result.questionId, questionId),
    timeoutMs: COMPATIBLE_MODEL_TIMEOUT_MS,
    signal,
  });
}
