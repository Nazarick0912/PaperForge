import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { requestSource } from "../../lib/api/sources";
import type { Source } from "../../lib/workspace";
import { useEntryState } from "./entry";
import { Button, Checkbox, TextField } from "./Controls";
import { Dialog } from "./Overlays";
import { chooseScope, documentScope, selectionLabel, type ScopeDocument } from "./scope";

export function useScope(selected: Source[]) {
  const ids = selected.map((s) => s.id).join(",");
  const [loaded, setLoaded] = useState<{ ids: string; materials?: ScopeDocument[] }>();
  const [retry, setRetry] = useState(0);
  const [saved, save] = useEntryState<Record<string, string[]>>("scope", {});
  const [confirmed, confirm] = useState("");
  useEffect(() => {
    if (!ids) return;
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all(
      ids.split(",").map(async (id) => documentScope(await requestSource(id, signal))),
    ).then(
      (materials) => {
        if (!signal.aborted) setLoaded({ ids, materials });
      },
      () => {
        if (!signal.aborted) setLoaded({ ids });
      },
    );
    return () => controller.abort();
  }, [ids, retry]);
  const current = loaded?.ids === ids ? loaded : undefined;
  const result = useMemo(() => chooseScope(current?.materials ?? [], saved), [current, saved]);
  const failed = !!current && !current.materials;
  const gaps = result.documents.filter((doc) => doc.gaps.length);
  const key = gaps.length ? JSON.stringify(gaps.map((doc) => [doc.documentId, doc.gaps])) : "";
  return {
    ...result,
    problem: failed
      ? "Could not load sources."
      : ids && !current
        ? "Loading sources…"
        : result.problem ||
          (key && confirmed !== key ? "Confirm you want to use the available material." : ""),
    confirmation: key
      ? { checked: key === confirmed, set: (value: boolean) => confirm(value ? key : "") }
      : undefined,
    retry: failed
      ? () => {
          setLoaded(undefined);
          setRetry((n) => n + 1);
        }
      : undefined,
    apply: (doc: ScopeDocument, selection: Set<string>) => {
      const next = { ...saved };
      if (selection.size === doc.ids.size) delete next[doc.documentId];
      else next[doc.documentId] = [...doc.ids].filter((id) => selection.has(id));
      save(next);
    },
  };
}
export type ScopeState = ReturnType<typeof useScope>;

export function ScopePicker({
  scope,
  documentId,
  title,
  onClose,
}: {
  scope: ScopeState;
  documentId: string;
  title: string;
  onClose: () => void;
}) {
  const doc = scope.documents.find((d) => d.documentId === documentId);
  const [selected, setSelected] = useState(() => new Set(doc?.selected));
  const [opened, setOpened] = useState(new Map<number, boolean>());
  const search = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  if (!doc) return null;
  const term = query.trim().toLowerCase();
  const sections = doc.sections
    .map((section, index) => ({ section, index }))
    .filter(({ section }) => section.search.includes(term))
    .map(({ section, index }) => ({
      section,
      index,
      matches: term ? section.places.filter((place) => place.search.includes(term)) : [],
    }));
  const results = sections.flatMap(({ section, matches }) =>
    matches.length ? matches.flatMap((place) => place.ids) : section.ids,
  );
  function toggle(ids: string[], checked: boolean) {
    const next = new Set(selected);
    for (const id of ids)
      if (checked) next.add(id);
      else next.delete(id);
    setSelected(next);
  }
  function choice(ids: string[], label: React.ReactNode) {
    const checked = ids.every((id) => selected.has(id));
    return (
      <Checkbox
        className="min-w-0 flex-1 cursor-pointer items-start gap-3 py-2 text-sm [&_input]:mt-0.5 [&_input]:scroll-mt-44"
        label={label}
        checked={checked}
        ref={(input) => {
          if (input) input.indeterminate = !checked && ids.some((id) => selected.has(id));
        }}
        onChange={(event) => toggle(ids, event.target.checked)}
      />
    );
  }
  return (
    <Dialog
      open
      title="Choose parts"
      onClose={onClose}
      className="w-[min(680px,calc(100vw-24px))]"
      footer={
        <>
          <div
            aria-live="polite"
            className="mr-auto text-sm font-medium text-ed-ink-2 max-sm:w-full"
          >
            {selectionLabel(doc, selected)}
          </div>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!selected.size}
            onClick={() => {
              scope.apply(doc, selected);
              onClose();
            }}
          >
            Use selection
          </Button>
        </>
      }
    >
      <div
        ref={search}
        className="sticky -top-4 z-10 -mt-4 border-b border-ed-line bg-ed-surface pt-4 sm:-top-6 sm:-mt-6 sm:pt-6"
      >
        <p className="mb-3 truncate font-medium" title={title}>
          {title}
        </p>
        <TextField
          type="search"
          aria-label="Search this document"
          placeholder="Search this document"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpened(new Map());
            search.current?.parentElement?.scrollTo?.(0, 0);
          }}
        />
        <div className="flex items-center justify-between gap-2 py-1">
          <p className="text-sm text-ed-ink-2" role="status">
            {sections.length} {sections.length === 1 ? "section" : "sections"}
          </p>
          <div className="flex gap-1">
            <Button compact variant="ghost" onClick={() => toggle(results, true)}>
              {term ? "Select results" : "Select all"}
            </Button>
            <Button compact variant="ghost" onClick={() => toggle(results, false)}>
              {term ? "Clear results" : "Clear"}
            </Button>
          </div>
        </div>
      </div>
      {!sections.length && <p className="py-6 text-sm text-ed-ink-2">No matching sections.</p>}
      <fieldset className="min-w-0 divide-y divide-ed-line">
        <legend className="sr-only">Sections in {title}</legend>
        {sections.map(({ section, index, matches }) => {
          const expanded = opened.get(index) ?? (section.places.length > 1 && matches.length > 0);
          return (
            <div key={index} className="py-2">
              <div className="flex items-start gap-2">
                {choice(
                  section.ids,
                  <span className="min-w-0 space-y-1 wrap-anywhere">
                    <span className="block font-semibold">{section.title}</span>
                    {section.range && (
                      <span className="block text-[13px] text-ed-ink-2">{section.range}</span>
                    )}
                    {!!section.concepts.length && (
                      <span className="block text-[13px] text-ed-ink-2">
                        {section.concepts.join(" · ")}
                      </span>
                    )}
                  </span>,
                )}
                {section.places.length > 1 && (
                  <button
                    type="button"
                    className="grid size-10 shrink-0 scroll-mt-44 place-items-center rounded-ed-control text-ed-ink-2 hover:bg-ed-accent-soft"
                    aria-label={
                      (expanded ? "Hide " : "Show ") +
                      doc.unit.toLowerCase() +
                      "s in " +
                      section.title
                    }
                    aria-expanded={expanded}
                    onClick={() => {
                      const next = new Map(opened);
                      next.set(index, !expanded);
                      setOpened(next);
                    }}
                  >
                    <ChevronDown aria-hidden size={18} className={expanded ? "rotate-180" : ""} />
                  </button>
                )}
              </div>
              {expanded && (
                <fieldset className="ml-7 grid min-w-0 grid-cols-2 gap-x-2 rounded-ed-control bg-ed-desk px-3 py-1 sm:grid-cols-3">
                  <legend className="sr-only">{section.title}</legend>
                  {(matches.length ? matches : section.places).map((place) => (
                    <div key={place.label}>{choice(place.ids, place.label)}</div>
                  ))}
                </fieldset>
              )}
            </div>
          );
        })}
      </fieldset>
    </Dialog>
  );
}
