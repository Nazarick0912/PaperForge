import {
  formatMarkUnits,
  parseMarkUnits,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { countMarks, marksNoun } from "../../lib/workspace";
import {
  mapSectionLeaves,
  normalizeId,
  type BlueprintWorkingDraft,
  type DraftLeafSlot,
  type DraftSection,
  type WorkingDraftEvaluation,
} from "./blueprint-draft";

const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export type MarkFillKind = "calculated" | "suggested";

export interface ChooseQuestionConstraint {
  readonly itemId: string;
  readonly label: string;
  readonly existingAssignedHundredths: number;
  readonly leafIds: readonly string[];
}

export interface ChooseSectionConstraint {
  readonly perQuestionHundredths: number;
  readonly questions: readonly ChooseQuestionConstraint[];
}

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
  readonly chooseConstraint?: ChooseSectionConstraint;
}

export interface SuggestedSplitEntryState {
  readonly alloc: MarkFillAllocation;
  readonly key: string;
  readonly rawMarks: string;
  readonly parsedUnits: number | null;
}

export interface SuggestedSplitEvaluation {
  readonly entries: readonly SuggestedSplitEntryState[];
  readonly allValid: boolean;
  readonly overflowsSafeInteger: boolean;
  readonly currentSumHundredths: number | null;
  readonly targetSumHundredths: number;
  readonly matchesTarget: boolean;
  readonly chooseRuleError: string | null;
  readonly canApply: boolean;
  readonly summaryPreview: string;
  readonly statusMessage: string;
  readonly statusTone: "normal" | "warn";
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

/** A question, or anything a total can be printed for: a subgroup, a group or a whole section. */
type MarkScope =
  | DraftLeafSlot
  | { readonly id: string; readonly kind: "group"; readonly children: readonly MarkScope[] };

type LeafEntry = Pick<MarkFillAllocation, "leafId" | "sectionId">;

function collectLeaves(scopes: readonly MarkScope[], sectionId: string): LeafEntry[] {
  return scopes.flatMap((scope) =>
    scope.kind === "question"
      ? [{ leafId: scope.id, sectionId }]
      : collectLeaves(scope.children, sectionId),
  );
}

function readUniqueStatedTotal(totals: readonly StatedMarkTotal[] | undefined): number | undefined {
  if (!totals || totals.length === 0) return undefined;
  const distinct = new Set(totals.map((t) => t.marksHundredths));
  if (distinct.size !== 1) return undefined;
  const [value] = distinct;
  return value !== undefined && value > 0 ? value : undefined;
}

function hasConflictingStatedTotals(totals: readonly StatedMarkTotal[] | undefined): boolean {
  return new Set(totals?.map((t) => t.marksHundredths)).size > 1;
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
  const totalByBasis = new Map<StatedMarkTotal["basis"], number>();
  for (const { basis, marksHundredths } of totals ?? []) {
    if ((totalByBasis.get(basis) ?? marksHundredths) !== marksHundredths) return undefined;
    totalByBasis.set(basis, marksHundredths);
  }

  const basis = (["required", "offered", "unknown"] as const).find((x) => totalByBasis.has(x));
  if (!basis) return undefined;
  const printedTotalHundredths = totalByBasis.get(basis)!;
  const divisor = basis === "offered" ? itemCount : requiredCount;
  const perItemHundredths = printedTotalHundredths / divisor;
  if (printedTotalHundredths % divisor !== 0 || perItemHundredths < 1) return undefined;

  const offeredTotal = totalByBasis.get("offered");
  if (offeredTotal !== undefined && offeredTotal !== perItemHundredths * itemCount) {
    return undefined;
  }
  return { printedTotalHundredths, perItemHundredths, basis, divisor };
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
  readonly overflow: boolean;
}

interface ScopedGroupStats extends LeafGroupStats {
  readonly conflict: boolean;
}

function inspectLeaves(
  scopes: readonly MarkScope[],
  sectionId: string,
  evaluation: WorkingDraftEvaluation,
): LeafGroupStats {
  const missing: LeafEntry[] = [];
  let assignedTotal = 0n;
  let invalidCount = 0;
  for (const leaf of collectLeaves(scopes, sectionId)) {
    const state = evaluation.leafMarkStates.get(normalizeId(leaf.leafId));
    if (!state || state.kind === "missing") {
      missing.push(leaf);
    } else if (state.kind === "invalid") {
      invalidCount += 1;
    } else {
      assignedTotal += BigInt(state.units);
    }
  }
  const overflow = assignedTotal > MAX_SAFE_INTEGER_BIGINT;
  return {
    missing,
    assignedHundredths: overflow ? 0 : Number(assignedTotal),
    invalidCount,
    overflow,
  };
}

/** The paper has no `ownerSectionId`, because each of its scopes is itself a section. */
function inspectScopes(
  scopes: readonly MarkScope[],
  ownerSectionId: string | undefined,
  totalsByOwner: ReadonlyMap<string, readonly StatedMarkTotal[]>,
  evaluation: WorkingDraftEvaluation,
): ScopedGroupStats {
  const missing: LeafEntry[] = [];
  let assignedTotal = 0n;
  let invalidCount = 0;
  let conflict = false;
  let overflow = false;

  for (const scope of scopes) {
    const sectionId = ownerSectionId ?? scope.id;
    if (scope.kind === "question") {
      const state = evaluation.leafMarkStates.get(normalizeId(scope.id));
      if (!state || state.kind === "missing") {
        missing.push({ leafId: scope.id, sectionId });
      } else if (state.kind === "invalid") {
        invalidCount += 1;
      } else {
        assignedTotal += BigInt(state.units);
      }
      continue;
    }

    const ownTotals = totalsByOwner.get(normalizeId(scope.id));
    const ownTotal = readUniqueStatedTotal(ownTotals);
    const rawStats = inspectLeaves(scope.children, sectionId, evaluation);
    if (rawStats.invalidCount > 0) {
      invalidCount += rawStats.invalidCount;
      continue;
    }
    if (rawStats.overflow) {
      overflow = true;
      continue;
    }
    // No split of a wider total can satisfy a group that prints two different totals.
    if (rawStats.missing.length > 0 && hasConflictingStatedTotals(ownTotals)) {
      conflict = true;
      continue;
    }

    if (ownTotal !== undefined) {
      if (rawStats.missing.length === 0) {
        assignedTotal += BigInt(rawStats.assignedHundredths);
      } else if (rawStats.assignedHundredths >= ownTotal) {
        conflict = true;
      } else {
        assignedTotal += BigInt(ownTotal);
      }
      continue;
    }

    const childStats = inspectScopes(scope.children, sectionId, totalsByOwner, evaluation);
    missing.push(...childStats.missing);
    invalidCount += childStats.invalidCount;
    conflict ||= childStats.conflict;
    overflow ||= childStats.overflow;
    if (!childStats.overflow) {
      assignedTotal += BigInt(childStats.assignedHundredths);
    }
  }

  if (assignedTotal > MAX_SAFE_INTEGER_BIGINT) {
    overflow = true;
  }

  return {
    missing,
    assignedHundredths: overflow ? 0 : Number(assignedTotal),
    invalidCount,
    conflict,
    overflow,
  };
}

function buildAllocation(
  { leafId, sectionId }: LeafEntry,
  marksHundredths: number,
  evaluation: WorkingDraftEvaluation,
): MarkFillAllocation {
  return {
    leafId,
    sectionId,
    label: evaluation.labelsById.get(normalizeId(leafId))?.shortLabel ?? "Question",
    marksHundredths,
    formattedMarks: formatMarkUnits(marksHundredths),
  };
}

function buildLinearFillPlan(params: {
  readonly ownerId: string;
  readonly ownerKind: MarkFillPlan["ownerKind"];
  readonly ownerLabel: string;
  readonly printedTotalHundredths: number;
  readonly stats: ScopedGroupStats;
  readonly evaluation: WorkingDraftEvaluation;
  readonly coveredLeafIds: ReadonlySet<string>;
}): MarkFillPlan | undefined {
  const {
    ownerId,
    ownerKind,
    ownerLabel,
    printedTotalHundredths,
    stats,
    evaluation,
    coveredLeafIds,
  } = params;
  if (stats.invalidCount > 0 || stats.conflict || stats.overflow || stats.missing.length === 0) {
    return undefined;
  }

  // Avoid duplicating a wider suggestion when tighter printed totals already cover every missing leaf.
  if (stats.missing.every(({ leafId }) => coveredLeafIds.has(normalizeId(leafId)))) {
    return undefined;
  }

  const remainingHundredths = printedTotalHundredths - stats.assignedHundredths;
  if (remainingHundredths <= 0) return undefined;

  const split = splitMarkUnits(remainingHundredths, stats.missing.length);
  if (!split) return undefined;

  const kind: MarkFillKind = stats.missing.length === 1 ? "calculated" : "suggested";
  const allocations = stats.missing.map((leaf, idx) =>
    buildAllocation(leaf, split[idx]!, evaluation),
  );

  const printedText = formatMarkUnits(printedTotalHundredths);
  const assignedText =
    stats.assignedHundredths > 0 ? formatMarkUnits(stats.assignedHundredths) : "0";
  const remainingText = formatMarkUnits(remainingHundredths);
  const remainingMarks = countMarks(remainingHundredths);

  const explanation =
    kind === "calculated"
      ? stats.assignedHundredths > 0
        ? `Calculated: ${remainingMarks} (printed total ${printedText} − ${assignedText} assigned)`
        : `Calculated: ${remainingMarks} (matches printed total ${printedText})`
      : stats.assignedHundredths > 0
        ? `Suggested split (not printed): ${stats.missing.length} unmarked parts sharing ${remainingText} remaining ${marksNoun(remainingHundredths)} (printed total ${printedText} − ${assignedText} assigned)`
        : `Suggested split (not printed): ${stats.missing.length} unmarked parts sharing ${remainingMarks} (printed total ${printedText})`;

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
  readonly totalsByOwner: ReadonlyMap<string, readonly StatedMarkTotal[]>;
  readonly evaluation: WorkingDraftEvaluation;
  readonly coveredLeafIds: ReadonlySet<string>;
}): MarkFillPlan | undefined {
  const {
    section,
    sectionLabel,
    requiredCount,
    totals,
    totalsByOwner,
    evaluation,
    coveredLeafIds,
  } = params;
  const target = readChooseSectionTarget(totals, requiredCount, section.items.length);
  if (!target) return undefined;

  const sectionStats = inspectLeaves(section.items, section.id, evaluation);
  if (sectionStats.invalidCount > 0 || sectionStats.overflow || sectionStats.missing.length === 0) {
    return undefined;
  }
  if (sectionStats.missing.every(({ leafId }) => coveredLeafIds.has(normalizeId(leafId)))) {
    return undefined;
  }

  const allocations: MarkFillAllocation[] = [];
  const chooseQuestions: ChooseQuestionConstraint[] = [];
  let singleAllocationItemAssignedHundredths = 0;

  for (const item of section.items) {
    const rawStats = inspectLeaves([item], section.id, evaluation);
    if (rawStats.invalidCount > 0 || rawStats.overflow) return undefined;

    if (rawStats.missing.length === 0) {
      // Do not propose marks if an already-complete item disagrees with the equal per-question mark.
      if (rawStats.assignedHundredths !== target.perItemHundredths) return undefined;
      continue;
    }

    const ownTotals = totalsByOwner.get(normalizeId(item.id));
    if (hasConflictingStatedTotals(ownTotals)) return undefined;
    const ownTotal = readUniqueStatedTotal(ownTotals);
    if (ownTotal !== undefined && ownTotal !== target.perItemHundredths) return undefined;

    const itemStats: ScopedGroupStats =
      item.kind === "group"
        ? inspectScopes(item.children, section.id, totalsByOwner, evaluation)
        : { ...rawStats, conflict: false };
    if (itemStats.invalidCount > 0 || itemStats.conflict || itemStats.overflow) return undefined;
    if (itemStats.missing.length === 0) {
      // Subgroup totals reserve every missing part, so they already fix this question's total.
      if (itemStats.assignedHundredths !== target.perItemHundredths) return undefined;
      continue;
    }
    // The question's own printed total already produced a plan for these parts.
    if (
      ownTotal !== undefined &&
      rawStats.missing.every(({ leafId }) => coveredLeafIds.has(normalizeId(leafId)))
    ) {
      continue;
    }

    const itemRemaining = target.perItemHundredths - itemStats.assignedHundredths;
    if (itemRemaining <= 0) return undefined;
    const split = splitMarkUnits(itemRemaining, itemStats.missing.length);
    if (!split) return undefined;

    if (itemStats.missing.length === 1) {
      singleAllocationItemAssignedHundredths = itemStats.assignedHundredths;
    }

    chooseQuestions.push({
      itemId: item.id,
      label: evaluation.labelsById.get(normalizeId(item.id))?.shortLabel ?? "Question",
      existingAssignedHundredths: itemStats.assignedHundredths,
      leafIds: itemStats.missing.map(({ leafId }) => normalizeId(leafId)),
    });
    itemStats.missing.forEach((leaf, idx) =>
      allocations.push(buildAllocation(leaf, split[idx]!, evaluation)),
    );
  }

  if (allocations.length === 0) return undefined;

  let remainingBigInt = 0n;
  for (const alloc of allocations) {
    remainingBigInt += BigInt(alloc.marksHundredths);
  }
  if (remainingBigInt > MAX_SAFE_INTEGER_BIGINT) return undefined;
  const remainingHundredths = Number(remainingBigInt);

  const kind: MarkFillKind =
    allocations.length === 1 && target.basis !== "unknown" ? "calculated" : "suggested";
  const printedText = formatMarkUnits(target.printedTotalHundredths);
  const perItemText = formatMarkUnits(target.perItemHundredths);
  const basisShort = `${target.divisor} ${target.basis === "offered" ? "offered" : "required"}`;
  const basisQualifier = `${basisShort} questions`;

  const explanation =
    kind === "calculated"
      ? singleAllocationItemAssignedHundredths > 0
        ? `Calculated: ${countMarks(allocations[0]!.marksHundredths)} (${perItemText} per question from printed section total ${printedText} ÷ ${basisShort} − ${formatMarkUnits(singleAllocationItemAssignedHundredths)} assigned)`
        : `Calculated: ${countMarks(allocations[0]!.marksHundredths)} (printed section total ${printedText} ÷ ${basisQualifier})`
      : `Suggested split (not printed): ${countMarks(target.perItemHundredths)} per question (printed section total ${printedText} ÷ ${basisQualifier})`;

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
    chooseConstraint: {
      perQuestionHundredths: target.perItemHundredths,
      questions: chooseQuestions,
    },
  };
}

