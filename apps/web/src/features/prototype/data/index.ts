import { allClaims } from "../exam/claims";
import type { ExamQuestion, QuizQuestion, Slide, SubjectId } from "../types";
import type { QuestionTemplate, SlideTemplate } from "./bank";
import { exams } from "./exams";
import { quizzes } from "./quizzes";
import { slides } from "./slides";
import { generalTemplates } from "./general";
export { seedSources, sectionsForUpload, recogniseSubject } from "./sources";
export { seedDocs } from "./seeds";
export { generalTemplates };
export { availableSlides, draftOutline } from "./outline";
export { answerLines } from "./bank";
export type { QuestionTemplate, SlideTemplate } from "./bank";

const reading = generalTemplates("Critical reading", "the assigned text");
export const examBank = (subject: SubjectId) =>
  subject === "general" ? reading.exam : exams[subject];
export const quizBank = (subject: SubjectId) =>
  subject === "general" ? reading.quiz : quizzes[subject];
export const slideBank = (subject: SubjectId) =>
  subject === "general" ? reading.slides : slides[subject];

function editSlide(item: Slide): SlideTemplate {
  const shortened = structuredClone(item);
  const withExample = structuredClone(item);
  const simplified = structuredClone(item);
  const example = "Try it with a case from your own course.";
  switch (withExample.layout) {
    case "title":
      withExample.subtitle += " " + example;
      break;
    case "callout":
      withExample.support += " " + example;
      break;
    case "bullets":
      withExample.bullets.push(example);
      break;
    case "diagram":
      withExample.points.push(example);
      break;
    case "two-column":
      withExample.right.push(example);
      break;
  }
  simplified.title = "In brief • " + item.title;
  return { ...item, variants: { shortened, withExample, simplified } };
}
export function rowKey(origin?: string) {
  return origin?.replace(/-[ehrsgn]$/, "");
}

export function findBankItem(item: ExamQuestion): QuestionTemplate<ExamQuestion> | undefined;
export function findBankItem(item: QuizQuestion): QuestionTemplate<QuizQuestion> | undefined;
export function findBankItem(item: Slide): SlideTemplate;
export function findBankItem(item: ExamQuestion | QuizQuestion | Slide) {
  const key = rowKey(item.origin);
  if ("stem" in item)
    return [...Object.values(exams).flat(), ...allClaims, ...reading.exam].find(
      (q) => q.id === key,
    );
  if ("prompt" in item)
    return [...Object.values(quizzes).flat(), ...reading.quiz].find(
      (q) => q.id === key && item.type === q.type,
    );
  return (
    [...Object.values(slides).flat(), ...reading.slides].find((s) => s.id === key) ??
    editSlide(item)
  );
}
