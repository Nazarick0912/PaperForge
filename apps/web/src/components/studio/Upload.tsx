import {
  createContext,
  useContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronDown, CircleAlert, CircleCheck, LoaderCircle, Plus, Upload, X } from "lucide-react";
import {
  SourceDocumentFormatSchema,
  type IngestionJob,
  type SourceDocumentFormat,
  type SourceRetrieval,
} from "@paperforge/shared";
import { Button, Checkbox, FormatBadge, IconButton, Select } from "./Controls";
import { useLocation, useNavigate } from "react-router";
import { Dialog } from "./Overlays";
import { AddCourse } from "./AddCourse";
import { count } from "./documents";
import { listCourses } from "../../lib/api/courses";
import { getCurrentUser } from "../../lib/api/auth";
import { isApiClientError, outcomeUnknown } from "../../lib/api/errors";
import {
  busyWaitMs,
  requestCapabilities,
  requestJob,
  uploadDocument,
} from "../../lib/api/ingestion";
import { requestSource } from "../../lib/api/sources";
import {
  errorMessage,
  getWorkspace,
  reload,
  useWorkspace,
  useLibrary,
  rememberTextOnly,
} from "../../lib/workspace";
import { canCreateFrom, CreateFromSources } from "./CreateFromSources";
import { contentLabel, readinessHint, readinessLabel } from "./sourceStatus";
import { createDraftUploads, type UploadDraft } from "./draftUploads";

const LIMIT_BYTES = 25 * 1024 * 1024;
const POLL_INTERVAL = 500;
// Doubling from the poll interval, this waits about 24 seconds for the server to come back.
const RETRY_LIMIT = 8;
const MAX_RETRY_DELAY = 4000;
// Reading a long document can take minutes, so a busy server is retried until the user cancels.
const BUSY_INTERVAL = 1000;
const MAX_BUSY_DELAY = 15_000;
const busyMessage = "Waiting for another upload to finish…";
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
  key: string;
  name: string;
  size: number;
  draft?: UploadDraft;
  textOnly?: boolean;
  format?: SourceDocumentFormat;
  title: string;
  problem?: string;
  // A missing job can clear the polling ID without undoing the server's acceptance.
  jobStatus?: "unconfirmed" | "accepted" | "failed" | "cancelled";
  jobId?: string;
  sourceId?: string;
  progress?: string;
  message?: string;
  error?: string;
  result?: Pick<SourceRetrieval, "readiness" | "contentSummary">;
  eligible?: boolean;
  cancelling?: boolean;
};
type Run = {
  background: boolean;
  controller: AbortController;
  // Cancelling still sends requests, so it cannot share the controller above.
  cancel: AbortController;
  // Files not started yet. Removing a file here is what stops it from being sent.
  queue: Row[];
  started: Set<string>;
  // Removing the file that is waiting for a busy server ends its wait.
  wait?: AbortController;
  // Files removed while a retry was on its way. The run drops each one once the server answers.
  removed: Set<string>;
};
type Active = { key: string; position: number; total: number; serverBusy: boolean };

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
function isWaiting(row: Row) {
  return !(row.problem || row.sourceId || row.jobId || row.error || row.message || row.progress);
}
function isTransient(error: unknown) {
  return (
    isApiClientError(error) &&
    (error.kind === "network" || error.status === 502 || error.status === 503)
  );
}
function pause(duration: number, ...signals: AbortSignal[]) {
  return new Promise<void>((resolve) => {
    function done() {
      clearTimeout(timer);
      for (const signal of signals) signal.removeEventListener("abort", done);
      resolve();
    }
    const timer = setTimeout(done, duration);
    for (const signal of signals) signal.addEventListener("abort", done, { once: true });
    if (signals.some((signal) => signal.aborted)) done();
  });
}

