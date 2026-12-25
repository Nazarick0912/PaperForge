import { randomUUID } from "node:crypto";
import {
  projectSourceSegmentText,
  SourceDocumentSchema,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { expect, it, vi } from "vitest";
import { createCompatibleSlideGeneration } from "../src/modules/slides/compatible-generation.js";
import { createGeminiDeckGenerator } from "../src/modules/slides/gemini-deck.js";
import type { slideEvidence } from "../src/modules/slides/slide-evidence.js";
import { measurementSupport } from "../src/modules/slides/slide-precision.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import type { GeminiSlideTransport } from "../src/services/ai/gemini-slide-transport.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";

type Data = Partial<ReturnType<typeof slideEvidence>[number]["data"]>;

const grid = [
  ["Bed", "Healthy", "Wilting", "Lost"],
  ["Fern bed", "3", "1", "0"],
];
function table(rows = grid) {
  return {
    rowCount: rows.length,
    columnCount: rows[0]!.length,
    cells: rows.flatMap((row, r) =>
      row.map((text, c) => ({
        row: r + 1,
        column: c + 1,
        rowSpan: 1,
        columnSpan: 1,
        role: r ? ("data" as const) : ("header" as const),
        content: text ? { state: "text" as const, text } : { state: "unreadable" as const },
      })),
    ),
  };
}
function chart(estimate: string, unit?: string): Data {
  return {
    origin: "ai",
    chart: {
      chartType: "bar",
      yAxis: { unit, scaleAvailable: true },
      observedValues: [
        { precision: "approximate", category: "Fern bed", estimate, basis: "Bar height" },
      ],
    },
  };
}
const imageNote = ["The bars have no printed value labels."];
const doubt = { level: "medium" as const, notes: ["Check this region"] };

const supports = (line: string, ...cited: Data[]) =>
  measurementSupport(
    cited.map((data) => ({ data })),
    true,
  )(line);

it.each<[string, Data]>([
  ["a note about another part of the image", { limitations: imageNote }],
  ["omitted content", { losses: ["omitted-content"] }],
  ["a layout loss", { losses: ["layout-loss"] }],
  [
    "a separate unreadable cell",
    { losses: ["unreadable-content"], table: table([...grid, ["Moss wall", "5", "", "1"]]) },
  ],
])("keeps cleanly read table cells exact despite %s", (_, notes) => {
  const cited: Data = { origin: "ai", table: table(), ...notes };
  expect(supports("Fern bed: 3 healthy, 1 wilting, 0 lost", cited)).toBe(true);
  expect(supports("Fern bed: ≈3 healthy", cited)).toBe(true);
  expect(supports("Fern bed: 4 healthy", cited)).toBe(false);
});

it.each<[string, Data]>([
  ["an uncertain table region", { origin: "ai", uncertain: doubt, table: table() }],
  [
    "a table whose unreadable content is not tied to a cell",
    { origin: "ai", losses: ["unreadable-content"], table: table() },
  ],
  ["AI-read prose", { origin: "ai", text: "Fern bed has 3 healthy plants" }],
  ["damaged native text", { origin: "native", losses: ["unreadable-content"], text: "3 \uFFFD" }],
  ["an approximate chart value", chart("approximately 3 plants")],
  [
    "an approximate figure value",
    {
      origin: "ai",
      figure: {
        visibleLabels: [],
        relationships: [],
        components: [{ id: "a", label: "Fern bed", approximateValue: "3" }],
      },
    },
  ],
  ["an approximate equation", { equation: { displayText: "x = 3", isApproximate: true } }],
])("requires ≈ for %s", (_, cited) => {
  expect(supports("The count is 3", cited)).toBe(false);
  expect(supports("The count is ≈3", cited)).toBe(true);
});

it("does not treat uncertain reading order in native text as an uncertain number", () => {
  const cited: Data = { origin: "native", uncertain: doubt, text: "3" };
  expect(supports("3 healthy plants", cited)).toBe(true);
});

it("lets an exact reading win over an estimate only in the same unit", () => {
  const exact: Data = { origin: "ai", table: table() };
  const kilograms: Data = {
    origin: "native",
    table: table([
      ["Bed", "Mass (kg)"],
      ["Fern", "3"],
    ]),
  };

  expect(supports("Fern bed: 3 healthy", exact, chart("3"))).toBe(true);
  expect(supports("Fern bed: 3 healthy", exact, { origin: "ai", text: "3 healthy" })).toBe(true);
  expect(supports("Mass 3 kg", kilograms, chart("3", "kg"))).toBe(true);
  expect(supports("Watering takes 3 minutes", { text: "3 minutes" }, chart("3", "minutes"))).toBe(
    true,
  );

  for (const estimate of [chart("3", "minutes"), chart("approximately 3 minutes")])
    for (const cited of [exact, kilograms]) {
      expect(supports("Watering takes 3 minutes", cited, estimate)).toBe(false);
      expect(supports("Watering takes ≈3 minutes", cited, estimate)).toBe(true);
    }
  expect(supports("Fern bed: 3 healthy", exact, chart("3", "minutes"))).toBe(true);
});

type Item =
  | { kind: "table"; rows: string[][]; uncertain?: true }
  | { kind: "chart"; estimate: string }
  | { kind: "text"; text: string };

function scannedPage(
  items: Item[] = [
    { kind: "table", rows: grid },
    { kind: "chart", estimate: "33 minutes" },
    { kind: "text", text: "The club has 12 members. Fern bed: 3 healthy." },
  ],
) {
  const provenance = { kind: "pdf", pageNumber: 1, granularity: "page" } as const;
  const assetId = randomUUID();
  const segmentEvidence = items.map((item): SourceSegmentEvidence => {
    const common = {
      segmentId: randomUUID(),
      origin: "ai" as const,
      aiProvenance: { provider: "test-provider", model: "test-model" },
      visualAssetIds: [assetId],
      provenance,
      limitations: imageNote,
    };
    if (item.kind === "text") return { ...common, kind: "text", recoveredText: item.text };
    if (item.kind === "chart")
      return { ...common, kind: "chart", chart: chart(item.estimate).chart! };
    return {
      ...common,
      ...(item.uncertain && { uncertainty: doubt }),
      kind: "table",
      table: table(item.rows),
    };
  });
  const document = SourceDocumentSchema.parse({
    id: randomUUID(),
    fileName: "garden.pdf",
    format: "pdf",
    status: "ready",
    warnings: [],
    segments: segmentEvidence.map((item) => ({
      id: item.segmentId,
      locator: { kind: "pdf-page", pageNumber: 1 },
      text: projectSourceSegmentText(item),
    })),
    ingestion: {
      version: 1,
      segmentEvidence,
      visualAssets: [
        {
          id: assetId,
          kind: "rendered-page",
          provenance,
          mimeType: "image/png",
          byteLength: 1,
          sha256: "a".repeat(64),
        },
      ],
      auxiliaryContent: [],
      unresolvedVisuals: [],
    },
  });
  return { document, sources: { get: () => ({ document, originalFileKey: null }) } };
}

type Visual = { header: string[]; rows: string[][] } | { labels: string[] };

/** Writes one slide per visual from an outline. Returns the kept visuals and the prompt list. */
async function writeFromOutline(items: Item[] | undefined, visuals: Visual[]) {
  const { document, sources } = scannedPage(items);
  const sourceReferences = [{ documentId: document.id }];
  const generate = vi.fn(async (_: { userText: string }) => ({
    text: JSON.stringify({
      slides: visuals.map((visual, i) => ({
        id: i + 1,
        points: ["Compare the beds"],
        notes: "Read across the row",
        refs: [1],
        visual:
          "labels" in visual
            ? { ...visual, structure: "process", links: [{ from: 0, to: 1 }] }
            : visual,
      })),
    }),
  }));
  const deck = await createSlideGeneration(
    createCompatibleSlideGeneration(
      { provider: "openai-compatible", modelId: "test", generate },
      sources,
    ),
  ).generateSlideDeck({
    outline: {
      id: randomUUID(),
      title: "Beds",
      sourceReferences,
      sections: [
        {
          id: randomUUID(),
          title: "Beds",
          sourceReferences,
          slides: visuals.map((visual, i) => ({
            id: randomUUID(),
            title: "Club beds " + i,
            layout: "titleAndContent",
            sourceReferences,
            visualSuggestion: {
              kind: "labels" in visual ? "diagram" : "table",
              description: "Bed counts and club members",
            },
          })),
        },
      ],
    },
    theme: "academic-clean",
    instructionalSources: resolveInstructionalContext(sourceReferences, sources),
  });
  return {
    kept: deck.sections[0]!.slides.map((slide) => "visual" in slide && slide.visual !== undefined),
    slides: deck.sections[0]!.slides,
    lists: generate.mock.calls.map(
      ([{ userText }]) => JSON.parse(userText).evidence[0].approximateNumbers,
    ),
  };
}

/** Whether the direct deck request and a rewrite accept a point. */
async function acceptsPoint(items: Item[], point: string) {
  const { document, sources } = scannedPage(items);
  const row = {
    id: 1,
    section: "Beds",
    title: "Fern bed",
    layout: "titleAndContent",
    points: [point],
    refs: items.map((_, i) => i + 1),
  };
  const transport = vi
    .fn<GeminiSlideTransport>()
    .mockResolvedValue(JSON.stringify({ slides: [row] }));
  const writer = createGeminiDeckGenerator(transport, sources);
  const { signal } = new AbortController();
  const slide = {
    id: randomUUID(),
    title: "Fern bed",
    layout: "titleAndContent" as const,
    sourceReferences: document.segments.map(({ id }) => ({
      documentId: document.id,
      segmentId: id,
    })),
    body: {
      blocks: [
        { type: "paragraph" as const, inlines: [{ type: "text" as const, text: "Compare" }] },
      ],
    },
  };
  const accepted = async (request: Promise<unknown>) => {
    try {
      await request;
      return true;
    } catch (error) {
      expect(error).toMatchObject({ code: "INVALID_OUTPUT" });
      return false;
    }
  };
  return {
    direct: await accepted(
      writer.generate(
        { title: "Beds", targetSlideCount: 1, sourceReferences: [{ documentId: document.id }] },
        true,
        signal,
      ),
    ),
    rewrite: await accepted(writer.revise([slide], "Add the count", signal)),
  };
}
const both = (accepted: boolean) => ({ direct: accepted, rewrite: accepted });

it.each(["≈3", "~3", "≈ 3", "≈3–4"])(
  "requires a mark for a cell the source writes as %s",
  async (cell) => {
    const items: Item[] = [
      {
        kind: "table",
        rows: [
          ["Bed", "Healthy"],
          ["Fern bed", cell],
        ],
      },
    ];
    const visual = (value: string) => ({ header: ["Bed", "Healthy"], rows: [["Fern bed", value]] });
    const { kept, lists } = await writeFromOutline(items, [visual("3"), visual("≈3")]);
    expect(kept).toEqual([false, true]);
    expect(lists[0]).toContain("3");
    expect(await acceptsPoint(items, "Fern bed: 3 healthy")).toEqual(both(false));
    expect(await acceptsPoint(items, "Fern bed: ≈3 healthy")).toEqual(both(true));
  },
);

it("does not let an exact count vouch for an uncertain number in AI-read prose", async () => {
  const items: Item[] = [
    { kind: "table", rows: grid },
    { kind: "text", text: "Watering takes 3 minutes then draining. Fern bed has 3 healthy plants" },
  ];
  const diagram = (label: string) => ({ labels: [label, "draining"] });
  const { kept, slides, lists } = await writeFromOutline(items, [
    diagram("Watering takes 3 minutes"),
    diagram("Watering takes ≈3 minutes"),
    { header: grid[0]!, rows: [grid[1]!] },
  ]);
  expect(kept).toEqual([false, true, true]);
  expect(slides[2]).toMatchObject({ visual: { rows: [["Fern bed", "3", "1", "0"]] } });
  expect(lists[0]).toEqual(["3 (minutes)"]);
  expect(await acceptsPoint(items, "Watering takes 3 minutes")).toEqual(both(false));
  expect(await acceptsPoint(items, "A 3-minute watering")).toEqual(both(false));
  expect(await acceptsPoint(items, "Watering takes ≈3 minutes")).toEqual(both(true));
  for (const exact of ["Fern bed has 3 healthy plants", "Healthy: 3", "3 plants are healthy"])
    expect(await acceptsPoint(items, exact)).toEqual(both(true));
});

it("ignores capitals in unit words but not in unit symbols", async () => {
  const items = (estimate: string): Item[] => [
    { kind: "table", rows: grid },
    { kind: "chart", estimate },
  ];
  expect(await acceptsPoint(items("3 Minutes"), "Watering takes 3 minutes")).toEqual(both(false));
  expect(await acceptsPoint(items("3 Minutes"), "Watering takes ≈3 minutes")).toEqual(both(true));
  expect(supports("Watering takes ≈3 minutes", chart("3", "Minutes"))).toBe(true);
  for (const [unit, other] of [
    ["mW", "MW"],
    ["m", "M"],
    ["mbar", "Mbar"],
  ] as const) {
    expect(supports(`Output ≈3 ${unit}`, chart("3", unit))).toBe(true);
    expect(supports(`Output ≈3 ${other}`, chart("3", unit))).toBe(false);
  }
});

it("lists every number the check will want marked, however the source spaces or repeats it", async () => {
  const minutes = [
    ["Bed", "Minutes"],
    ["Fern bed", "3"],
  ];
  const visual = (value: string) => ({ header: minutes[0]!, rows: [["Fern bed", value]] });
  const { kept, lists } = await writeFromOutline(
    [
      { kind: "table", rows: grid },
      { kind: "table", rows: minutes, uncertain: true },
      { kind: "text", text: "Growth was 12 % then stopped" },
    ],
    [
      { header: grid[0]!, rows: [grid[1]!] },
      visual("3"),
      visual("≈3"),
      { labels: ["Growth was 12 %", "stopped"] },
      { labels: ["Growth was ≈12 %", "stopped"] },
    ],
  );
  expect(lists[0]).toEqual(["3 (Minutes)", "12%"]);
  expect(kept).toEqual([true, false, true, false, true]);
});

it("accepts exact table cells from a page that also has a chart and AI-read prose", async () => {
  const { kept, slides, lists } = await writeFromOutline(undefined, [
    { header: grid[0]!, rows: [grid[1]!] },
    { header: ["Bed", "Healthy"], rows: [["Fern bed", "≈3"]] },
    { header: ["Club", "Members"], rows: [["Club", "12"]] },
  ]);
  expect(kept).toEqual([true, true, false]);
  expect(slides[0]).toMatchObject({ visual: { rows: [["Fern bed", "3", "1", "0"]] } });
  expect(slides[1]).toMatchObject({ visual: { rows: [["Fern bed", "≈3"]] } });
  // The first request and the repair name the same numbers that the check requires.
  expect(lists).toEqual([
    ["33", "12"],
    ["33", "12"],
  ]);
});

it("tells the direct writer which items need ≈ and checks its answer the same way", async () => {
  const { document, sources } = scannedPage();
  const transport = vi.fn<GeminiSlideTransport>();
  const generate = (point: string) => {
    transport.mockResolvedValueOnce(
      JSON.stringify({
        slides: [
          {
            id: 1,
            section: "Beds",
            title: "Fern bed",
            layout: "titleAndContent",
            points: [point],
            refs: [1, 2, 3],
          },
        ],
      }),
    );
    return createGeminiDeckGenerator(transport, sources).generate(
      { title: "Beds", targetSlideCount: 1, sourceReferences: [{ documentId: document.id }] },
      true,
      new AbortController().signal,
    );
  };
  await generate("3 healthy, 1 wilting and 0 lost. Watering takes ≈33 minutes for ≈12 members.");
  const { evidence } = JSON.parse(transport.mock.calls[0]![0].contents);
  expect(
    evidence.map((item: { allNumbersApproximate?: true }) => item.allNumbersApproximate),
  ).toEqual([undefined, undefined, true]);
  for (const point of ["Watering takes 33 minutes", "The club has 12 members"])
    await expect(generate(point)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
});
