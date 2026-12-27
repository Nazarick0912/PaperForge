import { randomUUID } from "node:crypto";
import {
  SlideDeckSchema,
  SlideThemeIdSchema,
  slidePresentation,
  type SlideVisual,
  type SourceDocument,
} from "@paperforge/shared";
import JSZip from "jszip";
import { expect, it, vi } from "vitest";
import {
  createCompatibleSlideGeneration,
  createGeminiSlideGeneration,
} from "../src/modules/slides/compatible-generation.js";
import { exportSlideDeck } from "../src/modules/slides/pptx-export.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";
import { savedDeck } from "./helpers/saved-slide-deck.js";
import {
  benchmarkSources,
  groundedIn,
  runBenchmark,
  visualOf,
} from "./helpers/slide-visual-benchmark.js";

it("covers all source topics with a variety of grounded teaching visuals", async () => {
  const kinds = new Set<string>();
  const textOnly = new Set(["Why the trial used controls", "What a register is for"]);
  const foundTextOnly = new Set<string>();
  for (const source of benchmarkSources) {
    const { deck } = await runBenchmark(source, { export: false });
    expect(SlideDeckSchema.safeParse(deck).success).toBe(true);

    const slides = deck.sections.flatMap((section) => section.slides);
    expect(slides.map(({ title }) => title)).toEqual(
      expect.arrayContaining(source.topics.map(({ title }) => title)),
    );
    for (const slide of slides) {
      const visual = visualOf(slide);
      if (textOnly.has(slide.title)) {
        expect(visual).toBeUndefined();
        foundTextOnly.add(slide.title);
      }
      if (!visual) continue;
      kinds.add(visual.kind);
      if (visual.kind !== "chart" && visual.kind !== "diagram") continue;
      const topic = source.topics.find(({ title }) => title === slide.title);
      if (!topic) throw new Error(`Unexpected visual on "${slide.title}"`);
      expect(groundedIn(visual, topic)).not.toContain(false);
    }
  }
  expect(foundTextOnly).toEqual(textOnly);
  expect([...kinds]).toEqual(
    expect.arrayContaining(["chart", "diagram", "table", "maths", "code"]),
  );
});

