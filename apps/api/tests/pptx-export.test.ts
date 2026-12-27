import { SlideDeckSchema, SlideThemeIdSchema, slidePresentation } from "@paperforge/shared";
import JSZip from "jszip";
import { expect, it } from "vitest";

import { exportSlideDeck } from "../src/modules/slides/pptx-export.js";

const text = (value: string, marks?: ("bold" | "italic")[]) => ({
  type: "text" as const,
  text: value,
  marks,
});
const list = (type: "orderedList" | "unorderedList", ...items: string[]) => ({
  type,
  items: items.map((item) => ({ inlines: [text(item)] })),
});
const wrapping = "Every process sees one continuous address space, although its pages are spread ";
const deck = SlideDeckSchema.parse({
  id: crypto.randomUUID(),
  title: "Memory",
  aspectRatio: "16:9",
  theme: "warm-editorial",
  footer: "CST231 & lab",
  sourceReferences: [],
  sections: [
    {
      id: crypto.randomUUID(),
      title: "Paging",
      sourceReferences: [],
      slides: [
        { layout: "title", title: "Memory", subtitle: "Week 4" },
        {
          layout: "titleAndContent",
          title: "Address spaces",
          subtitle: "An overview",
          body: {
            blocks: [
              {
                type: "paragraph",
                inlines: [
                  text(wrapping.repeat(3) + "\n"),
                  text("Typed line", ["bold"]),
                  text(" with italics", ["italic"]),
                ],
              },
              list("unorderedList", wrapping.repeat(2).trim(), "Short point"),
              list("orderedList", "First step", "Second step"),
              list("orderedList", "Another first step"),
            ],
          },
        },
        {
          layout: "twoColumn",
          title: "Paging and segmentation",
          leftColumn: {
            heading: "Paging",
            content: { blocks: [list("unorderedList", "Fixed size")] },
          },
          rightColumn: {
            heading: "Segmentation",
            content: { blocks: [list("unorderedList", "Split by meaning")] },
          },
        },
        { layout: "sectionDivider", title: "Next" },
        {
          layout: "titleAndContent",
          title: "Checklist",
          body: {
            blocks: [list("orderedList", ...Array.from({ length: 45 }, (_, i) => `Check ${i}`))],
          },
        },
      ].map((slide) => ({ id: crypto.randomUUID(), sourceReferences: [], ...slide })),
    },
  ],
});

async function open(data = deck) {
  const archive = await JSZip.loadAsync(await exportSlideDeck(data));
  const read = (path: string) => archive.file(path)!.async("string");
  const count = archive.file(/^ppt\/slides\/slide\d+\.xml$/).length;
  const slides = await Promise.all(
    Array.from({ length: count }, (_, i) => read(`ppt/slides/slide${i + 1}.xml`)),
  );
  return { archive, read, slides };
}
const shapes = (xml: string) => xml.match(/<p:sp>.*?<\/p:sp>/gs) ?? [];
const paragraphs = (xml: string) => xml.match(/<a:p>.*?<\/a:p>/gs) ?? [];
const words = (xml: string) =>
  [...xml.matchAll(/<a:t>([^<]*)<\/a:t>|<a:br>/g)].map(([, run]) => run ?? "\n").join("");
const placeholder = (xml: string) => /<p:ph\b[^>]*? type="(\w+)"/.exec(xml)?.[1];
const box = (xml: string, name: string) =>
  shapes(xml).filter((shape) => new RegExp(`name="${name}`).test(shape));

it("puts each area in one text box whose paragraphs wrap by themselves", async () => {
  const { slides } = await open();
  const [body, ...others] = box(slides[1]!, "Content");
  expect(others).toEqual([]);
  expect(paragraphs(body!).map(words)).toEqual([
    `${wrapping.repeat(3)}\nTyped line with italics`,
    wrapping.repeat(2).trim(),
    "Short point",
    "First step",
    "Second step",
    // Keeps PowerPoint from joining the two numbered lists.
    " ",
    "Another first step",
  ]);
  // The only line break is the one the author typed.
  expect(slides.join("").match(/<a:br\b/g)).toHaveLength(1);
  expect(body).toContain('wrap="square"');
  expect(body!.match(/<a:buChar\b/g)).toHaveLength(2);
  expect(
    [...body!.matchAll(/<a:buAutoNum type="arabicPeriod" startAt="(\d+)"/g)].map(([, n]) => n),
  ).toEqual(["1", "1", "1"]);
  for (const paragraph of slides.flatMap(paragraphs)) {
    expect((paragraph.match(/<a:pPr\b/g) ?? []).length).toBeLessThanOrEqual(1);
  }
  const [left, right] = ["Left column", "Right column"].map((name) => box(slides[2]!, name)[0]!);
  expect(paragraphs(left!).map(words)).toEqual(["Paging", "Fixed size"]);
  expect(paragraphs(right!).map(words)).toEqual(["Segmentation", "Split by meaning"]);
  expect(paragraphs(left!)[0]).toMatch(/ b="1"/);
  expect(body).toMatch(/<a:rPr[^>]* i="1"(?:(?!<a:t>).)*<a:t> with italics</s);
});

