import {
  formatMarkUnits,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateMarksIndeterminateReason,
} from "@paperforge/shared";
import { AlertTriangle, CheckCircle2, Layers, ShieldAlert } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Card } from "../../components/ui/Card";
import {
  formatAssignedHundredths,
  formatIndeterminateReasons,
  formatStatedBasis,
  normalizeId,
  type BlueprintWorkingDraft,
  type WorkingDraftEvaluation,
} from "./blueprint-draft";

function formatReasonsWithInvalidState(
  reasons: readonly ExamBlueprintCandidateMarksIndeterminateReason[],
  hasInvalid: boolean,
  hasMissing: boolean,
): string {
  const mapped: ExamBlueprintCandidateMarksIndeterminateReason[] = [];
  for (const reason of reasons) {
    if (reason === "missing-marks") {
      if (hasMissing) mapped.push("missing-marks");
      if (hasInvalid && !mapped.includes("invalid-marks")) mapped.push("invalid-marks");
    } else if (!mapped.includes(reason)) {
      mapped.push(reason);
    }
  }
  return formatIndeterminateReasons(mapped.length > 0 ? mapped : reasons);
}

export interface BlueprintMarksSummaryProps {
  readonly draft: BlueprintWorkingDraft;
  readonly candidate: ExamBlueprintCandidate;
  readonly evaluation: WorkingDraftEvaluation;
  readonly onFocusEntity: (entityId: string) => void;
  readonly statusSubtitle?: string;
}

