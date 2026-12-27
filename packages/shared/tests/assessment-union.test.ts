import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as SharedExports from "../src/index.js";
import {
  AssessmentSchema,
  ExamAssessmentSchema,
  QuizAssessmentSchema,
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
  type ExamAssessment,
  type QuizAssessment,
  type SlideDeck,
} from "../src/index.js";
import {
  EXAM_FIXTURE_IDS,
  scenarioBAssessmentFixture,
  scenarioDAssessmentFixture,
  scenarioFAssessmentFixture,
  scenarioFBlueprintFixture,
  scenarioHAssessmentFixture,
  scenarioIAssessmentFixture,
  scenarioKPostHandoffEditedFixture,
  scenarioLDepth1ReplacementLeafFixture,
} from "./fixtures/exams/index.js";
import {
  QUIZ_FIXTURE_IDS,
  conformingUniformMixedQuizFixture,
  scenarioHRichMathQuizFixture,
  scenarioISourcedQuizFixture,
  scenarioJFractionalQuizFixture,
  scenarioKPostGenerationEditedQuizFixture,
  scenarioLMcqReplacementFixture,
  uniformMixedQuizConfigFixture,
} from "./fixtures/quizzes/index.js";
import {
  SLIDE_FIXTURE_IDS,
  scenarioBOutlineFixture,
  scenarioCConformingDeckFixture,
  scenarioIReplacements,
  scenarioJSectionReplacementFixture,
} from "./fixtures/slides/index.js";
import { readablePdfFixture } from "./fixtures/source-documents/index.js";

function summarizeAssessmentMarks(assessment: Assessment): {
  kind: Assessment["kind"];
  requiredOrTotalMarksHundredths: number;
} {
  switch (assessment.kind) {
    case "exam": {
      const narrowedExam: ExamAssessment = assessment;
      return {
        kind: "exam",
        requiredOrTotalMarksHundredths:
          calculateExamAssessmentMarks(narrowedExam).requiredMarksHundredths,
      };
    }
    case "quiz": {
      const narrowedQuiz: QuizAssessment = assessment;
      return {
        kind: "quiz",
        requiredOrTotalMarksHundredths:
          calculateQuizAssessmentMarks(narrowedQuiz).totalMarksHundredths,
      };
    }
    default: {
      const exhaustiveCheck: never = assessment;
      return exhaustiveCheck;
    }
  }
}

