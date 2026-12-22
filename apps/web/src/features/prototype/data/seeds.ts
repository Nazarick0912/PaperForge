import { osFinal, forensicsTest } from "./papers";
import type {
  Doc,
  ExamPaper,
  ExamQuestion,
  Quiz,
  QuizQuestion,
  Slide,
  SlideDeck,
  SubjectId,
} from "../types";
import { daysAgo } from "./sources";
import { exams } from "./exams";
import { quizzes } from "./quizzes";
import { seedSlides } from "./slides";

type Subject = Exclude<SubjectId, "general">;
const courses = {
  algorithms: ["CSC 2103", "Data Structures and Algorithms", "Computing"],
  "linear-algebra": ["MTH 1204", "Linear Algebra", "Mathematical Sciences"],
  "cell-biology": ["BIO 1105", "Cell Biology", "Biological Sciences"],
  microeconomics: ["ECO 1101", "Principles of Microeconomics", "Economics"],
} as const;

function draft(
  id: string,
  title: string,
  subject: Subject,
  sourceIds: string[],
  age: number,
  ready: boolean,
) {
  return {
    id,
    title,
    courseCode: courses[subject][0],
    sourceIds,
    createdAt: daysAgo(age + 3),
    updatedAt: daysAgo(age),
    status: ready ? ("ready" as const) : ("draft" as const),
    dueOn: ready ? undefined : daysAgo(-Math.ceil(age + 4)).slice(0, 10),
  };
}
// Materialise just the public document shape. Working copies must never
// mutate a bank row or carry its alternative answers into session storage.
function materialise<T>(item: T & { variants: unknown }): T {
  const copy = { ...item };
  Reflect.deleteProperty(copy, "variants");
  Reflect.deleteProperty(copy, "discussion");
  Reflect.deleteProperty(copy, "short");
  Reflect.deleteProperty(copy, "expectedAnswer");
  return structuredClone(copy);
}
function paper(
  id: string,
  title: string,
  subject: Subject,
  sources: string[],
  age: number,
  ready: boolean,
  targetMarks: number,
  split: number,
  indices: number[],
): ExamPaper {
  const [, courseTitle, school] = courses[subject];
  const questions = indices.map((n) => materialise<ExamQuestion>(exams[subject][n - 1]!));
  return {
    ...draft(id, title, subject, sources, age, ready),
    kind: "exam",
    institution: "Universiti Seri Kinta",
    school: "School of " + school,
    heading: id === "final" ? "First Semester Examination" : title,
    session: "2026/2027 Academic Session",
    sitting: "",
    assessment: "",
    courseTitleMalay: "",
    format: {
      confidential: id === "final",
      bilingual: false,
      markStyle: id === "final" ? "fraction" : id === "midterm" ? "marks" : "brackets",
      answerSpace: id === "final" ? "none" : id === "midterm" ? "medium" : "compact",
      restartNumbering: false,
      candidateBox: id === "midterm",
    },
    courseTitle,
    durationMinutes: targetMarks === 100 ? 180 : 120,
    targetMarks,
    instructions: [
      "Answer all questions in both sections.",
      "Show your working and state any assumptions you make.",
    ].map((text) => ({ text, malay: "" })),
    sections: [
      {
        kind: "structured",
        id: id + "-a",
        title: "Section A",
        instructions: "Give concise answers to each part.",
        questions: questions.slice(0, split),
      },
      {
        kind: "structured",
        id: id + "-b",
        title: "Section B",
        instructions:
          subject === "algorithms"
            ? "Show each step of your algorithm."
            : "Justify each conclusion with calculations or a clear argument.",
        questions: questions.slice(split),
      },
    ],
  };
}
function assessment(
  id: string,
  title: string,
  subject: Subject,
  sources: string[],
  age: number,
  ready: boolean,
  indices: number[],
): Quiz {
  const questions = indices.map((n) => materialise<QuizQuestion>(quizzes[subject][n - 1]!));
  if (id === "transport") for (const q of questions.slice(-2)) q.explanation = "";
  return {
    ...draft(id, title, subject, sources, age, ready),
    kind: "quiz",
    timeLimitMinutes: ready ? 15 : null,
    questions,
  };
}
function deck(
  id: string,
  title: string,
  subject: Subject,
  sources: string[],
  age: number,
  ready: boolean,
  themeId: string,
): SlideDeck {
  return {
    ...draft(id, title, subject, sources, age, ready),
    kind: "slides",
    audience: subject === "algorithms" ? "Second-year undergraduates" : "First-year undergraduates",
    themeId,
    slides: seedSlides[subject].map((s) => materialise<Slide>(s)),
  };
}
export const seedDocs: Doc[] = [
  osFinal,
  forensicsTest,
  paper(
    "final",
    "Final examination",
    "algorithms",
    ["graphs", "trees", "past"],
    0.01,
    false,
    100,
    4,
    [1, 2, 3, 4, 5, 6, 7, 8],
  ),
  assessment(
    "transport",
    "Week 4 quiz: Membrane transport",
    "cell-biology",
    ["membrane"],
    0.2,
    false,
    [1, 2, 7, 11, 3, 4, 8, 12, 16, 17],
  ),
  deck(
    "campus",
    "Week 6 lecture: Minimum spanning trees",
    "algorithms",
    ["graphs"],
    1.1,
    false,
    "chalk",
  ),
  paper(
    "midterm",
    "Mid-semester test",
    "linear-algebra",
    ["maps", "eigen"],
    2.5,
    true,
    50,
    3,
    [1, 2, 4, 5, 6, 8],
  ),
  assessment(
    "demand",
    "Week 5 quiz: Elasticity and market clearing",
    "microeconomics",
    ["market", "elasticity"],
    4,
    true,
    [1, 2, 3, 9, 8, 11, 12, 5, 15, 17],
  ),
  deck(
    "directions",
    "Week 9 lecture: Eigenvalues and eigenvectors",
    "linear-algebra",
    ["maps", "eigen"],
    7,
    true,
    "paper",
  ),
  deck(
    "produce",
    "Week 4 lecture: Market equilibrium and welfare",
    "microeconomics",
    ["market", "elasticity"],
    8.5,
    false,
    "clay",
  ),
  paper(
    "practical",
    "Practical assessment: Osmosis and enzymes",
    "cell-biology",
    ["membrane", "lab"],
    9,
    false,
    40,
    2,
    [5, 6, 3, 7, 8],
  ),
  assessment(
    "search",
    "Week 5 quiz: Trees and graph traversal",
    "algorithms",
    ["graphs", "trees"],
    8,
    true,
    [2, 5, 6, 9, 7, 12, 13, 14, 15, 16],
  ),
];
