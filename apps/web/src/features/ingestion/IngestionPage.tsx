import {
  IngestionIdSchema,
  type ExtractionMode,
  type IngestionAccountingSummary,
  type IngestionCapabilitiesResponse,
  type IngestionJob,
  type SourceRetrieval,
  type SourceReference,
} from "@paperforge/shared";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { PageHeader } from "../../components/layout/PageHeader";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { APP_ROUTES } from "../../app/navigation";
import { isApiClientError } from "../../lib/api/errors";
import { AccountingSummaryCard } from "../../components/sources/HybridEvidenceView";
import { ExtractionReview } from "../../components/sources/ExtractionReview";
import { SourceLibrary } from "../../components/sources/SourceLibrary";
import type { SourcePurpose } from "../../components/sources/SourceSelection";
import { requestSource } from "../../lib/api/sources";
import { requestCapabilities, requestJob, uploadDocument } from "./ingestion-api";

function isOfficeFile(file: File | undefined): boolean {
  if (!file) return false;
  return (
    /\.(docx|pptx)$/i.test(file.name) ||
    file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    file.type === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  );
}

const statusText: Record<IngestionJob["status"], string> = {
  queued: "Queued",
  extracting: "Extracting native text",
  "rendering-visuals": "Rendering visual targets",
  "extracting-visuals": "Processing visual evidence",
  finalizing: "Saving the source",
  cancelling: "Cancelling and waiting for cleanup",
  completed: "Ingestion completed",
  failed: "Failed",
  cancelled: "Ingestion cancelled",
};

const failureHelp = {
  INGESTION_TIMEOUT: "Processing took too long. Split the file into smaller parts and try again.",
  NATIVE_TIMEOUT:
    "Reading the file took too long. Split the file into smaller parts and try again.",
  INVALID_DOCUMENT: "Check that the document opens without a password and upload a new copy.",
  SUPERVISION_UNAVAILABLE:
    "Document processing is unavailable. Try again later or contact your administrator.",
  EXTRACTION_FAILED:
    "The document could not be read. Upload a searchable copy with selectable text.",
  PERSISTENCE_FAILED: "The document could not be saved. Check available disk space and try again.",
};

const DEFAULT_CAPABILITIES: IngestionCapabilitiesResponse = {
  defaultMode: "native-only",
  hybridAvailable: false,
};

const MONITORING_LIMIT_MS = 310_000;
const TEMPORARY_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);
type Monitoring =
  { kind: "watching" | "retrying" } | { kind: "paused"; message: string; missing?: boolean };

function isRunning(job: IngestionJob): boolean {
  return (
    job.status === "queued" ||
    job.status === "extracting" ||
    job.status === "rendering-visuals" ||
    job.status === "extracting-visuals" ||
    job.status === "finalizing" ||
    job.status === "cancelling"
  );
}

