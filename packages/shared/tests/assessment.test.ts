import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as SharedExports from "../src/index.js";
import {
  AssessmentBaseSchema,
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  GradedQuestionBaseSchema,
  MARK_UNITS_PER_MARK,
  MarkUnitsSchema,
  PortableContentSchema,
  QuestionBaseSchema,
  SourceReferenceListSchema,
  formatMarkUnits,
  parseMarkUnits,
  sourceReferenceResolves,
  type CognitiveLevel,
  type DifficultyLevel,
  type MarkUnits,
} from "../src/index.js";
import {
  ASSESSMENT_FIXTURE_IDS,
  annotatedGradedQuestionFixture,
  invalidSourceReferenceListExamples,
  mathOnlyContentFixture,
  minimalGradedQuestionFixture,
  plainTextContentFixture,
  sourcedAssessmentFixture,
  ungradedQuestionFixture,
  validAssessmentFixtures,
  validGradedQuestionFixtures,
  validSourceReferenceListFixtures,
  wholeMarkQuestionFixture,
} from "./fixtures/assessments/index.js";
import {
  FIXTURE_IDS,
  readableDocxFixture,
  readablePdfFixture,
} from "./fixtures/source-documents/index.js";

const WHITESPACE_ONLY_SAMPLES: ReadonlyArray<readonly [string, string]> = [
  ["empty string", ""],
  ["single space", " "],
  ["tabs and newlines", "  \t\r\n  "],
  ["unicode whitespace", "\u00A0\u2003\uFEFF"],
];

describe("MarkUnitsSchema and MARK_UNITS_PER_MARK", () => {
  it("exports MARK_UNITS_PER_MARK equal to 100", () => {
    expect(MARK_UNITS_PER_MARK).toBe(100);
  });

  it.each<MarkUnits>([1, 25, 50, 100, 250, 275, 500, 10000, Number.MAX_SAFE_INTEGER])(
    "accepts valid positive safe integer mark units (%d)",
    (units) => {
      const result = MarkUnitsSchema.safeParse(units);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toBe(units);
      }
    },
  );

  it.each<unknown>([
    0,
    -0,
    -1,
    -500,
    0.5,
    2.75,
    Number.MAX_SAFE_INTEGER + 1,
    1e20,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    "100",
    "2.5",
    true,
    null,
    undefined,
  ])("rejects invalid mark units (%j) without coercion", (invalidUnits) => {
    expect(MarkUnitsSchema.safeParse(invalidUnits).success).toBe(false);
  });
});

