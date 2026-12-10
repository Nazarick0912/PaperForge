import { IngestionIdSchema, type IngestionJob, type SourceDocument } from "@paperforge/shared";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { APP_ROUTES } from "../../app/navigation";
import { PageHeader } from "../../components/layout/PageHeader";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { isApiClientError } from "../../lib/api/errors";
import { requestSource } from "../../lib/api/sources";
import { requestJob, uploadPdf } from "./ingestion-api";

const statusText: Record<IngestionJob["status"], string> = {
  queued: "Queued",
  extracting: "Extracting native text",
  finalizing: "Saving the source",
  cancelling: "Cancelling and waiting for cleanup",
  completed: "Ingestion completed",
  failed: "Ingestion failed",
  cancelled: "Ingestion cancelled",
};

const MONITORING_LIMIT_MS = 310_000;
const TEMPORARY_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);
type Monitoring =
  { kind: "watching" | "retrying" } | { kind: "paused"; message: string; missing?: boolean };

function isRunning(job: IngestionJob): boolean {
  return (
    job.status === "queued" ||
    job.status === "extracting" ||
    job.status === "finalizing" ||
    job.status === "cancelling"
  );
}

function locationText(locator: SourceDocument["warnings"][number]["locator"]): string | undefined {
  switch (locator?.kind) {
    case "pdf-page":
      return "Page " + locator.pageNumber;
    case "docx-paragraph":
      return "Paragraph " + locator.paragraphNumber;
    case "pptx-slide":
      return "Slide " + locator.slideNumber;
  }
}

