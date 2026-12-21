import { AssessmentSchema, QuizAssessmentSchema, type QuizAssessment } from "@paperforge/shared";
import { describe, expect, it } from "vitest";

import { validatedSampleQuiz } from "../features/quiz/sampleQuiz";

describe("Module 2 assessment handoff compatibility", () => {
  it("accepts a complete quiz through the canonical assessment union", () => {
    const assessment = AssessmentSchema.parse(validatedSampleQuiz);

    expect(assessment.kind).toBe("quiz");
    expect(assessment).toEqual(validatedSampleQuiz);
  });

  it("preserves every supported question variant across a JSON handoff", () => {
    const serialized = JSON.stringify(validatedSampleQuiz);
    const assessment = AssessmentSchema.parse(JSON.parse(serialized));

    if (assessment.kind !== "quiz") {
      throw new Error("Expected a quiz assessment.");
    }

    expect(assessment).toEqual(validatedSampleQuiz);

    expect(assessment.questions.map((question) => question.kind)).toEqual([
      "mcq",
      "fillInBlank",
      "shortAnswer",
      "shortAnswer",
      "trueFalse",
    ]);

    const shortAnswers = assessment.questions.filter((question) => question.kind === "shortAnswer");

    expect(shortAnswers.map((question) => question.answer.mode)).toEqual(["modelAnswer", "exact"]);
  });

  it("preserves assessment references, item references and fractional marks", () => {
    const reference = {
      documentId: "6eef2381-52bd-49cf-9770-22c5966bc001",
      segmentId: "6eef2381-52bd-49cf-9770-22c5966bc002",
    };

    const quiz: QuizAssessment = QuizAssessmentSchema.parse({
      ...validatedSampleQuiz,
      sourceReferences: [reference],
      questions: validatedSampleQuiz.questions.map((question) => ({
        ...question,
        marksHundredths: 125,
        sourceReferences: [reference],
      })),
    });

    const transferred = AssessmentSchema.parse(JSON.parse(JSON.stringify(quiz)));

    expect(transferred).toEqual(quiz);
  });

  it("rejects empty quizzes before handoff", () => {
    const result = AssessmentSchema.safeParse({
      ...validatedSampleQuiz,
      questions: [],
    });

    expect(result.success).toBe(false);
  });

  it("rejects quizzes with invalid question marks", () => {
    const result = AssessmentSchema.safeParse({
      ...validatedSampleQuiz,
      questions: validatedSampleQuiz.questions.map((question) => ({
        ...question,
        marksHundredths: 0,
      })),
    });

    expect(result.success).toBe(false);
  });
});
