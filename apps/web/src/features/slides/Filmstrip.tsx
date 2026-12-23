import { useLayoutEffect, useRef, useState } from "react";
import { useWorkspace, type SlidesDoc } from "../../lib/workspace";
import { positions, previewSlide } from "./deck";
import { DocThumb, SuggestionWaiting } from "../../components/studio";
import { SlidePreview } from "../../components/studio/SlidePreview";

export function Filmstrip({
  deck,
  index,
  select,
  reorder,
}: {
  deck: SlidesDoc;
  index: number;
  select: (index: number) => void;
  reorder: (from: number, to: number) => void;
}) {
  const { reviews } = useWorkspace();
  const rows = positions(deck.sections);
  const current = useRef<HTMLButtonElement>(null);
  const [hover, setHover] = useState<number>();
  const [dragging, setDragging] = useState<number>();
  useLayoutEffect(() => {
    const button = current.current;
    if (!button) return;
    const reveal = () => button.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(button);
    if (button.parentElement) observer.observe(button.parentElement);
    return () => observer.disconnect();
  }, [index, rows.length]);
  return (
    <nav
      aria-label="Slide filmstrip"
      className="flex shrink-0 gap-3 overflow-auto overscroll-contain border-ed-line bg-ed-surface p-3 max-lg:border-b lg:w-[190px] lg:flex-col lg:gap-4 lg:border-r lg:pr-4"
    >
      {rows.map(({ slide, s, i: position }, i) => (
        <button
          key={slide.id}
          type="button"
          aria-label={"Slide " + (i + 1) + ", " + (slide.title || "Untitled")}
          aria-current={i === index ? "true" : undefined}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          title="Drag or use Alt + Up or Down to reorder"
          className="group flex scroll-m-3 w-[126px] md:max-lg:w-[164px] shrink-0 items-start gap-2 rounded-ed-paper text-xs text-ed-ink-3 aria-current:font-semibold aria-current:text-ed-accent lg:w-full"
          ref={i === index ? current : null}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", slide.title);
            setDragging(i);
          }}
          onDragOver={(e) => {
            if (dragging !== undefined) {
              e.preventDefault();
              setHover(i);
            }
          }}
          onDragEnd={() => {
            setDragging(undefined);
            setHover(undefined);
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (dragging !== undefined) reorder(dragging, i);
            setDragging(undefined);
            setHover(undefined);
          }}

          onClick={() => select(i)}
        >
          <span className="w-4 text-right">
            {i + 1}
            {reviews[deck.id]?.[slide.id]?.pending && <SuggestionWaiting />}
          </span>
          <span className="min-w-0 flex-1 text-left">
            {!position && (
              <span className="block truncate mb-1">
                {deck.sections[s]!.title || "Untitled section"}
              </span>
            )}
            <DocThumb
              width={1280}
              height={720}
              className={
                "pointer-events-none min-w-0 flex-1 outline-offset-2 group-hover:outline group-aria-current:outline-2 group-aria-current:outline-ed-accent " +
                (hover === i ? "outline-2 outline-ed-slides" : "outline-ed-line-strong")
              }
            >
              <SlidePreview thumbnail theme={deck.theme} slide={previewSlide(slide)} />
            </DocThumb>
          </span>
        </button>
      ))}
    </nav>
  );
}
