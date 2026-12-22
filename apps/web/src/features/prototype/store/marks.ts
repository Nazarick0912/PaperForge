import type { ExamQuestion, ExamSection, ExamPaper, Quiz } from "../types";
export function questionMarks(q: ExamQuestion) {
  return q.parts.length ? q.parts.reduce((sum, p) => sum + p.marks, 0) : q.marks;
}
export function sectionMarks(s: ExamSection) {
  return s.questions.reduce((sum, q) => sum + questionMarks(q), 0);
}
export function paperMarks(p: ExamPaper) {
  return p.sections.reduce((sum, s) => sum + sectionMarks(s), 0);
}
export function quizMarks(q: Quiz) {
  return q.questions.reduce((sum, item) => sum + item.marks, 0);
}
