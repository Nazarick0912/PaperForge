import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  checkQuizGenerationConformity,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AssessmentAlreadyExistsError,
  openLocalPersistence,
} from "../src/infrastructure/database/index.js";
import {
  createQuizDraftGenerator,
  QuizPersistenceError,
} from "../src/modules/quiz/generate-quiz-draft.js";
import type { QuizGenerationService } from "../src/services/ai/index.js";
import { ServiceError } from "../src/services/errors.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";

const fixtures = createServiceFixtures();
const notes = fixtures.sources.instructional;

const firstReference = {
  documentId: notes.id,
  segmentId: notes.segments[0]!.id,
};

const secondReference = {
  documentId: notes.id,
  segmentId: notes.segments[1]!.id,
};

const config = QuizGenerationConfigSchema.parse({
  title: "Data structures practice",
  sourceReferences: [firstReference],
  questionCounts: {
    mcq: 1,
    trueFalse: 2,
    fillInBlank: 1,
    shortAnswer: 2,
  },
  cognitiveLevels: ["remember", "understand"],
  defaultMarksHundredths: 200,
});

let root: string;
let local: ReturnType<typeof openLocalPersistence>;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-quiz-generation-"));
  local = openLocalPersistence(root);

  local.repositories.sources.save(notes);
  local.repositories.sources.save(fixtures.sources.unusableScan);
});

afterEach(() => {
  local.close();
  rmSync(root, { recursive: true, force: true });
});

