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

function scannedPage() {
  const provenance = { kind: "pdf", pageNumber: 1, granularity: "page" } as const;
  const assetId = randomUUID();
  const common = {
    origin: "ai" as const,
    aiProvenance: { provider: "test-provider", model: "test-model" },
    visualAssetIds: [assetId],
    provenance,
    limitations: imageNote,
  };
  const { chart: bars } = chart("33 minutes");
  const segmentEvidence: SourceSegmentEvidence[] = [
    { ...common, segmentId: randomUUID(), kind: "table", table: table() },
    { ...common, segmentId: randomUUID(), kind: "chart", chart: bars! },
    {
      ...common,
      segmentId: randomUUID(),
      kind: "text",
      recoveredText: "The club has 12 members. Fern bed: 3 healthy.",
    },
  ];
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

it("accepts exact table cells from a page that also has a chart and AI-read prose", async () => {
  const { document, sources } = scannedPage();
  const sourceReferences = [{ documentId: document.id }];
  const visuals = [
    { header: grid[0], rows: [grid[1]] },
    { header: ["Bed", "Healthy"], rows: [["Fern bed", "≈3"]] },
    { header: ["Club", "Members"], rows: [["Club", "12"]] },
  ];
  const generate = vi.fn(async (_: { userText: string }) => ({
    text: JSON.stringify({
      slides: visuals.map((visual, i) => ({
        id: i + 1,
        points: ["Compare the beds"],
        notes: "Read across the row",
        refs: [1],
        visual,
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
          slides: visuals.map((_, i) => ({
            id: randomUUID(),
            title: "Club beds " + i,
            layout: "titleAndContent",
            sourceReferences,
            visualSuggestion: { kind: "table", description: "Bed counts and club members" },
          })),
        },
      ],
    },
    theme: "academic-clean",
    instructionalSources: resolveInstructionalContext(sourceReferences, sources),
  });
  const [exact, marked, unmarkedProse] = deck.sections[0]!.slides;
  expect(exact).toMatchObject({ visual: { rows: [["Fern bed", "3", "1", "0"]] } });
  expect(marked).toMatchObject({ visual: { rows: [["Fern bed", "≈3"]] } });
  expect(unmarkedProse).not.toHaveProperty("visual");

  // The first request and the repair name the same numbers that the check requires.
  expect(generate).toHaveBeenCalledTimes(2);
  for (const [{ userText }] of generate.mock.calls)
    expect(JSON.parse(userText).evidence[0].approximateNumbers).toEqual(["33", "12"]);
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
