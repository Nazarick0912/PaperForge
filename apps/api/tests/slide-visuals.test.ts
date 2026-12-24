import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import {
  projectSourceSegmentText,
  slideFigures,
  SourceDocumentSchema,
  type SlideDeck,
  type SlideFigure,
  type SlideTable,
  type SourceSegmentEvidence,
  type SlideVisual,
} from "@paperforge/shared";
import { createCompatibleSlideGeneration } from "../src/modules/slides/compatible-generation.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence, runAsOwner } from "../src/infrastructure/database/index.js";
import { openPrivateStorage } from "../src/infrastructure/storage/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import { testAuth } from "./helpers/auth.js";
import { slideEvidence } from "../src/modules/slides/slide-evidence.js";
import { measurementSupport } from "../src/modules/slides/slide-precision.js";
import { visualMeasurementsSupported } from "../src/modules/slides/visual-evidence.js";

const bytes = createCanvas(24, 12).toBuffer("image/png");
function source() {
  const segmentId = randomUUID(),
    assetId = randomUUID();
  const provenance = { kind: "pdf", pageNumber: 1, granularity: "page" } as const;
  const observation: SourceSegmentEvidence = {
    kind: "figure",
    segmentId,
    provenance,
    origin: "native",
    visualAssetIds: [assetId],
    figure: { caption: "Colour grid", visibleLabels: [], components: [], relationships: [] },
  };
  const asset = {
    id: assetId,
    kind: "rendered-page",
    provenance,
    mimeType: "image/png",
    byteLength: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  return SourceDocumentSchema.parse({
    id: randomUUID(),
    format: "pdf",
    fileName: "test.pdf",
    status: "ready",
    warnings: [],
    segments: [{ id: segmentId, text: projectSourceSegmentText(observation) }],
    ingestion: {
      version: 1,
      visualAssets: [asset],
      segmentEvidence: [observation],
      unresolvedVisuals: [],
      auxiliaryContent: [],
    },
  });
}
function deckWith(visual: SlideVisual): SlideDeck {
  const slide = {
    id: randomUUID(),
    layout: "titleAndContent" as const,
    title: "Grid",
    visual,
    sourceReferences: visual.kind === "figure" ? [visual.citation] : [],
    body: {
      blocks: [
        { type: "paragraph" as const, inlines: [{ type: "text" as const, text: "Colours" }] },
      ],
    },
  };
  return {
    id: randomUUID(),
    title: "Palette",
    theme: "academic-clean",
    aspectRatio: "16:9",
    sourceReferences: [],
    sections: [{ id: randomUUID(), title: "Colour", sourceReferences: [], slides: [slide] }],
  };
}
it("uses verified, owned pixels for the studio and preserves the deck on a missing figure", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "slide-image-"));
  const local = openLocalPersistence(root);
  try {
    const env = parseEnv({ NODE_ENV: "production", PORT: "3113" });
    const auth = testAuth(local.repositories);
    const other = local.repositories.users.create({
      email: "other@example.test",
      displayName: "Other",
      passwordHash: "unusable",
      role: "educator",
    });
    const ingestion = createIngestionRuntime({ env, local }).routeDependencies;
    const app = (user = auth.user) =>
      createApp(env, {
        auth: { ...auth, authenticate: () => user },
        ingestion,
        slideDecks: local.repositories.slideDecks,
      });
    const owner = app(),
      foreign = app(other);
    const doc = source();
    const choice = slideFigures(doc)[0]!;
    const figure: SlideFigure = {
      kind: "figure",
      assetId: choice.asset.id,
      citation: choice.citation,
      altText: choice.reading,
    };
    const store = (document: typeof doc) =>
      local.persistPdfImportWithVisualAssets(
        { document, visualAssets: [{ assetId: document.ingestion!.visualAssets[0]!.id, bytes }] },
        bytes,
        () => {},
      );
    const [mapping] = auth.asOwner(() => store(doc));
    const otherDoc = source();
    runAsOwner(other.id, () => store(otherDoc));
    const hidden = otherDoc.ingestion!.visualAssets[0]!.id;
    const deck = deckWith(figure);
    deck.sections[0]!.slides[0]!.boxes = {
      body: { x: 50, y: 154, width: 340, height: 240 },
      visual: { x: 416, y: 120, width: 425, height: 320 },
    };
    const url = "/api/v1/slides/" + deck.id;
    const assetUrl = "/api/v1/sources/" + doc.id + "/assets/";
    const headers = {
      host: "127.0.0.1:3113",
      origin: "http://127.0.0.1:3113",
      "X-PaperForge-Intent": "slide-authoring",
      "Content-Type": "application/json",
    };
    const save = (data: SlideDeck) =>
      owner.request("/api/v1/slides/" + data.id, {
        headers,
        method: "PUT",
        body: JSON.stringify(data),
      });
    expect((await save(deck)).status).toBe(200);
    expect((await owner.request(url + "/export.pptx", { headers })).status).toBe(200);
    const unsupported = deckWith({
      kind: "maths",
      block: { type: "blockMath", latex: "\\hat{x}" },
    });
    expect((await save(unsupported)).status).toBe(200);
    const narrow = deckWith({
      kind: "maths",
      block: { type: "blockMath", latex: "x+y+z+a+b+c+d+e+f+g+h+i+j+k+l" },
    });
    narrow.sections[0]!.slides[0]!.boxes = { visual: { x: 60, y: 100, width: 120, height: 80 } };
    expect((await save(narrow)).status).toBe(422);
    const blocked = await owner.request("/api/v1/slides/" + unsupported.id + "/export.pptx", {
      headers,
    });
    expect(blocked.status).toBe(422);
    expect(await blocked.text()).toMatch(/Grid.*accents.*Edit or remove/);
    expect(auth.asOwner(() => local.deleteUploadedSource(doc.id))).toBe("in-use");
    expect((await foreign.request(url, { headers })).status).toBe(404);
    expect((await foreign.request(url + "/export.pptx", { headers })).status).toBe(404);
    expect((await foreign.request(assetUrl + figure.assetId, { headers })).status).toBe(404);
    expect((await owner.request(assetUrl + hidden, { headers })).status).toBe(404);
    const image = await owner.request(assetUrl + figure.assetId, { headers });
    expect(image.status).toBe(200);
    expect(image.headers.get("Cache-Control")).toBe("no-store");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(bytes);
    expect((await save(deckWith({ ...figure, assetId: hidden }))).status).toBe(409);
    expect(
      (
        await save(
          deckWith({ ...figure, assetId: hidden, citation: slideFigures(otherDoc)[0]!.citation }),
        )
      ).status,
    ).toBe(409);
    for (const visual of [
      { kind: "maths", block: { type: "blockMath", latex: "x" } },
      { kind: "table", header: ["A", "B"], rows: [["", "1"]] },
      { kind: "diagram", structure: "process", labels: ["A", "B"], links: [{ from: 0, to: 1 }] },
    ] satisfies SlideVisual[])
      expect((await save(deckWith(visual))).status).toBe(200);
    expect(openPrivateStorage(root).prepareVisualRemoval(mapping!.storageKey)?.()).toBe(true);
    expect((await save({ ...deck, title: "Unverified" })).status).toBe(409);
    expect(await (await owner.request(url, { headers })).json()).toEqual(deck);
    const failed = await owner.request(url + "/export.pptx", { headers });
    expect(failed.status).toBe(422);
    expect(await failed.text()).toContain("Grid");
    expect((await owner.request(assetUrl + figure.assetId, { headers })).status).toBe(500);
  } finally {
    local.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it("offers a single figure page and excludes mixed pages, omissions and flagged assets", () => {
  const doc = source(),
    ingestion = doc.ingestion!;
  expect(slideFigures(doc)).toMatchObject([{ location: "Page 1", reading: "Colour grid" }]);
  const item = ingestion.segmentEvidence[0]!;
  for (const note of [
    "Handwriting",
    "Handwritten answer",
    "Repeated logo",
    "Decorative image",
    "Omitted identity",
  ]) {
    item.limitations = [note];
    expect(slideFigures(doc)).toEqual([]);
  }
  delete item.limitations;
  doc.warnings.push({
    code: "OTHER_LIMITATION",
    message: "Handwritten content",
    locator: { kind: "pdf-page", pageNumber: 2 },
  });
  expect(slideFigures(doc)).toHaveLength(1);
  doc.warnings[0]!.locator = { kind: "pdf-page", pageNumber: 1 };
  expect(slideFigures(doc)).toEqual([]);
  doc.warnings.pop();
  ingestion.segmentEvidence.push({ ...item, segmentId: randomUUID() });
  expect(slideFigures(doc)).toEqual([]);
  ingestion.segmentEvidence.pop();
  delete item.visualAssetIds;
  expect(slideFigures(doc)).toEqual([]);
});
it("enforces plain text numbers for generated visuals while leaving ordinary text slides alone", () => {
  const doc = source();
  delete doc.ingestion;
  doc.segments[0]!.text = "A value of 12.50 is recorded.";
  const cited = slideEvidence(
    [{ documentId: doc.id }],
    { get: () => ({ document: doc, originalFileKey: null }) },
    true,
  );
  expect(measurementSupport(cited)("Step 3")).toBe(true);
  const table: SlideTable = { kind: "table", header: ["Name", "Value"], rows: [["A", "12.50"]] };
  expect(visualMeasurementsSupported(table, cited)).toBe(true);
  const chart = structuredClone(cited);
  chart[0]!.data.text = undefined;
  chart[0]!.data.chart = {
    chartType: "bar",
    observedValues: [
      { precision: "exact", category: "A", valueText: "12.50", unit: "kg" },
      { precision: "approximate", category: "B", estimate: "1.30%", basis: "Bar height" },
    ],
  };
  expect(visualMeasurementsSupported({ ...table, header: ["Name", "Mass (kg)"] }, chart)).toBe(
    true,
  );
  expect(visualMeasurementsSupported({ ...table, header: ["Name", "Mass (g)"] }, chart)).toBe(
    false,
  );
  const rate = { ...table, header: ["Name", "Rate (%)"], rows: [["B", "≈1.30"]] };
  expect(visualMeasurementsSupported(rate, chart)).toBe(true);
  expect(visualMeasurementsSupported({ ...rate, rows: [["B", "1.30"]] }, chart)).toBe(false);
  expect(
    visualMeasurementsSupported(
      { kind: "table", header: ["A", "B"], rows: [["A", "12.5"]] },
      cited,
    ),
  ).toBe(false);
  expect(
    visualMeasurementsSupported(
      { kind: "diagram", structure: "process", labels: ["1", "2"], links: [{ from: 0, to: 1 }] },
      cited,
    ),
  ).toBe(false);
  expect(
    visualMeasurementsSupported({ kind: "maths", block: { type: "blockMath", latex: "x" } }, []),
  ).toBe(false);
});

it("selects only indexed figures on cited passages and never sends private identifiers", async () => {
  const document = source();
  const sources = { get: () => ({ document, originalFileKey: null }) };
  const sourceReferences = [{ documentId: document.id }];
  const instructionalSources = resolveInstructionalContext(sourceReferences, sources);
  const generate = vi.fn(
    async ({ userText, schemaName }: { userText: string; schemaName: string }) => {
      expect(userText).not.toContain(document.id);
      expect(userText).not.toContain(document.ingestion!.visualAssets[0]!.id);
      if (schemaName === "slide_outline") {
        expect(JSON.parse(userText).figures).toEqual([
          { index: 1, description: "Colour grid", refs: [1] },
        ]);
        return {
          text: JSON.stringify({
            sections: [
              {
                title: "Colour",
                slides: [
                  {
                    title: "Grid",
                    summary: "Identify colours",
                    layout: "titleAndContent",
                    refs: [1],
                    visual: { kind: "figure", index: 1 },
                  },
                ],
              },
            ],
          }),
        };
      }
      return {
        text: JSON.stringify({
          slides: [
            { id: 1, points: ["Compare the colours"], notes: "Discuss the grid", refs: [1] },
          ],
        }),
      };
    },
  );
  const service = createSlideGeneration(
    createCompatibleSlideGeneration(
      { provider: "openai-compatible", modelId: "test", generate },
      sources,
    ),
  );
  const outline = await service.generateSlideOutline({
    config: { title: "Colour", sourceReferences, targetSlideCount: 1 },
    instructionalSources,
  });
  const suggestion = outline.sections[0]!.slides[0]!.visualSuggestion;
  expect(suggestion).toMatchObject({
    kind: "figure",
    assetId: document.ingestion!.visualAssets[0]!.id,
  });
  const write = () =>
    service.generateSlideDeck({ outline, theme: "academic-clean", instructionalSources });
  expect((await write()).sections[0]!.slides[0]).toMatchObject({ visual: suggestion });
  if (suggestion?.kind !== "figure") throw Error();
  suggestion.assetId = randomUUID();
  expect((await write()).sections[0]!.slides[0]).not.toHaveProperty("visual");
});

it("keeps exact code, checks numbers, terms and formulae, and retries only within the body budget", async () => {
  const code = "loop {\n  draw()\n}";
  const text = code + "\nRed has 12 points. Blue has 14 points. Sum x+y. Start then finish.";
  const document = SourceDocumentSchema.parse({
    id: randomUUID(),
    format: "pdf",
    fileName: "Grid.pdf",
    status: "ready",
    warnings: [],
    segments: [{ id: randomUUID(), text }],
  });
  const sourceReferences = [{ documentId: document.id, segmentId: document.segments[0]!.id }];
  const instructionalSources = resolveInstructionalContext(sourceReferences, {
    get: () => ({ document, originalFileKey: null }),
  });
  const kinds = [
    "code",
    "table",
    "maths",
    "diagram",
    "code",
    "table",
    "diagram",
    "maths",
    "table",
  ] as const;
  const outline = {
    id: randomUUID(),
    title: "Colours",
    sourceReferences,
    sections: [
      {
        id: randomUUID(),
        title: "Drawing",
        sourceReferences,
        slides: kinds.map((kind, i) => ({
          id: randomUUID(),
          layout: "titleAndContent" as const,
          title: "Topic " + i,
          sourceReferences,
          visualSuggestion: { kind, description: "Use the example" },
        })),
      },
    ],
  };
  const diagram = {
    structure: "process",
    labels: ["Start", "finish"],
    links: [{ from: 0, to: 1 }],
  };
  const generate = vi.fn(async ({ userText }: { userText: string }) => {
    const correction = !!JSON.parse(userText).previousAnswer;
    const visuals = [
      { code: correction ? "changed" : code },
      { header: ["Colour", "Points"], rows: [["Red", correction ? "12" : "76"]] },
      { latex: "x+y" },
      diagram,
      { code: code.replace("  ", "") },
      { header: ["Colour", "Points"], rows: [["Red", "99"]] },
      { ...diagram, labels: ["Start", "Invented"] },
      { latex: "z=y" },
      {
        header: ["Colour", "Points"],
        rows: Array(8).fill(["Red ".repeat(19), "Blue ".repeat(15)]),
      },
    ];
    return {
      text: JSON.stringify({
        slides: visuals.map((visual, i) => ({
          id: i + 1,
          points: ["Compare the colours"],
          notes: "Discuss the grid",
          refs: [1],
          visual,
        })),
      }),
    };
  });
  const service = createSlideGeneration(
    createCompatibleSlideGeneration({ provider: "openai-compatible", modelId: "test", generate }),
  );
  const deck = await service.generateSlideDeck({
    outline,
    theme: "academic-clean",
    instructionalSources,
  });
  expect(generate).toHaveBeenCalledTimes(2);
  const slides = deck.sections[0]!.slides;
  expect(slides[0]).toMatchObject({ visual: { block: { text: code } } });
  expect(slides[1]).toMatchObject({ visual: { rows: [["Red", "12"]] } });
  expect(slides[2]).toMatchObject({ visual: { kind: "maths" } });
  expect(slides[3]).toMatchObject({ visual: diagram });
  for (const row of slides.slice(4)) {
    expect(row).not.toHaveProperty("visual");
    expect(row).toHaveProperty("body");
  }
});
