import { z } from "zod";
import {
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  MARK_UNITS_PER_MARK,
  MarkUnitsSchema,
  SourceReferenceListSchema,
  formatMarkUnits,
  parseMarkUnits,
} from "./assessment.js";
import { ExamAssessmentSchema } from "./exam/assessment.js";
import {
  AssessmentPresentationProfileSchema,
  type AssessmentPresentationProfile,
} from "./presentation-profile.js";
import {
  ExamBlueprintCandidateSchema,
  ExamBlueprintExtractionIssueCodeSchema,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateGroupSlot,
  type ExamBlueprintCandidateItem,
  type ExamBlueprintCandidateLeafSlot,
  type ExamBlueprintCandidateSection,
  type ExamBlueprintCandidateSubGroupSlot,
  type ExamBlueprintCandidateSubItem,
  type ExamBlueprintExtractionIssue,
  type StatedMarkTotal,
} from "./exam/blueprint-candidate.js";
import type {
  ExamBlueprintCandidateMarksInput,
  ExamBlueprintCandidateMarksNodeInput,
  ExamBlueprintCandidateMarksSummary,
  ExamBlueprintCandidateMarkValue,
} from "./exam/validation.js";
import { ExamBlueprintSchema, type ExamBlueprintItem } from "./exam/blueprint.js";
import {
  PositiveSafeIntegerSchema,
  nonWhitespaceString,
  normalizeUuid,
  recordUniqueEntityId,
} from "./exam/internal.js";
import { SourceReferenceSchema } from "./source-document.js";
import { UuidV4Schema } from "./source-primitives.js";

export const EXAM_INTENT_HEADER = "X-PaperForge-Intent";
export const EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE = "exam-blueprint-extraction";
export const EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE = "exam-blueprint-lifecycle";
export const EXAM_GENERATION_INTENT_VALUE = "exam-generation";

export const EXAM_BLUEPRINT_DRAFT_LIMITS = Object.freeze({
  maxTextLength: 2_000,
  maxRawInputLength: 64,
  maxReviewNoteLength: 1_000,
  minBlockingResolutionNoteLength: 3,
  maxSections: 64,
  maxSectionItems: 200,
  maxGroupChildren: 100,
  maxTotalNodes: 1_000,
  maxReviewDecisions: 256,
  maxConfirmedBlueprintBytes: 256 * 1024,
});

export const EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS = 500;

export const ExamBlueprintExtractionModeSchema = z.enum([
  "offline",
  "live-gemini",
  "openai-compatible",
]);
export type ExamBlueprintExtractionMode = z.infer<typeof ExamBlueprintExtractionModeSchema>;

export const ExamBlueprintAiUnavailableReasonSchema = z.enum([
  "disabled",
  "authorization-unavailable",
  "authorization-already-consumed",
  "source-not-found",
  "source-unusable",
  "source-evidence-changed",
  "insufficient-budget",
  "active-operation",
  "accounting-faulted",
]);
export type ExamBlueprintAiUnavailableReason = z.infer<
  typeof ExamBlueprintAiUnavailableReasonSchema
>;

export const ExamBlueprintExtractionProvenanceSchema = z.strictObject({
  mode: ExamBlueprintExtractionModeSchema,
  modelId: nonWhitespaceString("Model identifier must not be empty").max(128).optional(),
  promptVersion: nonWhitespaceString("Prompt version must not be empty").max(128).optional(),
  responseSchemaVersion: nonWhitespaceString("Response schema version must not be empty")
    .max(128)
    .optional(),
  attemptId: UuidV4Schema.optional(),
  measuredMicroMyr: z.number().int().nonnegative().optional(),
});
export type ExamBlueprintExtractionProvenance = z.infer<
  typeof ExamBlueprintExtractionProvenanceSchema
>;

export const ExamBlueprintDocumentAuthorizationStatusSchema = z.strictObject({
  authorized: z.boolean(),
  guidanceMode: z.enum(["none", "fixed"]),
  reason: nonWhitespaceString("Authorization status reason must not be empty").max(500).optional(),
});
export type ExamBlueprintDocumentAuthorizationStatus = z.infer<
  typeof ExamBlueprintDocumentAuthorizationStatusSchema
>;

export const ExamBlueprintExtractionCapabilitiesResponseSchema = z.strictObject({
  defaultMode: z.literal("offline"),
  aiAssistEnabled: z.boolean(),
  aiAssistAvailable: z.boolean(),
  unavailableCode: ExamBlueprintAiUnavailableReasonSchema.optional(),
  unavailableMessage: nonWhitespaceString("Unavailable message must not be empty")
    .max(500)
    .optional(),
  modelId: nonWhitespaceString("Model identifier must not be empty").max(128).optional(),
  maxOutputTokens: PositiveSafeIntegerSchema.optional(),
  conservativeReservationMicroMyr: PositiveSafeIntegerSchema.optional(),
  remainingMonthlyAllowanceMicroMyr: z.number().int().nonnegative().optional(),
  requiresExternalDisclosure: z.literal(true),
  documentAuthorization: ExamBlueprintDocumentAuthorizationStatusSchema.optional(),
});
export type ExamBlueprintExtractionCapabilitiesResponse = z.infer<
  typeof ExamBlueprintExtractionCapabilitiesResponseSchema
>;

/**
 * Request body for extracting an unsaved `ExamBlueprintCandidate` from one persisted whole
 * examination source. Rejects unknown keys so clients cannot inject fabricated source evidence,
 * trusted operator attestations, arbitrary model settings, or budget overrides.
 */
export const ExamBlueprintExtractionRequestSchema = z
  .strictObject({
    documentId: UuidV4Schema,
    mode: ExamBlueprintExtractionModeSchema.optional(),
    guidance: z.string().max(EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS).optional(),
    externalProviderAcknowledged: z.boolean().optional(),
    requestId: UuidV4Schema.optional(),
  })
  .superRefine((value, ctx) => {
    const mode = value.mode ?? "offline";
    if (mode === "offline") {
      if (value.guidance !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["guidance"],
          message: "Educator guidance is only supported for opt-in live-gemini extraction",
        });
      }
      if (value.externalProviderAcknowledged !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["externalProviderAcknowledged"],
          message:
            "External provider acknowledgment is only supported for opt-in live-gemini extraction",
        });
      }
      if (value.requestId !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["requestId"],
          message: "Extraction requestId is only supported for opt-in live-gemini extraction",
        });
      }
    }
  });
export type ExamBlueprintExtractionRequest = z.infer<typeof ExamBlueprintExtractionRequestSchema>;

/**
 * Recovery-only request body for checking whether a previously completed live-gemini blueprint
 * extraction result is staged for a logical `requestId`. Never authorizes or triggers provider
 * dispatch.
 */
export const ExamBlueprintExtractionRecoveryRequestSchema = z.strictObject({
  documentId: UuidV4Schema,
  requestId: UuidV4Schema,
  guidance: z.string().max(EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS).optional(),
});
export type ExamBlueprintExtractionRecoveryRequest = z.infer<
  typeof ExamBlueprintExtractionRecoveryRequestSchema
>;

/**
 * Response body for examination blueprint extraction. Returns an unsaved, unconfirmed
 * candidate paired with the authoritative execution mode and optional provenance.
 */
