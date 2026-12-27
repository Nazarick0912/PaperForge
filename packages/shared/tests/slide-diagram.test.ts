import { describe, expect, it } from "vitest";
import {
  diagramLayout,
  SlideDeckSchema,
  SlideDiagramSchema,
  type SlideDiagram,
} from "../src/index.js";

type Rect = { x: number; y: number; width: number; height: number };
const page = { x: 60, y: 82, width: 840, height: 372 };
const beside = { x: 402, y: 120, width: 498, height: 334 };
const below = { x: 60, y: 240, width: 840, height: 214 };

function diagram(
  structure: SlideDiagram["structure"],
  labels: string[],
  links: [number, number, string?][],
  directed?: boolean,
): SlideDiagram {
  return {
    kind: "diagram",
    structure,
    labels,
    links: links.map(([from, to, label]) => ({ from, to, ...(label ? { label } : {}) })),
    ...(directed === undefined ? {} : { directed }),
  };
}
const valid = (value: unknown) => SlideDiagramSchema.safeParse(value).success;

const letters = ["A", "B", "C", "D", "E", "F"];
const weighted = diagram(
  "network",
  letters,
  [
    [0, 1, "4"],
    [0, 2, "2"],
    [1, 2, "1"],
    [1, 3, "5"],
    [2, 3, "8"],
    [2, 4, "10"],
    [3, 4, "2"],
    [3, 5, "6"],
    [4, 5, "3"],
  ],
  false,
);
const timeline = diagram(
  "timeline",
  ["1936: Turing machine", "1945: Stored program", "1969: ARPANET", "1989: World Wide Web"],
  [
    [0, 1, "9 years"],
    [1, 2],
    [2, 3],
  ],
);
const comparison = diagram(
  "comparison",
  ["Breadth first", "Uses a queue", "Finds shortest paths", "Depth first", "Uses a stack"],
  [
    [0, 3],
    [1, 4, "structure"],
    [2, 4],
  ],
  false,
);

describe("diagram structures", () => {
  it("round-trips the new structures with labels and direction", () => {
    for (const visual of [weighted, timeline, comparison])
      expect(SlideDiagramSchema.parse(visual)).toStrictEqual(visual);
  });

  it("requires a connected network without loops or repeated links", () => {
    const three = letters.slice(0, 3);
    expect(valid(diagram("network", three, [[0, 1], [1, 0], [1, 2]]))).toBe(true); // prettier-ignore
    // Without arrows the reverse link repeats the first one.
    expect(valid(diagram("network", three, [[0, 1], [1, 0], [1, 2]], false))).toBe(false); // prettier-ignore
    expect(valid(diagram("network", three, [[0, 1], [0, 1], [1, 2]]))).toBe(false); // prettier-ignore
    expect(valid(diagram("network", three, [[0, 1]]))).toBe(false);
    expect(valid(diagram("network", three, [[0, 1], [2, 2]]))).toBe(false); // prettier-ignore
    expect(valid(diagram("network", three, [[0, 1], [1, 3]]))).toBe(false); // prettier-ignore
    const many = Array.from({ length: 6 }, (_, a) =>
      Array.from({ length: 6 }, (_, b): [number, number] => [a, b]),
    )
      .flat()
      .filter(([a, b]) => a < b);
    expect(valid(diagram("network", letters, many.slice(0, 14)))).toBe(true);
    expect(valid(diagram("network", letters, many))).toBe(false);
  });

  it("requires one line for a timeline and two linked sides for a comparison", () => {
    const four = letters.slice(0, 4);
    expect(valid(diagram("timeline", four, [[2, 3], [0, 1], [1, 2]]))).toBe(true); // prettier-ignore
    expect(valid(diagram("timeline", four, [[0, 1], [0, 2], [2, 3]]))).toBe(false); // prettier-ignore
    expect(valid(diagram("comparison", four, [[0, 2], [3, 1]]))).toBe(true); // prettier-ignore
    expect(valid(diagram("comparison", four, [[0, 1], [2, 3]]))).toBe(false); // prettier-ignore
    expect(valid(diagram("comparison", four, [[0, 2]]))).toBe(false);
    expect(valid(diagram("comparison", four, [[0, 2], [2, 0], [1, 3]]))).toBe(false); // prettier-ignore
  });

  it("bounds link labels", () => {
    expect(SlideDiagramSchema.safeParse(timeline).success).toBe(true);
    for (const label of [" ", "a\nb", "x".repeat(25)]) {
      const links = timeline.links.map((link, index) => (index === 0 ? { ...link, label } : link));
      const result = SlideDiagramSchema.safeParse({ ...timeline, links });
      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path: ["links", 0, "label"] }),
      ]);
    }
  });
});

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width - 0.1 &&
  b.x < a.x + a.width - 0.1 &&
  a.y < b.y + b.height - 0.1 &&
  b.y < a.y + a.height - 0.1;

