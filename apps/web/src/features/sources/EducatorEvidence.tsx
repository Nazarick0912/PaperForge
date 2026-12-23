import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SourceDocument, SourceSegmentEvidence } from "@paperforge/shared";
import {
  ChartView,
  FigureView,
  StructuredTableView,
  VisualPreview,
} from "../../components/sources/EvidenceContent";
import { Button, Chip, RichTextView, serialiseRichText } from "../../components/studio";
import { isPreviewable } from "../../lib/api/sources";

const EXCERPTS_PER_PAGE = 10;

function locationText(
  locator: SourceDocument["warnings"][number]["locator"],
  provenance?: SourceSegmentEvidence["provenance"],
) {
  if (provenance?.kind === "docx")
    return provenance.paragraphNumber ? "Paragraph " + provenance.paragraphNumber : "Document body";
  if (provenance?.kind === "pptx")
    return (
      "Slide " +
      provenance.slideNumber +
      (provenance.section === "speaker-notes" ? " speaker notes" : "")
    );
  if (provenance?.kind === "pdf") return "Page " + provenance.pageNumber;
  switch (locator?.kind) {
    case "pdf-page":
      return "Page " + locator.pageNumber;
    case "docx-paragraph":
      return "Paragraph " + locator.paragraphNumber;
    case "pptx-slide":
      return "Slide " + locator.slideNumber;
  }
}

function Visuals({ source, captions }: { source: SourceDocument; captions: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const visuals = source.ingestion?.unresolvedVisuals ?? [];
  const assets = source.ingestion?.visualAssets ?? [];
  const asset = assets[index];
  const caption = asset && captions.get(asset.id.toLowerCase());
  if (!visuals.length && !assets.length) return null;
  return (
    <details
      className="rounded-ed-panel border border-ed-line p-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">Visuals</summary>
      {open && (
        <>
          {visuals.length > 0 && (
            <ul
              aria-label="Visuals that could not be read"
              className="mt-2 max-h-64 list-disc space-y-1 overflow-auto pl-5 text-sm"
            >
              {visuals.map((visual) => {
                const label = locationText(undefined, visual.provenance);
                return (
                  <li key={visual.id} className="wrap-anywhere">
                    {label && <strong>{label} · </strong>}
                    {visual.explanation}
                  </li>
                );
              })}
            </ul>
          )}
          {asset && (
            <figure className="mt-3 grid gap-2 rounded-ed-control border border-ed-line p-3">
              <figcaption className="grid gap-1 text-sm">
                <strong>{locationText(undefined, asset.provenance) ?? "Document image"}</strong>
                {caption && <span className="wrap-anywhere">{caption}</span>}
              </figcaption>
              {isPreviewable(asset) ? (
                <VisualPreview
                  key={asset.id}
                  sourceId={source.id}
                  asset={asset}
                  caption={caption}
                />
              ) : (
                <p className="text-sm text-ed-ink-3">Preview unavailable</p>
              )}
              {assets.length > 1 && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button compact disabled={!index} onClick={() => setIndex(index - 1)}>
                    Previous visual
                  </Button>
                  <span role="status" className="text-sm text-ed-ink-3">
                    {index + 1} of {assets.length}
                  </span>
                  <Button
                    compact
                    disabled={index >= assets.length - 1}
                    onClick={() => setIndex(index + 1)}
                  >
                    Next visual
                  </Button>
                </div>
              )}
            </figure>
          )}
        </>
      )}
    </details>
  );
}

function Excerpt({ text, entry }: { text: string; entry?: SourceSegmentEvidence }) {
  if (!entry || entry.kind === "text")
    return (
      <p className="whitespace-pre-wrap wrap-anywhere text-sm">
        {entry?.origin === "ai" ? entry.recoveredText : text}
      </p>
    );
  switch (entry.kind) {
    case "table":
      return <StructuredTableView table={entry.table} />;
    case "figure":
      return <FigureView figure={entry.figure} />;
    case "chart":
      return <ChartView chart={entry.chart} />;
    case "equation":
      return (
        <div className="grid gap-2 overflow-auto text-sm">
          {entry.equation.isApproximate && (
            <span className="text-ed-warn">Approximate expression</span>
          )}
          {entry.equation.latex ? (
            <div role="math" aria-label={entry.equation.displayText ?? entry.equation.latex.source}>
              <RichTextView
                value={serialiseRichText([{ text: entry.equation.latex.source, display: true }])}
              />
            </div>
          ) : (
            <p className="whitespace-pre-wrap wrap-anywhere">
              {entry.equation.displayText ?? text}
            </p>
          )}
        </div>
      );
  }
}