export const ExamBlueprintExtractionResponseSchema = z.strictObject({
  mode: ExamBlueprintExtractionModeSchema,
  candidate: ExamBlueprintCandidateSchema,
  provenance: ExamBlueprintExtractionProvenanceSchema.optional(),
  stagedCandidateId: UuidV4Schema.optional(),
  recovered: z.boolean().optional(),
});
export type ExamBlueprintExtractionResponse = z.infer<typeof ExamBlueprintExtractionResponseSchema>;

const IsoTimestampSchema = z.iso.datetime({ offset: true });
const BoundedDraftTextSchema = z.string().max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxTextLength);
const BoundedRawInputSchema = z.string().max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxRawInputLength);
const FindingKeySchema = z
  .string()
  .regex(/^f\d+:[a-z_]+:[0-9a-f]{16}$/, "Invalid examination blueprint finding key");
const ContextFingerprintSchema = z
  .string()
  .regex(/^ctx:[0-9a-f]{16}$/, "Invalid examination blueprint review context fingerprint");

export const ExamBlueprintDraftAnsweringPolicyModeSchema = z.enum(["unset", "all", "choose"]);
export type ExamBlueprintDraftAnsweringPolicyMode = z.infer<
  typeof ExamBlueprintDraftAnsweringPolicyModeSchema
>;

export const ExamBlueprintDraftLeafSlotSchema = z.strictObject({
  id: UuidV4Schema,
  kind: z.literal("question"),
  rawMarks: BoundedRawInputSchema,
  cognitiveLevel: CognitiveLevelSchema.optional(),
  difficulty: DifficultyLevelSchema.optional(),
  guidance: BoundedDraftTextSchema,
});
export type ExamBlueprintDraftLeafSlot = z.infer<typeof ExamBlueprintDraftLeafSlotSchema>;

export const ExamBlueprintDraftSubGroupSlotSchema = z.strictObject({
  id: UuidV4Schema,
  kind: z.literal("group"),
  guidance: BoundedDraftTextSchema,
  children: z
    .array(ExamBlueprintDraftLeafSlotSchema)
    .max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxGroupChildren),
});
export type ExamBlueprintDraftSubGroupSlot = z.infer<typeof ExamBlueprintDraftSubGroupSlotSchema>;

export const ExamBlueprintDraftSubItemSchema = z.discriminatedUnion("kind", [
  ExamBlueprintDraftLeafSlotSchema,
  ExamBlueprintDraftSubGroupSlotSchema,
]);
export type ExamBlueprintDraftSubItem = z.infer<typeof ExamBlueprintDraftSubItemSchema>;

export const ExamBlueprintDraftGroupSlotSchema = z.strictObject({
  id: UuidV4Schema,
  kind: z.literal("group"),
  guidance: BoundedDraftTextSchema,
  children: z
    .array(ExamBlueprintDraftSubItemSchema)
    .max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxGroupChildren),
});
export type ExamBlueprintDraftGroupSlot = z.infer<typeof ExamBlueprintDraftGroupSlotSchema>;

export const ExamBlueprintDraftItemSchema = z.discriminatedUnion("kind", [
  ExamBlueprintDraftLeafSlotSchema,
  ExamBlueprintDraftGroupSlotSchema,
]);
export type ExamBlueprintDraftItem = z.infer<typeof ExamBlueprintDraftItemSchema>;

export const ExamBlueprintDraftSectionSchema = z.strictObject({
  id: UuidV4Schema,
  title: BoundedDraftTextSchema,
  instructions: BoundedDraftTextSchema,
  policyMode: ExamBlueprintDraftAnsweringPolicyModeSchema,
  rawRequiredCount: BoundedRawInputSchema,
  targetDifficulty: DifficultyLevelSchema.optional(),
  items: z.array(ExamBlueprintDraftItemSchema).max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxSectionItems),
});
export type ExamBlueprintDraftSection = z.infer<typeof ExamBlueprintDraftSectionSchema>;

type WorkingDraftNodeLike =
  ExamBlueprintDraftLeafSlot | ExamBlueprintDraftSubGroupSlot | ExamBlueprintDraftGroupSlot;

function collectDraftNodeIds(
  node: WorkingDraftNodeLike,
  basePath: Array<string | number>,
  seenIds: Map<string, string>,
  ctx: z.RefinementCtx,
): number {
  const label = node.kind === "question" ? "draft leaf slot" : "draft group slot";
  recordUniqueEntityId(seenIds, node.id, label, [...basePath, "id"], ctx);
  let count = 1;

  if (node.kind === "group") {
    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index];
      if (!child) continue;
      count += collectDraftNodeIds(child, [...basePath, "children", index], seenIds, ctx);
    }
  }
  return count;
}

/**
 * Bounded, strictly typed durable working-draft schema. Preserves raw unparsed mark and choice
 * strings alongside stable entity UUID v4 identities so incomplete or invalid educator edits can
 * be saved and resumed without silent coercion.
 */
export const ExamBlueprintWorkingDraftSchema = z
  .strictObject({
    id: UuidV4Schema,
    presentationProfile: AssessmentPresentationProfileSchema.optional(),
    title: BoundedDraftTextSchema,
    targetDifficulty: DifficultyLevelSchema.optional(),
    structuralSourceReferences: SourceReferenceListSchema,
    sections: z.array(ExamBlueprintDraftSectionSchema).max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxSections),
  })
  .superRefine((draft, ctx) => {
    const seenIds = new Map<string, string>();
    recordUniqueEntityId(seenIds, draft.id, "draft root", ["id"], ctx);

    let totalNodes = 0;
    for (let sectionIndex = 0; sectionIndex < draft.sections.length; sectionIndex += 1) {
      const section = draft.sections[sectionIndex];
      if (!section) continue;
      recordUniqueEntityId(
        seenIds,
        section.id,
        "draft section",
        ["sections", sectionIndex, "id"],
        ctx,
      );
      for (let itemIndex = 0; itemIndex < section.items.length; itemIndex += 1) {
        const item = section.items[itemIndex];
        if (!item) continue;
        totalNodes += collectDraftNodeIds(
          item,
          ["sections", sectionIndex, "items", itemIndex],
          seenIds,
          ctx,
        );
      }
    }

    if (totalNodes > EXAM_BLUEPRINT_DRAFT_LIMITS.maxTotalNodes) {
      ctx.addIssue({
        code: "custom",
        path: ["sections"],
        message: `Working draft cannot exceed ${EXAM_BLUEPRINT_DRAFT_LIMITS.maxTotalNodes} total question/group slots`,
      });
    }
  });
export type ExamBlueprintWorkingDraft = z.infer<typeof ExamBlueprintWorkingDraftSchema>;

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

