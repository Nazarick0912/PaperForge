import {
  formatMarkUnits,
  type ExamBlueprintCandidate,
  type SourceDocument,
} from "@paperforge/shared";
import { AlertTriangle, CheckCircle2, FileText, ShieldAlert } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Card } from "../../components/ui/Card";
import {
  formatMarksLabel,
  formatStatedBasis,
  normalizeId,
  type BlueprintWorkingDraft,
  type DraftItem,
  type DraftSubItem,
  type WorkingDraftEvaluation,
} from "./blueprint-draft";

export interface BlueprintPreviewProps {
  readonly draft: BlueprintWorkingDraft;
  readonly candidate: ExamBlueprintCandidate;
  readonly source: SourceDocument | undefined;
  readonly evaluation: WorkingDraftEvaluation;
  readonly savedRevision?: number;
  readonly hasUnsavedChanges?: boolean;
  readonly isCurrentRevisionConfirmed?: boolean;
}

export function BlueprintPreview({
  draft,
  candidate,
  source,
  evaluation,
  savedRevision,
  hasUnsavedChanges = false,
  isCurrentRevisionConfirmed = false,
}: BlueprintPreviewProps) {
  const {
    marks,
    marksByNodeId,
    marksBySectionId,
    labelsById,
    canonicalMarks,
    isStructurallyValid,
  } = evaluation;
  const blockingCount = candidate.extractionIssues.filter((i) => i.severity === "blocking").length;
  const warningCount = candidate.extractionIssues.length - blockingCount;

  const originalInstructionsBySectionId = new Map<string, string>();
  for (const candidateSection of candidate.sections) {
    const trimmed = candidateSection.instructions?.trim();
    if (trimmed) {
      originalInstructionsBySectionId.set(normalizeId(candidateSection.id), trimmed);
    }
  }

  const renderNodeMarks = (nodeId: string) => {
    const entry = marksByNodeId.get(normalizeId(nodeId));
    if (entry?.marks.status === "exact") {
      return (
        <span className="font-mono text-xs font-semibold text-pf-text tabular-nums">
          [{formatMarksLabel(entry.marks.marksHundredths)}]
        </span>
      );
    }
    return (
      <span className="font-mono text-xs font-medium text-pf-warning">[marks indeterminate]</span>
    );
  };

  const renderSubItem = (item: DraftSubItem) => {
    const label = labelsById.get(normalizeId(item.id))?.shortLabel ?? "";
    if (item.kind === "question") {
      return (
        <li
          key={item.id}
          className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border border-pf-border/70 bg-pf-surface px-3 py-2 text-sm"
        >
          <div className="space-y-0.5">
            <span className="font-medium text-pf-text">{label}</span>
            <div className="flex flex-wrap gap-1.5 text-xs text-pf-muted">
              {item.cognitiveLevel && <span>Bloom&apos;s: {item.cognitiveLevel}</span>}
              {item.difficulty && <span>Difficulty: {item.difficulty}</span>}
              {item.guidance.trim() && <span>Note: {item.guidance.trim()}</span>}
            </div>
          </div>
          {renderNodeMarks(item.id)}
        </li>
      );
    }

    return (
      <li key={item.id} className="space-y-2 rounded-md border border-pf-border bg-slate-50/60 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <div>
            <span className="font-semibold text-pf-text">{label}</span>
            <span className="ml-2 text-xs text-pf-muted">Subgroup (derived subtotal)</span>
            {item.guidance.trim() && (
              <p className="mt-0.5 text-xs text-pf-muted">{item.guidance.trim()}</p>
            )}
          </div>
          {renderNodeMarks(item.id)}
        </div>
        {item.children.length === 0 ? (
          <p className="pl-3 text-xs text-pf-warning">No sub-parts in this subgroup.</p>
        ) : (
          <ul className="space-y-1.5 pl-4">
            {item.children.map((leaf) => {
              const leafLabel = labelsById.get(normalizeId(leaf.id))?.shortLabel ?? "";
              return (
                <li
                  key={leaf.id}
                  className="flex flex-wrap items-baseline justify-between gap-2 rounded border border-pf-border/60 bg-white px-3 py-1.5 text-sm"
                >
                  <div>
                    <span className="font-medium text-pf-text">{leafLabel}</span>
                    {(leaf.cognitiveLevel || leaf.difficulty || leaf.guidance.trim()) && (
                      <span className="ml-2 text-xs text-pf-muted">
                        {[
                          leaf.cognitiveLevel ? `Bloom's: ${leaf.cognitiveLevel}` : undefined,
                          leaf.difficulty ? `Difficulty: ${leaf.difficulty}` : undefined,
                          leaf.guidance.trim() ? leaf.guidance.trim() : undefined,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                  </div>
                  {renderNodeMarks(leaf.id)}
                </li>
              );
            })}
          </ul>
        )}
      </li>
    );
  };

  const renderTopItem = (item: DraftItem) => {
    const label = labelsById.get(normalizeId(item.id))?.shortLabel ?? "";
    if (item.kind === "question") {
      return (
        <li
          key={item.id}
          className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-pf-border bg-pf-surface px-4 py-2.5 text-sm"
        >
          <div className="space-y-0.5">
            <span className="font-semibold text-pf-text">{label}</span>
            <span className="ml-2 text-xs text-pf-muted">Graded question slot</span>
            {(item.cognitiveLevel || item.difficulty || item.guidance.trim()) && (
              <p className="text-xs text-pf-muted">
                {[
                  item.cognitiveLevel ? `Bloom's: ${item.cognitiveLevel}` : undefined,
                  item.difficulty ? `Difficulty: ${item.difficulty}` : undefined,
                  item.guidance.trim() ? `Note: ${item.guidance.trim()}` : undefined,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
          {renderNodeMarks(item.id)}
        </li>
      );
    }

    return (
      <li
        key={item.id}
        className="space-y-2.5 rounded-lg border border-pf-border border-l-4 border-l-indigo-300 bg-slate-50/40 p-3.5"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <div>
            <span className="font-semibold text-pf-text">{label}</span>
            <span className="ml-2 text-xs text-pf-muted">Question group (derived subtotal)</span>
            {item.guidance.trim() && (
              <p className="mt-0.5 text-xs text-pf-muted">{item.guidance.trim()}</p>
            )}
          </div>
          {renderNodeMarks(item.id)}
        </div>
        {item.children.length === 0 ? (
          <p className="pl-3 text-xs text-pf-warning">No subquestions in this group.</p>
        ) : (
          <ul className="space-y-2 pl-4">{item.children.map(renderSubItem)}</ul>
        )}
      </li>
    );
  };

  const offeredText = canonicalMarks
    ? formatMarksLabel(canonicalMarks.offeredMarksHundredths)
    : marks.offered.status === "exact"
      ? formatMarksLabel(marks.offered.marksHundredths)
      : "Indeterminate";

  const requiredText = canonicalMarks
    ? formatMarksLabel(canonicalMarks.requiredMarksHundredths)
    : marks.required.status === "exact"
      ? formatMarksLabel(marks.required.marksHundredths)
      : "Indeterminate";

  return (
    <div className="space-y-4">
      <div
        role="note"
        className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-300 bg-pf-warning-soft p-4 text-sm text-amber-950"
      >
        <div className="flex items-start gap-2.5">
          {blockingCount > 0 ? (
            <ShieldAlert aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-pf-error" />
          ) : (
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-pf-warning" />
          )}
          <div className="space-y-0.5">
            <p className="font-semibold">
              {savedRevision !== undefined
                ? isCurrentRevisionConfirmed && !hasUnsavedChanges
                  ? `Saved working-draft preview (Rev ${savedRevision} · confirmed snapshot persisted)`
                  : hasUnsavedChanges
                    ? `Working-draft preview (Rev ${savedRevision} · unsaved local edits)`
                    : `Saved working-draft preview (Rev ${savedRevision} · unconfirmed)`
                : "Unconfirmed working-draft preview — not saved to persistence"}
            </p>
            <p className="text-xs leading-5">
              {savedRevision !== undefined
                ? "This preview reflects your current working draft (not a generated exam or printable A4 paper). Save any pending changes and confirm the blueprint when all structural and review checks pass."
                : "This preview reflects your in-session blueprint structure only (not a generated exam or printable A4 paper). Durable saving, confirmation, and exam generation are planned for PF-06.4."}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={isStructurallyValid ? "success" : "warning"}>
            {isStructurallyValid ? (
              <>
                <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                Schema-valid shape
              </>
            ) : (
              `${evaluation.draftIssues.length} draft issues`
            )}
          </Badge>
          {blockingCount > 0 && <Badge variant="error">{blockingCount} blocking findings</Badge>}
          {warningCount > 0 && <Badge variant="warning">{warningCount} warnings</Badge>}
        </div>
      </div>

      <Card
        className="mx-auto max-w-4xl space-y-6 p-6 sm:p-8"
        role="region"
        aria-label="Blueprint structure preview"
      >
        <header className="space-y-3 border-b border-pf-border pb-5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-pf-muted">
            <FileText aria-hidden="true" className="h-4 w-4 text-pf-primary" />
            <span>Examination Blueprint Structure</span>
            <span>·</span>
            <span>Offline extraction</span>
            {source && (
              <>
                <span>·</span>
                <span>Source: {source.fileName}</span>
              </>
            )}
          </div>
          <h2 className="text-xl font-semibold tracking-tight text-pf-text">
            {draft.title.trim() || (
              <span className="italic text-pf-muted">Untitled examination blueprint</span>
            )}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="neutral">Offered: {offeredText}</Badge>
            <Badge variant={requiredText === "Indeterminate" ? "warning" : "primary"}>
              Required: {requiredText}
            </Badge>
            {draft.targetDifficulty && (
              <Badge variant="neutral">Target difficulty: {draft.targetDifficulty}</Badge>
            )}
            <Badge variant="neutral">
              {evaluation.counts.sections}{" "}
              {evaluation.counts.sections === 1 ? "section" : "sections"} ·{" "}
              {evaluation.counts.leaves} graded {evaluation.counts.leaves === 1 ? "leaf" : "leaves"}
            </Badge>
          </div>
          {draft.statedTotals && draft.statedTotals.length > 0 && (
            <p className="text-xs text-pf-muted">
              Original printed paper totals:{" "}
              {draft.statedTotals
                .map((t) => `${formatMarkUnits(t.marksHundredths)} (${formatStatedBasis(t.basis)})`)
                .join(", ")}
            </p>
          )}
          <p className="text-xs text-pf-muted">
            Display labels (Q1, Q1(a), Q1(a)(i)) are derived dynamically from current order over
            stable entity identifiers.
          </p>
        </header>

        {draft.sections.length === 0 ? (
          <p className="text-sm text-pf-muted">No sections are currently in this working draft.</p>
        ) : (
          <div className="space-y-6">
            {draft.sections.map((section, index) => {
              const secKey = normalizeId(section.id);
              const secMarks = marksBySectionId.get(secKey)!;
              const evaluatedPolicy = evaluation.sectionPoliciesById.get(secKey)!;
              const originalInstructions = originalInstructionsBySectionId.get(secKey);
              const draftInstructions = section.instructions.trim() || undefined;
              const showEditedDraftInstructions =
                draftInstructions !== undefined && draftInstructions !== originalInstructions;
              const policyDescription =
                evaluatedPolicy.status === "valid"
                  ? evaluatedPolicy.mode === "all"
                    ? "Compulsory — answer all questions"
                    : `Optional — answer any ${evaluatedPolicy.requiredCount} of ${evaluatedPolicy.itemCount}`
                  : "Answering policy unresolved";

              return (
                <section key={section.id} className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-pf-border/80 pb-2">
                    <div>
                      <h3 className="text-base font-semibold text-pf-text">
                        {section.title.trim() || `Section ${index + 1}`}
                      </h3>
                      <p className="text-xs text-pf-muted">
                        <span
                          className={
                            evaluatedPolicy.status === "unresolved"
                              ? "font-medium text-pf-warning"
                              : undefined
                          }
                        >
                          {policyDescription}
                        </span>
                        {section.targetDifficulty
                          ? ` · Difficulty: ${section.targetDifficulty}`
                          : ""}
                      </p>
                    </div>
                    <div className="text-right text-xs tabular-nums">
                      <p className="font-medium text-pf-text">
                        Offered:{" "}
                        {secMarks.offered.status === "exact"
                          ? formatMarksLabel(secMarks.offered.marksHundredths)
                          : "Indeterminate"}
                      </p>
                      <p
                        className={
                          secMarks.required.status === "exact"
                            ? "font-semibold text-pf-primary"
                            : "font-medium text-pf-warning"
                        }
                      >
                        Required:{" "}
                        {secMarks.required.status === "exact"
                          ? formatMarksLabel(secMarks.required.marksHundredths)
                          : "Indeterminate"}
                      </p>
                    </div>
                  </div>

                  {evaluatedPolicy.status === "unresolved" && (
                    <div
                      role="note"
                      className="space-y-1 rounded-md border border-amber-200 bg-pf-warning-soft/80 px-3 py-2 text-xs text-amber-950"
                    >
                      <p className="font-semibold">
                        Policy requires review — required marks remain indeterminate.
                      </p>
                      {evaluatedPolicy.issues.length > 0 && (
                        <ul className="list-disc space-y-0.5 pl-4">
                          {evaluatedPolicy.issues.map((issue) => (
                            <li key={issue.id}>{issue.message}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {evaluatedPolicy.status === "valid" && draftInstructions && (
                    <p className="rounded-md bg-slate-50 px-3 py-2 text-xs italic text-pf-text">
                      {draftInstructions}
                    </p>
                  )}

                  {evaluatedPolicy.status === "unresolved" &&
                    (originalInstructions !== undefined || showEditedDraftInstructions) && (
                      <div className="space-y-2">
                        {originalInstructions !== undefined && (
                          <div className="rounded-md border border-pf-border/70 bg-slate-50 px-3 py-2 text-xs text-pf-text">
                            <p className="mb-0.5 font-medium text-pf-muted">
                              Original section instructions (for review)
                            </p>
                            <p className="italic">{originalInstructions}</p>
                          </div>
                        )}
                        {showEditedDraftInstructions && (
                          <div className="rounded-md border border-indigo-200/80 bg-pf-surface px-3 py-2 text-xs text-pf-text">
                            <p className="mb-0.5 font-medium text-pf-primary">
                              Working-draft section instructions (edited)
                            </p>
                            <p className="italic">{draftInstructions}</p>
                          </div>
                        )}
                      </div>
                    )}

                  {section.items.length === 0 ? (
                    <p className="text-xs text-pf-warning">No questions in this section.</p>
                  ) : (
                    <ul className="space-y-2">{section.items.map(renderTopItem)}</ul>
                  )}
                </section>
              );
            })}
          </div>
        )}

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-pf-border pt-4 text-xs text-pf-muted">
          <span>Blueprint ID: {draft.id}</span>
          <span>
            {savedRevision !== undefined
              ? `Saved working draft · Revision ${savedRevision}${hasUnsavedChanges ? " (unsaved edits)" : ""}`
              : "PF-06.3 working draft · not confirmed or persisted"}
          </span>
        </footer>
      </Card>
    </div>
  );
}
