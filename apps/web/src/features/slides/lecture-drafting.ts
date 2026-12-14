import type { SourceDocument, SourceNormalizedBoundingBox } from "@paperforge/shared";

import { isAdministrativeLine, segmentLines } from "./pdf-drafting";

type Segment = SourceDocument["segments"][number];
type Box = SourceNormalizedBoundingBox;
const shortPhrase = /^(?:[\p{L}\p{M}]+ ){0,3}[\p{L}\p{M}]+$/u;
const bullet = /^(?:[•●▪◦]|[-–*](?=\s)|(?:\d+|[a-z])[.)](?=\s))\s*/i;
const productionRule = /^[\p{L}][\p{L}\p{N}_-]*\s+(?:→|->)\s+\S/u;
const frontMatter =
  /^(?:contents|table of contents|(?:learning )?objectives?|goals? and objectives?|references(?:\s*&\s*resources)?|bibliography)\s*[:.]?$/i;

function wrapsPdfLine(from: Box, to: Box, previous: string, next: string) {
  const height = from.y1 - from.y0;
  const gap = to.y0 - from.y1;
  if (
    !next ||
    bullet.test(next) ||
    /[.!?。！？]$/.test(previous) ||
    (/[\])”»]$/.test(previous) && /^\p{Lu}/u.test(next)) ||
    Math.abs(from.x0 - to.x0) > 0.018 ||
    Math.abs(height - (to.y1 - to.y0)) > height * 0.28 ||
    gap < -height * 0.22 ||
    gap > height * 0.42
  ) {
    return false;
  }
  return (
    gap <= height * 0.15 ||
    /^\p{Ll}/u.test(next) ||
    /(?:[,/–-]|\b(?:and|or|of|the|to|in|where))$/iu.test(previous)
  );
}

function isDiagramLabel(text: string, box: Box, visuals: readonly Box[]) {
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  return (
    shortPhrase.test(text) &&
    width <= height * 4 &&
    visuals.some((visual) => {
      const overlap = Math.min(box.x1, visual.x1) - Math.max(box.x0, visual.x0);
      const gap = Math.max(visual.y0 - box.y1, box.y0 - visual.y1);
      return overlap >= width * 0.5 && gap <= height * 0.75;
    })
  );
}

function isAlignedRuleExample(rule: string, example: string, from: Box, to: Box) {
  const overlap = Math.min(from.y1, to.y1) - Math.max(from.y0, to.y0);
  return (
    productionRule.test(rule) &&
    !productionRule.test(example) &&
    !bullet.test(example) &&
    to.x0 - from.x1 >= 0.02 &&
    overlap >= Math.max(from.y1 - from.y0, to.y1 - to.y0) * 0.75
  );
}

export function sourceLocation(segment?: Segment) {
  const locator = segment?.locator;
  switch (locator?.kind) {
    case "pdf-page":
      return `page ${locator.pageNumber}`;
    case "pptx-slide":
      return `slide ${locator.slideNumber}`;
    case "docx-paragraph":
      return `paragraph ${locator.paragraphNumber}`;
  }
}

