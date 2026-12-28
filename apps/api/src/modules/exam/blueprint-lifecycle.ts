import { randomUUID } from "node:crypto";
import {
  EXAM_BLUEPRINT_DRAFT_LIMITS,
  ExamBlueprintSchema,
  calculateExamBlueprintCandidateMarks,
  calculateExamBlueprintMarks,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
  createWorkingDraftFromCandidate,
  evaluateExamBlueprintFindingReview,
  evaluateExamBlueprintTotals,
  examBlueprintFindingRequiresExplanation,
  parseMarkUnits,
  type ConfirmedExamBlueprintRecord,
  type ConfirmedExamBlueprintSummary,
  type ExamBlueprint,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateMarksInput,
  type ExamBlueprintConfirmationEligibility,
  type ExamBlueprintDraftItem,
  type ExamBlueprintDraftLeafSlot,
  type ExamBlueprintDraftRecord,
  type ExamBlueprintDraftSubItem,
  type ExamBlueprintDraftSummary,
  type ExamBlueprintEligibilityBlocker,
  type ExamBlueprintExtractionIssue,
  type ExamBlueprintExtractionMode,
  type ExamBlueprintReviewDecision,
  type ExamBlueprintReviewDecisionInput,
  type ExamBlueprintReviewDecisionSnapshotEntry,
  type ExamBlueprintWorkingDraft,
  type SourceDocument,
} from "@paperforge/shared";
import type {
  ExamBlueprintLifecycleRepository,
  PersistedExamBlueprintConfirmation,
  PersistedExamBlueprintDraft,
} from "../../infrastructure/database/exam-blueprint-lifecycle.js";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";
import type { ServiceCallOptions } from "../../services/errors.js";
import { createExamBlueprintExtraction } from "./extract-exam-blueprint.js";

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;

export class ExamBlueprintValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExamBlueprintValidationError";
  }
}

export class ExamBlueprintIneligibleError extends Error {
  readonly eligibility: ExamBlueprintConfirmationEligibility;

  constructor(message: string, eligibility: ExamBlueprintConfirmationEligibility) {
    super(message);
    this.name = "ExamBlueprintIneligibleError";
    this.eligibility = eligibility;
  }
}

type LeafMarkParse =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | { readonly kind: "valid"; readonly units: number };

type ChoiceCountParse =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | { readonly kind: "valid"; readonly count: number };

function parseLeafMarks(rawMarks: string): LeafMarkParse {
  const trimmed = rawMarks.trim();
  if (trimmed.length === 0) return { kind: "missing" };
  const units = parseMarkUnits(trimmed);
  if (units === null) return { kind: "invalid" };
  return { kind: "valid", units };
}

function parseChoiceCount(raw: string): ChoiceCountParse {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { kind: "missing" };
  if (!POSITIVE_INTEGER_PATTERN.test(trimmed)) return { kind: "invalid" };
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return { kind: "invalid" };
  return { kind: "valid", count: parsed };
}