export function EducatorEvidence({
  source,
  location,
}: {
  source: SourceDocument;
  location: number;
}) {
  const { entries, captions } = useMemo(() => {
    const evidence = new Map(
      source.ingestion?.segmentEvidence.map((entry) => [entry.segmentId.toLowerCase(), entry]),
    );
    const captions = new Map<string, string>();
    for (const entry of evidence.values()) {
      const caption =
        entry.kind === "figure"
          ? entry.figure.caption
          : entry.kind === "table"
            ? entry.table.caption
            : undefined;
      if (caption) {
        for (const id of entry.visualAssetIds ?? []) captions.set(id.toLowerCase(), caption);
      }
    }
    const entries = source.segments.map((segment) => {
      const entry = evidence.get(segment.id.toLowerCase());
      return {
        segment,
        entry,
        label: locationText(segment.locator, entry?.provenance) ?? "Location unavailable",
      };
    });
    return { entries, captions };
  }, [source]);
  const start = entries.findIndex(
    ({ label }) =>
      label ===
      (source.format === "pdf" ? "Page " : source.format === "pptx" ? "Slide " : "Paragraph ") +
        location,
  );
  const [page, setPage] = useState(Math.max(0, Math.floor(start / EXCERPTS_PER_PAGE)));
  const [reviewWarnings, setReviewWarnings] = useState(false);
  const excerptsHeading = useRef<HTMLHeadingElement>(null);
  const paginating = useRef(false);
  useLayoutEffect(() => {
    if (!paginating.current) return;
    paginating.current = false;
    excerptsHeading.current?.focus({ preventScroll: true });
    excerptsHeading.current?.scrollIntoView?.({ block: "start" });
  }, [page]);
  function goToPage(next: number) {
    paginating.current = true;
    setPage(next);
  }
  const first = page * EXCERPTS_PER_PAGE;
  const last = Math.min(first + EXCERPTS_PER_PAGE, entries.length);
  return (
    <>
      {source.warnings.length > 0 && (
        <details
          className="rounded-ed-panel border border-ed-line p-3"
          onToggle={(event) => setReviewWarnings(event.currentTarget.open)}
        >
          <summary className="cursor-pointer font-semibold">
            Reading warnings ({source.warnings.length})
          </summary>
          {reviewWarnings && (
            <ul className="mt-2 max-h-64 list-disc space-y-1 overflow-auto pl-5 text-sm">
              {source.warnings.map((warning, i) => {
                const label = locationText(warning.locator);
                const message =
                  label && warning.message.toLowerCase().startsWith(label.toLowerCase())
                    ? warning.message.slice(label.length).replace(/^\s*[:·–—-]\s*/, "")
                    : warning.message;
                return (
                  <li key={i} className="wrap-anywhere">
                    {label && <strong>{label} · </strong>}
                    {message}
                  </li>
                );
              })}
            </ul>
          )}
        </details>
      )}
      <Visuals source={source} captions={captions} />
      <section aria-label="Extracted content" className="space-y-3">
        <h3 ref={excerptsHeading} tabIndex={-1} className="text-lg font-semibold">
          Extracted content
        </h3>
        {entries.length === 0 ? (
          <p className="text-sm text-ed-ink-2">No usable content was extracted.</p>
        ) : (
          <>
            {entries.slice(first, last).map(({ segment, entry, label }) => (
              <article
                key={segment.id}
                className="space-y-2 rounded-ed-panel border border-ed-line p-3"
              >
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <h4 className="font-semibold">{label}</h4>
                  {entry?.origin === "ai" && <Chip>Read from image</Chip>}
                </div>
                <Excerpt text={segment.text} entry={entry} />
              </article>
            ))}
            {entries.length > EXCERPTS_PER_PAGE && (
              <div className="flex flex-wrap items-center gap-2">
                <Button compact disabled={page === 0} onClick={() => goToPage(page - 1)}>
                  Previous excerpts
                </Button>
                <span role="status" className="text-sm text-ed-ink-3">
                  {first + 1}–{last} of {entries.length}
                </span>
                <Button
                  compact
                  disabled={last >= entries.length}
                  onClick={() => goToPage(page + 1)}
                >
                  Next excerpts
                </Button>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
