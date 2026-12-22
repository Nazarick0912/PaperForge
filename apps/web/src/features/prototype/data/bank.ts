import type {
  ExamQuestion,
  ExamPart,
  QuizQuestion,
  Slide,
  SubjectId,
  FigureId,
  Difficulty,
  Citation,
} from "../types";
import { reference } from "./sources";

export type QuestionTemplate<T extends ExamQuestion | QuizQuestion> = T & {
  variants: Record<"harder" | "easier" | "reworded", T>;
};
export type SlideTemplate = Slide & {
  short?: string[];
  discussion?: string;
  expectedAnswer?: string;
  variants: Record<"shortened" | "withExample" | "simplified", Slide>;
};
export type Banks = {
  exam: readonly QuestionTemplate<ExamQuestion>[];
  quiz: readonly QuestionTemplate<QuizQuestion>[];
  slides: readonly SlideTemplate[];
};
export type Catalogue<T> = Record<Exclude<SubjectId, "general">, readonly T[]>;
export type Context = { topic: string; citation?: Citation };
export type Ref = [string, number] | Context;
export const context = (ref: Ref) => (Array.isArray(ref) ? reference(...ref) : ref);
export const answerLines = (marks: number) => Math.max(3, Math.round(1.2 * marks));

type Task = [instruction: string, ...criteria: string[]];
function part(id: string, [stem, ...criteria]: Task): ExamPart {
  const marking = criteria.map((text, i) => ({ id: id + "-m" + i, text, marks: 2 }));
  const marks = 2 * criteria.length;
  return { id, stem, marking, marks, answerLines: answerLines(marks) };
}
export function exam(
  id: string,
  ref: Ref,
  advanced: string,
  hint: string,
  difficulty: Difficulty,
  stem: string,
  alternate: string,
  core: Task,
  application: Task,
  extension: Task,
  figureId?: FigureId,
): QuestionTemplate<ExamQuestion> {
  const { topic, citation } = context(ref);
  function question(key: string, level: Difficulty, intro: string, tasks: Task[]): ExamQuestion {
    const common = {
      origin: key,
      topic,
      difficulty: level,
      figureId,
      citations: citation ? [citation] : [],
    };
    if (tasks.length === 1)
      return {
        ...common,
        ...part(key, [intro + " " + tasks[0]![0], ...tasks[0]!.slice(1)]),
        parts: [],
      };
    return {
      ...common,
      id: key,
      stem: intro,
      parts: tasks.map((task, i) => part(key + "-p" + i, task)),
      marking: [],
      marks: 0,
      answerLines: 0,
    };
  }
  return {
    ...question(id, difficulty, stem, [core, application]),
    variants: {
      easier: question(id + "-e", "Easy", stem + " " + hint, [core]),
      harder: question(id + "-h", "Hard", advanced, [core, application, extension]),
      reworded: question(id + "-r", difficulty, alternate, [core, application]),
    },
  };
}
