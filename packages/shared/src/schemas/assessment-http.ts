import { z } from "zod";
import { AssessmentBaseSchema } from "./assessment.js";
import { AssessmentSchema } from "./assessment-union.js";
import { CourseCodeSchema } from "./courses.js";
import { DocumentMetadataResponseSchema } from "./document-metadata.js";

export const ASSESSMENT_INTENT_HEADER = "X-PaperForge-Intent";
export const ASSESSMENT_INTENT_VALUE = "assessment-editor";

export const AssessmentIdSchema = AssessmentBaseSchema.shape.id;
export const AssessmentSummarySchema = AssessmentBaseSchema.pick({ id: true, title: true }).extend({
  kind: z.enum(["exam", "quiz"]),
  course: z.string().nullable(),
  subject: z.string().nullable(),
  createdAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime().nullable(),
  totalMarks: z.number().positive(),
  questionCount: z.int().positive(),
  courseCode: DocumentMetadataResponseSchema.shape.courseCode.optional(),
  status: DocumentMetadataResponseSchema.shape.status.optional(),
});
export const AssessmentListSchema = z.array(AssessmentSummarySchema);
export const AssessmentResponseSchema = AssessmentSchema;
export const SaveAssessmentSchema = AssessmentSchema;
export const AssessmentSeedSchema = z.strictObject({
  examId: AssessmentIdSchema,
  quizId: AssessmentIdSchema,
});
export const PdfExportRequestSchema = z.strictObject({
  view: z.enum(["questionPaper", "markingScheme"]),
});
export const AssessmentPreviewRequestSchema = PdfExportRequestSchema.extend({
  assessment: AssessmentSchema,
  courseCode: CourseCodeSchema.optional(),
});
export const AssessmentPreviewSchema = z.strictObject({ html: z.string().min(1) });
export const MoodleWarningSchema = z.strictObject({
  questionId: AssessmentIdSchema.optional(),
  message: z.string().min(1),
  blocking: z.boolean(),
});
export const MoodlePreflightSchema = z.strictObject({ warnings: z.array(MoodleWarningSchema) });
export const MoodleExportRequestSchema = z.strictObject({
  acceptWarnings: z.boolean().default(false),
});
export type AssessmentSummary = z.infer<typeof AssessmentSummarySchema>;
export type AssessmentList = z.infer<typeof AssessmentListSchema>;
export type AssessmentResponse = z.infer<typeof AssessmentResponseSchema>;
export type SaveAssessment = z.infer<typeof SaveAssessmentSchema>;
export type AssessmentSeed = z.infer<typeof AssessmentSeedSchema>;
export type PdfExportRequest = z.infer<typeof PdfExportRequestSchema>;
export type AssessmentPreviewRequest = z.infer<typeof AssessmentPreviewRequestSchema>;
export type AssessmentPreview = z.infer<typeof AssessmentPreviewSchema>;
export type MoodleWarning = z.infer<typeof MoodleWarningSchema>;
export type MoodlePreflight = z.infer<typeof MoodlePreflightSchema>;
export type MoodleExportRequest = z.infer<typeof MoodleExportRequestSchema>;
