import {
  EXAM_BLUEPRINT_DRAFT_LIMITS,
  type ExamBlueprintCandidate,
  type ExamBlueprintExtractionIssue,
  type ExamBlueprintReviewDecisionStatus,
  type SourceDocument,
} from "@paperforge/shared";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileSearch,
  Info,
  RefreshCw,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import {
  ISSUE_CODE_METADATA,
  evaluateLocalFindingReviewState,
  formatSourceLocator,
  normalizeId,
  resolveSourceReferenceDisplay,
  type BlueprintWorkingDraft,
  type EntityLabelInfo,
  type LocalReviewDecision,
  type WorkingDraftEvaluation,
} from "./blueprint-draft";

export type FindingsSeverityFilter = "all" | "blocking" | "warning";

export interface BlueprintFindingsPanelProps {
  readonly candidate: ExamBlueprintCandidate;
  readonly draft?: BlueprintWorkingDraft;
  readonly source: SourceDocument | undefined;
  readonly originalLabelsById: ReadonlyMap<string, EntityLabelInfo>;
  readonly evaluation: WorkingDraftEvaluation;
  readonly entityFilterId: string | null;
  readonly onClearEntityFilter: () => void;
  readonly onFocusEntity: (entityId: string) => void;
  readonly onInspectSourceSegment: (segmentId?: string) => void;
  /** Present only for durable draft sessions (PF-06.4A). Omitted for PF-06.3 unsaved previews. */
  readonly reviewDecisions?: ReadonlyMap<string, LocalReviewDecision>;
  readonly pendingReviewNotes?: Readonly<Record<string, string>>;
  readonly reviewDisabled?: boolean;
  readonly onChangePendingReviewNote?: (findingKey: string, value: string) => void;
  readonly onSetReviewDecision?: (decision: LocalReviewDecision) => void;
  readonly onClearReviewDecision?: (findingKey: string) => void;
}

