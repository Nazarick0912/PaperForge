import { z } from "zod";
import {
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  MarkUnitsSchema,
  SourceReferenceListSchema,
} from "../assessment.js";
import { SourceReferenceSchema } from "../source-document.js";
import { AssessmentPresentationProfileSchema } from "../presentation-profile.js";
import { ExamAnsweringPolicySchema } from "./common.js";
import {
  UuidV4Schema,
  nonWhitespaceString,
  normalizeUuid,
  recordUniqueEntityId,
} from "./internal.js";

export const StatedMarkTotalSchema = z.strictObject({
  marksHundredths: MarkUnitsSchema,
  basis: z.enum(["offered", "required", "unknown"]),
});

export type StatedMarkTotal = z.infer<typeof StatedMarkTotalSchema>;

const StatedTotalsArraySchema = z
  .array(StatedMarkTotalSchema)
  .min(1, "statedTotals must contain at least one entry when supplied")
  .optional();

export const ExamBlueprintExtractionIssueCodeSchema = z.enum([
  "MISSING_MARKS",
  "INVALID_MARKS",
  "UNREADABLE_STRUCTURE",
  "TOTAL_MISMATCH",
  "SECTION_TOTAL_MISMATCH",
  "GROUP_TOTAL_MISMATCH",
  "UNEQUAL_OPTIONAL_MARKS",
  "INVALID_CHOICE_RULE",
  "UNSUPPORTED_OPTIONAL_PATTERN",
  "DEPTH_LIMIT_EXCEEDED",
  "EMPTY_SECTION",
  "EMPTY_GROUP",
  "OTHER_EXTRACTION_ISSUE",
]);

export type ExamBlueprintExtractionIssueCode = z.infer<
  typeof ExamBlueprintExtractionIssueCodeSchema
>;

export const ExamBlueprintExtractionIssueSchema = z.strictObject({
  code: ExamBlueprintExtractionIssueCodeSchema,
  severity: z.enum(["warning", "blocking"]),
  message: nonWhitespaceString("Extraction issue message must contain non-whitespace text"),
  resolution: z.literal("enter-mark").optional(),
  targetId: UuidV4Schema.optional(),
  sourceReference: SourceReferenceSchema.optional(),
  /** The other places a grouped finding covers, after `sourceReference`. */
  additionalSourceReferences: SourceReferenceListSchema.optional(),
  evidenceText: nonWhitespaceString(
    "Extraction issue evidence text must contain non-whitespace text",
  ).optional(),
});

export type ExamBlueprintExtractionIssue = z.infer<typeof ExamBlueprintExtractionIssueSchema>;

export const ExamBlueprintCandidateLeafSlotSchema = z.strictObject({
  id: UuidV4Schema,
  kind: z.literal("question"),
  marksHundredths: MarkUnitsSchema.optional(),
  cognitiveLevel: CognitiveLevelSchema.optional(),
  difficulty: DifficultyLevelSchema.optional(),
  guidance: nonWhitespaceString(
    "Candidate slot guidance must contain non-whitespace text",
  ).optional(),
});

export type ExamBlueprintCandidateLeafSlot = z.infer<typeof ExamBlueprintCandidateLeafSlotSchema>;

export const ExamBlueprintCandidateSubGroupSlotSchema = z.strictObject({
  id: UuidV4Schema,
  kind: z.literal("group"),
  guidance: nonWhitespaceString(
    "Candidate group guidance must contain non-whitespace text",
  ).optional(),
  statedTotals: StatedTotalsArraySchema,
  children: z.array(ExamBlueprintCandidateLeafSlotSchema),
});

export type ExamBlueprintCandidateSubGroupSlot = z.infer<
  typeof ExamBlueprintCandidateSubGroupSlotSchema
>;

export const ExamBlueprintCandidateSubItemSchema = z.discriminatedUnion("kind", [
  ExamBlueprintCandidateLeafSlotSchema,
  ExamBlueprintCandidateSubGroupSlotSchema,
]);

export type ExamBlueprintCandidateSubItem = z.infer<typeof ExamBlueprintCandidateSubItemSchema>;

