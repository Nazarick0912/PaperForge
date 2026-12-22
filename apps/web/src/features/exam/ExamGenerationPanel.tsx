import {
  formatMarkUnits,
  type ConfirmedExamBlueprintRecord,
  type ExamGenerationCapabilitiesResponse,
  type GenerateExamAssessmentResponse,
  type GeneratedExamAssessmentSummary,
  type SourceList,
  type SourceReference,
} from "@paperforge/shared";
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  FileText,
  FileUp,
  FolderOpen,
  Info,
  Lock,
  RefreshCw,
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
import {
  GENERATOR_CHECK_FAILED,
  type GenerationProvider,
} from "../../lib/api/use-generation-provider";
import { requestSources } from "../../lib/api/sources";
import { formatMarksLabel } from "./blueprint-draft";
import {
  generateExamAssessment,
  getExamGenerationCapabilities,
  recoverGeneratedExamAssessment,
  resolveExamGenerationProvenance,
} from "./exam-api";

export interface ExamGenerationPanelProps {
  readonly provider: GenerationProvider;
  readonly onRetryProvider: () => void;
  readonly confirmation: ConfirmedExamBlueprintRecord;
  readonly existingAssessments: readonly GeneratedExamAssessmentSummary[];
  readonly onGenerated: (result: GenerateExamAssessmentResponse) => void;
  readonly onInspectAssessment: (assessmentId: string) => void;
  readonly onOpenAssessmentDirectory?: () => void;
}

type SourceListEntry = SourceList["sources"][number];
type ActiveOperationKind = "mock" | "openai-compatible" | "live-gemini" | "recover-live";

interface RecoverableLiveGenerationAttempt {
  readonly requestId: string;
  readonly blueprintId: string;
  readonly instructionalReferences: readonly SourceReference[];
  readonly selectedFileLabels: readonly string[];
  readonly message: string;
}

function createClientRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = (length: number) =>
    Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
}

function formatMyrFromMicroMyr(microMyr: number): string {
  return `RM${(microMyr / 1_000_000).toFixed(2)}`;
}

function buildSelectionKey(blueprintId: string, sourceIds: readonly string[]): string {
  const sortedIds = [...sourceIds].map((id) => id.toLowerCase()).sort();
  return `${blueprintId.toLowerCase()}|${sortedIds.join(",")}`;
}

function isAmbiguousLiveInterruption(error: unknown): boolean {
  if (!isApiClientError(error)) return true;
  if (error.kind === "network" || error.kind === "timeout" || error.kind === "validation") {
    return true;
  }
  if (error.kind === "http") {
    return (
      error.status !== undefined &&
      (error.status >= 500 || error.status === 408 || error.status === 409)
    );
  }
  return false;
}

