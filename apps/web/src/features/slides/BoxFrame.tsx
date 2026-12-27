import { createPortal } from "react-dom";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Move } from "lucide-react";
import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import {
  slidePresentation,
  type SlideBoxes,
  type SlideBoxRole,
  type VisualRect,
} from "@paperforge/shared";
import { Button, IconButton } from "../../components/studio";
import { adjustBox, type Handle } from "./boxes";
import { scale } from "./EditableText";

const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Motion = ReturnType<typeof adjustBox>;
export type Drag = Motion & { role: SlideBoxRole };

/** Points moved by one tap on a phone, where a slide point is under half a pixel. */
const TAP_STEP = 10;
const taps = [
  { x: -1, y: 0, Icon: ArrowLeft, move: "left", size: "narrower" },
  { x: 1, y: 0, Icon: ArrowRight, move: "right", size: "wider" },
  { x: 0, y: -1, Icon: ArrowUp, move: "up", size: "shorter" },
  { x: 0, y: 1, Icon: ArrowDown, move: "down", size: "taller" },
];

/**
 * Clips the active frame's handles out of an empty hint at x, y, so they work through it.
 * The sizes match .slide-handle, including the side handles that hide on small frames.
 * On a phone the handles are larger and sit above the hints instead.
 */
export function handleHoles(frame: VisualRect, x: number, y: number) {
  const hit = 24;
  const inset = 5;
  const outward = hit / 2 - inset;
  // A midpoint needs one target width between the two inset corners.
  const half = (side: number) =>
    `clamp(0px, (${scale(side)} / 2 + ${outward}px - ${hit - 0.01}px) * 9999 / 2, ${hit / 2}px)`;
  // The outline passes the box so that rounding cannot shave a row off its edge.
  const start = "-9px -9px";
  const far = "calc(100% + 9px)";
  const points = [start, `${far} -9px`, `${far} ${far}`, `-9px ${far}`, start];
  for (const row of [0, 0.5, 1])
    for (const column of [0, 0.5, 1]) {
      if (row === 0.5 && column === 0.5) continue;
      const size =
        row === 0.5 ? half(frame.height) : column === 0.5 ? half(frame.width) : `${hit / 2}px`;
      const centerX = `${scale(frame.x + column * frame.width - x)} + ${(2 * column - 1) * outward}px`;
      const centerY = `${scale(frame.y + row * frame.height - y)} + ${(2 * row - 1) * outward}px`;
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
  steps,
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
  /** Adds buttons beside the grip that move and resize the box without a drag. */
  steps: boolean;
  boxes: SlideBoxes;
  select: (active: boolean) => void;
  preview: (drag?: Drag) => void;
  commit: (box: VisualRect, key?: string) => void;
  fits: (box: VisualRect) => boolean;
  onActivate?: () => void;
}) {
  const box = boxes[role]!;
  const [sizing, setSizing] = useState(false);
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
  /** The browser took the pointer away. Other fingers on the screen don't end the drag. */
  function interrupt(e: PointerEvent) {
    if (start.current?.id === e.pointerId) cancel();
  }
  function move(e: PointerEvent) {
    const drag = start.current;
    if (!drag || e.pointerId !== drag.id) return;
    const right = e.clientX - drag.x,
      down = e.clientY - drag.y;
    // Screen pixels, because on a phone one pixel is more than two slide points.
    if (!drag.last && Math.hypot(right, down) < (e.pointerType === "touch" ? 5 : 2)) return;
    const dx = right * drag.scale,
      dy = down * drag.scale;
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
  function step(dx: number, dy: number, resize: boolean) {
    const next = adjustBox(boxes, role, resize ? (dx ? "e" : "s") : "move", dx, dy).box;
    if (fits(next)) apply(next, box, (resize ? "resize:" : "move:") + role);
  }
  const frame = (
    <div
      className="slide-frame"
      data-role={role}
      data-selected={active || undefined}
      style={
        {
          left: scale(box.x),
          top: scale(box.y),
          width: scale(box.width),
          height: scale(box.height),
          // The edges of the slide, measured in boxes from this one's top left corner.
          "--west": -box.x / box.width,
          "--east": (slidePresentation.width - box.x) / box.width,
          "--north": -box.y / box.height,
          "--south": (slidePresentation.height - box.y) / box.height,
        } as CSSProperties
      }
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
      onLostPointerCapture={interrupt}
      onPointerCancel={interrupt}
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
        step(dx, dy, e.shiftKey);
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
            className="inline-flex items-center gap-1 px-2 h-11 sm:h-8 cursor-move touch-none select-none rounded-sm text-ed-accent hover:bg-ed-desk"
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
  // The buttons go outside the frame, so that a tap on them does not start a drag.
  return (
    <>
      {frame}
      {steps &&
        gripSlot &&
        createPortal(
          <span
            role="group"
            aria-label={"Position and size of " + label}
            data-visual-grip=""
            className="order-1 inline-flex items-center gap-1"
            // Keep the focus where it is, so the frame stays selected.
            onMouseDown={(e) => e.preventDefault()}
          >
            {taps.map(({ x, y, Icon, move, size }) => (
              <IconButton
                key={move}
                label={sizing ? `Make ${label} ${size}` : `Move ${label} ${move}`}
                onClick={() => step(x * TAP_STEP, y * TAP_STEP, sizing)}
              >
                <Icon size={16} />
              </IconButton>
            ))}
            <Button
              compact
              variant={sizing ? "secondary" : "ghost"}
              aria-pressed={sizing}
              onClick={() => setSizing(!sizing)}
            >
              Resize
            </Button>
          </span>,
          gripSlot,
        )}
    </>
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
