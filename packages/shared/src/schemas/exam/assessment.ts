import { z } from "zod";
import {
  AssessmentBaseSchema,
  GradedQuestionBaseSchema,
  SourceReferenceListSchema,
} from "../assessment.js";
import { PortableContentSchema } from "../portable-content.js";
import { ExamAnsweringPolicySchema, ExamMarkingGuidanceSchema } from "./common.js";
import {
  UuidV4Schema,
  computeNodeMarksBigInt,
  computeSectionMarksBigInt,
  nonWhitespaceString,
  normalizeUuid,
  recordUniqueEntityId,
  sumPositiveMarkUnitsBigInt,
  toBigIntMarkUnits,
  toSafeMarkUnits,
} from "./internal.js";

export const ExamLeafQuestionSchema = GradedQuestionBaseSchema.extend({
  kind: z.literal("question"),
  blueprintSlotId: UuidV4Schema.optional(),
  marking: ExamMarkingGuidanceSchema,
}).superRefine((question, ctx) => {
  const normalizedQuestionId = typeof question.id === "string" ? normalizeUuid(question.id) : null;
  const normalizedSlotId =
    typeof question.blueprintSlotId === "string" ? normalizeUuid(question.blueprintSlotId) : null;

  if (
    normalizedQuestionId !== null &&
    normalizedSlotId !== null &&
    normalizedSlotId === normalizedQuestionId
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["blueprintSlotId"],
      message: `blueprintSlotId "${question.blueprintSlotId}" must not equal owning question ID`,
    });
  }

  if (question.marking.mode === "criteria") {
    for (let index = 0; index < question.marking.criteria.length; index += 1) {
      const criterion = question.marking.criteria[index];
      if (!criterion || typeof criterion.id !== "string") {
        continue;
      }

      const normalizedCriterionId = normalizeUuid(criterion.id);
      if (normalizedQuestionId !== null && normalizedCriterionId === normalizedQuestionId) {
        ctx.addIssue({
          code: "custom",
          path: ["marking", "criteria", index, "id"],
          message: `Marking criterion ID "${criterion.id}" must not equal its owning question ID`,
        });
      }

      if (normalizedSlotId !== null && normalizedCriterionId === normalizedSlotId) {
        ctx.addIssue({
          code: "custom",
          path: ["marking", "criteria", index, "id"],
          message: `Marking criterion ID "${criterion.id}" must not equal blueprintSlotId "${question.blueprintSlotId}"`,
        });
      }
    }

    const leafUnits = toBigIntMarkUnits(question.marksHundredths);
    const criterionSum = sumPositiveMarkUnitsBigInt(
      question.marking.criteria.map((criterion) => criterion.marksHundredths),
    );

    if (leafUnits !== null && criterionSum.ok && criterionSum.total !== leafUnits) {
      ctx.addIssue({
        code: "custom",
        path: ["marking", "criteria"],
        message: `Allocated marking criteria sum (${criterionSum.total.toString()} hundredths) must equal leaf marks (${leafUnits.toString()} hundredths)`,
      });
    }
  }
});

export type ExamLeafQuestion = z.infer<typeof ExamLeafQuestionSchema>;

type ExamNodeLike = ExamLeafQuestion | ExamSubquestionGroup | ExamQuestionGroup;

