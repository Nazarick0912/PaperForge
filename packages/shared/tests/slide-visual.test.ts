import { describe, expect, it } from "vitest";
import {
  SlideDeckSchema,
  slidePresentation,
  SlideThemeIdSchema,
  SlideCodeSchema,
  SlideOutlineSchema,
  SlideOutlineSlideSchema,
  SlideSchema,
  SlideVisualSchema,
  replaceSlide,
  type SlideDiagram,
  type SlideFigure,
  type SlideMaths,
  type SlideTable,
  type SlideVisual,
} from "../src/index.js";
import {
  scenarioAMinimalDeckFixture,
  scenarioBOutlineFixture,
  scenarioDTitleAndContentSlideFixture,
  scenarioFAllLayoutsDeckFixture,
} from "./fixtures/slides/index.js";

const citation = {
  documentId: "abe00000-0000-4000-8000-000000000001",
  segmentId: "abe00000-0000-4000-8000-000000000002",
};
const figure: SlideFigure = {
  kind: "figure",
  citation,
  assetId: "abe00000-0000-4000-8000-000000000003",
  altText: "A fork with two outgoing paths",
};
const table: SlideTable = {
  kind: "table",
  header: ["Path", "Length"],
  rows: [["Left", "1.20"]],
};
const diagram: SlideDiagram = {
  kind: "diagram",
  structure: "process",
  labels: ["Start", "Compare", "Stop"],
  links: [
    { from: 0, to: 1 },
    { from: 1, to: 2 },
  ],
};
const maths: SlideMaths = { kind: "maths", block: { type: "blockMath", latex: "\\sqrt{x}" } };
const slide = { ...scenarioDTitleAndContentSlideFixture, sourceReferences: [citation] };
const row = { id: slide.id, title: slide.title, sourceReferences: [citation] };

describe("Content slides led by a visual", () => {
  const empty = { ...slide, body: { blocks: [] } };
  const chart: SlideVisual = {
    kind: "chart",
    chartType: "bar",
    categories: ["Tin", "Zinc"],
    series: [{ name: "Lanterns", values: [4, 7] }],
  };

  it("lets a visual stand in for the text, and still needs one of them", () => {
    for (const visual of [figure, table, diagram, maths, chart])
      expect(SlideSchema.parse({ ...empty, visual })).toStrictEqual({ ...empty, visual });
    expect(SlideSchema.safeParse(empty).error?.issues).toMatchObject([
      { path: ["body", "blocks"], message: "A content slide needs body text or a visual" },
    ]);
    // Text that is present must still say something, with or without a visual.
    const blank = { blocks: [{ type: "paragraph", inlines: [] }] };
    expect(SlideSchema.safeParse({ ...empty, body: blank, visual: chart }).success).toBe(false);
    // Other layouts keep their own text rules.
    const columns = { ...empty, layout: "twoColumn", visual: chart };
    expect(SlideSchema.safeParse(columns).success).toBe(false);
  });

  it.each(SlideThemeIdSchema.options)(
    "gives the visual the space below the title in %s",
    (theme) => {
      for (const visual of [figure, table, diagram, chart]) {
        const led = SlideSchema.parse({ ...empty, visual });
        const pages = slidePresentation.layout(led, theme);
        expect(pages).toHaveLength(1);
        const { areas, visual: area } = pages[0]!;
        expect(areas.map(({ role }) => role)).not.toContain("body");
        const title = areas.find(({ role }) => role === "title")!;
        expect(area!.y).toBeGreaterThanOrEqual(title.y + title.height);
        expect(area!.x).toBeGreaterThanOrEqual(0);
        expect(area!.x + area!.width).toBeLessThanOrEqual(slidePresentation.width);
        expect(area!.y + area!.height).toBeLessThanOrEqual(slidePresentation.height - 34);
        // Centred on the slide, and at least as large as it would be beside text.
        expect(area!.x + area!.width / 2).toBeCloseTo(slidePresentation.width / 2, 0);
        const beside = slidePresentation
          .layout(SlideSchema.parse({ ...slide, visual }), theme)
          .find((page) => page.visual)!.visual!;
        expect(area!.width * area!.height).toBeGreaterThanOrEqual(beside.width * beside.height);
      }
    },
  );
});

