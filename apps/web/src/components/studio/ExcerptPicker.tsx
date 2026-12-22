import { useEffect, useMemo, useRef, useState } from "react";
import { requestSource } from "../../lib/api/sources";
import type { Source } from "../../lib/workspace";
import { useEntryState } from "./entry";
import { Button, Checkbox, TextField } from "./Controls";
import { Dialog } from "./Overlays";
import {
  chooseExcerpts,
  maxCharacters,
  maxExcerpts,
  nativeExcerpts,
  type Material,
  type Excerpt,
} from "./excerpts";

export function useExcerpts(selected: Source[]) {
  const tooMany = selected.length > maxExcerpts;
  const ids = tooMany ? "" : selected.map((s) => s.id).join(",");
  const [loaded, setLoaded] = useState<{ ids: string; materials?: Material[] }>();
  const [retry, setRetry] = useState(0);
  const [saved, save] = useEntryState<Record<string, string[]>>("excerpts", {});
  useEffect(() => {
    if (!ids) return;
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all(
      ids.split(",").map(async (documentId) => {
        const { source } = await requestSource(documentId, signal);
        return { documentId, items: nativeExcerpts(source) };
      }),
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
  const result = useMemo(() => chooseExcerpts(current?.materials ?? [], saved), [current, saved]);
  const failed = !!current && !current.materials;
  return {
    ...result,
    problem: tooMany
      ? "Choose up to " + maxExcerpts + " sources."
      : failed
        ? "Could not load excerpts."
        : ids && !current
          ? "Loading excerpts…"
          : result.problem,
    retry: failed
      ? () => {
          setLoaded(undefined);
          setRetry((n) => n + 1);
        }
      : undefined,
    apply: (id: string, selection: Set<string>) =>
      save(
        Object.fromEntries(
          result.documents.map((doc) => [
            doc.documentId,
            [...(id === doc.documentId ? selection : doc.selected)],
          ]),
        ),
      ),
  };
}
export type ExcerptState = ReturnType<typeof useExcerpts>;

function groupItems(items: Excerpt[], query: string) {
  const groups = new Map<string, Excerpt[]>();
  const term = query.trim().toLowerCase();
  for (const item of items) {
    if (
      term &&
      ![item.location, item.text, item.group].some((text) => text.toLowerCase().includes(term))
    )
      continue;
    const group = groups.get(item.group) ?? [];
    group.push(item);
    groups.set(item.group, group);
  }
  return [...groups];
}
export function ExcerptPicker({
  excerpts,
  documentId,
  title,
  onClose,
}: {
  excerpts: ExcerptState;
  documentId: string;
  title: string;
  onClose: () => void;
}) {
  const doc = excerpts.documents.find((d) => d.documentId === documentId);
  const [selected, setSelected] = useState(() => new Set(doc?.selected));
  const search = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const groups = useMemo(() => groupItems(doc?.items ?? [], query), [doc, query]);
  if (!doc) return null;
  const count = excerpts.count - doc.selected.size + selected.size;
  let characters = excerpts.characters;
  for (const item of doc.items) {
    if (doc.selected.has(item.id)) characters -= item.text.length;
    if (selected.has(item.id)) characters += item.text.length;
  }
  const over = count > maxExcerpts || characters > maxCharacters;
  function toggle(items: Excerpt[], checked: boolean) {
    const next = new Set(selected);
    for (const item of items)
      if (checked) next.add(item.id);
      else next.delete(item.id);
    setSelected(next);
  }
  return (
    <Dialog
      open
      title="Choose excerpts"
      onClose={onClose}
      className="w-[min(680px,calc(100vw-24px))]"
      footer={
        <>
          <div
            aria-live="polite"
            className={"w-full text-sm " + (over ? "text-ed-danger" : "text-ed-ink-2")}
          >
            {excerpts.documents.length > 1 ? "All sources · " : ""}
            {count} / {maxExcerpts} excerpts · {characters.toLocaleString("en-US")} /{" "}
            {maxCharacters.toLocaleString("en-US")} characters
            {over && <p>Clear some excerpts to stay within both limits.</p>}
          </div>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={over || !selected.size}
            onClick={() => {
              excerpts.apply(documentId, selected);
              onClose();
            }}
          >
            Use excerpts
          </Button>
        </>
      }
    >
      <div
        ref={search}
        className="sticky -top-4 z-10 -mt-4 bg-ed-surface py-4 sm:-top-6 sm:-mt-6 sm:pt-6"
      >
        <p className="mb-2 truncate font-semibold" title={title}>
          {title}
        </p>
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <TextField
              type="search"
              aria-label="Search excerpts"
              placeholder="Search excerpts"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                search.current?.parentElement?.scrollTo?.(0, 0);
              }}
            />
          </div>
          <Button compact onClick={() => setSelected(new Set())}>
            Clear all
          </Button>
        </div>
      </div>
      {!groups.length && <p>No matching excerpts.</p>}
      {groups.map(([label, items]) => (
        <section key={label} className="mb-4">
          <div className="flex flex-wrap items-center gap-3 rounded-ed-control bg-ed-desk px-3 py-2 text-sm">
            <h3 className="min-w-24 flex-1 font-semibold wrap-anywhere">{label}</h3>
            {["Select", "Clear"].map((action) => (
              <button
                key={action}
                className="scroll-mt-32 py-1 font-medium text-ed-accent hover:underline"
                aria-label={action + " " + label}
                onClick={() => toggle(items, action === "Select")}
              >
                {action}
                {query.trim() ? " matches" : ""}
              </button>
            ))}
          </div>
          {items.map((item) => (
            <Checkbox
              key={item.id}
              className="[&_input]:scroll-mt-32 cursor-pointer items-start gap-3 border-b border-ed-line px-2 py-3 hover:bg-ed-accent-soft [&_input]:mt-1 [content-visibility:auto] [contain-intrinsic-size:auto_84px]"
              checked={selected.has(item.id)}
              onChange={(e) => toggle([item], e.target.checked)}
              label={
                <span className="min-w-0 text-sm whitespace-pre-wrap wrap-anywhere">
                  <span className="mb-1 block text-xs font-medium text-ed-ink-2">
                    {item.location}
                  </span>
                  {item.text}
                </span>
              }
            />
          ))}
        </section>
      ))}
    </Dialog>
  );
}