function fnv1a64Hex(input: string): string {
  let hash = FNV1A_64_OFFSET;
  for (let index = 0; index < input.length; index += 1) {
    const codeUnit = BigInt(input.charCodeAt(index));
    hash ^= codeUnit & 0xffn;
    hash = (hash * FNV1A_64_PRIME) & MASK_64;
    hash ^= (codeUnit >> 8n) & 0xffn;
    hash = (hash * FNV1A_64_PRIME) & MASK_64;
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * Computes a deterministic, browser-safe identity key for a historical extraction finding on an
 * immutable `ExamBlueprintCandidate`. Remains stable across draft edits, reordering, and reloads.
 */
export function computeExamBlueprintFindingKey(
  issue: ExamBlueprintExtractionIssue,
  index: number,
): string {
  const canonical = JSON.stringify([
    index,
    issue.code,
    issue.severity,
    issue.targetId ? normalizeUuid(issue.targetId) : null,
    issue.sourceReference ? normalizeUuid(issue.sourceReference.documentId) : null,
    issue.sourceReference?.segmentId ? normalizeUuid(issue.sourceReference.segmentId) : null,
    issue.evidenceText ?? null,
    issue.message,
    // Appended only when present, so keys stored before grouped findings existed stay valid.
    ...(issue.additionalSourceReferences
      ? [
          issue.additionalSourceReferences.map(({ documentId, segmentId }) => [
            normalizeUuid(documentId),
            segmentId ? normalizeUuid(segmentId) : null,
          ]),
        ]
      : []),
  ]);
  return `f${index}:${issue.code.toLowerCase()}:${fnv1a64Hex(canonical)}`;
}

function serializeNormalizedLeafForFingerprint(leaf: ExamBlueprintDraftLeafSlot) {
  const trimmedMarks = leaf.rawMarks.trim();
  const parsedMarks = trimmedMarks.length > 0 ? parseMarkUnits(trimmedMarks) : null;
  return {
    id: normalizeUuid(leaf.id),
    kind: "question" as const,
    marks:
      trimmedMarks.length === 0
        ? null
        : parsedMarks !== null
          ? parsedMarks
          : `invalid:${trimmedMarks}`,
    cognitiveLevel: leaf.cognitiveLevel ?? null,
    difficulty: leaf.difficulty ?? null,
    guidance: leaf.guidance.trim() || null,
  };
}

function serializeNormalizedSubGroupForFingerprint(group: ExamBlueprintDraftSubGroupSlot) {
  return {
    id: normalizeUuid(group.id),
    kind: "group" as const,
    guidance: group.guidance.trim() || null,
    children: group.children.map(serializeNormalizedLeafForFingerprint),
  };
}

function serializeNormalizedGroupForFingerprint(group: ExamBlueprintDraftGroupSlot) {
  return {
    id: normalizeUuid(group.id),
    kind: "group" as const,
    guidance: group.guidance.trim() || null,
    children: group.children.map((child) =>
      child.kind === "question"
        ? serializeNormalizedLeafForFingerprint(child)
        : serializeNormalizedSubGroupForFingerprint(child),
    ),
  };
}

function serializeNormalizedSectionForFingerprint(section: ExamBlueprintDraftSection) {
  const trimmedCount = section.rawRequiredCount.trim();
  const parsedCount = /^[1-9]\d*$/.test(trimmedCount) ? Number.parseInt(trimmedCount, 10) : null;
  return {
    id: normalizeUuid(section.id),
    title: section.title.trim() || null,
    instructions: section.instructions.trim() || null,
    policyMode: section.policyMode,
    requiredCount:
      section.policyMode === "choose"
        ? parsedCount !== null && Number.isSafeInteger(parsedCount)
          ? parsedCount
          : `invalid:${trimmedCount}`
        : null,
    targetDifficulty: section.targetDifficulty ?? null,
    items: section.items.map((item) =>
      item.kind === "question"
        ? serializeNormalizedLeafForFingerprint(item)
        : serializeNormalizedGroupForFingerprint(item),
    ),
  };
}

function serializeWholeDraftForFingerprint(
  draft: ExamBlueprintWorkingDraft,
  includeTitle: boolean,
) {
  return {
    id: normalizeUuid(draft.id),
    ...(includeTitle ? { title: draft.title.trim() || null } : {}),
    targetDifficulty: draft.targetDifficulty ?? null,
    sections: draft.sections.map(serializeNormalizedSectionForFingerprint),
  };
}

/**
 * Computes a deterministic fingerprint of the draft state relevant to a historical extraction
 * finding. When subsequent educator edits alter the finding's targeted leaf, group, section, or
 * paper-wide structure, the fingerprint changes so outdated review decisions are detected.
 *
 * The paper title names the new exam and says nothing about the structure read from the source, so
 * it is left out. `includeTitle` reproduces the older form that stored decisions may still carry.
 */
export function computeExamBlueprintFindingContextFingerprint(
  draft: Pick<
    ExamBlueprintWorkingDraft,
    "id" | "title" | "targetDifficulty" | "sections" | "structuralSourceReferences"
  >,
  targetId?: string,
  totalContext?: string,
  includeTitle = false,
): string {
  if (totalContext) {
    const target = computeExamBlueprintFindingContextFingerprint(draft, targetId);
    return "ctx:" + fnv1a64Hex(JSON.stringify([target, totalContext]));
  }
  if (targetId === undefined || normalizeUuid(targetId) === normalizeUuid(draft.id)) {
    return `ctx:${fnv1a64Hex(JSON.stringify({ scope: "paper", state: serializeWholeDraftForFingerprint(draft, includeTitle) }))}`;
  }

  const normalizedTarget = normalizeUuid(targetId);

  for (const section of draft.sections) {
    if (normalizeUuid(section.id) === normalizedTarget) {
      return `ctx:${fnv1a64Hex(JSON.stringify({ scope: "section", state: serializeNormalizedSectionForFingerprint(section) }))}`;
    }
    for (const item of section.items) {
      if (normalizeUuid(item.id) === normalizedTarget) {
        const state =
          item.kind === "question"
            ? serializeNormalizedLeafForFingerprint(item)
            : serializeNormalizedGroupForFingerprint(item);
        return `ctx:${fnv1a64Hex(JSON.stringify({ scope: item.kind, sectionId: normalizeUuid(section.id), state }))}`;
      }
      if (item.kind === "group") {
        for (const child of item.children) {
          if (normalizeUuid(child.id) === normalizedTarget) {
            const state =
              child.kind === "question"
                ? serializeNormalizedLeafForFingerprint(child)
                : serializeNormalizedSubGroupForFingerprint(child);
            return `ctx:${fnv1a64Hex(JSON.stringify({ scope: child.kind, sectionId: normalizeUuid(section.id), parentId: normalizeUuid(item.id), state }))}`;
          }
          if (child.kind === "group") {
            for (const leaf of child.children) {
              if (normalizeUuid(leaf.id) === normalizedTarget) {
                return `ctx:${fnv1a64Hex(JSON.stringify({ scope: "question", sectionId: normalizeUuid(section.id), parentId: normalizeUuid(child.id), state: serializeNormalizedLeafForFingerprint(leaf) }))}`;
              }
            }
          }
        }
      }
    }
  }

  return `ctx:${fnv1a64Hex(JSON.stringify({ scope: "removed", targetId: normalizedTarget }))}`;
}

function candidateLeafToDraft(leaf: ExamBlueprintCandidateLeafSlot): ExamBlueprintDraftLeafSlot {
  return {
    id: leaf.id,
    kind: "question",
    rawMarks: leaf.marksHundredths !== undefined ? formatMarkUnits(leaf.marksHundredths) : "",
    ...(leaf.cognitiveLevel !== undefined ? { cognitiveLevel: leaf.cognitiveLevel } : {}),
    ...(leaf.difficulty !== undefined ? { difficulty: leaf.difficulty } : {}),
    guidance: leaf.guidance ?? "",
  };
}

function candidateSubGroupToDraft(
  group: ExamBlueprintCandidateSubGroupSlot,
): ExamBlueprintDraftSubGroupSlot {
  return {
    id: group.id,
    kind: "group",
    guidance: group.guidance ?? "",
    children: group.children.map(candidateLeafToDraft),
  };
}

function candidateSubItemToDraft(item: ExamBlueprintCandidateSubItem): ExamBlueprintDraftSubItem {
  return item.kind === "question" ? candidateLeafToDraft(item) : candidateSubGroupToDraft(item);
}

function candidateGroupToDraft(
  group: ExamBlueprintCandidateGroupSlot,
): ExamBlueprintDraftGroupSlot {
  return {
    id: group.id,
    kind: "group",
    guidance: group.guidance ?? "",
    children: group.children.map(candidateSubItemToDraft),
  };
}

function candidateItemToDraft(item: ExamBlueprintCandidateItem): ExamBlueprintDraftItem {
  return item.kind === "question" ? candidateLeafToDraft(item) : candidateGroupToDraft(item);
}

function candidateSectionToDraft(
  section: ExamBlueprintCandidateSection,
): ExamBlueprintDraftSection {
  return {
    id: section.id,
    title: section.title ?? "",
    instructions: section.instructions ?? "",
    policyMode: section.answeringPolicy ? section.answeringPolicy.mode : "unset",
    rawRequiredCount:
      section.answeringPolicy?.mode === "choose"
        ? String(section.answeringPolicy.requiredCount)
        : "",
    ...(section.targetDifficulty !== undefined
      ? { targetDifficulty: section.targetDifficulty }
      : {}),
    items: section.items.map(candidateItemToDraft),
  };
}

/**
 * Keeps a past paper's print format without the course it was set for. The code and title belong
 * to that paper, so a new exam prints its own course unless the educator enters another one.
 */
function withoutPastPaperCourse(
  profile: AssessmentPresentationProfile,
): AssessmentPresentationProfile {
  const next = AssessmentPresentationProfileSchema.parse(profile);
  if (!next.headerMeta) return next;
  delete next.headerMeta.courseCode;
  delete next.headerMeta.courseTitle;
  delete next.headerMeta.runningCode;
  if (!Object.keys(next.headerMeta).length) delete next.headerMeta;
  return next;
}

/**
 * Pure conversion from a server-owned `ExamBlueprintCandidate` to an initial durable
 * `ExamBlueprintWorkingDraft`, preserving every section, group, and leaf UUID v4 verbatim.
 * The candidate keeps the past paper's title and course details as a record of what was read. The
 * draft's title is the new exam's own, and stays blank until the educator has one.
 */
export function createWorkingDraftFromCandidate(
  candidate: ExamBlueprintCandidate,
  title = "",
): ExamBlueprintWorkingDraft {
  return {
    id: candidate.id,
    title,
    ...(candidate.presentationProfile !== undefined
      ? { presentationProfile: withoutPastPaperCourse(candidate.presentationProfile) }
      : {}),
    ...(candidate.targetDifficulty !== undefined
      ? { targetDifficulty: candidate.targetDifficulty }
      : {}),
    structuralSourceReferences: candidate.structuralSourceReferences.map((ref) => ({ ...ref })),
    sections: candidate.sections.map(candidateSectionToDraft),
  };
}

export const ExamBlueprintReviewDecisionStatusSchema = z.enum(["resolved", "acknowledged"]);
export type ExamBlueprintReviewDecisionStatus = z.infer<
  typeof ExamBlueprintReviewDecisionStatusSchema
>;

export const ExamBlueprintReviewDecisionInputSchema = z.strictObject({
  findingKey: FindingKeySchema,
  status: ExamBlueprintReviewDecisionStatusSchema,
  note: z.string().max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxReviewNoteLength),
  contextFingerprint: ContextFingerprintSchema,
});
export type ExamBlueprintReviewDecisionInput = z.infer<
  typeof ExamBlueprintReviewDecisionInputSchema
>;

export const ExamBlueprintReviewDecisionSchema = z.strictObject({
  findingKey: FindingKeySchema,
  findingIndex: z.number().int().nonnegative(),
  status: ExamBlueprintReviewDecisionStatusSchema,
  note: z.string().max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxReviewNoteLength),
  contextFingerprint: ContextFingerprintSchema,
  decidedAt: IsoTimestampSchema,
});
export type ExamBlueprintReviewDecision = z.infer<typeof ExamBlueprintReviewDecisionSchema>;

