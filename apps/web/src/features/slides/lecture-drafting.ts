import type { SourceDocument } from "@paperforge/shared";

import { isAdministrativeLine, segmentLines } from "./pdf-drafting";

type Segment = SourceDocument["segments"][number];
const bullet = /^(?:[•●▪◦]|[-–*](?=\s)|(?:\d+|[a-z])[.)](?=\s))\s*/i;
const frontMatter =
  /^(?:contents|table of contents|(?:learning )?objectives?|goals? and objectives?|references(?:\s*&\s*resources)?|bibliography)\s*[:.]?$/i;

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
        ? [[segmentId, provenance.bounds] as const]
        : [],
    ),
  );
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
      const parts = segmentLines(segment.text.replace(/\p{Co}+/gu, "[unreadable symbol]"));
      const last = lines.at(-1);
      const from = previous && bounds.get(previous.id);
      const to = bounds.get(segment.id);
      const gap = from && to ? to.y0 - from.y1 : undefined;
      if (
        last &&
        from &&
        to &&
        gap !== undefined &&
        gap >= -0.004 &&
        gap <= 0.008 &&
        Math.abs(from.x0 - to.x0) <= 0.018 &&
        Math.abs(from.y1 - from.y0 - (to.y1 - to.y0)) <= 0.015 &&
        !/[.!?。！？]$/.test(last.text) &&
        parts[0] &&
        !bullet.test(parts[0])
      ) {
        last.text += ` ${parts.shift()}`;
        last.segments.push(segment);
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
      !bullet.test(first.text)
        ? first
        : undefined;
    const candidates = (heading ? lines.slice(1) : lines).flatMap((line, index) => {
      if (isAdministrativeLine(line.text) || !line.text.match(/\p{L}{2,}/u)) return [];
      const text = line.text.replace(bullet, "");
      if (text.split(/\s+/).length < 3 && !bullet.test(line.text)) return [];
      return [{ ...line, text, index, score: score(text) }];
    });
    const points = [...new Map(candidates.map((point) => [point.text, point])).values()]
      .sort((a, b) => b.score - a.score)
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
