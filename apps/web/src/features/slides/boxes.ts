import {
  slidePresentation,
  type SlideBoxRole,
  type SlideBoxes,
  type VisualRect,
} from "@paperforge/shared";
import type { SlideDoc } from "../../lib/workspace";

export function withBox<T extends SlideDoc>(slide: T, role: SlideBoxRole, box?: VisualRect): T {
  const boxes: SlideBoxes = { ...slide.boxes };
  if (box) boxes[role] = box;
  else delete boxes[role];
  const next: T = { ...slide, boxes };
  if (!Object.keys(boxes).length) delete next.boxes;
  return next;
}

export type Handle = "move" | "n" | "s" | "w" | "e" | "nw" | "ne" | "sw" | "se";

function anchors(start: number, size: number) {
  return [start, start + size / 2, start + size];
}

// Binary fractions keep sums exact at the right and bottom schema boundaries.
const round = (n: number) => Math.round(n * 16) / 16;

export function sameBox(a: VisualRect, b: VisualRect) {
  return (["x", "y", "width", "height"] as const).every((key) => round(a[key]) === round(b[key]));
}

function axis(
  start: number,
  size: number,
  delta: number,
  edge: "start" | "end" | "move" | undefined,
  lower: number,
  upper: number,
  min: number,
  targets: number[],
  threshold: number,
) {
  // An automatic box can fit a single line in a smaller font than the role maximum.
  size = Math.min(upper - lower, Math.max(round(size), min));
  start = Math.max(lower, Math.min(round(start), upper - size));
  const end = start + size;
  if (!edge) return { start, size };
  const clamp = (d: number) =>
    Math.max(
      edge === "end" ? min - size : lower - start,
      Math.min(d, edge === "start" ? size - min : upper - end),
    );
  const raw = clamp(Math.round(delta));
  const points = edge === "move" ? anchors(start, size) : [edge === "start" ? start : end];
  let shift = raw,
    guide: number | undefined;
  for (const point of points)
    for (const target of targets) {
      const d = round(target - point);
      if (Math.abs(d - raw) <= threshold && clamp(d) === d) {
        shift = d;
        guide = target;
        threshold = Math.abs(d - raw) - 0.01;
      }
    }
  const left = edge === "end" ? start : start + shift;
  const right = edge === "start" ? end : end + shift;
  return { start: left, size: edge === "move" ? size : Math.max(min, right - left), guide };
}

export function adjustBox(
  boxes: SlideBoxes,
  role: SlideBoxRole,
  handle: Handle,
  dx: number,
  dy: number,
  threshold = -1,
) {
  const rect = boxes[role]!;
  const others = Object.entries(boxes).flatMap(([key, box]) => (key === role || !box ? [] : [box]));
  const min = slidePresentation.boxLimits[role];

  const edge = (a: string, b: string) =>
    handle === "move"
      ? "move"
      : handle.includes(a)
        ? "start"
        : handle.includes(b)
          ? "end"
          : undefined;
  const h = axis(
    rect.x,
    rect.width,
    dx,
    edge("w", "e"),
    min.left,
    min.right,
    min.width,
    [60, 480, 900, ...others.flatMap((b) => anchors(b.x, b.width))],
    threshold,
  );
  const v = axis(
    rect.y,
    rect.height,
    dy,
    edge("n", "s"),
    min.top,
    min.bottom,
    min.height,
    [37, 270, 494, ...others.flatMap((b) => anchors(b.y, b.height))],
    threshold,
  );
  return {
    box: { x: h.start, y: v.start, width: h.size, height: v.size },
    vertical: h.guide,
    horizontal: v.guide,
  };
}