export function IngestionPage() {
  const [capabilities, setCapabilities] =
    useState<IngestionCapabilitiesResponse>(DEFAULT_CAPABILITIES);
  const [extractionMode, setExtractionMode] = useState<ExtractionMode>("native-only");
  const [externalConsent, setExternalConsent] = useState(false);
  const externalConsentRef = useRef(false);
  const [file, setFile] = useState<File>();
  const [uploading, setUploading] = useState(false);
  const [job, setJob] = useState<IngestionJob>();
  const currentJob = useRef<IngestionJob>(undefined);
  const [monitoring, setMonitoring] = useState<Monitoring>({ kind: "watching" });
  const [attempt, setAttempt] = useState(0);
  const [lookup, setLookup] = useState("");
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [purpose, setPurpose] = useState<SourcePurpose>("instructional");
  const [references, setReferences] = useState<Record<SourcePurpose, readonly SourceReference[]>>({
    instructional: [],
    structural: [],
  });
  const [selection, setSelection] = useState<{ id: string }>();
  const [retrieval, setRetrieval] = useState<SourceRetrieval>();
  const source = retrieval?.source;
  const [error, setError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [loadingSource, setLoadingSource] = useState(false);
  const upload = useRef<AbortController>(null);
  const cancelRequest = useRef<AbortController>(null);
  const pollingJobId = job && isRunning(job) ? job.jobId : undefined;
  const uploadBlocked = !!pollingJobId && !(monitoring.kind === "paused" && monitoring.missing);
  const selectedIsOffice = isOfficeFile(file);
  const hybridAllowedForFile = capabilities.hybridAvailable;
  const effectiveMode: ExtractionMode =
    extractionMode === "hybrid" && hybridAllowedForFile ? "hybrid" : "native-only";
  const needsConsent = effectiveMode === "hybrid" && !externalConsent;

  const updateExternalConsent = useCallback((next: boolean) => {
    externalConsentRef.current = next;
    setExternalConsent(next);
  }, []);

  const applyJobUpdate = useCallback((id: string, next: IngestionJob): boolean => {
    const current = currentJob.current;
    if (!current || current.jobId !== id || next.jobId !== id || !isRunning(current)) return false;
    if (current.status === "cancelling" && isRunning(next)) return true;
    currentJob.current = next;
    setJob(next);
    if (next.status === "completed") {
      setLibraryRevision((value) => value + 1);
      setSourceError("");
      setRetrieval(undefined);
      setLoadingSource(true);
      setSelection({ id: next.sourceId });
    }
    return true;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void requestCapabilities(controller.signal)
      .then((caps) => {
        if (!controller.signal.aborted) {
          setCapabilities(caps);
          if (!caps.hybridAvailable) {
            updateExternalConsent(false);
          }
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCapabilities(DEFAULT_CAPABILITIES);
          updateExternalConsent(false);
        }
      });
    return () => controller.abort();
  }, [updateExternalConsent]);

  useEffect(
    () => () => {
      upload.current?.abort();
      cancelRequest.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (!pollingJobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const deadline = setTimeout(() => {
      if (currentJob.current?.jobId !== pollingJobId || !isRunning(currentJob.current)) return;
      pause("Status updates timed out.");
    }, MONITORING_LIMIT_MS);

    function pause(message: string, missing = false) {
      clearTimeout(timer);
      clearTimeout(deadline);
      controller.abort();
      setMonitoring({ kind: "paused", message, missing });
    }

    const poll = async () => {
      if (controller.signal.aborted) return;
      try {
        const next = await requestJob(pollingJobId, controller.signal);
        if (controller.signal.aborted) return;
        if (next.jobId !== pollingJobId) {
          pause("PaperForge returned status for a different job.");
          return;
        }
        if (!applyJobUpdate(pollingJobId, next)) return;
        setMonitoring({ kind: "watching" });
        failures = 0;
        if (isRunning(next))
          timer = setTimeout(() => {
            void poll();
          }, 500);
        else clearTimeout(deadline);
      } catch (failure) {
        if (
          controller.signal.aborted ||
          currentJob.current?.jobId !== pollingJobId ||
          !isRunning(currentJob.current)
        )
          return;
        if (isApiClientError(failure)) {
          if (failure.kind === "aborted") {
            pause("The status request was interrupted.");
            return;
          }
          if (failure.kind === "http" && failure.status === 404) {
            pause(
              "PaperForge no longer has a status record for this job. It may have expired.",
              true,
            );
            return;
          }
          if (
            failure.kind === "network" ||
            failure.kind === "timeout" ||
            (failure.kind === "http" && TEMPORARY_STATUS_CODES.has(failure.status ?? 0))
          ) {
            setMonitoring({ kind: "retrying" });
            failures++;
            timer = setTimeout(
              () => {
                void poll();
              },
              Math.min(750 * failures, 3000),
            );
            return;
          }
        }
        pause(failure instanceof Error ? failure.message : "Could not load the job.");
      }
    };
    timer = setTimeout(() => {
      void poll();
    }, 150);
    return () => {
      clearTimeout(timer);
      clearTimeout(deadline);
      controller.abort();
    };
  }, [pollingJobId, attempt, applyJobUpdate]);

  useEffect(() => {
    if (!selection) return;
    const controller = new AbortController();
    void requestSource(selection.id, controller.signal)
      .then(
        (result) => {
          if (!controller.signal.aborted) setRetrieval(result);
        },
        (failure: unknown) => {
          if (!controller.signal.aborted)
            setSourceError(
              failure instanceof Error ? failure.message : "Could not load the source.",
            );
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSource(false);
      });
    return () => controller.abort();
  }, [selection]);

  const openSavedSource = (id: string) => {
    setError("");
    setSourceError("");
    setRetrieval(undefined);
    setLoadingSource(true);
    setSelection({ id });
  };

  function forgetDeletedPdf(id: string) {
    const matches = (value?: string) => value?.toLowerCase() === id.toLowerCase();
    const keep = (ref: SourceReference) => !matches(ref.documentId);
    setReferences((current) => ({
      instructional: current.instructional.filter(keep),
      structural: current.structural.filter(keep),
    }));
    if (matches(lookup.trim())) setLookup("");
    if (matches(selection?.id)) {
      setSelection(undefined);
      setRetrieval(undefined);
      setSourceError("");
      setLoadingSource(false);
    }
    if (currentJob.current?.status === "completed" && matches(currentJob.current.sourceId)) {
      currentJob.current = undefined;
      setJob(undefined);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file || upload.current || uploadBlocked || needsConsent) return;
    const submitFile = file;
    const submitMode = effectiveMode;
    const submitConsent = submitMode === "hybrid" && externalConsent && externalConsentRef.current;
    if (submitMode === "hybrid" && !submitConsent) return;

    const controller = new AbortController();
    upload.current = controller;
    if (submitMode === "hybrid") {
      // Single-use per-upload authorization (OBS-P044-012): consume immediately before dispatch so
      // duplicate clicks, completions, failures, rejections, or cancellations never reuse consent.
      updateExternalConsent(false);
    }
    setUploading(true);
    setRetrieval(undefined);
    setSelection(undefined);
    setLoadingSource(false);
    currentJob.current = undefined;
    setJob(undefined);
    setMonitoring({ kind: "watching" });
    setError("");
    setSourceError("");
    try {
      const admitted = await uploadDocument(
        submitFile,
        controller.signal,
        submitMode === "hybrid" ? { mode: "hybrid", externalVisualConsent: true } : undefined,
      );
      if (!controller.signal.aborted) {
        currentJob.current = admitted;
        setJob(admitted);
      }
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : "Upload failed.");
    } finally {
      if (upload.current === controller) {
        upload.current = null;
        if (!controller.signal.aborted) setUploading(false);
      }
    }
  }

  async function cancel() {
    if (!pollingJobId || cancelRequest.current) return;
    const id = pollingJobId;
    const controller = new AbortController();
    cancelRequest.current = controller;
    try {
      const next = await requestJob(id, controller.signal, true);
      if (controller.signal.aborted) return;
      if (applyJobUpdate(id, next) && !isRunning(next)) setMonitoring({ kind: "watching" });
    } catch (failure) {
      if (
        !controller.signal.aborted &&
        currentJob.current?.jobId === id &&
        isRunning(currentJob.current)
      )
        setError(failure instanceof Error ? failure.message : "Cancellation failed.");
    } finally {
      cancelRequest.current = null;
    }
  }

  const resolvedAccountingSummary: IngestionAccountingSummary | undefined =
    retrieval?.accountingSummary ??
    (job?.status === "completed" && source?.id === job.sourceId
      ? job.accountingSummary
      : undefined);

  const visualProgress = job && "visualProgress" in job ? job.visualProgress : undefined;

  return (
    <>
      <PageHeader
        title="Document Ingestion"
        description="Upload a PDF, DOCX or PPTX and review what PaperForge could read."
      />
      <div className="space-y-5">
        <Card className="space-y-4 p-5">
          <form
            onSubmit={(event) => {
              void submit(event);
            }}
            className="space-y-4"
          >
            <div>
              <h2 className="text-lg font-semibold">Upload a document</h2>
              <p className="text-sm text-pf-muted">
                PDF, DOCX &amp; PPTX native-only default · Optional hybrid visual recovery when
                server-enabled · Up to 25 MiB
              </p>
            </div>

            <fieldset className="space-y-2" disabled={uploading || uploadBlocked}>
              <legend className="text-sm font-medium text-pf-text">Extraction mode</legend>
              <label className="flex cursor-pointer items-start gap-2 rounded-md border border-pf-border p-3 text-sm">
                <input
                  type="radio"
                  name="extraction-mode"
                  value="native-only"
                  checked={effectiveMode === "native-only"}
                  onChange={() => {
                    setExtractionMode("native-only");
                    updateExternalConsent(false);
                  }}
                  className="mt-0.5"
                />
                <span>
                  <strong className="block text-pf-text">Native-only extraction (default)</strong>
                  <span className="text-xs text-pf-muted">
                    Processes PDF, DOCX, and PPTX content locally on this machine without external
                    AI requests.
                  </span>
                </span>
              </label>
              <label
                className={`flex items-start gap-2 rounded-md border border-pf-border p-3 text-sm ${
                  hybridAllowedForFile ? "cursor-pointer" : "opacity-65"
                }`}
              >
                <input
                  type="radio"
                  name="extraction-mode"
                  value="hybrid"
                  checked={effectiveMode === "hybrid"}
                  disabled={!hybridAllowedForFile}
                  onChange={() => {
                    setExtractionMode("hybrid");
                    updateExternalConsent(false);
                  }}
                  className="mt-0.5"
                />
                <span>
                  <strong className="block text-pf-text">
                    Hybrid extraction (native + external AI visual recovery)
                  </strong>
                  <span className="text-xs text-pf-muted">
                    {capabilities.hybridAvailable
                      ? selectedIsOffice
                        ? "Sends eligible embedded instructional images as PNGs. Image placement and cropping are not recovered."
                        : "Preserves authoritative native text and sends selected visual-region images (with up to 2,048 UTF-8 bytes of extracted native text from the same page per applicable visual request) or necessary full-page images to the server-configured external AI provider."
                      : (capabilities.unavailableReason ??
                        "Hybrid visual extraction is not enabled on this server.")}
                  </span>
                </span>
              </label>
            </fieldset>

            {effectiveMode === "hybrid" && (
              <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                <p className="font-medium">External document-processing notice</p>
                <p className="text-xs">
                  {selectedIsOffice
                    ? "Hybrid extraction may send eligible embedded instructional images as PNGs to the server-configured external AI provider using server-side credentials. Office requests include no surrounding native text."
                    : "Hybrid extraction may send selected visual-region images or necessary full-page images from this PDF, with up to 2,048 UTF-8 bytes of native text from the same page per applicable request, to the server-configured external AI provider using server-side credentials."}{" "}
                  Running PaperForge locally does not mean live AI inference stays on this machine.
                  Authorization applies to this upload only, and no API key is entered or stored in
                  your browser.
                </p>
                <label className="flex cursor-pointer items-start gap-2 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={externalConsent}
                    disabled={uploading || uploadBlocked}
                    onChange={(event) => updateExternalConsent(event.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    I authorize external processing of the described document content for this
                    upload only.
                  </span>
                </label>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="pdf-file" className="block text-sm font-medium">
                Document file (PDF, DOCX, or PPTX)
              </label>
              <Input
                id="pdf-file"
                type="file"
                accept=".pdf,.docx,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                disabled={uploading || uploadBlocked}
                onChange={(event) => {
                  const nextFile = event.target.files?.[0];
                  setFile(nextFile);
                  if (file !== undefined && isOfficeFile(file) !== isOfficeFile(nextFile)) {
                    setExtractionMode("native-only");
                  }
                  updateExternalConsent(false);
                }}
              />
              {file && (
                <p className="break-all text-sm">
                  {file.name} · {file.size.toLocaleString()} bytes
                </p>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!file || uploading || uploadBlocked || needsConsent}>
                Upload and extract
              </Button>
              {uploading && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    upload.current?.abort();
                    setUploading(false);
                  }}
                >
                  Cancel upload
                </Button>
              )}
            </div>
          </form>

          {(uploading || (job && !(job.status === "completed" && source))) &&
            (!pollingJobId || monitoring.kind !== "paused") && (
              <div role="status" className="space-y-2">
                <p>{uploading ? "Uploading document" : statusText[job!.status]}</p>
                {visualProgress && (
                  <p className="text-xs text-pf-muted">
                    Processed {visualProgress.completed} of {visualProgress.total} visual target(s)
                  </p>
                )}
                {monitoring.kind === "retrying" && (
                  <p>Connection interrupted. Retrying job status…</p>
                )}
                {(uploading || pollingJobId) && (
                  <progress aria-label="Ingestion in progress" className="w-full" />
                )}
              </div>
            )}

          {pollingJobId && monitoring.kind === "paused" && (
            <div className="space-y-2">
              <p role="status">
                {monitoring.message} The last known job state could not be refreshed.
              </p>
              <p>Last known state: {statusText[job!.status]}</p>
              <p className="break-all text-sm">
                Job ID <code>{pollingJobId}</code>
              </p>
              <Button
                variant="secondary"
                onClick={() => {
                  setMonitoring({ kind: "watching" });
                  setAttempt((value) => value + 1);
                }}
              >
                Retry status
              </Button>
            </div>
          )}

          {job?.status === "failed" && (
            <div className="space-y-3">
              <p role="alert">{failureHelp[job.failure.code]}</p>
              <details className="text-sm">
                <summary className="cursor-pointer font-medium">Advanced details</summary>
                <p>
                  {job.failure.code} · {job.failure.message}
                </p>
              </details>
              {job.accountingSummary && <AccountingSummaryCard summary={job.accountingSummary} />}
            </div>
          )}

          {pollingJobId &&
            job?.status !== "cancelling" &&
            !(monitoring.kind === "paused" && monitoring.missing) && (
              <Button
                variant="secondary"
                onClick={() => {
                  void cancel();
                }}
              >
                Cancel ingestion
              </Button>
            )}
        </Card>

        {loadingSource && <p role="status">Loading saved source…</p>}

        {job?.status === "completed" &&
          selection?.id === job.sourceId &&
          source?.id !== job.sourceId && (
            <Card className="space-y-2 p-5">
              <label htmlFor="completed-source-id" className="block text-sm font-medium">
                Persisted source ID
              </label>
              <Input
                id="completed-source-id"
                readOnly
                value={job.sourceId}
                className="font-mono sm:max-w-sm"
              />
              <Button
                variant="secondary"
                disabled={loadingSource}
                onClick={() => {
                  setSourceError("");
                  setLoadingSource(true);
                  setSelection({ id: job.sourceId });
                }}
              >
                Retry source retrieval
              </Button>
            </Card>
          )}

        {sourceError && (
          <p role="alert" className="text-sm text-red-700">
            {sourceError}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}

        {source && !loadingSource && (
          <ExtractionReview
            key={source.id}
            source={source}
            extractionSummary={retrieval?.extractionSummary}
            accountingSummary={resolvedAccountingSummary}
            selection={{
              purpose,
              references: references[purpose],
              onChange: (next) => setReferences((current) => ({ ...current, [purpose]: next })),
            }}
          />
        )}

        {source?.format === "pdf" && source.status !== "unusable" && (
          <a
            href={`${APP_ROUTES.slides}?${new URLSearchParams({ source: source.id })}`}
            className="inline-flex rounded-lg bg-pf-primary px-4 py-2 text-sm font-semibold text-white hover:bg-pf-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
          >
            Draft slides from this PDF
          </a>
        )}
        {source && source.format !== "pdf" && !loadingSource && source.status !== "unusable" && (
          <a
            href={`${APP_ROUTES.slides}?${new URLSearchParams({ mode: "lecture", source: source.id })}`}
            className="inline-flex rounded-lg bg-pf-primary px-4 py-2 text-sm font-semibold text-white hover:bg-pf-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
          >
            Use in Lecture Summary
          </a>
        )}
        <Card className="space-y-2 p-5">
          <label htmlFor="source-purpose" className="block font-semibold">
            Selection purpose
          </label>
          <select
            id="source-purpose"
            className="rounded border border-pf-border bg-pf-surface p-2 text-sm"
            value={purpose}
            onChange={(event) =>
              setPurpose(event.target.value === "structural" ? "structural" : "instructional")
            }
          >
            <option value="instructional">Instructional content</option>
            <option value="structural">Exam structure</option>
          </select>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <p aria-live="polite">{references[purpose].length} selected references</p>
            {references[purpose].length > 0 && (
              <Button
                variant="secondary"
                onClick={() => setReferences((current) => ({ ...current, [purpose]: [] }))}
              >
                Clear selection
              </Button>
            )}
          </div>
        </Card>

        <SourceLibrary
          key={libraryRevision}
          onOpen={openSavedSource}
          onDeleted={forgetDeletedPdf}
        />

        <Card className="p-5">
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              const id = IngestionIdSchema.safeParse(lookup.trim());
              if (!id.success) {
                setError("Enter a valid persisted source ID.");
                return;
              }
              openSavedSource(id.data);
            }}
          >
            <label htmlFor="source-lookup" className="block font-semibold">
              Retrieve a saved source
            </label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="source-lookup"
                placeholder="Source ID"
                value={lookup}
                className="sm:max-w-sm"
                onChange={(event) => setLookup(event.target.value)}
              />
              <Button
                type="submit"
                variant="secondary"
                disabled={uploading || !!pollingJobId || loadingSource}
              >
                Retrieve
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </>
  );
}
