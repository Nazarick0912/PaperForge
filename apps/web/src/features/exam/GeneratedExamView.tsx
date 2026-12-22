import {
  calculateExamAssessmentMarks,
  formatMarkUnits,
  type ConfirmedExamBlueprintSummary,
  type ContentBlock,
  type ExamAssessment,
  type ExamGenerationExecutionMetadata,
  type ExamLeafQuestion,
  type ExamQuestionItem,
  type ExamSubquestionItem,
  type GeneratedExamAssessmentSummary,
  type InlineNode,
  type PortableContent,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  Copy,
  Eye,
  EyeOff,
  FileText,
  Lock,
  Sparkles,
  SquarePen,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { APP_ROUTES } from "../../app/navigation";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { requestSource } from "../../lib/api/sources";
import { formatMarksLabel, formatSourceLocator, normalizeId } from "./blueprint-draft";
import { resolveExamGenerationProvenance } from "./exam-api";

export interface GeneratedExamViewProps {
  readonly assessment: ExamAssessment;
  readonly summary: GeneratedExamAssessmentSummary;
  readonly confirmation?: ConfirmedExamBlueprintSummary;
  readonly execution?: ExamGenerationExecutionMetadata;
  readonly onInspectConfirmedBlueprint?: (blueprintId: string) => void;
  readonly onBackToWorkspace: () => void;
}

function formatMyrFromMicroMyr(microMyr: number): string {
  return `RM${(microMyr / 1_000_000).toFixed(4)}`;
}

function renderInlineNodes(nodes: readonly InlineNode[]) {
  return nodes.map((node, idx) => {
    if (node.type === "inlineMath") {
      return (
        <code
          key={idx}
          className="rounded bg-slate-100 px-1 py-0.5 font-mono text-xs text-indigo-900"
        >
          {node.latex}
        </code>
      );
    }
    const isBold = node.marks?.includes("bold") ?? false;
    const isItalic = node.marks?.includes("italic") ?? false;
    if (isBold && isItalic) {
      return (
        <strong key={idx}>
          <em>{node.text}</em>
        </strong>
      );
    }
    if (isBold) return <strong key={idx}>{node.text}</strong>;
    if (isItalic) return <em key={idx}>{node.text}</em>;
    return <Fragment key={idx}>{node.text}</Fragment>;
  });
}

function renderContentBlock(block: ContentBlock, idx: number) {
  switch (block.type) {
    case "paragraph":
      return (
        <p key={idx} className="leading-6">
          {renderInlineNodes(block.inlines)}
        </p>
      );
    case "blockMath":
      return (
        <pre
          key={idx}
          className="overflow-x-auto rounded-md bg-slate-100 px-3 py-2 font-mono text-xs text-indigo-950"
        >
          {block.latex}
        </pre>
      );
    case "unorderedList":
      return (
        <ul key={idx} className="list-disc space-y-1 pl-5">
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx}>{renderInlineNodes(item.inlines)}</li>
          ))}
        </ul>
      );
    case "orderedList":
      return (
        <ol key={idx} className="list-decimal space-y-1 pl-5">
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx}>{renderInlineNodes(item.inlines)}</li>
          ))}
        </ol>
      );
  }
}

function PortableContentView({
  content,
  className = "space-y-2 text-sm text-pf-text",
}: {
  readonly content: PortableContent;
  readonly className?: string;
}) {
  return (
    <div className={className}>
      {content.blocks.map((block, idx) => renderContentBlock(block, idx))}
    </div>
  );
}

