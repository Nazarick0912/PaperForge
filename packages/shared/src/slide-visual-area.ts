import type { SlideMaths, SlideVisual } from "./schemas/slides/visual.js";
import type { SourceReference } from "./schemas/source-primitives.js";
import type { SourceDocument } from "./schemas/source-document.js";
import { measureText, wrapText, type SlideFont } from "./slide-text.js";
import { chartLayout } from "./slide-chart-layout.js";
import { diagramLayout } from "./slide-diagram-layout.js";
import { codeLayout, tableLayout, type VisualRect } from "./slide-visual-layout.js";

export type MeasureEquation = (visual: SlideMaths) => { width: number; height: number };
export type VisualArea = VisualRect & {
  visual: SlideVisual;
  size: number;
  citation?: VisualRect;
  error?: string;
};
export function visualArea(
  visual: SlideVisual,
  rect: VisualRect,
  font: SlideFont,
  cited: boolean,
  measure?: MeasureEquation,
): VisualArea {
  const height = rect.height - (cited ? 40 : 0);
  const box = { ...rect, height };
  const citation = cited ? { ...rect, y: rect.y + height + 8, height: 32 } : undefined;
  let size: number | undefined, error: string | undefined;
  switch (visual.kind) {
    case "figure":
      size = Math.min(rect.width, height) >= 160 ? 1 : undefined;
      break;
    case "table":
      size = tableLayout(visual, box, font)?.size;
      break;
    case "diagram":
      size = diagramLayout(visual, box, font)?.size;
      break;
    case "chart":
      size = chartLayout(visual, box, font)?.size;
      break;
    case "code":
      size = codeLayout(visual.block.text, box)?.size;
      break;
    case "maths": {
      try {
        const bounds = measure?.(visual) ?? { width: 12, height: 4 };
        const fit = Math.floor(
          Math.min(28, (box.width - 20) / bounds.width, (box.height - 16) / bounds.height),
        );
        if (fit >= 12) size = fit;
      } catch (e) {
        error = e instanceof Error ? e.message : "Check the formula.";
      }
    }
  }
  const strings = visualStrings(visual);
  if (strings.some((text) => /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(text)))
    error = "Remove the hidden control characters in the visual.";
  if (!size)
    error ??=
      "Shorten the " +
      (visual.kind === "maths"
        ? "equation"
        : visual.kind === "chart"
          ? "chart labels"
          : visual.kind === "diagram" && visual.links.some(({ label }) => label)
            ? "diagram or its link labels"
            : visual.kind) +
      " to fit a page at 12 pt.";
  return { ...box, visual, citation, size: size ?? 0, error };
}

/** Every piece of text a visual shows. */
function visualStrings(visual: SlideVisual): string[] {
  switch (visual.kind) {
    case "table":
      return [...visual.header, ...visual.rows.flat()];
    case "code":
      return [visual.block.text];
    case "maths":
      return [visual.block.latex];
    case "diagram":
      return [...visual.labels, ...visual.links.flatMap(({ label }) => label ?? [])];
    case "chart":
      return [
        visual.title ?? "",
        visual.xLabel ?? "",
        visual.yLabel ?? "",
        ...visual.categories,
        ...visual.series.map(({ name }) => name),
      ];
    case "figure":
      return [visual.altText];
  }
}

export function citationLines(
  refs: SourceReference[],
  documents: SourceDocument[],
  width: number,
  font: SlideFont,
) {
  const groups = new Map<string, Set<string>>();
  for (const ref of refs) {
    const doc = documents.find((d) => d.id.toLowerCase() === ref.documentId.toLowerCase());
    if (!doc) return;
    const locations = groups.get(doc.id) ?? new Set<string>();
    groups.set(doc.id, locations);
    if (!ref.segmentId) continue;
    const index = doc.segments.findIndex(
      (s) => s.id.toLowerCase() === ref.segmentId!.toLowerCase(),
    );
    if (index < 0) return;
    const p = doc.segments[index]!.locator ?? doc.ingestion?.segmentEvidence[index]?.provenance;
    locations.add(
      p && "pageNumber" in p
        ? "p. " + p.pageNumber
        : p && "slideNumber" in p
          ? "slide " + p.slideNumber
          : p && "paragraphNumber" in p && p.paragraphNumber
            ? "para. " + p.paragraphNumber
            : "passage " + (index + 1),
    );
  }
  const labels = Array.from(groups, ([id, locations]) =>
    [documents.find((d) => d.id === id)!.fileName, ...locations].join(", "),
  );
  const text = (labels.length > 1 ? "Sources: " : "Source: ") + labels.join("  ·  ");
  return wrapCitation(text, width, font);
}

export function wrapCitation(text: string, width: number, font: SlideFont) {
  return wrapText(measureText([{ type: "text", text }], font), 12, width).map((line) =>
    line.inlines.map((i) => i.text).join(""),
  );
}
