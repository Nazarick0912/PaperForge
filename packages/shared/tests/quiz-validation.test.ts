import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as SharedExports from "../src/index.js";
import {
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  QuizQuestionSchema,
  calculateQuizAssessmentMarks,
  checkQuizGenerationConformity,
  replaceQuizQuestion,
  type QuizAssessment,
  type QuizGenerationConfig,
  type QuizMcqQuestion,
  type QuizShortAnswerQuestion,
  type QuizTrueFalseQuestion,
} from "../src/index.js";
import {
  QUIZ_FIXTURE_IDS,
  conformingCustomDefaultQuizFixture,
  conformingUniformMixedQuizFixture,
  customDefaultQuizConfigFixture,
  mcqOnlyQuizConfigFixture,
  scenarioAQuizFixture,
  scenarioGMixedCanonicalQuizFixture,
  scenarioKPostGenerationEditedQuizFixture,
  scenarioLExactShortAnswerReplacementFixture,
  scenarioLFillInBlankReplacementFixture,
  scenarioLMcqReplacementFixture,
  scenarioLModelShortAnswerReplacementFixture,
  scenarioLTrueFalseReplacementFixture,
  uniformMixedQuizConfigFixture,
} from "./fixtures/quizzes/index.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

describe("checkQuizGenerationConformity", () => {
  it("confirms uniform omitted-default, explicit-undefined-default, custom-default, and MCQ-only pairs without mutating inputs", () => {
    const frozenUniformQuiz = deepFreeze(structuredClone(conformingUniformMixedQuizFixture));
    const frozenUniformCfg = deepFreeze(structuredClone(uniformMixedQuizConfigFixture));

    expect(checkQuizGenerationConformity(frozenUniformQuiz, frozenUniformCfg)).toStrictEqual({
      conforms: true,
      issues: [],
    });

    // Explicit undefined defaultMarksHundredths still interprets effective default = 100
    const explicitUndefCfg: QuizGenerationConfig = {
      ...structuredClone(uniformMixedQuizConfigFixture),
      defaultMarksHundredths: undefined,
    };
    expect(checkQuizGenerationConformity(frozenUniformQuiz, explicitUndefCfg)).toStrictEqual({
      conforms: true,
      issues: [],
    });

    // Explicit custom default (250) without cognitive constraints
    expect(
      checkQuizGenerationConformity(
        conformingCustomDefaultQuizFixture,
        customDefaultQuizConfigFixture,
      ),
    ).toStrictEqual({
      conforms: true,
      issues: [],
    });

    // MCQ-only pair (Scenario A)
    expect(
      checkQuizGenerationConformity(scenarioAQuizFixture, mcqOnlyQuizConfigFixture),
    ).toStrictEqual({
      conforms: true,
      issues: [],
    });
  });

  it("checks short answers against their own marks", () => {
    const config = { ...uniformMixedQuizConfigFixture, shortAnswerMarksHundredths: 300 };
    const quiz = structuredClone(conformingUniformMixedQuizFixture);
    expect(checkQuizGenerationConformity(quiz, config).issues).toMatchObject(
      quiz.questions.flatMap((question, index) =>
        question.kind === "shortAnswer"
          ? [{ code: "DEFAULT_MARKS_MISMATCH", path: `questions[${index}].marksHundredths` }]
          : [],
      ),
    );
    expect(checkQuizGenerationConformity(quiz, config).conforms).toBe(false);
    for (const question of quiz.questions)
      if (question.kind === "shortAnswer") question.marksHundredths = 300;
    expect(checkQuizGenerationConformity(quiz, config).conforms).toBe(true);
    expect(checkQuizGenerationConformity(quiz, uniformMixedQuizConfigFixture).conforms).toBe(false);
  });

  it("permits title differences, advisory difficulty variance, non-4 MCQ option counts, partial cognitive-set coverage, and mixed shortAnswer modes", () => {
    const varied = structuredClone(conformingUniformMixedQuizFixture);
    varied.title = "Educator Refined Title";
    // 3 options instead of 4 still conforms
    (varied.questions[0] as QuizMcqQuestion).options = (
      varied.questions[0] as QuizMcqQuestion
    ).options.slice(0, 3);
    // Advisory targetDifficulty is "medium", yet items vary ("easy", "hard", omitted)
    varied.questions[1]!.difficulty = "hard";
    // Selected cognitiveLevels need not all appear (drop "analyze" by changing Q5 to "apply")
    varied.questions[4]!.cognitiveLevel = "apply";

    expect(QuizAssessmentSchema.safeParse(varied).success).toBe(true);
    expect(checkQuizGenerationConformity(varied, uniformMixedQuizConfigFixture)).toStrictEqual({
      conforms: true,
      issues: [],
    });
  });

  it("independently exercises all four conformity issue codes and confirms Scenario G & K fail conformity while remaining internally valid", () => {
    // Scenario G (mixed allocations 100/100/150/150/200) fails uniform 1-mark config
    expect(QuizAssessmentSchema.safeParse(scenarioGMixedCanonicalQuizFixture).success).toBe(true);
    const resG = checkQuizGenerationConformity(
      scenarioGMixedCanonicalQuizFixture,
      uniformMixedQuizConfigFixture,
    );
    expect(resG.conforms).toBe(false);
    if (!resG.conforms) {
      expect(resG.issues.map((i) => i.code)).toEqual([
        "DEFAULT_MARKS_MISMATCH",
        "DEFAULT_MARKS_MISMATCH",
        "DEFAULT_MARKS_MISMATCH",
      ]);
      expect(resG.issues.map((i) => i.path)).toEqual([
        "questions[2].marksHundredths",
        "questions[3].marksHundredths",
        "questions[4].marksHundredths",
      ]);
    }

    // Scenario K (intentional post-generation edit) remains valid yet fails conformity
    expect(QuizAssessmentSchema.safeParse(scenarioKPostGenerationEditedQuizFixture).success).toBe(
      true,
    );
    const resK = checkQuizGenerationConformity(
      scenarioKPostGenerationEditedQuizFixture,
      uniformMixedQuizConfigFixture,
    );
    expect(resK.conforms).toBe(false);
    if (!resK.conforms) {
      const codes = resK.issues.map((i) => i.code);
      expect(codes).toContain("DEFAULT_MARKS_MISMATCH");
      expect(codes).toContain("COGNITIVE_LEVEL_NOT_REQUESTED");
    }

    // 1. QUESTION_TYPE_COUNT_MISMATCH (under-count, over-count, and requested type completely missing)
    const underCount = structuredClone(conformingUniformMixedQuizFixture);
    underCount.questions = underCount.questions.slice(0, 4); // only 1 shortAnswer instead of 2
    const resUnder = checkQuizGenerationConformity(underCount, uniformMixedQuizConfigFixture);
    expect(resUnder.conforms).toBe(false);
    if (!resUnder.conforms) {
      expect(resUnder.issues).toEqual([
        expect.objectContaining({
          code: "QUESTION_TYPE_COUNT_MISMATCH",
          path: "questionCounts.shortAnswer",
        }),
      ]);
      // Deterministic ordering verified on repeated invocation
      expect(
        checkQuizGenerationConformity(underCount, uniformMixedQuizConfigFixture),
      ).toStrictEqual(resUnder);
    }

    const overAndMissing = structuredClone(conformingUniformMixedQuizFixture);
    // Remove fillInBlank (requested 1 -> actual 0) and add an extra trueFalse (requested 1 -> actual 2)
    overAndMissing.questions.splice(2, 1);
    overAndMissing.questions.push({
      ...(conformingUniformMixedQuizFixture.questions[1] as QuizTrueFalseQuestion),
      id: QUIZ_FIXTURE_IDS.extra.extraQId,
    });
    const resOverMissing = checkQuizGenerationConformity(
      overAndMissing,
      uniformMixedQuizConfigFixture,
    );
    expect(resOverMissing.conforms).toBe(false);
    if (!resOverMissing.conforms) {
      expect(resOverMissing.issues.map((i) => `${i.code}@${i.path}`)).toEqual([
        "QUESTION_TYPE_COUNT_MISMATCH@questionCounts.trueFalse",
        "QUESTION_TYPE_COUNT_MISMATCH@questionCounts.fillInBlank",
      ]);
    }

    // 2. UNREQUESTED_QUESTION_TYPE (equal overall count 4, wrong type mix — no redundant count issue for unrequested type)
    const unrequestedQuiz: QuizAssessment = {
      ...scenarioAQuizFixture,
      questions: [
        ...scenarioAQuizFixture.questions.slice(0, 3),
        {
          ...(conformingUniformMixedQuizFixture.questions[1] as QuizTrueFalseQuestion),
          id: QUIZ_FIXTURE_IDS.extra.extraQId,
        },
      ],
    };
    const resUnreq = checkQuizGenerationConformity(unrequestedQuiz, mcqOnlyQuizConfigFixture);
    expect(resUnreq.conforms).toBe(false);
    if (!resUnreq.conforms) {
      expect(
        resUnreq.issues.some(
          (i) => i.code === "QUESTION_TYPE_COUNT_MISMATCH" && i.path === "questionCounts.mcq",
        ),
      ).toBe(true);
      expect(
        resUnreq.issues.some(
          (i) => i.code === "UNREQUESTED_QUESTION_TYPE" && i.path === "questions[3].kind",
        ),
      ).toBe(true);
      // Must NOT also emit QUESTION_TYPE_COUNT_MISMATCH for unrequested trueFalse
      expect(resUnreq.issues.some((i) => i.path === "questionCounts.trueFalse")).toBe(false);
    }

    // 3. COGNITIVE_LEVEL_NOT_REQUESTED (missing cognitiveLevel & disallowed cognitiveLevel)
    const badCog = structuredClone(conformingUniformMixedQuizFixture);
    delete badCog.questions[0]!.cognitiveLevel;
    badCog.questions[1]!.cognitiveLevel = "create";
    const resCog = checkQuizGenerationConformity(badCog, uniformMixedQuizConfigFixture);
    expect(resCog.conforms).toBe(false);
    if (!resCog.conforms) {
      expect(resCog.issues).toHaveLength(2);
      expect(resCog.issues[0]).toMatchObject({
        code: "COGNITIVE_LEVEL_NOT_REQUESTED",
        path: "questions[0].cognitiveLevel",
      });
      expect(resCog.issues[1]).toMatchObject({
        code: "COGNITIVE_LEVEL_NOT_REQUESTED",
        path: "questions[1].cognitiveLevel",
      });
    }

    // 4. DEFAULT_MARKS_MISMATCH even when aggregate total matches (50 + 150 = 200 vs 2 x 100 = 200)
    const sameTotalDiffItems = structuredClone(conformingCustomDefaultQuizFixture);
    sameTotalDiffItems.questions[0]!.marksHundredths = 200;
    sameTotalDiffItems.questions[1]!.marksHundredths = 300; // sum still 500, each != 250!
    const resMarks = checkQuizGenerationConformity(
      sameTotalDiffItems,
      customDefaultQuizConfigFixture,
    );
    expect(resMarks.conforms).toBe(false);
    if (!resMarks.conforms) {
      expect(resMarks.issues.map((i) => i.code)).toEqual([
        "DEFAULT_MARKS_MISMATCH",
        "DEFAULT_MARKS_MISMATCH",
      ]);
    }
  });
});