describe("parseMarkUnits and formatMarkUnits", () => {
  it.each<readonly [string, MarkUnits]>([
    ["1", 100],
    ["2.5", 250],
    ["2.50", 250],
    ["0.01", 1],
    ["0.1", 10],
    ["0.10", 10],
    ["0.25", 25],
    ["0.5", 50],
    ["5", 500],
    ["100", 10000],
    ["0002.75", 275],
    ["0000000000000000000000002.75", 275],
    ["90071992547409", 9007199254740900],
    ["90071992547409.01", 9007199254740901],
    ["90071992547409.9", 9007199254740990],
    ["90071992547409.90", 9007199254740990],
    ["90071992547409.91", 9007199254740991],
  ])("parses valid decimal mark string %j into exact integer hundredths %d", (input, expected) => {
    expect(parseMarkUnits(input)).toBe(expected);
  });

  it.each<string>([
    "",
    "0",
    "0.0",
    "0.00",
    "0000.00",
    "2.755",
    "0.001",
    "-5",
    "+5",
    "-0.5",
    "+0.5",
    "1e2",
    "1E2",
    " 2.5",
    "2.5 ",
    " 2.5 ",
    "\t1",
    "1.",
    ".5",
    "1..5",
    "1,000",
    "1_000",
    "1\n",
    "1\r",
    "1\r\n",
    "\n1",
    "1\u2028",
    "1\u2029",
    "NaN",
    "Infinity",
    "abc",
    "90071992547409.92",
    "90071992547409.99",
    "90071992547410",
    "90071992547410.00",
    "9".repeat(50_000),
  ])("returns null for invalid or overflowing mark input %j", (invalidInput) => {
    expect(parseMarkUnits(invalidInput)).toBeNull();
  });

  it("returns null defensively if called with a non-string runtime value", () => {
    expect(parseMarkUnits(null as unknown as string)).toBeNull();
    expect(parseMarkUnits(100 as unknown as string)).toBeNull();
  });

  it.each<readonly [MarkUnits, string]>([
    [1, "0.01"],
    [10, "0.1"],
    [25, "0.25"],
    [50, "0.5"],
    [100, "1"],
    [250, "2.5"],
    [275, "2.75"],
    [500, "5"],
    [10000, "100"],
    [9007199254740900, "90071992547409"],
    [9007199254740901, "90071992547409.01"],
    [9007199254740990, "90071992547409.9"],
    [9007199254740991, "90071992547409.91"],
  ])("formats integer mark units %d into canonical string %j", (units, expected) => {
    expect(formatMarkUnits(units)).toBe(expected);
  });

  it.each<unknown>([
    0,
    -0,
    -1,
    -100,
    0.5,
    2.75,
    Number.MAX_SAFE_INTEGER + 1,
    1e20,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    "100",
    null,
    undefined,
  ])("throws RangeError when formatMarkUnits receives invalid units (%j)", (invalidUnits) => {
    expect(() => formatMarkUnits(invalidUnits as number)).toThrow(RangeError);
  });

  it("maintains exact parseMarkUnits(formatMarkUnits(units)) === units round-trip across representative and boundary values", () => {
    const representativeUnits: number[] = [
      1, 2, 5, 9, 10, 11, 19, 20, 25, 29, 30, 33, 50, 75, 99, 100, 101, 110, 115, 220, 230, 250,
      275, 330, 500, 999, 1000, 10000, 999999,
    ];

    for (let offset = 0; offset <= 250; offset += 1) {
      representativeUnits.push(Number.MAX_SAFE_INTEGER - offset);
    }

    for (const units of representativeUnits) {
      const formatted = formatMarkUnits(units);
      expect(formatted).not.toMatch(/e/i);
      expect(parseMarkUnits(formatted)).toBe(units);
    }
  });
});

describe("CognitiveLevelSchema and DifficultyLevelSchema", () => {
  const cognitiveLevels: readonly CognitiveLevel[] = [
    "remember",
    "understand",
    "apply",
    "analyze",
    "evaluate",
    "create",
  ];
  const difficultyLevels: readonly DifficultyLevel[] = ["easy", "medium", "hard"];

  it.each(cognitiveLevels)("accepts Bloom cognitive level %s", (level) => {
    expect(CognitiveLevelSchema.safeParse(level)).toEqual({ success: true, data: level });
  });

  it.each(["knowledge", "comprehension", "synthesis", "APPLY", "analyse", "", null, 1])(
    "rejects unsupported cognitive level (%j)",
    (invalid) => {
      expect(CognitiveLevelSchema.safeParse(invalid).success).toBe(false);
    },
  );

  it.each(difficultyLevels)("accepts difficulty level %s", (difficulty) => {
    expect(DifficultyLevelSchema.safeParse(difficulty)).toEqual({
      success: true,
      data: difficulty,
    });
  });

  it.each(["trivial", "moderate", "extreme", "EASY", "Medium", "", null, 2])(
    "rejects unsupported difficulty level (%j)",
    (invalid) => {
      expect(DifficultyLevelSchema.safeParse(invalid).success).toBe(false);
    },
  );

  it("allows independent combinations of cognitiveLevel, difficulty, and marksHundredths", () => {
    for (const cognitiveLevel of ["remember", "create"] as const) {
      for (const difficulty of ["easy", "hard"] as const) {
        for (const marksHundredths of [50, 2000] as const) {
          const parsed = GradedQuestionBaseSchema.safeParse({
            ...minimalGradedQuestionFixture,
            cognitiveLevel,
            difficulty,
            marksHundredths,
          });
          expect(parsed.success).toBe(true);
        }
      }
    }
  });
});