function toRoman(num: number): string {
  const table: ReadonlyArray<readonly [number, string]> = [
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let n = num;
  let out = "";
  for (const [val, sym] of table) {
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return out || String(num);
}

function toAlpha(index: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz";
  if (index < alphabet.length) return alphabet[index]!;
  return `${alphabet[Math.floor(index / alphabet.length) - 1] ?? "a"}${alphabet[index % alphabet.length]}`;
}

function collectUniqueDocIds(assessment: ExamAssessment): string[] {
  const ids = new Set<string>();
  const addRefs = (refs: readonly SourceReference[]) => {
    for (const ref of refs) ids.add(ref.documentId.toLowerCase());
  };
  const visitItem = (item: ExamQuestionItem) => {
    addRefs(item.sourceReferences);
    if (item.kind === "group") {
      for (const child of item.children) visitItem(child);
    }
  };
  addRefs(assessment.sourceReferences);
  for (const section of assessment.sections) {
    for (const item of section.items) visitItem(item);
  }
  return [...ids];
}

export function GeneratedExamView({
  assessment,
  summary,
  confirmation,
  execution,
  onInspectConfirmedBlueprint,
  onBackToWorkspace,
}: GeneratedExamViewProps) {
  const provenance = resolveExamGenerationProvenance(summary);
  const isMock = provenance === "mock";
  const isLiveGemini = provenance === "live-gemini";
  const isCompatible = provenance === "openai-compatible";
  const isKnownGenerated = provenance !== "unknown";
  const liveExecution = isLiveGemini && execution?.mode === "live-gemini" ? execution : undefined;
  const [showMarking, setShowMarking] = useState(true);
  const [copiedId, setCopiedId] = useState(false);
  const [sourcesById, setSourcesById] = useState<ReadonlyMap<string, SourceDocument>>(
    () => new Map(),
  );

  const marks = useMemo(() => calculateExamAssessmentMarks(assessment), [assessment]);
  const nodeMarksById = useMemo(
    () => new Map(marks.nodes.map((entry) => [normalizeId(entry.nodeId), entry.marksHundredths])),
    [marks.nodes],
  );
  const sectionMarksById = useMemo(
    () => new Map(marks.sections.map((entry) => [normalizeId(entry.sectionId), entry])),
    [marks.sections],
  );
  const referencedDocIds = useMemo(() => collectUniqueDocIds(assessment), [assessment]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled(
      referencedDocIds.map(async (docId) => {
        const res = await requestSource(docId, controller.signal);
        return [docId.toLowerCase(), res.source] as const;
      }),
    ).then((results) => {
      if (controller.signal.aborted) return;
      const next = new Map<string, SourceDocument>();
      for (const result of results) {
        if (result.status === "fulfilled") {
          next.set(result.value[0], result.value[1]);
        }
      }
      setSourcesById(next);
    });
    return () => controller.abort();
  }, [referencedDocIds]);

  const formatReferenceLabel = (ref: SourceReference): string => {
    const doc = sourcesById.get(ref.documentId.toLowerCase());
    if (!doc) {
      return ref.segmentId
        ? `Source ${ref.documentId.slice(0, 8)}… · segment ${ref.segmentId.slice(0, 8)}…`
        : `Source ${ref.documentId.slice(0, 8)}…`;
    }
    if (!ref.segmentId) return doc.fileName;
    const segment = doc.segments.find((s) => s.id.toLowerCase() === ref.segmentId?.toLowerCase());
    const loc = formatSourceLocator(segment?.locator);
    return loc ? `${doc.fileName} (${loc})` : `${doc.fileName} (segment)`;
  };

  const handleCopyId = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(assessment.id).then(
        () => {
          setCopiedId(true);
          setTimeout(() => setCopiedId(false), 2000);
        },
        () => {},
      );
    }
  };

  const renderLeafQuestion = (question: ExamLeafQuestion, displayLabel: string) => (
    <div
      key={question.id}
      className="space-y-3 rounded-lg border border-pf-border bg-pf-surface p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-pf-text">{displayLabel}</span>
          {question.cognitiveLevel && (
            <Badge variant="neutral">Bloom&apos;s: {question.cognitiveLevel}</Badge>
          )}
          {question.difficulty && (
            <Badge variant="neutral">Difficulty: {question.difficulty}</Badge>
          )}
          {question.blueprintSlotId && (
            <span className="font-mono text-[11px] text-pf-muted">
              Slot {question.blueprintSlotId.slice(0, 8)}…
            </span>
          )}
        </div>
        <span className="font-mono text-xs font-semibold text-pf-text tabular-nums">
          [{formatMarksLabel(question.marksHundredths)}]
        </span>
      </div>

      <PortableContentView content={question.prompt} />

      {question.sourceReferences.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-pf-muted">
          <BookOpen aria-hidden="true" className="h-3 w-3 shrink-0 text-pf-primary" />
          <span className="font-medium text-pf-text">Instructional source:</span>
          {question.sourceReferences.map((ref, idx) => (
            <Badge key={`${ref.documentId}-${ref.segmentId ?? idx}`} variant="neutral">
              {formatReferenceLabel(ref)}
            </Badge>
          ))}
        </div>
      )}

      {showMarking && (
        <div className="space-y-2.5 rounded-md border border-indigo-200/70 bg-indigo-50/40 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-indigo-950">Model answer &amp; marking scheme</span>
            <Badge variant="primary">
              {question.marking.mode === "descriptive"
                ? "Descriptive guidance"
                : "Marking criteria"}
            </Badge>
          </div>
          <div className="space-y-1">
            <p className="font-medium text-pf-muted">Model answer</p>
            <PortableContentView
              content={question.marking.modelAnswer}
              className="space-y-1.5 text-xs text-pf-text"
            />
          </div>
          {question.marking.mode === "descriptive" ? (
            <div className="space-y-1 border-t border-indigo-200/60 pt-2">
              <p className="font-medium text-pf-muted">Marking guidance</p>
              <PortableContentView
                content={question.marking.guidance}
                className="space-y-1.5 text-xs text-pf-text"
              />
            </div>
          ) : (
            <div className="space-y-1.5 border-t border-indigo-200/60 pt-2">
              <p className="font-medium text-pf-muted">Allocated criteria</p>
              <ul className="space-y-1">
                {question.marking.criteria.map((criterion) => (
                  <li
                    key={criterion.id}
                    className="flex flex-wrap items-baseline justify-between gap-2 rounded bg-white px-2.5 py-1.5"
                  >
                    <PortableContentView
                      content={criterion.description}
                      className="min-w-0 flex-1 text-xs text-pf-text"
                    />
                    <span className="font-mono text-[11px] font-semibold text-pf-primary tabular-nums">
                      [{formatMarksLabel(criterion.marksHundredths)}]
                    </span>
                  </li>
                ))}
              </ul>
              {question.marking.notes && (
                <div className="pt-1">
                  <p className="font-medium text-pf-muted">Marking notes</p>
                  <PortableContentView
                    content={question.marking.notes}
                    className="text-xs text-pf-text"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const renderSubItem = (item: ExamSubquestionItem, parentNum: number, subIndex: number) => {
    const label = `${parentNum}(${toAlpha(subIndex)})`;
    if (item.kind === "question") {
      return renderLeafQuestion(item, label);
    }
    const subtotal = nodeMarksById.get(normalizeId(item.id));
    return (
      <div
        key={item.id}
        className="space-y-2.5 rounded-lg border border-pf-border bg-slate-50/70 p-3.5"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-sm font-semibold text-pf-text">{label}</span>
          <span className="font-mono text-xs font-semibold text-pf-text tabular-nums">
            [{subtotal !== undefined ? formatMarksLabel(subtotal) : "—"}]
          </span>
        </div>
        {item.prompt && <PortableContentView content={item.prompt} />}
        <div className="space-y-2 pl-4">
          {item.children.map((leaf, leafIndex) =>
            renderLeafQuestion(leaf, `${label}(${toRoman(leafIndex + 1)})`),
          )}
        </div>
      </div>
    );
  };

  const renderTopItem = (item: ExamQuestionItem, questionNumber: number) => {
    const label = `Q${questionNumber}`;
    if (item.kind === "question") {
      return renderLeafQuestion(item, label);
    }
    const subtotal = nodeMarksById.get(normalizeId(item.id));
    return (
      <div
        key={item.id}
        className="space-y-3 rounded-lg border border-pf-border border-l-4 border-l-pf-primary bg-slate-50/40 p-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-pf-text">{label}</span>
            <span className="text-xs text-pf-muted">Question group</span>
          </div>
          <span className="font-mono text-xs font-semibold text-pf-text tabular-nums">
            [{subtotal !== undefined ? formatMarksLabel(subtotal) : "—"}]
          </span>
        </div>
        {item.prompt && <PortableContentView content={item.prompt} />}
        <div className="space-y-2.5 pl-4">
          {item.children.map((child, subIndex) => renderSubItem(child, questionNumber, subIndex))}
        </div>
      </div>
    );
  };

  let runningQuestionNumber = 0;

  return (
    <div
      className="space-y-5"
      role="region"
      aria-label={
        isKnownGenerated ? "Generated examination draft" : "Persisted examination assessment"
      }
    >
      <div
        role="status"
        className={[
          "flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4 text-sm",
          isMock
            ? "border-amber-300 bg-pf-warning-soft text-amber-950"
            : isLiveGemini
              ? "border-indigo-300 bg-pf-primary-soft/70 text-pf-text"
              : "border-indigo-200 bg-pf-primary-soft/50 text-pf-text",
        ].join(" ")}
      >
        <div className="flex items-start gap-2.5">
          {isMock ? (
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-pf-warning" />
          ) : isLiveGemini ? (
            <Sparkles aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-pf-primary" />
          ) : (
            <FileText aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-pf-primary" />
          )}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-semibold">
                {isLiveGemini
                  ? "Live Gemini examination draft — persisted canonical assessment"
                  : isKnownGenerated
                    ? "Generated examination draft — persisted canonical assessment"
                    : "Persisted examination assessment"}
              </p>
              {isCompatible && <Badge variant="primary">AI generated</Badge>}
              {isMock && <Badge variant="warning">Deterministic offline mock output</Badge>}
              {isLiveGemini && <Badge variant="primary">Live Gemini AI output</Badge>}
            </div>
            <p className="text-xs leading-5">
              {isLiveGemini
                ? "This examination draft was generated using Google Gemini from the confirmed blueprint snapshot and selected instructional materials, validated against canonical PaperForge contracts, and durably persisted in SQLite."
                : isMock
                  ? "This draft was generated using PaperForge's deterministic offline mock generator for end-to-end workflow verification. It contains structured placeholder questions derived from the selected instructional passages and is not real-model AI educational generation."
                  : isCompatible
                    ? "This AI generated draft is saved locally. Check the questions, answers and marking guidance before you use it."
                    : "Canonical examination assessment loaded from SQLite. No generation provenance is recorded for this assessment."}
            </p>
            {liveExecution && (
              <p className="text-[11px] text-pf-muted tabular-nums">
                Model: <code className="font-mono text-pf-text">{liveExecution.modelId}</code> ·
                Prompt:{" "}
                <code className="font-mono text-pf-text">{liveExecution.promptVersion}</code> ·
                Schema:{" "}
                <code className="font-mono text-pf-text">
                  {liveExecution.responseSchemaVersion}
                </code>
                {liveExecution.attemptId !== undefined ? (
                  <>
                    {" "}
                    · Attempt:{" "}
                    <code className="font-mono text-pf-text">{liveExecution.attemptId}</code>
                  </>
                ) : null}
                {liveExecution.measuredMicroMyr !== undefined
                  ? ` · Measured expenditure: ${formatMyrFromMicroMyr(liveExecution.measuredMicroMyr)}`
                  : ""}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {assessment.blueprintId && onInspectConfirmedBlueprint && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onInspectConfirmedBlueprint(assessment.blueprintId!)}
            >
              <Lock aria-hidden="true" className="h-3.5 w-3.5" />
              Inspect confirmed blueprint
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={onBackToWorkspace}>
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
            All drafts &amp; blueprints
          </Button>
        </div>
      </div>

      <Card
        className="mx-auto max-w-4xl space-y-4 border-indigo-200 bg-pf-primary-soft/30 p-5"
        role="region"
        aria-label="Module 3 assessment editor handoff"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <SquarePen aria-hidden="true" className="h-4 w-4 text-pf-primary" />
              <h2 className="text-sm font-semibold text-pf-text">
                Module 3 Assessment Editor handoff
              </h2>
              <Badge variant="neutral">Canonical ExamAssessment</Badge>
            </div>
            <p className="text-xs leading-5 text-pf-muted">
              {isKnownGenerated
                ? "This examination draft is durably persisted in SQLite with stable question identities and linked marking schemes. Open it in the Unified Assessment Editor to edit questions, review the A4 print preview, and export Question Paper and Marking Scheme PDFs, or inspect the persisted draft below."
                : "This examination assessment is durably persisted in SQLite with stable question identities and linked marking schemes. Open it in the Unified Assessment Editor to edit questions, review the A4 print preview, and export Question Paper and Marking Scheme PDFs, or inspect the persisted assessment below."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={handleCopyId}>
              {copiedId ? (
                <>
                  <Check aria-hidden="true" className="h-3.5 w-3.5 text-pf-success" />
                  Copied ID
                </>
              ) : (
                <>
                  <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                  Copy Assessment ID
                </>
              )}
            </Button>
            <Link
              to={`${APP_ROUTES.editor}/${encodeURIComponent(assessment.id)}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-pf-primary px-3 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-pf-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
            >
              <SquarePen aria-hidden="true" className="h-3.5 w-3.5" />
              Open in Assessment Editor (Module 3)
            </Link>
          </div>
        </div>

        <dl className="grid grid-cols-1 gap-2 rounded-lg border border-indigo-200/70 bg-white/90 p-3 text-xs sm:grid-cols-3">
          <div>
            <dt className="text-pf-muted">Assessment ID</dt>
            <dd className="truncate font-mono text-pf-text">{assessment.id}</dd>
          </div>
          <div>
            <dt className="text-pf-muted">Confirmed Blueprint ID</dt>
            <dd className="truncate font-mono text-pf-text">
              {assessment.blueprintId ?? "Unlinked"}
            </dd>
          </div>
          <div>
            <dt className="text-pf-muted">Structural Reference Paper</dt>
            <dd className="truncate text-pf-text">
              {confirmation
                ? `${confirmation.sourceFileName} (Draft Rev ${confirmation.draftRevision})`
                : assessment.blueprintId
                  ? "Immutable blueprint snapshot"
                  : "Not linked"}
            </dd>
          </div>
        </dl>
      </Card>

      <Card className="mx-auto max-w-4xl space-y-6 p-6 sm:p-8">
        <header className="space-y-3 border-b border-pf-border pb-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="primary">
                {isKnownGenerated ? "Generated examination draft" : "Examination assessment"}
              </Badge>
              {isMock && <Badge variant="warning">Offline mock</Badge>}
              {isLiveGemini && <Badge variant="success">Live Gemini</Badge>}
              <Badge variant="neutral">
                {assessment.sections.length}{" "}
                {assessment.sections.length === 1 ? "section" : "sections"}
              </Badge>
              <Badge variant="neutral">
                {summary.leafCount} {summary.leafCount === 1 ? "question" : "questions"}
              </Badge>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowMarking((prev) => !prev)}
            >
              {showMarking ? (
                <>
                  <EyeOff aria-hidden="true" className="h-3.5 w-3.5" />
                  Hide marking schemes
                </>
              ) : (
                <>
                  <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                  Show marking schemes
                </>
              )}
            </Button>
          </div>

          <h2 className="text-xl font-semibold tracking-tight text-pf-text">{assessment.title}</h2>

          <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
            <Badge variant="primary">
              Required: {formatMarkUnits(marks.requiredMarksHundredths)} marks
            </Badge>
            <Badge variant="neutral">
              Offered: {formatMarkUnits(marks.offeredMarksHundredths)} marks
            </Badge>
            <Badge variant="neutral">
              {summary.instructionalSourceCount} instructional{" "}
              {summary.instructionalSourceCount === 1 ? "source" : "sources"}
            </Badge>
          </div>

          {referencedDocIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-pf-muted">
              <span className="font-medium text-pf-text">Grounded instructional materials:</span>
              {referencedDocIds.map((docId) => {
                const doc = sourcesById.get(docId);
                return (
                  <Badge key={docId} variant="neutral">
                    {doc ? doc.fileName : `${docId.slice(0, 8)}…`}
                  </Badge>
                );
              })}
            </div>
          )}
        </header>

        <div className="space-y-6">
          {assessment.sections.map((section) => {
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
                    <p className="text-xs text-pf-muted">{policyText}</p>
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
                  <div className="rounded-md bg-slate-50 px-3 py-2 text-xs italic text-pf-text">
                    <PortableContentView
                      content={section.instructions}
                      className="space-y-1 text-xs italic text-pf-text"
                    />
                  </div>
                )}

                <div className="space-y-3">
                  {section.items.map((item) => {
                    runningQuestionNumber += 1;
                    return renderTopItem(item, runningQuestionNumber);
                  })}
                </div>
              </section>
            );
          })}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-pf-border pt-4 text-xs text-pf-muted">
          <span className="inline-flex items-center gap-1.5">
            <FileText aria-hidden="true" className="h-3.5 w-3.5" />
            Canonical ExamAssessment persisted in SQLite
          </span>
          <span>
            {isLiveGemini
              ? "Live Gemini generated draft · read-only preview"
              : isMock
                ? "PF-06.4B generated draft · read-only preview"
                : isCompatible
                  ? "AI generated draft · read-only preview"
                  : "Persisted examination assessment · read-only preview"}
          </span>
        </footer>
      </Card>
    </div>
  );
}
