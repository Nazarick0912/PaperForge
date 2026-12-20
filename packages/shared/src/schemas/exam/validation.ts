import type { MarkUnits } from "../assessment.js";
import {
  ExamAssessmentSchema,
  ExamLeafQuestionSchema,
  type ExamAssessment,
  type ExamLeafQuestion,
  type ExamQuestionGroup,
  type ExamQuestionItem,
  type ExamSection,
  type ExamSubquestionGroup,
  type ExamSubquestionItem,
} from "./assessment.js";
import {
  ExamBlueprintSchema,
  type ExamBlueprint,
  type ExamBlueprintGroupSlot,
  type ExamBlueprintLeafSlot,
  type ExamBlueprintSubGroupSlot,
} from "./blueprint.js";
import {
  MAX_SAFE_INTEGER_BIGINT,
  type ExamMarksSummary,
  type MarkCalculableNode,
  type MarkCalculableSection,
  UuidV4Schema,
  computeExamMarksSummaryOrThrow,
  computeNodeMarksBigInt,
  computeSectionMarksBigInt,
  formatZodPath,
  normalizeUuid,
  toBigIntMarkUnits,
  toSafeMarkUnits,
} from "./internal.js";

export type { ExamMarksSummary };

export type ExamBlueprintCandidateMarksIndeterminateReason =
  | "empty-blueprint"
  | "empty-section"
  | "empty-group"
  | "missing-marks"
  | "invalid-marks"
  | "missing-policy"
  | "invalid-choice-count"
  | "unequal-optional-marks"
  | "overflow";

export type ExamBlueprintCandidateMarkValue =
  | { readonly status: "exact"; readonly marksHundredths: MarkUnits }
  | {
      readonly status: "indeterminate";
      readonly reasons: readonly ExamBlueprintCandidateMarksIndeterminateReason[];
    };

export type ExamBlueprintCandidateMarksLeafInput = {
  readonly id: string;
  readonly kind: "question";
  readonly marksHundredths?: number;
};

export type ExamBlueprintCandidateMarksGroupInput = {
  readonly id: string;
  readonly kind: "group";
  readonly children: readonly ExamBlueprintCandidateMarksNodeInput[];
};

export type ExamBlueprintCandidateMarksNodeInput =
  ExamBlueprintCandidateMarksLeafInput | ExamBlueprintCandidateMarksGroupInput;

export type ExamBlueprintCandidateMarksPolicyInput =
  { readonly mode: "all" } | { readonly mode: "choose"; readonly requiredCount?: number };

export type ExamBlueprintCandidateMarksSectionInput = {
  readonly id: string;
  readonly answeringPolicy?: ExamBlueprintCandidateMarksPolicyInput;
  readonly items: readonly ExamBlueprintCandidateMarksNodeInput[];
};

export type ExamBlueprintCandidateMarksInput = {
  readonly sections: readonly ExamBlueprintCandidateMarksSectionInput[];
};

export type ExamBlueprintCandidateNodeMarksSummary = {
  readonly nodeId: string;
  readonly kind: "question" | "group";
  readonly marks: ExamBlueprintCandidateMarkValue;
  /** Exact non-negative hundredths sum of valid positive leaves beneath this node, or `null` on safe-integer overflow. */
  readonly assignedMarksHundredths: number | null;
  readonly leafCount: number;
  readonly missingLeafCount: number;
  readonly invalidLeafCount: number;
  readonly emptyGroupCount: number;
};

export type ExamBlueprintCandidateSectionMarksSummary = {
  readonly sectionId: string;
  readonly offered: ExamBlueprintCandidateMarkValue;
  readonly required: ExamBlueprintCandidateMarkValue;
  /** Exact non-negative hundredths sum of valid positive leaves in this section, or `null` on safe-integer overflow. */
  readonly assignedMarksHundredths: number | null;
  readonly leafCount: number;
  readonly missingLeafCount: number;
  readonly invalidLeafCount: number;
  readonly emptyGroupCount: number;
};

export type ExamBlueprintCandidateMarksSummary = {
  readonly offered: ExamBlueprintCandidateMarkValue;
  readonly required: ExamBlueprintCandidateMarkValue;
  /** Exact non-negative hundredths sum of valid positive leaves in the candidate, or `null` on safe-integer overflow. */
  readonly assignedMarksHundredths: number | null;
  readonly leafCount: number;
  readonly missingLeafCount: number;
  readonly invalidLeafCount: number;
  readonly emptyGroupCount: number;
  readonly sections: ExamBlueprintCandidateSectionMarksSummary[];
  /** Node summaries in deterministic depth-first pre-order (groups before descendants). */
  readonly nodes: ExamBlueprintCandidateNodeMarksSummary[];
};

const INDETERMINATE_REASON_ORDER: readonly ExamBlueprintCandidateMarksIndeterminateReason[] = [
  "empty-blueprint",
  "empty-section",
  "empty-group",
  "missing-marks",
  "invalid-marks",
  "missing-policy",
  "invalid-choice-count",
  "unequal-optional-marks",
  "overflow",
];

function orderReasons(
  reasons: ReadonlySet<ExamBlueprintCandidateMarksIndeterminateReason>,
): ExamBlueprintCandidateMarksIndeterminateReason[] {
  return INDETERMINATE_REASON_ORDER.filter((reason) => reasons.has(reason));
}

function toNonNegativeSafeMarkUnits(total: bigint): number | null {
  if (total < 0n || total > MAX_SAFE_INTEGER_BIGINT) {
    return null;
  }
  return Number(total);
}

