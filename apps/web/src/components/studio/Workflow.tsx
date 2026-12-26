import { Steps, type ProgressReporter, type ProgressStep } from "./Steps";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Check,
  ChevronDown,
  Download,
  CircleAlert,
  Save,
  ChevronLeft,
  Redo2,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react";
import { exportFilename } from "@paperforge/shared";
import { Link, useLocation } from "react-router";
import { AddCourse } from "./AddCourse";
import { contentLabel, sourceStatus } from "./sourceStatus";
import { count, moduleIcons } from "./documents";
import {
  refreshForExport,
  outstanding,
  issueSearch,
  type Issue as Outstanding,
  useLibrary,
  sourceTitle,
  canUseForTeaching,
  errorMessage,
} from "../../lib/workspace";
import type { Doc, Source } from "../../lib/workspace";
import { useWorkspace } from "../../lib/workspace";
import { dismiss, useNotices } from "../../lib/workspace/notifications";
import { Button, IconButton, FormatBadge, TextField } from "./Controls";
import { Dialog, Menu, Popover } from "./Overlays";
import { InlineText } from "./RichText";

const noticeTones = {
  undo: { Icon: RotateCcw, chip: "bg-ed-accent-soft text-ed-accent", bar: "bg-ed-accent/45" },
  warn: { Icon: CircleAlert, chip: "bg-ed-warn-soft text-ed-warn", bar: "bg-ed-warn/45" },
  info: { Icon: Check, chip: "bg-ed-ok-soft text-ed-ok", bar: "bg-ed-ok/45" },
};

