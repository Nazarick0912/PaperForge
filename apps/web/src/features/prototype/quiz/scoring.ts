import type { QuizQuestion as Question } from "../types";
import { normalise, letter } from "./questions";
export type Attempt = { value: string; checked: boolean; self?: boolean };
export function correct(q: Question, attempt?: Attempt): boolean | undefined {
  if (!attempt?.checked) return;
  switch (q.type) {
    case "mcq":
      return attempt.value === q.correctChoiceId;
    case "trueFalse":
      return attempt.value === String(q.answer);
    case "fillBlank":
      return q.answers.some((answer) => normalise(answer) === normalise(attempt.value));
    case "shortAnswer":
      return attempt.self;
  }
}
export function response(q: Question, value: string) {
  if (q.type === "trueFalse") return value === "true" ? "True" : "False";
  if (q.type !== "mcq") return value;
  const i = q.choices.findIndex((c) => c.id === value);
  return i < 0 ? "" : letter(i) + ". " + q.choices[i]!.text;
}
export function answer(q: Question) {
  switch (q.type) {
    case "mcq":
      return response(q, q.correctChoiceId);
    case "trueFalse":
      return response(q, String(q.answer));
    case "shortAnswer":
      return q.modelAnswer;
    case "fillBlank":
      return q.answers.join(" / ");
  }
}
// In some authored variants the worked solution doubles as the model answer.
export function hasSeparateExplanation(q: Question) {
  return (
    !!q.explanation.trim() &&
    (q.type !== "shortAnswer" || q.explanation.trim() !== q.modelAnswer.trim())
  );
}
export function score(questions: Question[], attempts: Record<string, Attempt>) {
  let earned = 0,
    checked = 0;
  for (const q of questions) {
    const result = correct(q, attempts[q.id]);
    if (result !== undefined) checked++;
    if (result) earned += q.marks;
  }
  return { checked, earned };
}