it("exports the generated decks with native charts, connectors and link labels", async () => {
  const [measurements, network] = await Promise.all([
    runBenchmark(benchmarkSources[0]!),
    runBenchmark(benchmarkSources[1]!),
  ]);
  const { zip, chartParts } = measurements.pptx!;
  expect(chartParts).toBe(2);
  const types = await zip.file("[Content_Types].xml")!.async("string");
  const parts = Object.keys(zip.files).filter((f) => /^ppt\/charts\/chart\d+\.xml$/u.test(f));
  for (const part of parts) {
    const xml = await zip.file(part)!.async("string");
    expect(xml).toMatch(/<c:(?:bar|line)Chart>/u);
    expect(types).toContain("/" + part);
    const rels = await zip
      .file(part.replace("charts/", "charts/_rels/") + ".rels")!
      .async("string");
    const workbook = /embeddings\/([^"]+\.xlsx)/u.exec(rels)![1]!;
    const book = await JSZip.loadAsync(
      await zip.file("ppt/embeddings/" + workbook)!.async("uint8array"),
    );
    const sheet = await book.file("xl/worksheets/sheet1.xml")!.async("string");
    // The workbook holds the plotted numbers, so the chart stays editable.
    const plotted = xml.match(/<c:val>.*?<\/c:val>/gsu)!.join("");
    const values = [...plotted.matchAll(/<c:v>([^<]+)<\/c:v>/gu)].map(([, value]) => value);
    expect(values.length).toBeGreaterThan(2);
    for (const value of values) expect(sheet).toContain(`<v>${value}</v>`);
  }
  expect(network.pptx?.connectors).toBe(8);
  expect(network.pptx?.linkLabels).toBe(5);
});

function lesson(text: string) {
  const document = {
    id: randomUUID(),
    format: "pdf",
    fileName: "invented.pdf",
    status: "ready",
    warnings: [],
    segments: [{ id: randomUUID(), text }],
  } as unknown as SourceDocument;
  const references = [{ documentId: document.id, segmentId: document.segments[0]!.id }];
  const sources = { get: () => ({ document, originalFileKey: null }) };
  /** A deck of one slide whose plan asks for a visual of this kind. */
  const request = (kind: "chart" | "diagram") => {
    const plan = {
      id: randomUUID(),
      title: "Results",
      layout: "titleAndContent" as const,
      sourceReferences: references,
      visualSuggestion: { kind, description: "Results" },
    };
    const section = {
      id: randomUUID(),
      title: "Results",
      sourceReferences: references,
      slides: [plan],
    };
    return {
      outline: {
        id: randomUUID(),
        title: "Results",
        sourceReferences: references,
        sections: [section],
      },
      theme: "academic-clean" as const,
      instructionalSources: resolveInstructionalContext(references, sources),
    };
  };
  return { request, sources };
}
/** Writes one slide on the metered path, where every extra request costs money. */
async function writeFunded(kind: "chart" | "diagram", text: string, visual: object) {
  const { request, sources } = lesson(text);
  const transport = vi.fn(async () =>
    JSON.stringify({
      slides: [{ id: 1, points: ["Compare the results"], notes: "Explain.", refs: [1], visual }],
    }),
  );
  const deck = await createSlideGeneration(
    createGeminiSlideGeneration(transport, sources),
  ).generateSlideDeck(request(kind));
  expect(transport).toHaveBeenCalledOnce();
  expect(SlideDeckSchema.safeParse(deck).success).toBe(true);
  const slide = deck.sections[0]!.slides[0]!;
  expect(slide).toHaveProperty("body");
  return visualOf(slide) as SlideVisual | undefined;
}

it("falls back to a plainer visual on the metered path without a second request", async () => {
  const method = "Hand sorting with a second reader plus a written log";
  const costs = `Time in minutes. ${method}: 42 minutes. Machine sorting: 18 minutes.`;
  const series = (values: number[]) => [{ name: "Time", values }];
  // A chart has no room for this category name, but a table does.
  const chart = {
    chartType: "bar",
    yLabel: "Time (minutes)",
    categories: [method, "Machine sorting"],
  };
  expect(await writeFunded("chart", costs, { ...chart, series: series([42, 18]) })).toEqual({
    kind: "table",
    header: ["", "Time (minutes)"],
    rows: [
      [method, "42"],
      ["Machine sorting", "18"],
    ],
  });
  // The same draft with a wrong number is not rescued in any form.
  expect(await writeFunded("chart", costs, { ...chart, series: series([42, 81]) })).toBeUndefined();

  const parts = "A plant consists of a root and a shoot.";
  const branches = {
    labels: ["plant", "root", "shoot"],
    links: [
      { from: 0, to: 1 },
      { from: 0, to: 2 },
    ],
  };
  // Two branches cannot be one chain. The same links do make a hierarchy.
  expect(await writeFunded("diagram", parts, { ...branches, structure: "process" })).toMatchObject({
    structure: "hierarchy",
    ...branches,
  });
  expect(
    await writeFunded("diagram", parts, {
      ...branches,
      structure: "process",
      labels: ["root", "plant", "shoot"],
    }),
  ).toBeUndefined();
});

it("keeps the deck and drops a chart drafted without any values", async () => {
  const sales = "Region | Sales\nEast | 10\nWest | 20";
  const empty = { chartType: "bar", categories: [], series: [{ name: "Sales", values: [] }] };
  for (const draft of [empty, { ...empty, series: [] }, { ...empty, categories: ["East", "West"] }])
    expect(await writeFunded("chart", sales, draft)).toBeUndefined();
});

it("asks for alternatives once and keeps the slide's text when none is supported", async () => {
  const { request, sources } = lesson("Soil | Dry mass (g)\nSand | 1.6\nLoam | 2.4");
  const drafts = (values: number[]) => ({
    chartType: "bar",
    yLabel: "Dry mass (g)",
    categories: ["Sand", "Loam"],
    series: [{ name: "Dry mass", values }],
  });
  const generate = vi.fn(async ({ schemaName, userText }: Record<string, unknown>) => {
    if (schemaName === "slide_visuals") {
      const [slide] = JSON.parse(String(userText)).slides;
      expect(slide.alternatives).toEqual(["table"]);
      const fallback = { header: ["Soil", "Dry mass (g)"], rows: [["Sand", "9.9"]] };
      return {
        text: JSON.stringify({ slides: [{ id: 1, visual: drafts([1.6, 4.2]), fallback }] }),
      };
    }
    const row = { id: 1, points: ["Loam is heavier"], notes: "Compare.", refs: [1] };
    return { text: JSON.stringify({ slides: [{ ...row, visual: drafts([1.6, 2.9]) }] }) };
  });
  const deck = await createSlideGeneration(
    createCompatibleSlideGeneration(
      { provider: "openai-compatible", modelId: "scripted", generate: generate as never },
      sources,
    ),
  ).generateSlideDeck(request("chart"));
  expect(generate).toHaveBeenCalledTimes(2);
  const slide = deck.sections[0]!.slides[0]!;
  expect(visualOf(slide)).toBeUndefined();
  expect(JSON.stringify(slide)).toContain("Loam is heavier");
});

it.each(SlideThemeIdSchema.options)(
  "opens and exports a saved %s deck exactly as before",
  async (theme) => {
    const deck = savedDeck(theme);
    expect(SlideDeckSchema.parse(deck)).toEqual(deck);

    const zip = await JSZip.loadAsync(await exportSlideDeck(deck));
    expect(zip.file("ppt/presentation.xml")).not.toBeNull();
    expect(zip.file(/^ppt\/slideLayouts\/slideLayout\d+\.xml$/u).length).toBeGreaterThan(0);
    const firstNotes = await zip.file("ppt/notesSlides/notesSlide1.xml")!.async("string");
    expect(firstNotes).toContain("<a:t>Note</a:t>");

    const parts = await Promise.all(
      zip.file(/^ppt\/slides\/slide\d+\.xml$/u).map((part) => part.async("string")),
    );
    const textOf = (xml: string) =>
      [...xml.matchAll(/<a:t>([^<]+)<\/a:t>/gu)]
        .map(([, text]) => text)
        .join(" ")
        .replace(/\s+/gu, " ");
    const partFor = (title: string) =>
      parts.find((xml) => xml.includes(`<a:t>${title}</a:t>`)) ?? "";

    expect(textOf(partFor("Text"))).toContain("First point");
    const longText = parts.filter((part) => textOf(part).includes("Long text")).map(textOf);
    expect(longText.join(" ")).toContain("Teaching point 23 that wraps over more than one line");
    const table = partFor("Table");
    expect(table).toContain("<a:tbl>");
    expect(textOf(table)).toMatch(/Name Value A 1/u);
    for (const title of ["Process", "Cycle", "Hierarchy", "Moved"]) {
      expect(partFor(title)).toContain("<p:cxnSp>");
    }
    expect(partFor("Formula")).toMatch(/<m:oMath[ >]/u);
    expect(textOf(partFor("Code"))).toContain("loop { a() }");

    const colors = slidePresentation.themes[theme];
    const themeXml = await zip.file("ppt/theme/theme1.xml")!.async("string");
    for (const [slot, color] of [
      ["dk1", colors.foreground],
      ["lt1", colors.background],
      ["accent1", colors.accent],
    ] as const) {
      expect(themeXml).toContain(
        `<a:${slot}><a:srgbClr val="${color.slice(1).toUpperCase()}"/></a:${slot}>`,
      );
    }
  },
);
