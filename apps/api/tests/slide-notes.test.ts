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
  expect(slide.speakerNotes).toBe("The chart falls quickly.");
});

const dropped = (text: string, slide = "", kind: SlideVisual["kind"] = "chart") =>
  reconcileNotes(text, { written: [kind], text: [slide], removed: [12], rejected: true });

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
  {
    action,
    visual,
    speakerNotes,
    wish = "Change it",
  }: { action: string; visual?: SlideVisual; speakerNotes?: string; wish?: string },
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
  const plan = planRefinement(slide, refineSchema.parse({ selection, action }), wish)!;
  const transport = vi.fn(async () => JSON.stringify(answer));
  return createVisualRefiner(transport, source.sources, { retries: 0 })(slide, plan, wish);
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

const decimals = () =>
  structuredSource(
    equationItem({ displayText: "P(beta | alpha) = 0.01" }),
    equationItem({ displayText: "P(gamma | alpha) = 0.02" }),
  );

it("drops places and values of a rejected chart that the correction swaps", async () => {
  const corrected = async (text: string, first = [0.02, 0.01]) => {
    const result = await write(
      "chart",
      {
        visual: chart(first, ["beta", "gamma"]),
        corrected: chart([0.01, 0.02], ["beta", "gamma"]),
        notes: `Pause for questions. ${text}`,
      },
      decimals(),
    );
    expect(result.visual).toMatchObject({ kind: "chart", series: [{ values: [0.01, 0.02] }] });
    // The first draft's reason is logged although its correction was used.
    expect(result.outcomes[0]).toMatchObject({
      used: "chart",
      rejections: [{ attempt: 3, kind: "chart", problem: "numbers" }],
    });
    expect(result.exported).toContain(result.slide.speakerNotes!);
    return result.slide.speakerNotes!.replace(/^Pause for questions\. ?/u, "");
  };
  for (const text of [
    "The first bar is 0.02. The second bar is 0.01.",
    "The first is 0.02 and the second is 0.01.",
    "Beta is 0.02. Gamma is 0.01.",
    "Beta and gamma are 0.02 and 0.01.",
    "Beta has the highest probability.",
    "Beta is twice as likely as gamma.",
    "The tallest bar is beta.",
    "The chart falls from beta to gamma.",
    "The value 0.02 comes first.",
    "Beta is 2%. Gamma is 1%. The chart goes down.",
    "Beta is 2 percent. Gamma is 1 per cent.",
    "The chart slopes downwards. It goes down.",
    "The bars are heading lower.",
  ])
    expect(await corrected(text), text).toBe("");
  for (const kept of [
    "The chart compares two words. Beta is 0.01. Gamma is 0.02. Ask why both are small.",
    "Beta is 1%. Gamma is 2%. The chart goes up.",
  ])
    expect(await corrected(kept)).toBe(kept);
});

it("drops values of two series that trade names", async () => {
  const source = structuredSource(
    ...[
      "P(beta | alpha) = 0.01",
      "P(gamma | alpha) = 0.02",
      "P(beta | delta) = 0.03",
      "P(gamma | delta) = 0.04",
    ].map((displayText) => equationItem({ displayText })),
  );
  const drawn = (first: string, second: string) => ({
    chartType: "bar",
    categories: ["beta", "gamma"],
    series: [
      { name: first, values: [0.01, 0.02] },
      { name: second, values: [0.03, 0.04] },
    ],
  });
  const notesFor = async (text: string) => {
    const { slide, visual, exported } = await write(
      "chart",
      {
        visual: drawn("Given delta", "Given alpha"),
        corrected: drawn("Given alpha", "Given delta"),
        notes: `Pause for questions. ${text}`,
      },
      source,
    );
    expect(visual).toMatchObject({ series: [{ name: "Given alpha" }, { name: "Given delta" }] });
    expect(exported).toContain(slide.speakerNotes!);
    return slide.speakerNotes!.replace(/^Pause for questions\. ?/u, "");
  };
  expect(await notesFor("Beta given delta is 0.01. Gamma given alpha is 0.04.")).toBe("");
  const kept = "Beta given alpha is 0.01. Gamma given delta is 4%.";
  expect(await notesFor(kept)).toBe(kept);
});

it("keeps places and values when only the name of a series changes", () => {
  const visual = (name: string) =>
    ({
      kind: "chart",
      ...chart([0.01, 0.02], ["beta", "gamma"]),
      series: [{ name, values: [0.01, 0.02] }],
    }) as SlideVisual;
  const renamed = (text: string) =>
    reconcileNotes(text, {
      written: ["chart"],
      before: visual("Given alpha"),
      visual: visual("Given delta"),
      text: ["Compare the words"],
      removed: [0.01, 0.02],
    });
  const kept = "The first bar is 0.01. Gamma is 0.02. The tallest bar is gamma.";
  expect(renamed(kept)).toBe(kept);
  expect(renamed("Beta given alpha is 0.01.")).toBeUndefined();
});

