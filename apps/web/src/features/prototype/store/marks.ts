import { tree, walk, scored } from "../exam/tree";
import type { ExamQuestion, ExamSection, ExamPaper, Quiz } from "../types";
export function questionMarks(q: ExamQuestion) {
  return walk(tree(q))
    .filter(scored)
    .reduce((sum, p) => sum + p.node.marks, 0);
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
