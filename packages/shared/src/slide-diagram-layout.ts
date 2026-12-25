import { diagramProblem, type SlideDiagram } from "./schemas/slides/visual.js";
import { textWidth, wrapWords, type SlideFont } from "./slide-text.js";
import { connection, gridLayout, type VisualRect } from "./slide-visual-layout.js";

type Point = { x: number; y: number };
type Segment = { x1: number; y1: number; x2: number; y2: number };
type Joined = Segment & {
  /** Shape numbers count the labels first and then the timeline dots. */
  from: number;
  to: number;
  /** PowerPoint connection sites, counted counterclockwise from the top. Free lines have none. */
  sites?: [number, number];
};
export type DiagramEdge = Joined & {
  arrow: boolean;
  label?: VisualRect & { lines: string[]; size: number };
};
export type DiagramLayout = {
  size: number;
  boxes: VisualRect[];
  edges: DiagramEdge[];
  /** Timeline dots on the axis, and the stems that join them to their boxes. */
  dots: VisualRect[];
  stems: Joined[];
  /** Tinted panels behind the two sides of a comparison. */
  groups: VisualRect[];
};

const boxHeight = (lines: number, size: number) => 12 + Math.ceil(1.25 * size * lines);
const grow = (r: VisualRect, by: number) => ({
  x: r.x - by,
  y: r.y - by,
  width: r.width + 2 * by,
  height: r.height + 2 * by,
});
const overlaps = (a: VisualRect, b: VisualRect) =>
  a.x < b.x + b.width - 0.01 &&
  b.x < a.x + a.width - 0.01 &&
  a.y < b.y + b.height - 0.01 &&
  b.y < a.y + a.height - 0.01;
const inside = (a: VisualRect, b: VisualRect) =>
  a.x >= b.x - 0.01 &&
  a.y >= b.y - 0.01 &&
  a.x + a.width <= b.x + b.width + 0.01 &&
  a.y + a.height <= b.y + b.height + 0.01;

/** Clips the line against each side in turn. */
function meets({ x1, y1, x2, y2 }: Segment, r: VisualRect) {
  let from = 0,
    to = 1;
  for (const [step, near, far] of [
    [x2 - x1, r.x - x1, r.x + r.width - x1],
    [y2 - y1, r.y - y1, r.y + r.height - y1],
  ] as const) {
    if (Math.abs(step) < 1e-9) {
      if (near >= 0 || far <= 0) return false;
      continue;
    }
    from = Math.max(from, Math.min(near / step, far / step));
    to = Math.min(to, Math.max(near / step, far / step));
  }
  return from < to - 1e-9;
}

function crosses(a: Segment, b: Segment) {
  const side = (s: Segment, x: number, y: number) =>
    (s.x2 - s.x1) * (y - s.y1) - (s.y2 - s.y1) * (x - s.x1);
  return (
    side(a, b.x1, b.y1) * side(a, b.x2, b.y2) < -1e-9 &&
    side(b, a.x1, a.y1) * side(b, a.x2, a.y2) < -1e-9
  );
}

function wrapAll(labels: string[], width: number, size: number, font: SlideFont) {
  const wrapped = labels.map((label) => wrapWords(label, width - 16, size, font));
  if (wrapped.some((lines) => !lines)) return;
  return Math.max(...wrapped.map((lines) => lines!.length));
}

const linkSize = (size: number) => Math.min(14, size);

