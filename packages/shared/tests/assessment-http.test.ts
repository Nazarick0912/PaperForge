import { expect, it } from "vitest";
import {
  AssessmentListSchema,
  AssessmentSeedSchema,
  AssessmentResponseSchema,
  SaveAssessmentSchema,
  MoodlePreflightSchema,
  PdfExportRequestSchema,
  MoodleExportRequestSchema,
  letters,
  questionLabel,
} from "../src/index.js";
import { scenarioBAssessmentFixture as exam } from "./fixtures/exams/index.js";
import { conformingUniformMixedQuizFixture as quiz } from "./fixtures/quizzes/index.js";
it("uses the canonical assessment for reads and writes", () => {
  for (const draft of [exam, quiz]) {
    expect(SaveAssessmentSchema.parse(draft)).toEqual(draft);
    expect(AssessmentResponseSchema.safeParse({ ...draft, kind: "slides" }).success).toBe(false);
  }
  expect(AssessmentSeedSchema.safeParse({ examId: exam.id, quizId: quiz.id }).success).toBe(true);
});
it("validates summary metadata without requiring invented dates", () => {
  const item = {
    title: exam.title,
    kind: exam.kind,
    id: exam.id,
    subject: null,
    course: null,
    createdAt: null,
    updatedAt: null,
    totalMarks: 1.25,
    questionCount: 1,
  };
  expect(AssessmentListSchema.parse([item])).toEqual([item]);
  for (const patch of [
    { questionCount: 0 },
    { totalMarks: -1 },
    { createdAt: "today" },
    { id: "invalid" },
  ])
    expect(AssessmentListSchema.safeParse([{ ...item, ...patch }]).success).toBe(false);
});
it("rejects unknown export modes and malformed warnings", () => {
  expect(PdfExportRequestSchema.safeParse({ view: "markingScheme" }).success).toBe(true);
  expect(PdfExportRequestSchema.safeParse({ view: "answers" }).success).toBe(false);
  expect(MoodleExportRequestSchema.parse({}).acceptWarnings).toBe(false);
  expect(
    MoodlePreflightSchema.safeParse({ warnings: [{ message: "missing severity" }] }).success,
  ).toBe(false);
});
it("supports multi-letter and subtractive Roman numbering", () => {
  expect(letters(26)).toBe("AA");
  expect(questionLabel(3, 2)).toBe("(iv)");
  expect(questionLabel(26, 1)).toBe("(aa)");
});