export function lecturePlans(
  source: SourceDocument,
  segments: Segment[],
  selected: (id: string) => boolean,
  score: (text: string) => number,
) {
  const bounds = new Map(
    source.ingestion?.segmentEvidence.flatMap(({ provenance, segmentId }) =>
      provenance.kind === "pdf" && provenance.bounds
        ? [[segmentId.toLowerCase(), provenance.bounds] as const]
        : [],
    ),
  );
  const visualsByPage = new Map<number, Box[]>();
  for (const { provenance } of source.ingestion?.unresolvedVisuals ?? []) {
    if (provenance.kind !== "pdf" || !provenance.bounds) continue;
    const { pageNumber, bounds } = provenance;
    const visuals = visualsByPage.get(pageNumber) ?? [];
    visuals.push(bounds);
    visualsByPage.set(pageNumber, visuals);
  }
  const groups = new Map<string, Segment[]>();
  for (const [index, segment] of segments.entries()) {
    const location = sourceLocation(segment) ?? `excerpt ${index + 1}`;
    const group = groups.get(location);
    if (group) group.push(segment);
    else groups.set(location, [segment]);
  }

  return [...groups].flatMap(([location, group]) => {
    const lines: { text: string; segments: Segment[] }[] = [];
    let previous: Segment | undefined;
    for (const segment of group) {
      if (!selected(segment.id)) {
        previous = undefined;
        continue;
      }
      const parts = segmentLines(
        segment.text
          .replace(/[\uFB00-\uFB06]/g, (ligature) => ligature.normalize("NFKC"))
          .replace(/\p{Co}+/gu, "[unreadable symbol]"),
      );
      const last = lines.at(-1);
      const from = previous && bounds.get(previous.id.toLowerCase());
      const to = bounds.get(segment.id.toLowerCase());
      const page = segment.locator?.kind === "pdf-page" && segment.locator.pageNumber;
      if (
        to &&
        page &&
        parts.length === 1 &&
        isDiagramLabel(parts[0] ?? "", to, visualsByPage.get(page) ?? [])
      ) {
        previous = undefined;
        continue;
      }
      const next = parts[0];
      if (
        last?.segments.length === 1 &&
        from &&
        to &&
        next &&
        parts.length === 1 &&
        isAlignedRuleExample(last.text, next, from, to)
      ) {
        last.text += ` — ${next}`;
        last.segments.push(segment);
        previous = undefined;
        continue;
      }
      if (last && from && to && next && wrapsPdfLine(from, to, last.text, next)) {
        const separator = /[\p{L}][-\u00AD]$/u.test(last.text) && /^\p{Ll}/u.test(next) ? "" : " ";
        last.text += `${separator}${next}`;
        last.segments.push(segment);
        parts.shift();
      }
      lines.push(...parts.map((text) => ({ text, segments: [segment] })));
      previous = segment;
    }

    const first = lines[0];
    if (!first || frontMatter.test(first.text)) return [];
    const heading =
      lines.length > 1 &&
      first.segments[0] === group[0] &&
      first.text.length <= 96 &&
      !/[.!?。！？]$/.test(first.text) &&
      !bullet.test(first.text) &&
      !productionRule.test(first.text)
        ? first
        : undefined;
    const candidates = (heading ? lines.slice(1) : lines).flatMap((line, index) => {
      if (isAdministrativeLine(line.text)) return [];
      const text = line.text.replace(bullet, "").replace(/\u00AD/g, "");
      const rule = productionRule.test(text);
      const readablePoint =
        /\p{L}{2,}/u.test(text) && (text.split(/\s+/).length >= 3 || bullet.test(line.text));
      if (!rule && !readablePoint) return [];
      return [{ ...line, text, index, rule, score: score(text) }];
    });
    const quotedPhrases = new Set<string>();
    for (const { text } of candidates) {
      for (const [, quotation] of text.matchAll(/["“]([^"”]+)["”]/g)) {
        if (!quotation) continue;
        const words = quotation.toLowerCase().split(" ");
        quotedPhrases.add(words.join(" "));
        if (words.length >= 4) quotedPhrases.add(words.slice(1).join(" "));
      }
    }
    const eligiblePoints = [
      ...new Map(candidates.map((point) => [point.text, point])).values(),
    ].filter(({ text }) => !shortPhrase.test(text) || !quotedPhrases.has(text.toLowerCase()));
    const firstRule = eligiblePoints.find(({ rule }) => rule);
    const points = eligiblePoints
      .sort((a, b) => b.score - a.score || Number(b === firstRule) - Number(a === firstRule))
      .slice(0, 4)
      .sort((a, b) => a.index - b.index);
    if (points.length === 0) return [];
    const contributing = [
      ...(heading?.segments ?? []),
      ...points.flatMap((point) => point.segments),
    ];
    return [
      {
        segments: [...new Map(contributing.map((segment) => [segment.id, segment])).values()],
        lecturePlan: {
          title: heading?.text ?? location.charAt(0).toUpperCase() + location.slice(1),
          summary: points.map(({ text }) => text).join("\n"),
        },
      },
    ];
  });
}