/** Finds a clear place for every link label, or fails. A label sits on its line or beside it. */
function placeLabels(
  diagram: SlideDiagram,
  edges: DiagramEdge[],
  shapes: VisualRect[],
  rect: VisualRect,
  size: number,
  font: SlideFont,
) {
  const type = linkSize(size);
  const taken: VisualRect[] = [];
  const order = edges
    .map((edge, index) => ({ edge, text: diagram.links[index]!.label, index }))
    .filter((item): item is typeof item & { text: string } => !!item.text)
    .sort(
      (a, b) =>
        Math.hypot(a.edge.x2 - a.edge.x1, a.edge.y2 - a.edge.y1) -
          Math.hypot(b.edge.x2 - b.edge.x1, b.edge.y2 - b.edge.y1) || a.index - b.index,
    );
  const forms = (text: string) => {
    const full = Math.ceil(textWidth(text, type, font)) + 8;
    const narrow = wrapWords(text, Math.max(40, full / 2 + 12), type, font);
    if (narrow?.length !== 2) return [{ width: full, lines: [text] }];
    const width = Math.ceil(Math.max(...narrow.map((l) => textWidth(l, type, font)))) + 8;
    return [
      { width: full, lines: [text] },
      { width, lines: narrow },
    ];
  };
  const heightOf = (lines: string[]) => Math.ceil(lines.length * type * 1.25) + 2;
  // A centred label hides part of its line. Enough must stay visible on both sides.
  const canCentre = ({ x1, y1, x2, y2 }: Segment, width: number, height: number) => {
    const length = Math.hypot(x2 - x1, y2 - y1) || 1;
    const hidden = Math.min(
      width / Math.max(0.001, Math.abs(x2 - x1) / length),
      height / Math.max(0.001, Math.abs(y2 - y1) / length),
    );
    return length - hidden >= 30;
  };
  // Outside a network the links line up, so their labels should too.
  const mixed = diagram.structure === "network";
  const centred = order.every(({ edge, text }) => {
    const [form] = forms(text);
    return canCentre(edge, form!.width, heightOf(form!.lines));
  });
  for (const { edge, text } of order) {
    const { x1, y1, x2, y2 } = edge;
    const length = Math.hypot(x2 - x1, y2 - y1) || 1;
    const across = { x: -(y2 - y1) / length, y: (x2 - x1) / length };
    const others = edges.filter((other) => other !== edge);
    let found: DiagramEdge["label"];
    search: for (const { width, lines } of forms(text)) {
      const height = heightOf(lines);
      const aside = Math.abs(across.x) * (width / 2) + Math.abs(across.y) * (height / 2) + 3;
      const onLine = (mixed || centred) && canCentre(edge, width, height);
      const offsets = onLine ? [0, -aside, aside] : [-aside, aside];
      for (const offset of offsets)
        for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74]) {
          const label = {
            x: x1 + (x2 - x1) * t + across.x * offset - width / 2,
            y: y1 + (y2 - y1) * t + across.y * offset - height / 2,
            width,
            height,
          };
          if (
            inside(label, rect) &&
            !shapes.some((shape) => overlaps(label, grow(shape, 1))) &&
            !taken.some((other) => overlaps(label, grow(other, 2))) &&
            !others.some((other) => meets(other, label)) &&
            (offset === 0 || !meets(edge, label))
          ) {
            found = { ...label, lines, size: type };
            break search;
          }
        }
    }
    if (!found) return false;
    edge.label = found;
    taken.push(found);
  }
  return true;
}

function straightEdges(diagram: SlideDiagram, boxes: VisualRect[]): DiagramEdge[] {
  return diagram.links.map(({ from, to }) => {
    const { site, ...line } = connection(boxes[from]!, boxes[to]!);
    return { ...line, from, to, sites: [site, (site + 2) % 4], arrow: diagram.directed !== false };
  });
}

/** Processes, hierarchies and cycles. Unlabelled links keep the spacing older decks were saved with. */
function gridDiagram(diagram: SlideDiagram, rect: VisualRect, font: SlideFont) {
  const labels = diagram.links.flatMap(({ label }) => label ?? []);
  if (!labels.length) {
    const grid = gridLayout(diagram, rect, font);
    return grid && { ...grid, edges: straightEdges(diagram, grid.boxes) };
  }
  for (let size = 18; size >= 12; size--) {
    const type = linkSize(size);
    const widest = Math.max(...labels.map((label) => textWidth(label, type, font))) + 14;
    for (const gapX of [40, widest, widest + 32])
      for (const gapY of [36, 52, 72]) {
        const grid = gridLayout(diagram, rect, font, { gapX, gapY, size });
        if (!grid) continue;
        const edges = straightEdges(diagram, grid.boxes);
        if (placeLabels(diagram, edges, grid.boxes, rect, size, font)) return { ...grid, edges };
      }
  }
}

const DOT = 12;

