import { describe, expect, it } from "vitest";
import {
  QuizAssessmentSchema,
  calculateQuizAssessmentMarks,
  sourceReferenceResolves,
  type QuizAssessment,
  type QuizMcqQuestion,
  type QuizTrueFalseQuestion,
} from "../src/index.js";
import { invalidSourceReferenceListExamples } from "./fixtures/assessments/index.js";
import {
  QUIZ_FIXTURE_IDS,
  conformingCustomDefaultQuizFixture,
  conformingUniformMixedQuizFixture,
  scenarioAQuizFixture,
  scenarioBReorderedMcqQuizFixture,
  scenarioCTrueFalseQuizFixture,
  scenarioDSingleBlankQuizFixture,
  scenarioEMultiBlankQuizFixture,
  scenarioFModelAnswerQuizFixture,
  scenarioGMixedCanonicalQuizFixture,
  scenarioHRichMathQuizFixture,
  scenarioISourcedQuizFixture,
  scenarioJFractionalQuizFixture,
  scenarioKPostGenerationEditedQuizFixture,
} from "./fixtures/quizzes/index.js";
import {
  readableDocxFixture,
  readablePdfFixture,
  readablePptxFixture,
} from "./fixtures/source-documents/index.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

describe("QuizAssessmentSchema — positive scenarios A through K and conforming fixtures", () => {
  const positiveQuizzes: ReadonlyArray<readonly [string, QuizAssessment, number, number]> = [
    ["Scenario A (MCQ-only, 4x100)", scenarioAQuizFixture, 4, 400],
    ["Scenario B (reordered MCQ options, 4x100)", scenarioBReorderedMcqQuizFixture, 4, 400],
    ["Scenario C (True/False, 100)", scenarioCTrueFalseQuizFixture, 1, 100],
    ["Scenario D (single blank, 1 answer, 100)", scenarioDSingleBlankQuizFixture, 1, 100],
    ["Scenario E (single blank, multi alternatives, 100)", scenarioEMultiBlankQuizFixture, 1, 100],
    ["Scenario F (model-answer short answer, 300)", scenarioFModelAnswerQuizFixture, 1, 300],
    ["Scenario G (mixed-type canonical, 700)", scenarioGMixedCanonicalQuizFixture, 5, 700],
    ["Scenario H (rich math + malformed LaTeX, 400)", scenarioHRichMathQuizFixture, 3, 400],
    ["Scenario I (source-grounded, 200)", scenarioISourcedQuizFixture, 2, 200],
    ["Scenario J (fractional marks, 500)", scenarioJFractionalQuizFixture, 4, 500],
    ["Scenario K (post-generation edited, 650)", scenarioKPostGenerationEditedQuizFixture, 5, 650],
    ["Conforming uniform mixed (5x100)", conformingUniformMixedQuizFixture, 5, 500],
    ["Conforming custom default (2x250)", conformingCustomDefaultQuizFixture, 2, 500],
  ];

  it.each(positiveQuizzes)(
    "accepts %s verbatim and computes exact count=%d, total=%d hundredths",
    (_label, fixture, expectedCount, expectedTotal) => {
      const frozen = deepFreeze(structuredClone(fixture));
      const parsed = QuizAssessmentSchema.safeParse(frozen);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toStrictEqual(fixture);
        const summary = calculateQuizAssessmentMarks(parsed.data);
        expect(summary.questionCount).toBe(expectedCount);
        expect(summary.totalMarksHundredths).toBe(expectedTotal);
        expect(summary.questions).toHaveLength(expectedCount);
        expect(typeof summary.totalMarksHundredths).toBe("number");
        for (const entry of summary.questions) {
          expect(typeof entry.marksHundredths).toBe("number");
        }
      }
    },
  );

  it("verifies Scenario I source references resolve against PF-02.2 SourceDocument fixtures", () => {
    expect(
      sourceReferenceResolves(scenarioISourcedQuizFixture.sourceReferences[0]!, readablePdfFixture),
    ).toBe(true);
    expect(
      sourceReferenceResolves(
        scenarioISourcedQuizFixture.sourceReferences[1]!,
        readablePptxFixture,
      ),
    ).toBe(true);
    expect(
      sourceReferenceResolves(
        scenarioISourcedQuizFixture.questions[0]!.sourceReferences[0]!,
        readablePdfFixture,
      ),
    ).toBe(true);
    expect(
      sourceReferenceResolves(
        scenarioISourcedQuizFixture.questions[1]!.sourceReferences[0]!,
        readableDocxFixture,
      ),
    ).toBe(true);
  });

  it("returns canonical question order, preserves ID spelling, and omits MCQ option IDs in mark summaries", () => {
    const upperQ1Id = QUIZ_FIXTURE_IDS.scenarioA.q1Id.toUpperCase();
    expect(upperQ1Id).not.toBe(QUIZ_FIXTURE_IDS.scenarioA.q1Id);
    const quiz = structuredClone(scenarioAQuizFixture);
    quiz.questions[0]!.id = upperQ1Id;

    const summary = calculateQuizAssessmentMarks(quiz);
    expect(summary).toStrictEqual({
      totalMarksHundredths: 400,
      questionCount: 4,
      questions: [
        { questionId: upperQ1Id, marksHundredths: 100 },
        { questionId: QUIZ_FIXTURE_IDS.scenarioA.q2Id, marksHundredths: 100 },
        { questionId: QUIZ_FIXTURE_IDS.scenarioA.q3Id, marksHundredths: 100 },
        { questionId: QUIZ_FIXTURE_IDS.scenarioA.q4Id, marksHundredths: 100 },
      ],
    });
    const summaryIds = summary.questions.map((q) => q.questionId);
    expect(summaryIds).not.toContain(QUIZ_FIXTURE_IDS.scenarioA.q1Opt1Id);
    expect(summaryIds).not.toContain(QUIZ_FIXTURE_IDS.scenarioA.q1Opt2Id);
  });

  it("verifies Scenario B option reordering semantics, Scenario H malformed-LaTeX preservation, empty sourceReferences, and question edits", () => {
    // Scenario B: option reordering moves the correct option to a different index while preserving entity ID
    const origQ1 = scenarioAQuizFixture.questions[0] as QuizMcqQuestion;
    const reorderedQ1 = scenarioBReorderedMcqQuizFixture.questions[0] as QuizMcqQuestion;
    expect(reorderedQ1.correctOptionId).toBe(origQ1.correctOptionId);
    expect(origQ1.options.findIndex((o) => o.id === origQ1.correctOptionId)).not.toBe(
      reorderedQ1.options.findIndex((o) => o.id === reorderedQ1.correctOptionId),
    );
    const origCorrectEntity = origQ1.options.find((o) => o.id === origQ1.correctOptionId);
    const reorderedCorrectEntity = reorderedQ1.options.find(
      (o) => o.id === reorderedQ1.correctOptionId,
    );
    expect(reorderedCorrectEntity).toStrictEqual(origCorrectEntity);

    // Scenario H: malformed but nonblank LaTeX preserved verbatim under PortableContent contract
    const richParsed = QuizAssessmentSchema.safeParse(scenarioHRichMathQuizFixture);
    expect(richParsed.success).toBe(true);
    if (richParsed.success) {
      expect(JSON.stringify(richParsed.data)).toContain("\\frac{1}{");
    }

    // Empty sourceReferences accepted on quiz and questions, and reordering/removing/adding valid questions stays valid
    const edited = structuredClone(scenarioGMixedCanonicalQuizFixture);
    edited.sourceReferences = [];
    edited.questions[0]!.sourceReferences = [];
    edited.questions = [edited.questions[4]!, edited.questions[0]!, edited.questions[2]!];
    expect(QuizAssessmentSchema.safeParse(edited).success).toBe(true);
    expect(calculateQuizAssessmentMarks(edited)).toMatchObject({
      questionCount: 3,
      totalMarksHundredths: 450,
    });
  });
});