describe("SourceReferenceListSchema", () => {
  it.each(Object.entries(validSourceReferenceListFixtures))(
    "accepts valid reference list fixture (%s) and preserves ordering and casing",
    (_name, list) => {
      const result = SourceReferenceListSchema.safeParse(list);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(list);
      }
    },
  );

  it("preserves uppercase and mixed-case UUIDs when references are distinct", () => {
    const mixedList = [
      {
        documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId.toUpperCase(),
        segmentId: ASSESSMENT_FIXTURE_IDS.hexSources.segOneId,
      },
      {
        documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId.toLowerCase(),
        segmentId: ASSESSMENT_FIXTURE_IDS.hexSources.segTwoId.toUpperCase(),
      },
    ];

    expect(mixedList[0]?.documentId).not.toBe(mixedList[1]?.documentId);
    const result = SourceReferenceListSchema.safeParse(mixedList);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(mixedList);
    }
  });

  it("rejects duplicate document-level, segment-level, case-variant, and omitted-vs-undefined reference pairs at index path", () => {
    // Explicitly confirm the case-variant fixtures contain genuine hexadecimal letter differences
    expect(
      invalidSourceReferenceListExamples.caseVariantDuplicateDocumentLevel[0].documentId,
    ).not.toBe(invalidSourceReferenceListExamples.caseVariantDuplicateDocumentLevel[1].documentId);
    expect(
      invalidSourceReferenceListExamples.caseVariantDuplicateSegmentLevel[0].segmentId,
    ).not.toBe(invalidSourceReferenceListExamples.caseVariantDuplicateSegmentLevel[1].segmentId);

    for (const [, invalidList] of Object.entries(invalidSourceReferenceListExamples)) {
      const result = SourceReferenceListSchema.safeParse(invalidList);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path.join(".") === "1")).toBe(true);
      }
    }
  });

  it("rejects invalid nested SourceReference entries and extra provenance fields", () => {
    expect(SourceReferenceListSchema.safeParse([{ documentId: "not-a-uuid" }]).success).toBe(false);
    expect(
      SourceReferenceListSchema.safeParse([
        {
          documentId: FIXTURE_IDS.readablePdf.documentId,
          fileName: "DataStructures-Week03.pdf",
        },
      ]).success,
    ).toBe(false);
  });

  it("integrates cleanly with PF-02.2 sourceReferenceResolves against SourceDocument fixtures", () => {
    const parsed = AssessmentBaseSchema.parse(sourcedAssessmentFixture);

    expect(sourceReferenceResolves(parsed.sourceReferences[0]!, readablePdfFixture)).toBe(true);
    expect(sourceReferenceResolves(parsed.sourceReferences[1]!, readablePdfFixture)).toBe(true);
    expect(sourceReferenceResolves(parsed.sourceReferences[2]!, readableDocxFixture)).toBe(true);
    expect(sourceReferenceResolves(parsed.sourceReferences[2]!, readablePdfFixture)).toBe(false);
  });
});

