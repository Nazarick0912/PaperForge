import type { SourceNormalizedBoundingBox } from "@paperforge/shared";
import type { Matrix6, MutableMatrix6 } from "./types.js";

export const IDENTITY_MATRIX: Matrix6 = Object.freeze([1, 0, 0, 1, 0, 0] as const);

const MIN_VALID_NORMALIZED_SPAN = 1e-4;

/** Multiply 2D affine matrices `m1 * m2` where point `p` maps as `m1(m2(p))`. */
export function multiplyMatrix(m1: Matrix6, m2: Matrix6): MutableMatrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function isFiniteMatrix6(values: readonly number[]): values is Matrix6 {
  return (
    values.length >= 6 &&
    Number.isFinite(values[0]) &&
    Number.isFinite(values[1]) &&
    Number.isFinite(values[2]) &&
    Number.isFinite(values[3]) &&
    Number.isFinite(values[4]) &&
    Number.isFinite(values[5])
  );
}

export function applyMatrix(m: Matrix6, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function transformRect(
  m: Matrix6,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): [number, number, number, number] {
  const p0 = applyMatrix(m, x0, y0);
  const p1 = applyMatrix(m, x1, y0);
  const p2 = applyMatrix(m, x1, y1);
  const p3 = applyMatrix(m, x0, y1);
  return [
    Math.min(p0[0], p1[0], p2[0], p3[0]),
    Math.min(p0[1], p1[1], p2[1], p3[1]),
    Math.max(p0[0], p1[0], p2[0], p3[0]),
    Math.max(p0[1], p1[1], p2[1], p3[1]),
  ];
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function isStrictNormalizedBox(
  box: SourceNormalizedBoundingBox | null | undefined,
): box is SourceNormalizedBoundingBox {
  if (!box) {
    return false;
  }
  return (
    Number.isFinite(box.x0) &&
    Number.isFinite(box.y0) &&
    Number.isFinite(box.x1) &&
    Number.isFinite(box.y1) &&
    box.x0 >= 0 &&
    box.y0 >= 0 &&
    box.x1 <= 1 &&
    box.y1 <= 1 &&
    box.x0 < box.x1 &&
    box.y0 < box.y1
  );
}

export type RectNormalizationOutcome =
  | { readonly status: "visible"; readonly box: SourceNormalizedBoundingBox }
  | { readonly status: "outside-viewport" }
  | { readonly status: "degenerate" };

/**
 * Classifies and normalizes a displayed-page rectangle into strict top-left `[0..1]` bounds.
 *
 * Distinguishes:
 * - `"outside-viewport"`: finite geometry strictly outside the displayed CropBox (`[0..pageW, 0..pageH]`)
 * - `"degenerate"`: non-finite coordinates, zero page dimensions, or collapsed zero-area bounds
 * - `"visible"`: strictly valid `0 <= x0 < x1 <= 1` and `0 <= y0 < y1 <= 1`
 */
export function normalizeRectDetailed(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  pageW: number,
  pageH: number,
): RectNormalizationOutcome {
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(pageW) ||
    !Number.isFinite(pageH) ||
    pageW <= 0 ||
    pageH <= 0
  ) {
    return { status: "degenerate" };
  }

  const rawMinX = Math.min(x0, x1);
  const rawMaxX = Math.max(x0, x1);
  const rawMinY = Math.min(y0, y1);
  const rawMaxY = Math.max(y0, y1);

  if (rawMaxX <= 0 || rawMinX >= pageW || rawMaxY <= 0 || rawMinY >= pageH) {
    return { status: "outside-viewport" };
  }

  const rawNx0 = clamp01(rawMinX / pageW);
  const rawNy0 = clamp01(rawMinY / pageH);
  const rawNx1 = clamp01(rawMaxX / pageW);
  const rawNy1 = clamp01(rawMaxY / pageH);

  let nx0 = round4(rawNx0);
  let ny0 = round4(rawNy0);
  let nx1 = round4(rawNx1);
  let ny1 = round4(rawNy1);

  // Preserve ultra-thin stroked rules (e.g., 1pt line on a 792pt page) as a minimal non-zero span
  // when the raw clamped span was strictly positive (or a thin stroked line inside the page).
  if (nx1 <= nx0) {
    if (nx0 < 1) {
      nx1 = round4(Math.min(1, nx0 + MIN_VALID_NORMALIZED_SPAN));
    } else {
      nx0 = round4(Math.max(0, 1 - MIN_VALID_NORMALIZED_SPAN));
      nx1 = 1;
    }
  }
  if (ny1 <= ny0) {
    if (ny0 < 1) {
      ny1 = round4(Math.min(1, ny0 + MIN_VALID_NORMALIZED_SPAN));
    } else {
      ny0 = round4(Math.max(0, 1 - MIN_VALID_NORMALIZED_SPAN));
      ny1 = 1;
    }
  }

  const box: SourceNormalizedBoundingBox = { x0: nx0, y0: ny0, x1: nx1, y1: ny1 };
  if (!isStrictNormalizedBox(box)) {
    return { status: "degenerate" };
  }

  return { status: "visible", box };
}

export function normalizeRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  pageW: number,
  pageH: number,
): SourceNormalizedBoundingBox | null {
  const outcome = normalizeRectDetailed(x0, y0, x1, y1, pageW, pageH);
  return outcome.status === "visible" ? outcome.box : null;
}

