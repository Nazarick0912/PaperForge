import { useLayoutEffect, useRef, useState } from "react";

export const compactLimit = 5;
export const desktopQuery = "(min-width: 64rem)";

export function usePageSize(rowHeightRem: number, fallback: number, measureArea = true) {
  const area = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = useState(fallback);

  useLayoutEffect(() => {
    const element = area.current;
    if (!measureArea || !element || typeof window.matchMedia !== "function") return;
    const desktop = window.matchMedia(desktopQuery);
    const measure = () => {
      const height = desktop.matches ? element.clientHeight : 0;
      if (height <= 0) {
        setPageSize(fallback);
        return;
      }
      const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const rowHeight = rowHeightRem * rootFontSize;
      setPageSize(Math.max(1, Math.floor(height / rowHeight)));
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : undefined;
    const update = () => {
      if (desktop.matches) observer?.observe(element);
      else observer?.disconnect();
      measure();
    };

    desktop.addEventListener?.("change", update);
    update();
    return () => {
      observer?.disconnect();
      desktop.removeEventListener?.("change", update);
    };
  }, [rowHeightRem, fallback, measureArea]);

  return { area, pageSize: measureArea ? pageSize : fallback };
}

export function paginate<T>(items: readonly T[], first: number, size: number) {
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(Math.floor(first / size), pageCount - 1);
  const start = page * size;
  const end = Math.min(start + size, items.length);
  return { page, pageCount, start, end, rows: items.slice(start, end) };
}
