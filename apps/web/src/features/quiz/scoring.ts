import type { QuizTextMatchingPolicy } from "@paperforge/shared";
import type { QuizQuestionDoc } from "../../lib/workspace";

export type Attempt = { value: string; checked: boolean };

export function comparisonKey(value: string, policy: QuizTextMatchingPolicy) {
  const text = policy.trimWhitespace ? value.trim() : value;
  return policy.caseSensitive ? text : text.toLowerCase();
}

function matches(value: string, accepted: string[], policy: QuizTextMatchingPolicy) {
  const key = comparisonKey(value, policy);
  return accepted.some((candidate) => comparisonKey(candidate, policy) === key);
}

export function modelResponse(question: QuizQuestionDoc) {
  if (question.kind === "shortAnswer" && question.answer.mode === "modelAnswer")
    return question.answer;
}

export function correct(q: QuizQuestionDoc, attempt?: Attempt) {
  if (!attempt?.checked) return undefined;
  const { value } = attempt;
  switch (q.kind) {
    case "mcq":
      return value.toLowerCase() === q.correctOptionId.toLowerCase();
    case "trueFalse":
      return value === String(q.correctAnswer);
    case "fillInBlank":
      return matches(value, q.acceptedAnswers, q.matchingPolicy);
    case "shortAnswer":
      return q.answer.mode === "exact"
        ? matches(value, q.answer.acceptedAnswers, q.answer.matchingPolicy)
        : null;
  }
}
export function response(q: QuizQuestionDoc, value: string) {
  if (q.kind === "trueFalse") return value === "true" ? "True" : "False";
  return q.kind === "mcq"
    ? (q.options.find((option) => option.id === value)?.content ?? "")
    : value;
}
export function answer(q: QuizQuestionDoc) {
  switch (q.kind) {
    case "mcq":
      return (
        q.options.find((option) => correct(q, { checked: true, value: option.id }))?.content ?? ""
      );
    case "trueFalse":
      return q.correctAnswer ? "True" : "False";
    case "fillInBlank":
      return q.acceptedAnswers.join(", ");
    case "shortAnswer":
      return q.answer.mode === "exact" ? q.answer.acceptedAnswers.join(", ") : q.answer.modelAnswer;
  }
}
export function score(questions: QuizQuestionDoc[], attempts: Record<string, Attempt>) {
  let checked = 0;
  let available = 0;
  let earned = 0;
  let selfCheck = 0;
  for (const question of questions) {
    const result = correct(question, attempts[question.id]);
    const marks = question.marksHundredths || 0;
    if (result !== undefined) checked++;
    if (modelResponse(question)) selfCheck += marks;
    else available += marks;
    if (result) earned += marks;
  }
  return { checked, available, earned, selfCheck };
}
