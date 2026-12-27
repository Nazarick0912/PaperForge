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
import { ServiceError, resolveSourceContext } from "../src/services/index.js";

describe("ServiceError", () => {
  it("preserves Error inheritance, name, code, message, retryable default/overrides, and cause without HTTP status", () => {
    const code = "INVALID_INPUT";
    const error = new ServiceError(code, `Failure: ${code}`);
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(ServiceError);
    expect(error.name).toBe("ServiceError");
    expect(error.code).toBe(code);
    expect(error.message).toBe(`Failure: ${code}`);
    expect(error.retryable).toBe(false);
    expect("status" in error).toBe(false);
    expect("httpStatus" in error).toBe(false);

    const cause = new Error("Underlying upstream socket reset");
    const retryableErr = new ServiceError("PROVIDER_UNAVAILABLE", "Temporary provider outage", {
      retryable: true,
      cause,
    });
    expect(retryableErr.retryable).toBe(true);
    expect(retryableErr.cause).toBe(cause);
    expect(error.cause).toBeUndefined();
  });
});

describe("resolveSourceContext", () => {
  it("resolves segment evidence and linked visual assets from hybrid sources (PF-04.2)", () => {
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

    const resolved = resolveSourceContext(
      [{ documentId: enrichedInstructional.id }],
      [enrichedInstructional],
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    expect(resolved.context.sources[0]?.structuredContext?.segmentEvidence).toHaveLength(2);
    expect(resolved.context.sources[0]?.structuredContext?.visualAssets).toHaveLength(1);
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

    // All four deterministic replacement utilities succeed and preserve domain invariants
    const examReplace = replaceExamLeafQuestion(
      pack.exam.assessment,
      SERVICE_FIXTURE_IDS.exam.question1Id,
      pack.exam.replacementLeaf,
      { blueprint: pack.exam.blueprint },
    );
    expect(examReplace.ok).toBe(true);
    if (examReplace.ok) {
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
    const baseline = createServiceFixtures();
    expect(
      Reflect.set(
        SERVICE_FIXTURE_IDS.sources,
        "instructionalSeg1Id",
        "f0999999-000a-4a11-9a11-000000000099",
      ),
    ).toBe(false);
    expect(Reflect.set(SERVICE_FIXTURE_IDS, "quiz", {})).toBe(false);
    const afterAttempts = createServiceFixtures();
    expect(afterAttempts).toStrictEqual(baseline);
  });
});
