import type {
  ExamBlueprintCandidate,
  IngestionAccountingSummary,
  SourceDocument,
} from "@paperforge/shared";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  FileSearch,
  FileText,
  FileUp,
  Info,
  RefreshCw,
  RotateCcw,
  Sparkles,
  SquarePen,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { APP_ROUTES } from "../../app/navigation";
import { EmptyState } from "../../components/feedback/EmptyState";
import { ErrorState } from "../../components/feedback/ErrorState";
import { LoadingState } from "../../components/feedback/LoadingState";
import { PageHeader } from "../../components/layout/PageHeader";
import { SourceInspection } from "../../components/sources/HybridEvidenceView";
import { SourceLibrary } from "../../components/sources/SourceLibrary";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { isApiClientError } from "../../lib/api/errors";
import { requestSource } from "../../lib/api/sources";
import { BlueprintFindingsPanel } from "./BlueprintFindingsPanel";
import { BlueprintMarksSummary, SectionTotalsCard } from "./BlueprintMarksSummary";
import { BlueprintPreview } from "./BlueprintPreview";
import { BlueprintStructureEditor } from "./BlueprintStructureEditor";
import {
  computeDerivedLabels,
  createWorkingDraft,
  evaluateWorkingDraft,
  formatSourceLocator,
  normalizeId,
  resolveSourceReferenceDisplay,
  type BlueprintWorkingDraft,
} from "./blueprint-draft";
import { extractExamBlueprintCandidate } from "./exam-api";

type WorkspaceTab = "review" | "preview" | "source";

type PendingConfirmation =
  | { readonly kind: "reset" }
  | { readonly kind: "reextract" }
  | {
      readonly kind: "extract";
      readonly source: SourceDocument;
      readonly accounting?: IngestionAccountingSummary;
    };

interface ActiveBlueprintSession {
  readonly mode: "offline";
  readonly candidate: ExamBlueprintCandidate;
  readonly source: SourceDocument;
  readonly accountingSummary?: IngestionAccountingSummary;
}

function sourceStatusVariant(status: SourceDocument["status"]): "success" | "warning" | "error" {
  if (status === "ready") return "success";
  if (status === "partial") return "warning";
  return "error";
}

function formatExtractionError(error: unknown): string {
  if (isApiClientError(error)) {
    if (error.kind === "timeout") {
      return "Blueprint extraction timed out before the backend responded. Try again or inspect the source size.";
    }
    if (error.kind === "network") {
      return "Unable to reach the PaperForge backend. Check that the local server is running and retry.";
    }
    if (error.kind === "http") {
      return error.message;
    }
    return error.message;
  }
  return error instanceof Error ? error.message : "Blueprint extraction failed.";
}

const WORKFLOW_STEPS = [
  { id: "select", number: 1, label: "Select source" },
  { id: "extract", number: 2, label: "Extract candidate" },
  { id: "review", number: 3, label: "Review & edit" },
  { id: "preview", number: 4, label: "Preview blueprint" },
] as const;

