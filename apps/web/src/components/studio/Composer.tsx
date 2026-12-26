import { useUpload, useUploadedSources } from "./Upload";
import { useScope, ScopePicker, type ScopeState } from "./ScopePicker";
import { useEntryState } from "./entry";
import {
  useState,
  useCallback,
  useMemo,
  useLayoutEffect,
  useRef,
  useId,
  type ReactNode,
  type Ref,
} from "react";
import { ChevronLeft, Library, Plus, X } from "lucide-react";
import { useSearchParams, useLocation, useNavigate } from "react-router";
import { sourceTitle, canUseForTeaching, useLibrary } from "../../lib/workspace";
import { contentLabel, readinessReason, sourceStatus } from "./sourceStatus";
import { selectionDetail, selectionLabel } from "./scope";
import { Checkbox } from "./Controls";
import { suggestTitle } from "./documents";
import type { Doc, Source } from "../../lib/workspace";
import { Button, IconButton, TextField, PageHeader, FormatBadge } from "./Controls";
import { AddCourse } from "./AddCourse";
import { Dialog, Popover } from "./Overlays";
import { SourcePicker } from "./Workflow";
import { Metadata } from "./Metadata";

export function useSourceDetails(kind: Doc["kind"], acceptUploads = true) {
  const workspace = useLibrary();
  const { sources } = workspace;
  const [params] = useSearchParams();
  const [ids, setIds] = useEntryState("ids", [...new Set(params.getAll("source"))]);
  const selected = useMemo(
    () => ids.flatMap((id) => sources.filter((s) => s.id === id && canUseForTeaching(s))),
    [ids, sources],
  );
  const [name, setTitle] = useEntryState<string | undefined>("name", undefined);
  const [course, setCourse] = useEntryState<string | undefined>("course", undefined);
  const [choosing, setChoosing] = useState<string[]>();
  useUploadedSources(
    useCallback(
      (id: string) => {
        const add = (current: string[]) => (current.includes(id) ? current : [...current, id]);
        setIds(add);
        setChoosing((current) => current && add(current));
      },
      [setIds],
    ),
    acceptUploads,
  );
  return {
    sources,
    selected,
    scope: useScope(selected),
    setIds,
    choosing,
    setChoosing,
    /** The title once it is set. Until then `title` follows the sources. */
    name,
    title: name ?? suggestTitle(kind, selected, workspace.docs, workspace.courses),
    courseCode: course ?? selected[0]?.courseCode ?? "",
    setTitle: (value: string) => setTitle(value),
    setCourse,
  };
}
export function useGenerationTask<T>() {
  const [task, setTask] = useState<T>();
  const trigger = useRef<HTMLButtonElement>(null);
  function start(next: T | undefined) {
    // Disabling the composer can blur the trigger before the progress dialog mounts.
    // A task that replaces a failed one starts from its dialog, so keep the first trigger.
    if (next !== undefined && task === undefined) {
      const active = document.activeElement;
      trigger.current = active instanceof HTMLButtonElement ? active : null;
    }
    setTask(next);
  }
  return [task, start, trigger] as const;
}

