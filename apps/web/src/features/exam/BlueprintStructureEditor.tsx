import {
  formatMarkUnits,
  type CognitiveLevel,
  type DifficultyLevel,
  type ExamBlueprintCandidate,
  type ExamBlueprintExtractionIssue,
} from "@paperforge/shared";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  GitBranchPlus,
  Lock,
  Plus,
  Trash2,
} from "lucide-react";
import { useState, type ComponentPropsWithoutRef } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import {
  COGNITIVE_LEVEL_OPTIONS,
  DIFFICULTY_LEVEL_OPTIONS,
  addChildToDraftGroup,
  addDraftSection,
  createEmptyGroup,
  createEmptyLeaf,
  formatAssignedHundredths,
  formatStatedBasis,
  moveDraftGroupChild,
  moveDraftSection,
  moveDraftSectionItem,
  normalizeId,
  removeDraftNode,
  removeDraftSection,
  splitDraftLeafIntoGroup,
  updateDraftGroupGuidance,
  updateDraftLeaf,
  updateDraftSection,
  type BlueprintWorkingDraft,
  type DraftAnsweringPolicyMode,
  type DraftGroupSlot,
  type DraftLeafSlot,
  type DraftSection,
  type DraftSubGroupSlot,
  type StatedTotalCheck,
  type WorkingDraftEvaluation,
} from "./blueprint-draft";

const SELECT_CLASSES =
  "pf-select inline-flex w-full appearance-none items-center truncate rounded-lg border border-pf-border bg-pf-surface py-1.5 pr-8 pl-2.5 text-sm leading-5 text-pf-text transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-pf-muted";

function StyledSelect({ className = "", ...props }: ComponentPropsWithoutRef<"select">) {
  return (
    <div className="relative">
      <select className={[SELECT_CLASSES, className].filter(Boolean).join(" ")} {...props} />
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 h-4 w-4 -translate-y-1/2 text-pf-muted"
      />
    </div>
  );
}

const COMPACT_ICON_BUTTON =
  "inline-flex h-7 w-7 items-center justify-center rounded-md border border-pf-border bg-pf-surface text-pf-muted transition-colors hover:bg-slate-50 hover:text-pf-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary disabled:cursor-not-allowed disabled:opacity-40";

function StatedTotalPills({
  checks,
}: {
  readonly checks: readonly StatedTotalCheck[] | undefined;
}) {
  if (!checks || checks.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {checks.map((check, idx) => (
        <span
          key={idx}
          title={check.detail}
          className={[
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums",
            check.status === "disagrees"
              ? "border-red-200 bg-pf-error-soft text-pf-error"
              : check.status === "matches"
                ? "border-green-200 bg-pf-success-soft text-pf-success"
                : check.status === "matches-unverified-basis"
                  ? "border-amber-200 bg-pf-warning-soft text-pf-warning"
                  : "border-slate-200 bg-slate-100 text-pf-muted",
          ].join(" ")}
        >
          Printed {formatStatedBasis(check.total.basis)}:{" "}
          {formatMarkUnits(check.total.marksHundredths)}
          {check.status === "disagrees" ? " (differs)" : ""}
        </span>
      ))}
    </div>
  );
}

function FindingCountChip({
  entityId,
  entityLabel,
  issues,
  onSelectEntityFindings,
}: {
  readonly entityId: string;
  readonly entityLabel: string;
  readonly issues: readonly ExamBlueprintExtractionIssue[];
  readonly onSelectEntityFindings: (entityId: string) => void;
}) {
  if (issues.length === 0) return null;
  const blocking = issues.filter((i) => i.severity === "blocking").length;
  const warnings = issues.length - blocking;
  return (
    <button
      type="button"
      onClick={() => onSelectEntityFindings(entityId)}
      aria-label={`View ${issues.length} extraction ${issues.length === 1 ? "finding" : "findings"} for ${entityLabel}`}
      className={[
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
        blocking > 0
          ? "border-red-200 bg-pf-error-soft text-pf-error hover:bg-red-100"
          : "border-amber-200 bg-pf-warning-soft text-pf-warning hover:bg-amber-100",
      ].join(" ")}
    >
      {blocking > 0 ? (
        <AlertCircle aria-hidden="true" className="h-3 w-3" />
      ) : (
        <AlertTriangle aria-hidden="true" className="h-3 w-3" />
      )}
      {blocking > 0 && `${blocking} blocking`}
      {blocking > 0 && warnings > 0 && " · "}
      {warnings > 0 && `${warnings} ${warnings === 1 ? "warn" : "warns"}`}
    </button>
  );
}

