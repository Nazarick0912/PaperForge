import { describe, expect, it } from "vitest";
import {
  QuizFillInBlankPromptSchema,
  QuizFillInBlankQuestionSchema,
  QuizMcqOptionSchema,
  QuizMcqQuestionSchema,
  QuizQuestionSchema,
  QuizShortAnswerQuestionSchema,
  QuizShortAnswerResponseSchema,
  QuizTextMatchingPolicySchema,
  QuizTrueFalseQuestionSchema,
  type QuizFillInBlankQuestion,
  type QuizMcqQuestion,
  type QuizShortAnswerQuestion,
  type QuizTextMatchingPolicy,
  type QuizTrueFalseQuestion,
} from "../src/index.js";
import { plainTextContentFixture } from "./fixtures/assessments/index.js";
import {
  QUIZ_FIXTURE_IDS,
  scenarioAQuizFixture,
  scenarioCTrueFalseQuizFixture,
  scenarioDSingleBlankQuizFixture,
  scenarioEMultiBlankQuizFixture,
  scenarioFModelAnswerQuizFixture,
  scenarioGMixedCanonicalQuizFixture,
} from "./fixtures/quizzes/index.js";

describe("QuizMcqOptionSchema and QuizMcqQuestionSchema", () => {
  const baseMcq = scenarioAQuizFixture.questions[0] as QuizMcqQuestion;

  it("accepts 2, 3, 4, and 5 options, case-equivalent correctOptionId, and preserves original spelling", () => {
    // 4 options (fixture default)
    expect(QuizMcqQuestionSchema.safeParse(baseMcq).success).toBe(true);

    // 2 options
    const twoOptions: QuizMcqQuestion = {
      ...baseMcq,
      options: baseMcq.options.slice(0, 2),
      correctOptionId: baseMcq.options[1]!.id.toUpperCase(),
    };
    expect(twoOptions.correctOptionId).not.toBe(baseMcq.options[1]!.id);
    const parsedTwo = QuizMcqQuestionSchema.safeParse(twoOptions);
    expect(parsedTwo.success).toBe(true);
    if (parsedTwo.success) {
      expect(parsedTwo.data.correctOptionId).toBe(twoOptions.correctOptionId);
    }

    // 3 options (valid distractor removal)
    expect(
      QuizMcqQuestionSchema.safeParse({
        ...baseMcq,
        options: baseMcq.options.slice(0, 3),
      }).success,
    ).toBe(true);

    // 5 options
    expect(
      QuizMcqQuestionSchema.safeParse({
        ...baseMcq,
        options: [
          ...baseMcq.options,
          { id: QUIZ_FIXTURE_IDS.extra.extraOpt1Id, content: plainTextContentFixture },
        ],
      }).success,
    ).toBe(true);
  });

  it("rejects fewer than 2 options, missing/nonexistent/foreign correctOptionId, duplicate or owning-question option IDs, and multi-correct fields", () => {
    // Fewer than 2 options (1 or 0)
    expect(
      QuizMcqQuestionSchema.safeParse({
        ...baseMcq,
        options: [baseMcq.options[1]!],
      }).success,
    ).toBe(false);
    expect(QuizMcqQuestionSchema.safeParse({ ...baseMcq, options: [] }).success).toBe(false);

    // Missing / nonexistent / foreign correctOptionId
    const withoutCorrect: Record<string, unknown> = { ...baseMcq };
    delete withoutCorrect.correctOptionId;
    expect(QuizMcqQuestionSchema.safeParse(withoutCorrect).success).toBe(false);

    expect(
      QuizMcqQuestionSchema.safeParse({
        ...baseMcq,
        correctOptionId: QUIZ_FIXTURE_IDS.extra.unknownId,
      }).success,
    ).toBe(false);

    // Foreign option ID from Q2
    expect(
      QuizMcqQuestionSchema.safeParse({
        ...baseMcq,
        correctOptionId: QUIZ_FIXTURE_IDS.scenarioA.q2Opt1Id,
      }).success,
    ).toBe(false);

    // Removing the correct option fails validation
    expect(
      QuizMcqQuestionSchema.safeParse({
        ...baseMcq,
        options: [baseMcq.options[0]!, baseMcq.options[2]!, baseMcq.options[3]!],
      }).success,
    ).toBe(false);

    // Case-variant duplicate option IDs rejected
    const upperOpt1 = baseMcq.options[0]!.id.toUpperCase();
    expect(upperOpt1).not.toBe(baseMcq.options[0]!.id);
    const dupOpt = QuizMcqQuestionSchema.safeParse({
      ...baseMcq,
      options: [
        baseMcq.options[0]!,
        { ...baseMcq.options[1]!, id: upperOpt1 },
        baseMcq.options[2]!,
      ],
    });
    expect(dupOpt.success).toBe(false);
    if (!dupOpt.success) {
      expect(dupOpt.error.issues.some((i) => i.path.join(".") === "options.1.id")).toBe(true);
    }

    // Option ID equal to owning question ID rejected
    expect(
      QuizMcqQuestionSchema.safeParse({
        ...baseMcq,
        options: [{ ...baseMcq.options[0]!, id: baseMcq.id.toUpperCase() }, baseMcq.options[1]!],
      }).success,
    ).toBe(false);

    // Unsupported multi-correct or label/selection fields rejected
    expect(
      QuizMcqQuestionSchema.safeParse({
        ...baseMcq,
        correctOptionIds: [baseMcq.correctOptionId],
      }).success,
    ).toBe(false);
    expect(
      QuizMcqOptionSchema.safeParse({
        ...baseMcq.options[0]!,
        label: "A",
      }).success,
    ).toBe(false);
    expect(
      QuizMcqOptionSchema.safeParse({
        id: baseMcq.options[0]!.id,
        content: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "   " }] }] },
      }).success,
    ).toBe(false);
  });
});