export function ExamPage() {
  // Source picker state (kept distinct from active session so switching can be cancelled safely)
  const [selectedSourceId, setSelectedSourceId] = useState<string>();
  const [pickerSource, setPickerSource] = useState<SourceDocument>();
  const [pickerAccounting, setPickerAccounting] = useState<IngestionAccountingSummary>();
  const [loadingPickerSource, setLoadingPickerSource] = useState(false);
  const [pickerError, setPickerError] = useState("");
  const [pickerOpen, setPickerOpen] = useState(true);
  const pickerAbortRef = useRef<AbortController | null>(null);
  const pickerSeqRef = useRef(0);

  // Extraction execution state
  const [extracting, setExtracting] = useState(false);
  const [extractingFileName, setExtractingFileName] = useState("");
  const [extractionError, setExtractionError] = useState("");
  const [extractionNotice, setExtractionNotice] = useState("");
  const extractAbortRef = useRef<AbortController | null>(null);
  const extractSeqRef = useRef(0);

  // Active review session + ephemeral working draft
  const [session, setSession] = useState<ActiveBlueprintSession>();
  const [draft, setDraft] = useState<BlueprintWorkingDraft>();
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("review");
  const [entityFilterId, setEntityFilterId] = useState<string | null>(null);
  const [highlightedEntityId, setHighlightedEntityId] = useState<string | null>(null);
  const [focusedSegmentId, setFocusedSegmentId] = useState<string>();
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      pickerAbortRef.current?.abort();
      extractAbortRef.current?.abort();
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const loadPickerSource = useCallback((id: string) => {
    pickerAbortRef.current?.abort();
    const controller = new AbortController();
    pickerAbortRef.current = controller;
    const seq = ++pickerSeqRef.current;

    setSelectedSourceId(id);
    setPickerSource(undefined);
    setPickerAccounting(undefined);
    setPickerError("");
    setExtractionError("");
    setExtractionNotice("");
    setPendingConfirmation(null);
    setLoadingPickerSource(true);

    void requestSource(id, controller.signal)
      .then(
        ({ source, accountingSummary }) => {
          if (controller.signal.aborted || pickerSeqRef.current !== seq) return;
          setPickerSource(source);
          setPickerAccounting(accountingSummary);
        },
        (error: unknown) => {
          if (controller.signal.aborted || pickerSeqRef.current !== seq) return;
          setPickerError(formatExtractionError(error));
        },
      )
      .finally(() => {
        if (pickerSeqRef.current === seq) {
          pickerAbortRef.current = null;
          setLoadingPickerSource(false);
        }
      });
  }, []);

  const runExtraction = useCallback(
    async (targetSource: SourceDocument, targetAccounting?: IngestionAccountingSummary) => {
      if (targetSource.status === "unusable") return;

      extractAbortRef.current?.abort();
      const controller = new AbortController();
      extractAbortRef.current = controller;
      const seq = ++extractSeqRef.current;

      setExtracting(true);
      setExtractingFileName(targetSource.fileName);
      setExtractionError("");
      setExtractionNotice("");
      setPendingConfirmation(null);

      try {
        const response = await extractExamBlueprintCandidate(targetSource.id, controller.signal);
        if (controller.signal.aborted || extractSeqRef.current !== seq) return;
        setSession({
          mode: response.mode,
          candidate: response.candidate,
          source: targetSource,
          ...(targetAccounting !== undefined ? { accountingSummary: targetAccounting } : {}),
        });
        setDraft(createWorkingDraft(response.candidate));
        setPickerOpen(false);
        setActiveTab("review");
        setEntityFilterId(null);
        setHighlightedEntityId(null);
        setFocusedSegmentId(undefined);
      } catch (error: unknown) {
        if (extractSeqRef.current !== seq) return;
        if (isApiClientError(error) && error.kind === "aborted") {
          setExtractionNotice("Blueprint extraction was cancelled.");
          return;
        }
        setExtractionError(formatExtractionError(error));
      } finally {
        if (extractSeqRef.current === seq) {
          extractAbortRef.current = null;
          setExtracting(false);
          setExtractingFileName("");
        }
      }
    },
    [],
  );

  const cancelExtraction = useCallback(() => {
    extractAbortRef.current?.abort();
  }, []);

  const originalLabelsById = useMemo(
    () => (session ? computeDerivedLabels(session.candidate) : new Map()),
    [session],
  );

  const evaluation = useMemo(() => {
    if (!session || !draft) return undefined;
    return evaluateWorkingDraft(draft, session.candidate);
  }, [draft, session]);

  const isDirty = evaluation?.isDirty ?? false;

  const requestExtractForPickerSource = () => {
    if (!pickerSource || pickerSource.status === "unusable" || extracting) return;
    if (session && isDirty) {
      setPendingConfirmation({
        kind: "extract",
        source: pickerSource,
        ...(pickerAccounting !== undefined ? { accounting: pickerAccounting } : {}),
      });
      return;
    }
    void runExtraction(pickerSource, pickerAccounting);
  };

  const requestReextract = () => {
    if (!session || extracting) return;
    if (isDirty) {
      setPendingConfirmation({ kind: "reextract" });
      return;
    }
    void runExtraction(session.source, session.accountingSummary);
  };

  const requestResetDraft = () => {
    if (!session || !isDirty) return;
    setPendingConfirmation({ kind: "reset" });
  };

  const confirmPendingAction = () => {
    if (!pendingConfirmation) return;
    const action = pendingConfirmation;
    setPendingConfirmation(null);
    if (action.kind === "reset" && session) {
      setDraft(createWorkingDraft(session.candidate));
      setEntityFilterId(null);
      setHighlightedEntityId(null);
      setExtractionNotice("Working draft restored to the original extracted candidate.");
      return;
    }
    if (action.kind === "reextract" && session) {
      void runExtraction(session.source, session.accountingSummary);
      return;
    }
    if (action.kind === "extract") {
      void runExtraction(action.source, action.accounting);
    }
  };

  const focusEntity = useCallback((entityId: string) => {
    setActiveTab("review");
    setHighlightedEntityId(entityId);
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedEntityId(null);
    }, 2800);

    const elementId = `entity-${normalizeId(entityId)}`;
    const scrollAndFocus = () => {
      const element = document.getElementById(elementId);
      if (!element) return;
      element.scrollIntoView?.({ behavior: "smooth", block: "center" });
      element.focus({ preventScroll: true });
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(scrollAndFocus);
    } else {
      scrollAndFocus();
    }
  }, []);

  const selectEntityFindings = useCallback((entityId: string) => {
    setActiveTab("review");
    setEntityFilterId(entityId);
    const panel = document.querySelector('[aria-label="Extraction review findings"]');
    if (panel instanceof HTMLElement) {
      panel.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }, []);

  const inspectSourceSegment = useCallback((segmentId?: string) => {
    setFocusedSegmentId(segmentId);
    setActiveTab("source");
    const scrollToTarget = () => {
      const target =
        (segmentId ? document.getElementById("referenced-source-segment") : null) ??
        document.getElementById("panel-source");
      target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(scrollToTarget);
    } else {
      scrollToTarget();
    }
  }, []);

  const activeStepNumber = !session
    ? extracting
      ? 2
      : pickerSource
        ? 2
        : 1
    : activeTab === "preview"
      ? 4
      : 3;

  const focusedSegmentDisplay = useMemo(() => {
    if (!session || !focusedSegmentId) return undefined;
    return resolveSourceReferenceDisplay(
      { documentId: session.source.id, segmentId: focusedSegmentId },
      session.source,
    );
  }, [focusedSegmentId, session]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Exam Question Paper Generator"
        description="Select a persisted examination paper, extract its structural blueprint candidate offline, review findings and source evidence, and refine an unsaved working draft."
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="neutral">Module 1</Badge>
            <Badge variant="primary">Offline extraction</Badge>
            <Badge variant="warning">Review workspace · PF-06.3</Badge>
          </div>
        }
        action={
          <Link
            to={APP_ROUTES.dashboard}
            className="inline-flex items-center gap-2 rounded-lg border border-pf-border bg-pf-surface px-3.5 py-2 text-sm font-medium text-pf-text shadow-xs transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Back to Dashboard</span>
          </Link>
        }
      />

      <nav aria-label="Blueprint review workflow steps">
        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {WORKFLOW_STEPS.map((step) => {
            const isComplete = step.number < activeStepNumber;
            const isCurrent = step.number === activeStepNumber;
            return (
              <li
                key={step.id}
                aria-current={isCurrent ? "step" : undefined}
                className={[
                  "flex items-center gap-2.5 rounded-lg border px-3 py-2 text-xs font-medium",
                  isCurrent
                    ? "border-pf-primary bg-pf-primary-soft text-pf-primary"
                    : isComplete
                      ? "border-green-200 bg-pf-success-soft text-pf-success"
                      : "border-pf-border bg-pf-surface text-pf-muted",
                ].join(" ")}
              >
                <span
                  className={[
                    "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
                    isCurrent
                      ? "bg-pf-primary text-white"
                      : isComplete
                        ? "bg-pf-success text-white"
                        : "bg-slate-200 text-pf-muted",
                  ].join(" ")}
                >
                  {isComplete ? (
                    <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                  ) : (
                    step.number
                  )}
                </span>
                <span className="truncate">{step.label}</span>
              </li>
            );
          })}
        </ol>
      </nav>

      {pendingConfirmation && (
        <div
          role="alertdialog"
          aria-label="Confirm discarding unsaved draft edits"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-pf-warning-soft p-4 text-sm text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-pf-warning" />
            <div>
              <p className="font-semibold">Discard local working-draft edits?</p>
              <p className="text-xs">
                {pendingConfirmation.kind === "reset"
                  ? "This will restore the working draft to the original extracted blueprint candidate."
                  : pendingConfirmation.kind === "reextract"
                    ? `Re-extracting ${session?.source.fileName ?? "this source"} will replace your current unconfirmed draft.`
                    : `Extracting ${pendingConfirmation.source.fileName} will replace your current unconfirmed draft for ${session?.source.fileName ?? "the previous source"}.`}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => setPendingConfirmation(null)}>
              Keep editing
            </Button>
            <Button variant="primary" size="sm" onClick={confirmPendingAction}>
              {pendingConfirmation.kind === "reset"
                ? "Discard edits & reset"
                : pendingConfirmation.kind === "reextract"
                  ? "Discard edits & re-extract"
                  : "Discard edits & extract"}
            </Button>
          </div>
        </div>
      )}

      {extractionNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-pf-primary-soft/70 px-4 py-3 text-sm text-pf-text"
        >
          <div className="flex items-center gap-2">
            <Info aria-hidden="true" className="h-4 w-4 shrink-0 text-pf-primary" />
            <span>{extractionNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setExtractionNotice("")}
            className="text-xs font-medium text-pf-primary hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {extractionError && (
        <ErrorState
          title="Blueprint extraction failed"
          message={extractionError}
          actionLabel="Retry extraction"
          onRetry={
            pickerOpen && pickerSource && pickerSource.status !== "unusable"
              ? requestExtractForPickerSource
              : session
                ? requestReextract
                : undefined
          }
        />
      )}

      {extracting && (
        <Card className="space-y-3 p-6">
          <LoadingState
            message={`Extracting blueprint candidate offline from ${extractingFileName || "selected source"}…`}
            className="border-0 py-4"
          />
          <div className="flex justify-center">
            <Button variant="secondary" size="sm" onClick={cancelExtraction}>
              Cancel extraction
            </Button>
          </div>
        </Card>
      )}

      {(!session || pickerOpen) && (
        <section aria-label="Examination source selection" className="space-y-4">
          {session && (
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-pf-text">
                Select a different examination source
              </h2>
              <Button variant="ghost" size="sm" onClick={() => setPickerOpen(false)}>
                Return to active draft
              </Button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <SourceLibrary
                title="Persisted source documents"
                description="Choose one whole ingested examination paper (PDF, DOCX, or PPTX). Extraction runs locally against the saved snapshot."
                selectedId={selectedSourceId}
                actionLabel="Select"
                selectedActionLabel="Selected"
                disabled={extracting}
                onOpen={loadPickerSource}
                emptyAction={
                  <Link
                    to={APP_ROUTES.ingestion}
                    className="inline-flex items-center gap-2 rounded-lg bg-pf-primary px-3.5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-pf-primary-hover"
                  >
                    <FileUp aria-hidden="true" className="h-4 w-4" />
                    Go to Source Library
                  </Link>
                }
              />
            </div>

            <div className="space-y-4 lg:col-span-5">
              <Card className="space-y-4 p-5" role="region" aria-label="Selected source summary">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-pf-text">
                      Extract blueprint candidate
                    </h2>
                    <p className="mt-0.5 text-xs text-pf-muted">
                      Deterministic offline mode · no live AI dispatch · unsaved review candidate
                    </p>
                  </div>
                  <Link
                    to={APP_ROUTES.ingestion}
                    className="shrink-0 text-xs font-medium text-pf-primary hover:underline"
                  >
                    Upload new
                  </Link>
                </div>

                {!selectedSourceId && (
                  <EmptyState
                    icon={FileText}
                    title="No examination source selected"
                    description="Select one saved past-year examination paper from the list to inspect its status and start deterministic offline blueprint extraction."
                    className="py-8"
                  />
                )}

                {selectedSourceId && loadingPickerSource && (
                  <LoadingState message="Loading saved source snapshot…" className="py-8" />
                )}

                {selectedSourceId && !loadingPickerSource && pickerError && (
                  <ErrorState
                    title="Could not load selected source"
                    message={pickerError}
                    actionLabel="Retry"
                    onRetry={() => loadPickerSource(selectedSourceId)}
                  />
                )}

                {pickerSource && !loadingPickerSource && (
                  <div className="space-y-4">
                    <div className="space-y-2 rounded-lg border border-pf-border bg-pf-bg/50 p-3.5">
                      <p className="wrap-break-word text-sm font-semibold text-pf-text">
                        {pickerSource.fileName}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Badge variant="neutral">{pickerSource.format.toUpperCase()}</Badge>
                        <Badge variant={sourceStatusVariant(pickerSource.status)}>
                          {pickerSource.status}
                        </Badge>
                        <span className="text-pf-muted">Whole-document structural source</span>
                      </div>
                      <p className="text-xs text-pf-muted tabular-nums">
                        {pickerSource.segments.length}{" "}
                        {pickerSource.segments.length === 1 ? "segment" : "segments"} ·{" "}
                        {pickerSource.warnings.length}{" "}
                        {pickerSource.warnings.length === 1 ? "warning" : "warnings"} ·{" "}
                        {pickerSource.ingestion?.unresolvedVisuals.length ?? 0} unresolved visuals
                      </p>
                    </div>

                    {pickerSource.status === "unusable" && (
                      <div
                        role="alert"
                        className="rounded-lg border border-red-200 bg-pf-error-soft p-3 text-xs text-pf-error"
                      >
                        This source is marked <strong>unusable</strong> and has no readable text for
                        blueprint extraction. Select another document or re-ingest it in the Source
                        Library.
                      </div>
                    )}

                    {pickerSource.status === "partial" && (
                      <div className="space-y-1.5 rounded-lg border border-amber-200 bg-pf-warning-soft p-3 text-xs text-amber-950">
                        <p className="font-semibold">Partial extraction — review warnings</p>
                        <ul className="list-disc space-y-0.5 pl-4">
                          {pickerSource.warnings.slice(0, 5).map((warning, idx) => {
                            const loc = formatSourceLocator(warning.locator);
                            return (
                              <li key={idx}>
                                {loc && <strong>{loc}: </strong>}
                                {warning.message}
                              </li>
                            );
                          })}
                          {pickerSource.warnings.length > 5 && (
                            <li>…and {pickerSource.warnings.length - 5} more warning(s).</li>
                          )}
                        </ul>
                      </div>
                    )}

                    <div className="rounded-lg border border-pf-border/80 bg-slate-50 px-3 py-2 text-xs text-pf-muted">
                      Uses PaperForge&apos;s deterministic offline parser over persisted native
                      structural evidence (up to 10,000 entries, 24,000 UTF-16 code units, 4 MiB
                      snapshot). No external AI request is sent.
                    </div>

                    <Button
                      variant="primary"
                      className="w-full"
                      disabled={pickerSource.status === "unusable" || extracting}
                      onClick={requestExtractForPickerSource}
                    >
                      <Sparkles aria-hidden="true" className="h-4 w-4" />
                      Extract blueprint (offline)
                    </Button>
                  </div>
                )}
              </Card>

              {!session && (
                <Card className="space-y-2 p-4 text-xs text-pf-muted">
                  <h3 className="font-semibold text-pf-text">PF-06.3 milestone scope</h3>
                  <ul className="list-disc space-y-1 pl-4 leading-5">
                    <li>Extracts an unsaved, unconfirmed blueprint candidate offline.</li>
                    <li>
                      Inspects sections, up to 3-level nested questions, exact hundredths marks,
                      answering policies, and extraction findings with source excerpts.
                    </li>
                    <li>
                      Edits remain in this browser session only. Durable confirmation, saving, and
                      exam draft generation belong to PF-06.4.
                    </li>
                  </ul>
                </Card>
              )}
            </div>
          </div>
        </section>
      )}

      {session && draft && evaluation && (
        <div className="space-y-5">
          <Card className="space-y-3 p-4" role="region" aria-label="Active blueprint workspace bar">
            <div className="flex flex-wrap items-start justify-between gap-3 xl:flex-nowrap xl:items-center">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-semibold text-pf-text">
                    {session.source.fileName}
                  </span>
                  <Badge variant="neutral">{session.source.format.toUpperCase()}</Badge>
                  <Badge variant={sourceStatusVariant(session.source.status)}>
                    {session.source.status}
                  </Badge>
                  <Badge variant="primary">Mode: {session.mode}</Badge>
                  <Badge variant={isDirty ? "warning" : "neutral"}>
                    {isDirty
                      ? "Working draft · modified locally"
                      : "Extracted candidate · unedited"}
                  </Badge>
                </div>
                <p className="text-xs text-pf-muted">
                  <strong>Unconfirmed and not saved.</strong> Edits stay in this local session only;
                  durable confirmation and exam generation are deferred to PF-06.4.
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={extracting}
                  onClick={() => {
                    setPendingConfirmation(null);
                    setSelectedSourceId(session.source.id);
                    setPickerSource(session.source);
                    setPickerAccounting(session.accountingSummary);
                    setPickerError("");
                    setPickerOpen((open) => !open);
                  }}
                >
                  Change source
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={extracting}
                  onClick={requestReextract}
                >
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                  Re-extract
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!isDirty || extracting}
                  onClick={requestResetDraft}
                >
                  <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                  Reset draft
                </Button>
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Blueprint workspace views"
              className="flex flex-wrap gap-1 border-t border-pf-border pt-3"
            >
              {(
                [
                  { id: "review", label: "Review & edit", icon: SquarePen },
                  { id: "preview", label: "Blueprint preview", icon: Eye },
                  { id: "source", label: "Source evidence", icon: FileSearch },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`tab-${tab.id}`}
                    aria-selected={selected}
                    aria-controls={`panel-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    className={[
                      "inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors",
                      "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary",
                      selected
                        ? "bg-pf-primary text-white shadow-xs"
                        : "text-pf-muted hover:bg-slate-100 hover:text-pf-text",
                    ].join(" ")}
                  >
                    <Icon aria-hidden="true" className="h-4 w-4" />
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </Card>

          {activeTab === "review" && (
            <div
              id="panel-review"
              role="tabpanel"
              aria-labelledby="tab-review"
              className="space-y-5"
            >
              <BlueprintMarksSummary
                draft={draft}
                candidate={session.candidate}
                evaluation={evaluation}
                onFocusEntity={focusEntity}
              />

              <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                <div className="min-w-0 xl:col-span-7">
                  <BlueprintStructureEditor
                    draft={draft}
                    candidate={session.candidate}
                    evaluation={evaluation}
                    highlightedEntityId={highlightedEntityId}
                    onChange={(next) => {
                      setDraft(next);
                      setPendingConfirmation(null);
                    }}
                    onSelectEntityFindings={selectEntityFindings}
                  />
                </div>

                <aside className="min-w-0 space-y-4 xl:sticky xl:top-6 xl:col-span-5 xl:max-h-[calc(100vh-3rem)] xl:self-start xl:overflow-y-auto xl:pr-1">
                  <SectionTotalsCard
                    draft={draft}
                    evaluation={evaluation}
                    onFocusEntity={focusEntity}
                  />
                  <BlueprintFindingsPanel
                    candidate={session.candidate}
                    source={session.source}
                    originalLabelsById={originalLabelsById}
                    evaluation={evaluation}
                    entityFilterId={entityFilterId}
                    onClearEntityFilter={() => setEntityFilterId(null)}
                    onFocusEntity={focusEntity}
                    onInspectSourceSegment={inspectSourceSegment}
                  />
                </aside>
              </div>
            </div>
          )}

          {activeTab === "preview" && (
            <div id="panel-preview" role="tabpanel" aria-labelledby="tab-preview">
              <BlueprintPreview
                draft={draft}
                candidate={session.candidate}
                source={session.source}
                evaluation={evaluation}
              />
            </div>
          )}

          {activeTab === "source" && (
            <div
              id="panel-source"
              role="tabpanel"
              aria-labelledby="tab-source"
              className="space-y-4"
            >
              {focusedSegmentDisplay?.segment && (
                <Card
                  id="referenced-source-segment"
                  className="space-y-2 border-indigo-200 bg-pf-primary-soft/50 p-4"
                  role="region"
                  aria-label="Referenced source segment"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-pf-text">
                      Referenced segment: {focusedSegmentDisplay.locationLabel}
                    </p>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setFocusedSegmentId(undefined)}
                      >
                        Clear highlight
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setActiveTab("review")}>
                        Back to Review &amp; edit
                      </Button>
                    </div>
                  </div>
                  <p className="rounded-md border border-indigo-200/80 bg-white p-3 text-sm whitespace-pre-wrap wrap-break-word text-pf-text">
                    {focusedSegmentDisplay.segment.text}
                  </p>
                </Card>
              )}

              <SourceInspection
                key={session.source.id}
                source={session.source}
                accountingSummary={session.accountingSummary}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