function timeline(diagram: SlideDiagram, rect: VisualRect, font: SlideFont) {
  const { labels, links } = diagram;
  const order = [labels.findIndex((_, i) => !links.some(({ to }) => to === i))];
  while (order.length < labels.length) {
    const next = links.find(({ from }) => from === order.at(-1));
    if (!next) return;
    order.push(next.to);
  }
  const place = labels.map((_, i) => order.indexOf(i));
  const count = labels.length;
  const named = links.some(({ label }) => label);
  const stem = named ? 30 : 18;

  function finish(size: number, boxes: VisualRect[], dots: VisualRect[], stems: Joined[]) {
    const vertical = dots[order[0]!]!.x === dots[order[1]!]!.x;
    const edges = links.map(({ from, to }): DiagramEdge => {
      const a = dots[from]!,
        b = dots[to]!;
      return {
        // Ellipses have eight connection sites.
        ...(vertical
          ? { x1: a.x + DOT / 2, y1: a.y + DOT, x2: b.x + DOT / 2, y2: b.y, sites: [4, 0] }
          : { x1: a.x + DOT, y1: a.y + DOT / 2, x2: b.x, y2: b.y + DOT / 2, sites: [6, 2] }),
        from: count + from,
        to: count + to,
        arrow: diagram.directed !== false,
      };
    });
    const shapes = [...boxes, ...dots, ...stems.map((s) => grow(bounds(s), 1))];
    if (placeLabels(diagram, edges, shapes, rect, size, font))
      return { size, boxes, dots, stems, edges };
  }

  function across(size: number, sides: 1 | 2) {
    const limit =
      sides === 1
        ? (rect.width - 12 * (count - 1)) / count
        : (2 * rect.width - 12 * (count - 1)) / (count + 1);
    const width = Math.min(240, limit);
    if (width < 70) return;
    const lines = wrapAll(labels, width, size, font);
    if (!lines) return;
    const height = Math.max(44, boxHeight(lines, size));
    const total = sides * (height + stem) + DOT + (sides === 1 && named ? 24 : 0);
    if (total > rect.height) return;
    const step = Math.min(sides === 1 ? width + 60 : 220, (rect.width - width) / (count - 1));
    const first = rect.x + rect.width / 2 - (step * (count - 1)) / 2;
    const axis = rect.y + (rect.height - total) / 2 + height + stem + DOT / 2;
    const above = (i: number) => sides === 1 || i % 2 === 0;
    const dots = place.map((i) => ({
      x: first + i * step - DOT / 2,
      y: axis - DOT / 2,
      width: DOT,
      height: DOT,
    }));
    const boxes = place.map((i) => ({
      x: first + i * step - width / 2,
      y: above(i) ? axis - DOT / 2 - stem - height : axis + DOT / 2 + stem,
      width,
      height,
    }));
    const stems = place.map((i, label): Joined => {
      const x = first + i * step;
      const ends = { from: label, to: count + label };
      return above(i)
        ? { ...ends, x1: x, y1: axis - DOT / 2 - stem, x2: x, y2: axis - DOT / 2, sites: [2, 0] }
        : { ...ends, x1: x, y1: axis + DOT / 2 + stem, x2: x, y2: axis + DOT / 2, sites: [0, 4] };
    });
    return finish(size, boxes, dots, stems);
  }

  function down(size: number) {
    const left = DOT + 22;
    const width = Math.min(420, rect.width - left);
    const lines = wrapAll(labels, width, size, font);
    if (!lines) return;
    const gap = named ? Math.ceil(linkSize(size) * 1.25) + 8 : 12;
    const height = boxHeight(lines, size);
    const step = Math.min(height + 34, (rect.height - height) / (count - 1));
    if (step < height + gap) return;
    const x = rect.x + (rect.width - width - left) / 2;
    const first = rect.y + (rect.height - step * (count - 1)) / 2;
    const dots = place.map((i) => ({
      x,
      y: first + i * step - DOT / 2,
      width: DOT,
      height: DOT,
    }));
    const boxes = place.map((i) => ({
      x: x + left,
      y: first + i * step - height / 2,
      width,
      height,
    }));
    const stems = place.map((i, label): Joined => ({
      x1: x + left,
      y1: first + i * step,
      x2: x + DOT,
      y2: first + i * step,
      from: label,
      to: count + label,
      sites: [1, 6],
    }));
    return finish(size, boxes, dots, stems);
  }

  for (let size = 18; size >= 12; size--) {
    const layout =
      rect.width < 460
        ? (down(size) ?? across(size, 1) ?? across(size, 2))
        : (across(size, 1) ?? across(size, 2) ?? down(size));
    if (layout) return layout;
  }
}

