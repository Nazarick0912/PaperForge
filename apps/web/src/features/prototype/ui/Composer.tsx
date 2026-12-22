import { useEntryState } from "./entry";
import { useState, useMemo, useLayoutEffect, useRef, useId, type ReactNode } from "react";
import { ChevronLeft, Library, Plus, X } from "lucide-react";
import { useSearchParams, useLocation, useNavigate } from "react-router";
import { courseCodes, currentDocs, useWorkspace } from "../store";
import { count, suggestTitle } from "../documents";
import type { Doc, Source } from "../types";
import { Button, IconButton, TextField, PageHeader, FormatBadge } from "./Controls";
import { Dialog } from "./Overlays";
import { SourcePicker } from "./Workflow";
import { Metadata } from "./Metadata";

export function useSourceDetails(kind: Doc["kind"], template?: Source) {
  const workspace = useWorkspace();
  const { sources } = workspace;
  const [params] = useSearchParams();
  const [ids, setIds] = useEntryState("ids", [...new Set(params.getAll("source"))]);
  const selected = useMemo(
    () => ids.flatMap((id) => sources.filter((s) => s.id === id && s.status !== "processing")),
    [ids, sources],
  );
  const [name, setTitle] = useEntryState<string | undefined>("name", undefined);
  const [course, setCourse] = useEntryState<string | undefined>("course", undefined);
  return {
    sources,
    selected,
    setIds,
    title: name ?? suggestTitle(kind, template ?? selected[0], currentDocs(workspace)),
    courseCode: course ?? selected[0]?.courseCode ?? "",
    setTitle: (value: string) => setTitle(value),
    setCourse,
  };
}
export function Details({
  kind,
  details,
  children,
}: {
  kind: string;
  details: ReturnType<typeof useSourceDetails>;
  children?: ReactNode;
}) {
  const courses = courseCodes(useWorkspace());
  const list = useId();
  return (
    <section className="space-y-4 border-t border-ed-line pt-5">
      <h2 className="text-xl font-semibold">{kind} details</h2>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_130px]">
        <TextField
          label="Title"
          className="text-ellipsis"
          title={details.title}
          placeholder={"Untitled " + kind.toLowerCase()}
          value={details.title}
          onChange={(e) => details.setTitle(e.target.value)}
        />
        <TextField
          label="Course code"
          className="ed-course-code"
          list={list}
          placeholder="Course"
          value={details.courseCode}
          onChange={(e) => details.setCourse(e.target.value)}
        />
        <datalist id={list}>
          {courses.map((code) => (
            <option key={code} value={code} />
          ))}
        </datalist>
      </div>
      {children}
    </section>
  );
}
export function SourceField({
  selected,
  onChange,
  children,
}: {
  selected: Source[];
  onChange: (ids: string[]) => void;
  children?: ReactNode;
}) {
  const [choosing, setChoosing] = useState<string[]>();
  const ids = selected.map((s) => s.id);
  const close = () => setChoosing(undefined);
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Sources</h2>
        <Button onClick={() => setChoosing(ids)}>
          <Plus />
          Add sources
        </Button>
      </div>
      {selected.length ? (
        <ul className="divide-y divide-ed-line rounded-ed-control border border-ed-line bg-ed-surface">
          {selected.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2 pr-1 pl-3">
              <FormatBadge format={s.format} />
              <div className="min-w-0 flex-1 wrap-anywhere">
                <p className="font-medium">{s.title}</p>
                <Metadata
                  className="text-[13px] text-ed-ink-2"
                  items={[s.courseCode, count(s.unitCount, s.format === "pptx" ? "slide" : "page")]}
                />
                {s.status === "check" && <p className="text-[13px] text-ed-warn">{s.statusNote}</p>}
              </div>
              <IconButton
                label={"Remove " + s.title}
                onClick={() => onChange(ids.filter((id) => id !== s.id))}
              >
                <X />
              </IconButton>
            </li>
          ))}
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
      {children}
      <Dialog
        title="Add sources"
        open={!!choosing}
        onClose={close}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (
                  choosing &&
                  (choosing.length !== ids.length || choosing.some((id, i) => id !== ids[i]))
                )
                  onChange(choosing);
                close();
              }}
            >
              Use selected ({choosing?.length ?? 0})
            </Button>
          </>
        }
      >
        <SourcePicker value={choosing ?? []} onChange={setChoosing} />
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
        <aside className="grid min-w-0 gap-4 md:sticky md:top-6">
          <h2 className="text-xl font-semibold">Preview</h2>
          <div className="min-w-0 md:max-h-[calc(100dvh-255px)] md:overflow-auto">{preview}</div>
          <div
            ref={actionBar}
            className="ed-composer-action grid gap-2 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-20 max-md:border-t max-md:border-ed-line-strong max-md:bg-ed-surface max-md:px-4 max-md:pt-3 max-md:pb-[calc(0.75rem+env(safe-area-inset-bottom))] max-md:shadow-[0_-3px_12px_oklch(0.24_0.018_168/0.10)] sm:max-md:left-16"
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
          <div className="text-xs font-bold tracking-wider uppercase">Universiti Seri Kinta</div>
          <div className="mt-4 text-lg leading-tight font-bold">{title}</div>
          {course && <div className="mt-1">{course}</div>}
        </div>
        {children}
      </div>
    </div>
  );
}
