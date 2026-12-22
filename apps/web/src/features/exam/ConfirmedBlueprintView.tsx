import {
  calculateExamBlueprintMarks,
  computeExamBlueprintFindingContextFingerprint,
  formatMarkUnits,
  type ConfirmedExamBlueprintRecord,
  type ExamBlueprint,
  type ExamBlueprintItem,
  type ExamBlueprintSubItem,
  type ExamBlueprintWorkingDraft,
  type GenerateExamAssessmentResponse,
  type GeneratedExamAssessmentSummary,
  type SourceDocument,
} from "@paperforge/shared";
import { ArrowLeft, CheckCircle2, FileSearch, FileText, Lock, SquarePen } from "lucide-react";
import { useMemo, useState } from "react";
import { SourceInspection } from "../../components/sources/HybridEvidenceView";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import type { GenerationProvider } from "../../lib/api/use-generation-provider";
import { ExamGenerationPanel } from "./ExamGenerationPanel";
import {
  ISSUE_CODE_METADATA,
  computeDerivedLabels,
  formatMarksLabel,
  normalizeId,
} from "./blueprint-draft";

export interface ConfirmedBlueprintViewProps {
  readonly provider: GenerationProvider;
  readonly onRetryProvider: () => void;
  readonly confirmation: ConfirmedExamBlueprintRecord;
  readonly source?: SourceDocument;
  readonly generatedAssessments?: readonly GeneratedExamAssessmentSummary[];
  readonly onGeneratedAssessment?: (result: GenerateExamAssessmentResponse) => void;
  readonly onInspectAssessment?: (assessmentId: string) => void;
  readonly onResumeWorkingDraft: (draftId: string) => void;
  readonly onBackToWorkspace: () => void;
}

function blueprintToFingerprintDraft(
  blueprint: ExamBlueprint,
  draftId: string,
): ExamBlueprintWorkingDraft {
  return {
    id: draftId,
    title: blueprint.title,
    ...(blueprint.targetDifficulty !== undefined
      ? { targetDifficulty: blueprint.targetDifficulty }
      : {}),
    structuralSourceReferences: blueprint.structuralSourceReferences.map((ref) => ({ ...ref })),
    sections: blueprint.sections.map((section) => ({
      id: section.id,
      title: section.title,
      instructions: section.instructions ?? "",
      policyMode: section.answeringPolicy.mode,
      rawRequiredCount:
        section.answeringPolicy.mode === "choose"
          ? String(section.answeringPolicy.requiredCount)
          : "",
      ...(section.targetDifficulty !== undefined
        ? { targetDifficulty: section.targetDifficulty }
        : {}),
      items: section.items.map((item) => {
        if (item.kind === "question") {
          return {
            id: item.id,
            kind: "question" as const,
            rawMarks: formatMarkUnits(item.marksHundredths),
            ...(item.cognitiveLevel !== undefined ? { cognitiveLevel: item.cognitiveLevel } : {}),
            ...(item.difficulty !== undefined ? { difficulty: item.difficulty } : {}),
            guidance: item.guidance ?? "",
          };
        }
        return {
          id: item.id,
          kind: "group" as const,
          guidance: item.guidance ?? "",
          children: item.children.map((child) => {
            if (child.kind === "question") {
              return {
                id: child.id,
                kind: "question" as const,
                rawMarks: formatMarkUnits(child.marksHundredths),
                ...(child.cognitiveLevel !== undefined
                  ? { cognitiveLevel: child.cognitiveLevel }
                  : {}),
                ...(child.difficulty !== undefined ? { difficulty: child.difficulty } : {}),
                guidance: child.guidance ?? "",
              };
            }
            return {
              id: child.id,
              kind: "group" as const,
              guidance: child.guidance ?? "",
              children: child.children.map((leaf) => ({
                id: leaf.id,
                kind: "question" as const,
                rawMarks: formatMarkUnits(leaf.marksHundredths),
                ...(leaf.cognitiveLevel !== undefined
                  ? { cognitiveLevel: leaf.cognitiveLevel }
                  : {}),
                ...(leaf.difficulty !== undefined ? { difficulty: leaf.difficulty } : {}),
                guidance: leaf.guidance ?? "",
              })),
            };
          }),
        };
      }),
    })),
  };
}