type Launch = {
  initialCourse?: string;
  draft?: UploadDraft;
  returnFocus?: RefObject<HTMLElement | null>;
};
const UploadContext = createContext<{
  launch: (launch: Launch) => void;
  subscribe?: ReturnType<typeof createDraftUploads>["subscribe"];
}>({
  launch: () => {
    throw new Error("Uploads require an UploadProvider.");
  },
});
export function useUpload() {
  return useContext(UploadContext).launch;
}
export function useUploadedSources(receive: (id: string) => void, enabled: boolean) {
  const { subscribe } = useContext(UploadContext);
  const { key } = useLocation();
  const { userId } = useWorkspace();
  useLayoutEffect(
    () => (enabled ? subscribe?.(key, userId, receive) : undefined),
    [enabled, subscribe, key, userId, receive],
  );
}

export function UploadProvider({ children }: { children: ReactNode }) {
  const [launch, setLaunch] = useState<Launch>();
  const [drafts] = useState(createDraftUploads);
  const context = useMemo(() => ({ launch: setLaunch, subscribe: drafts.subscribe }), [drafts]);
  return (
    <UploadContext.Provider value={context}>
      {launch && (
        <UploadQueue
          launch={launch}
          deliver={drafts.deliver}
          dismiss={() => setLaunch(undefined)}
        />
      )}
      {children}
    </UploadContext.Provider>
  );
}

