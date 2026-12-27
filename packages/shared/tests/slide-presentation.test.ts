import { describe, expect, it, vi } from "vitest";

import {
  SlideDeckSchema,
  slidePresentation,
  SlideThemeIdSchema,
  type Slide,
  type SlidePage,
  type SlideTextArea,
} from "../src/index.js";
import * as slideText from "../src/slide-text.js";
import { scenarioFAllLayoutsDeckFixture } from "./fixtures/slides/index.js";

type Content = Extract<Slide, { layout: "titleAndContent" }>["body"];
const base = { id: "slide", title: "Memory", sourceReferences: [] };
const list = (texts: string[], type: "unorderedList" | "orderedList" = "unorderedList") => ({
  type,
  items: texts.map((text) => ({ inlines: [{ type: "text" as const, text }] })),
});
const paragraph = (text: string) => ({
  type: "paragraph" as const,
  inlines: [{ type: "text" as const, text }],
});
const content = (body: Content, title = base.title): Slide => ({
  ...base,
  title,
  layout: "titleAndContent",
  body,
});
const area = (page: SlidePage | undefined, role: SlideTextArea["role"]) =>
  page!.areas.find((box) => box.role === role)!;
const wrapped = ({ paragraphs }: SlideTextArea) =>
  paragraphs.map(({ lines }) => lines.map((line) => line.map(({ text }) => text).join("")));
const bottom = ({ paragraphs, lineHeight }: SlideTextArea) =>
  Math.max(...paragraphs.map(({ y, lines }) => y + lines.length * lineHeight));

describe("slide text wrapping", () => {
  it("maps wrapped lines back to the field across typed breaks, list items and pages", () => {
    const first = "Maple 🍁\n" + "winged seed ".repeat(235);
    const source = first + "\nFinal seed";
    const pages = slidePresentation.layout(
      content({ blocks: [list([first, "Final seed"])] }),
      "academic-clean",
    );
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      for (const paragraph of area(page, "body").paragraphs) {
        paragraph.lines.forEach((runs, i) => {
          const line = runs.map((run) => run.text).join("");
          const start = paragraph.lineStarts[i]!;
          expect(source.slice(start, start + line.length)).toBe(line);
        });
      }
    }
    expect(area(pages.at(-1), "body").paragraphs.at(-1)?.lineStarts).toEqual([first.length + 1]);
  });

  // Line breaks PowerPoint 16 chose for this paragraph in the exported file.
  const passage =
    "A translation look-aside buffer keeps recent page-table entries, so most lookups avoid a second trip to main memory. State-of-the-art designs reach 99.5% hit rates — see https://example.org/tlb/notes for O(log n) variants, losses of -500 cycles, and 10–20 ns reads.";
  it.each([
    [
      "academic-clean",
      30,
      [
        "A translation look-aside buffer keeps recent page-table entries, ",
        "so most lookups avoid a second trip to main memory. State-of-",
        "the-art designs reach 99.5% hit rates — see ",
        "https://example.org/tlb/notes for O(log n) variants, losses of -",
        "500 cycles, and 10–20 ns reads.",
      ],
    ],
    [
      "warm-editorial",
      30,
      [
        "A translation look-aside buffer keeps recent page-table ",
        "entries, so most lookups avoid a second trip to main memory. ",
        "State-of-the-art designs reach 99.5% hit rates — see ",
        "https://example.org/tlb/notes for O(log n) variants, losses of ",
        "-500 cycles, and 10–20 ns reads.",
      ],
    ],
    [
      "deep-navy",
      32,
      [
        "A translation look-aside buffer keeps recent page-table ",
        "entries, so most lookups avoid a second trip to main ",
        "memory. State-of-the-art designs reach 99.5% hit rates — ",
        "see https://example.org/tlb/notes for O(log n) variants, ",
        "losses of -500 cycles, and 10–20 ns reads.",
      ],
    ],
  ] as const)("breaks lines where PowerPoint does in %s", (theme, pointSize, lines) => {
    // Keep the body at the size used for the PowerPoint reference paragraph.
    const title = passage.slice(0, theme === "deep-navy" ? 90 : 120);
    const slide = content({ blocks: [paragraph(passage)] }, title);
    const body = area(slidePresentation.layout(slide, theme)[0], "body");
    expect(body.pointSize).toBe(pointSize);
    expect(wrapped(body)).toEqual([lines]);
  });

  it.each(["academic-clean", "warm-editorial"] as const)(
    "wraps a course title like the rendered presentation in %s",
    (theme) => {
      const slide: Slide = {
        ...base,
        layout: "title",
        title: "First Half CPC353: Finding a path between two vertices in a weighted graph",
      };
      const pages = slidePresentation.layout(slide, theme);
      expect(pages).toHaveLength(1);
      expect(wrapped(area(pages[0], "title"))).toEqual([
        ["First Half CPC353: Finding a ", "path between two vertices in a ", "weighted graph"],
      ]);
    },
  );

  it("keeps the unwrapped text, with only the breaks the author typed", () => {
    const text = "First typed line that is long enough to wrap at this width ".repeat(3);
    const body = area(
      slidePresentation.layout(
        content({ blocks: [paragraph(`${text}\nSecond\n\nLast`)] }),
        "academic-clean",
      )[0],
      "body",
    );
    expect(body.paragraphs[0]!.lines.length).toBeGreaterThan(5);
    expect(body.paragraphs[0]!.inlines).toEqual([
      { type: "text", text: `${text}\nSecond\n\nLast` },
    ]);
  });

  it.each(["1\uFE0F\u20E3", "\u00A9\uFE0F", "👩‍🔬", "🇲🇾", "👍🏽"])(
    "wraps %s as one wide glyph without splitting the sequence",
    (emoji) => {
      const glyphs = slideText.measureText([{ type: "text", text: emoji.repeat(2) }], "Arial");
      const lines = slideText.wrapText(glyphs, 24, 60);
      expect(lines.map(({ inlines }) => inlines.map(({ text }) => text).join(""))).toEqual([
        emoji,
        emoji,
      ]);
    },
  );

  it("breaks full-width text and words wider than the line", () => {
    const slide = content({
      blocks: [paragraph("内存管理".repeat(40)), paragraph("W".repeat(90))],
    });
    for (const { paragraphs, pointSize } of slidePresentation.layout(slide, "deep-navy")[0]!
      .areas) {
      for (const line of paragraphs.flatMap(({ lines }) => lines)) {
        const text = line.map((node) => node.text).join("");
        expect(text.length * (text.startsWith("内") ? 1 : 0.8) * pointSize).toBeLessThanOrEqual(
          840,
        );
      }
    }
  });
});