/** Samples the line, which is enough to notice one running behind a box. */
function runsThrough(edge: { x1: number; y1: number; x2: number; y2: number }, box: Rect) {
  return Array.from({ length: 99 }, (_, i) => (i + 1) / 100).some((t) =>
    overlaps(
      { x: edge.x1 + (edge.x2 - edge.x1) * t, y: edge.y1 + (edge.y2 - edge.y1) * t, width: 0.2, height: 0.2 }, // prettier-ignore
      box,
    ),
  );
}

function seeded(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

describe("diagramLayout", () => {
  it("is deterministic, stays in its box and never overlaps", () => {
    const random = seeded(42);
    const samples = [weighted, timeline, comparison].map((visual) => ({
      visual,
      checkDeterminism: true,
    }));
    for (let n = 2; n <= 8; n++) {
      for (const k of [0, 1, 2, 3, 6, 9, 11]) {
        const labels = Array.from({ length: n }, (_, i) => `Node ${"long ".repeat(k % 4)}${i}`);
        const links = labels.slice(1).map((_, i): [number, number, string?] => {
          const from = Math.floor(random() * (i + 1));
          return [from, i + 1, k % 2 ? String(i + 3) : undefined];
        });
        for (let extra = 0; extra < k && links.length < 14; extra++) {
          const [a, b] = [Math.floor(random() * n), Math.floor(random() * n)];
          if (a !== b && !links.some(([f, t]) => (f === a && t === b) || (f === b && t === a)))
            links.push([a, b, k % 2 ? "9" : undefined]);
        }
        samples.push({
          visual: diagram("network", labels, links, k % 3 === 0 ? false : undefined),
          checkDeterminism: n === 8 && (k === 6 || k === 11),
        });
        const chain = labels.slice(1).map((_, i): [number, number, string?] => [i, i + 1, "next"]);
        samples.push(
          { visual: diagram("timeline", labels, chain), checkDeterminism: false },
          { visual: diagram("process", labels, chain), checkDeterminism: false },
        );
      }
    }
    for (const { visual, checkDeterminism } of samples) {
      expect(valid(visual)).toBe(true);
      for (const rect of [page, below]) {
        const layout = diagramLayout(visual, rect)!;
        expect(layout, JSON.stringify(visual)).toBeDefined();
        if (checkDeterminism) expect(diagramLayout(visual, rect)).toEqual(layout);
        expect(layout.size).toBeGreaterThanOrEqual(12);
        const labels = layout.edges.flatMap(({ label }) => label ?? []);
        expect(labels).toHaveLength(visual.links.filter(({ label }) => label).length);
        const shapes: Rect[] = [...layout.boxes, ...labels];
        for (const [i, shape] of shapes.entries()) {
          expect(shape.x).toBeGreaterThanOrEqual(rect.x - 0.1);
          expect(shape.y).toBeGreaterThanOrEqual(rect.y - 0.1);
          expect(shape.x + shape.width).toBeLessThanOrEqual(rect.x + rect.width + 0.1);
          expect(shape.y + shape.height).toBeLessThanOrEqual(rect.y + rect.height + 0.1);
          expect(shapes.slice(0, i).some((other) => overlaps(shape, other))).toBe(false);
        }
        for (const edge of layout.edges)
          expect(layout.boxes.some((box) => runsThrough(edge, box))).toBe(false);
      }
    }
  });

  it("draws arrows unless the links have no direction", () => {
    expect(diagramLayout(weighted, page)!.edges.some(({ arrow }) => arrow)).toBe(false);
    expect(diagramLayout(timeline, page)!.edges.every(({ arrow }) => arrow)).toBe(true);
  });

  it("orders the timeline by its links and turns it downwards in a narrow box", () => {
    const shuffled = diagram("timeline", ["Third", "First", "Second"], [[1, 2], [2, 0]]); // prettier-ignore
    const wide = diagramLayout(shuffled, page)!;
    expect(wide.dots.map(({ x }) => x)).toEqual(
      [2, 0, 1].map((i) => wide.dots.map(({ x }) => x).sort((a, b) => a - b)[i]),
    );
    const tall = diagramLayout(shuffled, { ...beside, width: 300 })!;
    expect(new Set(tall.dots.map(({ x }) => x)).size).toBe(1);
  });

  it("keeps opposite arrows apart", () => {
    const [a, b] = diagramLayout(diagram("network", ["A", "B"], [[0, 1, "ping"], [1, 0, "reply"]]), page)!.edges; // prettier-ignore
    expect(Math.hypot(a!.x1 - b!.x2, a!.y1 - b!.y2)).toBeGreaterThan(1);
    expect(a!.sites).toBeUndefined();
    expect(b!.sites).toBeUndefined();
  });

  it("puts the two sides of a comparison in their own panels", () => {
    const { groups, boxes } = diagramLayout(comparison, page)!;
    expect(groups).toHaveLength(2);
    boxes.forEach((box, i) => expect(overlaps(box, groups[i < 3 ? 0 : 1]!)).toBe(true));
    expect(overlaps(groups[0]!, groups[1]!)).toBe(false);
  });
});

describe("diagrams whose links do not draw their structure", () => {
  const broken: SlideDiagram[] = [
    diagram("timeline", ["A", "B"], [[0, 0]]),
    diagram("timeline", ["A", "B", "C"], [[0, 1], [1, 0]]), // prettier-ignore
    diagram("timeline", ["A", "B"], [[0, 7]]),
    diagram("network", ["A", "B", "C"], [[0, 1]]),
    diagram("network", ["A", "B"], [[0, 0]]),
    diagram("network", ["A", "B"], [[0, 9]]),
    diagram("comparison", ["A", "B"], [[0, 5]]),
    diagram("process", ["A", "B"], [[1, 1]]),
    diagram("process", ["A", "B"], [[5, 1]]),
    diagram("hierarchy", ["A", "B", "C"], [[1, 2], [2, 1]]), // prettier-ignore
    diagram("cycle", ["A", "B"], [[0, 0], [1, 1]]), // prettier-ignore
  ];
  const slide = {
    id: crypto.randomUUID(),
    title: "Links",
    layout: "titleAndContent",
    body: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Text" }] }] },
    boxes: { visual: page },
    sourceReferences: [],
  };
  const deck = (visual: SlideDiagram) => ({
    id: crypto.randomUUID(),
    title: "Deck",
    theme: "academic-clean",
    aspectRatio: "16:9",
    sourceReferences: [],
    sections: [
      { id: crypto.randomUUID(), title: "Section", sourceReferences: [], slides: [{ ...slide, visual }] }, // prettier-ignore
    ],
  });

  it("have no layout and are reported by the schema instead of thrown", () => {
    for (const visual of broken) {
      expect(diagramLayout(visual, page), JSON.stringify(visual)).toBeUndefined();
      const result = SlideDeckSchema.safeParse(deck(visual));
      expect(result.success).toBe(false);
      // Only the links are at fault, so nothing tells the educator to enlarge the box.
      expect(result.error!.issues.map(({ path }) => path.slice(-2))).toEqual([["visual", "links"]]);
    }
    expect(SlideDeckSchema.safeParse(deck(timeline)).success).toBe(true);
    const small = { ...deck(timeline) };
    small.sections[0]!.slides[0]!.boxes = { visual: { x: 60, y: 82, width: 160, height: 100 } };
    expect(SlideDeckSchema.safeParse(small).success).toBe(false);
  });
});