type StatedTotalComparisonStatus = "matches" | "matches-unverified-basis" | "disagrees" | "pending";

export interface StatedTotalCheck {
  readonly total: StatedMarkTotal;
  readonly status: StatedTotalComparisonStatus;
  readonly conflictingDuplicateBasis: boolean;
  readonly detail: string;
}

function countMarks(units: number) {
  return formatMarkUnits(units) + (units === MARK_UNITS_PER_MARK ? " mark" : " marks");
}

function buildStatedTotalChecks(
  statedTotals: readonly StatedMarkTotal[],
  offered: ExamBlueprintCandidateMarkValue,
  required: ExamBlueprintCandidateMarkValue,
): StatedTotalCheck[] {
  const valuesByExplicitBasis = new Map<"offered" | "required", Set<number>>();
  for (const total of statedTotals) {
    if (total.basis === "unknown") {
      continue;
    }
    const set = valuesByExplicitBasis.get(total.basis) ?? new Set<number>();
    set.add(total.marksHundredths);
    valuesByExplicitBasis.set(total.basis, set);
  }

  const offeredExact = offered.status === "exact" ? offered.marksHundredths : undefined;
  const requiredExact = required.status === "exact" ? required.marksHundredths : undefined;

  return statedTotals.map((total) => {
    const printed = total.marksHundredths;
    const printedText = formatMarkUnits(total.marksHundredths);
    const conflictingDuplicateBasis =
      total.basis !== "unknown" && (valuesByExplicitBasis.get(total.basis)?.size ?? 0) > 1;

    if (total.basis === "unknown") {
      if (offeredExact === undefined || requiredExact === undefined) {
        return {
          total,
          status: "pending",
          conflictingDuplicateBasis,
          detail: `The paper states ${countMarks(printed)}. Complete the plan to check this total.`,
        };
      }
      if (printed === offeredExact || printed === requiredExact) {
        const detail =
          printed === offeredExact && printed === requiredExact
            ? `The paper states ${countMarks(printed)}, which matches this plan.`
            : `The paper states ${countMarks(printed)}, which matches the ${printed === offeredExact ? "offered" : "required"} total. Check which total the paper means.`;
        return {
          total,
          status: "matches-unverified-basis",
          conflictingDuplicateBasis,
          detail,
        };
      }
      return {
        total,
        status: "disagrees",
        conflictingDuplicateBasis,
        detail: `The paper states ${countMarks(printed)}. This plan offers ${countMarks(offeredExact)} and requires ${countMarks(requiredExact)}.`,
      };
    }

    const expectedUnits = total.basis === "offered" ? offeredExact : requiredExact;

    if (expectedUnits === undefined) {
      return {
        total,
        status: conflictingDuplicateBasis ? "disagrees" : "pending",
        conflictingDuplicateBasis,
        detail: conflictingDuplicateBasis
          ? `Multiple conflicting printed ${total.basis} totals appear in the source.`
          : `Printed ${total.basis} total (${printedText}) awaits complete ${total.basis} marks.`,
      };
    }

    if (printed === expectedUnits && !conflictingDuplicateBasis) {
      return {
        total,
        status: "matches",
        conflictingDuplicateBasis,
        detail: `Matches current ${total.basis} total (${printedText}).`,
      };
    }

    return {
      total,
      status: "disagrees",
      conflictingDuplicateBasis,
      detail: conflictingDuplicateBasis
        ? `Printed ${total.basis} total (${printedText}) conflicts with another printed ${total.basis} total (current: ${formatMarkUnits(expectedUnits)}).`
        : `Printed ${total.basis} total (${printedText}) differs from current ${total.basis} total (${formatMarkUnits(expectedUnits)}).`,
    };
  });
}