describe("AssessmentSchema canonical union (PF-02.8)", () => {
  describe("A. Lossless canonical variant acceptance", () => {
    it("parses representative hierarchical, optional-policy, rich-math, and sourced exam assessments losslessly", () => {
      const examFixtures = [
        scenarioBAssessmentFixture,
        scenarioDAssessmentFixture,
        scenarioFAssessmentFixture,
        scenarioHAssessmentFixture,
        scenarioIAssessmentFixture,
      ];

      for (const fixture of examFixtures) {
        const direct = ExamAssessmentSchema.parse(fixture);
        const viaUnion = AssessmentSchema.parse(fixture);

        expect(viaUnion.kind).toBe("exam");
        expect(viaUnion).toStrictEqual(fixture);
        expect(viaUnion).toStrictEqual(direct);
      }
    });

    it("parses representative mixed-type, math-rich, fractional, and sourced quiz assessments losslessly", () => {
      const quizFixtures = [
        conformingUniformMixedQuizFixture,
        scenarioHRichMathQuizFixture,
        scenarioJFractionalQuizFixture,
        scenarioISourcedQuizFixture,
      ];

      for (const fixture of quizFixtures) {
        const direct = QuizAssessmentSchema.parse(fixture);
        const viaUnion = AssessmentSchema.parse(fixture);

        expect(viaUnion.kind).toBe("quiz");
        expect(viaUnion).toStrictEqual(fixture);
        expect(viaUnion).toStrictEqual(direct);
      }
    });
  });

  describe("B. Optional-property preservation", () => {
    it("preserves omitted, explicit undefined, and assigned optional properties on examination assessments", () => {
      const examWithExplicitUndef = structuredClone(scenarioBAssessmentFixture);
      delete examWithExplicitUndef.blueprintId;
      for (const section of examWithExplicitUndef.sections) {
        delete section.blueprintSectionId;
        for (const item of section.items) {
          delete item.blueprintSlotId;
        }
      }
      examWithExplicitUndef.blueprintId = undefined;
      if (examWithExplicitUndef.sections[0]!.items[0]!.kind === "question") {
        examWithExplicitUndef.sections[0]!.items[0]!.cognitiveLevel = undefined;
      }

      const examWithOmitted = structuredClone(examWithExplicitUndef);
      delete examWithOmitted.blueprintId;
      if (examWithOmitted.sections[0]!.items[0]!.kind === "question") {
        delete examWithOmitted.sections[0]!.items[0]!.cognitiveLevel;
      }

      const parsedExamExplicit = AssessmentSchema.parse(examWithExplicitUndef);
      const parsedExamOmitted = AssessmentSchema.parse(examWithOmitted);
      const parsedExamAssigned = AssessmentSchema.parse(scenarioFAssessmentFixture);

      expect(parsedExamExplicit).toStrictEqual(ExamAssessmentSchema.parse(examWithExplicitUndef));
      expect(parsedExamOmitted).toStrictEqual(ExamAssessmentSchema.parse(examWithOmitted));
      expect(Object.hasOwn(parsedExamExplicit, "blueprintId")).toBe(true);
      expect(Object.hasOwn(parsedExamOmitted, "blueprintId")).toBe(false);
      if (parsedExamAssigned.kind === "exam") {
        expect(parsedExamAssigned.blueprintId).toBe(scenarioFAssessmentFixture.blueprintId);
      }
      if (
        parsedExamExplicit.kind === "exam" &&
        parsedExamExplicit.sections[0]!.items[0]!.kind === "question"
      ) {
        expect(Object.hasOwn(parsedExamExplicit.sections[0]!.items[0]!, "cognitiveLevel")).toBe(
          true,
        );
      }
      if (
        parsedExamOmitted.kind === "exam" &&
        parsedExamOmitted.sections[0]!.items[0]!.kind === "question"
      ) {
        expect(Object.hasOwn(parsedExamOmitted.sections[0]!.items[0]!, "cognitiveLevel")).toBe(
          false,
        );
      }
    });

    it("preserves omitted, explicit undefined, and assigned optional properties on quiz assessments", () => {
      const quizWithExplicitUndef = structuredClone(conformingUniformMixedQuizFixture);
      quizWithExplicitUndef.questions[0]!.cognitiveLevel = undefined;
      const quizWithOmitted = structuredClone(conformingUniformMixedQuizFixture);
      delete quizWithOmitted.questions[0]!.cognitiveLevel;

      const parsedQuizExplicit = AssessmentSchema.parse(quizWithExplicitUndef);
      const parsedQuizOmitted = AssessmentSchema.parse(quizWithOmitted);

      expect(parsedQuizExplicit).toStrictEqual(QuizAssessmentSchema.parse(quizWithExplicitUndef));
      expect(parsedQuizOmitted).toStrictEqual(QuizAssessmentSchema.parse(quizWithOmitted));
      if (parsedQuizExplicit.kind === "quiz" && parsedQuizOmitted.kind === "quiz") {
        expect(Object.hasOwn(parsedQuizExplicit.questions[0]!, "cognitiveLevel")).toBe(true);
        expect(Object.hasOwn(parsedQuizOmitted.questions[0]!, "cognitiveLevel")).toBe(false);
        expect(parsedQuizExplicit.questions[1]!.cognitiveLevel).toBe(
          conformingUniformMixedQuizFixture.questions[1]!.cognitiveLevel,
        );
      }
    });
  });

  describe("C. Refinement preservation and negative validation", () => {
    it("rejects missing, unsupported, or mismatched kind discriminators", () => {
      const missingKind = structuredClone(scenarioBAssessmentFixture) as Record<string, unknown>;
      delete missingKind.kind;

      expect(AssessmentSchema.safeParse(missingKind).success).toBe(false);
      expect(
        AssessmentSchema.safeParse({ ...scenarioBAssessmentFixture, kind: "slides" }).success,
      ).toBe(false);
      expect(
        AssessmentSchema.safeParse({ ...scenarioBAssessmentFixture, kind: "quiz" }).success,
      ).toBe(false);
      expect(
        AssessmentSchema.safeParse({ ...conformingUniformMixedQuizFixture, kind: "exam" }).success,
      ).toBe(false);
    });

    it("rejects SlideDeck, SourceDocument, mixed exam/quiz fields, and unexpected root keys", () => {
      expect(AssessmentSchema.safeParse(scenarioCConformingDeckFixture).success).toBe(false);
      expect(AssessmentSchema.safeParse(readablePdfFixture).success).toBe(false);
      expect(
        AssessmentSchema.safeParse({
          ...scenarioBAssessmentFixture,
          questions: conformingUniformMixedQuizFixture.questions,
        }).success,
      ).toBe(false);
      expect(
        AssessmentSchema.safeParse({
          ...conformingUniformMixedQuizFixture,
          sections: scenarioBAssessmentFixture.sections,
        }).success,
      ).toBe(false);
      expect(
        AssessmentSchema.safeParse({ ...scenarioBAssessmentFixture, unexpectedKey: true }).success,
      ).toBe(false);
      expect(
        AssessmentSchema.safeParse({ ...conformingUniformMixedQuizFixture, unexpectedKey: true })
          .success,
      ).toBe(false);
    });

    it("enforces examination hierarchy and refinement invariants through the union", () => {
      // 1. Invalid examination hierarchy (empty nested question group)
      const invalidHierarchyExam = structuredClone(scenarioDAssessmentFixture);
      const groupItem = invalidHierarchyExam.sections[0]!.items.find(
        (item) => item.kind === "group",
      );
      expect(groupItem?.kind).toBe("group");
      if (groupItem && groupItem.kind === "group") {
        groupItem.children = [];
      }
      expect(AssessmentSchema.safeParse(invalidHierarchyExam).success).toBe(false);

      // 2. Orphaned blueprintSectionId without root blueprintId
      const orphanedBlueprint = structuredClone(scenarioFAssessmentFixture);
      delete orphanedBlueprint.blueprintId;
      expect(AssessmentSchema.safeParse(orphanedBlueprint).success).toBe(false);

      // 3. Criteria marking sum mismatch on Scenario H
      const badCriteriaExam = structuredClone(scenarioHAssessmentFixture);
      const firstSectionItem = badCriteriaExam.sections[0]!.items[0]!;
      expect(firstSectionItem.kind).toBe("question");
      if (firstSectionItem.kind === "question") {
        expect(firstSectionItem.marking.mode).toBe("criteria");
        if (firstSectionItem.marking.mode === "criteria") {
          firstSectionItem.marking.criteria[0]!.marksHundredths += 100;
        }
      }
      expect(AssessmentSchema.safeParse(badCriteriaExam).success).toBe(false);

      // 4. Invalid optional answering policy (requiredCount >= items.length)
      const badChoosePolicy = structuredClone(scenarioFAssessmentFixture);
      const chooseSection = badChoosePolicy.sections.find(
        (section) => section.answeringPolicy.mode === "choose",
      );
      expect(chooseSection?.answeringPolicy.mode).toBe("choose");
      if (chooseSection && chooseSection.answeringPolicy.mode === "choose") {
        chooseSection.answeringPolicy.requiredCount = chooseSection.items.length;
      }
      expect(AssessmentSchema.safeParse(badChoosePolicy).success).toBe(false);

      // 5. Duplicate owned question ID across items
      const dupExamId = structuredClone(scenarioBAssessmentFixture);
      dupExamId.sections[0]!.items[1]!.id = dupExamId.sections[0]!.items[0]!.id;
      expect(AssessmentSchema.safeParse(dupExamId).success).toBe(false);
    });

    it("enforces quiz-specific refinements through the union without bypassing them", () => {
      // 1. Unresolved MCQ correctOptionId
      const badMcqCorrect = structuredClone(conformingUniformMixedQuizFixture);
      const mcq = badMcqCorrect.questions[0]!;
      expect(mcq.kind).toBe("mcq");
      if (mcq.kind === "mcq") {
        mcq.correctOptionId = QUIZ_FIXTURE_IDS.extra.unknownId;
      }
      expect(AssessmentSchema.safeParse(badMcqCorrect).success).toBe(false);

      // 2. Duplicate question ID across quiz
      const dupQuizId = structuredClone(conformingUniformMixedQuizFixture);
      dupQuizId.questions[1]!.id = dupQuizId.questions[0]!.id;
      expect(AssessmentSchema.safeParse(dupQuizId).success).toBe(false);

      // 3. Empty quiz questions array
      const emptyQuiz = structuredClone(conformingUniformMixedQuizFixture);
      emptyQuiz.questions = [];
      expect(AssessmentSchema.safeParse(emptyQuiz).success).toBe(false);
    });
  });

  describe("D. Intentional post-generation editing preservation", () => {
    it("accepts a structurally valid intentionally edited examination even when original blueprint conformity fails", () => {
      const parsedEditedExam = AssessmentSchema.safeParse(scenarioKPostHandoffEditedFixture);
      expect(parsedEditedExam.success).toBe(true);
      if (parsedEditedExam.success && parsedEditedExam.data.kind === "exam") {
        expect(parsedEditedExam.data).toStrictEqual(scenarioKPostHandoffEditedFixture);
        expect(
          checkExamBlueprintConformity(parsedEditedExam.data, scenarioFBlueprintFixture).conforms,
        ).toBe(false);
      }
    });

    it("accepts a structurally valid intentionally edited quiz even when original config conformity fails", () => {
      const parsedEditedQuiz = AssessmentSchema.safeParse(scenarioKPostGenerationEditedQuizFixture);
      expect(parsedEditedQuiz.success).toBe(true);
      if (parsedEditedQuiz.success && parsedEditedQuiz.data.kind === "quiz") {
        expect(parsedEditedQuiz.data).toStrictEqual(scenarioKPostGenerationEditedQuizFixture);
        expect(
          checkQuizGenerationConformity(parsedEditedQuiz.data, uniformMixedQuizConfigFixture)
            .conforms,
        ).toBe(false);
      }
    });
  });

  describe("E. TypeScript narrowing and deterministic utility compatibility", () => {
    it("narrows Assessment exhaustively to ExamAssessment and QuizAssessment while excluding SlideDeck", () => {
      const parsedExam: Assessment = AssessmentSchema.parse(scenarioFAssessmentFixture);
      const parsedQuiz: Assessment = AssessmentSchema.parse(conformingUniformMixedQuizFixture);

      // Compile-time check: Assessment is equivalent to ExamAssessment | QuizAssessment and excludes SlideDeck
      const unionCheckA: ExamAssessment | QuizAssessment = parsedExam;
      const unionCheckB: Assessment = unionCheckA;
      expect(unionCheckB.kind).toBe("exam");
      // @ts-expect-error SlideDeck is architecturally excluded from Assessment
      const _invalidSlideAsAssessment: Assessment = scenarioCConformingDeckFixture as SlideDeck;
      void _invalidSlideAsAssessment;

      expect(summarizeAssessmentMarks(parsedExam)).toEqual({
        kind: "exam",
        requiredOrTotalMarksHundredths: calculateExamAssessmentMarks(scenarioFAssessmentFixture)
          .requiredMarksHundredths,
      });
      expect(summarizeAssessmentMarks(parsedQuiz)).toEqual({
        kind: "quiz",
        requiredOrTotalMarksHundredths: 500,
      });
    });

    it("integrates narrowed exam and quiz variants with conformity and selective replacement utilities", () => {
      const parsedExam: Assessment = AssessmentSchema.parse(scenarioFAssessmentFixture);
      const parsedQuiz: Assessment = AssessmentSchema.parse(conformingUniformMixedQuizFixture);

      if (parsedExam.kind === "exam") {
        expect(checkExamBlueprintConformity(parsedExam, scenarioFBlueprintFixture).conforms).toBe(
          true,
        );
        const replacedExam = replaceExamLeafQuestion(
          parsedExam,
          EXAM_FIXTURE_IDS.scenarioF.q3LeafId,
          scenarioLDepth1ReplacementLeafFixture,
          { blueprint: scenarioFBlueprintFixture },
        );
        expect(replacedExam.ok).toBe(true);
        if (replacedExam.ok) {
          expect(AssessmentSchema.safeParse(replacedExam.assessment).success).toBe(true);
        }
      }

      if (parsedQuiz.kind === "quiz") {
        expect(
          checkQuizGenerationConformity(parsedQuiz, uniformMixedQuizConfigFixture).conforms,
        ).toBe(true);
        const replacedQuiz = replaceQuizQuestion(
          parsedQuiz,
          QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
          scenarioLMcqReplacementFixture,
          { config: uniformMixedQuizConfigFixture },
        );
        expect(replacedQuiz.ok).toBe(true);
        if (replacedQuiz.ok) {
          expect(AssessmentSchema.safeParse(replacedQuiz.assessment).success).toBe(true);
        }
      }
    });
  });

  describe("F. Module 4 slide deck independence", () => {
    it("keeps SlideDeck outside AssessmentSchema while preserving independent slide conformity and replacements", () => {
      expect(AssessmentSchema.safeParse(scenarioCConformingDeckFixture).success).toBe(false);
      expect(
        checkSlideOutlineConformity(scenarioCConformingDeckFixture, scenarioBOutlineFixture),
      ).toEqual({ conforms: true, issues: [] });

      const slideRep = replaceSlide(
        scenarioCConformingDeckFixture,
        SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
        scenarioIReplacements.titleAndContentForScenarioC,
        { outline: scenarioBOutlineFixture },
      );
      expect(slideRep.ok).toBe(true);

      const sectionRep = replaceSlideSection(
        scenarioCConformingDeckFixture,
        SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
        scenarioJSectionReplacementFixture,
        { outline: scenarioBOutlineFixture },
      );
      expect(sectionRep.ok).toBe(true);
    });
  });

  describe("G. Public @paperforge/shared runtime exports and JSON Schema conversion", () => {
    it("preserves the approved runtime export surface across all four integrated modules", () => {
      const expectedRuntimeExports = [
        // Educator overhaul contracts, document revisions and password limits (41)
        "AdminDiagnosticsSchema",
        "AdminUserCountsSchema",
        "AdminUserListResponseSchema",
        "AdminUserResponseSchema",
        "AdminUserSummarySchema",
        "AdminUserUpdateSchema",
        "AuthConfigResponseSchema",
        "AuthUserResponseSchema",
        "AuthUserSchema",
        "CourseCodeSchema",
        "CourseCreateSchema",
        "CourseListResponseSchema",
        "CourseResponseSchema",
        "CourseSchema",
        "CourseUpdateSchema",
        "DeletedResponseSchema",
        "DisplayNameSchema",
        "DocumentMetadataResponseSchema",
        "DOCUMENT_REVISION_HEADER",
        "EXPECTED_REVISION_HEADER",
        "LEGACY_DOCUMENT_REVISION",
        "DocumentRevisionSchema",
        "DocumentMetadataUpdateSchema",
        "DocumentStatusSchema",
        "EmailAddressSchema",
        "ExamQuestionRewriteResponseSchema",
        "LoginRequestSchema",
        "LogoutResponseSchema",
        "NewPasswordSchema",
        "PASSWORD_MAX_LENGTH",
        "PASSWORD_MIN_LENGTH",
        "QuestionRewriteProviderSchema",
        "QuestionRewriteRequestSchema",
        "QuizQuestionRewriteResponseSchema",
        "RegisterRequestSchema",
        "SlideDeckListResponseSchema",
        "SlideDeckSummarySchema",
        "SourceMetadataResponseSchema",
        "SourceMetadataSchema",
        "SourceMetadataUpdateSchema",
        "UserRoleSchema",
        // Module 3 HTTP contracts and common display helpers (18)
        "ASSESSMENT_INTENT_HEADER",
        "ASSESSMENT_INTENT_VALUE",
        "AssessmentIdSchema",
        "AssessmentListSchema",
        "AssessmentPreviewRequestSchema",
        "AssessmentPreviewSchema",
        "AssessmentResponseSchema",
        "AssessmentSeedSchema",
        "AssessmentSummarySchema",
        "MoodleExportRequestSchema",
        "MoodlePreflightSchema",
        "MoodleWarningSchema",
        "PdfExportRequestSchema",
        "SaveAssessmentSchema",
        "assessmentMarks",
        "exportFilename",
        "inlineSegments",
        "letters",
        "printedCourseCode",
        "questionLabel",
        "sectionStarts",
        // Infrastructure (5)
        "ApiErrorCodeSchema",
        "ApiErrorResponseSchema",
        "EchoRequestSchema",
        "EchoResponseSchema",
        "HealthResponseSchema",
        // PF-04.3-B2 + PF-04.4-B3 HTTP contracts (13)
        "AcceptedIngestionJobSchema",
        "ExtractionModeSchema",
        "INGESTION_EXTRACTION_MODE_HEADER",
        "INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER",
        "INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE",
        "INGESTION_INTENT_HEADER",
        "INGESTION_INTENT_VALUE",
        "IngestionAccountingSummarySchema",
        "IngestionCapabilitiesResponseSchema",
        "IngestionIdSchema",
        "IngestionJobSchema",
        "IngestionVisualProgressSchema",
        "SourceRetrievalSchema",
        "SourceReadinessSchema",
        "SourceContentSummarySchema",
        "SourceOverviewSchema",
        "SOURCE_LIST_PAGE_SIZE",
        "SourceListSchema",
        // PF-06.3 Exam blueprint extraction HTTP contracts (5)
        "EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE",
        "EXAM_INTENT_HEADER",
        "ExamBlueprintExtractionModeSchema",
        "ExamBlueprintExtractionRequestSchema",
        "ExamBlueprintExtractionResponseSchema",
        // PF-06.4A Exam blueprint persistence & confirmation lifecycle contracts (33)
        "EXAM_BLUEPRINT_DRAFT_LIMITS",
        "EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE",
        "ConfirmExamBlueprintDraftRequestSchema",
        "ConfirmExamBlueprintResponseSchema",
        "ConfirmedExamBlueprintDetailResponseSchema",
        "ConfirmedExamBlueprintListResponseSchema",
        "ConfirmedExamBlueprintRecordSchema",
        "ConfirmedExamBlueprintSummarySchema",
        "CreateExamBlueprintDraftRequestSchema",
        "ExamBlueprintConfirmationEligibilitySchema",
        "ExamBlueprintDraftAnsweringPolicyModeSchema",
        "ExamBlueprintDraftDetailResponseSchema",
        "ExamBlueprintDraftGroupSlotSchema",
        "ExamBlueprintDraftItemSchema",
        "ExamBlueprintDraftLeafSlotSchema",
        "ExamBlueprintDraftListResponseSchema",
        "ExamBlueprintDraftRecordSchema",
        "ExamBlueprintDraftSectionSchema",
        "ExamBlueprintDraftSubGroupSlotSchema",
        "ExamBlueprintDraftSubItemSchema",
        "ExamBlueprintDraftSummarySchema",
        "ExamBlueprintEligibilityBlockerCategorySchema",
        "ExamBlueprintEligibilityBlockerCodeSchema",
        "ExamBlueprintEligibilityBlockerSchema",
        "ExamBlueprintReviewDecisionInputSchema",
        "ExamBlueprintReviewDecisionSchema",
        "ExamBlueprintReviewDecisionSnapshotEntrySchema",
        "ExamBlueprintReviewDecisionStatusSchema",
        "ExamBlueprintWorkingDraftSchema",
        "SaveExamBlueprintDraftRequestSchema",
        "computeExamBlueprintFindingContextFingerprint",
        "computeExamBlueprintFindingKey",
        "createWorkingDraftFromCandidate",
        "evaluateExamBlueprintFindingReview",
        "evaluateExamBlueprintTotals",
        // PF-06.4B + PF-06.4C.1 + PF-06.4C.2 Confirmed blueprint examination generation HTTP contracts (13)
        "EXAM_GENERATION_INTENT_VALUE",
        "ExamGenerationAiUnavailableReasonSchema",
        "ExamGenerationCapabilitiesResponseSchema",
        "ExamGenerationExecutionMetadataSchema",
        "ExamGenerationModeSchema",
        "ExamGenerationProvenanceSchema",
        "ExamGenerationSelectionAuthorizationStatusSchema",
        "GenerateExamAssessmentRequestSchema",
        "GenerateExamAssessmentResponseSchema",
        "GeneratedExamAssessmentDetailResponseSchema",
        "GeneratedExamAssessmentListResponseSchema",
        "GeneratedExamAssessmentSummarySchema",
        "RecoverGeneratedExamRequestSchema",
        // Module 4 slide presentation and extraction summary utilities (2)
        "slidePresentation",
        "summarizeExtraction",
        // SourceDocument PF-02.2 (9)
        "ExtractionStatusSchema",
        "ExtractionWarningCodeSchema",
        "ExtractionWarningSchema",
        "SourceDocumentFormatSchema",
        "SourceDocumentSchema",
        "SourceLocatorSchema",
        "SourceReferenceSchema",
        "SourceSegmentSchema",
        "sourceReferenceResolves",
        // Shared Source Ingestion PF-04.2 (52: 49 PF-04.2-B + 3 PF-04.2-R1)
        "MAX_SOURCE_TABLE_COLUMNS",
        "MAX_SOURCE_TABLE_GRID_SLOTS",
        "MAX_SOURCE_TABLE_ROWS",
        "SOURCE_INGESTION_SCHEMA_VERSION",
        "SourceAiExtractionProvenanceSchema",
        "SourceAuxiliaryContentKindSchema",
        "SourceAuxiliaryContentSchema",
        "SourceChartAxisSchema",
        "SourceChartDataPointSchema",
        "SourceChartObservationSchema",
        "SourceChartSegmentEvidenceSchema",
        "SourceChartTypeSchema",
        "SourceDetailedProvenanceSchema",
        "SourceDocxProvenanceSchema",
        "SourceDocxSectionSchema",
        "SourceEquationLatexDerivationSchema",
        "SourceEquationLatexSchema",
        "SourceEquationSchema",
        "SourceEquationSegmentEvidenceSchema",
        "SourceEvidenceExtractionLossReasonSchema",
        "SourceEvidenceExtractionLossSchema",
        "SourceEvidenceUncertaintySchema",
        "SourceExtractionOriginSchema",
        "SourceFigureComponentSchema",
        "SourceFigureObservationSchema",
        "SourceFigureRelationshipDirectionSchema",
        "SourceFigureRelationshipSchema",
        "SourceFigureSegmentEvidenceSchema",
        "SourceIngestionDetailsSchema",
        "SourceNativeMathFormatSchema",
        "SourceNativeMathRepresentationSchema",
        "SourceNormalizedBoundingBoxSchema",
        "SourceOptionalInterpretationSchema",
        "SourcePdfProvenanceSchema",
        "SourcePptxProvenanceSchema",
        "SourcePptxSectionSchema",
        "SourceSegmentEvidenceKindSchema",
        "SourceSegmentEvidenceSchema",
        "SourceTableCellContentSchema",
        "SourceTableCellRoleSchema",
        "SourceTableCellSchema",
        "SourceTableSchema",
        "SourceTableSegmentEvidenceSchema",
        "SourceTextSegmentEvidenceSchema",
        "SourceUncertaintyLevelSchema",
        "SourceVisualAssetDerivationSchema",
        "SourceVisualAssetKindSchema",
        "SourceVisualAssetSchema",
        "UnresolvedSourceVisualReasonCodeSchema",
        "UnresolvedSourceVisualSchema",
        "projectSourceSegmentText",
        "projectSourceTableText",
        // PortableContent PF-02.3 (11)
        "BlockMathSchema",
        "CodeBlockSchema",
        "ContentBlockSchema",
        "InlineMathNodeSchema",
        "InlineNodeSchema",
        "ListItemSchema",
        "OrderedListBlockSchema",
        "ParagraphBlockSchema",
        "PortableContentSchema",
        "TextInlineNodeSchema",
        "TextMarkSchema",
        "UnorderedListBlockSchema",
        // Assessment foundation, presentation profile & mark utilities (13)
        "AssessmentBaseSchema",
        "AssessmentPresentationProfileSchema",
        "DEFAULT_PRESENTATION_PROFILE",
        "newExamProfile",
        "CognitiveLevelSchema",
        "DifficultyLevelSchema",
        "GradedQuestionBaseSchema",
        "MARK_UNITS_PER_MARK",
        "MarkUnitsSchema",
        "QuestionBaseSchema",
        "SourceReferenceListSchema",
        "formatMarkUnits",
        "parseMarkUnits",
        // Canonical Assessment union PF-02.8 (1)
        "AssessmentSchema",
        // Examination contracts & utilities PF-02.4 (31)
        "ExamAnsweringPolicySchema",
        "ExamAssessmentSchema",
        "ExamBlueprintCandidateGroupSlotSchema",
        "ExamBlueprintCandidateItemSchema",
        "ExamBlueprintCandidateLeafSlotSchema",
        "ExamBlueprintCandidateSchema",
        "ExamBlueprintCandidateSectionSchema",
        "ExamBlueprintCandidateSubGroupSlotSchema",
        "ExamBlueprintCandidateSubItemSchema",
        "ExamBlueprintExtractionIssueCodeSchema",
        "ExamBlueprintExtractionIssueSchema",
        "ExamBlueprintGroupSlotSchema",
        "ExamBlueprintItemSchema",
        "ExamBlueprintLeafSlotSchema",
        "ExamBlueprintSchema",
        "ExamBlueprintSectionSchema",
        "ExamBlueprintSubGroupSlotSchema",
        "ExamBlueprintSubItemSchema",
        "ExamLeafQuestionSchema",
        "ExamMarkingCriterionSchema",
        "ExamMarkingGuidanceSchema",
        "ExamQuestionGroupSchema",
        "ExamQuestionItemSchema",
        "ExamSectionSchema",
        "ExamSubquestionGroupSchema",
        "ExamSubquestionItemSchema",
        "StatedMarkTotalSchema",
        "calculateExamAssessmentMarks",
        "calculateExamBlueprintCandidateMarks",
        "calculateExamBlueprintMarks",
        "checkExamBlueprintConformity",
        "replaceExamLeafQuestion",
        // Quiz contracts & utilities PF-02.5 (16)
        "QuizAssessmentSchema",
        "QuizFillInBlankPromptSchema",
        "QuizFillInBlankQuestionSchema",
        "QuizGenerationConfigSchema",
        "QuizMcqOptionSchema",
        "QuizMcqQuestionSchema",
        "QuizQuestionKindSchema",
        "QuizQuestionSchema",
        "QuizShortAnswerQuestionSchema",
        "QuizShortAnswerResponseSchema",
        "QuizTextMatchingPolicySchema",
        "QuizTrueFalseQuestionSchema",
        "calculateQuizAssessmentMarks",
        "checkQuizGenerationConformity",
        "quizQuestionMarks",
        "replaceQuizQuestion",
        // Slide contracts, limits and utilities (26)
        "MAX_DECK_SLIDES",
        "MAX_SLIDES_PER_REQUEST",
        "SectionDividerSlideSchema",
        "SlideAspectRatioSchema",
        "SlideColumnSchema",
        "SlideContentBlockSchema",
        "SlideContentSchema",
        "SlideDeckSchema",
        "SlideGenerationConfigSchema",
        "SlideLayoutKindSchema",
        "SlideListItemSchema",
        "SlideOrderedListBlockSchema",
        "SlideOutlineSchema",
        "SlideOutlineSectionSchema",
        "SlideOutlineSlideSchema",
        "SlideParagraphBlockSchema",
        "SlideSchema",
        "SlideSectionSchema",
        "SlideThemeIdSchema",
        "SlideUnorderedListBlockSchema",
        "TitleAndContentSlideSchema",
        "TitleSlideSchema",
        "TwoColumnSlideSchema",
        "checkSlideOutlineConformity",
        "replaceSlide",
        "replaceSlideSection",
        // Slide visuals (10)
        "SlideCodeSchema",
        "diagramLayout",
        "tableLayout",
        "slideFigures",
        "SlideDiagramSchema",
        "SlideFigureSchema",
        "SlideMathsSchema",
        "SlideTableSchema",
        "SlideVisualSchema",
        "SlideVisualSuggestionSchema",
        // Guarded live Gemini blueprint extraction contracts PF-06.3C (6)
        "EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS",
        "ExamBlueprintAiUnavailableReasonSchema",
        "ExamBlueprintDocumentAuthorizationStatusSchema",
        "ExamBlueprintExtractionCapabilitiesResponseSchema",
        "ExamBlueprintExtractionProvenanceSchema",
        "ExamBlueprintExtractionRecoveryRequestSchema",
        "CalloutSlideSchema",
        "SlideChartSchema",
        "chartLayout",
        "chartSeriesLabel",
        "layoutHoldsVisual",
        "slideVisual",
      ].sort();

      expect(Object.keys(SharedExports).sort()).toEqual(expectedRuntimeExports);
      expect(Object.keys(SharedExports)).toHaveLength(323);
      expect("Assessment" in SharedExports).toBe(false);
    });

    it("converts AssessmentSchema via z.toJSONSchema() into a serializable two-branch union schema", () => {
      // Structural serializability probe only — custom .superRefine invariants are not encoded
      // in JSON Schema and this does not claim live Gemini structured-output compatibility.
      const jsonSchema = z.toJSONSchema(AssessmentSchema) as Record<string, unknown>;
      const serialized = JSON.stringify(jsonSchema);

      expect(jsonSchema).toBeTypeOf("object");
      expect(Array.isArray(jsonSchema.oneOf)).toBe(true);
      expect((jsonSchema.oneOf as unknown[]).length).toBe(2);
      expect(serialized.length).toBeGreaterThan(0);
    });
  });
});
