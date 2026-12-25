import { createPortal } from "react-dom";
import { Move } from "lucide-react";
import { useRef, type PointerEvent } from "react";
import type { SlideBoxes, SlideBoxRole, VisualRect } from "@paperforge/shared";
import { adjustBox, type Handle } from "./boxes";
import { scale } from "./EditableText";

const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Motion = ReturnType<typeof adjustBox>;
export type Drag = Motion & { role: SlideBoxRole };

/**
 * Clips the active frame's handles out of an empty hint at x, y, so they work through it.
 * The sizes match .slide-handle, including the side handles that hide on small frames.
 */
export function handleHoles(frame: VisualRect, x: number, y: number) {
  const half = (side: number) => `clamp(0px, (${scale(side)} - 23.99px) * 999, 12px)`;
  // The outline passes the box so that rounding cannot shave a row off its edge.
  const start = "-9px -9px";
  const far = "calc(100% + 9px)";
  const points = [start, `${far} -9px`, `${far} ${far}`, `-9px ${far}`, start];
  for (const row of [0, 0.5, 1])
    for (const column of [0, 0.5, 1]) {
      if (row === 0.5 && column === 0.5) continue;
      const size = row === 0.5 ? half(frame.height) : column === 0.5 ? half(frame.width) : "12px";
      const centerX = `${scale(frame.x + column * frame.width - x)} + ${column * 24 - 12}px`;
      const centerY = `${scale(frame.y + row * frame.height - y)} + ${row * 24 - 12}px`;
      const left = `calc(${centerX} - ${size})`;
      const right = `calc(${centerX} + ${size})`;
      const top = `calc(${centerY} - ${size})`;
      const bottom = `calc(${centerY} + ${size})`;
      points.push(
        `${left} ${top}`,
        `${left} ${bottom}`,
        `${right} ${bottom}`,
        `${right} ${top}`,
        `${left} ${top}`,
        start,
      );
    }
  return `polygon(evenodd, ${points.join(", ")})`;
}

export function BoxFrame({
  role,
  label,
  active,
  gripSlot,
  boxes,
  select,
  preview,
  commit,
  fits,
  onActivate,
}: {
  role: SlideBoxRole;
  label: string;
  active: boolean;
  gripSlot: HTMLSpanElement | null;
  boxes: SlideBoxes;
  select: (active: boolean) => void;
  preview: (drag?: Drag) => void;
  commit: (box: VisualRect, key?: string) => void;
  fits: (box: VisualRect) => boolean;
  onActivate?: () => void;
}) {
  const box = boxes[role]!;
  const start = useRef<{
    id: number;
    x: number;
    y: number;
    scale: number;
    boxes: SlideBoxes;
    handle: Handle;
    last?: Motion;
  } | null>(null);
  function cancel() {
    start.current = null;
    preview();
  }
  function move(e: PointerEvent) {
    const drag = start.current;
    if (!drag || e.pointerId !== drag.id) return;
    const dx = (e.clientX - drag.x) * drag.scale,
      dy = (e.clientY - drag.y) * drag.scale;
    if (!drag.last && Math.abs(dx) + Math.abs(dy) < 2) return;
    const motion = adjustBox(drag.boxes, role, drag.handle, dx, dy, e.altKey ? -1 : 5 * drag.scale);
    if (!fits(motion.box)) return;
    drag.last = motion;
    preview({ ...motion, role });
  }
  function apply(next: VisualRect, original: VisualRect, key?: string) {
    if (
      next.x !== original.x ||
      next.y !== original.y ||
      next.width !== original.width ||
      next.height !== original.height
    )
      commit(next, key);
  }
  return (
    <div
      className="slide-frame"
      data-role={role}
      data-selected={active || undefined}
      style={{
        left: scale(box.x),
        top: scale(box.y),
        width: scale(box.width),
        height: scale(box.height),
      }}
      onFocus={() => select(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          select(false);
          if (start.current) cancel();
        }
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || start.current) return;
        const target = (e.target as HTMLElement).closest("button");
        const handle = (target?.dataset.handle ?? "move") as Handle;
        const width = e.currentTarget.closest("article")!.getBoundingClientRect().width;
        if (!width) return;
        e.preventDefault();
        // The toolbar grip is outside the slide. A side handle can disappear
        // while shrinking, so keep capture and focus on the persistent frame.
        const focus =
          target && handle.length === 2
            ? target
            : e.currentTarget.querySelector<HTMLButtonElement>(".slide-move")!;
        focus.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = {
          id: e.pointerId,
          boxes,
          handle,
          x: e.clientX,
          y: e.clientY,
          scale: 960 / width,
        };
      }}
      onPointerMove={move}
      onPointerUp={(e) => {
        const drag = start.current;
        if (!drag || drag.id !== e.pointerId) return;
        cancel();
        if (drag.last) apply(drag.last.box, drag.boxes[role]!);
      }}
      onLostPointerCapture={() => {
        if (start.current) cancel();
      }}
      onPointerCancel={cancel}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          if (start.current) cancel();
          else (e.target as HTMLElement).blur();
          return;
        }
        if (start.current) {
          e.preventDefault();
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          if (onActivate) {
            onActivate();
            return;
          }
          const article = e.currentTarget.closest("article")!;
          article
            .querySelector<HTMLElement>('[contenteditable][aria-label="' + label + '"]')
            ?.focus();
          return;
        }
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        const dx = e.key === "ArrowLeft" ? -4 : e.key === "ArrowRight" ? 4 : 0;
        const dy = e.key === "ArrowUp" ? -4 : e.key === "ArrowDown" ? 4 : 0;
        const next = adjustBox(boxes, role, e.shiftKey ? (dx ? "e" : "s") : "move", dx, dy).box;
        if (fits(next)) apply(next, box, (e.shiftKey ? "resize:" : "move:") + role);
      }}
    >
      <button
        type="button"
        className="slide-move"
        aria-label={"Move " + label}
        aria-description="Arrow keys move. Shift and arrow keys resize. Hold Alt while dragging to turn off snapping."
        data-handle="move"
      >
        {["n", "s", "e", "w"].map((edge) => (
          <span key={edge} className={"edge " + edge} />
        ))}
      </button>
      {active &&
        gripSlot &&
        createPortal(
          <span
            data-visual-grip={role === "visual" ? "" : undefined}
            className="hidden sm:inline-flex items-center gap-1 px-2 h-8 cursor-move touch-none select-none rounded-sm text-ed-accent hover:bg-ed-desk"
            title={"Drag to move " + label}
            aria-hidden="true"
          >
            <Move size={16} />
            Move
          </span>,
          gripSlot,
        )}
      {active &&
        handles.map((handle) => (
          <button
            key={handle}
            type="button"
            className={"slide-handle " + handle}
            data-handle={handle}
            tabIndex={-1}
            aria-label={"Resize " + label + " " + handle}
          />
        ))}
    </div>
  );
}

export function Guides({ drag }: { drag: Drag }) {
  return (
    <>
      {drag.vertical !== undefined && (
        <span className="slide-guide inset-y-0 w-px" style={{ left: scale(drag.vertical) }} />
      )}
      {drag.horizontal !== undefined && (
        <span className="slide-guide inset-x-0 h-px" style={{ top: scale(drag.horizontal) }} />
      )}
    </>
  );
}
