import type { QuizQuestionKind, SlideLayoutKind } from "@paperforge/shared";
import { tree, walk } from "../../features/exam/tree";
import type {
  Doc,
  ExamDoc,
  ExamGroup,
  ExamLeaf,
  ExamSectionDoc,
  QuizDoc,
  QuizQuestionDoc,
  SlideDoc,
  SlideSectionDoc,
  SlidesDoc,
} from "./types";

export const starterText = {
  prompt: "Write your first question here.",
  modelAnswer: "Write the model answer here.",
  guidance: "Describe how to award the mark.",
  explanation: "Explain the answer here.",
};
export type StarterField = keyof typeof starterText;
export const isStarterText = (value: string, field?: StarterField) =>
  field !== undefined && starterText[field] === value.trim();

const id = () => crypto.randomUUID();
const entity = () => ({ id: id(), sourceReferences: [] });
const draft = (title: string, courseCode: string) => ({
  ...entity(),
  title,
  courseCode,
  status: "draft" as const,
  createdAt: null,
  updatedAt: null,
});

export function newLeaf(): ExamLeaf {
  return {
    ...entity(),
    kind: "question",
    prompt: "",
    marksHundredths: 100,
    marking: { mode: "descriptive", modelAnswer: "", guidance: "" },
  };
}
export function newGroup(): Extract<ExamGroup["children"][number], { kind: "group" }> {
  return { ...entity(), kind: "group" as const, children: [newLeaf()] };
}
export function newExamSection(title = "New section"): ExamSectionDoc {
  return { id: id(), title, answeringPolicy: { mode: "all" }, items: [newLeaf()] };
}
export function newExam(title = "Untitled exam", courseCode = ""): ExamDoc {
  return { ...draft(title, courseCode), kind: "exam", sections: [newExamSection()] };
}

export function newQuizQuestion<K extends QuizQuestionKind>(
  kind: K,
): Extract<QuizQuestionDoc, { kind: K }>;
export function newQuizQuestion(kind: QuizQuestionKind): QuizQuestionDoc {
  const base = { ...entity(), prompt: "", marksHundredths: 100, explanation: "" };
  const exact = {
    acceptedAnswers: [""],
    matchingPolicy: { caseSensitive: false, trimWhitespace: true },
  };
  switch (kind) {
    case "mcq":
      return {
        ...base,
        kind,
        options: [
          { id: id(), content: "" },
          { id: id(), content: "" },
        ],
        correctOptionId: "",
      };
    case "trueFalse":
      return { ...base, kind, correctAnswer: true };
    case "fillInBlank":
      return { ...base, kind, ...exact, prompt: "____" };
    case "shortAnswer":
      return { ...base, kind, answer: { mode: "exact", ...exact } };
  }
}
export function newQuiz(title = "Untitled quiz", courseCode = ""): QuizDoc {
  return { ...draft(title, courseCode), kind: "quiz", questions: [newQuizQuestion("mcq")] };
}

export function newSlide<L extends SlideLayoutKind>(layout: L): Extract<SlideDoc, { layout: L }>;
export function newSlide(layout: SlideLayoutKind): SlideDoc {
  const base = { ...entity(), title: "" };
  switch (layout) {
    case "title":
    case "sectionDivider":
      return { ...base, layout };
    case "titleAndContent":
      return { ...base, layout, body: "" };
    case "twoColumn":
      return { ...base, layout, leftColumn: { content: "" }, rightColumn: { content: "" } };
    case "callout":
      return { ...base, layout, statement: "" };
  }
}
export function newSlideSection(title = "New section"): SlideSectionDoc {
  return { ...entity(), title, slides: [newSlide("titleAndContent")] };
}
export function newDeck(title = "Untitled deck", courseCode = ""): SlidesDoc {
  return {
    ...draft(title, courseCode),
    kind: "slides",
    aspectRatio: "16:9",
    theme: "academic-clean",
    sections: [{ ...entity(), title: "Introduction", slides: [{ ...newSlide("title"), title }] }],
  };
}

export function withFreshIds<T extends Doc>(doc: T): T {
  const copy = structuredClone(doc);
  copy.id = id();
  if (copy.kind === "quiz") {
    for (const q of copy.questions) {
      q.id = id();
      if (q.kind === "mcq") {
        const correct = q.options.find(
          (o) => o.id.toLowerCase() === q.correctOptionId.toLowerCase(),
        );
        for (const option of q.options) option.id = id();
        if (correct) q.correctOptionId = correct.id;
      }
    }
  } else if (copy.kind === "slides") {
    delete copy.outlineId;
    for (const section of copy.sections) {
      section.id = id();
      delete section.outlineSectionId;
      for (const slide of section.slides) {
        slide.id = id();
        delete slide.outlineSlideId;
      }
    }
  } else {
    delete copy.blueprintId;
    for (const section of copy.sections) {
      section.id = id();
      delete section.blueprintSectionId;
      for (const q of section.items) {
        for (const { node } of walk(tree(q))) {
          node.id = id();
          delete node.blueprintSlotId;
          if (node.kind === "question" && node.marking.mode === "criteria")
            for (const point of node.marking.criteria) point.id = id();
        }
      }
    }
  }
  return copy;
}
