import type { NetworkId } from "./figures/networks";
export type RichText = string;
export type SubjectId =
  "algorithms" | "linear-algebra" | "cell-biology" | "microeconomics" | "general";
export type FigureId =
  | NetworkId
  | "mst-result"
  | "binary-search-tree"
  | "growth-rates"
  | "eigenvectors"
  | "unit-square-transform"
  | "membrane-mosaic"
  | "michaelis-menten"
  | "osmosis-cells"
  | "market-equilibrium"
  | "demand-elasticity";
export type Difficulty = "Easy" | "Medium" | "Hard";
export interface Citation {
  sourceId: string;
  page: number;
  snippet: string;
}
export interface Source {
  id: string;
  title: string;
  filename: string;
  format: "pdf" | "docx" | "pptx";
  kind: "Lecture notes" | "Past paper" | "Lab manual" | "Textbook chapter" | "Reading";
  courseCode: string;
  subject: SubjectId;
  unitCount: number;
  sizeLabel: string;
  topics: string[];
  addedAt: string;
  status: "ready" | "processing" | "check";
  statusNote?: string;
  sections: { id: string; heading: string; page: number; excerpt: RichText }[];
  visuals: (
    | { id: string; kind: "figure"; figureId: FigureId; caption: string; page: number }
    | {
        id: string;
        kind: "table";
        caption: string;
        page: number;
        columns: string[];
        rows: string[][];
      }
  )[];
}
interface Draft {
  id: string;
  title: string;
  courseCode: string;
  sourceIds: string[];
  status: "draft" | "ready";
  createdAt: string;
  updatedAt: string;
  dueOn?: string;
}
export interface MarkingPoint {
  id: string;
  text: RichText;
  marks: number;
}

export type MarkStyle = "fraction" | "marks" | "brackets"; // (10/100) | (10 marks) | [10]
export type AnswerSpace = "none" | "compact" | "medium" | "generous";
export interface PaperTable {
  id: string;
  kind: "given" | "answer";
  caption: RichText; // may be empty; printed above the table
  columns: RichText[];
  rows: RichText[][]; // for "answer", the cells hold the reference solution
  rowIds?: string[];
  columnIds?: string[];
  labelColumnId?: string;
  labels: boolean; // "answer" only: the first column is printed for the student
}
export interface ExamSubpart {
  // level 3, (i)
  id: string;
  stem: RichText;
  marks: number;
  marking: MarkingPoint[];
  answerLines: number;
  tables?: PaperTable[];
}
export interface ExamPart extends ExamSubpart {
  // level 2, (a)
  subparts?: ExamSubpart[];
  sharedMarks?: boolean; // true: `marks` covers all sub-parts and prints once after the last one; sub-parts carry 0
}
export interface ScenarioBlock {
  id: string;
  kind: "text" | "bullet";
  text: RichText;
}
export interface ExamQuestion extends ExamPart {
  authored?: string;
  origin?: string;
  figureId?: FigureId;
  parts: ExamPart[];
  difficulty: Difficulty;
  topic: string;
  citations: Citation[];
  group?: string; // "Part 1" heading printed above this question
  scenario?: ScenarioBlock[]; // shared preamble, before the stem
  objective?: { choices: { id: string; text: RichText }[]; correctId: string }; // MCQ; then parts is empty
}
export interface ExamSection {
  id: string;
  kind: "structured" | "objective";
  answerSpace?: AnswerSpace;
  title: string;
  instructions: RichText;
  questions: ExamQuestion[];
}
export interface ExamInstruction {
  id?: string;
  text: RichText;
  malay: RichText;
}
export interface PaperFormat {
  confidential: boolean;
  bilingual: boolean;
  markStyle: MarkStyle;
  answerSpace: AnswerSpace;
  restartNumbering: boolean;
  candidateBox: boolean;
}
export interface ExamPaper extends Draft {
  kind: "exam";
  courseTitle: string;
  institution: string;
  school: string;
  heading: string;
  session: string;
  sitting: string;
  courseTitleMalay: string;
  assessment: string;
  format: PaperFormat;
  durationMinutes: number;
  targetMarks: number;
  instructions: ExamInstruction[];
  sections: ExamSection[];
}
export interface QuizQuestionBase {
  otherAnswers?: QuizAnswer[];
  origin?: string;
  id: string;
  prompt: RichText;
  explanation: RichText;
  marks: number;
  topic: string;
  difficulty: Difficulty;
  citation?: Citation;
}
export type QuizQuestion = QuizQuestionBase & QuizAnswer;
type QuizAnswer =
  | { type: "mcq"; choices: { id: string; text: RichText }[]; correctChoiceId: string }
  | { type: "trueFalse"; answer: boolean }
  | { type: "fillBlank"; answers: string[] }
  | { type: "shortAnswer"; modelAnswer: RichText; keywords: string[] };
export interface Quiz extends Draft {
  kind: "quiz";
  timeLimitMinutes: number | null;
  questions: QuizQuestion[];
}
export type Slide = {
  notesFigure?: FigureId;
  diagramContentFigure?: FigureId;
  layoutDetails?: {
    columns?: { leftHeading: string; rightHeading: string; split: number };
    diagram?: { figureId: FigureId; caption: string };
  };
  id: string;
  origin?: string;
  title: string;
  notes: string;
  citation?: Citation;
} & (
  | { layout: "title"; subtitle: string }
  | { layout: "bullets"; bullets: string[] }
  | {
      layout: "two-column";
      leftHeading: string;
      left: string[];
      rightHeading: string;
      right: string[];
    }
  | { layout: "callout"; statement: RichText; support: string }
  | { layout: "diagram"; figureId: FigureId; caption: string; points: string[] }
);
export interface SlideDeck extends Draft {
  kind: "slides";
  audience: string;
  themeId: string;
  slides: Slide[];
}
export type Doc = ExamPaper | Quiz | SlideDeck;
