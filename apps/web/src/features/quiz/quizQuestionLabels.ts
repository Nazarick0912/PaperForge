import type { QuizQuestionKind } from "@paperforge/shared";

export const QUIZ_QUESTION_KIND_LABELS: Record<QuizQuestionKind, string> = {
  mcq: "Multiple choice",
  trueFalse: "True/False",
  fillInBlank: "Fill-in-the-blank",
  shortAnswer: "Short answer",
};
