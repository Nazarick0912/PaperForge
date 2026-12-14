import type { SourceDocument, SourceNormalizedBoundingBox } from "@paperforge/shared";
import { instructionsHeading, sectionHeading, segmentLines } from "./pdf-drafting";

type Segment = SourceDocument["segments"][number];
type Box = SourceNormalizedBoundingBox;
type PdfBounds = ReadonlyMap<string, Box>;
type Cell = { text: string; bounds: Box; segment: Segment };

export const bulletMarker = /^(?:[•●▪◦]|[-–*](?=\s))\s*/;
const numberedOrLetteredMarker = /^(?:(?:\d+|[a-z])[.)]|\([a-z0-9]+\))(?=\s|$)/iu;
const comparisonTitle = /\b(?:vs\.?|versus|compare|comparison|side[- ]by[- ]side)(?=\W|$)/iu;

export function pdfNativeTextBounds(source: SourceDocument): PdfBounds {
  return new Map(
    source.ingestion?.segmentEvidence.flatMap(({ kind, origin, provenance, segmentId }) =>
      kind === "text" && origin === "native" && provenance.kind === "pdf" && provenance.bounds
        ? [[segmentId.toLowerCase(), provenance.bounds] as const]
        : [],
    ),
  );
}

export function isBulletContinuation(from: Box, to: Box, bulletLeft: number, next: string) {
  const height = from.y1 - from.y0;
  const gap = to.y0 - from.y1;
  const indent = to.x0 - bulletLeft;
  return (
    !bulletMarker.test(next) &&
    !numberedOrLetteredMarker.test(next) &&
    !instructionsHeading.test(next) &&
    !sectionHeading.test(next) &&
    indent >= 0.012 &&
    indent <= height * 1.25 &&
    Math.abs(from.x0 - to.x0) <= height &&
    Math.abs(height - (to.y1 - to.y0)) <= height * 0.28 &&
    gap >= -height * 0.15 &&
    gap <= height * 0.35
  );
}

export function joinPdfBulletLines(segments: readonly Segment[], bounds: PdfBounds) {
  const lines: string[] = [];
  let previous: Box | undefined;
  let bulletLeft: number | undefined;
  for (const { id, text } of segments) {
    const position = bounds.get(id.toLowerCase());
    const parts = segmentLines(text);
    const first = parts[0];
    const last = lines.at(-1);
    if (
      previous &&
      position &&
      bulletLeft !== undefined &&
      last &&
      first &&
      parts.length === 1 &&
      isBulletContinuation(previous, position, bulletLeft, first)
    ) {
      lines[lines.length - 1] = `${last} ${first}`;
    } else {
      lines.push(...parts);
      bulletLeft =
        first && parts.length === 1 && bulletMarker.test(first) ? position?.x0 : undefined;
    }
    previous = position;
  }
  return lines;
}

function positionedRows(segments: readonly Segment[], bounds: PdfBounds) {
  const cells = segments
    .flatMap((segment) => {
      const position = bounds.get(segment.id.toLowerCase());
      const [text, ...rest] = segmentLines(segment.text);
      return position && text && rest.length === 0 ? [{ text, bounds: position, segment }] : [];
    })
    .sort((a, b) => a.bounds.y0 - b.bounds.y0);
  const rows: Cell[][] = [];
  for (const cell of cells) {
    const row = rows.at(-1);
    const top = row?.[0]?.bounds.y0;
    if (row && top !== undefined && cell.bounds.y0 - top <= 0.014) row.push(cell);
    else rows.push([cell]);
  }
  return rows.map((row) => row.sort((a, b) => a.bounds.x0 - b.bounds.x0));
}

export function draftPdfComparison(
  segments: readonly Segment[],
  bounds: PdfBounds,
  score: (text: string) => number,
  pointLimit: number,
) {
  const [titleRow, headings, firstRow, ...rest] = positionedRows(segments, bounds);
  const title = titleRow?.[0];
  const [leftHeading, rightHeading] = headings?.slice(-2) ?? [];
  const labelLeft = firstRow?.[0]?.bounds.x0;
  if (
    titleRow?.length !== 1 ||
    !title ||
    !comparisonTitle.test(title.text) ||
    !headings ||
    headings.length > 3 ||
    !leftHeading ||
    !rightHeading ||
    leftHeading.bounds.x1 >= rightHeading.bounds.x0 ||
    firstRow?.length !== 3 ||
    labelLeft === undefined
  )
    return undefined;

  const points = [firstRow, ...rest].flatMap((row, index) => {
    const [label, left, right] = row;
    if (
      row.length !== 3 ||
      !label ||
      !left ||
      !right ||
      Math.abs(label.bounds.x0 - labelLeft) > 0.025 ||
      Math.abs(left.bounds.x0 - leftHeading.bounds.x0) > 0.025 ||
      Math.abs(right.bounds.x0 - rightHeading.bounds.x0) > 0.025 ||
      label.bounds.x1 >= left.bounds.x0 ||
      left.bounds.x1 >= right.bounds.x0
    )
      return [];
    const text = `${label.text} — ${leftHeading.text} → ${left.text} · ${rightHeading.text} → ${right.text}`;
    return [{ row, text, index, score: score(text) }];
  });
  if (points.length < 2) return undefined;
  const chosen = points
    .sort((a, b) => b.score - a.score)
    .slice(0, pointLimit)
    .sort((a, b) => a.index - b.index);
  return {
    title: title.text,
    summary: chosen.map(({ text }) => text).join("\n"),
    sourceSegments: [title, leftHeading, rightHeading, ...chosen.flatMap(({ row }) => row)].map(
      ({ segment }) => segment,
    ),
  };
}