it("links titles and body text to placeholders on named layouts", async () => {
  const { archive, read, slides } = await open();
  for (const xml of slides) {
    expect(shapes(xml).filter((shape) => placeholder(shape) === "title")).toHaveLength(1);
    // An empty placeholder would show a prompt while editing.
    expect(shapes(xml).filter((s) => s.includes("<p:ph") && !s.includes("<a:t>"))).toEqual([]);
  }
  expect(placeholder(box(slides[0]!, "Subtitle")[0]!)).toBe("body");
  expect(placeholder(box(slides[1]!, "Content")[0]!)).toBe("body");
  expect(placeholder(box(slides[2]!, "Right column")[0]!)).toBe("body");
  const layouts = await Promise.all(
    archive.file(/^ppt\/slideLayouts\/slideLayout\d+\.xml$/).map((file) => file.async("string")),
  );
  const named = new Map(layouts.map((xml) => [/<p:cSld name="([^"]*)"/.exec(xml)?.[1], xml]));
  for (const name of ["Title", "Section", "Content", "Two columns"]) {
    const layout = named.get(name)!;
    for (const shape of shapes(layout).filter((xml) => xml.includes("<p:ph"))) {
      expect(shape).toMatch(/<a:ext cx="[1-9]\d*" cy="[1-9]\d*"\/>/);
    }
  }
  // A placeholder keeps its layout link only when both sides use the same index.
  const index = (shape: string) => /<p:ph\b[^>]*? idx="(\d+)"/.exec(shape)?.[1];
  const layoutPath = /slideLayouts\/(slideLayout\d+\.xml)/.exec(
    await read("ppt/slides/_rels/slide3.xml.rels"),
  )![1]!;
  const twoColumns = await read(`ppt/slideLayouts/${layoutPath}`);
  for (const name of ["Left column", "Right column", "Footer"]) {
    expect(index(box(slides[2]!, name)[0]!)).toBe(index(box(twoColumns, name)[0]!));
  }

  // Shape and opacity of everything drawn in the accent colour.
  const drawn = (xml: string) =>
    shapes(xml)
      .filter((shape) => !shape.includes("<p:ph") && shape.includes('val="accent1"'))
      .map((shape) => [/prst="(\w+)"/, /alpha val="(\d+)"/].map((part) => part.exec(shape)?.[1]));
  const bar = ["rect", undefined];
  const ring = ["ellipse", "55000"];
  for (const [name, background, color, artwork] of [
    ["Title", "bg1", "tx1", [bar, ["rect", "15000"], ring, ring]],
    ["Section", "tx2", "bg2", [bar, ["rect", "15000"], ring, ring]],
    ["Content", "bg1", "tx1", [bar]],
  ] as const) {
    const layout = named.get(name)!;
    expect(layout).toContain(`<p:bgPr><a:solidFill><a:schemeClr val="${background}"/>`);
    expect(box(layout, "Title")[0]).toContain(`<a:schemeClr val="${color}"/>`);
    expect(drawn(layout)).toEqual(artwork);
  }
  // Each column has a rule above it.
  expect(drawn(slides[2]!)).toEqual([bar, bar]);
  expect(box(named.get("Content")!, "Content")[0]).toContain('marL="381000" indent="-381000"');
  // Notes print black on white whatever the deck theme is.
  const notes = await read("ppt/notesMasters/notesMaster1.xml");
  for (const color of ["FFFFFF", "000000"]) expect(notes).toContain(`<a:srgbClr val="${color}"/>`);
  expect(notes).not.toContain("<a:schemeClr");
});

it("keeps content subtitles in editable boxes that shrink on overflow", async () => {
  const { slides } = await open();
  const [subtitle] = box(slides[1]!, "Subtitle");
  expect(words(subtitle!)).toBe("An overview");
  expect(subtitle).toMatch(/<a:bodyPr[^>]*wrap="square"[^>]*><a:normAutofit\/>/);
});

it("numbers every slide and repeats the footer, which is optional", async () => {
  const { slides } = await open();
  const pages = slidePresentation.layoutDeck(deck).flatMap((slide) => slide.pages);
  expect(slides).toHaveLength(pages.length);
  expect(slides.length).toBeGreaterThan(5);
  for (const xml of slides) {
    const footer = shapes(xml).filter((shape) => placeholder(shape) === "ftr");
    expect(footer.map(words)).toEqual(["CST231 &amp; lab"]);
    expect(shapes(xml).filter((shape) => placeholder(shape) === "sldNum")).toHaveLength(1);
    expect(xml).toMatch(/<a:fld [^>]*type="slidenum"/);
  }
  const plain = await open({ ...deck, footer: undefined });
  for (const xml of plain.slides) {
    expect(xml).not.toContain('type="ftr"');
    expect(xml).toContain('type="sldNum"');
  }
});

it.each(SlideThemeIdSchema.options)("uses theme fonts and colours in %s", async (theme) => {
  const { read, slides } = await open({ ...deck, theme });
  const { heading, body, ...colors } = slidePresentation.themes[theme];
  const themeXml = await read("ppt/theme/theme1.xml");
  if (theme === "academic-clean" || theme === "warm-editorial") {
    expect(themeXml).toContain('<a:majorFont><a:latin typeface="Times New Roman"');
  }
  for (const [slot, color] of [
    ["dk1", colors.foreground],
    ["lt1", colors.background],
    ["dk2", colors.divider],
    ["lt2", colors.dividerText],
    ["accent1", colors.accent],
  ]) {
    expect(themeXml).toContain(
      `<a:${slot}><a:srgbClr val="${color!.slice(1).toUpperCase()}"/></a:${slot}>`,
    );
  }
  expect(themeXml).toMatch(
    new RegExp(
      `<a:majorFont><a:latin typeface="${heading.label}".*<a:minorFont><a:latin typeface="${body.label}"`,
      "s",
    ),
  );
  for (const xml of slides) {
    expect(xml).not.toContain("<a:srgbClr");
    expect(xml).not.toMatch(/<a:latin typeface="(?!\+m[jn]-lt)/);
  }
});

it("exports moved placeholders and plain subtitles at their preview coordinates on every page", async () => {
  const sample = structuredClone(deck);
  const [intro, content, columns] = sample.sections[0]!.slides;
  intro!.boxes = {
    title: { x: 100, y: 40, width: 420, height: 190 },
    subtitle: { x: 160, y: 250, width: 265, height: 100 },
  };
  content!.boxes = {
    body: { x: 102, y: 185, width: 462, height: 142 },
    subtitle: { x: 56, y: 112, width: 310, height: 54 },
  };
  columns!.boxes = {
    leftColumn: { x: 50, y: 145, width: 350, height: 200 },
    rightColumn: { x: 480, y: 210, width: 414, height: 260 },
  };
  const { slides } = await open(sample);
  const names = {
    title: "Title",
    subtitle: "Subtitle",
    body: "Content",
    leftColumn: "Left column",
    rightColumn: "Right column",
    statement: "Statement",
    explanation: "Explanation",
  };
  const emu = (n: number) => Math.round(n * 12700);
  let checked = 0;
  for (const { slide, pages, number } of slidePresentation.layoutDeck(sample)) {
    for (const [index, page] of pages.entries())
      for (const area of page.areas) {
        if (area.role === "continuation" || !slide.boxes?.[area.role]) continue;
        const shape = box(slides[number + index - 1]!, names[area.role])[0]!;
        expect(shape).toContain(
          `<a:off x="${emu(area.x)}" y="${emu(area.y)}"/><a:ext cx="${emu(area.width)}" cy="${emu(area.height)}"/>`,
        );
        expect(placeholder(shape)).toBe(
          area.role === "title"
            ? "title"
            : area.role === "subtitle" && slide.layout === "titleAndContent"
              ? undefined
              : "body",
        );
        expect(shape).toContain(`sz="${area.pointSize * 100}"`);
        checked++;
      }
  }
  expect(checked).toBeGreaterThan(6);
});

it.each(["title", "sectionDivider"] as const)(
  "exports the top anchor when a moved %s falls back to a header",
  async (layout) => {
    const sample = structuredClone(deck);
    const slide = sample.sections[0]!.slides[0]!;
    Object.assign(slide, {
      layout,
      title: "A field experiment. ".repeat(23),
      boxes: { title: { x: 90, y: 80, width: 770, height: 365 } },
    });
    const area = slidePresentation.layout(slide, sample.theme)[0]!.areas[0]!;
    expect(area.anchor).toBe("top");
    const { slides } = await open(sample);
    expect(box(slides[0]!, "Title")[0]).toMatch(/<a:bodyPr[^>]*anchor="t"/);
  },
);
