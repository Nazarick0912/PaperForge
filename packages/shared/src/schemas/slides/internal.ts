import { SlideBoxesSchema, type SlideBoxes } from "./boxes.js";
import { z } from "zod";
import { SourceReferenceListSchema } from "../assessment.js";
import type { TextInlineNode } from "../portable-content.js";

export const UuidV4Schema = z.uuid({
  version: "v4",
  error: "Identifier must be a valid UUID v4",
});

export function normalizeUuid(id: string): string {
  return id.toLowerCase();
}

export function nonWhitespaceString(message: string) {
  return z
    .string()
    .min(1, message)
    .refine((value) => value.trim().length > 0, message);
}

export function hasMeaningfulTextInlines(inlines: readonly TextInlineNode[]): boolean {
  return inlines.some((node) => node.text.trim().length > 0);
}

export function formatZodPath(path: ReadonlyArray<PropertyKey>): string {
  let formatted = "";

  for (const segment of path) {
    if (typeof segment === "number") {
      formatted += `[${segment}]`;
    } else if (typeof segment === "string") {
      formatted += formatted.length > 0 ? `.${segment}` : segment;
    } else {
      const symbolText = String(segment);
      formatted += formatted.length > 0 ? `.${symbolText}` : symbolText;
    }
  }

  return formatted;
}

export function deepClonePlain<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => deepClonePlain(item)) as unknown as T;
  }

  if (value !== null && typeof value === "object") {
    const cloned: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
      cloned[key] = deepClonePlain(entryValue);
    }
    return cloned as T;
  }

  return value;
}

export function copyOptionalAssociation(
  target: Record<string, unknown>,
  key: "outlineSectionId" | "outlineSlideId",
  original: Record<string, unknown>,
): void {
  if (Object.hasOwn(original, key)) {
    target[key] = original[key];
  } else {
    delete target[key];
  }
}

export function optionalAssociationMatches(
  originalId: string | undefined,
  replacementId: string | undefined,
): boolean {
  if (originalId === undefined && replacementId === undefined) {
    return true;
  }

  if (originalId === undefined || replacementId === undefined) {
    return false;
  }

  return normalizeUuid(originalId) === normalizeUuid(replacementId);
}

/**
 * Private common slide fields base. Intentionally NOT exported from "@paperforge/shared".
 */
export const SlideBaseSchema = z.strictObject({
  boxes: SlideBoxesSchema.optional(),
  id: UuidV4Schema,
  title: nonWhitespaceString("Slide title must contain non-whitespace content"),
  subtitle: nonWhitespaceString("Slide subtitle must contain non-whitespace content").optional(),
  speakerNotes: nonWhitespaceString(
    "Slide speaker notes must contain non-whitespace content",
  ).optional(),
  sourceReferences: SourceReferenceListSchema,
  outlineSlideId: UuidV4Schema.optional(),
});

export function validateSlideFields(
  slide: {
    id: string;
    outlineSlideId?: string | undefined;
    boxes?: SlideBoxes;
    subtitle?: string;
    layout: string;
    visual?: unknown;
    explanation?: unknown;
  },
  ctx: z.RefinementCtx,
): void {
  for (const role of Object.keys(slide.boxes ?? {})) {
    const present =
      role === "title" ||
      (role === "subtitle" && slide.subtitle) ||
      (role === "body" && slide.layout === "titleAndContent") ||
      (role === "visual" && slide.visual) ||
      (role === "statement" && slide.layout === "callout") ||
      (role === "explanation" && slide.explanation) ||
      ((role === "leftColumn" || role === "rightColumn") && slide.layout === "twoColumn");
    if (!present)
      ctx.addIssue({
        code: "custom",
        path: ["boxes", role],
        message: "This box has no content on this slide",
      });
  }
  if (
    slide.outlineSlideId !== undefined &&
    normalizeUuid(slide.outlineSlideId) === normalizeUuid(slide.id)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["outlineSlideId"],
      message: `Slide outlineSlideId "${slide.outlineSlideId}" must not equal the slide's own id "${slide.id}"`,
    });
  }
}
