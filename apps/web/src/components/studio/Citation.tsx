import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import type { SourceReference, SourceRetrieval } from "@paperforge/shared";
import { Button } from "./Controls";
import { Popover } from "./Overlays";
import { sourcePosition, locationLabel, locationUnit } from "./scope";
import { requestSource } from "../../lib/api/sources";
import { errorMessage, sourceTitle, useLibrary } from "../../lib/workspace";

function citationLocation(source: SourceRetrieval["source"], refs: SourceReference[]) {
  if (refs.some((ref) => !ref.segmentId)) return "Whole document";
  const selected = new Set(refs.map((r) => r.segmentId?.toLowerCase()));
  const places = source.segments.flatMap((s, i) => {
    if (!selected.has(s.id.toLowerCase())) return [];
    const at = sourcePosition(source, i);
    return at === undefined ? [] : [at];
  });
  return locationLabel(locationUnit(source.format), places) || "Location unavailable";
}

function CitationDetail({ references }: { references: SourceReference[] }) {
  const { sources } = useLibrary();
  const [attempt, retry] = useState(0);
  const [items, setItems] = useState<Array<{ result: SourceRetrieval } | { error: string }>>();
  useEffect(() => {
    const controller = new AbortController();
    const ids = [...new Set(references.map(({ documentId }) => documentId.toLowerCase()))];
    void Promise.all(
      ids.map(async (id) => {
        try {
          return { result: await requestSource(id, controller.signal) };
        } catch (error) {
          return { error: errorMessage(error) };
        }
      }),
    ).then((details) => {
      if (!controller.signal.aborted) setItems(details);
    });
    return () => controller.abort();
  }, [references, attempt]);
  if (!items) return <p role="status">Loading sources…</p>;
  const ids = [...new Set(references.map(({ documentId }) => documentId.toLowerCase()))];
  return (
    <ul className="grid max-h-[45dvh] gap-3 overflow-auto text-sm wrap-anywhere">
      {ids.map((id, index) => {
        const item = items[index];
        const summary = sources.find((source) => source.id.toLowerCase() === id);
        const source = item && "result" in item ? item.result.source : undefined;
        const refs = references.filter((ref) => ref.documentId.toLowerCase() === id);
        return (
          <li key={id}>
            <p className="font-medium">
              {summary ? sourceTitle(summary) : (source?.fileName ?? "Source")}
            </p>
            {item && "error" in item ? (
              <p role="alert">{item.error}</p>
            ) : (
              source && <p className="text-ed-ink-2">{citationLocation(source, refs)}</p>
            )}
          </li>
        );
      })}
      {items.some((item) => "error" in item) && (
        <li>
          <Button
            compact
            onClick={() => {
              setItems(undefined);
              retry(attempt + 1);
            }}
          >
            Retry
          </Button>
        </li>
      )}
    </ul>
  );
}

export function Citation({ references }: { references: SourceReference[] }) {
  if (!references.length) return null;
  return (
    <Popover
      label="Sources"
      className="w-72 max-w-[calc(100vw-2rem)]"
      trigger={
        <Button compact variant="ghost" className="text-ed-accent">
          <BookOpen /> Sources (
          {new Set(references.map((ref) => ref.documentId.toLowerCase())).size})
        </Button>
      }
    >
      {() => <CitationDetail references={references} />}
    </Popover>
  );
}
