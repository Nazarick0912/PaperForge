import { describe, expect, it } from "vitest";
import {
  QuizGenerationConfigSchema,
  QuizQuestionKindSchema,
  quizQuestionMarks,
  type QuizGenerationConfig,
} from "../src/index.js";
import { invalidSourceReferenceListExamples } from "./fixtures/assessments/index.js";
import {
  customDefaultQuizConfigFixture,
  mcqOnlyQuizConfigFixture,
  uniformMixedQuizConfigFixture,
} from "./fixtures/quizzes/index.js";
import { FIXTURE_IDS } from "./fixtures/source-documents/index.js";

describe("QuizQuestionKindSchema", () => {
  it("accepts the four exact canonical discriminators and rejects aliases or casing variants", () => {
    expect(QuizQuestionKindSchema.options).toEqual([
      "mcq",
      "trueFalse",
      "fillInBlank",
      "shortAnswer",
    ]);

    for (const invalid of [
      "MCQ",
      "true-false",
      "true_false",
      "fill-in-blank",
      "short-answer",
      "essay",
    ]) {
      expect(QuizQuestionKindSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe("QuizGenerationConfigSchema — positive cases and no silent mutation", () => {
  it("accepts representative valid configurations and preserves exact fields without inserting defaults", () => {
    for (const fixture of [
      uniformMixedQuizConfigFixture,
      customDefaultQuizConfigFixture,
      mcqOnlyQuizConfigFixture,
    ]) {
      const parsed = QuizGenerationConfigSchema.safeParse(fixture);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toStrictEqual(fixture);
      }
    }

    // Omitted defaultMarksHundredths is NOT silently inserted
    const omittedParsed = QuizGenerationConfigSchema.safeParse(uniformMixedQuizConfigFixture);
    expect(omittedParsed.success).toBe(true);
    if (omittedParsed.success) {
      expect(Object.hasOwn(omittedParsed.data, "defaultMarksHundredths")).toBe(false);
    }

    // Explicit undefined defaultMarksHundredths and count fields are accepted and preserved
    const explicitUndefinedConfig: QuizGenerationConfig = {
      title: "  Preserved Quiz Title  ",
      sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
      questionCounts: {
        mcq: 2,
        trueFalse: undefined,
      },
      defaultMarksHundredths: undefined,
      topicFocus: "  Graph Traversal  ",
    };
    const parsedExplicit = QuizGenerationConfigSchema.safeParse(explicitUndefinedConfig);
    expect(parsedExplicit.success).toBe(true);
    if (parsedExplicit.success) {
      expect(parsedExplicit.data.title).toBe("  Preserved Quiz Title  ");
      expect(parsedExplicit.data.topicFocus).toBe("  Graph Traversal  ");
      expect(Object.hasOwn(parsedExplicit.data, "defaultMarksHundredths")).toBe(true);
      expect(parsedExplicit.data.defaultMarksHundredths).toBeUndefined();
      expect(Object.hasOwn(parsedExplicit.data.questionCounts, "trueFalse")).toBe(true);
      expect(parsedExplicit.data.questionCounts.trueFalse).toBeUndefined();
    }
  });

  it.each(["mcq", "trueFalse", "fillInBlank", "shortAnswer"] as const)(
    "accepts single-type configuration requesting only %s",
    (kind) => {
      const result = QuizGenerationConfigSchema.safeParse({
        title: `Single ${kind} Quiz`,
        sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
        questionCounts: { [kind]: 3 },
      });
      expect(result.success).toBe(true);
    },
  );
});

describe("QuizGenerationConfigSchema — negative validation and exact arithmetic boundaries", () => {
  it("rejects empty sourceReferences and duplicate sourceReferences", () => {
    const emptySources = QuizGenerationConfigSchema.safeParse({
      ...mcqOnlyQuizConfigFixture,
      sourceReferences: [],
    });
    expect(emptySources.success).toBe(false);
    if (!emptySources.success) {
      expect(emptySources.error.issues.some((i) => i.path.join(".") === "sourceReferences")).toBe(
        true,
      );
    }

    const dupSources = QuizGenerationConfigSchema.safeParse({
      ...mcqOnlyQuizConfigFixture,
      sourceReferences: invalidSourceReferenceListExamples.caseVariantDuplicateDocumentLevel,
    });
    expect(dupSources.success).toBe(false);
  });

  it("rejects empty questionCounts, explicit-undefined-only counts, unknown keys, and invalid counts", () => {
    for (const badCounts of [
      {},
      { mcq: undefined, trueFalse: undefined },
      { mcq: 0 },
      { mcq: -1 },
      { mcq: 1.5 },
      { mcq: Number.MAX_SAFE_INTEGER + 1 },
      { mcq: "2" },
      { mcq: null },
      { essay: 2 },
      { mcq: 2, unknownKind: 1 },
    ]) {
      expect(
        QuizGenerationConfigSchema.safeParse({
          ...mcqOnlyQuizConfigFixture,
          questionCounts: badCounts,
        }).success,
      ).toBe(false);
    }
  });

  it("rejects empty or duplicate cognitiveLevels, invalid title/topicFocus/defaultMarks, and excluded operational fields", () => {
    expect(
      QuizGenerationConfigSchema.safeParse({
        ...mcqOnlyQuizConfigFixture,
        cognitiveLevels: [],
      }).success,
    ).toBe(false);

    const dupCog = QuizGenerationConfigSchema.safeParse({
      ...mcqOnlyQuizConfigFixture,
      cognitiveLevels: ["apply", "analyze", "apply"],
    });
    expect(dupCog.success).toBe(false);
    if (!dupCog.success) {
      expect(dupCog.error.issues.some((i) => i.path.join(".") === "cognitiveLevels.2")).toBe(true);
    }

    expect(
      QuizGenerationConfigSchema.safeParse({ ...mcqOnlyQuizConfigFixture, title: "   " }).success,
    ).toBe(false);
    expect(
      QuizGenerationConfigSchema.safeParse({ ...mcqOnlyQuizConfigFixture, topicFocus: "\t\n" })
        .success,
    ).toBe(false);
    expect(
      QuizGenerationConfigSchema.safeParse({
        ...mcqOnlyQuizConfigFixture,
        defaultMarksHundredths: 0,
      }).success,
    ).toBe(false);

    // Excluded provider/persistence/workflow fields strictly rejected
    for (const extra of [
      { id: "aa100000-000a-4a01-8a01-0000000000a1" },
      { provider: "gemini" },
      { model: "gemini-2.5-flash" },
      { temperature: 0.2 },
      { totalCount: 4 },
    ]) {
      expect(
        QuizGenerationConfigSchema.safeParse({ ...mcqOnlyQuizConfigFixture, ...extra }).success,
      ).toBe(false);
    }
  });

  it("enforces exact BigInt count and effective-default mark overflow boundaries", () => {
    // Explicit 1-unit default: 9007199254740990 + 1 = MAX_SAFE_INTEGER -> accepted
    expect(
      QuizGenerationConfigSchema.safeParse({
        ...mcqOnlyQuizConfigFixture,
        questionCounts: { mcq: 9007199254740990, trueFalse: 1 },
        defaultMarksHundredths: 1,
      }).success,
    ).toBe(true);

    // Explicit 1-unit default: 9007199254740990 + 2 = MAX_SAFE_INTEGER + 1 -> rejected
    expect(
      QuizGenerationConfigSchema.safeParse({
        ...mcqOnlyQuizConfigFixture,
        questionCounts: { mcq: 9007199254740990, trueFalse: 2 },
        defaultMarksHundredths: 1,
      }).success,
    ).toBe(false);

    // Omitted 100-unit effective default: 90071992547409 * 100 = 9007199254740900 -> accepted
    expect(
      QuizGenerationConfigSchema.safeParse({
        ...mcqOnlyQuizConfigFixture,
        questionCounts: { mcq: 90071992547409 },
      }).success,
    ).toBe(true);

    // Omitted 100-unit effective default: 90071992547410 * 100 = 9007199254741000 -> rejected
    expect(
      QuizGenerationConfigSchema.safeParse({
        ...mcqOnlyQuizConfigFixture,
        questionCounts: { mcq: 90071992547410 },
      }).success,
    ).toBe(false);

    // Explicit undefined default also enforces 100-unit effective default
    expect(
      QuizGenerationConfigSchema.safeParse({
        ...mcqOnlyQuizConfigFixture,
        questionCounts: { mcq: 90071992547410 },
        defaultMarksHundredths: undefined,
      }).success,
    ).toBe(false);

    // Explicit custom default multiplication overflow (500 * 20000000000000 > MAX_SAFE_INTEGER)
    expect(
      QuizGenerationConfigSchema.safeParse({
        ...mcqOnlyQuizConfigFixture,
        questionCounts: { mcq: 500 },
        defaultMarksHundredths: 20_000_000_000_000,
      }).success,
    ).toBe(false);
  });

  it("accepts separate short answer marks and counts them toward the overflow limit", () => {
    const config = {
      ...mcqOnlyQuizConfigFixture,
      questionCounts: { mcq: 1, shortAnswer: 1 },
      defaultMarksHundredths: 1,
    };
    const parse = (shortAnswerMarksHundredths: unknown) =>
      QuizGenerationConfigSchema.safeParse({ ...config, shortAnswerMarksHundredths });
    expect(parse(250)).toMatchObject({ success: true, data: { shortAnswerMarksHundredths: 250 } });
    expect(parse(undefined).success).toBe(true);
    for (const marks of [0, -1, 1.5, "200", null]) expect(parse(marks).success).toBe(false);
    expect(parse(Number.MAX_SAFE_INTEGER - 1).success).toBe(true);
    expect(parse(Number.MAX_SAFE_INTEGER).success).toBe(false);
    expect(quizQuestionMarks({ ...config, shortAnswerMarksHundredths: 250 }, "mcq")).toBe(1);
    expect(quizQuestionMarks({ ...config, shortAnswerMarksHundredths: 250 }, "shortAnswer")).toBe(
      250,
    );
    expect(quizQuestionMarks(config, "shortAnswer")).toBe(1);
    expect(quizQuestionMarks(mcqOnlyQuizConfigFixture, "mcq")).toBe(100);
  });

  it("handles malformed JSON-compatible payloads cleanly without throwing", () => {
    for (const payload of [
      null,
      undefined,
      "config",
      42,
      [],
      {},
      {
        title: "Bad",
        sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
        questionCounts: { mcq: 2.5, trueFalse: "3" },
        defaultMarksHundredths: Number.NaN,
      },
    ]) {
      expect(() => QuizGenerationConfigSchema.safeParse(payload)).not.toThrow();
      expect(QuizGenerationConfigSchema.safeParse(payload).success).toBe(false);
    }
  });
});