it("never rewrites links or names and keeps plurals", async () => {
  const visual = { kind: "chart", ...chart(right) } as SlideVisual;
  const table = {
    header: ["", "Probability"],
    rows: words.map((word, i) => [word, ["0.1", "0.01", "0.001", "0.0001"][i]!]),
  };
  const toTable = async (speakerNotes: string) =>
    (await refine(probabilities(), { visual: table }, { action: "to-table", visual, speakerNotes }))
      .speakerNotes;
  for (const [text, expected] of [
    [
      "The chart shows the drop, see https://example.org/chart.",
      "The table shows the drop, see https://example.org/chart.",
    ],
    ["Open the chart with chart_id and chartId.", "Open the table with chart_id and chartId."],
    ["The chart reads chart.csv from /data/chart.", "The table reads chart.csv from /data/chart."],
    ["The chart comes from `chart` and chart().", "The table comes from `chart` and chart()."],
    ["These charts compare the words.", "These tables compare the words."],
    ["Charts compare the words.", "Tables compare the words."],
    ["This graph shows the words.", "This table shows the words."],
    [
      "The chart on www.example.org/bar_chart is here.",
      "The table on www.example.org/bar_chart is here.",
    ],
    ["Mail chart@example.org.", "Mail chart@example.org."],
  ] as const)
    expect(await toTable(text), text).toBe(expected);
});

it("drops cues to parts and decimals that are gone", async () => {
  const wrong = { visual: chart(swapped), corrected: chart(swapped) };
  for (const cue of [
    "Point to the first and second bars.",
    "Compare the first, second and last bars.",
    "Follow the blue bars.",
    "Trace both curves.",
  ]) {
    const { slide, visual, exported } = await write("chart", {
      ...wrong,
      notes: `Rare pairs need care. ${cue}`,
    });
    expect(visual).toBeUndefined();
    expect(slide.speakerNotes, cue).toBe("Rare pairs need care.");
    expect(exported).not.toContain(cue);
  }
  const rows = { header: ["Word", "Probability"], rows: [["alpha", "0.3"]] };
  for (const cue of ["Compare the top and bottom rows.", "Look at the left and right columns."]) {
    const { slide, exported } = await write("table", {
      visual: rows,
      notes: `Rare pairs need care. ${cue}`,
    });
    expect(slide.speakerNotes, cue).toBe("Rare pairs need care.");
    expect(exported).not.toContain(cue);
  }
  const events = "Compare 2 events";
  for (const cue of [
    "Read the exact decimals aloud.",
    "Read the exact values aloud.",
    "Quote each probability value.",
    "Read out the percentages.",
  ])
    expect(dropped(cue, events), cue).toBeUndefined();
  expect(dropped("Read the exact decimals aloud.", "The chance is 0.5")).toBe(
    "Read the exact decimals aloud.",
  );
  expect(dropped("Read the definition aloud.", events)).toBe("Read the definition aloud.");
});

it("keeps what the lecturer says beside a visual that is gone", async () => {
  const visual = { kind: "chart", ...chart(right) } as SlideVisual;
  const toText = async (speakerNotes: string) =>
    (
      await refine(
        probabilities(),
        { points: ["Each step is rarer"] },
        { action: "to-text", visual, speakerNotes },
      )
    ).speakerNotes;
  const own =
    "This exercise is optional. Both teams must explain their answer. Note that independence is an assumption.";
  expect(await toText(`Look at the chart. ${own}`)).toBe(own);
  for (const text of [
    "It is worth two marks.",
    "These teams present first.",
    "There is time for questions.",
    "Notice that independence is rare.",
    "Give them 2 minutes.",
    "Ask the first row to answer. Read the first line of the handout. Pause for questions.",
    "Compare the last two columns of your worksheet.",
    "The first one to answer explains the rule.",
    "First, repeat the numbers rule.",
  ])
    expect(await toText(`Look at the chart. ${text}`), text).toBe(text);
  for (const text of ["Beta is 1%.", "Point to the first bar.", "The second value is small."])
    expect(await toText(`${own} ${text}`), text).toBe(own);
  // The same words can be about people or paper when a table goes.
  const people = "Ask the first row to answer. Read the top row of the handout.";
  expect(dropped(`${people} Compare the top and bottom rows.`, "", "table")).toBe(people);
  // A line on a line chart is still a part of it.
  const line = { kind: "chart", ...chart(right), chartType: "line" } as SlideVisual;
  const cues = "Read the first line of the handout. The first line is steep.";
  expect(
    reconcileNotes(cues, { written: ["chart"], before: line, text: [""], removed: right }),
  ).toBe("Read the first line of the handout.");
  for (const text of [
    "It falls most at delta.",
    "These bars are small.",
    "Notice how quickly it drops.",
    "This shows the drop.",
    "Their heights differ.",
  ])
    expect(await toText(`${own} Look at the chart. ${text}`), text).toBe(own);
});

it("matches the notes to a new type of chart", async () => {
  const change = async (from: "bar" | "line", to: "bar" | "line", speakerNotes: string) => {
    const visual = { kind: "chart", ...chart(right), chartType: from } as SlideVisual;
    const next = await refine(
      probabilities(),
      { visual: { ...chart(right), chartType: to } },
      { action: "custom", visual, speakerNotes, wish: `Make this a ${to} chart` },
    );
    expect(slideVisual(next)).toMatchObject({ chartType: to, series: [{ values: right }] });
    return next.speakerNotes;
  };
  expect(
    await change(
      "bar",
      "line",
      "The bar chart shows the pattern. Follow the blue bars. Beta is 0.01.",
    ),
  ).toBe("The line chart shows the pattern. Beta is 0.01.");
  expect(
    await change("line", "bar", "The line chart shows the pattern. Follow the blue line. Pause."),
  ).toBe("The bar chart shows the pattern. Pause.");
  expect(await change("bar", "line", "The chart shows the pattern. The first value is 0.1.")).toBe(
    "The chart shows the pattern. The first value is 0.1.",
  );
});
