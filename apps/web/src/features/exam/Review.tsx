import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  EXAM_BLUEPRINT_DRAFT_LIMITS as limits,
  SaveExamBlueprintDraftRequestSchema,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
  evaluateExamBlueprintFindingReview,
  examBlueprintFindingRequiresExplanation,
  type ExamBlueprintCandidateNodeMarksSummary,
  type ExamBlueprintCandidateSectionMarksSummary,
  type ExamBlueprintDraftDetailResponse as Detail,
} from "@paperforge/shared";
import {
  Button,
  Select,
  TextField,
  TextArea,
  IconButton,
  Menu,
  useEntryState,
} from "../../components/studio";
import { count as describeCount } from "../../components/studio/documents";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Plus,
  Trash2,
} from "lucide-react";
import { countMarks, formatMarks } from "../../lib/workspace";
import {
  applyDraftLeafMarks,
  computeMarkFillPlans,
  evaluateSuggestedSplitEdits,
  type MarkFillKind,
  type MarkFillPlan,
} from "./mark-suggestions";
import {
  addChildToDraftGroup,
  addDraftSection,
  createEmptyLeaf,
  evaluateWorkingDraft,
  moveDraftGroupChild,
  moveDraftSection,
  moveDraftSectionItem,
  normalizeId,
  removeDraftNode,
  removeDraftSection,
  serializeReviewDecisionsForSave,
  serializeWorkingDraftForSave,
  splitDraftLeafIntoGroup,
  toLocalReviewDecisionsMap,
  updateDraftGroupGuidance,
  updateDraftLeaf,
  updateDraftSection,
  DIFFICULTY_LEVEL_OPTIONS,
  type BlueprintWorkingDraft,
  type DraftItem,
  type DraftSubItem,
  type LeafMarkParseState,
  type LocalReviewDecision,
  type WorkingDraftEvaluation,
} from "./blueprint-draft";
import { describeBlueprintFinding } from "./finding-descriptions";

type MarkBadgeTone = "normal" | "warn" | "danger";

interface MarkSummaryBadge {
  readonly label: string;
  readonly tone: MarkBadgeTone;
}

interface LeafMarkIssueCounts {
  readonly missingLeafCount: number;
  readonly invalidLeafCount: number;
}

interface JumpTarget {
  readonly key: string;
  readonly kind: "mark" | "finding";
  readonly elementId: string;
  readonly fallbackId?: string;
  readonly ancestorIds: readonly string[];
  readonly label: string;
}

interface JumpCursor {
  readonly key: string;
  readonly followingKeys: readonly string[];
}

function summarizeDraftLeafMarkIssues(
  draft: BlueprintWorkingDraft,
  leafMarkStates: ReadonlyMap<string, LeafMarkParseState>,
): {
  readonly paper: LeafMarkIssueCounts;
  readonly bySectionId: ReadonlyMap<string, LeafMarkIssueCounts>;
  readonly byNodeId: ReadonlyMap<string, LeafMarkIssueCounts>;
} {
  const bySectionId = new Map<string, LeafMarkIssueCounts>();
  const byNodeId = new Map<string, LeafMarkIssueCounts>();
  let paperMissing = 0;
  let paperInvalid = 0;

  function walkNode(node: DraftItem | DraftSubItem): LeafMarkIssueCounts {
    const key = normalizeId(node.id);
    if (node.kind === "question") {
      const state = leafMarkStates.get(key);
      const counts: LeafMarkIssueCounts = {
        missingLeafCount: state?.kind === "missing" ? 1 : 0,
        invalidLeafCount: state?.kind === "invalid" ? 1 : 0,
      };
      byNodeId.set(key, counts);
      return counts;
    }
    let missingLeafCount = 0;
    let invalidLeafCount = 0;
    for (const child of node.children) {
      const childCounts = walkNode(child);
      missingLeafCount += childCounts.missingLeafCount;
      invalidLeafCount += childCounts.invalidLeafCount;
    }
    const counts: LeafMarkIssueCounts = { missingLeafCount, invalidLeafCount };
    byNodeId.set(key, counts);
    return counts;
  }

  for (const section of draft.sections) {
    let secMissing = 0;
    let secInvalid = 0;
    for (const item of section.items) {
      const itemCounts = walkNode(item);
      secMissing += itemCounts.missingLeafCount;
      secInvalid += itemCounts.invalidLeafCount;
    }
    bySectionId.set(normalizeId(section.id), {
      missingLeafCount: secMissing,
      invalidLeafCount: secInvalid,
    });
    paperMissing += secMissing;
    paperInvalid += secInvalid;
  }

  return {
    paper: { missingLeafCount: paperMissing, invalidLeafCount: paperInvalid },
    bySectionId,
    byNodeId,
  };
}

function resolveNextJumpTarget(
  unresolvedTargets: readonly JumpTarget[],
  lastJump: JumpCursor | null,
): JumpTarget | undefined {
  if (unresolvedTargets.length === 0) return undefined;
  if (!lastJump) return unresolvedTargets[0];

  const previousIndex = unresolvedTargets.findIndex((target) => target.key === lastJump.key);
  if (previousIndex >= 0) {
    return unresolvedTargets[(previousIndex + 1) % unresolvedTargets.length];
  }

  const remainingByKey = new Map(unresolvedTargets.map((target) => [target.key, target]));
  for (const key of lastJump.followingKeys) {
    const candidate = remainingByKey.get(key);
    if (candidate) return candidate;
  }

  return unresolvedTargets[0];
}

