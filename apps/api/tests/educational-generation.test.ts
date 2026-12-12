import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ExamAssessmentSchema,
  QuizAssessmentSchema,
  SlideDeckSchema,
  SlideOutlineSchema,
  calculateExamAssessmentMarks,
  checkExamBlueprintConformity,
  checkQuizGenerationConformity,
  checkSlideOutlineConformity,
  type ExamBlueprint,
  type ExamLeafQuestion,
  type QuizGenerationConfig,
  type SlideGenerationConfig,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createExamDraftGenerator } from "../src/modules/exam/generate-exam-draft.js";
import { createExamDraftRegenerator } from "../src/modules/exam/regenerate-exam-draft.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { createMockExamGeneration } from "../src/services/ai/mock-exam.js";
import { createQuizGeneration } from "../src/services/ai/quiz-generation.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";

const fixtures = createServiceFixtures();
const notes = fixtures.sources.instructional;
const first = { documentId: notes.id, segmentId: notes.segments[0]!.id };
const second = { documentId: notes.id, segmentId: notes.segments[1]!.id };
let root: string;
let local: ReturnType<typeof openLocalPersistence>;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-educational-generation-"));
  local = openLocalPersistence(root);
  local.repositories.sources.save(notes);
  local.repositories.sources.save(fixtures.sources.unusableScan);
  local.repositories.sources.save(fixtures.sources.partialPastPaper);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  local.close();
  rmSync(root, { recursive: true, force: true });
});

function resolve(...references: (typeof first)[]) {
  return resolveInstructionalContext(references, local.repositories.sources);
}

function verifyCounts(assessments: number, decks = 0): void {
  const db = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"), { readOnly: true });
  try {
    expect(db.prepare("SELECT COUNT(*) AS count FROM assessments").get()?.count).toBe(assessments);
    expect(db.prepare("SELECT COUNT(*) AS count FROM slide_decks").get()?.count).toBe(decks);
    expect(db.prepare("SELECT COUNT(*) AS count FROM ai_usage_attempts").get()?.count).toBe(0);
  } finally {
    db.close();
  }
}

function blueprintForRegeneration(): ExamBlueprint {
  const blueprint = structuredClone(fixtures.exam.blueprint);
  const section = blueprint.sections[0]!;
  const [target, sibling] = section.items;
  if (target?.kind !== "question" || sibling?.kind !== "question")
    throw new Error("Expected leaves.");
  section.answeringPolicy = { mode: "choose", requiredCount: 1 };
  section.items = [
    {
      id: "05300000-0000-4000-8000-000000000001",
      kind: "group",
      children: [target],
    },
    { ...sibling, marksHundredths: target.marksHundredths },
  ];
  return blueprint;
}

async function seededExam() {
  const blueprint = blueprintForRegeneration();
  const assessment = await createExamDraftGenerator(local.repositories)({
    blueprint,
    instructionalReferences: [first, second],
  });
  const group = assessment.sections[0]!.items[0]!;
  if (group.kind !== "group" || group.children[0]?.kind !== "question")
    throw new Error("Expected a nested leaf.");
  return { assessment, blueprint, group, target: group.children[0] };
}

