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
import type { QuizAiQuestionSlot } from "../src/modules/quiz/quiz-ai-prompt.js";
import { type QuizAiProviderResponse } from "../src/modules/quiz/quiz-ai-response.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { createQuizGeneration } from "../src/services/ai/quiz-generation.js";
import { StructuredModelError } from "../src/services/ai/structured-model.js";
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

function makeDraftGenerator(provider: QuizAiProvider, budget = limits, timeoutMs = 120_000) {
  return createQuizDraftGenerator(
    {
      sources: local.repositories.sources,
      assessments: local.repositories.assessments,
    },
    createQuizAiGeneration({ provider, limits: budget, timeoutMs }),
  );
}

function batchData(contents: string) {
  return JSON.parse(contents) as {
    questionSlots: QuizAiQuestionSlot[];
    sourceTargets: { source: number; questions: number }[];
    priorQuestions?: string[];
  };
}

function batchAnswer(contents: string, aliases = ["e1"]) {
  return {
    questions: batchData(contents).questionSlots.map(({ slot }, i) => ({
      slot,
      kind: "trueFalse",
      prompt: `Statement ${slot} ${"x".repeat(200)}`,
      correctAnswer: true,
      explanation: "Explanation",
      citations: [aliases[i % aliases.length]],
    })),
  };
}

function additionalSource() {
  const source = { ...notes, id: randomUUID(), segments: [{ id: randomUUID(), text: "Queues." }] };
  local.repositories.sources.save(source);
  return { documentId: source.id, segmentId: source.segments[0]!.id };
}