describe("Slide visuals", () => {
  it("preserves old deck and outline drafts without inserting defaults", () => {
    expect(SlideDeckSchema.parse(scenarioFAllLayoutsDeckFixture)).toStrictEqual(
      scenarioFAllLayoutsDeckFixture,
    );
    expect(SlideOutlineSchema.parse(scenarioBOutlineFixture)).toStrictEqual(
      scenarioBOutlineFixture,
    );
  });

  it.each([
    figure,
    table,
    diagram,
    maths,
    {
      kind: "code" as const,
      block: { type: "codeBlock" as const, text: "\tif (x) {\n\n  next();\n}\n" },
    },
  ])("round-trips a cited $kind through slide replacement", (visual) => {
    const deck = scenarioAMinimalDeckFixture;
    const original = deck.sections[0]!.slides[1]!;
    const replacement = { ...slide, id: original.id, visual };
    const result = replaceSlide(deck, original.id, replacement);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const saved = SlideDeckSchema.parse(JSON.parse(JSON.stringify(result.deck)));
      expect(saved.sections[0]!.slides[1]).toStrictEqual(replacement);
      expect(saved.sections[0]!.slides[0]).toStrictEqual(deck.sections[0]!.slides[0]);
    }
    expect(SlideSchema.safeParse({ ...replacement, sourceReferences: [] }).success).toBe(
      visual.kind !== "figure",
    );
  });

  it("keeps one visual on every layout except title and section slides", () => {
    for (const section of scenarioFAllLayoutsDeckFixture.sections) {
      for (const original of section.slides) {
        const input = { ...original, sourceReferences: [citation], visual: figure };
        expect(SlideSchema.safeParse(input).success).toBe(
          original.layout === "titleAndContent" || original.layout === "twoColumn",
        );
      }
    }
    for (const visual of [[figure, table], null, { kind: "unknown" }]) {
      expect(SlideSchema.safeParse({ ...slide, visual }).success).toBe(false);
    }
  });

  it("requires the cited figure segment on the slide and the outline row", () => {
    const upper = {
      documentId: citation.documentId.toUpperCase(),
      segmentId: citation.segmentId.toUpperCase(),
    };
    for (const [reference, valid] of [
      [upper, true],
      [{ documentId: citation.documentId }, false],
      [{ ...citation, segmentId: figure.assetId }, false],
      [{ ...citation, documentId: figure.assetId }, false],
    ] as const) {
      const sourceReferences = [reference];
      expect(SlideSchema.safeParse({ ...slide, visual: figure, sourceReferences }).success).toBe(
        valid,
      );
      expect(
        SlideOutlineSlideSchema.safeParse({ ...row, visualSuggestion: figure, sourceReferences })
          .success,
      ).toBe(valid);
    }
  });

  it.each([
    { citation: undefined },
    { citation: { documentId: citation.documentId } },
    { assetId: "invalid" },
    { altText: " " },
    { altText: "a".repeat(241) },
    { url: "https://example.invalid" },
    { bytes: [1] },
  ])("rejects incomplete or embedded figures %j", (fields) => {
    expect(SlideVisualSchema.safeParse({ ...figure, ...fields }).success).toBe(false);
  });

  it("allows a lecturer to change or remove a suggestion before body generation", () => {
    const plan = structuredClone(scenarioBOutlineFixture);
    const planned = plan.sections[0]!.slides[1]!;
    expect(
      SlideOutlineSlideSchema.safeParse({
        ...row,
        sourceReferences: [],
        visualSuggestion: { kind: "table", description: "Compare" },
      }).success,
    ).toBe(true);
    for (const kind of ["table", "diagram", "maths", "code", "chart"] as const) {
      planned.visualSuggestion = { kind, description: "Compare the paths" };
      expect(SlideOutlineSchema.parse(plan)).toStrictEqual(plan);
    }
    delete planned.visualSuggestion;
    expect(SlideOutlineSchema.parse(plan)).toStrictEqual(scenarioBOutlineFixture);
    for (const layout of ["title", "sectionDivider"]) {
      expect(
        SlideOutlineSlideSchema.safeParse({ ...row, layout, visualSuggestion: figure }).success,
      ).toBe(false);
    }
    for (const visualSuggestion of [
      table,
      { kind: "diagram", description: " " },
      { kind: "maths", description: "x".repeat(161) },
    ]) {
      expect(SlideOutlineSlideSchema.safeParse({ ...row, visualSuggestion }).success).toBe(false);
    }
  });

  it("keeps a rectangular header and up to eight data rows including empty cells", () => {
    const header = ["a", "b", "c", "d", "e"];
    const rows = Array.from({ length: 8 }, () => ["1.20", "a".repeat(80), "<", "", "0"]);
    const full = { ...table, header, rows };
    expect(SlideVisualSchema.parse(full)).toStrictEqual(full);
    expect(SlideVisualSchema.safeParse({ ...table, header: ["", "Length"] }).success).toBe(true);
    for (const fields of [
      { header: [...header, "f"], rows: [[...header, "6"]] },
      { header: ["a"], rows: [["1"]] },
      { rows: [] },
      { header, rows: [...rows, header] },
      { header },
      { header: [" ", ""] },
      { rows: [["a", 2]] },
      { rows: [["a", "b\nc"]] },
      { rows: [["a", "b".repeat(81)]] },
    ]) {
      expect(SlideVisualSchema.safeParse({ ...table, ...fields }).success).toBe(false);
    }
  });

  it("accepts a rooted tree and a closed ring in any link order", () => {
    const longest = {
      ...diagram,
      labels: Array(8).fill("x".repeat(40)),
      links: Array.from({ length: 7 }, (_, from) => ({ from, to: from + 1 })),
    };
    expect(SlideVisualSchema.parse(longest)).toStrictEqual(longest);
    const tree = {
      ...diagram,
      structure: "hierarchy",
      links: [
        { from: 2, to: 1 },
        { from: 2, to: 0 },
      ],
    };
    const ring = { ...diagram, structure: "cycle", links: [{ from: 2, to: 0 }, ...diagram.links] };
    expect(SlideVisualSchema.parse(tree)).toStrictEqual(tree);
    expect(SlideVisualSchema.parse(ring)).toStrictEqual(ring);
    expect(SlideVisualSchema.safeParse({ ...tree, structure: "process" }).success).toBe(false);
    for (const structure of ["process", "hierarchy"]) {
      expect(SlideVisualSchema.safeParse({ ...ring, structure }).success).toBe(false);
    }
  });

  it("rejects dangling, duplicate, cyclic, disconnected or oversized diagrams", () => {
    const link = (from: number, to: number) => ({ from, to });
    const pair = [link(0, 1), link(1, 0)];
    for (const fields of [
      { links: [link(0, 3), link(1, 2)] },
      { links: [link(-1, 1), link(1, 2)] },
      { links: [link(0, 1), link(0, 1)] },
      { links: [link(0, 0), link(1, 2)] },
      { links: pair },
      { structure: "hierarchy", links: pair },
      { structure: "cycle" },
      {
        structure: "cycle",
        labels: ["a", "b", "c", "d"],
        links: [...pair, link(2, 3), link(3, 2)],
      },
      { labels: ["a", "b", " "] },
      { labels: ["a", "b", "c".repeat(41)] },
      {
        labels: Array(9).fill("x"),
        links: Array.from({ length: 8 }, (_, from) => ({ from, to: from + 1 })),
      },
    ]) {
      expect(SlideVisualSchema.safeParse({ ...diagram, ...fields }).success).toBe(false);
    }
  });

  it("accepts one bounded PortableContent display equation", () => {
    for (const block of [
      { type: "inlineMath", latex: "x" },
      { type: "blockMath", latex: " " },
      { type: "blockMath", latex: "x".repeat(513) },
    ]) {
      expect(SlideVisualSchema.safeParse({ ...maths, block }).success).toBe(false);
    }
  });
});