export function BlueprintMarksSummary({
  draft,
  candidate,
  evaluation,
  onFocusEntity,
  statusSubtitle,
}: BlueprintMarksSummaryProps) {
  const { marks, counts, draftIssues, canonicalMarks, isStructurallyValid } = evaluation;
  const blockingCount = candidate.extractionIssues.filter(
    (issue) => issue.severity === "blocking",
  ).length;
  const warningCount = candidate.extractionIssues.length - blockingCount;

  let invalidLeafCount = 0;
  let missingLeafCount = 0;
  for (const state of evaluation.leafMarkStates.values()) {
    if (state.kind === "invalid") invalidLeafCount += 1;
    else if (state.kind === "missing") missingLeafCount += 1;
  }

  const displayedOffered =
    canonicalMarks !== undefined
      ? formatMarkUnits(canonicalMarks.offeredMarksHundredths)
      : marks.offered.status === "exact"
        ? formatMarkUnits(marks.offered.marksHundredths)
        : null;

  const displayedRequired =
    canonicalMarks !== undefined
      ? formatMarkUnits(canonicalMarks.requiredMarksHundredths)
      : marks.required.status === "exact"
        ? formatMarkUnits(marks.required.marksHundredths)
        : null;

  const paperChecks = evaluation.statedTotalChecksByOwnerId.get(normalizeId(draft.id)) ?? [];

  return (
    <section
      aria-label="Blueprint marks summary"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
    >
      <Card className="p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium tracking-wide text-pf-muted uppercase">Offered marks</p>
          {displayedOffered === null && <Badge variant="warning">Indeterminate</Badge>}
        </div>
        <p className="mt-1.5 text-2xl font-semibold tracking-tight text-pf-text tabular-nums">
          {displayedOffered ?? "Indeterminate"}
        </p>
        {marks.offered.status === "indeterminate" ? (
          <p className="mt-1 text-xs text-pf-muted">
            {formatReasonsWithInvalidState(
              marks.offered.reasons,
              invalidLeafCount > 0,
              missingLeafCount > 0,
            )}
            {marks.leafCount > 0 && (
              <>
                {" "}
                · {formatAssignedHundredths(marks.assignedMarksHundredths)} entered across{" "}
                {marks.leafCount - marks.missingLeafCount - marks.invalidLeafCount} of{" "}
                {marks.leafCount} leaves
              </>
            )}
          </p>
        ) : (
          <p className="mt-1 text-xs text-pf-muted">
            Sum of all {counts.leaves} graded {counts.leaves === 1 ? "leaf" : "leaves"} (exact
            hundredths)
          </p>
        )}
        {paperChecks
          .filter((check) => check.total.basis === "offered" || check.total.basis === "unknown")
          .map((check, idx) => (
            <p
              key={idx}
              className={`mt-1.5 text-xs ${check.status === "disagrees" ? "font-medium text-pf-error" : "text-pf-muted"}`}
            >
              Printed ({formatStatedBasis(check.total.basis)}):{" "}
              <span className="tabular-nums">{formatMarkUnits(check.total.marksHundredths)}</span>
            </p>
          ))}
      </Card>

      <Card className="p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium tracking-wide text-pf-muted uppercase">
            Required marks
          </p>
          {displayedRequired === null && <Badge variant="warning">Indeterminate</Badge>}
        </div>
        <p className="mt-1.5 text-2xl font-semibold tracking-tight text-pf-text tabular-nums">
          {displayedRequired ?? "Indeterminate"}
        </p>
        {marks.required.status === "indeterminate" ? (
          <p className="mt-1 text-xs text-pf-warning">
            {formatReasonsWithInvalidState(
              marks.required.reasons,
              invalidLeafCount > 0,
              missingLeafCount > 0,
            )}
          </p>
        ) : (
          <p className="mt-1 text-xs text-pf-muted">
            Candidate attempt total based on section policies
          </p>
        )}
        {paperChecks
          .filter((check) => check.total.basis === "required")
          .map((check, idx) => (
            <p
              key={idx}
              className={`mt-1.5 text-xs ${check.status === "disagrees" ? "font-medium text-pf-error" : "text-pf-muted"}`}
            >
              Printed (required):{" "}
              <span className="tabular-nums">{formatMarkUnits(check.total.marksHundredths)}</span>
            </p>
          ))}
      </Card>

      <Card className="p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium tracking-wide text-pf-muted uppercase">Structure</p>
          <Layers aria-hidden="true" className="h-4 w-4 text-pf-muted" />
        </div>
        <p className="mt-1.5 text-2xl font-semibold tracking-tight text-pf-text tabular-nums">
          {counts.sections} {counts.sections === 1 ? "section" : "sections"}
        </p>
        <p className="mt-1 text-xs text-pf-muted tabular-nums">
          {counts.topLevelItems} top-level · {counts.groups}{" "}
          {counts.groups === 1 ? "group" : "groups"} · {counts.leaves} graded{" "}
          {counts.leaves === 1 ? "leaf" : "leaves"}
        </p>
        <p className="mt-1.5 text-xs text-pf-muted">Max depth: 3 levels · leaf-only marks</p>
      </Card>

      <Card className="p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium tracking-wide text-pf-muted uppercase">
            Review &amp; draft status
          </p>
          {blockingCount > 0 ? (
            <ShieldAlert aria-hidden="true" className="h-4 w-4 text-pf-error" />
          ) : isStructurallyValid ? (
            <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-pf-success" />
          ) : (
            <AlertTriangle aria-hidden="true" className="h-4 w-4 text-pf-warning" />
          )}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Badge variant={blockingCount > 0 ? "error" : "neutral"}>{blockingCount} blocking</Badge>
          <Badge variant={warningCount > 0 ? "warning" : "neutral"}>
            {warningCount} {warningCount === 1 ? "warning" : "warnings"}
          </Badge>
        </div>
        <p className="mt-2 text-xs text-pf-muted">
          {isStructurallyValid ? (
            <span className="font-medium text-pf-success">
              Working draft matches ExamBlueprint schema
            </span>
          ) : (
            <button
              type="button"
              onClick={() => {
                const first = draftIssues[0];
                if (first) onFocusEntity(first.targetId);
              }}
              className="text-left font-medium text-pf-warning underline decoration-amber-300 underline-offset-2 hover:text-amber-800"
            >
              {draftIssues.length} draft validation {draftIssues.length === 1 ? "issue" : "issues"}{" "}
              remaining
            </button>
          )}
        </p>
        <p className="mt-0.5 text-xs text-pf-muted">
          {statusSubtitle ?? "Unconfirmed · confirmation in PF-06.4"}
        </p>
      </Card>
    </section>
  );
}

