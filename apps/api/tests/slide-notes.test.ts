import { randomUUID } from "node:crypto";
import {
  SlideDeckSchema,
  slideVisual,
  type SlideDeck,
  type SlideVisual,
  type SlideVisualSuggestion,
} from "@paperforge/shared";
import JSZip from "jszip";
import { expect, it, vi } from "vitest";
import { createCompatibleSlideGeneration } from "../src/modules/slides/compatible-generation.js";
import { logVisualOutcome, type VisualOutcome } from "../src/modules/slides/generated-visual.js";
import { exportSlideDeck } from "../src/modules/slides/pptx-export.js";
import { planRefinement, refineSchema } from "../src/modules/slides/refine-request.js";
import { createVisualRefiner } from "../src/modules/slides/refine-visual.js";
import { reconcileNotes } from "../src/modules/slides/slide-notes.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";
import { equationItem, structuredSource, tableItem } from "./helpers/structured-slide-source.js";

const formulas = [
  "P(alpha) = 0.1",
  "P(beta | alpha) = 0.01",
  "P(gamma | beta) = 0.001",
  "P(delta | gamma) = 0.0001",
];
const probabilities = () =>
  structuredSource(...formulas.map((displayText) => equationItem({ displayText })));
const words = ["alpha", "beta", "gamma", "delta"];
const chart = (values: number[], categories = words) => ({
  chartType: "bar",
  yLabel: "Probability",
  categories,
  series: [{ name: "Probability", values }],
});
const right = [0.1, 0.01, 0.001, 0.0001];
const swapped = [0.1, 0.001, 0.01, 0.0001];
const notes =
  "Each longer history is rarer than the one before it. The chart shows how fast this happens. It falls most at delta. Read the exact decimals aloud: 0.1, 0.01, 0.001 and 0.0001. Ask why unseen pairs still need some probability.";
const concept =
  "Each longer history is rarer than the one before it. Ask why unseen pairs still need some probability.";

/** Writes one slide from scripted answers, then exports it. */
async function write(
  kind: Exclude<SlideVisualSuggestion["kind"], "figure">,
  answer: { visual?: object; notes?: string; corrected?: object },
  { document, references, sources } = probabilities(),
  summary = "Longer histories are rarer.",
) {
  const plan = {
    id: randomUUID(),
    title: "Rare histories",
    summary,
    layout: "titleAndContent" as const,
    sourceReferences: references,
    visualSuggestion: { kind, description: "Probability of each word" },
  };
  const outline = {
    id: randomUUID(),
    title: "Rare histories",
    sourceReferences: references,
    sections: [
      { id: randomUUID(), title: "Histories", sourceReferences: references, slides: [plan] },
    ],
  };
  const outcomes: VisualOutcome[] = [];
  const generate = vi.fn(async ({ schemaName }: { schemaName?: string }) => ({
    text: JSON.stringify({
      slides: [
        schemaName === "slide_visuals"
          ? { id: 1, visual: answer.corrected }
          : {
              id: 1,
              points: ["Longer histories are rarer"],
              notes: answer.notes ?? notes,
              refs: [1],
              visual: answer.visual,
            },
      ],
    }),
  }));
  const deck: SlideDeck = await createSlideGeneration(
    createCompatibleSlideGeneration(
      { provider: "openai-compatible", modelId: "scripted", generate: generate as never },
      sources,
      (outcome) => outcomes.push(outcome),
    ),
  ).generateSlideDeck({
    outline,
    theme: "academic-clean",
    instructionalSources: resolveInstructionalContext(references, sources),
  });
  expect(SlideDeckSchema.safeParse(deck).success).toBe(true);
  const slide = deck.sections[0]!.slides[0]!;
  const zip = await JSZip.loadAsync(
    await exportSlideDeck(deck, {
      readSource: () => document,
      readFigure: () => undefined,
    } as never),
  );
  const xml = await zip.file("ppt/notesSlides/notesSlide1.xml")!.async("string");
  const exported = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/gu)].map(([, text]) => text).join("\n");
  expect(exported).toContain(slide.speakerNotes!);
  return { slide, visual: slideVisual(slide), outcomes, exported };
}

it("keeps the notes of a verified chart word for word", async () => {
  const { slide, visual, outcomes } = await write("chart", { visual: chart(right) });
  expect(visual).toMatchObject({ kind: "chart", series: [{ values: right }] });
  expect(slide.speakerNotes).toBe(notes);
  expect(outcomes).toEqual([]);
});

