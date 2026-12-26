import type { SlideDiagram, SlideTable } from "./schemas/slides/visual.js";
import { measureText, wrapText, type SlideFont } from "./slide-text.js";

export type VisualRect = { x: number; y: number; width: number; height: number };
type Space = Pick<VisualRect, "width" | "height">;
function lineCount(text: string, width: number, size: number, font: SlideFont, bold = false) {
  return Math.max(
    1,
    wrapText(measureText([{ type: "text", text }], font, bold), size, width).length,
  );
}

// The caller tries beside and below the body, then a whole continuation page.
export function tableLayout(table: SlideTable, rect: VisualRect, font: SlideFont = "Arial") {
  const width = rect.width / table.header.length;
  if (width < 45) return;
  const rows = [table.header, ...table.rows];
  for (let size = 18; size >= 12; size--) {
    const padX = size >= 16 ? 10 : 6;
    const minimum = size >= 16 ? 7 : 4;
    const content = rows.map((row, i) =>
      Math.ceil(
        1.26 *
          size *
          Math.max(...row.map((text) => lineCount(text, width - 2 * padX, size, font, i === 0))),
      ),
    );
    const spare = rect.height - content.reduce((a, b) => a + b, 0);
    const padY = Math.min(16, Math.floor(spare / (2 * rows.length)));
    if (padY < minimum) continue;
    const heights = content.map((h) => h + 2 * padY);
    const height = heights.reduce((a, b) => a + b, 0);
    return { size, heights, height, padX, padY, y: rect.y + (rect.height - height) / 2 };
  }
}

const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
// Consolas uses about 0.55 em per cell. Allow for font fallback and keep
// a hanging indent on soft wraps. The canonical block keeps the original tabs.
export function codeLayout(text: string, rect: Space) {
  const logical = text
    .split("\n")
    .map((line) => Array.from(segments.segment(line), (p) => p.segment));
  for (let size = 18; size >= 12; size--) {
    const columns = Math.floor((rect.width - 32) / (size * 0.58));
    if (columns < 8) return;
    const lines: string[] = [];
    const original: string[][] = [];
    for (const row of logical) {
      let line = "",
        raw = "",
        used = 0;
      const pieces: string[] = [];
      original.push(pieces);
      for (const char of row) {
        const tab = char === "\t";
        const span = tab ? 4 - (used % 4) : /^[\x20-\x7e]$/.test(char) ? 1 : 2;
        if (used + span > columns) {
          lines.push(line);
          pieces.push(raw);
          raw = "";
          line = "    ";
          used = 4;
        }
        raw += char;
        line += tab ? " ".repeat(4 - (used % 4)) : char;
        used += tab ? 4 - (used % 4) : span;
      }
      lines.push(line);
      pieces.push(raw);
    }
    const lineHeight = Math.ceil(size * 1.25);
    const height = lines.length * lineHeight + 28;
    if (height <= rect.height) return { size, lines, height, lineHeight, original };
  }
}

// Within each band the row count stays fixed. A larger rectangle can cross
// a boundary and leave less height for an individual label.
export function diagramBreakpoints(count: number) {
  return {
    verticalWidth: count * 170,
    verticalHeight: count * 78,
    gridWidth: count * 154,
    gridHeight: 170,
  };
}

/** `spacing` widens the gaps for link labels at one type size. */
export function gridLayout(
  diagram: SlideDiagram,
  rect: VisualRect,
  font: SlideFont,
  spacing?: { gapX: number; gapY: number; size: number },
) {
  const { labels, links, structure } = diagram;
  const children = labels.map<number[]>(() => []);
  for (const { from, to } of links) children[from]!.push(to);
  const start =
    structure === "cycle" ? 0 : labels.findIndex((_, i) => !links.some((link) => link.to === i));
  const places = labels.map(() => ({ row: 0, column: 0 }));
  let columns = 0,
    rows = 0;
  if (structure === "hierarchy") {
    function place(index: number, row: number): number {
      rows = Math.max(rows, row + 1);
      const branch = children[index]!.map((child) => place(child, row + 1));
      const column = branch.length ? (branch[0]! + branch.at(-1)!) / 2 : columns++;
      places[index] = { column, row };
      return column;
    }
    place(start, 0);
  } else {
    const { verticalWidth, verticalHeight, gridWidth, gridHeight } = diagramBreakpoints(
      labels.length,
    );
    const vertical =
      structure === "process" &&
      labels.length <= 4 &&
      rect.height >= verticalHeight &&
      rect.width < verticalWidth;
    rows = vertical
      ? labels.length
      : structure === "cycle" ||
          labels.length > 4 ||
          (rect.width < gridWidth && rect.height >= gridHeight)
        ? 2
        : 1;
    columns = Math.ceil(labels.length / rows);
    let current = start;
    for (let i = 0; i < labels.length; i++) {
      const row = Math.floor(i / columns);
      const column = row && !vertical ? labels.length - 1 - i : i % columns;
      places[current] = { row, column };
      current = children[current]![0] ?? start;
    }
  }
  const gapX = spacing?.gapX ?? (columns > 4 ? 24 : 40),
    gapY = spacing?.gapY ?? (rows > 4 ? 18 : 36);
  const width = Math.min(350, (rect.width - gapX * (columns - 1)) / columns);
  if (width < 60) return;
  const available = (rect.height - gapY * (rows - 1)) / rows;
  for (let size = spacing?.size ?? 18; size >= (spacing?.size ?? 12); size--) {
    const needed =
      12 +
      Math.ceil(
        1.25 * size * Math.max(...labels.map((text) => lineCount(text, width - 16, size, font))),
      );
    if (needed > available) continue;
    const height = Math.min(available, Math.max(needed, Math.min(94, rect.height * 0.44)));
    const stepY =
      height +
      (rows === 2 && structure === "hierarchy" ? Math.min(110, rect.height - 2 * height) : gapY);
    const stepX = width + gapX;
    return {
      size,
      boxes: places.map(({ row, column }) => ({
        x: rect.x + (rect.width - width) / 2 + (column - (columns - 1) / 2) * stepX,
        y: rect.y + (rect.height - height) / 2 + (row - (rows - 1) / 2) * stepY,
        width,
        height,
      })),
    };
  }
}

export function connection(a: VisualRect, b: VisualRect) {
  const horizontal = a.y === b.y,
    forward = horizontal ? a.x < b.x : a.y < b.y;
  // Rectangle connection sites run counterclockwise from the top.
  const site = horizontal ? (forward ? 3 : 1) : forward ? 2 : 0;
  return {
    site,
    x1: a.x + a.width * (horizontal ? Number(forward) : 0.5),
    x2: b.x + b.width * (horizontal ? Number(!forward) : 0.5),
    y1: a.y + a.height * (horizontal ? 0.5 : Number(forward)),
    y2: b.y + b.height * (horizontal ? 0.5 : Number(!forward)),
  };
}

export function contain(rect: VisualRect, widthPx: number, heightPx: number) {
  const scale = Math.min(0.75, rect.width / widthPx, rect.height / heightPx);
  const width = widthPx * scale,
    height = heightPx * scale;
  return {
    x: rect.x + (rect.width - width) / 2,
    y: rect.y + (rect.height - height) / 2,
    width,
    height,
  };
}