export function bboxWidth(box: SourceNormalizedBoundingBox): number {
  return Math.max(0, box.x1 - box.x0);
}

export function bboxHeight(box: SourceNormalizedBoundingBox): number {
  return Math.max(0, box.y1 - box.y0);
}

export function bboxArea(box: SourceNormalizedBoundingBox): number {
  return bboxWidth(box) * bboxHeight(box);
}

// Sweep vertical strips between image edges and count overlapping spans only once.
// The extractor bounds the number of image placements per page.
export function unionArea(boxes: readonly SourceNormalizedBoundingBox[]): number {
  const edges = [...new Set(boxes.flatMap((b) => [b.x0, b.x1]))].sort((a, b) => a - b);
  const byTop = [...boxes].sort((a, b) => a.y0 - b.y0);
  let area = 0;
  for (let i = 1; i < edges.length; i++) {
    const left = edges[i - 1]!,
      right = edges[i]!;
    let bottom = 0;
    for (const box of byTop) {
      if (box.x0 >= right || box.x1 <= left || box.y1 <= bottom) continue;
      area += (right - left) * (box.y1 - Math.max(bottom, box.y0));
      bottom = box.y1;
    }
  }
  return area;
}

export function unionBBox(
  a: SourceNormalizedBoundingBox,
  b: SourceNormalizedBoundingBox,
): SourceNormalizedBoundingBox {
  return {
    x0: round4(Math.min(a.x0, b.x0)),
    y0: round4(Math.min(a.y0, b.y0)),
    x1: round4(Math.max(a.x1, b.x1)),
    y1: round4(Math.max(a.y1, b.y1)),
  };
}

export function intersectBBox(
  a: SourceNormalizedBoundingBox,
  b: SourceNormalizedBoundingBox,
): SourceNormalizedBoundingBox | null {
  const x0 = Math.max(a.x0, b.x0);
  const y0 = Math.max(a.y0, b.y0);
  const x1 = Math.min(a.x1, b.x1);
  const y1 = Math.min(a.y1, b.y1);
  if (x1 <= x0 || y1 <= y0) {
    return null;
  }
  const box = { x0: round4(x0), y0: round4(y0), x1: round4(x1), y1: round4(y1) };
  return isStrictNormalizedBox(box) ? box : null;
}

export function bboxOverlapRatioOfFirst(
  a: SourceNormalizedBoundingBox,
  b: SourceNormalizedBoundingBox,
): number {
  const inter = intersectBBox(a, b);
  if (!inter) {
    return 0;
  }
  const areaA = bboxArea(a);
  return areaA > 0 ? bboxArea(inter) / areaA : 0;
}

export function bboxesCloseOrOverlap(
  a: SourceNormalizedBoundingBox,
  b: SourceNormalizedBoundingBox,
  gapX: number,
  gapY: number,
): boolean {
  return a.x0 - gapX <= b.x1 && a.x1 + gapX >= b.x0 && a.y0 - gapY <= b.y1 && a.y1 + gapY >= b.y0;
}

export function expandBBox(
  box: SourceNormalizedBoundingBox,
  padX: number,
  padY: number,
): SourceNormalizedBoundingBox {
  const expanded: SourceNormalizedBoundingBox = {
    x0: round4(clamp01(box.x0 - padX)),
    y0: round4(clamp01(box.y0 - padY)),
    x1: round4(clamp01(box.x1 + padX)),
    y1: round4(clamp01(box.y1 + padY)),
  };
  return isStrictNormalizedBox(expanded) ? expanded : box;
}

export function horizontalOverlapFraction(
  a: SourceNormalizedBoundingBox,
  b: SourceNormalizedBoundingBox,
): number {
  const overlap = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const minW = Math.min(bboxWidth(a), bboxWidth(b));
  return minW > 0 ? overlap / minW : 0;
}