it("removes a dropped chart and its decimals from the saved and exported notes", async () => {
  const { slide, visual, outcomes, exported } = await write("chart", {
    visual: chart(swapped),
    corrected: chart([0.1, 0.02, 0.001, 0.0001]),
  });
  expect(visual).toBeUndefined();
  expect(slide.speakerNotes).toBe(concept);
  expect(exported).not.toMatch(/chart|0\.\d/u);
  expect(outcomes).toEqual([
    {
      slide: 1,
      planned: "chart",
      used: undefined,
      rejections: [
        { attempt: 1, kind: "chart", problem: "numbers" },
        { attempt: 2, kind: "chart", problem: "missing" },
        { attempt: 3, kind: "chart", problem: "numbers" },
      ],
    },
  ]);
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  logVisualOutcome(outcomes[0]!);
  expect(log.mock.calls).toEqual([
    [
      "[slides] visual slide=1 planned=chart used=none rejected=1:chart:numbers,2:chart:missing,3:chart:numbers",
    ],
  ]);
  log.mockRestore();
});

it("removes a dropped table from the notes and falls back to the approved summary", async () => {
  const table = { header: ["Word", "Probability"], rows: [["alpha", "0.3"]] };
  const only = "Walk through each row of the table. Point to the lowest value in the table.";
  const { slide, visual } = await write("table", { visual: table, notes: only });
  expect(visual).toBeUndefined();
  expect(slide.speakerNotes).toBe("Longer histories are rarer.");
  // A summary that needs the table is no better.
  const again = await write(
    "table",
    { visual: table, notes: only },
    undefined,
    "The table lists each probability.",
  );
  expect(again.slide.speakerNotes).toBe("Longer histories are rarer");
});

it("points the notes at the table that replaces a chart", async () => {
  const long = "alpha followed by a much longer name";
  const source = structuredSource(
    equationItem({ displayText: `P(${long}) = 0.25` }),
    equationItem({ displayText: "P(beta) = 0.5" }),
  );
  const { slide, visual } = await write(
    "chart",
    {
      visual: { ...chart([0.25, 0.5], [long, "beta"]), chartType: undefined },
      notes:
        "The bar chart compares both words. The tallest bar is beta. Read 0.25 and 0.5 aloud. Ask which is likelier.",
    },
    source,
  );
  expect(visual).toMatchObject({
    kind: "table",
    rows: [
      [long, "0.25"],
      ["beta", "0.5"],
    ],
  });
  expect(slide.speakerNotes).toBe(
    "The table compares both words. Read 0.25 and 0.5 aloud. Ask which is likelier.",
  );
});

it("drops decimals of a rejected draft when the correction shows others", async () => {
  const { slide, visual } = await write("chart", {
    visual: chart([0.1, 0.02, 0.001, 0.0001]),
    corrected: chart(right),
    notes: "The chart falls quickly. The second bar is 0.02. The third is 0.001.",
  });
  expect(visual).toMatchObject({ series: [{ values: right }] });
  expect(slide.speakerNotes).toBe("The chart falls quickly. The third is 0.001.");
});

const dropped = (text: string, slide = "", kind: SlideVisual["kind"] = "chart") =>
  reconcileNotes(text, { written: [kind], text: [slide], removed: [12], generated: true });

it("separates a missing visual from the subject of the lesson", () => {
  for (const [text, slide, kind] of [
    ["A hash table stores each key once. The hash table grows when it fills.", "Hash table"],
    ["The graph has four vertices.", "Graph traversal visits a graph"],
    ["Graph traversal starts anywhere."],
    ["The chart on page 4 of the reading shows more cases."],
    ["Every row depends on the row above it.", "Fill one row at a time", "table"],
    ["There are 3 causes, e.g. rain. Ask for others."],
    ["Source: The chart handbook.pdf, page 2"],
  ] as [string, string?, SlideVisual["kind"]?][])
    expect(dropped(text, slide, kind), text).toBe(text);
  for (const text of [
    "Look at the chart.",
    "As shown above, it falls.",
    "The graph on the slide falls.",
    "Point to the tallest bar.",
    "Read each value aloud.",
    "The peak is 12.",
    "The probability is 0.5.",
    "See the table below.",
  ])
    expect(dropped(text), text).toBeUndefined();
  expect(dropped("As the chart shows, rare pairs get little weight.")).toBe(
    "Rare pairs get little weight.",
  );
  expect(dropped("Rare pairs get little weight (see the chart).\nSource: notes.pdf, page 1")).toBe(
    "Rare pairs get little weight.\nSource: notes.pdf, page 1",
  );
  expect(dropped("Look at the chart.\nSource: notes.pdf, page 1")).toBe(
    "Source: notes.pdf, page 1",
  );
});

