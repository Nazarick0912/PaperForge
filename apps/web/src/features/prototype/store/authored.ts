import { findBankItem, seedDocs } from "../data";
import { mediumPrompts } from "../data/quizzes";
import type { ExamQuestion, QuizQuestion, ExamPart } from "../types";

// Ignore instance ids, including the fresh choice ids assigned on duplication.
function quizContent(q: QuizQuestion) {
  const answer =
    q.type === "mcq"
      ? [q.choices.map((c) => c.text), q.choices.findIndex((c) => c.id === q.correctChoiceId)]
      : q.type === "trueFalse"
        ? q.answer
        : q.type === "fillBlank"
          ? q.answers
          : [q.modelAnswer, q.keywords];
  return JSON.stringify([q.prompt, q.type, answer, q.explanation, q.marks]);
}

function examContent(q: ExamQuestion) {
  function part(p: ExamPart) {
    return [p.stem, p.marks, p.answerLines, p.marking.map((m) => [m.text, m.marks])];
  }
  return JSON.stringify([q.figureId, part(q), q.parts.map(part)]);
}

// A generated paper can allocate different marks from the source bank.
export function authoredExam(q: ExamQuestion) {
  return { ...q, authored: examContent(q) };
}
export function isEdited(q: ExamQuestion | QuizQuestion) {
  if ("stem" in q) {
    if (q.authored) return q.authored !== examContent(q);
    const row = findBankItem(q);
    return (
      !row ||
      ![row, ...Object.values(row.variants)].some((item) => examContent(item) === examContent(q))
    );
  }
  const row = findBankItem(q);
  if (!row) return true;
  const versions: QuizQuestion[] = [row, ...Object.values(row.variants)];
  const medium = mediumPrompts[row.id];
  if (medium) versions.push({ ...row, prompt: medium });
  // Some seeded quizzes intentionally start with incomplete explanations.
  if (
    q.id === row.id &&
    seedDocs.some(
      (doc) =>
        doc.kind === "quiz" && doc.questions.some((item) => item.id === q.id && !item.explanation),
    )
  )
    versions.push({ ...row, explanation: "" }, { ...row.variants.reworded, explanation: "" });
  return !versions.some((item) => quizContent(item) === quizContent(q));
}
