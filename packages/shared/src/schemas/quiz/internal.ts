import { z } from "zod";
import { MARK_UNITS_PER_MARK, type MarkUnits } from "../assessment.js";
import type { InlineNode } from "../portable-content.js";

export const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function nonWhitespaceString(message: string) {
  return z
    .string()
    .min(1, message)
    .refine((value) => value.trim().length > 0, message);
}

export function normalizeUuid(id: string): string {
  return id.toLowerCase();
}

export const UuidV4Schema = z.uuid({
  version: "v4",
  error: "Identifier must be a valid UUID v4",
});

export const PositiveSafeIntegerSchema = z
  .int("Value must be a safe integer")
  .positive("Value must be a positive safe integer");

export function toBigIntPositiveSafeInteger(value: unknown): bigint | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return null;
  }

  return BigInt(value);
}

export function toSafeMarkUnits(total: bigint): MarkUnits | null {
  if (total < 1n || total > MAX_SAFE_INTEGER_BIGINT) {
    return null;
  }

  return Number(total);
}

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

export function recordUniqueEntityId(
  seenIds: Map<string, string>,
  id: string,
  label: string,
  path: Array<string | number>,
  ctx: z.RefinementCtx,
): boolean {
  if (typeof id !== "string") {
    return false;
  }

  const normalized = normalizeUuid(id);
  const existingLabel = seenIds.get(normalized);
  if (existingLabel !== undefined) {
    ctx.addIssue({
      code: "custom",
      path,
      message: `Duplicate identifier "${id}" on ${label} collides with ${existingLabel}`,
    });
    return false;
  }

  seenIds.set(normalized, label);
  return true;
}

export function deepClonePlain<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => deepClonePlain(item)) as unknown as T;
  }

  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = deepClonePlain(entry);
    }
    return copy as T;
  }

  return value;
}

export function formatZodPath(path: ReadonlyArray<PropertyKey>): string {
  let formatted = "";

  for (const segment of path) {
    if (typeof segment === "number") {
      formatted += `[${segment}]`;
    } else if (typeof segment === "string") {
      formatted += formatted.length === 0 ? segment : `.${segment}`;
    } else {
      const symbolText = String(segment);
      formatted += formatted.length === 0 ? symbolText : `.${symbolText}`;
    }
  }

  return formatted;
}