export function BlueprintFindingsPanel({
  candidate,
  draft,
  source,
  originalLabelsById,
  evaluation,
  entityFilterId,
  onClearEntityFilter,
  onFocusEntity,
  onInspectSourceSegment,
  reviewDecisions,
  pendingReviewNotes,
  reviewDisabled = false,
  onChangePendingReviewNote,
  onSetReviewDecision,
  onClearReviewDecision,
}: BlueprintFindingsPanelProps) {
  const [severityFilter, setSeverityFilter] = useState<FindingsSeverityFilter>("all");
  const [expandedSegmentKeys, setExpandedSegmentKeys] = useState<ReadonlySet<string>>(new Set());
  const [localNoteDrafts, setLocalNoteDrafts] = useState<Record<string, string>>({});
  const [noteErrors, setNoteErrors] = useState<Record<string, string>>({});
  const noteDrafts = pendingReviewNotes ?? localNoteDrafts;

  const reviewEnabled =
    draft !== undefined &&
    reviewDecisions !== undefined &&
    onSetReviewDecision !== undefined &&
    onClearReviewDecision !== undefined;

  const blockingIssues = candidate.extractionIssues.filter((i) => i.severity === "blocking");
  const warningIssues = candidate.extractionIssues.filter((i) => i.severity === "warning");

  const indexedIssues: Array<{
    readonly index: number;
    readonly issue: ExamBlueprintExtractionIssue;
  }> = candidate.extractionIssues.map((issue, index) => ({ index, issue }));

  const sortedIssues = [...indexedIssues].sort((a, b) => {
    if (a.issue.severity !== b.issue.severity) {
      return a.issue.severity === "blocking" ? -1 : 1;
    }
    return a.index - b.index;
  });

  const normalizedFilterId = entityFilterId ? normalizeId(entityFilterId) : null;

  const filteredIssues = sortedIssues.filter(({ issue }) => {
    if (severityFilter !== "all" && issue.severity !== severityFilter) {
      return false;
    }
    if (normalizedFilterId !== null) {
      return issue.targetId !== undefined && normalizeId(issue.targetId) === normalizedFilterId;
    }
    return true;
  });

  const filterEntityLabel =
    normalizedFilterId !== null
      ? (evaluation.labelsById.get(normalizedFilterId)?.shortLabel ??
        originalLabelsById.get(normalizedFilterId)?.shortLabel ??
        "Selected item")
      : null;

  const toggleSegmentExcerpt = (key: string) => {
    setExpandedSegmentKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const applyDecision = (
    findingKey: string,
    issue: ExamBlueprintExtractionIssue,
    status: ExamBlueprintReviewDecisionStatus,
    currentFingerprint: string,
    existingNote: string,
  ) => {
    if (!onSetReviewDecision) return;
    const rawNote = noteDrafts[findingKey] ?? existingNote;
    const trimmed = rawNote.trim();
    if (
      issue.severity === "blocking" &&
      trimmed.length < EXAM_BLUEPRINT_DRAFT_LIMITS.minBlockingResolutionNoteLength
    ) {
      setNoteErrors((prev) => ({
        ...prev,
        [findingKey]: `Enter a brief resolution note (at least ${EXAM_BLUEPRINT_DRAFT_LIMITS.minBlockingResolutionNoteLength} characters) explaining how this finding was verified.`,
      }));
      return;
    }
    setNoteErrors((prev) => {
      const next = { ...prev };
      delete next[findingKey];
      return next;
    });
    onSetReviewDecision({
      findingKey,
      status,
      note: trimmed,
      contextFingerprint: currentFingerprint,
    });
  };

  const unresolvedVisualCount = source?.ingestion?.unresolvedVisuals.length ?? 0;

  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4" role="region" aria-label="Working-draft validation checks">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-pf-text">Working-draft checks</h2>
            <Badge variant={evaluation.isStructurallyValid ? "success" : "warning"}>
              {evaluation.isStructurallyValid
                ? "Valid structure"
                : `${evaluation.draftIssues.length} open`}
            </Badge>
          </div>
          <p className="text-xs leading-5 text-pf-muted">
            Live checks on your current working draft (updates as you edit).
          </p>
        </div>

        {evaluation.isStructurallyValid ? (
          <div className="flex items-start gap-2 rounded-lg border border-green-200 bg-pf-success-soft p-3 text-xs text-green-950">
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-pf-success" />
            <p>
              The working draft satisfies the canonical{" "}
              <code className="font-mono">ExamBlueprint</code> schema and exact mark rules.
              {!reviewEnabled && (
                <>
                  {" "}
                  It remains <strong>unconfirmed and unsaved</strong> until PF-06.4.
                </>
              )}
            </p>
          </div>
        ) : (
          <ul className="space-y-1.5 text-xs">
            {evaluation.draftIssues.map((issue) => (
              <li
                key={issue.id}
                className="flex items-start gap-2 rounded-lg border border-amber-200 bg-pf-warning-soft/80 px-2.5 py-2 text-amber-950"
              >
                <AlertTriangle
                  aria-hidden="true"
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pf-warning"
                />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onFocusEntity(issue.targetId)}
                    className="text-left hover:underline"
                  >
                    {issue.message}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {evaluation.statedTotalDiscrepancyCount > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-pf-text">
            <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pf-muted" />
            <p>
              {evaluation.statedTotalDiscrepancyCount} printed stated{" "}
              {evaluation.statedTotalDiscrepancyCount === 1 ? "total differs" : "totals differ"}{" "}
              from the current working draft. Check whether the source paper total was incorrect or
              whether the difference is an intentional draft edit.
            </p>
          </div>
        )}
      </Card>

      <Card className="space-y-3 p-4" role="region" aria-label="Extraction review findings">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-sm font-semibold text-pf-text">Extraction findings</h2>
              <Badge variant="neutral">Historical record</Badge>
            </div>
            <span className="text-xs text-pf-muted tabular-nums">
              {candidate.extractionIssues.length} recorded
            </span>
          </div>
          <p className="text-xs leading-5 text-pf-muted">
            {reviewEnabled
              ? "Immutable historical record from extraction. Record explicit educator resolutions below (saved with your draft); resolving a finding never overrides structural or mark rules."
              : "Historical snapshot recorded during offline extraction, distinct from the live working-draft checks above. Findings remain visible and cannot be silently dismissed here; final confirmation eligibility is enforced in PF-06.4."}
          </p>
        </div>

        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Filter findings by severity"
        >
          {(
            [
              { id: "all", label: `All (${candidate.extractionIssues.length})` },
              { id: "blocking", label: `Blocking (${blockingIssues.length})` },
              { id: "warning", label: `Warnings (${warningIssues.length})` },
            ] as const
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={severityFilter === option.id}
              onClick={() => setSeverityFilter(option.id)}
              className={[
                "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                severityFilter === option.id
                  ? "border-pf-primary bg-pf-primary-soft text-pf-primary"
                  : "border-pf-border bg-pf-surface text-pf-muted hover:bg-slate-50 hover:text-pf-text",
              ].join(" ")}
            >
              {option.label}
            </button>
          ))}
        </div>

        {filterEntityLabel !== null && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-pf-primary-soft/60 px-2.5 py-1.5 text-xs text-pf-text">
            <span>
              Filtered to <strong>{filterEntityLabel}</strong>
            </span>
            <button
              type="button"
              onClick={onClearEntityFilter}
              className="font-medium text-pf-primary hover:underline"
            >
              Clear filter
            </button>
          </div>
        )}

        {candidate.extractionIssues.length === 0 ? (
          <p className="rounded-lg border border-dashed border-pf-border bg-pf-bg/50 px-3 py-4 text-xs text-pf-muted">
            No extraction findings were reported for this paper. Still verify all recovered
            sections, policies, and marks against the original source before confirmation.
          </p>
        ) : filteredIssues.length === 0 ? (
          <p className="rounded-lg border border-dashed border-pf-border bg-pf-bg/50 px-3 py-4 text-xs text-pf-muted">
            No extraction findings match the current filter.
          </p>
        ) : (
          <ul className="space-y-2.5">
            {filteredIssues.map(({ index, issue }) => {
              const meta = ISSUE_CODE_METADATA[issue.code];
              const isBlocking = issue.severity === "blocking";
              const targetKey = issue.targetId ? normalizeId(issue.targetId) : undefined;
              const currentTarget = targetKey ? evaluation.labelsById.get(targetKey) : undefined;
              const originalTarget = targetKey ? originalLabelsById.get(targetKey) : undefined;
              const targetWasRemoved = targetKey !== undefined && currentTarget === undefined;
              const targetWasModified =
                targetKey !== undefined &&
                currentTarget !== undefined &&
                evaluation.modifiedEntityIds.has(targetKey);
              const sourceDisplay = resolveSourceReferenceDisplay(issue.sourceReference, source);
              const excerptKey = `issue-${index}`;
              const excerptExpanded = expandedSegmentKeys.has(excerptKey);
              const reviewState = reviewEnabled
                ? evaluateLocalFindingReviewState(issue, index, draft, reviewDecisions)
                : undefined;
              const currentNoteValue = reviewState
                ? (noteDrafts[reviewState.findingKey] ?? reviewState.decision?.note ?? "")
                : "";
              const noteError = reviewState ? noteErrors[reviewState.findingKey] : undefined;

              return (
                <li
                  key={reviewState?.findingKey ?? excerptKey}
                  data-finding-key={reviewState?.findingKey}
                  className={[
                    "space-y-2 rounded-lg border p-3 text-xs",
                    reviewState?.kind === "resolved-blocking" ||
                    reviewState?.kind === "reviewed-warning"
                      ? "border-green-200 bg-pf-success-soft/40"
                      : isBlocking
                        ? "border-red-200 bg-pf-error-soft/50"
                        : "border-amber-200 bg-pf-warning-soft/50",
                  ].join(" ")}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={isBlocking ? "error" : "warning"}>
                      {isBlocking ? (
                        <AlertCircle aria-hidden="true" className="h-3 w-3" />
                      ) : (
                        <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                      )}
                      {isBlocking ? "Blocking" : "Warning"}
                    </Badge>
                    <span className="font-semibold text-pf-text">{meta.label}</span>
                    <code className="rounded bg-white/80 px-1 py-0.5 font-mono text-[11px] text-pf-muted">
                      {issue.code}
                    </code>
                    {reviewState?.kind === "resolved-blocking" && (
                      <Badge variant="success">
                        <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                        Resolved
                      </Badge>
                    )}
                    {reviewState?.kind === "outdated-blocking" && (
                      <Badge variant="warning">Outdated after edit · re-verify</Badge>
                    )}
                    {reviewState?.kind === "open-blocking" && (
                      <Badge variant="error">Resolution required</Badge>
                    )}
                    {reviewState?.kind === "reviewed-warning" && (
                      <Badge variant="success">
                        {reviewState.decision?.status === "resolved" ? "Resolved" : "Acknowledged"}
                      </Badge>
                    )}
                    {reviewState?.kind === "outdated-warning" && (
                      <Badge variant="warning">Outdated · re-verify</Badge>
                    )}
                  </div>

                  <p className="font-medium text-pf-text">{issue.message}</p>
                  <p className="leading-4.5 text-pf-muted">{meta.explanation}</p>

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {currentTarget ? (
                      <button
                        type="button"
                        onClick={() => onFocusEntity(currentTarget.id)}
                        className="inline-flex items-center rounded border border-pf-border bg-white px-2 py-0.5 font-medium text-pf-text hover:border-pf-primary hover:text-pf-primary"
                      >
                        Entity: {currentTarget.shortLabel}
                      </button>
                    ) : targetWasRemoved ? (
                      <Badge variant="neutral">
                        Removed from draft
                        {originalTarget ? ` (was ${originalTarget.shortLabel})` : ""}
                      </Badge>
                    ) : (
                      <Badge variant="neutral">Document-level</Badge>
                    )}

                    {targetWasModified && (
                      <Badge variant="primary">
                        {reviewState?.kind === "resolved-blocking"
                          ? "Draft edited · verified"
                          : "Draft edited · finding open"}
                      </Badge>
                    )}
                  </div>

                  {(issue.sourceReference || issue.evidenceText) && (
                    <div className="space-y-1.5 rounded border border-pf-border/80 bg-white/90 p-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-pf-muted">
                          {sourceDisplay.locationLabel}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          {sourceDisplay.segment && (
                            <button
                              type="button"
                              onClick={() => toggleSegmentExcerpt(excerptKey)}
                              className="font-medium text-pf-primary hover:underline"
                            >
                              {excerptExpanded ? "Hide excerpt" : "Show excerpt"}
                            </button>
                          )}
                          {source && (
                            <button
                              type="button"
                              onClick={() =>
                                onInspectSourceSegment(issue.sourceReference?.segmentId)
                              }
                              className="inline-flex items-center gap-1 font-medium text-pf-muted hover:text-pf-primary"
                            >
                              <FileSearch aria-hidden="true" className="h-3 w-3" />
                              Source tab
                            </button>
                          )}
                        </div>
                      </div>
                      {issue.evidenceText && (
                        <blockquote className="border-l-2 border-indigo-300 bg-slate-50 px-2 py-1 font-mono text-[11px] whitespace-pre-wrap wrap-break-word text-pf-text">
                          {issue.evidenceText}
                        </blockquote>
                      )}
                      {excerptExpanded && sourceDisplay.excerptPreview && (
                        <p className="rounded bg-slate-50 p-2 text-[11px] leading-4.5 whitespace-pre-wrap wrap-break-word text-pf-muted">
                          {sourceDisplay.excerptPreview}
                        </p>
                      )}
                    </div>
                  )}

                  {reviewEnabled && reviewState && (
                    <div className="space-y-2 rounded-md border border-pf-border/80 bg-white/95 p-2.5">
                      <label
                        htmlFor={`finding-note-${reviewState.findingKey}`}
                        className="block font-medium text-pf-text"
                      >
                        {isBlocking
                          ? "Educator resolution note (required for confirmation)"
                          : "Educator review note (optional)"}
                      </label>
                      <input
                        id={`finding-note-${reviewState.findingKey}`}
                        type="text"
                        value={currentNoteValue}
                        disabled={reviewDisabled}
                        maxLength={EXAM_BLUEPRINT_DRAFT_LIMITS.maxReviewNoteLength}
                        placeholder={
                          isBlocking
                            ? "e.g. Verified marks against page 2 and updated Q2 to 10 marks"
                            : "e.g. Checked printed total against section requirements"
                        }
                        onChange={(event) => {
                          const value = event.target.value;
                          if (onChangePendingReviewNote) {
                            onChangePendingReviewNote(reviewState.findingKey, value);
                          } else {
                            setLocalNoteDrafts((prev) => ({
                              ...prev,
                              [reviewState.findingKey]: value,
                            }));
                          }
                          if (noteErrors[reviewState.findingKey]) {
                            setNoteErrors((prev) => {
                              const next = { ...prev };
                              delete next[reviewState.findingKey];
                              return next;
                            });
                          }
                        }}
                        className="w-full rounded-md border border-pf-border bg-white px-2.5 py-1.5 text-xs text-pf-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-pf-primary disabled:bg-slate-100"
                      />
                      {Object.hasOwn(noteDrafts, reviewState.findingKey) &&
                        noteDrafts[reviewState.findingKey] !==
                          (reviewState.decision?.note ?? "") && (
                          <p className="text-[11px] font-medium text-amber-900">
                            Pending note text (not recorded yet). Click{" "}
                            {isBlocking
                              ? reviewState.decision
                                ? "Update resolution"
                                : "Mark resolved"
                              : "Acknowledge or Mark resolved"}{" "}
                            to record it.
                          </p>
                        )}
                      {noteError && (
                        <p role="alert" className="text-[11px] font-medium text-pf-error">
                          {noteError}
                        </p>
                      )}
                      {reviewState.isOutdated && (
                        <p className="text-[11px] font-medium text-amber-900">
                          The targeted section or question changed after your previous decision.
                          Re-verify to confirm this decision still applies.
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isBlocking ? (
                          <Button
                            type="button"
                            size="sm"
                            variant={reviewState.isOutdated ? "primary" : "secondary"}
                            disabled={reviewDisabled}
                            onClick={() =>
                              applyDecision(
                                reviewState.findingKey,
                                issue,
                                "resolved",
                                reviewState.currentFingerprint,
                                reviewState.decision?.note ?? "",
                              )
                            }
                          >
                            {reviewState.isOutdated ? (
                              <>
                                <RefreshCw aria-hidden="true" className="h-3 w-3" />
                                Re-verify resolution
                              </>
                            ) : reviewState.decision ? (
                              "Update resolution"
                            ) : (
                              "Mark resolved"
                            )}
                          </Button>
                        ) : (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={reviewDisabled}
                              onClick={() =>
                                applyDecision(
                                  reviewState.findingKey,
                                  issue,
                                  "acknowledged",
                                  reviewState.currentFingerprint,
                                  reviewState.decision?.note ?? "",
                                )
                              }
                            >
                              {reviewState.isOutdated ? "Re-acknowledge" : "Acknowledge"}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={reviewDisabled}
                              onClick={() =>
                                applyDecision(
                                  reviewState.findingKey,
                                  issue,
                                  "resolved",
                                  reviewState.currentFingerprint,
                                  reviewState.decision?.note ?? "",
                                )
                              }
                            >
                              Mark resolved
                            </Button>
                          </>
                        )}
                        {reviewState.decision && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={reviewDisabled}
                            onClick={() => {
                              onClearReviewDecision(reviewState.findingKey);
                              if (!onChangePendingReviewNote) {
                                setLocalNoteDrafts((prev) => {
                                  const next = { ...prev };
                                  delete next[reviewState.findingKey];
                                  return next;
                                });
                              }
                            }}
                          >
                            Reopen
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {source && (source.warnings.length > 0 || unresolvedVisualCount > 0) && (
        <Card className="space-y-2.5 p-4" role="region" aria-label="Source document warnings">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-pf-text">Source ingestion warnings</h2>
            <Badge variant="warning">{source.warnings.length}</Badge>
          </div>
          {source.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-4 text-xs text-pf-text">
              {source.warnings.map((warning, index) => {
                const loc = formatSourceLocator(warning.locator);
                return (
                  <li key={index}>
                    {loc && <strong>{loc} · </strong>}
                    <span>{warning.message}</span>{" "}
                    <code className="font-mono text-[11px] text-pf-muted">({warning.code})</code>
                  </li>
                );
              })}
            </ul>
          )}
          {unresolvedVisualCount > 0 && (
            <p className="text-xs text-pf-muted">
              {unresolvedVisualCount} unresolved visual{" "}
              {unresolvedVisualCount === 1 ? "item remains" : "items remain"} in this source
              snapshot.
            </p>
          )}
          <Button variant="secondary" size="sm" onClick={() => onInspectSourceSegment(undefined)}>
            Inspect full source evidence
          </Button>
        </Card>
      )}
    </div>
  );
}