export function CourseField({
  details,
  disabled = false,
}: {
  details: ReturnType<typeof useSourceDetails>;
  disabled?: boolean;
}) {
  const { courses } = useLibrary();
  const list = useId();
  return (
    <div className="min-w-0">
      <TextField
        label="Course code"
        disabled={disabled}
        className="ed-course-code"
        list={list}
        placeholder="Course"
        value={details.courseCode}
        onChange={(e) => details.setCourse(e.target.value)}
      />
      <datalist id={list}>
        {courses.map(({ code }) => (
          <option key={code} value={code} />
        ))}
      </datalist>
      <Popover
        key={String(disabled)}
        align="end"
        label="Add course"
        className="w-96"
        trigger={
          <Button disabled={disabled} compact variant="ghost">
            <Plus />
            Add course
          </Button>
        }
      >
        {(close) => (
          <AddCourse
            onCancel={close}
            onAdded={(course) => {
              details.setCourse(course.code);
              close();
            }}
          />
        )}
      </Popover>
    </div>
  );
}
export function Details({
  kind,
  details,
  children,
  disabled,
  titleError,
  titleRef,
}: {
  kind: string;
  details: ReturnType<typeof useSourceDetails>;
  children?: ReactNode;
  disabled?: boolean;
  titleError?: string;
  titleRef?: Ref<HTMLInputElement>;
}) {
  return (
    <section className="space-y-4 border-t border-ed-line pt-5">
      <h2 className="text-xl font-semibold">{kind} details</h2>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_130px]">
        <TextField
          ref={titleRef}
          label="Title"
          error={titleError}
          className="text-ellipsis"
          title={details.title}
          placeholder={"Untitled " + kind.toLowerCase()}
          value={details.title}
          onChange={(e) => details.setTitle(e.target.value)}
        />
        <CourseField details={details} disabled={disabled} />
      </div>
      {children}
    </section>
  );
}
export function ScopeConfirmation({ scope }: { scope: ScopeState }) {
  return (
    scope.confirmation && (
      <Checkbox
        className="text-sm"
        label="Use the available material despite these issues"
        checked={scope.confirmation.checked}
        onChange={(event) => scope.confirmation?.set(event.target.checked)}
      />
    )
  );
}
export function SourceField({
  excludeId,
  details,
  children,
}: {
  excludeId?: string;
  details: ReturnType<typeof useSourceDetails>;
  children?: ReactNode;
}) {
  const { scope, selected, setIds, choosing, setChoosing } = details;
  const [picking, setPicking] = useState<Source>();
  const library = useLibrary("sources");
  const available = library.sources.filter((s) => s.id !== excludeId && canUseForTeaching(s));
  const upload = useUpload();
  const trigger = useRef<HTMLButtonElement>(null);
  const { key } = useLocation();
  const ids = selected.map((s) => s.id);
  const close = () => setChoosing(undefined);
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Sources</h2>
        <Button ref={trigger} onClick={() => setChoosing(ids)}>
          <Plus />
          Add sources
        </Button>
      </div>
      {selected.length ? (
        <ul className="divide-y divide-ed-line rounded-ed-control border border-ed-line bg-ed-surface">
          {selected.map((s) => {
            const doc = scope.documents.find((d) => d.documentId === s.id);
            const detail = doc && selectionDetail(doc, doc.selected);
            return (
              <li key={s.id} className="flex items-center gap-3 py-2 pr-1 pl-3">
                <FormatBadge format={s.format} />
                <div className="min-w-0 flex-1 wrap-anywhere">
                  <p className="font-medium">{sourceTitle(s)}</p>
                  <Metadata
                    className="text-[13px] text-ed-ink-2"
                    items={[
                      s.courseCode,
                      contentLabel(doc?.contentSummary ?? s.contentSummary),
                      sourceStatus(s),
                    ]}
                  />
                  {doc && (
                    <>
                      <div className="mt-1 flex flex-wrap items-center gap-x-4 text-sm">
                        <span>{selectionLabel(doc, doc.selected)}</span>
                        <button
                          className="py-1 font-medium text-ed-accent hover:underline"
                          onClick={() => setPicking(s)}
                        >
                          Choose parts
                        </button>
                      </div>
                      {detail && <p className="text-[13px] text-ed-ink-2">{detail}</p>}
                      {!!doc.gaps.length && (
                        <p className="text-[13px] text-ed-warn">
                          {doc.gaps.map((reason) => readinessReason(reason)).join(" ")}
                        </p>
                      )}
                    </>
                  )}
                </div>
                <IconButton
                  label={"Remove " + sourceTitle(s)}
                  onClick={() => setIds(ids.filter((id) => id !== s.id))}
                >
                  <X />
                </IconButton>
              </li>
            );
          })}
        </ul>
      ) : (
        <button
          className="flex w-full items-center gap-3 rounded-ed-control border border-dashed border-ed-line-strong bg-ed-surface px-4 py-5 text-left text-ed-ink-2 hover:bg-ed-accent-soft"
          onClick={() => setChoosing([])}
        >
          <Library size={20} className="shrink-0 text-ed-accent" />
          Choose material from your Source Library
        </button>
      )}
      {picking && (
        <ScopePicker
          scope={scope}
          documentId={picking.id}
          title={sourceTitle(picking)}
          onClose={() => setPicking(undefined)}
        />
      )}
      <ScopeConfirmation scope={scope} />
      {scope.retry && <Button onClick={scope.retry}>Reload sources</Button>}
      {children}
      <Dialog
        title="Add sources"
        open={!!choosing}
        onClose={close}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            {available.length > 0 && (
              <Button
                variant="primary"
                onClick={() => {
                  if (
                    choosing &&
                    (choosing.length !== ids.length || choosing.some((id, i) => id !== ids[i]))
                  )
                    setIds(choosing);
                  close();
                }}
              >
                Use selected ({choosing?.length ?? 0})
              </Button>
            )}
          </>
        }
      >
        <SourcePicker
          sources={available}
          onUpload={() => {
            close();
            upload({
              draft: { key, historyEntry: window.navigation?.currentEntry },
              returnFocus: trigger,
            });
          }}
          value={choosing ?? []}
          onChange={setChoosing}
        />
      </Dialog>
    </section>
  );
}
export function Composer({
  title,
  backLabel,
  previousStep,
  back,
  children,
  preview,
  action,
  problem,
}: {
  title: string;
  backLabel: string;
  previousStep?: boolean;
  back: () => void;
  children: ReactNode;
  preview: ReactNode;
  action: ReactNode;
  problem?: ReactNode;
}) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const returnToOrigin = !previousStep && state?.fromStudio;
  const actionBar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = actionBar.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const resize = new ResizeObserver(() => {
      root.style.setProperty("--ed-composer-clearance", bar.offsetHeight + 12 + "px");
    });
    resize.observe(bar);
    return () => {
      resize.disconnect();
      root.style.removeProperty("--ed-composer-clearance");
    };
  }, []);
  return (
    <div className="mx-auto max-w-[1120px] p-4 max-md:pb-44 sm:p-6 lg:p-8">
      <div className="mb-7 flex items-center gap-2">
        <IconButton
          label={returnToOrigin ? "Back" : "Back to " + backLabel}
          className="-ml-2"
          onClick={returnToOrigin ? () => navigate(-1) : back}
        >
          <ChevronLeft />
        </IconButton>
        <PageHeader title={title} />
      </div>
      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(244px,32%)] xl:gap-12">
        <div
          className="min-w-0 space-y-6"
          onFocus={({ target }) => {
            requestAnimationFrame(() => {
              const bar = actionBar.current;
              if (!bar || target !== document.activeElement || window.innerWidth >= 768) return;
              const overlap =
                target.getBoundingClientRect().bottom - bar.getBoundingClientRect().top + 12;
              if (overlap > 0) window.scrollBy({ top: overlap, behavior: "instant" });
            });
          }}
        >
          {children}
        </div>
        <aside className="grid min-w-0 gap-4 md:sticky md:top-[calc(1.5rem+var(--ed-upload-height,0px))]">
          <h2 className="text-xl font-semibold">Preview</h2>
          <div className="min-w-0 md:max-h-[calc(100dvh-255px-var(--ed-upload-height,0px))] md:overflow-auto">
            {preview}
          </div>
          <div
            ref={actionBar}
            className="ed-composer-action grid gap-2 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-20 max-md:border-t max-md:border-ed-line-strong max-md:bg-ed-surface max-md:px-4 max-md:pt-3 max-md:pb-[calc(0.75rem+env(safe-area-inset-bottom))] max-md:shadow-[0_-3px_12px_rgb(15_23_42/0.10)] sm:max-md:left-16"
          >
            {action}
            {problem && (
              <div role="status" className="text-center text-[13px] text-ed-ink-2">
                {problem}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
export function MiniSheet({
  title,
  course,
  children,
}: {
  title: string;
  course: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded-ed-panel bg-ed-desk p-4 lg:p-6 xl:p-8">
      <div className="mx-auto min-h-80 max-w-80 rounded-ed-paper bg-ed-surface p-4 font-ed-paper wrap-anywhere shadow-ed-paper lg:p-6">
        <div className="text-center">
          <div className="mt-4 text-lg leading-tight font-bold">{title}</div>
          {course && <div className="mt-1">{course}</div>}
        </div>
        {children}
      </div>
    </div>
  );
}
