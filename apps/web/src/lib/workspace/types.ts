import type {
  ExamAssessment,
  PortableContent,
  QuizAssessment,
  QuizQuestion,
  SlideContent,
  SlideDeck,
} from "@paperforge/shared";

export type RichText = string;

/** Keep canonical keys and discriminants. An empty marks input is valid only in a draft. */
export type Editable<T> = T extends PortableContent | SlideContent
  ? RichText
  : T extends readonly (infer U)[]
    ? Editable<U>[]
    : T extends object
      ? { [K in keyof T]: K extends "marksHundredths" ? number | "" : Editable<T[K]> }
      : T;

export type DocMeta = {
  courseCode: string;
  status: "draft" | "ready";
  createdAt: string | null;
  updatedAt: string | null;
};

export type ExamDoc = Editable<ExamAssessment> & DocMeta;
export type ExamSectionDoc = ExamDoc["sections"][number];
export type ExamNode = ExamSectionDoc["items"][number];
export type ExamLeaf = Extract<ExamNode, { kind: "question" }>;
export type ExamGroup = Extract<ExamNode, { kind: "group" }>;

type EditableQuestion<Q extends QuizQuestion> = Q extends { kind: "fillInBlank" }
  ? Omit<Editable<Q>, "blankSentence"> & { prompt: RichText }
  : Editable<Q>;

export type QuizQuestionDoc = EditableQuestion<QuizQuestion>;
export type QuizDoc = Omit<Editable<QuizAssessment>, "questions"> &
  DocMeta & {
    questions: QuizQuestionDoc[];
  };

export type SlidesDoc = Editable<SlideDeck> & DocMeta & { kind: "slides" };
export type SlideSectionDoc = SlidesDoc["sections"][number];
export type SlideDoc = SlideSectionDoc["slides"][number];

export type Doc = ExamDoc | QuizDoc | SlidesDoc;
export type DocSummary = Pick<Doc, "id" | "kind" | "title"> &
  DocMeta & {
    totalMarks?: number;
    questionCount?: number;
    slideCount?: number;
    themeId?: SlideDeck["theme"];
  };

export type Issue = { starter?: true; itemId?: string; field?: string; text: string };
