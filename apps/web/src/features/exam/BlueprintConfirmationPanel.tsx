import {
  formatMarkUnits,
  type ConfirmedExamBlueprintSummary,
  type ExamBlueprintConfirmationEligibility,
} from "@paperforge/shared";
import { AlertCircle, CheckCircle2, Lock, RefreshCw, Save, ShieldCheck } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";

export interface StaleConfirmationInfo {
  readonly latestRevision: number;
  readonly latestConfirmedRevision?: number;
}

export interface BlueprintConfirmationPanelProps {
  readonly revision: number;
  readonly hasUnsavedChanges: boolean;
  readonly hasUnsavedDraftOrDecisionChanges?: boolean;
  readonly pendingReviewNoteCount?: number;
  readonly eligibility: ExamBlueprintConfirmationEligibility;
  readonly confirmations: readonly ConfirmedExamBlueprintSummary[];
  readonly staleRevisionInfo?: StaleConfirmationInfo | null;
  readonly loading?: boolean;
  readonly saving: boolean;
  readonly confirming: boolean;
  readonly confirmError: string;
  readonly onSaveDraft: () => void;
  readonly onConfirmBlueprint: () => void;
  readonly onReloadLatestRevision?: () => void;
  readonly onInspectConfirmation: (blueprintId: string) => void;
  readonly onFocusEntity: (entityId: string) => void;
}

