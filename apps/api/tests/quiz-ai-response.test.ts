import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  checkQuizGenerationConformity,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { buildQuizAiPrompt } from "../src/modules/quiz/quiz-ai-prompt.js";
import {
  convertQuizAiResponse,
  MAX_QUIZ_AI_RESPONSE_BYTES,
  QuizAiProviderResponseSchema,
  type QuizAiProviderResponse,
} from "../src/modules/quiz/quiz-ai-response.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";

const fixtures = createServiceFixtures();
const notes = fixtures.sources.instructional;

const first = { documentId: notes.id, segmentId: notes.segments[0]!.id };
const second = { documentId: notes.id, segmentId: notes.segments[1]!.id };

const config = QuizGenerationConfigSchema.parse({
  title: "Data structures understanding",
  sourceReferences: [first, second],
  questionCounts: { mcq: 1, trueFalse: 1, fillInBlank: 1, shortAnswer: 2 },
  cognitiveLevels: ["understand", "apply"],
  targetDifficulty: "medium",
  defaultMarksHundredths: 200,
});

const matchingPolicy = {
  caseSensitive: false,
  trimWhitespace: true,
};

let root: string;
let local: ReturnType<typeof openLocalPersistence>;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-quiz-ai-response-"));
  local = openLocalPersistence(root);
  local.repositories.sources.save(notes);
});

afterEach(() => {
  vi.restoreAllMocks();
  local.close();
  rmSync(root, { recursive: true, force: true });
});

function makePlan() {
  return buildQuizAiPrompt(
    {
      config,
      instructionalSources: resolveInstructionalContext(
        config.sourceReferences,
        local.repositories.sources,
      ),
    },
    { maxQuestions: 5, maxPromptBytes: 32 * 1024 },
  );
}

function providerResponse(): QuizAiProviderResponse {
  return {
    questions: [
      {
        slot: "q1",
        kind: "mcq",
        prompt: "Which structure removes the most recently inserted item first?",
        options: ["Queue", "Stack", "Binary search tree"],
        correctOptionIndex: 1,
        explanation: "A stack follows Last-In, First-Out order.",
        citations: ["e1"],
      },
      {
        slot: "q2",
        kind: "trueFalse",
        prompt: "A queue removes the most recently inserted item first.",
        correctAnswer: false,
        explanation: "A queue follows First-In, First-Out order.",
        citations: ["e1"],
      },
      {
        slot: "q3",
        kind: "fillInBlank",
        context: "Consider how a queue works.",
        blankSentence: { before: "A queue follows ", after: " order." },
        acceptedAnswers: ["FIFO", "First-In, First-Out"],
        explanation: "The earliest inserted item is removed first.",
        citations: ["e1"],
      },
      {
        slot: "q4",
        kind: "shortAnswer",
        prompt: "Which traversal outputs binary search tree keys in ascending order?",
        answer: {
          mode: "exact",
          acceptedAnswers: ["In-order traversal"],
        },
        explanation: "In-order traversal visits keys in ascending order.",
        citations: ["e2"],
      },
      {
        slot: "q5",
        kind: "shortAnswer",
        prompt: "Compare stack removal order with the order of keys in an in-order tree traversal.",
        answer: {
          mode: "modelAnswer",
          modelAnswer:
            "A stack removes the latest item first, while in-order traversal outputs keys in ascending order.",
          guidance: "Credit accurate descriptions of both ordering rules.",
        },
        explanation:
          "LIFO governs stack removal, and in-order traversal yields sorted binary search tree keys.",
        citations: ["e1", "e2"],
      },
    ],
  };
}

function content(text: string) {
  return {
    blocks: [
      {
        type: "paragraph",
        inlines: [{ type: "text", text }],
      },
    ],
  };
}

function changedQuestion(index: number, changes: Record<string, unknown>) {
  return {
    questions: providerResponse().questions.map((question, position) =>
      position === index ? { ...question, ...changes } : question,
    ),
  };
}

function expectRejected(response: unknown) {
  expect(() => convertQuizAiResponse(response, makePlan())).toThrow(
    expect.objectContaining({ code: "INVALID_OUTPUT" }),
  );
}

