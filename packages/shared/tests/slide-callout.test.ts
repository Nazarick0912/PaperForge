import { describe, expect, it } from "vitest";
import {
  CalloutSlideSchema,
  SlideDeckSchema,
  SlideOutlineSlideSchema,
  slidePresentation,
  SlideSchema,
  SlideThemeIdSchema,
  slideVisual,
  type CalloutSlide,
  type Slide,
  type SlideContent,
  type SlideVisual,
} from "../src/index.js";
import { scenarioFAllLayoutsDeckFixture } from "./fixtures/slides/index.js";

const citation = {
  documentId: "abe00000-0000-4000-8000-000000000001",
  segmentId: "abe00000-0000-4000-8000-000000000002",
};
const words = (count: number): SlideContent => ({
  blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "word ".repeat(count).trim() }] }],
});
const callout: CalloutSlide = {
  id: "abe00000-0000-4000-8000-000000000009",
  layout: "callout",
  title: "The handshake lemma",
  statement: "The degrees of all vertices add up to twice the number of edges.",
  sourceReferences: [citation],
};
const chart: SlideVisual = {
  kind: "chart",
  chartType: "bar",
  categories: ["A", "B"],
  series: [{ name: "Degree", values: [2, 3] }],
};
const twoColumn: Slide = {
  id: callout.id,
  layout: "twoColumn",
  title: "Two views",
  leftColumn: { heading: "Left", content: words(8) },
  rightColumn: { content: words(12) },
  sourceReferences: [citation],
};

describe("callout slides", () => {
  it("round-trips with and without an explanation and a visual", () => {
    for (const slide of [
      callout,
      { ...callout, explanation: words(5) },
      { ...callout, explanation: words(5), visual: chart, subtitle: "A counting argument" },
    ])
      expect(SlideSchema.parse(slide)).toStrictEqual(slide);
    const deck = structuredClone(scenarioFAllLayoutsDeckFixture);
    deck.sections[0]!.slides.push(callout);
    expect(SlideDeckSchema.parse(deck)).toStrictEqual(deck);
    expect(CalloutSlideSchema.safeParse({ ...callout, statement: " " }).success).toBe(false);
    expect(SlideSchema.safeParse({ ...callout, body: words(1) }).success).toBe(false);
  });

  it("allows only the boxes its fields fill", () => {
    const rect = { x: 80, y: 160, width: 500, height: 100 };
    const boxes = (value: object) => SlideSchema.safeParse({ ...callout, boxes: value }).success;
    expect(boxes({ statement: rect })).toBe(true);
    expect(boxes({ explanation: rect })).toBe(false);
    expect(boxes({ body: rect })).toBe(false);
    expect(boxes({ statement: { ...rect, x: 5 } })).toBe(false);
  });

  it.each(SlideThemeIdSchema.options)("keeps the panel around its statement in %s", (theme) => {
    for (const slide of [
      callout,
      { ...callout, explanation: words(40) },
      { ...callout, explanation: words(12), visual: chart },
      { ...callout, visual: chart },
      { ...callout, statement: "word ".repeat(300).trim(), explanation: words(400) },
      { ...callout, boxes: { statement: { x: 300, y: 200, width: 400, height: 120 } } },
    ]) {
      const pages = slidePresentation.layout(slide, theme);
      const shown = pages.flatMap((page) =>
        page.areas.filter(({ role }) => role === "statement" || role === "explanation"),
      );
      expect(shown.some(({ role }) => role === "statement")).toBe(true);
      expect(shown.some(({ role }) => role === "explanation")).toBe("explanation" in slide);
      expect(pages.filter(({ visual }) => visual)).toHaveLength("visual" in slide ? 1 : 0);
      for (const page of pages) {
        const statement = page.areas.find(({ role }) => role === "statement");
        expect(page.rules).toHaveLength(statement ? 2 : 0);
        if (statement) {
          const panel = page.rules[0]!;
          expect(panel.x).toBeLessThan(statement.x);
          expect(panel.y + panel.height).toBeGreaterThanOrEqual(statement.y + statement.height);
        }
        const text = page.areas.at(-1)!;
        for (const paragraph of text.paragraphs)
          expect(paragraph.y + paragraph.lines.length * text.lineHeight).toBeLessThanOrEqual(494.1);
        expect(page.visual?.error).toBeUndefined();
      }
    }
  });

  it("sets a short statement larger than the explanation below it", () => {
    const [page] = slidePresentation.layout({ ...callout, explanation: words(6) }, "deep-navy");
    const [, statement, explanation] = page!.areas;
    expect(statement!.pointSize).toBeGreaterThan(explanation!.pointSize);
    expect(explanation!.y).toBeGreaterThan(statement!.y + statement!.height);
  });
});

describe("visuals beside other layouts", () => {
  it("places a visual under two columns or on the next page", () => {
    const short = SlideSchema.parse({ ...twoColumn, visual: chart });
    const [page, ...rest] = slidePresentation.layout(short, "academic-clean");
    expect(rest).toEqual([]);
    for (const area of page!.areas.slice(1))
      expect(area.y + area.height).toBeLessThanOrEqual(page!.visual!.y);
    const long = SlideSchema.parse({
      ...twoColumn,
      leftColumn: { content: words(120) },
      visual: chart,
    });
    const pages = slidePresentation.layout(long, "academic-clean");
    expect(pages.at(-1)!.visual).toBeDefined();
    expect(pages[0]!.visual).toBeUndefined();
    expect(slideVisual(long)).toEqual(chart);
    expect(slideVisual(SlideSchema.parse(twoColumn))).toBeUndefined();
  });

  it("allows a suggested visual on every layout that can hold one", () => {
    for (const [layout, allowed] of [
      ["titleAndContent", true],
      ["twoColumn", true],
      ["callout", true],
      ["title", false],
      ["sectionDivider", false],
    ] as const)
      expect(
        SlideOutlineSlideSchema.safeParse({
          id: callout.id,
          title: "Planned",
          layout,
          sourceReferences: [citation],
          visualSuggestion: { kind: "chart", description: "Degree of each vertex" },
        }).success,
      ).toBe(allowed);
  });
});