export function BlueprintConfirmationPanel({
  revision,
  hasUnsavedChanges,
  hasUnsavedDraftOrDecisionChanges = hasUnsavedChanges,
  pendingReviewNoteCount = 0,
  eligibility,
  confirmations,
  staleRevisionInfo = null,
  loading = false,
  saving,
  confirming,
  confirmError,
  onSaveDraft,
  onConfirmBlueprint,
  onReloadLatestRevision,
  onInspectConfirmation,
  onFocusEntity,
}: BlueprintConfirmationPanelProps) {
  const isStale = staleRevisionInfo !== null;
  // Confirmed status is strictly revision-bound: only show this revision as confirmed when
  // the workspace is not stale and an authoritative confirmation record exists for this exact revision.
  const isThisRevisionConfirmed =
    !isStale &&
    eligibility.isCurrentRevisionConfirmed &&
    confirmations.some((item) => item.draftRevision === revision);
  const latestConfirmation = confirmations[0];

  const canConfirm =
    !isStale &&
    !hasUnsavedChanges &&
    !loading &&
    !saving &&
    !confirming &&
    eligibility.eligible &&
    !isThisRevisionConfirmed;

  return (
    <Card className="space-y-3 p-4" role="region" aria-label="Blueprint confirmation eligibility">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck aria-hidden="true" className="h-4 w-4 text-pf-primary" />
          <h2 className="text-sm font-semibold text-pf-text">Confirmation readiness</h2>
        </div>
        {isStale ? (
          <Badge variant="warning">
            Outdated · Rev {revision} (Rev {staleRevisionInfo.latestRevision} saved)
          </Badge>
        ) : isThisRevisionConfirmed ? (
          <Badge variant="success">
            <Lock aria-hidden="true" className="h-3 w-3" />
            Rev {revision} confirmed
          </Badge>
        ) : hasUnsavedChanges ? (
          <Badge variant="warning">Unsaved changes</Badge>
        ) : eligibility.eligible ? (
          <Badge variant="success">Eligible to confirm</Badge>
        ) : (
          <Badge variant="error">
            {eligibility.blockers.length}{" "}
            {eligibility.blockers.length === 1 ? "blocker" : "blockers"}
          </Badge>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-2 rounded-lg border border-pf-border/80 bg-pf-bg/50 p-2.5 text-xs">
        <div>
          <dt className="text-pf-muted">Structure &amp; policy</dt>
          <dd
            className={
              eligibility.structuralValid
                ? "font-semibold text-pf-success"
                : "font-semibold text-pf-warning"
            }
          >
            {eligibility.structuralValid ? "Valid canonical shape" : "Needs fixes"}
          </dd>
        </div>
        <div>
          <dt className="text-pf-muted">Required marks</dt>
          <dd
            className={
              eligibility.marksDeterminate && eligibility.requiredMarksHundredths !== null
                ? "font-semibold text-pf-text tabular-nums"
                : "font-semibold text-pf-warning"
            }
          >
            {eligibility.marksDeterminate && eligibility.requiredMarksHundredths !== null
              ? `${formatMarkUnits(eligibility.requiredMarksHundredths)} marks`
              : "Indeterminate"}
          </dd>
        </div>
        <div>
          <dt className="text-pf-muted">Blocking findings</dt>
          <dd className="font-semibold text-pf-text tabular-nums">
            {eligibility.resolvedBlockingCount} / {eligibility.mandatoryBlockingCount} resolved
            {eligibility.outdatedBlockingCount > 0
              ? ` (${eligibility.outdatedBlockingCount} outdated)`
              : ""}
          </dd>
        </div>
        <div>
          <dt className="text-pf-muted">Warnings reviewed</dt>
          <dd className="font-semibold text-pf-text tabular-nums">
            {eligibility.reviewedWarningCount} / {eligibility.warningCount}
          </dd>
        </div>
      </dl>

      {isStale && (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-amber-300 bg-pf-warning-soft px-3 py-2.5 text-xs text-amber-950"
        >
          <p className="font-semibold">
            Newer saved revision exists (Revision {staleRevisionInfo.latestRevision})
          </p>
          <p>
            This workspace is still showing Revision {revision}.
            {staleRevisionInfo.latestConfirmedRevision !== undefined
              ? ` Revision ${staleRevisionInfo.latestConfirmedRevision} has already been confirmed.`
              : ""}{" "}
            Reload Revision {staleRevisionInfo.latestRevision} to inspect the latest saved draft and
            confirmation history before taking further action.
          </p>
          {onReloadLatestRevision && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading || saving || confirming}
              onClick={onReloadLatestRevision}
            >
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
              Reload latest revision (Rev {staleRevisionInfo.latestRevision})
            </Button>
          )}
        </div>
      )}

      {!isStale && hasUnsavedChanges && (
        <div
          role="status"
          className="flex items-start justify-between gap-2 rounded-lg border border-amber-200 bg-pf-warning-soft px-3 py-2 text-xs text-amber-950"
        >
          <span>
            {pendingReviewNoteCount > 0 && !hasUnsavedDraftOrDecisionChanges
              ? `${pendingReviewNoteCount} unrecorded review ${pendingReviewNoteCount === 1 ? "note edit is" : "note edits are"} pending. Record ${pendingReviewNoteCount === 1 ? "it" : "them"} with Acknowledge, Mark resolved, or Update resolution (or revert unsaved changes) before confirming.`
              : pendingReviewNoteCount > 0
                ? `Save your recorded edits before confirming. ${pendingReviewNoteCount} unrecorded review ${pendingReviewNoteCount === 1 ? "note is" : "notes are"} not included until you click Acknowledge, Mark resolved, or Update resolution.`
                : "Save your latest edits and review decisions before confirming. Confirmation always validates the exact saved revision on the backend."}
          </span>
          {hasUnsavedDraftOrDecisionChanges && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading || saving || confirming}
              onClick={onSaveDraft}
            >
              <Save aria-hidden="true" className="h-3.5 w-3.5" />
              {saving ? "Saving…" : "Save draft"}
            </Button>
          )}
        </div>
      )}

      {!isStale && !hasUnsavedChanges && eligibility.blockers.length > 0 && (
        <ul className="space-y-1.5 text-xs" aria-label="Confirmation blockers">
          {eligibility.blockers.map((blocker, idx) => (
            <li
              key={`${blocker.code}-${blocker.findingKey ?? blocker.targetId ?? idx}`}
              className="flex items-start gap-2 rounded-lg border border-red-200 bg-pf-error-soft/70 px-2.5 py-2 text-red-950"
            >
              <AlertCircle
                aria-hidden="true"
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pf-error"
              />
              <div className="min-w-0 flex-1">
                {blocker.targetId ? (
                  <button
                    type="button"
                    onClick={() => onFocusEntity(blocker.targetId!)}
                    className="text-left hover:underline"
                  >
                    {blocker.message}
                  </button>
                ) : (
                  <span>{blocker.message}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {confirmError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-300 bg-pf-error-soft px-3 py-2 text-xs text-pf-error"
        >
          <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{confirmError}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={!canConfirm}
          onClick={onConfirmBlueprint}
        >
          <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
          {confirming
            ? "Confirming blueprint…"
            : isStale
              ? `Reload Rev ${staleRevisionInfo.latestRevision} to confirm`
              : isThisRevisionConfirmed
                ? `Revision ${revision} already confirmed`
                : `Confirm blueprint (Rev ${revision})`}
        </Button>

        {!isStale && latestConfirmation && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading || confirming}
            onClick={() => onInspectConfirmation(latestConfirmation.blueprintId)}
          >
            <Lock aria-hidden="true" className="h-3.5 w-3.5" />
            View confirmed snapshot (Rev {latestConfirmation.draftRevision})
          </Button>
        )}
      </div>
    </Card>
  );
}
