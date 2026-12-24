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
  buildQuizAiResponseJsonSchema,
  convertQuizAiResponse,
  MAX_QUIZ_AI_RESPONSE_BYTES,
  QUIZ_AI_RESPONSE_SCHEMA_VERSION,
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

function makePlan(settings = config) {
  return buildQuizAiPrompt(
    {
      config: settings,
      instructionalSources: resolveInstructionalContext(
        settings.sourceReferences,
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

it("turns only fenced provider content into literal blocks, keeping source and grading data", () => {
  const plan = makePlan();
  expect(plan.providerPrompt.systemInstruction).toContain("three backticks");
  const text = '\n\t<a title="&">\n\n</a>  \n';
  const fence = "```html\n" + text + "\n```";
  const quiz = convertQuizAiResponse(
    changedQuestion(4, {
      prompt: "Read this.\n" + fence + "\nExplain.",
      answer: { mode: "modelAnswer", modelAnswer: fence, guidance: fence },
      explanation: "Keep `inline` and an open fence.\n```\nx",
    }),
    plan,
  );
  const code = { type: "codeBlock", text };
  expect(quiz.questions[4]).toMatchObject({
    prompt: { blocks: [...content("Read this.").blocks, code, ...content("Explain.").blocks] },
    answer: { modelAnswer: { blocks: [code] }, guidance: { blocks: [code] } },
    explanation: content("Keep `inline` and an open fence.\n```\nx"),
    sourceReferences: [first, second],
  });
  expect(checkQuizGenerationConformity(quiz, config).conforms).toBe(true);
});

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
  it("saves a difficulty for every question on Mixed and the short answer marks", () => {
    const { targetDifficulty: _, ...mixed } = config;
    const settings = { ...mixed, defaultMarksHundredths: 100, shortAnswerMarksHundredths: 300 };
    const quiz = convertQuizAiResponse(providerResponse(), makePlan(settings));
    expect(quiz.questions.map((question) => question.difficulty)).toEqual([
      "medium",
      "easy",
      "hard",
      "medium",
      "easy",
    ]);
    expect(quiz.questions.map((question) => question.marksHundredths)).toEqual([
      100, 100, 100, 300, 300,
    ]);
    expect(checkQuizGenerationConformity(quiz, settings).conforms).toBe(true);
  });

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
    { options: ["```python\nx = 1\n```", "```\nx = 1\n```"] },
  ])("rejects invalid or duplicate MCQ options", ({ options }) => {
    expectRejected(changedQuestion(0, { options }));
  });

  it("keeps indentation-sensitive code choices distinct", () => {
    const options = ["  ", "    "].map((indent) => "```python\nif x:\n" + indent + "return x\n```");
    const quiz = convertQuizAiResponse(changedQuestion(0, { options }), makePlan());
    expect(quiz.questions[0]).toMatchObject({
      options: ["  ", "    "].map((indent) => ({
        content: { blocks: [{ type: "codeBlock", text: "if x:\n" + indent + "return x" }] },
      })),
    });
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

describe("AI quiz provider-facing JSON Schema", () => {
  it("exports a versioned, serializable and independently constructed schema", () => {
    expect(QUIZ_AI_RESPONSE_SCHEMA_VERSION).toBe("quiz-questions-v1");

    const schema = buildQuizAiResponseJsonSchema();
    const original = JSON.parse(JSON.stringify(schema)) as unknown;

    expect(schema).toStrictEqual(original);
    schema.required = [];

    expect(buildQuizAiResponseJsonSchema()).toStrictEqual(original);
  });

  it("preserves the strict structural guidance for all question kinds and answer modes", () => {
    const text = { type: "string" };
    const textList = { type: "array", items: text };
    const commonProperties = {
      slot: text,
      explanation: text,
      citations: textList,
    };
    const commonRequired = ["slot", "explanation", "citations", "kind"];

    expect(buildQuizAiResponseJsonSchema()).toStrictEqual({
      type: "object",
      additionalProperties: false,
      required: ["questions"],
      properties: {
        questions: {
          type: "array",
          items: {
            anyOf: [
              {
                type: "object",
                additionalProperties: false,
                required: [...commonRequired, "prompt", "options", "correctOptionIndex"],
                properties: {
                  ...commonProperties,
                  kind: { type: "string", enum: ["mcq"] },
                  prompt: text,
                  options: textList,
                  correctOptionIndex: { type: "integer", minimum: 0 },
                },
              },
              {
                type: "object",
                additionalProperties: false,
                required: [...commonRequired, "prompt", "correctAnswer"],
                properties: {
                  ...commonProperties,
                  kind: { type: "string", enum: ["trueFalse"] },
                  prompt: text,
                  correctAnswer: { type: "boolean" },
                },
              },
              {
                type: "object",
                additionalProperties: false,
                required: [...commonRequired, "blankSentence", "acceptedAnswers"],
                properties: {
                  ...commonProperties,
                  kind: { type: "string", enum: ["fillInBlank"] },
                  context: text,
                  blankSentence: {
                    type: "object",
                    additionalProperties: false,
                    required: ["before", "after"],
                    properties: { before: text, after: text },
                  },
                  acceptedAnswers: textList,
                },
              },
              {
                type: "object",
                additionalProperties: false,
                required: [...commonRequired, "prompt", "answer"],
                properties: {
                  ...commonProperties,
                  kind: { type: "string", enum: ["shortAnswer"] },
                  prompt: text,
                  answer: {
                    anyOf: [
                      {
                        type: "object",
                        additionalProperties: false,
                        required: ["mode", "acceptedAnswers"],
                        properties: {
                          mode: { type: "string", enum: ["exact"] },
                          acceptedAnswers: textList,
                        },
                      },
                      {
                        type: "object",
                        additionalProperties: false,
                        required: ["mode", "modelAnswer"],
                        properties: {
                          mode: { type: "string", enum: ["modelAnswer"] },
                          modelAnswer: text,
                          guidance: text,
                        },
                      },
                    ],
                  },
                },
              },
            ],
          },
        },
      },
    });
  });

  it("omits backend-only fields, private fixture values and unsupported schema keywords", () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Unexpected network request.");
    });
    const wire = JSON.stringify(buildQuizAiResponseJsonSchema());

    for (const keyword of [
      "$schema",
      "$ref",
      "$defs",
      "definitions",
      "oneOf",
      "const",
      "pattern",
      "minItems",
      "maxItems",
      "minLength",
      "maxLength",
      "maximum",
    ]) {
      expect(wire).not.toContain(JSON.stringify(keyword));
    }

    for (const field of [
      "id",
      "correctOptionId",
      "documentId",
      "segmentId",
      "sourceReferences",
      "fileName",
      "filePath",
      "marksHundredths",
      "cognitiveLevel",
      "difficulty",
      "matchingPolicy",
    ]) {
      expect(wire).not.toContain(JSON.stringify(field));
    }

    for (const privateValue of [
      notes.id,
      first.segmentId,
      second.segmentId,
      notes.fileName,
      config.title,
      notes.segments[0]!.text,
    ]) {
      expect(wire).not.toContain(privateValue);
    }

    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps the existing mixed fixture and optional fields compatible with local conversion", () => {
    const response = providerResponse();

    expect(QuizAiProviderResponseSchema.safeParse(response).success).toBe(true);

    const quiz = convertQuizAiResponse(response, makePlan());

    expect(QuizAssessmentSchema.parse(quiz)).toStrictEqual(quiz);
    expect(checkQuizGenerationConformity(quiz, config).conforms).toBe(true);

    const blank = response.questions[2];
    const model = response.questions[4];

    if (blank?.kind !== "fillInBlank" || model?.kind !== "shortAnswer") {
      throw new Error("Expected fill-in-the-blank and short-answer fixtures.");
    }
    if (model.answer.mode !== "modelAnswer") {
      throw new Error("Expected model-answer fixture.");
    }

    delete blank.context;
    delete model.answer.guidance;

    expect(QuizAiProviderResponseSchema.safeParse(response).success).toBe(true);

    const converted = convertQuizAiResponse(response, makePlan());

    expect(checkQuizGenerationConformity(converted, config).conforms).toBe(true);
    expect(converted.questions[2]).not.toHaveProperty("context");
    expect(converted.questions[4]).not.toHaveProperty("answer.guidance");
  });

  it("checks long citation lists against issued aliases during conversion", () => {
    const response = changedQuestion(0, {
      citations: Array.from({ length: 33 }, (_, i) => "e" + (i + 1)),
    });
    expect(QuizAiProviderResponseSchema.safeParse(response).success).toBe(true);
    expect(() => convertQuizAiResponse(response, makePlan())).toThrow(/unknown or repeated/);
  });
  // The provider schema deliberately omits these bounds and semantic refinements.
  it.each([
    { name: "an empty question array", response: { questions: [] } },
    { name: "an undersized MCQ option list", response: changedQuestion(0, { options: ["Stack"] }) },
    { name: "an empty citation list", response: changedQuestion(0, { citations: [] }) },
    { name: "an invalid slot alias", response: changedQuestion(0, { slot: "slot-1" }) },
    {
      name: "an invalid citation alias",
      response: changedQuestion(0, { citations: ["segment-1"] }),
    },
    { name: "a blank explanation", response: changedQuestion(0, { explanation: " " }) },
    { name: "duplicate options", response: changedQuestion(0, { options: ["Stack", " stack "] }) },
    {
      name: "an out-of-range answer index",
      response: changedQuestion(0, { correctOptionIndex: 3 }),
    },
    {
      name: "an unsafe integer answer index",
      response: changedQuestion(0, { correctOptionIndex: Number.MAX_SAFE_INTEGER + 1 }),
    },
    {
      name: "a blank sentence with no surrounding text",
      response: changedQuestion(2, { blankSentence: { before: "", after: "" } }),
    },
    {
      name: "an empty accepted-answer list",
      response: changedQuestion(2, { acceptedAnswers: [] }),
    },
  ])("still rejects $name at local validation", ({ response }) => {
    expect(QuizAiProviderResponseSchema.safeParse(response).success).toBe(false);
  });
});