describe("AssessmentBaseSchema", () => {
  it.each(validAssessmentFixtures)(
    "validates representative assessment fixture %s",
    (_name, fixture) => {
      const result = AssessmentBaseSchema.safeParse(fixture);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(fixture);
      }
    },
  );

  it("preserves exact accepted title text including leading/trailing whitespace", () => {
    const paddedTitle = "  CAT304 Final Examination — Draft (Sem 1)  ";
    const result = AssessmentBaseSchema.safeParse({
      id: ASSESSMENT_FIXTURE_IDS.assessments.unreferencedId,
      title: paddedTitle,
      sourceReferences: [],
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.title).toBe(paddedTitle);
    }
  });

  it.each(WHITESPACE_ONLY_SAMPLES)(
    "rejects empty or whitespace-only assessment title (%s)",
    (_label, title) => {
      expect(
        AssessmentBaseSchema.safeParse({
          id: ASSESSMENT_FIXTURE_IDS.assessments.unreferencedId,
          title,
          sourceReferences: [],
        }).success,
      ).toBe(false);
    },
  );

  it.each<[string, unknown]>([
    [
      "invalid UUID v1 id",
      {
        id: "550e8400-e29b-11d4-a716-446655440000",
        title: "Valid Title",
        sourceReferences: [],
      },
    ],
    [
      "missing sourceReferences",
      {
        id: ASSESSMENT_FIXTURE_IDS.assessments.unreferencedId,
        title: "Valid Title",
      },
    ],
    [
      "duplicate sourceReferences",
      {
        id: ASSESSMENT_FIXTURE_IDS.assessments.unreferencedId,
        title: "Valid Title",
        sourceReferences: invalidSourceReferenceListExamples.caseVariantDuplicateSegmentLevel,
      },
    ],
    ["premature kind discriminator", { ...sourcedAssessmentFixture, kind: "exam" }],
    ["premature sections array", { ...sourcedAssessmentFixture, sections: [] }],
    ["premature questions array", { ...sourcedAssessmentFixture, questions: [] }],
    ["approval status field", { ...sourcedAssessmentFixture, status: "approved" }],
    ["createdAt timestamp", { ...sourcedAssessmentFixture, createdAt: "2026-11-30T00:00:00Z" }],
    ["revision number", { ...sourcedAssessmentFixture, revision: 1 }],
    ["ownerId field", { ...sourcedAssessmentFixture, ownerId: "user-1" }],
    ["totalMarksHundredths field", { ...sourcedAssessmentFixture, totalMarksHundredths: 10000 }],
    [
      "blueprintId field",
      { ...sourcedAssessmentFixture, blueprintId: "c1000000-0000-4a00-8a00-000000000001" },
    ],
  ])("rejects invalid or out-of-scope AssessmentBase payload (%s)", (_label, payload) => {
    expect(AssessmentBaseSchema.safeParse(payload).success).toBe(false);
  });
});

describe("QuestionBaseSchema", () => {
  it("validates Fixture N (ungraded question), math-only prompts, and optional metadata combinations", () => {
    const fixtureResult = QuestionBaseSchema.safeParse(ungradedQuestionFixture);
    expect(fixtureResult.success).toBe(true);
    if (fixtureResult.success) {
      expect(fixtureResult.data).toEqual(ungradedQuestionFixture);
    }

    const mathPromptQuestion = QuestionBaseSchema.safeParse({
      id: ASSESSMENT_FIXTURE_IDS.questions.ungradedId,
      prompt: mathOnlyContentFixture,
      sourceReferences: [],
      difficulty: "easy",
    });
    expect(mathPromptQuestion.success).toBe(true);
  });

  it("strictly rejects marksHundredths and ambiguous marks on QuestionBaseSchema", () => {
    expect(
      QuestionBaseSchema.safeParse({
        ...ungradedQuestionFixture,
        marksHundredths: 100,
      }).success,
    ).toBe(false);

    expect(
      QuestionBaseSchema.safeParse({
        ...ungradedQuestionFixture,
        marks: 1,
      }).success,
    ).toBe(false);
  });

  it.each<[string, unknown]>([
    ["invalid UUID", { ...ungradedQuestionFixture, id: "00000000-0000-0000-0000-000000000000" }],
    ["empty prompt blocks", { ...ungradedQuestionFixture, prompt: { blocks: [] } }],
    [
      "whitespace-only prompt paragraph",
      {
        ...ungradedQuestionFixture,
        prompt: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "   " }] }] },
      },
    ],
    [
      "missing sourceReferences",
      {
        id: ungradedQuestionFixture.id,
        prompt: ungradedQuestionFixture.prompt,
      },
    ],
    [
      "duplicate sourceReferences",
      {
        ...ungradedQuestionFixture,
        sourceReferences: invalidSourceReferenceListExamples.duplicateDocumentLevel,
      },
    ],
    ["answer field", { ...ungradedQuestionFixture, answer: "True" }],
    ["markingCriteria field", { ...ungradedQuestionFixture, markingCriteria: [] }],
    ["rubric field", { ...ungradedQuestionFixture, rubric: {} }],
    ["options field", { ...ungradedQuestionFixture, options: [] }],
    ["questionType discriminator", { ...ungradedQuestionFixture, questionType: "mcq" }],
    ["subquestions array", { ...ungradedQuestionFixture, subquestions: [] }],
    ["sectionId field", { ...ungradedQuestionFixture, sectionId: "sec-1" }],
    ["questionNumber display field", { ...ungradedQuestionFixture, questionNumber: "Q1" }],
    ["transient editorState field", { ...ungradedQuestionFixture, editorState: {} }],
  ])("rejects invalid or specialized QuestionBase field (%s)", (_label, payload) => {
    expect(QuestionBaseSchema.safeParse(payload).success).toBe(false);
  });
});

