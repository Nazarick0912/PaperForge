import { describe, expect, it } from "vitest";
import {
  AssessmentSchema,
  ExamAssessmentSchema,
  QuizAssessmentSchema,
  checkExamBlueprintConformity,
  checkQuizGenerationConformity,
  replaceExamLeafQuestion,
  replaceQuizQuestion,
  type Assessment,
} from "../src/index.js";
import {
  EXAM_FIXTURE_IDS,
  scenarioBAssessmentFixture,
  scenarioDAssessmentFixture,
  scenarioFAssessmentFixture,
  scenarioFBlueprintFixture,
  scenarioKPostHandoffEditedFixture,
  scenarioLDepth1ReplacementLeafFixture,
} from "./fixtures/exams/index.js";
import {
  QUIZ_FIXTURE_IDS,
  conformingUniformMixedQuizFixture,
  scenarioHRichMathQuizFixture,
  scenarioKPostGenerationEditedQuizFixture,
  scenarioLMcqReplacementFixture,
  uniformMixedQuizConfigFixture,
} from "./fixtures/quizzes/index.js";
import { scenarioCConformingDeckFixture } from "./fixtures/slides/index.js";
import { readablePdfFixture } from "./fixtures/source-documents/index.js";

describe("AssessmentSchema canonical union (PF-02.8)", () => {
  describe("A. Lossless canonical variant acceptance", () => {
    it("parses representative hierarchical, optional-policy, rich-math, and sourced exam assessments losslessly", () => {
      expect(AssessmentSchema.parse(scenarioFAssessmentFixture)).toStrictEqual(
        scenarioFAssessmentFixture,
      );
    });

    it("parses representative mixed-type, math-rich, fractional, and sourced quiz assessments losslessly", () => {
      expect(AssessmentSchema.parse(scenarioHRichMathQuizFixture)).toStrictEqual(
        scenarioHRichMathQuizFixture,
      );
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

      // 3. Invalid optional answering policy (requiredCount >= items.length)
      const badChoosePolicy = structuredClone(scenarioFAssessmentFixture);
      const chooseSection = badChoosePolicy.sections.find(
        (section) => section.answeringPolicy.mode === "choose",
      );
      expect(chooseSection?.answeringPolicy.mode).toBe("choose");
      if (chooseSection && chooseSection.answeringPolicy.mode === "choose") {
        chooseSection.answeringPolicy.requiredCount = chooseSection.items.length;
      }
      expect(AssessmentSchema.safeParse(badChoosePolicy).success).toBe(false);
    });

    it("enforces quiz-specific refinements through the union without bypassing them", () => {
      const badMcqCorrect = structuredClone(conformingUniformMixedQuizFixture);
      const mcq = badMcqCorrect.questions[0]!;
      expect(mcq.kind).toBe("mcq");
      if (mcq.kind === "mcq") {
        mcq.correctOptionId = QUIZ_FIXTURE_IDS.extra.unknownId;
      }
      expect(AssessmentSchema.safeParse(badMcqCorrect).success).toBe(false);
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
});