export function ConfirmedBlueprintView({
  provider,
  onRetryProvider,
  confirmation,
  source,
  generatedAssessments = [],
  onGeneratedAssessment,
  onInspectAssessment,
  onResumeWorkingDraft,
  onBackToWorkspace,
}: ConfirmedBlueprintViewProps) {
  const [showSourceEvidence, setShowSourceEvidence] = useState(false);

  const { blueprint } = confirmation;
  const confirmedFingerprintDraft = useMemo(
    () => blueprintToFingerprintDraft(blueprint, confirmation.draftId),
    [blueprint, confirmation.draftId],
  );
  const marks = useMemo(() => calculateExamBlueprintMarks(blueprint), [blueprint]);
  const labelsById = useMemo(() => computeDerivedLabels(blueprint), [blueprint]);
  const nodeMarksById = useMemo(
    () => new Map(marks.nodes.map((entry) => [normalizeId(entry.nodeId), entry.marksHundredths])),
    [marks.nodes],
  );
  const sectionMarksById = useMemo(
    () => new Map(marks.sections.map((entry) => [normalizeId(entry.sectionId), entry])),
    [marks.sections],
  );

  const renderMarks = (nodeId: string) => {
    const value = nodeMarksById.get(normalizeId(nodeId));
    return (
      <span className="font-mono text-xs font-semibold text-pf-text tabular-nums">
        [{value !== undefined ? formatMarksLabel(value) : "—"}]
      </span>
    );
  };

  const renderSubItem = (item: ExamBlueprintSubItem) => {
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
              {item.guidance && <span>Note: {item.guidance}</span>}
            </div>
          </div>
          {renderMarks(item.id)}
        </li>
      );
    }

    return (
      <li key={item.id} className="space-y-2 rounded-md border border-pf-border bg-slate-50/60 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <div>
            <span className="font-semibold text-pf-text">{label}</span>
            <span className="ml-2 text-xs text-pf-muted">Subgroup (derived subtotal)</span>
            {item.guidance && <p className="mt-0.5 text-xs text-pf-muted">{item.guidance}</p>}
          </div>
          {renderMarks(item.id)}
        </div>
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
                  {(leaf.cognitiveLevel || leaf.difficulty || leaf.guidance) && (
                    <span className="ml-2 text-xs text-pf-muted">
                      {[
                        leaf.cognitiveLevel ? `Bloom's: ${leaf.cognitiveLevel}` : undefined,
                        leaf.difficulty ? `Difficulty: ${leaf.difficulty}` : undefined,
                        leaf.guidance,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </div>
                {renderMarks(leaf.id)}
              </li>
            );
          })}
        </ul>
      </li>
    );
  };

  const renderTopItem = (item: ExamBlueprintItem) => {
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
            {(item.cognitiveLevel || item.difficulty || item.guidance) && (
              <p className="text-xs text-pf-muted">
                {[
                  item.cognitiveLevel ? `Bloom's: ${item.cognitiveLevel}` : undefined,
                  item.difficulty ? `Difficulty: ${item.difficulty}` : undefined,
                  item.guidance ? `Note: ${item.guidance}` : undefined,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
          {renderMarks(item.id)}
        </li>
      );
    }

    return (
      <li
        key={item.id}
        className="space-y-2.5 rounded-lg border border-pf-border border-l-4 border-l-green-500 bg-slate-50/40 p-3.5"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <div>
            <span className="font-semibold text-pf-text">{label}</span>
            <span className="ml-2 text-xs text-pf-muted">Question group (derived subtotal)</span>
            {item.guidance && <p className="mt-0.5 text-xs text-pf-muted">{item.guidance}</p>}
          </div>
          {renderMarks(item.id)}
        </div>
        <ul className="space-y-2 pl-4">{item.children.map(renderSubItem)}</ul>
      </li>
    );
  };

  return (
    <div className="space-y-5" role="region" aria-label="Confirmed blueprint snapshot">
      <div
        role="status"
        className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-green-300 bg-pf-success-soft p-4 text-sm text-green-950"
      >
        <div className="flex items-start gap-2.5">
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-pf-success" />
          <div className="space-y-0.5">
            <p className="font-semibold">
              Confirmed examination blueprint — immutable persisted snapshot
            </p>
            <p className="text-xs leading-5">
              Validated and persisted by the backend from Draft Revision{" "}
              {confirmation.draftRevision}. Later edits to the working draft will never alter this
              confirmed snapshot. Select instructional materials below to generate an examination
              draft.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onResumeWorkingDraft(confirmation.draftId)}
          >
            <SquarePen aria-hidden="true" className="h-3.5 w-3.5" />
            Open working draft
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onBackToWorkspace}>
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
            All drafts &amp; blueprints
          </Button>
        </div>
      </div>

      <Card className="mx-auto max-w-4xl space-y-6 p-6 sm:p-8">
        <header className="space-y-3 border-b border-pf-border pb-5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-pf-muted">
            <Lock aria-hidden="true" className="h-4 w-4 text-pf-success" />
            <Badge variant="success">Read-only confirmed snapshot</Badge>
            <span>Source: {confirmation.sourceFileName}</span>
            <span>·</span>
            <span>Draft Rev {confirmation.draftRevision}</span>
            <span>·</span>
            <span>Confirmed {new Date(confirmation.confirmedAt).toLocaleString()}</span>
          </div>

          <h2 className="text-xl font-semibold tracking-tight text-pf-text">{blueprint.title}</h2>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="neutral">
              Offered: {formatMarksLabel(confirmation.offeredMarksHundredths)}
            </Badge>
            <Badge variant="primary">
              Required: {formatMarksLabel(confirmation.requiredMarksHundredths)}
            </Badge>
            {blueprint.targetDifficulty && (
              <Badge variant="neutral">Target difficulty: {blueprint.targetDifficulty}</Badge>
            )}
            <Badge variant="neutral">
              {blueprint.sections.length} {blueprint.sections.length === 1 ? "section" : "sections"}
            </Badge>
          </div>
        </header>

        <div className="space-y-6">
          {blueprint.sections.map((section) => {
            const secMarks = sectionMarksById.get(normalizeId(section.id))!;
            const policyText =
              section.answeringPolicy.mode === "all"
                ? "Compulsory — answer all questions"
                : `Optional — answer any ${section.answeringPolicy.requiredCount} of ${section.items.length}`;
            return (
              <section key={section.id} className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-pf-border/80 pb-2">
                  <div>
                    <h3 className="text-base font-semibold text-pf-text">{section.title}</h3>
                    <p className="text-xs text-pf-muted">
                      {policyText}
                      {section.targetDifficulty ? ` · Difficulty: ${section.targetDifficulty}` : ""}
                    </p>
                  </div>
                  <div className="text-right text-xs tabular-nums">
                    <p className="font-medium text-pf-text">
                      Offered: {formatMarksLabel(secMarks.offeredMarksHundredths)}
                    </p>
                    <p className="font-semibold text-pf-primary">
                      Required: {formatMarksLabel(secMarks.requiredMarksHundredths)}
                    </p>
                  </div>
                </div>
                {section.instructions && (
                  <p className="rounded-md bg-slate-50 px-3 py-2 text-xs italic text-pf-text">
                    {section.instructions}
                  </p>
                )}
                <ul className="space-y-2">{section.items.map(renderTopItem)}</ul>
              </section>
            );
          })}
        </div>

        <section
          aria-label="Confirmation audit trail"
          className="space-y-3 border-t border-pf-border pt-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-pf-text">
              Review decisions &amp; provenance snapshot
            </h3>
            {source && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowSourceEvidence((open) => !open)}
              >
                <FileSearch aria-hidden="true" className="h-3.5 w-3.5" />
                {showSourceEvidence ? "Hide source evidence" : "Inspect source evidence"}
              </Button>
            )}
          </div>

          <dl className="grid grid-cols-1 gap-2 rounded-lg border border-pf-border/80 bg-slate-50 p-3 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-pf-muted">Confirmed Blueprint ID</dt>
              <dd className="font-mono text-pf-text">{confirmation.blueprintId}</dd>
            </div>
            <div>
              <dt className="text-pf-muted">Originating Draft / Candidate ID</dt>
              <dd className="font-mono text-pf-text">
                {confirmation.draftId} (Rev {confirmation.draftRevision})
              </dd>
            </div>
            <div>
              <dt className="text-pf-muted">Original Extraction Findings</dt>
              <dd className="text-pf-text">
                {confirmation.originalCandidate.extractionIssues.length} recorded on source{" "}
                {confirmation.sourceFileName}
              </dd>
            </div>
            <div>
              <dt className="text-pf-muted">Exact Marks (Hundredths)</dt>
              <dd className="font-mono text-pf-text tabular-nums">
                Offered {formatMarkUnits(confirmation.offeredMarksHundredths)} · Required{" "}
                {formatMarkUnits(confirmation.requiredMarksHundredths)}
              </dd>
            </div>
          </dl>

          {confirmation.reviewDecisionsSnapshot.length === 0 ? (
            <p className="text-xs text-pf-muted">
              No historical finding review decisions were recorded for this confirmation.
            </p>
          ) : (
            <ul className="space-y-2" aria-label="Frozen review decisions">
              {confirmation.reviewDecisionsSnapshot.map((entry) => {
                const meta = ISSUE_CODE_METADATA[entry.findingCode];
                const confirmedFp = computeExamBlueprintFindingContextFingerprint(
                  confirmedFingerprintDraft,
                  entry.targetId,
                );
                const decisionPredatesEdit = entry.contextFingerprint !== confirmedFp;
                return (
                  <li
                    key={entry.findingKey}
                    className="space-y-1 rounded-lg border border-pf-border bg-pf-surface p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={entry.findingSeverity === "blocking" ? "error" : "warning"}>
                        {entry.findingSeverity === "blocking" ? "Blocking" : "Warning"}
                      </Badge>
                      <Badge variant={decisionPredatesEdit ? "warning" : "success"}>
                        {entry.status === "resolved"
                          ? decisionPredatesEdit
                            ? "Resolved (prior edit)"
                            : "Resolved"
                          : decisionPredatesEdit
                            ? "Acknowledged (prior edit)"
                            : "Acknowledged"}
                      </Badge>
                      <span className="font-semibold text-pf-text">{meta.label}</span>
                      <code className="font-mono text-[11px] text-pf-muted">
                        {entry.findingCode}
                      </code>
                    </div>
                    <p className="text-pf-muted">{entry.findingMessage}</p>
                    {decisionPredatesEdit && (
                      <p className="text-[11px] text-amber-900">
                        Historical notice: recorded against an earlier draft state before later
                        edits to the targeted item prior to confirmation.
                      </p>
                    )}
                    {entry.evidenceText && (
                      <blockquote className="border-l-2 border-indigo-300 bg-slate-50 px-2 py-1 font-mono text-[11px] text-pf-text">
                        {entry.evidenceText}
                      </blockquote>
                    )}
                    {entry.note && (
                      <p className="font-medium text-pf-text">Educator note: {entry.note}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {showSourceEvidence && source && (
            <div className="pt-2">
              <SourceInspection key={source.id} source={source} />
            </div>
          )}
        </section>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-pf-border pt-4 text-xs text-pf-muted">
          <span className="inline-flex items-center gap-1.5">
            <FileText aria-hidden="true" className="h-3.5 w-3.5" />
            Canonical ExamBlueprint persisted in SQLite
          </span>
          <span>PF-06.4A confirmed snapshot · immutable</span>
        </footer>
      </Card>

      {onGeneratedAssessment && onInspectAssessment && (
        <ExamGenerationPanel
          provider={provider}
          onRetryProvider={onRetryProvider}
          confirmation={confirmation}
          existingAssessments={generatedAssessments}
          onGenerated={onGeneratedAssessment}
          onInspectAssessment={onInspectAssessment}
          onOpenAssessmentDirectory={onBackToWorkspace}
        />
      )}
    </div>
  );
}
