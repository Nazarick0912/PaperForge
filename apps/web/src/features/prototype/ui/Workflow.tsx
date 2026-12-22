import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronDown,
  Download,
  CircleAlert,
  Save,
  ChevronLeft,
  Redo2,
  Undo2,
  X,
} from "lucide-react";
import { Link } from "react-router";
import { outstanding, issueSearch, type Outstanding } from "../store";
import type { Doc, Source } from "../types";
import { useWorkspace } from "../store";
import { dismiss, useNotices } from "../store/notifications";
import { Button, IconButton, FormatBadge, TextField } from "./Controls";
import { Dialog, Menu } from "./Overlays";
import { InlineText } from "./RichText";

function Notice({ notice }: { notice: ReturnType<typeof useNotices>[number] }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timeout = setTimeout(() => dismiss(notice), notice.label === "Open source" ? 8000 : 3000);
    return () => clearTimeout(timeout);
  }, [notice, paused]);
  return (
    <div
      role="status"
      className="ed-enter pointer-events-auto flex items-center gap-3 rounded-lg bg-ed-board py-2 pr-2 pl-4 text-ed-board-ink"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="mr-auto min-w-0 wrap-anywhere">{notice.message}</span>
      {notice.action && (
        <button
          type="button"
          className="min-h-11 shrink-0 font-semibold underline underline-offset-4 sm:min-h-8"
          onClick={() => {
            dismiss(notice);
            notice.action?.();
          }}
        >
          {notice.label}
        </button>
      )}
      <IconButton
        compact
        label="Dismiss"
        className="text-ed-board-ink"
        onClick={() => dismiss(notice)}
      >
        <X />
      </IconButton>
    </div>
  );
}
export function Toaster({ children }: { children?: ReactNode }) {
  const notices = useNotices();
  return (
    <div className="pointer-events-none ed-toaster fixed z-[500] mx-auto grid w-fit max-w-[calc(100vw-24px)] gap-2 print:hidden">
      {children}
      {notices.map((notice, i) => (
        <Notice key={i + notice.message} notice={notice} />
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
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  sources?: Source[];
  single?: boolean;
  label?: string;
}) {
  const workspace = useWorkspace();
  const [query, setQuery] = useState("");
  const results = (sources ?? workspace.sources).filter((s) =>
    [s.title, s.filename, s.courseCode, ...s.topics]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 font-medium">{label}</legend>
      <TextField
        aria-label={"Search " + label}
        type="search"
        placeholder="Search by title, course or topic"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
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
                disabled={source.status === "processing"}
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
                <span className="block leading-snug font-medium wrap-anywhere">{source.title}</span>
                <Metadata
                  className="text-[13px] text-ed-ink-2"
                  items={[
                    source.courseCode,
                    source.status === "processing"
                      ? "Reading"
                      : source.unitCount + (source.format === "pptx" ? " slides" : " pages"),
                    source.status === "check" && "Check source",
                  ]}
                />
              </span>
            </label>
          );
        })}
        {!results.length && (
          <p className="py-5 text-ed-ink-3">
            {query ? "No matching sources" : "No sources available"}
          </p>
        )}
      </div>
    </fieldset>
  );
}
export function GenerationProgress({
  title,
  steps,
  onCancel,
  onComplete,
  duration = 5000,
}: {
  title: string;
  steps: readonly string[];
  onCancel: () => void;
  onComplete: () => void;
  duration?: number;
}) {
  const [index, setIndex] = useState(0);
  const finish = useEffectEvent(onComplete);
  const cancelled = useRef(false);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        if (cancelled.current) return;
        if (index + 1 >= steps.length) {
          finish();
        } else setIndex((i) => i + 1);
      },
      duration / Math.max(steps.length, 1),
    );
    return () => clearTimeout(timer);
  }, [steps.length, duration, index]);
  function cancel() {
    cancelled.current = true;
    onCancel();
  }
  return (
    <Dialog open title={title} onClose={cancel} footer={<Button onClick={cancel}>Cancel</Button>}>
      <ol className="grid gap-4">
        {steps.map((step, i) => (
          <li
            key={i}
            className={"flex items-center gap-3 " + (i === index ? "font-medium" : "text-ed-ink-3")}
            aria-current={i === index ? "step" : undefined}
          >
            <span
              className={
                "grid size-6 place-items-center rounded-full text-[13px] " +
                (i <= index ? "bg-ed-accent-soft text-ed-accent" : "bg-ed-sunken")
              }
            >
              {i < index ? <Check size={16} /> : i + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
      <progress
        className="mt-5 h-1 w-full"
        max={steps.length}
        value={index + 0.5}
        aria-label={title}
      />
      <div className="sr-only" aria-live="polite">
        {steps[index]}
      </div>
    </Dialog>
  );
}
function IssueLinks({
  doc,
  items,
  close,
  menu = false,
}: {
  doc: Doc;
  items: Outstanding[];
  close: () => void;
  menu?: boolean;
}) {
  return (
    <>
      {(menu ? items.slice(0, 3) : items).map((item) => (
        <Link
          to={{ search: issueSearch(doc, item) }}
          replace
          role={menu ? "menuitem" : undefined}
          key={issueSearch(doc, item)}
          className="block w-full min-h-11 sm:min-h-8 py-1.5 text-left underline decoration-current/40 underline-offset-4 hover:decoration-current"
          onClick={close}
        >
          <Metadata
            items={(item.field === "rewrite"
              ? item.text + (menu ? "" : " This shows the original.")
              : item.text + "."
            ).split("\u00a0· ")}
          />
        </Link>
      ))}
      {menu && items.length > 3 && <span>+{items.length - 3} more</span>}
    </>
  );
}

export function RewriteNotice({ doc, close }: { doc: Doc; close?: () => void }) {
  const waiting = outstanding(doc).filter((item) => item.field === "rewrite");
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
  onTitleChange,
  onBack,
  dirty,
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
  onStatus: (value: "draft" | "ready") => void;
  onTitleChange: (title: string) => void;
  onBack: () => void;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  onExport: () => void;
  children?: ReactNode;
  exportDisabled?: boolean;
}) {
  const items = outstanding(doc);
  const status = doc.status;
  return (
    <header className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] shrink-0 items-center border-b sm:flex border-ed-line bg-ed-surface px-1 py-1 sm:py-2 sm:gap-2 sm:px-4 print:hidden">
      <IconButton label="Back" onClick={onBack}>
        <ChevronLeft />
      </IconButton>
      <div className="min-w-0 flex-1 max-sm:contents [&_input]:text-ellipsis">
        <div className="min-w-0 text-base leading-5 font-semibold max-sm:col-span-2 max-sm:pr-2">
          <InlineText
            label="Document title"
            value={doc.title}
            placeholder="Untitled"
            onChange={onTitleChange}
          />
        </div>
        <div className="flex min-w-0 items-center gap-x-1.5 text-xs text-ed-ink-3 max-lg:flex-wrap max-sm:col-span-2 max-sm:row-start-2 max-sm:pl-3">
          <Menu
            label="Document status"
            className={items.length ? "w-72" : ""}
            notice={
              items.length
                ? (close) => <IssueLinks menu doc={doc} items={items} close={close} />
                : undefined
            }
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
          <span role="status" className="shrink-0">
            {dirty ? (
              <>
                <span className="sm:hidden">Unsaved</span>
                <span className="max-sm:hidden">Unsaved changes</span>
              </>
            ) : (
              "Saved"
            )}
          </span>
        </div>
      </div>
      <div className="flex items-center">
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
          onClick={onSave}
          disabled={!dirty}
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
    </header>
  );
}
type Format<T extends string> = {
  id: T;
  label: string;
  filename: string;
  count?: number;
  unit?: string;
  actionLabel?: string;
  hint?: string;
  prepared?: string;
  blocked?: string;
};
type ExportProps<T extends string> = {
  doc?: Doc;
  open: boolean;
  onClose: () => void;
  initialFormat?: T;
  formats: readonly Format<T>[];
  render: (id: T) => ReactNode;
  perform: (id: T) => void | Promise<void>;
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
  render,
  perform,
  children,
}: ExportProps<T>) {
  const [selected, setSelected] = useState(
    formats.find((f) => f.id === initialFormat)?.id ?? formats[0]?.id,
  );
  const [step, setStep] = useState<"choose" | "preparing" | "ready" | "busy" | "error">("choose");
  const format = formats.find((f) => f.id === selected);
  useEffect(() => {
    if (step !== "preparing") return;
    const timer = setTimeout(() => setStep("ready"), 950);
    return () => clearTimeout(timer);
  }, [step]);
  if (!format) return null;
  const items = doc ? outstanding(doc) : [];
  async function run(id: T) {
    setStep("busy");
    try {
      await perform(id);
      onClose();
    } catch {
      setStep("error");
    }
  }
  return (
    <Dialog
      open
      title={
        step === "choose"
          ? "Export"
          : step === "preparing"
            ? "Preparing export"
            : step === "error"
              ? "Export failed"
              : "Export prepared"
      }
      onClose={onClose}
      footer={
        <>
          {(step !== "ready" || format.actionLabel) && (
            <Button onClick={onClose}>{step === "ready" ? "Close" : "Cancel"}</Button>
          )}
          {step === "choose" ? (
            <Button
              disabled={!!format.blocked}
              variant="primary"
              onClick={() => setStep("preparing")}
            >
              Prepare export
            </Button>
          ) : (
            step !== "preparing" && (
              <Button
                disabled={step === "busy" || !!format.blocked}
                variant="primary"
                onClick={() => void run(format.id)}
              >
                {format.actionLabel ?? "Done"}
              </Button>
            )
          )}
        </>
      }
    >
      {step !== "choose" && doc && <RewriteNotice doc={doc} close={onClose} />}
      {step === "choose" ? (
        <>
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
                <IssueLinks doc={doc} items={items} close={onClose} />
              </div>
            </div>
          )}
          <fieldset className="divide-y divide-ed-line">
            <legend className="sr-only">Format</legend>
            {formats.map((f) => (
              <label key={f.id} className="flex cursor-pointer items-center gap-3 py-3">
                <input
                  type="radio"
                  name="export-format"
                  disabled={!!f.blocked}
                  checked={f.id === selected}
                  onChange={() => setSelected(f.id)}
                />
                <span>
                  {f.label}
                  {(f.blocked || f.hint) && (
                    <span className="block text-[13px] text-ed-ink-3">{f.blocked ?? f.hint}</span>
                  )}
                </span>
              </label>
            ))}
          </fieldset>
          {children}
        </>
      ) : step === "preparing" ? (
        <progress aria-label="Preparing export" className="w-full" />
      ) : (
        <div className="flex items-center gap-5">
          <div className="w-28 shrink-0">{render(format.id)}</div>
          <div className="min-w-0 wrap-anywhere" role="status">
            <p className="font-medium">{format.filename}</p>
            {format.count !== undefined && (
              <p className="mt-1 text-ed-ink-2">
                {format.count} {format.unit ?? "page"}
                {format.count === 1 ? "" : "s"}
              </p>
            )}
            {step === "ready" && !format.actionLabel && (
              <p className="mt-1 text-ed-ink-2">
                {format.prepared ?? "Prepared for presentation."}
              </p>
            )}
            {step === "error" && (
              <p className="text-ed-danger">Could not export. Please try again.</p>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
import { Metadata } from "./Metadata";