describe("GradedQuestionBaseSchema", () => {
  it.each(validGradedQuestionFixtures)(
    "validates representative graded question fixture %s",
    (_name, fixture) => {
      const result = GradedQuestionBaseSchema.safeParse(fixture);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(fixture);
      }
    },
  );

  it("requires positive safe integer marksHundredths and rejects missing or ambiguous mark fields", () => {
    expect(GradedQuestionBaseSchema.safeParse(ungradedQuestionFixture).success).toBe(false);
    expect(
      GradedQuestionBaseSchema.safeParse({ ...ungradedQuestionFixture, marks: 5 }).success,
    ).toBe(false);
    expect(
      GradedQuestionBaseSchema.safeParse({ ...wholeMarkQuestionFixture, marksHundredths: 0 })
        .success,
    ).toBe(false);
    expect(
      GradedQuestionBaseSchema.safeParse({ ...wholeMarkQuestionFixture, marksHundredths: 2.5 })
        .success,
    ).toBe(false);
    expect(
      GradedQuestionBaseSchema.safeParse({ ...wholeMarkQuestionFixture, marksHundredths: -100 })
        .success,
    ).toBe(false);
  });

  it("preserves all inherited QuestionBase validations (nested prompt, duplicate references, strictness)", () => {
    const duplicateRefs = GradedQuestionBaseSchema.safeParse({
      ...annotatedGradedQuestionFixture,
      sourceReferences: invalidSourceReferenceListExamples.caseVariantDuplicateSegmentLevel,
    });
    expect(duplicateRefs.success).toBe(false);
    if (!duplicateRefs.success) {
      expect(
        duplicateRefs.error.issues.some((issue) => issue.path.join(".") === "sourceReferences.1"),
      ).toBe(true);
    }

    const invalidNestedPrompt = GradedQuestionBaseSchema.safeParse({
      ...annotatedGradedQuestionFixture,
      prompt: {
        blocks: [
          {
            type: "paragraph",
            inlines: [{ type: "text", text: "Duplicate marks", marks: ["bold", "bold"] }],
          },
        ],
      },
    });
    expect(invalidNestedPrompt.success).toBe(false);

    const extraField = GradedQuestionBaseSchema.safeParse({
      ...annotatedGradedQuestionFixture,
      questionNumber: "2(a)",
    });
    expect(extraField.success).toBe(false);
  });
});