function Notice({ notice }: { notice: ReturnType<typeof useNotices>[number] }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const remaining = useRef(notice.duration);
  const { Icon, chip, bar } = noticeTones[notice.tone];

  useLayoutEffect(() => {
    if (paused) return;
    const started = performance.now();
    const timeout = setTimeout(() => dismiss(notice), remaining.current);
    return () => {
      clearTimeout(timeout);
      remaining.current = Math.max(0, remaining.current - (performance.now() - started));
    };
  }, [notice, paused]);

  return (
    <div
      role="status"
      className="ed-toast pointer-events-auto relative flex w-full items-center gap-2.5 overflow-hidden rounded-xl border border-ed-line-strong bg-ed-surface px-2.5 py-1.5 text-ed-ink shadow-ed-toast sm:w-auto sm:max-w-[380px]"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <span
        aria-hidden="true"
        className={"grid size-7 shrink-0 place-items-center rounded-full " + chip}
      >
        <Icon size={16} />
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="mr-auto min-w-0 wrap-anywhere">{notice.message}</span>
        {notice.action && (
          <button
            type="button"
            className="min-h-11 shrink-0 rounded-lg bg-ed-accent-soft px-2.5 py-1 text-[13px] font-semibold text-ed-accent transition-colors hover:bg-ed-accent hover:text-white sm:min-h-8"
            onClick={() => {
              dismiss(notice);
              notice.action?.();
            }}
          >
            {notice.label}
          </button>
        )}
      </div>
      <IconButton
        compact
        label="Dismiss"
        className="text-ed-ink-3 hover:text-ed-ink"
        onClick={() => dismiss(notice)}
      >
        <X />
      </IconButton>
      <div
        aria-hidden="true"
        className={
          "ed-toast-countdown pointer-events-none absolute inset-x-0 bottom-0 h-0.5 origin-left " +
          bar
        }
        style={{
          animationDuration: notice.duration + "ms",
          animationPlayState: paused ? "paused" : "running",
        }}
      />
    </div>
  );
}
export function Toaster({ children }: { children?: ReactNode }) {
  const notices = useNotices();
  return (
    <div className="pointer-events-none ed-toaster fixed z-[275] grid gap-2 print:invisible">
      {children}
      {notices.map((notice) => (
        <Notice key={notice.id} notice={notice} />
      ))}
    </div>
  );
}
export function DocThumb({
  width = 794,
  height = 1123,
  children,
  className = "",
}: {
  width?: number;
  height?: number;
  children: ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    function scale() {
      if (el) el.style.setProperty("--scale", String(el.getBoundingClientRect().width / width));
    }
    scale();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(scale);
    observer.observe(el);
    return () => observer.disconnect();
  }, [width]);
  return (
    <div
      ref={box}
      inert
      aria-hidden="true"
      style={{ aspectRatio: width + "/" + height }}
      className={
        "relative overflow-hidden rounded-ed-paper bg-ed-surface shadow-ed-paper " + className
      }
    >
      <div
        style={{ width, height, transform: "scale(var(--scale,0))" }}
        className="pointer-events-none absolute top-0 left-0 origin-top-left overflow-hidden text-left font-normal text-ed-ink"
      >
        {children}
      </div>
    </div>
  );
}
export function SourcePicker({
  value,
  onChange,
  sources,
  single = false,
  label = "Sources",
  onUpload,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  sources?: Source[];
  onUpload?: () => void;
  single?: boolean;
  label?: string;
}) {
  const workspace = useLibrary("sources");
  const [query, setQuery] = useState("");
  const available = (sources ?? workspace.sources).filter(canUseForTeaching);
  const results = available.filter((s) =>
    [s.title, s.fileName, s.courseCode, s.category]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 font-medium">{label}</legend>
      {available.length > 0 && (
        <TextField
          aria-label={"Search " + label}
          type="search"
          placeholder="Search by title, course or category"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="mt-2 max-h-64 divide-y divide-ed-line overflow-auto overscroll-contain">
        {results.map((source) => {
          const checked = value.includes(source.id);
          return (
            <label
              key={source.id}
              className="flex min-h-14 cursor-pointer items-center gap-3 px-2 py-2.5 hover:bg-ed-canvas has-checked:bg-ed-accent-soft has-disabled:cursor-not-allowed"
            >
              <input
                type="checkbox"
                className="size-4 shrink-0"
                checked={checked}
                onChange={() =>
                  onChange(
                    checked
                      ? value.filter((id) => id !== source.id)
                      : single
                        ? [source.id]
                        : [...value, source.id],
                  )
                }
              />
              <FormatBadge format={source.format} />
              <span className="min-w-0">
                <span className="block leading-snug font-medium wrap-anywhere">
                  {sourceTitle(source)}
                </span>
                <Metadata
                  className="text-[13px] text-ed-ink-2"
                  items={[
                    source.courseCode,
                    contentLabel(source.contentSummary),
                    sourceStatus(source),
                  ]}
                />
              </span>
            </label>
          );
        })}
        {workspace.status === "error" && (
          <p role="alert">
            {workspace.error} <Button onClick={workspace.reload}>Retry</Button>
          </p>
        )}
        {workspace.status === "loading" && <p role="status">Loading sources…</p>}
        {workspace.status === "ready" && !results.length && (
          <div className="space-y-3 py-3">
            <p className="text-ed-ink-2">
              {available.length ? "No matching sources" : "No sources with selectable text yet."}
            </p>
            {!available.length && onUpload && (
              <Button variant="primary" onClick={onUpload}>
                Upload document
              </Button>
            )}
          </div>
        )}
      </div>
    </fieldset>
  );
}
export function GenerationProgress<T>({
  title,
  returnFocus,
  run,
  onComplete,
  onCancel,
  onError,
  fallback,
  steps = [{ id: "request", label: title, state: "active" }],
  sources,
  preview,
  delay = false,
}: {
  title: string;
  returnFocus?: RefObject<HTMLElement | null>;
  run: (signal: AbortSignal, progress: ProgressReporter) => Promise<T>;
  onComplete: (value: T) => void;
  onCancel: () => void;
  onError?: (message: string) => void;
  /** Another way to finish the job, offered ahead of Retry after this failure. */
  fallback?: (error: unknown) => { label: string; onSelect: () => void } | undefined;
  steps?: readonly ProgressStep[];
  sources?: string[];
  preview?: ReactNode;
  delay?: boolean;
}) {
  const [failure, setFailure] = useState<{ cause: unknown }>();
  const [visible, show] = useState(!delay);
  const [attempt, setAttempt] = useState(0);
  const [startedAt, setStartedAt] = useState(Date.now);
  const [working, setWorking] = useState("");
  const [saving, setSaving] = useState("");
  const current = useRef<AbortController | null>(null);
  const start = useEffectEvent(run);
  const complete = useEffectEvent(onComplete);
  const fail = useEffectEvent((cause: unknown) => {
    setFailure({ cause });
    onError?.(errorMessage(cause));
  });
  useEffect(() => {
    if (!delay) return;
    const timer = window.setTimeout(() => show(true), 300);
    return () => window.clearTimeout(timer);
  }, [delay]);
  useEffect(() => {
    const controller = (current.current = new AbortController());
    const { signal } = controller;
    let settled = false;
    // Defer dispatch until StrictMode has cleaned up its probe mount.
    void Promise.resolve().then(async () => {
      if (signal.aborted) return;
      try {
        function report(update: (label: string) => void) {
          return (label: string) => {
            if (signal.aborted) return;
            update(label);
            setStartedAt(Date.now());
          };
        }
        const result = await start(signal, {
          working: report(setWorking),
          saving: report(setSaving),
        });
        if (!signal.aborted) complete(result);
      } catch (e) {
        if (!signal.aborted) fail(e);
      } finally {
        settled = true;
      }
    });
    return () => {
      // Retry reuses the same draft. Only explicit Cancel should discard a failed attempt.
      if (!settled) controller.abort();
    };
  }, [attempt]);
  function cancel() {
    current.current?.abort();
    onCancel();
  }
  const error = failure && errorMessage(failure.cause);
  const other = failure && fallback?.(failure.cause);
  if (!visible && !error) return null;
  const progress: readonly ProgressStep[] = saving
    ? [
        ...steps
          .filter((step) => step.state !== "next")
          .map((step) => ({ ...step, state: "done" as const })),
        { id: "save", label: saving, state: "active" },
      ]
    : working
      ? steps.map((step) => (step.state === "active" ? { ...step, label: working } : step))
      : steps;
  const active = progress.find((step) => step.state === "active");
  return (
    <Dialog
      open
      returnFocus={returnFocus}
      title={title}
      className={preview ? "sm:w-[min(40rem,calc(100vw-24px))]" : ""}
      dismissible={false}
      onClose={cancel}
      footer={
        <>
          <Button onClick={cancel}>Cancel</Button>
          {error && (
            <Button
              variant={other ? "secondary" : "primary"}
              onClick={() => {
                setFailure(undefined);
                setWorking("");
                show(true);
                setStartedAt(Date.now());
                setAttempt((n) => n + 1);
              }}
            >
              {saving ? "Try again" : "Retry"}
            </Button>
          )}
          {other && (
            <Button variant="primary" onClick={other.onSelect}>
              {other.label}
            </Button>
          )}
        </>
      }
    >
      <div className={preview ? "grid items-center gap-6 sm:grid-cols-[minmax(0,1fr)_12rem]" : ""}>
        <div className="min-w-0 space-y-4">
          <span role="status" className="sr-only">
            {!error && active?.label}
          </span>
          <Steps
            steps={
              error
                ? progress.map((step) => (step === active ? { ...step, state: "failed" } : step))
                : progress
            }
            startedAt={startedAt}
          />
          {error ? (
            <p role="alert" className="text-sm text-ed-danger wrap-anywhere">
              {error}
            </p>
          ) : (
            !!sources?.length && (
              <p
                className="line-clamp-3 text-[13px] text-ed-ink-2 wrap-anywhere"
                title={sources.join(", ")}
              >
                Using {sources.join(", ")}
              </p>
            )
          )}
        </div>
        {preview && (
          <div aria-hidden="true" className="hidden rounded-ed-control bg-ed-desk p-4 sm:block">
            {preview}
          </div>
        )}
      </div>
    </Dialog>
  );
}
function useIssues(doc?: Doc) {
  const state = useWorkspace();
  if (!doc) return [];
  return outstanding(doc, state.reviews);
}
function IssueLinks({ doc, items, close }: { doc: Doc; items: Outstanding[]; close: () => void }) {
  const { state } = useLocation();
  return (
    <>
      {items.map((item, index) => (
        <Link
          to={{ search: issueSearch(doc, item) }}
          replace
          state={state}
          key={index}
          className="block w-full min-h-11 sm:min-h-8 py-1.5 text-left underline decoration-current/40 underline-offset-4 hover:decoration-current"
          onClick={close}
        >
          <Metadata
            items={(item.field === "rewrite"
              ? item.text + " This shows the original."
              : item.text + "."
            ).split("\u00a0· ")}
          />
        </Link>
      ))}
    </>
  );
}

export function RewriteNotice({ doc, close }: { doc: Doc; close?: () => void }) {
  const waiting = useIssues(doc).filter((item) => item.field === "rewrite");
  if (!waiting.length) return null;
  return (
    <div
      role="note"
      className="max-h-[20dvh] shrink-0 overflow-auto bg-ed-warn-soft px-3 text-[13px] text-ed-ink-2 print:hidden"
    >
      <IssueLinks doc={doc} items={waiting} close={close ?? (() => {})} />
    </div>
  );
}

export function EditorBar({
  doc,
  onStatus,
  onCourseChange,
  saving,
  saveError,
  onTitleChange,
  onBack,
  dirty,
  pending,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onSave,
  onExport,
  children,
  exportDisabled,
}: {
  doc: Doc;
  onCourseChange: (code: string) => void;
  saving: boolean;
  saveError?: string | null;
  onStatus: (value: "draft" | "ready") => void;
  onTitleChange: (title: string) => void;
  onBack: () => void;
  dirty: boolean;
  pending: number;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => Promise<boolean>;
  onExport: () => void;
  children?: ReactNode;
  exportDisabled?: boolean;
}) {
  const items = useIssues(doc);
  const { state } = useLocation();
  const { courses } = useLibrary();
  const { issues, rewrites } = useWorkspace();
  const first = issues[doc.id];
  const waiting = items.find((item) => item.field === "rewrite");
  const reviewLabel = pending === 1 ? "1 suggestion to review" : pending + " suggestions to review";
  const status = doc.status;
  const unfinished = items.filter((item) => item.field !== "rewrite");
  const Icon = moduleIcons[doc.kind];
  const [adding, setAdding] = useState(false);
  return (
    <header className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] shrink-0 items-center border-b sm:flex sm:flex-wrap border-ed-line bg-ed-surface px-1 py-1 sm:py-2 sm:gap-2 sm:px-4 print:hidden">
      <IconButton label="Back" onClick={onBack}>
        <ChevronLeft />
      </IconButton>
      <div className="min-w-0 flex-1 max-sm:contents [&_input]:text-ellipsis">
        <div className="flex items-center gap-1 min-w-0 text-base leading-5 font-semibold max-sm:col-span-2 max-sm:pr-2">
          <Icon aria-hidden size={16} className="shrink-0 text-ed-ink-3" />
          <InlineText
            label="Document title"
            value={doc.title}
            placeholder="Untitled"
            onChange={onTitleChange}
          />
        </div>
        <div
          className={
            "flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-ed-ink-3 " +
            (unfinished.length || waiting || saveError
              ? "max-sm:contents"
              : "max-sm:col-span-2 max-sm:row-start-2")
          }
        >
          <div className="flex min-w-0 items-center gap-1.5 max-sm:col-span-2 max-sm:row-start-2 max-sm:pl-2">
            <Menu
              label="Document status"
              trigger={
                <button
                  type="button"
                  className="inline-flex items-center gap-0.5 rounded-sm font-medium hover:bg-ed-sunken aria-expanded:bg-ed-sunken"
                  aria-label={status === "ready" ? "Ready to export" : "Draft"}
                  title="Change document status"
                >
                  <span className={status === "ready" ? "text-ed-accent" : "text-ed-ink-2"}>
                    {status === "ready" ? (
                      <>
                        Ready<span className="max-sm:hidden"> to export</span>
                      </>
                    ) : (
                      "Draft"
                    )}
                  </span>
                  <ChevronDown size={13} />
                </button>
              }
              items={(
                [
                  { value: "draft", label: "Draft" },
                  { value: "ready", label: "Ready to export" },
                ] as const
              ).map(({ value, label }) => ({
                label,
                disabled: value === "ready" && items.length > 0,
                icon: status === value ? <Check /> : <span className="size-4" />,
                onSelect: () => onStatus(value),
              }))}
            />
            <select
              aria-label="Course"
              className="min-w-0 max-w-28 truncate"
              value={doc.courseCode}
              onChange={(e) =>
                e.target.selectedIndex === e.target.options.length - 1
                  ? setAdding(true)
                  : onCourseChange(e.target.value)
              }
            >
              <option value="">No course</option>
              {Array.from(new Set([...courses.map((c) => c.code), doc.courseCode]))
                .filter(Boolean)
                .map((code) => (
                  <option key={code}>{code}</option>
                ))}
              <option value="__add_course__">Add course</option>
            </select>
            {adding && (
              <Dialog open title="Add course" onClose={() => setAdding(false)}>
                <AddCourse
                  compact
                  onCancel={() => setAdding(false)}
                  onAdded={(course) => {
                    onCourseChange(course.code);
                    setAdding(false);
                  }}
                />
              </Dialog>
            )}
          </div>
          <div className="flex items-center gap-x-2 flex-wrap max-sm:col-span-full max-sm:row-start-3 max-sm:px-2 max-sm:min-h-9">
            {unfinished.length > 0 && (
              <Popover
                label="To finish"
                className="w-80"
                trigger={
                  <button
                    type="button"
                    className="inline-flex min-h-9 sm:min-h-7 items-center gap-1 rounded-sm px-1 font-medium text-ed-warn hover:bg-ed-warn-soft aria-expanded:bg-ed-warn-soft"
                  >
                    <CircleAlert size={14} />
                    {unfinished.length} to finish
                  </button>
                }
              >
                {(close) => <IssueLinks doc={doc} items={unfinished} close={close} />}
              </Popover>
            )}
            <span role="status" className="flex flex-wrap items-center gap-x-1.5">
              {saving ? (
                "Saving"
              ) : saveError ? (
                <>
                  <span>Could not save</span>{" "}
                  <button className="underline" onClick={() => void onSave()}>
                    Retry
                  </button>
                </>
              ) : rewrites[doc.id] ? (
                "Rewriting"
              ) : dirty ? (
                <>
                  <span className="sm:hidden">Unsaved</span>
                  <span className="max-sm:hidden">Unsaved changes</span>
                </>
              ) : pending ? null : (
                "Saved"
              )}
              {waiting && (
                <Link
                  replace
                  state={state}
                  to={{ search: issueSearch(doc, waiting) }}
                  aria-label={reviewLabel}
                  className="rounded-sm font-medium text-ed-accent underline underline-offset-2"
                >
                  <span className="sm:hidden">{pending} to review</span>
                  <span className="max-sm:hidden">{reviewLabel}</span>
                </Link>
              )}
            </span>
          </div>
        </div>
      </div>
      <div
        className={
          "flex items-center max-sm:row-start-2 " +
          (children ? "max-sm:col-start-3" : "max-sm:col-start-4 max-sm:justify-end")
        }
      >
        <IconButton label="Undo" disabled={!canUndo} onClick={onUndo}>
          <Undo2 />
        </IconButton>
        <IconButton label="Redo" disabled={!canRedo} onClick={onRedo}>
          <Redo2 />
        </IconButton>
      </div>
      {children && <div className="flex items-center justify-center sm:gap-1">{children}</div>}
      <div className="ml-auto flex gap-1 max-sm:col-start-4 max-sm:row-start-1 sm:gap-1.5">
        <Button
          variant={dirty ? "secondary" : "ghost"}
          title="Save"
          aria-label="Save"
          className="enabled:border-ed-accent enabled:bg-ed-accent-soft enabled:text-ed-accent disabled:opacity-40 max-sm:w-11 max-sm:p-0"
          onClick={() => void onSave()}
          disabled={!dirty || saving}
        >
          <Save className="sm:hidden" />
          <span className="max-sm:hidden">Save</span>
        </Button>
        <Button
          variant="primary"
          title="Export"
          aria-label="Export"
          className="max-sm:w-11 max-sm:p-0"
          disabled={exportDisabled}
          onClick={onExport}
        >
          <Download className="sm:hidden" />
          <span className="max-sm:hidden">Export</span>
        </Button>
      </div>
      {saveError && (
        <div
          role="alert"
          aria-live="polite"
          className="col-span-full w-full max-h-[20dvh] overflow-auto bg-ed-warn-soft px-4 py-1 text-sm text-ed-warn wrap-anywhere"
        >
          {first ? <IssueLinks doc={doc} items={[first]} close={() => {}} /> : saveError}
        </div>
      )}
    </header>
  );
}
type Format<T extends string> = {
  id: T;
  label: string;
  filename: string;
  count?: number;
  unit?: string;
  hint?: string;
};
export function pdfFormats(title: string, questions: number) {
  const formats = [
    { id: "questionPaper", label: "Question paper PDF" },
    { id: "markingScheme", label: "Marking scheme PDF" },
  ] as const;
  return formats.map(({ id, label }) => ({
    id,
    label,
    filename: exportFilename(title, id),
    count: questions,
    unit: "question",
  }));
}
type ExportProps<T extends string> = {
  doc?: Doc;
  open: boolean;
  onClose: () => void;
  initialFormat?: T;
  formats: readonly Format<T>[];
  onSelect?: (id: T) => void;
  onRefresh?: () => void;
  disabled?: boolean;
  previewFailure?: { message: string; retry: () => void };
  perform: (id: T, signal: AbortSignal) => Promise<void | "review">;
  /** Suggestions for the selected format. They never block the download. */
  notes?: (id: T) => ReactNode;
  children?: ReactNode;
};
export function ExportDialog<T extends string>(props: ExportProps<T>) {
  return props.open ? <ExportSteps {...props} /> : null;
}
function ExportSteps<T extends string>({
  doc,
  onClose,
  formats,
  initialFormat,
  onSelect,
  onRefresh,
  disabled,
  previewFailure,
  perform,
  notes,
  children,
}: ExportProps<T>) {
  const [selected, setSelected] = useState(initialFormat ?? formats[0]?.id);
  const [busy, setBusy] = useState(false);
  const [downloadError, setError] = useState("");
  const error = previewFailure?.message ?? downloadError;
  const request = useRef<AbortController | null>(null);
  const { reviews, workingCopies } = useWorkspace();
  const items = doc ? outstanding(doc, reviews) : [];
  const blocked = items.length > 0;
  const format = formats.find((f) => f.id === selected);
  useLayoutEffect(() => () => request.current?.abort(), []);
  useLayoutEffect(() => {
    if (blocked) request.current?.abort();
  }, [blocked]);
  if (!format) return null;
  function dismiss() {
    request.current?.abort();
    onClose();
  }
  async function run(id: T) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      if (doc && !workingCopies[doc.id] && (await refreshForExport(doc, controller.signal))) {
        onRefresh?.();
        throw new Error(
          "This document changed elsewhere. Review the updated version and download again.",
        );
      }
      const result = await perform(id, controller.signal);
      if (!controller.signal.aborted && result !== "review") onClose();
    } catch (e) {
      if (!controller.signal.aborted) setError(errorMessage(e));
    } finally {
      request.current = null;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      title="Export"
      onClose={dismiss}
      className={doc?.kind === "quiz" ? "w-[720px] max-w-[calc(100vw-1.5rem)]" : undefined}
      footer={
        <>
          {error && (
            <p role="alert" className="w-full text-sm wrap-anywhere text-ed-danger">
              {error}
            </p>
          )}
          <Button onClick={dismiss}>Cancel</Button>
          <Button
            disabled={busy || blocked || (disabled && !previewFailure)}
            variant="primary"
            onClick={(event) => {
              if (event.detail > 1) return;
              if (previewFailure) previewFailure.retry();
              else void run(format.id);
            }}
          >
            {busy ? "Preparing…" : error ? "Try again" : "Download"}
          </Button>
        </>
      }
    >
      {doc && items.length > 0 && (
        <div
          role="note"
          className="mb-2 rounded-ed-control bg-ed-warn-soft px-3 py-2 text-[13px] text-ed-ink-2"
          aria-labelledby="ed-export-issues"
        >
          <h3
            id="ed-export-issues"
            className="mb-1 flex items-center gap-2 font-semibold text-ed-warn"
          >
            <CircleAlert size={16} aria-hidden="true" />
            {items.length} {items.length === 1 ? "thing" : "things"} to finish
          </h3>
          <div className="max-h-[24dvh] overflow-auto">
            <IssueLinks doc={doc} items={items} close={dismiss} />
          </div>
        </div>
      )}

      <fieldset className="divide-y divide-ed-line" disabled={busy}>
        <legend className="sr-only">Format</legend>
        {formats.map((f) => (
          <label key={f.id} className="flex cursor-pointer items-center gap-3 py-3">
            <input
              type="radio"
              name="export-format"
              checked={f.id === selected}
              onChange={() => {
                setError("");
                setSelected(f.id);
                onSelect?.(f.id);
              }}
            />
            {f.label}
          </label>
        ))}
      </fieldset>
      <div className="rounded-ed-control bg-ed-sunken px-3 py-2 text-sm wrap-anywhere">
        <p className="font-medium">{format.filename}</p>
        {format.count !== undefined && (
          <p className="text-ed-ink-2">{count(format.count, format.unit ?? "page")}</p>
        )}
        {format.hint && <p className="mt-1 text-ed-ink-2">{format.hint}</p>}
        {doc && !blocked && workingCopies[doc.id] && (
          <p className="mt-1 text-ed-ink-2">Downloading saves your changes.</p>
        )}
      </div>
      {busy && <progress aria-label="Preparing export" className="mt-3 w-full" />}
      {!blocked && (
        <fieldset className="min-w-0" disabled={busy}>
          {notes?.(format.id)}
          {children}
        </fieldset>
      )}
    </Dialog>
  );
}
import { Metadata } from "./Metadata";