function collectAssessmentNodeEntities(
  node: ExamNodeLike,
  basePath: Array<string | number>,
  ownedIds: Map<string, string>,
  slotAssociations: Map<string, { rawId: string; path: Array<string | number> }>,
  ctx: z.RefinementCtx,
): void {
  const label = node.kind === "question" ? "exam leaf question" : "exam question group";
  recordUniqueEntityId(ownedIds, node.id, label, [...basePath, "id"], ctx);

  if (typeof node.blueprintSlotId === "string") {
    const normalizedSlotId = normalizeUuid(node.blueprintSlotId);
    const slotPath = [...basePath, "blueprintSlotId"];
    if (slotAssociations.has(normalizedSlotId)) {
      ctx.addIssue({
        code: "custom",
        path: slotPath,
        message: `Duplicate blueprintSlotId "${node.blueprintSlotId}" is not allowed`,
      });
    } else {
      slotAssociations.set(normalizedSlotId, {
        rawId: node.blueprintSlotId,
        path: slotPath,
      });
    }
  }

  if (node.kind === "question") {
    if (node.marking.mode === "criteria") {
      for (let index = 0; index < node.marking.criteria.length; index += 1) {
        const criterion = node.marking.criteria[index];
        if (!criterion) {
          continue;
        }
        recordUniqueEntityId(
          ownedIds,
          criterion.id,
          "marking criterion",
          [...basePath, "marking", "criteria", index, "id"],
          ctx,
        );
      }
    }
    return;
  }

  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index];
    if (!child) {
      continue;
    }
    collectAssessmentNodeEntities(
      child,
      [...basePath, "children", index],
      ownedIds,
      slotAssociations,
      ctx,
    );
  }
}

function validateDisjointAssociationsFromOwned(
  ownedIds: Map<string, string>,
  associations: Map<string, { rawId: string; path: Array<string | number> }>,
  associationLabel: string,
  ctx: z.RefinementCtx,
): void {
  for (const [normalizedId, entry] of associations.entries()) {
    const ownedLabel = ownedIds.get(normalizedId);
    if (ownedLabel !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: entry.path,
        message: `${associationLabel} "${entry.rawId}" must not collide with owned ${ownedLabel} ID`,
      });
    }
  }
}

export const ExamSubquestionGroupSchema = z
  .strictObject({
    id: UuidV4Schema,
    kind: z.literal("group"),
    blueprintSlotId: UuidV4Schema.optional(),
    prompt: PortableContentSchema.optional(),
    sourceReferences: SourceReferenceListSchema,
    children: z
      .array(ExamLeafQuestionSchema)
      .min(1, "Exam subquestion group must contain at least one child question"),
  })
  .superRefine((group, ctx) => {
    const ownedIds = new Map<string, string>();
    const slotAssociations = new Map<string, { rawId: string; path: Array<string | number> }>();
    collectAssessmentNodeEntities(group, [], ownedIds, slotAssociations, ctx);
    validateDisjointAssociationsFromOwned(ownedIds, slotAssociations, "blueprintSlotId", ctx);

    const marksResult = computeNodeMarksBigInt(group);
    if (!marksResult.ok && marksResult.reason === "overflow") {
      ctx.addIssue({
        code: "custom",
        path: ["children"],
        message: "Derived subquestion group marks exceed the safe integer limit",
      });
    }
  });

export type ExamSubquestionGroup = z.infer<typeof ExamSubquestionGroupSchema>;

export const ExamSubquestionItemSchema = z.discriminatedUnion("kind", [
  ExamLeafQuestionSchema,
  ExamSubquestionGroupSchema,
]);

export type ExamSubquestionItem = z.infer<typeof ExamSubquestionItemSchema>;

export const ExamQuestionGroupSchema = z
  .strictObject({
    id: UuidV4Schema,
    kind: z.literal("group"),
    blueprintSlotId: UuidV4Schema.optional(),
    prompt: PortableContentSchema.optional(),
    sourceReferences: SourceReferenceListSchema,
    children: z
      .array(ExamSubquestionItemSchema)
      .min(1, "Exam question group must contain at least one child item"),
  })
  .superRefine((group, ctx) => {
    const ownedIds = new Map<string, string>();
    const slotAssociations = new Map<string, { rawId: string; path: Array<string | number> }>();
    collectAssessmentNodeEntities(group, [], ownedIds, slotAssociations, ctx);
    validateDisjointAssociationsFromOwned(ownedIds, slotAssociations, "blueprintSlotId", ctx);

    const marksResult = computeNodeMarksBigInt(group);
    if (!marksResult.ok && marksResult.reason === "overflow") {
      ctx.addIssue({
        code: "custom",
        path: ["children"],
        message: "Derived question group marks exceed the safe integer limit",
      });
    }
  });

