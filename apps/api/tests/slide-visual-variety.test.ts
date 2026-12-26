import { randomUUID } from "node:crypto";
import { SlideDeckSchema, type SlideVisual, type SourceDocument } from "@paperforge/shared";
import JSZip from "jszip";
import { expect, it, vi } from "vitest";
import {
  createCompatibleSlideGeneration,
  createGeminiSlideGeneration,
} from "../src/modules/slides/compatible-generation.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";
import { exportDigest, savedDeck } from "./helpers/saved-slide-deck.js";
import { benchmarkSources, runBenchmark, visualOf } from "./helpers/slide-visual-benchmark.js";

/** The same sources and author on commit 908de9b, before ADR-0017. */
const before = {
  slides: 20,
  withVisual: 10,
  kinds: ["code", "cycle", "maths", "process", "table"],
};

async function runAll() {
  const runs = [];
  for (const source of benchmarkSources) runs.push(await runBenchmark(source));
  return runs;
}
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

it("draws more slides and more kinds than before, from stated facts only", async () => {
  const runs = await runAll();
  const kinds = new Set(runs.flatMap((r) => r.kinds));
  const after = {
    slides: sum(runs.map((r) => r.slides)),
    withVisual: sum(runs.map((r) => r.withVisual)),
    kinds: [...kinds].sort(),
    mistaken: sum(runs.map((r) => r.mistaken)),
    recovered: sum(runs.map((r) => r.recovered)),
    longestTextRun: Math.max(...runs.map((r) => r.longestTextRun)),
  };
  expect(after).toEqual({
    slides: before.slides,
    withVisual: 15,
    kinds: [
      "bar",
      "callout",
      "code",
      "comparison",
      "cycle",
      "line",
      "maths",
      "network",
      "process",
      "table",
      "timeline",
    ],
    mistaken: 4,
    recovered: 4,
    longestTextRun: 1,
  });
  expect(after.withVisual).toBeGreaterThan(before.withVisual);
  expect(kinds.size).toBeGreaterThan(before.kinds.length);

  // The author got some values and links wrong. None of those may reach a slide.
  const facts = runs.flatMap((r) => [...r.points, ...r.links]);
  expect(facts.length).toBeGreaterThan(30);
  expect(facts.every(Boolean)).toBe(true);
  // Slides that only explain something stay text.
  for (const { deck } of runs) {
    const slides = deck.sections.flatMap((s) => s.slides);
    for (const title of ["Why the trial used controls", "What a register is for"])
      for (const slide of slides.filter((s) => s.title === title))
        expect(visualOf(slide)).toBeUndefined();
    expect(SlideDeckSchema.safeParse(deck).success).toBe(true);
  }
});

it("exports the generated decks with native charts, connectors and link labels", async () => {
  const [measurements, network] = await runAll();
  const { zip } = measurements!;
  expect(measurements!.chartParts).toBe(2);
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
  expect(network!.connectors).toBe(8);
  expect(network!.linkLabels).toBe(5);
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

it.each([
  ["academic-clean", "74a9eb259e3321509486b1940e45101343207501285471c9460aadc272beeded"],
  ["slate-minimal", "745ec08b90f2a8b4f377b9c433ffc01c4d590a03f9e91398307f68011b301aa4"],
  ["warm-editorial", "cdb02d14f23da069b506caa96e49b368491f699868c6e66058760deefc38e6df"],
  ["deep-navy", "a4c8c835dc16167df09809a3a70668e1a5bfa8558277151cea2bbfc340b5adad"],
] as const)("opens and exports a saved %s deck exactly as before", async (theme, digest) => {
  const deck = savedDeck(theme);
  expect(SlideDeckSchema.parse(deck)).toEqual(deck);
  // Recorded on commit 908de9b, then again for #131, which only removed content types of missing
  // slide masters. Update it only for a deliberate change to existing slides.
  expect(await exportDigest(deck)).toBe(digest);
});