describe("examination regeneration workflow", () => {
  it("revises one nested leaf and its marking without writing the revised assessment", async () => {
    const { assessment, blueprint, target } = await seededExam();
    const regenerate = createExamDraftRegenerator(local.repositories.sources);
    const input = {
      assessment,
      blueprint,
      targetQuestionId: target.id.toUpperCase(),
      instructionalReferences: [first],
      instruction: "summarize",
    };
    const original = structuredClone(input);
    const revised = await regenerate(input);
    const group = revised.sections[0]!.items[0]!;
    if (group.kind !== "group" || group.children[0]?.kind !== "question")
      throw new Error("Expected a nested leaf.");
    const leaf = group.children[0];
    expect(ExamAssessmentSchema.parse(revised)).toStrictEqual(revised);
    expect(checkExamBlueprintConformity(revised, blueprint).conforms).toBe(true);
    expect(calculateExamAssessmentMarks(revised)).toEqual(calculateExamAssessmentMarks(assessment));
    expect(revised.id).toBe(assessment.id);
    expect(revised.sections[0]!.answeringPolicy).toEqual({ mode: "choose", requiredCount: 1 });
    expect(group.id).toBe(input.assessment.sections[0]!.items[0]!.id);
    expect(leaf).toMatchObject({
      id: target.id,
      blueprintSlotId: target.blueprintSlotId,
      marksHundredths: 800,
      sourceReferences: [first],
    });
    expect(JSON.stringify(target.prompt)).toContain(
      "Summarize the key points in the selected passage",
    );
    expect(JSON.stringify(leaf.prompt)).toContain(
      "[Deterministic mock] Write a short summary of the passage",
    );
    expect(leaf.marking).not.toEqual(target.marking);
    expect(JSON.stringify(leaf.marking)).toContain(notes.segments[0]!.text);
    expect(JSON.stringify(leaf.marking)).toContain(
      "Summarize the cited passage accurately in your own words.",
    );
    expect(revised.sections[0]!.items[1]).toStrictEqual(assessment.sections[0]!.items[1]);
    expect(revised.sections[0]!.items[1]!.sourceReferences).toEqual([second]);
    expect(input).toStrictEqual(original);
    expect(local.repositories.assessments.get(assessment.id)).toStrictEqual(assessment);
    verifyCounts(1);
  });

  it("uses changed source text and the quote instruction without requiring a blueprint", async () => {
    const { assessment, target } = await seededExam();
    const regenerate = createExamDraftRegenerator(local.repositories.sources);
    const revised = await regenerate({
      assessment,
      targetQuestionId: target.id,
      instructionalReferences: [second],
      instruction: "quote",
    });
    const group = revised.sections[0]!.items[0]!;
    if (group.kind !== "group" || group.children[0]?.kind !== "question")
      throw new Error("Expected a nested leaf.");
    expect(group.children[0].sourceReferences).toEqual([second]);
    expect(JSON.stringify(group.children[0].prompt)).toContain("Quote the passage beginning");
    expect(JSON.stringify(group.children[0].marking)).toContain(notes.segments[1]!.text);
    expect(group.children[0].blueprintSlotId).toBe(target.blueprintSlotId);
    expect(local.repositories.assessments.get(assessment.id)).toStrictEqual(assessment);
  });

  it("rejects missing and group targets, structural sources, unsupported instructions, and cancellation", async () => {
    const { assessment, blueprint, group, target } = await seededExam();
    const regenerate = createExamDraftRegenerator(local.repositories.sources);
    const input = {
      assessment,
      blueprint,
      targetQuestionId: target.id,
      instructionalReferences: [first],
    };
    for (const targetQuestionId of [group.id, assessment.id, "missing"]) {
      await expect(regenerate({ ...input, targetQuestionId })).rejects.toMatchObject({
        code: "INVALID_INPUT",
      });
    }
    await expect(regenerate({ ...input, instruction: "unrecognized" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(
      regenerate({
        ...input,
        instructionalReferences: blueprint.structuralSourceReferences,
      }),
    ).rejects.toMatchObject({ code: "SOURCE_UNUSABLE" });
    await expect(regenerate(input, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      code: "CANCELLED",
    });
    expect(local.repositories.assessments.get(assessment.id)).toStrictEqual(assessment);
  });

  it.each([
    [
      "missing guidance",
      (leaf) => {
        Reflect.deleteProperty(leaf, "marking");
      },
    ],
    [
      "changed marks",
      (leaf) => {
        leaf.marksHundredths += 1;
      },
    ],
    [
      "changed identity",
      (leaf) => {
        leaf.id = "05300000-0000-4000-8000-000000000002";
      },
    ],
    [
      "changed slot",
      (leaf) => {
        delete leaf.blueprintSlotId;
      },
    ],
    [
      "blueprint difficulty mismatch",
      (leaf) => {
        leaf.difficulty = "hard";
      },
    ],
    [
      "unselected reference",
      (leaf) => {
        leaf.sourceReferences = [second];
      },
    ],
    [
      "missing citation",
      (leaf) => {
        leaf.sourceReferences = [];
      },
    ],
  ] satisfies [string, (value: ExamLeafQuestion) => void][])(
    "rejects %s independently",
    async (_label, corrupt) => {
      const { assessment, blueprint, target } = await seededExam();
      const mock = createMockExamGeneration();
      const regenerate = createExamDraftRegenerator(local.repositories.sources, {
        async regenerateExamLeaf(input, options) {
          const replacement = await mock.regenerateExamLeaf(input, options);
          corrupt(replacement);
          return replacement;
        },
      });
      await expect(
        regenerate({
          assessment,
          blueprint,
          targetQuestionId: target.id,
          instructionalReferences: [first],
        }),
      ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      expect(local.repositories.assessments.get(assessment.id)).toStrictEqual(assessment);
      verifyCounts(1);
    },
  );
});

const quizConfig: QuizGenerationConfig = {
  title: "Data structures practice",
  sourceReferences: [first],
  questionCounts: { mcq: 1, trueFalse: 2, fillInBlank: 1, shortAnswer: 2 },
  cognitiveLevels: ["remember", "understand"],
  targetDifficulty: "easy",
  defaultMarksHundredths: 200,
};
const slideConfig: SlideGenerationConfig = {
  title: "Data structures",
  sourceReferences: [first, second],
  intendedAudience: "Introductory students",
  learningObjectives: ["Recognize stacks and queues", "Describe binary search trees"],
  targetSlideCount: 4,
  preferredTheme: "academic-clean",
};

describe("deterministic quiz generation", () => {
  it("generates every type, both short-answer modes and source-responsive answers offline", async () => {
    vi.stubEnv("GEMINI_API_KEY", undefined);
    const fetch = vi.fn(() => {
      throw new Error("Unexpected network request.");
    });
    vi.stubGlobal("fetch", fetch);
    const generate = createQuizGeneration();
    const quiz = await generate.generateQuiz({
      config: quizConfig,
      instructionalSources: resolve(first),
    });
    expect(QuizAssessmentSchema.parse(quiz)).toStrictEqual(quiz);
    expect(checkQuizGenerationConformity(quiz, quizConfig).conforms).toBe(true);
    expect(quiz.title).toBe("[Deterministic mock] Data structures practice");
    expect(quiz.questions.map((question) => question.kind)).toEqual([
      "mcq",
      "trueFalse",
      "trueFalse",
      "fillInBlank",
      "shortAnswer",
      "shortAnswer",
    ]);
    const [mcq, truth, falsehood, blank, exact, model] = quiz.questions;
    if (
      mcq?.kind !== "mcq" ||
      truth?.kind !== "trueFalse" ||
      falsehood?.kind !== "trueFalse" ||
      blank?.kind !== "fillInBlank" ||
      exact?.kind !== "shortAnswer" ||
      model?.kind !== "shortAnswer"
    ) {
      throw new Error("Unexpected quiz distribution.");
    }
    expect(mcq.correctOptionId).toBe(mcq.options[0]?.id);
    expect(JSON.stringify(mcq.options[0]?.content)).toContain("Stacks");
    expect(JSON.stringify(mcq.prompt)).toContain("Which word follows");
    expect([truth.correctAnswer, falsehood.correctAnswer]).toEqual([true, false]);
    expect(blank.acceptedAnswers).toEqual(["Stacks"]);
    expect(exact.answer).toMatchObject({ mode: "exact", acceptedAnswers: ["Stacks"] });
    expect(model.answer.mode).toBe("modelAnswer");
    for (const question of quiz.questions) {
      expect(question.explanation.blocks.length).toBeGreaterThan(0);
      expect(question).toMatchObject({
        marksHundredths: 200,
        difficulty: "easy",
        sourceReferences: [first],
      });
    }
    const revised = await generate.generateQuiz({
      config: { ...quizConfig, sourceReferences: [second] },
      instructionalSources: resolve(second),
    });
    expect(revised.questions[3]).toMatchObject({
      acceptedAnswers: ["Binary"],
      sourceReferences: [second],
    });
    expect(fetch).not.toHaveBeenCalled();
    verifyCounts(0);
  });

  it("rejects invalid config, an unusable persisted source and mismatched selection", async () => {
    const generate = createQuizGeneration();
    await expect(
      generate.generateQuiz({
        config: { ...quizConfig, questionCounts: {} },
        instructionalSources: resolve(first),
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(
      generate.generateQuiz({
        config: quizConfig,
        instructionalSources: resolve(first, second),
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(() =>
      resolveInstructionalContext(
        [{ documentId: fixtures.sources.unusableScan.id }],
        local.repositories.sources,
      ),
    ).toThrow(expect.objectContaining({ code: "SOURCE_UNUSABLE" }));
  });

  it.each(["answer", "distribution", "citation"] as const)(
    "rejects invalid %s from an injected quiz adapter",
    async (defect) => {
      const actual = createQuizGeneration();
      const original = await actual.generateQuiz({
        config: quizConfig,
        instructionalSources: resolve(first),
      });
      const question = original.questions[0]!;
      if (question.kind !== "mcq") throw new Error("Expected MCQ.");
      if (defect === "answer") question.correctOptionId = original.id;
      if (defect === "distribution") original.questions.pop();
      if (defect === "citation") question.sourceReferences = [second];
      const generation = createQuizGeneration({
        async generateQuiz() {
          return original;
        },
      });
      await expect(
        generation.generateQuiz({
          config: quizConfig,
          instructionalSources: resolve(first),
        }),
      ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    },
  );
});

describe("deterministic slide generation", () => {
  it("generates a cited two-section outline and a four-layout deck with the requested theme", async () => {
    const generator = createSlideGeneration();
    const instructionalSources = resolve(first, second);
    const outline = await generator.generateSlideOutline({
      config: slideConfig,
      instructionalSources,
    });
    const deck = await generator.generateSlideDeck({
      outline,
      theme: "deep-navy",
      instructionalSources,
    });
    expect(SlideOutlineSchema.parse(outline)).toStrictEqual(outline);
    expect(SlideDeckSchema.parse(deck)).toStrictEqual(deck);
    expect(checkSlideOutlineConformity(deck, outline).conforms).toBe(true);
    expect(deck).toMatchObject({
      title: "[Deterministic mock] Data structures",
      theme: "deep-navy",
      outlineId: outline.id,
    });
    expect(outline.sections.map((section) => section.title)).toEqual(
      slideConfig.learningObjectives,
    );
    expect(outline.sections.map((section) => section.slides.length)).toEqual([2, 2]);
    const slides = deck.sections.flatMap((section) => section.slides);
    expect(slides.map((slide) => slide.layout)).toEqual([
      "title",
      "titleAndContent",
      "sectionDivider",
      "twoColumn",
    ]);
    expect(slides.map((slide) => slide.sourceReferences)).toEqual([
      [first],
      [second],
      [first],
      [second],
    ]);
    expect(JSON.stringify(slides[1])).toContain("Binary Search Trees");
    expect(JSON.stringify(slides[1])).not.toContain("Stacks and Queues");
    const changed = await generator.generateSlideOutline({
      config: { ...slideConfig, sourceReferences: [second] },
      instructionalSources: resolve(second),
    });
    expect(changed.sections[0]!.slides[0]).toMatchObject({
      summary: expect.stringContaining("Binary Search Trees"),
      sourceReferences: [second],
    });
    verifyCounts(0);
  });

  it("rejects invalid configuration and outlines before deck dispatch", async () => {
    const generator = createSlideGeneration();
    const instructionalSources = resolve(first, second);
    await expect(
      generator.generateSlideOutline({
        config: { ...slideConfig, targetSlideCount: 25 },
        instructionalSources,
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const outline = await generator.generateSlideOutline({
      config: slideConfig,
      instructionalSources,
    });
    const deck = vi.fn(generator.generateSlideDeck);
    const boundary = createSlideGeneration({
      generateSlideOutline: generator.generateSlideOutline,
      generateSlideDeck: deck,
    });
    await expect(
      boundary.generateSlideDeck({
        outline,
        theme: "warm-editorial",
        instructionalSources: resolve(first),
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(
      boundary.generateSlideDeck({
        outline: { ...outline, sections: [] },
        theme: "warm-editorial",
        instructionalSources,
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(deck).not.toHaveBeenCalled();
  });

  it.each(["outline shape", "deck theme", "deck layout", "planned reference"] as const)(
    "rejects invalid %s at the adapter boundary",
    async (defect) => {
      const generator = createSlideGeneration();
      const instructionalSources = resolve(first, second);
      const outline = await generator.generateSlideOutline({
        config: slideConfig,
        instructionalSources,
      });
      const deck = await generator.generateSlideDeck({
        outline,
        theme: "deep-navy",
        instructionalSources,
      });
      const defective = createSlideGeneration({
        async generateSlideOutline() {
          if (defect === "outline shape") outline.sections[0]!.slides = [];
          return outline;
        },
        async generateSlideDeck() {
          const slides = deck.sections[0]!.slides;
          const title = slides[0]!;
          if (title.layout !== "title") throw new Error("Expected title layout.");
          if (defect === "deck theme") deck.theme = "academic-clean";
          if (defect === "deck layout") slides[0] = { ...title, layout: "sectionDivider" };
          if (defect === "planned reference") title.sourceReferences = [second];
          return deck;
        },
      });
      if (defect === "outline shape") {
        await expect(
          defective.generateSlideOutline({ config: slideConfig, instructionalSources }),
        ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      } else {
        await expect(
          defective.generateSlideDeck({ outline, theme: "deep-navy", instructionalSources }),
        ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      }
    },
  );

  it("normalizes adapter failures and cooperatively rejects cancelled calls", async () => {
    const generator = createSlideGeneration();
    const input = { config: slideConfig, instructionalSources: resolve(first, second) };
    const controller = new AbortController();
    const broken = createSlideGeneration({
      generateSlideDeck: generator.generateSlideDeck,
      async generateSlideOutline() {
        throw new Error("private adapter failure");
      },
    });
    await expect(broken.generateSlideOutline(input)).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      message: "Educational generation failed.",
    });
    const cancelled = createSlideGeneration({
      generateSlideDeck: generator.generateSlideDeck,
      async generateSlideOutline(value, options) {
        const outline = await generator.generateSlideOutline(value, options);
        controller.abort();
        return outline;
      },
    });
    await expect(
      cancelled.generateSlideOutline(input, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "CANCELLED" });
  });
});
