import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { BookOpen } from "lucide-react";
import type { SourceDocument, SourceReference, SourceRetrieval } from "@paperforge/shared";
import {
  ImageReadingLabel,
  StructuredContent,
  type StructuredEntry,
} from "../sources/EvidenceContent";
import { Button } from "./Controls";
import { Popover } from "./Overlays";
import { locationLabel, locationUnit, segmentText, sourcePosition } from "./scope";
import { requestSource } from "../../lib/api/sources";
import { isApiClientError } from "../../lib/api/errors";
import { errorMessage, sourceTitle, useLibrary } from "../../lib/workspace";

const LONG_PASSAGE = 480;

type TextBlock = { kind: "text"; text: string; fromImage?: boolean };
type Passage = { positions: number[]; last: number; blocks: (TextBlock | StructuredEntry)[] };

function joinLines(format: SourceDocument["format"], text: string, next: string) {
  // PDF text arrives one printed line at a time. Rejoin sentences that wrapped.
  const wrapped =
    format === "pdf" && text.slice(text.lastIndexOf("\n") + 1).length > 40 && /^\p{Ll}/u.test(next);
  return text + (wrapped ? " " : "\n") + next;
}

function citedPassages(source: SourceDocument, references: SourceReference[]) {
  const wanted = new Set(references.flatMap(({ segmentId }) => segmentId?.toLowerCase() ?? []));
  const passages: Passage[] = [];
  source.segments.forEach(({ id }, index) => {
    if (!wanted.delete(id.toLowerCase())) return;
    const position = sourcePosition(source, index);
    let passage = passages.at(-1);
    const adjacent = passage?.last === index - 1;
    // Word paragraphs are short, so neighbours read better together. Pages and slides stay apart.
    if (!passage || (source.format === "docx" ? !adjacent : passage.positions[0] !== position)) {
      passage = { positions: position === undefined ? [] : [position], last: index, blocks: [] };
      passages.push(passage);
    } else {
      if (!adjacent) passage.blocks.push({ kind: "text", text: "…" });
      if (position !== undefined) passage.positions.push(position);
      passage.last = index;
    }
    const evidence = source.ingestion?.segmentEvidence[index];
    if (evidence && evidence.kind !== "text") {
      passage.blocks.push(evidence);
      return;
    }
    const previous = passage.blocks.at(-1);
    const fromImage = evidence?.origin === "ai";
    const text = segmentText(source, index);
    if (adjacent && previous?.kind === "text" && !previous.fromImage && !fromImage)
      previous.text = joinLines(source.format, previous.text, text);
    else passage.blocks.push({ kind: "text", text, fromImage });
  });
  return { passages, missing: wanted.size };
}

