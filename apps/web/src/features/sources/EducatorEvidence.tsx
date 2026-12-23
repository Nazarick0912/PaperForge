import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  SourceDocument,
  SourceOverview,
  SourceSegmentEvidence,
  SourceVisualAsset,
} from "@paperforge/shared";
import {
  ChartView,
  FigureView,
  StructuredTableView,
  VisualPreview,
} from "../../components/sources/EvidenceContent";
import { Button, Chip, RichTextView, serialiseRichText } from "../../components/studio";
import { isPreviewable } from "../../lib/api/sources";

import { locationUnit, sourcePosition } from "../../components/studio/scope";

function assetLocation({ provenance }: SourceVisualAsset) {
  switch (provenance.kind) {
    case "docx":
      return provenance.paragraphNumber
        ? "Paragraph " + provenance.paragraphNumber
        : "Document body";
    case "pptx":
      return "Slide " + provenance.slideNumber;
    case "pdf":
      return "Page " + provenance.pageNumber;
  }
}

function Visuals({ source, captions }: { source: SourceDocument; captions: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const assets = source.ingestion?.visualAssets ?? [];
  const asset = assets[index];
  const caption = asset && captions.get(asset.id.toLowerCase());
  if (!asset) return null;
  return (
    <details
      className="rounded-ed-panel border border-ed-line p-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">Images from this document</summary>
      {open && (
        <>
          {asset && (
            <figure className="mt-3 grid gap-2 rounded-ed-control border border-ed-line p-3">
              <figcaption className="grid gap-1 text-sm">
                <strong>{assetLocation(asset) ?? "Document image"}</strong>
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

type StructuredEntry = Exclude<SourceSegmentEvidence, { kind: "text" }>;

function StructuredContent({ entry }: { entry: StructuredEntry }) {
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
              {entry.equation.displayText ?? "No readable expression"}
            </p>
          )}
        </div>
      );
  }
}

type EvidenceBlock =
  | { kind: "text"; parts: string[]; fromImage: boolean }
  | { kind: "structured"; entry: StructuredEntry };

type ContentGroup = {
  label: string;
  firstPosition?: number;
  lastPosition?: number;
  blocks: EvidenceBlock[];
};

function groupContent(source: SourceDocument, overview?: SourceOverview) {
  const sections = new Map<string, SourceOverview["sections"][number]>();
  for (const section of overview?.sections ?? []) {
    for (const id of section.segmentIds) sections.set(id.toLowerCase(), section);
  }
  const evidence = new Map(
    source.ingestion?.segmentEvidence.map((entry) => [entry.segmentId.toLowerCase(), entry]),
  );
  const groups = new Map<number | string, ContentGroup>();
  const captions = new Map<string, string>();
  const unit = locationUnit(source.format);
  for (const [index, segment] of source.segments.entries()) {
    const id = segment.id.toLowerCase();
    const entry = evidence.get(id);
    const inOverview = sections.get(id);
    if (sections.size && entry?.kind === "text" && entry.origin === "ai" && !inOverview) continue;
    const position = sourcePosition(source, index);
    const section = source.format === "docx" ? inOverview : undefined;
    const key =
      section?.segmentIds[0] ??
      (position === undefined
        ? "body"
        : source.format === "docx"
          ? Math.floor((position - 1) / 10)
          : position);
    const group = groups.get(key) ?? { label: section?.title ?? "", blocks: [] };
    if (position !== undefined) {
      group.firstPosition = Math.min(group.firstPosition ?? position, position);
      group.lastPosition = Math.max(group.lastPosition ?? position, position);
    }
    groups.set(key, group);

    if (entry && entry.kind !== "text") {
      group.blocks.push({ kind: "structured", entry });
      const caption =
        entry.kind === "figure"
          ? entry.figure.caption
          : entry.kind === "table"
            ? entry.table.caption
            : undefined;
      if (caption) {
        for (const id of entry.visualAssetIds ?? []) captions.set(id.toLowerCase(), caption);
      }
    } else {
      const fromImage = entry?.origin === "ai";
      const body = fromImage ? entry.recoveredText : segment.text;
      if (!body) continue;
      const previous = group.blocks.at(-1);
      if (previous?.kind === "text" && previous.fromImage === fromImage) previous.parts.push(body);
      else group.blocks.push({ kind: "text", fromImage, parts: [body] });
    }
  }
  for (const group of groups.values()) {
    if (group.label) continue;
    const { firstPosition: from, lastPosition: to } = group;
    group.label =
      from === undefined
        ? "Document text"
        : from === to
          ? unit + " " + from
          : unit + "s " + from + " to " + to;
  }
  return { groups: [...groups.values()], captions };
}

export function EducatorEvidence({
  source,
  overview,
  location,
}: {
  source: SourceDocument;
  overview?: SourceOverview;
  location: number;
}) {
  const { groups, captions } = useMemo(() => groupContent(source, overview), [source, overview]);
  const firstGroup = groups.findIndex(
    (group) =>
      (group.firstPosition ?? Infinity) <= location &&
      location <= (group.lastPosition ?? -Infinity),
  );
  const [page, setPage] = useState(Math.max(0, firstGroup));
  const heading = useRef<HTMLHeadingElement>(null);
  const paginating = useRef(false);
  const current = Math.min(page, groups.length - 1);
  const group = groups[current];
  const assets = useMemo(
    () => new Map(source.ingestion?.visualAssets.map((asset) => [asset.id.toLowerCase(), asset])),
    [source],
  );
  useLayoutEffect(() => {
    if (!paginating.current) return;
    paginating.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "start" });
  }, [current]);
  function goToPage(next: number) {
    paginating.current = true;
    setPage(next);
  }
  return (
    <>
      <section aria-label="Extracted content" className="space-y-3">
        <h3 ref={heading} tabIndex={-1} className="text-lg font-semibold">
          Extracted content
        </h3>
        {group ? (
          <>
            <article
              aria-label={group.label}
              className="grid min-w-0 gap-3 rounded-ed-panel border border-ed-line p-3"
            >
              <h4 className="font-semibold wrap-anywhere">{group.label}</h4>
              {group.blocks.map((block, index) => {
                if (block.kind === "text") {
                  return (
                    <div key={index} className="grid gap-1">
                      {block.fromImage && (
                        <div>
                          <Chip>Read from image</Chip>
                        </div>
                      )}
                      <p className="text-sm whitespace-pre-wrap wrap-anywhere">
                        {block.parts.join("\n")}
                      </p>
                    </div>
                  );
                }
                const { entry } = block;
                const image =
                  entry.kind === "figure" || entry.kind === "chart"
                    ? entry.visualAssetIds
                        ?.map((id) => assets.get(id.toLowerCase()))
                        .find((item) => item && isPreviewable(item))
                    : undefined;
                return (
                  <div key={entry.segmentId} className="grid min-w-0 gap-2">
                    {entry.origin === "ai" && (
                      <div>
                        <Chip>Read from image</Chip>
                      </div>
                    )}
                    <StructuredContent entry={entry} />
                    {image && (
                      <VisualPreview
                        sourceId={source.id}
                        asset={image}
                        caption={entry.kind === "figure" ? entry.figure.caption : undefined}
                      />
                    )}
                  </div>
                );
              })}
            </article>
            {groups.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                <Button compact disabled={current === 0} onClick={() => goToPage(current - 1)}>
                  Previous
                </Button>
                <span role="status" className="text-sm text-ed-ink-2">
                  {current + 1} of {groups.length}
                </span>
                <Button
                  compact
                  disabled={current === groups.length - 1}
                  onClick={() => goToPage(current + 1)}
                >
                  Next
                </Button>
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-ed-ink-2">No usable content was extracted.</p>
        )}
      </section>
      <Visuals source={source} captions={captions} />
    </>
  );
}
