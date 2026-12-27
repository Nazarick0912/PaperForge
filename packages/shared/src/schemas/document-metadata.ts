import { z } from "zod";
import { CourseCodeSchema } from "./courses.js";

export const DOCUMENT_REVISION_HEADER = "X-PaperForge-Revision";
export const EXPECTED_REVISION_HEADER = "X-PaperForge-Expected-Revision";
export const LEGACY_DOCUMENT_REVISION = "1970-01-01T00:00:00.000Z";
export const DocumentRevisionSchema = z.iso.datetime({ precision: 3 });

export const DocumentStatusSchema = z.enum(["draft", "ready"]);

const documentMetadataUpdateShape = {
  courseCode: CourseCodeSchema.nullable().optional(),
  status: DocumentStatusSchema.optional(),
};

export const DocumentMetadataUpdateSchema = z
  .strictObject(documentMetadataUpdateShape)
  .refine(
    ({ courseCode, status }) => courseCode !== undefined || status !== undefined,
    "Provide at least one document field to update",
  );

export const DocumentMetadataResponseSchema = z.strictObject({
  id: z.uuidv4(),
  courseCode: z.string().nullable(),
  status: DocumentStatusSchema,
  createdAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime().nullable(),
});

export const SourceMetadataUpdateSchema = z
  .strictObject({
    ...documentMetadataUpdateShape,
    title: z.string().trim().min(1).max(255).optional(),
    category: z.string().trim().min(1).max(64).nullable().optional(),
  })
  .refine(
    ({ title, courseCode, category, status }) =>
      title !== undefined ||
      courseCode !== undefined ||
      category !== undefined ||
      status !== undefined,
    "Provide at least one source field to update",
  );

export const SourceMetadataSchema = DocumentMetadataResponseSchema.omit({ status: true }).extend({
  title: z.string().nullable(),
  category: z.string().nullable(),
  draftStatus: DocumentStatusSchema,
});

export const SourceMetadataResponseSchema = z.strictObject({ source: SourceMetadataSchema });

export const SOURCE_ASSIGNMENT_LIMIT = 400;

export const SourceAssignmentSchema = z.strictObject({
  ids: z
    .array(z.uuidv4().toLowerCase())
    .min(1)
    .max(SOURCE_ASSIGNMENT_LIMIT)
    .refine((ids) => new Set(ids).size === ids.length),
  courseCode: CourseCodeSchema.nullable(),
});

export const SourceAssignmentResponseSchema = z.strictObject({
  sources: z.array(SourceMetadataSchema).max(SOURCE_ASSIGNMENT_LIMIT),
});

export type SourceAssignment = z.infer<typeof SourceAssignmentSchema>;

export type DocumentStatus = z.infer<typeof DocumentStatusSchema>;
export type DocumentMetadataUpdate = z.infer<typeof DocumentMetadataUpdateSchema>;
export type DocumentMetadataResponse = z.infer<typeof DocumentMetadataResponseSchema>;
export type SourceMetadataUpdate = z.infer<typeof SourceMetadataUpdateSchema>;
export type SourceMetadata = z.infer<typeof SourceMetadataSchema>;
export type SourceMetadataResponse = z.infer<typeof SourceMetadataResponseSchema>;