export interface SectionTotalsCardProps {
  readonly draft: BlueprintWorkingDraft;
  readonly evaluation: WorkingDraftEvaluation;
  readonly onFocusEntity: (entityId: string) => void;
}

export function SectionTotalsCard({ draft, evaluation, onFocusEntity }: SectionTotalsCardProps) {
  const { marks, marksBySectionId, sectionPoliciesById, canonicalMarks } = evaluation;

  const renderPolicyShort = (section: BlueprintWorkingDraft["sections"][number]) => {
    const policy = sectionPoliciesById.get(normalizeId(section.id));
    if (!policy) return "Unset";
    if (policy.status === "valid") {
      return policy.mode === "all"
        ? "All"
        : `Choose ${policy.requiredCount} of ${policy.itemCount}`;
    }
    if (policy.mode === "unset") return "Unset";
    return (
      <span
        className="font-medium text-pf-warning"
        title={policy.issues.map((issue) => issue.message).join(" ")}
      >
        Unresolved
      </span>
    );
  };

  return (
    <Card className="p-4" role="region" aria-label="Section mark totals">
      <h2 className="text-sm font-semibold text-pf-text">Section totals</h2>
      {draft.sections.length === 0 ? (
        <p className="mt-2 text-xs text-pf-muted">No sections defined yet.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-pf-border text-pf-muted">
                <th scope="col" className="pb-2 pr-2 font-medium">
                  Section
                </th>
                <th scope="col" className="pb-2 pr-2 font-medium">
                  Policy
                </th>
                <th scope="col" className="pb-2 pr-2 text-right font-medium">
                  Offered
                </th>
                <th scope="col" className="pb-2 text-right font-medium">
                  Required
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-pf-border/60">
              {draft.sections.map((section, index) => {
                const secKey = normalizeId(section.id);
                const secMarks = marksBySectionId.get(secKey)!;
                const label = section.title.trim() || `Section ${index + 1}`;
                return (
                  <tr key={section.id} className="align-top">
                    <td className="py-2 pr-2">
                      <button
                        type="button"
                        onClick={() => onFocusEntity(section.id)}
                        className="text-left font-medium text-pf-text hover:text-pf-primary hover:underline"
                      >
                        {label}
                      </button>
                    </td>
                    <td className="py-2 pr-2 text-pf-muted">{renderPolicyShort(section)}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">
                      {secMarks.offered.status === "exact" ? (
                        <span className="font-medium text-pf-text">
                          {formatMarkUnits(secMarks.offered.marksHundredths)}
                        </span>
                      ) : (
                        <span className="text-pf-warning">Indet.</span>
                      )}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {secMarks.required.status === "exact" ? (
                        <span className="font-medium text-pf-text">
                          {formatMarkUnits(secMarks.required.marksHundredths)}
                        </span>
                      ) : (
                        <span className="text-pf-warning">Indet.</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-pf-border font-semibold text-pf-text">
                <td colSpan={2} className="pt-2 pr-2">
                  Paper total
                </td>
                <td className="pt-2 pr-2 text-right tabular-nums">
                  {canonicalMarks
                    ? formatMarkUnits(canonicalMarks.offeredMarksHundredths)
                    : marks.offered.status === "exact"
                      ? formatMarkUnits(marks.offered.marksHundredths)
                      : "Indet."}
                </td>
                <td className="pt-2 text-right tabular-nums">
                  {canonicalMarks
                    ? formatMarkUnits(canonicalMarks.requiredMarksHundredths)
                    : marks.required.status === "exact"
                      ? formatMarkUnits(marks.required.marksHundredths)
                      : "Indet."}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Card>
  );
}