describe("slide layout", () => {
  it("enlarges sparse text and shrinks dense text, within limits", () => {
    const at = (count: number) =>
      area(
        slidePresentation.layout(
          content({ blocks: [list(Array.from({ length: count }, () => "One short point."))] }),
          "academic-clean",
        )[0],
        "body",
      );
    const short = at(3);
    const medium = at(8);
    const dense = at(40);
    expect(short.pointSize).toBeGreaterThan(medium.pointSize);
    expect(medium.pointSize).toBeGreaterThan(dense.pointSize);
    expect(dense.pointSize).toBeGreaterThanOrEqual(16);
    expect(short.pointSize).toBeLessThanOrEqual(32);
    expect(bottom(short) - short.y).toBeGreaterThan(180);
    expect(short.paragraphs[0]!.gapAfter).toBeGreaterThan(medium.paragraphs[0]!.gapAfter);
  });

  it("keeps every line above the footer and continues long content on titled pages", () => {
    const items = Array.from(
      { length: 60 },
      (_, i) => `Entry ${i + 1}: ${"record one piece of evidence. ".repeat(1 + (i % 4))}`,
    );
    const slide: Slide = {
      ...base,
      layout: "twoColumn",
      subtitle: "Two lists",
      leftColumn: { heading: "Tasks", content: { blocks: [list(items, "orderedList")] } },
      rightColumn: { heading: "Notes", content: { blocks: [paragraph("Short.")] } },
    };
    for (const theme of SlideThemeIdSchema.options) {
      const pages = slidePresentation.layout(slide, theme);
      expect(pages.length).toBeGreaterThan(1);
      const footer = slidePresentation.footer(theme).text.y;
      for (const box of pages.flatMap(({ areas }) => areas)) {
        expect(bottom(box)).toBeLessThanOrEqual(box.y + box.height + 0.1);
        expect(box.y + box.height).toBeLessThan(footer);
      }
      expect(pages.map(({ areas }) => areas[0]!.role)).toEqual([
        "title",
        ...pages.slice(1).map(() => "continuation"),
      ]);
      expect(wrapped(area(pages[1], "continuation"))).toEqual([["Memory (continued)"]]);
      const numbers = pages.flatMap((page) =>
        area(page, "leftColumn").paragraphs.flatMap(({ list }) => (list ? [list.number] : [])),
      );
      expect(numbers).toEqual(items.map((_, i) => i + 1));
      const second = area(pages[1], "leftColumn").paragraphs.flatMap(({ list }) => list ?? []);
      expect(second.every(({ start }) => start === second[0]!.number)).toBe(true);
    }
  });

  it("measures text in proportion to its length across continuation pages", () => {
    const measure = vi.spyOn(slideText, "measureText");
    const count = (length: number) => {
      const text = "a\n".repeat(length).trimEnd();
      const long = { blocks: [paragraph(text)] };
      const slides: Slide[] = [
        content({ blocks: [paragraph("Short.")] }, text),
        content(long),
        {
          ...base,
          layout: "twoColumn",
          leftColumn: { heading: "Tasks", content: long },
          rightColumn: { heading: "Notes", content: long },
        },
      ];
      return slides.map((slide) => {
        measure.mockClear();
        const pages = slidePresentation.layout(slide, "academic-clean");
        expect(pages.length).toBeGreaterThan(10);
        return measure.mock.calls
          .flatMap(([inlines]) => inlines)
          .reduce((sum, { text }) => sum + text.length, 0);
      });
    };
    try {
      const small = count(400);
      const large = count(800);
      large.forEach((work, index) => {
        expect(work).toBeGreaterThan(small[index]!);
        expect(work).toBeLessThan(small[index]! * 2.1);
      });
    } finally {
      measure.mockRestore();
    }
  });

  it("gives both columns one type size and puts each heading first in its own column", () => {
    const slide: Slide = {
      ...base,
      layout: "twoColumn",
      leftColumn: { heading: "Paging", content: { blocks: [list(["Fixed size."])] } },
      rightColumn: {
        heading: "Segmentation",
        content: {
          blocks: [list(Array.from({ length: 6 }, () => "Split by meaning and by use."))],
        },
      },
    };
    const page = slidePresentation.layout(slide, "slate-minimal")[0]!;
    const [left, right] = [area(page, "leftColumn"), area(page, "rightColumn")];
    expect(left.pointSize).toBe(right.pointSize);
    expect(left.y).toBe(right.y);
    expect(left.x + left.width).toBeLessThan(right.x);
    expect([left, right].map(({ paragraphs }) => paragraphs.map((p) => !!p.heading))).toEqual([
      [true, false],
      [true, ...Array.from({ length: 6 }, () => false)],
    ]);
    expect(page.rules).toHaveLength(2);
  });

  it("numbers slides by the PowerPoint pages before them", () => {
    const long = content({
      blocks: [list(Array.from({ length: 60 }, () => "A point that repeats."))],
    });
    const deck = slidePresentation.layoutDeck({
      theme: "academic-clean",
      sections: [{ slides: [{ ...base, layout: "title" }, long] }, { slides: [long] }],
    });
    const pages = deck[1]!.pages.length;
    expect(pages).toBeGreaterThan(1);
    expect(deck.map(({ number }) => number)).toEqual([1, 2, 2 + pages]);
  });

  it("shrinks a wide footer to one line", () => {
    const { footer } = slidePresentation;
    expect(footer("deep-navy", "CST231").pointSize).toBe(11);
    expect(footer("deep-navy", "W".repeat(80)).pointSize).toBeLessThan(11);
  });
});

