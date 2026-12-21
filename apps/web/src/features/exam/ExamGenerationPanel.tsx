import {
  formatMarkUnits,
  type ConfirmedExamBlueprintRecord,
  type GenerateExamAssessmentResponse,
  type GeneratedExamAssessmentSummary,
  type SourceList,
} from "@paperforge/shared";
import {
  AlertCircle,
  BookOpen,
  FileText,
  FileUp,
  Info,
  Lock,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { APP_ROUTES } from "../../app/navigation";
import { ErrorState } from "../../components/feedback/ErrorState";
import { LoadingState } from "../../components/feedback/LoadingState";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { isApiClientError } from "../../lib/api/errors";
import { requestSources } from "../../lib/api/sources";
import { formatMarksLabel } from "./blueprint-draft";
import { generateExamAssessment } from "./exam-api";

export interface ExamGenerationPanelProps {
  readonly confirmation: ConfirmedExamBlueprintRecord;
  readonly existingAssessments: readonly GeneratedExamAssessmentSummary[];
  readonly onGenerated: (result: GenerateExamAssessmentResponse) => void;
  readonly onInspectAssessment: (assessmentId: string) => void;
}

type SourceListEntry = SourceList["sources"][number];

function createClientRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = (length: number) =>
    Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
}

function formatGenerationError(error: unknown, fallback: string): string {
  if (isApiClientError(error)) {
    if (error.kind === "timeout") {
      return "Examination generation timed out before completing. No partial draft was claimed.";
    }
    if (error.kind === "network") {
      return "Could not reach the local PaperForge API. Check that the local server is running and retry.";
    }
    if (error.message.trim().length > 0) {
      return error.message;
    }
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function ExamGenerationPanel({
  confirmation,
  existingAssessments,
  onGenerated,
  onInspectAssessment,
}: ExamGenerationPanelProps) {
  const [sources, setSources] = useState<SourceListEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loadingSources, setLoadingSources] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sourcesError, setSourcesError] = useState("");
  const [selectedSourceIds, setSelectedSourceIds] = useState<readonly string[]>([]);

  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState("");
  const [generationNotice, setGenerationNotice] = useState("");
  const generatingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const pendingRequestIdRef = useRef<string | null>(null);

  const structuralIds = useMemo(
    () =>
      new Set(
        confirmation.blueprint.structuralSourceReferences.map((ref) =>
          ref.documentId.toLowerCase(),
        ),
      ),
    [confirmation.blueprint.structuralSourceReferences],
  );

  const loadSources = useCallback(async (cursor?: string) => {
    const controller = new AbortController();
    if (cursor) {
      setLoadingMore(true);
    } else {
      setLoadingSources(true);
      setSourcesError("");
    }
    try {
      const result = await requestSources(controller.signal, cursor);
      setSources((prev) => (cursor ? [...prev, ...result.sources] : result.sources));
      setNextCursor(result.nextCursor);
    } catch (error: unknown) {
      if (isApiClientError(error) && error.kind === "aborted") return;
      setSourcesError(formatGenerationError(error, "Could not load persisted source documents."));
    } finally {
      setLoadingSources(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    setSelectedSourceIds([]);
    setGenerationError("");
    setGenerationNotice("");
    pendingRequestIdRef.current = null;
    void loadSources();
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      generatingRef.current = false;
    };
  }, [confirmation.blueprintId, loadSources]);

  const toggleSourceSelection = (sourceId: string) => {
    if (generating || generatingRef.current) return;
    pendingRequestIdRef.current = null;
    setGenerationError("");
    setGenerationNotice("");
    setSelectedSourceIds((prev) =>
      prev.includes(sourceId) ? prev.filter((id) => id !== sourceId) : [...prev, sourceId],
    );
  };

  const eligibleSources = useMemo(
    () =>
      sources.filter(
        (item) => !structuralIds.has(item.id.toLowerCase()) && item.status !== "unusable",
      ),
    [sources, structuralIds],
  );

  const handleGenerate = async () => {
    if (generating || generatingRef.current || selectedSourceIds.length === 0) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    generatingRef.current = true;

    const requestId = pendingRequestIdRef.current ?? createClientRequestId();
    pendingRequestIdRef.current = requestId;

    setGenerating(true);
    setGenerationError("");
    setGenerationNotice("");

    try {
      const response = await generateExamAssessment(
        {
          blueprintId: confirmation.blueprintId,
          instructionalReferences: selectedSourceIds.map((documentId) => ({ documentId })),
          requestId,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      pendingRequestIdRef.current = null;
      onGenerated(response);
    } catch (error: unknown) {
      if (controller.signal.aborted || (isApiClientError(error) && error.kind === "aborted")) {
        // Keep pendingRequestIdRef intact for this unchanged selection so if the server already
        // committed before observing cancellation, retrying deduplicates cleanly via requestId.
        setGenerationNotice(
          "Examination generation was cancelled. Your instructional selection remains intact.",
        );
        return;
      }
      // Preserve pendingRequestIdRef across network errors, timeouts, and transient 5xx/408
      // failures so retrying after a lost 201 response hits backend requestId deduplication
      // instead of creating a duplicate assessment. Clear only on definitive non-retryable
      // client rejections or mismatched-requestId conflicts.
      if (
        isApiClientError(error) &&
        error.kind === "http" &&
        (error.status === 400 ||
          error.status === 404 ||
          error.status === 422 ||
          (error.status === 409 && /different generation request/i.test(error.message)))
      ) {
        pendingRequestIdRef.current = null;
      }
      setGenerationError(
        formatGenerationError(error, "The examination draft could not be generated."),
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        generatingRef.current = false;
        setGenerating(false);
      }
    }
  };

  const handleCancelGeneration = () => {
    const controller = abortRef.current;
    if (!controller) return;
    abortRef.current = null;
    generatingRef.current = false;
    setGenerating(false);
    setGenerationNotice(
      "Examination generation was cancelled. Your instructional selection remains intact.",
    );
    controller.abort();
  };

  const slotGuidanceCount = useMemo(() => {
    let count = 0;
    for (const section of confirmation.blueprint.sections) {
      for (const item of section.items) {
        if (item.kind === "question") {
          if (item.cognitiveLevel || item.difficulty || item.guidance) count += 1;
        } else {
          if (item.guidance) count += 1;
          for (const child of item.children) {
            if (child.kind === "question") {
              if (child.cognitiveLevel || child.difficulty || child.guidance) count += 1;
            } else {
              if (child.guidance) count += 1;
              for (const leaf of child.children) {
                if (leaf.cognitiveLevel || leaf.difficulty || leaf.guidance) count += 1;
              }
            }
          }
        }
      }
    }
    return count;
  }, [confirmation.blueprint.sections]);

  return (
    <Card
      className="mx-auto max-w-4xl space-y-5 p-6 sm:p-8"
      role="region"
      aria-label="Generate examination draft from confirmed blueprint"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-pf-border pb-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles aria-hidden="true" className="h-4 w-4 text-pf-primary" />
            <h2 className="text-base font-semibold text-pf-text">
              Generate examination draft (offline mock)
            </h2>
            <Badge variant="warning">Deterministic offline mock</Badge>
          </div>
          <p className="text-xs leading-5 text-pf-muted">
            Select one or more ingested lecture notes or teaching materials to ground a new
            examination draft against this immutable confirmed blueprint snapshot.
          </p>
        </div>
        <Link
          to={APP_ROUTES.ingestion}
          className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-pf-primary hover:underline"
        >
          <FileUp aria-hidden="true" className="h-3.5 w-3.5" />
          Upload instructional materials
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-3 rounded-lg border border-pf-border/80 bg-slate-50/80 p-3.5 text-xs sm:grid-cols-2">
        <div className="space-y-1">
          <p className="font-semibold text-pf-text">Structural reference (excluded from content)</p>
          <p className="flex items-center gap-1.5 text-pf-muted">
            <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-pf-success" />
            <span className="truncate font-medium text-pf-text">{confirmation.sourceFileName}</span>
          </p>
          <p className="text-[11px] text-pf-muted">
            Defines hierarchy, slot IDs, marks (
            {formatMarksLabel(confirmation.requiredMarksHundredths)} required), and answering
            policies. Blocked from instructional grounding.
          </p>
        </div>

        <div className="space-y-1">
          <p className="font-semibold text-pf-text">Generation mode &amp; preserved guidance</p>
          <p className="text-pf-muted">
            Mode: <strong className="text-pf-text">Offline deterministic mock</strong> (no live AI
            provider dispatch, RM0.00 expenditure).
          </p>
          <p className="text-[11px] text-pf-muted">
            {confirmation.blueprint.targetDifficulty
              ? `Target difficulty: ${confirmation.blueprint.targetDifficulty}. `
              : ""}
            {slotGuidanceCount > 0
              ? `${slotGuidanceCount} blueprint item(s) carry preserved cognitive/difficulty/slot guidance.`
              : "Preserves exact confirmed section hierarchy, marks, and answering policies."}
          </p>
        </div>
      </div>

      <section aria-label="Instructional source selection" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen aria-hidden="true" className="h-4 w-4 text-pf-primary" />
            <h3 className="text-sm font-semibold text-pf-text">
              Select instructional source documents
            </h3>
          </div>
          <Badge variant={selectedSourceIds.length > 0 ? "primary" : "neutral"}>
            {selectedSourceIds.length} selected
          </Badge>
        </div>

        {loadingSources && (
          <LoadingState message="Loading persisted source library…" className="py-6" />
        )}

        {!loadingSources && sourcesError && (
          <ErrorState
            title="Could not load instructional sources"
            message={sourcesError}
            actionLabel="Retry"
            onRetry={() => void loadSources()}
          />
        )}

        {!loadingSources && !sourcesError && sources.length === 0 && (
          <div className="rounded-lg border border-dashed border-pf-border p-4 text-xs text-pf-muted">
            No persisted sources available yet. Upload instructional materials (lecture notes,
            textbooks, or slides) in the{" "}
            <Link to={APP_ROUTES.ingestion} className="font-medium text-pf-primary hover:underline">
              Source Library
            </Link>{" "}
            first.
          </div>
        )}

        {!loadingSources && !sourcesError && sources.length > 0 && (
          <>
            {eligibleSources.length === 0 && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-lg border border-amber-200 bg-pf-warning-soft px-3 py-2.5 text-xs text-amber-950"
              >
                <ShieldAlert
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-pf-warning"
                />
                <span>
                  No separate usable instructional source documents are available yet. The past
                  examination paper used for blueprint structure cannot be used as instructional
                  content—upload at least one teaching document in the Source Library.
                </span>
              </div>
            )}

            <ul className="space-y-2" aria-label="Available persisted sources for generation">
              {sources.map((item) => {
                const isStructural = structuralIds.has(item.id.toLowerCase());
                const isUnusable = item.status === "unusable";
                const ineligible = isStructural || isUnusable;
                const checked = selectedSourceIds.includes(item.id);

                return (
                  <li
                    key={item.id}
                    className={[
                      "flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-xs transition-colors",
                      ineligible
                        ? "border-pf-border/70 bg-slate-50/70 text-pf-muted"
                        : checked
                          ? "border-pf-primary bg-pf-primary-soft/40"
                          : "border-pf-border bg-pf-surface hover:bg-slate-50/70",
                    ].join(" ")}
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={ineligible || generating}
                        onChange={() => toggleSourceSelection(item.id)}
                        aria-label={`Select instructional source ${item.fileName ?? item.id}`}
                        className="mt-0.5 h-4 w-4 rounded border-pf-border text-pf-primary focus:ring-pf-primary disabled:cursor-not-allowed"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="truncate font-medium text-pf-text">
                          {item.fileName ?? item.id}
                        </p>
                        <p className="text-[11px] text-pf-muted">
                          {isStructural
                            ? "Blueprint structural source — excluded from instructional content"
                            : isUnusable
                              ? "Unusable extraction — no readable native text available"
                              : `Whole-document native text · ${item.segmentCount} ${item.segmentCount === 1 ? "segment" : "segments"}`}
                        </p>
                      </div>
                    </label>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <Badge variant="neutral">{item.format.toUpperCase()}</Badge>
                      {isStructural ? (
                        <Badge variant="warning">Structural source</Badge>
                      ) : isUnusable ? (
                        <Badge variant="error">Unusable</Badge>
                      ) : (
                        <Badge variant={item.status === "ready" ? "success" : "warning"}>
                          {item.status}
                        </Badge>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>

            {nextCursor && (
              <div className="flex justify-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={loadingMore || generating}
                  onClick={() => void loadSources(nextCursor)}
                >
                  {loadingMore ? "Loading more sources…" : "Load more sources"}
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      {generationNotice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-pf-primary-soft/70 px-3 py-2.5 text-xs text-pf-text"
        >
          <Info aria-hidden="true" className="h-4 w-4 shrink-0 text-pf-primary" />
          <span>{generationNotice}</span>
        </div>
      )}

      {generationError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-300 bg-pf-error-soft px-3.5 py-2.5 text-xs text-pf-error"
        >
          <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{generationError}</span>
        </div>
      )}

      {generating && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-indigo-200 bg-pf-primary-soft/50 px-4 py-3 text-xs text-pf-text"
        >
          <span>
            Generating examination draft from confirmed blueprint and {selectedSourceIds.length}{" "}
            instructional {selectedSourceIds.length === 1 ? "source" : "sources"} (offline mock)…
          </span>
          <Button type="button" variant="secondary" size="sm" onClick={handleCancelGeneration}>
            Cancel generation
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-pf-border pt-4">
        <p className="text-[11px] text-pf-muted">
          Output is validated against the canonical{" "}
          <code className="font-mono">ExamAssessment</code> schema and blueprint conformity rules
          before persisting to SQLite.
        </p>
        <Button
          type="button"
          variant="primary"
          disabled={selectedSourceIds.length === 0 || generating || loadingSources}
          onClick={() => void handleGenerate()}
        >
          <Sparkles aria-hidden="true" className="h-4 w-4" />
          {generating ? "Generating draft…" : "Generate examination draft (offline mock)"}
        </Button>
      </div>

      {existingAssessments.length > 0 &&
        (() => {
          const allMockGenerated = existingAssessments.every((item) => item.isMockGenerated);
          return (
            <section
              aria-label={
                allMockGenerated
                  ? "Generated drafts from this blueprint"
                  : "Saved assessments for this blueprint"
              }
              className="space-y-2.5 border-t border-pf-border pt-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-pf-text">
                  {allMockGenerated
                    ? "Generated drafts from this confirmed blueprint"
                    : "Saved assessments for this confirmed blueprint"}
                </h3>
                <Badge variant="neutral">{existingAssessments.length}</Badge>
              </div>
              <ul className="space-y-2">
                {existingAssessments.map((item) => (
                  <li
                    key={item.assessmentId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-pf-border bg-pf-bg/40 p-3 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <FileText
                          aria-hidden="true"
                          className="h-3.5 w-3.5 shrink-0 text-pf-primary"
                        />
                        <span className="truncate font-semibold text-pf-text">{item.title}</span>
                        {item.isMockGenerated && <Badge variant="warning">Offline mock</Badge>}
                      </div>
                      <p className="text-pf-muted tabular-nums">
                        Required: {formatMarkUnits(item.requiredMarksHundredths)} marks · Offered:{" "}
                        {formatMarkUnits(item.offeredMarksHundredths)} · {item.sectionCount}{" "}
                        {item.sectionCount === 1 ? "section" : "sections"} · {item.leafCount}{" "}
                        {item.leafCount === 1 ? "question" : "questions"} ·{" "}
                        {item.instructionalSourceCount} instructional{" "}
                        {item.instructionalSourceCount === 1 ? "source" : "sources"}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={generating}
                      onClick={() => onInspectAssessment(item.assessmentId)}
                    >
                      {item.isMockGenerated ? "Inspect generated draft" : "Inspect assessment"}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })()}
    </Card>
  );
}