export interface ExamMarkReview {
  readonly status: "mark-needed" | "mark-entered" | "note";
  readonly conflicts: readonly string[];
  readonly totalContext: string;
}

export function evaluateExamBlueprintTotals(
  candidate: ExamBlueprintCandidate,
  current: ExamBlueprintCandidateMarksInput,
  marks: ExamBlueprintCandidateMarksSummary,
) {
  const statedTotalChecksByOwnerId = new Map<string, StatedTotalCheck[]>();

  const sections = new Map(
    marks.sections.map((section) => [normalizeUuid(section.sectionId), section]),
  );
  const groups = new Map(
    marks.nodes
      .filter((n) => n.kind === "group")
      .map((node) => [normalizeUuid(node.nodeId), node.marks]),
  );
  const conflicts = new Set<string>();
  function compare(
    owner: { id: string; statedTotals?: StatedMarkTotal[] },
    offered?: ExamBlueprintCandidateMarkValue,
    required?: ExamBlueprintCandidateMarkValue,
  ) {
    if (!owner.statedTotals) return;
    const id = normalizeUuid(owner.id);
    if (!offered || !required) {
      conflicts.add(id);
      return;
    }
    const checks = buildStatedTotalChecks(owner.statedTotals, offered, required);
    statedTotalChecksByOwnerId.set(id, checks);
    if (checks.some((check) => check.status === "disagrees")) conflicts.add(id);
  }
  function checkGroup(item: ExamBlueprintCandidateItem) {
    if (item.kind !== "group") return;
    const value = groups.get(normalizeUuid(item.id));
    compare(item, value, value);
    item.children.forEach(checkGroup);
  }
  compare(candidate, marks.offered, marks.required);
  for (const section of candidate.sections) {
    const value = sections.get(normalizeUuid(section.id));
    compare(section, value?.offered, value?.required);
    section.items.forEach(checkGroup);
  }

  // Keep both paths so moving a part cannot hide a conflicting printed total.
  const paths = new Map<string, Set<string>>();
  const currentLeaves = new Map<string, boolean>();
  const totalContexts = new Map<string, string>();
  function recordTotal(
    id: string,
    value:
      | ExamBlueprintCandidateMarksInput
      | ExamBlueprintCandidateMarksInput["sections"][number]
      | ExamBlueprintCandidateMarksNodeInput,
  ) {
    if (conflicts.has(id)) totalContexts.set(id, fnv1a64Hex(JSON.stringify(value)));
  }
  function visit(item: ExamBlueprintCandidateMarksNodeInput, parents: string[], live: boolean) {
    const id = normalizeUuid(item.id);
    if (item.kind === "group") {
      if (live) recordTotal(id, item);
      for (const child of item.children) visit(child, [...parents, id], live);
    } else {
      if (live) currentLeaves.set(id, item.marksHundredths !== undefined);
      paths.set(id, new Set([...(paths.get(id) ?? []), ...parents]));
    }
  }
  const root = normalizeUuid(candidate.id);
  recordTotal(root, current);
  for (const tree of [candidate, current]) {
    for (const section of tree.sections) {
      const id = normalizeUuid(section.id);
      if (tree === current) recordTotal(id, section);
      for (const item of section.items) visit(item, [root, id], tree === current);
    }
  }
  const markReviews = new Map<string, ExamMarkReview>();
  function missingParts(item: ExamBlueprintCandidateItem): string[] {
    const id = normalizeUuid(item.id);
    const parts =
      item.kind === "group"
        ? item.children.flatMap(missingParts)
        : item.marksHundredths === undefined
          ? [id]
          : [];
    if (!parts.length) return parts;
    const affected = new Set<string>();
    for (const part of parts) {
      for (const owner of paths.get(part) ?? []) if (conflicts.has(owner)) affected.add(owner);
    }
    const owners = [...affected];
    const removed = parts.some((part) => !currentLeaves.has(part));
    const incomplete = parts.some((part) => currentLeaves.get(part) === false);
    markReviews.set(id, {
      status: removed
        ? "note"
        : incomplete
          ? "mark-needed"
          : owners.length
            ? "note"
            : "mark-entered",
      conflicts: owners,
      totalContext: JSON.stringify(owners.map((owner) => [owner, totalContexts.get(owner)])),
    });
    return parts;
  }
  for (const section of candidate.sections) section.items.forEach(missingParts);
  return { statedTotalChecksByOwnerId, markReviews };
}

/**
 * Determines whether a blocking extraction finding represents a genuine override or unresolved
 * conflict that still requires a written educator explanation (>= 3 characters), rather than an
 * ordinary verification item that can be confirmed via an explicit review checkbox.
 */
export function examBlueprintFindingRequiresExplanation(
  issue: ExamBlueprintExtractionIssue,
  markReviews: ReadonlyMap<string, ExamMarkReview>,
  statedTotalChecksByOwnerId?: ReadonlyMap<string, readonly StatedTotalCheck[]>,
): boolean {
  if (issue.severity !== "blocking") return false;
  if (issue.code === "UNSUPPORTED_OPTIONAL_PATTERN") return true;
  if (
    issue.code === "MISSING_MARKS" &&
    issue.resolution === "enter-mark" &&
    issue.targetId !== undefined
  ) {
    return markReviews.get(normalizeUuid(issue.targetId))?.status === "note";
  }
  if (
    issue.code === "TOTAL_MISMATCH" ||
    issue.code === "SECTION_TOTAL_MISMATCH" ||
    issue.code === "GROUP_TOTAL_MISMATCH"
  ) {
    const ownerId = issue.targetId ? normalizeUuid(issue.targetId) : undefined;
    const checks = ownerId ? statedTotalChecksByOwnerId?.get(ownerId) : undefined;
    if (!checks || checks.length === 0) return true;
    return checks.some((check) => check.status === "disagrees" || check.status === "pending");
  }
  return false;
}

