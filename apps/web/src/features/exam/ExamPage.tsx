import {
  formatMarkUnits,
  type ConfirmedExamBlueprintRecord,
  type ConfirmedExamBlueprintSummary,
  type ExamAssessment,
  type ExamBlueprintCandidate,
  type ExamBlueprintConfirmationEligibility,
  type ExamBlueprintDraftRecord,
  type ExamBlueprintDraftSummary,
  type ExamBlueprintExtractionCapabilitiesResponse,
  type ExamBlueprintExtractionMode,
  type ExamBlueprintExtractionProvenance,
  type ExamGenerationExecutionMetadata,
  type GenerateExamAssessmentResponse,
  type GeneratedExamAssessmentSummary,
  type IngestionAccountingSummary,
  type SourceDocument,
} from "@paperforge/shared";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  FileSearch,
  FileText,
  FileUp,
  FolderOpen,
  Info,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  SquarePen,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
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
import { useGenerationProvider } from "../../lib/api/use-generation-provider";
import { isApiClientError } from "../../lib/api/errors";
import { requestSource } from "../../lib/api/sources";
import {
  BlueprintConfirmationPanel,
  type StaleConfirmationInfo,
} from "./BlueprintConfirmationPanel";
import { BlueprintAiAssistPanel } from "./BlueprintAiAssistPanel";
import { BlueprintFindingsPanel } from "./BlueprintFindingsPanel";
import { BlueprintMarksSummary, SectionTotalsCard } from "./BlueprintMarksSummary";
import { BlueprintPreview } from "./BlueprintPreview";
import { BlueprintStructureEditor } from "./BlueprintStructureEditor";
import { ConfirmedBlueprintView } from "./ConfirmedBlueprintView";
import { GeneratedExamView } from "./GeneratedExamView";
import {
  computeDerivedLabels,
  createWorkingDraft,
  evaluateWorkingDraft,
  formatSourceLocator,
  haveUnsavedDraftOrDecisionChanges,
  hydrateWorkingDraftFromRecord,
  normalizeId,
  resolveSourceReferenceDisplay,
  serializeReviewDecisionsForSave,
  serializeWorkingDraftForSave,
  toLocalReviewDecisionsMap,
  type BlueprintWorkingDraft,
  type LocalReviewDecision,
} from "./blueprint-draft";
import {
  confirmExamBlueprintDraft,
  createExamBlueprintDraft,
  extractExamBlueprintCandidate,
  getConfirmedExamBlueprint,
  getExamBlueprintDraft,
  getExamBlueprintExtractionCapabilities,
  getGeneratedExamAssessment,
  listConfirmedExamBlueprints,
  listExamBlueprintDrafts,
  listGeneratedExamAssessments,
  recoverExamBlueprintCandidate,
  resolveExamGenerationProvenance,
  saveExamBlueprintDraft,
} from "./exam-api";

type AiExtractionMode = Exclude<ExamBlueprintExtractionMode, "offline">;

function isAiMode(mode: ExamBlueprintExtractionMode): mode is AiExtractionMode {
  return mode !== "offline";
}

function blueprintProviderLabel(mode: ExamBlueprintExtractionMode) {
  return mode === "openai-compatible" ? "your configured AI server" : "Gemini";
}

type WorkspaceTab = "review" | "preview" | "source";

type ExtractionRequestKind = "extract" | "reextract" | "create-draft" | "recover-staged";

interface ExtractionTarget {
  readonly kind: ExtractionRequestKind;
  readonly mode: ExamBlueprintExtractionMode;
  readonly source: SourceDocument;
  readonly accounting?: IngestionAccountingSummary;
  readonly guidance?: string;
  readonly externalProviderAcknowledged?: boolean;
  readonly stagedCandidateId?: string;
  readonly requestId?: string;
}

interface RecoverableAiAttempt {
  readonly mode: AiExtractionMode;
  readonly requestId: string;
  readonly source: SourceDocument;
  readonly accounting?: IngestionAccountingSummary;
  readonly guidance?: string;
  readonly message: string;
}

function createLogicalExtractionRequestId(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return globalThis.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16);
    const val = char === "x" ? rand : (rand & 0x3) | 0x8;
    return val.toString(16);
  });
}

