import type {
  ExamBlueprintCandidate,
  ExamBlueprintExtractionIssue,
  SourceDocument,
} from "@paperforge/shared";
import { AlertCircle, AlertTriangle, CheckCircle2, FileSearch, Info } from "lucide-react";
import { useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import {
  ISSUE_CODE_METADATA,
  formatSourceLocator,
  normalizeId,
  resolveSourceReferenceDisplay,
  type EntityLabelInfo,
  type WorkingDraftEvaluation,
} from "./blueprint-draft";

export type FindingsSeverityFilter = "all" | "blocking" | "warning";

export interface BlueprintFindingsPanelProps {
  readonly candidate: ExamBlueprintCandidate;
  readonly source: SourceDocument | undefined;
  readonly originalLabelsById: ReadonlyMap<string, EntityLabelInfo>;
  readonly evaluation: WorkingDraftEvaluation;
  readonly entityFilterId: string | null;
  readonly onClearEntityFilter: () => void;
  readonly onFocusEntity: (entityId: string) => void;
  readonly onInspectSourceSegment: (segmentId?: string) => void;
}

export function BlueprintFindingsPanel({
  candidate,
  source,
  originalLabelsById,
  evaluation,
  entityFilterId,
  onClearEntityFilter,
  onFocusEntity,
  onInspectSourceSegment,
}: BlueprintFindingsPanelProps) {
  const [severityFilter, setSeverityFilter] = useState<FindingsSeverityFilter>("all");
  const [expandedSegmentKeys, setExpandedSegmentKeys] = useState<ReadonlySet<string>>(new Set());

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
              <code className="font-mono">ExamBlueprint</code> schema and exact mark rules. It
              remains <strong>unconfirmed and unsaved</strong> until PF-06.4.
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
            Historical snapshot recorded during offline extraction, distinct from the live
            working-draft checks above. Findings remain visible and cannot be silently dismissed
            here; final confirmation eligibility is enforced in PF-06.4.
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
            sections, policies, and marks against the original source before future confirmation.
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

              return (
                <li
                  key={excerptKey}
                  className={[
                    "space-y-2 rounded-lg border p-3 text-xs",
                    isBlocking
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
                      <Badge variant="primary">Draft edited · finding open</Badge>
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
                              {excerptExpanded ? "Hide segment" : "Show segment"}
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
