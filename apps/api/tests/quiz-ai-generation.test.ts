import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { QuizGenerationConfigSchema, type QuizGenerationConfig } from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createQuizDraftGenerator } from "../src/modules/quiz/generate-quiz-draft.js";
import {
  createQuizAiGeneration,
  type QuizAiProvider,
} from "../src/modules/quiz/quiz-ai-generation.js";
import { type QuizAiProviderResponse } from "../src/modules/quiz/quiz-ai-response.js";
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
  });

  it("rejects invalid short answer after one repair attempt without deterministic fallback", async () => {
    const provider = vi
      .fn<QuizAiProvider>()
      .mockResolvedValue(changedQuestion(3, { answer: { mode: "exact" } }));

    await expect(makeDraftGenerator(provider)(config)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
    expect(provider).toHaveBeenCalledTimes(2);
  });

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
