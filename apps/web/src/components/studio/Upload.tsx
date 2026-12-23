import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, CircleAlert, Plus, Upload, X } from "lucide-react";
import {
  SourceDocumentFormatSchema,
  type Course,
  type IngestionJob,
  type SourceDocumentFormat,
  type SourceRetrieval,
} from "@paperforge/shared";
import { Button, Checkbox, FormatBadge, IconButton, Select } from "./Controls";
import { Dialog } from "./Overlays";
import { AddCourse } from "./AddCourse";
import { count } from "./documents";
import { getCurrentUser } from "../../lib/api/auth";
import { isApiClientError } from "../../lib/api/errors";
import { requestCapabilities, requestJob, uploadDocument } from "../../lib/api/ingestion";
import { requestSource } from "../../lib/api/sources";
import { errorMessage, getWorkspace, reload, useWorkspace } from "../../lib/workspace";
import { canCreateFrom, CreateFromSources } from "./CreateFromSources";
import { contentLabel, readinessHint, readinessLabel } from "./sourceStatus";

const LIMIT_BYTES = 25 * 1024 * 1024;
const POLL_INTERVAL = 500;
const stages = {
  upload: "Uploading",
  text: "Reading text and structure",
  prepare: "Preparing images",
  visuals: "Reading images",
  save: "Saving to your library",
};
type Stage = keyof typeof stages;
const jobStage: Partial<Record<IngestionJob["status"], Stage>> = {
  queued: "text",
  extracting: "text",
  "rendering-visuals": "prepare",
  "extracting-visuals": "visuals",
  finalizing: "save",
};
type Row = {
  file: File;
  format?: SourceDocumentFormat;
  title: string;
  problem?: string;
  // A missing job can clear the polling ID without undoing the server's acceptance.
  jobStatus?: "accepted" | "failed" | "cancelled";
  jobId?: string;
  sourceId?: string;
  progress?: string;
  message?: string;
  error?: string;
  result?: Pick<SourceRetrieval, "readiness" | "contentSummary">;
  eligible?: boolean;
  cancelling?: boolean;
};
type Run = { controller: AbortController; stop: boolean };

async function uploadAccount(signal: AbortSignal) {
  try {
    return (await getCurrentUser(signal)).id;
  } catch (error) {
    if (isApiClientError(error) && error.status === 401) return null;
    throw new Error("Could not check your sign-in. Try again.", {
      cause: error,
    });
  }
}

