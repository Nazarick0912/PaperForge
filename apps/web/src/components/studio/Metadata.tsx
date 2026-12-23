import { useLayoutEffect, useRef, type ReactNode } from "react";

export function Metadata({
  items,
  className = "",
}: {
  items: readonly ReactNode[];
  className?: string;
}) {
  const root = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const row = root.current!;
    const items = Array.from(row.children) as HTMLElement[];
    function alignSeparators() {
      for (const [i, item] of items.entries()) {
        item.toggleAttribute("data-separated", item.offsetTop === items[i - 1]?.offsetTop);
      }
    }
    alignSeparators();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(alignSeparators);
    observer.observe(row);
    for (const item of items) observer.observe(item);
    return () => observer.disconnect();
  });
  return (
    <span ref={root} className={"ed-metadata " + className}>
      {items.filter(Boolean).map((item, index) => (
        <span key={index}>{item} </span>
      ))}
    </span>
  );
}
