import type { z } from "zod";
import { MARK_UNITS_PER_MARK, type MarkUnits } from "../assessment.js";
import {
  createPositiveSafeIntegerSchema,
  createUuidV4Schema,
  toBigIntPositiveSafeInteger,
  toSafeMarkUnits,
} from "../domain-helpers.js";
import type { InlineNode } from "../portable-content.js";

export {
  MAX_SAFE_INTEGER_BIGINT,
  deepClonePlain,
  formatZodPath,
  recordUniqueEntityId,
} from "../domain-helpers.js";
export { nonWhitespaceString, normalizeUuid } from "../source-primitives.js";
export { toBigIntPositiveSafeInteger, toSafeMarkUnits };

export const UuidV4Schema = createUuidV4Schema();
export const PositiveSafeIntegerSchema = createPositiveSafeIntegerSchema();

export function getEffectiveDefaultMarksHundredths(
  defaultMarksHundredths: MarkUnits | undefined,
): MarkUnits {
  return defaultMarksHundredths ?? MARK_UNITS_PER_MARK;
}

export function hasMeaningfulInlines(inlines: readonly InlineNode[]): boolean {
  return inlines.some(
    (node) =>
      node.type === "inlineMath" ||
      (node.type === "text" && typeof node.text === "string" && node.text.trim().length > 0),
  );
}

export type TextMatchingPolicyLike = {
  readonly caseSensitive: boolean;
  readonly trimWhitespace: boolean;
};

export function getAnswerComparisonKey(answer: string, policy: TextMatchingPolicyLike): string {
  const prepared = policy.trimWhitespace ? answer.trim() : answer;
  return policy.caseSensitive ? prepared : prepared.toLowerCase();
}

export function validateAcceptedTextAnswers(
  answers: readonly unknown[],
  policy: unknown,
  basePath: Array<string | number>,
  ctx: z.RefinementCtx,
): void {
  if (
    policy === null ||
    typeof policy !== "object" ||
    typeof (policy as { caseSensitive?: unknown }).caseSensitive !== "boolean" ||
    typeof (policy as { trimWhitespace?: unknown }).trimWhitespace !== "boolean"
  ) {
    return;
  }

  const typedPolicy = policy as TextMatchingPolicyLike;
  const seenKeys = new Set<string>();

  for (let index = 0; index < answers.length; index += 1) {
    const answer = answers[index];
    if (typeof answer !== "string" || answer.trim().length === 0) {
      continue;
    }

    const comparisonKey = getAnswerComparisonKey(answer, typedPolicy);
    if (seenKeys.has(comparisonKey)) {
      ctx.addIssue({
        code: "custom",
        path: [...basePath, index],
        message: `Duplicate accepted answer "${answer}" under the configured text matching policy`,
      });
    } else {
      seenKeys.add(comparisonKey);
    }
  }
}

export type QuizMarksSummary = {
  totalMarksHundredths: MarkUnits;
  questionCount: number;
  questions: Array<{
    questionId: string;
    marksHundredths: MarkUnits;
  }>;
};

export function sumQuizQuestionMarksBigInt(
  questions: ReadonlyArray<{ readonly marksHundredths: unknown }>,
): { ok: true; total: bigint; safe: MarkUnits | null } | { ok: false } {
  let total = 0n;

  for (const question of questions) {
    const units = toBigIntPositiveSafeInteger(question.marksHundredths);
    if (units === null) {
      return { ok: false };
    }
    total += units;
  }

  return {
    ok: true,
    total,
    safe: toSafeMarkUnits(total),
  };
}

export function computeQuizMarksSummaryOrThrow(
  questions: ReadonlyArray<{ readonly id: string; readonly marksHundredths: number }>,
): QuizMarksSummary {
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new RangeError("Quiz assessment must contain at least one question");
  }

  const summaries: QuizMarksSummary["questions"] = [];
  let total = 0n;

  for (const question of questions) {
    const units = toBigIntPositiveSafeInteger(question.marksHundredths);
    if (units === null) {
      throw new RangeError(`Invalid mark allocation encountered on quiz question "${question.id}"`);
    }

    summaries.push({
      questionId: question.id,
      marksHundredths: Number(units),
    });
    total += units;
  }

  const totalMarksHundredths = toSafeMarkUnits(total);
  if (totalMarksHundredths === null) {
    throw new RangeError("Total quiz marks exceed the JavaScript safe integer range");
  }

  return {
    totalMarksHundredths,
    questionCount: summaries.length,
    questions: summaries,
  };
}
