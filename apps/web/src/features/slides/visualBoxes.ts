import { useEffect, useState } from "react";
import {
  slidePresentation,
  slideVisual,
  type SlideThemeId,
  type SourceDocument,
} from "@paperforge/shared";
import { measureEquation } from "../../components/studio/VisualPreview";
import { requestSource } from "../../lib/api/sources";
import type { SlideDoc } from "../../lib/workspace";
import { withBox } from "./boxes";

const moved = (slide: SlideDoc) => !!slide.boxes?.visual && slide.sourceReferences.length > 0;

/**
 * Credits for cited visuals whose box was moved. Sources are kept rather than finished text,
 * so a figure that adds a citation can be fitted in the same edit that adds it.
 */
export function useBoxCitations(slides: SlideDoc[]) {
  // Null marks a source that failed. The credit and export checks already report it.
  const [sources, setSources] = useState(() => new Map<string, SourceDocument | null>());
  const wanted = slides
    .filter(moved)
    .flatMap((slide) => slide.sourceReferences.map((r) => r.documentId.toLowerCase()));
  const missing = JSON.stringify([...new Set(wanted)].filter((id) => !sources.has(id)).sort());
  useEffect(() => {
    if (missing === "[]") return;
    const controller = new AbortController();
    void Promise.all(
      (JSON.parse(missing) as string[]).map(async (id) => {
        try {
          return [id, (await requestSource(id, controller.signal)).source] as const;
        } catch {
          return [id, null] as const;
        }
      }),
    ).then((rows) => {
      if (!controller.signal.aborted) setSources((current) => new Map([...current, ...rows]));
    });
    return () => controller.abort();
  }, [missing]);
  return {
    pending: missing !== "[]",
    addSource: (source: SourceDocument) =>
      setSources((current) => new Map(current).set(source.id.toLowerCase(), source)),
    /** The unwrapped credit. Callers wrap it for their own theme and width. */
    citation: (slide: SlideDoc) => {
      if (!moved(slide)) return;
      const refs = slide.sourceReferences;
      const docs = refs.flatMap((r) => sources.get(r.documentId.toLowerCase()) ?? []);
      return slidePresentation
        .citationLines(refs, docs, Number.MAX_SAFE_INTEGER, "Arial")
        ?.join("\n");
    },
  };
}

function minimum(low: number, high: number, fits: (n: number) => boolean) {
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

// Inclusive ranges of whole-point growth, split where the diagram changes rows.
function ranges(start: number, end: number, breaks: number[]) {
  const last = Math.ceil(end - start);
  const bounds = [
    0,
    ...breaks
      .filter((n) => n > start && n <= end)
      .map((n) => Math.ceil(n - start))
      .sort((a, b) => a - b),
    last + 1,
  ];
  return bounds.slice(1).map((n, i) => ({ min: bounds[i]!, max: n - 1 }));
}

export function fitVisualBox<T extends SlideDoc>(
  slide: T,
  theme: SlideThemeId,
  citation?: string,
): T {
  const rect = slide.boxes?.visual;
  const shown = slideVisual(slide);
  if (!rect || !shown) return slide;
  const visual = shown;
  const font = slidePresentation.themes[theme].body.label;
  const cited = slide.sourceReferences.length > 0;
  const { right, bottom } = slidePresentation.boxLimits.visual;
  const maxWidth = right - rect.x,
    maxHeight = bottom - rect.y;
  const box = (w: number, h: number) => ({
    ...rect,
    width: Math.min(maxWidth, rect.width + w),
    height: Math.min(maxHeight, rect.height + h),
  });
  function fits(w: number, h: number) {
    const area = box(w, h);
    return (
      (!citation || slidePresentation.wrapCitation(citation, area.width, font).length <= 2) &&
      !slidePresentation.visualArea(visual, area, font, cited, measureEquation).error
    );
  }
  if (fits(0, 0)) return slide;
  const widths: number[] = [],
    heights: number[] = [];
  if (visual.kind === "diagram" && visual.structure === "process" && visual.labels.length <= 4) {
    const { gridWidth, verticalWidth, gridHeight, verticalHeight } =
      slidePresentation.diagramBreakpoints(visual.labels.length);
    const credit = cited ? 40 : 0;
    widths.push(gridWidth, verticalWidth);
    heights.push(gridHeight + credit, verticalHeight + credit);
  }
  let best: typeof rect | undefined;
  let cost = Infinity;
  // Inside a fixed row arrangement we only need to try a wider box if it
  // saves height. Search all arrangements before reverting to auto placement.
  for (const width of ranges(rect.width, maxWidth, widths))
    for (const height of ranges(rect.height, maxHeight, heights)) {
      let w = width.min,
        h = height.max;
      while (h >= height.min && w + height.min < cost && fits(width.max, h)) {
        w = minimum(w, width.max, (n) => fits(n, h));
        h = minimum(height.min, h, (n) => fits(w, n));
        if (w + h < cost) {
          best = box(w, h);
          cost = w + h;
        }
        h--;
      }
    }
  return withBox(slide, "visual", best);
}
