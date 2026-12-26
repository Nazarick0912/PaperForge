import {
  assessmentMarks,
  formatMarkUnits,
  MARK_UNITS_PER_MARK,
  type Assessment,
} from "@paperforge/shared";
import type { ExamDoc, ExamNode, ExamSectionDoc, QuizDoc } from "./types";

// Aggregate in hundredths throughout. Only the display helpers return marks.
export function nodeUnits(node: ExamNode): number {
  return node.kind === "question"
    ? node.marksHundredths || 0
    : node.children.reduce((n, c) => n + nodeUnits(c), 0);
}
export function sectionUnits(section: ExamSectionDoc) {
  const policy = section.answeringPolicy;
  if (policy.mode === "choose")
    return section.items.length ? policy.requiredCount * nodeUnits(section.items[0]!) : 0;
  return section.items.reduce((n, c) => n + nodeUnits(c), 0);
}
export function totalUnits(doc: ExamDoc | QuizDoc | Assessment) {
  if (!("courseCode" in doc)) return assessmentMarks(doc);
  return doc.kind === "quiz"
    ? doc.questions.reduce((n, q) => n + (q.marksHundredths || 0), 0)
    : doc.sections.reduce((n, s) => n + sectionUnits(s), 0);
}
export const questionMarks = (q: ExamNode) => nodeUnits(q) / MARK_UNITS_PER_MARK;
export const sectionMarks = (s: ExamSectionDoc) => sectionUnits(s) / MARK_UNITS_PER_MARK;
export const paperMarks = (doc: ExamDoc) => totalUnits(doc) / MARK_UNITS_PER_MARK;
export const quizMarks = (doc: QuizDoc) => totalUnits(doc) / MARK_UNITS_PER_MARK;
export const formatMarks = (units: number | "") =>
  Number.isSafeInteger(units) && units && units > 0 ? formatMarkUnits(units) : "0";
export const marksNoun = (units: number | "" | null) =>
  units === MARK_UNITS_PER_MARK ? "mark" : "marks";
/** Marks with their unit, such as "1 mark" or "2.5 marks". */
export const countMarks = (units: number | "") => formatMarks(units) + " " + marksNoun(units);
