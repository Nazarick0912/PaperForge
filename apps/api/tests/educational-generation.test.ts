import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AssessmentPresentationProfileSchema,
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
  type SourceReference,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createExamDraftGenerator } from "../src/modules/exam/generate-exam-draft.js";
import { createExamDraftRegenerator } from "../src/modules/exam/regenerate-exam-draft.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import {
  createMockExamGeneration,
  createMockExamLeafRegeneration,
} from "../src/services/ai/mock-exam.js";
import { createQuizGeneration } from "../src/services/ai/quiz-generation.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { resolveSourceContext, type SourceContext } from "../src/services/source-context.js";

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

function resolve(...references: SourceReference[]) {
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
    const presentationProfile = AssessmentPresentationProfileSchema.parse({
      confidentialityLabel: "SULIT",
    });
    const regenerate = createExamDraftRegenerator(local.repositories.sources);
    const revised = await regenerate({
      assessment: { ...assessment, presentationProfile },
      targetQuestionId: target.id,
      instructionalReferences: [second],
      instruction: "quote",
    });
    expect(revised.presentationProfile).toEqual(presentationProfile);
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
      const mock = createMockExamLeafRegeneration();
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

describe("PF-05.3-R1 acceptance regressions", () => {
  it("OBS-53-01 rejects a substituted persisted sibling before adapter dispatch", async () => {
    const context = resolve(first);
    Object.assign(context.sources[0]!.selectedSegments[0]!, notes.segments[1]);
    const siblingQuiz = await createQuizGeneration().generateQuiz({
      config: { ...quizConfig, sourceReferences: [second] },
      instructionalSources: resolve(second),
    });
    const adapter = vi.fn(async () => siblingQuiz);
    await expect(
      createQuizGeneration({ generateQuiz: adapter }).generateQuiz({
        config: quizConfig,
        instructionalSources: context,
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(adapter).not.toHaveBeenCalled();
  });

  it.each([
    [
      "segment ID",
      (context) =>
        Object.assign(context.sources[0]!.selectedSegments[0]!, { id: second.segmentId }),
    ],
    [
      "segment text",
      (context) =>
        Object.assign(context.sources[0]!.selectedSegments[0]!, { text: "FABRICATED_TEXT" }),
    ],
    ["requested references", (context) => Object.assign(context.requestedReferences[0]!, second)],
    [
      "nested locator",
      (context) =>
        Object.assign(context.sources[0]!.selectedSegments[0]!.locator!, { pageNumber: 2 }),
    ],
  ] satisfies [string, (context: SourceContext) => void][])(
    "OBS-53-01 rejects a modified %s across quiz, outline, deck and the exam mock",
    async (_label, modify) => {
      const slides = createSlideGeneration();
      const config = { ...slideConfig, sourceReferences: [first] };
      const outline = await slides.generateSlideOutline({
        config,
        instructionalSources: resolve(first),
      });
      const { assessment, blueprint, target } = await seededExam();
      const context = resolve(first);
      modify(context);
      const fail = vi.fn(async () => {
        throw new Error("An unauthorized adapter call was attempted.");
      });
      const generation = createSlideGeneration({
        generateSlideOutline: fail,
        generateSlideDeck: fail,
      });
      const mock = createMockExamGeneration();
      await expect(
        createQuizGeneration({ generateQuiz: fail }).generateQuiz({
          config: quizConfig,
          instructionalSources: context,
        }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        generation.generateSlideOutline({ config, instructionalSources: context }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        generation.generateSlideDeck({
          outline,
          theme: "deep-navy",
          instructionalSources: context,
        }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        mock.generateExam({ blueprint, instructionalSources: context }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        mock.regenerateExamLeaf({
          assessment,
          blueprint,
          targetQuestionId: target.id,
          instructionalSources: context,
        }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      expect(fail).not.toHaveBeenCalled();
    },
  );

  it("OBS-53-01 rejects copied and generic contexts, and distinguishes document and segment scope", async () => {
    const selected = resolve(first);
    const generic = resolveSourceContext([first], [notes]);
    if (!generic.ok) throw new Error("Expected a compatible generic context.");
    const defaultQuiz = createQuizGeneration();
    const generateQuiz = vi.fn(defaultQuiz.generateQuiz);
    const generation = createQuizGeneration({ generateQuiz });
    for (const instructionalSources of [structuredClone(selected), generic.context]) {
      await expect(
        generation.generateQuiz({ config: quizConfig, instructionalSources }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    expect(generateQuiz).not.toHaveBeenCalled();
    const documentReference = { documentId: first.documentId };
    const whole = resolve(documentReference);
    await expect(
      generation.generateQuiz({ config: quizConfig, instructionalSources: whole }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await generation.generateQuiz({ config: quizConfig, instructionalSources: selected });
    await generation.generateQuiz({
      config: { ...quizConfig, sourceReferences: [documentReference] },
      instructionalSources: whole,
    });
    expect(
      generateQuiz.mock.calls.map(([input]) =>
        input.instructionalSources.sources[0]?.selectedSegments.map(({ id }) => id),
      ),
    ).toEqual([[first.segmentId], [first.segmentId, second.segmentId]]);
    expect(generateQuiz.mock.calls[0]?.[0].instructionalSources).not.toBe(selected);
  });

  it("OBS-53-01 keeps the citation scope independent of mutable adapter context", async () => {
    const selected = resolve(first);
    const output = await createQuizGeneration().generateQuiz({
      config: quizConfig,
      instructionalSources: selected,
    });
    const generation = createQuizGeneration({
      async generateQuiz({ instructionalSources }) {
        Object.assign(instructionalSources.sources[0]!.selectedSegments[0]!, notes.segments[1]);
        output.questions[0]!.sourceReferences = [second];
        return output;
      },
    });
    await expect(
      generation.generateQuiz({ config: quizConfig, instructionalSources: selected }),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    expect(selected.sources[0]!.selectedSegments).toEqual([notes.segments[0]]);
  });

  it.each([true, false])(
    "OBS-53-02 omits confidential prior answers with blueprint supplied = %s",
    async (withBlueprint) => {
      const { assessment, blueprint, group, target } = await seededExam();
      const sibling = assessment.sections[0]!.items[1]!;
      if (sibling.kind !== "question") throw new Error("Expected sibling question.");
      const secretAnswer = (secret: string) => ({
        blocks: [
          { type: "paragraph" as const, inlines: [{ type: "text" as const, text: secret }] },
        ],
      });
      target.marking.modelAnswer = secretAnswer("PRIVATE_TARGET_SENTINEL");
      sibling.marking.modelAnswer = secretAnswer("PRIVATE_SIBLING_SENTINEL");
      group.prompt = secretAnswer("PRIVATE_GROUP_STIMULUS");
      target.prompt = secretAnswer("PRIVATE_ORIGINAL_PROMPT");
      const slot = blueprint.sections[0]!.items[0]!;
      if (slot.kind !== "group") throw new Error("Expected group slot.");
      slot.children[0]!.guidance = "PRIVATE_BLUEPRINT_PROSE";
      const source = structuredClone(notes);
      source.id = "05310000-0000-4000-8000-000000000003";
      source.segments[0]!.text = "Authorized replacement notes describe evaporation.";
      local.repositories.sources.save(source);
      const selected = { documentId: source.id, segmentId: source.segments[0]!.id };
      local.repositories.assessments.save(assessment);
      const original = structuredClone(assessment);
      const mock = createMockExamLeafRegeneration();
      const adapter = vi.fn(mock.regenerateExamLeaf);
      const revised = await createExamDraftRegenerator(local.repositories.sources, {
        regenerateExamLeaf: adapter,
      })({
        assessment,
        ...(withBlueprint ? { blueprint } : {}),
        targetQuestionId: target.id,
        instructionalReferences: [selected],
      });
      const task = adapter.mock.calls[0]?.[0];
      expect(JSON.stringify(task)).not.toContain("PRIVATE_");
      expect(task?.instructionalSources.sources[0]!.selectedSegments).toEqual([source.segments[0]]);
      expect(task?.target).toMatchObject({
        id: target.id,
        marksHundredths: target.marksHundredths,
        markingMode: target.marking.mode,
        cognitiveLevel: target.cognitiveLevel,
        difficulty: target.difficulty,
      });
      const revisedGroup = revised.sections[0]!.items[0]!;
      if (revisedGroup.kind !== "group" || revisedGroup.children[0]?.kind !== "question")
        throw new Error("Expected revised leaf.");
      expect(revisedGroup.children[0]).toMatchObject({
        id: target.id,
        marksHundredths: target.marksHundredths,
        sourceReferences: [selected],
      });
      expect(JSON.stringify(revisedGroup.children[0].marking)).toContain(source.segments[0]!.text);
      expect(JSON.stringify(revisedGroup.children[0].marking)).not.toContain("PRIVATE_");
      expect(ExamAssessmentSchema.parse(revised)).toStrictEqual(revised);
      if (withBlueprint)
        expect(checkExamBlueprintConformity(revised, blueprint).conforms).toBe(true);
      expect(revised.sections[0]!.items[1]).toStrictEqual(sibling);
      expect(assessment).toStrictEqual(original);
      expect(local.repositories.assessments.get(assessment.id)).toStrictEqual(original);
      verifyCounts(1);
    },
  );

  it.each(["replaces", "removes"])(
    "OBS-53-03 rejects an abort when a quiz adapter %s its signal",
    async (mutation) => {
      const controller = new AbortController();
      const originalOptions = { signal: controller.signal };
      const output = await createQuizGeneration().generateQuiz({
        config: quizConfig,
        instructionalSources: resolve(first),
      });
      let entered!: () => void;
      const gate = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const quiz = createQuizGeneration({
        async generateQuiz(_input, options) {
          const abort = new Promise<void>((resolve) =>
            options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
          );
          entered();
          await abort;
          expect(options).not.toBe(originalOptions);
          const adapterOptions = options as { signal?: AbortSignal };
          if (mutation === "replaces") adapterOptions.signal = new AbortController().signal;
          else delete adapterOptions.signal;
          return output;
        },
      });
      const pending = quiz.generateQuiz(
        { config: quizConfig, instructionalSources: resolve(first) },
        originalOptions,
      );
      await gate;
      controller.abort();
      await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
      expect(originalOptions.signal).toBe(controller.signal);
    },
  );

  it("OBS-53-03 protects exam creation, regeneration and deck completion after adapter signal removal", async () => {
    const mock = createMockExamGeneration();
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const create = createExamDraftGenerator(local.repositories, {
      async generateExam(input, adapterOptions) {
        const draft = await mock.generateExam(input, adapterOptions);
        controller.abort();
        delete (adapterOptions as { signal?: AbortSignal }).signal;
        return draft;
      },
    });
    await expect(
      create({ blueprint: blueprintForRegeneration(), instructionalReferences: [first] }, options),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(options.signal).toBe(controller.signal);
    verifyCounts(0);

    const saved = await seededExam();
    const leafAdapter = createMockExamLeafRegeneration();
    const regeneration = new AbortController();
    const regenerate = createExamDraftRegenerator(local.repositories.sources, {
      async regenerateExamLeaf(input, adapterOptions) {
        const replacement = await leafAdapter.regenerateExamLeaf(input, adapterOptions);
        regeneration.abort();
        delete (adapterOptions as { signal?: AbortSignal }).signal;
        return replacement;
      },
    });
    await expect(
      regenerate(
        {
          assessment: saved.assessment,
          targetQuestionId: saved.target.id,
          instructionalReferences: [first],
        },
        { signal: regeneration.signal },
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(local.repositories.assessments.get(saved.assessment.id)).toStrictEqual(saved.assessment);

    const mockSlides = createSlideGeneration();
    const context = resolve(first, second);
    const outline = await mockSlides.generateSlideOutline({
      config: slideConfig,
      instructionalSources: context,
    });
    const deck = await mockSlides.generateSlideDeck({
      outline,
      theme: "deep-navy",
      instructionalSources: context,
    });
    const deckController = new AbortController();
    const slides = createSlideGeneration({
      generateSlideOutline: mockSlides.generateSlideOutline,
      async generateSlideDeck(_input, adapterOptions) {
        deckController.abort();
        delete (adapterOptions as { signal?: AbortSignal }).signal;
        return deck;
      },
    });
    await expect(
      slides.generateSlideDeck(
        { outline, theme: "deep-navy", instructionalSources: context },
        { signal: deckController.signal },
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    verifyCounts(1);
  });

  it.each([
    [`${"x".repeat(228)} a b c Water keeps plants healthy.`, "Water"],
    ["Plants carefully retain enough moisture, especially after rain.", "moisture"],
    ["A team learns to co-operate. It gets better with practice.", "co-operate"],
    ["The sample was measured: “3.14”. Repeat the measurement.", "3.14"],
  ])("OBS-53-04 selects a complete unadorned answer from %s", async (text, answer) => {
    const source = structuredClone(notes);
    source.id = "05310000-0000-4000-8000-000000000001";
    source.segments[0]!.text = text;
    local.repositories.sources.save(source);
    const selection = { documentId: source.id, segmentId: source.segments[0]!.id };
    const quiz = await createQuizGeneration().generateQuiz({
      config: {
        ...quizConfig,
        sourceReferences: [selection],
        questionCounts: { fillInBlank: 1, shortAnswer: 1 },
      },
      instructionalSources: resolve(selection),
    });
    const blank = quiz.questions[0]!;
    const exact = quiz.questions[1]!;
    const matchingPolicy = { caseSensitive: false, trimWhitespace: true };
    expect(blank).toMatchObject({ acceptedAnswers: [answer], matchingPolicy });
    expect(exact).toMatchObject({
      answer: { mode: "exact", acceptedAnswers: [answer], matchingPolicy },
    });
    expect(JSON.stringify(blank)).toContain(answer);
    expect(JSON.stringify(exact)).toContain(answer);
    expect(QuizAssessmentSchema.safeParse(quiz).success).toBe(true);
    const matchingEquivalent = ` ${answer.toUpperCase()} `;
    const duplicate = {
      ...quiz,
      questions: [{ ...blank, acceptedAnswers: [answer, matchingEquivalent] }, exact],
    };
    expect(QuizAssessmentSchema.safeParse(duplicate).success).toBe(false);
  });

  it("OBS-53-04 rejects a passage without a suitable word", async () => {
    const source = structuredClone(notes);
    source.id = "05310000-0000-4000-8000-000000000004";
    source.segments[0]!.text = "… — !!!";
    local.repositories.sources.save(source);
    const selection = { documentId: source.id, segmentId: source.segments[0]!.id };
    await expect(
      createQuizGeneration().generateQuiz({
        config: { ...quizConfig, sourceReferences: [selection] },
        instructionalSources: resolve(selection),
      }),
    ).rejects.toMatchObject({ code: "SOURCE_UNUSABLE" });
  });

  it("OBS-53-05 aggregates current group and leaf references while preserving root citations", async () => {
    const { assessment, group, target } = await seededExam();
    const source = structuredClone(notes);
    source.id = "05310000-0000-4000-8000-000000000002";
    local.repositories.sources.save(source);
    const third = { documentId: source.id, segmentId: source.segments[0]!.id };
    const groupRef = { documentId: source.id, segmentId: source.segments[1]!.id };
    const independent = { documentId: notes.id };
    group.sourceReferences = [groupRef];
    assessment.sourceReferences.push(independent);
    const original = structuredClone(assessment);
    const regenerate = createExamDraftRegenerator(local.repositories.sources);
    const revised = await regenerate({
      assessment,
      targetQuestionId: target.id,
      instructionalReferences: [third],
    });
    expect(revised.sourceReferences).toEqual([first, second, independent, groupRef, third]);
    expect(revised.sections[0]!.items[0]!.sourceReferences).toEqual([groupRef]);
    expect(revised.sections[0]!.items[1]).toStrictEqual(assessment.sections[0]!.items[1]);
    const repeated = await regenerate({
      assessment: revised,
      targetQuestionId: target.id,
      instructionalReferences: [{ ...third, segmentId: third.segmentId.toUpperCase() }],
    });
    expect(repeated.sourceReferences).toEqual(revised.sourceReferences);
    expect(assessment).toStrictEqual(original);
  });
});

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
