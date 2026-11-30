import { z } from "zod";
import { MarkUnitsSchema } from "../assessment.js";
import { PortableContentSchema } from "../portable-content.js";
import {
  PositiveSafeIntegerSchema,
  UuidV4Schema,
  normalizeUuid,
  sumPositiveMarkUnitsBigInt,
} from "./internal.js";

export const ExamAnsweringPolicySchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("all"),
  }),
  z.strictObject({
    mode: z.literal("choose"),
    requiredCount: PositiveSafeIntegerSchema,
  }),
]);

export type ExamAnsweringPolicy = z.infer<typeof ExamAnsweringPolicySchema>;

export const ExamMarkingCriterionSchema = z.strictObject({
  id: UuidV4Schema,
  description: PortableContentSchema,
  marksHundredths: MarkUnitsSchema,
});

export type ExamMarkingCriterion = z.infer<typeof ExamMarkingCriterionSchema>;

const DescriptiveMarkingGuidanceSchema = z.strictObject({
  mode: z.literal("descriptive"),
  modelAnswer: PortableContentSchema,
  guidance: PortableContentSchema,
});

const CriteriaMarkingGuidanceSchema = z
  .strictObject({
    mode: z.literal("criteria"),
    modelAnswer: PortableContentSchema,
    criteria: z
      .array(ExamMarkingCriterionSchema)
      .min(1, "Criteria marking guidance must contain at least one marking criterion"),
    notes: PortableContentSchema.optional(),
  })
  .superRefine((marking, ctx) => {
    const seenCriterionIds = new Set<string>();

    for (let index = 0; index < marking.criteria.length; index += 1) {
      const criterion = marking.criteria[index];
      if (!criterion || typeof criterion.id !== "string") {
        continue;
      }

      const normalizedId = normalizeUuid(criterion.id);
      if (seenCriterionIds.has(normalizedId)) {
        ctx.addIssue({
          code: "custom",
          path: ["criteria", index, "id"],
          message: `Duplicate marking criterion ID "${criterion.id}" is not allowed`,
        });
      } else {
        seenCriterionIds.add(normalizedId);
      }
    }

    const sumResult = sumPositiveMarkUnitsBigInt(
      marking.criteria.map((criterion) => criterion.marksHundredths),
    );
    if (sumResult.ok && sumResult.safe === null) {
      ctx.addIssue({
        code: "custom",
        path: ["criteria"],
        message: "Aggregate marking criterion marks exceed the safe integer limit",
      });
    }
  });

export const ExamMarkingGuidanceSchema = z.discriminatedUnion("mode", [
  DescriptiveMarkingGuidanceSchema,
  CriteriaMarkingGuidanceSchema,
]);

export type ExamMarkingGuidance = z.infer<typeof ExamMarkingGuidanceSchema>;