export function evaluateExamBlueprintFindingReview(
  issue: ExamBlueprintExtractionIssue,
  currentFingerprint: string,
  decision: ExamBlueprintReviewDecisionInput | undefined,
  markReviews: ReadonlyMap<string, ExamMarkReview>,
  statedTotalChecksByOwnerId?: ReadonlyMap<string, readonly StatedTotalCheck[]>,
) {
  if (
    issue.severity === "blocking" &&
    issue.code === "MISSING_MARKS" &&
    issue.resolution === "enter-mark" &&
    issue.targetId !== undefined
  ) {
    const mark = markReviews.get(normalizeUuid(issue.targetId));
    if (mark?.status === "mark-needed") return "mark-needed";
    if (mark?.status === "mark-entered") {
      if (decision && decision.contextFingerprint !== currentFingerprint) return "outdated";
      return "mark-entered";
    }
  }
  const requiresExplanation = examBlueprintFindingRequiresExplanation(
    issue,
    markReviews,
    statedTotalChecksByOwnerId,
  );
  if (
    !decision ||
    (issue.severity === "blocking" &&
      (decision.status !== "resolved" ||
        (requiresExplanation &&
          decision.note.trim().length <
            EXAM_BLUEPRINT_DRAFT_LIMITS.minBlockingResolutionNoteLength)))
  ) {
    return "open";
  }
  return decision.contextFingerprint === currentFingerprint ? "reviewed" : "outdated";
}

/**
 * Immutable audit entry captured in a confirmed blueprint snapshot, binding each educator review
 * decision to the exact original finding identity, severity, target, and source evidence context.
 */
export const ExamBlueprintReviewDecisionSnapshotEntrySchema = z.strictObject({
  findingKey: FindingKeySchema,
  findingIndex: z.number().int().nonnegative(),
  findingCode: ExamBlueprintExtractionIssueCodeSchema,
  findingSeverity: z.enum(["warning", "blocking"]),
  findingMessage: nonWhitespaceString("Finding message must not be empty"),
  targetId: UuidV4Schema.optional(),
  sourceReference: SourceReferenceSchema.optional(),
  additionalSourceReferences: SourceReferenceListSchema.optional(),
  evidenceText: nonWhitespaceString("Finding evidence text must not be empty").optional(),
  status: ExamBlueprintReviewDecisionStatusSchema,
  note: z.string().max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxReviewNoteLength),
  contextFingerprint: ContextFingerprintSchema,
  decidedAt: IsoTimestampSchema,
});
export type ExamBlueprintReviewDecisionSnapshotEntry = z.infer<
  typeof ExamBlueprintReviewDecisionSnapshotEntrySchema
>;

export const ExamBlueprintEligibilityBlockerCodeSchema = z.enum([
  "MISSING_TITLE",
  "EMPTY_BLUEPRINT",
  "MISSING_SECTION_TITLE",
  "EMPTY_SECTION",
  "EMPTY_GROUP",
  "MISSING_MARKS",
  "INVALID_MARKS",
  "MISSING_POLICY",
  "INVALID_CHOICE_RULE",
  "UNEQUAL_OPTIONAL_MARKS",
  "MARKS_OVERFLOW",
  "SCHEMA_ERROR",
  "RESOURCE_LIMIT_EXCEEDED",
  "SOURCE_UNAVAILABLE",
  "INVALID_SOURCE_REFERENCE",
  "UNRESOLVED_BLOCKING_FINDING",
  "OUTDATED_FINDING_DECISION",
  "ALREADY_CONFIRMED_REVISION",
]);
export type ExamBlueprintEligibilityBlockerCode = z.infer<
  typeof ExamBlueprintEligibilityBlockerCodeSchema
>;

export const ExamBlueprintEligibilityBlockerCategorySchema = z.enum([
  "structure",
  "marks",
  "policy",
  "source",
  "review",
  "lifecycle",
]);
export type ExamBlueprintEligibilityBlockerCategory = z.infer<
  typeof ExamBlueprintEligibilityBlockerCategorySchema
>;

export const ExamBlueprintEligibilityBlockerSchema = z.strictObject({
  code: ExamBlueprintEligibilityBlockerCodeSchema,
  category: ExamBlueprintEligibilityBlockerCategorySchema,
  message: nonWhitespaceString("Eligibility blocker message must not be empty"),
  targetId: UuidV4Schema.optional(),
  findingKey: FindingKeySchema.optional(),
});
export type ExamBlueprintEligibilityBlocker = z.infer<typeof ExamBlueprintEligibilityBlockerSchema>;

export const ExamBlueprintConfirmationEligibilitySchema = z.strictObject({
  eligible: z.boolean(),
  structuralValid: z.boolean(),
  marksDeterminate: z.boolean(),
  offeredMarksHundredths: MarkUnitsSchema.nullable(),
  requiredMarksHundredths: MarkUnitsSchema.nullable(),
  mandatoryBlockingCount: z.number().int().nonnegative(),
  resolvedBlockingCount: z.number().int().nonnegative(),
  outdatedBlockingCount: z.number().int().nonnegative(),
  warningCount: z.number().int().nonnegative(),
  reviewedWarningCount: z.number().int().nonnegative(),
  isCurrentRevisionConfirmed: z.boolean(),
  blockers: z.array(ExamBlueprintEligibilityBlockerSchema),
});
export type ExamBlueprintConfirmationEligibility = z.infer<
  typeof ExamBlueprintConfirmationEligibilitySchema
>;

export const CreateExamBlueprintDraftRequestSchema = z.strictObject({
  documentId: UuidV4Schema,
  mode: ExamBlueprintExtractionModeSchema.optional(),
  stagedCandidateId: UuidV4Schema.optional(),
  /** The new exam's title. Without one the draft starts blank, never with the past paper's title. */
  title: BoundedDraftTextSchema.optional(),
});
export type CreateExamBlueprintDraftRequest = z.infer<typeof CreateExamBlueprintDraftRequestSchema>;

export const SaveExamBlueprintDraftRequestSchema = z.strictObject({
  expectedRevision: PositiveSafeIntegerSchema,
  workingDraft: ExamBlueprintWorkingDraftSchema,
  reviewDecisions: z
    .array(ExamBlueprintReviewDecisionInputSchema)
    .max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxReviewDecisions),
});
export type SaveExamBlueprintDraftRequest = z.infer<typeof SaveExamBlueprintDraftRequestSchema>;

export const ConfirmExamBlueprintDraftRequestSchema = z.strictObject({
  expectedRevision: PositiveSafeIntegerSchema,
});
export type ConfirmExamBlueprintDraftRequest = z.infer<
  typeof ConfirmExamBlueprintDraftRequestSchema
>;