function SourceInspection({ source }: { source: SourceDocument }) {
  const [copyStatus, setCopyStatus] = useState("");
  const evidencePages = new Map(
    source.ingestion?.segmentEvidence.map(
      ({ segmentId, provenance }) =>
        [
          segmentId.toLowerCase(),
          provenance.kind === "pdf" ? provenance.pageNumber : undefined,
        ] as const,
    ),
  );
  const groups = new Map<string, string[]>();
  for (const segment of source.segments) {
    const page = evidencePages.get(segment.id.toLowerCase());
    const label = locationText(segment.locator) ?? (page ? "Page " + page : "Location unavailable");
    const segments = groups.get(label) ?? [];
    segments.push(segment.text);
    groups.set(label, segments);
  }
  const visuals = source.ingestion?.unresolvedVisuals ?? [];
  return (
    <Card className="space-y-5 p-5">
      <header>
        <h2 className="text-lg font-semibold text-pf-text">{source.fileName}</h2>
        <p>
          Extraction status <strong>{source.status}</strong>
        </p>
        {source.status !== "unusable" && (
          <a
            href={`${APP_ROUTES.slides}?${new URLSearchParams({ source: source.id })}`}
            className="mt-2 inline-block text-sm font-medium text-pf-primary underline underline-offset-4"
          >
            Draft slides from this PDF
          </a>
        )}
      </header>
      <div className="space-y-2">
        <label htmlFor="saved-source-id" className="block text-sm font-medium">
          Persisted source ID
        </label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="saved-source-id"
            value={source.id}
            readOnly
            className="font-mono sm:max-w-sm"
          />
          <Button
            variant="secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(source.id);
                setCopyStatus("Source ID copied.");
              } catch {
                setCopyStatus("Select the source ID to copy it.");
              }
            }}
          >
            Copy ID
          </Button>
        </div>
        {copyStatus && <p role="status">{copyStatus}</p>}
      </div>
      {source.status === "unusable" && (
        <p>
          No usable native text was recovered. Hybrid visual recovery is planned for a later
          release.
        </p>
      )}
      {source.warnings.length > 0 && (
        <section>
          <h3 className="font-semibold">Extraction warnings</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {source.warnings.map((warning, index) => (
              <li key={index}>
                {locationText(warning.locator) && (
                  <strong>{locationText(warning.locator)} · </strong>
                )}
                {warning.message}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h3 className="font-semibold">Unresolved visuals ({visuals.length})</h3>
        {visuals.length > 0 && (
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {visuals.map((visual) => (
              <li key={visual.id}>
                {visual.provenance.kind === "pdf" && (
                  <strong>Page {visual.provenance.pageNumber} · </strong>
                )}
                {visual.explanation}
              </li>
            ))}
          </ul>
        )}
      </section>
      {groups.size > 0 && (
        <section className="space-y-3">
          <h3 className="font-semibold">Recovered native text</h3>
          {Array.from(groups, ([label, segments]) => (
            <section
              className="rounded-lg border border-pf-border p-3"
              key={label}
              aria-label={label}
            >
              <h4 className="mb-2 text-sm font-semibold">{label}</h4>
              <p className="whitespace-pre-wrap wrap-break-word text-sm">{segments.join("\n\n")}</p>
            </section>
          ))}
        </section>
      )}
    </Card>
  );
}

export function IngestionPage() {
  const [file, setFile] = useState<File>();
  const [uploading, setUploading] = useState(false);
  const [job, setJob] = useState<IngestionJob>();
  const currentJob = useRef<IngestionJob>(undefined);
  const [monitoring, setMonitoring] = useState<Monitoring>({ kind: "watching" });
  const [attempt, setAttempt] = useState(0);
  const [lookup, setLookup] = useState("");
  const [selection, setSelection] = useState<{ id: string }>();
  const [source, setSource] = useState<SourceDocument>();
  const [error, setError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [loadingSource, setLoadingSource] = useState(false);
  const upload = useRef<AbortController>(null);
  const cancelRequest = useRef<AbortController>(null);
  const pollingJobId = job && isRunning(job) ? job.jobId : undefined;
  const uploadBlocked = !!pollingJobId && !(monitoring.kind === "paused" && monitoring.missing);

  const applyJobUpdate = useCallback((id: string, next: IngestionJob): boolean => {
    const current = currentJob.current;
    if (!current || current.jobId !== id || next.jobId !== id || !isRunning(current)) return false;
    if (current.status === "cancelling" && isRunning(next)) return true;
    currentJob.current = next;
    setJob(next);
    if (next.status === "completed") {
      setSourceError("");
      setLoadingSource(true);
      setSelection({ id: next.sourceId });
    }
    return true;
  }, []);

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
        ({ source: saved }) => {
          if (!controller.signal.aborted) setSource(saved);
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

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file || upload.current || uploadBlocked) return;
    const controller = new AbortController();
    upload.current = controller;
    setUploading(true);
    setSource(undefined);
    setSelection(undefined);
    setLoadingSource(false);
    currentJob.current = undefined;
    setJob(undefined);
    setMonitoring({ kind: "watching" });
    setError("");
    setSourceError("");
    try {
      const admitted = await uploadPdf(file, controller.signal);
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

  return (
    <>
      <PageHeader
        title="PDF Ingestion"
        description="Upload a PDF and inspect its native text, warnings and saved source."
      />
      <div className="space-y-5">
        <Card className="space-y-4 p-5">
          <form
            onSubmit={(event) => {
              void submit(event);
            }}
            className="space-y-3"
          >
            <h2 className="text-lg font-semibold">Upload a PDF</h2>
            <p className="text-sm text-pf-muted">Native-only extraction · Up to 25 MiB</p>
            <label htmlFor="pdf-file" className="block text-sm font-medium">
              PDF file
            </label>
            <Input
              id="pdf-file"
              type="file"
              accept=".pdf,application/pdf"
              disabled={uploading || uploadBlocked}
              onChange={(event) => setFile(event.target.files?.[0])}
            />
            {file && (
              <p className="break-all text-sm">
                {file.name} · {file.size.toLocaleString()} bytes
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!file || uploading || uploadBlocked}>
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
          {(uploading || job) && (!pollingJobId || monitoring.kind !== "paused") && (
            <div role="status" className="space-y-2">
              <p>{uploading ? "Uploading PDF" : statusText[job!.status]}</p>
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
          {job?.status === "failed" && <p role="alert">{job.failure.message}</p>}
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
              setError("");
              setSourceError("");
              setSource(undefined);
              setLoadingSource(true);
              setSelection({ id: id.data });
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
        {loadingSource && <p role="status">Loading saved source…</p>}
        {job?.status === "completed" && source?.id !== job.sourceId && (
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
        {source && <SourceInspection key={source.id} source={source} />}
      </div>
    </>
  );
}