describe("QuizTrueFalseQuestionSchema", () => {
  const baseTf = scenarioCTrueFalseQuizFixture.questions[0] as QuizTrueFalseQuestion;

  it("accepts strict true and false boolean answers", () => {
    expect(QuizTrueFalseQuestionSchema.safeParse(baseTf).success).toBe(true);
    expect(QuizTrueFalseQuestionSchema.safeParse({ ...baseTf, correctAnswer: true }).success).toBe(
      true,
    );
  });

  it("rejects coercible string/number/null answers, option arrays, missing explanation, and unknown keys", () => {
    for (const badAnswer of ["true", "false", 1, 0, null, undefined]) {
      expect(
        QuizTrueFalseQuestionSchema.safeParse({ ...baseTf, correctAnswer: badAnswer }).success,
      ).toBe(false);
    }

    expect(QuizTrueFalseQuestionSchema.safeParse({ ...baseTf, options: [] }).success).toBe(false);

    const noExplanation: Record<string, unknown> = { ...baseTf };
    delete noExplanation.explanation;
    expect(QuizTrueFalseQuestionSchema.safeParse(noExplanation).success).toBe(false);

    expect(
      QuizTrueFalseQuestionSchema.safeParse({
        ...baseTf,
        prompt: { blocks: [] },
      }).success,
    ).toBe(false);
  });
});

describe("QuizFillInBlankPromptSchema and QuizFillInBlankQuestionSchema", () => {
  const baseFib = scenarioDSingleBlankQuizFixture.questions[0] as QuizFillInBlankQuestion;

  it("supports leading, middle, trailing, math-only, and contextual single blanks while treating underscores/tokens as ordinary text", () => {
    // Middle blank (Scenario D) and contextual multi-alternative blank (Scenario E)
    expect(QuizFillInBlankQuestionSchema.safeParse(baseFib).success).toBe(true);
    expect(
      QuizFillInBlankQuestionSchema.safeParse(scenarioEMultiBlankQuizFixture.questions[0]).success,
    ).toBe(true);

    // Leading blank
    expect(
      QuizFillInBlankPromptSchema.safeParse({
        before: [],
        after: [{ type: "text", text: " is a FIFO data structure." }],
      }).success,
    ).toBe(true);

    // Trailing blank
    expect(
      QuizFillInBlankPromptSchema.safeParse({
        before: [{ type: "text", text: "A FIFO data structure is called a " }],
        after: [],
      }).success,
    ).toBe(true);

    // Math-only surrounding content
    expect(
      QuizFillInBlankPromptSchema.safeParse({
        before: [{ type: "inlineMath", latex: "\\frac{d}{dx}(x^2) =" }],
        after: [],
      }).success,
    ).toBe(true);

    // Literal underscores and {{blank}} remain ordinary text (still one structural blank)
    const literalTokenBlank = QuizFillInBlankPromptSchema.safeParse({
      before: [{ type: "text", text: "In Python, __init__ and {{blank}} precede " }],
      after: [{ type: "text", text: " _____." }],
    });
    expect(literalTokenBlank.success).toBe(true);
  });

  it("rejects empty or whitespace-only blank sentences (even with context), normal prompt field, and missing arrays", () => {
    expect(QuizFillInBlankPromptSchema.safeParse({ before: [], after: [] }).success).toBe(false);
    expect(
      QuizFillInBlankPromptSchema.safeParse({
        before: [{ type: "text", text: "   " }],
        after: [{ type: "text", text: "\t\n" }],
      }).success,
    ).toBe(false);
    expect(QuizFillInBlankPromptSchema.safeParse({ before: [] }).success).toBe(false);

    // Context-only blank without meaningful surrounding inlines is rejected
    expect(
      QuizFillInBlankQuestionSchema.safeParse({
        ...baseFib,
        context: plainTextContentFixture,
        blankSentence: { before: [], after: [] },
      }).success,
    ).toBe(false);

    // Normal prompt field forbidden alongside blankSentence
    expect(
      QuizFillInBlankQuestionSchema.safeParse({
        ...baseFib,
        prompt: plainTextContentFixture,
      }).success,
    ).toBe(false);

    // Unsupported explicit blank inline node rejected
    expect(
      QuizFillInBlankPromptSchema.safeParse({
        before: [{ type: "blank" }],
        after: [{ type: "text", text: " text" }],
      }).success,
    ).toBe(false);
  });
});