function formatCapabilitiesError(error: unknown, fallback: string): string {
  if (isApiClientError(error)) {
    if (error.kind === "timeout") {
      return "request timed out";
    }
    if (error.kind === "network") {
      return "unable to reach the local API";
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

function formatLiveGenerationError(error: unknown, fallback: string): string {
  if (isApiClientError(error)) {
    if (error.kind === "timeout") {
      return "Live Gemini examination generation timed out before a response arrived. No automatic paid retry was performed; use recovery below to check whether the server already committed the draft.";
    }
    if (error.kind === "network") {
      return "The connection to the local PaperForge API was interrupted during live Gemini generation. No automatic paid retry was performed; use recovery below to check whether the server already committed the draft.";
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
  provider,
  onRetryProvider,
  confirmation,
  existingAssessments,
  onGenerated,
  onInspectAssessment,
  onOpenAssessmentDirectory,
}: ExamGenerationPanelProps) {
  const modelId = provider.kind === "openai-compatible" ? provider.modelId : undefined;
  const canGenerate = provider.kind === "mock" || provider.kind === "openai-compatible";
  const generateLabel =
    provider.kind === "mock"
      ? "Generate examination draft (offline mock)"
      : "Generate examination draft";
  const [sources, setSources] = useState<SourceListEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loadingSources, setLoadingSources] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sourcesError, setSourcesError] = useState("");
  const [selectedSourceIds, setSelectedSourceIds] = useState<readonly string[]>([]);

  const [generating, setGenerating] = useState(false);
  const [activeOperation, setActiveOperation] = useState<ActiveOperationKind>("mock");
  const [generationError, setGenerationError] = useState("");
  const [generationNotice, setGenerationNotice] = useState("");
  const generatingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const operationSeqRef = useRef(0);
  const pendingGenerationRequestIdRef = useRef<string | null>(null);
  const activeBlueprintIdRef = useRef(confirmation.blueprintId.toLowerCase());

  // Live Gemini capabilities, disclosure acknowledgment & recovery-only state
  const [capabilities, setCapabilities] = useState<ExamGenerationCapabilitiesResponse>();
  const [capabilitiesKey, setCapabilitiesKey] = useState<string>("");
  const [loadingCapabilities, setLoadingCapabilities] = useState(false);
  const [capabilitiesError, setCapabilitiesError] = useState("");
  const [liveAcknowledged, setLiveAcknowledged] = useState(false);
  const [recoverableLiveAttempt, setRecoverableLiveAttempt] =
    useState<RecoverableLiveGenerationAttempt | null>(null);
  const [recoveryMissingNotice, setRecoveryMissingNotice] = useState("");
  const capabilitiesAbortRef = useRef<AbortController | null>(null);
  const capabilitiesSeqRef = useRef(0);

  const selectionKey = useMemo(
    () => buildSelectionKey(confirmation.blueprintId, selectedSourceIds),
    [confirmation.blueprintId, selectedSourceIds],
  );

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

  const refreshCapabilities = useCallback(
    async (blueprintId: string, sourceIds: readonly string[]) => {
      capabilitiesAbortRef.current?.abort();
      const controller = new AbortController();
      capabilitiesAbortRef.current = controller;
      const seq = ++capabilitiesSeqRef.current;
      const targetKey = buildSelectionKey(blueprintId, sourceIds);

      setLoadingCapabilities(true);
      setCapabilitiesError("");

      try {
        const result = await getExamGenerationCapabilities(
          {
            blueprintId,
            ...(sourceIds.length > 0
              ? { instructionalReferences: sourceIds.map((documentId) => ({ documentId })) }
              : {}),
          },
          controller.signal,
        );
        if (controller.signal.aborted || capabilitiesSeqRef.current !== seq) return;
        setCapabilities(result);
        setCapabilitiesKey(targetKey);
      } catch (error: unknown) {
        if (controller.signal.aborted || capabilitiesSeqRef.current !== seq) return;
        if (isApiClientError(error) && error.kind === "aborted") return;
        if (isApiClientError(error) && error.kind === "http" && error.status === 404) {
          setCapabilities({
            defaultMode: "mock",
            liveEnabled: false,
            liveAvailable: false,
            unavailableCode: "disabled",
            unavailableMessage:
              "Live Gemini examination generation is disabled on this server. Offline deterministic mock generation remains the default.",
            requiresExternalDisclosure: true,
          });
          setCapabilitiesKey(targetKey);
          return;
        }
        setCapabilities(undefined);
        setCapabilitiesKey("");
        setCapabilitiesError(formatCapabilitiesError(error, "availability check failed"));
      } finally {
        if (capabilitiesSeqRef.current === seq) {
          capabilitiesAbortRef.current = null;
          setLoadingCapabilities(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    activeBlueprintIdRef.current = confirmation.blueprintId.toLowerCase();
    operationSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    generatingRef.current = false;
    pendingGenerationRequestIdRef.current = null;

    setGenerating(false);
    setSelectedSourceIds([]);
    setGenerationError("");
    setGenerationNotice("");
    setLiveAcknowledged(false);
    setRecoverableLiveAttempt(null);
    setRecoveryMissingNotice("");
    void loadSources();
    return () => {
      operationSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      generatingRef.current = false;
      capabilitiesAbortRef.current?.abort();
      capabilitiesAbortRef.current = null;
    };
  }, [confirmation.blueprintId, loadSources]);

  // Re-fetch capabilities and invalidate acknowledgment + stale capability state whenever the
  // confirmed blueprint or instructional source selection changes.
  useEffect(() => {
    setLiveAcknowledged(false);
    setCapabilities(undefined);
    setCapabilitiesKey("");
    setCapabilitiesError("");
    setRecoverableLiveAttempt(null);
    setRecoveryMissingNotice("");
    if (provider.kind === "mock")
      void refreshCapabilities(confirmation.blueprintId, selectedSourceIds);
    return () => capabilitiesAbortRef.current?.abort();
  }, [confirmation.blueprintId, selectedSourceIds, refreshCapabilities, provider.kind]);

  const toggleSourceSelection = (sourceId: string) => {
    if (generating || generatingRef.current) return;
    pendingGenerationRequestIdRef.current = null;
    setGenerationError("");
    setGenerationNotice("");
    setRecoveryMissingNotice("");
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

  const selectedSourceLabels = useMemo(() => {
    const byId = new Map(sources.map((entry) => [entry.id, entry.fileName ?? entry.id]));
    return selectedSourceIds.map((id) => byId.get(id) ?? id);
  }, [sources, selectedSourceIds]);

  const freshCapabilities = capabilitiesKey === selectionKey ? capabilities : undefined;
  const isLiveSelectionAuthorized =
    selectedSourceIds.length > 0 &&
    !loadingCapabilities &&
    !capabilitiesError &&
    freshCapabilities?.liveEnabled === true &&
    freshCapabilities.liveAvailable === true &&
    freshCapabilities.selectionAuthorization?.authorized === true;

  const canTriggerLive =
    isLiveSelectionAuthorized &&
    liveAcknowledged &&
    !generating &&
    !loadingSources &&
    recoverableLiveAttempt === null;

  const handleGenerateConfigured = async () => {
    if (!canGenerate || generating || generatingRef.current || selectedSourceIds.length === 0)
      return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++operationSeqRef.current;
    const startBlueprintId = confirmation.blueprintId.toLowerCase();
    generatingRef.current = true;

    const requestId = pendingGenerationRequestIdRef.current ?? createClientRequestId();
    pendingGenerationRequestIdRef.current = requestId;

    setActiveOperation(provider.kind);
    setGenerating(true);
    setGenerationError("");
    setGenerationNotice("");
    setRecoveryMissingNotice("");

    try {
      const response = await generateExamAssessment(
        {
          blueprintId: confirmation.blueprintId,
          mode: provider.kind,
          instructionalReferences: selectedSourceIds.map((documentId) => ({ documentId })),
          requestId,
        },
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        operationSeqRef.current !== seq ||
        activeBlueprintIdRef.current !== startBlueprintId
      ) {
        return;
      }
      pendingGenerationRequestIdRef.current = null;
      onGenerated(response);
    } catch (error: unknown) {
      if (operationSeqRef.current !== seq || activeBlueprintIdRef.current !== startBlueprintId) {
        return;
      }
      if (controller.signal.aborted || (isApiClientError(error) && error.kind === "aborted")) {
        // Keep pendingGenerationRequestIdRef intact for this unchanged selection so if the server already
        // committed before observing cancellation, retrying deduplicates cleanly via requestId.
        setGenerationNotice(
          "Examination generation was cancelled. Your instructional selection remains intact.",
        );
        return;
      }
      // Preserve pendingGenerationRequestIdRef across network errors, timeouts, and transient 5xx/408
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
        pendingGenerationRequestIdRef.current = null;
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

  const handleGenerateLive = async () => {
    if (!canTriggerLive || generatingRef.current) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++operationSeqRef.current;
    const startBlueprintId = confirmation.blueprintId.toLowerCase();
    generatingRef.current = true;

    const instructionalReferences: readonly SourceReference[] = selectedSourceIds.map(
      (documentId) => ({ documentId }),
    );
    const fileLabels = [...selectedSourceLabels];
    // Allocate a fresh, stable logical requestId for each explicitly initiated live operation.
    const requestId = createClientRequestId();

    // Require fresh explicit acknowledgment before any subsequent live dispatch.
    setLiveAcknowledged(false);
    setActiveOperation("live-gemini");
    setGenerating(true);
    setGenerationError("");
    setGenerationNotice("");
    setRecoveryMissingNotice("");
    setRecoverableLiveAttempt(null);

    try {
      const response = await generateExamAssessment(
        {
          blueprintId: confirmation.blueprintId,
          instructionalReferences,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId,
        },
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        operationSeqRef.current !== seq ||
        activeBlueprintIdRef.current !== startBlueprintId
      ) {
        return;
      }
      onGenerated(response);
    } catch (error: unknown) {
      if (operationSeqRef.current !== seq || activeBlueprintIdRef.current !== startBlueprintId) {
        return;
      }

      if (controller.signal.aborted || (isApiClientError(error) && error.kind === "aborted")) {
        setRecoverableLiveAttempt({
          requestId,
          blueprintId: confirmation.blueprintId,
          instructionalReferences,
          selectedFileLabels: fileLabels,
          message: "Live Gemini generation was cancelled in the browser before a response arrived.",
        });
        setGenerationNotice(
          "Live Gemini examination generation was cancelled. Your instructional selection remains intact, and no automatic retry was performed.",
        );
        void refreshCapabilities(confirmation.blueprintId, selectedSourceIds);
        return;
      }

      const errorMessage = formatLiveGenerationError(
        error,
        "Live Gemini examination generation failed. No automatic retry was performed.",
      );
      setGenerationError(errorMessage);

      if (isAmbiguousLiveInterruption(error)) {
        setRecoverableLiveAttempt({
          requestId,
          blueprintId: confirmation.blueprintId,
          instructionalReferences,
          selectedFileLabels: fileLabels,
          message: errorMessage,
        });
      }

      void refreshCapabilities(confirmation.blueprintId, selectedSourceIds);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        generatingRef.current = false;
        setGenerating(false);
      }
    }
  };

  const handleRecoverLive = async () => {
    const target = recoverableLiveAttempt;
    if (!target || generating || generatingRef.current) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++operationSeqRef.current;
    const startBlueprintId = confirmation.blueprintId.toLowerCase();
    generatingRef.current = true;

    setActiveOperation("recover-live");
    setGenerating(true);
    setGenerationError("");
    setGenerationNotice("");
    setRecoveryMissingNotice("");

    try {
      // Strictly recovery-only endpoint: NEVER invokes POST /api/v1/exams/generate.
      const response = await recoverGeneratedExamAssessment(
        {
          blueprintId: target.blueprintId,
          instructionalReferences: target.instructionalReferences,
          requestId: target.requestId,
        },
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        operationSeqRef.current !== seq ||
        activeBlueprintIdRef.current !== startBlueprintId
      ) {
        return;
      }
      setRecoverableLiveAttempt(null);
      onGenerated(response);
    } catch (error: unknown) {
      if (operationSeqRef.current !== seq || activeBlueprintIdRef.current !== startBlueprintId) {
        return;
      }
      if (controller.signal.aborted || (isApiClientError(error) && error.kind === "aborted")) {
        setGenerationNotice(
          "Committed draft recovery check was cancelled. No new provider request was sent.",
        );
        return;
      }
      if (isApiClientError(error) && error.kind === "http" && error.status === 404) {
        setRecoverableLiveAttempt(null);
        setRecoveryMissingNotice(
          error.message ||
            "No recoverable committed live Gemini draft was found for that request ID. No new provider request was sent. Inspect the persisted examination directory to verify saved assessments, or start a separate explicit generation if authorized.",
        );
        void refreshCapabilities(confirmation.blueprintId, selectedSourceIds);
        return;
      }
      if (
        isApiClientError(error) &&
        error.kind === "http" &&
        error.status === 409 &&
        /different blueprint/i.test(error.message)
      ) {
        setRecoverableLiveAttempt(null);
      }
      // Preserve recoverableLiveAttempt across 500/network/timeout/in-progress-409 so the user
      // can safely retry the recovery-only lookup without ever dispatching Gemini.
      setGenerationError(
        formatGenerationError(
          error,
          "Committed live examination draft could not be recovered right now. Retry recovery; no new provider request was sent.",
        ),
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
    const wasLive = activeOperation === "live-gemini";
    const wasRecover = activeOperation === "recover-live";
    abortRef.current = null;
    generatingRef.current = false;
    setGenerating(false);
    setGenerationNotice(
      wasRecover
        ? "Committed draft recovery check was cancelled. No new provider request was sent."
        : wasLive
          ? "Live Gemini examination generation was cancelled. Your instructional selection remains intact, and no automatic retry was performed."
          : "Examination generation was cancelled. Your instructional selection remains intact.",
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
            <h2 className="text-base font-semibold text-pf-text">{generateLabel}</h2>
            {modelId && <Badge variant="primary">{modelId}</Badge>}
            {provider.kind === "mock" && <Badge variant="warning">Offline mock default</Badge>}
            {provider.kind === "mock" && freshCapabilities?.liveEnabled && (
              <Badge variant={isLiveSelectionAuthorized ? "primary" : "neutral"}>
                {isLiveSelectionAuthorized ? "Live Gemini authorized" : "Live Gemini opt-in"}
              </Badge>
            )}
          </div>
          <p className="text-xs leading-5 text-pf-muted">
            Select one or more ingested lecture notes or teaching materials to ground a new
            examination draft against this immutable confirmed blueprint snapshot.
            {provider.kind === "mock" &&
              " Offline deterministic mock generation remains the default."}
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
          {modelId ? (
            <p className="text-pf-muted">
              PaperForge sends the blueprint and selected source text to your configured AI server (
              {modelId}). Review the draft before you use it.
            </p>
          ) : provider.kind === "mock" ? (
            <p className="text-pf-muted">
              Default: <strong className="text-pf-text">Offline deterministic mock</strong> (no live
              AI provider dispatch, RM0.00 expenditure). Opt-in live Gemini requires explicit
              server-side authorization and disclosure acknowledgment below.
            </p>
          ) : provider.kind === "failed" ? (
            <ErrorState
              title="Generator check failed"
              message={GENERATOR_CHECK_FAILED}
              actionLabel="Retry generator check"
              onRetry={onRetryProvider}
            />
          ) : (
            <p role="status">Checking which generator is configured.</p>
          )}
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
            {activeOperation === "recover-live"
              ? "Checking server for previously committed live Gemini draft (no new provider request)…"
              : activeOperation === "live-gemini"
                ? `Generating examination draft with Google Gemini from confirmed blueprint and ${selectedSourceIds.length} instructional ${selectedSourceIds.length === 1 ? "source" : "sources"}…`
                : `Generating examination draft from confirmed blueprint and ${selectedSourceIds.length} instructional ${selectedSourceIds.length === 1 ? "source" : "sources"}${provider.kind === "mock" ? " (offline mock)" : ""}…`}
          </span>
          <Button type="button" variant="secondary" size="sm" onClick={handleCancelGeneration}>
            {activeOperation === "recover-live" ? "Cancel recovery" : "Cancel generation"}
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-pf-border pt-4">
        <p className="text-[11px] text-pf-muted">
          Output is validated against the canonical{" "}
          <code className="font-mono">ExamAssessment</code> schema and blueprint conformity rules
          before persisting to SQLite.
        </p>
        {canGenerate && (
          <Button
            type="button"
            variant="primary"
            disabled={selectedSourceIds.length === 0 || generating || loadingSources}
            onClick={() => void handleGenerateConfigured()}
          >
            <Sparkles aria-hidden="true" className="h-4 w-4" />
            {generating && activeOperation === provider.kind ? "Generating draft…" : generateLabel}
          </Button>
        )}
      </div>

      {provider.kind === "mock" && (
        <section
          aria-label="Opt-in live Gemini examination generation"
          className="space-y-3 rounded-xl border border-pf-border bg-pf-surface p-4 text-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Sparkles aria-hidden="true" className="h-4 w-4 text-pf-primary" />
                <h3 className="text-sm font-semibold text-pf-text">
                  Live Gemini examination generation (opt-in)
                </h3>
                {isLiveSelectionAuthorized ? (
                  <Badge variant="primary">Authorized selection</Badge>
                ) : freshCapabilities?.liveEnabled ? (
                  <Badge variant="warning">Unavailable for this selection</Badge>
                ) : (
                  <Badge variant="neutral">Disabled by default</Badge>
                )}
              </div>
              <p className="text-pf-muted">
                Offline deterministic mock generation remains the default. Use live Gemini only when
                explicitly enabled and authorized on the server for this confirmed blueprint and
                instructional selection.
              </p>
            </div>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={loadingCapabilities || generating}
              onClick={() => void refreshCapabilities(confirmation.blueprintId, selectedSourceIds)}
            >
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
              Check status
            </Button>
          </div>

          {recoverableLiveAttempt && (
            <div
              role="status"
              className="space-y-2 rounded-lg border border-indigo-300 bg-indigo-50/70 p-3 text-pf-text"
            >
              <div className="flex items-start gap-2">
                <RefreshCw aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-pf-primary" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    Recover committed live Gemini draft (no new provider request)
                  </p>
                  <p className="leading-5 text-pf-muted">
                    The previous live Gemini response for{" "}
                    <strong>{recoverableLiveAttempt.selectedFileLabels.join(", ")}</strong> did not
                    complete cleanly ({recoverableLiveAttempt.message}). Check whether the server
                    already persisted the draft for that exact request ID without dispatching a new
                    paid Gemini call.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={generating}
                  onClick={() => {
                    setRecoverableLiveAttempt(null);
                    void refreshCapabilities(confirmation.blueprintId, selectedSourceIds);
                  }}
                >
                  Dismiss
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={generating}
                  onClick={() => void handleRecoverLive()}
                >
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                  Recover committed draft
                </Button>
              </div>
            </div>
          )}

          {recoveryMissingNotice && (
            <div
              role="status"
              className="space-y-2 rounded-lg border border-amber-200 bg-pf-warning-soft/70 p-3 text-amber-950"
            >
              <div className="flex items-start gap-2">
                <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-pf-warning" />
                <div className="space-y-1">
                  <p className="font-semibold">No recoverable committed draft found</p>
                  <p className="leading-5">{recoveryMissingNotice}</p>
                  <p className="text-[11px]">
                    No new Gemini request was sent. Starting a new live generation requires a
                    separate explicit action and an unused server-side authorization.
                  </p>
                </div>
              </div>
              {onOpenAssessmentDirectory && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={generating}
                    onClick={onOpenAssessmentDirectory}
                  >
                    <FolderOpen aria-hidden="true" className="h-3.5 w-3.5" />
                    Inspect persisted examination directory
                  </Button>
                </div>
              )}
            </div>
          )}

          {loadingCapabilities && !freshCapabilities && (
            <p className="text-pf-muted">
              Checking server-side live Gemini examination generation availability…
            </p>
          )}

          {capabilitiesError && (
            <div className="rounded-lg border border-pf-border bg-slate-50 p-2.5 text-pf-muted">
              Could not verify live Gemini examination generation availability ({capabilitiesError}
              ). Offline deterministic mock generation remains available.
            </div>
          )}

          {!capabilitiesError && freshCapabilities && !isLiveSelectionAuthorized && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-pf-warning-soft/60 p-2.5 text-amber-950">
              <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-pf-warning" />
              <div className="space-y-1">
                <p className="font-medium">
                  {freshCapabilities.unavailableMessage ??
                    freshCapabilities.selectionAuthorization?.reason ??
                    "Live Gemini examination generation is not currently available for this selection."}
                </p>
                {(freshCapabilities.remainingMonthlyAllowanceMicroMyr !== undefined ||
                  freshCapabilities.conservativeReservationMicroMyr !== undefined) && (
                  <p className="text-[11px] tabular-nums">
                    {freshCapabilities.remainingMonthlyAllowanceMicroMyr !== undefined
                      ? `Remaining monthly allowance: ${formatMyrFromMicroMyr(freshCapabilities.remainingMonthlyAllowanceMicroMyr)}`
                      : ""}
                    {freshCapabilities.remainingMonthlyAllowanceMicroMyr !== undefined &&
                    freshCapabilities.conservativeReservationMicroMyr !== undefined
                      ? " · "
                      : ""}
                    {freshCapabilities.conservativeReservationMicroMyr !== undefined
                      ? `Conservative reservation per attempt: ${formatMyrFromMicroMyr(freshCapabilities.conservativeReservationMicroMyr)}`
                      : ""}
                  </p>
                )}
              </div>
            </div>
          )}

          {!capabilitiesError && freshCapabilities && isLiveSelectionAuthorized && (
            <div className="space-y-3">
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-pf-warning-soft/70 p-3 text-amber-950">
                <AlertTriangle
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-pf-warning"
                />
                <div className="space-y-1">
                  <p className="font-semibold">External provider &amp; expenditure disclosure</p>
                  <p className="leading-5">
                    Generating with Gemini transmits the confirmed blueprint structure and
                    authorized instructional evidence from{" "}
                    <strong>{selectedSourceLabels.join(", ")}</strong> to Google Gemini
                    {freshCapabilities.modelId !== undefined ? (
                      <>
                        {" "}
                        (<code>{freshCapabilities.modelId}</code>
                        {freshCapabilities.maxOutputTokens !== undefined
                          ? `, max ${freshCapabilities.maxOutputTokens.toLocaleString("en-US")} output tokens`
                          : ""}
                        , single attempt, no automatic retries)
                      </>
                    ) : (
                      " (single attempt, no automatic retries)"
                    )}{" "}
                    and may incur expenditure
                    {freshCapabilities.conservativeReservationMicroMyr !== undefined
                      ? ` (server-authorized conservative reservation: ${formatMyrFromMicroMyr(freshCapabilities.conservativeReservationMicroMyr)}`
                      : ""}
                    {freshCapabilities.remainingMonthlyAllowanceMicroMyr !== undefined
                      ? `${freshCapabilities.conservativeReservationMicroMyr !== undefined ? "; " : " ("}${formatMyrFromMicroMyr(freshCapabilities.remainingMonthlyAllowanceMicroMyr)} remaining this month)`
                      : freshCapabilities.conservativeReservationMicroMyr !== undefined
                        ? ")"
                        : ""}
                    . Validated output is persisted directly in SQLite with live Gemini provenance.
                  </p>
                </div>
              </div>

              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-pf-border bg-white p-2.5 text-pf-text">
                <input
                  type="checkbox"
                  checked={liveAcknowledged}
                  disabled={generating || recoverableLiveAttempt !== null}
                  onChange={(event) => setLiveAcknowledged(event.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-pf-border text-pf-primary focus:ring-pf-primary"
                />
                <span className="leading-5">
                  I understand that authorized instructional evidence from{" "}
                  <strong>{selectedSourceLabels.join(", ")}</strong> will be transmitted to Google
                  Gemini
                  {freshCapabilities.modelId !== undefined ? (
                    <>
                      {" "}
                      (<code>{freshCapabilities.modelId}</code>)
                    </>
                  ) : null}{" "}
                  and may incur expenditure.
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-pf-muted">
                  Manual trigger only · no automatic fallback or paid retries
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!canTriggerLive}
                  onClick={() => void handleGenerateLive()}
                >
                  <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
                  {generating && activeOperation === "live-gemini"
                    ? "Generating with Gemini…"
                    : "Generate with Gemini AI"}
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      {existingAssessments.length > 0 &&
        (() => {
          const allKnownGenerated = existingAssessments.every(
            (item) => resolveExamGenerationProvenance(item) !== "unknown",
          );
          return (
            <section
              aria-label={
                allKnownGenerated
                  ? "Generated drafts from this blueprint"
                  : "Saved assessments for this blueprint"
              }
              className="space-y-2.5 border-t border-pf-border pt-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-pf-text">
                  {allKnownGenerated
                    ? "Generated drafts from this confirmed blueprint"
                    : "Saved assessments for this confirmed blueprint"}
                </h3>
                <Badge variant="neutral">{existingAssessments.length}</Badge>
              </div>
              <ul className="space-y-2">
                {existingAssessments.map((item) => {
                  const provenance = resolveExamGenerationProvenance(item);
                  return (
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
                          {provenance === "openai-compatible" && (
                            <Badge variant="primary">AI generated</Badge>
                          )}
                          {provenance === "mock" && <Badge variant="warning">Offline mock</Badge>}
                          {provenance === "live-gemini" && (
                            <Badge variant="primary">Live Gemini</Badge>
                          )}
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
                        {provenance !== "unknown"
                          ? "Inspect generated draft"
                          : "Inspect assessment"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })()}
    </Card>
  );
}
