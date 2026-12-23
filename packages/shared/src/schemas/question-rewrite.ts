import { z } from "zod";
import { CognitiveLevelSchema, DifficultyLevelSchema } from "./assessment.js";
import { ExamLeafQuestionSchema } from "./exam/assessment.js";
import { QuizQuestionSchema } from "./quiz/questions.js";
import { normalizeUuid } from "./source-primitives.js";

export const QuestionRewriteRequestSchema = z.strictObject({
  instruction: z.string().trim().min(1).max(2000),
  targetDifficulty: DifficultyLevelSchema.optional(),
  targetCognitiveLevel: CognitiveLevelSchema.optional(),
  selectedSourceIds: z
    .array(z.uuidv4())
    .min(1)
    .max(16)
    .refine(
      (ids) => new Set(ids.map(normalizeUuid)).size === ids.length,
      "Selected source IDs must be unique",
    )
    .optional(),
});

export const QuestionRewriteProviderSchema = z.enum(["mock", "openai-compatible"]);

const rewriteResponseShape = {
  questionId: z.uuidv4(),
  provider: QuestionRewriteProviderSchema,
  modelId: z.string().min(1),
};

export const ExamQuestionRewriteResponseSchema = z.strictObject({
  ...rewriteResponseShape,
  originalQuestion: ExamLeafQuestionSchema,
  proposedQuestion: ExamLeafQuestionSchema,
});

export const QuizQuestionRewriteResponseSchema = z.strictObject({
  ...rewriteResponseShape,
  originalQuestion: QuizQuestionSchema,
  proposedQuestion: QuizQuestionSchema,
});

export type QuestionRewriteRequest = z.infer<typeof QuestionRewriteRequestSchema>;
export type QuestionRewriteProvider = z.infer<typeof QuestionRewriteProviderSchema>;
export type ExamQuestionRewriteResponse = z.infer<typeof ExamQuestionRewriteResponseSchema>;
export type QuizQuestionRewriteResponse = z.infer<typeof QuizQuestionRewriteResponseSchema>;
