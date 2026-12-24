import { parseRichText } from "../../lib/workspace/rich-text";
import { QuizQuestionKindSchema, parseMarkUnits, type QuizQuestionKind } from "@paperforge/shared";
import {
  draftDoc,
  getWorkspace,
  isStarterText,
  newQuizQuestion,
  withFreshIds,
  type QuizDoc,
  type QuizQuestionDoc,
} from "../../lib/workspace";

export const kinds = QuizQuestionKindSchema.options;
export const labels: Record<QuizQuestionKind, string> = {
  mcq: "Multiple choice",
  trueFalse: "True / False",
  fillInBlank: "Fill in the blank",
  shortAnswer: "Short answer",
};
export const capitalise = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
export const letter = (index: number) =>
  index < 26 ? String.fromCharCode(65 + index) : String(index + 1);

export function move<T>(items: T[], from: number, to: number) {
  const next = [...items];
  next.splice(to, 0, next.splice(from, 1)[0]!);
  return next;
}

export function asType(question: QuizQuestionDoc, kind: QuizQuestionKind): QuizQuestionDoc {
  if (question.kind === kind) return question;
  const { id, prompt, explanation, marksHundredths, difficulty, cognitiveLevel, sourceReferences } =
    question;
  const next = newQuizQuestion(kind);
  const moveToContext = kind === "fillInBlank" && parseRichText(prompt).some((part) => part.code);
  return {
    ...next,
    id,
    ...(moveToContext && { context: prompt }),
    prompt:
      moveToContext || (kind === "fillInBlank" && isStarterText(prompt, "prompt"))
        ? next.prompt
        : prompt,
    explanation,
    marksHundredths,
    difficulty,
    cognitiveLevel,
    sourceReferences,
  };
}

export const defaultMatchingPolicy = { caseSensitive: false, trimWhitespace: true };

export function discardedAnswerFields(question: QuizQuestionDoc): string[] {
  switch (question.kind) {
    case "mcq": {
      if (!question.options.some(({ content }) => content.trim()))
        return question.correctOptionId ? ["the correct choice"] : [];
      const choices = "the " + question.options.length + " choices";
      return [question.correctOptionId ? choices + " and their correct answer" : choices];
    }
    case "trueFalse":
      return question.correctAnswer === false ? ["the correct answer"] : [];
    case "fillInBlank":
    case "shortAnswer": {
      const fields: string[] = [];
      if (question.kind === "fillInBlank" && question.context?.trim()) fields.push("the context");
      const answer = question.kind === "fillInBlank" ? question : question.answer;
      if ("acceptedAnswers" in answer) {
        if (answer.acceptedAnswers.some((text) => text.trim())) fields.push("the accepted answers");
        if (answer.matchingPolicy.caseSensitive || !answer.matchingPolicy.trimWhitespace)
          fields.push("the matching settings");
      } else {
        if (answer.modelAnswer.trim()) fields.push("the model answer");
        if (answer.guidance?.trim()) fields.push("the marking guidance");
      }
      return fields;
    }
  }
}

export function copyQuestion(doc: QuizDoc, question: QuizQuestionDoc) {
  return withFreshIds({ ...doc, questions: [question] }).questions[0]!;
}

export function readMarks(value: string) {
  return parseMarkUnits(value) ?? "";
}

export async function savedQuiz(id: string, save: () => Promise<boolean>) {
  const saved = getWorkspace();
  if (saved.saving[id]) throw new Error("Wait for the save to finish, then try again.");
  if (saved.workingCopies[id] && !(await save())) {
    throw new Error(getWorkspace().errors[id] ?? "Save your changes, then try again.");
  }
  const current = getWorkspace();
  if (current.userId !== saved.userId) throw new Error("Your session has changed.");
  if (draftDoc(current, id)?.kind !== "quiz") throw new Error("Quiz not found.");
  if (current.workingCopies[id]) throw new Error("The quiz changed while saving. Try again.");
  const base = current.bases[id];
  if (base && "kind" in base && base.kind === "quiz") return base;
  throw new Error("Quiz not found.");
}
