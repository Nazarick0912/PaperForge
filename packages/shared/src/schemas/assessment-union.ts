import { z } from "zod";
import { ExamAssessmentSchema } from "./exam/index.js";
import { QuizAssessmentSchema } from "./quiz/index.js";

/**
 * Canonical discriminated union of PaperForge's assessment variants (`"exam"` | `"quiz"`)
 * for lossless Module 3 intake and editing. Excludes `SlideDeck` by architectural design.
 */
export const AssessmentSchema = z.discriminatedUnion("kind", [
  ExamAssessmentSchema,
  QuizAssessmentSchema,
]);

export type Assessment = z.infer<typeof AssessmentSchema>;
