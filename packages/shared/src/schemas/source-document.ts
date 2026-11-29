import { z } from "zod";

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

const PositiveSafeIntegerSchema = z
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

const FORMAT_LOCATOR_KIND: Record<SourceDocumentFormat, SourceLocator["kind"]> = {
  pdf: "pdf-page",
  docx: "docx-paragraph",
  pptx: "pptx-slide",
};

export const SourceDocumentSchema = z
  .strictObject({
    id: UuidV4Schema,
    fileName: nonWhitespaceString("File name must contain non-whitespace text"),
    format: SourceDocumentFormatSchema,
    status: ExtractionStatusSchema,
    segments: z.array(SourceSegmentSchema),
    warnings: z.array(ExtractionWarningSchema),
  })
  .superRefine((doc, ctx) => {
    const expectedLocatorKind = FORMAT_LOCATOR_KIND[doc.format];
    const seenSegmentIds = new Set<string>();

    for (let index = 0; index < doc.segments.length; index += 1) {
      const segment = doc.segments[index];
      if (!segment) {
        continue;
      }

      const normalizedSegmentId = normalizeUuid(segment.id);
      if (seenSegmentIds.has(normalizedSegmentId)) {
        ctx.addIssue({
          code: "custom",
          path: ["segments", index, "id"],
          message: `Duplicate segment ID "${segment.id}" is not allowed within a SourceDocument`,
        });
      } else {
        seenSegmentIds.add(normalizedSegmentId);
      }

      if (segment.locator && segment.locator.kind !== expectedLocatorKind) {
        ctx.addIssue({
          code: "custom",
          path: ["segments", index, "locator", "kind"],
          message: `Segment locator kind "${segment.locator.kind}" is incompatible with document format "${doc.format}" (expected "${expectedLocatorKind}")`,
        });
      }
    }

    let hasNoUsableTextWarning = false;

    for (let index = 0; index < doc.warnings.length; index += 1) {
      const warning = doc.warnings[index];
      if (!warning) {
        continue;
      }

      if (warning.locator && warning.locator.kind !== expectedLocatorKind) {
        ctx.addIssue({
          code: "custom",
          path: ["warnings", index, "locator", "kind"],
          message: `Warning locator kind "${warning.locator.kind}" is incompatible with document format "${doc.format}" (expected "${expectedLocatorKind}")`,
        });
      }

      if (warning.code === "NO_USABLE_TEXT") {
        hasNoUsableTextWarning = true;
        if (doc.status === "ready" || doc.status === "partial") {
          ctx.addIssue({
            code: "custom",
            path: ["warnings", index, "code"],
            message: `NO_USABLE_TEXT warning is forbidden on a "${doc.status}" SourceDocument`,
          });
        }
      }
    }

    if (doc.status === "ready") {
      if (doc.segments.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["segments"],
          message: 'A "ready" SourceDocument must contain at least one readable segment',
        });
      }
      if (doc.warnings.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["warnings"],
          message: 'A "ready" SourceDocument must contain zero warnings',
        });
      }
      return;
    }

    if (doc.status === "partial") {
      if (doc.segments.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["segments"],
          message: 'A "partial" SourceDocument must contain at least one readable segment',
        });
      }
      if (doc.warnings.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["warnings"],
          message: 'A "partial" SourceDocument must contain at least one extraction warning',
        });
      }
      return;
    }

    // doc.status === "unusable"
    if (doc.segments.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["segments"],
        message: 'An "unusable" SourceDocument must contain zero segments',
      });
    }
    if (doc.warnings.length === 0 || !hasNoUsableTextWarning) {
      ctx.addIssue({
        code: "custom",
        path: ["warnings"],
        message: 'An "unusable" SourceDocument must include at least one NO_USABLE_TEXT warning',
      });
    }
  });

export type SourceDocument = z.infer<typeof SourceDocumentSchema>;

export const SourceReferenceSchema = z.strictObject({
  documentId: UuidV4Schema,
  segmentId: UuidV4Schema.optional(),
});

export type SourceReference = z.infer<typeof SourceReferenceSchema>;

export function sourceReferenceResolves(
  reference: SourceReference,
  document: SourceDocument,
): boolean {
  if (normalizeUuid(reference.documentId) !== normalizeUuid(document.id)) {
    return false;
  }

  if (reference.segmentId === undefined) {
    return true;
  }

  const targetSegmentId = normalizeUuid(reference.segmentId);
  return document.segments.some((segment) => normalizeUuid(segment.id) === targetSegmentId);
}
