import {
  formatMarkUnits,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type StatedMarkTotal,
} from "@paperforge/shared";
import {
  normalizeId,
  type BlueprintWorkingDraft,
  type DraftGroupSlot,
  type DraftItem,
  type DraftLeafSlot,
  type DraftSection,
  type DraftSubGroupSlot,
  type DraftSubItem,
  type WorkingDraftEvaluation,
} from "./blueprint-draft";

export type MarkFillKind = "calculated" | "suggested";

export interface MarkFillAllocation {
  readonly leafId: string;
  readonly sectionId: string;
  readonly label: string;
  readonly marksHundredths: number;
  readonly formattedMarks: string;
}

export interface MarkFillPlan {
  readonly ownerId: string;
  readonly ownerKind: "paper" | "section" | "group" | "subgroup";
  readonly ownerLabel: string;
  readonly kind: MarkFillKind;
  readonly printedTotalHundredths: number;
  readonly assignedHundredths: number;
  readonly remainingHundredths: number;
  readonly explanation: string;
  readonly allocations: readonly MarkFillAllocation[];
}

export interface MarkFillSummary {
  readonly plansByOwnerId: ReadonlyMap<string, MarkFillPlan>;
  readonly calculatedByLeafId: ReadonlyMap<
    string,
    { readonly plan: MarkFillPlan; readonly allocation: MarkFillAllocation }
  >;
}

/**
 * Splits a positive mark budget (in hundredths) across `count` parts so the parts sum
 * exactly to `totalHundredths`. Prefers exact equal splits first, then whole marks, then
 * half marks, and finally exact hundredths, distributing any remainder deterministically
 * across the trailing parts.
 */
export function splitMarkUnits(totalHundredths: number, count: number): number[] | null {
  if (
    !Number.isSafeInteger(totalHundredths) ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    totalHundredths < count
  ) {
    return null;
  }
  if (count === 1) {
    return [totalHundredths];
  }
  if (totalHundredths % count === 0) {
    const share = totalHundredths / count;
    return Array.from({ length: count }, () => share);
  }

  for (const step of [100, 50, 1] as const) {
    if (totalHundredths % step !== 0) continue;
    const units = totalHundredths / step;
    if (units < count) continue;
    const base = Math.floor(units / count);
    const remainder = units % count;
    const result: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const extra = i >= count - remainder ? 1 : 0;
      result.push((base + extra) * step);
    }
    return result;
  }

  return null;
}

interface LeafEntry {
  readonly leafId: string;
  readonly sectionId: string;
}

function collectNodeLeaves(node: DraftItem | DraftSubItem, sectionId: string): LeafEntry[] {
  if (node.kind === "question") {
    return [{ leafId: node.id, sectionId }];
  }
  const out: LeafEntry[] = [];
  for (const child of node.children) {
    out.push(...collectNodeLeaves(child, sectionId));
  }
  return out;
}

function collectSectionLeaves(section: DraftSection): LeafEntry[] {
  const out: LeafEntry[] = [];
  for (const item of section.items) {
    out.push(...collectNodeLeaves(item, section.id));
  }
  return out;
}

function readUniqueStatedTotal(totals: readonly StatedMarkTotal[] | undefined): number | undefined {
  if (!totals || totals.length === 0) return undefined;
  const distinct = new Set(totals.map((t) => t.marksHundredths));
  if (distinct.size !== 1) return undefined;
  const [value] = distinct;
  return value !== undefined && value > 0 ? value : undefined;
}

