import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import type { SourceLocator, SourceReference, SourceRetrieval } from "@paperforge/shared";
import { Button, Popover } from "../../components/studio";
import { requestSource } from "../../lib/api/sources";
import { errorMessage, sourceTitle, useLibrary } from "../../lib/workspace";

function location(locator?: SourceLocator) {
  switch (locator?.kind) {
    case "pdf-page":
      return "Page " + locator.pageNumber;
    case "pptx-slide":
      return "Slide " + locator.slideNumber;
    case "docx-paragraph":
      return "Paragraph " + locator.paragraphNumber;
    default:
      return "Location unavailable";
  }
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
      {references.map(({ documentId, segmentId }) => {
        const id = documentId.toLowerCase();
        const item = items[ids.indexOf(id)];
        const summary = sources.find((source) => source.id.toLowerCase() === id);
        const source = item && "result" in item ? item.result.source : undefined;
        const segment = source?.segments.find(
          ({ id }) => id.toLowerCase() === segmentId?.toLowerCase(),
        );
        return (
          <li key={documentId + ":" + (segmentId ?? "")}>
            <p className="font-medium">
              {summary ? sourceTitle(summary) : (source?.fileName ?? "Source")}
            </p>
            {item && "error" in item ? (
              <p role="alert">{item.error}</p>
            ) : (
              segmentId && <p className="text-ed-ink-2">{location(segment?.locator)}</p>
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
          <BookOpen /> Sources ({references.length})
        </Button>
      }
    >
      {() => <CitationDetail references={references} />}
    </Popover>
  );
}