describe("slide deck footer", () => {
  const deck = scenarioFAllLayoutsDeckFixture;
  it("is optional, so decks saved before it still open unchanged", () => {
    expect(SlideDeckSchema.parse(deck)).toEqual(deck);
    expect(SlideDeckSchema.parse({ ...deck, footer: "CST231" }).footer).toBe("CST231");
  });
  it.each(["  ", "Two\nlines", "x".repeat(81)])("rejects %j", (footer) => {
    expect(SlideDeckSchema.safeParse({ ...deck, footer }).success).toBe(false);
  });
});

describe("user-positioned boxes", () => {
  const rect = { x: 100, y: 110, width: 210, height: 60 };
  it("accepts only existing roles and finite usable rectangles above the footer", () => {
    const deck = structuredClone(scenarioFAllLayoutsDeckFixture);
    const slide = deck.sections
      .flatMap((s) => s.slides)
      .find((s) => s.layout === "titleAndContent")!;
    slide.boxes = { body: rect };
    expect(SlideDeckSchema.parse(deck)).toEqual(deck);
    for (const boxes of [
      {},
      { leftColumn: rect },
      { visual: rect },
      { unknown: rect },
      ...[
        { x: -1 },
        { y: -1 },
        { width: 143 },
        { height: 39 },
        { width: 861 },
        { height: 385 },
        { x: Infinity },
        { y: NaN },
        { rotate: 0 },
      ].map((change) => ({ body: { ...rect, ...change } })),
    ]) {
      Object.assign(slide, { boxes });
      expect(SlideDeckSchema.safeParse(deck).success).toBe(false);
    }
    Object.assign(slide, {
      visual: { kind: "table", header: ["A", "B", "C"], rows: [["1", "2", "3"]] },
      boxes: { visual: { ...rect, width: 120 } },
    });
    expect(SlideDeckSchema.safeParse(deck).success).toBe(false);
  });
  it.each(SlideThemeIdSchema.options.filter((theme) => theme !== "slate-minimal"))(
    "flows every character through the same box at the automatic type size in %s",
    (theme) => {
      const text = "Moist soil supports growth. ".repeat(12) + "Last word";
      const slide = content({ blocks: [paragraph(text)] });
      const [before] = slidePresentation.layout(slide, theme);
      const pages = slidePresentation.layout({ ...slide, boxes: { body: rect } }, theme);
      expect(pages.length).toBeGreaterThan(1);
      expect(area(pages[0], "title")).toEqual(area(before, "title"));
      for (const page of pages) {
        const body = area(page, "body");
        expect(body).toMatchObject({ ...rect, pointSize: area(before, "body").pointSize });
        expect(bottom(body)).toBeLessThanOrEqual(rect.y + rect.height + 0.01);
      }
      expect(pages.flatMap((page) => wrapped(area(page, "body")).flat()).join("")).toBe(text);
    },
  );
  it("moves a column with its heading and rule without pushing its neighbour", () => {
    const column = { heading: "Water", content: { blocks: [paragraph("Daily mist")] } };
    const slide: Slide = { ...base, layout: "twoColumn", leftColumn: column, rightColumn: column };
    const right = area(slidePresentation.layout(slide, "deep-navy")[0], "rightColumn");
    const moved = { ...rect, x: 530, y: 170, height: 205 };
    const [page] = slidePresentation.layout(
      { ...slide, boxes: { leftColumn: moved } },
      "deep-navy",
    );
    expect(area(page, "leftColumn")).toMatchObject(moved);
    expect(area(page, "leftColumn").paragraphs[0]).toMatchObject({ heading: true, y: moved.y });
    expect(page!.rules).toContainEqual({ x: 520, y: 158, width: 230, height: 2 });
    expect(area(page, "rightColumn")).toEqual(right);
  });
  it("keeps bottom-anchored titles and subtitles inside their boxes even when they continue", () => {
    const title = "A very wide heading on a narrow slide";
    const boxes = { title: { ...rect, y: 20 }, subtitle: { ...rect, y: 200 } };
    const pages = slidePresentation.layout(
      { ...base, title, layout: "title", subtitle: "What we learned about the water trial", boxes },
      "academic-clean",
    );
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      for (const item of page.areas) {
        if (item.role !== "title" && item.role !== "subtitle") continue;
        expect(item).toMatchObject(boxes[item.role]);
        expect(bottom(item)).toBeLessThanOrEqual(item.y + item.height + 0.01);
      }
    }
    expect(
      pages
        .flatMap((page) =>
          page.areas.filter((a) => a.role === "title").flatMap((a) => wrapped(a).flat()),
        )
        .join(""),
    ).toBe(title);
  });
});