function isValidChoiceCount(requiredCount: unknown, itemCount: number): requiredCount is number {
  return (
    typeof requiredCount === "number" &&
    Number.isSafeInteger(requiredCount) &&
    requiredCount >= 1 &&
    requiredCount < itemCount
  );
}

function hasUnequalKnownTotals(totals: readonly (bigint | null)[]): boolean {
  let baseline: bigint | undefined;
  for (const total of totals) {
    if (total === null) {
      continue;
    }
    if (baseline === undefined) {
      baseline = total;
    } else if (total !== baseline) {
      return true;
    }
  }
  return false;
}

interface InternalNodeResult {
  readonly exact: bigint | null;
  readonly assigned: bigint;
  readonly leafCount: number;
  readonly missingLeafCount: number;
  readonly invalidLeafCount: number;
  readonly emptyGroupCount: number;
  readonly reasons: Set<ExamBlueprintCandidateMarksIndeterminateReason>;
}

function evaluateCandidateNodeMarks(
  node: ExamBlueprintCandidateMarksNodeInput,
  nodeSummaries: ExamBlueprintCandidateNodeMarksSummary[],
): InternalNodeResult {
  if (node.kind === "question") {
    if (node.marksHundredths === undefined) {
      nodeSummaries.push({
        nodeId: node.id,
        kind: "question",
        marks: { status: "indeterminate", reasons: ["missing-marks"] },
        assignedMarksHundredths: 0,
        leafCount: 1,
        missingLeafCount: 1,
        invalidLeafCount: 0,
        emptyGroupCount: 0,
      });
      return {
        exact: null,
        assigned: 0n,
        leafCount: 1,
        missingLeafCount: 1,
        invalidLeafCount: 0,
        emptyGroupCount: 0,
        reasons: new Set(["missing-marks"]),
      };
    }

    const units = toBigIntMarkUnits(node.marksHundredths);
    if (units === null) {
      nodeSummaries.push({
        nodeId: node.id,
        kind: "question",
        marks: { status: "indeterminate", reasons: ["invalid-marks"] },
        assignedMarksHundredths: 0,
        leafCount: 1,
        missingLeafCount: 0,
        invalidLeafCount: 1,
        emptyGroupCount: 0,
      });
      return {
        exact: null,
        assigned: 0n,
        leafCount: 1,
        missingLeafCount: 0,
        invalidLeafCount: 1,
        emptyGroupCount: 0,
        reasons: new Set(["invalid-marks"]),
      };
    }

    const safeUnits = Number(units);
    nodeSummaries.push({
      nodeId: node.id,
      kind: "question",
      marks: { status: "exact", marksHundredths: safeUnits },
      assignedMarksHundredths: safeUnits,
      leafCount: 1,
      missingLeafCount: 0,
      invalidLeafCount: 0,
      emptyGroupCount: 0,
    });
    return {
      exact: units,
      assigned: units,
      leafCount: 1,
      missingLeafCount: 0,
      invalidLeafCount: 0,
      emptyGroupCount: 0,
      reasons: new Set(),
    };
  }

  // Reserve pre-order slot so groups precede descendants, matching `calculateExamBlueprintMarks`.
  const slotIndex = nodeSummaries.length;
  nodeSummaries.push({
    nodeId: node.id,
    kind: "group",
    marks: { status: "indeterminate", reasons: ["empty-group"] },
    assignedMarksHundredths: 0,
    leafCount: 0,
    missingLeafCount: 0,
    invalidLeafCount: 0,
    emptyGroupCount: 0,
  });

  if (node.children.length === 0) {
    nodeSummaries[slotIndex] = {
      nodeId: node.id,
      kind: "group",
      marks: { status: "indeterminate", reasons: ["empty-group"] },
      assignedMarksHundredths: 0,
      leafCount: 0,
      missingLeafCount: 0,
      invalidLeafCount: 0,
      emptyGroupCount: 1,
    };
    return {
      exact: null,
      assigned: 0n,
      leafCount: 0,
      missingLeafCount: 0,
      invalidLeafCount: 0,
      emptyGroupCount: 1,
      reasons: new Set(["empty-group"]),
    };
  }

  let assigned = 0n;
  let leafCount = 0;
  let missingLeafCount = 0;
  let invalidLeafCount = 0;
  let emptyGroupCount = 0;
  const reasons = new Set<ExamBlueprintCandidateMarksIndeterminateReason>();

  for (const child of node.children) {
    const childResult = evaluateCandidateNodeMarks(child, nodeSummaries);
    assigned += childResult.assigned;
    leafCount += childResult.leafCount;
    missingLeafCount += childResult.missingLeafCount;
    invalidLeafCount += childResult.invalidLeafCount;
    emptyGroupCount += childResult.emptyGroupCount;
    for (const reason of childResult.reasons) {
      reasons.add(reason);
    }
  }

  let exact: bigint | null = null;
  let marks: ExamBlueprintCandidateMarkValue;

  if (missingLeafCount === 0 && invalidLeafCount === 0 && emptyGroupCount === 0) {
    const canonical = computeNodeMarksBigInt(node as MarkCalculableNode);
    if (canonical.ok) {
      exact = canonical.total;
      marks = { status: "exact", marksHundredths: Number(canonical.total) };
    } else if (canonical.reason === "overflow") {
      reasons.add("overflow");
      marks = { status: "indeterminate", reasons: orderReasons(reasons) };
    } else {
      reasons.add("invalid-marks");
      marks = { status: "indeterminate", reasons: orderReasons(reasons) };
    }
  } else {
    marks = { status: "indeterminate", reasons: orderReasons(reasons) };
  }

  nodeSummaries[slotIndex] = {
    nodeId: node.id,
    kind: "group",
    marks,
    assignedMarksHundredths: toNonNegativeSafeMarkUnits(assigned),
    leafCount,
    missingLeafCount,
    invalidLeafCount,
    emptyGroupCount,
  };

  return {
    exact,
    assigned,
    leafCount,
    missingLeafCount,
    invalidLeafCount,
    emptyGroupCount,
    reasons,
  };
}