describe("quiz draft generation workflow", () => {
  it("generates and durably persists a quiz covering all question types from persisted text", async () => {
    const generateQuizDraft = createQuizDraftGenerator({
      sources: local.repositories.sources,
      assessments: local.repositories.assessments,
    });

    const quiz = await generateQuizDraft(config);

    expect(QuizAssessmentSchema.parse(quiz)).toStrictEqual(quiz);
    expect(checkQuizGenerationConformity(quiz, config).conforms).toBe(true);

    expect(quiz.title).toBe("[Deterministic mock] Data structures practice");

    expect(quiz.questions.map((question) => question.kind)).toEqual([
      "mcq",
      "trueFalse",
      "trueFalse",
      "fillInBlank",
      "shortAnswer",
      "shortAnswer",
    ]);

    expect(quiz.questions[4]).toMatchObject({
      answer: { mode: "exact" },
    });

    expect(quiz.questions[5]).toMatchObject({
      answer: { mode: "modelAnswer" },
    });

    expect(quiz.sourceReferences).toEqual([firstReference]);

    for (const question of quiz.questions) {
      expect(question.sourceReferences).toEqual([firstReference]);
      expect(question.marksHundredths).toBe(200);
    }

    expect(quiz.questions.map((question) => question.difficulty)).toEqual([
      "medium",
      "easy",
      "hard",
      "medium",
      "easy",
      "hard",
    ]);

    expect(JSON.stringify(quiz.questions)).toContain("Stacks and Queues");
    expect(JSON.stringify(quiz.questions)).not.toContain("Binary Search Trees");

    expect(local.repositories.assessments.get(quiz.id)).toStrictEqual(quiz);
  });

  it("saves separate short answer marks", async () => {
    const generateQuizDraft = createQuizDraftGenerator({
      sources: local.repositories.sources,
      assessments: local.repositories.assessments,
    });
    const quiz = await generateQuizDraft({ ...config, shortAnswerMarksHundredths: 450 });
    expect(quiz.questions.map((question) => question.marksHundredths)).toEqual([
      200, 200, 200, 200, 450, 450,
    ]);
    expect(local.repositories.assessments.get(quiz.id)).toStrictEqual(quiz);
  });

  it.each([
    {
      name: "a missing document",
      reference: { documentId: randomUUID() },
    },
    {
      name: "a missing segment",
      reference: {
        documentId: notes.id,
        segmentId: randomUUID(),
      },
    },
    {
      name: "an unusable document",
      reference: { documentId: fixtures.sources.unusableScan.id },
    },
  ])("rejects $name before invoking the adapter", async ({ reference }) => {
    const generateQuiz = vi.fn<QuizGenerationService["generateQuiz"]>();

    const generateQuizDraft = createQuizDraftGenerator(
      {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
      },
      { generateQuiz },
    );

    await expect(
      generateQuizDraft({
        ...config,
        sourceReferences: [reference],
      }),
    ).rejects.toMatchObject({ code: "SOURCE_UNUSABLE" });

    expect(generateQuiz).not.toHaveBeenCalled();
    expect(local.repositories.assessments.list()).toEqual([]);
  });

  it.each([
    {
      name: "an empty source selection",
      sourceReferences: [],
    },
    {
      name: "an invalid document identifier",
      sourceReferences: [{ documentId: "invalid-id" }],
    },
  ])("rejects $name before reading the repository", async ({ sourceReferences }) => {
    const get = vi.fn(local.repositories.sources.get);
    const generateQuizDraft = createQuizDraftGenerator({
      sources: { get },
      assessments: local.repositories.assessments,
    });

    await expect(
      generateQuizDraft({
        ...config,
        sourceReferences,
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    expect(get).not.toHaveBeenCalled();
    expect(local.repositories.assessments.list()).toEqual([]);
  });

  it("dispatches a whole document beyond the former segment limit", async () => {
    const source: SourceDocument = {
      ...notes,
      id: randomUUID(),
      segments: Array.from({ length: 32 + 1 }, () => ({
        id: randomUUID(),
        text: "Synthetic instructional text about data structures.",
      })),
    };

    local.repositories.sources.save(source);

    const generateQuiz = vi.fn<QuizGenerationService["generateQuiz"]>();

    const generateQuizDraft = createQuizDraftGenerator(
      {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
      },
      { generateQuiz },
    );

    await expect(
      generateQuizDraft({
        ...config,
        sourceReferences: [{ documentId: source.id }],
      }),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

    expect(generateQuiz).toHaveBeenCalledOnce();
    expect(
      generateQuiz.mock.calls[0]![0].instructionalSources.sources[0]!.selectedSegments.map(
        (s) => s.id,
      ),
    ).toEqual(source.segments.map((s) => s.id));
    expect(local.repositories.assessments.list()).toEqual([]);
  });

  it("dispatches long selected text", async () => {
    const source: SourceDocument = {
      ...notes,
      id: randomUUID(),
      segments: [
        {
          id: randomUUID(),
          text: "a".repeat(24_000 + 1),
        },
      ],
    };

    local.repositories.sources.save(source);

    const generateQuiz = vi.fn<QuizGenerationService["generateQuiz"]>();

    const generateQuizDraft = createQuizDraftGenerator(
      {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
      },
      { generateQuiz },
    );

    await expect(
      generateQuizDraft({
        ...config,
        sourceReferences: [
          {
            documentId: source.id,
            segmentId: source.segments[0]!.id,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

    expect(generateQuiz).toHaveBeenCalledOnce();
    expect(
      generateQuiz.mock.calls[0]![0].instructionalSources.sources[0]!.selectedSegments.map(
        (s) => s.id,
      ),
    ).toEqual(source.segments.map((s) => s.id));
    expect(local.repositories.assessments.list()).toEqual([]);
  });

  it("rejects a cancelled request before reading sources", async () => {
    const get = vi.fn(local.repositories.sources.get);
    const generateQuiz = vi.fn<QuizGenerationService["generateQuiz"]>();

    const generateQuizDraft = createQuizDraftGenerator(
      { sources: { get }, assessments: local.repositories.assessments },
      { generateQuiz },
    );

    await expect(
      generateQuizDraft(config, {
        signal: AbortSignal.abort(),
      }),
    ).rejects.toMatchObject({ code: "CANCELLED" });

    expect(get).not.toHaveBeenCalled();
    expect(generateQuiz).not.toHaveBeenCalled();
    expect(local.repositories.assessments.list()).toEqual([]);
  });

  it("propagates cancellation to the adapter and rejects its completed result without persisting", async () => {
    const draft = await createQuizDraftGenerator({
      sources: local.repositories.sources,
      assessments: { create: () => {} },
    })(config);

    const controller = new AbortController();

    const generateQuiz = vi.fn<QuizGenerationService["generateQuiz"]>(async () => {
      controller.abort();
      return draft;
    });

    const generateQuizDraft = createQuizDraftGenerator(
      {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
      },
      { generateQuiz },
    );

    await expect(
      generateQuizDraft(config, {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "CANCELLED" });

    expect(generateQuiz).toHaveBeenCalledTimes(1);
    expect(generateQuiz.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
    expect(local.repositories.assessments.list()).toEqual([]);
  });

  it("preserves operational errors from the generation adapter", async () => {
    const failure = new ServiceError("PROVIDER_UNAVAILABLE", "Generation is unavailable.");

    const generateQuiz = vi.fn<QuizGenerationService["generateQuiz"]>().mockRejectedValue(failure);

    const generateQuizDraft = createQuizDraftGenerator(
      {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
      },
      { generateQuiz },
    );

    await expect(generateQuizDraft(config)).rejects.toBe(failure);
    expect(local.repositories.assessments.list()).toEqual([]);
  });

  it("propagates a standardized error when the source repository fails", async () => {
    const get = vi.fn(() => {
      throw new Error("Synthetic repository failure.");
    });

    const generateQuizDraft = createQuizDraftGenerator({
      sources: { get },
      assessments: local.repositories.assessments,
    });

    await expect(generateQuizDraft(config)).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      message: "The instructional sources could not be loaded.",
    });
  });

  it("rejects an adapter result citing an unselected segment without persisting", async () => {
    const draft = await createQuizDraftGenerator({
      sources: local.repositories.sources,
      assessments: { create: () => {} },
    })(config);

    draft.questions[0]!.sourceReferences = [secondReference];

    const generateQuiz = vi.fn<QuizGenerationService["generateQuiz"]>().mockResolvedValue(draft);

    const generateQuizDraft = createQuizDraftGenerator(
      {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
      },
      { generateQuiz },
    );

    await expect(generateQuizDraft(config)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
    expect(local.repositories.assessments.list()).toEqual([]);
  });

  it("rejects duplicate assessment IDs without overwriting existing assessments and surfaces persistence failures", async () => {
    const existing = await createQuizDraftGenerator({
      sources: local.repositories.sources,
      assessments: local.repositories.assessments,
    })(config);

    const collidingDraft = { ...existing, title: "Colliding overwrite attempt" };
    const generateQuiz = vi
      .fn<QuizGenerationService["generateQuiz"]>()
      .mockResolvedValue(collidingDraft);

    const collidingGenerator = createQuizDraftGenerator(
      {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
      },
      { generateQuiz },
    );

    await expect(collidingGenerator(config)).rejects.toThrow(QuizPersistenceError);
    expect(local.repositories.assessments.get(existing.id)).toStrictEqual(existing);

    const failingGenerator = createQuizDraftGenerator({
      sources: local.repositories.sources,
      assessments: {
        create() {
          throw new AssessmentAlreadyExistsError();
        },
      },
    });
    await expect(failingGenerator(config)).rejects.toThrow(QuizPersistenceError);
  });
});