export type ExamQuestionGroup = z.infer<typeof ExamQuestionGroupSchema>;

export const ExamQuestionItemSchema = z.discriminatedUnion("kind", [
  ExamLeafQuestionSchema,
  ExamQuestionGroupSchema,
]);

export type ExamQuestionItem = z.infer<typeof ExamQuestionItemSchema>;

export const ExamSectionSchema = z
  .strictObject({
    id: UuidV4Schema,
    blueprintSectionId: UuidV4Schema.optional(),
    title: nonWhitespaceString("Exam section title must contain non-whitespace text"),
    instructions: PortableContentSchema.optional(),
    answeringPolicy: ExamAnsweringPolicySchema,
    items: z
      .array(ExamQuestionItemSchema)
      .min(1, "Exam section must contain at least one question item"),
  })
  .superRefine((section, ctx) => {
    const ownedIds = new Map<string, string>();
    const slotAssociations = new Map<string, { rawId: string; path: Array<string | number> }>();

    recordUniqueEntityId(ownedIds, section.id, "exam section", ["id"], ctx);

    for (let index = 0; index < section.items.length; index += 1) {
      const item = section.items[index];
      if (!item) {
        continue;
      }
      collectAssessmentNodeEntities(item, ["items", index], ownedIds, slotAssociations, ctx);
    }

    if (typeof section.blueprintSectionId === "string") {
      const normalizedSectionAssocId = normalizeUuid(section.blueprintSectionId);
      const ownedLabel = ownedIds.get(normalizedSectionAssocId);
      if (ownedLabel !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["blueprintSectionId"],
          message: `blueprintSectionId "${section.blueprintSectionId}" must not collide with owned ${ownedLabel} ID`,
        });
      }

      const slotConflict = slotAssociations.get(normalizedSectionAssocId);
      if (slotConflict !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: slotConflict.path,
          message: `blueprintSlotId "${slotConflict.rawId}" must not overlap with blueprintSectionId "${section.blueprintSectionId}"`,
        });
      }
    }

    validateDisjointAssociationsFromOwned(ownedIds, slotAssociations, "blueprintSlotId", ctx);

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
              'All top-level items in an optional "choose" exam section must have equal derived total marks',
          });
          break;
        case "overflow-offered":
          ctx.addIssue({
            code: "custom",
            path: ["items"],
            message: "Derived exam section offered marks exceed the safe integer limit",
          });
          break;
        case "overflow-required":
          ctx.addIssue({
            code: "custom",
            path: ["answeringPolicy"],
            message: "Derived exam section required marks exceed the safe integer limit",
          });
          break;
        case "overflow-node":
        case "invalid":
          break;
      }
    }
  });

export type ExamSection = z.infer<typeof ExamSectionSchema>;

