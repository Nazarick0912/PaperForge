import { z } from "zod";
import {
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  MarkUnitsSchema,
  SourceReferenceListSchema,
} from "../assessment.js";
import { ExamAnsweringPolicySchema } from "./common.js";
import { AssessmentPresentationProfileSchema } from "../presentation-profile.js";
import {
  type MarkCalculableNode,
  UuidV4Schema,
  computeNodeMarksBigInt,
  computeSectionMarksBigInt,
  nonWhitespaceString,
  recordUniqueEntityId,
  toSafeMarkUnits,
} from "./internal.js";

function collectBlueprintNodeIds(
  node: MarkCalculableNode,
  basePath: Array<string | number>,
  seenIds: Map<string, string>,
  ctx: z.RefinementCtx,
): void {
  const label = node.kind === "question" ? "blueprint leaf slot" : "blueprint group slot";
  recordUniqueEntityId(seenIds, node.id, label, [...basePath, "id"], ctx);

  if (node.kind === "group") {
    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index];
      if (!child) {
        continue;
      }
      collectBlueprintNodeIds(child, [...basePath, "children", index], seenIds, ctx);
    }
  }
}

export const ExamBlueprintLeafSlotSchema = z.strictObject({
  id: UuidV4Schema,
  kind: z.literal("question"),
  marksHundredths: MarkUnitsSchema,
  cognitiveLevel: CognitiveLevelSchema.optional(),
  difficulty: DifficultyLevelSchema.optional(),
  guidance: nonWhitespaceString(
    "Blueprint slot guidance must contain non-whitespace text",
  ).optional(),
});

export type ExamBlueprintLeafSlot = z.infer<typeof ExamBlueprintLeafSlotSchema>;

export const ExamBlueprintSubGroupSlotSchema = z
  .strictObject({
    id: UuidV4Schema,
    kind: z.literal("group"),
    guidance: nonWhitespaceString(
      "Blueprint group guidance must contain non-whitespace text",
    ).optional(),
    children: z
      .array(ExamBlueprintLeafSlotSchema)
      .min(1, "Blueprint subgroup slot must contain at least one child slot"),
  })
  .superRefine((group, ctx) => {
    const seenIds = new Map<string, string>();
    collectBlueprintNodeIds(group, [], seenIds, ctx);

    const marksResult = computeNodeMarksBigInt(group);
    if (!marksResult.ok && marksResult.reason === "overflow") {
      ctx.addIssue({
        code: "custom",
        path: ["children"],
        message: "Derived blueprint subgroup marks exceed the safe integer limit",
      });
    }
  });

export type ExamBlueprintSubGroupSlot = z.infer<typeof ExamBlueprintSubGroupSlotSchema>;

export const ExamBlueprintSubItemSchema = z.discriminatedUnion("kind", [
  ExamBlueprintLeafSlotSchema,
  ExamBlueprintSubGroupSlotSchema,
]);

export type ExamBlueprintSubItem = z.infer<typeof ExamBlueprintSubItemSchema>;

export const ExamBlueprintGroupSlotSchema = z
  .strictObject({
    id: UuidV4Schema,
    kind: z.literal("group"),
    guidance: nonWhitespaceString(
      "Blueprint group guidance must contain non-whitespace text",
    ).optional(),
    children: z
      .array(ExamBlueprintSubItemSchema)
      .min(1, "Blueprint group slot must contain at least one child slot"),
  })
  .superRefine((group, ctx) => {
    const seenIds = new Map<string, string>();
    collectBlueprintNodeIds(group, [], seenIds, ctx);

    const marksResult = computeNodeMarksBigInt(group);
    if (!marksResult.ok && marksResult.reason === "overflow") {
      ctx.addIssue({
        code: "custom",
        path: ["children"],
        message: "Derived blueprint group marks exceed the safe integer limit",
      });
    }
  });

export type ExamBlueprintGroupSlot = z.infer<typeof ExamBlueprintGroupSlotSchema>;

export const ExamBlueprintItemSchema = z.discriminatedUnion("kind", [
  ExamBlueprintLeafSlotSchema,
  ExamBlueprintGroupSlotSchema,
]);

export type ExamBlueprintItem = z.infer<typeof ExamBlueprintItemSchema>;

