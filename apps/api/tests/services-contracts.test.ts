import {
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
  SourceDocumentSchema,
  calculateExamAssessmentMarks,
  calculateExamBlueprintMarks,
  calculateQuizAssessmentMarks,
  checkExamBlueprintConformity,
  checkQuizGenerationConformity,
  checkSlideOutlineConformity,
  projectSourceSegmentText,
  replaceExamLeafQuestion,
  replaceQuizQuestion,
  replaceSlide,
  replaceSlideSection,
  sourceReferenceResolves,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { describe, expect, it } from "vitest";
import { createServiceFixtures, SERVICE_FIXTURE_IDS } from "../src/services/fixtures/index.js";
import {
  ServiceError,
  resolveSourceContext,
  type DocumentExtractor,
  type ExamBlueprintExtractor,
  type ExamGenerationService,
  type QuizGenerationService,
  type ServiceCallOptions,
  type ServiceErrorCode,
  type SlideGenerationService,
} from "../src/services/index.js";

describe("ServiceError", () => {
  it("preserves Error inheritance, name, code, message, retryable default/overrides, and cause without HTTP status", () => {
    const allCodes: readonly ServiceErrorCode[] = [
      "INVALID_INPUT",
      "SOURCE_UNUSABLE",
      "UNSUPPORTED_FORMAT",
      "INVALID_OUTPUT",
      "PROVIDER_UNAVAILABLE",
      "CANCELLED",
      "INTERNAL_ERROR",
    ];

    for (const code of allCodes) {
      const error = new ServiceError(code, `Failure: ${code}`);
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(ServiceError);
      expect(error.name).toBe("ServiceError");
      expect(error.code).toBe(code);
      expect(error.message).toBe(`Failure: ${code}`);
      expect(error.retryable).toBe(false);
      expect("status" in error).toBe(false);
      expect("httpStatus" in error).toBe(false);
    }

    const cause = new Error("Underlying upstream socket reset");
    const retryableErr = new ServiceError("PROVIDER_UNAVAILABLE", "Temporary provider outage", {
      retryable: true,
      cause,
    });
    expect(retryableErr.retryable).toBe(true);
    expect(retryableErr.cause).toBe(cause);

    const nonRetryableErr = new ServiceError("INVALID_INPUT", "Invalid payload", {
      retryable: false,
    });
    expect(nonRetryableErr.retryable).toBe(false);
    expect(nonRetryableErr.cause).toBeUndefined();
  });
});

describe("Backend service interfaces compatibility (5 interfaces, 10 operations)", () => {
  it("supports typed implementations across all ten operations including Uint8Array input, separate theme, and AbortSignal", async () => {
    const pack = createServiceFixtures();
    const receivedSignals: Array<AbortSignal | undefined> = [];
    const controller = new AbortController();
    const callOptions: ServiceCallOptions = { signal: controller.signal };

    const instructionalCtxResult = resolveSourceContext(
      [{ documentId: pack.sources.instructional.id }],
      [pack.sources.instructional],
    );
    const structuralCtxResult = resolveSourceContext(
      [{ documentId: pack.sources.partialPastPaper.id }],
      [pack.sources.partialPastPaper],
    );
    expect(instructionalCtxResult.ok).toBe(true);
    expect(structuralCtxResult.ok).toBe(true);
    if (!instructionalCtxResult.ok || !structuralCtxResult.ok) return;

    const instructionalSources = instructionalCtxResult.context;
    const structuralSources = structuralCtxResult.context;

    const documentExtractor: DocumentExtractor = {
      async extract(input, options) {
        receivedSignals.push(options?.signal);
        expect(input.content).toBeInstanceOf(Uint8Array);
        return pack.sources.instructional;
      },
    };

    const blueprintExtractor: ExamBlueprintExtractor = {
      async extractBlueprintCandidate(_input, options) {
        receivedSignals.push(options?.signal);
        return pack.exam.candidate;
      },
    };

    const examService: ExamGenerationService = {
      async generateExam(_input, options) {
        receivedSignals.push(options?.signal);
        return pack.exam.assessment;
      },
      async regenerateExamLeaf(_input, options) {
        receivedSignals.push(options?.signal);
        return pack.exam.replacementLeaf;
      },
    };

    const quizService: QuizGenerationService = {
      async generateQuiz(_input, options) {
        receivedSignals.push(options?.signal);
        return pack.quiz.assessment;
      },
      async regenerateQuizQuestion(_input, options) {
        receivedSignals.push(options?.signal);
        return pack.quiz.replacementQuestion;
      },
    };

    const slideService: SlideGenerationService = {
      async generateSlideOutline(_input, options) {
        receivedSignals.push(options?.signal);
        return pack.slides.outline;
      },
      async generateSlideDeck(input, options) {
        receivedSignals.push(options?.signal);
        expect(input.theme).toBe("academic-clean");
        return pack.slides.deck;
      },
      async regenerateSlide(_input, options) {
        receivedSignals.push(options?.signal);
        return pack.slides.replacementSlide;
      },
      async regenerateSlideSection(_input, options) {
        receivedSignals.push(options?.signal);
        return pack.slides.replacementSection;
      },
    };

    // Exercise all 10 async operations with both plain Uint8Array (omitted options) and Node Buffer + AbortSignal
    const extractedFromUint8 = await documentExtractor.extract({
      fileName: "Synthetic-Uint8.pdf",
      format: "pdf",
      content: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    });
    expect(extractedFromUint8.id).toBe(pack.sources.instructional.id);
    expect(receivedSignals.pop()).toBeUndefined();

    const extracted = await documentExtractor.extract(
      {
        fileName: "Synthetic-Input.pdf",
        format: "pdf",
        content: Buffer.from("%PDF-synthetic"),
      },
      callOptions,
    );
    const candidate = await blueprintExtractor.extractBlueprintCandidate(
      { structuralSources, guidance: "Focus on Section A structure." },
      callOptions,
    );
    const exam = await examService.generateExam(
      { blueprint: pack.exam.blueprint, instructionalSources },
      callOptions,
    );
    const examLeaf = await examService.regenerateExamLeaf(
      {
        assessment: pack.exam.assessment,
        targetQuestionId: SERVICE_FIXTURE_IDS.exam.question1Id,
        blueprint: pack.exam.blueprint,
        instructionalSources,
        instruction: "Use a concrete arrival trace.",
      },
      callOptions,
    );
    const quiz = await quizService.generateQuiz(
      { config: pack.quiz.config, instructionalSources },
      callOptions,
    );
    const quizQuestion = await quizService.regenerateQuizQuestion(
      {
        assessment: pack.quiz.assessment,
        targetQuestionId: SERVICE_FIXTURE_IDS.quiz.mcqQuestionId,
        config: pack.quiz.config,
        instructionalSources,
      },
      callOptions,
    );
    const outline = await slideService.generateSlideOutline(
      { config: pack.slides.config, instructionalSources },
      callOptions,
    );
    const deck = await slideService.generateSlideDeck(
      { outline: pack.slides.outline, theme: "academic-clean", instructionalSources },
      callOptions,
    );
    const slide = await slideService.regenerateSlide(
      {
        deck: pack.slides.deck,
        targetSlideId: SERVICE_FIXTURE_IDS.slides.deckSec1Slide2Id,
        outline: pack.slides.outline,
        instructionalSources,
      },
      callOptions,
    );
    const section = await slideService.regenerateSlideSection(
      {
        deck: pack.slides.deck,
        targetSectionId: SERVICE_FIXTURE_IDS.slides.deckSection2Id,
        outline: pack.slides.outline,
        instructionalSources,
      },
      callOptions,
    );

    expect(extracted.id).toBe(pack.sources.instructional.id);
    expect(candidate.id).toBe(pack.exam.candidate.id);
    expect(exam.id).toBe(pack.exam.assessment.id);
    expect(examLeaf.id).toBe(pack.exam.replacementLeaf.id);
    expect(quiz.id).toBe(pack.quiz.assessment.id);
    expect(quizQuestion.id).toBe(pack.quiz.replacementQuestion.id);
    expect(outline.id).toBe(pack.slides.outline.id);
    expect(deck.id).toBe(pack.slides.deck.id);
    expect(slide.id).toBe(pack.slides.replacementSlide.id);
    expect(section.id).toBe(pack.slides.replacementSection.id);

    expect(receivedSignals).toHaveLength(10);
    expect(receivedSignals.every((signal) => signal === controller.signal)).toBe(true);
  });

  it("keeps DocumentExtractor and all downstream generation service interfaces compatible with enriched hybrid-ingestion SourceDocuments (PF-04.2)", async () => {
    const pack = createServiceFixtures();
    const assetId = "f9000001-000a-4a21-8a21-0000000000a1";
    const tableEvidence: SourceSegmentEvidence = {
      segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      kind: "table",
      origin: "ai",
      aiProvenance: { provider: "gemini", model: "gemini-2.5-flash", promptVersion: "v2" },
      provenance: {
        kind: "pdf",
        pageNumber: 2,
        granularity: "region",
        bounds: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.5 },
      },
      visualAssetIds: [assetId],
      table: {
        rowCount: 2,
        columnCount: 2,
        cells: [
          {
            row: 1,
            column: 1,
            rowSpan: 1,
            columnSpan: 1,
            role: "header",
            content: { state: "text", text: "Operation" },
          },
          {
            row: 1,
            column: 2,
            rowSpan: 1,
            columnSpan: 1,
            role: "header",
            content: { state: "text", text: "Complexity" },
          },
          {
            row: 2,
            column: 1,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "text", text: "BST Search" },
          },
          {
            row: 2,
            column: 2,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "text", text: "O(log n)" },
          },
        ],
      },
    };

    const enrichedInstructional: SourceDocument = SourceDocumentSchema.parse({
      ...pack.sources.instructional,
      segments: [
        pack.sources.instructional.segments[0]!,
        {
          ...pack.sources.instructional.segments[1]!,
          text: projectSourceSegmentText(tableEvidence),
        },
      ],
      ingestion: {
        version: 1,
        segmentEvidence: [
          {
            segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
            kind: "text",
            origin: "native",
            provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
          },
          tableEvidence,
        ],
        visualAssets: [
          {
            id: assetId,
            kind: "rendered-region",
            mimeType: "image/png",
            sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            byteLength: 12_000,
            widthPx: 800,
            heightPx: 300,
            provenance: {
              kind: "pdf",
              pageNumber: 2,
              granularity: "region",
              bounds: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.5 },
            },
          },
        ],
        auxiliaryContent: [],
        unresolvedVisuals: [],
      },
    });

    const extractor: DocumentExtractor = {
      async extract() {
        return enrichedInstructional;
      },
    };

    const extracted = await extractor.extract({
      fileName: enrichedInstructional.fileName,
      format: "pdf",
      content: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    });
    const resolved = resolveSourceContext([{ documentId: extracted.id }], [extracted]);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    expect(resolved.context.sources[0]?.structuredContext?.segmentEvidence).toHaveLength(2);
    expect(resolved.context.sources[0]?.structuredContext?.visualAssets).toHaveLength(1);

    // Unchanged downstream generation service signatures accept enriched SourceContext directly
    const examSvc: ExamGenerationService = {
      async generateExam() {
        return pack.exam.assessment;
      },
      async regenerateExamLeaf() {
        return pack.exam.replacementLeaf;
      },
    };
    const quizSvc: QuizGenerationService = {
      async generateQuiz() {
        return pack.quiz.assessment;
      },
      async regenerateQuizQuestion() {
        return pack.quiz.replacementQuestion;
      },
    };
    const slideSvc: SlideGenerationService = {
      async generateSlideOutline() {
        return pack.slides.outline;
      },
      async generateSlideDeck() {
        return pack.slides.deck;
      },
      async regenerateSlide() {
        return pack.slides.replacementSlide;
      },
      async regenerateSlideSection() {
        return pack.slides.replacementSection;
      },
    };

    expect(
      (
        await examSvc.generateExam({
          blueprint: pack.exam.blueprint,
          instructionalSources: resolved.context,
        })
      ).id,
    ).toBe(pack.exam.assessment.id);
    expect(
      (
        await quizSvc.generateQuiz({
          config: pack.quiz.config,
          instructionalSources: resolved.context,
        })
      ).id,
    ).toBe(pack.quiz.assessment.id);
    expect(
      (
        await slideSvc.generateSlideOutline({
          config: pack.slides.config,
          instructionalSources: resolved.context,
        })
      ).id,
    ).toBe(pack.slides.outline.id);
  });
});

