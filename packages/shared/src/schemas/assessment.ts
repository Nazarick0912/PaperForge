import { z } from "zod";
import { PortableContentSchema } from "./portable-content.js";
import { AssessmentPresentationProfileSchema } from "./presentation-profile.js";
import { SourceReferenceSchema, type SourceReference } from "./source-document.js";

function nonWhitespaceString(message: string) {
  return z
    .string()
    .min(1, message)
    .refine((value) => value.trim().length > 0, message);
}

function normalizeUuid(id: string): string {
  return id.toLowerCase();
}

const UuidV4Schema = z.uuid({
  version: "v4",
  error: "Identifier must be a valid UUID v4",
});

export const MARK_UNITS_PER_MARK = 100;

const MAX_SAFE_INTEGER_DIGITS = "9007199254740991";
const DECIMAL_MARK_PATTERN = /^([0-9]+)(?:\.([0-9]{1,2}))?$/;

export const MarkUnitsSchema = z
  .int("Mark allocation must be a safe integer")
  .positive("Mark allocation must be a positive safe integer");

export type MarkUnits = z.infer<typeof MarkUnitsSchema>;

export function parseMarkUnits(input: string): MarkUnits | null {
  if (typeof input !== "string" || input.length === 0) {
    return null;
  }

  // Explicitly guard against trailing line terminators in addition to strict ASCII grammar.
  if (input.includes("\n") || input.includes("\r")) {
    return null;
  }

  const match = DECIMAL_MARK_PATTERN.exec(input);
  if (!match) {
    return null;
  }

  const rawWhole = match[1] ?? "";
  const rawFraction = match[2] ?? "";

  const normalizedWhole = rawWhole.replace(/^0+/, "");
  const paddedFraction = `${rawFraction}00`.slice(0, 2);
  const unitsDigits = `${normalizedWhole}${paddedFraction}`.replace(/^0+/, "");

  if (unitsDigits.length === 0) {
    return null;
  }

  if (
    unitsDigits.length > MAX_SAFE_INTEGER_DIGITS.length ||
    (unitsDigits.length === MAX_SAFE_INTEGER_DIGITS.length && unitsDigits > MAX_SAFE_INTEGER_DIGITS)
  ) {
    return null;
  }

  let units = 0;
  for (let index = 0; index < unitsDigits.length; index += 1) {
    units = units * 10 + (unitsDigits.charCodeAt(index) - 48);
  }

  return units;
}

export function formatMarkUnits(units: MarkUnits): string {
  if (typeof units !== "number" || !Number.isSafeInteger(units) || units <= 0) {
    throw new RangeError("Mark units must be a positive safe integer");
  }

  const totalUnits = BigInt(units);
  const wholeMarks = totalUnits / 100n;
  const remainderUnits = totalUnits % 100n;

  if (remainderUnits === 0n) {
    return wholeMarks.toString();
  }

  if (remainderUnits % 10n === 0n) {
    return `${wholeMarks.toString()}.${(remainderUnits / 10n).toString()}`;
  }

  return `${wholeMarks.toString()}.${remainderUnits.toString().padStart(2, "0")}`;
}

export const CognitiveLevelSchema = z.enum([
  "remember",
  "understand",
  "apply",
  "analyze",
  "evaluate",
  "create",
]);

export type CognitiveLevel = z.infer<typeof CognitiveLevelSchema>;

export const DifficultyLevelSchema = z.enum(["easy", "medium", "hard"]);

export type DifficultyLevel = z.infer<typeof DifficultyLevelSchema>;

function formatReferenceIdentityKey(reference: SourceReference): string {
  const documentKey = normalizeUuid(reference.documentId);
  const segmentKey = reference.segmentId !== undefined ? normalizeUuid(reference.segmentId) : "";
  return `${documentKey}::${segmentKey}`;
}

export const SourceReferenceListSchema = z
  .array(SourceReferenceSchema)
  .superRefine((references, ctx) => {
    const seenReferenceKeys = new Set<string>();

    for (let index = 0; index < references.length; index += 1) {
      const reference = references[index];
      if (!reference) {
        continue;
      }

      const identityKey = formatReferenceIdentityKey(reference);
      if (seenReferenceKeys.has(identityKey)) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message:
            reference.segmentId !== undefined
              ? `Duplicate source reference for document "${reference.documentId}" and segment "${reference.segmentId}" is not allowed`
              : `Duplicate document-level source reference for document "${reference.documentId}" is not allowed`,
        });
      } else {
        seenReferenceKeys.add(identityKey);
      }
    }
  });

export type SourceReferenceList = z.infer<typeof SourceReferenceListSchema>;

export const AssessmentBaseSchema = z.strictObject({
  id: UuidV4Schema,
  title: nonWhitespaceString("Assessment title must contain non-whitespace content"),
  presentationProfile: AssessmentPresentationProfileSchema.optional(),
  sourceReferences: SourceReferenceListSchema,
});

export type AssessmentBase = z.infer<typeof AssessmentBaseSchema>;

export const QuestionBaseSchema = z.strictObject({
  id: UuidV4Schema,
  prompt: PortableContentSchema,
  sourceReferences: SourceReferenceListSchema,
  cognitiveLevel: CognitiveLevelSchema.optional(),
  difficulty: DifficultyLevelSchema.optional(),
});

export type QuestionBase = z.infer<typeof QuestionBaseSchema>;

export const GradedQuestionBaseSchema = QuestionBaseSchema.extend({
  marksHundredths: MarkUnitsSchema,
});

export type GradedQuestionBase = z.infer<typeof GradedQuestionBaseSchema>;
