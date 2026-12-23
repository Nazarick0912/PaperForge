import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type {
  Course,
  ExtractionMode,
  IngestionJob,
  IngestionVisualProgress,
} from "@paperforge/shared";
import { Button, Checkbox, Select, TextField } from "./Controls";
import { Dialog } from "./Overlays";
import { Steps } from "./Steps";
import { getCurrentUser } from "../../lib/api/auth";
import { isApiClientError } from "../../lib/api/errors";
import { requestCapabilities, requestJob, uploadDocument } from "../../lib/api/ingestion";
import { requestSource } from "../../lib/api/sources";
import {
  errorMessage,
  getWorkspace,
  reload,
  updateSource,
  useWorkspace,
} from "../../lib/workspace";
import { canCreateFrom, CreateFromSources } from "./CreateFromSources";
import { sourceStatus } from "./sourceStatus";

const LIMIT_BYTES = 25 * 1024 * 1024;
const POLL_INTERVAL = 500;
const stages = [
  { id: "upload", label: "Uploading", done: "Uploaded" },
  { id: "text", label: "Reading text and structure", done: "Read text and structure" },
  { id: "visuals", label: "Reading figures and scans", done: "Read figures and scans" },
  { id: "save", label: "Saving to your library", done: "Saved to your library" },
] as const;
type Stage = (typeof stages)[number]["id"];
const jobStage: Partial<Record<IngestionJob["status"], Stage>> = {
  queued: "text",
  extracting: "text",
  "rendering-visuals": "visuals",
  "extracting-visuals": "visuals",
  finalizing: "save",
};
type Progress = {
  stage: Stage;
  startedAt: number;
  mode: ExtractionMode;
  sawVisuals?: boolean;
  visualProgress?: IngestionVisualProgress;
};

function UploadSteps({ progress }: { progress: Progress }) {
  const active = stages.findIndex(({ id }) => id === progress.stage);
  const showVisuals =
    progress.sawVisuals || (progress.mode === "hybrid" && progress.stage !== "save");
  const count = progress.visualProgress;
  return (
    <Steps
      startedAt={progress.startedAt}
      steps={stages.flatMap(({ id, label, done }, index) => {
        if (id === "visuals" && !showVisuals) return [];
        return [
          {
            id,
            label: index < active ? done : label,
            state: index < active ? "done" : index === active ? "active" : "next",
            detail:
              id === "visuals" && count ? `${count.completed} of ${count.total} images` : undefined,
          },
        ];
      })}
    />
  );
}

