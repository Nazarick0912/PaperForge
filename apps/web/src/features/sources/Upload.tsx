import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type { Course, IngestionJob } from "@paperforge/shared";
import { Button, Checkbox, Dialog, Select, TextField } from "../../components/studio";
import { isApiClientError } from "../../lib/api/errors";
import { requestCapabilities, requestJob, uploadDocument } from "../../lib/api/ingestion";
import { errorMessage, reload, updateSource } from "../../lib/workspace";

const LIMIT_BYTES = 25 * 1024 * 1024;
const POLL_INTERVAL = 500;
const jobLabels: Record<IngestionJob["status"], string> = {
  queued: "Waiting to read",
  extracting: "Reading document",
  "rendering-visuals": "Preparing page images",
  "extracting-visuals": "Reading page images",
  finalizing: "Saving source",
  cancelling: "Cancelling",
  cancelled: "Cancelled",
  completed: "Added to library",
  failed: "Could not read document",
};

type Row = {
  file: File;
  title: string;
  jobId?: string;
  sourceId?: string;
  state?: string;
  error?: string;
  done?: boolean;
  cancelling?: boolean;
};
type Run = { controller: AbortController; stop: boolean };

function fileProblem(file: File) {
  if (!/\.(pdf|docx|pptx)$/i.test(file.name)) return "Choose a PDF, DOCX or PPTX file.";
  if (file.size === 0) return "This file is empty.";
  if (file.size > LIMIT_BYTES) return "The upload exceeds the 25 MiB file limit.";
  if (new TextEncoder().encode(file.name).length > 255) return "This file name is too long.";
  return undefined;
}
function pause(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    const timer = setTimeout(done, POLL_INTERVAL);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

export function UploadDialog({
  courses,
  close,
  openSource,
}: {
  courses: Course[];
  close: () => void;
  openSource: (id: string) => void;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [courseCode, setCourseCode] = useState("");
  const [hybridAvailable, setHybridAvailable] = useState(false);
  const [capabilitiesError, setCapabilitiesError] = useState("");
  const [capabilitiesAttempt, setCapabilitiesAttempt] = useState(0);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const run = useRef<Run | null>(null);
  const selectedCourse = courses.some((course) => course.code === courseCode) ? courseCode : "";
  const locked = rows.some((row) => row.jobId || row.sourceId);

  useEffect(() => {
    const controller = new AbortController();
    void requestCapabilities(controller.signal).then(
      ({ hybridAvailable }) => {
        if (!controller.signal.aborted) setHybridAvailable(hybridAvailable);
      },
      (e: unknown) => {
        if (!controller.signal.aborted) setCapabilitiesError(errorMessage(e));
      },
    );
    return () => controller.abort();
  }, [capabilitiesAttempt]);
  useEffect(() => () => run.current?.controller.abort(), []);

  function chooseFiles(event: ChangeEvent<HTMLInputElement>) {
    setRows(
      Array.from(event.target.files ?? [], (file) => ({
        file,
        title: "",
        error: fileProblem(file),
      })),
    );
    setConsent(false);
  }
  function update(index: number, patch: Partial<Row>) {
    setRows((items) => items.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function process(indexes: number[], sendCancel = false) {
    if (run.current) return;
    const current: Run = { controller: new AbortController(), stop: sendCancel };
    const { signal } = current.controller;
    run.current = current;
    setBusy(true);
    setStopping(sendCancel);
    let refresh = false;
    try {
      for (const index of indexes) {
        const row = rows[index];
        if (!row || row.done || fileProblem(row.file) || signal.aborted) continue;
        let { jobId, sourceId } = row;
        let cancelling = row.cancelling === true;
        update(index, { error: undefined });
        try {
          if (!sourceId) {
            if (!jobId) {
              if (current.stop) break;
              update(index, { state: "Uploading document" });
              const hybrid = hybridAvailable && consent;
              const accepted = await uploadDocument(row.file, signal, {
                mode: hybrid ? "hybrid" : "native-only",
                externalVisualConsent: hybrid,
                courseCode: selectedCourse || undefined,
              });
              signal.throwIfAborted();
              jobId = accepted.jobId;
              update(index, { jobId, state: jobLabels[accepted.status] });
            }
            while (!sourceId) {
              signal.throwIfAborted();
              const cancel = current.stop && !cancelling;
              const job = await requestJob(jobId, signal, cancel);
              signal.throwIfAborted();
              if (job.jobId !== jobId) throw new Error("Received status for a different document.");
              if (cancel) {
                cancelling = true;
                update(index, { cancelling: true });
              }
              update(index, {
                state:
                  jobLabels[job.status] +
                  ("visualProgress" in job && job.visualProgress
                    ? ` (${job.visualProgress.completed} of ${job.visualProgress.total})`
                    : ""),
              });
              if (job.status === "failed" || job.status === "cancelled") {
                jobId = undefined;
                update(index, {
                  jobId: undefined,
                  cancelling: false,
                  error: job.status === "failed" ? job.failure.message : undefined,
                });
                break;
              }
              if (job.status === "completed") {
                sourceId = job.sourceId;
                refresh = true;
                update(index, { sourceId, jobId: undefined, cancelling: false });
                break;
              }
              await pause(signal);
            }
          }

          if (sourceId) {
            if (row.title.trim()) {
              update(index, { state: "Saving title" });
              await updateSource(sourceId, { title: row.title.trim() });
              refresh = true;
            }
            if (!signal.aborted) update(index, { done: true, state: "Added to library" });
          }
        } catch (e) {
          if (signal.aborted) break;
          const expired = !sourceId && isApiClientError(e) && e.status === 404;
          const unknownJob = jobId && !sourceId && !expired;
          update(index, {
            state: unknownJob
              ? "Could not check progress"
              : sourceId
                ? "Source added. Title not saved."
                : "Upload failed",
            error: errorMessage(e),
            ...(expired ? { jobId: undefined, cancelling: false } : {}),
          });
          if (unknownJob) break;
        }
        if (current.stop) break;
      }
    } finally {
      if (!signal.aborted) {
        if (refresh) void reload();
        run.current = null;
        setBusy(false);
        setStopping(false);
      }
    }
  }

  function stop() {
    if (!run.current) return;
    run.current.stop = true;
    setStopping(true);
  }
  const blocked = rows.some((row) => row.jobId && !row.sourceId);
  const queue = rows.flatMap((row, i) => (!row.done && !fileProblem(row.file) ? [i] : []));

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!blocked) void process(queue);
  }

  return (
    <Dialog
      open
      title="Upload documents"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          {busy ? (
            <Button onClick={stop} disabled={stopping}>
              {stopping ? "Cancelling…" : "Cancel uploads"}
            </Button>
          ) : (
            <Button onClick={close}>
              {rows.some((row) => row.sourceId) ? "Done" : "Close upload"}
            </Button>
          )}
          <Button
            variant="primary"
            type="submit"
            form="source-upload"
            disabled={busy || blocked || !queue.length}
          >
            {rows.some((row) => row.done || row.error) && queue.length
              ? "Upload remaining"
              : "Upload"}
          </Button>
        </>
      }
    >
      <form id="source-upload" className="grid gap-4" onSubmit={submit}>
        <TextField
          label="Documents"
          type="file"
          accept=".pdf,.docx,.pptx"
          multiple
          hint="PDF, DOCX or PPTX. Up to 25 MiB per file."
          onChange={chooseFiles}
          disabled={busy || locked}
        />
        <Select
          label="Course"
          value={selectedCourse}
          onChange={(e) => setCourseCode(e.target.value)}
          disabled={busy || locked}
        >
          <option value="">No course</option>
          {courses.map((course) => (
            <option key={course.id} value={course.code}>
              {course.code} · {course.title}
            </option>
          ))}
        </Select>
        {hybridAvailable && (
          <Checkbox
            checked={consent}
            disabled={busy || locked}
            onChange={(event) => setConsent(event.target.checked)}
            label="Read figures and scanned pages. I agree to send page and embedded images to the configured AI service."
          />
        )}
        {capabilitiesError && (
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <p role="alert" className="text-ed-danger">
              {capabilitiesError}
            </p>
            <Button
              compact
              onClick={() => {
                setCapabilitiesError("");
                setCapabilitiesAttempt((n) => n + 1);
              }}
            >
              Retry reading options
            </Button>
          </div>
        )}
        {rows.length > 0 && (
          <ul className="divide-y divide-ed-line border-y border-ed-line">
            {rows.map((row, i) => (
              <li key={i} className="grid gap-2 py-3">
                <strong className="text-sm wrap-anywhere">{row.file.name}</strong>
                {!row.done && !fileProblem(row.file) && (
                  <TextField
                    label="Title (optional)"
                    maxLength={255}
                    value={row.title}
                    onChange={(e) => update(i, { title: e.target.value })}
                    disabled={busy || Boolean(row.jobId)}
                  />
                )}
                {row.state && (
                  <p role="status" className="text-[13px] text-ed-ink-2">
                    {row.state}
                  </p>
                )}
                {row.error && (
                  <p role="alert" className="text-ed-danger">
                    {row.error}
                  </p>
                )}
                {!busy && row.jobId && !row.sourceId && (
                  <div className="flex flex-wrap gap-2">
                    <Button compact onClick={() => void process([i])}>
                      Retry progress
                    </Button>
                    {!row.cancelling && (
                      <Button compact onClick={() => void process([i], true)}>
                        Cancel this upload
                      </Button>
                    )}
                  </div>
                )}
                {!busy && row.sourceId && (
                  <div className="flex flex-wrap gap-2">
                    <Button compact onClick={() => openSource(row.sourceId!)}>
                      View source
                    </Button>
                    {!row.done && (
                      <Button compact onClick={() => void process([i])}>
                        Save title
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </form>
    </Dialog>
  );
}