/**
 * Computes exact overflow-safe `BigInt` offered, required, section, and node mark summaries for an
 * incomplete or in-progress `ExamBlueprintCandidate` without throwing or silently defaulting
 * missing marks, unset policies, or invalid optional rules to zero. Reuses the same `BigInt`
 * primitives as `calculateExamBlueprintMarks`.
 */
export function calculateExamBlueprintCandidateMarks(
  candidate: ExamBlueprintCandidateMarksInput,
): ExamBlueprintCandidateMarksSummary {
  const sections: ExamBlueprintCandidateSectionMarksSummary[] = [];
  const nodes: ExamBlueprintCandidateNodeMarksSummary[] = [];

  if (candidate.sections.length === 0) {
    return {
      offered: { status: "indeterminate", reasons: ["empty-blueprint"] },
      required: { status: "indeterminate", reasons: ["empty-blueprint"] },
      assignedMarksHundredths: 0,
      leafCount: 0,
      missingLeafCount: 0,
      invalidLeafCount: 0,
      emptyGroupCount: 0,
      sections,
      nodes,
    };
  }

  let paperAssigned = 0n;
  let paperLeafCount = 0;
  let paperMissingLeafCount = 0;
  let paperInvalidLeafCount = 0;
  let paperEmptyGroupCount = 0;
  let paperOfferedTotal = 0n;
  let paperOfferedExact = true;
  const paperOfferedReasons = new Set<ExamBlueprintCandidateMarksIndeterminateReason>();
  let paperRequiredTotal = 0n;
  let paperRequiredExact = true;
  const paperRequiredReasons = new Set<ExamBlueprintCandidateMarksIndeterminateReason>();

  for (const section of candidate.sections) {
    if (section.items.length === 0) {
      const offered: ExamBlueprintCandidateMarkValue = {
        status: "indeterminate",
        reasons: ["empty-section"],
      };
      const reqReasons = new Set<ExamBlueprintCandidateMarksIndeterminateReason>(["empty-section"]);
      if (section.answeringPolicy === undefined) {
        reqReasons.add("missing-policy");
      } else if (section.answeringPolicy.mode === "choose") {
        reqReasons.add("invalid-choice-count");
      }
      const required: ExamBlueprintCandidateMarkValue = {
        status: "indeterminate",
        reasons: orderReasons(reqReasons),
      };
      sections.push({
        sectionId: section.id,
        offered,
        required,
        assignedMarksHundredths: 0,
        leafCount: 0,
        missingLeafCount: 0,
        invalidLeafCount: 0,
        emptyGroupCount: 0,
      });
      paperOfferedExact = false;
      paperOfferedReasons.add("empty-section");
      paperRequiredExact = false;
      for (const reason of reqReasons) {
        paperRequiredReasons.add(reason);
      }
      continue;
    }

    let sectionAssigned = 0n;
    let sectionLeafCount = 0;
    let sectionMissingLeafCount = 0;
    let sectionInvalidLeafCount = 0;
    let sectionEmptyGroupCount = 0;
    const itemExactTotals: Array<bigint | null> = [];
    const offeredReasons = new Set<ExamBlueprintCandidateMarksIndeterminateReason>();

    for (const item of section.items) {
      const itemResult = evaluateCandidateNodeMarks(item, nodes);
      sectionAssigned += itemResult.assigned;
      sectionLeafCount += itemResult.leafCount;
      sectionMissingLeafCount += itemResult.missingLeafCount;
      sectionInvalidLeafCount += itemResult.invalidLeafCount;
      sectionEmptyGroupCount += itemResult.emptyGroupCount;
      itemExactTotals.push(itemResult.exact);
      for (const reason of itemResult.reasons) {
        offeredReasons.add(reason);
      }
    }

    const allItemsExact = itemExactTotals.every((value): value is bigint => value !== null);
    let offeredBigInt: bigint | null = null;
    let offered: ExamBlueprintCandidateMarkValue;

    if (allItemsExact) {
      let sum = 0n;
      for (const value of itemExactTotals) {
        sum += value;
      }
      const safeSum = toSafeMarkUnits(sum);
      if (safeSum !== null) {
        offeredBigInt = sum;
        offered = { status: "exact", marksHundredths: safeSum };
      } else {
        offeredReasons.add("overflow");
        offered = { status: "indeterminate", reasons: orderReasons(offeredReasons) };
      }
    } else {
      offered = { status: "indeterminate", reasons: orderReasons(offeredReasons) };
    }

    let requiredBigInt: bigint | null = null;
    let required: ExamBlueprintCandidateMarkValue;
    const policy = section.answeringPolicy;

    if (policy === undefined) {
      const reqReasons = new Set<ExamBlueprintCandidateMarksIndeterminateReason>(offeredReasons);
      reqReasons.add("missing-policy");
      required = { status: "indeterminate", reasons: orderReasons(reqReasons) };
    } else if (policy.mode === "all") {
      requiredBigInt = offeredBigInt;
      required = offered;
    } else {
      const reqReasons = new Set<ExamBlueprintCandidateMarksIndeterminateReason>(offeredReasons);
      const validChoice = isValidChoiceCount(policy.requiredCount, section.items.length);
      if (!validChoice) {
        reqReasons.add("invalid-choice-count");
      }
      const unequal = hasUnequalKnownTotals(itemExactTotals);
      if (unequal) {
        reqReasons.add("unequal-optional-marks");
      }

      if (allItemsExact && offeredBigInt !== null && validChoice && !unequal) {
        const canonical = computeSectionMarksBigInt(section as MarkCalculableSection);
        if (canonical.ok) {
          requiredBigInt = canonical.required;
          required = { status: "exact", marksHundredths: Number(canonical.required) };
        } else {
          if (canonical.reason === "invalid-choice-count") {
            reqReasons.add("invalid-choice-count");
          } else if (canonical.reason === "unequal-optional-marks") {
            reqReasons.add("unequal-optional-marks");
          } else {
            reqReasons.add("overflow");
          }
          required = { status: "indeterminate", reasons: orderReasons(reqReasons) };
        }
      } else {
        required = { status: "indeterminate", reasons: orderReasons(reqReasons) };
      }
    }

    sections.push({
      sectionId: section.id,
      offered,
      required,
      assignedMarksHundredths: toNonNegativeSafeMarkUnits(sectionAssigned),
      leafCount: sectionLeafCount,
      missingLeafCount: sectionMissingLeafCount,
      invalidLeafCount: sectionInvalidLeafCount,
      emptyGroupCount: sectionEmptyGroupCount,
    });

    paperAssigned += sectionAssigned;
    paperLeafCount += sectionLeafCount;
    paperMissingLeafCount += sectionMissingLeafCount;
    paperInvalidLeafCount += sectionInvalidLeafCount;
    paperEmptyGroupCount += sectionEmptyGroupCount;

    if (offeredBigInt !== null) {
      paperOfferedTotal += offeredBigInt;
    } else {
      paperOfferedExact = false;
      for (const reason of offeredReasons) {
        paperOfferedReasons.add(reason);
      }
    }

    if (requiredBigInt !== null) {
      paperRequiredTotal += requiredBigInt;
    } else {
      paperRequiredExact = false;
      if (required.status === "indeterminate") {
        for (const reason of required.reasons) {
          paperRequiredReasons.add(reason);
        }
      }
    }
  }

  let offered: ExamBlueprintCandidateMarkValue;
  if (paperOfferedExact) {
    const safeOffered = toSafeMarkUnits(paperOfferedTotal);
    if (safeOffered !== null) {
      offered = { status: "exact", marksHundredths: safeOffered };
    } else {
      offered = { status: "indeterminate", reasons: ["overflow"] };
    }
  } else {
    offered = { status: "indeterminate", reasons: orderReasons(paperOfferedReasons) };
  }

  let required: ExamBlueprintCandidateMarkValue;
  if (paperRequiredExact) {
    const safeRequired = toSafeMarkUnits(paperRequiredTotal);
    if (safeRequired !== null) {
      required = { status: "exact", marksHundredths: safeRequired };
    } else {
      required = { status: "indeterminate", reasons: ["overflow"] };
    }
  } else {
    required = { status: "indeterminate", reasons: orderReasons(paperRequiredReasons) };
  }

  return {
    offered,
    required,
    assignedMarksHundredths: toNonNegativeSafeMarkUnits(paperAssigned),
    leafCount: paperLeafCount,
    missingLeafCount: paperMissingLeafCount,
    invalidLeafCount: paperInvalidLeafCount,
    emptyGroupCount: paperEmptyGroupCount,
    sections,
    nodes,
  };
}

