import {
  AssessmentSchema,
  MARK_UNITS_PER_MARK,
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  checkQuizGenerationConformity,
  type QuizGenerationConfig,
  type QuizQuestion,
} from "@paperforge/shared";

import { describe, expect, it } from "vitest";

import { generateMockQuiz } from "../features/quiz/generateMockQuiz";
import { MOCK_QUIZ_QUESTION_BANK } from "../features/quiz/mockQuizQuestionBank";
import { validatedSampleQuiz } from "../features/quiz/sampleQuiz";

const FULL_BANK_COUNTS = {
  mcq: 3,
  trueFalse: 2,
  fillInBlank: 1,
  shortAnswer: 2,
};

function makeConfig(
  questionCounts: QuizGenerationConfig["questionCounts"],
  overrides: Pick<
    QuizGenerationConfig,
    "cognitiveLevels" | "defaultMarksHundredths" | "targetDifficulty"
  > = {},
) {
  return QuizGenerationConfigSchema.parse({
    title: "Biology practice",
    sourceReferences: [{ documentId: "7c1dfad0-3b62-4d89-9d7c-5c82c0886d21" }],
    questionCounts,
    ...overrides,
  });
}

function generateSuccessfully(config: QuizGenerationConfig) {
  const result = generateMockQuiz(config);
  if (!result.ok) {
    throw new Error(result.message);
  }
  expect(AssessmentSchema.parse(result.quiz)).toEqual(result.quiz);
  return result.quiz;
}

function questionAndOptionIds(questions: readonly QuizQuestion[]) {
  return questions.flatMap((question) =>
    question.kind === "mcq"
      ? [question.id, ...question.options.map((option) => option.id)]
      : [question.id],
  );
}

