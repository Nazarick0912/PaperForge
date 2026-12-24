import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  checkQuizGenerationConformity,
  type QuizGenerationConfig,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createQuizDraftGenerator } from "../src/modules/quiz/generate-quiz-draft.js";
import {
  createQuizAiGeneration,
  type QuizAiProvider,
} from "../src/modules/quiz/quiz-ai-generation.js";
import { buildQuizAiPrompt } from "../src/modules/quiz/quiz-ai-prompt.js";
import {
  MAX_QUIZ_AI_RESPONSE_BYTES,
  type QuizAiProviderResponse,
} from "../src/modules/quiz/quiz-ai-response.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { createQuizGeneration } from "../src/services/ai/quiz-generation.js";
import { ServiceError } from "../src/services/errors.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { persistEnrichedSource } from "./helpers/enriched-instructional-source.js";

vi.mock("../src/services/ai/gemini-exam.js", () => {
  throw new Error("Unexpected Exam adapter import.");
});
vi.mock("../src/services/ai/gemini-exam-transport.js", () => {
  throw new Error("Unexpected Exam transport import.");
});
vi.mock("../src/services/ai/exam-runtime.js", () => {
  throw new Error("Unexpected Exam runtime import.");
});
vi.mock("../src/services/ai/exam-accounting.js", () => {
  throw new Error("Unexpected Exam accounting import.");
});
vi.mock("../src/services/ai/exam-authorization.js", () => {
  throw new Error("Unexpected Exam authorization import.");
});

const fixtures = createServiceFixtures();
const notes = fixtures.sources.instructional;
const first = { documentId: notes.id, segmentId: notes.segments[0]!.id };
const second = { documentId: notes.id, segmentId: notes.segments[1]!.id };

const config = QuizGenerationConfigSchema.parse({
  title: "Synthetic data structures review",
  sourceReferences: [{ documentId: notes.id }],
  questionCounts: { mcq: 1, trueFalse: 1, fillInBlank: 1, shortAnswer: 2 },
  cognitiveLevels: ["understand", "apply"],
  targetDifficulty: "medium",
  defaultMarksHundredths: 200,
});

// Explicit offline test budgets. No live provider limit is implied.
const limits = { maxQuestions: 64, maxPromptBytes: 64 * 1024 };

let root: string;
let local: ReturnType<typeof openLocalPersistence>;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-quiz-ai-generation-"));
  local = openLocalPersistence(root);
  local.repositories.sources.save(notes);
  local.repositories.sources.save(fixtures.sources.unusableScan);
});

afterEach(() => {
  vi.restoreAllMocks();
  local.close();
  rmSync(root, { recursive: true, force: true });
});