export function calculateExamBlueprintMarks(blueprint: ExamBlueprint): ExamMarksSummary {
  return computeExamMarksSummaryOrThrow(blueprint);
}

export function calculateExamAssessmentMarks(assessment: ExamAssessment): ExamMarksSummary {
  return computeExamMarksSummaryOrThrow(assessment);
}

export type ExamBlueprintConformityIssueCode =
  | "BLUEPRINT_ID_MISMATCH"
  | "BLUEPRINT_ENTITY_ID_COLLISION"
  | "SECTION_COUNT_MISMATCH"
  | "SECTION_SLOT_MISMATCH"
  | "ANSWERING_POLICY_MISMATCH"
  | "ITEM_COUNT_MISMATCH"
  | "NODE_KIND_MISMATCH"
  | "QUESTION_SLOT_MISMATCH"
  | "MARKS_MISMATCH"
  | "COGNITIVE_LEVEL_MISMATCH"
  | "DIFFICULTY_MISMATCH"
  | "TOTAL_MARKS_MISMATCH";

export type ExamBlueprintConformityIssue = {
  code: ExamBlueprintConformityIssueCode;
  path: string;
  message: string;
};

export type ExamBlueprintConformityResult =
  | {
      conforms: true;
      issues: [];
    }
  | {
      conforms: false;
      issues: ExamBlueprintConformityIssue[];
    };

type BlueprintSlotLike = ExamBlueprintLeafSlot | ExamBlueprintSubGroupSlot | ExamBlueprintGroupSlot;

type AssessmentNodeLike = ExamLeafQuestion | ExamSubquestionGroup | ExamQuestionGroup;

function collectBlueprintOwnedIds(blueprint: ExamBlueprint): Map<string, string> {
  const owned = new Map<string, string>();
  owned.set(normalizeUuid(blueprint.id), "blueprint root");

  const visitSlot = (slot: BlueprintSlotLike): void => {
    owned.set(
      normalizeUuid(slot.id),
      slot.kind === "question" ? "blueprint leaf slot" : "blueprint group slot",
    );
    if (slot.kind === "group") {
      for (const child of slot.children) {
        visitSlot(child);
      }
    }
  };

  for (const section of blueprint.sections) {
    owned.set(normalizeUuid(section.id), "blueprint section");
    for (const item of section.items) {
      visitSlot(item);
    }
  }

  return owned;
}