it("keeps literal code, including tabs and blank lines, and bounds the wrapped result", () => {
  const text = "\n\t" + "x".repeat(230) + "\n  \n";
  const code = (text: string) => ({ kind: "code", block: { type: "codeBlock", text } });
  expect(SlideCodeSchema.parse(code(text.replaceAll("\n", "\r\n")))).toEqual(code(text));
  const result = slidePresentation.codeLayout(text, { width: 470, height: 372 })!;
  expect(result.original.map((parts) => parts.join("")).join("\n")).toBe(text);
  expect(result.lines[1]).toMatch(/^ {4}x/);
  expect(result.lines[2]).toMatch(/^ {4}x/);
  for (const invalid of ["  ", "z".repeat(1801), "row\n".repeat(23)])
    expect(SlideCodeSchema.safeParse(code(invalid)).success).toBe(false);
});
it.each(SlideThemeIdSchema.options)(
  "places one intact visual and its credit after overflowing text in %s",
  (theme) => {
    const long = SlideSchema.parse({
      ...slide,
      visual: table,
      body: {
        blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "word ".repeat(1800) }] }],
      },
    });
    const pages = slidePresentation.layout(long, theme);
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.filter((p) => p.visual)).toHaveLength(1);
    expect(pages.at(-1)!.areas.map((a) => a.role)).toEqual(["continuation"]);
    const area = pages.at(-1)!.visual!;
    expect(area.visual).toEqual(table);
    expect(area.citation!.y).toBeGreaterThanOrEqual(area.y + area.height);
    expect(area.citation!.y + area.citation!.height).toBeLessThan(506);
    expect(area.size).toBe(18);
    const simple = SlideSchema.parse({
      ...slide,
      visual: diagram,
      sourceReferences: [],
      title: "Steps",
      body: {
        blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Observe each step." }] }],
      },
    });
    const [first] = slidePresentation.layout(simple, theme);
    expect(first!.visual?.citation).toBeUndefined();
    const body = first!.areas.find((a) => a.role === "body")!;
    expect(
      body.y + body.height <= first!.visual!.y || body.x + body.width <= first!.visual!.x,
    ).toBe(true);
  },
);