describe("QuizTextMatchingPolicySchema and exact-text answer semantics", () => {
  const baseFib = scenarioDSingleBlankQuizFixture.questions[0] as QuizFillInBlankQuestion;
  const baseExactSa = scenarioGMixedCanonicalQuizFixture.questions[3] as QuizShortAnswerQuestion;

  it("enforces strict boolean fields on QuizTextMatchingPolicySchema", () => {
    expect(
      QuizTextMatchingPolicySchema.safeParse({ caseSensitive: false, trimWhitespace: true })
        .success,
    ).toBe(true);
    expect(
      QuizTextMatchingPolicySchema.safeParse({ caseSensitive: "false", trimWhitespace: true })
        .success,
    ).toBe(false);
    expect(
      QuizTextMatchingPolicySchema.safeParse({ caseSensitive: 0, trimWhitespace: 1 }).success,
    ).toBe(false);
    expect(QuizTextMatchingPolicySchema.safeParse({ caseSensitive: false }).success).toBe(false);
  });

  const policyCases: ReadonlyArray<readonly [string, string[], QuizTextMatchingPolicy, boolean]> = [
    [
      "identical duplicates rejected",
      ["Queue", "Queue"],
      { caseSensitive: true, trimWhitespace: false },
      false,
    ],
    [
      "case-only duplicate rejected when case-insensitive",
      ["Queue", "queue"],
      { caseSensitive: false, trimWhitespace: true },
      false,
    ],
    [
      "case-only variants accepted when case-sensitive",
      ["Queue", "queue"],
      { caseSensitive: true, trimWhitespace: true },
      true,
    ],
    [
      "surrounding whitespace duplicate rejected when trim enabled",
      ["Queue", " Queue "],
      { caseSensitive: true, trimWhitespace: true },
      false,
    ],
    [
      "surrounding whitespace variants accepted when trim disabled",
      ["Queue", " Queue "],
      { caseSensitive: true, trimWhitespace: false },
      true,
    ],
    [
      "case + trim combined duplicate rejected",
      ["  Queue ", "queue"],
      { caseSensitive: false, trimWhitespace: true },
      false,
    ],
    [
      "internal whitespace stays distinct (trim enabled)",
      ["binary tree", "binary  tree"],
      { caseSensitive: false, trimWhitespace: true },
      true,
    ],
    [
      "case-only duplicate rejected when case-insensitive and trim disabled",
      ["Queue", "queue"],
      { caseSensitive: false, trimWhitespace: false },
      false,
    ],
    [
      "surrounding whitespace variants accepted when case-insensitive and trim disabled",
      ["Queue", " queue "],
      { caseSensitive: false, trimWhitespace: false },
      true,
    ],
    [
      "internal whitespace stays distinct (trim disabled)",
      ["binary tree", "binary  tree"],
      { caseSensitive: false, trimWhitespace: false },
      true,
    ],
    [
      "literal asterisk and plain text are distinct",
      ["char*", "char"],
      { caseSensitive: false, trimWhitespace: true },
      true,
    ],
    [
      "literal backslash and braces preserved",
      ["\\frac{1}{2}", "1/2"],
      { caseSensitive: true, trimWhitespace: true },
      true,
    ],
    [
      "composed NFC vs decomposed NFD remain distinct under JS equality",
      ["caf\u00E9", "cafe\u0301"],
      { caseSensitive: false, trimWhitespace: true },
      true,
    ],
    [
      "non-ASCII JS toLowerCase duplicate rejected when case-insensitive",
      ["CAF\u00C9", "caf\u00E9"],
      { caseSensitive: false, trimWhitespace: true },
      false,
    ],
    ["empty answer rejected", [""], { caseSensitive: false, trimWhitespace: true }, false],
    [
      "whitespace-only answer rejected",
      ["   \t "],
      { caseSensitive: false, trimWhitespace: true },
      false,
    ],
    [
      "empty acceptedAnswers array rejected",
      [],
      { caseSensitive: false, trimWhitespace: true },
      false,
    ],
  ];

  it.each(policyCases)(
    "applies identical matching-policy semantics to fillInBlank and exact shortAnswer (%s)",
    (_label, acceptedAnswers, matchingPolicy, expectedSuccess) => {
      const fibResult = QuizFillInBlankQuestionSchema.safeParse({
        ...baseFib,
        acceptedAnswers,
        matchingPolicy,
      });
      expect(fibResult.success).toBe(expectedSuccess);
      if (expectedSuccess && fibResult.success) {
        // Original strings & ordering preserved verbatim
        expect(fibResult.data.acceptedAnswers).toEqual(acceptedAnswers);
      }

      const saResult = QuizShortAnswerQuestionSchema.safeParse({
        ...baseExactSa,
        answer: {
          mode: "exact",
          acceptedAnswers,
          matchingPolicy,
        },
      });
      expect(saResult.success).toBe(expectedSuccess);
      if (expectedSuccess && saResult.success && saResult.data.answer.mode === "exact") {
        expect(saResult.data.answer.acceptedAnswers).toEqual(acceptedAnswers);
      }
    },
  );
});