describe("Future PF-02.4 / PF-02.5 schema composition compatibility (test-local only)", () => {
  const TestExamSubquestionSchema = GradedQuestionBaseSchema.extend({
    modelAnswer: PortableContentSchema,
  });

  const TestExamContainerQuestionSchema = QuestionBaseSchema.extend({
    subquestions: z.array(TestExamSubquestionSchema).min(1),
  });

  const TestQuizMcqOptionSchema = z.strictObject({
    id: z.uuid({ version: "v4" }),
    content: PortableContentSchema,
  });

  const TestQuizQuestionSchema = GradedQuestionBaseSchema.extend({
    questionType: z.literal("mcq"),
    options: z.array(TestQuizMcqOptionSchema).min(2),
    correctOptionId: z.uuid({ version: "v4" }),
    explanation: PortableContentSchema,
  });

  const TestExamAssessmentSchema = AssessmentBaseSchema.extend({
    kind: z.literal("exam"),
    questions: z.array(TestExamContainerQuestionSchema).min(1),
  });

  const TestQuizAssessmentSchema = AssessmentBaseSchema.extend({
    kind: z.literal("quiz"),
    questions: z.array(TestQuizQuestionSchema).min(1),
  });

  const TestAssessmentUnionSchema = z.discriminatedUnion("kind", [
    TestExamAssessmentSchema,
    TestQuizAssessmentSchema,
  ]);

  it("composes ungraded exam containers, graded subquestions, graded quiz items, and discriminated assessment variants cleanly", () => {
    const examPayload = {
      ...sourcedAssessmentFixture,
      kind: "exam" as const,
      questions: [
        {
          ...ungradedQuestionFixture,
          subquestions: [
            {
              ...wholeMarkQuestionFixture,
              modelAnswer: plainTextContentFixture,
            },
          ],
        },
      ],
    };

    const opt1Id = "c1000000-0000-4a00-8a00-000000000001";
    const opt2Id = "c2000000-0000-4b00-9b00-000000000002";
    const quizPayload = {
      ...sourcedAssessmentFixture,
      kind: "quiz" as const,
      questions: [
        {
          ...minimalGradedQuestionFixture,
          questionType: "mcq" as const,
          options: [
            { id: opt1Id, content: plainTextContentFixture },
            { id: opt2Id, content: mathOnlyContentFixture },
          ],
          correctOptionId: opt1Id,
          explanation: plainTextContentFixture,
        },
      ],
    };

    expect(TestAssessmentUnionSchema.safeParse(examPayload).success).toBe(true);
    expect(TestAssessmentUnionSchema.safeParse(quizPayload).success).toBe(true);

    // Reject marksHundredths on ungraded exam container
    expect(
      TestAssessmentUnionSchema.safeParse({
        ...examPayload,
        questions: [{ ...examPayload.questions[0], marksHundredths: 500 }],
      }).success,
    ).toBe(false);

    // Reject duplicate sourceReferences after composition
    expect(
      TestAssessmentUnionSchema.safeParse({
        ...quizPayload,
        sourceReferences: invalidSourceReferenceListExamples.caseVariantDuplicateDocumentLevel,
      }).success,
    ).toBe(false);

    // Reject invalid nested PortableContent inside modelAnswer/explanation after composition
    expect(
      TestAssessmentUnionSchema.safeParse({
        ...quizPayload,
        questions: [
          {
            ...quizPayload.questions[0],
            explanation: {
              blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "   " }] }],
            },
          },
        ],
      }).success,
    ).toBe(false);

    // Reject unknown top-level fields on composed variants
    expect(
      TestAssessmentUnionSchema.safeParse({
        ...quizPayload,
        unexpectedFlag: true,
      }).success,
    ).toBe(false);
  });
});

describe("Public @paperforge/shared export surface", () => {
  it("exposes exactly the 35 approved runtime exports (14 prior + 21 PF-02.3)", () => {
    const expectedRuntimeExports = [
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
    ].sort();

    expect(Object.keys(SharedExports).sort()).toEqual(expectedRuntimeExports);
    expect(Object.keys(SharedExports)).toHaveLength(35);
  });
});