function UploadQueue({
  launch,
  deliver,
  dismiss,
}: {
  launch: Launch;
  deliver: ReturnType<typeof createDraftUploads>["deliver"];
  dismiss: () => void;
}) {
  const { courses } = useLibrary("sources");
  const navigate = useNavigate();
  const location = useLocation();
  const [hiddenLaunch, setHiddenLaunch] = useState<Launch>();
  const hidden = hiddenLaunch === launch;
  const inComposer = launch.draft?.key === location.key;
  const [announcement, setAnnouncement] = useState("");
  const { userId } = useWorkspace();
  const [owner] = useState(userId);
  const [changedAccount, setChangedAccount] = useState<"switched" | "signed-out">();
  const pendingFiles = useRef(new Map<string, File>());
  const reopened = useRef(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [courseId, setCourseId] = useState<string>();
  const [courseRemoved, setCourseRemoved] = useState(false);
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
  const [active, setActive] = useState<Active>();
  const [attempted, setAttempted] = useState(false);
  const run = useRef<Run | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const addCourseButton = useRef<HTMLButtonElement>(null);
  const dismissButton = useRef<HTMLButtonElement>(null);
  const statusBar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = statusBar.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() =>
      root.style.setProperty("--ed-upload-height", bar.offsetHeight + "px"),
    );
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--ed-upload-height");
    };
  }, [hidden, userId, changedAccount]);
  const activeRow = useRef<HTMLLIElement>(null);
  const activeKey = active?.key;
  // A remove button goes away with its file, or when that file starts uploading.
  const keepFocus = useCallback((button: HTMLButtonElement) => {
    return () => {
      if (document.activeElement !== button) return;
      const buttons = [
        ...(button.closest("ul")?.querySelectorAll<HTMLElement>("[data-remove]") ?? []),
      ];
      const index = buttons.indexOf(button);
      const next =
        buttons[index + 1] ?? buttons[index - 1] ?? pickerButton.current ?? dismissButton.current;
      next?.focus();
    };
  }, []);
  const readingId = useId();
  const pickerHint = useId();
  const hybridAvailable = capabilities === "visual";
  const selectedCourse = courses.find((course) =>
    courseId === undefined ? course.code === launch.initialCourse : course.id === courseId,
  );
  if (courseId === undefined && selectedCourse) setCourseId(selectedCourse.id);
  const courseNotice =
    courseRemoved && "The course was removed. Files sent after its removal have no course.";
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
  useLayoutEffect(() => () => run.current?.controller.abort(), [userId]);
  // A deferred effect could still warn after the page shows that the run has ended.
  useLayoutEffect(() => {
    if (!busy) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);
  useEffect(() => {
    activeRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeKey, hidden]);
  useLayoutEffect(() => {
    if (attempted) dismissButton.current?.focus({ preventScroll: true });
  }, [attempted, busy, hidden]);

  useLayoutEffect(() => {
    if (changedAccount) pendingFiles.current.clear();
  }, [changedAccount]);
  if (userId !== owner && changedAccount === undefined)
    setChangedAccount(userId ? "switched" : "signed-out");
  if (userId !== owner || changedAccount !== undefined) {
    const signedOut = !userId || changedAccount === "signed-out";
    const pending = rows.filter((row) => !row.sourceId);
    const saved = rows.length - pending.length;
    const accepted = pending.filter((row) => row.jobStatus === "accepted").length;
    const unconfirmed = pending.filter((row) => row.jobStatus === "unconfirmed").length;
    const failed = pending.filter((row) => row.jobStatus === "failed").length;
    const cancelled = pending.filter((row) => row.jobStatus === "cancelled").length;
    const unsent = pending.length - accepted - unconfirmed - failed - cancelled;
    return (
      <Dialog
        open
        title="Upload stopped"
        closeLabel="Dismiss upload dialog"
        onClose={dismiss}
        footer={<Button onClick={dismiss}>Close</Button>}
      >
        <p role="alert">
          {signedOut ? "You signed out." : "You signed in to another account."}
          {saved > 0 && " " + count(saved, "document") + " added to your original library."}
          {unsent > 0 && " " + count(unsent, "file") + " not uploaded."}
          {failed > 0 && " " + count(failed, "file") + " failed."}
          {cancelled > 0 && " " + count(cancelled, "file") + " cancelled."}
          {unconfirmed > 0 && " Upload not confirmed for " + count(unconfirmed, "file") + "."}
        </p>
        {accepted > 0 && (
          <p className="mt-4 text-sm">
            {count(accepted, "file")} uploaded before you{" "}
            {signedOut
              ? "signed out. Sign back in to check your library."
              : "switched accounts. Check the library in your original account."}
          </p>
        )}
      </Dialog>
    );
  }

  function chooseFiles(files: FileList | null) {
    if (stopping || (!busy && blocked) || !files?.length) return;
    const chosen = Array.from(files);
    const seen = new Set(rows.map(({ key }) => key));
    const added: Row[] = [];
    for (const file of chosen) {
      const key = fileKey(file);
      if (seen.has(key)) continue;
      seen.add(key);
      const dot = file.name.lastIndexOf(".");
      const { data: format } = SourceDocumentFormatSchema.safeParse(
        dot < 0 ? undefined : file.name.slice(dot + 1).toLowerCase(),
      );
      const problem = format ? fileProblem(file) : "Choose a PDF, DOCX or PPTX file.";
      if (!problem) pendingFiles.current.set(key, file);
      added.push({
        key,
        name: file.name,
        size: file.size,
        draft: launch.draft,
        format,
        title: fileTitle(file.name),
        problem,
      });
    }
    const current = run.current;
    if (current) {
      current.queue.push(...added.filter((row) => !row.problem));
      recount(current);
    }
    setRows((items) => [...items, ...added]);
  }
  function remove(key: string) {
    const current = run.current;
    // A retry may already be on its way. Aborting it could leave an accepted job running unseen.
    if (current?.started.has(key)) {
      current.removed.add(key);
      setRows((items) =>
        items.map((row) =>
          row.key === key && !row.sourceId && !row.error ? { ...row, message: "Removing…" } : row,
        ),
      );
      return;
    }
    pendingFiles.current.delete(key);
    if (current) {
      if (current.queue[0]?.key === key) current.wait?.abort();
      current.queue = current.queue.filter((row) => row.key !== key);
      recount(current);
    }
    setRows((items) => items.filter((row) => row.key !== key));
  }
  function recount({ started, queue }: Run) {
    const total = started.size + queue.length;
    setActive((value) => value && { ...value, total });
  }
  function update(key: string, patch: Partial<Row>) {
    setRows((items) => items.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  async function process(items: Row[], sendCancel = false) {
    if (run.current || capabilities === "loading") return;
    const current: Run = {
      background: false,
      controller: new AbortController(),
      cancel: new AbortController(),
      queue: [...items],
      started: new Set(),
      removed: new Set(),
    };
    if (sendCancel) current.cancel.abort();
    const { signal } = current.controller;
    const cancelled = current.cancel.signal;
    run.current = current;
    for (const { key, jobId, progress } of items) {
      update(key, {
        error: undefined,
        message: undefined,
        progress: jobId ? progress : undefined,
      });
    }
    setBusy(true);
    setAttempted(true);
    setStopping(sendCancel);

    async function checkOwner() {
      const account = await uploadAccount(signal);
      signal.throwIfAborted();
      if (account && account === owner && getWorkspace().userId === owner) return;
      setChangedAccount(account ? "switched" : "signed-out");
      current.controller.abort();
      signal.throwIfAborted();
    }
    let busyRow: Row | undefined;
    let busyReplies = 0;
    try {
      while (current.queue.length > 0 && !signal.aborted) {
        const row = current.queue[0]!;
        const { key } = row;
        if (row !== busyRow) busyReplies = 0;
        function stopRequested() {
          return cancelled.aborted || current.removed.has(key);
        }
        function drop() {
          pendingFiles.current.delete(key);
          current.started.delete(key);
          current.removed.delete(key);
          recount(current);
          setRows((items) => items.filter((item) => item.key !== key));
          setAnnouncement(row.title + " removed.");
        }
        function start() {
          current.queue.shift();
          current.started.add(key);
        }
        setActive({
          key,
          position: current.started.size + 1,
          total: current.started.size + current.queue.length,
          serverBusy: busyReplies > 0,
        });
        let { jobId, sourceId } = row;
        let cancelling = row.cancelling === true;
        const mode = hybridAvailable && consent ? "hybrid" : "native-only";
        const textOnly = row.jobId || row.sourceId ? row.textOnly : mode === "native-only";
        const visualStage =
          row.format === "pdf"
            ? "Reading page images"
            : row.format === "pptx"
              ? "Reading slide images"
              : stages.visuals;
        function showStage(stage: Stage, detail?: string) {
          if (current.removed.has(key)) return;
          const label = stage === "visuals" ? visualStage : stages[stage];
          update(key, { progress: detail ? label + ", " + detail : label, message: undefined });
        }
        try {
          if (jobId || sourceId) start();
          if (!sourceId) {
            if (!jobId) {
              if (!owner) break;
              await checkOwner();
              if (cancelled.aborted) break;
              const target = courseId
                ? (await listCourses(signal)).find((course) => course.id === courseId)
                : undefined;
              if (signal.aborted || cancelled.aborted) break;
              // The file can be removed, and even added again, during these checks.
              if (current.queue[0] !== row) continue;
              start();
              const file = pendingFiles.current.get(key);
              if (!file) throw new Error("Choose the file again.");
              if (courseId && !target) setCourseRemoved(true);
              // A retry keeps its waiting row, so focus stays on the remove button.
              if (busyReplies === 0) showStage("upload");
              update(key, { jobStatus: "unconfirmed" });
              const accepted = await uploadDocument(file, signal, {
                owner,
                mode,
                externalVisualConsent: mode === "hybrid",
                courseCode: target?.code,
              });
              signal.throwIfAborted();
              jobId = accepted.jobId;
              setActive((value) => value && { ...value, serverBusy: false });
              showStage("text");
              update(key, { jobId, jobStatus: "accepted", textOnly });
            }
            let failures = 0;
            while (!sourceId) {
              signal.throwIfAborted();
              const cancel = stopRequested() && !cancelling;
              let job: IngestionJob;
              try {
                job = await requestJob(jobId, signal, cancel);
                if (job.jobId !== jobId)
                  throw new Error("Received status for a different document.");
                failures = 0;
              } catch (error) {
                signal.throwIfAborted();
                if (isApiClientError(error) && error.status === 404) {
                  // A different account also receives a 404, even for the last file in the queue.
                  await checkOwner();
                  // A restarted server forgets its jobs, so nothing links this one to a saved source.
                  jobId = undefined;
                  void reload();
                  setAnnouncement(row.title + " needs attention. Open uploads to check it.");
                  update(key, {
                    jobId: undefined,
                    progress: undefined,
                    message: "Upload interrupted",
                    cancelling: false,
                    error:
                      "PaperForge may have restarted during this upload. The document may already be saved, so check your library before uploading it again.",
                  });
                  break;
                }
                // The user may have cancelled while this check was in flight. Still tell the server.
                if (stopRequested() && !cancel && !cancelling) continue;
                if (cancelled.aborted || !isTransient(error) || failures === RETRY_LIMIT)
                  throw error;
                update(key, { message: "Connection lost. Trying again" });
                const delay = Math.min(POLL_INTERVAL * 2 ** failures++, MAX_RETRY_DELAY);
                await pause(delay, signal, cancelled);
                continue;
              }
              signal.throwIfAborted();
              if (cancel) {
                cancelling = true;
                update(key, { cancelling: true });
              }
              const stage = jobStage[job.status];
              const images = "visualProgress" in job && job.visualProgress;
              if (stage)
                showStage(stage, images ? `${images.completed} of ${images.total}` : undefined);
              if (job.status === "cancelling") update(key, { message: "Cancelling" });
              if (job.status === "failed" || job.status === "cancelled") {
                jobId = undefined;
                if (current.removed.has(key)) {
                  drop();
                  break;
                }
                setAnnouncement(
                  row.title + (job.status === "failed" ? " could not be read." : " cancelled."),
                );
                update(key, {
                  jobStatus: job.status,
                  jobId: undefined,
                  progress: undefined,
                  message: job.status === "failed" ? "Could not read document" : "Cancelled",
                  cancelling: false,
                  error:
                    job.status === "failed"
                      ? job.failure.message
                      : cancelling || cancelled.aborted
                        ? undefined
                        : "This upload stopped before the document was saved. Upload it again.",
                });
                break;
              }
              if (job.status === "completed") {
                sourceId = job.sourceId;
                pendingFiles.current.delete(key);
                if (getWorkspace().userId === owner) {
                  if (textOnly) rememberTextOnly(sourceId);
                  void reload();
                }
                update(key, {
                  sourceId,
                  jobId: undefined,
                  progress: undefined,
                  cancelling: false,
                  message: "Checking saved source",
                });
                break;
              }
              await pause(POLL_INTERVAL, signal);
            }
          }

          if (sourceId && !row.result) {
            const { source, readiness, contentSummary } = await requestSource(sourceId, signal);
            signal.throwIfAborted();
            const eligible = canCreateFrom(source, readiness);
            if (getWorkspace().userId !== owner) break;
            if (eligible && current.background) deliver(row.draft, owner, sourceId);
            setAnnouncement(row.title + " added. " + readinessLabel(readiness) + ".");
            update(key, {
              draft: current.background ? undefined : row.draft,
              result: { readiness, contentSummary },
              eligible,
              message: undefined,
            });
          }
        } catch (e) {
          if (signal.aborted) break;
          if (!current.started.has(key)) {
            if (current.queue[0] !== row) continue;
            start();
          }
          if (!jobId && !sourceId && isApiClientError(e) && e.status === 412) {
            update(key, { progress: undefined, jobStatus: row.jobStatus });
            setChangedAccount("switched");
            break;
          }
          if (current.removed.has(key) && !jobId && !sourceId && !outcomeUnknown(e)) {
            drop();
            if (cancelled.aborted) break;
            continue;
          }
          const busyWait = jobId || sourceId ? undefined : busyWaitMs(e);
          if (busyWait !== undefined) {
            // The server refused before accepting the file, so it is still first in the queue.
            busyRow = row;
            current.started.delete(key);
            current.queue.unshift(row);
            update(key, { progress: undefined, jobStatus: row.jobStatus });
            setActive((value) => value && { ...value, serverBusy: true });
            if (busyReplies === 0)
              setAnnouncement(row.title + " is waiting for another upload to finish.");
            const backoff = Math.min(BUSY_INTERVAL * 2 ** busyReplies++, MAX_BUSY_DELAY);
            current.wait = new AbortController();
            await pause(Math.max(busyWait, backoff), signal, cancelled, current.wait.signal);
            if (cancelled.aborted) break;
            continue;
          }
          setAnnouncement(row.title + " needs attention. Open uploads to check it.");
          let error = errorMessage(e);
          if (isApiClientError(e) && (e.status === 401 || (e.status === 404 && sourceId))) {
            try {
              await checkOwner();
            } catch (checkError) {
              if (signal.aborted) break;
              error = errorMessage(checkError);
            }
          }
          const unknownJob = jobId && !sourceId;
          update(key, {
            message: unknownJob
              ? "Could not check progress"
              : sourceId
                ? "Could not check saved source"
                : "Upload failed",
            error,
            ...(unknownJob ? {} : { jobId: undefined, cancelling: false }),
          });
          if (unknownJob) break;
        }
        if (cancelled.aborted) break;
      }
    } finally {
      if (run.current === current) {
        run.current = null;
        setActive(undefined);
        setBusy(false);
        setStopping(false);
      }
    }
  }

  function stop() {
    if (!run.current) return;
    run.current.cancel.abort();
    setStopping(true);
  }
  const queue = rows.filter((row) => !row.sourceId && !row.problem);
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
  const interrupted = rows.filter(
    (row) => row.jobStatus === "accepted" && !row.jobId && !row.sourceId,
  ).length;
  const failedCount = unsavedCount - interrupted;
  const needsCheck = rows.filter((row) => row.result?.readiness?.state === "needs-check").length;
  const unusable = rows.filter((row) => row.result?.readiness?.state === "unusable").length;
  const warnings = [
    needsCheck ? needsCheck + (needsCheck === 1 ? " needs a check" : " need a check") : "",
    unusable ? unusable + " can't be used" : "",
  ]
    .filter(Boolean)
    .join(", ");
  const finishedSummary = [
    savedCount ? count(savedCount, "document") + " added." : !interrupted && "No documents added.",
    warnings && warnings + ".",
    failedCount ? failedCount + " couldn't be added." : "",
    interrupted ? interrupted + " may already be saved. Check your library." : "",
  ]
    .filter(Boolean)
    .join(" ");
  const position =
    active && active.total > 0
      ? Math.min(active.position, active.total) + " of " + active.total
      : undefined;
  const retry = rows.some((row) => !row.sourceId && (row.error || row.message === "Cancelled"));
  function closeCourseForm() {
    setAddingCourse(false);
    addCourseButton.current?.focus();
  }
  function chooseCourse(id: string) {
    setCourseId(id);
    setCourseRemoved(false);
  }

  function attachFinished() {
    for (const row of rows) {
      if (row.eligible && row.sourceId && row.draft) {
        deliver(row.draft, owner, row.sourceId);
        update(row.key, { draft: undefined });
      }
    }
  }
  function close() {
    if (reopened.current) {
      window.setTimeout(() => {
        const target =
          statusBar.current?.querySelector("button") ??
          document.querySelector<HTMLElement>("[data-upload-trigger]") ??
          document.querySelector<HTMLElement>("main h1") ??
          document.querySelector<HTMLElement>("main#ed-main");
        if (target?.tagName === "H1") target.tabIndex = -1;
        target?.focus({ preventScroll: true });
      }, 0);
    }
    if (!run.current) return dismiss();
    run.current.background = true;
    attachFinished();
    setHiddenLaunch(launch);
  }
  function openSource(id: string) {
    const params = new URLSearchParams(location.pathname === "/sources" ? location.search : "");
    params.set("open", id);
    dismiss();
    void navigate("/sources?" + params);
  }

  if (hidden) {
    const reopen = () => {
      reopened.current = true;
      setHiddenLaunch(undefined);
    };
    return (
      <div
        ref={statusBar}
        className="ed-root ed-upload-status flex items-center justify-center gap-1 border-b border-ed-line bg-ed-accent-soft px-3 text-[13px] text-ed-accent print:hidden"
      >
        <span role="status" className="sr-only">
          {announcement}
        </span>
        {busy ? (
          <Button compact variant="ghost" className="min-h-11 text-ed-accent" onClick={reopen}>
            <LoaderCircle aria-hidden className="motion-safe:animate-spin" />
            {stopping
              ? "Cancelling uploads"
              : active?.serverBusy
                ? busyMessage
                : position
                  ? "Reading " + position + (active?.total === 1 ? " document" : " documents")
                  : "Uploading documents"}
          </Button>
        ) : (
          <>
            {unsavedCount || warnings ? (
              <CircleAlert aria-hidden size={16} className="shrink-0" />
            ) : (
              <CircleCheck aria-hidden size={16} className="shrink-0" />
            )}
            <span className="py-2 pl-1 font-medium text-ed-ink">
              {blocked ? "Could not check progress. Check uploads." : finishedSummary}{" "}
              {courseNotice}
            </span>
            <Button compact variant="ghost" className="min-h-11 text-ed-accent" onClick={reopen}>
              Open
            </Button>
            <Button compact variant="ghost" className="min-h-11" onClick={dismiss}>
              Dismiss
            </Button>
          </>
        )}
      </div>
    );
  }
  const disclosure =
    hybridAvailable && consent
      ? "Images and text from your documents are sent to the AI service so it can read and summarise them."
      : "Text only. Nothing is sent to the AI service during upload.";
  return (
    <Dialog
      open
      returnFocus={inComposer ? launch.returnFocus : undefined}
      className="w-[min(600px,calc(100vw-24px))] max-sm:m-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-full max-sm:rounded-none"
      closeLabel="Dismiss upload dialog"
      title={busy ? "Uploading documents" : "Upload documents"}
      onClose={close}
      footer={
        <>
          {!busy && !blocked && (queue.length > 0 || !finished) && (
            <>
              {hybridAvailable && (
                <div className="grid w-full gap-2 pb-1 text-[13px] text-ed-ink-2">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span>{disclosure}</span>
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
                <p className="w-full text-[13px] text-ed-ink-2">{disclosure}</p>
              )}
            </>
          )}
          {finished && !inComposer && eligible.length > 0 && (
            <div className="grid w-full gap-2 pb-2">
              <p className="text-sm font-medium">
                Use {eligible.length === 1 ? "this source" : `these ${eligible.length} sources`}
              </p>
              <CreateFromSources ids={eligible} onCreate={dismiss} />
            </div>
          )}
          {(busy || rows.length > 0) && (
            <p
              role="status"
              className={
                "mr-auto text-[13px] text-ed-ink-2 tabular-nums" +
                (busy ? " max-sm:basis-full" : "")
              }
            >
              {busy && position
                ? "Document " + position
                : finished
                  ? finishedSummary
                  : count(rows.length, "file")}
            </p>
          )}
          {busy ? (
            <>
              <Button compact variant="ghost" onClick={stop} disabled={stopping}>
                {stopping ? "Cancelling…" : "Cancel uploads"}
              </Button>
              <Button
                compact
                ref={dismissButton}
                className="border-ed-accent bg-ed-accent-soft text-ed-accent"
                onClick={close}
              >
                Continue in background
              </Button>
            </>
          ) : (
            <>
              {view && !inComposer && <Button onClick={() => openSource(view)}>View source</Button>}
              <Button ref={dismissButton} onClick={close}>
                {attempted ? "Close" : "Cancel"}
              </Button>
              {finished &&
                inComposer &&
                rows.some((row) => row.eligible && row.draft === launch.draft) && (
                  <Button
                    variant="primary"
                    onClick={() => {
                      attachFinished();
                      dismiss();
                    }}
                  >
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
        <span role="status" className="sr-only">
          {announcement}
        </span>
        {courseNotice && (
          <p role="status" className="text-sm text-ed-warn">
            {courseNotice}
          </p>
        )}
        {busy && (
          <p className="text-sm text-ed-ink-2">
            You can keep working. Long documents take a few minutes.
          </p>
        )}
        {!stopping && (busy || !blocked) && (
          <>
            {busy && (
              <p className="text-[13px] text-ed-ink-2">
                New files join this queue immediately. {disclosure}
              </p>
            )}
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
            {rows.map((row) => {
              const status = row.result && readinessLabel(row.result.readiness);
              const reason = readinessHint(row.result?.readiness, hybridAvailable && row.textOnly);
              const length = contentLabel(row.result?.contentSummary);
              return (
                <li
                  key={row.key}
                  ref={row.key === activeKey ? activeRow : undefined}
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
                      <p className="text-sm font-medium wrap-anywhere" title={row.name}>
                        {row.title}
                      </p>
                      <p className="text-xs text-ed-ink-3">{length ?? fileSize(row.size)}</p>
                    </div>
                    {(row.problem || isWaiting(row) || (!busy && !blocked && !row.sourceId)) && (
                      <IconButton
                        compact
                        data-remove
                        ref={keepFocus}
                        label={`Remove ${row.title}`}
                        onClick={() => remove(row.key)}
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
                  {isWaiting(row) && (
                    <p className="col-start-2 mt-1 text-[13px] text-ed-ink-3">
                      {active?.serverBusy && row.key === activeKey ? busyMessage : "Waiting"}
                    </p>
                  )}
                  {busy && row.key === activeKey && row.progress && !row.message && (
                    <p className="col-start-2 mt-1 flex items-center gap-2 text-[13px] font-medium text-ed-accent">
                      <span className="size-1.5 shrink-0 rounded-full bg-current motion-safe:animate-pulse" />
                      {row.progress}
                    </p>
                  )}
                  {row.message && (
                    <p className="col-start-2 mt-1 text-[13px] text-ed-ink-2">{row.message}</p>
                  )}
                  {(row.error || row.problem) && (
                    <p role="alert" className="col-start-2 mt-1 text-[13px] text-ed-danger">
                      {row.problem ?? row.error}
                    </p>
                  )}
                  {!busy && row.jobId && !row.sourceId && (
                    <div className="col-start-2 mt-2 flex flex-wrap gap-2">
                      <Button compact onClick={() => void process([row])}>
                        Retry progress
                      </Button>
                      {!row.cancelling && (
                        <Button compact onClick={() => void process([row], true)}>
                          Cancel this upload
                        </Button>
                      )}
                    </div>
                  )}
                  {!busy && row.sourceId && !row.result && (
                    <Button
                      compact
                      className="col-start-2 mt-2 justify-self-start"
                      onClick={() => void process([row])}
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
                  value={selectedCourse?.code ?? ""}
                  onChange={(event) =>
                    chooseCourse(
                      courses.find((course) => course.code === event.target.value)?.id ?? "",
                    )
                  }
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
                  chooseCourse(course.id);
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