function savedChanges(raw: string) {
  try {
    return SaveExamBlueprintDraftRequestSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

/**
 * Notes left out of a save because the plan changed after they were written. They reopen with the
 * saved revision, so the lecturer can check them again instead of losing them.
 */
export interface CarriedNotes {
  readonly draftId: string;
  readonly revision: number;
  readonly decisions: readonly LocalReviewDecision[];
}

export function readCarriedNotes(raw: string): CarriedNotes | undefined {
  try {
    const value = raw ? JSON.parse(raw) : undefined;
    const decisions = SaveExamBlueprintDraftRequestSchema.shape.reviewDecisions.safeParse(
      value?.decisions,
    ).data;
    return decisions && { draftId: value.draftId, revision: value.revision, decisions };
  } catch {
    return undefined;
  }
}

function sectionName(title: string, index: number) {
  return title.trim() || `Section ${index + 1}`;
}

function formatSectionMarks(
  summary: ExamBlueprintCandidateSectionMarksSummary | undefined,
  counts?: LeafMarkIssueCounts,
): MarkSummaryBadge {
  if (!summary) return { label: "Marks incomplete", tone: "warn" };
  const invalidCount = counts?.invalidLeafCount ?? summary.invalidLeafCount;
  const missingCount = counts?.missingLeafCount ?? summary.missingLeafCount;
  if (invalidCount === 0 && missingCount === 0 && summary.required.status === "exact") {
    return { label: countMarks(summary.required.marksHundredths), tone: "normal" };
  }
  const assigned = summary.assignedMarksHundredths;
  const assignedText = assigned && assigned > 0 ? countMarks(assigned) : "";
  if (invalidCount > 0 && missingCount > 0) {
    const parts = [
      ...(assignedText ? [assignedText] : []),
      `${invalidCount} invalid`,
      `${missingCount} missing`,
    ];
    return { label: parts.join(" · "), tone: "danger" };
  }
  if (invalidCount > 0) {
    return {
      label: assignedText
        ? `${assignedText} · ${invalidCount} invalid`
        : describeCount(invalidCount, "invalid mark"),
      tone: "danger",
    };
  }
  if (missingCount > 0) {
    return {
      label: assignedText
        ? `${assignedText} · ${missingCount} missing`
        : `Marks incomplete (${missingCount} missing)`,
      tone: "warn",
    };
  }
  if (summary.offered.status === "exact") {
    return {
      label: `${formatMarks(summary.offered.marksHundredths)} offered · Check rule`,
      tone: "warn",
    };
  }
  return {
    label: assignedText ? `${assignedText} · Incomplete` : "Marks incomplete",
    tone: "warn",
  };
}

function formatNodeMarks(
  summary: ExamBlueprintCandidateNodeMarksSummary | undefined,
  leafState: LeafMarkParseState | undefined,
  isGroup: boolean,
  counts?: LeafMarkIssueCounts,
): MarkSummaryBadge {
  if (!isGroup) {
    if (leafState?.kind === "valid") {
      return { label: countMarks(leafState.units), tone: "normal" };
    }
    if (leafState?.kind === "invalid") {
      return { label: "Invalid mark", tone: "danger" };
    }
    return { label: "Mark missing", tone: "warn" };
  }
  if (!summary) return { label: "Marks incomplete", tone: "warn" };
  const invalidCount = counts?.invalidLeafCount ?? summary.invalidLeafCount;
  const missingCount = counts?.missingLeafCount ?? summary.missingLeafCount;
  if (invalidCount === 0 && missingCount === 0 && summary.marks.status === "exact") {
    return { label: countMarks(summary.marks.marksHundredths), tone: "normal" };
  }
  const assigned = summary.assignedMarksHundredths;
  const assignedText = assigned && assigned > 0 ? countMarks(assigned) : "";
  if (invalidCount > 0 && missingCount > 0) {
    const parts = [
      ...(assignedText ? [assignedText] : []),
      `${invalidCount} invalid`,
      `${missingCount} missing`,
    ];
    return { label: parts.join(" · "), tone: "danger" };
  }
  if (invalidCount > 0) {
    return {
      label: assignedText
        ? `${assignedText} · ${invalidCount} invalid`
        : describeCount(invalidCount, "invalid mark"),
      tone: "danger",
    };
  }
  if (missingCount > 0) {
    return {
      label: assignedText
        ? `${assignedText} · ${missingCount} missing`
        : `Marks incomplete (${missingCount} missing)`,
      tone: "warn",
    };
  }
  return {
    label: assignedText ? `${assignedText} · Incomplete` : "Marks incomplete",
    tone: "warn",
  };
}

function collectLeafAncestors(draft: BlueprintWorkingDraft) {
  const leafAncestors = new Map<string, readonly string[]>();
  const leafOrder: { id: string; ancestors: readonly string[] }[] = [];

  function walkNode(
    node: DraftItem | DraftSubItem,
    ancestors: readonly string[],
    isTopLevel: boolean,
  ): void {
    const key = normalizeId(node.id);
    if (node.kind === "question") {
      const expandIds = isTopLevel ? [...ancestors, key] : ancestors;
      leafAncestors.set(key, expandIds);
      leafOrder.push({ id: node.id, ancestors: expandIds });
      return;
    }
    const nextAncestors = [...ancestors, key];
    for (const child of node.children) {
      walkNode(child, nextAncestors, false);
    }
  }

  for (const section of draft.sections) {
    const secKey = normalizeId(section.id);
    for (const item of section.items) {
      walkNode(item, [secKey], true);
    }
  }
  return { leafAncestors, leafOrder };
}

export function useReview(detail: Detail, title: string, carriedNotes?: CarriedNotes) {
  const { draft: record } = detail;
  const carried =
    carriedNotes?.draftId === record.id && carriedNotes.revision === record.revision
      ? carriedNotes.decisions
      : [];
  const scopeId = useId();
  const [raw, setRaw] = useEntryState("review-" + record.id + "-" + record.revision, "");
  const edits = raw ? savedChanges(raw) : undefined;
  const draft = {
    ...(edits?.workingDraft ?? record.workingDraft),
    title,
  };
  const evaluation = evaluateWorkingDraft(draft, record.originalCandidate);
  const decisions: Map<string, LocalReviewDecision> = edits
    ? new Map(edits.reviewDecisions.map((d) => [d.findingKey, d]))
    : new Map([
        ...toLocalReviewDecisionsMap(record.reviewDecisions),
        ...carried.map((d) => [d.findingKey, d] as const),
      ]);
  const dirty = !!raw || title !== record.workingDraft.title;
  // Only the first render after a save should move focus to a note that needs another check.
  const recheck = raw ? undefined : carried[0]?.findingKey;
  const [notice, setNotice] = useState(
    recheck
      ? "Your plan is saved. It changed after you wrote some of the review notes, so check those notes again."
      : "",
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [openOptionalFields, setOpenOptionalFields] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pendingFocus, setPendingFocus] = useState<
    { id: string; fallbackId?: string; seq: number } | undefined
  >(
    recheck
      ? {
          id: `${scopeId}-finding-input-${recheck}`,
          fallbackId: `${scopeId}-finding-${recheck}`,
          seq: 1,
        }
      : undefined,
  );
  const [lastJump, setLastJump] = useState<JumpCursor | null>(null);
  const [appliedMarkSources, setAppliedMarkSources] = useState<
    ReadonlyMap<string, { readonly kind: MarkFillKind; readonly value: string }>
  >(() => new Map());
  const [inspectedFingerprints, setInspectedFingerprints] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const handledFocusSeqRef = useRef(0);
  const markFill = computeMarkFillPlans(draft, record.originalCandidate, evaluation);

  function input(next: BlueprintWorkingDraft, values = decisions) {
    return {
      expectedRevision: record.revision,
      workingDraft: serializeWorkingDraftForSave(next),
      reviewDecisions: serializeReviewDecisionsForSave(values),
    };
  }
  function change(next: BlueprintWorkingDraft, values = decisions) {
    const data = input(next, values);
    if (!SaveExamBlueprintDraftRequestSchema.safeParse(data).success) {
      setNotice("This plan is too large. Shorten the text or remove a question.");
      return;
    }
    setNotice("");
    setRaw(
      JSON.stringify({
        ...data,
        reviewDecisions: [...values.values()].map(
          ({ findingKey, status, note, contextFingerprint }) => ({
            findingKey,
            status,
            note,
            contextFingerprint,
          }),
        ),
      }),
    );
  }

  const workingDraft = serializeWorkingDraftForSave(draft);
  const findings = record.originalCandidate.extractionIssues.map((issue, i) => {
    const findingKey = computeExamBlueprintFindingKey(issue, i);
    const currentFingerprint = computeExamBlueprintFindingContextFingerprint(
      workingDraft,
      issue.targetId,
      issue.resolution === "enter-mark" && issue.targetId
        ? evaluation.markReviews.get(normalizeId(issue.targetId))?.totalContext
        : undefined,
    );
    const decision = decisions.get(findingKey);
    const needsExplanation = examBlueprintFindingRequiresExplanation(
      issue,
      evaluation.markReviews,
      evaluation.statedTotalChecksByOwnerId,
    );
    const review = evaluateExamBlueprintFindingReview(
      issue,
      currentFingerprint,
      decision,
      evaluation.markReviews,
      evaluation.statedTotalChecksByOwnerId,
    );
    return { issue, findingKey, currentFingerprint, decision, review, needsExplanation };
  });

  const findingByKey = new Map(findings.map((entry) => [entry.findingKey, entry]));

  function markFindingInspected(findingKey: string, fingerprint: string) {
    setInspectedFingerprints((prev) => {
      if (prev.get(findingKey) === fingerprint) return prev;
      const next = new Map(prev);
      next.set(findingKey, fingerprint);
      return next;
    });
  }

  const hasIncompleteExplanations = findings.some(
    ({ currentFingerprint, decision, needsExplanation }) =>
      Boolean(
        decision &&
        decision.status === "resolved" &&
        decision.contextFingerprint === currentFingerprint &&
        needsExplanation &&
        decision.note.trim().length < limits.minBlockingResolutionNoteLength,
      ),
  );

  // A note describes the plan it was written for. One that no longer matches, and was never saved,
  // must not be sent as a review of the current plan.
  const savedNotes = toLocalReviewDecisionsMap(record.reviewDecisions);
  const staleNotes = findings.flatMap(({ findingKey, currentFingerprint, decision }) =>
    decision &&
    decision.contextFingerprint !== currentFingerprint &&
    decision.contextFingerprint !== savedNotes.get(findingKey)?.contextFingerprint
      ? [decision]
      : [],
  );
  const currentNotes = new Map(decisions);
  for (const { findingKey } of staleNotes) currentNotes.delete(findingKey);

  const markInputId = (nodeId: string) => `${scopeId}-mark-${normalizeId(nodeId)}`;
  const optionalFieldId = (key: string) => `${scopeId}-opt-${key}`;
  const findingCardId = (findingKey: string) => `${scopeId}-finding-${findingKey}`;
  const findingInputId = (findingKey: string) => `${scopeId}-finding-input-${findingKey}`;

  const { leafAncestors, leafOrder } = collectLeafAncestors(draft);
  const leafMarkIssueCounts = summarizeDraftLeafMarkIssues(draft, evaluation.leafMarkStates);

  const unresolvedTargets: JumpTarget[] = [];
  const seenMarkIds = new Set<string>();

  for (const leaf of leafOrder) {
    const leafKey = normalizeId(leaf.id);
    const leafState = evaluation.leafMarkStates.get(leafKey);
    if (leafState?.kind === "missing" || leafState?.kind === "invalid") {
      seenMarkIds.add(leafKey);
      unresolvedTargets.push({
        key: `mark:${leafKey}`,
        kind: "mark",
        elementId: `${scopeId}-mark-${leafKey}`,
        ancestorIds: leaf.ancestors,
        label: evaluation.labelsById.get(leafKey)?.shortLabel ?? "Question",
      });
    }
  }

  for (const entry of findings) {
    const { issue, findingKey, review } = entry;
    if (review === "reviewed" || review === "mark-entered") continue;
    if (review === "mark-needed") {
      const targetKey = issue.targetId ? normalizeId(issue.targetId) : undefined;
      if (targetKey && seenMarkIds.has(targetKey)) continue;
      // Group-level missing-mark findings are already represented by their missing descendant leaves.
      if (
        targetKey &&
        leafOrder.some((leaf) => {
          const k = normalizeId(leaf.id);
          return seenMarkIds.has(k) && leaf.ancestors.includes(targetKey);
        })
      ) {
        continue;
      }
    }
    const targetLabel = issue.targetId
      ? evaluation.labelsById.get(normalizeId(issue.targetId))?.shortLabel
      : undefined;
    unresolvedTargets.push({
      key: `finding:${findingKey}`,
      kind: "finding",
      elementId: `${scopeId}-finding-input-${findingKey}`,
      fallbackId: `${scopeId}-finding-${findingKey}`,
      ancestorIds: [],
      label: targetLabel ?? "Finding",
    });
  }

  useEffect(() => {
    if (!pendingFocus || pendingFocus.seq === handledFocusSeqRef.current) return;
    handledFocusSeqRef.current = pendingFocus.seq;
    const el =
      document.getElementById(pendingFocus.id) ??
      (pendingFocus.fallbackId ? document.getElementById(pendingFocus.fallbackId) : null);
    if (el) {
      el.scrollIntoView?.({ behavior: "smooth", block: "center" });
      el.focus();
    }
  }, [pendingFocus]);

  function scheduleFocus(id: string, fallbackId?: string) {
    setPendingFocus((prev) => ({ id, fallbackId, seq: (prev?.seq ?? 0) + 1 }));
  }

  function expandIds(ids: readonly string[]) {
    if (ids.length === 0) return;
    setCollapsed((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const rawId of ids) {
        const key = normalizeId(rawId);
        if (next.delete(key)) changed = true;
      }
      return changed ? next : prev;
    });
  }

  function toggleCollapsed(id: string) {
    const key = normalizeId(id);
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function collapseAllSections() {
    setCollapsed(new Set(draft.sections.map((section) => normalizeId(section.id))));
  }

  function expandAll() {
    setCollapsed(new Set());
  }

  const nextJumpTarget = resolveNextJumpTarget(unresolvedTargets, lastJump);

  function keepOptionalFieldOpen(fieldKey: string) {
    setOpenOptionalFields((prev) => {
      if (prev.has(fieldKey)) return prev;
      const next = new Set(prev);
      next.add(fieldKey);
      return next;
    });
  }

  function openOptionalField(fieldKey: string) {
    keepOptionalFieldOpen(fieldKey);
    scheduleFocus(optionalFieldId(fieldKey));
  }

  function jumpToTarget(target: JumpTarget) {
    const currentIndex = unresolvedTargets.findIndex((item) => item.key === target.key);
    const followingKeys =
      currentIndex >= 0 ? unresolvedTargets.slice(currentIndex + 1).map((item) => item.key) : [];
    setLastJump({ key: target.key, followingKeys });
    if (target.kind === "finding" && target.key.startsWith("finding:")) {
      const fKey = target.key.slice("finding:".length);
      const entry = findingByKey.get(fKey);
      if (entry) markFindingInspected(fKey, entry.currentFingerprint);
    }
    expandIds(target.ancestorIds);
    scheduleFocus(target.elementId, target.fallbackId);
  }

  function jumpNext() {
    if (!nextJumpTarget) return;
    jumpToTarget(nextJumpTarget);
  }

  function jumpToMark(targetId: string) {
    const targetKey = normalizeId(targetId);
    const directAncestors = leafAncestors.get(targetKey);
    if (directAncestors) {
      jumpToTarget({
        key: `mark:${targetKey}`,
        kind: "mark",
        elementId: markInputId(targetId),
        ancestorIds: directAncestors,
        label: evaluation.labelsById.get(targetKey)?.shortLabel ?? "Question",
      });
      return;
    }
    const descendant = leafOrder.find((leaf) => {
      const leafKey = normalizeId(leaf.id);
      const state = evaluation.leafMarkStates.get(leafKey);
      return (
        leaf.ancestors.includes(targetKey) &&
        (state?.kind === "missing" || state?.kind === "invalid")
      );
    });
    if (descendant) {
      const leafKey = normalizeId(descendant.id);
      jumpToTarget({
        key: `mark:${leafKey}`,
        kind: "mark",
        elementId: markInputId(descendant.id),
        ancestorIds: descendant.ancestors,
        label: evaluation.labelsById.get(leafKey)?.shortLabel ?? "Question",
      });
    }
  }

  function jumpToFinding(findingKey: string) {
    jumpToTarget({
      key: `finding:${findingKey}`,
      kind: "finding",
      elementId: findingInputId(findingKey),
      fallbackId: findingCardId(findingKey),
      ancestorIds: [],
      label: "Finding",
    });
  }

  function applyMarkFill(
    entries: readonly { readonly leafId: string; readonly rawMarks: string }[],
    kind: MarkFillKind,
  ) {
    if (entries.length === 0) return;
    const updates = new Map<string, string>();
    for (const entry of entries) {
      updates.set(entry.leafId, entry.rawMarks);
    }
    change(applyDraftLeafMarks(draft, updates));
    setAppliedMarkSources((prev) => {
      const next = new Map(prev);
      for (const entry of entries) {
        next.set(normalizeId(entry.leafId), { kind, value: entry.rawMarks.trim() });
      }
      return next;
    });
  }

  function clearAppliedMarkSource(leafId: string) {
    const key = normalizeId(leafId);
    setAppliedMarkSources((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }

  function getAppliedMarkSource(leafId: string, rawMarks: string): MarkFillKind | undefined {
    const trimmed = rawMarks.trim();
    if (!trimmed) return undefined;
    const entry = appliedMarkSources.get(normalizeId(leafId));
    return entry && entry.value === trimmed ? entry.kind : undefined;
  }

  return {
    draft,
    evaluation,
    decisions,
    dirty,
    change,
    notice,
    input: input(draft, currentNotes),
    staleNotes,
    detail,
    findings,
    inspectedFingerprints,
    markFindingInspected,
    hasIncompleteExplanations,
    scopeId,
    collapsed,
    toggleCollapsed,
    collapseAllSections,
    expandAll,
    openOptionalFields,
    keepOptionalFieldOpen,
    openOptionalField,
    leafMarkIssueCounts,
    markFill,
    applyMarkFill,
    clearAppliedMarkSource,
    getAppliedMarkSource,
    unresolvedTargets,
    nextJumpTarget,
    jumpNext,
    jumpToMark,
    jumpToFinding,
    markInputId,
    optionalFieldId,
    findingCardId,
    findingInputId,
  };
}

export type ReviewState = ReturnType<typeof useReview>;

function MarkBadge({ summary }: { summary: MarkSummaryBadge }) {
  const toneClass =
    summary.tone === "danger"
      ? "bg-ed-danger-soft text-ed-danger"
      : summary.tone === "warn"
        ? "bg-ed-warn-soft text-ed-warn"
        : "bg-ed-sunken text-ed-ink-2";
  return (
    <span
      className={`inline-flex max-w-full min-w-0 items-center gap-1 rounded-md px-2 py-0.5 text-left text-xs leading-snug font-medium whitespace-normal ${toneClass}`}
    >
      {summary.tone !== "normal" && (
        <AlertTriangle size={12} className="shrink-0" aria-hidden="true" />
      )}
      <span className="min-w-0">{summary.label}</span>
    </span>
  );
}

/** One menu per row keeps nested rows calm. Its label says which row the actions apply to. */
function RowActions({
  name,
  index,
  length,
  move,
  remove,
}: {
  name: string;
  index: number;
  length: number;
  move: (delta: -1 | 1) => void;
  remove: () => void;
}) {
  return (
    <Menu
      label={name + " actions"}
      align="end"
      trigger={
        <IconButton compact className="ml-auto shrink-0" label={name + " actions"}>
          <Ellipsis />
        </IconButton>
      }
      items={[
        { label: "Move up", disabled: index === 0, icon: <ArrowUp />, onSelect: () => move(-1) },
        {
          label: "Move down",
          disabled: index === length - 1,
          icon: <ArrowDown />,
          onSelect: () => move(1),
        },
        { label: "Remove", danger: true, icon: <Trash2 />, onSelect: remove },
      ]}
    />
  );
}

function Difficulty({
  value,
  onChange,
  name,
  label = name + " difficulty",
}: {
  value?: string;
  onChange: (value: BlueprintWorkingDraft["targetDifficulty"]) => void;
  name: string;
  label?: string;
}) {
  return (
    <Select
      label={label}
      aria-label={name + " difficulty"}
      value={value ?? ""}
      onChange={(e) =>
        onChange(DIFFICULTY_LEVEL_OPTIONS.find((x) => x.value === e.target.value)?.value)
      }
    >
      <option value="">Any difficulty</option>
      {DIFFICULTY_LEVEL_OPTIONS.map((x) => (
        <option key={x.value} value={x.value}>
          {x.label}
        </option>
      ))}
    </Select>
  );
}

function Stated({ evaluation, id }: { evaluation: WorkingDraftEvaluation; id: string }) {
  return evaluation.statedTotalChecksByOwnerId
    .get(normalizeId(id))
    ?.map(({ detail, status }, i) => (
      <p
        key={i}
        className={`text-[13px] ${status === "disagrees" ? "text-ed-warn" : "text-ed-ink-2"}`}
      >
        {detail}
      </p>
    ));
}

function AppliedMarkTag({ kind }: { kind: MarkFillKind }) {
  return kind === "calculated" ? (
    <span className="inline-flex items-center rounded-md border border-ed-accent/30 bg-ed-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-ed-accent">
      Calculated
    </span>
  ) : (
    <span className="inline-flex items-center rounded-md border border-dashed border-ed-line-strong bg-ed-sunken px-1.5 py-0.5 text-[11px] font-medium text-ed-ink-2">
      Suggested (not printed)
    </span>
  );
}

function SuggestedSplitPanel({
  plan,
  onApply,
}: {
  plan: MarkFillPlan;
  onApply: (
    entries: readonly { readonly leafId: string; readonly rawMarks: string }[],
    kind: MarkFillKind,
  ) => void;
}) {
  const planSignature = plan.allocations
    .map((a) => `${normalizeId(a.leafId)}=${a.formattedMarks}`)
    .join("|");
  const [editsBySig, setEditsBySig] = useState<{
    readonly sig: string;
    readonly values: Readonly<Record<string, string>>;
  }>({ sig: planSignature, values: {} });
  const [expanded, setExpanded] = useState(plan.allocations.length <= 6);

  const overrides = editsBySig.sig === planSignature ? editsBySig.values : {};
  const splitState = evaluateSuggestedSplitEdits(plan, overrides);
  const { entries, canApply, summaryPreview, statusMessage, statusTone } = splitState;

  return (
    <div
      role="group"
      aria-label={`Suggested mark split for ${plan.ownerLabel}`}
      className="grid min-w-0 gap-2 rounded-ed-control border border-dashed border-ed-line-strong bg-ed-sunken/70 px-3 py-2.5 text-[13px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <AppliedMarkTag kind="suggested" />
          <span className="min-w-0 text-ed-ink">{plan.explanation}</span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {plan.allocations.length > 6 && (
            <Button
              compact
              variant="ghost"
              className="text-ed-ink-2"
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? "Hide parts" : "Adjust parts"}
            </Button>
          )}
          <Button
            compact
            variant="secondary"
            disabled={!canApply}
            onClick={() =>
              onApply(
                entries.map((entry) => ({
                  leafId: entry.alloc.leafId,
                  rawMarks: entry.rawMarks.trim(),
                })),
                "suggested",
              )
            }
          >
            Apply all ({describeCount(plan.allocations.length, "part")})
          </Button>
        </div>
      </div>

      {!expanded && <p className="text-xs text-ed-ink-2">{summaryPreview}</p>}

      {expanded && (
        <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
          {entries.map(({ alloc, key, rawMarks, parsedUnits }) => (
            <TextField
              key={alloc.leafId}
              label={alloc.label}
              aria-label={`Suggested mark for ${alloc.label}`}
              aria-invalid={parsedUnits === null ? true : undefined}
              inputMode="decimal"
              value={rawMarks}
              onChange={(e) => {
                const value = e.target.value;
                setEditsBySig((prev) => ({
                  sig: planSignature,
                  values: {
                    ...(prev.sig === planSignature ? prev.values : {}),
                    [key]: value,
                  },
                }));
              }}
            />
          ))}
        </div>
      )}

      {(expanded || !canApply) && (
        <p className={`text-xs ${statusTone === "warn" ? "text-ed-warn" : "text-ed-ink-2"}`}>
          {statusMessage}
        </p>
      )}
    </div>
  );
}

function FindingsSummary({ state }: { state: ReviewState }) {
  const { findings, leafMarkIssueCounts, unresolvedTargets, nextJumpTarget, jumpNext } = state;
  const required = findings.filter(({ issue }) => issue.severity === "blocking");
  const reviewed = required.filter(
    ({ review }) => review === "reviewed" || review === "mark-entered",
  );
  const missingCount = leafMarkIssueCounts.paper.missingLeafCount;
  const invalidCount = leafMarkIssueCounts.paper.invalidLeafCount;
  const openNonMarkCount = findings.filter(
    ({ review }) => review === "open" || review === "outdated",
  ).length;

  const hasContent =
    required.length > 0 ||
    findings.length > 0 ||
    missingCount > 0 ||
    invalidCount > 0 ||
    unresolvedTargets.length > 0;

  if (!hasContent) return null;

  const hasUnresolved = unresolvedTargets.length > 0;
  const details: string[] = [];
  if (missingCount > 0) details.push(describeCount(missingCount, "missing mark"));
  if (invalidCount > 0) details.push(describeCount(invalidCount, "invalid mark"));
  if (openNonMarkCount > 0) details.push(`${describeCount(openNonMarkCount, "finding")} to review`);

  return (
    <div
      className={
        "flex flex-wrap items-center justify-between gap-2.5 rounded-ed-control border px-3 py-2.5 text-sm " +
        (hasUnresolved ? "border-ed-warn/35 bg-ed-warn-soft" : "border-ed-line bg-ed-ok-soft/60")
      }
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        {hasUnresolved ? (
          <AlertTriangle size={16} className="shrink-0 text-ed-warn" aria-hidden="true" />
        ) : (
          <CheckCircle2 size={16} className="shrink-0 text-ed-ok" aria-hidden="true" />
        )}
        {required.length > 0 && (
          <p role="status" className="font-medium text-ed-ink">
            {reviewed.length} of {describeCount(required.length, "required check")} complete
          </p>
        )}
        {details.length > 0 && (
          <span className="text-[13px] text-ed-ink-2">
            {required.length > 0 ? "· " : ""}
            {details.join(" · ")}
          </span>
        )}
        {required.length === 0 && details.length === 0 && (
          <p role="status" className="font-medium text-ed-ink">
            All checks complete
          </p>
        )}
      </div>
      {nextJumpTarget && (
        <Button
          compact
          variant="secondary"
          className="shrink-0"
          title={`Jump to next unresolved item (${nextJumpTarget.label})`}
          onClick={jumpNext}
        >
          Next
          <ArrowRight aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

export function Structure({ state }: { state: ReviewState }) {
  const {
    draft,
    evaluation,
    change,
    notice,
    findings,
    scopeId,
    collapsed,
    toggleCollapsed,
    collapseAllSections,
    expandAll,
    openOptionalFields,
    keepOptionalFieldOpen,
    openOptionalField,
    leafMarkIssueCounts,
    markFill,
    applyMarkFill,
    clearAppliedMarkSource,
    getAppliedMarkSource,
    markInputId,
    optionalFieldId,
    jumpToFinding,
  } = state;

  const findingsByTargetId = useMemo(() => {
    const map = new Map<string, ReviewState["findings"]>();
    for (const entry of findings) {
      if (!entry.issue.targetId) continue;
      const key = normalizeId(entry.issue.targetId);
      const list = map.get(key);
      if (list) list.push(entry);
      else map.set(key, [entry]);
    }
    return map;
  }, [findings]);

  const allSectionsCollapsed =
    draft.sections.length > 0 &&
    draft.sections.every((section) => collapsed.has(normalizeId(section.id)));

  function renderItems(
    list: readonly (DraftItem | DraftSubItem)[],
    sid: string,
    parent?: string,
    depth = 0,
    ancestorGroupIds: readonly string[] = [],
  ): ReactNode {
    return list.map((item, index) => {
      const id = item.id;
      const key = normalizeId(id);
      const info = evaluation.labelsById.get(key)!;
      const fullName = info.fullLabel;
      const shortName = info.shortLabel;
      const isGroup = item.kind === "group";
      const isCollapsible = depth === 0 || isGroup;
      const isCollapsed = isCollapsible && collapsed.has(key);
      const bodyId = `${scopeId}-node-${key}`;
      const nodeSummary = formatNodeMarks(
        evaluation.marksByNodeId.get(key),
        evaluation.leafMarkStates.get(key),
        isGroup,
        leafMarkIssueCounts.byNodeId.get(key),
      );

      const guidanceKey = `guidance:${key}`;
      const showGuidance = item.guidance.length > 0 || openOptionalFields.has(guidanceKey);

      // Nested rows indent on the left only, so every mark field ends at the same right edge.
      const cardClass =
        depth === 0
          ? "grid min-w-0 gap-2.5 rounded-ed-control border border-ed-line bg-ed-canvas p-2.5 sm:p-3"
          : "grid min-w-0 gap-2 border-t border-ed-line pt-2 first:border-t-0 first:pt-0";

      const directFindings = findingsByTargetId.get(key) ?? [];
      const groupMarkFindings = ancestorGroupIds.flatMap((gid) =>
        (findingsByTargetId.get(gid) ?? []).filter(
          ({ issue }) => issue.resolution === "enter-mark",
        ),
      );
      const relevantMarkFindings = [
        ...directFindings.filter(({ issue }) => issue.resolution === "enter-mark"),
        ...groupMarkFindings,
      ];

      let markPrompt: { text: string; tone: "warn" | "danger" } | undefined;
      if (!isGroup) {
        const leafState = evaluation.leafMarkStates.get(key);
        if (leafState?.kind === "missing") {
          const hasExtractionFinding = relevantMarkFindings.some(
            ({ review }) => review === "mark-needed",
          );
          markPrompt = {
            text: hasExtractionFinding
              ? "Missing mark — enter the printed mark."
              : "Missing mark — enter a positive value.",
            tone: "warn",
          };
        } else if (leafState?.kind === "invalid") {
          markPrompt = {
            text: "Invalid mark — enter a positive number with up to 2 decimal places.",
            tone: "danger",
          };
        } else {
          const conflictingEntry = relevantMarkFindings.find(({ issue, review }) => {
            if (review === "reviewed" || review === "mark-entered" || !issue.targetId) return false;
            const markReview = evaluation.markReviews.get(normalizeId(issue.targetId));
            return !!markReview && markReview.conflicts.length > 0;
          });
          if (conflictingEntry?.issue.targetId) {
            const conflicts =
              evaluation.markReviews.get(normalizeId(conflictingEntry.issue.targetId))?.conflicts ??
              [];
            const ownerNames = conflicts
              .map((ownerId) => evaluation.labelsById.get(ownerId)?.shortLabel)
              .filter((value): value is string => !!value);
            markPrompt = {
              text: ownerNames.length
                ? `Differs from printed total for ${ownerNames.join(", ")}. Adjust marks or add a note in Findings.`
                : "Differs from the original printed total. Adjust marks or add a note in Findings.",
              tone: "warn",
            };
          }
        }
      }

      const openNonMarkFindings = directFindings.filter(
        ({ issue, review }) =>
          issue.resolution !== "enter-mark" && (review === "open" || review === "outdated"),
      );

      const inputId = markInputId(id);
      const markPromptId = `${inputId}-status`;
      const ownerPlan = isGroup ? markFill.plansByOwnerId.get(key) : undefined;
      const calculatedForLeaf = !isGroup ? markFill.calculatedByLeafId.get(key) : undefined;
      const appliedSource = !isGroup ? getAppliedMarkSource(id, item.rawMarks) : undefined;

      return (
        <div key={id} className={cardClass}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {isCollapsible ? (
              <button
                type="button"
                aria-expanded={!isCollapsed}
                aria-controls={isCollapsed ? undefined : bodyId}
                className="flex min-h-11 min-w-0 flex-1 basis-36 flex-wrap items-center gap-x-2 gap-y-1 rounded-ed-control px-1.5 py-1 text-left hover:bg-ed-sunken/80 sm:min-h-8"
                onClick={() => toggleCollapsed(id)}
              >
                {isCollapsed ? (
                  <ChevronRight size={15} className="shrink-0 text-ed-ink-2" aria-hidden="true" />
                ) : (
                  <ChevronDown size={15} className="shrink-0 text-ed-ink-2" aria-hidden="true" />
                )}
                <span
                  className={depth === 0 ? "font-semibold text-ed-ink" : "font-medium text-ed-ink"}
                >
                  {shortName}
                </span>
                {isGroup && (
                  <span className="text-xs text-ed-ink-2">
                    {describeCount(item.children.length, "part")}
                  </span>
                )}
                <MarkBadge summary={nodeSummary} />
                {appliedSource && <AppliedMarkTag kind={appliedSource} />}
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 basis-36 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-ed-ink">{shortName}</span>
                <MarkBadge summary={nodeSummary} />
                {appliedSource && <AppliedMarkTag kind={appliedSource} />}
              </div>
            )}
            <RowActions
              name={fullName}
              index={index}
              length={list.length}
              move={(d) =>
                change(
                  parent
                    ? moveDraftGroupChild(draft, sid, parent, index, d)
                    : moveDraftSectionItem(draft, sid, index, d),
                )
              }
              remove={() => change(removeDraftNode(draft, sid, id))}
            />
          </div>

          {!isCollapsed && (
            <div id={isCollapsible ? bodyId : undefined} className="grid min-w-0 gap-2.5">
              <Stated evaluation={evaluation} id={id} />
              {isGroup ? (
                <>
                  {ownerPlan?.kind === "suggested" && (
                    <SuggestedSplitPanel plan={ownerPlan} onApply={applyMarkFill} />
                  )}
                  {showGuidance ? (
                    <TextField
                      id={optionalFieldId(guidanceKey)}
                      label="Group guidance"
                      aria-label={fullName + " guidance"}
                      value={item.guidance}
                      onFocus={() => keepOptionalFieldOpen(guidanceKey)}
                      onChange={(e) => {
                        keepOptionalFieldOpen(guidanceKey);
                        change(updateDraftGroupGuidance(draft, sid, id, e.target.value));
                      }}
                    />
                  ) : (
                    <Button
                      compact
                      variant="ghost"
                      className="justify-self-start text-ed-ink-2"
                      aria-label={`Add guidance for ${shortName}`}
                      onClick={() => openOptionalField(guidanceKey)}
                    >
                      <Plus aria-hidden="true" />
                      Add guidance
                    </Button>
                  )}
                  <div
                    className={
                      depth === 0
                        ? "ml-1 grid min-w-0 gap-2 border-l-2 border-ed-line-strong/80 pl-2.5 sm:pl-4"
                        : "ml-1 grid min-w-0 gap-2 border-l border-ed-line pl-2 sm:pl-3.5"
                    }
                  >
                    {renderItems(item.children, sid, id, depth + 1, [...ancestorGroupIds, key])}
                    <Button
                      compact
                      variant="ghost"
                      className="justify-self-start text-ed-ink-2"
                      onClick={() => change(addChildToDraftGroup(draft, sid, id))}
                    >
                      <Plus aria-hidden="true" />
                      Add part to {shortName}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div
                    data-mark-row
                    className="grid min-w-0 grid-cols-[minmax(0,1fr)_5.5rem] gap-2 sm:grid-cols-[minmax(0,1fr)_6.5rem]"
                  >
                    <Difficulty
                      name={fullName}
                      label="Difficulty"
                      value={item.difficulty}
                      onChange={(difficulty) =>
                        change(updateDraftLeaf(draft, sid, id, (x) => ({ ...x, difficulty })))
                      }
                    />
                    <TextField
                      id={inputId}
                      label={<span className="block text-right">Marks</span>}
                      className="text-right tabular-nums"
                      aria-label={fullName + " marks"}
                      aria-invalid={markPrompt ? true : undefined}
                      aria-describedby={markPrompt ? markPromptId : undefined}
                      inputMode="decimal"
                      value={item.rawMarks}
                      onChange={(e) => {
                        clearAppliedMarkSource(id);
                        change(
                          updateDraftLeaf(draft, sid, id, (x) => ({
                            ...x,
                            rawMarks: e.target.value,
                          })),
                        );
                      }}
                    />
                  </div>
                  {markPrompt && (
                    <p
                      id={markPromptId}
                      className={`text-[13px] ${markPrompt.tone === "danger" ? "text-ed-danger" : "text-ed-warn"}`}
                    >
                      {markPrompt.text}
                    </p>
                  )}
                  {calculatedForLeaf && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-ed-control border border-ed-accent/30 bg-ed-accent-soft/50 px-2.5 py-2 text-[13px]">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <AppliedMarkTag kind="calculated" />
                        <span className="min-w-0 text-ed-ink">
                          {calculatedForLeaf.plan.explanation}
                        </span>
                      </div>
                      <Button
                        compact
                        variant="secondary"
                        className="shrink-0"
                        onClick={() =>
                          applyMarkFill(
                            [
                              {
                                leafId: id,
                                rawMarks: calculatedForLeaf.allocation.formattedMarks,
                              },
                            ],
                            "calculated",
                          )
                        }
                      >
                        Apply calculated mark ({calculatedForLeaf.allocation.formattedMarks})
                      </Button>
                    </div>
                  )}
                  {openNonMarkFindings.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-[13px] text-ed-warn">
                      <span>
                        {describeCount(openNonMarkFindings.length, "check")} in Findings below
                      </span>
                      <Button
                        compact
                        variant="ghost"
                        className="text-ed-warn"
                        onClick={() => jumpToFinding(openNonMarkFindings[0]!.findingKey)}
                      >
                        Go to finding
                      </Button>
                    </div>
                  )}
                  {showGuidance && (
                    <TextField
                      id={optionalFieldId(guidanceKey)}
                      label="Question guidance"
                      aria-label={fullName + " guidance"}
                      value={item.guidance}
                      onFocus={() => keepOptionalFieldOpen(guidanceKey)}
                      onChange={(e) => {
                        keepOptionalFieldOpen(guidanceKey);
                        change(
                          updateDraftLeaf(draft, sid, id, (x) => ({
                            ...x,
                            guidance: e.target.value,
                          })),
                        );
                      }}
                    />
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!showGuidance && (
                      <Button
                        compact
                        variant="ghost"
                        className="text-ed-ink-2"
                        aria-label={`Add guidance for ${shortName}`}
                        onClick={() => openOptionalField(guidanceKey)}
                      >
                        <Plus aria-hidden="true" />
                        Add guidance
                      </Button>
                    )}
                    {depth < 2 && (
                      <Button
                        compact
                        variant="ghost"
                        className="text-ed-ink-2"
                        onClick={() => change(splitDraftLeafIntoGroup(draft, sid, id))}
                      >
                        Split into parts
                      </Button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      );
    });
  }

  return (
    <div className="grid min-w-0 gap-4 text-sm">
      <FindingsSummary state={state} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-44 flex-1 sm:max-w-xs">
          <Difficulty
            name="Paper"
            value={draft.targetDifficulty}
            onChange={(targetDifficulty) => change({ ...draft, targetDifficulty })}
          />
        </div>
        {(draft.sections.length > 1 || collapsed.size > 0) && (
          <Button
            compact
            variant="ghost"
            className="text-ed-ink-2"
            onClick={allSectionsCollapsed ? expandAll : collapseAllSections}
          >
            {allSectionsCollapsed ? "Expand all" : "Collapse sections"}
          </Button>
        )}
      </div>
      <Stated evaluation={evaluation} id={draft.id} />
      {markFill.plansByOwnerId.get(normalizeId(draft.id))?.kind === "suggested" && (
        <SuggestedSplitPanel
          plan={markFill.plansByOwnerId.get(normalizeId(draft.id))!}
          onApply={applyMarkFill}
        />
      )}

      <div className="grid min-w-0 gap-4">
        {draft.sections.map((s, i) => {
          const secKey = normalizeId(s.id);
          const displayTitle = sectionName(s.title, i);
          const isCollapsed = collapsed.has(secKey);
          const panelId = `${scopeId}-section-${secKey}`;
          const instructionsKey = `instructions:${secKey}`;
          const showInstructions =
            s.instructions.length > 0 || openOptionalFields.has(instructionsKey);
          const sectionMarks = formatSectionMarks(
            evaluation.marksBySectionId.get(secKey),
            leafMarkIssueCounts.bySectionId.get(secKey),
          );
          const patch = (fields: Partial<typeof s>) =>
            change(updateDraftSection(draft, s.id, (x) => ({ ...x, ...fields })));

          return (
            <section
              key={s.id}
              aria-label={displayTitle}
              className="min-w-0 overflow-hidden rounded-ed-panel border border-ed-line-strong bg-ed-surface"
            >
              <div
                className={
                  "flex flex-wrap items-center justify-between gap-2 bg-ed-sunken/70 px-2.5 py-2 sm:px-3.5 " +
                  (isCollapsed ? "" : "border-b border-ed-line")
                }
              >
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  aria-controls={isCollapsed ? undefined : panelId}
                  className="flex min-h-11 min-w-0 flex-1 basis-40 flex-wrap items-center gap-x-2 gap-y-1 rounded-ed-control px-1.5 py-1 text-left hover:bg-ed-sunken sm:min-h-9"
                  onClick={() => toggleCollapsed(s.id)}
                >
                  {isCollapsed ? (
                    <ChevronRight size={16} className="shrink-0 text-ed-ink-2" aria-hidden="true" />
                  ) : (
                    <ChevronDown size={16} className="shrink-0 text-ed-ink-2" aria-hidden="true" />
                  )}
                  <span className="min-w-0 font-semibold text-ed-ink wrap-anywhere">
                    {displayTitle}
                  </span>
                  <span className="shrink-0 text-xs text-ed-ink-2">
                    {describeCount(s.items.length, "question")}
                  </span>
                  <MarkBadge summary={sectionMarks} />
                </button>
                <RowActions
                  name={displayTitle}
                  index={i}
                  length={draft.sections.length}
                  move={(d) => change(moveDraftSection(draft, i, d))}
                  remove={() => change(removeDraftSection(draft, s.id))}
                />
              </div>

              {!isCollapsed && (
                <div id={panelId} className="grid min-w-0 gap-3 p-3 sm:p-4">
                  <TextField
                    label={"Section " + (i + 1) + " name"}
                    value={s.title}
                    onChange={(e) => patch({ title: e.target.value })}
                  />
                  <Stated evaluation={evaluation} id={s.id} />
                  {markFill.plansByOwnerId.get(secKey)?.kind === "suggested" && (
                    <SuggestedSplitPanel
                      plan={markFill.plansByOwnerId.get(secKey)!}
                      onApply={applyMarkFill}
                    />
                  )}
                  <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                    <Select
                      label="Answering rule"
                      value={s.policyMode}
                      onChange={(e) =>
                        patch({ policyMode: e.target.value === "choose" ? "choose" : "all" })
                      }
                    >
                      {s.policyMode === "unset" && <option value="unset">Choose a rule</option>}
                      <option value="all">Answer all</option>
                      <option value="choose">Answer any</option>
                    </Select>
                    <Difficulty
                      name="Section"
                      value={s.targetDifficulty}
                      onChange={(targetDifficulty) => patch({ targetDifficulty })}
                    />
                    {s.policyMode === "choose" && (
                      <TextField
                        label="Questions to answer"
                        inputMode="numeric"
                        value={s.rawRequiredCount}
                        onChange={(e) => patch({ rawRequiredCount: e.target.value })}
                      />
                    )}
                  </div>
                  {showInstructions ? (
                    <TextArea
                      id={optionalFieldId(instructionsKey)}
                      label="Instructions"
                      rows={2}
                      value={s.instructions}
                      onFocus={() => keepOptionalFieldOpen(instructionsKey)}
                      onChange={(e) => {
                        keepOptionalFieldOpen(instructionsKey);
                        patch({ instructions: e.target.value });
                      }}
                    />
                  ) : (
                    <Button
                      compact
                      variant="ghost"
                      className="justify-self-start text-ed-ink-2"
                      aria-label={`Add instructions for ${displayTitle}`}
                      onClick={() => openOptionalField(instructionsKey)}
                    >
                      <Plus aria-hidden="true" />
                      Add instructions
                    </Button>
                  )}

                  <div className="grid min-w-0 gap-2.5">{renderItems(s.items, s.id)}</div>

                  <Button
                    compact
                    variant="secondary"
                    className="justify-self-start"
                    onClick={() => patch({ items: [...s.items, createEmptyLeaf()] })}
                  >
                    <Plus aria-hidden="true" />
                    Add question to {displayTitle}
                  </Button>
                </div>
              )}
            </section>
          );
        })}
      </div>

      <div className="pt-1">
        <Button variant="secondary" onClick={() => change(addDraftSection(draft))}>
          <Plus aria-hidden="true" />
          Add section
        </Button>
      </div>

      {notice && <p role="alert">{notice}</p>}
      {evaluation.draftIssues
        .filter((x) => x.code !== "MISSING_MARKS" && x.code !== "INVALID_MARKS")
        .map((x) => (
          <p key={x.id} className="text-ed-warn">
            {x.message}
          </p>
        ))}
    </div>
  );
}

export function Findings({ state }: { state: ReviewState }) {
  const {
    draft,
    change,
    detail,
    decisions,
    evaluation,
    dirty,
    findings,
    inspectedFingerprints,
    markFindingInspected,
    findingCardId,
    findingInputId,
    jumpToMark,
  } = state;
  const [openNoteKeys, setOpenNoteKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [draftNotes, setDraftNotes] = useState<ReadonlyMap<string, string>>(() => new Map());
  const cardElementsRef = useRef<Map<string, HTMLElement>>(new Map());
  const hasBlockers =
    !dirty &&
    !detail.eligibility.isCurrentRevisionConfirmed &&
    detail.eligibility.blockers.length > 0;

  const checkboxOpenFindings = useMemo(
    () =>
      findings.filter(
        ({ issue, review, needsExplanation }) =>
          issue.severity === "blocking" &&
          !needsExplanation &&
          (review === "open" || review === "outdated"),
      ),
    [findings],
  );

  const explanationOpenCount = useMemo(
    () =>
      findings.filter(
        ({ issue, review, needsExplanation }) =>
          issue.severity === "blocking" &&
          needsExplanation &&
          (review === "open" || review === "outdated"),
      ).length,
    [findings],
  );

  const bulkEligibleFindings = useMemo(
    () =>
      checkboxOpenFindings.filter(
        ({ findingKey, currentFingerprint }) =>
          inspectedFingerprints.get(findingKey) === currentFingerprint,
      ),
    [checkboxOpenFindings, inspectedFingerprints],
  );

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || checkboxOpenFindings.length === 0) return;
    const byElement = new Map<Element, { findingKey: string; currentFingerprint: string }>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            const meta = byElement.get(entry.target);
            if (meta) markFindingInspected(meta.findingKey, meta.currentFingerprint);
          }
        }
      },
      { threshold: 0.5 },
    );
    for (const { findingKey, currentFingerprint } of checkboxOpenFindings) {
      const el = cardElementsRef.current.get(findingKey);
      if (el) {
        byElement.set(el, { findingKey, currentFingerprint });
        observer.observe(el);
      }
    }
    return () => observer.disconnect();
  }, [checkboxOpenFindings, markFindingInspected]);

  if (findings.length === 0 && !hasBlockers) return null;

  function confirmReviewedInBulk() {
    if (bulkEligibleFindings.length === 0) return;
    const next = new Map(decisions);
    for (const { findingKey, currentFingerprint, decision } of bulkEligibleFindings) {
      const note = draftNotes.get(findingKey) ?? decision?.note ?? "";
      next.set(findingKey, {
        findingKey,
        status: "resolved",
        contextFingerprint: currentFingerprint,
        note,
      });
    }
    change(draft, next);
  }

  return (
    <div className="grid gap-3 border-t border-ed-line pt-4 text-sm wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">Review items</h3>
        {checkboxOpenFindings.length >= 2 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-ed-ink-2">
              {bulkEligibleFindings.length} of {checkboxOpenFindings.length} reviewed
              {explanationOpenCount > 0
                ? ` · ${explanationOpenCount} ${explanationOpenCount === 1 ? "conflict requires" : "conflicts require"} an explanation`
                : ""}
            </span>
            <Button
              compact
              variant="secondary"
              disabled={bulkEligibleFindings.length === 0}
              onClick={confirmReviewedInBulk}
            >
              {bulkEligibleFindings.length === 0
                ? "Confirm reviewed items"
                : `Confirm ${bulkEligibleFindings.length} reviewed ${bulkEligibleFindings.length === 1 ? "item" : "items"}`}
            </Button>
          </div>
        )}
      </div>
      {checkboxOpenFindings.length >= 2 && bulkEligibleFindings.length === 0 && (
        <p className="text-xs text-ed-ink-2">
          Inspect each item below (scroll through or use Next) to enable bulk confirmation, or tick
          items individually.
        </p>
      )}
      {findings.map(
        ({ issue, findingKey, currentFingerprint, decision, review, needsExplanation }) => {
          const blocking = issue.severity === "blocking";
          const markEntry = review === "mark-entered" || review === "mark-needed";
          const isConfirmed = review === "reviewed";
          const status = {
            "mark-entered": "Mark entered",
            "mark-needed": "Enter a mark",
            reviewed: "Reviewed",
            outdated: "Review again after changes",
            open: blocking ? "Needs review" : "Check this",
          }[review];
          const target =
            issue.targetId && evaluation.labelsById.get(normalizeId(issue.targetId))?.fullLabel;
          const displayMessage = describeBlueprintFinding(issue.message);
          const currentNote = draftNotes.get(findingKey) ?? decision?.note ?? "";
          const showOptionalNote = openNoteKeys.has(findingKey) || currentNote.length > 0;

          function recordNote(note: string) {
            const next = new Map(decisions);
            if (!note) next.delete(findingKey);
            else
              next.set(findingKey, {
                findingKey,
                status: blocking ? "resolved" : "acknowledged",
                contextFingerprint: currentFingerprint,
                note,
              });
            change(draft, next);
          }

          function toggleCheckbox(checked: boolean) {
            markFindingInspected(findingKey, currentFingerprint);
            const next = new Map(decisions);
            if (checked) {
              next.set(findingKey, {
                findingKey,
                status: blocking ? "resolved" : "acknowledged",
                contextFingerprint: currentFingerprint,
                note: currentNote,
              });
            } else {
              next.delete(findingKey);
            }
            change(draft, next);
          }

          const markSatisfied =
            issue.resolution === "enter-mark" &&
            issue.targetId !== undefined &&
            evaluation.markReviews.get(normalizeId(issue.targetId))?.status === "mark-entered";

          function updateOptionalNote(note: string) {
            setDraftNotes((prev) => {
              const next = new Map(prev);
              next.set(findingKey, note);
              return next;
            });
            if (isConfirmed) {
              const next = new Map(decisions);
              if (markSatisfied && !note) next.delete(findingKey);
              else
                next.set(findingKey, {
                  findingKey,
                  status: blocking ? "resolved" : "acknowledged",
                  contextFingerprint: currentFingerprint,
                  note,
                });
              change(draft, next);
            } else if (markSatisfied && decision && !note) {
              const next = new Map(decisions);
              next.delete(findingKey);
              change(draft, next);
            }
          }

          const cardId = findingCardId(findingKey);
          const titleId = `${cardId}-title`;
          const messageId = `${cardId}-message`;
          return (
            <div
              key={findingKey}
              id={cardId}
              ref={(el) => {
                if (el) cardElementsRef.current.set(findingKey, el);
                else cardElementsRef.current.delete(findingKey);
              }}
              tabIndex={-1}
              onFocus={() => markFindingInspected(findingKey, currentFingerprint)}
              onClick={() => markFindingInspected(findingKey, currentFingerprint)}
              className={
                "grid gap-2 rounded-ed-control border p-3 " +
                (review === "mark-entered" || review === "reviewed"
                  ? "border-ed-line bg-ed-surface"
                  : "border-ed-warn/35 bg-ed-warn-soft")
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b id={titleId}>{target ? `${target} ${status}` : status}</b>
                {review === "mark-needed" && issue.targetId && (
                  <Button compact variant="ghost" onClick={() => jumpToMark(issue.targetId!)}>
                    Go to mark
                  </Button>
                )}
              </div>
              <p id={messageId}>{displayMessage}</p>
              {issue.resolution === "enter-mark" &&
                issue.targetId &&
                evaluation.markReviews.get(normalizeId(issue.targetId))?.conflicts.map((id) => {
                  const owner = evaluation.labelsById.get(id);
                  return (
                    <p key={id}>
                      {owner
                        ? "The marks do not add up to the printed total for " +
                          owner.fullLabel +
                          "."
                        : "The original printed total can no longer be checked."}{" "}
                      Check the marks or explain the difference below.
                    </p>
                  );
                })}
              {issue.evidenceText && <blockquote>“{issue.evidenceText}”</blockquote>}
              {!!issue.additionalSourceReferences?.length && (
                <p className="text-ed-ink-2">
                  Covers {issue.additionalSourceReferences.length + 1} passages of the past paper.
                </p>
              )}
              {(!markEntry || decision) &&
                (needsExplanation ? (
                  <>
                    <TextField
                      id={findingInputId(findingKey)}
                      aria-describedby={`${titleId} ${messageId}`}
                      label="Explain why you are keeping this difference (at least 3 characters)"
                      value={decision?.note ?? ""}
                      maxLength={limits.maxReviewNoteLength}
                      onChange={(e) => recordNote(e.target.value)}
                    />
                    {review === "outdated" && decision && (
                      <Button compact onClick={() => recordNote(decision.note)}>
                        Confirm note still applies
                      </Button>
                    )}
                  </>
                ) : (
                  <div className="grid gap-2">
                    <label className="flex cursor-pointer items-start gap-2 select-none">
                      <input
                        type="checkbox"
                        id={findingInputId(findingKey)}
                        aria-describedby={`${titleId} ${messageId}`}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-ed-accent"
                        checked={isConfirmed}
                        onChange={(e) => toggleCheckbox(e.target.checked)}
                      />
                      <span>
                        {blocking
                          ? review === "outdated"
                            ? "Re-confirm this item after changes"
                            : "I checked this against the past paper and confirm it is correct"
                          : "Mark as checked"}
                      </span>
                    </label>
                    {showOptionalNote ? (
                      <TextField
                        label="Review note (optional)"
                        value={currentNote}
                        maxLength={limits.maxReviewNoteLength}
                        onChange={(e) => updateOptionalNote(e.target.value)}
                      />
                    ) : (
                      <Button
                        compact
                        variant="ghost"
                        className="justify-self-start text-ed-ink-2"
                        onClick={() =>
                          setOpenNoteKeys((prev) => {
                            const next = new Set(prev);
                            next.add(findingKey);
                            return next;
                          })
                        }
                      >
                        Add optional note
                      </Button>
                    )}
                  </div>
                ))}
            </div>
          );
        },
      )}
      {hasBlockers &&
        detail.eligibility.blockers.map((x, i) => (
          <p className="text-ed-warn" key={i}>
            {describeBlueprintFinding(x.message)}
          </p>
        ))}
    </div>
  );
}

export function ReviewPreview({ state }: { state: ReviewState }) {
  const { draft, evaluation } = state;
  return (
    <>
      {draft.sections.map((s, i) => (
        <div className="my-4 border-t pt-2" key={s.id}>
          <b>{sectionName(s.title, i)}</b>
          <p>
            {describeCount(s.items.length, "question")} ·{" "}
            {s.policyMode === "choose"
              ? "Answer " + s.rawRequiredCount
              : s.policyMode === "all"
                ? "Answer all"
                : "Choose a rule"}
          </p>
        </div>
      ))}
      <p>{describeCount(evaluation.counts.leaves, "graded question")}</p>
      {evaluation.canonicalMarks && (
        <p>{countMarks(evaluation.canonicalMarks.requiredMarksHundredths)}</p>
      )}
    </>
  );
}