async function refine(
  source: ReturnType<typeof structuredSource>,
  answer: object,
  { action, visual, speakerNotes }: { action: string; visual?: SlideVisual; speakerNotes?: string },
) {
  const slide = {
    id: randomUUID(),
    layout: "titleAndContent" as const,
    title: "Rare histories",
    sourceReferences: source.references,
    body: {
      blocks: [
        {
          type: "paragraph" as const,
          inlines: [{ type: "text" as const, text: "Longer histories are rarer" }],
        },
      ],
    },
    ...(visual && { visual }),
    ...(speakerNotes && { speakerNotes }),
  };
  const selection = visual ? "visual" : "text";
  const plan = planRefinement(slide, refineSchema.parse({ selection, action }), "Change it")!;
  const transport = vi.fn(async () => JSON.stringify(answer));
  return createVisualRefiner(transport, source.sources, { retries: 0 })(slide, plan, "Change it");
}

it("refines text into a chart of conditional probabilities, but never a swapped one", async () => {
  const prose = probabilities();
  prose.document.segments = [{ id: randomUUID(), text: formulas.join(". ") + "." }];
  delete prose.document.ingestion;
  prose.references = [{ documentId: prose.document.id, segmentId: prose.document.segments[0]!.id }];
  const points = ["Compare the words"];
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  for (const source of [prose, probabilities()]) {
    const next = await refine(source, { visual: chart(right), points }, { action: "to-chart" });
    expect(slideVisual(next)).toMatchObject({ kind: "chart", series: [{ values: right }] });
    for (const values of [swapped, [0.01, 0.1, 0.001, 0.0001], [0.1, 0.01, 0.001, 0.002]])
      await expect(
        refine(source, { visual: chart(values), points }, { action: "to-chart" }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  }
  expect(new Set(log.mock.calls.flat())).toEqual(
    new Set(["[slides] refine planned=chart used=none rejected=1:chart:numbers"]),
  );
  log.mockRestore();
});

it("refines text into a chart of one row of an unmarked matrix", async () => {
  const matrix = structuredSource(
    tableItem([
      ["n", "4", "3", "2", "1", "0", "1"],
      ["a", "3", "2", "1", "0", "1", "2"],
      ["l", "2", "1", "0", "1", "2", "3"],
      ["p", "1", "0", "1", "2", "3", "4"],
      ["#", "0", "1", "2", "3", "4", "5"],
      ["", "#", "p", "l", "a", "n", "t"],
    ]),
  );
  const row = (values: number[]) => ({
    visual: {
      chartType: "line",
      categories: ["p", "pl", "pla", "plan", "plant"],
      series: [{ name: "plan", values }],
    },
    points: ["The distance reaches zero"],
  });
  const next = await refine(matrix, row([3, 2, 1, 0, 1]), { action: "to-chart" });
  expect(slideVisual(next)).toMatchObject({ kind: "chart", chartType: "line" });
  await expect(refine(matrix, row([2, 1, 0, 1, 2]), { action: "to-chart" })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});

it("updates the lecturer's notes only where a replaced visual is gone", async () => {
  const visual = { kind: "chart", ...chart(right) } as SlideVisual;
  const speakerNotes =
    "Pause here for 2.5 minutes. The chart shows the drop. Point to the tallest bar. Mention 0.0001 again.\nSource: invented.pdf, page 1";
  const table = {
    header: ["", "Probability"],
    rows: words.map((word, i) => [word, ["0.1", "0.01", "0.001", "0.0001"][i]!]),
  };
  const asTable = await refine(
    probabilities(),
    { visual: table },
    {
      action: "to-table",
      visual,
      speakerNotes,
    },
  );
  expect(asTable.speakerNotes).toBe(
    "Pause here for 2.5 minutes. The table shows the drop. Mention 0.0001 again.\nSource: invented.pdf, page 1",
  );
  const asText = await refine(
    probabilities(),
    { points: ["Each step is rarer"] },
    {
      action: "to-text",
      visual,
      speakerNotes,
    },
  );
  expect(asText).not.toHaveProperty("visual");
  expect(asText.speakerNotes).toBe("Pause here for 2.5 minutes.\nSource: invented.pdf, page 1");
});