function checkAssessmentOwnedEntityCollisions(
  assessment: ExamAssessment,
  blueprintOwnedIds: Map<string, string>,
  issues: ExamBlueprintConformityIssue[],
): void {
  const checkId = (id: string, path: string, entityLabel: string): void => {
    const blueprintLabel = blueprintOwnedIds.get(normalizeUuid(id));
    if (blueprintLabel !== undefined) {
      issues.push({
        code: "BLUEPRINT_ENTITY_ID_COLLISION",
        path,
        message: `Assessment ${entityLabel} ID "${id}" collides with ${blueprintLabel} ID in the supplied blueprint`,
      });
    }
  };

  checkId(assessment.id, "id", "root");

  const visitNode = (node: AssessmentNodeLike, nodePath: string): void => {
    checkId(
      node.id,
      `${nodePath}.id`,
      node.kind === "question" ? "leaf question" : "question group",
    );

    if (node.kind === "question") {
      if (node.marking.mode === "criteria") {
        for (let index = 0; index < node.marking.criteria.length; index += 1) {
          const criterion = node.marking.criteria[index];
          if (!criterion) {
            continue;
          }
          checkId(criterion.id, `${nodePath}.marking.criteria[${index}].id`, "marking criterion");
        }
      }
      return;
    }

    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index];
      if (!child) {
        continue;
      }
      visitNode(child, `${nodePath}.children[${index}]`);
    }
  };

  for (let sectionIndex = 0; sectionIndex < assessment.sections.length; sectionIndex += 1) {
    const section = assessment.sections[sectionIndex];
    if (!section) {
      continue;
    }

    checkId(section.id, `sections[${sectionIndex}].id`, "section");
    for (let itemIndex = 0; itemIndex < section.items.length; itemIndex += 1) {
      const item = section.items[itemIndex];
      if (!item) {
        continue;
      }
      visitNode(item, `sections[${sectionIndex}].items[${itemIndex}]`);
    }
  }
}

function compareNodeWithSlot(
  node: AssessmentNodeLike,
  slot: BlueprintSlotLike,
  nodePath: string,
  issues: ExamBlueprintConformityIssue[],
): void {
  if (
    node.blueprintSlotId === undefined ||
    normalizeUuid(node.blueprintSlotId) !== normalizeUuid(slot.id)
  ) {
    issues.push({
      code: "QUESTION_SLOT_MISMATCH",
      path: `${nodePath}.blueprintSlotId`,
      message: `Expected blueprintSlotId "${slot.id}" but received ${
        node.blueprintSlotId !== undefined ? `"${node.blueprintSlotId}"` : "none"
      }`,
    });
  }

  if (node.kind !== slot.kind) {
    issues.push({
      code: "NODE_KIND_MISMATCH",
      path: `${nodePath}.kind`,
      message: `Expected node kind "${slot.kind}" but received "${node.kind}"`,
    });
    return;
  }

  if (node.kind === "question" && slot.kind === "question") {
    if (node.marksHundredths !== slot.marksHundredths) {
      issues.push({
        code: "MARKS_MISMATCH",
        path: `${nodePath}.marksHundredths`,
        message: `Expected ${slot.marksHundredths} mark hundredths but received ${node.marksHundredths}`,
      });
    }

    if (slot.cognitiveLevel !== undefined && node.cognitiveLevel !== slot.cognitiveLevel) {
      issues.push({
        code: "COGNITIVE_LEVEL_MISMATCH",
        path: `${nodePath}.cognitiveLevel`,
        message: `Expected cognitiveLevel "${slot.cognitiveLevel}" but received ${
          node.cognitiveLevel !== undefined ? `"${node.cognitiveLevel}"` : "none"
        }`,
      });
    }

    if (slot.difficulty !== undefined && node.difficulty !== slot.difficulty) {
      issues.push({
        code: "DIFFICULTY_MISMATCH",
        path: `${nodePath}.difficulty`,
        message: `Expected difficulty "${slot.difficulty}" but received ${
          node.difficulty !== undefined ? `"${node.difficulty}"` : "none"
        }`,
      });
    }

    return;
  }

  if (node.kind === "group" && slot.kind === "group") {
    if (node.children.length !== slot.children.length) {
      issues.push({
        code: "ITEM_COUNT_MISMATCH",
        path: `${nodePath}.children`,
        message: `Expected ${slot.children.length} child items but received ${node.children.length}`,
      });
    }

    const commonChildCount = Math.min(node.children.length, slot.children.length);
    for (let index = 0; index < commonChildCount; index += 1) {
      const childNode = node.children[index];
      const childSlot = slot.children[index];
      if (!childNode || !childSlot) {
        continue;
      }
      compareNodeWithSlot(childNode, childSlot, `${nodePath}.children[${index}]`, issues);
    }
  }
}

