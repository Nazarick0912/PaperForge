import { useEffect, useState } from "react";
import { slidePresentation, type SlideThemeId, type SourceReference } from "@paperforge/shared";
import { loadCitation, measureEquation } from "../../components/studio/VisualPreview";
import type { SlideDoc } from "../../lib/workspace";
import { withBox } from "./boxes";

function key(slide: SlideDoc) {
  return slide.boxes?.visual && slide.sourceReferences.length
    ? JSON.stringify(slide.sourceReferences)
    : "";
}

// Fetch the unwrapped credits only when the set of moved, cited visuals changes.
// Rewrap locally for every theme and width, including the visual dialog preview.
export function useBoxCitations(slides: SlideDoc[]) {
  const keys = JSON.stringify([...new Set(slides.map(key).filter(Boolean))].sort());
  const [loaded, setLoaded] = useState<{ keys: string; lines: Map<string, string> }>();
  useEffect(() => {
    if (keys === "[]") return;
    const controller = new AbortController();
    const lines = new Map<string, string>();
    void Promise.all(
      (JSON.parse(keys) as string[]).map(async (k) => {
        try {
          const text = await loadCitation(
            JSON.parse(k) as SourceReference[],
            { x: 0, y: 0, width: Number.MAX_SAFE_INTEGER, height: 32 },
            "academic-clean",
            controller.signal,
          );
          lines.set(k, text);
        } catch {
          // Missing sources are reported by the existing credit and export checks.
        }
      }),
    ).then(() => {
      if (!controller.signal.aborted) setLoaded({ keys, lines });
    });
    return () => controller.abort();
  }, [keys]);
  return {
    pending: keys !== "[]" && loaded?.keys !== keys,
    citation: (slide: SlideDoc) => loaded?.lines.get(key(slide)),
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
  if (!rect || slide.layout !== "titleAndContent" || !slide.visual) return slide;
  const { visual } = slide;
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
