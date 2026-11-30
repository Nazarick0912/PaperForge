import { z } from "zod";
import { AssessmentBaseSchema } from "../assessment.js";
import { recordUniqueEntityId, sumQuizQuestionMarksBigInt } from "./internal.js";
import { QuizQuestionSchema } from "./questions.js";

export const QuizAssessmentSchema = AssessmentBaseSchema.extend({
  kind: z.literal("quiz"),
  questions: z
    .array(QuizQuestionSchema)
    .min(1, "Quiz assessment must contain at least one question"),
}).superRefine((assessment, ctx) => {
  const ownedIds = new Map<string, string>();
  recordUniqueEntityId(ownedIds, assessment.id, "quiz assessment root", ["id"], ctx);

  for (let questionIndex = 0; questionIndex < assessment.questions.length; questionIndex += 1) {
    const question = assessment.questions[questionIndex];
    if (!question) {
      continue;
    }

    recordUniqueEntityId(
      ownedIds,
      question.id,
      "quiz question",
      ["questions", questionIndex, "id"],
      ctx,
    );

    if (question.kind === "mcq") {
      for (let optionIndex = 0; optionIndex < question.options.length; optionIndex += 1) {
        const option = question.options[optionIndex];
        if (!option) {
          continue;
        }

        recordUniqueEntityId(
          ownedIds,
          option.id,
          "MCQ option",
          ["questions", questionIndex, "options", optionIndex, "id"],
          ctx,
        );
      }
    }
  }

  const markSum = sumQuizQuestionMarksBigInt(assessment.questions);
  if (markSum.ok && markSum.safe === null) {
    ctx.addIssue({
      code: "custom",
      path: ["questions"],
      message: "Derived quiz total marks exceed the safe integer limit",
    });
  }
});

export type QuizAssessment = z.infer<typeof QuizAssessmentSchema>;