export const ExamBlueprintCandidateGroupSlotSchema = z.strictObject({
  id: UuidV4Schema,
  kind: z.literal("group"),
  guidance: nonWhitespaceString(
    "Candidate group guidance must contain non-whitespace text",
  ).optional(),
  statedTotals: StatedTotalsArraySchema,
  children: z.array(ExamBlueprintCandidateSubItemSchema),
});

export type ExamBlueprintCandidateGroupSlot = z.infer<typeof ExamBlueprintCandidateGroupSlotSchema>;

export const ExamBlueprintCandidateItemSchema = z.discriminatedUnion("kind", [
  ExamBlueprintCandidateLeafSlotSchema,
  ExamBlueprintCandidateGroupSlotSchema,
]);

export type ExamBlueprintCandidateItem = z.infer<typeof ExamBlueprintCandidateItemSchema>;

export const ExamBlueprintCandidateSectionSchema = z.strictObject({
  id: UuidV4Schema,
  title: nonWhitespaceString("Candidate section title must contain non-whitespace text").optional(),
  instructions: nonWhitespaceString(
    "Candidate section instructions must contain non-whitespace text",
  ).optional(),
  answeringPolicy: ExamAnsweringPolicySchema.optional(),
  targetDifficulty: DifficultyLevelSchema.optional(),
  statedTotals: StatedTotalsArraySchema,
  items: z.array(ExamBlueprintCandidateItemSchema),
});

export type ExamBlueprintCandidateSection = z.infer<typeof ExamBlueprintCandidateSectionSchema>;

type CandidateNodeLike =
  | ExamBlueprintCandidateLeafSlot
  | ExamBlueprintCandidateSubGroupSlot
  | ExamBlueprintCandidateGroupSlot;

function collectCandidateNodeIds(
  node: CandidateNodeLike,
  basePath: Array<string | number>,
  seenIds: Map<string, string>,
  ctx: z.RefinementCtx,
): void {
  const label = node.kind === "question" ? "candidate leaf slot" : "candidate group slot";
  recordUniqueEntityId(seenIds, node.id, label, [...basePath, "id"], ctx);

  if (node.kind === "group") {
    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index];
      if (!child) {
        continue;
      }
      collectCandidateNodeIds(child, [...basePath, "children", index], seenIds, ctx);
    }
  }
}

export const ExamBlueprintCandidateSchema = z
  .strictObject({
    id: UuidV4Schema,
    title: nonWhitespaceString("Candidate title must contain non-whitespace text").optional(),
    presentationProfile: AssessmentPresentationProfileSchema.optional(),
    targetDifficulty: DifficultyLevelSchema.optional(),
    structuralSourceReferences: SourceReferenceListSchema,
    statedTotals: StatedTotalsArraySchema,
    sections: z.array(ExamBlueprintCandidateSectionSchema),
    extractionIssues: z.array(ExamBlueprintExtractionIssueSchema),
  })
  .superRefine((candidate, ctx) => {
    const ownedIds = new Map<string, string>();
    recordUniqueEntityId(ownedIds, candidate.id, "candidate root", ["id"], ctx);

    for (let sectionIndex = 0; sectionIndex < candidate.sections.length; sectionIndex += 1) {
      const section = candidate.sections[sectionIndex];
      if (!section) {
        continue;
      }

      recordUniqueEntityId(
        ownedIds,
        section.id,
        "candidate section",
        ["sections", sectionIndex, "id"],
        ctx,
      );

      for (let itemIndex = 0; itemIndex < section.items.length; itemIndex += 1) {
        const item = section.items[itemIndex];
        if (!item) {
          continue;
        }

        collectCandidateNodeIds(
          item,
          ["sections", sectionIndex, "items", itemIndex],
          ownedIds,
          ctx,
        );
      }
    }

    for (let issueIndex = 0; issueIndex < candidate.extractionIssues.length; issueIndex += 1) {
      const issue = candidate.extractionIssues[issueIndex];
      if (!issue || issue.targetId === undefined || typeof issue.targetId !== "string") {
        continue;
      }

      if (!ownedIds.has(normalizeUuid(issue.targetId))) {
        ctx.addIssue({
          code: "custom",
          path: ["extractionIssues", issueIndex, "targetId"],
          message: `Extraction issue targetId "${issue.targetId}" does not resolve to an owned entity in this candidate`,
        });
      }
    }
  });

export type ExamBlueprintCandidate = z.infer<typeof ExamBlueprintCandidateSchema>;