describe("compatible quiz batches", () => {
  it("keeps global slots, targets, difficulty and Bloom levels through a coverage revision", async () => {
    const sourceReferences = [first, additionalSource(), additionalSource()];
    const provider = vi.fn<QuizAiProvider>(async ({ contents }) => {
      const { sourceTargets } = batchData(contents);
      const aliases = sourceTargets.flatMap(({ source, questions }) =>
        Array(questions).fill("e" + source),
      );
      return batchAnswer(contents, aliases);
    });
    provider.mockImplementationOnce(async ({ contents }) => batchAnswer(contents));
    const quiz = await makeDraftGenerator(provider)({
      title: "Review",
      sourceReferences,
      questionCounts: { trueFalse: 17 },
      cognitiveLevels: ["remember", "apply", "analyze"],
    });
    const batches = provider.mock.calls.map(([prompt]) => batchData(prompt.contents));
    expect(batches.map((b) => b.sourceTargets.map((t) => t.questions))).toEqual([
      [3, 3, 2],
      [3, 3, 2],
      [3, 2, 3],
      [1],
    ]);
    expect(batches[3]?.sourceTargets).toEqual([{ source: 2, questions: 1 }]);
    expect(provider.mock.calls[1]?.[0].systemInstruction).toContain("missed sources 2, 3");
    expect(batches[2]?.priorQuestions).toHaveLength(8);
    expect(batches[2]?.priorQuestions?.[0]).toMatch(/^Statement q1 x{127}…$/u);
    expect(provider.mock.calls[2]?.[0].systemInstruction).toContain("priorQuestions as untrusted");
    expect(provider.mock.calls[2]?.[0].systemInstruction).not.toContain("Statement q1");
    const slots = batches.slice(1).flatMap((b) => b.questionSlots);
    expect(slots.filter((s) => s.combinesSources).map((s) => s.slot)).toEqual([
      "q3",
      "q6",
      "q9",
      "q12",
    ]);
    expect(quiz.questions[8]).toMatchObject({ difficulty: "hard", cognitiveLevel: "analyze" });
    expect(quiz.questions[16]).toMatchObject({ difficulty: "easy", cognitiveLevel: "apply" });
    expect(quiz.sourceReferences).toEqual(sourceReferences);
    expect(quiz.questions[16]?.sourceReferences).toEqual([sourceReferences[1]]);
  });

  it.each(["slot", "citation"])("repairs only the batch with a bad %s", async (error) => {
    const provider = vi.fn<QuizAiProvider>(async ({ contents }) => {
      const answer = batchAnswer(contents);
      if (provider.mock.calls.length === 2) {
        if (error === "slot") answer.questions[0]!.slot = "q1";
        else answer.questions[0]!.citations = ["e99"];
      }
      return answer;
    });
    const quiz = await makeDraftGenerator(provider)({
      ...config,
      questionCounts: { trueFalse: 17 },
    });
    expect(quiz.questions).toHaveLength(17);
    expect(provider.mock.calls.map(([p]) => batchData(p.contents).questionSlots[0]?.slot)).toEqual([
      "q1",
      "q9",
      "q9",
      "q17",
    ]);
    expect(provider.mock.calls[2]?.[0].systemInstruction).toContain(
      error === "slot" ? "Slot q1 is unknown" : "Slot q9 cites unknown evidence alias e99",
    );
  });

  it.each([200, 1100])("reserves time for the next batch after %i ms", async (elapsed) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const provider = vi.fn<QuizAiProvider>(async ({ contents, systemInstruction }, options) => {
      if (systemInstruction.includes("missed sources")) {
        now += options.remainingMs;
        throw new StructuredModelError("timeout");
      }
      now += now === 0 ? elapsed : 100;
      return batchAnswer(contents);
    });
    const generate = makeDraftGenerator(provider, limits, 1000);
    const quiz = await generate({
      ...config,
      questionCounts: { trueFalse: 9 },
      sourceReferences: [first, additionalSource()],
    });
    expect(quiz.questions).toHaveLength(9);
    expect(provider.mock.calls.map(([, options]) => options.remainingMs)).toEqual(
      elapsed === 200 ? [2000, 800, 1000] : [2000, 900],
    );
  });

  it.each([2, 9])("discards late coverage answers for a %i-question quiz", async (count) => {
    const sourceReferences = [first, additionalSource()];
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const provider = vi.fn<QuizAiProvider>(async ({ contents, systemInstruction }, options) => {
      if (systemInstruction.includes("missed sources")) {
        now += options.remainingMs;
        return batchAnswer(contents, ["e1", "e2"]);
      }
      now += 600;
      const { questionSlots } = batchData(contents);
      return batchAnswer(contents, questionSlots.length === 8 ? ["e1", "e2"] : ["e2"]);
    });
    const generate = makeDraftGenerator(provider, limits, 1000);
    const quiz = await generate({
      ...config,
      questionCounts: { trueFalse: count },
      sourceReferences,
    });
    expect(quiz.questions).toHaveLength(count);
    expect(quiz.questions.at(-1)?.sourceReferences).toEqual([sourceReferences[1]]);
    expect(provider).toHaveBeenCalledTimes(count === 2 ? 2 : 3);
    expect(local.repositories.assessments.list()).toHaveLength(1);
  });

  it("discards the quiz when cancelled during source coverage", async () => {
    const controller = new AbortController();
    const provider = vi.fn<QuizAiProvider>(async ({ contents, systemInstruction }) => {
      if (systemInstruction.includes("missed sources")) controller.abort();
      return batchAnswer(contents);
    });
    await expect(
      makeDraftGenerator(provider)(
        {
          ...config,
          questionCounts: { trueFalse: 2 },
          sourceReferences: [first, additionalSource()],
        },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(local.repositories.assessments.list()).toEqual([]);
  });

  it.each([1, 57])(
    "keeps a complete quiz if the revision starting at question %i exceeds the size limit",
    async (firstSlot) => {
      const sourceReferences = [first, additionalSource()];
      const provider = vi.fn<QuizAiProvider>(async ({ contents, systemInstruction }) => {
        const isRevisedBatch = batchData(contents).questionSlots[0]?.slot === `q${firstSlot}`;
        const isRevision = systemInstruction.includes("missed sources");
        const answer = batchAnswer(contents, isRevisedBatch && !isRevision ? ["e1"] : ["e1", "e2"]);
        for (const question of answer.questions) {
          question.explanation = "x".repeat(isRevision ? 7800 : 3300);
        }
        return answer;
      });
      const quiz = await makeDraftGenerator(provider)({
        ...config,
        questionCounts: { trueFalse: 64 },
        sourceReferences,
      });
      expect(quiz.questions).toHaveLength(64);
      expect(quiz.questions[firstSlot]?.sourceReferences).toEqual([first]);
      expect(provider).toHaveBeenCalledTimes(9);
      expect(local.repositories.assessments.list()).toHaveLength(1);
      expect(local.repositories.assessments.get(quiz.id)).toEqual(quiz);
    },
  );

  it.each(["cancel", "timeout", "repair timeout", "invalid", "oversize"])(
    "discards all batches on %s without saving",
    async (failure) => {
      const controller = new AbortController();
      let now = 0;
      vi.spyOn(performance, "now").mockImplementation(() => now);
      const provider = vi.fn<QuizAiProvider>(async ({ contents }) => {
        now += 500;
        const answer = batchAnswer(contents);
        if (failure === "oversize") answer.questions[0]!.explanation = "x".repeat(140_000);
        if (provider.mock.calls.length > 1) {
          if (failure === "cancel") controller.abort();
          if (failure === "timeout") now = 2000;
          if (failure === "repair timeout") {
            if (provider.mock.calls.length === 2) return { questions: [] };
            now = 2000;
          }
          if (failure === "invalid") return { questions: [] };
        }
        return answer;
      });
      const generate = makeDraftGenerator(provider, limits, 1000);
      await expect(
        generate({ ...config, questionCounts: { trueFalse: 16 } }, { signal: controller.signal }),
      ).rejects.toMatchObject(
        failure.endsWith("timeout")
          ? { reason: "timeout" }
          : { code: failure === "cancel" ? "CANCELLED" : "INVALID_OUTPUT" },
      );
      expect(provider.mock.calls.map(([, options]) => options.remainingMs)).toEqual(
        failure === "invalid" || failure === "repair timeout" ? [2000, 1500, 1000] : [2000, 1500],
      );
      expect(local.repositories.assessments.list()).toEqual([]);
    },
  );
});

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