function toOptionalTrimmed(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function leafToBlueprintInput(
  leaf: ExamBlueprintDraftLeafSlot,
  leafMarks: ReadonlyMap<string, LeafMarkParse>,
): Record<string, unknown> {
  const markState = leafMarks.get(leaf.id.toLowerCase());
  const guidance = toOptionalTrimmed(leaf.guidance);
  return {
    id: leaf.id,
    kind: "question",
    ...(markState?.kind === "valid" ? { marksHundredths: markState.units } : {}),
    ...(leaf.cognitiveLevel !== undefined ? { cognitiveLevel: leaf.cognitiveLevel } : {}),
    ...(leaf.difficulty !== undefined ? { difficulty: leaf.difficulty } : {}),
    ...(guidance !== undefined ? { guidance } : {}),
  };
}

function subItemToBlueprintInput(
  item: ExamBlueprintDraftSubItem,
  leafMarks: ReadonlyMap<string, LeafMarkParse>,
): Record<string, unknown> {
  if (item.kind === "question") {
    return leafToBlueprintInput(item, leafMarks);
  }
  const guidance = toOptionalTrimmed(item.guidance);
  return {
    id: item.id,
    kind: "group",
    ...(guidance !== undefined ? { guidance } : {}),
    children: item.children.map((leaf) => leafToBlueprintInput(leaf, leafMarks)),
  };
}

function itemToBlueprintInput(
  item: ExamBlueprintDraftItem,
  leafMarks: ReadonlyMap<string, LeafMarkParse>,
): Record<string, unknown> {
  if (item.kind === "question") {
    return leafToBlueprintInput(item, leafMarks);
  }
  const guidance = toOptionalTrimmed(item.guidance);
  return {
    id: item.id,
    kind: "group",
    ...(guidance !== undefined ? { guidance } : {}),
    children: item.children.map((child) => subItemToBlueprintInput(child, leafMarks)),
  };
}

function buildMarksInput(
  draft: ExamBlueprintWorkingDraft,
  leafMarks: ReadonlyMap<string, LeafMarkParse>,
  choiceCounts: ReadonlyMap<string, ChoiceCountParse>,
): ExamBlueprintCandidateMarksInput {
  const mapLeaf = (leaf: ExamBlueprintDraftLeafSlot) => {
    const state = leafMarks.get(leaf.id.toLowerCase());
    return {
      id: leaf.id,
      kind: "question" as const,
      ...(state?.kind === "valid" ? { marksHundredths: state.units } : {}),
    };
  };

  return {
    sections: draft.sections.map((section) => {
      const choiceState = choiceCounts.get(section.id.toLowerCase());
      const answeringPolicy =
        section.policyMode === "all"
          ? ({ mode: "all" } as const)
          : section.policyMode === "choose"
            ? ({
                mode: "choose",
                ...(choiceState?.kind === "valid" ? { requiredCount: choiceState.count } : {}),
              } as const)
            : undefined;
      return {
        id: section.id,
        ...(answeringPolicy !== undefined ? { answeringPolicy } : {}),
        items: section.items.map((item) =>
          item.kind === "question"
            ? mapLeaf(item)
            : {
                id: item.id,
                kind: "group" as const,
                children: item.children.map((child) =>
                  child.kind === "question"
                    ? mapLeaf(child)
                    : {
                        id: child.id,
                        kind: "group" as const,
                        children: child.children.map(mapLeaf),
                      },
                ),
              },
        ),
      };
    }),
  };
}

function structuralSourceReferencesMatch(
  workingDraft: ExamBlueprintWorkingDraft,
  originalCandidate: ExamBlueprintCandidate,
  sourceDocumentId: string,
): boolean {
  if (
    workingDraft.structuralSourceReferences.length !== 1 ||
    originalCandidate.structuralSourceReferences.length !== 1
  ) {
    return false;
  }
  const [draftRef] = workingDraft.structuralSourceReferences;
  const [origRef] = originalCandidate.structuralSourceReferences;
  if (!draftRef || !origRef) return false;
  return (
    draftRef.segmentId === undefined &&
    origRef.segmentId === undefined &&
    draftRef.documentId.toLowerCase() === sourceDocumentId.toLowerCase() &&
    origRef.documentId.toLowerCase() === sourceDocumentId.toLowerCase()
  );
}

function collectUsedUuids(workingDraft: ExamBlueprintWorkingDraft, draftId: string): Set<string> {
  const used = new Set<string>([draftId.toLowerCase(), workingDraft.id.toLowerCase()]);
  for (const section of workingDraft.sections) {
    used.add(section.id.toLowerCase());
    for (const item of section.items) {
      used.add(item.id.toLowerCase());
      if (item.kind === "group") {
        for (const child of item.children) {
          used.add(child.id.toLowerCase());
          if (child.kind === "group") {
            for (const leaf of child.children) {
              used.add(leaf.id.toLowerCase());
            }
          }
        }
      }
    }
  }
  return used;
}

function allocateFreshBlueprintId(usedIds: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const candidate = randomUUID();
    if (!usedIds.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  throw new Error("Could not allocate a unique blueprint identifier.");
}

function countBlueprintLeaves(blueprint: ExamBlueprint): number {
  let leaves = 0;
  for (const section of blueprint.sections) {
    for (const item of section.items) {
      if (item.kind === "question") {
        leaves += 1;
        continue;
      }
      for (const child of item.children) {
        if (child.kind === "question") {
          leaves += 1;
          continue;
        }
        leaves += child.children.length;
      }
    }
  }
  return leaves;
}

function draftMarks(
  originalCandidate: ExamBlueprintCandidate,
  workingDraft: ExamBlueprintWorkingDraft,
  reviews: readonly ExamBlueprintReviewDecision[] = [],
) {
  const leafMarks = new Map<string, LeafMarkParse>();
  const choiceCounts = new Map<string, ChoiceCountParse>();

  for (const section of workingDraft.sections) {
    if (section.policyMode === "choose") {
      choiceCounts.set(section.id.toLowerCase(), parseChoiceCount(section.rawRequiredCount));
    }
    for (const item of section.items) {
      if (item.kind === "question") {
        leafMarks.set(item.id.toLowerCase(), parseLeafMarks(item.rawMarks));
      } else {
        for (const child of item.children) {
          if (child.kind === "question") {
            leafMarks.set(child.id.toLowerCase(), parseLeafMarks(child.rawMarks));
          } else {
            for (const leaf of child.children) {
              leafMarks.set(leaf.id.toLowerCase(), parseLeafMarks(leaf.rawMarks));
            }
          }
        }
      }
    }
  }

  const marksInput = buildMarksInput(workingDraft, leafMarks, choiceCounts);
  const marksSummary = calculateExamBlueprintCandidateMarks(marksInput);
  const { statedTotalChecksByOwnerId, markReviews } = evaluateExamBlueprintTotals(
    originalCandidate,
    marksInput,
    marksSummary,
  );

  function fingerprint(issue: ExamBlueprintExtractionIssue) {
    const context =
      issue.resolution === "enter-mark" && issue.targetId
        ? markReviews.get(issue.targetId.toLowerCase())?.totalContext
        : undefined;
    return computeExamBlueprintFindingContextFingerprint(workingDraft, issue.targetId, context);
  }
  // Bind legacy notes to the stored revision before comparing edits. Mark notes once covered only
  // their target, and paper-wide notes once covered the title too.
  const decisions = reviews.map((decision) => {
    const issue = originalCandidate.extractionIssues[decision.findingIndex];
    if (!issue) return decision;
    const legacy = computeExamBlueprintFindingContextFingerprint(
      workingDraft,
      issue.targetId,
      undefined,
      issue.resolution !== "enter-mark",
    );
    return decision.contextFingerprint === legacy
      ? { ...decision, contextFingerprint: fingerprint(issue) }
      : decision;
  });
  return {
    leafMarks,
    choiceCounts,
    marksSummary,
    statedTotalChecksByOwnerId,
    markReviews,
    fingerprint,
    decisions,
  };
}

export interface EvaluatedDraftConfirmation {
  readonly decisions: ExamBlueprintReviewDecision[];
  readonly eligibility: ExamBlueprintConfirmationEligibility;
  readonly canonicalBlueprint?: ExamBlueprint;
}

/**
 * Authoritative backend evaluation of a persisted working draft's confirmation eligibility.
 * Independently verifies structure, exact BigInt mark arithmetic, answering policies, resource
 * limits, structural source association, duplicate-revision state, and up-to-date educator
 * resolution of mandatory historical blocking findings.
 */
export function evaluatePersistedDraftConfirmation(
  draft: PersistedExamBlueprintDraft,
  sourceDocument: SourceDocument | undefined,
  existingConfirmations: readonly PersistedExamBlueprintConfirmation[],
  blueprintIdForValidation?: string,
): EvaluatedDraftConfirmation {
  const workingDraft = draft.workingDraft;
  const blockers: ExamBlueprintEligibilityBlocker[] = [];
  const isCurrentRevisionConfirmed = existingConfirmations.some(
    (item) => item.draftRevision === draft.revision,
  );

  if (isCurrentRevisionConfirmed) {
    blockers.push({
      code: "ALREADY_CONFIRMED_REVISION",
      category: "lifecycle",
      targetId: draft.id,
      message: `Revision ${draft.revision} has already been confirmed. Save a new revision if you need another confirmed snapshot.`,
    });
  }

  if (sourceDocument === undefined) {
    blockers.push({
      code: "SOURCE_UNAVAILABLE",
      category: "source",
      targetId: draft.id,
      message: "The original structural source document is no longer available.",
    });
  } else if (sourceDocument.status === "unusable") {
    blockers.push({
      code: "SOURCE_UNAVAILABLE",
      category: "source",
      targetId: draft.id,
      message: "The structural source document is marked unusable.",
    });
  }

  if (
    !structuralSourceReferencesMatch(workingDraft, draft.originalCandidate, draft.sourceDocumentId)
  ) {
    blockers.push({
      code: "INVALID_SOURCE_REFERENCE",
      category: "source",
      targetId: draft.id,
      message:
        "Working-draft structural source references do not match the authoritative original source.",
    });
  }

  const {
    leafMarks,
    choiceCounts,
    marksSummary,
    statedTotalChecksByOwnerId,
    markReviews,
    fingerprint,
    decisions,
  } = draftMarks(draft.originalCandidate, workingDraft, draft.reviewDecisions);
  const sectionMarksById = new Map(
    marksSummary.sections.map((section) => [section.sectionId.toLowerCase(), section]),
  );
  const nodeMarksById = new Map(
    marksSummary.nodes.map((node) => [node.nodeId.toLowerCase(), node]),
  );

  if (toOptionalTrimmed(workingDraft.title) === undefined) {
    blockers.push({
      code: "MISSING_TITLE",
      category: "structure",
      targetId: workingDraft.id,
      message: "Enter a non-empty examination blueprint title.",
    });
  }

  if (workingDraft.sections.length === 0) {
    blockers.push({
      code: "EMPTY_BLUEPRINT",
      category: "structure",
      targetId: workingDraft.id,
      message: "Add at least one examination section.",
    });
  }

  for (let sectionIndex = 0; sectionIndex < workingDraft.sections.length; sectionIndex += 1) {
    const section = workingDraft.sections[sectionIndex]!;
    const secKey = section.id.toLowerCase();
    const secLabel = section.title.trim() || `Section ${sectionIndex + 1}`;
    const secMarks = sectionMarksById.get(secKey);

    if (toOptionalTrimmed(section.title) === undefined) {
      blockers.push({
        code: "MISSING_SECTION_TITLE",
        category: "structure",
        targetId: section.id,
        message: `${secLabel} requires a title.`,
      });
    }

    if (section.items.length === 0) {
      blockers.push({
        code: "EMPTY_SECTION",
        category: "structure",
        targetId: section.id,
        message: `${secLabel} must contain at least one question or question group.`,
      });
    }

    const reqReasons =
      secMarks?.required.status === "indeterminate" ? secMarks.required.reasons : [];

    if (section.policyMode === "unset") {
      blockers.push({
        code: "MISSING_POLICY",
        category: "policy",
        targetId: section.id,
        message: `${secLabel} requires an answering policy (compulsory or choose-N).`,
      });
    } else if (section.policyMode === "choose") {
      if (reqReasons.includes("invalid-choice-count")) {
        blockers.push({
          code: "INVALID_CHOICE_RULE",
          category: "policy",
          targetId: section.id,
          message: `${secLabel} has an invalid choose-N rule (requires at least 2 items and 1 <= N < item count).`,
        });
      }
      if (reqReasons.includes("unequal-optional-marks")) {
        blockers.push({
          code: "UNEQUAL_OPTIONAL_MARKS",
          category: "policy",
          targetId: section.id,
          message: `All top-level items in ${secLabel} must have equal total marks under a choose-N policy.`,
        });
      }
    }

    const inspectLeaf = (leaf: ExamBlueprintDraftLeafSlot) => {
      const state = leafMarks.get(leaf.id.toLowerCase());
      if (state?.kind === "missing") {
        blockers.push({
          code: "MISSING_MARKS",
          category: "marks",
          targetId: leaf.id,
          message: `A question slot in ${secLabel} is missing a mark allocation.`,
        });
      } else if (state?.kind === "invalid") {
        blockers.push({
          code: "INVALID_MARKS",
          category: "marks",
          targetId: leaf.id,
          message: `A question slot in ${secLabel} has invalid marks ("${leaf.rawMarks.trim()}").`,
        });
      }
    };

    const inspectGroup = (group: {
      readonly id: string;
      readonly children: readonly unknown[];
    }) => {
      if (group.children.length === 0) {
        blockers.push({
          code: "EMPTY_GROUP",
          category: "structure",
          targetId: group.id,
          message: `A question group in ${secLabel} contains no subquestions.`,
        });
      }
      const groupMarks = nodeMarksById.get(group.id.toLowerCase());
      if (
        groupMarks?.marks.status === "indeterminate" &&
        groupMarks.marks.reasons.includes("overflow")
      ) {
        blockers.push({
          code: "MARKS_OVERFLOW",
          category: "marks",
          targetId: group.id,
          message: `A question group subtotal in ${secLabel} exceeds the safe mark limit.`,
        });
      }
    };

    for (const item of section.items) {
      if (item.kind === "question") {
        inspectLeaf(item);
      } else {
        inspectGroup(item);
        for (const child of item.children) {
          if (child.kind === "question") {
            inspectLeaf(child);
          } else {
            inspectGroup(child);
            for (const leaf of child.children) {
              inspectLeaf(leaf);
            }
          }
        }
      }
    }

    if (
      (secMarks?.offered.status === "indeterminate" &&
        secMarks.offered.reasons.includes("overflow")) ||
      (secMarks?.required.status === "indeterminate" &&
        secMarks.required.reasons.includes("overflow"))
    ) {
      blockers.push({
        code: "MARKS_OVERFLOW",
        category: "marks",
        targetId: section.id,
        message: `${secLabel} totals exceed the safe mark limit.`,
      });
    }
  }

  if (
    (marksSummary.offered.status === "indeterminate" &&
      marksSummary.offered.reasons.includes("overflow")) ||
    (marksSummary.required.status === "indeterminate" &&
      marksSummary.required.reasons.includes("overflow"))
  ) {
    blockers.push({
      code: "MARKS_OVERFLOW",
      category: "marks",
      targetId: workingDraft.id,
      message: "Paper totals exceed the maximum supported mark value.",
    });
  }

  const candidateBlueprintInput = {
    id: blueprintIdForValidation ?? workingDraft.id,
    title: toOptionalTrimmed(workingDraft.title),
    ...(workingDraft.presentationProfile !== undefined
      ? { presentationProfile: workingDraft.presentationProfile }
      : {}),
    ...(workingDraft.targetDifficulty !== undefined
      ? { targetDifficulty: workingDraft.targetDifficulty }
      : {}),
    structuralSourceReferences: draft.originalCandidate.structuralSourceReferences.map((ref) => ({
      ...ref,
    })),
    sections: workingDraft.sections.map((section) => {
      const instructions = toOptionalTrimmed(section.instructions);
      const choiceState = choiceCounts.get(section.id.toLowerCase());
      const answeringPolicy =
        section.policyMode === "all"
          ? { mode: "all" }
          : section.policyMode === "choose" && choiceState?.kind === "valid"
            ? { mode: "choose", requiredCount: choiceState.count }
            : undefined;
      return {
        id: section.id,
        title: toOptionalTrimmed(section.title),
        ...(instructions !== undefined ? { instructions } : {}),
        ...(answeringPolicy !== undefined ? { answeringPolicy } : {}),
        ...(section.targetDifficulty !== undefined
          ? { targetDifficulty: section.targetDifficulty }
          : {}),
        items: section.items.map((item) => itemToBlueprintInput(item, leafMarks)),
      };
    }),
  };

  const hasStructuralOrMarksBlockersBeforeParse = blockers.some(
    (b) => b.category === "structure" || b.category === "marks" || b.category === "policy",
  );
  const parsedBlueprint = ExamBlueprintSchema.safeParse(candidateBlueprintInput);
  let canonicalBlueprint: ExamBlueprint | undefined;
  let offeredMarksHundredths: number | null =
    marksSummary.offered.status === "exact" ? marksSummary.offered.marksHundredths : null;
  let requiredMarksHundredths: number | null =
    marksSummary.required.status === "exact" ? marksSummary.required.marksHundredths : null;

  if (parsedBlueprint.success && !hasStructuralOrMarksBlockersBeforeParse) {
    const serializedBytes = Buffer.byteLength(JSON.stringify(parsedBlueprint.data), "utf8");
    if (serializedBytes > EXAM_BLUEPRINT_DRAFT_LIMITS.maxConfirmedBlueprintBytes) {
      blockers.push({
        code: "RESOURCE_LIMIT_EXCEEDED",
        category: "structure",
        targetId: workingDraft.id,
        message: "The confirmed blueprint exceeds the 256 KiB size limit.",
      });
    } else {
      const exactMarks = calculateExamBlueprintMarks(parsedBlueprint.data);
      offeredMarksHundredths = exactMarks.offeredMarksHundredths;
      requiredMarksHundredths = exactMarks.requiredMarksHundredths;
      canonicalBlueprint = parsedBlueprint.data;
    }
  } else if (!parsedBlueprint.success && !hasStructuralOrMarksBlockersBeforeParse) {
    for (const issue of parsedBlueprint.error.issues) {
      blockers.push({
        code: "SCHEMA_ERROR",
        category: "structure",
        targetId: workingDraft.id,
        message: issue.message,
      });
    }
  }

  // Evaluate historical extraction findings against recorded educator review decisions.
  const decisionsByKey = new Map<string, ExamBlueprintReviewDecision>();
  for (const decision of decisions) {
    decisionsByKey.set(decision.findingKey, decision);
  }

  let mandatoryBlockingCount = 0;
  let resolvedBlockingCount = 0;
  let outdatedBlockingCount = 0;
  let warningCount = 0;
  let reviewedWarningCount = 0;

  for (let index = 0; index < draft.originalCandidate.extractionIssues.length; index += 1) {
    const issue = draft.originalCandidate.extractionIssues[index]!;
    const findingKey = computeExamBlueprintFindingKey(issue, index);
    const currentFingerprint = fingerprint(issue);
    const review = evaluateExamBlueprintFindingReview(
      issue,
      currentFingerprint,
      decisionsByKey.get(findingKey),
      markReviews,
      statedTotalChecksByOwnerId,
    );

    if (issue.severity === "blocking") {
      mandatoryBlockingCount += 1;
      if (review === "open" || review === "mark-needed") {
        blockers.push({
          code: "UNRESOLVED_BLOCKING_FINDING",
          category: "review",
          findingKey,
          ...(issue.targetId !== undefined ? { targetId: issue.targetId } : {}),
          message: `Resolve this finding: ${issue.message}`,
        });
      } else if (review === "outdated") {
        outdatedBlockingCount += 1;
        blockers.push({
          code: "OUTDATED_FINDING_DECISION",
          category: "review",
          findingKey,
          ...(issue.targetId !== undefined ? { targetId: issue.targetId } : {}),
          message: `Check this finding again. Its section or question changed after your review: ${issue.message}`,
        });
      } else {
        resolvedBlockingCount += 1;
      }
    } else {
      warningCount += 1;
      if (review === "reviewed") {
        reviewedWarningCount += 1;
      }
    }
  }

  const structuralValid =
    canonicalBlueprint !== undefined &&
    !blockers.some(
      (b) =>
        b.category === "structure" ||
        b.category === "marks" ||
        b.category === "policy" ||
        b.category === "source",
    );
  const marksDeterminate =
    offeredMarksHundredths !== null &&
    requiredMarksHundredths !== null &&
    marksSummary.offered.status === "exact" &&
    marksSummary.required.status === "exact";

  const eligibility: ExamBlueprintConfirmationEligibility = {
    eligible: blockers.length === 0 && structuralValid && marksDeterminate,
    structuralValid,
    marksDeterminate,
    offeredMarksHundredths,
    requiredMarksHundredths,
    mandatoryBlockingCount,
    resolvedBlockingCount,
    outdatedBlockingCount,
    warningCount,
    reviewedWarningCount,
    isCurrentRevisionConfirmed,
    blockers,
  };

  return {
    eligibility,
    decisions,
    ...(canonicalBlueprint !== undefined ? { canonicalBlueprint } : {}),
  };
}

function validateAndNormalizeReviewDecisions(
  originalCandidate: ExamBlueprintCandidate,
  workingDraft: ExamBlueprintWorkingDraft,
  submittedDecisions: readonly ExamBlueprintReviewDecisionInput[],
  previous: PersistedExamBlueprintDraft,
  nowIso: string,
): ExamBlueprintReviewDecision[] {
  if (!submittedDecisions.length) return [];
  const findingsByKey = new Map<
    string,
    { readonly index: number; readonly issue: ExamBlueprintExtractionIssue }
  >();
  for (let index = 0; index < originalCandidate.extractionIssues.length; index += 1) {
    const issue = originalCandidate.extractionIssues[index]!;
    findingsByKey.set(computeExamBlueprintFindingKey(issue, index), { index, issue });
  }

  const { fingerprint, markReviews, statedTotalChecksByOwnerId } = draftMarks(
    originalCandidate,
    workingDraft,
  );
  const priorDecisions = draftMarks(
    originalCandidate,
    previous.workingDraft,
    previous.reviewDecisions,
  ).decisions;
  const priorByKey = new Map<string, ExamBlueprintReviewDecision>();
  for (const decision of priorDecisions) {
    priorByKey.set(decision.findingKey, decision);
  }

  const seenKeys = new Set<string>();
  const normalized: ExamBlueprintReviewDecision[] = [];

  for (const input of submittedDecisions) {
    if (seenKeys.has(input.findingKey)) {
      throw new ExamBlueprintValidationError(
        `Duplicate review decision supplied for finding "${input.findingKey}".`,
      );
    }
    seenKeys.add(input.findingKey);

    const finding = findingsByKey.get(input.findingKey);
    if (!finding) {
      throw new ExamBlueprintValidationError(
        `Review decision references an unknown extraction finding ("${input.findingKey}").`,
      );
    }

    const trimmedNote = input.note.trim();
    if (finding.issue.severity === "blocking" && input.status !== "resolved") {
      throw new ExamBlueprintValidationError(
        "Each required review item must be explicitly confirmed before saving.",
      );
    }

    const currentFingerprint = fingerprint(finding.issue);
    const prior = priorByKey.get(input.findingKey);

    let contextFingerprint = input.contextFingerprint;
    // A page opened before stored notes were rebound still sends the fingerprint it was given.
    if (
      prior &&
      previous.reviewDecisions.some(
        (stored) =>
          stored.findingKey === input.findingKey &&
          stored.contextFingerprint === contextFingerprint,
      )
    )
      contextFingerprint = prior.contextFingerprint;
    if (
      finding.issue.resolution === "enter-mark" &&
      contextFingerprint !== currentFingerprint &&
      contextFingerprint !== prior?.contextFingerprint
    ) {
      const target = finding.issue.targetId;
      if (
        prior &&
        prior.note === trimmedNote &&
        contextFingerprint ===
          computeExamBlueprintFindingContextFingerprint(previous.workingDraft, target)
      ) {
        contextFingerprint = prior.contextFingerprint;
      } else if (
        contextFingerprint === computeExamBlueprintFindingContextFingerprint(workingDraft, target)
      ) {
        contextFingerprint = currentFingerprint;
      }
    }
    const matchesCurrent = contextFingerprint === currentFingerprint;
    const matchesPrior = prior !== undefined && contextFingerprint === prior.contextFingerprint;
    if (!matchesCurrent && !matchesPrior) {
      throw new ExamBlueprintValidationError(
        `The plan changed after you wrote a review note. Check this finding again, then save: ${finding.issue.message}`,
      );
    }

    const requiresExplanation = examBlueprintFindingRequiresExplanation(
      finding.issue,
      markReviews,
      statedTotalChecksByOwnerId,
    );
    if (
      finding.issue.severity === "blocking" &&
      requiresExplanation &&
      matchesCurrent &&
      trimmedNote.length < EXAM_BLUEPRINT_DRAFT_LIMITS.minBlockingResolutionNoteLength
    ) {
      throw new ExamBlueprintValidationError(
        `Explain why you are keeping this difference (at least ${EXAM_BLUEPRINT_DRAFT_LIMITS.minBlockingResolutionNoteLength} characters).`,
      );
    }

    const unchanged =
      prior !== undefined &&
      prior.status === input.status &&
      prior.note === trimmedNote &&
      prior.contextFingerprint === contextFingerprint;

    normalized.push({
      findingKey: input.findingKey,
      findingIndex: finding.index,
      status: input.status,
      note: trimmedNote,
      contextFingerprint,
      decidedAt: unchanged ? prior.decidedAt : nowIso,
    });
  }

  normalized.sort((a, b) => a.findingIndex - b.findingIndex);
  return normalized;
}

function buildReviewDecisionsSnapshot(
  draft: PersistedExamBlueprintDraft,
): ExamBlueprintReviewDecisionSnapshotEntry[] {
  const entries: ExamBlueprintReviewDecisionSnapshotEntry[] = [];
  for (const decision of draft.reviewDecisions) {
    const issue = draft.originalCandidate.extractionIssues[decision.findingIndex];
    if (!issue) continue;
    const expectedKey = computeExamBlueprintFindingKey(issue, decision.findingIndex);
    if (expectedKey !== decision.findingKey) continue;
    entries.push({
      findingKey: decision.findingKey,
      findingIndex: decision.findingIndex,
      findingCode: issue.code,
      findingSeverity: issue.severity,
      findingMessage: issue.message,
      ...(issue.targetId !== undefined ? { targetId: issue.targetId } : {}),
      ...(issue.sourceReference !== undefined ? { sourceReference: issue.sourceReference } : {}),
      ...(issue.additionalSourceReferences !== undefined
        ? { additionalSourceReferences: issue.additionalSourceReferences }
        : {}),
      ...(issue.evidenceText !== undefined ? { evidenceText: issue.evidenceText } : {}),
      status: decision.status,
      note: decision.note,
      contextFingerprint: decision.contextFingerprint,
      decidedAt: decision.decidedAt,
    });
  }
  return entries;
}

function toDraftRecord(draft: PersistedExamBlueprintDraft): ExamBlueprintDraftRecord {
  return {
    id: draft.id,
    sourceDocumentId: draft.sourceDocumentId,
    sourceFileName: draft.sourceFileName,
    extractionMode: draft.extractionMode,
    revision: draft.revision,
    originalCandidate: draft.originalCandidate,
    workingDraft: draft.workingDraft,
    reviewDecisions: [...draft.reviewDecisions],
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
  };
}

function toConfirmationSummary(
  confirmation: PersistedExamBlueprintConfirmation,
): ConfirmedExamBlueprintSummary {
  const marks = calculateExamBlueprintMarks(confirmation.blueprint);
  return {
    blueprintId: confirmation.blueprintId,
    draftId: confirmation.draftId,
    draftRevision: confirmation.draftRevision,
    sourceDocumentId: confirmation.sourceDocumentId,
    sourceFileName: confirmation.sourceFileName,
    originalCandidateId: confirmation.originalCandidateId,
    title: confirmation.blueprint.title,
    sectionCount: confirmation.blueprint.sections.length,
    leafCount: countBlueprintLeaves(confirmation.blueprint),
    offeredMarksHundredths: marks.offeredMarksHundredths,
    requiredMarksHundredths: marks.requiredMarksHundredths,
    confirmedAt: confirmation.confirmedAt,
  };
}

function toConfirmationRecord(
  confirmation: PersistedExamBlueprintConfirmation,
): ConfirmedExamBlueprintRecord {
  const marks = calculateExamBlueprintMarks(confirmation.blueprint);
  return {
    blueprintId: confirmation.blueprintId,
    draftId: confirmation.draftId,
    draftRevision: confirmation.draftRevision,
    sourceDocumentId: confirmation.sourceDocumentId,
    sourceFileName: confirmation.sourceFileName,
    originalCandidateId: confirmation.originalCandidateId,
    blueprint: confirmation.blueprint,
    originalCandidate: confirmation.originalCandidate,
    reviewDecisionsSnapshot: [...confirmation.reviewDecisionsSnapshot],
    offeredMarksHundredths: marks.offeredMarksHundredths,
    requiredMarksHundredths: marks.requiredMarksHundredths,
    confirmedAt: confirmation.confirmedAt,
  };
}

function summarizeIneligibility(eligibility: ExamBlueprintConfirmationEligibility): string {
  const first = eligibility.blockers[0];
  if (!first) {
    return "The examination blueprint draft is not eligible for confirmation.";
  }
  if (eligibility.blockers.length === 1) {
    return `Cannot confirm blueprint: ${first.message}`;
  }
  return `Cannot confirm blueprint (${eligibility.blockers.length} blockers): ${first.message}`;
}

export interface ExamBlueprintLifecycleServiceDependencies {
  readonly sources: InstructionalSourceReader;
  readonly lifecycle: ExamBlueprintLifecycleRepository;
  readonly extractBlueprint?: ReturnType<typeof createExamBlueprintExtraction>;
  readonly now?: () => string;
}

export function createExamBlueprintLifecycleService(
  dependencies: ExamBlueprintLifecycleServiceDependencies,
) {
  const extractBlueprint =
    dependencies.extractBlueprint ?? createExamBlueprintExtraction(dependencies.sources);
  const now = dependencies.now ?? (() => new Date().toISOString());

  function buildDraftDetail(draft: PersistedExamBlueprintDraft) {
    const sourceDoc = dependencies.sources.get(draft.sourceDocumentId)?.document;
    const confirmations = dependencies.lifecycle.listConfirmationsForDraft(draft.id);
    const { eligibility, decisions } = evaluatePersistedDraftConfirmation(
      draft,
      sourceDoc,
      confirmations,
    );
    return {
      draft: toDraftRecord({ ...draft, reviewDecisions: decisions }),
      eligibility,
      confirmations: confirmations.map(toConfirmationSummary),
    };
  }

  return {
    async createDraftFromSource(
      documentId: string,
      options?: ServiceCallOptions,
      title?: string,
    ): Promise<{
      readonly draft: ExamBlueprintDraftRecord;
      readonly eligibility: ExamBlueprintConfirmationEligibility;
      readonly confirmations: ConfirmedExamBlueprintSummary[];
    }> {
      const normalizedDocId = documentId.toLowerCase();
      const candidate = await extractBlueprint([{ documentId: normalizedDocId }], options);
      const [rootReference] = candidate.structuralSourceReferences;
      if (
        candidate.structuralSourceReferences.length !== 1 ||
        rootReference?.documentId.toLowerCase() !== normalizedDocId ||
        rootReference.segmentId !== undefined
      ) {
        throw new Error("Blueprint extraction returned an unexpected source reference.");
      }

      const initialWorkingDraft = createWorkingDraftFromCandidate(candidate, title);
      const persisted = dependencies.lifecycle.createDraft({
        id: candidate.id,
        sourceDocumentId: rootReference.documentId,
        extractionMode: "offline",
        originalCandidate: candidate,
        workingDraft: initialWorkingDraft,
        reviewDecisions: [],
        nowIso: now(),
      });

      return buildDraftDetail(persisted);
    },

    commitDraftFromVerifiedCandidate(input: {
      readonly documentId: string;
      readonly extractionMode: ExamBlueprintExtractionMode;
      readonly candidate: ExamBlueprintCandidate;
      readonly title?: string;
    }): PersistedExamBlueprintDraft {
      const normalizedDocId = input.documentId.toLowerCase();
      const [rootReference] = input.candidate.structuralSourceReferences;
      if (
        input.candidate.structuralSourceReferences.length !== 1 ||
        rootReference?.documentId.toLowerCase() !== normalizedDocId ||
        rootReference.segmentId !== undefined
      ) {
        throw new ExamBlueprintValidationError(
          "Verified blueprint candidate does not match the selected source document.",
        );
      }
      const initialWorkingDraft = createWorkingDraftFromCandidate(input.candidate, input.title);
      return dependencies.lifecycle.createDraft({
        id: input.candidate.id,
        sourceDocumentId: rootReference.documentId,
        extractionMode: input.extractionMode,
        originalCandidate: input.candidate,
        workingDraft: initialWorkingDraft,
        reviewDecisions: [],
        nowIso: now(),
      });
    },

    buildDraftDetailForRecord(draft: PersistedExamBlueprintDraft): {
      readonly draft: ExamBlueprintDraftRecord;
      readonly eligibility: ExamBlueprintConfirmationEligibility;
      readonly confirmations: ConfirmedExamBlueprintSummary[];
    } {
      return buildDraftDetail(draft);
    },

    createDraftFromVerifiedCandidate(input: {
      readonly documentId: string;
      readonly extractionMode: ExamBlueprintExtractionMode;
      readonly candidate: ExamBlueprintCandidate;
      readonly title?: string;
    }): {
      readonly draft: ExamBlueprintDraftRecord;
      readonly eligibility: ExamBlueprintConfirmationEligibility;
      readonly confirmations: ConfirmedExamBlueprintSummary[];
    } {
      const persisted = this.commitDraftFromVerifiedCandidate(input);
      return buildDraftDetail(persisted);
    },

    listDrafts(): ExamBlueprintDraftSummary[] {
      const drafts = dependencies.lifecycle.listDrafts(100);
      return drafts.map((draft) => {
        const sourceDoc = dependencies.sources.get(draft.sourceDocumentId)?.document;
        const confirmations = dependencies.lifecycle.listConfirmationsForDraft(draft.id);
        const { eligibility } = evaluatePersistedDraftConfirmation(draft, sourceDoc, confirmations);
        const latest = confirmations[0];
        return {
          id: draft.id,
          sourceDocumentId: draft.sourceDocumentId,
          sourceFileName: draft.sourceFileName,
          title: draft.workingDraft.title,
          extractionMode: draft.extractionMode,
          revision: draft.revision,
          blockingFindingCount: eligibility.mandatoryBlockingCount,
          unresolvedBlockingCount:
            eligibility.mandatoryBlockingCount - eligibility.resolvedBlockingCount,
          warningCount: eligibility.warningCount,
          confirmationCount: confirmations.length,
          ...(latest !== undefined
            ? {
                latestConfirmedBlueprintId: latest.blueprintId,
                latestConfirmedRevision: latest.draftRevision,
              }
            : {}),
          isCurrentRevisionConfirmed: eligibility.isCurrentRevisionConfirmed,
          isEligibleForConfirmation: eligibility.eligible,
          createdAt: draft.createdAt,
          updatedAt: draft.updatedAt,
        };
      });
    },

    getDraftDetail(draftId: string) {
      const draft = dependencies.lifecycle.getDraft(draftId);
      if (!draft) return undefined;
      return buildDraftDetail(draft);
    },

    saveDraft(input: {
      readonly draftId: string;
      readonly expectedRevision: number;
      readonly workingDraft: ExamBlueprintWorkingDraft;
      readonly reviewDecisions: readonly ExamBlueprintReviewDecisionInput[];
    }) {
      const existing = dependencies.lifecycle.getDraft(input.draftId);
      if (!existing) {
        return undefined;
      }

      if (input.workingDraft.id.toLowerCase() !== existing.id.toLowerCase()) {
        throw new ExamBlueprintValidationError(
          "Working draft ID must match the persisted draft ID.",
        );
      }
      if (
        !structuralSourceReferencesMatch(
          input.workingDraft,
          existing.originalCandidate,
          existing.sourceDocumentId,
        )
      ) {
        throw new ExamBlueprintValidationError(
          "Structural source references cannot be altered from the original extraction source.",
        );
      }

      const timestamp = now();
      const normalizedDecisions = validateAndNormalizeReviewDecisions(
        existing.originalCandidate,
        input.workingDraft,
        input.reviewDecisions,
        existing,
        timestamp,
      );

      const updated = dependencies.lifecycle.updateDraft({
        draftId: existing.id,
        expectedRevision: input.expectedRevision,
        workingDraft: input.workingDraft,
        reviewDecisions: normalizedDecisions,
        nowIso: timestamp,
      });

      return buildDraftDetail(updated);
    },

    confirmDraft(input: { readonly draftId: string; readonly expectedRevision: number }) {
      const confirmed = dependencies.lifecycle.confirmDraftAtomically({
        draftId: input.draftId,
        expectedRevision: input.expectedRevision,
        buildConfirmation: ({ draft, sourceDocument }) => {
          const usedIds = collectUsedUuids(draft.workingDraft, draft.id);
          const freshBlueprintId = allocateFreshBlueprintId(usedIds);
          const existingConfirmations = dependencies.lifecycle.listConfirmationsForDraft(draft.id);
          const evaluated = evaluatePersistedDraftConfirmation(
            draft,
            sourceDocument,
            existingConfirmations,
            freshBlueprintId,
          );
          if (!evaluated.eligibility.eligible || evaluated.canonicalBlueprint === undefined) {
            throw new ExamBlueprintIneligibleError(
              summarizeIneligibility(evaluated.eligibility),
              evaluated.eligibility,
            );
          }

          return {
            blueprint: evaluated.canonicalBlueprint,
            reviewDecisionsSnapshot: buildReviewDecisionsSnapshot({
              ...draft,
              // Record the same upgraded notes that opening the draft returns.
              reviewDecisions: evaluated.decisions,
            }),
            confirmedAt: now(),
          };
        },
      });

      const refreshedDraft = dependencies.lifecycle.getDraft(confirmed.draftId);
      if (!refreshedDraft) {
        throw new Error("Confirmed blueprint draft could not be reloaded.");
      }
      const detail = buildDraftDetail(refreshedDraft);
      return {
        confirmation: toConfirmationRecord(confirmed),
        ...detail,
      };
    },

    listConfirmedBlueprints(): ConfirmedExamBlueprintSummary[] {
      return dependencies.lifecycle.listConfirmations(100).map(toConfirmationSummary);
    },

    getConfirmationSummary(blueprintId: string): ConfirmedExamBlueprintSummary | undefined {
      const record = dependencies.lifecycle.getConfirmation(blueprintId);
      return record ? toConfirmationSummary(record) : undefined;
    },

    getConfirmedBlueprint(blueprintId: string): ConfirmedExamBlueprintRecord | undefined {
      const record = dependencies.lifecycle.getConfirmation(blueprintId);
      return record ? toConfirmationRecord(record) : undefined;
    },
  };
}