export function checkExamBlueprintConformity(
  assessment: ExamAssessment,
  blueprint: ExamBlueprint,
): ExamBlueprintConformityResult {
  const issues: ExamBlueprintConformityIssue[] = [];

  if (
    assessment.blueprintId === undefined ||
    normalizeUuid(assessment.blueprintId) !== normalizeUuid(blueprint.id)
  ) {
    issues.push({
      code: "BLUEPRINT_ID_MISMATCH",
      path: "blueprintId",
      message: `Expected assessment.blueprintId "${blueprint.id}" but received ${
        assessment.blueprintId !== undefined ? `"${assessment.blueprintId}"` : "none"
      }`,
    });
  }

  const blueprintOwnedIds = collectBlueprintOwnedIds(blueprint);
  checkAssessmentOwnedEntityCollisions(assessment, blueprintOwnedIds, issues);

  if (assessment.sections.length !== blueprint.sections.length) {
    issues.push({
      code: "SECTION_COUNT_MISMATCH",
      path: "sections",
      message: `Expected ${blueprint.sections.length} sections but received ${assessment.sections.length}`,
    });
  }

  const commonSectionCount = Math.min(assessment.sections.length, blueprint.sections.length);
  for (let sectionIndex = 0; sectionIndex < commonSectionCount; sectionIndex += 1) {
    const assessmentSection = assessment.sections[sectionIndex];
    const blueprintSection = blueprint.sections[sectionIndex];
    if (!assessmentSection || !blueprintSection) {
      continue;
    }

    const sectionPath = `sections[${sectionIndex}]`;

    if (
      assessmentSection.blueprintSectionId === undefined ||
      normalizeUuid(assessmentSection.blueprintSectionId) !== normalizeUuid(blueprintSection.id)
    ) {
      issues.push({
        code: "SECTION_SLOT_MISMATCH",
        path: `${sectionPath}.blueprintSectionId`,
        message: `Expected blueprintSectionId "${blueprintSection.id}" but received ${
          assessmentSection.blueprintSectionId !== undefined
            ? `"${assessmentSection.blueprintSectionId}"`
            : "none"
        }`,
      });
    }

    const policyMatches =
      assessmentSection.answeringPolicy.mode === blueprintSection.answeringPolicy.mode &&
      (assessmentSection.answeringPolicy.mode !== "choose" ||
        (blueprintSection.answeringPolicy.mode === "choose" &&
          assessmentSection.answeringPolicy.requiredCount ===
            blueprintSection.answeringPolicy.requiredCount));

    if (!policyMatches) {
      issues.push({
        code: "ANSWERING_POLICY_MISMATCH",
        path: `${sectionPath}.answeringPolicy`,
        message: `Section answering policy does not match blueprint section "${blueprintSection.id}"`,
      });
    }

    if (assessmentSection.items.length !== blueprintSection.items.length) {
      issues.push({
        code: "ITEM_COUNT_MISMATCH",
        path: `${sectionPath}.items`,
        message: `Expected ${blueprintSection.items.length} top-level items but received ${assessmentSection.items.length}`,
      });
    }

    const commonItemCount = Math.min(assessmentSection.items.length, blueprintSection.items.length);
    for (let itemIndex = 0; itemIndex < commonItemCount; itemIndex += 1) {
      const itemNode = assessmentSection.items[itemIndex];
      const itemSlot = blueprintSection.items[itemIndex];
      if (!itemNode || !itemSlot) {
        continue;
      }
      compareNodeWithSlot(itemNode, itemSlot, `${sectionPath}.items[${itemIndex}]`, issues);
    }
  }

  const assessmentMarks = calculateExamAssessmentMarks(assessment);
  const blueprintMarks = calculateExamBlueprintMarks(blueprint);

  for (let sectionIndex = 0; sectionIndex < commonSectionCount; sectionIndex += 1) {
    const aSecMarks = assessmentMarks.sections[sectionIndex];
    const bSecMarks = blueprintMarks.sections[sectionIndex];
    if (!aSecMarks || !bSecMarks) {
      continue;
    }

    if (aSecMarks.offeredMarksHundredths !== bSecMarks.offeredMarksHundredths) {
      issues.push({
        code: "TOTAL_MARKS_MISMATCH",
        path: `sections[${sectionIndex}].offeredMarksHundredths`,
        message: `Expected section offered marks ${bSecMarks.offeredMarksHundredths} hundredths but received ${aSecMarks.offeredMarksHundredths}`,
      });
    }

    if (aSecMarks.requiredMarksHundredths !== bSecMarks.requiredMarksHundredths) {
      issues.push({
        code: "TOTAL_MARKS_MISMATCH",
        path: `sections[${sectionIndex}].requiredMarksHundredths`,
        message: `Expected section required marks ${bSecMarks.requiredMarksHundredths} hundredths but received ${aSecMarks.requiredMarksHundredths}`,
      });
    }
  }

  if (assessmentMarks.offeredMarksHundredths !== blueprintMarks.offeredMarksHundredths) {
    issues.push({
      code: "TOTAL_MARKS_MISMATCH",
      path: "offeredMarksHundredths",
      message: `Expected paper offered marks ${blueprintMarks.offeredMarksHundredths} hundredths but received ${assessmentMarks.offeredMarksHundredths}`,
    });
  }

  if (assessmentMarks.requiredMarksHundredths !== blueprintMarks.requiredMarksHundredths) {
    issues.push({
      code: "TOTAL_MARKS_MISMATCH",
      path: "requiredMarksHundredths",
      message: `Expected paper required marks ${blueprintMarks.requiredMarksHundredths} hundredths but received ${assessmentMarks.requiredMarksHundredths}`,
    });
  }

  if (issues.length === 0) {
    return { conforms: true, issues: [] };
  }

  return { conforms: false, issues };
}