describe("QuizShortAnswerResponseSchema, QuizShortAnswerQuestionSchema, and QuizQuestionSchema", () => {
  const exactSa = scenarioGMixedCanonicalQuizFixture.questions[3] as QuizShortAnswerQuestion;
  const modelSa = scenarioFModelAnswerQuizFixture.questions[0] as QuizShortAnswerQuestion;

  it("accepts exact and modelAnswer short-answer modes and rejects mixed/invalid modes", () => {
    expect(QuizShortAnswerQuestionSchema.safeParse(exactSa).success).toBe(true);
    expect(QuizShortAnswerQuestionSchema.safeParse(modelSa).success).toBe(true);

    // Exact mode rejects modelAnswer / guidance
    expect(
      QuizShortAnswerResponseSchema.safeParse({
        mode: "exact",
        acceptedAnswers: ["stack"],
        matchingPolicy: { caseSensitive: false, trimWhitespace: true },
        modelAnswer: plainTextContentFixture,
      }).success,
    ).toBe(false);

    // Model-answer mode rejects acceptedAnswers / matchingPolicy / blank guidance
    expect(
      QuizShortAnswerResponseSchema.safeParse({
        mode: "modelAnswer",
        modelAnswer: plainTextContentFixture,
        acceptedAnswers: ["stack"],
      }).success,
    ).toBe(false);
    expect(
      QuizShortAnswerResponseSchema.safeParse({
        mode: "modelAnswer",
        modelAnswer: plainTextContentFixture,
        guidance: { blocks: [] },
      }).success,
    ).toBe(false);

    // Missing/unknown mode rejected
    expect(
      QuizShortAnswerResponseSchema.safeParse({ modelAnswer: plainTextContentFixture }).success,
    ).toBe(false);
    expect(
      QuizShortAnswerResponseSchema.safeParse({ mode: "fuzzy", acceptedAnswers: ["a"] }).success,
    ).toBe(false);
  });

  it("validates all four refined question variants inside QuizQuestionSchema discriminated union", () => {
    for (const q of scenarioGMixedCanonicalQuizFixture.questions) {
      expect(QuizQuestionSchema.safeParse(q).success).toBe(true);
    }

    // Exact-text duplicate check remains active through QuizQuestionSchema union
    const dupThroughUnion = QuizQuestionSchema.safeParse({
      ...exactSa,
      answer: {
        mode: "exact",
        acceptedAnswers: ["Stack", "stack"],
        matchingPolicy: { caseSensitive: false, trimWhitespace: true },
      },
    });
    expect(dupThroughUnion.success).toBe(false);

    // Incompatible variant fields rejected through union
    expect(
      QuizQuestionSchema.safeParse({
        ...scenarioCTrueFalseQuizFixture.questions[0]!,
        acceptedAnswers: ["false"],
      }).success,
    ).toBe(false);
  });

  it("handles malformed JSON-compatible inputs across question and nested schemas without throwing", () => {
    const malformedPayloads = [
      null,
      undefined,
      "bad",
      123,
      [],
      {},
      { kind: "mcq", options: null, correctOptionId: 42 },
      {
        kind: "fillInBlank",
        blankSentence: { before: "bad", after: null },
        acceptedAnswers: [123],
        matchingPolicy: null,
      },
      { kind: "shortAnswer", answer: { mode: "exact", acceptedAnswers: null, matchingPolicy: {} } },
    ];
    for (const payload of malformedPayloads) {
      for (const schema of [
        QuizQuestionSchema,
        QuizMcqOptionSchema,
        QuizFillInBlankPromptSchema,
        QuizTextMatchingPolicySchema,
        QuizShortAnswerResponseSchema,
      ]) {
        expect(() => schema.safeParse(payload)).not.toThrow();
        expect(schema.safeParse(payload).success).toBe(false);
      }
    }
  });
});
