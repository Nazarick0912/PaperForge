import {
  AssessmentSchema,
  ExamAssessmentSchema,
  ExamBlueprintCandidateSchema,
  ExamBlueprintSchema,
  ExamLeafQuestionSchema,
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  QuizQuestionSchema,
  SlideDeckSchema,
  SlideGenerationConfigSchema,
  SlideOutlineSchema,
  SlideSchema,
  SlideSectionSchema,
  calculateExamAssessmentMarks,
  calculateQuizAssessmentMarks,
  checkExamBlueprintConformity,
  checkQuizGenerationConformity,
  checkSlideOutlineConformity,
  replaceExamLeafQuestion,
  replaceQuizQuestion,
  replaceSlide,
  replaceSlideSection,
  type Assessment,
  type SlideThemeId,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";
import { describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { createServiceFixtures, SERVICE_FIXTURE_IDS } from "../src/services/fixtures/index.js";
import {
  ServiceError,
  resolveSourceContext,
  type ExamBlueprintExtractor,
  type ExamGenerationService,
  type ExtractExamBlueprintInput,
  type GenerateExamInput,
  type GenerateQuizInput,
  type GenerateSlideDeckInput,
  type GenerateSlideOutlineInput,
  type QuizGenerationService,
  type RegenerateExamLeafInput,
  type RegenerateQuizQuestionInput,
  type RegenerateSlideInput,
  type RegenerateSlideSectionInput,
  type SlideGenerationService,
  type SourceContext,
} from "../src/services/index.js";

/**
 * Shared test-local resolve -> invoke -> validate boundary exercised identically by both
 * positive and negative integration cases. This is strictly test-local and does not
 * introduce a production orchestration framework or operational AI provider.
 */
async function runResolvedServiceOperation<TInput, TOutput>(params: {
  readonly requestedReferences: readonly SourceReference[];
  readonly availableDocuments: readonly SourceDocument[];
  readonly buildInput: (context: SourceContext) => TInput;
  readonly invoke: (input: TInput) => Promise<unknown>;
  readonly outputSchema: z.ZodType<TOutput>;
}): Promise<{ readonly context: SourceContext; readonly output: TOutput }> {
  const resolution = resolveSourceContext(params.requestedReferences, params.availableDocuments);
  if (!resolution.ok) {
    const firstCode = resolution.issues[0]?.code ?? "UNUSABLE_SOURCE_DOCUMENT";
    throw new ServiceError(
      "SOURCE_UNUSABLE",
      `Unable to resolve requested source context (${firstCode})`,
    );
  }

  const input = params.buildInput(resolution.context);
  const candidate = await params.invoke(input);
  const validated = params.outputSchema.safeParse(candidate);
  if (!validated.success) {
    throw new ServiceError("INVALID_OUTPUT", "Service returned an output failing Zod validation");
  }

  return {
    context: resolution.context,
    output: validated.data,
  };
}

function assertStructuralPastPaperContext(context: SourceContext): void {
  expect(context.hasPartialSources).toBe(true);
  expect(context.sources).toHaveLength(1);
  const entry = context.sources[0]!;
  expect(entry.document).toStrictEqual({
    id: SERVICE_FIXTURE_IDS.sources.partialPastPaperDocId,
    fileName: "Synthetic-DataStructures-PastPaper-Reference.pdf",
    format: "pdf",
    status: "partial",
  });
  expect(entry.document.id).not.toBe(SERVICE_FIXTURE_IDS.sources.instructionalDocId);
  expect(entry.selectionScope).toBe("document");
  expect(entry.selectedSegments.map((segment) => segment.id)).toStrictEqual([
    SERVICE_FIXTURE_IDS.sources.partialPastPaperSeg1Id,
    SERVICE_FIXTURE_IDS.sources.partialPastPaperSeg2Id,
  ]);
  expect(entry.warnings).toStrictEqual([
    {
      code: "OMITTED_VISUAL_CONTENT",
      message:
        "Synthetic sample diagram on page 3 was omitted during text-only extraction and requires educator review.",
      locator: {
        kind: "pdf-page",
        pageNumber: 3,
      },
    },
  ]);
}

function assertInstructionalContext(
  context: SourceContext,
  expectedScope: "document" | "segments",
  expectedSegmentIds: readonly string[],
): void {
  expect(context.hasPartialSources).toBe(false);
  expect(context.sources).toHaveLength(1);
  const entry = context.sources[0]!;
  expect(entry.document).toStrictEqual({
    id: SERVICE_FIXTURE_IDS.sources.instructionalDocId,
    fileName: "Synthetic-DataStructures-StacksQueuesTrees-Notes.pdf",
    format: "pdf",
    status: "ready",
  });
  expect(entry.document.id).not.toBe(SERVICE_FIXTURE_IDS.sources.partialPastPaperDocId);
  expect(entry.selectionScope).toBe(expectedScope);
  expect(entry.selectedSegments.map((segment) => segment.id)).toStrictEqual(expectedSegmentIds);
  expect(entry.warnings).toStrictEqual([]);
}

const EXPECTED_EXAM_GUIDANCE = "Extract Section A question slots.";
const EXPECTED_EXAM_REGEN_INSTRUCTION =
  "Rewrite Question 1 using an arrival trace while keeping 8 marks.";
const EXPECTED_QUIZ_REGEN_INSTRUCTION =
  "Replace MCQ with a stack pop question at the same difficulty.";
const EXPECTED_SLIDE_STAGE2_THEME: SlideThemeId = "warm-editorial";
const EXPECTED_SLIDE_REGEN_INSTRUCTION = "Clarify stack vs. queue access boundaries.";
const EXPECTED_SLIDE_SECTION_REGEN_INSTRUCTION = "Tighten BST section wording and ordered list.";

function createInputCheckingExamServices() {
  const expected = createServiceFixtures();

  const extractBlueprintCandidate = vi.fn<ExamBlueprintExtractor["extractBlueprintCandidate"]>(
    async (input: ExtractExamBlueprintInput) => {
      assertStructuralPastPaperContext(input.structuralSources);
      expect(input.guidance).toBe(EXPECTED_EXAM_GUIDANCE);
      return createServiceFixtures().exam.candidate;
    },
  );

  const generateExam = vi.fn<ExamGenerationService["generateExam"]>(
    async (input: GenerateExamInput) => {
      expect(input.blueprint).toStrictEqual(expected.exam.blueprint);
      assertInstructionalContext(input.instructionalSources, "document", [
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      return createServiceFixtures().exam.assessment;
    },
  );

  const regenerateExamLeaf = vi.fn<ExamGenerationService["regenerateExamLeaf"]>(
    async (input: RegenerateExamLeafInput) => {
      expect(input.assessment).toStrictEqual(expected.exam.assessment);
      expect(input.targetQuestionId).toBe(SERVICE_FIXTURE_IDS.exam.question1Id);
      expect(input.blueprint).toStrictEqual(expected.exam.blueprint);
      expect(input.instruction).toBe(EXPECTED_EXAM_REGEN_INSTRUCTION);
      assertInstructionalContext(input.instructionalSources, "document", [
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      return createServiceFixtures().exam.replacementLeaf;
    },
  );

  const blueprintExtractor: ExamBlueprintExtractor = { extractBlueprintCandidate };
  const examService: ExamGenerationService = { generateExam, regenerateExamLeaf };

  return {
    blueprintExtractor,
    examService,
    spies: { extractBlueprintCandidate, generateExam, regenerateExamLeaf },
  };
}

function createInputCheckingQuizService() {
  const expected = createServiceFixtures();

  const generateQuiz = vi.fn<QuizGenerationService["generateQuiz"]>(
    async (input: GenerateQuizInput) => {
      expect(input.config).toStrictEqual(expected.quiz.config);
      expect(input.config.defaultMarksHundredths).toBeUndefined();
      expect(input.instructionalSources.requestedReferences).toStrictEqual(
        expected.quiz.config.sourceReferences,
      );
      assertInstructionalContext(input.instructionalSources, "segments", [
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      return createServiceFixtures().quiz.assessment;
    },
  );

  const regenerateQuizQuestion = vi.fn<QuizGenerationService["regenerateQuizQuestion"]>(
    async (input: RegenerateQuizQuestionInput) => {
      expect(input.assessment).toStrictEqual(expected.quiz.assessment);
      expect(input.targetQuestionId).toBe(SERVICE_FIXTURE_IDS.quiz.mcqQuestionId);
      expect(input.config).toStrictEqual(expected.quiz.config);
      expect(input.instruction).toBe(EXPECTED_QUIZ_REGEN_INSTRUCTION);
      assertInstructionalContext(input.instructionalSources, "segments", [
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      return createServiceFixtures().quiz.replacementQuestion;
    },
  );

  const quizService: QuizGenerationService = { generateQuiz, regenerateQuizQuestion };

  return { quizService, spies: { generateQuiz, regenerateQuizQuestion } };
}

function createInputCheckingSlideService(expectedFinalTheme: SlideThemeId) {
  const expected = createServiceFixtures();
  const expectedThemedDeck = { ...expected.slides.deck, theme: expectedFinalTheme };

  const generateSlideOutline = vi.fn<SlideGenerationService["generateSlideOutline"]>(
    async (input: GenerateSlideOutlineInput) => {
      expect(input.config).toStrictEqual(expected.slides.config);
      expect(input.config.preferredTheme).toBe("academic-clean");
      expect(input.instructionalSources.requestedReferences).toStrictEqual(
        expected.slides.config.sourceReferences,
      );
      assertInstructionalContext(input.instructionalSources, "document", [
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      return createServiceFixtures().slides.outline;
    },
  );

  const generateSlideDeck = vi.fn<SlideGenerationService["generateSlideDeck"]>(
    async (input: GenerateSlideDeckInput) => {
      expect(input.outline).toStrictEqual(expected.slides.outline);
      expect("theme" in input.outline).toBe(false);
      expect("preferredTheme" in input.outline).toBe(false);
      expect(input.theme).toBe(expectedFinalTheme);
      assertInstructionalContext(input.instructionalSources, "document", [
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      return { ...createServiceFixtures().slides.deck, theme: input.theme };
    },
  );

  const regenerateSlide = vi.fn<SlideGenerationService["regenerateSlide"]>(
    async (input: RegenerateSlideInput) => {
      expect(input.deck).toStrictEqual(expectedThemedDeck);
      expect(input.targetSlideId).toBe(SERVICE_FIXTURE_IDS.slides.deckSec1Slide2Id);
      expect(input.outline).toStrictEqual(expected.slides.outline);
      expect(input.instruction).toBe(EXPECTED_SLIDE_REGEN_INSTRUCTION);
      assertInstructionalContext(input.instructionalSources, "document", [
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      return createServiceFixtures().slides.replacementSlide;
    },
  );

  const regenerateSlideSection = vi.fn<SlideGenerationService["regenerateSlideSection"]>(
    async (input: RegenerateSlideSectionInput) => {
      expect(input.deck).toStrictEqual(expectedThemedDeck);
      expect(input.targetSectionId).toBe(SERVICE_FIXTURE_IDS.slides.deckSection2Id);
      expect(input.outline).toStrictEqual(expected.slides.outline);
      expect(input.instruction).toBe(EXPECTED_SLIDE_SECTION_REGEN_INSTRUCTION);
      assertInstructionalContext(input.instructionalSources, "document", [
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      return createServiceFixtures().slides.replacementSection;
    },
  );

  const slideService: SlideGenerationService = {
    generateSlideOutline,
    generateSlideDeck,
    regenerateSlide,
    regenerateSlideSection,
  };

  return {
    slideService,
    spies: {
      generateSlideOutline,
      generateSlideDeck,
      regenerateSlide,
      regenerateSlideSection,
    },
  };
}

/**
 * Contract-level cross-module integration tests using deterministic fixtures and input-verifying
 * test-local typed stubs. These verify contract continuity across `SourceDocument`,
 * `resolveSourceContext`, backend service input/output boundaries, `AssessmentSchema`, and
 * deterministic utilities — they do NOT implement or prove operational document extraction,
 * AI generation, educator review, persistence, or export.
 */
describe("Phase 02 cross-layer contract integration (PF-02.8)", () => {
  it("connects Module 1 past-paper extraction, confirmed blueprint, exam generation, Module 3 AssessmentSchema intake, and leaf replacement", async () => {
    const pack = createServiceFixtures();
    const { blueprintExtractor, examService, spies } = createInputCheckingExamServices();

    // 1. Resolve partial past-paper source and invoke input-verifying ExamBlueprintExtractor stub
    const { context: structuralContext, output: candidate } = await runResolvedServiceOperation({
      requestedReferences: [{ documentId: pack.sources.partialPastPaper.id }],
      availableDocuments: [pack.sources.partialPastPaper, pack.sources.instructional],
      buildInput: (structuralSources): ExtractExamBlueprintInput => ({
        structuralSources,
        guidance: EXPECTED_EXAM_GUIDANCE,
      }),
      invoke: (input) => blueprintExtractor.extractBlueprintCandidate(input),
      outputSchema: ExamBlueprintCandidateSchema,
    });
    expect(spies.extractBlueprintCandidate).toHaveBeenCalledTimes(1);
    expect(structuralContext.hasPartialSources).toBe(true);
    expect(candidate.extractionIssues).toHaveLength(1);

    // 2. Use separately predefined confirmed blueprint (no automatic candidate promotion)
    const confirmedBlueprint = ExamBlueprintSchema.parse(pack.exam.blueprint);
    expect(confirmedBlueprint.id).not.toBe(candidate.id);

    // 3. Resolve instructional source context and invoke input-verifying ExamGenerationService stub
    const { output: generatedExam } = await runResolvedServiceOperation({
      requestedReferences: [{ documentId: pack.sources.instructional.id }],
      availableDocuments: [pack.sources.partialPastPaper, pack.sources.instructional],
      buildInput: (instructionalSources): GenerateExamInput => ({
        blueprint: confirmedBlueprint,
        instructionalSources,
      }),
      invoke: (input) => examService.generateExam(input),
      outputSchema: ExamAssessmentSchema,
    });
    expect(spies.generateExam).toHaveBeenCalledTimes(1);
    expect(checkExamBlueprintConformity(generatedExam, confirmedBlueprint)).toStrictEqual({
      conforms: true,
      issues: [],
    });

    // 4. Module 3 lossless intake via AssessmentSchema, narrowing, and leaf regeneration
    const unified: Assessment = AssessmentSchema.parse(generatedExam);
    expect(unified.kind).toBe("exam");
    if (unified.kind !== "exam") return;
    expect(unified).toStrictEqual(generatedExam);

    const { output: replacementCandidate } = await runResolvedServiceOperation({
      requestedReferences: [{ documentId: pack.sources.instructional.id }],
      availableDocuments: [pack.sources.partialPastPaper, pack.sources.instructional],
      buildInput: (instructionalSources): RegenerateExamLeafInput => ({
        assessment: unified,
        targetQuestionId: SERVICE_FIXTURE_IDS.exam.question1Id,
        blueprint: confirmedBlueprint,
        instructionalSources,
        instruction: EXPECTED_EXAM_REGEN_INSTRUCTION,
      }),
      invoke: (input) => examService.regenerateExamLeaf(input),
      outputSchema: ExamLeafQuestionSchema,
    });
    expect(spies.regenerateExamLeaf).toHaveBeenCalledTimes(1);

    const replaced = replaceExamLeafQuestion(
      unified,
      SERVICE_FIXTURE_IDS.exam.question1Id,
      replacementCandidate,
      { blueprint: confirmedBlueprint },
    );
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;

    const revalidated = AssessmentSchema.parse(replaced.assessment);
    expect(revalidated.kind).toBe("exam");
    if (revalidated.kind === "exam") {
      expect(checkExamBlueprintConformity(revalidated, confirmedBlueprint)).toStrictEqual({
        conforms: true,
        issues: [],
      });
      expect(calculateExamAssessmentMarks(revalidated).requiredMarksHundredths).toBe(2000);
    }
  });

  it("connects Module 2 quiz config, segment-scoped source resolution, quiz generation, Module 3 AssessmentSchema intake, and question replacement", async () => {
    const pack = createServiceFixtures();
    const { quizService, spies } = createInputCheckingQuizService();

    // 1. Parse QuizGenerationConfig (omitted defaultMarksHundredths -> effective 100 mark units)
    const config = QuizGenerationConfigSchema.parse(pack.quiz.config);
    expect(config.defaultMarksHundredths).toBeUndefined();

    // 2. Resolve context from actual config.sourceReferences and invoke input-verifying QuizGenerationService
    const { output: generatedQuiz } = await runResolvedServiceOperation({
      requestedReferences: config.sourceReferences,
      availableDocuments: [pack.sources.instructional, pack.sources.partialPastPaper],
      buildInput: (instructionalSources): GenerateQuizInput => ({
        config,
        instructionalSources,
      }),
      invoke: (input) => quizService.generateQuiz(input),
      outputSchema: QuizAssessmentSchema,
    });
    expect(spies.generateQuiz).toHaveBeenCalledTimes(1);
    expect(checkQuizGenerationConformity(generatedQuiz, config)).toStrictEqual({
      conforms: true,
      issues: [],
    });
    expect(generatedQuiz.questions.map((question) => question.marksHundredths)).toStrictEqual([
      100, 100,
    ]);

    // 3. Module 3 lossless intake via AssessmentSchema, narrowing, and question regeneration
    const unified: Assessment = AssessmentSchema.parse(generatedQuiz);
    expect(unified.kind).toBe("quiz");
    if (unified.kind !== "quiz") return;
    expect(unified).toStrictEqual(generatedQuiz);

    const { output: replacementCandidate } = await runResolvedServiceOperation({
      requestedReferences: config.sourceReferences,
      availableDocuments: [pack.sources.instructional, pack.sources.partialPastPaper],
      buildInput: (instructionalSources): RegenerateQuizQuestionInput => ({
        assessment: unified,
        targetQuestionId: SERVICE_FIXTURE_IDS.quiz.mcqQuestionId,
        config,
        instructionalSources,
        instruction: EXPECTED_QUIZ_REGEN_INSTRUCTION,
      }),
      invoke: (input) => quizService.regenerateQuizQuestion(input),
      outputSchema: QuizQuestionSchema,
    });
    expect(spies.regenerateQuizQuestion).toHaveBeenCalledTimes(1);

    const replaced = replaceQuizQuestion(
      unified,
      SERVICE_FIXTURE_IDS.quiz.mcqQuestionId,
      replacementCandidate,
      { config },
    );
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;

    const revalidated = AssessmentSchema.parse(replaced.assessment);
    expect(revalidated.kind).toBe("quiz");
    if (revalidated.kind === "quiz") {
      expect(checkQuizGenerationConformity(revalidated, config)).toStrictEqual({
        conforms: true,
        issues: [],
      });
      expect(calculateQuizAssessmentMarks(revalidated).totalMarksHundredths).toBe(200);
    }
  });

  it("connects Module 4 two-stage outline/deck generation with distinct Stage 2 theme selection and replacements independently of AssessmentSchema", async () => {
    const pack = createServiceFixtures();
    const { slideService, spies } = createInputCheckingSlideService(EXPECTED_SLIDE_STAGE2_THEME);
    const config = SlideGenerationConfigSchema.parse(pack.slides.config);
    expect(config.preferredTheme).toBe("academic-clean");

    // Stage 1: Resolve config.sourceReferences and generate SlideOutline (no theme property on outline)
    const { output: outline } = await runResolvedServiceOperation({
      requestedReferences: config.sourceReferences,
      availableDocuments: [pack.sources.instructional, pack.sources.partialPastPaper],
      buildInput: (instructionalSources): GenerateSlideOutlineInput => ({
        config,
        instructionalSources,
      }),
      invoke: (input) => slideService.generateSlideOutline(input),
      outputSchema: SlideOutlineSchema,
    });
    expect(spies.generateSlideOutline).toHaveBeenCalledTimes(1);
    expect("theme" in outline).toBe(false);
    expect("preferredTheme" in outline).toBe(false);

    // Stage 2: Select a distinct final SlideThemeId ("warm-editorial" !== config.preferredTheme)
    expect(EXPECTED_SLIDE_STAGE2_THEME).not.toBe(config.preferredTheme);
    const { output: deck } = await runResolvedServiceOperation({
      requestedReferences: config.sourceReferences,
      availableDocuments: [pack.sources.instructional, pack.sources.partialPastPaper],
      buildInput: (instructionalSources): GenerateSlideDeckInput => ({
        outline,
        theme: EXPECTED_SLIDE_STAGE2_THEME,
        instructionalSources,
      }),
      invoke: (input) => slideService.generateSlideDeck(input),
      outputSchema: SlideDeckSchema,
    });
    expect(spies.generateSlideDeck).toHaveBeenCalledTimes(1);
    expect(deck.theme).toBe("warm-editorial");
    expect(checkSlideOutlineConformity(deck, outline)).toStrictEqual({
      conforms: true,
      issues: [],
    });

    // Individual slide replacement preserves final theme
    const { output: slideCandidate } = await runResolvedServiceOperation({
      requestedReferences: config.sourceReferences,
      availableDocuments: [pack.sources.instructional, pack.sources.partialPastPaper],
      buildInput: (instructionalSources): RegenerateSlideInput => ({
        deck,
        targetSlideId: SERVICE_FIXTURE_IDS.slides.deckSec1Slide2Id,
        outline,
        instructionalSources,
        instruction: EXPECTED_SLIDE_REGEN_INSTRUCTION,
      }),
      invoke: (input) => slideService.regenerateSlide(input),
      outputSchema: SlideSchema,
    });
    expect(spies.regenerateSlide).toHaveBeenCalledTimes(1);

    const replacedSlide = replaceSlide(
      deck,
      SERVICE_FIXTURE_IDS.slides.deckSec1Slide2Id,
      slideCandidate,
      { outline },
    );
    expect(replacedSlide.ok).toBe(true);
    if (!replacedSlide.ok) return;
    const validatedReplacedSlideDeck = SlideDeckSchema.parse(replacedSlide.deck);
    expect(validatedReplacedSlideDeck.theme).toBe("warm-editorial");

    // Complete section replacement preserves final theme
    const { output: sectionCandidate } = await runResolvedServiceOperation({
      requestedReferences: config.sourceReferences,
      availableDocuments: [pack.sources.instructional, pack.sources.partialPastPaper],
      buildInput: (instructionalSources): RegenerateSlideSectionInput => ({
        deck,
        targetSectionId: SERVICE_FIXTURE_IDS.slides.deckSection2Id,
        outline,
        instructionalSources,
        instruction: EXPECTED_SLIDE_SECTION_REGEN_INSTRUCTION,
      }),
      invoke: (input) => slideService.regenerateSlideSection(input),
      outputSchema: SlideSectionSchema,
    });
    expect(spies.regenerateSlideSection).toHaveBeenCalledTimes(1);

    const replacedSection = replaceSlideSection(
      deck,
      SERVICE_FIXTURE_IDS.slides.deckSection2Id,
      sectionCandidate,
      { outline },
    );
    expect(replacedSection.ok).toBe(true);
    if (!replacedSection.ok) return;
    const validatedReplacedSectionDeck = SlideDeckSchema.parse(replacedSection.deck);
    expect(validatedReplacedSectionDeck.theme).toBe("warm-editorial");

    // Module 4 decks remain architecturally excluded from unified AssessmentSchema
    expect(AssessmentSchema.safeParse(deck).success).toBe(false);
    expect(AssessmentSchema.safeParse(validatedReplacedSlideDeck).success).toBe(false);
    expect(AssessmentSchema.safeParse(validatedReplacedSectionDeck).success).toBe(false);
  });

  it("Case A: rejects unusable source context through the shared invocation boundary before calling the generation service spy", async () => {
    const pack = createServiceFixtures();
    const generateQuizSpy = vi.fn<QuizGenerationService["generateQuiz"]>();

    const directResolution = resolveSourceContext(
      [{ documentId: pack.sources.unusableScan.id }],
      [pack.sources.unusableScan],
    );
    expect(directResolution.ok).toBe(false);
    if (!directResolution.ok) {
      expect(directResolution.issues[0]?.code).toBe("UNUSABLE_SOURCE_DOCUMENT");
    }

    await expect(
      runResolvedServiceOperation({
        requestedReferences: [{ documentId: pack.sources.unusableScan.id }],
        availableDocuments: [pack.sources.unusableScan],
        buildInput: (instructionalSources): GenerateQuizInput => ({
          config: pack.quiz.config,
          instructionalSources,
        }),
        invoke: (input) => generateQuizSpy(input),
        outputSchema: QuizAssessmentSchema,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ServiceError &&
        error.code === "SOURCE_UNUSABLE" &&
        error.message.includes("UNUSABLE_SOURCE_DOCUMENT"),
    );

    expect(generateQuizSpy).not.toHaveBeenCalled();
  });

  it("Case B: invokes the service for a valid source context and rejects structurally invalid output at runtime schema validation", async () => {
    const pack = createServiceFixtures();
    const config = QuizGenerationConfigSchema.parse(pack.quiz.config);
    const malformedPayload: unknown = {
      ...createServiceFixtures().quiz.assessment,
      questions: [],
    };

    const malformedServiceSpy = vi.fn(async (input: GenerateQuizInput): Promise<unknown> => {
      expect(input.config).toStrictEqual(config);
      assertInstructionalContext(input.instructionalSources, "segments", [
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      return malformedPayload;
    });

    await expect(
      runResolvedServiceOperation({
        requestedReferences: config.sourceReferences,
        availableDocuments: [pack.sources.instructional],
        buildInput: (instructionalSources): GenerateQuizInput => ({
          config,
          instructionalSources,
        }),
        invoke: (input) => malformedServiceSpy(input),
        outputSchema: QuizAssessmentSchema,
      }),
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof ServiceError && error.code === "INVALID_OUTPUT",
    );

    expect(malformedServiceSpy).toHaveBeenCalledTimes(1);
    expect(AssessmentSchema.safeParse(malformedPayload).success).toBe(false);
  });

  it("Case C: accepts a structurally valid quiz candidate at schema validation while rejecting nonconforming mark defaults via checkQuizGenerationConformity", async () => {
    const pack = createServiceFixtures();
    const config = QuizGenerationConfigSchema.parse(pack.quiz.config);

    const nonConformingQuizSpy = vi.fn<QuizGenerationService["generateQuiz"]>(
      async (input: GenerateQuizInput) => {
        expect(input.config).toStrictEqual(config);
        assertInstructionalContext(input.instructionalSources, "segments", [
          SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
          SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
        ]);
        const nonConforming = createServiceFixtures().quiz.assessment;
        nonConforming.questions[0]!.marksHundredths = 250; // diverges from omitted 100-unit default
        return nonConforming;
      },
    );

    const { output: candidate } = await runResolvedServiceOperation({
      requestedReferences: config.sourceReferences,
      availableDocuments: [pack.sources.instructional],
      buildInput: (instructionalSources): GenerateQuizInput => ({
        config,
        instructionalSources,
      }),
      invoke: (input) => nonConformingQuizSpy(input),
      outputSchema: QuizAssessmentSchema,
    });

    expect(nonConformingQuizSpy).toHaveBeenCalledTimes(1);
    expect(QuizAssessmentSchema.safeParse(candidate).success).toBe(true);
    expect(AssessmentSchema.safeParse(candidate).success).toBe(true);

    const conformity = checkQuizGenerationConformity(candidate, config);
    expect(conformity.conforms).toBe(false);
    expect(conformity.issues.some((issue) => issue.code === "DEFAULT_MARKS_MISMATCH")).toBe(true);
  });

  it("Case D: detects miswired well-typed service inputs and preserves wrong-kind runtime and compile-time variant boundaries", async () => {
    const pack = createServiceFixtures();
    const { blueprintExtractor, examService } = createInputCheckingExamServices();
    const { quizService } = createInputCheckingQuizService();
    const { slideService } = createInputCheckingSlideService(EXPECTED_SLIDE_STAGE2_THEME);

    const structuralRes = resolveSourceContext(
      [{ documentId: pack.sources.partialPastPaper.id }],
      [pack.sources.partialPastPaper],
    );
    const instructionalDocRes = resolveSourceContext(
      [{ documentId: pack.sources.instructional.id }],
      [pack.sources.instructional],
    );
    const instructionalSegRes = resolveSourceContext(pack.quiz.config.sourceReferences, [
      pack.sources.instructional,
    ]);
    expect(structuralRes.ok && instructionalDocRes.ok && instructionalSegRes.ok).toBe(true);
    if (!structuralRes.ok || !instructionalDocRes.ok || !instructionalSegRes.ok) return;

    // 1. Structural vs. instructional context substitution rejected by strengthened stubs
    await expect(
      blueprintExtractor.extractBlueprintCandidate({
        structuralSources: instructionalDocRes.context,
        guidance: EXPECTED_EXAM_GUIDANCE,
      }),
    ).rejects.toThrow();

    await expect(
      examService.generateExam({
        blueprint: pack.exam.blueprint,
        instructionalSources: structuralRes.context,
      }),
    ).rejects.toThrow();

    // 2. Document-scope context substituted where config requested segment-scope context
    await expect(
      quizService.generateQuiz({
        config: pack.quiz.config,
        instructionalSources: instructionalDocRes.context,
      }),
    ).rejects.toThrow();

    // 3. Incorrect well-typed regeneration target identities rejected
    await expect(
      examService.regenerateExamLeaf({
        assessment: pack.exam.assessment,
        targetQuestionId: SERVICE_FIXTURE_IDS.exam.question2Id,
        blueprint: pack.exam.blueprint,
        instructionalSources: instructionalDocRes.context,
        instruction: EXPECTED_EXAM_REGEN_INSTRUCTION,
      }),
    ).rejects.toThrow();

    await expect(
      quizService.regenerateQuizQuestion({
        assessment: pack.quiz.assessment,
        targetQuestionId: SERVICE_FIXTURE_IDS.quiz.trueFalseQuestionId,
        config: pack.quiz.config,
        instructionalSources: instructionalSegRes.context,
        instruction: EXPECTED_QUIZ_REGEN_INSTRUCTION,
      }),
    ).rejects.toThrow();

    await expect(
      slideService.regenerateSlide({
        deck: { ...pack.slides.deck, theme: EXPECTED_SLIDE_STAGE2_THEME },
        targetSlideId: SERVICE_FIXTURE_IDS.slides.deckSec1Slide1Id,
        outline: pack.slides.outline,
        instructionalSources: instructionalDocRes.context,
        instruction: EXPECTED_SLIDE_REGEN_INSTRUCTION,
      }),
    ).rejects.toThrow();

    await expect(
      slideService.regenerateSlideSection({
        deck: { ...pack.slides.deck, theme: EXPECTED_SLIDE_STAGE2_THEME },
        targetSectionId: SERVICE_FIXTURE_IDS.slides.deckSection1Id,
        outline: pack.slides.outline,
        instructionalSources: instructionalDocRes.context,
        instruction: EXPECTED_SLIDE_SECTION_REGEN_INSTRUCTION,
      }),
    ).rejects.toThrow();

    // 4. Incorrect Stage 2 final theme ("academic-clean" instead of selected "warm-editorial") rejected
    await expect(
      slideService.generateSlideDeck({
        outline: pack.slides.outline,
        theme: "academic-clean",
        instructionalSources: instructionalDocRes.context,
      }),
    ).rejects.toThrow();

    // 5. Wrong-kind payload rejected at runtime and wrong narrowed variants rejected at compile time
    const wrongKindPayload = { ...pack.exam.assessment, kind: "quiz" };
    expect(AssessmentSchema.safeParse(wrongKindPayload).success).toBe(false);

    const examVariant = AssessmentSchema.parse(pack.exam.assessment);
    const quizVariant = AssessmentSchema.parse(pack.quiz.assessment);
    if (examVariant.kind === "exam" && quizVariant.kind === "quiz") {
      // @ts-expect-error QuizAssessment cannot be passed to exam-specific mark calculation
      const _wrongExamCall = () => calculateExamAssessmentMarks(quizVariant);
      // @ts-expect-error ExamAssessment cannot be passed to quiz-specific mark calculation
      const _wrongQuizCall = () => calculateQuizAssessmentMarks(examVariant);
      expect(typeof _wrongExamCall).toBe("function");
      expect(typeof _wrongQuizCall).toBe("function");
    }
  });
});
