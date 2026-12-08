import { z } from "zod";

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
  .int()
  .positive("Locator number must be a positive safe integer");

export const SourceDocumentFormatSchema = z.enum(["pdf", "docx", "pptx"]);

export type SourceDocumentFormat = z.infer<typeof SourceDocumentFormatSchema>;

export const ExtractionStatusSchema = z.enum(["ready", "partial", "unusable"]);

export type ExtractionStatus = z.infer<typeof ExtractionStatusSchema>;

export const SourceLocatorSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("pdf-page"),
    pageNumber: PositiveSafeIntegerSchema,
  }),
  z.strictObject({
    kind: z.literal("pptx-slide"),
    slideNumber: PositiveSafeIntegerSchema,
  }),
  z.strictObject({
    kind: z.literal("docx-paragraph"),
    paragraphNumber: PositiveSafeIntegerSchema,
  }),
]);

export type SourceLocator = z.infer<typeof SourceLocatorSchema>;

export const SourceSegmentSchema = z.strictObject({
  id: UuidV4Schema,
  text: nonWhitespaceString("Segment text must contain non-whitespace content"),
  locator: SourceLocatorSchema.optional(),
});

export type SourceSegment = z.infer<typeof SourceSegmentSchema>;

export const ExtractionWarningCodeSchema = z.enum([
  "UNREADABLE_CONTENT",
  "OMITTED_VISUAL_CONTENT",
  "LAYOUT_UNCERTAIN",
  "PROVENANCE_UNAVAILABLE",
  "NO_USABLE_TEXT",
  "OTHER_LIMITATION",
]);

export type ExtractionWarningCode = z.infer<typeof ExtractionWarningCodeSchema>;

export const ExtractionWarningSchema = z.strictObject({
  code: ExtractionWarningCodeSchema,
  message: nonWhitespaceString("Warning message must contain non-whitespace text"),
  locator: SourceLocatorSchema.optional(),
});

export type ExtractionWarning = z.infer<typeof ExtractionWarningSchema>;

export const SourceReferenceSchema = z.strictObject({
  documentId: UuidV4Schema,
  segmentId: UuidV4Schema.optional(),
});

export type SourceReference = z.infer<typeof SourceReferenceSchema>;

export const FORMAT_LOCATOR_KIND: Record<SourceDocumentFormat, SourceLocator["kind"]> = {
  pdf: "pdf-page",
  docx: "docx-paragraph",
  pptx: "pptx-slide",
};
