import { z } from "zod";
import {
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  MarkUnitsSchema,
  SourceReferenceListSchema,
  type CognitiveLevel,
  type MarkUnits,
} from "../assessment.js";
import {
  MAX_SAFE_INTEGER_BIGINT,
  PositiveSafeIntegerSchema,
  getEffectiveDefaultMarksHundredths,
  nonWhitespaceString,
  toBigIntPositiveSafeInteger,
} from "./internal.js";

export const QuizQuestionKindSchema = z.enum(["mcq", "trueFalse", "fillInBlank", "shortAnswer"]);

export type QuizQuestionKind = z.infer<typeof QuizQuestionKindSchema>;

const QUIZ_QUESTION_KINDS: readonly QuizQuestionKind[] = [
  "mcq",
  "trueFalse",
  "fillInBlank",
  "shortAnswer",
];

const QuizQuestionCountsSchema = z.strictObject({
  mcq: PositiveSafeIntegerSchema.optional(),
  trueFalse: PositiveSafeIntegerSchema.optional(),
  fillInBlank: PositiveSafeIntegerSchema.optional(),
  shortAnswer: PositiveSafeIntegerSchema.optional(),
});

export const QuizGenerationConfigSchema = z
  .strictObject({
    title: nonWhitespaceString("Quiz title must contain non-whitespace text"),
    sourceReferences: SourceReferenceListSchema,
    questionCounts: QuizQuestionCountsSchema,
    cognitiveLevels: z
      .array(CognitiveLevelSchema)
      .min(1, "cognitiveLevels must contain at least one cognitive level when supplied")
      .optional(),
    targetDifficulty: DifficultyLevelSchema.optional(),
    defaultMarksHundredths: MarkUnitsSchema.optional(),
    /** Marks for each short answer. Omit it to use defaultMarksHundredths. */
    shortAnswerMarksHundredths: MarkUnitsSchema.optional(),
    topicFocus: nonWhitespaceString("Topic focus must contain non-whitespace text").optional(),
  })
  .superRefine((config, ctx) => {
    if (config.sourceReferences.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["sourceReferences"],
        message:
          "Quiz generation configuration requires at least one instructional source reference",
      });
    }

    if (config.cognitiveLevels !== undefined) {
      const seenLevels = new Set<CognitiveLevel>();
      for (let index = 0; index < config.cognitiveLevels.length; index += 1) {
        const level = config.cognitiveLevels[index];
        if (!level) {
          continue;
        }
        if (seenLevels.has(level)) {
          ctx.addIssue({
            code: "custom",
            path: ["cognitiveLevels", index],
            message: `Duplicate cognitive level "${level}" is not allowed`,
          });
        } else {
          seenLevels.add(level);
        }
      }
    }

    let definedCountEntries = 0;
    let totalCountBigInt = 0n;
    let allCountsValid = true;

    for (const kind of QUIZ_QUESTION_KINDS) {
      const rawCount = config.questionCounts[kind];
      if (rawCount === undefined) {
        continue;
      }

      definedCountEntries += 1;
      const countBigInt = toBigIntPositiveSafeInteger(rawCount);
      if (countBigInt === null) {
        allCountsValid = false;
        continue;
      }

      totalCountBigInt += countBigInt;
    }

    if (definedCountEntries === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["questionCounts"],
        message: "Quiz generation configuration must request at least one question",
      });
      return;
    }

    if (!allCountsValid) {
      return;
    }

    if (totalCountBigInt > MAX_SAFE_INTEGER_BIGINT) {
      ctx.addIssue({
        code: "custom",
        path: ["questionCounts"],
        message: "Total requested question count exceeds the safe integer limit",
      });
      return;
    }

    let totalMarks = 0n;
    for (const kind of QUIZ_QUESTION_KINDS) {
      const marks = toBigIntPositiveSafeInteger(quizQuestionMarks(config, kind));
      if (marks === null) return;
      totalMarks += BigInt(config.questionCounts[kind] ?? 0) * marks;
    }

    if (totalMarks > MAX_SAFE_INTEGER_BIGINT) {
      ctx.addIssue({
        code: "custom",
        path:
          config.defaultMarksHundredths !== undefined
            ? ["defaultMarksHundredths"]
            : ["questionCounts"],
        message:
          "Aggregate requested quiz marks (each count × its marks per question) exceed the safe integer limit",
      });
    }
  });

export type QuizGenerationConfig = z.infer<typeof QuizGenerationConfigSchema>;

/** Marks each generated question of this kind must carry. */
export function quizQuestionMarks(
  config: Pick<QuizGenerationConfig, "defaultMarksHundredths" | "shortAnswerMarksHundredths">,
  kind: QuizQuestionKind,
): MarkUnits {
  return (
    (kind === "shortAnswer" ? config.shortAnswerMarksHundredths : undefined) ??
    getEffectiveDefaultMarksHundredths(config.defaultMarksHundredths)
  );
}