function providerResponse(): QuizAiProviderResponse {
  return {
    questions: [
      {
        slot: "q1",
        kind: "mcq",
        prompt: "Which structure removes the latest inserted item first?",
        options: ["Queue", "Stack"],
        correctOptionIndex: 1,
        explanation: "A stack follows Last-In, First-Out order.",
        citations: ["e1"],
      },
      {
        slot: "q2",
        kind: "trueFalse",
        prompt: "A queue removes the latest inserted item first.",
        correctAnswer: false,
        explanation: "A queue removes the earliest inserted item first.",
        citations: ["e1"],
      },
      {
        slot: "q3",
        kind: "fillInBlank",
        blankSentence: { before: "A queue follows ", after: " order." },
        acceptedAnswers: ["FIFO", "First-In, First-Out"],
        explanation: "FIFO is the ordering rule of a queue.",
        citations: ["e1"],
      },
      {
        slot: "q4",
        kind: "shortAnswer",
        prompt: "Which traversal outputs binary search tree keys in sorted order?",
        answer: { mode: "exact", acceptedAnswers: ["In-order traversal"] },
        explanation: "In-order traversal outputs keys in ascending order.",
        citations: ["e2"],
      },
      {
        slot: "q5",
        kind: "shortAnswer",
        prompt: "Compare stack removal order with in-order tree traversal.",
        answer: {
          mode: "modelAnswer",
          modelAnswer:
            "A stack removes the latest item first. In-order traversal outputs keys in ascending order.",
        },
        explanation: "Stack LIFO order and sorted tree traversal are different ordering rules.",
        citations: ["e1", "e2"],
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

function makeInput(settings: QuizGenerationConfig = config) {
  return {
    config: settings,
    instructionalSources: resolveInstructionalContext(
      settings.sourceReferences,
      local.repositories.sources,
    ),
  };
}

function makeDraftGenerator(provider: QuizAiProvider, budget = limits) {
  return createQuizDraftGenerator(
    {
      sources: local.repositories.sources,
      assessments: local.repositories.assessments,
    },
    createQuizAiGeneration({ provider, limits: budget }),
  );
}

describe("offline AI quiz generation adapter", () => {
  it("generates and durably persists a canonical quiz with every kind in planned order", async () => {
    const response = providerResponse();
    const originalConfig = structuredClone(config);
    const provider = vi
      .fn<QuizAiProvider>()
      .mockResolvedValue(JSON.stringify({ questions: [...response.questions].reverse() }));
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Unexpected network request.");
    });
    const create = vi.spyOn(local.repositories.assessments, "create");
    const save = vi.spyOn(local.repositories.assessments, "save");

    const quiz = await makeDraftGenerator(provider)(config);

    expect(provider).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(QuizAssessmentSchema.parse(quiz)).toStrictEqual(quiz);
    expect(checkQuizGenerationConformity(quiz, config).conforms).toBe(true);
    expect(quiz.title).toBe(config.title);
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
    expect(quiz.questions[3]).toMatchObject({ answer: { mode: "exact" } });
    expect(quiz.questions[4]).toMatchObject({ answer: { mode: "modelAnswer" } });

    for (const question of quiz.questions) {
      expect(question.marksHundredths).toBe(200);
      expect(question.difficulty).toBe("medium");
    }

    const mcq = quiz.questions[0];
    if (mcq?.kind !== "mcq") throw new Error("Expected MCQ.");
    expect(mcq.correctOptionId).toBe(mcq.options[1]!.id);

    expect(quiz.sourceReferences).toEqual([first, second]);
    expect(quiz.questions.map(({ sourceReferences }) => sourceReferences)).toEqual([
      [first],
      [first],
      [first],
      [second],
      [first, second],
    ]);
    expect(config).toStrictEqual(originalConfig);
    expect(create).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    expect(local.repositories.assessments.get(quiz.id)).toStrictEqual(quiz);
  });

  it("passes precisely the trusted provider prompt and no private plan", async () => {
    const provider = vi.fn<QuizAiProvider>().mockResolvedValue(providerResponse());
    const expected = buildQuizAiPrompt(makeInput(), limits).providerPrompt;

    await makeDraftGenerator(provider)(config);

    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0]?.slice(0, 2)).toEqual([expected, undefined]);
    const prompt = provider.mock.calls[0]![0];
    expect(Object.keys(prompt).sort()).toEqual(["contents", "systemInstruction"]);

    const wire = JSON.stringify(prompt);
    for (const privateValue of [
      notes.id,
      first.segmentId,
      second.segmentId,
      notes.fileName,
      config.title,
      root,
    ]) {
      expect(wire).not.toContain(privateValue);
    }
    expect(prompt.contents).toContain(notes.segments[0]!.text);
    expect(prompt.contents).toContain(notes.segments[1]!.text);
  });

  it("admits mixed readings from a partial source without leaking excluded evidence or storage keys", async () => {
    const source = persistEnrichedSource(local);
    const saved = local.repositories.sources.get(source.id);
    const references = source.segments.map((s) => ({ documentId: source.id, segmentId: s.id }));
    const settings: QuizGenerationConfig = {
      ...config,
      sourceReferences: [{ documentId: source.id }],
      questionCounts: { trueFalse: 1 },
    };
    const provider = vi.fn<QuizAiProvider>().mockResolvedValue({
      questions: [
        {
          slot: "q1",
          kind: "trueFalse",
          prompt: "The selected native passage includes instructional text.",
          correctAnswer: true,
          explanation: "The native passage explicitly identifies instructional text.",
          citations: ["e1"],
        },
      ],
    });

    const quiz = await makeDraftGenerator(provider)(settings);
    expect(quiz.sourceReferences).toEqual(references);
    expect(quiz.questions[0]?.sourceReferences).toEqual(references);

    const prompt = provider.mock.calls[0]![0];
    expect(JSON.parse(prompt.contents)).toMatchObject({
      instructionalEvidence: [
        {
          id: "e1",
          reading: "partly AI-read",
          text: source.segments[0]!.text + "\nQ1\nQ1 ≈ 73\nQ1 was exactly 73.",
        },
      ],
    });
    const wire = JSON.stringify(prompt);
    expect(saved?.originalFileKey).toBeTruthy();
    for (const privateValue of [
      source.id,
      ...source.segments.map(({ id }) => id),
      source.fileName,
      saved!.originalFileKey!,
      "Visual estimate",
      "Running header",
      "Synthetic interpretation",
      "Synthetic test original",
    ]) {
      expect(wire).not.toContain(privateValue);
    }

    // Keep the response compatible with the one-slot plan except for the citation.
    provider.mockResolvedValue({
      questions: [
        {
          slot: "q1",
          kind: "trueFalse",
          prompt: "A statement about the passage.",
          correctAnswer: true,
          explanation: "Synthetic explanation.",
          citations: ["e2"],
        },
      ],
    });
    await expect(makeDraftGenerator(provider)(settings)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
    expect(provider).toHaveBeenCalledTimes(3);
  });

  it.each([
    { name: "malformed JSON", response: "{invalid" },
    { name: "unknown slot", response: changedQuestion(0, { slot: "q99" }) },
    { name: "duplicate slot", response: changedQuestion(1, { slot: "q1" }) },
    { name: "missing slot", response: { questions: providerResponse().questions.slice(1) } },
    { name: "unknown citation", response: changedQuestion(0, { citations: ["e99"] }) },
    { name: "duplicate citation", response: changedQuestion(0, { citations: ["e1", "e1"] }) },
    { name: "forged citation", response: changedQuestion(0, { citations: [first.segmentId] }) },
    { name: "invalid MCQ answer", response: changedQuestion(0, { correctOptionIndex: 9 }) },
    { name: "invalid Boolean answer", response: changedQuestion(1, { correctAnswer: "false" }) },
    { name: "missing blank answer", response: changedQuestion(2, { acceptedAnswers: [] }) },
    { name: "invalid short answer", response: changedQuestion(3, { answer: { mode: "exact" } }) },
    { name: "missing explanation", response: changedQuestion(0, { explanation: undefined }) },
    { name: "oversized JSON", response: "{".repeat(MAX_QUIZ_AI_RESPONSE_BYTES + 1) },
    {
      name: "oversized object",
      response: changedQuestion(0, { explanation: "x".repeat(MAX_QUIZ_AI_RESPONSE_BYTES + 1) }),
    },
  ])(
    "rejects $name after one repair attempt without deterministic fallback",
    async ({ response }) => {
      const provider = vi.fn<QuizAiProvider>().mockResolvedValue(response);

      await expect(makeDraftGenerator(provider)(config)).rejects.toMatchObject({
        code: "INVALID_OUTPUT",
      });
      expect(provider).toHaveBeenCalledTimes(2);
    },
  );

  it("preserves a typed provider failure without retry or fallback", async () => {
    const failure = new ServiceError("PROVIDER_UNAVAILABLE", "Synthetic provider unavailable.");
    const provider = vi.fn<QuizAiProvider>().mockRejectedValue(failure);

    await expect(makeDraftGenerator(provider)(config)).rejects.toBe(failure);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it.each(["synchronous", "asynchronous"])(
    "normalizes an unexpected %s provider exception",
    async (mode) => {
      const failure = new Error("Private synthetic exception.");
      const provider = vi.fn<QuizAiProvider>().mockImplementation(() => {
        if (mode === "synchronous") throw failure;
        return Promise.reject(failure);
      });

      await expect(makeDraftGenerator(provider)(config)).rejects.toMatchObject({
        code: "INTERNAL_ERROR",
        message: "The quiz provider failed.",
        cause: failure,
      });
      expect(provider).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { name: "missing source", documentId: randomUUID() },
    { name: "unusable source", documentId: fixtures.sources.unusableScan.id },
  ])("rejects a $name before dispatch", async ({ documentId }) => {
    const provider = vi.fn<QuizAiProvider>();

    await expect(
      makeDraftGenerator(provider)({ ...config, sourceReferences: [{ documentId }] }),
    ).rejects.toMatchObject({ code: "SOURCE_UNUSABLE" });
    expect(provider).not.toHaveBeenCalled();
  });

  it("rejects copied and mismatched source contexts before dispatch", async () => {
    const provider = vi.fn<QuizAiProvider>();
    const generation = createQuizGeneration(createQuizAiGeneration({ provider, limits }));
    const input = makeInput();
    const mismatched = resolveInstructionalContext([first], local.repositories.sources);

    for (const instructionalSources of [structuredClone(input.instructionalSources), mismatched]) {
      await expect(
        generation.generateQuiz({ ...input, instructionalSources }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    expect(provider).not.toHaveBeenCalled();
  });

  it("rejects a reordered original selection even when its reference membership matches", async () => {
    const provider = vi.fn<QuizAiProvider>();
    const settings = { ...config, sourceReferences: [first, second] };
    const context = resolveInstructionalContext([second, first], local.repositories.sources);
    const generation = createQuizGeneration(createQuizAiGeneration({ provider, limits }));

    await expect(
      generation.generateQuiz({ config: settings, instructionalSources: context }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(provider).not.toHaveBeenCalled();
  });

  it("rejects an invalid configuration before dispatch", async () => {
    const provider = vi.fn<QuizAiProvider>();

    await expect(
      makeDraftGenerator(provider)({ ...config, questionCounts: {} }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(provider).not.toHaveBeenCalled();
  });

  it("dispatches a long document as bounded passages", async () => {
    const source = {
      ...notes,
      id: randomUUID(),
      segments: [{ id: randomUUID(), text: "a".repeat(24_000 + 1) }],
    };
    local.repositories.sources.save(source);
    const provider = vi.fn<QuizAiProvider>().mockResolvedValue(providerResponse());
    const quiz = await makeDraftGenerator(provider)({
      ...config,
      sourceReferences: [{ documentId: source.id }],
    });
    expect(quiz.sourceReferences).toEqual([
      { documentId: source.id, segmentId: source.segments[0]!.id },
    ]);
    expect(provider).toHaveBeenCalledOnce();
  });

  it.each([
    { ...limits, maxPromptBytes: 1 },
    { ...limits, maxQuestions: 4 },
  ])("rejects requests exceeding the supplied prompt budgets before dispatch", async (budget) => {
    const provider = vi.fn<QuizAiProvider>();

    await expect(makeDraftGenerator(provider, budget)(config)).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    expect(provider).not.toHaveBeenCalled();
  });

  it("does not dispatch when the caller's signal is already aborted", async () => {
    const provider = vi.fn<QuizAiProvider>();

    await expect(
      makeDraftGenerator(provider)(config, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(provider).not.toHaveBeenCalled();
  });

  it("forwards the original signal and rejects a late successful response after cancellation", async () => {
    const controller = new AbortController();
    const provider = vi.fn<QuizAiProvider>().mockImplementation(async () => {
      controller.abort();
      return providerResponse();
    });

    await expect(
      makeDraftGenerator(provider)(config, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  it("preserves cancellation when a cooperative provider rejects on abort", async () => {
    const controller = new AbortController();
    const provider = vi.fn<QuizAiProvider>().mockImplementation(async (_prompt, options) => {
      await new Promise<never>((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new Error("Synthetic abort.")), {
          once: true,
        });
      });
    });

    const pending = makeDraftGenerator(provider)(config, { signal: controller.signal });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0]?.[1]?.signal).toBe(controller.signal);

    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
  });
});