export interface BlueprintStructureEditorProps {
  readonly draft: BlueprintWorkingDraft;
  readonly candidate: ExamBlueprintCandidate;
  readonly evaluation: WorkingDraftEvaluation;
  readonly highlightedEntityId: string | null;
  readonly disabled?: boolean;
  readonly onChange: (next: BlueprintWorkingDraft) => void;
  readonly onSelectEntityFindings: (entityId: string) => void;
}

export function BlueprintStructureEditor({
  draft,
  candidate,
  evaluation,
  highlightedEntityId,
  disabled = false,
  onChange,
  onSelectEntityFindings,
}: BlueprintStructureEditorProps) {
  const [expandedDetails, setExpandedDetails] = useState<ReadonlySet<string>>(new Set());

  const emitChange = (next: BlueprintWorkingDraft) => {
    if (!disabled) {
      onChange(next);
    }
  };

  const issuesByEntityId = new Map<string, ExamBlueprintExtractionIssue[]>();
  for (const issue of candidate.extractionIssues) {
    if (!issue.targetId) continue;
    const key = normalizeId(issue.targetId);
    const list = issuesByEntityId.get(key) ?? [];
    list.push(issue);
    issuesByEntityId.set(key, list);
  }

  const toggleDetails = (id: string) => {
    const key = normalizeId(id);
    setExpandedDetails((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const isHighlighted = (id: string) =>
    highlightedEntityId !== null && normalizeId(highlightedEntityId) === normalizeId(id);

  const highlightRing = (id: string) =>
    isHighlighted(id) ? "ring-2 ring-pf-primary ring-offset-2" : "";

  const paperIssues = issuesByEntityId.get(normalizeId(draft.id)) ?? [];
  const paperTitleMissing = draft.title.trim().length === 0;
  const paperChecks = evaluation.statedTotalChecksByOwnerId.get(normalizeId(draft.id));

  const renderLeaf = (
    section: DraftSection,
    leaf: DraftLeafSlot,
    depth: 1 | 2 | 3,
    index: number,
    siblingCount: number,
    parentGroupId?: string,
  ) => {
    const leafKey = normalizeId(leaf.id);
    const label = evaluation.labelsById.get(leafKey)?.shortLabel ?? "Q";
    const markState = evaluation.leafMarkStates.get(leafKey) ?? { kind: "missing" };
    const leafIssues = issuesByEntityId.get(leafKey) ?? [];
    const detailsOpen = expandedDetails.has(leafKey);
    const marksInputId = `marks-${leaf.id}`;
    const marksErrorId = `marks-err-${leaf.id}`;
    const hasMetadata =
      leaf.cognitiveLevel !== undefined ||
      leaf.difficulty !== undefined ||
      leaf.guidance.trim().length > 0;

    return (
      <div
        key={leaf.id}
        id={`entity-${leafKey}`}
        tabIndex={-1}
        className={[
          "rounded-lg border bg-pf-surface p-3 transition-shadow focus:outline-none",
          markState.kind === "invalid"
            ? "border-red-300"
            : markState.kind === "missing"
              ? "border-amber-300"
              : "border-pf-border",
          highlightRing(leaf.id),
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex min-w-12 items-center justify-center rounded-md bg-slate-100 px-2 py-1 text-xs font-semibold text-pf-text tabular-nums">
              {label}
            </span>

            <div className="flex items-center gap-1.5">
              <label htmlFor={marksInputId} className="text-xs font-medium text-pf-muted">
                Marks
              </label>
              <div className="w-20 shrink-0">
                <Input
                  id={marksInputId}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="e.g. 5"
                  value={leaf.rawMarks}
                  disabled={disabled}
                  hasError={markState.kind !== "valid"}
                  aria-label={`Marks for ${label}`}
                  aria-describedby={markState.kind !== "valid" ? marksErrorId : undefined}
                  className="py-1 text-right font-mono text-sm tabular-nums"
                  onChange={(event) => {
                    const value = event.target.value;
                    emitChange(
                      updateDraftLeaf(draft, section.id, leaf.id, (current) => ({
                        ...current,
                        rawMarks: value,
                      })),
                    );
                  }}
                />
              </div>
            </div>

            {markState.kind === "missing" && (
              <span id={marksErrorId} className="text-xs font-medium text-pf-warning">
                Missing marks
              </span>
            )}
            {markState.kind === "invalid" && (
              <span id={marksErrorId} className="text-xs font-medium text-pf-error">
                Positive, max 2 decimals
              </span>
            )}

            <FindingCountChip
              entityId={leaf.id}
              entityLabel={label}
              issues={leafIssues}
              onSelectEntityFindings={onSelectEntityFindings}
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => toggleDetails(leaf.id)}
              aria-expanded={detailsOpen}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-pf-border bg-pf-surface px-2 text-xs font-medium text-pf-muted hover:bg-slate-50 hover:text-pf-text"
            >
              {detailsOpen ? (
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              {hasMetadata ? "Details *" : "Details"}
            </button>

            {depth < 3 && (
              <button
                type="button"
                disabled={disabled}
                title={`Split ${label} into subquestions`}
                aria-label={`Split ${label} into subquestions`}
                onClick={() => emitChange(splitDraftLeafIntoGroup(draft, section.id, leaf.id))}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-pf-border bg-pf-surface px-2 text-xs font-medium text-pf-muted hover:bg-slate-50 hover:text-pf-text disabled:cursor-not-allowed disabled:opacity-40"
              >
                <GitBranchPlus aria-hidden="true" className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Add subparts</span>
              </button>
            )}

            <button
              type="button"
              className={COMPACT_ICON_BUTTON}
              disabled={disabled || index === 0}
              aria-label={`Move ${label} up`}
              onClick={() =>
                emitChange(
                  parentGroupId
                    ? moveDraftGroupChild(draft, section.id, parentGroupId, index, -1)
                    : moveDraftSectionItem(draft, section.id, index, -1),
                )
              }
            >
              <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className={COMPACT_ICON_BUTTON}
              disabled={disabled || index === siblingCount - 1}
              aria-label={`Move ${label} down`}
              onClick={() =>
                emitChange(
                  parentGroupId
                    ? moveDraftGroupChild(draft, section.id, parentGroupId, index, 1)
                    : moveDraftSectionItem(draft, section.id, index, 1),
                )
              }
            >
              <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className={`${COMPACT_ICON_BUTTON} hover:border-red-200 hover:bg-pf-error-soft hover:text-pf-error`}
              disabled={disabled}
              aria-label={`Remove ${label}`}
              onClick={() => emitChange(removeDraftNode(draft, section.id, leaf.id))}
            >
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {detailsOpen && (
          <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-pf-border/70 pt-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={`cog-${leaf.id}`}
                className="mb-1 block text-xs font-medium text-pf-muted"
              >
                Cognitive level (Bloom&apos;s)
              </label>
              <StyledSelect
                id={`cog-${leaf.id}`}
                value={leaf.cognitiveLevel ?? ""}
                disabled={disabled}
                onChange={(event) => {
                  const value = event.target.value as CognitiveLevel | "";
                  emitChange(
                    updateDraftLeaf(draft, section.id, leaf.id, (current) => {
                      const { cognitiveLevel: _removed, ...rest } = current;
                      return value ? { ...rest, cognitiveLevel: value } : rest;
                    }),
                  );
                }}
              >
                <option value="">Unspecified</option>
                {COGNITIVE_LEVEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </StyledSelect>
            </div>
            <div>
              <label
                htmlFor={`diff-${leaf.id}`}
                className="mb-1 block text-xs font-medium text-pf-muted"
              >
                Difficulty
              </label>
              <StyledSelect
                id={`diff-${leaf.id}`}
                value={leaf.difficulty ?? ""}
                disabled={disabled}
                onChange={(event) => {
                  const value = event.target.value as DifficultyLevel | "";
                  emitChange(
                    updateDraftLeaf(draft, section.id, leaf.id, (current) => {
                      const { difficulty: _removed, ...rest } = current;
                      return value ? { ...rest, difficulty: value } : rest;
                    }),
                  );
                }}
              >
                <option value="">Unspecified</option>
                {DIFFICULTY_LEVEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </StyledSelect>
            </div>
            <div className="sm:col-span-2">
              <label
                htmlFor={`guid-${leaf.id}`}
                className="mb-1 block text-xs font-medium text-pf-muted"
              >
                Optional slot guidance (structural note for future generation)
              </label>
              <Input
                id={`guid-${leaf.id}`}
                placeholder="e.g. Short conceptual explanation"
                value={leaf.guidance}
                disabled={disabled}
                onChange={(event) => {
                  const value = event.target.value;
                  emitChange(
                    updateDraftLeaf(draft, section.id, leaf.id, (current) => ({
                      ...current,
                      guidance: value,
                    })),
                  );
                }}
              />
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderGroup = (
    section: DraftSection,
    group: DraftGroupSlot | DraftSubGroupSlot,
    depth: 1 | 2,
    index: number,
    siblingCount: number,
    parentGroupId?: string,
  ) => {
    const groupKey = normalizeId(group.id);
    const label = evaluation.labelsById.get(groupKey)?.shortLabel ?? "Q";
    const groupMarks = evaluation.marksByNodeId.get(groupKey);
    const groupIssues = issuesByEntityId.get(groupKey) ?? [];
    const groupChecks = evaluation.statedTotalChecksByOwnerId.get(groupKey);
    const detailsOpen = expandedDetails.has(groupKey);

    return (
      <div
        key={group.id}
        id={`entity-${groupKey}`}
        tabIndex={-1}
        className={[
          "space-y-2.5 rounded-lg border border-pf-border p-3 transition-shadow focus:outline-none",
          depth === 1
            ? "border-l-4 border-l-indigo-300 bg-slate-50/70"
            : "border-l-4 border-l-slate-300 bg-white/80",
          highlightRing(group.id),
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex min-w-12 items-center justify-center rounded-md bg-pf-primary-soft px-2 py-1 text-xs font-semibold text-pf-primary tabular-nums">
              {label}
            </span>
            <Badge variant="neutral">{depth === 1 ? "Question group" : "Subgroup"}</Badge>
            <span className="text-xs font-semibold text-pf-text tabular-nums">
              Subtotal:{" "}
              {groupMarks?.marks.status === "exact" ? (
                formatMarkUnits(groupMarks.marks.marksHundredths)
              ) : (
                <span className="text-pf-warning">
                  Indeterminate
                  {groupMarks && groupMarks.leafCount > 0
                    ? ` (${formatAssignedHundredths(groupMarks.assignedMarksHundredths)} entered)`
                    : ""}
                </span>
              )}
            </span>
            <StatedTotalPills checks={groupChecks} />
            <FindingCountChip
              entityId={group.id}
              entityLabel={label}
              issues={groupIssues}
              onSelectEntityFindings={onSelectEntityFindings}
            />
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => toggleDetails(group.id)}
              aria-expanded={detailsOpen}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-pf-border bg-pf-surface px-2 text-xs font-medium text-pf-muted hover:bg-slate-50 hover:text-pf-text"
            >
              {detailsOpen ? (
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              {group.guidance.trim() ? "Note *" : "Note"}
            </button>
            <button
              type="button"
              className={COMPACT_ICON_BUTTON}
              disabled={disabled || index === 0}
              aria-label={`Move ${label} up`}
              onClick={() =>
                emitChange(
                  parentGroupId
                    ? moveDraftGroupChild(draft, section.id, parentGroupId, index, -1)
                    : moveDraftSectionItem(draft, section.id, index, -1),
                )
              }
            >
              <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className={COMPACT_ICON_BUTTON}
              disabled={disabled || index === siblingCount - 1}
              aria-label={`Move ${label} down`}
              onClick={() =>
                emitChange(
                  parentGroupId
                    ? moveDraftGroupChild(draft, section.id, parentGroupId, index, 1)
                    : moveDraftSectionItem(draft, section.id, index, 1),
                )
              }
            >
              <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className={`${COMPACT_ICON_BUTTON} hover:border-red-200 hover:bg-pf-error-soft hover:text-pf-error`}
              disabled={disabled}
              aria-label={`Remove ${label}`}
              onClick={() => emitChange(removeDraftNode(draft, section.id, group.id))}
            >
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {detailsOpen && (
          <div>
            <label
              htmlFor={`group-guid-${group.id}`}
              className="mb-1 block text-xs font-medium text-pf-muted"
            >
              Optional group guidance
            </label>
            <Input
              id={`group-guid-${group.id}`}
              placeholder="e.g. Shared scenario covering two subparts"
              value={group.guidance}
              disabled={disabled}
              onChange={(event) =>
                emitChange(
                  updateDraftGroupGuidance(draft, section.id, group.id, event.target.value),
                )
              }
            />
          </div>
        )}

        {group.children.length === 0 ? (
          <p className="rounded border border-dashed border-amber-300 bg-pf-warning-soft/60 px-3 py-2 text-xs text-amber-950">
            Empty group — add at least one subquestion or remove this group.
          </p>
        ) : (
          <div className="space-y-2 pl-2 sm:pl-3">
            {group.children.map((child, childIndex) =>
              child.kind === "question"
                ? renderLeaf(
                    section,
                    child,
                    (depth + 1) as 2 | 3,
                    childIndex,
                    group.children.length,
                    group.id,
                  )
                : renderGroup(section, child, 2, childIndex, group.children.length, group.id),
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-0.5 pl-2 sm:pl-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled}
            className="h-7 px-2.5 text-xs"
            onClick={() =>
              emitChange(addChildToDraftGroup(draft, section.id, group.id, "question"))
            }
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
            {depth === 1 ? `Add subquestion to ${label}` : `Add sub-part to ${label}`}
          </Button>
          {depth === 1 ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              className="h-7 px-2.5 text-xs text-pf-muted"
              onClick={() => emitChange(addChildToDraftGroup(draft, section.id, group.id, "group"))}
            >
              <FolderPlus aria-hidden="true" className="h-3.5 w-3.5" />
              Add subgroup
            </Button>
          ) : (
            <span className="text-[11px] text-pf-muted">Maximum nesting depth (3 levels)</span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4" aria-busy={disabled || undefined}>
      {disabled && (
        <div
          role="note"
          className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-pf-primary-soft/60 px-3 py-2 text-xs text-pf-text"
        >
          <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-pf-primary" />
          <span>
            Draft editing is paused until the in-progress extraction finishes or is cancelled.
          </span>
        </div>
      )}
      <Card
        id={`entity-${normalizeId(draft.id)}`}
        tabIndex={-1}
        className={`space-y-3 p-4 transition-shadow focus:outline-none ${highlightRing(draft.id)}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-pf-text">Examination details</h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <StatedTotalPills checks={paperChecks} />
            <FindingCountChip
              entityId={draft.id}
              entityLabel="Examination paper"
              issues={paperIssues}
              onSelectEntityFindings={onSelectEntityFindings}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label
              htmlFor="blueprint-title"
              className="mb-1 block text-xs font-medium text-pf-muted"
            >
              Examination title <span className="text-pf-error">*</span>
            </label>
            <Input
              id="blueprint-title"
              placeholder="e.g. Final Examination — Applied Systems"
              value={draft.title}
              disabled={disabled}
              hasError={paperTitleMissing}
              aria-describedby={paperTitleMissing ? "blueprint-title-error" : undefined}
              onChange={(event) => emitChange({ ...draft, title: event.target.value })}
            />
            {paperTitleMissing && (
              <p id="blueprint-title-error" className="mt-1 text-xs text-pf-error">
                An examination title is required for a valid blueprint.
              </p>
            )}
          </div>
          <div>
            <label
              htmlFor="blueprint-difficulty"
              className="mb-1 block text-xs font-medium text-pf-muted"
            >
              Target difficulty (advisory)
            </label>
            <StyledSelect
              id="blueprint-difficulty"
              className="py-2 pl-3"
              value={draft.targetDifficulty ?? ""}
              disabled={disabled}
              onChange={(event) => {
                const value = event.target.value as DifficultyLevel | "";
                const { targetDifficulty: _removed, ...rest } = draft;
                emitChange(value ? { ...rest, targetDifficulty: value } : rest);
              }}
            >
              <option value="">Unspecified</option>
              {DIFFICULTY_LEVEL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </StyledSelect>
          </div>
        </div>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-pf-text">Sections &amp; question hierarchy</h2>
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => emitChange(addDraftSection(draft))}
        >
          <Plus aria-hidden="true" className="h-4 w-4" />
          Add section
        </Button>
      </div>

      {draft.sections.length === 0 ? (
        <Card className="border-dashed p-8 text-center">
          <p className="text-sm font-medium text-pf-text">No sections in this working draft</p>
          <p className="mt-1 text-xs text-pf-muted">
            Offline extraction did not recover any sections, or all sections were removed. Add a
            section to construct the blueprint structure manually.
          </p>
          <div className="mt-4">
            <Button
              variant="primary"
              size="sm"
              disabled={disabled}
              onClick={() => emitChange(addDraftSection(draft))}
            >
              <Plus aria-hidden="true" className="h-4 w-4" />
              Add first section
            </Button>
          </div>
        </Card>
      ) : (
        <div className="space-y-4">
          {draft.sections.map((section, sectionIndex) => {
            const secKey = normalizeId(section.id);
            const secMarks = evaluation.marksBySectionId.get(secKey)!;
            const secIssues = issuesByEntityId.get(secKey) ?? [];
            const secChecks = evaluation.statedTotalChecksByOwnerId.get(secKey);
            const fallbackLabel = `Section ${sectionIndex + 1}`;
            const displayLabel = section.title.trim() || fallbackLabel;
            const titleMissing = section.title.trim().length === 0;
            const evaluatedPolicy = evaluation.sectionPoliciesById.get(secKey)!;
            const hasInvalidChoice = evaluatedPolicy.issues.some(
              (issue) => issue.code === "INVALID_CHOICE_RULE",
            );
            const hasUnequalOptional = evaluatedPolicy.issues.some(
              (issue) => issue.code === "UNEQUAL_OPTIONAL_MARKS",
            );

            const handlePolicyChange = (mode: DraftAnsweringPolicyMode) => {
              emitChange(
                updateDraftSection(draft, section.id, (current) => ({
                  ...current,
                  policyMode: mode,
                  rawRequiredCount:
                    mode === "choose"
                      ? current.rawRequiredCount.trim() ||
                        String(Math.max(1, current.items.length - 1))
                      : current.rawRequiredCount,
                })),
              );
            };

            return (
              <Card
                key={section.id}
                id={`entity-${secKey}`}
                tabIndex={-1}
                className={`space-y-4 p-4 transition-shadow focus:outline-none ${highlightRing(section.id)}`}
                role="region"
                aria-label={displayLabel}
              >
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-pf-border pb-3">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <span className="inline-flex h-6 items-center rounded-md bg-pf-sidebar px-2 text-xs font-semibold text-white">
                      {sectionIndex + 1}
                    </span>
                    <div className="min-w-48 flex-1">
                      <label htmlFor={`sec-title-${section.id}`} className="sr-only">
                        Title for {fallbackLabel}
                      </label>
                      <Input
                        id={`sec-title-${section.id}`}
                        placeholder={`${fallbackLabel} title`}
                        value={section.title}
                        disabled={disabled}
                        hasError={titleMissing}
                        className="py-1.5 font-medium"
                        onChange={(event) => {
                          const value = event.target.value;
                          emitChange(
                            updateDraftSection(draft, section.id, (current) => ({
                              ...current,
                              title: value,
                            })),
                          );
                        }}
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className={COMPACT_ICON_BUTTON}
                      disabled={disabled || sectionIndex === 0}
                      aria-label={`Move ${displayLabel} up`}
                      onClick={() => emitChange(moveDraftSection(draft, sectionIndex, -1))}
                    >
                      <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      className={COMPACT_ICON_BUTTON}
                      disabled={disabled || sectionIndex === draft.sections.length - 1}
                      aria-label={`Move ${displayLabel} down`}
                      onClick={() => emitChange(moveDraftSection(draft, sectionIndex, 1))}
                    >
                      <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      className={`${COMPACT_ICON_BUTTON} hover:border-red-200 hover:bg-pf-error-soft hover:text-pf-error`}
                      disabled={disabled}
                      aria-label={`Remove ${displayLabel}`}
                      onClick={() => emitChange(removeDraftSection(draft, section.id))}
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-md bg-slate-100 px-2 py-1 font-medium text-pf-text tabular-nums">
                    Offered:{" "}
                    {secMarks.offered.status === "exact" ? (
                      formatMarkUnits(secMarks.offered.marksHundredths)
                    ) : (
                      <span className="text-pf-warning">Indeterminate</span>
                    )}
                  </span>
                  <span className="rounded-md bg-slate-100 px-2 py-1 font-medium text-pf-text tabular-nums">
                    Required:{" "}
                    {secMarks.required.status === "exact" ? (
                      formatMarkUnits(secMarks.required.marksHundredths)
                    ) : (
                      <span className="text-pf-warning">Indeterminate</span>
                    )}
                  </span>
                  <StatedTotalPills checks={secChecks} />
                  <FindingCountChip
                    entityId={section.id}
                    entityLabel={displayLabel}
                    issues={secIssues}
                    onSelectEntityFindings={onSelectEntityFindings}
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  <div
                    className={section.policyMode === "choose" ? "sm:col-span-5" : "sm:col-span-8"}
                  >
                    <label
                      htmlFor={`sec-policy-${section.id}`}
                      className="mb-1 block text-xs font-medium text-pf-muted"
                    >
                      Answering policy
                    </label>
                    <StyledSelect
                      id={`sec-policy-${section.id}`}
                      className={section.policyMode === "unset" ? "border-amber-300" : ""}
                      value={section.policyMode}
                      disabled={disabled}
                      onChange={(event) =>
                        handlePolicyChange(event.target.value as DraftAnsweringPolicyMode)
                      }
                    >
                      <option value="unset">Unset — select policy</option>
                      <option value="all">Compulsory — answer all</option>
                      <option value="choose">Optional — choose N</option>
                    </StyledSelect>
                  </div>

                  {section.policyMode === "choose" && (
                    <div className="sm:col-span-3">
                      <label
                        htmlFor={`sec-choose-${section.id}`}
                        className="mb-1 block text-xs font-medium text-pf-muted"
                      >
                        Required count (N)
                      </label>
                      <Input
                        id={`sec-choose-${section.id}`}
                        inputMode="numeric"
                        value={section.rawRequiredCount}
                        disabled={disabled}
                        hasError={hasInvalidChoice}
                        aria-label={`Required count for ${displayLabel}`}
                        className="py-1.5 text-right font-mono tabular-nums"
                        onChange={(event) => {
                          const value = event.target.value;
                          emitChange(
                            updateDraftSection(draft, section.id, (current) => ({
                              ...current,
                              rawRequiredCount: value,
                            })),
                          );
                        }}
                      />
                    </div>
                  )}

                  <div className="sm:col-span-4">
                    <label
                      htmlFor={`sec-diff-${section.id}`}
                      className="mb-1 block text-xs font-medium text-pf-muted"
                    >
                      Target difficulty
                    </label>
                    <StyledSelect
                      id={`sec-diff-${section.id}`}
                      value={section.targetDifficulty ?? ""}
                      disabled={disabled}
                      onChange={(event) => {
                        const value = event.target.value as DifficultyLevel | "";
                        emitChange(
                          updateDraftSection(draft, section.id, (current) => {
                            const { targetDifficulty: _removed, ...rest } = current;
                            return value ? { ...rest, targetDifficulty: value } : rest;
                          }),
                        );
                      }}
                    >
                      <option value="">Unspecified</option>
                      {DIFFICULTY_LEVEL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </StyledSelect>
                  </div>
                </div>

                {evaluatedPolicy.status === "unresolved" && (
                  <div className="space-y-1 text-xs">
                    {evaluatedPolicy.mode === "unset" && (
                      <p className="rounded-md border border-amber-200 bg-pf-warning-soft px-2.5 py-1.5 text-amber-950">
                        Answering policy is not set (for example, omitted, conflicting, or
                        unsupported in the source). Required marks remain indeterminate until you
                        choose a supported policy.
                      </p>
                    )}
                    {hasInvalidChoice && (
                      <p className="rounded-md border border-red-200 bg-pf-error-soft px-2.5 py-1.5 text-pf-error">
                        {section.items.length < 2
                          ? "Choose-N requires at least 2 top-level items. Add another item or switch to compulsory."
                          : section.items.length === 2
                            ? "Enter 1 (use compulsory when both items are required)."
                            : `Enter a whole number between 1 and ${section.items.length - 1} (use compulsory when all items are required).`}
                      </p>
                    )}
                    {hasUnequalOptional && (
                      <p className="rounded-md border border-red-200 bg-pf-error-soft px-2.5 py-1.5 text-pf-error">
                        Top-level items have unequal marks. PaperForge requires equal derived totals
                        across all top-level items in a choose-N section.
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <label
                    htmlFor={`sec-inst-${section.id}`}
                    className="mb-1 block text-xs font-medium text-pf-muted"
                  >
                    Section instructions (optional)
                  </label>
                  <Input
                    id={`sec-inst-${section.id}`}
                    placeholder="e.g. Answer any two of the three questions."
                    value={section.instructions}
                    disabled={disabled}
                    onChange={(event) => {
                      const value = event.target.value;
                      emitChange(
                        updateDraftSection(draft, section.id, (current) => ({
                          ...current,
                          instructions: value,
                        })),
                      );
                    }}
                  />
                </div>

                {section.items.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-amber-300 bg-pf-warning-soft/60 px-3 py-4 text-center text-xs text-amber-950">
                    No questions in {displayLabel}. Add a question or grouped question below.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {section.items.map((item, itemIndex) =>
                      item.kind === "question"
                        ? renderLeaf(section, item, 1, itemIndex, section.items.length)
                        : renderGroup(section, item, 1, itemIndex, section.items.length),
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={disabled}
                    onClick={() =>
                      emitChange(
                        updateDraftSection(draft, section.id, (current) => ({
                          ...current,
                          items: [...current.items, createEmptyLeaf()],
                        })),
                      )
                    }
                  >
                    <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                    Add question
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    onClick={() =>
                      emitChange(
                        updateDraftSection(draft, section.id, (current) => ({
                          ...current,
                          items: [...current.items, createEmptyGroup()],
                        })),
                      )
                    }
                  >
                    <FolderPlus aria-hidden="true" className="h-3.5 w-3.5" />
                    Add grouped question
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