function readChooseSectionTarget(
  totals: readonly StatedMarkTotal[] | undefined,
  requiredCount: number,
  itemCount: number,
):
  | {
      readonly printedTotalHundredths: number;
      readonly perItemHundredths: number;
      readonly basis: "required" | "offered" | "unknown";
      readonly divisor: number;
    }
  | undefined {
  if (!totals || totals.length === 0) return undefined;

  const requiredValues = new Set(
    totals.filter((t) => t.basis === "required").map((t) => t.marksHundredths),
  );
  const offeredValues = new Set(
    totals.filter((t) => t.basis === "offered").map((t) => t.marksHundredths),
  );
  const unknownValues = new Set(
    totals.filter((t) => t.basis === "unknown").map((t) => t.marksHundredths),
  );

  if (requiredValues.size > 1 || offeredValues.size > 1 || unknownValues.size > 1) {
    return undefined;
  }

  const requiredTotal = requiredValues.size === 1 ? [...requiredValues][0]! : undefined;
  const offeredTotal = offeredValues.size === 1 ? [...offeredValues][0]! : undefined;

  if (requiredTotal !== undefined) {
    if (requiredTotal % requiredCount !== 0) return undefined;
    const perItem = requiredTotal / requiredCount;
    if (perItem < 1) return undefined;
    if (offeredTotal !== undefined && offeredTotal !== perItem * itemCount) return undefined;
    return {
      printedTotalHundredths: requiredTotal,
      perItemHundredths: perItem,
      basis: "required",
      divisor: requiredCount,
    };
  }

  if (offeredTotal !== undefined) {
    if (offeredTotal % itemCount !== 0) return undefined;
    const perItem = offeredTotal / itemCount;
    if (perItem < 1) return undefined;
    return {
      printedTotalHundredths: offeredTotal,
      perItemHundredths: perItem,
      basis: "offered",
      divisor: itemCount,
    };
  }

  if (unknownValues.size === 1) {
    const unknownTotal = [...unknownValues][0]!;
    if (unknownTotal % requiredCount !== 0) return undefined;
    const perItem = unknownTotal / requiredCount;
    if (perItem < 1) return undefined;
    return {
      printedTotalHundredths: unknownTotal,
      perItemHundredths: perItem,
      basis: "unknown",
      divisor: requiredCount,
    };
  }

  return undefined;
}

function collectOriginalStatedTotals(
  originalCandidate: ExamBlueprintCandidate,
): Map<string, readonly StatedMarkTotal[]> {
  const map = new Map<string, readonly StatedMarkTotal[]>();
  if (originalCandidate.statedTotals?.length) {
    map.set(normalizeId(originalCandidate.id), originalCandidate.statedTotals);
  }
  function walkItem(item: ExamBlueprintCandidateItem): void {
    if (item.kind !== "group") return;
    if (item.statedTotals?.length) {
      map.set(normalizeId(item.id), item.statedTotals);
    }
    for (const child of item.children) {
      walkItem(child);
    }
  }
  for (const section of originalCandidate.sections) {
    if (section.statedTotals?.length) {
      map.set(normalizeId(section.id), section.statedTotals);
    }
    for (const item of section.items) {
      walkItem(item);
    }
  }
  return map;
}

interface LeafGroupStats {
  readonly missing: readonly LeafEntry[];
  readonly assignedHundredths: number;
  readonly invalidCount: number;
}

function inspectLeaves(
  leaves: readonly LeafEntry[],
  evaluation: WorkingDraftEvaluation,
): LeafGroupStats {
  const missing: LeafEntry[] = [];
  let assignedHundredths = 0;
  let invalidCount = 0;
  for (const leaf of leaves) {
    const state = evaluation.leafMarkStates.get(normalizeId(leaf.leafId));
    if (!state || state.kind === "missing") {
      missing.push(leaf);
    } else if (state.kind === "invalid") {
      invalidCount += 1;
    } else {
      assignedHundredths += state.units;
    }
  }
  return { missing, assignedHundredths, invalidCount };
}