export type ExamLeafReplacementIssueCode =
  | "INVALID_ASSESSMENT"
  | "INVALID_REPLACEMENT"
  | "INVALID_BLUEPRINT"
  | "INVALID_TARGET_ID"
  | "TARGET_NOT_FOUND"
  | "TARGET_NOT_LEAF"
  | "IDENTITY_MISMATCH"
  | "BLUEPRINT_SLOT_MISMATCH"
  | "MARKS_MISMATCH"
  | "INVALID_RESULT"
  | "BLUEPRINT_NONCONFORMITY";

export type ExamLeafReplacementIssue = {
  code: ExamLeafReplacementIssueCode;
  path: string;
  message: string;
};

export type ExamLeafReplacementResult =
  | {
      ok: true;
      assessment: ExamAssessment;
    }
  | {
      ok: false;
      issues: ExamLeafReplacementIssue[];
    };

export type ReplaceExamLeafQuestionOptions = {
  blueprint?: ExamBlueprint;
};

type TargetLookupResult =
  | {
      found: true;
      isLeaf: true;
      targetLeaf: ExamLeafQuestion;
      path: string;
    }
  | {
      found: true;
      isLeaf: false;
      entityLabel: string;
      path: string;
    }
  | {
      found: false;
    };

function findTargetEntity(
  assessment: ExamAssessment,
  normalizedTargetId: string,
): TargetLookupResult {
  if (normalizeUuid(assessment.id) === normalizedTargetId) {
    return { found: true, isLeaf: false, entityLabel: "exam assessment root", path: "id" };
  }

  const searchNode = (node: AssessmentNodeLike, nodePath: string): TargetLookupResult | null => {
    if (normalizeUuid(node.id) === normalizedTargetId) {
      if (node.kind === "question") {
        return { found: true, isLeaf: true, targetLeaf: node, path: nodePath };
      }
      return { found: true, isLeaf: false, entityLabel: "exam question group", path: nodePath };
    }

    if (node.kind === "question") {
      if (node.marking.mode === "criteria") {
        for (let index = 0; index < node.marking.criteria.length; index += 1) {
          const criterion = node.marking.criteria[index];
          if (criterion && normalizeUuid(criterion.id) === normalizedTargetId) {
            return {
              found: true,
              isLeaf: false,
              entityLabel: "marking criterion",
              path: `${nodePath}.marking.criteria[${index}]`,
            };
          }
        }
      }
      return null;
    }

    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index];
      if (!child) {
        continue;
      }
      const match = searchNode(child, `${nodePath}.children[${index}]`);
      if (match !== null) {
        return match;
      }
    }

    return null;
  };

  for (let sectionIndex = 0; sectionIndex < assessment.sections.length; sectionIndex += 1) {
    const section = assessment.sections[sectionIndex];
    if (!section) {
      continue;
    }

    const sectionPath = `sections[${sectionIndex}]`;
    if (normalizeUuid(section.id) === normalizedTargetId) {
      return { found: true, isLeaf: false, entityLabel: "exam section", path: sectionPath };
    }

    for (let itemIndex = 0; itemIndex < section.items.length; itemIndex += 1) {
      const item = section.items[itemIndex];
      if (!item) {
        continue;
      }
      const match = searchNode(item, `${sectionPath}.items[${itemIndex}]`);
      if (match !== null) {
        return match;
      }
    }
  }

  return { found: false };
}

function deepClonePlain<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => deepClonePlain(item)) as unknown as T;
  }

  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = deepClonePlain(entry);
    }
    return copy as T;
  }

  return value;
}

function buildPreservedReplacementLeaf(
  targetLeaf: ExamLeafQuestion,
  replacement: ExamLeafQuestion,
): ExamLeafQuestion {
  const cloned = deepClonePlain(replacement);
  cloned.id = targetLeaf.id;

  if (Object.hasOwn(targetLeaf, "blueprintSlotId")) {
    cloned.blueprintSlotId = targetLeaf.blueprintSlotId;
  } else {
    delete cloned.blueprintSlotId;
  }

  return cloned;
}

function replaceLeafInSubItem(
  item: ExamSubquestionItem,
  normalizedTargetId: string,
  preservedLeaf: ExamLeafQuestion,
): ExamSubquestionItem {
  if (item.kind === "question") {
    return normalizeUuid(item.id) === normalizedTargetId ? preservedLeaf : deepClonePlain(item);
  }

  return {
    ...deepClonePlain(item),
    children: item.children.map((child) =>
      normalizeUuid(child.id) === normalizedTargetId ? preservedLeaf : deepClonePlain(child),
    ),
  };
}

function replaceLeafInItem(
  item: ExamQuestionItem,
  normalizedTargetId: string,
  preservedLeaf: ExamLeafQuestion,
): ExamQuestionItem {
  if (item.kind === "question") {
    return normalizeUuid(item.id) === normalizedTargetId ? preservedLeaf : deepClonePlain(item);
  }

  return {
    ...deepClonePlain(item),
    children: item.children.map((child) =>
      replaceLeafInSubItem(child, normalizedTargetId, preservedLeaf),
    ),
  };
}

function replaceLeafInSection(
  section: ExamSection,
  normalizedTargetId: string,
  preservedLeaf: ExamLeafQuestion,
): ExamSection {
  return {
    ...deepClonePlain(section),
    items: section.items.map((item) => replaceLeafInItem(item, normalizedTargetId, preservedLeaf)),
  };
}