type Row = {
  file: File;
  title: string;
  // A missing job can clear the polling ID without undoing the server's acceptance.
  jobStatus?: "accepted" | "failed" | "cancelled";
  jobId?: string;
  sourceId?: string;
  progress?: Progress;
  message?: string;
  error?: string;
  result?: ReturnType<typeof sourceStatus>;
  eligible?: boolean;
  titlePending?: boolean;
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
  onUse,
}: {
  courses: Course[];
  close: () => void;
  openSource?: (id: string) => void;
  onUse?: (ids: string[]) => void;
}) {
  const { userId } = useWorkspace();
  const [owner] = useState(userId);
  const [changedAccount, setChangedAccount] = useState<string | null>();
  const [rows, setRows] = useState<Row[]>([]);
  const [courseCode, setCourseCode] = useState("");
  const [hybridAvailable, setHybridAvailable] = useState(false);
  const [capabilitiesError, setCapabilitiesError] = useState("");
  const [capabilitiesAttempt, setCapabilitiesAttempt] = useState(0);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [active, setActive] = useState<number>();
  const run = useRef<Run | null>(null);
  const selectedCourse = courses.some((course) => course.code === courseCode) ? courseCode : "";
  const blocked = rows.some((row) => row.jobId);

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
  useEffect(() => () => run.current?.controller.abort(), [userId]);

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
        onClose={close}
        footer={<Button onClick={close}>Close upload</Button>}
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

  function chooseFiles(event: ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(event.target.files ?? [], (file) => ({
      file,
      title: "",
      error: fileProblem(file),
    }));
    if (!chosen.length) return;
    setRows((items) => {
      const saved = items.filter((row) => row.sourceId);
      return [
        ...saved,
        ...chosen.filter(
          ({ file }) =>
            !saved.some(
              (row) =>
                row.file.name === file.name &&
                row.file.size === file.size &&
                row.file.lastModified === file.lastModified,
            ),
        ),
      ];
    });
    event.target.value = "";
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
    async function stillOwner() {
      const account = await uploadAccount(signal);
      if (signal.aborted) return false;
      if (account && account === owner && getWorkspace().userId === owner) return true;
      refresh = false;
      setChangedAccount(account);
      return false;
    }
    try {
      for (const index of indexes) {
        const row = rows[index];
        if (!row || fileProblem(row.file) || signal.aborted) continue;
        setActive(index);
        let { jobId, sourceId } = row;
        let result: Row["result"] = row.result;
        let progress = row.progress;
        let cancelling = row.cancelling === true;
        const mode = hybridAvailable && consent ? "hybrid" : "native-only";
        function showStage(
          stage: Stage,
          reportedMode?: ExtractionMode,
          visualProgress?: IngestionVisualProgress,
        ) {
          progress = {
            stage,
            startedAt: progress?.stage === stage ? progress.startedAt : Date.now(),
            mode: reportedMode ?? progress?.mode ?? mode,
            sawVisuals: progress?.sawVisuals || stage === "visuals" || !!visualProgress,
            visualProgress: visualProgress ?? progress?.visualProgress,
          };
          update(index, { progress, message: undefined });
        }
        update(index, { error: undefined, message: undefined });
        try {
          if (!sourceId) {
            if (!jobId) {
              if (!(await stillOwner()) || current.stop) break;
              progress = undefined;
              showStage("upload");
              const accepted = await uploadDocument(row.file, signal, {
                mode,
                externalVisualConsent: mode === "hybrid",
                courseCode: selectedCourse || undefined,
              });
              signal.throwIfAborted();
              jobId = accepted.jobId;
              showStage("text", accepted.mode);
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
              if (stage)
                showStage(
                  stage,
                  job.mode,
                  "visualProgress" in job ? job.visualProgress : undefined,
                );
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
                  titlePending: !!row.title.trim(),
                  message: "Checking saved source",
                });
                break;
              }
              await pause(signal);
            }
          }

          if (sourceId) {
            if (!result) {
              const { source, readiness } = await requestSource(sourceId, signal);
              signal.throwIfAborted();
              const eligible = canCreateFrom(source, readiness);
              result = sourceStatus({
                generationEligible: eligible,
                readiness,
                status: source.status,
                segmentCount: source.segments.length,
                warningCount: source.warnings.length,
                unresolvedVisualCount: source.ingestion?.unresolvedVisuals.length ?? 0,
              });
              update(index, {
                result,
                eligible,
                message: undefined,
              });
            }
            if ((!row.sourceId || row.titlePending) && row.title.trim()) {
              update(index, { message: "Saving title" });
              await updateSource(sourceId, { title: row.title.trim() });
              signal.throwIfAborted();
              refresh = true;
            }
            update(index, { titlePending: false, message: undefined });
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
                ? result
                  ? "Source saved. Title update failed."
                  : "Could not check saved source"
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
  const queue = rows.flatMap((row, i) => (!row.sourceId && !fileProblem(row.file) ? [i] : []));
  const finished =
    !busy &&
    !blocked &&
    rows.length > 0 &&
    rows.every((row) => row.result || row.error || row.message === "Cancelled");
  const showOptions = !busy && (!finished || rows.some((row) => !row.sourceId));
  const eligible = [
    ...new Set(rows.flatMap((row) => (row.eligible && row.sourceId ? [row.sourceId] : []))),
  ];
  const view = eligible.at(-1) ?? rows.filter((row) => row.sourceId).at(-1)?.sourceId;
  const ready = rows.filter((row) => row.result === "Ready").length;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!blocked && queue.length) void process(queue);
  }

  return (
    <Dialog
      open
      dismissible={!busy}
      title={
        busy
          ? `Uploading ${rows.length} ${rows.length === 1 ? "document" : "documents"}`
          : "Upload documents"
      }
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          {finished && !onUse && eligible.length > 0 && (
            <div className="grid w-full gap-2 pb-2">
              <p className="text-sm font-medium">
                Use {eligible.length === 1 ? "this source" : `these ${eligible.length} sources`}
              </p>
              <CreateFromSources ids={eligible} onCreate={close} />
            </div>
          )}
          {rows.length > 0 && (
            <p role="status" className="mr-auto text-[13px] text-ed-ink-2">
              {ready} of {rows.length} ready
            </p>
          )}
          {busy ? (
            <Button onClick={stop} disabled={stopping}>
              {stopping ? "Cancelling…" : "Cancel uploads"}
            </Button>
          ) : (
            <>
              {view && openSource && <Button onClick={() => openSource(view)}>View source</Button>}
              <Button onClick={close}>{view && !onUse ? "Done" : "Close upload"}</Button>
              {finished && onUse && eligible.length > 0 && (
                <Button variant="primary" onClick={() => onUse(eligible)}>
                  Use {eligible.length === 1 ? "this source" : "these sources"}
                </Button>
              )}
            </>
          )}
          {!busy && queue.length > 0 && (
            <Button variant="primary" type="submit" form="source-upload" disabled={blocked}>
              {rows.some((row) => !row.sourceId && (row.error || row.message === "Cancelled"))
                ? "Retry uploads"
                : "Upload"}
            </Button>
          )}
        </>
      }
    >
      <form id="source-upload" className="grid gap-4" onSubmit={submit}>
        {showOptions && (
          <>
            <TextField
              label="Documents"
              type="file"
              accept=".pdf,.docx,.pptx"
              multiple
              hint="PDF, DOCX or PPTX. Up to 25 MiB per file."
              onChange={chooseFiles}
              disabled={busy || blocked}
            />
            <Select
              label="Course"
              value={selectedCourse}
              onChange={(e) => setCourseCode(e.target.value)}
              disabled={busy || blocked}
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
                disabled={busy || blocked}
                onChange={(event) => setConsent(event.target.checked)}
                label="Read figures and scanned pages. I agree to send images and text from the document to the configured AI service."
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
          </>
        )}
        {rows.length > 0 && (
          <ul className="divide-y divide-ed-line border-y border-ed-line">
            {rows.map((row, i) => (
              <li key={i} className="grid gap-2 py-3">
                <div className="flex justify-between gap-3 text-sm">
                  <strong className="min-w-0 wrap-anywhere">{row.file.name}</strong>
                  {row.result ? (
                    <span className={row.result === "Ready" ? "text-ed-ok" : "text-ed-warn"}>
                      {row.result}
                    </span>
                  ) : (
                    !row.error &&
                    !row.progress &&
                    !row.message && <span className="text-ed-ink-3">Next</span>
                  )}
                </div>
                {!busy && (!row.sourceId || row.titlePending) && !fileProblem(row.file) && (
                  <TextField
                    label="Title (optional)"
                    maxLength={255}
                    value={row.title}
                    onChange={(e) => update(i, { title: e.target.value })}
                    disabled={Boolean(row.jobId)}
                  />
                )}
                {busy && i === active && row.progress && !row.message && (
                  <div aria-live="polite">
                    <UploadSteps progress={row.progress} />
                  </div>
                )}
                {row.message && (
                  <p role="status" className="text-[13px] text-ed-ink-2">
                    {row.message}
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
                {!busy && row.sourceId && (!row.result || row.titlePending) && (
                  <Button compact className="justify-self-start" onClick={() => void process([i])}>
                    {row.result ? "Save title" : "Retry source details"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </form>
    </Dialog>
  );
}