export const ExamAssessmentSchema = AssessmentBaseSchema.extend({
  kind: z.literal("exam"),
  blueprintId: UuidV4Schema.optional(),
  sections: z.array(ExamSectionSchema).min(1, "Exam assessment must contain at least one section"),
}).superRefine((assessment, ctx) => {
  const ownedIds = new Map<string, string>();
  const sectionAssociations = new Map<string, { rawId: string; path: Array<string | number> }>();
  const slotAssociations = new Map<string, { rawId: string; path: Array<string | number> }>();

  recordUniqueEntityId(ownedIds, assessment.id, "exam assessment root", ["id"], ctx);

  let paperOffered = 0n;
  let paperRequired = 0n;
  let allSectionsCalculable = true;

  for (let sectionIndex = 0; sectionIndex < assessment.sections.length; sectionIndex += 1) {
    const section = assessment.sections[sectionIndex];
    if (!section) {
      continue;
    }

    recordUniqueEntityId(
      ownedIds,
      section.id,
      "exam section",
      ["sections", sectionIndex, "id"],
      ctx,
    );

    if (typeof section.blueprintSectionId === "string") {
      const normalizedSecAssoc = normalizeUuid(section.blueprintSectionId);
      const secAssocPath: Array<string | number> = ["sections", sectionIndex, "blueprintSectionId"];

      if (sectionAssociations.has(normalizedSecAssoc)) {
        ctx.addIssue({
          code: "custom",
          path: secAssocPath,
          message: `Duplicate blueprintSectionId "${section.blueprintSectionId}" is not allowed`,
        });
      } else {
        sectionAssociations.set(normalizedSecAssoc, {
          rawId: section.blueprintSectionId,
          path: secAssocPath,
        });
      }
    }

    for (let itemIndex = 0; itemIndex < section.items.length; itemIndex += 1) {
      const item = section.items[itemIndex];
      if (!item) {
        continue;
      }

      collectAssessmentNodeEntities(
        item,
        ["sections", sectionIndex, "items", itemIndex],
        ownedIds,
        slotAssociations,
        ctx,
      );
    }

    const sectionMarks = computeSectionMarksBigInt(section);
    if (sectionMarks.ok) {
      paperOffered += sectionMarks.offered;
      paperRequired += sectionMarks.required;
    } else {
      allSectionsCalculable = false;
    }
  }

  // Optional blueprint association consistency rules (Section 18.2).
  if (assessment.blueprintId === undefined) {
    for (const entry of sectionAssociations.values()) {
      ctx.addIssue({
        code: "custom",
        path: entry.path,
        message: "blueprintSectionId requires assessment.blueprintId to be present",
      });
    }
    for (const entry of slotAssociations.values()) {
      ctx.addIssue({
        code: "custom",
        path: entry.path,
        message: "blueprintSlotId requires assessment.blueprintId to be present",
      });
    }
  } else if (typeof assessment.blueprintId === "string") {
    const normalizedBlueprintId = normalizeUuid(assessment.blueprintId);
    const ownedBlueprintCollision = ownedIds.get(normalizedBlueprintId);
    if (ownedBlueprintCollision !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["blueprintId"],
        message: `blueprintId "${assessment.blueprintId}" must not collide with owned ${ownedBlueprintCollision} ID`,
      });
    }

    for (const [normalizedSecAssoc, entry] of sectionAssociations.entries()) {
      if (normalizedSecAssoc === normalizedBlueprintId) {
        ctx.addIssue({
          code: "custom",
          path: entry.path,
          message: `blueprintSectionId "${entry.rawId}" must not equal assessment.blueprintId`,
        });
      }
    }

    for (const [normalizedSlotAssoc, entry] of slotAssociations.entries()) {
      if (normalizedSlotAssoc === normalizedBlueprintId) {
        ctx.addIssue({
          code: "custom",
          path: entry.path,
          message: `blueprintSlotId "${entry.rawId}" must not equal assessment.blueprintId`,
        });
      }
      if (sectionAssociations.has(normalizedSlotAssoc)) {
        ctx.addIssue({
          code: "custom",
          path: entry.path,
          message: `blueprintSlotId "${entry.rawId}" must not overlap with any blueprintSectionId`,
        });
      }
    }
  }

  validateDisjointAssociationsFromOwned(ownedIds, sectionAssociations, "blueprintSectionId", ctx);
  validateDisjointAssociationsFromOwned(ownedIds, slotAssociations, "blueprintSlotId", ctx);

  if (allSectionsCalculable && assessment.sections.length > 0) {
    if (toSafeMarkUnits(paperOffered) === null) {
      ctx.addIssue({
        code: "custom",
        path: ["sections"],
        message: "Derived examination offered marks exceed the safe integer limit",
      });
    }
    if (toSafeMarkUnits(paperRequired) === null) {
      ctx.addIssue({
        code: "custom",
        path: ["sections"],
        message: "Derived examination required marks exceed the safe integer limit",
      });
    }
  }
});

export type ExamAssessment = z.infer<typeof ExamAssessmentSchema>;
