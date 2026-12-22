import { quizIssues } from "../store/outstanding";
import type { QuizQuestion as Question, QuizQuestionBase } from "../types";
export type Kind = Question["type"];
export const kinds: Kind[] = ["mcq", "trueFalse", "fillBlank", "shortAnswer"];
export function asType(q: QuizQuestionBase | Question, type: Kind): Question {
  const {
    id,
    origin,
    prompt,
    marks,
    topic,
    explanation,
    citation,
    difficulty,
    otherAnswers = [],
    ...answer
  } = q;
  const base: QuizQuestionBase = {
    id,
    origin,
    prompt,
    marks,
    topic,
    explanation,
    citation,
    difficulty,
  };
  if ("type" in answer) {
    if (answer.type === type) return q as Question;
    base.otherAnswers = [...otherAnswers.filter((a) => a.type !== type), answer];
    const restored = otherAnswers.find((a) => a.type === type);
    if (restored) return { ...base, ...restored };
  }
  switch (type) {
    case "mcq":
      return {
        ...base,
        type,
        choices: Array.from({ length: 4 }, () => ({ text: "", id: crypto.randomUUID() })),
        correctChoiceId: "",
      };
    case "trueFalse":
      return { ...base, type, answer: true };
    case "shortAnswer":
      return { ...base, type, keywords: [], modelAnswer: "" };
    case "fillBlank":
      return { ...base, type, answers: [] };
  }
}
export const issue = (q: Question) =>
  quizIssues(q).find((item) => item.field !== "explanation")?.text;
export function fresh(q: Question): Question {
  const id = crypto.randomUUID();
  if (q.type !== "mcq") return { ...q, id };
  const index = q.choices.findIndex((c) => c.id === q.correctChoiceId);
  const choices = q.choices.map((c) => ({ ...c, id: crypto.randomUUID() }));
  return { ...q, id, choices, correctChoiceId: choices[index]?.id ?? "" };
}