function isAmbiguousTransportInterruption(error: unknown): boolean {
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

interface FailedExtraction extends ExtractionTarget {
  readonly message: string;
}

type PendingConfirmation =
  | { readonly kind: "reset" }
  | { readonly kind: "reset-to-saved" }
  | { readonly kind: "reload-latest"; readonly draftId: string }
  | { readonly kind: "open-draft"; readonly draftId: string }
  | { readonly kind: "open-confirmed"; readonly blueprintId: string }
  | { readonly kind: "open-generated"; readonly assessmentId: string }
  | { readonly kind: "navigate"; readonly to: string; readonly label: string }
  | ExtractionTarget;

interface EphemeralBlueprintSession {
  readonly persistence: "ephemeral";
  readonly mode: ExamBlueprintExtractionMode;
  readonly provenance?: ExamBlueprintExtractionProvenance;
  readonly stagedCandidateId?: string;
  readonly candidate: ExamBlueprintCandidate;
  readonly source: SourceDocument;
  readonly accountingSummary?: IngestionAccountingSummary;
}

interface PersistedBlueprintSession {
  readonly persistence: "persisted";
  readonly mode: ExamBlueprintExtractionMode;
  readonly record: ExamBlueprintDraftRecord;
  readonly eligibility: ExamBlueprintConfirmationEligibility;
  readonly confirmations: readonly ConfirmedExamBlueprintSummary[];
  readonly candidate: ExamBlueprintCandidate;
  readonly source: SourceDocument;
  readonly accountingSummary?: IngestionAccountingSummary;
}

type ActiveBlueprintSession = EphemeralBlueprintSession | PersistedBlueprintSession;

interface ActiveConfirmedView {
  readonly confirmation: ConfirmedExamBlueprintRecord;
  readonly source?: SourceDocument;
}

interface ActiveGeneratedView {
  readonly assessment: ExamAssessment;
  readonly summary: GeneratedExamAssessmentSummary;
  readonly confirmation?: ConfirmedExamBlueprintSummary;
  readonly execution?: ExamGenerationExecutionMetadata;
}

function sourceStatusVariant(status: SourceDocument["status"]): "success" | "warning" | "error" {
  if (status === "ready") return "success";
  if (status === "partial") return "warning";
  return "error";
}

function formatApiError(error: unknown, fallback: string): string {
  if (isApiClientError(error)) {
    if (error.kind === "timeout") {
      return "The request timed out before the backend responded. Try again or inspect the source size.";
    }
    if (error.kind === "network") {
      return "Unable to reach the PaperForge backend. Check that the local server is running and retry.";
    }
    return error.message;
  }
  return error instanceof Error ? error.message : fallback;
}

const WORKSPACE_TABS = [
  { id: "review", label: "Review & edit", icon: SquarePen },
  { id: "preview", label: "Blueprint preview", icon: Eye },
  { id: "source", label: "Source evidence", icon: FileSearch },
] as const;

const WORKFLOW_STEPS = [
  { id: "select", number: 1, label: "Select source" },
  { id: "extract", number: 2, label: "Create / extract" },
  { id: "review", number: 3, label: "Review & save" },
  { id: "confirm", number: 4, label: "Confirm blueprint" },
  { id: "generate", number: 5, label: "Generate exam" },
] as const;

export function ExamPage() {
  const { provider, retry: retryProvider } = useGenerationProvider();
  const compatibleModelId = provider.kind === "openai-compatible" ? provider.modelId : undefined;
  const aiExtractionMode = compatibleModelId ? "openai-compatible" : "live-gemini";
  const providerPending = provider.kind === "loading";
  const providerFailed = provider.kind === "failed";
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  // Persisted drafts & confirmed blueprints directory
  const [savedDrafts, setSavedDrafts] = useState<readonly ExamBlueprintDraftSummary[]>([]);
  const [confirmedBlueprints, setConfirmedBlueprints] = useState<
    readonly ConfirmedExamBlueprintSummary[]
  >([]);
  const [generatedAssessments, setGeneratedAssessments] = useState<
    readonly GeneratedExamAssessmentSummary[]
  >([]);
  const [loadingDirectory, setLoadingDirectory] = useState(false);
  const [directoryError, setDirectoryError] = useState("");
  const [loadingRecord, setLoadingRecord] = useState(false);
  const [loadRecordError, setLoadRecordError] = useState("");
  const loadingRecordRef = useRef(false);
  const directoryAbortRef = useRef<AbortController | null>(null);
  const recordAbortRef = useRef<AbortController | null>(null);
  const recordSeqRef = useRef(0);
  // Monotonic workspace ownership epoch + active draft identity so late save/confirm responses
  // from a previous workspace can never overwrite a newly loaded draft or confirmed view.
  const workspaceEpochRef = useRef(0);
  const activeDraftIdRef = useRef<string | undefined>(undefined);

  // Source picker state
  const [selectedSourceId, setSelectedSourceId] = useState<string>();
  const [pickerSource, setPickerSource] = useState<SourceDocument>();
  const [pickerAccounting, setPickerAccounting] = useState<IngestionAccountingSummary>();
  const [loadingPickerSource, setLoadingPickerSource] = useState(false);
  const [pickerError, setPickerError] = useState("");
  const [pickerOpen, setPickerOpen] = useState(true);
  const pickerAbortRef = useRef<AbortController | null>(null);
  const pickerSeqRef = useRef(0);

  // Extraction / draft creation execution state
  const [extracting, setExtracting] = useState(false);
  const [extractingMode, setExtractingMode] = useState<ExamBlueprintExtractionMode>("offline");
  const [extractingIsRecovery, setExtractingIsRecovery] = useState(false);
  const [extractingFileName, setExtractingFileName] = useState("");
  const [failedExtraction, setFailedExtraction] = useState<FailedExtraction | null>(null);
  const [recoverableAiAttempt, setRecoverableAiAttempt] = useState<RecoverableAiAttempt | null>(
    null,
  );
  const [extractionNotice, setExtractionNotice] = useState("");
  const extractingRef = useRef(false);
  const extractAbortRef = useRef<AbortController | null>(null);
  const extractSeqRef = useRef(0);
  const tabRefs = useRef<Partial<Record<WorkspaceTab, HTMLButtonElement | null>>>({});

  // Opt-in Gemini AI blueprint extraction capability & disclosure state
  const [aiCapabilities, setAiCapabilities] =
    useState<ExamBlueprintExtractionCapabilitiesResponse>();
  const [loadingAiCapabilities, setLoadingAiCapabilities] = useState(false);
  const [aiCapabilitiesError, setAiCapabilitiesError] = useState("");
  const [aiGuidance, setAiGuidance] = useState("");
  const [aiDisclosureAcknowledged, setAiDisclosureAcknowledged] = useState(false);
  const aiCapabilitiesAbortRef = useRef<AbortController | null>(null);
  const aiCapabilitiesSeqRef = useRef(0);
  const lastAiDocumentIdRef = useRef<string | undefined>(undefined);

  // Save & confirmation execution state
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [staleConflict, setStaleConflict] = useState(false);
  const savingRef = useRef(false);
  const saveAbortRef = useRef<AbortController | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState("");
  const [staleConfirmationInfo, setStaleConfirmationInfo] = useState<StaleConfirmationInfo | null>(
    null,
  );
  const confirmingRef = useRef(false);
  const confirmAbortRef = useRef<AbortController | null>(null);

  // Active review session + working draft + review decisions + read-only confirmed view
  const [session, setSession] = useState<ActiveBlueprintSession>();
  const [draft, setDraft] = useState<BlueprintWorkingDraft>();
  const [reviewDecisions, setReviewDecisions] = useState<ReadonlyMap<string, LocalReviewDecision>>(
    () => new Map(),
  );
  const [pendingReviewNotes, setPendingReviewNotes] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [findingsSyncEpoch, setFindingsSyncEpoch] = useState(0);
  const [activeConfirmedView, setActiveConfirmedView] = useState<ActiveConfirmedView>();
  const [activeGeneratedView, setActiveGeneratedView] = useState<ActiveGeneratedView>();
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("review");
  const [entityFilterId, setEntityFilterId] = useState<string | null>(null);
  const [highlightedEntityId, setHighlightedEntityId] = useState<string | null>(null);
  const [focusedSegmentId, setFocusedSegmentId] = useState<string>();
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialQueryHandledRef = useRef(false);

  const refreshDirectory = useCallback(async () => {
    directoryAbortRef.current?.abort();
    const controller = new AbortController();
    directoryAbortRef.current = controller;
    setLoadingDirectory(true);
    setDirectoryError("");
    try {
      const [draftsRes, confirmedRes] = await Promise.all([
        listExamBlueprintDrafts(controller.signal),
        listConfirmedExamBlueprints(controller.signal),
      ]);
      if (controller.signal.aborted) return;
      setSavedDrafts(draftsRes.drafts);
      setConfirmedBlueprints(confirmedRes.blueprints);
      try {
        const assessmentsRes = await listGeneratedExamAssessments(undefined, controller.signal);
        if (!controller.signal.aborted) {
          setGeneratedAssessments(assessmentsRes.assessments);
        }
      } catch {
        // Generated assessments directory is optional when the assessments route is unmounted.
      }
    } catch (error: unknown) {
      if (controller.signal.aborted) return;
      if (isApiClientError(error) && error.kind === "aborted") return;
      setDirectoryError(formatApiError(error, "Could not load saved drafts and blueprints."));
    } finally {
      if (!controller.signal.aborted) {
        setLoadingDirectory(false);
      }
    }
  }, []);

  const advanceWorkspaceOwnership = useCallback((nextDraftId: string | undefined) => {
    workspaceEpochRef.current += 1;
    activeDraftIdRef.current = nextDraftId;
    setPendingReviewNotes({});
    setFindingsSyncEpoch((n) => n + 1);
    saveAbortRef.current?.abort();
    saveAbortRef.current = null;
    savingRef.current = false;
    setSaving(false);
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = null;
    confirmingRef.current = false;
    setConfirming(false);
    setSaveError("");
    setStaleConflict(false);
    setConfirmError("");
    setStaleConfirmationInfo(null);
  }, []);

  const openSavedDraft = useCallback(
    async (
      draftId: string,
      options?: { readonly notice?: string; readonly updateUrl?: boolean },
    ) => {
      recordAbortRef.current?.abort();
      const controller = new AbortController();
      recordAbortRef.current = controller;
      const seq = ++recordSeqRef.current;
      loadingRecordRef.current = true;

      setLoadingRecord(true);
      setLoadRecordError("");
      setPendingConfirmation(null);

      try {
        const detail = await getExamBlueprintDraft(draftId, controller.signal);
        if (controller.signal.aborted || recordSeqRef.current !== seq) return;
        const { source, accountingSummary } = await requestSource(
          detail.draft.sourceDocumentId,
          controller.signal,
        );
        if (controller.signal.aborted || recordSeqRef.current !== seq) return;

        advanceWorkspaceOwnership(detail.draft.id);
        setActiveConfirmedView(undefined);
        setActiveGeneratedView(undefined);
        setSession({
          persistence: "persisted",
          mode: detail.draft.extractionMode,
          record: detail.draft,
          eligibility: detail.eligibility,
          confirmations: detail.confirmations,
          candidate: detail.draft.originalCandidate,
          source,
          ...(accountingSummary !== undefined ? { accountingSummary } : {}),
        });
        setDraft(
          hydrateWorkingDraftFromRecord(detail.draft.workingDraft, detail.draft.originalCandidate),
        );
        setReviewDecisions(toLocalReviewDecisionsMap(detail.draft.reviewDecisions));
        setPickerOpen(false);
        setActiveTab("review");
        setEntityFilterId(null);
        setHighlightedEntityId(null);
        setFocusedSegmentId(undefined);
        if (options?.notice) {
          setExtractionNotice(options.notice);
        }
        if (options?.updateUrl !== false) {
          setSearchParams({ draft: detail.draft.id }, { replace: true });
        }
      } catch (error: unknown) {
        if (recordSeqRef.current !== seq) return;
        if (isApiClientError(error) && error.kind === "aborted") return;
        setLoadRecordError(formatApiError(error, "Could not load the saved blueprint draft."));
      } finally {
        if (recordSeqRef.current === seq) {
          recordAbortRef.current = null;
          loadingRecordRef.current = false;
          setLoadingRecord(false);
        }
      }
    },
    [advanceWorkspaceOwnership, setSearchParams],
  );

  const openConfirmedBlueprint = useCallback(
    async (
      blueprintId: string,
      options?: { readonly notice?: string; readonly updateUrl?: boolean },
    ) => {
      recordAbortRef.current?.abort();
      const controller = new AbortController();
      recordAbortRef.current = controller;
      const seq = ++recordSeqRef.current;
      loadingRecordRef.current = true;

      setLoadingRecord(true);
      setLoadRecordError("");
      setPendingConfirmation(null);

      try {
        const detail = await getConfirmedExamBlueprint(blueprintId, controller.signal);
        if (controller.signal.aborted || recordSeqRef.current !== seq) return;
        let source: SourceDocument | undefined;
        try {
          const loaded = await requestSource(
            detail.confirmation.sourceDocumentId,
            controller.signal,
          );
          source = loaded.source;
        } catch {
          source = undefined;
        }
        if (controller.signal.aborted || recordSeqRef.current !== seq) return;

        advanceWorkspaceOwnership(undefined);
        setActiveGeneratedView(undefined);
        setActiveConfirmedView({
          confirmation: detail.confirmation,
          ...(source !== undefined ? { source } : {}),
        });
        setPickerOpen(false);
        setExtractionNotice(options?.notice ?? "");
        if (options?.updateUrl !== false) {
          setSearchParams({ blueprint: detail.confirmation.blueprintId }, { replace: true });
        }
      } catch (error: unknown) {
        if (recordSeqRef.current !== seq) return;
        if (isApiClientError(error) && error.kind === "aborted") return;
        setLoadRecordError(formatApiError(error, "Could not load the confirmed blueprint."));
      } finally {
        if (recordSeqRef.current === seq) {
          recordAbortRef.current = null;
          loadingRecordRef.current = false;
          setLoadingRecord(false);
        }
      }
    },
    [advanceWorkspaceOwnership, setSearchParams],
  );

  const openGeneratedAssessment = useCallback(
    async (
      assessmentId: string,
      options?: { readonly notice?: string; readonly updateUrl?: boolean },
    ) => {
      recordAbortRef.current?.abort();
      const controller = new AbortController();
      recordAbortRef.current = controller;
      const seq = ++recordSeqRef.current;
      loadingRecordRef.current = true;

      setLoadingRecord(true);
      setLoadRecordError("");
      setPendingConfirmation(null);

      try {
        const detail = await getGeneratedExamAssessment(assessmentId, controller.signal);
        if (controller.signal.aborted || recordSeqRef.current !== seq) return;

        advanceWorkspaceOwnership(undefined);
        setActiveConfirmedView(undefined);
        setActiveGeneratedView({
          assessment: detail.assessment,
          summary: detail.summary,
          ...(detail.confirmation !== undefined ? { confirmation: detail.confirmation } : {}),
        });
        setPickerOpen(false);
        setExtractionNotice(options?.notice ?? "");
        if (options?.updateUrl !== false) {
          setSearchParams({ assessment: detail.assessment.id }, { replace: true });
        }
      } catch (error: unknown) {
        if (recordSeqRef.current !== seq) return;
        if (isApiClientError(error) && error.kind === "aborted") return;
        setLoadRecordError(formatApiError(error, "Could not load the examination assessment."));
      } finally {
        if (recordSeqRef.current === seq) {
          recordAbortRef.current = null;
          loadingRecordRef.current = false;
          setLoadingRecord(false);
        }
      }
    },
    [advanceWorkspaceOwnership, setSearchParams],
  );

  const handleGeneratedAssessment = useCallback(
    (result: GenerateExamAssessmentResponse) => {
      if (
        !activeConfirmedView ||
        (result.assessment.blueprintId !== undefined &&
          activeConfirmedView.confirmation.blueprintId.toLowerCase() !==
            result.assessment.blueprintId.toLowerCase())
      ) {
        return;
      }
      const confirmationSummary = confirmedBlueprints.find(
        (item) =>
          item.blueprintId.toLowerCase() ===
          activeConfirmedView.confirmation.blueprintId.toLowerCase(),
      );
      advanceWorkspaceOwnership(undefined);
      setActiveConfirmedView(undefined);
      setActiveGeneratedView({
        assessment: result.assessment,
        summary: result.summary,
        ...(confirmationSummary !== undefined ? { confirmation: confirmationSummary } : {}),
        ...(result.execution !== undefined ? { execution: result.execution } : {}),
      });
      setPickerOpen(false);
      const provenance = resolveExamGenerationProvenance(result.summary);
      setExtractionNotice(
        result.deduplicated
          ? provenance === "live-gemini"
            ? "Recovered previously committed live Gemini examination draft without sending a new provider request."
            : "Retrieved previously persisted examination draft for this submission."
          : provenance === "live-gemini"
            ? "Generated and persisted live Gemini examination draft."
            : provenance === "openai-compatible"
              ? "Saved the AI generated examination draft."
              : provenance === "mock"
                ? "Generated and persisted examination draft (offline mock)."
                : "Saved the examination assessment.",
      );
      setSearchParams({ assessment: result.assessment.id }, { replace: true });
      void refreshDirectory();
    },
    [
      activeConfirmedView,
      advanceWorkspaceOwnership,
      confirmedBlueprints,
      refreshDirectory,
      setSearchParams,
    ],
  );

  const cancelRecordLoad = useCallback(() => {
    const controller = recordAbortRef.current;
    if (!controller) return;
    recordSeqRef.current += 1;
    recordAbortRef.current = null;
    loadingRecordRef.current = false;
    setLoadingRecord(false);
    setExtractionNotice("Loading saved blueprint record was cancelled.");
    controller.abort();
  }, []);

  const refreshAiCapabilities = useCallback(async (documentId?: string) => {
    aiCapabilitiesAbortRef.current?.abort();
    const controller = new AbortController();
    aiCapabilitiesAbortRef.current = controller;
    const seq = ++aiCapabilitiesSeqRef.current;

    setLoadingAiCapabilities(true);
    setAiCapabilitiesError("");

    try {
      const result = await getExamBlueprintExtractionCapabilities(documentId, controller.signal);
      if (controller.signal.aborted || aiCapabilitiesSeqRef.current !== seq) return;
      setAiCapabilities(result);
    } catch (error: unknown) {
      if (controller.signal.aborted || aiCapabilitiesSeqRef.current !== seq) return;
      if (isApiClientError(error) && error.kind === "aborted") return;
      // Treat an unmounted capabilities endpoint (404) as disabled-by-default without blocking offline workflows.
      if (isApiClientError(error) && error.kind === "http" && error.status === 404) {
        setAiCapabilities({
          defaultMode: "offline",
          aiAssistEnabled: false,
          aiAssistAvailable: false,
          unavailableCode: "disabled",
          unavailableMessage:
            "AI-assisted Gemini blueprint extraction is disabled on this server. Offline deterministic extraction remains the default.",
          requiresExternalDisclosure: true,
        });
        return;
      }
      setAiCapabilitiesError(formatApiError(error, "Could not check AI extraction availability."));
    } finally {
      if (aiCapabilitiesSeqRef.current === seq) {
        aiCapabilitiesAbortRef.current = null;
        setLoadingAiCapabilities(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshDirectory();
    return () => {
      directoryAbortRef.current?.abort();
      recordAbortRef.current?.abort();
      pickerAbortRef.current?.abort();
      extractAbortRef.current?.abort();
      saveAbortRef.current?.abort();
      confirmAbortRef.current?.abort();
      aiCapabilitiesAbortRef.current?.abort();
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, [refreshDirectory]);

  const activeAiTargetDocumentId =
    session && !activeConfirmedView && !activeGeneratedView && !pickerOpen
      ? session.source.id
      : pickerSource?.id;

  useEffect(() => {
    const normalizedNext = activeAiTargetDocumentId?.toLowerCase();
    if (lastAiDocumentIdRef.current !== normalizedNext) {
      lastAiDocumentIdRef.current = normalizedNext;
      setAiDisclosureAcknowledged(false);
      setAiGuidance("");
      setRecoverableAiAttempt(null);
    }
    if (!activeAiTargetDocumentId) {
      aiCapabilitiesAbortRef.current?.abort();
      setAiCapabilities(undefined);
      setAiCapabilitiesError("");
      setLoadingAiCapabilities(false);
      return;
    }
    void refreshAiCapabilities(activeAiTargetDocumentId);
  }, [activeAiTargetDocumentId, refreshAiCapabilities]);

  useEffect(() => {
    if (initialQueryHandledRef.current) return;
    initialQueryHandledRef.current = true;
    const assessmentParam = searchParams.get("assessment");
    const blueprintParam = searchParams.get("blueprint");
    const draftParam = searchParams.get("draft");
    if (assessmentParam) {
      void openGeneratedAssessment(assessmentParam, { updateUrl: false });
    } else if (blueprintParam) {
      void openConfirmedBlueprint(blueprintParam, { updateUrl: false });
    } else if (draftParam) {
      void openSavedDraft(draftParam, { updateUrl: false });
    }
  }, [openConfirmedBlueprint, openGeneratedAssessment, openSavedDraft, searchParams]);

  const loadPickerSource = useCallback((id: string) => {
    if (extractingRef.current) return;
    pickerAbortRef.current?.abort();
    const controller = new AbortController();
    pickerAbortRef.current = controller;
    const seq = ++pickerSeqRef.current;

    setSelectedSourceId(id);
    setPickerSource(undefined);
    setPickerAccounting(undefined);
    setPickerError("");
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
          setPickerError(formatApiError(error, "Could not load selected source."));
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
    async (target: ExtractionTarget) => {
      const {
        kind,
        mode,
        source: targetSource,
        accounting: targetAccounting,
        guidance: targetGuidance,
        externalProviderAcknowledged,
        stagedCandidateId,
        requestId,
      } = target;
      const isRecoveryOperation = kind === "recover-staged";
      if (targetSource.status === "unusable") return;

      extractAbortRef.current?.abort();
      const controller = new AbortController();
      extractAbortRef.current = controller;
      const seq = ++extractSeqRef.current;
      const startEpoch = workspaceEpochRef.current;
      extractingRef.current = true;

      setExtracting(true);
      setExtractingMode(mode);
      setExtractingIsRecovery(isRecoveryOperation);
      setExtractingFileName(targetSource.fileName);
      setFailedExtraction(null);
      setExtractionNotice("");
      setSaveError("");
      setStaleConflict(false);
      setConfirmError("");
      setLoadRecordError("");
      setPendingConfirmation(null);

      try {
        if (kind === "create-draft") {
          const detail = await createExamBlueprintDraft(targetSource.id, controller.signal, {
            mode,
            ...(stagedCandidateId !== undefined ? { stagedCandidateId } : {}),
          });
          if (
            controller.signal.aborted ||
            extractSeqRef.current !== seq ||
            workspaceEpochRef.current !== startEpoch
          ) {
            return;
          }
          advanceWorkspaceOwnership(detail.draft.id);
          setActiveConfirmedView(undefined);
          setActiveGeneratedView(undefined);
          setSession({
            persistence: "persisted",
            mode: detail.draft.extractionMode,
            record: detail.draft,
            eligibility: detail.eligibility,
            confirmations: detail.confirmations,
            candidate: detail.draft.originalCandidate,
            source: targetSource,
            ...(targetAccounting !== undefined ? { accountingSummary: targetAccounting } : {}),
          });
          setDraft(
            hydrateWorkingDraftFromRecord(
              detail.draft.workingDraft,
              detail.draft.originalCandidate,
            ),
          );
          setReviewDecisions(toLocalReviewDecisionsMap(detail.draft.reviewDecisions));
          setPickerOpen(false);
          setActiveTab("review");
          setEntityFilterId(null);
          setHighlightedEntityId(null);
          setFocusedSegmentId(undefined);
          setExtractionNotice(
            detail.draft.extractionMode === "openai-compatible"
              ? `Created saved working draft (Revision ${detail.draft.revision}) from AI extraction of ${targetSource.fileName}.`
              : isAiMode(detail.draft.extractionMode)
                ? `Created saved working draft (Revision ${detail.draft.revision}) from Gemini AI extraction of ${targetSource.fileName}.`
                : `Created saved working draft (Revision ${detail.draft.revision}) from ${targetSource.fileName}.`,
          );
          setSearchParams({ draft: detail.draft.id }, { replace: true });
          void refreshDirectory();
          return;
        }

        const response = isRecoveryOperation
          ? await recoverExamBlueprintCandidate(targetSource.id, requestId!, controller.signal, {
              mode: isAiMode(mode) ? mode : undefined,
              ...(targetGuidance !== undefined ? { guidance: targetGuidance } : {}),
            })
          : await extractExamBlueprintCandidate(targetSource.id, controller.signal, {
              mode,
              ...(targetGuidance !== undefined ? { guidance: targetGuidance } : {}),
              ...(externalProviderAcknowledged !== undefined
                ? { externalProviderAcknowledged }
                : {}),
              ...(requestId !== undefined ? { requestId } : {}),
            });
        if (
          controller.signal.aborted ||
          extractSeqRef.current !== seq ||
          workspaceEpochRef.current !== startEpoch
        ) {
          return;
        }
        advanceWorkspaceOwnership(undefined);
        setActiveConfirmedView(undefined);
        setActiveGeneratedView(undefined);
        setSession({
          persistence: "ephemeral",
          mode: response.mode,
          ...(response.provenance !== undefined ? { provenance: response.provenance } : {}),
          ...(response.stagedCandidateId !== undefined
            ? { stagedCandidateId: response.stagedCandidateId }
            : {}),
          candidate: response.candidate,
          source: targetSource,
          ...(targetAccounting !== undefined ? { accountingSummary: targetAccounting } : {}),
        });
        setDraft(createWorkingDraft(response.candidate));
        setReviewDecisions(new Map());
        setPickerOpen(false);
        const activeElement = typeof document !== "undefined" ? document.activeElement : null;
        const shouldMoveFocusToReviewTab =
          activeElement !== null &&
          (activeElement === tabRefs.current.preview || activeElement === tabRefs.current.source);
        setActiveTab("review");
        if (shouldMoveFocusToReviewTab) {
          tabRefs.current.review?.focus();
        }
        setEntityFilterId(null);
        setHighlightedEntityId(null);
        setFocusedSegmentId(undefined);
        setSearchParams({}, { replace: true });
        if (isAiMode(response.mode)) {
          setRecoverableAiAttempt(null);
          setAiDisclosureAcknowledged(false);
          setExtractionNotice(
            response.mode === "openai-compatible"
              ? response.recovered
                ? "Recovered the staged AI blueprint candidate. Review it, then create a saved draft."
                : `Extracted an unsaved blueprint candidate with ${response.provenance?.modelId ?? "your configured AI server"}. Review it, then create a saved draft.`
              : response.recovered === true
                ? `Recovered staged Gemini AI blueprint candidate (${response.provenance?.modelId ?? "gemini-4-hydrogen"}) without invoking Gemini again. Review all sections, marks, and findings, then create a saved draft to persist and confirm.`
                : `Extracted unsaved blueprint candidate with Gemini AI (${response.provenance?.modelId ?? "gemini-4-hydrogen"}). Review all sections, marks, and findings, then create a saved draft to persist and confirm.`,
          );
          void refreshAiCapabilities(targetSource.id);
        }
      } catch (error: unknown) {
        if (extractSeqRef.current !== seq) return;
        if (isAiMode(mode)) {
          setAiDisclosureAcknowledged(false);
          void refreshAiCapabilities(targetSource.id);
        }
        if (isApiClientError(error) && error.kind === "aborted") {
          setExtractionNotice(
            isAiMode(mode)
              ? isRecoveryOperation
                ? "Staged result recovery was cancelled. Your current workspace remains intact."
                : "AI-assisted extraction was cancelled in this workspace. Your previous candidate, edits, and guidance remain intact while the server settles safely."
              : "Blueprint extraction was cancelled.",
          );
          return;
        }
        const rawMessage = formatApiError(error, "Blueprint extraction failed.");
        const canOfferRecovery =
          isAiMode(mode) &&
          kind !== "create-draft" &&
          requestId !== undefined &&
          isAmbiguousTransportInterruption(error);
        if (canOfferRecovery) {
          setRecoverableAiAttempt({
            mode,
            requestId,
            source: targetSource,
            ...(targetAccounting !== undefined ? { accounting: targetAccounting } : {}),
            ...(targetGuidance !== undefined ? { guidance: targetGuidance } : {}),
            message: rawMessage,
          });
        } else if (isRecoveryOperation) {
          setRecoverableAiAttempt(null);
        }
        setFailedExtraction({
          kind,
          mode,
          source: targetSource,
          ...(targetAccounting !== undefined ? { accounting: targetAccounting } : {}),
          ...(targetGuidance !== undefined ? { guidance: targetGuidance } : {}),
          ...(stagedCandidateId !== undefined ? { stagedCandidateId } : {}),
          ...(requestId !== undefined ? { requestId } : {}),
          message: isAiMode(mode)
            ? kind === "create-draft"
              ? `${rawMessage} Your staged ${mode === "openai-compatible" ? "AI" : "Gemini"} candidate and workspace remain intact. Retry saving the draft without calling ${blueprintProviderLabel(mode)} again.`
              : isRecoveryOperation && !canOfferRecovery
                ? `${rawMessage} Your previous candidate, edits, and guidance remain intact.`
                : canOfferRecovery
                  ? mode === "openai-compatible"
                    ? `${rawMessage} No automatic retry was performed. Check whether the server staged the result.`
                    : `${rawMessage} Your previous candidate, edits, and guidance remain intact. No automatic retry was performed — you can check whether the server already staged the result for this request ID.`
                  : `${rawMessage} Your previous candidate, edits, and guidance remain intact. No automatic retry was performed.`
            : rawMessage,
        });
      } finally {
        if (extractSeqRef.current === seq) {
          extractAbortRef.current = null;
          extractingRef.current = false;
          setExtracting(false);
          setExtractingMode("offline");
          setExtractingIsRecovery(false);
          setExtractingFileName("");
        }
      }
    },
    [advanceWorkspaceOwnership, refreshAiCapabilities, refreshDirectory, setSearchParams],
  );

  const cancelExtraction = useCallback(() => {
    const controller = extractAbortRef.current;
    if (!controller) return;
    const wasLiveAi = isAiMode(extractingMode);
    const refreshDocId = activeAiTargetDocumentId;
    extractSeqRef.current += 1;
    extractAbortRef.current = null;
    extractingRef.current = false;
    setExtracting(false);
    setExtractingMode("offline");
    setExtractingFileName("");
    setExtractionNotice(
      wasLiveAi
        ? "AI-assisted extraction was cancelled in this workspace. Your previous candidate, edits, and guidance remain intact while the server settles safely."
        : "Blueprint extraction was cancelled.",
    );
    controller.abort();
    if (wasLiveAi) {
      setAiDisclosureAcknowledged(false);
      if (refreshDocId) {
        void refreshAiCapabilities(refreshDocId);
      }
    }
  }, [activeAiTargetDocumentId, extractingMode, refreshAiCapabilities]);

  const originalLabelsById = useMemo(
    () => (session ? computeDerivedLabels(session.candidate) : new Map()),
    [session],
  );

  const evaluation = useMemo(() => {
    if (!session || !draft) return undefined;
    return evaluateWorkingDraft(draft, session.candidate);
  }, [draft, session]);

  const isPersistedSession = session?.persistence === "persisted";

  const hasUnsavedDraftOrDecisionChanges = useMemo(() => {
    if (!session || !draft) return false;
    if (session.persistence === "persisted") {
      return haveUnsavedDraftOrDecisionChanges(
        draft,
        reviewDecisions,
        session.record.workingDraft,
        session.record.reviewDecisions,
      );
    }
    return evaluation?.isDirty ?? false;
  }, [draft, evaluation?.isDirty, reviewDecisions, session]);

  const pendingReviewNoteCount = useMemo(() => {
    if (!isPersistedSession) return 0;
    let count = 0;
    for (const [findingKey, value] of Object.entries(pendingReviewNotes)) {
      const baselineNote = reviewDecisions.get(findingKey)?.note ?? "";
      if (value !== baselineNote) {
        count += 1;
      }
    }
    return count;
  }, [isPersistedSession, pendingReviewNotes, reviewDecisions]);

  const hasPendingReviewNotes = pendingReviewNoteCount > 0;
  const hasUnsavedChanges = hasUnsavedDraftOrDecisionChanges || hasPendingReviewNotes;

  const isDirtyFromCandidate = evaluation?.isDirty ?? false;

  const hasUnsavedChangesRef = useRef(hasUnsavedChanges);
  useEffect(() => {
    hasUnsavedChangesRef.current = hasUnsavedChanges;
  }, [hasUnsavedChanges]);

  // Warn before browser refresh / tab close while unsaved edits exist.
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [hasUnsavedChanges]);

  // Intercept in-app navigation link clicks (Sidebar, Mobile nav, Back to Dashboard, Upload new)
  // while unsaved edits exist under React Router Declarative Mode.
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const onDocumentClickCapture = (event: MouseEvent) => {
      if (
        !hasUnsavedChangesRef.current ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;
      const rawHref = anchor.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#")) return;
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (parsedUrl.origin !== window.location.origin) return;
      if (parsedUrl.pathname === APP_ROUTES.exam) return;

      event.preventDefault();
      event.stopPropagation();
      const label = anchor.textContent?.trim() || "another page";
      setPendingConfirmation({
        kind: "navigate",
        to: `${parsedUrl.pathname}${parsedUrl.search}${parsedUrl.hash}`,
        label,
      });
    };
    document.addEventListener("click", onDocumentClickCapture, true);
    return () => {
      document.removeEventListener("click", onDocumentClickCapture, true);
    };
  }, [hasUnsavedChanges]);

  const handleGuardedLinkClick = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>, to: string, label: string) => {
      if (
        !hasUnsavedChangesRef.current ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setPendingConfirmation({ kind: "navigate", to, label });
    },
    [],
  );

  const requestSaveDraft = useCallback(async () => {
    if (
      !session ||
      session.persistence !== "persisted" ||
      !draft ||
      extractingRef.current ||
      loadingRecordRef.current ||
      savingRef.current ||
      confirmingRef.current
    ) {
      return;
    }

    const capturedEpoch = workspaceEpochRef.current;
    const capturedDraftId = session.record.id;
    const controller = new AbortController();
    saveAbortRef.current?.abort();
    saveAbortRef.current = controller;

    savingRef.current = true;
    setSaving(true);
    setSaveError("");
    setStaleConflict(false);
    setConfirmError("");

    try {
      const detail = await saveExamBlueprintDraft(
        capturedDraftId,
        {
          expectedRevision: session.record.revision,
          workingDraft: serializeWorkingDraftForSave(draft),
          reviewDecisions: serializeReviewDecisionsForSave(reviewDecisions),
        },
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        workspaceEpochRef.current !== capturedEpoch ||
        activeDraftIdRef.current !== capturedDraftId
      ) {
        return;
      }
      setStaleConfirmationInfo(null);
      setSession((prev) =>
        prev && prev.persistence === "persisted" && prev.record.id === capturedDraftId
          ? {
              ...prev,
              record: detail.draft,
              eligibility: detail.eligibility,
              confirmations: detail.confirmations,
              candidate: detail.draft.originalCandidate,
            }
          : prev,
      );
      setDraft(
        hydrateWorkingDraftFromRecord(detail.draft.workingDraft, detail.draft.originalCandidate),
      );
      setReviewDecisions(toLocalReviewDecisionsMap(detail.draft.reviewDecisions));
      setExtractionNotice(`Saved working draft (Revision ${detail.draft.revision}).`);
      void refreshDirectory();
    } catch (error: unknown) {
      if (
        controller.signal.aborted ||
        workspaceEpochRef.current !== capturedEpoch ||
        activeDraftIdRef.current !== capturedDraftId
      ) {
        return;
      }
      if (isApiClientError(error) && error.kind === "aborted") {
        return;
      }
      if (isApiClientError(error) && error.kind === "http" && error.status === 409) {
        setStaleConflict(true);
      }
      setSaveError(formatApiError(error, "Could not save the working draft."));
    } finally {
      if (saveAbortRef.current === controller) {
        saveAbortRef.current = null;
        savingRef.current = false;
        setSaving(false);
      }
    }
  }, [draft, refreshDirectory, reviewDecisions, session]);

  const requestConfirmBlueprint = useCallback(async () => {
    if (
      !session ||
      session.persistence !== "persisted" ||
      hasUnsavedChanges ||
      staleConfirmationInfo !== null ||
      extractingRef.current ||
      loadingRecordRef.current ||
      savingRef.current ||
      confirmingRef.current
    ) {
      return;
    }

    const capturedEpoch = workspaceEpochRef.current;
    const capturedDraftId = session.record.id;
    const capturedRevision = session.record.revision;
    const capturedSource = session.source;
    const controller = new AbortController();
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = controller;

    confirmingRef.current = true;
    setConfirming(true);
    setConfirmError("");
    setSaveError("");

    try {
      const result = await confirmExamBlueprintDraft(
        capturedDraftId,
        capturedRevision,
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        workspaceEpochRef.current !== capturedEpoch ||
        activeDraftIdRef.current !== capturedDraftId
      ) {
        return;
      }
      advanceWorkspaceOwnership(undefined);
      setSession((prev) =>
        prev && prev.persistence === "persisted" && prev.record.id === capturedDraftId
          ? {
              ...prev,
              record: result.draft,
              eligibility: result.eligibility,
              confirmations: result.confirmations,
              candidate: result.draft.originalCandidate,
            }
          : prev,
      );
      setActiveConfirmedView({
        confirmation: result.confirmation,
        source: capturedSource,
      });
      setExtractionNotice(
        `Blueprint confirmed and persisted (Snapshot from Draft Revision ${result.confirmation.draftRevision}).`,
      );
      setSearchParams({ blueprint: result.confirmation.blueprintId }, { replace: true });
      void refreshDirectory();
    } catch (error: unknown) {
      if (
        controller.signal.aborted ||
        workspaceEpochRef.current !== capturedEpoch ||
        activeDraftIdRef.current !== capturedDraftId
      ) {
        return;
      }
      if (isApiClientError(error) && error.kind === "aborted") {
        return;
      }
      setConfirmError(formatApiError(error, "Blueprint confirmation failed."));
      if (
        isApiClientError(error) &&
        error.kind === "http" &&
        (error.status === 409 || error.status === 422)
      ) {
        try {
          const refreshed = await getExamBlueprintDraft(capturedDraftId, controller.signal);
          if (
            controller.signal.aborted ||
            workspaceEpochRef.current !== capturedEpoch ||
            activeDraftIdRef.current !== capturedDraftId
          ) {
            return;
          }
          // Revision-bound guard (PF064A-02): never apply revision N+1 eligibility or confirmed
          // state onto a workspace still displaying revision N.
          if (refreshed.draft.revision !== capturedRevision) {
            const latestConfirmed = refreshed.confirmations[0];
            setStaleConfirmationInfo({
              latestRevision: refreshed.draft.revision,
              ...(latestConfirmed !== undefined
                ? { latestConfirmedRevision: latestConfirmed.draftRevision }
                : {}),
            });
          } else {
            setStaleConfirmationInfo(null);
            setSession((prev) =>
              prev &&
              prev.persistence === "persisted" &&
              prev.record.id === refreshed.draft.id &&
              prev.record.revision === refreshed.draft.revision
                ? {
                    ...prev,
                    eligibility: refreshed.eligibility,
                    confirmations: refreshed.confirmations,
                  }
                : prev,
            );
          }
        } catch {
          // Keep current local state intact if refresh also fails.
        }
      }
    } finally {
      if (confirmAbortRef.current === controller) {
        confirmAbortRef.current = null;
        confirmingRef.current = false;
        setConfirming(false);
      }
    }
  }, [
    advanceWorkspaceOwnership,
    hasUnsavedChanges,
    refreshDirectory,
    session,
    setSearchParams,
    staleConfirmationInfo,
  ]);

  const requestExtraction = (target: ExtractionTarget) => {
    if (
      target.source.status === "unusable" ||
      extracting ||
      extractingRef.current ||
      loadingRecordRef.current ||
      savingRef.current ||
      confirmingRef.current
    ) {
      return;
    }
    if (session && hasUnsavedChanges) {
      setPendingConfirmation(target);
      return;
    }
    void runExtraction(target);
  };

  const requestCreateDraftForPickerSource = () => {
    if (!pickerSource) return;
    requestExtraction({
      kind: "create-draft",
      mode: "offline",
      source: pickerSource,
      ...(pickerAccounting !== undefined ? { accounting: pickerAccounting } : {}),
    });
  };

  const requestExtractForPickerSource = () => {
    if (!pickerSource) return;
    requestExtraction({
      kind: "extract",
      mode: "offline",
      source: pickerSource,
      ...(pickerAccounting !== undefined ? { accounting: pickerAccounting } : {}),
    });
  };

  const requestAiExtractForSource = (
    targetSource: SourceDocument,
    targetAccounting?: IngestionAccountingSummary,
  ) => {
    if (
      providerPending ||
      providerFailed ||
      !aiDisclosureAcknowledged ||
      !aiCapabilities?.aiAssistAvailable
    )
      return;
    // PF063C-03: Never send browser guidance when operator-configured fixed guidance is bound on the server.
    const effectiveGuidance =
      aiCapabilities.documentAuthorization?.guidanceMode === "fixed" ? "" : aiGuidance.trim();
    const requestId = createLogicalExtractionRequestId();
    requestExtraction({
      kind: session ? "reextract" : "extract",
      mode: aiExtractionMode,
      source: targetSource,
      ...(targetAccounting !== undefined ? { accounting: targetAccounting } : {}),
      ...(effectiveGuidance ? { guidance: effectiveGuidance } : {}),
      externalProviderAcknowledged: true,
      requestId,
    });
  };

  const requestRecoverStagedAiResult = () => {
    if (!recoverableAiAttempt) return;
    requestExtraction({
      kind: "recover-staged",
      mode: recoverableAiAttempt.mode,
      source: recoverableAiAttempt.source,
      ...(recoverableAiAttempt.accounting !== undefined
        ? { accounting: recoverableAiAttempt.accounting }
        : {}),
      ...(recoverableAiAttempt.guidance !== undefined
        ? { guidance: recoverableAiAttempt.guidance }
        : {}),
      requestId: recoverableAiAttempt.requestId,
    });
  };

  const requestRetrySaveStagedDraft = () => {
    if (
      !failedExtraction ||
      failedExtraction.kind !== "create-draft" ||
      !isAiMode(failedExtraction.mode) ||
      !failedExtraction.stagedCandidateId
    ) {
      return;
    }
    requestExtraction({
      kind: "create-draft",
      mode: failedExtraction.mode,
      source: failedExtraction.source,
      ...(failedExtraction.accounting !== undefined
        ? { accounting: failedExtraction.accounting }
        : {}),
      stagedCandidateId: failedExtraction.stagedCandidateId,
    });
  };

  const requestReextract = () => {
    if (!session) return;
    requestExtraction({
      kind: "reextract",
      mode: "offline",
      source: session.source,
      ...(session.accountingSummary !== undefined ? { accounting: session.accountingSummary } : {}),
    });
  };

  const requestRetryExtraction = () => {
    if (!failedExtraction || isAiMode(failedExtraction.mode)) return;
    requestExtraction({
      kind: failedExtraction.kind,
      mode: failedExtraction.mode,
      source: failedExtraction.source,
      ...(failedExtraction.accounting !== undefined
        ? { accounting: failedExtraction.accounting }
        : {}),
    });
  };

  const requestResetDraft = () => {
    if (!session || !isDirtyFromCandidate || extracting || extractingRef.current) return;
    setPendingConfirmation({ kind: "reset" });
  };

  const requestResetToSaved = () => {
    if (
      !session ||
      session.persistence !== "persisted" ||
      !hasUnsavedChanges ||
      extracting ||
      extractingRef.current
    ) {
      return;
    }
    setPendingConfirmation({ kind: "reset-to-saved" });
  };

  const requestReloadLatestRevision = (draftId: string) => {
    if (
      extractingRef.current ||
      loadingRecordRef.current ||
      savingRef.current ||
      confirmingRef.current
    ) {
      return;
    }
    if (session && hasUnsavedChanges) {
      setPendingConfirmation({ kind: "reload-latest", draftId });
      return;
    }
    void openSavedDraft(draftId, {
      notice: "Reloaded the latest saved revision from SQLite.",
    });
  };

  const requestOpenDraft = (draftId: string) => {
    if (
      extractingRef.current ||
      loadingRecordRef.current ||
      savingRef.current ||
      confirmingRef.current
    ) {
      return;
    }
    if (session && hasUnsavedChanges) {
      setPendingConfirmation({ kind: "open-draft", draftId });
      return;
    }
    void openSavedDraft(draftId);
  };

  const requestOpenConfirmed = (blueprintId: string) => {
    if (
      extractingRef.current ||
      loadingRecordRef.current ||
      savingRef.current ||
      confirmingRef.current
    ) {
      return;
    }
    if (session && hasUnsavedChanges) {
      setPendingConfirmation({ kind: "open-confirmed", blueprintId });
      return;
    }
    void openConfirmedBlueprint(blueprintId);
  };

  const requestOpenGenerated = (assessmentId: string) => {
    if (
      extractingRef.current ||
      loadingRecordRef.current ||
      savingRef.current ||
      confirmingRef.current
    ) {
      return;
    }
    if (session && hasUnsavedChanges) {
      setPendingConfirmation({ kind: "open-generated", assessmentId });
      return;
    }
    void openGeneratedAssessment(assessmentId);
  };

  const confirmPendingAction = () => {
    if (
      !pendingConfirmation ||
      extracting ||
      extractingRef.current ||
      loadingRecordRef.current ||
      savingRef.current ||
      confirmingRef.current
    ) {
      return;
    }
    const action = pendingConfirmation;
    setPendingConfirmation(null);
    if (action.kind === "reset") {
      if (!session) return;
      setDraft(createWorkingDraft(session.candidate));
      setEntityFilterId(null);
      setHighlightedEntityId(null);
      setExtractionNotice("Working draft restored to the original extracted candidate.");
      return;
    }
    if (action.kind === "reset-to-saved") {
      if (!session || session.persistence !== "persisted") return;
      setDraft(
        hydrateWorkingDraftFromRecord(
          session.record.workingDraft,
          session.record.originalCandidate,
        ),
      );
      setReviewDecisions(toLocalReviewDecisionsMap(session.record.reviewDecisions));
      setPendingReviewNotes({});
      setFindingsSyncEpoch((n) => n + 1);
      setSaveError("");
      setStaleConflict(false);
      setExtractionNotice(
        `Discarded unsaved edits and restored saved Revision ${session.record.revision}.`,
      );
      return;
    }
    if (action.kind === "reload-latest") {
      void openSavedDraft(action.draftId, {
        notice: "Reloaded the latest saved revision from SQLite.",
      });
      return;
    }
    if (action.kind === "open-draft") {
      void openSavedDraft(action.draftId);
      return;
    }
    if (action.kind === "open-confirmed") {
      void openConfirmedBlueprint(action.blueprintId);
      return;
    }
    if (action.kind === "open-generated") {
      void openGeneratedAssessment(action.assessmentId);
      return;
    }
    if (action.kind === "navigate") {
      hasUnsavedChangesRef.current = false;
      advanceWorkspaceOwnership(undefined);
      void navigate(action.to);
      return;
    }
    void runExtraction(action);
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

  const activeStepNumber = activeGeneratedView
    ? 5
    : activeConfirmedView
      ? 4
      : !session
        ? extracting
          ? 2
          : pickerSource
            ? 2
            : 1
        : activeTab === "preview" ||
            (session.persistence === "persisted" && session.eligibility.isCurrentRevisionConfirmed)
          ? 4
          : 3;

  const focusedSegmentDisplay = useMemo(() => {
    if (!session || !focusedSegmentId) return undefined;
    return resolveSourceReferenceDisplay(
      { documentId: session.source.id, segmentId: focusedSegmentId },
      session.source,
    );
  }, [focusedSegmentId, session]);

  const busy = extracting || loadingRecord || saving || confirming;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Exam Question Paper Generator"
        description="Select a persisted examination paper, confirm a validated blueprint, select instructional teaching materials, and generate a persisted examination draft."
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="neutral">Module 1</Badge>
            {compatibleModelId ? (
              <Badge variant="primary">{compatibleModelId}</Badge>
            ) : (
              provider.kind === "mock" && (
                <Badge variant="primary">Offline extraction &amp; mock generation</Badge>
              )
            )}
            <Badge variant="success">Blueprint &amp; generation · PF-06.4B</Badge>
          </div>
        }
        action={
          <Link
            to={APP_ROUTES.dashboard}
            onClick={(event) => handleGuardedLinkClick(event, APP_ROUTES.dashboard, "Dashboard")}
            className="inline-flex items-center gap-2 rounded-lg border border-pf-border bg-pf-surface px-3.5 py-2 text-sm font-medium text-pf-text shadow-xs transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Back to Dashboard</span>
          </Link>
        }
      />

      <nav aria-label="Blueprint review workflow steps">
        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-5">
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
                  : pendingConfirmation.kind === "reset-to-saved"
                    ? "This will discard unsaved local edits and restore the last saved revision."
                    : pendingConfirmation.kind === "reload-latest"
                      ? "Reloading the latest saved revision will discard your unsaved local edits and review decisions."
                      : pendingConfirmation.kind === "open-draft"
                        ? "Opening another saved draft will discard your unsaved local edits."
                        : pendingConfirmation.kind === "open-confirmed"
                          ? "Opening the confirmed blueprint view will discard your unsaved local edits."
                          : pendingConfirmation.kind === "open-generated"
                            ? "Opening the selected examination assessment will discard your unsaved local edits."
                            : pendingConfirmation.kind === "navigate"
                              ? `Leaving this page for ${pendingConfirmation.label} will discard your unsaved local edits.`
                              : pendingConfirmation.kind === "recover-staged"
                                ? `Recovering the staged ${pendingConfirmation.mode === "openai-compatible" ? "AI" : "Gemini AI"} result for ${pendingConfirmation.source.fileName} will replace your current unconfirmed draft and discard unsaved local edits.`
                                : pendingConfirmation.kind === "reextract"
                                  ? isAiMode(pendingConfirmation.mode)
                                    ? `Running opt-in ${pendingConfirmation.mode === "openai-compatible" ? "AI" : "Gemini AI"} extraction on ${pendingConfirmation.source.fileName} will replace your current unconfirmed draft and discard unsaved local edits.`
                                    : `Re-extracting ${pendingConfirmation.source.fileName} will replace your current unconfirmed draft.`
                                  : pendingConfirmation.kind === "create-draft"
                                    ? `Creating a new saved draft from ${pendingConfirmation.source.fileName} will discard unsaved local edits in the current workspace.`
                                    : isAiMode(pendingConfirmation.mode)
                                      ? `Running opt-in ${pendingConfirmation.mode === "openai-compatible" ? "AI" : "Gemini AI"} extraction on ${pendingConfirmation.source.fileName} will replace your current unconfirmed draft for ${session?.source.fileName ?? "the previous source"}.`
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
                : pendingConfirmation.kind === "reset-to-saved"
                  ? "Discard edits & revert"
                  : pendingConfirmation.kind === "reload-latest"
                    ? "Discard edits & reload latest"
                    : pendingConfirmation.kind === "open-draft"
                      ? "Discard & resume draft"
                      : pendingConfirmation.kind === "open-confirmed"
                        ? "Discard & view snapshot"
                        : pendingConfirmation.kind === "open-generated"
                          ? "Discard & view assessment"
                          : pendingConfirmation.kind === "navigate"
                            ? "Discard edits & leave"
                            : pendingConfirmation.kind === "recover-staged"
                              ? "Discard edits & recover staged result"
                              : pendingConfirmation.kind === "reextract"
                                ? isAiMode(pendingConfirmation.mode)
                                  ? `Discard edits & extract with ${blueprintProviderLabel(pendingConfirmation.mode)}`
                                  : "Discard edits & re-extract"
                                : pendingConfirmation.kind === "create-draft"
                                  ? "Discard & create draft"
                                  : isAiMode(pendingConfirmation.mode)
                                    ? `Discard edits & extract with ${blueprintProviderLabel(pendingConfirmation.mode)}`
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

      {loadRecordError && (
        <ErrorState
          title="Could not load saved blueprint record"
          message={loadRecordError}
          actionLabel="Dismiss"
          onRetry={() => setLoadRecordError("")}
        />
      )}

      {failedExtraction && (
        <ErrorState
          title={
            isAiMode(failedExtraction.mode)
              ? failedExtraction.kind === "create-draft"
                ? `Could not save staged ${failedExtraction.mode === "openai-compatible" ? "AI" : "Gemini"} blueprint draft for ${failedExtraction.source.fileName}`
                : recoverableAiAttempt?.source.id.toLowerCase() ===
                    failedExtraction.source.id.toLowerCase()
                  ? `${failedExtraction.mode === "openai-compatible" ? "AI-assisted extraction" : "AI-assisted Gemini extraction"} interrupted for ${failedExtraction.source.fileName}`
                  : `${failedExtraction.mode === "openai-compatible" ? "AI-assisted extraction" : "AI-assisted Gemini extraction"} failed for ${failedExtraction.source.fileName}`
              : `Blueprint extraction failed for ${failedExtraction.source.fileName}`
          }
          message={failedExtraction.message}
          actionLabel={
            isAiMode(failedExtraction.mode)
              ? failedExtraction.kind === "create-draft" && failedExtraction.stagedCandidateId
                ? "Retry saving draft"
                : recoverableAiAttempt?.source.id.toLowerCase() ===
                    failedExtraction.source.id.toLowerCase()
                  ? "Recover staged result"
                  : "Dismiss"
              : "Retry extraction"
          }
          onRetry={
            isAiMode(failedExtraction.mode)
              ? failedExtraction.kind === "create-draft" && failedExtraction.stagedCandidateId
                ? !extracting
                  ? requestRetrySaveStagedDraft
                  : undefined
                : recoverableAiAttempt?.source.id.toLowerCase() ===
                    failedExtraction.source.id.toLowerCase()
                  ? !extracting
                    ? requestRecoverStagedAiResult
                    : undefined
                  : () => setFailedExtraction(null)
              : !extracting && failedExtraction.source.status !== "unusable"
                ? requestRetryExtraction
                : undefined
          }
        />
      )}

      {(extracting || loadingRecord) && (
        <Card className="space-y-3 p-6">
          <LoadingState
            message={
              loadingRecord
                ? "Loading saved blueprint record…"
                : isAiMode(extractingMode)
                  ? extractingIsRecovery
                    ? `Checking server for staged ${extractingMode === "openai-compatible" ? "AI" : "Gemini"} result for ${extractingFileName || "selected source"}…`
                    : `Requesting AI-assisted blueprint extraction via ${blueprintProviderLabel(extractingMode)} from ${extractingFileName || "selected source"}…`
                  : `Extracting blueprint candidate offline from ${extractingFileName || "selected source"}…`
            }
            className="border-0 py-4"
          />
          {extracting && isAiMode(extractingMode) && (
            <p className="mx-auto max-w-2xl text-center text-xs leading-5 text-pf-muted">
              {extractingIsRecovery
                ? "Looking up the staged candidate bound to your original logical request ID. No new provider request is authorized during recovery."
                : extractingMode === "openai-compatible"
                  ? "Your configured AI server is processing the source evidence. You can cancel this request. PaperForge does not retry automatically."
                  : "Authorized persisted structural evidence is being processed by Google Gemini. Cancelling stops waiting in this workspace while the server settles the attempt safely; no automatic retries are performed."}
            </p>
          )}
          {extracting && session && (
            <p className="mx-auto max-w-2xl text-center text-xs leading-5 text-pf-muted">
              Editing is temporarily locked while extraction is in progress so in-flight changes are
              not overwritten. Cancel extraction to resume editing your current draft, or switch to
              Blueprint preview or Source evidence to keep inspecting.
            </p>
          )}
          {extracting && (
            <div className="flex justify-center">
              <Button variant="secondary" size="sm" onClick={cancelExtraction}>
                Cancel extraction
              </Button>
            </div>
          )}
          {loadingRecord && !extracting && (
            <div className="flex justify-center">
              <Button variant="secondary" size="sm" onClick={cancelRecordLoad}>
                Cancel loading
              </Button>
            </div>
          )}
        </Card>
      )}

      {activeGeneratedView && !pickerOpen && (
        <GeneratedExamView
          assessment={activeGeneratedView.assessment}
          summary={activeGeneratedView.summary}
          confirmation={activeGeneratedView.confirmation}
          execution={activeGeneratedView.execution}
          onInspectConfirmedBlueprint={(blueprintId) => {
            void openConfirmedBlueprint(blueprintId);
          }}
          onBackToWorkspace={() => {
            advanceWorkspaceOwnership(undefined);
            setActiveGeneratedView(undefined);
            setActiveConfirmedView(undefined);
            setSession(undefined);
            setDraft(undefined);
            setReviewDecisions(new Map());
            setExtractionNotice("");
            setPickerOpen(true);
            setSearchParams({}, { replace: true });
            void refreshDirectory();
          }}
        />
      )}

      {activeConfirmedView && !activeGeneratedView && !pickerOpen && (
        <ConfirmedBlueprintView
          provider={provider}
          onRetryProvider={retryProvider}
          confirmation={activeConfirmedView.confirmation}
          source={activeConfirmedView.source}
          generatedAssessments={generatedAssessments.filter(
            (item) =>
              item.blueprintId?.toLowerCase() ===
              activeConfirmedView.confirmation.blueprintId.toLowerCase(),
          )}
          onGeneratedAssessment={handleGeneratedAssessment}
          onInspectAssessment={(assessmentId) => {
            void openGeneratedAssessment(assessmentId);
          }}
          onResumeWorkingDraft={(draftId) => {
            void openSavedDraft(draftId);
          }}
          onBackToWorkspace={() => {
            advanceWorkspaceOwnership(undefined);
            setActiveConfirmedView(undefined);
            setActiveGeneratedView(undefined);
            setSession(undefined);
            setDraft(undefined);
            setReviewDecisions(new Map());
            setPickerOpen(true);
            setSearchParams({}, { replace: true });
            void refreshDirectory();
          }}
        />
      )}

      {((!session && !activeConfirmedView && !activeGeneratedView) || pickerOpen) && (
        <div className="space-y-6">
          {(savedDrafts.length > 0 ||
            confirmedBlueprints.length > 0 ||
            generatedAssessments.length > 0 ||
            directoryError) && (
            <section
              aria-label="Saved drafts and confirmed blueprints"
              className="grid grid-cols-1 gap-5 lg:grid-cols-2"
            >
              <Card className="space-y-3 p-5" role="region" aria-label="Saved blueprint drafts">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FolderOpen aria-hidden="true" className="h-4 w-4 text-pf-primary" />
                    <h2 className="text-base font-semibold text-pf-text">Saved working drafts</h2>
                  </div>
                  <Badge variant="neutral">{savedDrafts.length}</Badge>
                </div>

                {directoryError && (
                  <p role="alert" className="text-xs text-pf-error">
                    {directoryError}
                  </p>
                )}

                {loadingDirectory && savedDrafts.length === 0 ? (
                  <LoadingState message="Loading saved drafts…" className="py-4" />
                ) : savedDrafts.length === 0 ? (
                  <p className="text-xs text-pf-muted">
                    No saved working drafts yet. Select a source below and create a saved draft to
                    persist your review work across reloads.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {savedDrafts.map((item) => (
                      <li
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-pf-border bg-pf-bg/40 p-3 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="truncate font-semibold text-pf-text">
                            {item.title.trim() || "Untitled draft"}
                          </p>
                          <p className="truncate text-pf-muted">{item.sourceFileName}</p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="neutral">Rev {item.revision}</Badge>
                            {item.extractionMode === "openai-compatible" ? (
                              <Badge variant="primary">AI model</Badge>
                            ) : isAiMode(item.extractionMode) ? (
                              <Badge variant="warning">Gemini AI</Badge>
                            ) : (
                              <Badge variant="neutral">Offline</Badge>
                            )}
                            {item.unresolvedBlockingCount > 0 ? (
                              <Badge variant="error">
                                {item.unresolvedBlockingCount} blocking open
                              </Badge>
                            ) : (
                              <Badge variant="success">Findings reviewed</Badge>
                            )}
                            {item.confirmationCount > 0 && (
                              <Badge variant="primary">Confirmed ({item.confirmationCount})</Badge>
                            )}
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={busy || loadingRecord}
                          onClick={() => requestOpenDraft(item.id)}
                        >
                          Resume draft
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card className="space-y-3 p-5" role="region" aria-label="Confirmed blueprints">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Lock aria-hidden="true" className="h-4 w-4 text-pf-success" />
                    <h2 className="text-base font-semibold text-pf-text">Confirmed blueprints</h2>
                  </div>
                  <Badge variant="success">{confirmedBlueprints.length}</Badge>
                </div>

                {confirmedBlueprints.length === 0 ? (
                  <p className="text-xs text-pf-muted">
                    No confirmed blueprints yet. Review a saved draft, resolve blocking findings,
                    and confirm it to create an immutable blueprint snapshot.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {confirmedBlueprints.map((item) => (
                      <li
                        key={item.blueprintId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-green-200 bg-pf-success-soft/30 p-3 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="truncate font-semibold text-pf-text">{item.title}</p>
                          <p className="truncate text-pf-muted">
                            {item.sourceFileName} · Draft Rev {item.draftRevision}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                            <Badge variant="primary">
                              Required: {formatMarkUnits(item.requiredMarksHundredths)} marks
                            </Badge>
                            <Badge variant="neutral">
                              Offered: {formatMarkUnits(item.offeredMarksHundredths)}
                            </Badge>
                            <Badge variant="neutral">
                              {item.sectionCount} {item.sectionCount === 1 ? "sec" : "secs"} ·{" "}
                              {item.leafCount} {item.leafCount === 1 ? "leaf" : "leaves"}
                            </Badge>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={busy || loadingRecord}
                          onClick={() => requestOpenConfirmed(item.blueprintId)}
                        >
                          Inspect confirmed
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              {generatedAssessments.length > 0 &&
                (() => {
                  const allKnownGenerated = generatedAssessments.every(
                    (item) => resolveExamGenerationProvenance(item) !== "unknown",
                  );
                  return (
                    <Card
                      className="space-y-3 p-5 lg:col-span-2"
                      role="region"
                      aria-label={
                        allKnownGenerated
                          ? "Generated exam drafts"
                          : "Saved examination assessments"
                      }
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Sparkles aria-hidden="true" className="h-4 w-4 text-pf-primary" />
                          <h2 className="text-base font-semibold text-pf-text">
                            {allKnownGenerated
                              ? "Generated examination drafts"
                              : "Saved examination assessments"}
                          </h2>
                        </div>
                        <Badge variant="primary">{generatedAssessments.length}</Badge>
                      </div>
                      <ul className="space-y-2">
                        {generatedAssessments.map((item) => {
                          const provenance = resolveExamGenerationProvenance(item);
                          return (
                            <li
                              key={item.assessmentId}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-pf-border bg-pf-bg/40 p-3 text-xs"
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p className="truncate font-semibold text-pf-text">
                                    {item.title}
                                  </p>
                                  {provenance === "openai-compatible" && (
                                    <Badge variant="primary">AI generated</Badge>
                                  )}
                                  {provenance === "mock" && (
                                    <Badge variant="warning">Offline mock</Badge>
                                  )}
                                  {provenance === "live-gemini" && (
                                    <Badge variant="primary">Live Gemini</Badge>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                                  <Badge variant="primary">
                                    Required: {formatMarkUnits(item.requiredMarksHundredths)} marks
                                  </Badge>
                                  <Badge variant="neutral">
                                    Offered: {formatMarkUnits(item.offeredMarksHundredths)}
                                  </Badge>
                                  <Badge variant="neutral">
                                    {item.sectionCount} {item.sectionCount === 1 ? "sec" : "secs"} ·{" "}
                                    {item.leafCount}{" "}
                                    {item.leafCount === 1 ? "question" : "questions"}
                                  </Badge>
                                  <Badge variant="neutral">
                                    {item.instructionalSourceCount} instructional{" "}
                                    {item.instructionalSourceCount === 1 ? "source" : "sources"}
                                  </Badge>
                                </div>
                              </div>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={busy || loadingRecord}
                                onClick={() => requestOpenGenerated(item.assessmentId)}
                              >
                                {provenance !== "unknown" ? "Inspect draft" : "Inspect assessment"}
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    </Card>
                  );
                })()}
            </section>
          )}

          <section aria-label="Examination source selection" className="space-y-4">
            {(session || activeConfirmedView || activeGeneratedView) && (
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-pf-text">
                  Select a different examination source
                </h2>
                <Button variant="ghost" size="sm" onClick={() => setPickerOpen(false)}>
                  {activeGeneratedView
                    ? resolveExamGenerationProvenance(activeGeneratedView.summary) !== "unknown"
                      ? "Return to generated draft"
                      : "Return to assessment"
                    : activeConfirmedView
                      ? "Return to confirmed snapshot"
                      : "Return to active draft"}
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
                        Deterministic offline mode · no live AI dispatch · durable draft or quick
                        preview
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
                      description="Select one saved past-year examination paper from the list to inspect its status and create a saved blueprint draft or run an unsaved offline preview."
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
                      onRetry={!extracting ? () => loadPickerSource(selectedSourceId) : undefined}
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
                          {pickerSource.segments.length === 1 ? "excerpt" : "excerpts"} ·{" "}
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
                          This source is marked <strong>unusable</strong> and has no readable text
                          for blueprint extraction. Select another document or re-ingest it in the
                          Source Library.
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

                      <div className="space-y-2">
                        <Button
                          variant="primary"
                          className="w-full"
                          disabled={pickerSource.status === "unusable" || extracting}
                          onClick={requestCreateDraftForPickerSource}
                        >
                          <Save aria-hidden="true" className="h-4 w-4" />
                          Create saved draft (offline)
                        </Button>
                        <Button
                          variant="secondary"
                          className="w-full"
                          disabled={pickerSource.status === "unusable" || extracting}
                          onClick={requestExtractForPickerSource}
                        >
                          <Sparkles aria-hidden="true" className="h-4 w-4" />
                          Extract blueprint (offline)
                        </Button>
                      </div>

                      <BlueprintAiAssistPanel
                        compatibleModelId={compatibleModelId}
                        providerPending={providerPending}
                        providerFailed={providerFailed}
                        onRetryProvider={retryProvider}
                        source={pickerSource}
                        capabilities={aiCapabilities}
                        loadingCapabilities={loadingAiCapabilities}
                        capabilitiesError={aiCapabilitiesError}
                        guidance={aiGuidance}
                        onChangeGuidance={setAiGuidance}
                        acknowledged={aiDisclosureAcknowledged}
                        onChangeAcknowledged={setAiDisclosureAcknowledged}
                        disabled={busy}
                        recoverableAttempt={
                          recoverableAiAttempt &&
                          recoverableAiAttempt.source.id.toLowerCase() ===
                            pickerSource.id.toLowerCase()
                            ? {
                                sourceFileName: recoverableAiAttempt.source.fileName,
                                message: recoverableAiAttempt.message,
                              }
                            : undefined
                        }
                        onTriggerAiExtract={() =>
                          requestAiExtractForSource(pickerSource, pickerAccounting)
                        }
                        onRecoverStagedResult={requestRecoverStagedAiResult}
                        onDismissRecoverableAttempt={() => setRecoverableAiAttempt(null)}
                        onRefreshCapabilities={() => void refreshAiCapabilities(pickerSource.id)}
                      />
                    </div>
                  )}
                </Card>

                {!session && !activeConfirmedView && !activeGeneratedView && (
                  <Card className="space-y-2 p-4 text-xs text-pf-muted">
                    <h3 className="font-semibold text-pf-text">Module 1 examination workflow</h3>
                    <ul className="list-disc space-y-1 pl-4 leading-5">
                      <li>
                        <strong>Create saved draft</strong> persists the immutable extraction
                        candidate so you can save revisions, record auditable finding decisions, and
                        confirm a canonical blueprint.
                      </li>
                      <li>
                        <strong>Inspect confirmed blueprint</strong> lets you select separate
                        instructional materials and generate{" "}
                        {provider.kind === "mock"
                          ? "a persisted offline-mock examination draft"
                          : "an examination draft"}
                        .
                      </li>
                      <li>
                        <strong>Extract blueprint (offline)</strong> runs a read-only unsaved
                        preview without writing to SQLite.
                      </li>
                    </ul>
                  </Card>
                )}
              </div>
            </div>
          </section>
        </div>
      )}

      {session && draft && evaluation && !activeConfirmedView && !activeGeneratedView && (
        <div className="space-y-5">
          {saveError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-300 bg-pf-error-soft p-4 text-sm text-pf-error"
            >
              <div className="flex items-start gap-2">
                <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-semibold">
                    {staleConflict ? "Save conflict — newer revision exists" : "Draft save failed"}
                  </p>
                  <p className="text-xs">
                    {saveError} Your local edits and review decisions remain intact in this
                    workspace.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {staleConflict && session.persistence === "persisted" && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => requestReloadLatestRevision(session.record.id)}
                  >
                    Reload latest saved revision
                  </Button>
                )}
                {!staleConflict && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={saving}
                    onClick={() => void requestSaveDraft()}
                  >
                    Retry save
                  </Button>
                )}
              </div>
            </div>
          )}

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
                  {session.mode === "openai-compatible" ? (
                    <Badge variant="primary">
                      {session.persistence === "ephemeral" && session.provenance?.modelId
                        ? session.provenance.modelId
                        : "AI model"}
                    </Badge>
                  ) : isAiMode(session.mode) ? (
                    <Badge variant="warning">
                      AI-assisted · Gemini (
                      {session.persistence === "ephemeral" && session.provenance?.modelId
                        ? session.provenance.modelId
                        : "gemini-4-hydrogen"}
                      )
                    </Badge>
                  ) : (
                    <Badge variant="primary">Mode: {session.mode}</Badge>
                  )}
                  {isPersistedSession ? (
                    <>
                      <Badge
                        variant={
                          staleConfirmationInfo !== null || hasUnsavedChanges
                            ? "warning"
                            : "success"
                        }
                      >
                        {staleConfirmationInfo !== null
                          ? `Outdated · Rev ${session.record.revision} (Rev ${staleConfirmationInfo.latestRevision} saved)`
                          : hasUnsavedChanges
                            ? `Unsaved changes · Rev ${session.record.revision}`
                            : `Saved · Rev ${session.record.revision}`}
                      </Badge>
                      {staleConfirmationInfo === null && session.confirmations.length > 0 && (
                        <Badge variant="success">
                          <Lock aria-hidden="true" className="h-3 w-3" />
                          Confirmed snapshot (Rev {session.confirmations[0]!.draftRevision})
                        </Badge>
                      )}
                    </>
                  ) : (
                    <Badge variant={isDirtyFromCandidate ? "warning" : "neutral"}>
                      {isDirtyFromCandidate
                        ? "Working draft · modified locally"
                        : "Extracted candidate · unedited"}
                    </Badge>
                  )}
                </div>
                {isPersistedSession ? (
                  <p className="text-xs text-pf-muted">
                    {staleConfirmationInfo !== null
                      ? `Newer saved revision (Revision ${staleConfirmationInfo.latestRevision}) exists. Reload the latest revision before saving or confirming.`
                      : hasPendingReviewNotes && !hasUnsavedDraftOrDecisionChanges
                        ? `Unrecorded review note ${pendingReviewNoteCount === 1 ? "edit" : "edits"} pending on Revision ${session.record.revision}. Click Acknowledge, Mark resolved, or Update resolution on the finding to include it in a saved draft, or revert unsaved changes.`
                        : hasUnsavedDraftOrDecisionChanges && hasPendingReviewNotes
                          ? `Local changes pending save on top of Revision ${session.record.revision}. Unrecorded review note text requires Acknowledge, Mark resolved, or Update resolution before saving.`
                          : hasUnsavedChanges
                            ? `Local changes pending save on top of Revision ${session.record.revision}. Original extraction evidence stays immutable.`
                            : session.eligibility.isCurrentRevisionConfirmed &&
                                session.confirmations.some(
                                  (c) => c.draftRevision === session.record.revision,
                                )
                              ? `Revision ${session.record.revision} is confirmed. Editing and saving creates a new draft revision without modifying the confirmed snapshot.`
                              : `Saved at Revision ${session.record.revision}. Resolve any blockers and confirm when ready.`}
                  </p>
                ) : (
                  <p className="text-xs text-pf-muted">
                    <strong>Unconfirmed and not saved.</strong>{" "}
                    {session.mode === "openai-compatible"
                      ? "Review the AI extracted candidate, then create a saved draft without another model request."
                      : isAiMode(session.mode)
                        ? `Extracted via opt-in Gemini AI${
                            session.provenance?.measuredMicroMyr !== undefined
                              ? ` (measured RM${(session.provenance.measuredMicroMyr / 1_000_000).toFixed(4)})`
                              : ""
                          }. Review carefully, then create a saved draft to persist this candidate without calling Gemini again.`
                        : "Edits stay in this local session only; create a saved draft to persist revisions and confirm the blueprint."}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {isPersistedSession ? (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={!hasUnsavedDraftOrDecisionChanges || busy}
                      onClick={() => void requestSaveDraft()}
                    >
                      <Save aria-hidden="true" className="h-3.5 w-3.5" />
                      {saving ? "Saving…" : "Save draft"}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!hasUnsavedChanges || busy}
                      onClick={requestResetToSaved}
                    >
                      <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                      Revert unsaved
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!isDirtyFromCandidate || busy}
                      onClick={requestResetDraft}
                    >
                      Reset to extracted
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        requestExtraction({
                          kind: "create-draft",
                          mode: session.mode,
                          source: session.source,
                          ...(session.accountingSummary !== undefined
                            ? { accounting: session.accountingSummary }
                            : {}),
                          ...(isAiMode(session.mode) && session.stagedCandidateId !== undefined
                            ? { stagedCandidateId: session.stagedCandidateId }
                            : {}),
                        })
                      }
                    >
                      <Save aria-hidden="true" className="h-3.5 w-3.5" />
                      Create saved draft
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={extracting}
                      onClick={requestReextract}
                    >
                      <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                      {isAiMode(session.mode) ? "Re-extract (offline)" : "Re-extract"}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!isDirtyFromCandidate || extracting}
                      onClick={requestResetDraft}
                    >
                      <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                      Reset draft
                    </Button>
                  </>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setPendingConfirmation(null);
                    if (selectedSourceId === undefined) {
                      setSelectedSourceId(session.source.id);
                      setPickerSource(session.source);
                      setPickerAccounting(session.accountingSummary);
                      setPickerError("");
                    }
                    setPickerOpen((open) => !open);
                  }}
                >
                  Change source
                </Button>
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Blueprint workspace views"
              className="flex flex-wrap gap-1 border-t border-pf-border pt-3"
            >
              {WORKSPACE_TABS.map((tab, index) => {
                const Icon = tab.icon;
                const selected = activeTab === tab.id;
                const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
                  let nextIndex: number | undefined;
                  if (event.key === "ArrowRight") {
                    nextIndex = (index + 1) % WORKSPACE_TABS.length;
                  } else if (event.key === "ArrowLeft") {
                    nextIndex = (index - 1 + WORKSPACE_TABS.length) % WORKSPACE_TABS.length;
                  } else if (event.key === "Home") {
                    nextIndex = 0;
                  } else if (event.key === "End") {
                    nextIndex = WORKSPACE_TABS.length - 1;
                  }
                  if (nextIndex === undefined) return;
                  event.preventDefault();
                  const nextTab = WORKSPACE_TABS[nextIndex]!.id;
                  setActiveTab(nextTab);
                  tabRefs.current[nextTab]?.focus();
                };
                return (
                  <button
                    key={tab.id}
                    ref={(element) => {
                      tabRefs.current[tab.id] = element;
                    }}
                    type="button"
                    role="tab"
                    id={`tab-${tab.id}`}
                    tabIndex={selected ? 0 : -1}
                    aria-selected={selected}
                    aria-controls={`panel-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    onKeyDown={handleKeyDown}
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
                statusSubtitle={
                  isPersistedSession
                    ? staleConfirmationInfo !== null
                      ? `Draft Rev ${session.record.revision} · outdated (Rev ${staleConfirmationInfo.latestRevision} saved)`
                      : hasUnsavedChanges
                        ? `Draft Rev ${session.record.revision} · unsaved local edits`
                        : session.eligibility.isCurrentRevisionConfirmed &&
                            session.confirmations.some(
                              (c) => c.draftRevision === session.record.revision,
                            )
                          ? `Draft Rev ${session.record.revision} · confirmed snapshot saved`
                          : session.eligibility.eligible
                            ? `Draft Rev ${session.record.revision} · ready to confirm`
                            : `Draft Rev ${session.record.revision} · ${session.eligibility.blockers.length} confirmation blocker(s)`
                    : undefined
                }
              />

              <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                <div className="min-w-0 xl:col-span-7">
                  <BlueprintStructureEditor
                    draft={draft}
                    candidate={session.candidate}
                    evaluation={evaluation}
                    highlightedEntityId={highlightedEntityId}
                    disabled={busy}
                    onChange={(next) => {
                      if (
                        extracting ||
                        extractingRef.current ||
                        loadingRecordRef.current ||
                        savingRef.current ||
                        confirmingRef.current
                      )
                        return;
                      setDraft(next);
                      setPendingConfirmation(null);
                      setConfirmError("");
                    }}
                    onSelectEntityFindings={selectEntityFindings}
                  />
                </div>

                <aside className="min-w-0 space-y-4 xl:sticky xl:top-6 xl:col-span-5 xl:max-h-[calc(100vh-3rem)] xl:self-start xl:overflow-y-auto xl:pr-1">
                  {isPersistedSession && (
                    <BlueprintConfirmationPanel
                      revision={session.record.revision}
                      hasUnsavedChanges={hasUnsavedChanges}
                      hasUnsavedDraftOrDecisionChanges={hasUnsavedDraftOrDecisionChanges}
                      pendingReviewNoteCount={pendingReviewNoteCount}
                      eligibility={session.eligibility}
                      confirmations={session.confirmations}
                      staleRevisionInfo={staleConfirmationInfo}
                      loading={loadingRecord}
                      saving={saving}
                      confirming={confirming}
                      confirmError={confirmError}
                      onSaveDraft={() => void requestSaveDraft()}
                      onConfirmBlueprint={() => void requestConfirmBlueprint()}
                      onReloadLatestRevision={() => requestReloadLatestRevision(session.record.id)}
                      onInspectConfirmation={(blueprintId) => requestOpenConfirmed(blueprintId)}
                      onFocusEntity={focusEntity}
                    />
                  )}
                  <SectionTotalsCard
                    draft={draft}
                    evaluation={evaluation}
                    onFocusEntity={focusEntity}
                  />
                  <BlueprintAiAssistPanel
                    compatibleModelId={compatibleModelId}
                    providerPending={providerPending}
                    providerFailed={providerFailed}
                    onRetryProvider={retryProvider}
                    source={session.source}
                    capabilities={aiCapabilities}
                    loadingCapabilities={loadingAiCapabilities}
                    capabilitiesError={aiCapabilitiesError}
                    guidance={aiGuidance}
                    onChangeGuidance={setAiGuidance}
                    acknowledged={aiDisclosureAcknowledged}
                    onChangeAcknowledged={setAiDisclosureAcknowledged}
                    disabled={busy}
                    suggested={
                      session.mode === "offline" &&
                      (session.candidate.sections.length === 0 ||
                        session.candidate.extractionIssues.some((i) => i.severity === "blocking"))
                    }
                    suggestionReason={
                      session.mode === "offline"
                        ? session.candidate.sections.length === 0
                          ? compatibleModelId
                            ? "Offline parsing could not detect sections. You can try AI-assisted extraction."
                            : "Offline deterministic parsing could not detect sections in this paper. You can optionally request guarded Gemini AI extraction if this synthetic source is authorized on the server."
                          : session.candidate.extractionIssues.some(
                                (i) => i.severity === "blocking",
                              )
                            ? compatibleModelId
                              ? "Offline parsing found structural problems. You can resolve them manually or try AI-assisted extraction."
                              : "Offline deterministic parsing reported blocking structural findings. You can resolve them manually or optionally request guarded Gemini AI extraction if authorized."
                            : undefined
                        : undefined
                    }
                    recoverableAttempt={
                      recoverableAiAttempt &&
                      recoverableAiAttempt.source.id.toLowerCase() ===
                        session.source.id.toLowerCase()
                        ? {
                            sourceFileName: recoverableAiAttempt.source.fileName,
                            message: recoverableAiAttempt.message,
                          }
                        : undefined
                    }
                    onTriggerAiExtract={() =>
                      requestAiExtractForSource(session.source, session.accountingSummary)
                    }
                    onRecoverStagedResult={requestRecoverStagedAiResult}
                    onDismissRecoverableAttempt={() => setRecoverableAiAttempt(null)}
                    onRefreshCapabilities={() => void refreshAiCapabilities(session.source.id)}
                  />
                  <BlueprintFindingsPanel
                    key={findingsSyncEpoch}
                    candidate={session.candidate}
                    draft={isPersistedSession ? draft : undefined}
                    source={session.source}
                    originalLabelsById={originalLabelsById}
                    evaluation={evaluation}
                    entityFilterId={entityFilterId}
                    onClearEntityFilter={() => setEntityFilterId(null)}
                    onFocusEntity={focusEntity}
                    onInspectSourceSegment={inspectSourceSegment}
                    reviewDecisions={isPersistedSession ? reviewDecisions : undefined}
                    pendingReviewNotes={isPersistedSession ? pendingReviewNotes : undefined}
                    reviewDisabled={busy}
                    onChangePendingReviewNote={
                      isPersistedSession
                        ? (findingKey, value) => {
                            if (
                              extractingRef.current ||
                              loadingRecordRef.current ||
                              savingRef.current ||
                              confirmingRef.current
                            ) {
                              return;
                            }
                            const baselineNote = reviewDecisions.get(findingKey)?.note ?? "";
                            setPendingReviewNotes((prev) => {
                              if (value === baselineNote) {
                                if (!Object.hasOwn(prev, findingKey)) return prev;
                                const next = { ...prev };
                                delete next[findingKey];
                                return next;
                              }
                              return { ...prev, [findingKey]: value };
                            });
                            setConfirmError("");
                          }
                        : undefined
                    }
                    onSetReviewDecision={
                      isPersistedSession
                        ? (decision) => {
                            if (
                              extractingRef.current ||
                              loadingRecordRef.current ||
                              savingRef.current ||
                              confirmingRef.current
                            ) {
                              return;
                            }
                            setReviewDecisions((prev) => {
                              const next = new Map(prev);
                              next.set(decision.findingKey, decision);
                              return next;
                            });
                            setPendingReviewNotes((prev) => {
                              if (!Object.hasOwn(prev, decision.findingKey)) return prev;
                              const next = { ...prev };
                              delete next[decision.findingKey];
                              return next;
                            });
                            setConfirmError("");
                          }
                        : undefined
                    }
                    onClearReviewDecision={
                      isPersistedSession
                        ? (findingKey) => {
                            if (
                              extractingRef.current ||
                              loadingRecordRef.current ||
                              savingRef.current ||
                              confirmingRef.current
                            ) {
                              return;
                            }
                            setReviewDecisions((prev) => {
                              const next = new Map(prev);
                              next.delete(findingKey);
                              return next;
                            });
                            setPendingReviewNotes((prev) => {
                              if (!Object.hasOwn(prev, findingKey)) return prev;
                              const next = { ...prev };
                              delete next[findingKey];
                              return next;
                            });
                            setConfirmError("");
                          }
                        : undefined
                    }
                  />
                </aside>
              </div>
            </div>
          )}

          {activeTab === "preview" && (
            <div
              id="panel-preview"
              role="tabpanel"
              aria-labelledby="tab-preview"
              className="space-y-4"
            >
              {isPersistedSession && (
                <div className="mx-auto max-w-4xl">
                  <BlueprintConfirmationPanel
                    revision={session.record.revision}
                    hasUnsavedChanges={hasUnsavedChanges}
                    hasUnsavedDraftOrDecisionChanges={hasUnsavedDraftOrDecisionChanges}
                    pendingReviewNoteCount={pendingReviewNoteCount}
                    eligibility={session.eligibility}
                    confirmations={session.confirmations}
                    staleRevisionInfo={staleConfirmationInfo}
                    loading={loadingRecord}
                    saving={saving}
                    confirming={confirming}
                    confirmError={confirmError}
                    onSaveDraft={() => void requestSaveDraft()}
                    onConfirmBlueprint={() => void requestConfirmBlueprint()}
                    onReloadLatestRevision={() => requestReloadLatestRevision(session.record.id)}
                    onInspectConfirmation={(blueprintId) => requestOpenConfirmed(blueprintId)}
                    onFocusEntity={focusEntity}
                  />
                </div>
              )}
              <BlueprintPreview
                draft={draft}
                candidate={session.candidate}
                source={session.source}
                evaluation={evaluation}
                savedRevision={isPersistedSession ? session.record.revision : undefined}
                hasUnsavedChanges={isPersistedSession ? hasUnsavedChanges : undefined}
                isCurrentRevisionConfirmed={
                  isPersistedSession
                    ? staleConfirmationInfo === null &&
                      session.eligibility.isCurrentRevisionConfirmed &&
                      session.confirmations.some((c) => c.draftRevision === session.record.revision)
                    : undefined
                }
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
                  aria-label="Referenced source excerpt"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-pf-text">
                      Referenced excerpt: {focusedSegmentDisplay.locationLabel}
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