describe("Module 2 mock quiz generator", () => {
  it("generates exactly the requested mix and skips unrequested kinds", () => {
    const config = makeConfig({ mcq: 2, trueFalse: 1 });
    const quiz = generateSuccessfully(config);

    expect(quiz.title).toBe(config.title);
    expect(quiz.questions.map((question) => question.kind)).toEqual(["mcq", "mcq", "trueFalse"]);
    expect(quiz.questions[0]).not.toEqual(quiz.questions[1]);
    expect(checkQuizGenerationConformity(quiz, config)).toEqual({ conforms: true, issues: [] });
  });

  it("generates all eight templates as a valid, conforming quiz with both short-answer modes", () => {
    const config = makeConfig(FULL_BANK_COUNTS);
    const quiz = generateSuccessfully(config);

    expect(quiz.questions.map((question) => question.kind)).toEqual([
      "mcq",
      "mcq",
      "mcq",
      "trueFalse",
      "trueFalse",
      "fillInBlank",
      "shortAnswer",
      "shortAnswer",
    ]);
    expect(
      quiz.questions.flatMap((question) =>
        question.kind === "shortAnswer" ? [question.answer.mode] : [],
      ),
    ).toEqual(["modelAnswer", "exact"]);
    expect(QuizAssessmentSchema.safeParse(quiz).success).toBe(true);
    expect(checkQuizGenerationConformity(quiz, config)).toEqual({ conforms: true, issues: [] });
    expect(quiz.sourceReferences).toEqual([]);
    for (const question of quiz.questions) {
      expect(question.sourceReferences).toEqual([]);
    }
  });

  it("assigns fresh, unique IDs and preserves the content of each correct MCQ option", () => {
    const config = makeConfig(FULL_BANK_COUNTS);
    const firstQuiz = generateSuccessfully(config);
    const secondQuiz = generateSuccessfully(config);

    const firstIds = [firstQuiz.id, ...questionAndOptionIds(firstQuiz.questions)];
    const secondIds = [secondQuiz.id, ...questionAndOptionIds(secondQuiz.questions)];
    const templateIds = questionAndOptionIds(MOCK_QUIZ_QUESTION_BANK);
    const allIds = [...firstIds, ...secondIds, ...templateIds].map((id) => id.toLowerCase());

    expect(new Set(allIds).size).toBe(allIds.length);

    const generatedMcqs = firstQuiz.questions.filter((question) => question.kind === "mcq");
    const templateMcqs = MOCK_QUIZ_QUESTION_BANK.filter((question) => question.kind === "mcq");
    expect(generatedMcqs).toHaveLength(3);

    expect(generatedMcqs.map((question) => question.prompt)).toEqual(
      templateMcqs.map((question) => question.prompt),
    );
    expect(new Set(generatedMcqs.map((question) => JSON.stringify(question.prompt))).size).toBe(3);

    for (const [index, question] of generatedMcqs.entries()) {
      const template = templateMcqs[index];
      if (!template) {
        throw new Error(`Missing MCQ template at index ${index}`);
      }

      const originalCorrectOption = template.options.find(
        (option) => option.id === template.correctOptionId,
      );
      const generatedCorrectOption = question.options.find(
        (option) => option.id === question.correctOptionId,
      );

      expect(originalCorrectOption).toBeDefined();
      expect(generatedCorrectOption).toBeDefined();
      expect(generatedCorrectOption?.content).toEqual(originalCorrectOption?.content);
      expect(question.correctOptionId).not.toBe(template.correctOptionId);
    }
  });

  it("uses one mark per question when marks and cognitive levels are omitted", () => {
    const config = makeConfig({ mcq: 1, trueFalse: 1 });
    const quiz = generateSuccessfully(config);

    expect(quiz.questions.map((question) => question.marksHundredths)).toEqual([
      MARK_UNITS_PER_MARK,
      MARK_UNITS_PER_MARK,
    ]);
    for (const question of quiz.questions) {
      expect(question.cognitiveLevel).toBeUndefined();
      expect(question.difficulty).toBeUndefined();
    }
    expect(checkQuizGenerationConformity(quiz, config)).toEqual({ conforms: true, issues: [] });
  });

  it("uses selected cognitive levels, advisory difficulty and the requested default marks", () => {
    const config = makeConfig(
      { mcq: 2, trueFalse: 1 },
      {
        cognitiveLevels: ["remember", "apply"],
        defaultMarksHundredths: 250,
        targetDifficulty: "medium",
      },
    );
    const quiz = generateSuccessfully(config);

    expect(quiz.questions.map((question) => question.cognitiveLevel)).toEqual([
      "remember",
      "apply",
      "remember",
    ]);
    expect(quiz.questions.map((question) => question.marksHundredths)).toEqual([250, 250, 250]);
    expect(quiz.questions.map((question) => question.difficulty)).toEqual([
      "medium",
      "medium",
      "medium",
    ]);
    expect(checkQuizGenerationConformity(quiz, config)).toEqual({ conforms: true, issues: [] });
  });

  it("reports all shortages without returning the questions it could have supplied", () => {
    const config = makeConfig({ mcq: 4, trueFalse: 3, shortAnswer: 1 });
    const result = generateMockQuiz(config);

    expect(result).toEqual({
      ok: false,
      message: expect.stringContaining("The demo bank cannot fill this request."),
    });
    if (result.ok) {
      throw new Error("Expected a demo capacity error");
    }
    expect(result.message).toContain("Multiple choice: 4 requested, 3 available.");
    expect(result.message).toContain("True/False: 3 requested, 2 available.");
  });

  it("preserves the demo templates and the separate five-question sample quiz", () => {
    const bankBefore = JSON.stringify(MOCK_QUIZ_QUESTION_BANK);
    const sampleBefore = JSON.stringify(validatedSampleQuiz);

    generateSuccessfully(
      makeConfig(FULL_BANK_COUNTS, {
        cognitiveLevels: ["analyze"],
        defaultMarksHundredths: 200,
        targetDifficulty: "hard",
      }),
    );

    expect(JSON.stringify(MOCK_QUIZ_QUESTION_BANK)).toBe(bankBefore);
    expect(JSON.stringify(validatedSampleQuiz)).toBe(sampleBefore);
    expect(validatedSampleQuiz.questions).toHaveLength(5);
  });
});