describe("AI quiz response conversion", () => {
  it("converts a valid mixed response in planned order with canonical IDs, marks and citations", () => {
    const plan = makePlan();
    const response = providerResponse();
    const original = structuredClone(response);

    expect(QuizAiProviderResponseSchema.safeParse(response).success).toBe(true);

    const quiz = convertQuizAiResponse({ questions: [...response.questions].reverse() }, plan);

    expect(quiz.title).toBe(config.title);
    expect(quiz.kind).toBe("quiz");

    expect(QuizAssessmentSchema.parse(quiz)).toStrictEqual(quiz);
    expect(checkQuizGenerationConformity(quiz, config).conforms).toBe(true);

    expect(quiz.questions.map(({ kind }) => kind)).toEqual([
      "mcq",
      "trueFalse",
      "fillInBlank",
      "shortAnswer",
      "shortAnswer",
    ]);

    expect(quiz.questions.map(({ cognitiveLevel }) => cognitiveLevel)).toEqual([
      "understand",
      "apply",
      "understand",
      "apply",
      "understand",
    ]);

    for (const question of quiz.questions) {
      expect(question.marksHundredths).toBe(200);
      expect(question.difficulty).toBe("medium");
    }

    expect(quiz.sourceReferences).toEqual([first, second]);

    expect(quiz.questions.map(({ sourceReferences }) => sourceReferences)).toEqual([
      [first],
      [first],
      [first],
      [second],
      [first, second],
    ]);

    const ids = [
      quiz.id,
      ...quiz.questions.flatMap((question) =>
        question.kind === "mcq"
          ? [question.id, ...question.options.map(({ id }) => id)]
          : [question.id],
      ),
    ];

    expect(ids).toHaveLength(new Set(ids).size);
    expect(convertQuizAiResponse(response, plan).id).not.toBe(quiz.id);
    expect(response).toStrictEqual(original);
    expect(local.repositories.assessments.get(quiz.id)).toBeUndefined();
  });

  it("maps MCQ option text and its zero-based index to a canonical correct option ID", () => {
    const question = convertQuizAiResponse(providerResponse(), makePlan()).questions[0];

    if (question?.kind !== "mcq") throw new Error("Expected MCQ.");

    expect(question.prompt).toEqual(
      content("Which structure removes the most recently inserted item first?"),
    );

    expect(question.options.map(({ content }) => content)).toEqual([
      content("Queue"),
      content("Stack"),
      content("Binary search tree"),
    ]);

    expect(question.correctOptionId).toBe(question.options[1]!.id);

    expect(question.explanation).toEqual(content("A stack follows Last-In, First-Out order."));
  });

  it("preserves both Boolean True/False answers", () => {
    for (const correctAnswer of [false, true]) {
      const prompt = correctAnswer
        ? "A queue removes the earliest inserted item first."
        : "A queue removes the most recently inserted item first.";

      const response = changedQuestion(1, { correctAnswer, prompt });

      const question = convertQuizAiResponse(response, makePlan()).questions[1];

      expect(question).toMatchObject({
        kind: "trueFalse",
        correctAnswer,
        prompt: content(prompt),
      });
    }
  });

  it("converts a fill-in-the-blank sentence, context and accepted answers", () => {
    const question = convertQuizAiResponse(providerResponse(), makePlan()).questions[2];

    expect(question).toMatchObject({
      kind: "fillInBlank",
      context: content("Consider how a queue works."),
      blankSentence: {
        before: [{ type: "text", text: "A queue follows " }],
        after: [{ type: "text", text: " order." }],
      },
      acceptedAnswers: ["FIFO", "First-In, First-Out"],
      matchingPolicy,
    });
  });

  it("supports an empty side of a blank sentence and omitted optional context", () => {
    const response = changedQuestion(2, {
      context: undefined,
      blankSentence: { before: "", after: " is the queue ordering rule." },
    });

    const question = convertQuizAiResponse(JSON.stringify(response), makePlan()).questions[2];

    expect(question).toMatchObject({
      kind: "fillInBlank",
      blankSentence: {
        before: [],
        after: [{ type: "text", text: " is the queue ordering rule." }],
      },
    });

    expect(question).not.toHaveProperty("context");
  });

  it("converts exact short answers using the existing text matching policy", () => {
    const question = convertQuizAiResponse(providerResponse(), makePlan()).questions[3];

    expect(question).toMatchObject({
      kind: "shortAnswer",
      answer: {
        mode: "exact",
        acceptedAnswers: ["In-order traversal"],
        matchingPolicy,
      },
    });
  });

  it("converts model short answers and optional marking guidance to portable content", () => {
    const question = convertQuizAiResponse(providerResponse(), makePlan()).questions[4];

    expect(question).toMatchObject({
      kind: "shortAnswer",
      answer: {
        mode: "modelAnswer",
        modelAnswer: content(
          "A stack removes the latest item first, while in-order traversal outputs keys in ascending order.",
        ),
        guidance: content("Credit accurate descriptions of both ordering rules."),
      },
    });

    const response = changedQuestion(4, {
      answer: {
        mode: "modelAnswer",
        modelAnswer:
          "A stack removes the latest item first, while in-order traversal outputs keys in ascending order.",
      },
    });

    const converted = convertQuizAiResponse(response, makePlan()).questions[4];

    expect(converted).toMatchObject({
      answer: {
        mode: "modelAnswer",
        modelAnswer: content(
          "A stack removes the latest item first, while in-order traversal outputs keys in ascending order.",
        ),
      },
    });

    expect(converted).not.toHaveProperty("answer.guidance");
  });

  it("accepts raw JSON containing the same strict provider response", () => {
    const quiz = convertQuizAiResponse(JSON.stringify(providerResponse()), makePlan());

    expect(QuizAssessmentSchema.safeParse(quiz).success).toBe(true);
  });

  it.each([
    {
      name: "unknown slot",
      input: changedQuestion(0, { slot: "q99" }),
    },
    {
      name: "duplicate slot",
      input: changedQuestion(1, { slot: "q1" }),
    },
    {
      name: "missing slot",
      input: { questions: providerResponse().questions.slice(1) },
    },
    {
      name: "extra slot",
      input: {
        questions: [
          ...providerResponse().questions,
          { ...providerResponse().questions[0]!, slot: "q6" },
        ],
      },
    },
    {
      name: "wrong question kind",
      input: {
        questions: [
          { ...providerResponse().questions[1]!, slot: "q1" },
          ...providerResponse().questions.slice(1),
        ],
      },
    },
  ])("rejects $name", ({ input }) => {
    expectRejected(input);
  });

  it.each([-1, 3, 1.5, "1"])("rejects invalid correct option index %s", (value) => {
    expectRejected(changedQuestion(0, { correctOptionIndex: value }));
  });

  it.each([
    { options: ["Stack"] },
    { options: ["Stack", " stack "] },
    { options: ["Stack", "Stack"] },
    { options: ["Stack", "   "] },
    { options: ["A stack", "A  STACK"] },
  ])("rejects invalid or duplicate MCQ options", ({ options }) => {
    expectRejected(changedQuestion(0, { options }));
  });

  it.each([undefined, "", "   "])("rejects missing or blank explanations (%s)", (explanation) => {
    expectRejected(changedQuestion(0, { explanation }));
  });

  it.each([undefined, "true", 0])("rejects invalid True/False answers (%s)", (correctAnswer) => {
    expectRejected(changedQuestion(1, { correctAnswer }));
  });

  it.each([
    { blankSentence: { before: "", after: "" } },
    { blankSentence: { before: "  ", after: " " } },
    { blankSentence: { before: "Some text" } },
    { acceptedAnswers: [] },
    { acceptedAnswers: [" "] },
    { acceptedAnswers: ["FIFO", " fifo "] },
  ])("rejects invalid fill-in-the-blank content", (changes) => {
    expectRejected(changedQuestion(2, changes));
  });

  it.each([
    { mode: "exact", acceptedAnswers: [] },
    { mode: "exact", acceptedAnswers: [" "] },
    { mode: "exact", acceptedAnswers: ["In-order", " in-order "] },
    { mode: "modelAnswer", modelAnswer: "   " },
    { mode: "modelAnswer", modelAnswer: "A model answer", guidance: " " },
    { mode: "modelAnswer", modelAnswer: "A model answer", acceptedAnswers: ["FIFO"] },
    { mode: "unsupported" },
  ])("rejects invalid short-answer structures", (answer) => {
    expectRejected(changedQuestion(3, { answer }));
  });

  it.each([
    { name: "missing", citations: undefined },
    { name: "empty", citations: [] },
    { name: "repeated", citations: ["e1", "e1"] },
    { name: "unknown", citations: ["e99"] },
    { name: "forged document UUID", citations: [first.documentId] },
    { name: "forged segment UUID", citations: [second.segmentId] },
    { name: "forged reference object", citations: [first] },
  ])("rejects $name citations", ({ citations }) => {
    expectRejected(changedQuestion(0, { citations }));
  });

  it.each([
    { id: first.documentId },
    { marksHundredths: 500 },
    { cognitiveLevel: "create" },
    { difficulty: "hard" },
    { sourceReferences: [first] },
    { quote: "An unrequested supporting quotation." },
  ])("rejects provider-supplied metadata or unsupported fields", (changes) => {
    expectRejected(changedQuestion(0, changes));
  });

  it("rejects a provider-supplied assessment title and identity", () => {
    expectRejected({
      ...providerResponse(),
      title: "Untrusted title",
      id: first.documentId,
    });
  });

  it.each([
    { name: "null", input: null },
    { name: "undefined", input: undefined },
    { name: "empty collection", input: { questions: [] } },
    { name: "malformed JSON", input: "{invalid" },
    { name: "wrapped JSON", input: { data: providerResponse() } },
  ])("rejects $name without generating a mock assessment", ({ input }) => {
    expectRejected(input);
  });

  it("rejects oversized raw and structured responses before allocating IDs", () => {
    const allocateId = vi.fn(() => first.documentId);
    const plan = makePlan();

    for (const response of [
      "{".repeat(MAX_QUIZ_AI_RESPONSE_BYTES + 1),
      changedQuestion(0, {
        explanation: "a".repeat(MAX_QUIZ_AI_RESPONSE_BYTES + 1),
      }),
    ]) {
      expect(() => convertQuizAiResponse(response, plan, allocateId)).toThrow(
        expect.objectContaining({
          code: "INVALID_OUTPUT",
          message: expect.stringMatching(/exceeds/i),
        }),
      );
    }

    expect(allocateId).not.toHaveBeenCalled();
  });

  it("rejects a canonical assessment exceeding its size ceiling after conversion", () => {
    const response = providerResponse();

    const bytes = Buffer.byteLength(JSON.stringify(response), "utf8");

    response.questions[0]!.explanation += "a".repeat(MAX_QUIZ_AI_RESPONSE_BYTES - bytes);

    expect(Buffer.byteLength(JSON.stringify(response), "utf8")).toBe(MAX_QUIZ_AI_RESPONSE_BYTES);

    expect(() => convertQuizAiResponse(response, makePlan())).toThrow(
      expect.objectContaining({
        code: "INVALID_OUTPUT",
        message: expect.stringMatching(/generated quiz exceeds/i),
      }),
    );
  });

  it("rejects duplicate application-issued IDs through canonical validation", () => {
    expect(() =>
      convertQuizAiResponse(providerResponse(), makePlan(), () => first.documentId),
    ).toThrow(expect.objectContaining({ code: "INVALID_OUTPUT" }));
  });

  it("rejects a result inconsistent with the planned configuration", () => {
    const plan = makePlan();

    const incompatiblePlan = {
      ...plan,
      config: {
        ...plan.config,
        questionCounts: {
          ...plan.config.questionCounts,
          mcq: 2,
        },
      },
    };

    expect(() => convertQuizAiResponse(providerResponse(), incompatiblePlan)).toThrow(
      expect.objectContaining({ code: "INVALID_OUTPUT" }),
    );
  });

  it("uses no external network for valid or invalid output", () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Unexpected network request.");
    });

    expect(
      QuizAssessmentSchema.safeParse(convertQuizAiResponse(providerResponse(), makePlan())).success,
    ).toBe(true);

    expectRejected("{invalid");

    expect(fetcher).not.toHaveBeenCalled();
  });
});