describe("QuizAssessmentSchema — global identity uniqueness, strictness, and safe arithmetic boundaries", () => {
  it("rejects empty quizzes, wrong kind, excluded fields, invalid UUIDs, and duplicate sourceReferences", () => {
    expect(
      QuizAssessmentSchema.safeParse({ ...scenarioCTrueFalseQuizFixture, questions: [] }).success,
    ).toBe(false);
    expect(
      QuizAssessmentSchema.safeParse({ ...scenarioCTrueFalseQuizFixture, kind: "exam" }).success,
    ).toBe(false);
    expect(
      QuizAssessmentSchema.safeParse({
        ...scenarioCTrueFalseQuizFixture,
        id: "00000000-0000-0000-0000-000000000000",
      }).success,
    ).toBe(false);
    expect(
      QuizAssessmentSchema.safeParse({
        ...scenarioCTrueFalseQuizFixture,
        id: "550e8400-e29b-11d4-a716-446655440000", // UUID v1
      }).success,
    ).toBe(false);
    expect(
      QuizAssessmentSchema.safeParse({
        ...scenarioCTrueFalseQuizFixture,
        sourceReferences: invalidSourceReferenceListExamples.caseVariantDuplicateDocumentLevel,
      }).success,
    ).toBe(false);

    // Excluded stored/session/exam fields strictly rejected
    for (const extra of [
      { questionCount: 1 },
      { totalMarksHundredths: 100 },
      { generationConfigId: QUIZ_FIXTURE_IDS.extra.unknownId },
      { sections: [] },
      { attempts: [] },
    ]) {
      expect(
        QuizAssessmentSchema.safeParse({ ...scenarioCTrueFalseQuizFixture, ...extra }).success,
      ).toBe(false);
    }
  });

  it("rejects cross-entity owned ID collisions (case-insensitive) across root, questions, and MCQ options", () => {
    // 1. Root vs question
    const rootVsQ = structuredClone(scenarioCTrueFalseQuizFixture);
    const upperRoot = rootVsQ.id.toUpperCase();
    expect(upperRoot).not.toBe(rootVsQ.id);
    rootVsQ.questions[0]!.id = upperRoot;
    const resRootVsQ = QuizAssessmentSchema.safeParse(rootVsQ);
    expect(resRootVsQ.success).toBe(false);
    if (!resRootVsQ.success) {
      expect(resRootVsQ.error.issues.some((i) => i.path.join(".") === "questions.0.id")).toBe(true);
    }

    // 2. Root vs MCQ option
    const rootVsOpt = structuredClone(scenarioAQuizFixture);
    (rootVsOpt.questions[0] as QuizMcqQuestion).options[0]!.id = rootVsOpt.id.toUpperCase();
    const resRootVsOpt = QuizAssessmentSchema.safeParse(rootVsOpt);
    expect(resRootVsOpt.success).toBe(false);
    if (!resRootVsOpt.success) {
      expect(
        resRootVsOpt.error.issues.some((i) => i.path.join(".") === "questions.0.options.0.id"),
      ).toBe(true);
    }

    // 3. Question vs another question
    const qVsQ = structuredClone(scenarioAQuizFixture);
    qVsQ.questions[1]!.id = qVsQ.questions[0]!.id.toUpperCase();
    expect(QuizAssessmentSchema.safeParse(qVsQ).success).toBe(false);

    // 4. Question vs option in a different MCQ
    const qVsOtherOpt = structuredClone(scenarioAQuizFixture);
    (qVsOtherOpt.questions[1] as QuizMcqQuestion).options[0]!.id =
      qVsOtherOpt.questions[0]!.id.toUpperCase();
    expect(QuizAssessmentSchema.safeParse(qVsOtherOpt).success).toBe(false);

    // 5. Option vs option across two different MCQs
    const optVsOpt = structuredClone(scenarioAQuizFixture);
    const q1Opt1Upper = (optVsOpt.questions[0] as QuizMcqQuestion).options[0]!.id.toUpperCase();
    expect(q1Opt1Upper).not.toBe((optVsOpt.questions[0] as QuizMcqQuestion).options[0]!.id);
    (optVsOpt.questions[1] as QuizMcqQuestion).options[0]!.id = q1Opt1Upper;
    const resOptVsOpt = QuizAssessmentSchema.safeParse(optVsOpt);
    expect(resOptVsOpt.success).toBe(false);
    if (!resOptVsOpt.success) {
      expect(
        resOptVsOpt.error.issues.some((i) => i.path.join(".") === "questions.1.options.0.id"),
      ).toBe(true);
    }
  });

  it("enforces exact MAX_SAFE_INTEGER aggregate boundary on schema and defensive RangeError in calculator", () => {
    const baseTf = scenarioCTrueFalseQuizFixture.questions[0] as QuizTrueFalseQuestion;

    // 9007199254740990 + 1 = MAX_SAFE_INTEGER -> accepted
    const maxSafeQuiz: QuizAssessment = {
      ...scenarioCTrueFalseQuizFixture,
      questions: [
        { ...baseTf, id: QUIZ_FIXTURE_IDS.scenarioC.q1Id, marksHundredths: 9007199254740990 },
        { ...baseTf, id: QUIZ_FIXTURE_IDS.extra.extraQId, marksHundredths: 1 },
      ],
    };
    expect(QuizAssessmentSchema.safeParse(maxSafeQuiz).success).toBe(true);
    expect(calculateQuizAssessmentMarks(maxSafeQuiz).totalMarksHundredths).toBe(
      Number.MAX_SAFE_INTEGER,
    );

    // 9007199254740990 + 2 = MAX_SAFE_INTEGER + 1 -> rejected
    const overflowQuiz = structuredClone(maxSafeQuiz);
    overflowQuiz.questions[1]!.marksHundredths = 2;
    expect(QuizAssessmentSchema.safeParse(overflowQuiz).success).toBe(false);
    expect(() => calculateQuizAssessmentMarks(overflowQuiz)).toThrow(RangeError);
  });

  it("handles malformed JSON-compatible payloads cleanly without throwing", () => {
    for (const payload of [
      null,
      undefined,
      "quiz",
      123,
      [],
      {},
      {
        id: 1,
        kind: "quiz",
        title: "Bad",
        sourceReferences: [],
        questions: [null, { kind: "mcq", id: 2, options: "bad", marksHundredths: 1.5 }],
      },
    ]) {
      expect(() => QuizAssessmentSchema.safeParse(payload)).not.toThrow();
      expect(QuizAssessmentSchema.safeParse(payload).success).toBe(false);
    }
  });
});
