import { useLayoutEffect, useRef, useState } from "react";

export function usePageSize(rowHeight: number, fallback: number, min: number, max: number) {
  const area = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = useState(fallback);

  useLayoutEffect(() => {
    const element = area.current;
    if (!element || typeof window.matchMedia !== "function") return;
    const desktop = window.matchMedia("(min-width: 1024px)");
    const measure = () => {
      const height = desktop.matches ? element.clientHeight : 0;
      setPageSize(
        height > 0 ? Math.max(min, Math.min(max, Math.floor(height / rowHeight))) : fallback,
      );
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
  }, [rowHeight, fallback, min, max]);

  return { area, pageSize };
}

export function paginate<T>(items: readonly T[], first: number, size: number) {
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(Math.floor(first / size), pageCount - 1);
  const start = page * size;
  const end = Math.min(start + size, items.length);
  return { page, pageCount, start, end, rows: items.slice(start, end) };
}
