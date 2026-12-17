import { z } from "zod";
import { ExamBlueprintCandidateSchema } from "./exam/blueprint-candidate.js";
import { UuidV4Schema } from "./source-primitives.js";

export const EXAM_INTENT_HEADER = "X-PaperForge-Intent";
export const EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE = "exam-blueprint-extraction";

export const ExamBlueprintExtractionModeSchema = z.literal("offline");
export type ExamBlueprintExtractionMode = z.infer<typeof ExamBlueprintExtractionModeSchema>;

/**
 * Request body for extracting an unsaved `ExamBlueprintCandidate` from one persisted whole
 * examination source. Rejects unknown keys so clients cannot inject fabricated source evidence
 * or request unsupported extraction modes.
 */
export const ExamBlueprintExtractionRequestSchema = z.strictObject({
  documentId: UuidV4Schema,
  mode: ExamBlueprintExtractionModeSchema.optional(),
});
export type ExamBlueprintExtractionRequest = z.infer<typeof ExamBlueprintExtractionRequestSchema>;

/**
 * Response body for offline examination blueprint extraction. Returns an unsaved, unconfirmed
 * candidate paired with the authoritative execution mode.
 */
export const ExamBlueprintExtractionResponseSchema = z.strictObject({
  mode: ExamBlueprintExtractionModeSchema,
  candidate: ExamBlueprintCandidateSchema,
});
export type ExamBlueprintExtractionResponse = z.infer<typeof ExamBlueprintExtractionResponseSchema>;
