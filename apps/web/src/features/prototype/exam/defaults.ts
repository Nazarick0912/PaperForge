import type { ExamPaper } from "../types";
export type CoverDetails = Pick<
  ExamPaper,
  | "courseCode"
  | "courseTitle"
  | "courseTitleMalay"
  | "school"
  | "institution"
  | "heading"
  | "session"
  | "sitting"
  | "assessment"
  | "durationMinutes"
  | "format"
>;
const courses = new Map([
  ["CSC 2103", ["Data Structures and Algorithms", "Computing"]],
  ["MTH 1204", ["Linear Algebra", "Mathematical Sciences"]],
  ["BIO 1105", ["Cell Biology", "Biological Sciences"]],
  ["ECO 1101", ["Principles of Microeconomics", "Economics"]],
]);

export const templates = {
  "Final examination": "SULIT, marks out of 100, answers in a booklet",
  "Mixed test": "Structured and multiple choice, answers on the paper",
  "Objective test": "Multiple choice only",
};
export type Template = keyof typeof templates;
export function defaults(template: Template, courseCode: string): CoverDetails {
  const final = template === "Final examination",
    mixed = template === "Mixed test";
  const [courseTitle, school] = courses.get(courseCode) ?? [];
  return {
    institution: "Universiti Seri Kinta",
    school: school ? "School of " + school : "",
    courseCode,
    courseTitle: courseTitle ?? "",
    courseTitleMalay: "",
    session: "2026/2027 Academic Session",
    sitting: "",
    heading: final ? "Second Semester Examination" : "Semester Test",
    assessment: final ? "" : mixed ? "TEST 2" : "OBJECTIVE TEST",
    durationMinutes: final ? 180 : mixed ? 60 : 30,
    format: {
      confidential: final,
      bilingual: false,
      candidateBox: !final,
      restartNumbering: false,
      markStyle: final ? "fraction" : "marks",
      answerSpace: final ? "none" : "medium",
    },
  };
}