function bounds({ x1, y1, x2, y2 }: Segment) {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

/** The first half of the labels is the left side and the second half is the right side. */
function comparison(diagram: SlideDiagram, rect: VisualRect, font: SlideFont) {
  const { labels, links } = diagram;
  const rows = Math.ceil(labels.length / 2);
  const pad = 10;
  for (let size = 18; size >= 12; size--) {
    const widest = Math.max(
      0,
      ...links.map(({ label }) => (label ? textWidth(label, linkSize(size), font) + 40 : 0)),
    );
    for (const gap of [Math.max(72, widest), Math.max(56, widest * 0.6), 48]) {
      const width = Math.min(350, (rect.width - gap) / 2 - 2 * pad);
      if (width < 70) continue;
      const lines = wrapAll(labels, width, size, font);
      if (!lines) continue;
      const needed = boxHeight(lines, size);
      const available = (rect.height - 2 * pad - 12 * (rows - 1)) / rows;
      if (needed > available) continue;
      const height = Math.min(available, Math.max(needed, 48));
      const step = Math.min(
        height + 30,
        height + (rows > 1 ? (rect.height - 2 * pad - rows * height) / (rows - 1) : 0),
      );
      const middle = Math.max(gap, Math.min(160, rect.width - 2 * (width + 2 * pad)));
      const total = rows * height + (rows - 1) * (step - height);
      const y = rect.y + (rect.height - total) / 2;
      const left = rect.x + (rect.width - middle) / 2 - pad - width;
      const boxes = labels.map((_, i) => ({
        x: i < rows ? left : left + width + 2 * pad + middle,
        y: y + (i % rows) * step,
        width,
        height,
      }));
      const edges = links.map(({ from, to }): DiagramEdge => {
        const forward = from < rows;
        const a = boxes[from]!,
          b = boxes[to]!;
        return {
          x1: forward ? a.x + width : a.x,
          y1: a.y + height / 2,
          x2: forward ? b.x : b.x + width,
          y2: b.y + height / 2,
          from,
          to,
          sites: forward ? [3, 1] : [1, 3],
          arrow: diagram.directed !== false,
        };
      });
      const groups = [boxes[0]!, boxes[rows]!].map((box) => ({
        x: box.x - pad,
        y: y - pad,
        width: width + 2 * pad,
        height: total + 2 * pad,
      }));
      if (placeLabels(diagram, edges, groups, rect, size, font))
        return { size, boxes, edges, groups };
    }
  }
}

const templates = new Map<number, Point[][]>();
/** Candidate arrangements in a unit square: rings, a ring around one hub, and staggered rows. */
function arrangements(count: number) {
  const known = templates.get(count);
  if (known) return known;
  const ring = (n: number, turn = 0) =>
    Array.from({ length: n }, (_, i) => {
      const angle = 2 * Math.PI * (i / n + turn) - Math.PI / 2;
      return { x: 0.5 + Math.cos(angle) / 2, y: 0.5 + Math.sin(angle) / 2 };
    });
  const rows = (sizes: number[], turned = false) =>
    sizes.flatMap((n, row) =>
      Array.from({ length: n }, (_, i) => {
        const along = n === 1 ? 0.5 : i / (n - 1);
        const down = sizes.length === 1 ? 0.5 : row / (sizes.length - 1);
        return turned ? { x: down, y: along } : { x: along, y: down };
      }),
    );
  const list = [rows([count])];
  if (count > 2) list.push(ring(count), ring(count, 0.5 / count));
  if (count > 4) list.push([{ x: 0.5, y: 0.5 }, ...ring(count - 1)]);
  for (let first = 1; first < count; first++)
    if (Math.abs(count - 2 * first) <= 2) list.push(rows([first, count - first]));
  for (let a = 1; a <= 3; a++)
    for (let b = 1; b <= 4; b++) {
      const c = count - a - b;
      if (c >= 1 && c <= 3 && Math.abs(a - c) <= 1) list.push(rows([a, b, c], true));
    }
  // Every arrangement fills the square, so a wide slide is used in full.
  const filled = list.map((points) => {
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    const fill = (value: number, all: number[]) => {
      const low = Math.min(...all),
        high = Math.max(...all);
      return high - low < 1e-6 ? 0.5 : (value - low) / (high - low);
    };
    return points.map((p) => ({ x: fill(p.x, xs), y: fill(p.y, ys) }));
  });
  templates.set(count, filled);
  return filled;
}

const searches = new Map<string, Point[][]>();
/**
 * Assigns labels to the slots of every arrangement so that few links cross and none runs behind a
 * label. Swaps are tried in a fixed order, so the same diagram always gets the same picture.
 */
function arrange({ labels, links, directed }: SlideDiagram) {
  const key = [labels.length, directed !== false, ...links.map((l) => l.from + ">" + l.to)].join();
  const known = searches.get(key);
  if (known) return known;
  const wide = 2.2;
  const cost = (slots: Point[], order: number[]) => {
    const at = (i: number) => slots[order[i]!]!;
    const lines = links.map(({ from, to }) => ({
      x1: at(from).x * wide,
      y1: at(from).y,
      x2: at(to).x * wide,
      y2: at(to).y,
    }));
    let total = 0;
    lines.forEach((line, i) => {
      total += Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
      if (directed !== false && line.x2 < line.x1 - 0.01) total += 0.35;
      for (let j = 0; j < i; j++) if (crosses(line, lines[j]!)) total += 6;
      labels.forEach((_, node) => {
        if (node === links[i]!.from || node === links[i]!.to) return;
        const { x, y } = at(node);
        const box = { x: x * wide - 0.2, y: y - 0.13, width: 0.4, height: 0.26 };
        if (meets(line, box)) total += 40;
      });
    });
    return total;
  };
  const near = labels.map((_, i) =>
    links.flatMap(({ from, to }) => (from === i ? [to] : to === i ? [from] : [])),
  );
  const walk = (start: number) => {
    const seen = new Set([start]);
    for (const node of seen) for (const next of near[node]!) seen.add(next);
    return [...seen];
  };
  const hub = near.reduce((best, list, i) => (list.length > near[best]!.length ? i : best), 0);
  const result = arrangements(labels.length)
    .map((slots) => {
      let best = { total: Infinity, order: [] as number[] };
      for (const visited of [walk(0), walk(hub), labels.map((_, i) => i)]) {
        const order = labels.map((_, i) => visited.indexOf(i));
        let total = cost(slots, order);
        for (let improved = true; improved;) {
          improved = false;
          for (let a = 0; a < order.length; a++)
            for (let b = a + 1; b < order.length; b++) {
              [order[a], order[b]] = [order[b]!, order[a]!];
              const next = cost(slots, order);
              if (next < total - 1e-9) {
                total = next;
                improved = true;
              } else [order[a], order[b]] = [order[b]!, order[a]!];
            }
        }
        if (total < best.total - 1e-9) best = { total, order: [...order] };
      }
      return { total: best.total, points: best.order.map((slot) => slots[slot]!) };
    })
    .sort((a, b) => a.total - b.total)
    .map(({ points }) => points);
  if (searches.size > 60) searches.clear();
  searches.set(key, result);
  return result;
}

const siteAt = (box: VisualRect, site: number) => ({
  x: box.x + box.width * [0.5, 0, 0.5, 1][site]!,
  y: box.y + box.height * [0, 0.5, 1, 0.5][site]!,
});

/** Joins the sides of two boxes that give the shortest clear line. */
function route(diagram: SlideDiagram, boxes: VisualRect[]) {
  const arrow = diagram.directed !== false;
  const used = new Map<string, number>();
  const edges: DiagramEdge[] = [];
  for (const { from, to } of diagram.links) {
    const a = boxes[from]!,
      b = boxes[to]!;
    const paired = diagram.links.some((other) => other.from === to && other.to === from);
    let best: { cost: number; edge: DiagramEdge } | undefined;
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) {
        const start = siteAt(a, i),
          end = siteAt(b, j);
        const line = { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
        const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
        // A line has to leave its own boxes outwards.
        const out = (site: number, dx: number, dy: number) =>
          [-dy, -dx, dy, dx][site]! / length > 0.2;
        if (length < 18) continue;
        if (!out(i, line.x2 - line.x1, line.y2 - line.y1)) continue;
        if (!out(j, line.x1 - line.x2, line.y1 - line.y2)) continue;
        if (boxes.some((box, node) => node !== from && node !== to && meets(line, grow(box, 5))))
          continue;
        const shared = (used.get(from + ":" + i) ?? 0) + (used.get(to + ":" + j) ?? 0);
        const cost =
          length + 14 * shared + 60 * edges.filter((other) => crosses(line, other)).length;
        if (!best || cost < best.cost - 1e-9)
          best = { cost, edge: { ...line, from, to, sites: [i, j], arrow } };
      }
    if (!best) return;
    const { edge } = best;
    if (paired) {
      // Two opposite arrows run side by side instead of on top of each other.
      const length = Math.hypot(edge.x2 - edge.x1, edge.y2 - edge.y1);
      const x = (-7 * (edge.y2 - edge.y1)) / length,
        y = (7 * (edge.x2 - edge.x1)) / length;
      edges.push({
        x1: edge.x1 + x,
        y1: edge.y1 + y,
        x2: edge.x2 + x,
        y2: edge.y2 + y,
        from,
        to,
        arrow,
      });
    } else edges.push(edge);
    for (const key of [from + ":" + edge.sites![0], to + ":" + edge.sites![1]])
      used.set(key, (used.get(key) ?? 0) + 1);
  }
  return edges;
}

function network(diagram: SlideDiagram, rect: VisualRect, font: SlideFont) {
  const { labels } = diagram;
  const arranged = arrange(diagram);
  for (let size = 18; size >= 12; size--) {
    const natural = Math.max(...labels.map((label) => textWidth(label, size, font))) + 20;
    let best: { cost: number; boxes: VisualRect[]; edges: DiagramEdge[] } | undefined;
    for (const share of [1, 0.7, 0.5]) {
      const width = Math.min(220, Math.max(64, natural * share));
      const lines = wrapAll(labels, width, size, font);
      if (!lines) continue;
      const height = Math.max(36, boxHeight(lines, size));
      if (width > rect.width || height > rect.height) continue;
      // Leave short links on a wide slide.
      const area = {
        width: Math.min(rect.width - width, 760),
        height: Math.min(rect.height - height, 320),
      };
      arranged.forEach((points, rank) => {
        const boxes = points.map(({ x, y }) => ({
          x: rect.x + (rect.width - width) / 2 + (x - 0.5) * area.width,
          y: rect.y + (rect.height - height) / 2 + (y - 0.5) * area.height,
          width,
          height,
        }));
        if (
          boxes.some((box, i) =>
            boxes.some((b, j) => j < i && overlaps(grow(box, 11), grow(b, 11))),
          )
        )
          return;
        const edges = route(diagram, boxes);
        if (!edges || !placeLabels(diagram, edges, boxes, rect, size, font)) return;
        const crossings = edges.reduce(
          (sum, edge, i) => sum + edges.slice(0, i).filter((other) => crosses(edge, other)).length,
          0,
        );
        const cost = 100 * crossings + 10 * rank;
        if (!best || cost < best.cost) best = { cost, boxes, edges };
      });
      if (best) return { size, boxes: best.boxes, edges: best.edges };
    }
  }
}

/**
 * Positions every part of a diagram, or returns nothing when it would need type below 12 pt or when
 * its links do not draw its structure.
 * The preview, the box check and the PowerPoint export all read this result.
 */
export function diagramLayout(
  diagram: SlideDiagram,
  rect: VisualRect,
  font: SlideFont = "Arial",
): DiagramLayout | undefined {
  // Everything below follows the links from label to label.
  if (diagram.labels.length < 2 || diagramProblem(diagram)) return;
  const layout =
    diagram.structure === "timeline"
      ? timeline(diagram, rect, font)
      : diagram.structure === "comparison"
        ? comparison(diagram, rect, font)
        : diagram.structure === "network"
          ? network(diagram, rect, font)
          : gridDiagram(diagram, rect, font);
  return layout && { dots: [], stems: [], groups: [], ...layout };
}
