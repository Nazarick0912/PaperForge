import type { SourceDocument, SourceNormalizedBoundingBox } from "@paperforge/shared";

import {
  codeKind,
  hasCodeExample,
  isLectureTransition,
  lectureEquivalence,
  lectureSentences,
  rankLecturePoints,
} from "./lecture-nlp";
import { isAdministrativeLine, segmentLines } from "./pdf-drafting";
import {
  draftPdfComparison,
  isBulletContinuation,
  pdfNativeTextBounds,
} from "./pdf-teaching-points";

type Segment = SourceDocument["segments"][number];
type Box = SourceNormalizedBoundingBox;
type LectureLine = { text: string; segments: Segment[] };
const shortPhrase = /^(?:[\p{L}\p{M}]+ ){0,3}[\p{L}\p{M}]+$/u;
const bullet = /^(?:[•●▪◦]|[-–*](?=\s)|(?:\d+|[a-z])[.)](?=\s))\s*/i;
const productionRule = /^[\p{L}][\p{L}\p{N}_-]*\s+(?:→|->)\s+\S/u;
const pointLimit = 4;
const numberedLabel = /^\d+[.)]\s+(?:\p{L}[\p{L}\p{M}-]*\s){0,3}\p{L}[\p{L}\p{M}-]*$/u;
const frontMatter =
  /^(?:contents|table of contents|(?:learning )?objectives?|goals? and objectives?|references(?:\s*&\s*resources)?|bibliography)\s*[:.]?$/i;

function wrapsPdfLine(from: Box, to: Box, previous: string, next: string) {
  const height = from.y1 - from.y0;
  const gap = to.y0 - from.y1;
  if (
    !next ||
    bullet.test(next) ||
    lectureEquivalence.test(next) ||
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

function attachPdfExplanations(lines: LectureLine[], bounds: ReadonlyMap<string, Box>) {
  const paired: LectureLine[] = [];
  let label: LectureLine | undefined;
  for (const line of lines) {
    const firstId = line.segments[0]?.id.toLowerCase();
    const priorId = label?.segments.at(-1)?.id.toLowerCase();
    const to = firstId ? bounds.get(firstId) : undefined;
    const from = priorId ? bounds.get(priorId) : undefined;
    const startsLabel = numberedLabel.test(line.text);
    if (label && from && to && !bullet.test(line.text)) {
      const height = from.y1 - from.y0;
      const gap = to.y0 - from.y1;
      const firstExplanation = label.segments.length === 1;
      if (
        Math.abs(from.x0 - to.x0) <= 0.018 &&
        gap >= 0 &&
        gap <= height * 0.55 &&
        (!firstExplanation || to.y1 - to.y0 < height * 0.85)
      ) {
        label.text += (firstExplanation ? " — " : " ") + line.text;
        label.segments.push(...line.segments);
        continue;
      }
    }
    paired.push(line);
    label = startsLabel ? line : undefined;
  }
  return paired;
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
  const nativeBounds = source.format === "pdf" ? pdfNativeTextBounds(source) : undefined;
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
    const selectedSegments = group.filter(({ id }) => selected(id));
    if (nativeBounds?.size) {
      const comparison = draftPdfComparison(selectedSegments, nativeBounds, score, pointLimit);
      if (comparison)
        return [
          {
            segments: comparison.sourceSegments,
            lecturePlan: { title: comparison.title, summary: comparison.summary },
          },
        ];
    }
    const isCodeExample = hasCodeExample(
      selectedSegments.flatMap(({ text }) => segmentLines(text)),
    );
    const lines: LectureLine[] = [];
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
      const touchesCode = isCodeExample && (parts.some(codeKind) || (last && codeKind(last.text)));
      const bulletStart = last?.segments[0] && bounds.get(last.segments[0].id.toLowerCase());
      if (
        last &&
        from &&
        to &&
        next &&
        !touchesCode &&
        (wrapsPdfLine(from, to, last.text, next) ||
          (bulletStart &&
            bullet.test(last.text) &&
            isBulletContinuation(from, to, bulletStart.x0, next)))
      ) {
        const separator = /[\p{L}][-\u00AD]$/u.test(last.text) && /^\p{Ll}/u.test(next) ? "" : " ";
        last.text += `${separator}${next}`;
        last.segments.push(segment);
        parts.shift();
      }
      lines.push(...parts.map((text) => ({ text, segments: [segment] })));
      previous = segment;
    }

    const teachingLines =
      isCodeExample || !nativeBounds?.size ? lines : attachPdfExplanations(lines, nativeBounds);
    const first = teachingLines[0];
    if (!first || frontMatter.test(first.text)) return [];
    const heading =
      teachingLines.length > 1 &&
      first.segments[0] === group[0] &&
      first.text.length <= 96 &&
      !/[.!?。！？]$/.test(first.text) &&
      !bullet.test(first.text) &&
      !(isCodeExample && codeKind(first.text)) &&
      !productionRule.test(first.text)
        ? first
        : undefined;
    const candidates = (heading ? teachingLines.slice(1) : teachingLines)
      .flatMap((line) => {
        if (isAdministrativeLine(line.text)) return [];
        const explicitBullet = bullet.test(line.text);
        const text = line.text.replace(bullet, "").replace(/\u00AD/g, "");
        if (isLectureTransition(text)) return [];
        const code = isCodeExample && !explicitBullet ? codeKind(text) : undefined;
        if (code === "comment") return [];
        const rule = productionRule.test(text);
        const units = explicitBullet || rule || code ? [text] : lectureSentences(text);
        return units.flatMap((unit) => {
          const readable =
            /\p{L}{2,}/u.test(unit) && (unit.split(/\s+/).length >= 3 || explicitBullet);
          if (!rule && !code && !readable) return [];
          return [{ ...line, text: unit, rule, code, score: score(unit) }];
        });
      })
      .map((point, index) => ({ ...point, index }));
    const quotedPhrases = new Set<string>();
    for (const { text } of candidates) {
      for (const [, quotation] of text.matchAll(/["“]([^"”]+)["”]/g)) {
        if (!quotation) continue;
        const words = quotation.toLowerCase().split(" ");
        quotedPhrases.add(words.join(" "));
        if (words.length >= 4) quotedPhrases.add(words.slice(1).join(" "));
      }
    }
    const eligiblePoints = candidates.filter(
      ({ text }) => !shortPhrase.test(text) || !quotedPhrases.has(text.toLowerCase()),
    );
    const substantive = eligiblePoints.filter(
      ({ code, score }) => (code !== "control" && code !== "setup") || score > 0,
    );
    const points = rankLecturePoints(
      substantive.length > 0 ? substantive : eligiblePoints,
      heading?.text ?? "",
      pointLimit,
    );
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
