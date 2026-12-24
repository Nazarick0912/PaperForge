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
  const maxW = Math.ceil(maxWidth - rect.width);
  let h = Math.ceil(maxHeight - rect.height);
  if (!fits(maxW, h)) return withBox(slide, "visual");

  // Minimise the total points added. Only try a wider box if it saves a line
  // (or a row) of height. Stop when the width alone costs more than the best fit.
  let w = 0,
    best = box(maxW, h),
    cost = Infinity;
  while (h >= 0 && w < cost && fits(maxW, h)) {
    w = minimum(w, maxW, (n) => fits(n, h));
    h = minimum(0, h, (n) => fits(w, n));
    if (w + h < cost) {
      best = box(w, h);
      cost = w + h;
    }
    h--;
  }
  return withBox(slide, "visual", best);
}
