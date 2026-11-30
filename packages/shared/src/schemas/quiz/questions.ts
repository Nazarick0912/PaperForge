import { z } from "zod";
import {
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  GradedQuestionBaseSchema,
  MarkUnitsSchema,
  SourceReferenceListSchema,
} from "../assessment.js";
import { InlineNodeSchema, PortableContentSchema } from "../portable-content.js";
import {
  UuidV4Schema,
  hasMeaningfulInlines,
  nonWhitespaceString,
  normalizeUuid,
  validateAcceptedTextAnswers,
} from "./internal.js";

export const QuizTextMatchingPolicySchema = z.strictObject({
  caseSensitive: z.boolean(),
  trimWhitespace: z.boolean(),
});

export type QuizTextMatchingPolicy = z.infer<typeof QuizTextMatchingPolicySchema>;

const AcceptedAnswerTextSchema = nonWhitespaceString(
  "Accepted answer must contain non-whitespace text",
);

const QuizQuestionBaseSchema = GradedQuestionBaseSchema.extend({
  explanation: PortableContentSchema,
});

export const QuizMcqOptionSchema = z.strictObject({
  id: UuidV4Schema,
  content: PortableContentSchema,
});

export type QuizMcqOption = z.infer<typeof QuizMcqOptionSchema>;

export const QuizMcqQuestionSchema = QuizQuestionBaseSchema.extend({
  kind: z.literal("mcq"),
  options: z
    .array(QuizMcqOptionSchema)
    .min(2, "Multiple-choice question must contain at least two options"),
  correctOptionId: UuidV4Schema,
}).superRefine((question, ctx) => {
  const normalizedQuestionId = typeof question.id === "string" ? normalizeUuid(question.id) : null;
  const seenOptionIds = new Set<string>();

  for (let index = 0; index < question.options.length; index += 1) {
    const option = question.options[index];
    if (!option || typeof option.id !== "string") {
      continue;
    }

    const normalizedOptionId = normalizeUuid(option.id);
    if (normalizedQuestionId !== null && normalizedOptionId === normalizedQuestionId) {
      ctx.addIssue({
        code: "custom",
        path: ["options", index, "id"],
        message: `Option ID "${option.id}" must not equal its owning question ID`,
      });
    }

    if (seenOptionIds.has(normalizedOptionId)) {
      ctx.addIssue({
        code: "custom",
        path: ["options", index, "id"],
        message: `Duplicate option ID "${option.id}" is not allowed within a question`,
      });
    } else {
      seenOptionIds.add(normalizedOptionId);
    }
  }

  if (typeof question.correctOptionId === "string") {
    const normalizedCorrectId = normalizeUuid(question.correctOptionId);
    if (!seenOptionIds.has(normalizedCorrectId)) {
      ctx.addIssue({
        code: "custom",
        path: ["correctOptionId"],
        message: `correctOptionId "${question.correctOptionId}" does not match any option in this question`,
      });
    }
  }
});

export type QuizMcqQuestion = z.infer<typeof QuizMcqQuestionSchema>;

export const QuizTrueFalseQuestionSchema = QuizQuestionBaseSchema.extend({
  kind: z.literal("trueFalse"),
  correctAnswer: z.boolean(),
});

export type QuizTrueFalseQuestion = z.infer<typeof QuizTrueFalseQuestionSchema>;

export const QuizFillInBlankPromptSchema = z
  .strictObject({
    before: z.array(InlineNodeSchema),
    after: z.array(InlineNodeSchema),
  })
  .superRefine((blankPrompt, ctx) => {
    if (!hasMeaningfulInlines(blankPrompt.before) && !hasMeaningfulInlines(blankPrompt.after)) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message:
          "Fill-in-the-blank sentence must contain meaningful text or inline math before or after the blank",
      });
    }
  });

export type QuizFillInBlankPrompt = z.infer<typeof QuizFillInBlankPromptSchema>;

export const QuizFillInBlankQuestionSchema = z
  .strictObject({
    id: UuidV4Schema,
    kind: z.literal("fillInBlank"),
    context: PortableContentSchema.optional(),
    blankSentence: QuizFillInBlankPromptSchema,
    acceptedAnswers: z
      .array(AcceptedAnswerTextSchema)
      .min(1, "Fill-in-the-blank question must contain at least one accepted answer"),
    matchingPolicy: QuizTextMatchingPolicySchema,
    sourceReferences: SourceReferenceListSchema,
    cognitiveLevel: CognitiveLevelSchema.optional(),
    difficulty: DifficultyLevelSchema.optional(),
    marksHundredths: MarkUnitsSchema,
    explanation: PortableContentSchema,
  })
  .superRefine((question, ctx) => {
    validateAcceptedTextAnswers(
      question.acceptedAnswers,
      question.matchingPolicy,
      ["acceptedAnswers"],
      ctx,
    );
  });

export type QuizFillInBlankQuestion = z.infer<typeof QuizFillInBlankQuestionSchema>;

const ExactShortAnswerResponseSchema = z
  .strictObject({
    mode: z.literal("exact"),
    acceptedAnswers: z
      .array(AcceptedAnswerTextSchema)
      .min(1, "Exact short-answer question must contain at least one accepted answer"),
    matchingPolicy: QuizTextMatchingPolicySchema,
  })
  .superRefine((response, ctx) => {
    validateAcceptedTextAnswers(
      response.acceptedAnswers,
      response.matchingPolicy,
      ["acceptedAnswers"],
      ctx,
    );
  });

const ModelAnswerShortAnswerResponseSchema = z.strictObject({
  mode: z.literal("modelAnswer"),
  modelAnswer: PortableContentSchema,
  guidance: PortableContentSchema.optional(),
});

export const QuizShortAnswerResponseSchema = z.discriminatedUnion("mode", [
  ExactShortAnswerResponseSchema,
  ModelAnswerShortAnswerResponseSchema,
]);

export type QuizShortAnswerResponse = z.infer<typeof QuizShortAnswerResponseSchema>;

export const QuizShortAnswerQuestionSchema = QuizQuestionBaseSchema.extend({
  kind: z.literal("shortAnswer"),
  answer: QuizShortAnswerResponseSchema,
});

export type QuizShortAnswerQuestion = z.infer<typeof QuizShortAnswerQuestionSchema>;

export const QuizQuestionSchema = z.discriminatedUnion("kind", [
  QuizMcqQuestionSchema,
  QuizTrueFalseQuestionSchema,
  QuizFillInBlankQuestionSchema,
  QuizShortAnswerQuestionSchema,
]);

export type QuizQuestion = z.infer<typeof QuizQuestionSchema>;