export const ExamBlueprintSectionSchema = z
  .strictObject({
    id: UuidV4Schema,
    title: nonWhitespaceString("Blueprint section title must contain non-whitespace text"),
    instructions: nonWhitespaceString(
      "Blueprint section instructions must contain non-whitespace text",
    ).optional(),
    answeringPolicy: ExamAnsweringPolicySchema,
    targetDifficulty: DifficultyLevelSchema.optional(),
    items: z
      .array(ExamBlueprintItemSchema)
      .min(1, "Blueprint section must contain at least one question slot"),
  })
  .superRefine((section, ctx) => {
    const seenIds = new Map<string, string>();
    recordUniqueEntityId(seenIds, section.id, "blueprint section", ["id"], ctx);

    for (let index = 0; index < section.items.length; index += 1) {
      const item = section.items[index];
      if (!item) {
        continue;
      }
      collectBlueprintNodeIds(item, ["items", index], seenIds, ctx);
    }

    const sectionMarks = computeSectionMarksBigInt(section);
    if (!sectionMarks.ok) {
      switch (sectionMarks.reason) {
        case "invalid-choice-count":
          ctx.addIssue({
            code: "custom",
            path: ["answeringPolicy", "requiredCount"],
            message:
              'Optional "choose" answering policy requires 1 <= requiredCount < items.length (use "all" when all items are compulsory)',
          });
          break;
        case "unequal-optional-marks":
          ctx.addIssue({
            code: "custom",
            path: ["items", sectionMarks.mismatchItemIndex ?? 0],
            message:
              'All top-level items in an optional "choose" blueprint section must have equal derived total marks',
          });
          break;
        case "overflow-offered":
          ctx.addIssue({
            code: "custom",
            path: ["items"],
            message: "Derived blueprint section offered marks exceed the safe integer limit",
          });
          break;
        case "overflow-required":
          ctx.addIssue({
            code: "custom",
            path: ["answeringPolicy"],
            message: "Derived blueprint section required marks exceed the safe integer limit",
          });
          break;
        case "overflow-node":
        case "invalid":
          break;
      }
    }
  });

export type ExamBlueprintSection = z.infer<typeof ExamBlueprintSectionSchema>;

export const ExamBlueprintSchema = z
  .strictObject({
    id: UuidV4Schema,
    title: nonWhitespaceString("Blueprint title must contain non-whitespace text"),
    presentationProfile: AssessmentPresentationProfileSchema.optional(),
    targetDifficulty: DifficultyLevelSchema.optional(),
    structuralSourceReferences: SourceReferenceListSchema,
    sections: z
      .array(ExamBlueprintSectionSchema)
      .min(1, "Exam blueprint must contain at least one section"),
  })
  .superRefine((blueprint, ctx) => {
    const seenIds = new Map<string, string>();
    recordUniqueEntityId(seenIds, blueprint.id, "blueprint root", ["id"], ctx);

    let paperOffered = 0n;
    let paperRequired = 0n;
    let allSectionsCalculable = true;

    for (let sectionIndex = 0; sectionIndex < blueprint.sections.length; sectionIndex += 1) {
      const section = blueprint.sections[sectionIndex];
      if (!section) {
        continue;
      }

      recordUniqueEntityId(
        seenIds,
        section.id,
        "blueprint section",
        ["sections", sectionIndex, "id"],
        ctx,
      );

      for (let itemIndex = 0; itemIndex < section.items.length; itemIndex += 1) {
        const item = section.items[itemIndex];
        if (!item) {
          continue;
        }
        collectBlueprintNodeIds(item, ["sections", sectionIndex, "items", itemIndex], seenIds, ctx);
      }

      const sectionMarks = computeSectionMarksBigInt(section);
      if (sectionMarks.ok) {
        paperOffered += sectionMarks.offered;
        paperRequired += sectionMarks.required;
      } else {
        allSectionsCalculable = false;
      }
    }

    if (allSectionsCalculable && blueprint.sections.length > 0) {
      if (toSafeMarkUnits(paperOffered) === null) {
        ctx.addIssue({
          code: "custom",
          path: ["sections"],
          message: "Derived blueprint offered marks exceed the safe integer limit",
        });
      }
      if (toSafeMarkUnits(paperRequired) === null) {
        ctx.addIssue({
          code: "custom",
          path: ["sections"],
          message: "Derived blueprint required marks exceed the safe integer limit",
        });
      }
    }
  });

export type ExamBlueprint = z.infer<typeof ExamBlueprintSchema>;