export function replaceExamLeafQuestion(
  assessment: ExamAssessment,
  targetQuestionId: string,
  replacement: ExamLeafQuestion,
  options?: ReplaceExamLeafQuestionOptions,
): ExamLeafReplacementResult {
  const inputIssues: ExamLeafReplacementIssue[] = [];

  const parsedAssessment = ExamAssessmentSchema.safeParse(assessment);
  if (!parsedAssessment.success) {
    for (const issue of parsedAssessment.error.issues) {
      inputIssues.push({
        code: "INVALID_ASSESSMENT",
        path: formatZodPath(issue.path) || "assessment",
        message: issue.message,
      });
    }
  }

  const parsedTargetId = UuidV4Schema.safeParse(targetQuestionId);
  if (!parsedTargetId.success) {
    inputIssues.push({
      code: "INVALID_TARGET_ID",
      path: "targetQuestionId",
      message:
        parsedTargetId.error.issues[0]?.message ?? "targetQuestionId must be a valid UUID v4",
    });
  }

  const parsedReplacement = ExamLeafQuestionSchema.safeParse(replacement);
  if (!parsedReplacement.success) {
    for (const issue of parsedReplacement.error.issues) {
      const subPath = formatZodPath(issue.path);
      inputIssues.push({
        code: "INVALID_REPLACEMENT",
        path: subPath.length > 0 ? `replacement.${subPath}` : "replacement",
        message: issue.message,
      });
    }
  }

  let parsedBlueprint: ExamBlueprint | undefined;
  if (options?.blueprint !== undefined) {
    const bpResult = ExamBlueprintSchema.safeParse(options.blueprint);
    if (!bpResult.success) {
      for (const issue of bpResult.error.issues) {
        const subPath = formatZodPath(issue.path);
        inputIssues.push({
          code: "INVALID_BLUEPRINT",
          path: subPath.length > 0 ? `blueprint.${subPath}` : "blueprint",
          message: issue.message,
        });
      }
    } else {
      parsedBlueprint = bpResult.data;
    }
  }

  if (
    inputIssues.length > 0 ||
    !parsedAssessment.success ||
    !parsedTargetId.success ||
    !parsedReplacement.success
  ) {
    return { ok: false, issues: inputIssues };
  }

  const normalizedTargetId = normalizeUuid(parsedTargetId.data);
  const lookup = findTargetEntity(parsedAssessment.data, normalizedTargetId);

  if (!lookup.found) {
    return {
      ok: false,
      issues: [
        {
          code: "TARGET_NOT_FOUND",
          path: "targetQuestionId",
          message: `No question with ID "${parsedTargetId.data}" was found in this examination`,
        },
      ],
    };
  }

  if (!lookup.isLeaf) {
    return {
      ok: false,
      issues: [
        {
          code: "TARGET_NOT_LEAF",
          path: lookup.path,
          message: `Target ID "${parsedTargetId.data}" refers to an ${lookup.entityLabel}, not a graded leaf question`,
        },
      ],
    };
  }

  const { targetLeaf } = lookup;
  const replacementData = parsedReplacement.data;
  const constraintIssues: ExamLeafReplacementIssue[] = [];

  if (normalizeUuid(replacementData.id) !== normalizeUuid(targetLeaf.id)) {
    constraintIssues.push({
      code: "IDENTITY_MISMATCH",
      path: `${lookup.path}.id`,
      message: `Replacement ID "${replacementData.id}" does not match target leaf ID "${targetLeaf.id}"`,
    });
  }

  const slotMatches =
    (targetLeaf.blueprintSlotId === undefined && replacementData.blueprintSlotId === undefined) ||
    (targetLeaf.blueprintSlotId !== undefined &&
      replacementData.blueprintSlotId !== undefined &&
      normalizeUuid(targetLeaf.blueprintSlotId) === normalizeUuid(replacementData.blueprintSlotId));

  if (!slotMatches) {
    constraintIssues.push({
      code: "BLUEPRINT_SLOT_MISMATCH",
      path: `${lookup.path}.blueprintSlotId`,
      message: `Replacement blueprintSlotId (${
        replacementData.blueprintSlotId ?? "none"
      }) must preserve target blueprintSlotId (${targetLeaf.blueprintSlotId ?? "none"})`,
    });
  }

  if (replacementData.marksHundredths !== targetLeaf.marksHundredths) {
    constraintIssues.push({
      code: "MARKS_MISMATCH",
      path: `${lookup.path}.marksHundredths`,
      message: `Replacement marks (${replacementData.marksHundredths} hundredths) must preserve target marks (${targetLeaf.marksHundredths} hundredths)`,
    });
  }

  if (constraintIssues.length > 0) {
    return { ok: false, issues: constraintIssues };
  }

  const preservedLeaf = buildPreservedReplacementLeaf(targetLeaf, replacementData);
  const candidateAssessment: ExamAssessment = {
    ...deepClonePlain(parsedAssessment.data),
    sections: parsedAssessment.data.sections.map((section) =>
      replaceLeafInSection(section, normalizedTargetId, preservedLeaf),
    ),
  };

  const validatedResult = ExamAssessmentSchema.safeParse(candidateAssessment);
  if (!validatedResult.success) {
    return {
      ok: false,
      issues: validatedResult.error.issues.map((issue) => ({
        code: "INVALID_RESULT",
        path: formatZodPath(issue.path) || "assessment",
        message: issue.message,
      })),
    };
  }

  if (parsedBlueprint !== undefined) {
    const conformity = checkExamBlueprintConformity(validatedResult.data, parsedBlueprint);
    if (!conformity.conforms) {
      return {
        ok: false,
        issues: conformity.issues.map((issue) => ({
          code: "BLUEPRINT_NONCONFORMITY",
          path: issue.path,
          message: `[${issue.code}] ${issue.message}`,
        })),
      };
    }
  }

  return {
    ok: true,
    assessment: validatedResult.data,
  };
}