function fileProblem(file: File) {
  if (file.size === 0) return "This file is empty.";
  if (file.size > LIMIT_BYTES) return "This file is larger than 25 MB.";
  if (new TextEncoder().encode(file.name).length > 255) return "This file name is too long.";
  return undefined;
}
function fileKey(file: File) {
  return JSON.stringify([file.name, file.size, file.lastModified]);
}
function fileTitle(name: string) {
  return (
    name
      .replace(/\.[^.]+$/, "")
      .replace(/[_\s]+/g, " ")
      .trim() || "Untitled source"
  );
}
function fileSize(bytes: number) {
  if (bytes < 1024) return count(bytes, "byte");
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
  initialCourse = "",
  close,
  openSource,
  onUse,
}: {
  courses: Course[];
  initialCourse?: string;
  close: () => void;
  openSource?: (id: string) => void;
  onUse?: (ids: string[]) => void;
}) {
  const { userId } = useWorkspace();
  const [owner] = useState(userId);
  const [changedAccount, setChangedAccount] = useState<string | null>();
  const [rows, setRows] = useState<Row[]>([]);
  const [courseCode, setCourseCode] = useState(initialCourse);
  const [addingCourse, setAddingCourse] = useState(false);
  const [capabilities, setCapabilities] = useState<"loading" | "text" | "visual" | "error">(
    "loading",
  );
  const [capabilitiesAttempt, setCapabilitiesAttempt] = useState(0);
  const [consent, setConsent] = useState(true);
  const [readingOptions, setReadingOptions] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [active, setActive] = useState<{ index: number; position: number; total: number }>();
  const [attempted, setAttempted] = useState(false);
  const run = useRef<Run | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const addCourseButton = useRef<HTMLButtonElement>(null);
  const dismissButton = useRef<HTMLButtonElement>(null);
  const activeRow = useRef<HTMLLIElement>(null);
  const readingId = useId();
  const pickerHint = useId();
  const hybridAvailable = capabilities === "visual";
  const selectedCourse = courses.some((course) => course.code === courseCode) ? courseCode : "";
  const blocked = rows.some((row) => row.jobId);

  useEffect(() => {
    const controller = new AbortController();
    void requestCapabilities(controller.signal).then(
      ({ hybridAvailable }) => {
        if (!controller.signal.aborted) setCapabilities(hybridAvailable ? "visual" : "text");
      },
      () => {
        if (!controller.signal.aborted) setCapabilities("error");
      },
    );
    return () => controller.abort();
  }, [capabilitiesAttempt]);
  useEffect(() => () => run.current?.controller.abort(), [userId]);
  useEffect(() => {
    activeRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [active]);
  useLayoutEffect(() => {
    if (attempted) dismissButton.current?.focus({ preventScroll: true });
  }, [attempted, busy]);

  if (userId !== owner || changedAccount !== undefined) {
    const signedOut = !userId || changedAccount === null;
    const pending = rows.filter((row) => !row.sourceId);
    const checkLibrary = signedOut
      ? "Uploaded before you signed out. Sign back in to check your library."
      : "Uploaded before you switched accounts. Check the library in your original account.";
    function stoppedStatus(row: Row) {
      if (row.jobStatus === "accepted") return checkLibrary;
      if (row.jobStatus === "failed") return "Processing failed";
      if (row.jobStatus === "cancelled") return "Cancelled";
      return row.progress ? "Upload not confirmed" : "Not uploaded";
    }
    return (
      <Dialog
        open
        title="Upload stopped"
        closeLabel="Dismiss upload dialog"
        onClose={close}
        footer={<Button onClick={close}>Close</Button>}
      >
        <p role="alert">
          {signedOut ? "You signed out." : "You signed in to another account."}
          {pending.some((row) => !row.jobStatus && !row.progress) &&
            " The remaining files were not uploaded."}
        </p>
        <ul className="mt-4 space-y-2 text-sm">
          {pending.map((row, i) => (
            <li key={i} className="wrap-anywhere">
              <strong>{row.file.name}</strong> · {stoppedStatus(row)}
            </li>
          ))}
        </ul>
      </Dialog>
    );
  }

  function chooseFiles(files: FileList | null) {
    if (busy || blocked || !files?.length) return;
    const chosen = Array.from(files);
    setRows((items) => {
      const seen = new Set(items.map(({ file }) => fileKey(file)));
      const added: Row[] = [];
      for (const file of chosen) {
        const key = fileKey(file);
        if (seen.has(key)) continue;
        seen.add(key);
        const dot = file.name.lastIndexOf(".");
        const { data: format } = SourceDocumentFormatSchema.safeParse(
          dot < 0 ? undefined : file.name.slice(dot + 1).toLowerCase(),
        );
        added.push({
          file,
          format,
          title: fileTitle(file.name),
          problem: format ? fileProblem(file) : "Choose a PDF, DOCX or PPTX file.",
        });
      }
      return [...items, ...added];
    });
  }
  function update(index: number, patch: Partial<Row>) {
    setRows((items) => items.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function process(indexes: number[], sendCancel = false) {
    if (run.current || capabilities === "loading") return;
    const current: Run = { controller: new AbortController(), stop: sendCancel };
    const { signal } = current.controller;
    run.current = current;
    setBusy(true);
    setAttempted(true);
    setStopping(sendCancel);
    let refresh = false;
    async function stillOwner() {
      const account = await uploadAccount(signal);
      if (signal.aborted) return false;
      if (account && account === owner && getWorkspace().userId === owner) return true;
      refresh = false;
      setChangedAccount(account);
      return false;
    }
    try {
      for (const [position, index] of indexes.entries()) {
        const row = rows[index];
        if (!row || row.problem || signal.aborted) continue;
        setActive({ index, position: position + 1, total: indexes.length });
        let { jobId, sourceId } = row;
        let cancelling = row.cancelling === true;
        const mode = hybridAvailable && consent ? "hybrid" : "native-only";
        const visualStage =
          row.format === "pdf"
            ? "Reading page images"
            : row.format === "pptx"
              ? "Reading slide images"
              : stages.visuals;
        function showStage(stage: Stage, detail?: string) {
          const label = stage === "visuals" ? visualStage : stages[stage];
          update(index, { progress: detail ? label + ", " + detail : label, message: undefined });
        }
        update(index, { error: undefined, message: undefined });
        try {
          if (!sourceId) {
            if (!jobId) {
              if (!(await stillOwner()) || current.stop) break;
              showStage("upload");
              const accepted = await uploadDocument(row.file, signal, {
                mode,
                externalVisualConsent: mode === "hybrid",
                courseCode: selectedCourse || undefined,
              });
              signal.throwIfAborted();
              jobId = accepted.jobId;
              showStage("text");
              update(index, { jobId, jobStatus: "accepted" });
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
              const stage = jobStage[job.status];
              const images = "visualProgress" in job && job.visualProgress;
              if (stage)
                showStage(stage, images ? `${images.completed} of ${images.total}` : undefined);
              if (job.status === "cancelling") update(index, { message: "Cancelling" });
              if (job.status === "failed" || job.status === "cancelled") {
                jobId = undefined;
                update(index, {
                  jobStatus: job.status,
                  jobId: undefined,
                  progress: undefined,
                  message: job.status === "failed" ? "Could not read document" : "Cancelled",
                  cancelling: false,
                  error: job.status === "failed" ? job.failure.message : undefined,
                });
                break;
              }
              if (job.status === "completed") {
                sourceId = job.sourceId;
                refresh = true;
                update(index, {
                  sourceId,
                  jobId: undefined,
                  progress: undefined,
                  cancelling: false,
                  message: "Checking saved source",
                });
                break;
              }
              await pause(signal);
            }
          }

          if (sourceId && !row.result) {
            const { source, readiness, contentSummary } = await requestSource(sourceId, signal);
            signal.throwIfAborted();
            update(index, {
              result: { readiness, contentSummary },
              eligible: canCreateFrom(source, readiness),
              message: undefined,
            });
          }
        } catch (e) {
          if (signal.aborted) break;
          let error = errorMessage(e);
          let expired = !sourceId && isApiClientError(e) && e.status === 404;
          if (expired && jobId) {
            // A different account also receives a 404, even for the last file in the queue.
            try {
              if (!(await stillOwner())) break;
            } catch (checkError) {
              if (signal.aborted) break;
              expired = false;
              error = errorMessage(checkError);
            }
          }
          const unknownJob = jobId && !sourceId && !expired;
          update(index, {
            message: unknownJob
              ? "Could not check progress"
              : sourceId
                ? "Could not check saved source"
                : "Upload failed",
            error,
            ...(expired ? { jobId: undefined, cancelling: false } : {}),
          });
          if (unknownJob) break;
        }
        if (current.stop) break;
      }
    } finally {
      if (run.current === current) {
        if (refresh && !signal.aborted && getWorkspace().userId === owner) void reload();
        run.current = null;
        setActive(undefined);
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
  const queue = rows.flatMap((row, i) => (!row.sourceId && !row.problem ? [i] : []));
  const finished =
    !busy &&
    !blocked &&
    rows.length > 0 &&
    attempted &&
    rows.every((row) => row.sourceId || row.problem || row.error || row.message === "Cancelled");
  const eligible = [
    ...new Set(rows.flatMap((row) => (row.eligible && row.sourceId ? [row.sourceId] : []))),
  ];
  const view = eligible.at(-1) ?? rows.filter((row) => row.sourceId).at(-1)?.sourceId;
  const savedCount = rows.filter((row) => row.sourceId).length;
  const unsavedCount = rows.length - savedCount;
  const needsCheck = rows.filter((row) => row.result?.readiness?.state === "needs-check").length;
  const finishedSummary = [
    savedCount ? count(savedCount, "document") + " added." : "No documents added.",
    needsCheck ? needsCheck + (needsCheck === 1 ? " needs a check." : " need a check.") : "",
    unsavedCount ? unsavedCount + " couldn't be added." : "",
  ]
    .filter(Boolean)
    .join(" ");
  const retry = rows.some((row) => !row.sourceId && (row.error || row.message === "Cancelled"));
  function closeCourseForm() {
    setAddingCourse(false);
    addCourseButton.current?.focus();
  }

  return (
    <Dialog
      open
      className="w-[min(600px,calc(100vw-24px))] max-sm:m-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-full max-sm:rounded-none"
      dismissible={!busy}
      closeLabel="Dismiss upload dialog"
      title={busy ? "Uploading documents" : "Upload documents"}
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          {!busy && !blocked && (queue.length > 0 || !finished) && (
            <>
              {hybridAvailable && (
                <div className="grid w-full gap-2 pb-1 text-[13px] text-ed-ink-2">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span>
                      {consent
                        ? "Images and text from your documents are sent to the AI service so it can read and summarise them."
                        : "Text only. Nothing is sent to the AI service during upload."}
                    </span>
                    <button
                      type="button"
                      className="inline-flex min-h-8 items-center gap-1 font-medium text-ed-accent underline-offset-2 hover:underline"
                      aria-expanded={readingOptions}
                      aria-controls={readingId}
                      onClick={() => setReadingOptions(!readingOptions)}
                    >
                      Reading options{" "}
                      <ChevronDown
                        aria-hidden
                        size={14}
                        className={readingOptions ? "rotate-180" : ""}
                      />
                    </button>
                  </p>
                  <div
                    id={readingId}
                    hidden={!readingOptions}
                    className="border-l-2 border-ed-line pl-3"
                  >
                    <Checkbox
                      checked={consent}
                      onChange={(event) => setConsent(event.target.checked)}
                      className="font-medium text-ed-ink"
                      label="Read figures and scanned pages"
                    />
                  </div>
                </div>
              )}
              {capabilities === "error" && (
                <div className="flex w-full flex-wrap items-center gap-x-2 text-[13px] text-ed-ink-2">
                  <p role="status">Reading options could not load. Uploads will use text only.</p>
                  <Button
                    compact
                    variant="ghost"
                    onClick={() => {
                      setCapabilities("loading");
                      setCapabilitiesAttempt((n) => n + 1);
                    }}
                  >
                    Retry reading options
                  </Button>
                </div>
              )}
              {capabilities === "text" && (
                <p className="w-full text-[13px] text-ed-ink-2">
                  Text only. Nothing is sent to the AI service during upload.
                </p>
              )}
            </>
          )}
          {finished && !onUse && eligible.length > 0 && (
            <div className="grid w-full gap-2 pb-2">
              <p className="text-sm font-medium">
                Use {eligible.length === 1 ? "this source" : `these ${eligible.length} sources`}
              </p>
              <CreateFromSources ids={eligible} onCreate={close} />
            </div>
          )}
          {(busy || rows.length > 0) && (
            <p role="status" className="mr-auto text-[13px] text-ed-ink-2 tabular-nums">
              {busy && active
                ? `${active.position} of ${active.total}`
                : finished
                  ? finishedSummary
                  : count(rows.length, "file")}
            </p>
          )}
          {busy ? (
            <Button ref={dismissButton} onClick={stop} disabled={stopping}>
              {stopping ? "Cancelling…" : "Cancel uploads"}
            </Button>
          ) : (
            <>
              {view && openSource && <Button onClick={() => openSource(view)}>View source</Button>}
              <Button ref={dismissButton} onClick={close}>
                {attempted ? "Close" : "Cancel"}
              </Button>
              {finished && onUse && eligible.length > 0 && (
                <Button variant="primary" onClick={() => onUse(eligible)}>
                  Use {eligible.length === 1 ? "this source" : "these sources"}
                </Button>
              )}
            </>
          )}
          {!busy && queue.length > 0 && (
            <Button
              variant="primary"
              disabled={blocked || capabilities === "loading" || addingCourse}
              onClick={() => void process(queue)}
            >
              {retry ? "Retry uploads" : "Upload"}
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-4">
        {!busy && !blocked && (
          <>
            <input
              ref={picker}
              hidden
              aria-label="Documents"
              type="file"
              accept=".pdf,.docx,.pptx"
              multiple
              onChange={({ currentTarget }) => {
                chooseFiles(currentTarget.files);
                currentTarget.value = "";
              }}
            />
            <button
              ref={pickerButton}
              type="button"
              aria-describedby={rows.length ? undefined : pickerHint}
              className={
                "flex w-full items-center justify-center gap-2 rounded-ed-control border border-dashed px-3 text-center text-sm font-medium transition-colors " +
                (dragging
                  ? "border-ed-accent bg-ed-accent-soft text-ed-accent "
                  : "border-ed-line-strong bg-ed-canvas text-ed-accent hover:border-ed-accent hover:bg-ed-accent-soft ") +
                (rows.length ? "min-h-11 py-2" : "min-h-44 flex-col py-5")
              }
              onClick={() => picker.current?.click()}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                chooseFiles(event.dataTransfer.files);
              }}
            >
              {rows.length ? (
                <>
                  <Plus aria-hidden size={17} className="pointer-events-none" />
                  <span className="pointer-events-none">Add more files</span>
                </>
              ) : (
                <>
                  <span className="pointer-events-none grid size-10 place-items-center rounded-lg bg-ed-accent-soft">
                    <Upload aria-hidden size={22} />
                  </span>
                  <span className="pointer-events-none">
                    Drop files here or choose from your computer
                  </span>
                  <span
                    id={pickerHint}
                    aria-hidden="true"
                    className="pointer-events-none text-[13px] font-normal text-ed-ink-2"
                  >
                    PDF, Word or PowerPoint, up to 25 MB each
                  </span>
                </>
              )}
            </button>
          </>
        )}
        {rows.length > 0 && (
          <ul aria-label="Upload queue" className="divide-y divide-ed-line border-y border-ed-line">
            {rows.map((row, i) => {
              const status = row.result && readinessLabel(row.result.readiness);
              const reason = readinessHint(row.result?.readiness);
              const length = contentLabel(row.result?.contentSummary);
              return (
                <li
                  key={fileKey(row.file)}
                  ref={i === active?.index ? activeRow : undefined}
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 py-2.5"
                >
                  {row.format ? (
                    <FormatBadge format={row.format} />
                  ) : (
                    <span className="grid h-8 w-12 place-items-center rounded-md bg-ed-danger-soft text-ed-danger">
                      <CircleAlert aria-hidden size={17} />
                    </span>
                  )}
                  <div className="flex min-w-0 items-start gap-1">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium wrap-anywhere" title={row.file.name}>
                        {row.title}
                      </p>
                      <p className="text-xs text-ed-ink-3">{length ?? fileSize(row.file.size)}</p>
                    </div>
                    {!busy && !blocked && !row.sourceId && (
                      <IconButton
                        compact
                        label={`Remove ${row.title}`}
                        onClick={() => {
                          pickerButton.current?.focus();
                          setRows((items) => items.filter((_, index) => index !== i));
                        }}
                      >
                        <X />
                      </IconButton>
                    )}
                    {status ? (
                      <span
                        className={
                          "pt-0.5 text-right text-[13px] " +
                          (status === "Ready"
                            ? "text-ed-ok"
                            : row.result?.readiness
                              ? "text-ed-warn"
                              : "text-ed-ink-2")
                        }
                      >
                        {status}
                      </span>
                    ) : null}
                  </div>
                  {reason && <p className="col-start-2 mt-1 text-[13px] text-ed-ink-2">{reason}</p>}
                  {!row.problem && !row.sourceId && !row.error && !row.message && !row.progress && (
                    <p className="col-start-2 mt-1 text-[13px] text-ed-ink-3">Waiting</p>
                  )}
                  {busy && i === active?.index && row.progress && !row.message && (
                    <p
                      role="status"
                      className="col-start-2 mt-1 flex items-center gap-2 text-[13px] font-medium text-ed-accent"
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-current motion-safe:animate-pulse" />
                      {row.progress}
                    </p>
                  )}
                  {row.message && (
                    <p role="status" className="col-start-2 mt-1 text-[13px] text-ed-ink-2">
                      {row.message}
                    </p>
                  )}
                  {(row.error || row.problem) && (
                    <p role="alert" className="col-start-2 mt-1 text-[13px] text-ed-danger">
                      {row.problem ?? row.error}
                    </p>
                  )}
                  {!busy && row.jobId && !row.sourceId && (
                    <div className="col-start-2 mt-2 flex flex-wrap gap-2">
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
                  {!busy && row.sourceId && !row.result && (
                    <Button
                      compact
                      className="col-start-2 mt-2 justify-self-start"
                      onClick={() => void process([i])}
                    >
                      Retry source details
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {!busy && !blocked && (queue.length > 0 || !finished) && courses.length > 0 && (
          <div className="grid gap-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-40 flex-1">
                <Select
                  label="Add to course"
                  value={selectedCourse}
                  onChange={(event) => setCourseCode(event.target.value)}
                  disabled={addingCourse}
                >
                  <option value="">No course</option>
                  {courses.map((course) => (
                    <option key={course.id} value={course.code}>
                      {course.code} · {course.title}
                    </option>
                  ))}
                </Select>
              </div>
              <Button
                ref={addCourseButton}
                variant="ghost"
                aria-expanded={addingCourse}
                onClick={() => setAddingCourse(!addingCourse)}
              >
                <Plus /> New course
              </Button>
            </div>
            {addingCourse && (
              <AddCourse
                onAdded={(course) => {
                  setCourseCode(course.code);
                  closeCourseForm();
                }}
                onCancel={closeCourseForm}
                compact
              />
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