export const ExamBlueprintDraftRecordSchema = z.strictObject({
  id: UuidV4Schema,
  sourceDocumentId: UuidV4Schema,
  sourceFileName: nonWhitespaceString("Source file name must not be empty"),
  extractionMode: ExamBlueprintExtractionModeSchema,
  revision: PositiveSafeIntegerSchema,
  originalCandidate: ExamBlueprintCandidateSchema,
  workingDraft: ExamBlueprintWorkingDraftSchema,
  reviewDecisions: z
    .array(ExamBlueprintReviewDecisionSchema)
    .max(EXAM_BLUEPRINT_DRAFT_LIMITS.maxReviewDecisions),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type ExamBlueprintDraftRecord = z.infer<typeof ExamBlueprintDraftRecordSchema>;

export const ConfirmedExamBlueprintSummarySchema = z.strictObject({
  blueprintId: UuidV4Schema,
  draftId: UuidV4Schema,
  draftRevision: PositiveSafeIntegerSchema,
  sourceDocumentId: UuidV4Schema,
  sourceFileName: nonWhitespaceString("Source file name must not be empty"),
  originalCandidateId: UuidV4Schema,
  title: nonWhitespaceString("Confirmed blueprint title must not be empty"),
  sectionCount: PositiveSafeIntegerSchema,
  leafCount: PositiveSafeIntegerSchema,
  offeredMarksHundredths: MarkUnitsSchema,
  requiredMarksHundredths: MarkUnitsSchema,
  confirmedAt: IsoTimestampSchema,
});
export type ConfirmedExamBlueprintSummary = z.infer<typeof ConfirmedExamBlueprintSummarySchema>;

export const ConfirmedExamBlueprintRecordSchema = z.strictObject({
  blueprintId: UuidV4Schema,
  draftId: UuidV4Schema,
  draftRevision: PositiveSafeIntegerSchema,
  sourceDocumentId: UuidV4Schema,
  sourceFileName: nonWhitespaceString("Source file name must not be empty"),
  originalCandidateId: UuidV4Schema,
  blueprint: ExamBlueprintSchema,
  originalCandidate: ExamBlueprintCandidateSchema,
  reviewDecisionsSnapshot: z.array(ExamBlueprintReviewDecisionSnapshotEntrySchema),
  offeredMarksHundredths: MarkUnitsSchema,
  requiredMarksHundredths: MarkUnitsSchema,
  confirmedAt: IsoTimestampSchema,
});
export type ConfirmedExamBlueprintRecord = z.infer<typeof ConfirmedExamBlueprintRecordSchema>;

export const ExamBlueprintDraftSummarySchema = z.strictObject({
  id: UuidV4Schema,
  sourceDocumentId: UuidV4Schema,
  sourceFileName: nonWhitespaceString("Source file name must not be empty"),
  title: BoundedDraftTextSchema,
  extractionMode: ExamBlueprintExtractionModeSchema,
  revision: PositiveSafeIntegerSchema,
  blockingFindingCount: z.number().int().nonnegative(),
  unresolvedBlockingCount: z.number().int().nonnegative(),
  warningCount: z.number().int().nonnegative(),
  confirmationCount: z.number().int().nonnegative(),
  latestConfirmedBlueprintId: UuidV4Schema.optional(),
  latestConfirmedRevision: PositiveSafeIntegerSchema.optional(),
  isCurrentRevisionConfirmed: z.boolean(),
  isEligibleForConfirmation: z.boolean(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type ExamBlueprintDraftSummary = z.infer<typeof ExamBlueprintDraftSummarySchema>;

export const ExamBlueprintDraftListResponseSchema = z.strictObject({
  drafts: z.array(ExamBlueprintDraftSummarySchema),
});
export type ExamBlueprintDraftListResponse = z.infer<typeof ExamBlueprintDraftListResponseSchema>;

export const ExamBlueprintDraftDetailResponseSchema = z.strictObject({
  draft: ExamBlueprintDraftRecordSchema,
  eligibility: ExamBlueprintConfirmationEligibilitySchema,
  confirmations: z.array(ConfirmedExamBlueprintSummarySchema),
});
export type ExamBlueprintDraftDetailResponse = z.infer<
  typeof ExamBlueprintDraftDetailResponseSchema
>;

export const ConfirmExamBlueprintResponseSchema = z.strictObject({
  confirmation: ConfirmedExamBlueprintRecordSchema,
  draft: ExamBlueprintDraftRecordSchema,
  eligibility: ExamBlueprintConfirmationEligibilitySchema,
  confirmations: z.array(ConfirmedExamBlueprintSummarySchema),
});
export type ConfirmExamBlueprintResponse = z.infer<typeof ConfirmExamBlueprintResponseSchema>;

export const ConfirmedExamBlueprintListResponseSchema = z.strictObject({
  blueprints: z.array(ConfirmedExamBlueprintSummarySchema),
});
export type ConfirmedExamBlueprintListResponse = z.infer<
  typeof ConfirmedExamBlueprintListResponseSchema
>;

export const ConfirmedExamBlueprintDetailResponseSchema = z.strictObject({
  confirmation: ConfirmedExamBlueprintRecordSchema,
});
export type ConfirmedExamBlueprintDetailResponse = z.infer<
  typeof ConfirmedExamBlueprintDetailResponseSchema
>;

export const ExamGenerationModeSchema = z.enum(["mock", "live-gemini", "openai-compatible"]);
export type ExamGenerationMode = z.infer<typeof ExamGenerationModeSchema>;

export const ExamGenerationProvenanceSchema = z.enum([
  "mock",
  "live-gemini",
  "openai-compatible",
  "unknown",
]);
export type ExamGenerationProvenance = z.infer<typeof ExamGenerationProvenanceSchema>;

export const ExamGenerationAiUnavailableReasonSchema = z.enum([
  "disabled",
  "authorization-unavailable",
  "authorization-already-consumed",
  "blueprint-not-found",
  "blueprint-not-confirmed",
  "source-not-found",
  "source-unusable",
  "structural-source-overlap",
  "source-evidence-changed",
  "selection-required",
  "insufficient-budget",
  "active-operation",
  "accounting-faulted",
]);
export type ExamGenerationAiUnavailableReason = z.infer<
  typeof ExamGenerationAiUnavailableReasonSchema
>;

export const ExamGenerationSelectionAuthorizationStatusSchema = z.strictObject({
  authorized: z.boolean(),
  reason: nonWhitespaceString("Authorization status reason must not be empty").max(500).optional(),
});
export type ExamGenerationSelectionAuthorizationStatus = z.infer<
  typeof ExamGenerationSelectionAuthorizationStatusSchema
>;

export const ExamGenerationCapabilitiesResponseSchema = z.strictObject({
  defaultMode: z.enum(["mock", "openai-compatible"]),
  liveEnabled: z.boolean(),
  liveAvailable: z.boolean(),
  unavailableCode: ExamGenerationAiUnavailableReasonSchema.optional(),
  unavailableMessage: nonWhitespaceString("Unavailable message must not be empty")
    .max(500)
    .optional(),
  modelId: nonWhitespaceString("Model identifier must not be empty").max(128).optional(),
  maxOutputTokens: PositiveSafeIntegerSchema.optional(),
  conservativeReservationMicroMyr: PositiveSafeIntegerSchema.optional(),
  remainingMonthlyAllowanceMicroMyr: z.number().int().nonnegative().optional(),
  requiresExternalDisclosure: z.literal(true),
  selectionAuthorization: ExamGenerationSelectionAuthorizationStatusSchema.optional(),
});
export type ExamGenerationCapabilitiesResponse = z.infer<
  typeof ExamGenerationCapabilitiesResponseSchema
>;

export const ExamGenerationExecutionMetadataSchema = z.strictObject({
  mode: ExamGenerationModeSchema,
  modelId: nonWhitespaceString("Model identifier must not be empty").max(128).optional(),
  promptVersion: nonWhitespaceString("Prompt version must not be empty").max(128).optional(),
  responseSchemaVersion: nonWhitespaceString("Response schema version must not be empty")
    .max(128)
    .optional(),
  attemptId: UuidV4Schema.optional(),
  measuredMicroMyr: z.number().int().nonnegative().optional(),
});
export type ExamGenerationExecutionMetadata = z.infer<typeof ExamGenerationExecutionMetadataSchema>;

const ExamPlanSchema = ExamBlueprintSchema.refine((plan) => {
  const limits = EXAM_BLUEPRINT_DRAFT_LIMITS;
  if (plan.structuralSourceReferences.length || plan.sections.length > limits.maxSections)
    return false;
  let nodes = 0;
  function withinLimits(item: ExamBlueprintItem): boolean {
    if (++nodes > limits.maxTotalNodes) return false;
    return (
      item.kind === "question" ||
      (item.children.length <= limits.maxGroupChildren && item.children.every(withinLimits))
    );
  }
  return plan.sections.every(
    (section) =>
      section.items.length <= limits.maxSectionItems && section.items.every(withinLimits),
  );
}, "Use a bounded exam plan without structural sources.");

const generationFields = {
  instructionalReferences: SourceReferenceListSchema.refine(
    (references) => references.length >= 1,
    "Select at least one instructional source.",
  ),
  externalProviderAcknowledged: z.boolean().optional(),
  requestId: UuidV4Schema.optional(),
};

/** Live Gemini authorization always binds to a persisted confirmation. */
export const GenerateExamAssessmentRequestSchema = z
  .union([
    z.strictObject({
      ...generationFields,
      blueprintId: UuidV4Schema,
      plan: z.never().optional(),
      mode: ExamGenerationModeSchema.optional(),
    }),
    z.strictObject({
      ...generationFields,
      blueprintId: z.never().optional(),
      plan: ExamPlanSchema,
      mode: ExamGenerationModeSchema.exclude(["live-gemini"]).optional(),
    }),
  ])
  .superRefine((value, ctx) => {
    const mode = value.mode ?? "mock";
    if (mode !== "live-gemini") {
      if (value.externalProviderAcknowledged !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["externalProviderAcknowledged"],
          message:
            "External provider acknowledgment is only supported for opt-in live-gemini generation.",
        });
      }
      return;
    }

    if (value.externalProviderAcknowledged !== true) {
      ctx.addIssue({
        code: "custom",
        path: ["externalProviderAcknowledged"],
        message:
          "Explicitly acknowledge external provider transmission and potential expenditure before requesting live Gemini examination generation.",
      });
    }
    if (value.requestId === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["requestId"],
        message:
          "Supply a valid UUIDv4 requestId for opt-in live Gemini examination generation so committed results can be recovered safely without duplicate dispatch.",
      });
    }
  });
export type GenerateExamAssessmentRequest = z.infer<typeof GenerateExamAssessmentRequestSchema>;

/**
 * Recovery-only request body for retrieving an already committed live-gemini generated
 * `ExamAssessment` by logical `requestId`. Never authorizes, reserves, consumes single-use
 * authorization, or dispatches a fresh provider request.
 */
export const RecoverGeneratedExamRequestSchema = z.strictObject({
  blueprintId: UuidV4Schema,
  instructionalReferences: SourceReferenceListSchema.refine(
    (references) => references.length >= 1,
    "Select at least one instructional source.",
  ),
  requestId: UuidV4Schema,
});
export type RecoverGeneratedExamRequest = z.infer<typeof RecoverGeneratedExamRequestSchema>;

export const GeneratedExamAssessmentSummarySchema = z
  .strictObject({
    assessmentId: UuidV4Schema,
    blueprintId: UuidV4Schema.optional(),
    title: nonWhitespaceString("Assessment title must not be empty"),
    isMockGenerated: z.boolean(),
    generationProvenance: ExamGenerationProvenanceSchema.optional(),
    sectionCount: PositiveSafeIntegerSchema,
    leafCount: PositiveSafeIntegerSchema,
    offeredMarksHundredths: MarkUnitsSchema,
    requiredMarksHundredths: MarkUnitsSchema,
    instructionalSourceCount: z.number().int().nonnegative(),
  })
  .superRefine((value, ctx) => {
    if (value.generationProvenance === undefined) {
      return;
    }
    if (value.generationProvenance === "mock" && !value.isMockGenerated) {
      ctx.addIssue({
        code: "custom",
        path: ["isMockGenerated"],
        message:
          "Mock generation provenance requires isMockGenerated to be true on assessment summaries.",
      });
    }
    if (value.generationProvenance !== "mock" && value.isMockGenerated) {
      ctx.addIssue({
        code: "custom",
        path: ["isMockGenerated"],
        message:
          "Non-mock generation provenance requires isMockGenerated to be false on assessment summaries.",
      });
    }
  });
export type GeneratedExamAssessmentSummary = z.infer<typeof GeneratedExamAssessmentSummarySchema>;

export const GenerateExamAssessmentResponseSchema = z
  .strictObject({
    mode: ExamGenerationModeSchema,
    deduplicated: z.boolean(),
    assessment: ExamAssessmentSchema,
    summary: GeneratedExamAssessmentSummarySchema,
    execution: ExamGenerationExecutionMetadataSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.execution !== undefined && value.execution.mode !== value.mode) {
      ctx.addIssue({
        code: "custom",
        path: ["execution", "mode"],
        message: "Execution metadata mode must match the response generation mode.",
      });
    }
    if (value.mode === "mock") {
      if (!value.summary.isMockGenerated) {
        ctx.addIssue({
          code: "custom",
          path: ["summary", "isMockGenerated"],
          message: "Mock examination generation responses must report isMockGenerated as true.",
        });
      }
      if (
        value.summary.generationProvenance !== undefined &&
        value.summary.generationProvenance !== "mock"
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["summary", "generationProvenance"],
          message:
            'Mock examination generation responses must report generationProvenance as "mock".',
        });
      }
      return;
    }

    const provider = value.mode === "live-gemini" ? "Live Gemini" : "OpenAI-compatible";
    if (value.summary.isMockGenerated) {
      ctx.addIssue({
        code: "custom",
        path: ["summary", "isMockGenerated"],
        message: `${provider} examination generation responses must report isMockGenerated as false.`,
      });
    }
    if (
      value.summary.generationProvenance !== undefined &&
      value.summary.generationProvenance !== value.mode
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["summary", "generationProvenance"],
        message: `${provider} examination generation responses must report generationProvenance as "${value.mode}".`,
      });
    }
  });
export type GenerateExamAssessmentResponse = z.infer<typeof GenerateExamAssessmentResponseSchema>;

export const GeneratedExamAssessmentListResponseSchema = z.strictObject({
  assessments: z.array(GeneratedExamAssessmentSummarySchema),
});
export type GeneratedExamAssessmentListResponse = z.infer<
  typeof GeneratedExamAssessmentListResponseSchema
>;

export const GeneratedExamAssessmentDetailResponseSchema = z.strictObject({
  assessment: ExamAssessmentSchema,
  summary: GeneratedExamAssessmentSummarySchema,
  confirmation: ConfirmedExamBlueprintSummarySchema.optional(),
});
export type GeneratedExamAssessmentDetailResponse = z.infer<
  typeof GeneratedExamAssessmentDetailResponseSchema
>;