function buildLinearFillPlan(params: {
  readonly ownerId: string;
  readonly ownerKind: MarkFillPlan["ownerKind"];
  readonly ownerLabel: string;
  readonly printedTotalHundredths: number;
  readonly leaves: readonly LeafEntry[];
  readonly evaluation: WorkingDraftEvaluation;
  readonly coveredLeafIds: ReadonlySet<string>;
}): MarkFillPlan | undefined {
  const {
    ownerId,
    ownerKind,
    ownerLabel,
    printedTotalHundredths,
    leaves,
    evaluation,
    coveredLeafIds,
  } = params;
  const stats = inspectLeaves(leaves, evaluation);
  if (stats.invalidCount > 0 || stats.missing.length === 0) return undefined;

  // Avoid duplicating a wider suggestion when tighter printed totals already cover every missing leaf.
  if (stats.missing.every((leaf) => coveredLeafIds.has(normalizeId(leaf.leafId)))) {
    return undefined;
  }

  const remainingHundredths = printedTotalHundredths - stats.assignedHundredths;
  if (remainingHundredths <= 0) return undefined;

  const split = splitMarkUnits(remainingHundredths, stats.missing.length);
  if (!split) return undefined;

  const kind: MarkFillKind = stats.missing.length === 1 ? "calculated" : "suggested";
  const allocations: MarkFillAllocation[] = stats.missing.map((leaf, idx) => {
    const marksHundredths = split[idx]!;
    return {
      leafId: leaf.leafId,
      sectionId: leaf.sectionId,
      label: evaluation.labelsById.get(normalizeId(leaf.leafId))?.shortLabel ?? "Question",
      marksHundredths,
      formattedMarks: formatMarkUnits(marksHundredths),
    };
  });

  const printedText = formatMarkUnits(printedTotalHundredths);
  const assignedText =
    stats.assignedHundredths > 0 ? formatMarkUnits(stats.assignedHundredths) : "0";
  const remainingText = formatMarkUnits(remainingHundredths);

  const explanation =
    kind === "calculated"
      ? stats.assignedHundredths > 0
        ? `Calculated: ${remainingText} marks (printed total ${printedText} − ${assignedText} assigned)`
        : `Calculated: ${remainingText} marks (matches printed total ${printedText})`
      : stats.assignedHundredths > 0
        ? `Suggested split (not printed): ${stats.missing.length} unmarked parts sharing ${remainingText} remaining marks (printed total ${printedText} − ${assignedText} assigned)`
        : `Suggested split (not printed): ${stats.missing.length} unmarked parts sharing ${printedText} marks (printed total ${printedText})`;

  return {
    ownerId,
    ownerKind,
    ownerLabel,
    kind,
    printedTotalHundredths,
    assignedHundredths: stats.assignedHundredths,
    remainingHundredths,
    explanation,
    allocations,
  };
}