describe("replaceQuizQuestion — safe immutable selective replacement", () => {
  it("replaces all four question kinds and both short-answer modes cleanly while preserving frozen inputs, original ID spelling, totals, and conformity", () => {
    const replacementCases = [
      ["mcq", QUIZ_FIXTURE_IDS.conformingUniform.qMcqId, scenarioLMcqReplacementFixture, 0],
      [
        "trueFalse",
        QUIZ_FIXTURE_IDS.conformingUniform.qTfId,
        scenarioLTrueFalseReplacementFixture,
        1,
      ],
      [
        "fillInBlank",
        QUIZ_FIXTURE_IDS.conformingUniform.qFibId,
        scenarioLFillInBlankReplacementFixture,
        2,
      ],
      [
        "shortAnswer (exact)",
        QUIZ_FIXTURE_IDS.conformingUniform.qExactSaId,
        scenarioLExactShortAnswerReplacementFixture,
        3,
      ],
      [
        "shortAnswer (modelAnswer)",
        QUIZ_FIXTURE_IDS.conformingUniform.qModelSaId,
        scenarioLModelShortAnswerReplacementFixture,
        4,
      ],
    ] as const;

    for (const [_label, targetId, replacementFixture, expectedIndex] of replacementCases) {
      const originalSnapshot = structuredClone(conformingUniformMixedQuizFixture);
      const upperTargetId = targetId.toUpperCase();
      expect(upperTargetId).not.toBe(targetId);

      const upperReplacement = {
        ...structuredClone(replacementFixture),
        id: upperTargetId,
      };
      const replacementSnapshot = structuredClone(upperReplacement);

      const frozenQuiz = deepFreeze(structuredClone(conformingUniformMixedQuizFixture));
      const frozenRep = deepFreeze(upperReplacement);
      const frozenCfg = deepFreeze(structuredClone(uniformMixedQuizConfigFixture));

      const result = replaceQuizQuestion(frozenQuiz, upperTargetId, frozenRep, {
        config: frozenCfg,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        // Original ID casing preserved on replaced question
        expect(result.assessment.questions[expectedIndex]!.id).toBe(targetId);
        // Unrelated questions preserved by strict structural equality
        for (let idx = 0; idx < result.assessment.questions.length; idx += 1) {
          if (idx !== expectedIndex) {
            expect(result.assessment.questions[idx]).toStrictEqual(originalSnapshot.questions[idx]);
          }
        }
        // Totals & count unchanged
        expect(calculateQuizAssessmentMarks(result.assessment)).toMatchObject({
          questionCount: 5,
          totalMarksHundredths: 500,
        });
        expect(checkQuizGenerationConformity(result.assessment, frozenCfg).conforms).toBe(true);
      }

      // Frozen inputs strictly unchanged
      expect(frozenQuiz).toStrictEqual(originalSnapshot);
      expect(frozenRep).toStrictEqual(replacementSnapshot);
    }
  });

  it("permits reusing option IDs from the replaced MCQ and preserves unrelated omitted vs explicit-undefined optional properties (including context and guidance)", () => {
    // Build quiz covering omitted & explicit-undefined cognitiveLevel, difficulty, context, and guidance
    const baseQuiz = structuredClone(conformingUniformMixedQuizFixture);
    // Unrelated Q1 (trueFalse): explicit undefined cognitiveLevel & difficulty
    baseQuiz.questions[1]!.cognitiveLevel = undefined;
    baseQuiz.questions[1]!.difficulty = undefined;
    // Unrelated Q2 (fillInBlank): omitted difficulty, explicit undefined context
    delete baseQuiz.questions[2]!.difficulty;
    if (baseQuiz.questions[2]!.kind === "fillInBlank") {
      baseQuiz.questions[2]!.context = undefined;
    }
    // Unrelated Q4 (modelAnswer shortAnswer): explicit undefined guidance on answer, omitted difficulty
    delete baseQuiz.questions[4]!.difficulty;
    if (
      baseQuiz.questions[4]!.kind === "shortAnswer" &&
      baseQuiz.questions[4]!.answer.mode === "modelAnswer"
    ) {
      baseQuiz.questions[4]!.answer.guidance = undefined;
    }

    const originalSnapshot = structuredClone(baseQuiz);
    const frozenQuiz = deepFreeze(baseQuiz);

    // Replace Q0 (MCQ) reusing Q0's own original option IDs and deliberately omitting difficulty
    const repReusingOpts: QuizMcqQuestion = {
      ...structuredClone(conformingUniformMixedQuizFixture.questions[0] as QuizMcqQuestion),
      prompt: {
        blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Updated MCQ prompt." }] }],
      },
      explanation: {
        blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Updated explanation." }] }],
      },
    };
    delete repReusingOpts.difficulty; // replaceable optional metadata omitted on replacement
    const frozenRep = deepFreeze(repReusingOpts);

    const res = replaceQuizQuestion(frozenQuiz, baseQuiz.questions[0]!.id, frozenRep);
    expect(res.ok).toBe(true);
    if (res.ok) {
      // Selected question follows validated replacement's own optional metadata (not restored from original)
      expect(Object.hasOwn(res.assessment.questions[0]!, "difficulty")).toBe(false);

      // Unrelated Q1 keeps explicit undefined own properties!
      expect(Object.hasOwn(res.assessment.questions[1]!, "cognitiveLevel")).toBe(true);
      expect(res.assessment.questions[1]!.cognitiveLevel).toBeUndefined();
      expect(Object.hasOwn(res.assessment.questions[1]!, "difficulty")).toBe(true);
      expect(res.assessment.questions[1]!.difficulty).toBeUndefined();
      expect(res.assessment.questions[1]).toStrictEqual(originalSnapshot.questions[1]);

      // Unrelated Q2 keeps omitted difficulty omitted & explicit undefined context present!
      expect(Object.hasOwn(res.assessment.questions[2]!, "difficulty")).toBe(false);
      expect(Object.hasOwn(res.assessment.questions[2]!, "context")).toBe(true);
      if (res.assessment.questions[2]!.kind === "fillInBlank") {
        expect(res.assessment.questions[2]!.context).toBeUndefined();
      }
      expect(res.assessment.questions[2]).toStrictEqual(originalSnapshot.questions[2]);

      // Unrelated Q4 keeps omitted difficulty omitted & explicit undefined guidance present!
      expect(Object.hasOwn(res.assessment.questions[4]!, "difficulty")).toBe(false);
      if (
        res.assessment.questions[4]!.kind === "shortAnswer" &&
        res.assessment.questions[4]!.answer.mode === "modelAnswer"
      ) {
        expect(Object.hasOwn(res.assessment.questions[4]!.answer, "guidance")).toBe(true);
        expect(res.assessment.questions[4]!.answer.guidance).toBeUndefined();
      }
      expect(res.assessment.questions[4]).toStrictEqual(originalSnapshot.questions[4]);
    }

    // Also verify omitted context & omitted guidance remain omitted on unrelated questions
    const omittedVariantQuiz = structuredClone(conformingUniformMixedQuizFixture);
    if (omittedVariantQuiz.questions[2]!.kind === "fillInBlank") {
      delete omittedVariantQuiz.questions[2]!.context;
    }
    if (
      omittedVariantQuiz.questions[4]!.kind === "shortAnswer" &&
      omittedVariantQuiz.questions[4]!.answer.mode === "modelAnswer"
    ) {
      delete omittedVariantQuiz.questions[4]!.answer.guidance;
    }
    const resOmitted = replaceQuizQuestion(
      deepFreeze(structuredClone(omittedVariantQuiz)),
      omittedVariantQuiz.questions[0]!.id,
      frozenRep,
    );
    expect(resOmitted.ok).toBe(true);
    if (resOmitted.ok) {
      expect(Object.hasOwn(resOmitted.assessment.questions[2]!, "context")).toBe(false);
      if (
        resOmitted.assessment.questions[4]!.kind === "shortAnswer" &&
        resOmitted.assessment.questions[4]!.answer.mode === "modelAnswer"
      ) {
        expect(Object.hasOwn(resOmitted.assessment.questions[4]!.answer, "guidance")).toBe(false);
      }
    }

    expect(frozenQuiz).toStrictEqual(originalSnapshot);
  });

  it("independently exercises all 12 QuizQuestionReplacementIssueCode failure codes atomically without mutating inputs", () => {
    const frozenQuiz = deepFreeze(structuredClone(conformingUniformMixedQuizFixture));
    const frozenMcqRep = deepFreeze(structuredClone(scenarioLMcqReplacementFixture));

    // 1. INVALID_ASSESSMENT
    const resBadQuiz = replaceQuizQuestion(
      { ...conformingUniformMixedQuizFixture, questions: [] } as unknown as QuizAssessment,
      QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
      frozenMcqRep,
    );
    expect(resBadQuiz.ok).toBe(false);
    if (!resBadQuiz.ok) {
      expect(resBadQuiz.issues.some((i) => i.code === "INVALID_ASSESSMENT")).toBe(true);
    }

    // 2. INVALID_REPLACEMENT
    const resBadRep = replaceQuizQuestion(frozenQuiz, QUIZ_FIXTURE_IDS.conformingUniform.qMcqId, {
      ...scenarioLMcqReplacementFixture,
      options: [],
    } as unknown as QuizMcqQuestion);
    expect(resBadRep.ok).toBe(false);
    if (!resBadRep.ok) {
      expect(resBadRep.issues.some((i) => i.code === "INVALID_REPLACEMENT")).toBe(true);
    }

    // 3. INVALID_CONFIG
    const resBadCfg = replaceQuizQuestion(
      frozenQuiz,
      QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
      frozenMcqRep,
      {
        config: {
          ...uniformMixedQuizConfigFixture,
          sourceReferences: [],
        } as unknown as QuizGenerationConfig,
      },
    );
    expect(resBadCfg.ok).toBe(false);
    if (!resBadCfg.ok) {
      expect(resBadCfg.issues.some((i) => i.code === "INVALID_CONFIG")).toBe(true);
    }

    // 4. INVALID_TARGET_ID
    const resBadTarget = replaceQuizQuestion(frozenQuiz, "not-a-uuid", frozenMcqRep);
    expect(resBadTarget.ok).toBe(false);
    if (!resBadTarget.ok) {
      expect(resBadTarget.issues.some((i) => i.code === "INVALID_TARGET_ID")).toBe(true);
    }

    // 5. TARGET_NOT_FOUND
    const resNotFound = replaceQuizQuestion(
      frozenQuiz,
      QUIZ_FIXTURE_IDS.extra.unknownId,
      frozenMcqRep,
    );
    expect(resNotFound.ok).toBe(false);
    if (!resNotFound.ok) {
      expect(resNotFound.issues.some((i) => i.code === "TARGET_NOT_FOUND")).toBe(true);
    }

    // 6. TARGET_NOT_QUESTION (quiz root & MCQ option)
    for (const nonQuestionId of [
      QUIZ_FIXTURE_IDS.conformingUniform.quizId,
      QUIZ_FIXTURE_IDS.conformingUniform.qMcqOpt1Id,
    ]) {
      const resNotQ = replaceQuizQuestion(frozenQuiz, nonQuestionId, frozenMcqRep);
      expect(resNotQ.ok).toBe(false);
      if (!resNotQ.ok) {
        expect(resNotQ.issues.some((i) => i.code === "TARGET_NOT_QUESTION")).toBe(true);
      }
    }

    // 7. IDENTITY_MISMATCH
    const resIdMismatch = replaceQuizQuestion(
      frozenQuiz,
      QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
      { ...scenarioLMcqReplacementFixture, id: QUIZ_FIXTURE_IDS.extra.extraQId },
    );
    expect(resIdMismatch.ok).toBe(false);
    if (!resIdMismatch.ok) {
      expect(resIdMismatch.issues.some((i) => i.code === "IDENTITY_MISMATCH")).toBe(true);
    }

    // 8. QUESTION_KIND_MISMATCH (MCQ -> TrueFalse)
    const resKindMismatch = replaceQuizQuestion(
      frozenQuiz,
      QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
      { ...scenarioLTrueFalseReplacementFixture, id: QUIZ_FIXTURE_IDS.conformingUniform.qMcqId },
    );
    expect(resKindMismatch.ok).toBe(false);
    if (!resKindMismatch.ok) {
      expect(resKindMismatch.issues.some((i) => i.code === "QUESTION_KIND_MISMATCH")).toBe(true);
    }

    // 9. ANSWER_MODE_MISMATCH (both directions: exact -> modelAnswer and modelAnswer -> exact)
    const exactToModel: QuizShortAnswerQuestion = {
      ...scenarioLModelShortAnswerReplacementFixture,
      id: QUIZ_FIXTURE_IDS.conformingUniform.qExactSaId,
    };
    const resMode1 = replaceQuizQuestion(
      frozenQuiz,
      QUIZ_FIXTURE_IDS.conformingUniform.qExactSaId,
      exactToModel,
    );
    expect(resMode1.ok).toBe(false);
    if (!resMode1.ok) {
      expect(resMode1.issues.some((i) => i.code === "ANSWER_MODE_MISMATCH")).toBe(true);
    }

    const modelToExact: QuizShortAnswerQuestion = {
      ...scenarioLExactShortAnswerReplacementFixture,
      id: QUIZ_FIXTURE_IDS.conformingUniform.qModelSaId,
    };
    const resMode2 = replaceQuizQuestion(
      frozenQuiz,
      QUIZ_FIXTURE_IDS.conformingUniform.qModelSaId,
      modelToExact,
    );
    expect(resMode2.ok).toBe(false);
    if (!resMode2.ok) {
      expect(resMode2.issues.some((i) => i.code === "ANSWER_MODE_MISMATCH")).toBe(true);
    }

    // 10. MARKS_MISMATCH
    const resMarksMismatch = replaceQuizQuestion(
      frozenQuiz,
      QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
      { ...scenarioLMcqReplacementFixture, marksHundredths: 200 },
    );
    expect(resMarksMismatch.ok).toBe(false);
    if (!resMarksMismatch.ok) {
      expect(resMarksMismatch.issues.some((i) => i.code === "MARKS_MISMATCH")).toBe(true);
    }

    // 11. INVALID_RESULT (replacement MCQ option collides with unrelated question ID & unrelated MCQ option ID)
    const collidingOptionRep = structuredClone(scenarioLMcqReplacementFixture);
    collidingOptionRep.options[1]!.id = QUIZ_FIXTURE_IDS.conformingUniform.qTfId.toUpperCase();
    const resInvalidResult = replaceQuizQuestion(
      frozenQuiz,
      QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
      collidingOptionRep,
    );
    expect(resInvalidResult.ok).toBe(false);
    if (!resInvalidResult.ok) {
      expect(resInvalidResult.issues.some((i) => i.code === "INVALID_RESULT")).toBe(true);
    }

    // Also option collision across two distinct MCQs
    const frozenA = deepFreeze(structuredClone(scenarioAQuizFixture));
    const q1CollidingWithQ2Opt = structuredClone(
      scenarioAQuizFixture.questions[0] as QuizMcqQuestion,
    );
    q1CollidingWithQ2Opt.options[0]!.id = QUIZ_FIXTURE_IDS.scenarioA.q2Opt1Id.toUpperCase();
    const resOptCrossCollision = replaceQuizQuestion(
      frozenA,
      QUIZ_FIXTURE_IDS.scenarioA.q1Id,
      q1CollidingWithQ2Opt,
    );
    expect(resOptCrossCollision.ok).toBe(false);
    if (!resOptCrossCollision.ok) {
      expect(resOptCrossCollision.issues.some((i) => i.code === "INVALID_RESULT")).toBe(true);
    }

    // 12. CONFIG_NONCONFORMITY (disallowed cognitiveLevel with config, yet allowed without config)
    const disallowedCogRep: QuizMcqQuestion = {
      ...structuredClone(scenarioLMcqReplacementFixture),
      cognitiveLevel: "create", // not in uniformMixedQuizConfigFixture.cognitiveLevels
    };
    expect(
      replaceQuizQuestion(frozenQuiz, QUIZ_FIXTURE_IDS.conformingUniform.qMcqId, disallowedCogRep)
        .ok,
    ).toBe(true);

    const resCfgFail = replaceQuizQuestion(
      frozenQuiz,
      QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
      disallowedCogRep,
      { config: uniformMixedQuizConfigFixture },
    );
    expect(resCfgFail.ok).toBe(false);
    if (!resCfgFail.ok) {
      expect(resCfgFail.issues.some((i) => i.code === "CONFIG_NONCONFORMITY")).toBe(true);
    }

    // Unrelated pre-existing nonconformity rejected when config supplied
    const preNonconformingQuiz = deepFreeze(
      structuredClone(scenarioKPostGenerationEditedQuizFixture),
    );
    const validFibRep = {
      ...structuredClone(scenarioLFillInBlankReplacementFixture),
      id: QUIZ_FIXTURE_IDS.conformingUniform.qFibId,
    };
    const resPreExistingFail = replaceQuizQuestion(
      preNonconformingQuiz,
      QUIZ_FIXTURE_IDS.conformingUniform.qFibId,
      validFibRep,
      { config: uniformMixedQuizConfigFixture },
    );
    expect(resPreExistingFail.ok).toBe(false);
    if (!resPreExistingFail.ok) {
      expect(resPreExistingFail.issues.some((i) => i.code === "CONFIG_NONCONFORMITY")).toBe(true);
    }

    // All frozen inputs remain strictly equal to pre-call snapshots after every failed attempt
    expect(frozenQuiz).toStrictEqual(conformingUniformMixedQuizFixture);
    expect(frozenMcqRep).toStrictEqual(scenarioLMcqReplacementFixture);
  });
});

describe("Public @paperforge/shared runtime export surface (prior 81 exports) and Zod 4.6.7 JSON Schema probe", () => {
  it("preserves all 81 runtime exports through PF-02.5 (66 prior + 12 quiz schemas + 3 utilities)", () => {
    const expectedPrior81RuntimeExports = [
      // Infrastructure (5)
      "ApiErrorCodeSchema",
      "ApiErrorResponseSchema",
      "EchoRequestSchema",
      "EchoResponseSchema",
      "HealthResponseSchema",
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
      // PortableContent PF-02.3 (11)
      "BlockMathSchema",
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
      // Assessment foundation & mark utilities PF-02.3 (10)
      "AssessmentBaseSchema",
      "CognitiveLevelSchema",
      "DifficultyLevelSchema",
      "GradedQuestionBaseSchema",
      "MARK_UNITS_PER_MARK",
      "MarkUnitsSchema",
      "QuestionBaseSchema",
      "SourceReferenceListSchema",
      "formatMarkUnits",
      "parseMarkUnits",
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
      "calculateExamBlueprintMarks",
      "checkExamBlueprintConformity",
      "replaceExamLeafQuestion",
      // Quiz schemas PF-02.5 (12)
      "QuizQuestionKindSchema",
      "QuizGenerationConfigSchema",
      "QuizTextMatchingPolicySchema",
      "QuizMcqOptionSchema",
      "QuizMcqQuestionSchema",
      "QuizTrueFalseQuestionSchema",
      "QuizFillInBlankPromptSchema",
      "QuizFillInBlankQuestionSchema",
      "QuizShortAnswerResponseSchema",
      "QuizShortAnswerQuestionSchema",
      "QuizQuestionSchema",
      "QuizAssessmentSchema",
      // Quiz utilities PF-02.5 (3)
      "calculateQuizAssessmentMarks",
      "checkQuizGenerationConformity",
      "replaceQuizQuestion",
    ].sort();

    expect(Object.keys(SharedExports)).toEqual(
      expect.arrayContaining(expectedPrior81RuntimeExports),
    );
    expect(expectedPrior81RuntimeExports).toHaveLength(81);
    // Explicitly confirm internal helpers are NOT exported
    expect("QuizQuestionBaseSchema" in SharedExports).toBe(false);
  });

  it("emits acyclic JSON Schema via z.toJSONSchema() for QuizGenerationConfigSchema, QuizQuestionSchema, and QuizAssessmentSchema", () => {
    // Note: Acyclic JSON Schema proves structural serializability only; it does NOT encode custom
    // BigInt, identity, or exact-text duplicate refinements and does NOT prove live Gemini compatibility.
    for (const schema of [QuizGenerationConfigSchema, QuizQuestionSchema, QuizAssessmentSchema]) {
      const jsonSchema = z.toJSONSchema(schema);
      const serialized = JSON.stringify(jsonSchema);
      expect(jsonSchema).toBeTypeOf("object");
      expect(serialized).not.toContain('"$ref"');
    }
  });
});
