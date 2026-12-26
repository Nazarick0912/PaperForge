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
import { containsFormula, relationshipsSupported } from "../src/modules/slides/visual-grounding.js";
import { checkedVisual } from "../src/modules/slides/generated-visual.js";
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
    const rejected = await save(narrow);
    expect(rejected.status).toBe(422);
    expect(await rejected.text()).toContain("Grid");
    const blocked = await owner.request("/api/v1/slides/" + unsupported.id + "/export.pptx", {
      headers,
    });
    expect(blocked.status).toBe(422);
    expect(await blocked.text()).toMatch(/Grid.*accents.*Edit or remove/);
    expect(auth.asOwner(() => local.deleteUploadedSource(doc.id))).toMatchObject({
      kind: "in-use",
    });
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

it("lets a checked visual carry a slide without points, and falls back to the plan's summary", async () => {
  const document = SourceDocumentSchema.parse({
    id: randomUUID(),
    format: "pdf",
    fileName: "Lanterns.pdf",
    status: "ready",
    warnings: [],
    segments: [{ id: randomUUID(), text: "Tin has 12 lanterns. Zinc has 14 lanterns." }],
  });
  const sourceReferences = [{ documentId: document.id, segmentId: document.segments[0]!.id }];
  const instructionalSources = resolveInstructionalContext(sourceReferences, {
    get: () => ({ document, originalFileKey: null }),
  });
  const write = (visual: object | undefined, planned = true) => {
    const generate = vi.fn(async () => ({
      text: JSON.stringify({ slides: [{ id: 1, notes: "Compare them.", refs: [1], visual }] }),
    }));
    return createSlideGeneration(
      createCompatibleSlideGeneration({
        provider: "openai-compatible",
        modelId: "test",
        generate,
      }),
    ).generateSlideDeck({
      outline: {
        id: randomUUID(),
        title: "Lanterns",
        sourceReferences,
        sections: [
          {
            id: randomUUID(),
            title: "Counts",
            sourceReferences,
            slides: [
              {
                id: randomUUID(),
                layout: "titleAndContent",
                title: "Lanterns by metal",
                summary: "Compare tin and zinc",
                sourceReferences,
                ...(planned && {
                  visualSuggestion: { kind: "table", description: "Lanterns by metal" },
                }),
              },
            ],
          },
        ],
      },
      theme: "academic-clean",
      instructionalSources,
    });
  };
  const table = (zinc: string) => ({
    header: ["Metal", "Lanterns"],
    rows: [
      ["Tin", "12"],
      ["Zinc", zinc],
    ],
  });
  const led = (await write(table("14"))).sections[0]!.slides[0]!;
  expect(led).toMatchObject({ body: { blocks: [] }, visual: { kind: "table", ...table("14") } });

  // 99 is not in the source, so the table is dropped and the slide still says something.
  for (const visual of [table("99"), undefined]) {
    const [slide] = (await write(visual)).sections[0]!.slides;
    expect(slide).not.toHaveProperty("visual");
    expect(JSON.stringify(slide)).toContain("Compare tin and zinc");
  }
  await expect(write(undefined, false)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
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
          title: "Colour topic " + i,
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
    const { slides: requested } = JSON.parse(userText);
    const correction = generate.mock.calls.length > 1;
    if (correction) expect(requested.map((s: { id: number }) => s.id)).toEqual([2, 5, 6, 7, 8, 9]);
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
        slides: visuals
          .map((visual, i) => ({
            id: i + 1,
            points: [correction ? "Changed" : "Compare the colours"],
            notes: correction ? "Changed" : "Discuss the grid",
            refs: [1],
            visual,
          }))
          .filter((s) => !correction || requested.some((r: { id: number }) => r.id === s.id)),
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
  expect(slides.every((s) => s.speakerNotes === "Discuss the grid")).toBe(true);
  expect(slides[0]).toMatchObject({ visual: { block: { text: code } } });
  expect(slides[1]).toMatchObject({ visual: { rows: [["Red", "12"]] } });
  expect(slides[2]).toMatchObject({ visual: { kind: "maths" } });
  expect(slides[3]).toMatchObject({ visual: diagram });
  for (const row of slides.slice(4)) {
    expect(row).not.toHaveProperty("visual");
    expect(row).toHaveProperty("body");
  }
});

it("excludes duplicate and derived copies of a flagged image in either order", () => {
  const doc = source(),
    ingestion = doc.ingestion!,
    original = ingestion.visualAssets[0]!,
    observation = ingestion.segmentEvidence[0]!;
  const copy = {
    ...original,
    id: randomUUID(),
    provenance: { kind: "pdf" as const, pageNumber: 2, granularity: "page" as const },
  };
  const derived = {
    ...copy,
    id: randomUUID(),
    kind: "derived-image" as const,
    sha256: "f".repeat(64),
    derivedFrom: { assetId: original.id, transformation: "crop" },
  };
  ingestion.visualAssets.push(derived, copy);
  ingestion.segmentEvidence.push({
    ...observation,
    segmentId: randomUUID(),
    provenance: copy.provenance,
    visualAssetIds: [copy.id],
    limitations: ["Handwritten answer"],
  });
  observation.visualAssetIds = [original.id, derived.id];
  expect(slideFigures(doc)).toEqual([]);
  ingestion.segmentEvidence.reverse();
  expect(slideFigures(doc)).toEqual([]);
});

it("checks visual relationships, units, headers and whole formula tokens", () => {
  const slide = deckWith({ kind: "maths", block: { type: "blockMath", latex: "x" } }).sections[0]!
    .slides[0]!;
  if (slide.layout !== "titleAndContent") throw Error();
  const cited = [
    {
      source: 1,
      ordinal: 0,
      sectionIndex: 0,
      section: "Colour",
      origin: "native" as const,
      references: [],
      text: "Colour and mass. Red has 12 kg. Blue has 14 kg. Mark 1 g. Start then mix then stop. Finish. x=123",
    },
  ];
  const check = (kind: "table" | "diagram" | "maths", draft: Parameters<typeof checkedVisual>[2]) =>
    checkedVisual(slide, { kind, description: "Grid" }, draft, cited, "academic-clean");
  const table = (value: string, header = "Mass") =>
    check("table", { header: ["Colour", header], rows: [["Red", value]] });
  expect(table("12 kg")).toBeDefined();
  expect.soft(table("12 g")).toBeUndefined();
  expect.soft(table("14 kg")).toBeUndefined();
  expect.soft(table("12 kg", "Population")).toBeUndefined();
  expect.soft(check("maths", { latex: "x=12" })).toBeUndefined();
  expect(check("maths", { latex: "x=123" })).toBeDefined();
  const labels = ["Start", "mix", "stop"];
  const links = [
    { from: 0, to: 1 },
    { from: 1, to: 2 },
  ];
  expect(check("diagram", { structure: "process", labels, links })).toBeDefined();
  expect
    .soft(check("diagram", { structure: "process", labels: ["Start\nthen", "mix", "stop"], links }))
    .toBeDefined();
  expect.soft(table("12 kg", "Mass (g)")).toBeUndefined();
  const reverse = [
    { ...cited[0]!, ordinal: 2, text: "stop" },
    { ...cited[0]!, ordinal: 1, text: "Start" },
  ];
  expect
    .soft(
      checkedVisual(
        slide,
        { kind: "diagram", description: "Order" },
        { structure: "process", labels: ["stop", "Start"], links: [links[0]!] },
        reverse,
        "academic-clean",
      ),
    )
    .toBeUndefined();
  expect
    .soft(
      check("diagram", {
        structure: "process",
        labels,
        links: links.map(({ from, to }) => ({ from: to, to: from })),
      }),
    )
    .toBeUndefined();
  expect(
    check("diagram", {
      structure: "cycle",
      labels: ["mix", "stop", "Start"],
      links: [...links, { from: 2, to: 0 }],
    }),
  ).toBeDefined();
  expect
    .soft(
      check("diagram", {
        structure: "cycle",
        labels: ["mix", "Start", "stop"],
        links: [...links, { from: 2, to: 0 }],
      }),
    )
    .toBeUndefined();
  expect
    .soft(
      check("diagram", { structure: "hierarchy", labels: ["Start", "Finish"], links: [links[0]!] }),
    )
    .toBeUndefined();
});

it("sends and accepts the original indentation of a multi-segment code excerpt", async () => {
  const document = source();
  delete document.ingestion;
  document.segments = ["if ready:", "    run()"].map((text) => ({ id: randomUUID(), text }));
  const sources = { get: () => ({ document, originalFileKey: null }) };
  const refs = document.segments.map((s) => ({ documentId: document.id, segmentId: s.id }));
  const row = {
    id: randomUUID(),
    title: "Loop",
    layout: "titleAndContent" as const,
    sourceReferences: refs,
    visualSuggestion: { kind: "code" as const, description: "Condition" },
  };
  const outline = {
    id: randomUUID(),
    title: "Loop",
    sourceReferences: refs,
    sections: [{ id: randomUUID(), title: "Loop", slides: [row], sourceReferences: refs }],
  };
  const code = "if ready:\n    run()";
  const generate = vi.fn(async ({ userText }: { userText: string }) => ({
    text: JSON.stringify({
      slides: [
        {
          id: 1,
          notes: "Guard",
          points: ["When ready"],
          refs: [1],
          visual: { code: JSON.parse(userText).evidence[0].text },
        },
      ],
    }),
  }));
  const service = createSlideGeneration(
    createCompatibleSlideGeneration(
      { provider: "openai-compatible", modelId: "test", generate },
      sources,
    ),
  );
  const deck = await service.generateSlideDeck({
    outline,
    instructionalSources: resolveInstructionalContext(refs, sources),
    theme: "academic-clean",
  });
  expect(deck.sections[0]!.slides[0]).toMatchObject({ visual: { block: { text: code } } });
});

function grounded(
  visual: SlideTable | Extract<SlideVisual, { kind: "diagram" }>,
  text: string,
  evidence: ReturnType<typeof slideEvidence> = [],
) {
  return relationshipsSupported(
    visual,
    [
      {
        source: 1,
        ordinal: 0,
        sectionIndex: 0,
        section: "",
        origin: "native",
        references: [],
        text,
      },
    ],
    evidence,
    ["Colour Mass in g kg Before After"],
  );
}
it("matches numeric cells by both structured column and row, even in a reordered subset", () => {
  const doc = source();
  const evidence = slideEvidence(
    [{ documentId: doc.id }],
    { get: () => ({ document: doc, originalFileKey: null }) },
    true,
  );
  const grid = [
    ["Colour", "Before (kg)", "After (kg)"],
    ["Red", "12", "14"],
    ["Blue", "18", "21"],
  ];
  evidence[0]!.data.table = {
    rowCount: 3,
    columnCount: 3,
    cells: grid.flatMap((row, r) =>
      row.map((text, c) => ({
        row: r + 1,
        column: c + 1,
        rowSpan: 1,
        columnSpan: 1,
        role: r ? ("data" as const) : ("header" as const),
        content: { state: "text" as const, text },
      })),
    ),
  };
  const valid = (header: string[], row: string[]) =>
    grounded({ kind: "table", header, rows: [row] }, grid.flat().join(" "), evidence);
  expect(valid(["Colour", "After (kg)", "Before (kg)"], ["Red", "14", "12"])).toBe(true);
  expect.soft(valid(grid[0]!, ["Red", "14", "12"])).toBe(false);
  expect.soft(valid(["Colour", "Before (kg)"], ["Blue", "21"])).toBe(false);
  expect.soft(valid(["Colour", "Before (kg)"], ["Blue", "12"])).toBe(false);
  const words = [
    ["Colour", "Before", "After"],
    ["Red", "Hot", "Cold"],
    ["Blue", "Cold", "Hot"],
  ];
  evidence[0]!.data.table.cells.forEach((c) => {
    c.content = { state: "text", text: words[c.row - 1]![c.column - 1]! };
  });
  const compare = (row: string[]) =>
    grounded({ kind: "table", header: words[0]!, rows: [row] }, words.flat().join(" "), evidence);
  expect(compare(words[1]!)).toBe(true);
  expect.soft(compare(["Red", "Cold", "Hot"])).toBe(false);
  expect.soft(compare(["Hot", "Hot", "Cold"])).toBe(false);
  expect.soft(compare(["", "Cold", "Hot"])).toBe(false);
  evidence[0]!.data.table.cells[6]!.content = { state: "empty" };
  expect.soft(compare(["", "Cold", "Hot"])).toBe(true);
  expect.soft(compare(["", "Hot", "Cold"])).toBe(false);
});
it("ties each measurement to its nearest unambiguous row label and checks units in headings", () => {
  const match = (text: string, red = "12 kg", blue = "14 kg", header = "Mass") =>
    grounded(
      {
        kind: "table",
        header: ["Colour", header],
        rows: [
          ["Red", red],
          ["Blue", blue],
        ],
      },
      text,
    );
  for (const text of [
    "Red 12 kg and Blue 14 kg.",
    "Red weighs 12 kg while Blue weighs 14 kg.",
    "12 kg Red and 14 kg Blue.",
  ]) {
    expect.soft(match(text)).toBe(true);
    expect.soft(match(text, "14 kg", "12 kg")).toBe(false);
  }
  expect.soft(match("Red and Blue weigh 12 kg and 14 kg.")).toBe(false);
  expect.soft(match("Red 12 kg Blue 14 kg.")).toBe(false);
  for (const header of ["Mass in g", "Mass [g]", "Mass (g)", "Mass / g"]) {
    expect.soft(match("Red 12 kg. Blue 14 kg.", undefined, undefined, header)).toBe(false);
  }
  expect(match("Red 12 kg. Blue 14 kg.", undefined, undefined, "Mass in kg")).toBe(true);
});
it("requires an entire expression including operators and operands", () => {
  for (const text of [
    "y=mx+b",
    "a + y=mx",
    "y=mx ^ 2",
    "y=mx_{i}",
    "y=mx b",
    "a y=mx",
    "y=mx \\times b",
    "q / y=mx",
    "y=mx(t)",
    "x_{y=mx}",
    "y=mx − 2",
    "y=mx²",
    "y=mx!",
    "k \\times y=mx",
    "a \\cdot y=mx",
    "y=mx z_2",
    "y=mx \\alpha",
  ])
    expect.soft(containsFormula(text, "y=mx"), text).toBe(false);
  for (const text of ["Equation: y = mx.", "$y=mx$", "\\[y=mx\\]", "y=mx\nNext topic", "Use y=mx."])
    expect.soft(containsFormula(text, "y=mx"), text).toBe(true);
});
it("keeps a legitimate copy outside the warned page except for sensitive warnings", () => {
  const doc = source(),
    ingestion = doc.ingestion!,
    asset = ingestion.visualAssets[0]!,
    observation = ingestion.segmentEvidence[0]!;
  const provenance = { kind: "pdf" as const, pageNumber: 2, granularity: "page" as const };
  const copy = { ...asset, id: randomUUID(), provenance };
  ingestion.visualAssets.push(copy);
  ingestion.segmentEvidence.unshift({
    ...observation,
    provenance,
    segmentId: randomUUID(),
    visualAssetIds: [copy.id],
  });
  for (const message of [
    "Decorative logo omitted",
    "Repeated border",
    "Handwritten answers",
    "Private content",
    "Confidential material",
  ]) {
    doc.warnings = [
      { code: "OMITTED_VISUAL_CONTENT", message, locator: { kind: "pdf-page", pageNumber: 2 } },
    ];
    expect
      .soft(
        slideFigures(doc).map((x) => x.asset.id),
        message,
      )
      .toEqual(/logo|border/.test(message) ? [asset.id] : []);
  }
});
it("prefers explicit chains over incidental mentions and rejects conflicting orders", () => {
  const chain = (text: string, labels = ["Input", "Process", "Output"], cycle = false) =>
    grounded(
      {
        kind: "diagram",
        structure: cycle ? "cycle" : "process",
        labels,
        links: [{ from: 0, to: 1 }, { from: 1, to: 2 }, ...(cycle ? [{ from: 2, to: 0 }] : [])],
      },
      text,
    );
  for (const order of [
    "Input → Process → Output",
    "Input -> Process -> Output",
    "1. Input\n2. Process\n3. Output",
    "- Input\n- Process\n- Output",
    "Input then Process then Output.",
    "Output ← Process ← Input",
  ]) {
    const text = "Output of the system. " + order;
    expect.soft(chain(text), order).toBe(true);
    expect.soft(chain(text, ["Output", "Input", "Process"]), order).toBe(false);
  }
  expect.soft(chain("Input → Process → Output. Output → Process → Input.")).toBe(false);
  expect.soft(chain("Input then Process then Output. Process then Input then Output.")).toBe(false);
  expect.soft(chain("Output mentioned first\nInput → Process → Output")).toBe(true);
  expect.soft(chain("Output mentioned first.\n1. Input.\n2. Process.\n3. Output.")).toBe(true);
  expect.soft(chain("Input → Process → Output\nOutput → Process → Input")).toBe(false);
  expect
    .soft(chain("1. Input\n2. Process\n3. Output\n1. Output\n2. Process\n3. Input"))
    .toBe(false);
  expect.soft(chain("The Output is shown: Input → Process → Output")).toBe(true);
  expect
    .soft(chain("Output. Process → Output → Input → Process", ["Input", "Process", "Output"], true))
    .toBe(true);
});