function buildChooseSectionFillPlan(params: {
  readonly section: DraftSection;
  readonly sectionLabel: string;
  readonly requiredCount: number;
  readonly totals: readonly StatedMarkTotal[] | undefined;
  readonly evaluation: WorkingDraftEvaluation;
  readonly coveredLeafIds: ReadonlySet<string>;
}): MarkFillPlan | undefined {
  const { section, sectionLabel, requiredCount, totals, evaluation, coveredLeafIds } = params;
  const target = readChooseSectionTarget(totals, requiredCount, section.items.length);
  if (!target) return undefined;

  const sectionLeaves = collectSectionLeaves(section);
  const sectionStats = inspectLeaves(sectionLeaves, evaluation);
  if (sectionStats.invalidCount > 0 || sectionStats.missing.length === 0) return undefined;
  if (sectionStats.missing.every((leaf) => coveredLeafIds.has(normalizeId(leaf.leafId)))) {
    return undefined;
  }

  const allocations: MarkFillAllocation[] = [];
  for (const item of section.items) {
    const itemLeaves = collectNodeLeaves(item, section.id);
    const itemStats = inspectLeaves(itemLeaves, evaluation);
    if (itemStats.invalidCount > 0) return undefined;

    if (itemStats.missing.length === 0) {
      // Do not propose marks if an already-complete item disagrees with the equal per-question mark.
      if (itemStats.assignedHundredths !== target.perItemHundredths) return undefined;
      continue;
    }

    const itemRemaining = target.perItemHundredths - itemStats.assignedHundredths;
    if (itemRemaining <= 0) return undefined;
    const split = splitMarkUnits(itemRemaining, itemStats.missing.length);
    if (!split) return undefined;

    for (let i = 0; i < itemStats.missing.length; i += 1) {
      const leaf = itemStats.missing[i]!;
      const marksHundredths = split[i]!;
      allocations.push({
        leafId: leaf.leafId,
        sectionId: leaf.sectionId,
        label: evaluation.labelsById.get(normalizeId(leaf.leafId))?.shortLabel ?? "Question",
        marksHundredths,
        formattedMarks: formatMarkUnits(marksHundredths),
      });
    }
  }

  if (allocations.length === 0) return undefined;

  const kind: MarkFillKind =
    allocations.length === 1 && target.basis !== "unknown" ? "calculated" : "suggested";
  const printedText = formatMarkUnits(target.printedTotalHundredths);
  const perItemText = formatMarkUnits(target.perItemHundredths);
  const basisQualifier =
    target.basis === "offered"
      ? `${target.divisor} offered questions`
      : `${target.divisor} required questions`;

  const remainingHundredths = allocations.reduce((sum, item) => sum + item.marksHundredths, 0);
  const explanation =
    kind === "calculated"
      ? `Calculated: ${allocations[0]!.formattedMarks} marks (printed section total ${printedText} ÷ ${basisQualifier})`
      : `Suggested split (not printed): ${perItemText} marks per question (printed section total ${printedText} ÷ ${basisQualifier})`;

  return {
    ownerId: section.id,
    ownerKind: "section",
    ownerLabel: sectionLabel,
    kind,
    printedTotalHundredths: target.printedTotalHundredths,
    assignedHundredths: sectionStats.assignedHundredths,
    remainingHundredths,
    explanation,
    allocations,
  };
}

/**
 * Computes transparent calculated marks (exact single missing mark under a printed total)
 * and suggested splits (multiple unmarked parts under a printed total) across the working draft.
 * Never invents marks without an unambiguous printed total, never uses conflicting totals,
 * and never mutates the draft.
 */