describe("createServiceFixtures deterministic backend fixture factory", () => {
  it("validates all 15 primary domain objects against accepted @paperforge/shared schemas", () => {
    const pack = createServiceFixtures();

    expect(SourceDocumentSchema.safeParse(pack.sources.instructional).success).toBe(true);
    expect(SourceDocumentSchema.safeParse(pack.sources.partialPastPaper).success).toBe(true);
    expect(SourceDocumentSchema.safeParse(pack.sources.unusableScan).success).toBe(true);

    expect(pack.sources.instructional.status).toBe("ready");
    expect(pack.sources.partialPastPaper.status).toBe("partial");
    expect(pack.sources.unusableScan.status).toBe("unusable");

    expect(ExamBlueprintCandidateSchema.safeParse(pack.exam.candidate).success).toBe(true);
    expect(ExamBlueprintSchema.safeParse(pack.exam.blueprint).success).toBe(true);
    expect(ExamAssessmentSchema.safeParse(pack.exam.assessment).success).toBe(true);
    expect(ExamLeafQuestionSchema.safeParse(pack.exam.replacementLeaf).success).toBe(true);

    expect(QuizGenerationConfigSchema.safeParse(pack.quiz.config).success).toBe(true);
    expect(QuizAssessmentSchema.safeParse(pack.quiz.assessment).success).toBe(true);
    expect(QuizQuestionSchema.safeParse(pack.quiz.replacementQuestion).success).toBe(true);

    expect(SlideGenerationConfigSchema.safeParse(pack.slides.config).success).toBe(true);
    expect(SlideOutlineSchema.safeParse(pack.slides.outline).success).toBe(true);
    expect(SlideDeckSchema.safeParse(pack.slides.deck).success).toBe(true);
    expect(SlideSchema.safeParse(pack.slides.replacementSlide).success).toBe(true);
    expect(SlideSectionSchema.safeParse(pack.slides.replacementSection).success).toBe(true);
  });

  it("maintains coherent source resolution, exact marks, conformity, and all four deterministic replacements", () => {
    const pack = createServiceFixtures();

    // Structural references resolve to partialPastPaper; instructional references resolve to instructional
    for (const ref of pack.exam.candidate.structuralSourceReferences) {
      expect(sourceReferenceResolves(ref, pack.sources.partialPastPaper)).toBe(true);
      expect(sourceReferenceResolves(ref, pack.sources.instructional)).toBe(false);
    }
    for (const ref of pack.exam.blueprint.structuralSourceReferences) {
      expect(sourceReferenceResolves(ref, pack.sources.partialPastPaper)).toBe(true);
    }
    for (const ref of [
      ...pack.exam.assessment.sourceReferences,
      ...pack.quiz.config.sourceReferences,
      ...pack.slides.config.sourceReferences,
    ]) {
      expect(sourceReferenceResolves(ref, pack.sources.instructional)).toBe(true);
    }

    // Exact mark calculations and omitted quiz default (100 hundredths per question)
    expect(calculateExamBlueprintMarks(pack.exam.blueprint)).toMatchObject({
      offeredMarksHundredths: 2000,
      requiredMarksHundredths: 2000,
    });
    expect(calculateExamAssessmentMarks(pack.exam.assessment)).toMatchObject({
      offeredMarksHundredths: 2000,
      requiredMarksHundredths: 2000,
    });
    expect(pack.quiz.config.defaultMarksHundredths).toBeUndefined();
    expect(calculateQuizAssessmentMarks(pack.quiz.assessment)).toMatchObject({
      totalMarksHundredths: 200,
    });

    // Conformity checks
    expect(checkExamBlueprintConformity(pack.exam.assessment, pack.exam.blueprint)).toEqual({
      conforms: true,
      issues: [],
    });
    expect(checkQuizGenerationConformity(pack.quiz.assessment, pack.quiz.config)).toEqual({
      conforms: true,
      issues: [],
    });
    expect(checkSlideOutlineConformity(pack.slides.deck, pack.slides.outline)).toEqual({
      conforms: true,
      issues: [],
    });
    expect(pack.slides.deck.aspectRatio).toBe("16:9");
    expect(pack.slides.deck.theme).toBe("academic-clean");

    // All four deterministic replacement utilities succeed and preserve domain invariants
    const examReplace = replaceExamLeafQuestion(
      pack.exam.assessment,
      SERVICE_FIXTURE_IDS.exam.question1Id,
      pack.exam.replacementLeaf,
      { blueprint: pack.exam.blueprint },
    );
    expect(examReplace.ok).toBe(true);
    if (examReplace.ok) {
      expect(checkExamBlueprintConformity(examReplace.assessment, pack.exam.blueprint)).toEqual({
        conforms: true,
        issues: [],
      });
      expect(examReplace.assessment.sections[0]?.items[1]).toEqual(
        pack.exam.assessment.sections[0]?.items[1],
      );
    }

    const quizReplace = replaceQuizQuestion(
      pack.quiz.assessment,
      SERVICE_FIXTURE_IDS.quiz.mcqQuestionId,
      pack.quiz.replacementQuestion,
      { config: pack.quiz.config },
    );
    expect(quizReplace.ok).toBe(true);
    if (quizReplace.ok) {
      expect(checkQuizGenerationConformity(quizReplace.assessment, pack.quiz.config)).toEqual({
        conforms: true,
        issues: [],
      });
      expect(calculateQuizAssessmentMarks(quizReplace.assessment).totalMarksHundredths).toBe(200);
      expect(quizReplace.assessment.questions[1]).toEqual(pack.quiz.assessment.questions[1]);
    }

    const slideReplace = replaceSlide(
      pack.slides.deck,
      SERVICE_FIXTURE_IDS.slides.deckSec1Slide2Id,
      pack.slides.replacementSlide,
      { outline: pack.slides.outline },
    );
    expect(slideReplace.ok).toBe(true);
    if (slideReplace.ok) {
      expect(checkSlideOutlineConformity(slideReplace.deck, pack.slides.outline)).toEqual({
        conforms: true,
        issues: [],
      });
      expect(slideReplace.deck.sections[1]).toEqual(pack.slides.deck.sections[1]);
    }

    const sectionReplace = replaceSlideSection(
      pack.slides.deck,
      SERVICE_FIXTURE_IDS.slides.deckSection2Id,
      pack.slides.replacementSection,
      { outline: pack.slides.outline },
    );
    expect(sectionReplace.ok).toBe(true);
    if (sectionReplace.ok) {
      expect(sectionReplace.deck.sections[1]?.slides).toHaveLength(2);
      expect(checkSlideOutlineConformity(sectionReplace.deck, pack.slides.outline)).toEqual({
        conforms: true,
        issues: [],
      });
      expect(sectionReplace.deck.sections[0]).toEqual(pack.slides.deck.sections[0]);
    }
  });

  it("returns fresh, structurally identical, mutation-isolated object graphs on every invocation", () => {
    const first = createServiceFixtures();
    const second = createServiceFixtures();
    const originalExamQ1Prompt = second.exam.assessment.sections[0]!.items[0]!.prompt;

    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(first.sources.instructional).not.toBe(second.sources.instructional);
    expect(first.exam.assessment).not.toBe(second.exam.assessment);
    expect(first.quiz.assessment).not.toBe(second.quiz.assessment);
    expect(first.slides.deck).not.toBe(second.slides.deck);
    expect(first.exam.replacementLeaf.sourceReferences).not.toBe(
      first.exam.assessment.sections[0]?.items[0]?.sourceReferences,
    );

    // Mutate nested fields across first pack and replacement candidates
    first.sources.instructional.segments[0]!.text = "MUTATED_SOURCE";
    first.exam.replacementLeaf.prompt.blocks[0] = {
      type: "paragraph",
      inlines: [{ type: "text", text: "MUTATED_REPLACEMENT_LEAF" }],
    };
    first.quiz.assessment.questions[0]!.marksHundredths = 9999;
    first.slides.replacementSection.slides[0]!.title = "MUTATED_SECTION_SLIDE";

    // Second pack and base artifacts remain completely unaffected
    expect(second.sources.instructional.segments[0]!.text).not.toBe("MUTATED_SOURCE");
    expect(first.exam.assessment.sections[0]!.items[0]!.prompt).toEqual(originalExamQ1Prompt);
    expect(second.quiz.assessment.questions[0]!.marksHundredths).toBe(100);
    expect(first.slides.deck.sections[1]!.slides[0]!.title).not.toBe("MUTATED_SECTION_SLIDE");
    expect(second.slides.replacementSection.slides[0]!.title).not.toBe("MUTATED_SECTION_SLIDE");
  });

  it("recursively freezes SERVICE_FIXTURE_IDS so external mutation attempts cannot alter factory determinism (OBS-P02-019)", () => {
    expect(Object.isFrozen(SERVICE_FIXTURE_IDS)).toBe(true);
    expect(Object.isFrozen(SERVICE_FIXTURE_IDS.sources)).toBe(true);
    expect(Object.isFrozen(SERVICE_FIXTURE_IDS.exam)).toBe(true);
    expect(Object.isFrozen(SERVICE_FIXTURE_IDS.quiz)).toBe(true);
    expect(Object.isFrozen(SERVICE_FIXTURE_IDS.slides)).toBe(true);

    const baseline = createServiceFixtures();
    const mutableRegistry = SERVICE_FIXTURE_IDS as unknown as {
      sources: Record<string, string>;
      quiz: Record<string, string>;
    };

    // 1. Attempt mutating an exported nested identity to a different valid UUID
    expect(() => {
      mutableRegistry.sources.instructionalSeg1Id = "f0999999-000a-4a11-9a11-000000000099";
    }).toThrow(TypeError);
    expect(
      Reflect.set(
        mutableRegistry.sources,
        "instructionalSeg1Id",
        "f0999999-000a-4a11-9a11-000000000099",
      ),
    ).toBe(false);

    // 2. Attempt mutating an identity to collide with another existing fixture identity
    expect(() => {
      mutableRegistry.sources.instructionalSeg1Id = SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id;
    }).toThrow(TypeError);
    expect(
      Reflect.set(
        mutableRegistry.sources,
        "instructionalSeg1Id",
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ),
    ).toBe(false);

    // 3. Attempt replacing a nested registry group
    expect(() => {
      mutableRegistry.sources = { instructionalSeg1Id: "f0999999-000a-4a11-9a11-000000000099" };
    }).toThrow(TypeError);
    expect(Reflect.set(mutableRegistry, "quiz", {})).toBe(false);

    // 4. Attempt deleting an existing registry identity
    expect(() => {
      delete mutableRegistry.sources.instructionalSeg1Id;
    }).toThrow(TypeError);
    expect(Reflect.deleteProperty(mutableRegistry.sources, "instructionalSeg1Id")).toBe(false);

    // 5. Subsequent fixture packs remain strictly structurally equal to baseline
    const afterAttempts = createServiceFixtures();
    expect(afterAttempts).toStrictEqual(baseline);

    // 6. All fifteen primary fixture objects remain schema-valid
    expect(SourceDocumentSchema.safeParse(afterAttempts.sources.instructional).success).toBe(true);
    expect(SourceDocumentSchema.safeParse(afterAttempts.sources.partialPastPaper).success).toBe(
      true,
    );
    expect(SourceDocumentSchema.safeParse(afterAttempts.sources.unusableScan).success).toBe(true);
    expect(ExamBlueprintCandidateSchema.safeParse(afterAttempts.exam.candidate).success).toBe(true);
    expect(ExamBlueprintSchema.safeParse(afterAttempts.exam.blueprint).success).toBe(true);
    expect(ExamAssessmentSchema.safeParse(afterAttempts.exam.assessment).success).toBe(true);
    expect(ExamLeafQuestionSchema.safeParse(afterAttempts.exam.replacementLeaf).success).toBe(true);
    expect(QuizGenerationConfigSchema.safeParse(afterAttempts.quiz.config).success).toBe(true);
    expect(QuizAssessmentSchema.safeParse(afterAttempts.quiz.assessment).success).toBe(true);
    expect(QuizQuestionSchema.safeParse(afterAttempts.quiz.replacementQuestion).success).toBe(true);
    expect(SlideGenerationConfigSchema.safeParse(afterAttempts.slides.config).success).toBe(true);
    expect(SlideOutlineSchema.safeParse(afterAttempts.slides.outline).success).toBe(true);
    expect(SlideDeckSchema.safeParse(afterAttempts.slides.deck).success).toBe(true);
    expect(SlideSchema.safeParse(afterAttempts.slides.replacementSlide).success).toBe(true);
    expect(SlideSectionSchema.safeParse(afterAttempts.slides.replacementSection).success).toBe(
      true,
    );

    // 7. Existing cross-pack source references continue to resolve
    for (const ref of baseline.quiz.config.sourceReferences) {
      expect(sourceReferenceResolves(ref, afterAttempts.sources.instructional)).toBe(true);
    }
    for (const ref of baseline.exam.blueprint.structuralSourceReferences) {
      expect(sourceReferenceResolves(ref, afterAttempts.sources.partialPastPaper)).toBe(true);
    }

    // 8. Examination, quiz, and slide conformity checks remain passing
    expect(
      checkExamBlueprintConformity(afterAttempts.exam.assessment, afterAttempts.exam.blueprint),
    ).toEqual({ conforms: true, issues: [] });
    expect(
      checkQuizGenerationConformity(afterAttempts.quiz.assessment, afterAttempts.quiz.config),
    ).toEqual({ conforms: true, issues: [] });
    expect(
      checkSlideOutlineConformity(afterAttempts.slides.deck, afterAttempts.slides.outline),
    ).toEqual({ conforms: true, issues: [] });

    // 9. All four deterministic replacements remain usable
    expect(
      replaceExamLeafQuestion(
        afterAttempts.exam.assessment,
        SERVICE_FIXTURE_IDS.exam.question1Id,
        afterAttempts.exam.replacementLeaf,
        { blueprint: afterAttempts.exam.blueprint },
      ).ok,
    ).toBe(true);
    expect(
      replaceQuizQuestion(
        afterAttempts.quiz.assessment,
        SERVICE_FIXTURE_IDS.quiz.mcqQuestionId,
        afterAttempts.quiz.replacementQuestion,
        { config: afterAttempts.quiz.config },
      ).ok,
    ).toBe(true);
    expect(
      replaceSlide(
        afterAttempts.slides.deck,
        SERVICE_FIXTURE_IDS.slides.deckSec1Slide2Id,
        afterAttempts.slides.replacementSlide,
        { outline: afterAttempts.slides.outline },
      ).ok,
    ).toBe(true);
    expect(
      replaceSlideSection(
        afterAttempts.slides.deck,
        SERVICE_FIXTURE_IDS.slides.deckSection2Id,
        afterAttempts.slides.replacementSection,
        { outline: afterAttempts.slides.outline },
      ).ok,
    ).toBe(true);

    // 10. Returned fixture packs themselves are NOT frozen and remain independently mutable
    expect(Object.isFrozen(afterAttempts)).toBe(false);
    expect(Object.isFrozen(afterAttempts.sources.instructional)).toBe(false);
    afterAttempts.sources.instructional.fileName = "Mutable-Consumer-Copy.pdf";
    const thirdPack = createServiceFixtures();
    expect(thirdPack.sources.instructional.fileName).toBe(baseline.sources.instructional.fileName);
  });
});