/**
 * Evaluates current inline edits inside a suggested mark-split panel without throwing on
 * aggregate safe-integer overflow, enforcing equal per-question marks on choose-N sections,
 * and computing the collapsed preview from the current edited values.
 */
export function evaluateSuggestedSplitEdits(
  plan: MarkFillPlan,
  overrides: Readonly<Record<string, string>>,
): SuggestedSplitEvaluation {
  const entries: SuggestedSplitEntryState[] = plan.allocations.map((alloc) => {
    const key = normalizeId(alloc.leafId);
    const rawMarks = overrides[key] ?? alloc.formattedMarks;
    const parsedUnits = parseMarkUnits(rawMarks.trim());
    return { alloc, key, rawMarks, parsedUnits };
  });

  const allValid = entries.every((entry) => entry.parsedUnits !== null);
  let sumBigInt = 0n;
  let overflowsSafeInteger = false;
  if (allValid) {
    for (const entry of entries) {
      sumBigInt += BigInt(entry.parsedUnits!);
    }
    if (sumBigInt > MAX_SAFE_INTEGER_BIGINT) {
      overflowsSafeInteger = true;
    }
  }

  const currentSumHundredths = allValid && !overflowsSafeInteger ? Number(sumBigInt) : null;
  const targetSumHundredths = plan.remainingHundredths;
  const matchesTarget = currentSumHundredths === targetSumHundredths;

  let chooseRuleError: string | null = null;
  if (allValid && !overflowsSafeInteger && plan.chooseConstraint) {
    const parsedByKey = new Map(entries.map((entry) => [entry.key, entry.parsedUnits!]));
    const perQuestionBigInt = BigInt(plan.chooseConstraint.perQuestionHundredths);
    const mismatched: string[] = [];

    for (const question of plan.chooseConstraint.questions) {
      let questionTotal = BigInt(question.existingAssignedHundredths);
      for (const leafKey of question.leafIds) {
        questionTotal += BigInt(parsedByKey.get(leafKey) ?? 0);
      }
      if (questionTotal > MAX_SAFE_INTEGER_BIGINT) {
        overflowsSafeInteger = true;
        break;
      }
      if (questionTotal !== perQuestionBigInt) {
        mismatched.push(`${question.label}: ${formatMarkUnits(Number(questionTotal))}`);
      }
    }

    if (!overflowsSafeInteger && mismatched.length > 0) {
      const perQuestionMarks = countMarks(plan.chooseConstraint.perQuestionHundredths);
      chooseRuleError = `Each optional question must total ${perQuestionMarks} (${mismatched.join(", ")}).`;
    }
  }

  const displayValues = entries.map((entry) =>
    entry.parsedUnits !== null ? formatMarkUnits(entry.parsedUnits) : entry.rawMarks.trim() || "—",
  );
  const uniqueDisplayValues = new Set(displayValues);
  const summaryPreview =
    allValid && uniqueDisplayValues.size === 1
      ? `${displayValues[0]!} ${marksNoun(entries[0]!.parsedUnits)} each across ${entries.length} parts`
      : entries
          .slice(0, 6)
          .map((entry, idx) => `${entry.alloc.label}: ${displayValues[idx]!}`)
          .join(" · ") + (entries.length > 6 ? ` · +${entries.length - 6} more` : "");

  const canApply = allValid && !overflowsSafeInteger && chooseRuleError === null && matchesTarget;

  let statusMessage: string;
  if (!allValid) {
    statusMessage = "Enter a positive mark for every part before applying.";
  } else if (overflowsSafeInteger) {
    statusMessage = `Split total exceeds the maximum supported value (${formatMarkUnits(Number(MAX_SAFE_INTEGER_BIGINT))} marks).`;
  } else if (chooseRuleError !== null) {
    statusMessage = chooseRuleError;
  } else if (!matchesTarget) {
    statusMessage = `Split total: ${countMarks(currentSumHundredths!)} (target ${countMarks(targetSumHundredths)})`;
  } else {
    statusMessage = `Split total: ${formatMarkUnits(currentSumHundredths!)} of ${countMarks(targetSumHundredths)}`;
  }

  return {
    entries,
    allValid,
    overflowsSafeInteger,
    currentSumHundredths: overflowsSafeInteger ? null : currentSumHundredths,
    targetSumHundredths,
    matchesTarget: !overflowsSafeInteger && matchesTarget,
    chooseRuleError: overflowsSafeInteger ? null : chooseRuleError,
    canApply,
    summaryPreview,
    statusMessage,
    statusTone: canApply ? "normal" : "warn",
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

  const registerLinearPlan = (
    ownerId: string,
    ownerKind: MarkFillPlan["ownerKind"],
    fallbackLabel: string,
    scopes: readonly MarkScope[],
    sectionId?: string,
  ): void => {
    const printedTotalHundredths = readUniqueStatedTotal(totalsByOwner.get(normalizeId(ownerId)));
    if (printedTotalHundredths === undefined) return;
    registerPlan(
      buildLinearFillPlan({
        ownerId,
        ownerKind,
        ownerLabel: labelFor(ownerId, fallbackLabel),
        printedTotalHundredths,
        stats: inspectScopes(scopes, sectionId, totalsByOwner, evaluation),
        evaluation,
        coveredLeafIds,
      }),
    );
  };

  // Walk bottom-up: subgroups -> top-level groups -> sections -> paper root.
  for (const section of draft.sections) {
    for (const item of section.items) {
      if (item.kind !== "group") continue;
      for (const child of item.children) {
        if (child.kind === "group") {
          registerLinearPlan(child.id, "subgroup", "Subgroup", child.children, section.id);
        }
      }
      registerLinearPlan(item.id, "group", "Question", item.children, section.id);
    }

    const secKey = normalizeId(section.id);
    const secPolicy = evaluation.sectionPoliciesById.get(secKey);
    if (secPolicy?.status !== "valid") continue;
    if (secPolicy.mode === "all") {
      registerLinearPlan(section.id, "section", "Section", section.items, section.id);
    } else {
      registerPlan(
        buildChooseSectionFillPlan({
          section,
          sectionLabel: labelFor(section.id, "Section"),
          requiredCount: secPolicy.requiredCount,
          totals: totalsByOwner.get(secKey),
          totalsByOwner,
          evaluation,
          coveredLeafIds,
        }),
      );
    }
  }

  // Paper-level printed total applies when every section is compulsory ("all").
  const allSectionsCompulsory =
    draft.sections.length > 0 &&
    draft.sections.every((section) => {
      const policy = evaluation.sectionPoliciesById.get(normalizeId(section.id));
      return policy?.status === "valid" && policy.mode === "all";
    });
  if (allSectionsCompulsory) {
    const sections = draft.sections.map(({ id, items }) => ({
      id,
      kind: "group" as const,
      children: items,
    }));
    registerLinearPlan(draft.id, "paper", "Paper", sections);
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

  return {
    ...draft,
    sections: draft.sections.map((section) =>
      mapSectionLeaves(section, (leaf) => {
        const rawMarks = normalized.get(normalizeId(leaf.id));
        return rawMarks !== undefined ? { ...leaf, rawMarks } : leaf;
      }),
    ),
  };
}