function CitedPassage({ location, blocks }: { location: string; blocks: Passage["blocks"] }) {
  const [open, setOpen] = useState(false);
  const long = blocks.some((block) => block.kind === "text" && block.text.length > LONG_PASSAGE);
  const passageId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (toggle.current && document.activeElement === toggle.current)
      toggle.current.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [open]);
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <p className="text-[13px] font-medium text-ed-ink-2">{location}</p>
        {long && (
          <button
            ref={toggle}
            type="button"
            aria-controls={passageId}
            aria-expanded={open}
            className="min-h-11 font-medium text-ed-accent hover:underline sm:min-h-8"
            onClick={() => setOpen(!open)}
          >
            {open ? "Show less" : "Show full passage"}
          </button>
        )}
      </div>
      <div
        id={passageId}
        role={open ? "group" : undefined}
        aria-label={open ? location : undefined}
        tabIndex={open ? 0 : undefined}
        className="mt-1 grid min-w-0 gap-2 border-l-2 border-ed-line-strong pl-3"
      >
        {blocks.map((block, i) => (
          <div key={i} className="grid min-w-0 gap-1">
            {(block.kind === "text" ? block.fromImage : block.origin === "ai") && (
              <ImageReadingLabel />
            )}
            {block.kind === "text" ? (
              <p
                className={
                  "whitespace-pre-wrap" +
                  (block.text.length > LONG_PASSAGE && !open ? " line-clamp-6" : "")
                }
              >
                {block.text}
              </p>
            ) : (
              <StructuredContent entry={block} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function CitedSource({
  source,
  references,
  inLibrary,
}: {
  source: SourceDocument;
  references: SourceReference[];
  inLibrary: boolean;
}) {
  const { passages, missing } = citedPassages(source, references);
  const page = passages[0]?.positions[0];
  return (
    <div className="mt-1 grid gap-2">
      {references.some(({ segmentId }) => !segmentId) && (
        <p className="text-ed-ink-2">Whole document</p>
      )}
      {passages.map(({ positions, blocks }, index) => (
        <CitedPassage
          key={index}
          location={locationLabel(locationUnit(source.format), positions) || "Location unavailable"}
          blocks={blocks}
        />
      ))}
      {missing > 0 && (
        <p className="text-ed-warn">
          {missing === 1 ? "A cited passage" : missing + " cited passages"} can't be found in this
          document.
        </p>
      )}
      {inLibrary && (
        <Link
          className="justify-self-start py-1 font-medium text-ed-accent underline-offset-2 hover:underline"
          to={
            "/sources?" + new URLSearchParams({ open: source.id, ...(page && { page: page + "" }) })
          }
        >
          Open in Source Library
        </Link>
      )}
    </div>
  );
}

type Item = { result: SourceRetrieval } | { error: string } | "removed";

function CitationDetail({ references }: { references: SourceReference[] }) {
  const { sources } = useLibrary();
  const [attempt, retry] = useState(0);
  const [loaded, setLoaded] = useState<{ references: SourceReference[]; items: Item[] }>();
  const items = loaded?.references === references ? loaded.items : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const ids = [...new Set(references.map(({ documentId }) => documentId.toLowerCase()))];
    void Promise.all(
      ids.map(async (id): Promise<Item> => {
        try {
          return { result: await requestSource(id, controller.signal) };
        } catch (error) {
          if (isApiClientError(error) && error.status === 404) return "removed";
          return { error: errorMessage(error) };
        }
      }),
    ).then((details) => {
      if (!controller.signal.aborted) setLoaded({ references, items: details });
    });
    return () => controller.abort();
  }, [references, attempt]);
  if (!items) return <p role="status">Loading sources…</p>;
  const ids = [...new Set(references.map(({ documentId }) => documentId.toLowerCase()))];
  return (
    <ul className="grid gap-4 text-sm wrap-anywhere">
      {ids.map((id, index) => {
        const item = items[index];
        const summary = sources.find((source) => source.id.toLowerCase() === id);
        const source =
          typeof item === "object" && "result" in item ? item.result.source : undefined;
        const refs = references.filter((ref) => ref.documentId.toLowerCase() === id);
        return (
          <li key={id} className="min-w-0">
            <p className="font-medium">
              {summary ? sourceTitle(summary) : (source?.fileName ?? "Source")}
            </p>
            {item === "removed" ? (
              <p className="text-ed-warn">
                This source is no longer in your library, so the cited passage can't be shown.
              </p>
            ) : item && "error" in item ? (
              <p role="alert">{item.error}</p>
            ) : (
              source && <CitedSource source={source} references={refs} inLibrary={!!summary} />
            )}
          </li>
        );
      })}
      {items.some((item) => typeof item === "object" && "error" in item) && (
        <li>
          <Button
            compact
            onClick={({ currentTarget }) => {
              currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus();
              setLoaded(undefined);
              retry((previous) => previous + 1);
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
  const count = new Set(references.map((ref) => ref.documentId.toLowerCase())).size;
  return (
    <Popover
      label="Sources"
      className="max-h-[45dvh] w-[26rem] max-w-[calc(100vw-2rem)]"
      trigger={
        <Button
          compact
          variant="ghost"
          className="ed-citation text-ed-accent"
          aria-label={`Sources (${count})`}
        >
          <BookOpen />
          <span>
            <span className="ed-citation-label">Sources (</span>
            {count}
            <span className="ed-citation-label">)</span>
          </span>
        </Button>
      }
    >
      {() => <CitationDetail references={references} />}
    </Popover>
  );
}