export function computeMarkFillPlans(
  draft: BlueprintWorkingDraft,
  originalCandidate: ExamBlueprintCandidate,
  evaluation: WorkingDraftEvaluation,
): MarkFillSummary {
  const totalsByOwner = collectOriginalStatedTotals(originalCandidate);
  const plansByOwnerId = new Map<string, MarkFillPlan>();
  const calculatedByLeafId = new Map<
    string,
    { readonly plan: MarkFillPlan; readonly allocation: MarkFillAllocation }
  >();
  const coveredLeafIds = new Set<string>();

  const registerPlan = (plan: MarkFillPlan | undefined): void => {
    if (!plan) return;
    plansByOwnerId.set(normalizeId(plan.ownerId), plan);
    for (const allocation of plan.allocations) {
      coveredLeafIds.add(normalizeId(allocation.leafId));
    }
    if (plan.kind === "calculated" && plan.allocations.length === 1) {
      const allocation = plan.allocations[0]!;
      const leafKey = normalizeId(allocation.leafId);
      if (!calculatedByLeafId.has(leafKey)) {
        calculatedByLeafId.set(leafKey, { plan, allocation });
      }
    }
  };

  const labelFor = (id: string, fallback: string): string =>
    evaluation.labelsById.get(normalizeId(id))?.shortLabel ?? fallback;

  // Walk bottom-up: subgroups -> top-level groups -> sections -> paper root.
  for (const section of draft.sections) {
    for (const item of section.items) {
      if (item.kind !== "group") continue;

      for (const child of item.children) {
        if (child.kind !== "group") continue;
        const subTotal = readUniqueStatedTotal(totalsByOwner.get(normalizeId(child.id)));
        if (subTotal !== undefined) {
          registerPlan(
            buildLinearFillPlan({
              ownerId: child.id,
              ownerKind: "subgroup",
              ownerLabel: labelFor(child.id, "Subgroup"),
              printedTotalHundredths: subTotal,
              leaves: collectNodeLeaves(child, section.id),
              evaluation,
              coveredLeafIds,
            }),
          );
        }
      }

      const groupTotal = readUniqueStatedTotal(totalsByOwner.get(normalizeId(item.id)));
      if (groupTotal !== undefined) {
        registerPlan(
          buildLinearFillPlan({
            ownerId: item.id,
            ownerKind: "group",
            ownerLabel: labelFor(item.id, "Question"),
            printedTotalHundredths: groupTotal,
            leaves: collectNodeLeaves(item, section.id),
            evaluation,
            coveredLeafIds,
          }),
        );
      }
    }

    const secKey = normalizeId(section.id);
    const secTotals = totalsByOwner.get(secKey);
    const secPolicy = evaluation.sectionPoliciesById.get(secKey);
    if (secTotals && secPolicy?.status === "valid") {
      if (secPolicy.mode === "all") {
        const secTotal = readUniqueStatedTotal(secTotals);
        if (secTotal !== undefined) {
          registerPlan(
            buildLinearFillPlan({
              ownerId: section.id,
              ownerKind: "section",
              ownerLabel: labelFor(section.id, "Section"),
              printedTotalHundredths: secTotal,
              leaves: collectSectionLeaves(section),
              evaluation,
              coveredLeafIds,
            }),
          );
        }
      } else {
        registerPlan(
          buildChooseSectionFillPlan({
            section,
            sectionLabel: labelFor(section.id, "Section"),
            requiredCount: secPolicy.requiredCount,
            totals: secTotals,
            evaluation,
            coveredLeafIds,
          }),
        );
      }
    }
  }

  // Paper-level printed total applies when every section is compulsory ("all").
  const paperTotals = totalsByOwner.get(normalizeId(draft.id));
  const paperTotal = readUniqueStatedTotal(paperTotals);
  const allSectionsCompulsory =
    draft.sections.length > 0 &&
    draft.sections.every((section) => {
      const policy = evaluation.sectionPoliciesById.get(normalizeId(section.id));
      return policy?.status === "valid" && policy.mode === "all";
    });
  if (paperTotal !== undefined && allSectionsCompulsory) {
    const allLeaves = draft.sections.flatMap(collectSectionLeaves);
    registerPlan(
      buildLinearFillPlan({
        ownerId: draft.id,
        ownerKind: "paper",
        ownerLabel: labelFor(draft.id, "Paper"),
        printedTotalHundredths: paperTotal,
        leaves: allLeaves,
        evaluation,
        coveredLeafIds,
      }),
    );
  }

  return { plansByOwnerId, calculatedByLeafId };
}

/**
 * Applies a batch of raw mark values keyed by normalized (or raw) leaf UUID in a single
 * immutable pass over the working draft.
 */
export function applyDraftLeafMarks(
  draft: BlueprintWorkingDraft,
  updates: ReadonlyMap<string, string>,
): BlueprintWorkingDraft {
  if (updates.size === 0) return draft;
  const normalized = new Map<string, string>();
  for (const [id, rawMarks] of updates) {
    normalized.set(normalizeId(id), rawMarks);
  }

  const updateLeaf = (leaf: DraftLeafSlot): DraftLeafSlot => {
    const next = normalized.get(normalizeId(leaf.id));
    return next !== undefined ? { ...leaf, rawMarks: next } : leaf;
  };
  const updateSubItem = (item: DraftSubItem): DraftSubItem =>
    item.kind === "question"
      ? updateLeaf(item)
      : ({
          ...item,
          children: item.children.map(updateLeaf),
        } satisfies DraftSubGroupSlot);
  const updateItem = (item: DraftItem): DraftItem =>
    item.kind === "question"
      ? updateLeaf(item)
      : ({
          ...item,
          children: item.children.map(updateSubItem),
        } satisfies DraftGroupSlot);

  return {
    ...draft,
    sections: draft.sections.map((section) => ({
      ...section,
      items: section.items.map(updateItem),
    })),
  };
}
