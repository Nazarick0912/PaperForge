import { randomUUID } from "node:crypto";
import { checkOutputs } from "./helpers/reading-outputs.js";
import {
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceDocumentSchema,
  projectSourceSegmentText,
  type SourceDocument,
  type SourceNormalizedBoundingBox,
  type SourcePdfProvenance,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { describe, expect, it } from "vitest";
import { extractNativePdfDocument } from "../src/services/documents/pdf/extractor.js";
import { buildSyntheticPdf, pdfRectOp, pdfTextOp } from "./helpers/synthetic-pdf.js";
import { buildSourceUnderstanding } from "../src/services/documents/understanding/builder.js";
import {
  excludeHandwriting,
  handwritingFilter,
  survivingNativeText,
} from "../src/services/documents/vision/handwriting.js";
import type { WorkerPlannedPageGeometry } from "../src/services/documents/pdf/types.js";
import {
  COMPATIBLE_PROMPT_VERSION_V2,
  DECORATION_ONLY,
} from "../src/services/documents/vision/prompt-v2.js";
import {
  GEMINI_4_HYDROGEN_MODEL_ID,
  VISION_PROMPT_VERSION_V2,
  VISION_RESPONSE_SCHEMA_VERSION_V2,
  VisualNormalizationError,
  normalizeHybridPdfDocument,
  resolveSourceContext,
  type HybridVisualTargetResult,
  type VerifiedVisualTargetDescriptor,
  type VisionExtractionProvenance,
  type VisualExtractionPayloadV2,
} from "../src/services/index.js";

const digitalPage = [{ pageNumber: 1, textLayer: "digital" }] as const;
const SAMPLE_SHA = "a".repeat(64);
const SAMPLE_SHA_2 = "b".repeat(64);

function makeRegionProvenance(
  pageNumber: number,
  regionId: string,
  bounds = { x0: 0.1, y0: 0.2, x1: 0.85, y1: 0.65 },
): SourcePdfProvenance {
  return {
    kind: "pdf",
    pageNumber,
    granularity: "region",
    regionId,
    bounds,
  };
}

function makePageProvenance(pageNumber: number): SourcePdfProvenance {
  return {
    kind: "pdf",
    pageNumber,
    granularity: "page",
  };
}

function makeVisualAsset(
  provenance: SourcePdfProvenance,
  overrides: Partial<SourceVisualAsset> = {},
): SourceVisualAsset {
  const id = randomUUID();
  if (provenance.granularity === "page") {
    return {
      id,
      kind: "rendered-page",
      mimeType: "image/png",
      sha256: SAMPLE_SHA,
      byteLength: 4096,
      widthPx: 800,
      heightPx: 1000,
      provenance,
      ...overrides,
    } as SourceVisualAsset;
  }
  return {
    id,
    kind: "rendered-region",
    mimeType: "image/png",
    sha256: SAMPLE_SHA,
    byteLength: 2048,
    widthPx: 420,
    heightPx: 260,
    provenance,
    ...overrides,
  } as SourceVisualAsset;
}

function makeBaseObservation(
  regionId: string,
  overrides: Partial<VisualExtractionPayloadV2> = {},
): VisualExtractionPayloadV2 {
  return {
    regionId,
    contentClassification: "mixed-visual",
    newlyRecoveredText: [],
    handwrittenText: [],
    mathematicalExpressions: [],
    tables: [],
    observableComponents: [],
    observableRelationships: [],
    optionalInterpretation: null,
    unreadableOrUncertain: [],
    extractionLimitations: [],
    chartObservations: [],
    ...overrides,
  };
}

function makeVisionProvenance(
  target: VerifiedVisualTargetDescriptor,
  overrides: Partial<VisionExtractionProvenance> = {},
): VisionExtractionProvenance {
  return {
    providerKind: "live-gemini",
    providerName: "@google/genai",
    isMockDerived: false,
    requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
    returnedModelVersion: "gemini-4-hydrogen-2026-11",
    promptVersion: VISION_PROMPT_VERSION_V2,
    responseSchemaVersion: VISION_RESPONSE_SCHEMA_VERSION_V2,
    approach: target.expectedProvenance.granularity === "page" ? "full-page" : "crop-only",
    jobId: target.jobId,
    prospectiveSourceId: target.prospectiveSourceId,
    unresolvedVisualId: target.unresolvedVisualId,
    regionId: target.regionId,
    visualAssetId: target.visualAsset.id,
    sourceProvenance: target.expectedProvenance,
    imageSha256: target.visualAsset.sha256,
    imageWidthPx: target.visualAsset.widthPx ?? 420,
    imageHeightPx: target.visualAsset.heightPx ?? 260,
    imageByteLength: target.visualAsset.byteLength,
    ...overrides,
  };
}

function buildNativeMixedDoc(): {
  readonly doc: SourceDocument;
  readonly jobId: string;
  readonly nativeSegmentId: string;
  readonly unresolvedId: string;
  readonly asset: SourceVisualAsset;
  readonly target: VerifiedVisualTargetDescriptor;
} {
  const docId = randomUUID();
  const jobId = randomUUID();
  const nativeSegmentId = randomUUID();
  const unresolvedId = randomUUID();
  const regionId = "p1-r1-visual";
  const provenance = makeRegionProvenance(1, regionId);
  const asset = makeVisualAsset(provenance);

  const doc = SourceDocumentSchema.parse({
    id: docId,
    fileName: "physics-notes.pdf",
    format: "pdf",
    status: "partial",
    segments: [
      {
        id: nativeSegmentId,
        text: "Experiment 1 measures temperature across four trials at standard pressure.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    warnings: [
      {
        code: "OMITTED_VISUAL_CONTENT",
        message: "Page 1 contains 1 unresolved meaningful visual region(s) [table].",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence: [
        {
          segmentId: nativeSegmentId,
          kind: "text",
          origin: "native",
          provenance: {
            kind: "pdf",
            pageNumber: 1,
            granularity: "region",
            regionId: "p1-txt-1",
            bounds: { x0: 0.08, y0: 0.05, x1: 0.9, y1: 0.15 },
          },
        },
      ],
      visualAssets: [asset],
      auxiliaryContent: [],
      unresolvedVisuals: [
        {
          id: unresolvedId,
          reasonCode: "VISUAL_PROCESSING_DISABLED",
          explanation: "Grid-like table region detected on page 1.",
          provenance,
          visualAssetIds: [asset.id],
          warningIndex: 0,
        },
      ],
    },
  });

  const target: VerifiedVisualTargetDescriptor = {
    jobId,
    prospectiveSourceId: doc.id,
    unresolvedVisualId: unresolvedId,
    regionId,
    visualAsset: asset,
    expectedProvenance: provenance,
  };

  return { doc, jobId, nativeSegmentId, unresolvedId, asset, target };
}

function readPage(
  native: string[],
  reading: Partial<VisualExtractionPayloadV2>,
  textLayer: WorkerPlannedPageGeometry["textLayer"] = "scan",
  secondPage: string[] = [],
  boxes: SourceNormalizedBoundingBox[] = [],
  cropBounds?: SourceNormalizedBoundingBox,
) {
  const { doc, jobId, target } = buildNativeMixedDoc();
  const pageProvenance = makePageProvenance(1);
  const targetProvenance = cropBounds
    ? makeRegionProvenance(1, "p1-r1-crop", cropBounds)
    : pageProvenance;
  const asset = makeVisualAsset(targetProvenance);
  doc.ingestion!.visualAssets = [asset];
  Object.assign(doc.ingestion!.unresolvedVisuals[0]!, {
    provenance: targetProvenance,
    visualAssetIds: [asset.id],
  });
  if (!native.length) {
    doc.status = "unusable";
    doc.warnings.push({ code: "NO_USABLE_TEXT", message: "Scanned page." });
  }
  doc.segments = native.map((text) => ({
    id: randomUUID(),
    text,
    locator: { kind: "pdf-page", pageNumber: 1 },
  }));
  doc.ingestion!.segmentEvidence = doc.segments.map(({ id }, i) => ({
    kind: "text",
    origin: "native",
    segmentId: id,
    provenance: boxes[i]
      ? { ...pageProvenance, granularity: "region", regionId: "line-" + i, bounds: boxes[i] }
      : pageProvenance,
  }));
  for (const text of secondPage) {
    const id = randomUUID();
    doc.segments.push({ id, text, locator: { kind: "pdf-page", pageNumber: 2 } });
    doc.ingestion!.segmentEvidence.push({
      kind: "text",
      origin: "native",
      segmentId: id,
      provenance: makePageProvenance(2),
    });
  }
  const page = {
    ...target,
    regionId: cropBounds ? "p1-r1-crop" : target.regionId,
    visualAsset: asset,
    expectedProvenance: targetProvenance,
  };
  const result = normalizeHybridPdfDocument({
    pdfPages: [{ pageNumber: 1, textLayer }],
    nativeDocument: doc,
    jobId,
    targetResults: [
      {
        kind: "observation",
        target: page,
        provenance: makeVisionProvenance(page),
        observation: makeBaseObservation(page.regionId, {
          contentClassification: "document-scan",
          ...reading,
        }),
      },
    ],
  });
  const { document } = result;
  const understanding = buildSourceUnderstanding(document);
  return {
    doc,
    result,
    document,
    understanding,
    text: understanding.passages.map((p) => p.text).join("\n"),
  };
}

it.each([
  [["Oxbow meanders."], ["OXBOW meanders"]],
  [["Oxbow meanders"], ["Ox-", "bow", "mean-", "ders"]],
  [["Ox-", "bow meanders."], ["Oxbow meanders"]],
  [["Oxbow meanders"], ["Margin: Oxbow-meanders!"]],
  [["Margin: Oxbow meanders!"], ["Oxbow meanders"]],
])("filters split and punctuated copies of %j from every output", (handwrittenText, lines) => {
  const { document, understanding } = readPage(["Smudged OCR", "oxbow", "meanders"], {
    handwrittenText,
    newlyRecoveredText: ["Printed prompt", ...lines],
  });
  expect(checkOutputs(document, "Printed", ["oxbow", "meanders", "Smudged"])).toBe(
    "Printed prompt",
  );
  expect(understanding.readiness).toMatchObject({
    state: "needs-check",
    reasons: [
      {
        code: "handwriting",
        severity: "gap",
        message: expect.stringContaining("matching handwriting"),
      },
    ],
  });
});

it("drops the whole marked scan layer even when the OCR does not resemble the handwritten answer", () => {
  const { document, understanding } = readPage(["Corrupt transcription"], {
    handwrittenText: ["A different spelling"],
    newlyRecoveredText: ["Printed prompt"],
  });
  checkOutputs(document, "Printed", ["Corrupt", "spelling"]);
  expect(understanding.readiness).toMatchObject({
    state: "ready",
    reasons: [{ code: "handwriting", severity: "note" }],
  });
});

it("warns when a scan cannot safely fill a partial reading", () => {
  const { document, understanding } = readPage(
    ["Smudged OCR"],
    {
      handwrittenText: ["Answer"],
      newlyRecoveredText: ["Printed prompt"],
      unreadableOrUncertain: ["Missing line"],
    },
    "scan",
  );
  checkOutputs(document, "Printed", ["Smudged"]);
  expect(understanding.readiness.state).toBe("needs-check");
  expect(understanding.readiness.reasons).toContainEqual(
    expect.objectContaining({ code: "scan", severity: "gap" }),
  );
  expect(JSON.stringify(understanding.readiness)).not.toContain("found and left out");
});

it("removes only matching mixed-layer lines and warns even without a match", () => {
  const { document, understanding } = readPage(
    ["Printed instruction", "Oxbow-", "meanders", "Tail"],
    {
      handwrittenText: ["OXBOW meanders."],
      newlyRecoveredText: ["Tail"],
    },
    "mixed",
  );
  expect(checkOutputs(document, "Printed", ["Oxbow", "meanders"])).toBe(
    "Printed instruction\nTail",
  );
  expect(understanding.readiness).toMatchObject({
    state: "needs-check",
    reasons: [{ code: "handwriting", severity: "gap" }],
  });
  const separate = readPage(
    ["Printed instruction"],
    { handwrittenText: ["Oxbow"], newlyRecoveredText: ["Tail"] },
    "mixed",
  );
  expect(checkOutputs(separate.document, "Printed")).toContain("instruction");
  expect(separate.understanding.readiness).toMatchObject({
    state: "needs-check",
    reasons: [{ message: expect.stringContaining("may still be included") }],
  });
});

it.each(["mixed", "scan", "digital"] as const)(
  "keeps unmarked %s native print on a partial reading",
  (layer) => {
    const { document, understanding } = readPage(
      ["Printed instruction"],
      {
        newlyRecoveredText: ["Tail"],
        unreadableOrUncertain: ["Unclear detail"],
      },
      layer,
    );
    expect(checkOutputs(document, "Printed")).toContain("instruction");
    expect(understanding.readiness).toMatchObject({
      state: "ready",
      reasons: [{ code: "partial", severity: "note" }],
    });
  },
);

it.each(["digital", "mixed", "scan"] as const)(
  "checks native %s lines even when the visual reading does not repeat them",
  (layer) => {
    const { document, understanding } = readPage(
      ["Oxbow-", "meanders"],
      { handwrittenText: ["OXBOW meanders."], newlyRecoveredText: ["Printed question"] },
      layer,
    );
    const text = checkOutputs(
      document,
      "Printed",
      layer === "digital" ? [] : ["oxbow", "meanders"],
    );
    if (layer === "digital") expect(text).toContain("meanders");
    expect(understanding.readiness).toMatchObject({
      state: "needs-check",
      reasons: [
        {
          code: "handwriting",
          severity: "gap",
          message: expect.stringContaining("may still be included"),
        },
      ],
    });
  },
);

it("retains digital questions, terms and numbers copied by hand", () => {
  const lines = ["17. Define entropy", "Photosynthesis", "12345678"];
  const { document, understanding } = readPage(
    lines,
    { handwrittenText: lines, newlyRecoveredText: lines },
    "digital",
  );
  expect(checkOutputs(document, "Photosynthesis").split("\n")).toEqual(lines);
  expect(understanding.readiness).toMatchObject({
    state: "needs-check",
    reasons: [{ code: "handwriting", severity: "gap" }],
  });
});

it("keeps printed numbers formed by joining short handwritten marks", () => {
  for (const handwrittenText of [
    ["12", "34", "5"],
    ["12", "34", "5", "see me"],
  ]) {
    const cell = { status: "present" as const, displayText: "12345" };
    const raw = makeBaseObservation("page", {
      handwrittenText,
      newlyRecoveredText: ["12345"],
      tables: [{ headers: ["ID"], caption: null, rows: [[cell]] }],
    });
    const { observation } = excludeHandwriting(raw, []);
    expect(observation.newlyRecoveredText).toEqual(["12345"]);
    expect(observation.tables).toEqual(raw.tables);
  }
  expect(handwritingFilter(["see me after class"]).keepLines(["see me", "after class"])).toEqual([
    false,
    false,
  ]);
});

it("removes only matching pieces of a table, figure and chart", () => {
  const { document, understanding } = readPage([], {
    handwrittenText: ["Oxbow meanders."],
    newlyRecoveredText: ["Printed prompt"],
    tables: [
      {
        headers: ["Metric"],
        caption: "OXBOW meanders",
        rows: [
          [{ status: "present", displayText: "Oxbow-\nmeanders" }],
          [{ status: "present", displayText: "Surviving cell" }],
        ],
      },
    ],
    observableComponents: [
      { id: "c1", label: "Oxbow meanders", componentType: "Triangle", approximatedValue: null },
    ],
    chartObservations: [
      {
        chartType: "bar",
        title: "Oxbow meanders!",
        axes: [],
        seriesLabels: ["Rainfall", "Oxbow meanders"],
        observableTrends: ["Steady increase"],
        approximatedValues: [],
        uncertain: false,
      },
    ],
    extractionLimitations: ["Oxbow meanders"],
    optionalInterpretation: "Oxbow meanders",
  });
  const text = checkOutputs(document, "Printed", ["oxbow", "meanders"]);
  expect(text).toContain("Rainfall");
  expect(text).toContain("Surviving cell");
  expect(text).toContain("Triangle");
  expect(understanding.readiness.state).toBe("needs-check");
});

it("keeps native order for partial, reversed and table readings", () => {
  const lines = [
    "17. Choose a colour",
    "A. Red",
    "B. Green",
    "18. Choose a shape",
    "A. Circle",
    "B. Square",
  ];
  const reversed = readPage(lines, { newlyRecoveredText: [...lines].reverse() });
  expect(checkOutputs(reversed.document, "Choose").split("\n")).toEqual(lines);
  for (const native of [
    ["First instruction", "Next instruction"],
    ["Column names", "Row one", "Row two"],
  ]) {
    const { text } = readPage(native, { newlyRecoveredText: [...native].reverse() });
    expect(text.split("\n")).toEqual(native);
  }
  const partial = readPage(lines, { newlyRecoveredText: [lines[3]!, lines[0]!, lines[1]!] });
  expect(partial.text.split("\n")).toEqual(lines);
});

it.each([
  [
    ["17. Choose a planet", "A. Mars", "B. Venus", "18. Choose a star", "A. Sun"],
    ["C. Jupiter"],
    3,
    "planet",
  ],
  [["Boil water", "Serve tea"], ["Add tea leaves", "Steep"], 1, "tea"],
  [["Serve tea"], ["Add tea leaves"], 0, "tea"],
] as const)("inserts visual lines at the correct anchor in %j", (native, extra, index, term) => {
  const reading = [...native.slice(0, index), ...extra, ...native.slice(index)];
  const { document, doc } = readPage([...native], { newlyRecoveredText: reading });
  expect(checkOutputs(document, term).split("\n")).toEqual(reading);
  expect(document.segments.filter((s) => doc.segments.some((n) => n.id === s.id))).toEqual(
    doc.segments,
  );
});

it.each([
  {
    native: ["7. Stem", "A", "B"],
    reading: ["7. Stem", "C"],
    expected: ["7. Stem", "A", "B", "C"],
    term: "Stem",
  },
  {
    native: ["A", "B", "8. Next"],
    reading: ["7. Stem", "8. Next"],
    expected: ["A", "B", "7. Stem", "8. Next"],
    term: "Next",
  },
])("flags skipped choices at the page edge in $native", ({ native, reading, expected, term }) => {
  const { document, understanding } = readPage(native, { newlyRecoveredText: reading });
  expect(checkOutputs(document, term).split("\n")).toEqual(expected);
  expect(understanding.readiness).toMatchObject({
    state: "ready",
    reasons: [
      { code: "order", severity: "note", message: expect.stringContaining("reading order") },
    ],
  });
});

it.each([
  { margin: ["1"], secondPage: [] },
  { margin: ["Repeated footer", "1"], secondPage: ["8. Next", "Repeated footer", "2"] },
])(
  "keeps recovered choices ahead of $margin without an order warning",
  ({ margin, secondPage }) => {
    const { document, understanding, doc } = readPage(
      ["7. Stem", ...margin],
      { newlyRecoveredText: ["7. Stem", "C"] },
      "digital",
      secondPage,
    );
    const firstFooter = document.segments.findIndex((s) => s.id === doc.segments[1]!.id);
    const recovered = document.ingestion!.segmentEvidence.findIndex(
      (e) => e.kind === "text" && e.recoveredText === "C",
    );
    expect(recovered).toBeGreaterThan(0);
    expect(recovered).toBeLessThan(firstFooter);
    expect(checkOutputs(document, "Stem").split("\n")).toEqual([
      "7. Stem",
      "C",
      ...secondPage.slice(0, 1),
    ]);
    expect(understanding.readiness).toEqual({ state: "ready", reasons: [] });
  },
);

it("keeps a recovered line after skipped choices and before the repeated footer", () => {
  const { document, understanding, doc } = readPage(
    ["7. Stem", "A", "B", "Repeated footer", "1"],
    { newlyRecoveredText: ["7. Stem", "C"] },
    "digital",
    ["8. Next", "Repeated footer", "2"],
  );
  expect(checkOutputs(document, "Stem").split("\n")).toEqual(["7. Stem", "A", "B", "C", "8. Next"]);
  const footer = document.segments.findIndex((s) => s.id === doc.segments[3]!.id);
  expect(document.ingestion!.segmentEvidence[footer - 1]).toMatchObject({ recoveredText: "C" });
  expect(understanding.readiness).toMatchObject({
    state: "ready",
    reasons: [{ code: "order", severity: "note" }],
  });
});

it("ignores a repeated byline before the first native match", () => {
  const { document, understanding } = readPage(
    ["Prepared by faculty", "A. Mercury"],
    { newlyRecoveredText: ["7. Stem", "A. Mercury"] },
    "digital",
    ["Prepared by faculty", "8. Next"],
  );
  expect(checkOutputs(document, "Stem").split("\n")).toEqual(["7. Stem", "A. Mercury", "8. Next"]);
  expect(understanding.readiness).toEqual({ state: "ready", reasons: [] });
});

it("puts a recovered choice after skipped native choices and flags the gap", () => {
  const stem = "17. Choose a planet";
  const next = "18. Choose a star";
  const { document, understanding } = readPage([stem, "A. Mars", "B. Venus", next], {
    newlyRecoveredText: [stem, "C. Jupiter", next],
  });
  expect(checkOutputs(document, "planet").split("\n")).toEqual([
    stem,
    "A. Mars",
    "B. Venus",
    "C. Jupiter",
    next,
  ]);
  expect(understanding.readiness).toMatchObject({
    state: "ready",
    reasons: [
      { code: "order", severity: "note", message: expect.stringContaining("reading order") },
    ],
  });
});

const notes = [
  "Harbour pilots",
  "The boat sends its length to the",
  "pilot, who checks the dock list.",
  "Small boat",
  "A reservation ends with its limit.",
];
const paragraph = "The boat sends its length to the pilot, who checks the dock list.";

it("suppresses a wrapped paragraph once at upload time and keeps recovered text anchored in place", () => {
  const { result, document, understanding } = readPage(
    notes,
    { newlyRecoveredText: [notes[0]!, paragraph, "Arrow label", notes[3]!, notes[4]!] },
    "digital",
  );
  expect(result.suppressedDuplicateTextCount).toBe(1);
  expect(
    document.ingestion!.segmentEvidence.filter(
      (ev) => ev.origin === "ai" && ev.kind === "text" && ev.recoveredText === paragraph,
    ),
  ).toHaveLength(0);
  expect(checkOutputs(document, "boat").split("\n")).toEqual([
    notes[0],
    notes[1],
    notes[2],
    "Arrow label",
    notes[3],
    notes[4],
  ]);
  expect(understanding.readiness).toEqual({ state: "ready", reasons: [] });

  // Also verify recovered text immediately before the wrapped paragraph stays anchored before it.
  const before = readPage(
    notes,
    { newlyRecoveredText: [notes[0]!, "Box heading", paragraph, notes[3]!, notes[4]!] },
    "digital",
  );
  expect(before.result.suppressedDuplicateTextCount).toBe(1);
  expect(checkOutputs(before.document, "boat").split("\n")).toEqual([
    notes[0],
    "Box heading",
    notes[1],
    notes[2],
    notes[3],
    notes[4],
  ]);
  expect(before.understanding.readiness).toEqual({ state: "ready", reasons: [] });
});

it("marks a crop holding only a wrapped native paragraph as benign without repeating it", async () => {
  const content = buildSyntheticPdf([
    {
      width: 600,
      height: 800,
      operations: [
        pdfRectOp({ x: 40, y: 580, width: 320, height: 110, strokeRgb: [0, 0, 0] }),
        pdfTextOp("Harbour pilots", 50, 730, 14),
        pdfTextOp("The boat sends its length to the", 55, 650, 12),
        pdfTextOp("pilot, who checks the dock list.", 55, 632, 12),
        pdfTextOp("A reservation ends with its limit.", 50, 520, 12),
      ],
    },
  ]);
  const { document: nativeDocument } = await extractNativePdfDocument({
    fileName: "boxed-notes.pdf",
    content,
  });
  const ingestion = nativeDocument.ingestion!;
  expect(ingestion.unresolvedVisuals).toHaveLength(1);
  const visual = ingestion.unresolvedVisuals[0]!;
  const prov = visual.provenance;
  if (prov.kind !== "pdf" || !prov.regionId) throw new Error("Expected PDF region visual");
  const asset = makeVisualAsset(prov);
  ingestion.visualAssets.push(asset);
  visual.visualAssetIds = [asset.id];
  const jobId = randomUUID();
  const target: VerifiedVisualTargetDescriptor = {
    jobId,
    prospectiveSourceId: nativeDocument.id,
    unresolvedVisualId: visual.id,
    regionId: prov.regionId,
    visualAsset: asset,
    expectedProvenance: prov,
  };
  const result = normalizeHybridPdfDocument({
    nativeDocument,
    pdfPages: digitalPage,
    jobId,
    targetResults: [
      {
        kind: "observation",
        target,
        provenance: makeVisionProvenance(target),
        observation: makeBaseObservation(target.regionId, {
          contentClassification: "mixed-visual",
          newlyRecoveredText: [paragraph],
        }),
      },
    ],
  });
  expect(result.suppressedDuplicateTextCount).toBe(1);
  expect(result.document.ingestion!.segmentEvidence.filter((e) => e.origin === "ai")).toHaveLength(
    0,
  );
  expect(result.document.ingestion!.unresolvedVisuals[0]?.explanation).toMatch(
    /^No reading needed\./,
  );
  expect(checkOutputs(result.document, "boat").split("\n")).toEqual([
    "Harbour pilots",
    "The boat sends its length to the",
    "pilot, who checks the dock list.",
    "A reservation ends with its limit.",
  ]);
  expect(buildSourceUnderstanding(result.document).readiness).toEqual({
    state: "ready",
    reasons: [],
  });
});

it("suppresses table header and row cells echoed cell by cell without dropping real repeats", () => {
  const native = ["Waiting times", "Slice (ms) Average wait (ms)", "5", "22"];
  const { result, document, understanding } = readPage(
    native,
    {
      newlyRecoveredText: [
        "Waiting times",
        "Slice (ms)",
        "Average wait (ms)",
        "Units note",
        "5",
        "22",
      ],
    },
    "digital",
  );
  expect(result.suppressedDuplicateTextCount).toBe(2);
  expect(checkOutputs(document, "Waiting").split("\n")).toEqual([
    "Waiting times",
    "Slice (ms) Average wait (ms)",
    "Units note",
    "5",
    "22",
  ]);
  expect(understanding.readiness).toEqual({ state: "ready", reasons: [] });

  // Structured table rows echoed cell-by-cell are suppressed one-to-one, keeping extra copies.
  const { doc, jobId, target } = buildNativeMixedDoc();
  const structured = normalizeHybridPdfDocument({
    nativeDocument: doc,
    pdfPages: digitalPage,
    jobId,
    targetResults: [
      {
        kind: "observation",
        target,
        provenance: makeVisionProvenance(target),
        observation: makeBaseObservation(target.regionId, {
          contentClassification: "table",
          tables: [
            {
              caption: null,
              headers: ["Header A", "Header B", "Header C"],
              rows: [
                [
                  { displayText: "10", status: "present" },
                  { displayText: "20", status: "present" },
                  { displayText: "30", status: "present" },
                ],
              ],
            },
          ],
          newlyRecoveredText: [
            "Header A",
            "Header B",
            "Header C",
            "10",
            "20",
            "30",
            "Header A",
            "Header B",
            "Header C",
            "Table footnote",
          ],
        }),
      },
    ],
  });
  expect(structured.suppressedDuplicateTextCount).toBe(6);
  const aiTexts = structured.document
    .ingestion!.segmentEvidence.filter((e) => e.origin === "ai" && e.kind === "text")
    .map((e) => (e.kind === "text" ? e.recoveredText : ""));
  expect(aiTexts).toEqual(["Header A", "Header B", "Header C", "Table footnote"]);
});

it("keeps real repeats across two columns, disjoint crops, tables, code, and lists", () => {
  // 1. Both occurrences in native (wrapped in col 1, single line in col 2).
  const bothNative = readPage(
    ["Record the", "temperature.", "Record the temperature."],
    { newlyRecoveredText: ["Record the temperature.", "Record the temperature."] },
    "digital",
    [],
    [
      { x0: 0.1, x1: 0.3, y0: 0.2, y1: 0.22 },
      { x0: 0.1, x1: 0.3, y0: 0.23, y1: 0.25 },
      { x0: 0.6, x1: 0.9, y0: 0.2, y1: 0.22 },
    ],
  );
  expect(bothNative.result.suppressedDuplicateTextCount).toBe(1);
  expect(bothNative.text.split("\n")).toEqual([
    "Record the",
    "temperature.",
    "Record the temperature.",
  ]);
  expect(bothNative.understanding.readiness).toEqual({ state: "ready", reasons: [] });

  // 2. One wrapped occurrence in native, second identical occurrence only in raster image.
  const oneNativeOneRaster = readPage(
    ["Record the", "temperature.", "Closing line"],
    {
      newlyRecoveredText: [
        "Record the temperature.",
        "Middle diagram label",
        "Record the temperature.",
        "Closing line",
      ],
    },
    "digital",
    [],
    [
      { x0: 0.1, x1: 0.3, y0: 0.2, y1: 0.22 },
      { x0: 0.1, x1: 0.3, y0: 0.23, y1: 0.25 },
      { x0: 0.1, x1: 0.3, y0: 0.5, y1: 0.52 },
    ],
  );
  expect(oneNativeOneRaster.result.suppressedDuplicateTextCount).toBe(1);
  expect(checkOutputs(oneNativeOneRaster.document, "temperature").split("\n")).toEqual([
    "Record the",
    "temperature.",
    "Middle diagram label",
    "Record the temperature.",
    "Closing line",
  ]);
  expect(oneNativeOneRaster.understanding.readiness).toEqual({ state: "ready", reasons: [] });

  // 3. Disjoint crop in column 2 does not suppress against column 1 native wrapped paragraph.
  const disjointCrop = readPage(
    ["Record the", "temperature."],
    { newlyRecoveredText: ["Record the temperature."] },
    "digital",
    [],
    [
      { x0: 0.1, x1: 0.3, y0: 0.2, y1: 0.22 },
      { x0: 0.1, x1: 0.3, y0: 0.23, y1: 0.25 },
    ],
    { x0: 0.6, x1: 0.9, y0: 0.18, y1: 0.3 },
  );
  expect(disjointCrop.result.suppressedDuplicateTextCount).toBe(0);
  expect(checkOutputs(disjointCrop.document, "temperature").split("\n")).toEqual([
    "Record the",
    "temperature.",
    "Record the temperature.",
  ]);

  // 4. Repeated table row cells: one native row + second identical row only in image.
  const repeatedTableRow = readPage(
    ["Pass Fail"],
    { newlyRecoveredText: ["Pass", "Fail", "Pass", "Fail"] },
    "digital",
  );
  expect(repeatedTableRow.result.suppressedDuplicateTextCount).toBe(2);
  expect(checkOutputs(repeatedTableRow.document, "Pass").split("\n")).toEqual([
    "Pass Fail",
    "Pass",
    "Fail",
  ]);

  // 5. Repeated code lines and list entries stay duplicated.
  const repeatedCode = readPage(
    ["if (ready) {", "return 0; }", "return 0;"],
    {
      newlyRecoveredText: ["if (ready) { return 0; }", "if (ready) { return 0; }", "return 0;"],
    },
    "digital",
  );
  expect(repeatedCode.result.suppressedDuplicateTextCount).toBe(1);
  expect(checkOutputs(repeatedCode.document, "ready").split("\n")).toEqual([
    "if (ready) {",
    "return 0; }",
    "if (ready) { return 0; }",
    "return 0;",
  ]);

  const repeatedList = readPage(
    ["- Reset the gauge", "before each trial", "- Inspect seal", "- Inspect seal"],
    {
      newlyRecoveredText: [
        "- Reset the gauge before each trial",
        "- Reset the gauge before each trial",
        "- Inspect seal",
        "- Inspect seal",
      ],
    },
    "digital",
  );
  expect(repeatedList.result.suppressedDuplicateTextCount).toBe(1);
  expect(checkOutputs(repeatedList.document, "gauge").split("\n")).toEqual([
    "- Reset the gauge",
    "before each trial",
    "- Reset the gauge before each trial",
    "- Inspect seal",
    "- Inspect seal",
  ]);
});

it("does not join native lines across columns or large vertical gaps", () => {
  const acrossColumns = readPage(
    ["Record the", "temperature.", "Rinse the probe."],
    { newlyRecoveredText: ["Record the temperature.", "Rinse the probe."] },
    "digital",
    [],
    [
      { x0: 0.1, x1: 0.3, y0: 0.2, y1: 0.22 },
      { x0: 0.6, x1: 0.8, y0: 0.23, y1: 0.25 },
      { x0: 0.1, x1: 0.3, y0: 0.3, y1: 0.32 },
    ],
  );
  expect(acrossColumns.result.suppressedDuplicateTextCount).toBe(0);
  expect(acrossColumns.understanding.readiness.reasons).toMatchObject([{ code: "order" }]);

  const acrossVerticalGap = readPage(
    ["Record the", "temperature."],
    { newlyRecoveredText: ["Record the temperature."] },
    "digital",
    [],
    [
      { x0: 0.1, x1: 0.3, y0: 0.1, y1: 0.12 },
      { x0: 0.1, x1: 0.3, y0: 0.45, y1: 0.47 },
    ],
  );
  expect(acrossVerticalGap.result.suppressedDuplicateTextCount).toBe(0);
  expect(acrossVerticalGap.text).toContain("Record the temperature.");
});

it.each([
  paragraph.replace("length", "width"),
  paragraph.replace("boat", "Boat"),
  paragraph + " It then replies.",
  paragraph.replace("The boat sends", "The boat always sends"),
])("never drops text that is only similar to a wrapped paragraph: %s", (similar) => {
  const { result, text, understanding } = readPage(
    notes,
    { newlyRecoveredText: [notes[0]!, similar, ...notes.slice(3)] },
    "digital",
  );
  expect(result.suppressedDuplicateTextCount).toBe(0);
  expect(text).toContain(similar);
  expect(text).toContain(notes[1]);
  expect(understanding.readiness.reasons).toMatchObject([{ code: "order" }]);
});

it("never drops distinct values or prefix-similar lines", () => {
  const { result, text } = readPage(
    ["Rate =", "5", "Step 1:", "Init"],
    { newlyRecoveredText: ["Rate = 6", "Step 1: Init cache"] },
    "digital",
  );
  expect(result.suppressedDuplicateTextCount).toBe(0);
  expect(text).toContain("Rate = 6");
  expect(text).toContain("Step 1: Init cache");
});

it.each([
  ["full reading", ["Step 1", "Check valve", "Step 1", "Open gate"]],
  ["first column label omitted", ["Check valve", "Step 1", "Open gate"]],
  ["first column wrapped", ["Step 1 Check valve", "Step 1", "Open gate"]],
  ["second column with recovered label", ["Step 1", "Diagram note", "Open gate"]],
])(
  "does not flag a correctly ordered two-column page with repeated words (%s)",
  (_, newlyRecoveredText) => {
    const native = ["Step 1", "Check valve", "Step 1", "Open gate"];
    const boxes: SourceNormalizedBoundingBox[] = [
      { x0: 0.1, x1: 0.35, y0: 0.2, y1: 0.22 },
      { x0: 0.1, x1: 0.35, y0: 0.23, y1: 0.25 },
      { x0: 0.6, x1: 0.85, y0: 0.2, y1: 0.22 },
      { x0: 0.6, x1: 0.85, y0: 0.23, y1: 0.25 },
    ];
    const { document, understanding } = readPage(
      native,
      { newlyRecoveredText: [...newlyRecoveredText] },
      "digital",
      [],
      boxes,
    );
    expect(understanding.readiness).toEqual({ state: "ready", reasons: [] });
    if (newlyRecoveredText.includes("Diagram note")) {
      expect(checkOutputs(document, "Diagram note").split("\n")).toEqual([
        "Step 1",
        "Check valve",
        "Step 1",
        "Diagram note",
        "Open gate",
      ]);
    }
  },
);

it.each([
  ["before", ["Measure the distance.", "Start motor", "Add fuel"]],
  ["around", ["Start motor", "Measure the distance.", "Add fuel"]],
  ["without", ["Start motor", "Add fuel"]],
])("flags lines read in another order %s a wrapped paragraph", (_, newlyRecoveredText) => {
  const native = ["Measure the", "distance.", "Add fuel", "Start motor"];
  const { document, understanding } = readPage(native, { newlyRecoveredText }, "digital");
  expect(checkOutputs(document, "Measure").split("\n")).toEqual(native);
  expect(understanding.readiness.reasons).toMatchObject([{ code: "order", severity: "note" }]);
});

it("still flags a page when the reading puts a wrapped paragraph elsewhere", () => {
  const { document, understanding } = readPage(
    notes,
    { newlyRecoveredText: [notes[0]!, notes[3]!, paragraph, notes[4]!] },
    "digital",
  );
  expect(checkOutputs(document, "boat").split("\n")).toEqual(notes);
  expect(understanding.readiness).toEqual({
    state: "ready",
    reasons: [
      {
        code: "order",
        severity: "note",
        message: "Some text may be out of order. Check the reading order.",
        location: { unit: "page", numbers: [1] },
      },
    ],
  });
});

it("flags a real reversal on a two-column page with repeated words", () => {
  const native = ["Step 1", "Check valve", "Step 1", "Open gate"];
  const { understanding } = readPage(
    native,
    { newlyRecoveredText: ["Step 1", "Open gate", "Step 1", "Check valve"] },
    "digital",
  );
  expect(understanding.readiness.reasons).toMatchObject([{ code: "order", severity: "note" }]);
});

it.each([
  ["dropped periods", ["Add fuel.", "Start motor."], ["Start motor", "Add fuel"]],
  [
    "quotes and dashes",
    ["(1) Check the pilot's log — first.", "(2) Close the dock gate."],
    ["2. Close the dock gate", "1. Check the pilot’s log - first"],
  ],
  [
    "wrapped paragraph with punctuation change",
    ["Measure the", "distance.", "Add fuel:", "Start motor!"],
    ["Start motor", "Measure the distance", "Add fuel"],
  ],
])(
  "flags a real reading-order reversal even when only punctuation differs (%s)",
  (_, native, ai) => {
    const { understanding } = readPage(native, { newlyRecoveredText: ai }, "digital");
    expect(understanding.readiness.reasons).toMatchObject([{ code: "order", severity: "note" }]);
  },
);

const box = (x0: number, x1: number, y0: number): SourceNormalizedBoundingBox => ({
  x0,
  x1,
  y0,
  y1: y0 + 0.02,
});

it.each([
  [["Pass Fail"], ["Pass Fail", "Pass", "Fail"], ["Pass Fail", "Pass", "Fail"]],
  [["Pass Fail"], ["Pass", "Fail", "Pass Fail"], ["Pass Fail", "Pass", "Fail"]],
  [["Pass Fail"], ["PASS FAIL", "Pass", "Fail"], ["Pass Fail", "Pass", "Fail"]],
  [
    ["Results", "Pass Fail"],
    ["Pass Fail", "Results", "Pass", "Fail"],
    ["Results", "Pass Fail", "Pass", "Fail"],
  ],
  [
    ["Record the", "temperature."],
    ["Record the temperature.", "Record the", "temperature."],
    ["Record the", "temperature.", "Record the temperature."],
  ],
])("keeps the second occurrence when %j is read as %j", (native, newlyRecoveredText, expected) => {
  const { result, text } = readPage(native, { newlyRecoveredText }, "digital");
  expect(result.suppressedDuplicateTextCount).toBe(0);
  expect(text.split("\n").sort()).toEqual([...expected].sort());
});

it("still suppresses a split echo when the page prints both occurrences", () => {
  const { result, text } = readPage(
    ["Pass Fail", "Pass Fail"],
    { newlyRecoveredText: ["Pass Fail", "Pass", "Fail"] },
    "digital",
  );
  expect(result.suppressedDuplicateTextCount).toBe(2);
  expect(text.split("\n")).toEqual(["Pass Fail", "Pass Fail"]);
});

it.each([
  ["header", ["Pass", "Fail"], [["1", "2"]], ["Pass Fail", "Pass", "Fail"], ["Pass", "Fail"]],
  ["data row", ["1", "2"], [["Pass", "Fail"]], ["Pass Fail", "Pass", "Fail"], ["Pass", "Fail"]],
  ["two equal rows", ["Pass", "Fail"], [["Pass", "Fail"]], ["Pass Fail", "Pass", "Fail"], []],
])(
  "lets each structured table row suppress one echo at most (%s)",
  (_, headers, rows, newlyRecoveredText, expected) => {
    const { document } = readPage([], {
      tables: [
        {
          caption: null,
          headers,
          rows: rows.map((row) =>
            row.map((displayText) => ({ displayText, status: "present" as const })),
          ),
        },
      ],
      newlyRecoveredText,
    });
    expect(
      document.ingestion!.segmentEvidence.flatMap((e) =>
        e.origin === "ai" && e.kind === "text" ? [e.recoveredText] : [],
      ),
    ).toEqual(expected);
  },
);

it("does not join lines from columns that graze each other", () => {
  const native = ["Record the", "temperature."];
  const reading = { newlyRecoveredText: ["Record the temperature."] };
  const grazing = readPage(
    native,
    reading,
    "digital",
    [],
    [box(0.1, 0.502, 0.2), box(0.5, 0.9, 0.23)],
  );
  expect(grazing.result.suppressedDuplicateTextCount).toBe(0);
  expect(grazing.text.split("\n")).toContain("Record the temperature.");

  // A short last line still belongs to the column above it.
  const wrapped = readPage(
    native,
    reading,
    "digital",
    [],
    [box(0.1, 0.502, 0.2), box(0.1, 0.16, 0.23)],
  );
  expect(wrapped.result.suppressedDuplicateTextCount).toBe(1);
});

it("does not flag an ordered page when the other column holds a wrapped copy of a line", () => {
  const native = ["Check valve and seal", "Open hatch", "Check", "valve", "and", "seal"];
  const { document, understanding } = readPage(
    native,
    { newlyRecoveredText: ["Check valve and seal", "Open hatch"] },
    "digital",
    [],
    [
      box(0.1, 0.4, 0.2),
      box(0.1, 0.4, 0.23),
      box(0.6, 0.8, 0.2),
      box(0.6, 0.8, 0.23),
      box(0.6, 0.8, 0.26),
      box(0.6, 0.8, 0.29),
    ],
  );
  expect(checkOutputs(document, "hatch").split("\n")).toEqual(native);
  expect(understanding.readiness).toEqual({ state: "ready", reasons: [] });
});

it.each(["", "\t\n"])("ignores blank entry %j when placing and ordering lines", (blank) => {
  const anchored = readPage(
    ["Pass Fail"],
    { newlyRecoveredText: ["Chart label", "Pass", blank, "Fail"] },
    "digital",
  );
  expect(anchored.result.suppressedDuplicateTextCount).toBe(2);
  expect(anchored.text.split("\n")).toEqual(["Chart label", "Pass Fail"]);
  expect(anchored.understanding.readiness).toEqual({ state: "ready", reasons: [] });

  const reversed = readPage(
    ["Pass Fail", "Closing line"],
    { newlyRecoveredText: ["Closing line", "Pass", blank, "Fail"] },
    "digital",
  );
  expect(reversed.text.split("\n")).toEqual(["Pass Fail", "Closing line"]);
  expect(reversed.understanding.readiness.reasons).toMatchObject([
    { code: "order", severity: "note" },
  ]);
});

it("flags a reversal when only digit grouping differs and never drops the variant", () => {
  const native = ["Add 1,000", "litres of water.", "Start motor."];
  const reversed = readPage(
    native,
    { newlyRecoveredText: ["Start motor", "Add 1000 litres of water"] },
    "digital",
  );
  expect(reversed.understanding.readiness.reasons).toMatchObject([
    { code: "order", severity: "note" },
  ]);

  const strict = readPage(
    native.slice(0, 2),
    { newlyRecoveredText: ["Add 1000 litres of water."] },
    "digital",
  );
  expect(strict.result.suppressedDuplicateTextCount).toBe(0);
  expect(strict.text).toContain("Add 1000 litres of water.");
});

function readRepetitivePage(native: string[], lines: string[], readings: number) {
  const { doc, jobId } = buildNativeMixedDoc();
  const provenance = makePageProvenance(1);
  doc.segments = native.map((text) => ({
    id: randomUUID(),
    text,
    locator: { kind: "pdf-page", pageNumber: 1 },
  }));
  doc.ingestion!.segmentEvidence = doc.segments.map(({ id }) => ({
    kind: "text",
    origin: "native",
    segmentId: id,
    provenance,
  }));
  const template = doc.ingestion!.unresolvedVisuals[0]!;
  const targets = Array.from({ length: readings }, (_, i): VerifiedVisualTargetDescriptor => {
    const regionId = "crop-" + i;
    const expectedProvenance = makeRegionProvenance(1, regionId, { x0: 0, y0: 0, x1: 1, y1: 1 });
    return {
      jobId,
      prospectiveSourceId: doc.id,
      unresolvedVisualId: randomUUID(),
      regionId,
      visualAsset: makeVisualAsset(expectedProvenance),
      expectedProvenance,
    };
  });
  doc.ingestion!.visualAssets = targets.map((target) => target.visualAsset);
  doc.ingestion!.unresolvedVisuals = targets.map((target) => ({
    ...template,
    id: target.unresolvedVisualId,
    provenance: target.expectedProvenance,
    visualAssetIds: [target.visualAsset.id],
  }));
  const input = {
    nativeDocument: doc,
    pdfPages: digitalPage,
    jobId,
    targetResults: targets.map((target) => ({
      kind: "observation" as const,
      target,
      provenance: makeVisionProvenance(target),
      observation: makeBaseObservation(target.regionId, { newlyRecoveredText: lines }),
    })),
  };
  const started = performance.now();
  const { document } = normalizeHybridPdfDocument(input);
  return { document, elapsed: performance.now() - started };
}

it("keeps alignment bounded when a page repeats one line hundreds of times", () => {
  const native = Array.from({ length: 400 }, () => "A");
  // Compare with the same volume of text that never aligns, so slow machines do not fail this.
  const overhead = (line: string, unrelated: string, readings: number) => {
    const [cost, baseline] = [line, unrelated].map((text) =>
      Math.min(
        ...[1, 2, 3].map(
          () =>
            readRepetitivePage(
              native,
              Array.from({ length: 50 }, () => text),
              readings,
            ).elapsed,
        ),
      ),
    );
    return cost! - baseline!;
  };
  expect(overhead("A", "B", 40)).toBeLessThan(150);
  // Every native start nearly matches a long line that fails only on its last word.
  const nearMiss = "A ".repeat(50) + "B";
  expect(overhead(nearMiss, "B" + nearMiss, 4)).toBeLessThan(1000);
});

it("keeps order checks accurate on a page too repetitive to compare exhaustively", () => {
  const zeros = Array.from({ length: 60 }, () => "0");
  const ordered = ["Trial one", ...zeros, "Trial two", ...zeros, "Closing line"];
  const complete = readPage(ordered, { newlyRecoveredText: ordered }, "digital");
  expect(complete.understanding.readiness).toEqual({ state: "ready", reasons: [] });

  // Omitting zeros from the first block must not pull later zeros out of order.
  const partial = readPage(
    ordered,
    { newlyRecoveredText: ["Trial one", ...zeros.slice(5), "Trial two", ...zeros, "Closing line"] },
    "digital",
  );
  expect(partial.understanding.readiness).toEqual({ state: "ready", reasons: [] });

  const reversed = readPage(
    ordered,
    { newlyRecoveredText: ["Trial two", ...zeros, "Trial one", ...zeros, "Closing line"] },
    "digital",
  );
  expect(reversed.understanding.readiness.reasons).toMatchObject([
    { code: "order", severity: "note" },
  ]);
});

it("does not suppress AI recovery against native OCR that will be discarded on a marked scan", () => {
  const { result, document, understanding } = readPage(
    ["The boat sends its length to the", "pilot, who checks the dock list."],
    {
      handwrittenText: ["Student margin note"],
      newlyRecoveredText: [paragraph],
    },
    "scan",
  );
  expect(result.suppressedDuplicateTextCount).toBe(0);
  expect(checkOutputs(document, "boat", ["margin"]).split("\n")).toEqual([paragraph]);
  expect(understanding.readiness).toMatchObject({
    state: "ready",
    reasons: [{ code: "handwriting", severity: "note" }],
  });
});

it("asks for the order of a page to be checked when recovered text has no clear place", () => {
  const { understanding } = readPage(notes, {
    newlyRecoveredText: [notes[0]!, "Boats queue by size.", notes[4]!],
  });
  expect(understanding.readiness).toEqual({
    state: "ready",
    reasons: [
      {
        code: "order",
        severity: "note",
        message: "Some text may be out of order. Check the reading order.",
        location: { unit: "page", numbers: [1] },
      },
    ],
  });
});

it("rewords the order warning of a source saved earlier", () => {
  const { document } = readPage(notes, { newlyRecoveredText: notes });
  document.warnings.push({
    code: "LAYOUT_UNCERTAIN",
    message: "The questions may be mixed up. Check their reading order.",
    locator: { kind: "pdf-page", pageNumber: 1 },
  });
  expect(buildSourceUnderstanding(document).readiness.reasons).toMatchObject([
    { code: "order", message: "Some text may be out of order. Check the reading order." },
  ]);
});

it.each(["(17)", "17:", "17)", "Q17", "Question 17"])(
  "repairs columns starting with %s",
  (label) => {
    const left = [label + " Choose a colour", "A. Red", "B. Green"];
    const right = [label.replace("17", "18") + " Choose a shape", "A. Circle", "B. Square"];
    const rows = left.flatMap((line, i) => [line, right[i]!]);
    const reading = [...left, "C. Blue", ...right];
    const { document, understanding } = readPage(rows, { newlyRecoveredText: reading });
    expect(checkOutputs(document, "colour").split("\n")).toEqual(reading);
    expect(understanding.readiness.state).toBe("ready");
  },
);

it("only repairs interleaved choices with complete, rising visual evidence", () => {
  const left = ["17. Choose a colour", "A. Red", "B. Green"];
  const right = ["18. Choose a shape", "A. Circle", "B. Square"];
  const rows = left.flatMap((line, i) => [line, right[i]!]);
  for (const reading of [
    [...right, ...left],
    [...left, right[0]!],
  ]) {
    const { document, understanding } = readPage(rows, { newlyRecoveredText: reading });
    expect(checkOutputs(document, "colour").split("\n")).toEqual(rows);
    expect(understanding.readiness).toMatchObject({
      state: "ready",
      reasons: [{ code: "order", severity: "note" }],
    });
  }
  const repaired = readPage(rows, { newlyRecoveredText: [...left, ...right] });
  expect(checkOutputs(repaired.document, "colour").split("\n")).toEqual([...left, ...right]);
});

it("keeps a native numeric choice equal to the page number after suppressing visual echoes", () => {
  const lines = ["Choose the median", "1", "2", "4", "6"];
  const { document } = readPage(lines, { newlyRecoveredText: lines });
  expect(checkOutputs(document, "median").split("\n")).toEqual(lines);
});

it("uses separate box readings to repair row-major native PDF text in generation", async () => {
  const left = ["17. Define entropy", "in thermodynamics.", "[3 marks]"];
  const right = ["18. Define current", "in a conductor.", "[5 marks]"];
  const rows = left.flatMap((line, i) => [line, right[i]!]);
  const content = buildSyntheticPdf([
    {
      width: 600,
      height: 800,
      operations: [
        ...[30, 320].map((x) =>
          pdfRectOp({ x, y: 600, width: 250, height: 140, strokeRgb: [0, 0, 0] }),
        ),
        ...rows.map((line, i) =>
          pdfTextOp(line, i % 2 ? 330 : 40, 700 - 30 * Math.floor(i / 2), 12),
        ),
      ],
    },
  ]);
  const { document: nativeDocument } = await extractNativePdfDocument({
    fileName: "boxes.pdf",
    content,
  });
  expect(nativeDocument.segments.map((s) => s.text)).toEqual(rows);
  const jobId = randomUUID();
  const ingestion = nativeDocument.ingestion!;
  expect(ingestion.unresolvedVisuals).toHaveLength(2);
  const targetResults = ingestion.unresolvedVisuals.map((visual, index) => {
    const p = visual.provenance;
    if (p.kind !== "pdf" || !p.regionId) throw new Error("Expected a box");
    const asset = makeVisualAsset(p);
    ingestion.visualAssets.push(asset);
    visual.visualAssetIds = [asset.id];
    const target = {
      jobId,
      prospectiveSourceId: nativeDocument.id,
      unresolvedVisualId: visual.id,
      regionId: p.regionId,
      visualAsset: asset,
      expectedProvenance: p,
    };
    return {
      kind: "observation" as const,
      target,
      provenance: makeVisionProvenance(target),
      observation: makeBaseObservation(target.regionId, {
        newlyRecoveredText: index ? right : left,
        handwrittenText: index ? [left[0]!] : [],
      }),
    };
  });
  const { document } = normalizeHybridPdfDocument({
    nativeDocument,
    pdfPages: digitalPage,
    jobId,
    targetResults: targetResults.reverse(),
  });
  expect(checkOutputs(document, "entropy").split("\n")).toEqual([...left, ...right]);
  expect(buildSourceUnderstanding(document).readiness.reasons).toContainEqual(
    expect.objectContaining({ code: "handwriting", severity: "gap" }),
  );
});

it("uses a full-page reading to group interleaved native questions without losing citations", () => {
  const left = ["17. Define entropy", "in thermodynamics", "A. Disorder", "[3 marks]"];
  const right = ["18. Define current", "in a conductor", "A. Charge flow", "[5 marks]"];
  const order = [...left, ...right];
  const { doc, document, text } = readPage(
    left.flatMap((line, i) => [line, right[i]!]),
    { newlyRecoveredText: order },
  );
  expect(text.split("\n")).toEqual(order);
  expect(document.segments.filter((s) => doc.segments.some((n) => n.id === s.id))).toEqual(
    order.map((line) => doc.segments.find((s) => s.text === line)),
  );
});

it("places structured equations at their printed positions between questions", () => {
  const equations = ["x+2=7", "y-3=6"];
  const lines = ["17. Solve for x", equations[0]!, "18. Solve for y", equations[1]!];
  const { text, document } = readPage([], {
    newlyRecoveredText: lines,
    mathematicalExpressions: equations.map((displayText) => ({
      displayText,
      latex: displayText,
      isApproximated: false,
      uncertain: false,
      notes: null,
    })),
  });
  expect(text.split("\n")).toEqual(lines);
  expect(document.ingestion!.segmentEvidence.map((e) => e.kind)).toEqual([
    "text",
    "equation",
    "text",
    "equation",
  ]);
});

it("keeps separate numeric choices, even when one equals the page number", () => {
  const lines = [
    "17. Select the median",
    "1",
    "2",
    "3",
    "4",
    "18. Select the mean",
    "3",
    "4",
    "5",
    "1",
  ];
  expect(readPage([], { newlyRecoveredText: lines }).text.split("\n")).toEqual(lines);
});

it("keeps printed numeric choices even if all were copied by hand", () => {
  const choices = ["1", "2", "3", "4", "5"];
  const lines = ["Choose the median", ...choices];
  const { document, understanding } = readPage([], {
    newlyRecoveredText: lines,
    handwrittenText: choices,
  });
  expect(checkOutputs(document, "median").split("\n")).toEqual(lines);
  expect(understanding.readiness).toMatchObject({
    state: "needs-check",
    reasons: [{ code: "handwriting", severity: "gap" }],
  });
});

it("recognises a handwriting-only page even when the scan has a watermark layer", () => {
  const { document, understanding } = readPage(["CamScanner"], {
    handwrittenText: ["Student notes"],
  });
  expect(document.segments).toEqual([]);
  expect(understanding.readiness.reasons.map((r) => r.code)).toEqual(["empty", "handwriting"]);
});

it("keeps handwriting out of OCR, visual text, equations, tables and downstream evidence", () => {
  const answer = "Purple rivers flow uphill";
  const { document, understanding } = readPage(["Name the river", answer], {
    handwrittenText: [answer],
    newlyRecoveredText: ["Name the river\n" + answer, "State its length"],
    tables: [
      {
        headers: ["River"],
        caption: null,
        rows: [
          [{ status: "present", displayText: answer }],
          [{ status: "present", displayText: "Printed data" }],
        ],
      },
    ],
    mathematicalExpressions: [
      { displayText: answer, latex: "x=4", isApproximated: false, uncertain: false, notes: null },
    ],
    chartObservations: [
      {
        chartType: "line",
        title: answer,
        axes: [],
        seriesLabels: [],
        observableTrends: [],
        approximatedValues: [],
        uncertain: false,
      },
    ],
  });
  const context = resolveSourceContext([{ documentId: document.id }], [document]);
  expect(context.ok).toBe(true);
  expect(document.ingestion!.auxiliaryContent[0]!.text).toBe(answer);
  const visible = JSON.stringify([
    document.segments,
    document.ingestion!.segmentEvidence,
    understanding,
    context,
  ]);
  expect(visible).not.toContain(answer);
  const packed = JSON.stringify(checkOutputs(document, "Printed", ["uphill"]));
  expect(packed).not.toContain("uphill");
  expect(packed).toContain("Printed data");
  expect(visible).toContain("Printed data");
  expect(visible).toContain("State its length");
});

it("keeps ambiguous short or repeated print and tells the lecturer to check it", () => {
  const label = "Select the correct answer";
  const { text, understanding } = readPage([], {
    handwrittenText: ["Yes"],
    newlyRecoveredText: ["Yes", "No", label, label],
  });
  expect(text.split("\n")).toEqual(["Yes", "No", label, label]);
  expect(understanding.readiness).toMatchObject({
    state: "needs-check",
    reasons: [{ code: "handwriting", severity: "gap" }],
  });
  expect(understanding.readiness.reasons[0]!.message).not.toContain("left out");
});

describe("handwriting that shares words with print", () => {
  const removed = expect.stringContaining("matching handwriting was left out");
  const overlap = expect.stringMatching(/^Some handwriting may still be included/);

  it.each([
    ["one identifier", ["renderViewport"], ["Question 1: Explain what renderViewport returns."]],
    ["a short stem", ["renderViewport"], ["Define renderViewport."]],
    [
      "two identifiers in one sentence",
      ["renderViewport", "projectMatrix"],
      ["Explain how renderViewport calls projectMatrix."],
    ],
    [
      "two identifiers after a label",
      ["renderViewport", "projectMatrix"],
      ["Functions: renderViewport, projectMatrix"],
    ],
    [
      "identifiers across wrapped lines",
      ["renderViewport", "projectMatrix"],
      ["Explain why renderViewport must run before", "projectMatrix when the window is resized."],
    ],
    [
      "a phrase split by a line break",
      ["projection matrix"],
      ["State the size of the projection", "matrix"],
    ],
    ["lettered choices", ["renderViewport"], ["A. renderViewport", "B. projectMatrix"]],
    ["a labelled term", ["renderViewport"], ["Answer: renderViewport"]],
    ["a phrase in a question", ["projection matrix"], ["Question 1: Define projection matrix"]],
    ["a definition label", ["projection matrix"], ["Define: projection matrix"]],
    ["a topic label", ["projection matrix"], ["Topic: projection matrix"]],
    ["a note label", ["projection matrix"], ["Note: projection matrix"]],
    ["a wrapped topic label", ["projection matrix"], ["Topic: projection", "matrix"]],
    ["an answer label", ["It scales the scene"], ["Answer: It scales the scene"]],
    [
      "printed prose after a margin label",
      ["renderViewport"],
      ["Margin: Explain renderViewport in graphics."],
    ],
    ["a long number", ["12345"], ["Convert 12345 to binary"]],
  ])("keeps printed lines containing %s", (_name, handwrittenText, lines) => {
    const filter = handwritingFilter(handwrittenText);
    expect(filter.keepLines(lines)).toEqual(lines.map(() => true));
    expect(filter.limitation).toEqual(overlap);
  });

  it.each([
    ["an exact term", ["renderViewport"], ["renderViewport"]],
    ["case and punctuation variants", ["renderViewport()"], ["- RENDERVIEWPORT."]],
    ["a sentence", ["It scales the scene."], ["it scales the scene"]],
    ["a labelled sentence", ["It scales the scene"], ["Margin: It scales the scene"]],
    ["a labelled term", ["renderViewport"], ["ANNOTATION：renderViewport"]],
    [
      "a labelled sentence that wraps",
      ["It scales the scene"],
      ["Margin note: It scales", "the", "scene"],
    ],
    [
      "a note wrapped at different words",
      ["It scales the scene", "to fit the window"],
      ["It scales", "the scene to fit", "the", "window"],
    ],
    ["part of a wrapped note", ["It scales the scene to fit"], ["scales the scene"]],
  ])("removes copies of %s", (_name, handwrittenText, copies) => {
    const filter = handwritingFilter(handwrittenText);
    expect(filter.keepLines(["Question 1", ...copies, "Question 2"])).toEqual([
      true,
      ...copies.map(() => false),
      true,
    ]);
    expect(filter.limitation).toEqual(removed);
  });

  it.each(["Oxbow-meanders", "Oxbow\nmeanders"])(
    "removes the labelled copy of %j from recovered text, cells and expressions",
    (note) => {
      const copy = "Margin: Oxbow meanders!";
      const raw = makeBaseObservation("region-1", {
        handwrittenText: [note],
        newlyRecoveredText: ["Printed prompt", copy],
        tables: [
          {
            headers: ["River"],
            caption: null,
            rows: [[{ status: "present", displayText: copy }]],
          },
        ],
        mathematicalExpressions: [
          { displayText: copy, latex: "x=4", isApproximated: false, uncertain: false, notes: null },
        ],
      });
      const { observation, limitation } = excludeHandwriting(raw, []);
      expect(observation.newlyRecoveredText).toEqual(["Printed prompt"]);
      expect(observation.tables[0]!.rows).toEqual([[{ status: "blank", displayText: "" }]]);
      expect(observation.mathematicalExpressions).toEqual([]);
      expect(limitation).toEqual(removed);
    },
  );

  it("removes a standalone answer below print that mentions it", () => {
    const filter = handwritingFilter(["renderViewport", "projectMatrix"]);
    expect(filter.keepLines(["Which function follows renderViewport", "projectMatrix"])).toEqual([
      true,
      false,
    ]);
  });

  it.each([["Yes"], ["42"]])("keeps the short note %j and warns about the overlap", (note) => {
    const filter = handwritingFilter([note]);
    expect(filter.keepLines([note, "Select " + note])).toEqual([true, true]);
    expect(filter.limitation).toEqual(overlap);
  });

  const stem = [
    "Question 1: Explain how renderViewport uses",
    "projectMatrix to scale a scene.",
    "Name one input of renderViewport.",
  ];
  const answer = "It scales every vertex";

  it("keeps native print on a mixed page and removes the handwritten lines", () => {
    const { doc, document, understanding } = readPage(
      [...stem, "renderViewport", "It scales", "every vertex"],
      { handwrittenText: ["renderViewport", "projectMatrix", answer] },
      "mixed",
    );
    expect(checkOutputs(document, "Question", ["scales every"]).split("\n")).toEqual(stem);
    expect(document.segments.map((s) => s.id)).toEqual(doc.segments.slice(0, 3).map((s) => s.id));
    expect(document.ingestion!.auxiliaryContent[0]).toMatchObject({ kind: "handwriting" });
    expect(understanding.readiness.state).toBe("needs-check");
  });

  const program = [
    "Question 2: Complete the handler below.",
    "if (clicked)",
    "resetView();",
    "drawBadge(row, col);",
    "The menu offers these commands.",
    "Crimson",
    "On/Off",
    "TintLevel",
    "WipeCanvas",
  ];

  it.each(["mixed", "annotated"] as const)(
    "keeps printed calls and labels on a %s page when notes only point at them",
    (layer) => {
      const { doc, document, result, text, understanding } = readPage(
        program,
        {
          handwrittenText: [
            "left button → resetView",
            "DrawBadge",
            "(row, col)",
            "① (beside Crimson)",
            "② (beside On/Off)",
            "③ (beside TintLevel)",
            "④ (beside WipeCanvas)",
          ],
          newlyRecoveredText: [
            ...program.slice(0, 4),
            "The menu offers these commands. Crimson",
            ...program.slice(6),
          ],
        },
        layer,
      );
      expect(document.segments.slice(0, program.length)).toEqual(doc.segments);
      expect(text.split("\n")).toEqual(program);
      // The joined line repeats two printed lines, so it can only go if both survive.
      expect(result.suppressedDuplicateTextCount).toBe(1);
      checkOutputs(document, "Crimson", ["beside"]);
      expect(understanding.readiness).toMatchObject({
        state: "needs-check",
        reasons: [{ code: "handwriting", severity: "gap" }],
      });
    },
  );

  it("uses the page type to decide when one entry equals a printed line", () => {
    const reading = { handwrittenText: ["DrawBadge (row, col)"] };
    const annotated = readPage(program, reading, "annotated");
    expect(annotated.text.split("\n")).toEqual(program);
    expect(annotated.understanding.readiness).toMatchObject({
      state: "needs-check",
      reasons: [{ code: "handwriting", severity: "gap", message: overlap }],
    });
    const mixed = readPage(program, reading, "mixed");
    expect(mixed.text.split("\n")).toEqual(program.filter((line) => !line.startsWith("draw")));
  });

  it("checks an annotated page even when no note matches the print", () => {
    const { text, understanding } = readPage(
      program,
      { handwrittenText: ["Purple rivers"] },
      "annotated",
    );
    expect(text.split("\n")).toEqual(program);
    expect(understanding.readiness).toMatchObject({
      state: "needs-check",
      reasons: [{ code: "handwriting", severity: "gap", message: overlap }],
    });
  });

  it.each([
    ["one entry", ["renderViewport()"], ["- RENDERVIEWPORT."]],
    ["a rewrapped entry", ["It scales the scene"], ["It scales", "the", "scene"]],
    [
      "rewrapped entries",
      ["It scales the scene", "to fit the window"],
      ["It scales", "the scene to fit", "the", "window"],
    ],
    ["neighbouring short entries", ["x = 1", "y = 2", "z = 3"], ["x=1", "y=2", "z=3"]],
    ["a labelled entry", ["It scales the scene"], ["Margin: It scales the scene"]],
    ["a labelled copy of two entries", ["It scales", "the scene"], ["Margin: It scales the scene"]],
    ["an entry read with its label", ["Margin: It scales the scene"], ["It scales the scene"]],
  ])("removes a native copy of %s from a mixed page", (_name, handwrittenText, copies) => {
    const segments = ["Question 1", ...copies, "Question 2"];
    expect(survivingNativeText(segments, handwrittenText, "mixed")).toEqual([
      "Question 1",
      ...copies.map(() => ""),
      "Question 2",
    ]);
    expect(survivingNativeText([segments.join("\n")], handwrittenText, undefined)).toEqual([
      "Question 1\nQuestion 2",
    ]);
  });

  it.each([
    ["part of an entry", ["It scales the scene to fit"], ["scales the scene"]],
    ["several entries", ["DrawBadge", "(row, col)"], ["drawBadge(row, col);"]],
    [
      "several entries next to a short copy",
      ["42", "DrawBadge", "(row, col)"],
      ["42", "drawBadge(row, col);"],
    ],
    ["a short entry", ["Yes"], ["Yes"]],
    ["short numbers", ["12", "34", "56"], ["12", "34", "56"]],
  ])("keeps a native line that matches %s on a mixed page", (_name, handwrittenText, lines) => {
    expect(survivingNativeText(lines, handwrittenText, "mixed")).toEqual(lines);
  });

  it("keeps recovered print, cells and labels on a scan", () => {
    const { document, understanding } = readPage([], {
      handwrittenText: ["renderViewport", "projectMatrix", answer],
      newlyRecoveredText: [...stem, answer],
      tables: [
        {
          headers: ["Function"],
          caption: "Calls made by renderViewport",
          rows: [
            [{ status: "present", displayText: "Runs projectMatrix once" }],
            [{ status: "present", displayText: answer }],
          ],
        },
      ],
    });
    const text = checkOutputs(document, "Question", [answer]);
    for (const line of [...stem, "Calls made by renderViewport", "Runs projectMatrix once"])
      expect(text).toContain(line);
    expect(understanding.readiness).toMatchObject({
      state: "needs-check",
      reasons: [{ code: "handwriting", message: removed }],
    });
  });
});

const continuationTable = {
  caption: null,
  headers: ["Stage", "What the keeper does"],
  rows: [
    ["Opening", "\u2022 Unlock the north gate before sunrise"],
    ["", "\u2022 Count the lanterns on the rack"],
    ["", "\u2022 Log the tide height in the blue book"],
    ["", "\u2022 Ring once"],
    ["Closing", "\u2022 Lock the north gate after sunset"],
  ].map((row) =>
    row.map((displayText) => ({
      displayText,
      status: displayText ? ("present" as const) : ("blank" as const),
    })),
  ),
};
const continuationLines = continuationTable.rows.flatMap((row) =>
  row.flatMap(({ displayText }) => (displayText ? [displayText] : [])),
);
const recoveredTexts = (document: SourceDocument) =>
  document.ingestion!.segmentEvidence.flatMap((e) =>
    e.origin === "ai" && e.kind === "text" ? [e.recoveredText] : [],
  );

it.each([
  ["line by line", [...continuationTable.headers, ...continuationLines]],
  ["as one block", [[...continuationTable.headers, ...continuationLines].join("\n")]],
  [
    "column by column",
    [
      "Stage",
      "What the keeper does",
      "Opening \u2022 Unlock the north gate before sunrise",
      ...continuationLines.slice(2),
    ],
  ],
])("does not repeat table continuation rows read %s below the table", (_, echoed) => {
  const { document, text } = readPage([], {
    tables: [continuationTable],
    newlyRecoveredText: ["Harbour duties", ...echoed, "Signed by the harbour office."],
  });
  expect(recoveredTexts(document)).toEqual(["Harbour duties", "Signed by the harbour office."]);
  for (const line of continuationLines) expect(text.split(line)).toHaveLength(2);
});

it("keeps every printed copy of a continuation row beyond the one in the table", () => {
  const repeated = continuationLines[2]!;
  for (const [reading, expected] of [
    [
      ["Notes", repeated, ...continuationLines, "End"],
      ["Notes", repeated, "End"],
    ],
    [
      [...continuationLines, "Reminder", repeated, repeated],
      ["Reminder", repeated, repeated],
    ],
  ]) {
    const { document } = readPage([], {
      tables: [continuationTable],
      newlyRecoveredText: reading!,
    });
    expect(recoveredTexts(document)).toEqual(expected);
  }
});

it("keeps native lines, IDs and citations when a table and a reading repeat them", () => {
  const { doc, document, result } = readPage(
    ["Harbour duties", ...continuationLines],
    { tables: [continuationTable], newlyRecoveredText: ["Harbour duties", ...continuationLines] },
    "digital",
  );
  const native = document.segments.filter((s) => doc.segments.some((n) => n.id === s.id));
  expect(native).toEqual(doc.segments);
  expect(result.suppressedDuplicateTextCount).toBe(continuationLines.length);
  expect(document.ingestion!.segmentEvidence.map((e) => e.segmentId)).toEqual(
    document.segments.map((s) => s.id),
  );
});

it("does not take a lone mark or choice for the echo of a one-cell row", () => {
  const cell = (displayText: string) => ({
    displayText,
    status: displayText ? ("present" as const) : ("blank" as const),
  });
  const lines = ["Is the gate open?", "Yes", "[5 marks]"];
  const { document } = readPage([], {
    tables: [
      {
        caption: null,
        headers: ["Answer", "Weight"],
        rows: [
          [cell("Yes"), cell("")],
          [cell(""), cell("[5 marks]")],
        ],
      },
    ],
    newlyRecoveredText: lines,
  });
  expect(recoveredTexts(document)).toEqual(lines);
});

it("cuts echoed lines out of a longer block and keeps the rest", () => {
  const code = ["while (gate.open) {", "  lanterns = lanterns + 1;", "}", "print(lanterns);"];
  const partlyPrinted = readPage(
    [code[0]!, code[1]!],
    { newlyRecoveredText: [code.join("\n")] },
    "digital",
  );
  expect(recoveredTexts(partlyPrinted.document)).toEqual([code.slice(2).join("\n")]);
  expect(partlyPrinted.text.split("\n")).toEqual([code[0], code[1]!.trim(), ...code.slice(2)]);
  expect(partlyPrinted.understanding.readiness).toEqual({ state: "ready", reasons: [] });

  // The second printed copy of the same lines is only in the image, so it stays whole.
  const printedTwice = readPage(
    [code[0]!, code[1]!],
    {
      newlyRecoveredText: [code.slice(0, 2).join("\n"), code.slice(0, 2).join("\n")],
    },
    "digital",
  );
  expect(recoveredTexts(printedTwice.document)).toEqual([code.slice(0, 2).join("\n")]);

  const besideTable = readPage([], {
    tables: [continuationTable],
    newlyRecoveredText: [["Harbour duties", ...continuationLines, "Ask the office."].join("\n")],
  });
  expect(recoveredTexts(besideTable.document)).toEqual(["Harbour duties", "Ask the office."]);

  // One shared line does not show that the block is a copy.
  const oneShared = readPage([code[0]!], { newlyRecoveredText: [code.join("\n")] }, "digital");
  expect(recoveredTexts(oneShared.document)).toEqual([code.join("\n")]);

  // Blank lines and indentation inside the part that stays are part of the code.
  const spaced = [...code.slice(0, 2), "", "  rest();", "", "", "  ring();", "}"];
  const withGaps = readPage(
    code.slice(0, 2),
    { newlyRecoveredText: [spaced.join("\n")] },
    "digital",
  );
  expect(recoveredTexts(withGaps.document)).toEqual([spaced.slice(3).join("\n")]);
});

it.each([
  ["closing braces", ["while (gate.open) {", "  if (tide.high) {", "    ringBell();", "}", "}"]],
  ["an opening brace", ["{", "  if (tide.high) {", "    ringBell();", "  }", "}", "closeGate();"]],
  ["a lone number", ["Bell times", "  if (tide.high) {", "    ringBell();", "1"]],
])("keeps a block whole when cutting it would strand %s", (_, block) => {
  const { document, text } = readPage(
    ["if (tide.high) {", "ringBell();"],
    { newlyRecoveredText: [block.join("\n")] },
    "digital",
  );
  expect(recoveredTexts(document)).toEqual([block.join("\n")]);
  const count = (value: string, mark: string) => value.split(mark).length - 1;
  expect(count(text, "}")).toBe(count(block.join("\n"), "}"));
});

it.each(["1/2", "1", "- 1", "Page 2"])(
  "keeps %s when a cut would leave it at the edge of a piece",
  (value) => {
    const cell = (displayText: string) => ({
      displayText,
      status: displayText ? ("present" as const) : ("blank" as const),
    });
    const echoed = ["First Open", "\u2022 Stir"];
    for (const block of [
      ["What is half of one?", value, ...echoed, "End of steps"],
      ["What is half of one?", ...echoed, value, "End of steps"],
      ["What is half of one?", value, "", ...echoed, "", value, "End of steps"],
    ]) {
      const { document, understanding } = readPage([], {
        tables: [
          {
            caption: null,
            headers: [],
            rows: [
              [cell("First"), cell("Open")],
              [cell(""), cell("\u2022 Stir")],
            ],
          },
        ],
        newlyRecoveredText: [block.join("\n")],
      });
      const copies = (lines: string[]) => lines.filter((line) => line === value).length;
      expect(copies(recoveredTexts(document).join("\n").split("\n"))).toBe(copies(block));
      const passages = understanding.passages.map((p) => p.text).join("\n");
      expect(copies(passages.split("\n"))).toBe(copies(block));
    }
  },
);

it("cuts a short table row and its continuation out of a longer block", () => {
  const cell = (displayText: string) => ({
    displayText,
    status: displayText ? ("present" as const) : ("blank" as const),
  });
  const read = (rows: string[][], block: string[]) =>
    recoveredTexts(
      readPage([], {
        tables: [{ caption: null, headers: [], rows: rows.map((row) => row.map(cell)) }],
        newlyRecoveredText: [block.join("\n")],
      }).document,
    );
  const row = ["First", "Open"];
  const continuation = ["", "\u2022 Stir"];
  expect(
    read([row, continuation], ["Heading", "First Open", "\u2022 Stir", "End of steps"]),
  ).toEqual(["Heading", "End of steps"]);

  // Two short one-cell rows could be marks or choices, and a stray brace must not be stranded.
  for (const [rows, block] of [
    [
      [["Yes", ""], continuation],
      ["Heading", "Yes", "\u2022 Stir", "End of steps"],
    ],
    [
      [row, continuation],
      ["Heading {", "First Open", "\u2022 Stir", "}"],
    ],
  ] as const) {
    expect(
      read(
        rows.map((cells) => [...cells]),
        [...block],
      ),
    ).toEqual([block.join("\n")]);
  }
});

it.each([
  [
    "wrapped lines",
    ["\u2022 Count the lanterns", "on the rack"],
    continuationLines,
    continuationLines[2]!,
  ],
  [
    "a label beside the wrapped lines",
    ["Closing", "\u2022 Lock the north gate", "after sunset"],
    [...continuationLines.slice(0, 5), "Closing " + continuationLines[6]],
    continuationLines[6]!,
  ],
])(
  "does not let the printed copy of a table row, as %s, remove a second copy",
  (_, native, tableReading, copy) => {
    const boxes = native.map((text, i) =>
      text === "Closing" ? box(0.1, 0.2, 0.3) : box(0.4, 0.8, 0.3 + 0.03 * i),
    );
    const read = (extra: string[], printed = native, printedBoxes = boxes) =>
      recoveredTexts(
        readPage(
          printed,
          {
            tables: [continuationTable],
            newlyRecoveredText: [...tableReading, "Reminder", ...extra],
          },
          "digital",
          [],
          printedBoxes,
        ).document,
      );
    expect(read([copy])).toEqual(["Reminder", copy]);
    expect(read([copy, copy])).toEqual(["Reminder", copy, copy]);
    // When the page prints both copies, each printed copy accounts for one.
    const lower = boxes.map((b) => ({ ...b, y0: b.y0 + 0.3, y1: b.y1 + 0.3 }));
    expect(read([copy], [...native, ...native], [...boxes, ...lower])).toEqual(["Reminder"]);
  },
);

const leftColumn = ["Tide gauge", "Read it at dawn.", "Write the height down.", "Call the pilot."];
const rightColumn = ["Lamp room", "Trim the wick.", "Polish the lens.", "Wind the clock."];

/** Reads pages whose text is drawn one column after the other. `undefined` leaves a page unread. */
async function readColumnPages(
  pages: readonly (
    | {
        reading: Partial<VisualExtractionPayloadV2>;
        bounds?: SourceNormalizedBoundingBox;
      }
    | undefined
  )[],
  textLayer: "digital" | "scan" = "digital",
  operations = [leftColumn, rightColumn].flatMap((lines, column) =>
    lines.map((line, row) => pdfTextOp(line, column ? 330 : 40, 700 - row * 28, 12)),
  ),
) {
  const { document: nativeDocument } = await extractNativePdfDocument({
    fileName: "harbour-notes.pdf",
    content: buildSyntheticPdf(pages.map(() => ({ width: 600, height: 800, operations }))),
  });
  const { warnings, ingestion } = nativeDocument;
  expect(warnings.map((w) => w.code)).toEqual(pages.map(() => "LAYOUT_UNCERTAIN"));
  expect(ingestion!.unresolvedVisuals).toEqual([]);
  const jobId = randomUUID();
  const targetResults = pages.flatMap((page, index): HybridVisualTargetResult[] => {
    const pageNumber = index + 1;
    const locator = { kind: "pdf-page" as const, pageNumber };
    // Every page also loses the position of its last line, so later indices must be remapped.
    const last = ingestion!.segmentEvidence
      .filter((e) => e.provenance.kind === "pdf" && e.provenance.pageNumber === pageNumber)
      .at(-1)!;
    last.extractionLosses = [
      {
        reason: "provenance-loss",
        explanation: "Position lost on page " + pageNumber,
        warningIndex: warnings.length,
      },
    ];
    warnings.push({
      code: "PROVENANCE_UNAVAILABLE",
      message: "Position lost on page " + pageNumber,
      locator,
    });
    const provenance = page?.bounds
      ? makeRegionProvenance(pageNumber, "p" + pageNumber + "-crop", page.bounds)
      : makePageProvenance(pageNumber);
    const asset = makeVisualAsset(provenance);
    ingestion!.visualAssets.push(asset);
    const unresolvedVisualId = randomUUID();
    ingestion!.unresolvedVisuals.push({
      id: unresolvedVisualId,
      reasonCode: "VISUAL_PROCESSING_DISABLED",
      explanation: "Drawing on page " + pageNumber,
      provenance,
      visualAssetIds: [asset.id],
      warningIndex: warnings.length,
    });
    warnings.push({
      code: "OMITTED_VISUAL_CONTENT",
      message: "Drawing on page " + pageNumber,
      locator,
    });
    if (!page) return [];
    const target: VerifiedVisualTargetDescriptor = {
      jobId,
      prospectiveSourceId: nativeDocument.id,
      unresolvedVisualId,
      regionId: page.bounds ? "p" + pageNumber + "-crop" : "p" + pageNumber + "-page",
      visualAsset: asset,
      expectedProvenance: provenance,
    };
    return [
      {
        kind: "observation",
        target,
        provenance: makeVisionProvenance(target),
        observation: makeBaseObservation(target.regionId, page.reading),
      },
    ];
  });
  const { document } = normalizeHybridPdfDocument({
    nativeDocument,
    pdfPages: pages.map((_, index) => ({ pageNumber: index + 1, textLayer })),
    jobId,
    targetResults,
  });
  // Every reference must still name the warning it named before.
  expect(SourceDocumentSchema.safeParse(document).success).toBe(true);
  for (const { extractionLosses } of document.ingestion!.segmentEvidence)
    for (const loss of extractionLosses ?? [])
      expect(document.warnings[loss.warningIndex]!.message).toBe(loss.explanation);
  for (const visual of document.ingestion!.unresolvedVisuals)
    expect(document.warnings[visual.warningIndex]!.message).toContain(visual.explanation);
  const orderWarnings = pages.map((_, index) =>
    document.warnings
      .filter(
        (w) =>
          w.code === "LAYOUT_UNCERTAIN" &&
          w.locator?.kind === "pdf-page" &&
          w.locator.pageNumber === index + 1,
      )
      .map((w) => w.message),
  );
  const doubtfulPages = pages.flatMap((_, index) =>
    document.ingestion!.segmentEvidence.some(
      (e) => e.uncertainty && e.provenance.kind === "pdf" && e.provenance.pageNumber === index + 1,
    )
      ? [index + 1]
      : [],
  );
  return { nativeDocument, document, orderWarnings, doubtfulPages };
}

const orderCheck = "Some text may be out of order. Check the reading order.";
const streamWarning = expect.stringContaining("non-monotonic vertical jump");

it("clears the native order warning of every page whose order the reading confirms", async () => {
  const inOrder = { reading: { newlyRecoveredText: [...leftColumn, ...rightColumn] } };
  const { document, nativeDocument, orderWarnings, doubtfulPages } = await readColumnPages([
    inOrder,
    // A paragraph read whole keeps its place.
    {
      reading: {
        newlyRecoveredText: [leftColumn[0]!, leftColumn.slice(1).join(" "), ...rightColumn],
      },
    },
    inOrder,
  ]);
  expect(orderWarnings).toEqual([[], [], []]);
  expect(doubtfulPages).toEqual([]);
  const ids = new Set(nativeDocument.segments.map((s) => s.id));
  expect(document.segments.filter((s) => ids.has(s.id))).toEqual(nativeDocument.segments);
});

it("does not match table rows against text read from another page", async () => {
  const { document } = await readColumnPages([
    { reading: { tables: [continuationTable] } },
    { reading: { newlyRecoveredText: continuationLines } },
  ]);
  expect(recoveredTexts(document)).toEqual(continuationLines);
});

it("shows at most one order warning on a page whose order is still in doubt", async () => {
  const { orderWarnings, doubtfulPages, document } = await readColumnPages([
    { reading: { newlyRecoveredText: [...leftColumn, ...rightColumn] } },
    // The reader saw the columns the other way round.
    { reading: { newlyRecoveredText: [...rightColumn, ...leftColumn] } },
    // The reader only saw a label, or only one column, so the native doubt stands.
    { reading: { newlyRecoveredText: ["Compass rose"] } },
    {
      reading: { newlyRecoveredText: rightColumn },
      bounds: { x0: 0.5, y0: 0.05, x1: 0.95, y1: 0.4 },
    },
    undefined,
  ]);
  expect(orderWarnings).toEqual([
    [],
    [orderCheck],
    [streamWarning],
    [streamWarning],
    [streamWarning],
  ]);
  expect(doubtfulPages).toEqual([2, 3, 4, 5]);
  expect(buildSourceUnderstanding(document).readiness.reasons).toContainEqual({
    code: "order",
    severity: "note",
    message: orderCheck,
    location: { unit: "page", numbers: [2] },
  });
});

it("keeps the native order warning until every parallel row in doubt is read", async () => {
  const rows = [0, 1, 2].map((row) => [leftColumn[row]!, rightColumn[row]!]);
  const read = (count: number) => ({
    reading: { newlyRecoveredText: rows.slice(0, count).flat() },
  });
  const { orderWarnings, doubtfulPages } = await readColumnPages(
    [read(1), read(2), read(3)],
    "digital",
    rows.flatMap((cells, row) =>
      cells.map((text, column) => pdfTextOp(text, column ? 330 : 40, 700 - row * 28, 12)),
    ),
  );
  const rowWarning = expect.stringContaining("3 horizontally separated parallel text rows");
  expect(orderWarnings).toEqual([[rowWarning], [rowWarning], []]);
  expect(doubtfulPages).toEqual([1, 2]);
});

it("clears the native order warning when a marked scan drops its text layer", async () => {
  const { orderWarnings, document } = await readColumnPages(
    [
      { reading: { newlyRecoveredText: ["Printed prompt"], handwrittenText: ["Pupil answer"] } },
      { reading: { handwrittenText: ["Pupil answer"] } },
    ],
    "scan",
  );
  expect(orderWarnings).toEqual([[], []]);
  expect(document.segments).toHaveLength(1);
});

describe("PF-04.4-B3.1 canonical visual evidence normalization", () => {
  it("preserves exact table display strings, one-based anchors, header/data roles, and resolves clean tables to ready", () => {
    const { doc, jobId, nativeSegmentId, unresolvedId, asset, target } = buildNativeMixedDoc();

    const observation = makeBaseObservation(target.regionId, {
      contentClassification: "table",
      newlyRecoveredText: [
        "Table 1. Thermal Trials", // unambiguous duplicate of table caption -> suppressed
      ],
      tables: [
        {
          caption: "Table 1. Thermal Trials",
          headers: ["Trial", "Temp (°C)", "Zero", "Status", "Spaced"],
          rows: [
            [
              { displayText: "T1", status: "present" },
              { displayText: "20.0", status: "present" },
              { displayText: "0", status: "present" },
              { displayText: "NA", status: "present" },
              { displayText: "  42 m/s  ", status: "present" },
            ],
            [
              { displayText: "T2", status: "present" },
              { displayText: "-12.5", status: "present" },
              { displayText: "", status: "blank" },
              { displayText: "α → β ±0.5", status: "present" },
              { displayText: "", status: "blank" },
            ],
          ],
        },
      ],
      optionalInterpretation: "Temperature dropped sharply between Trial 1 and Trial 2.",
    });

    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation,
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    expect(result.document.id).toBe(doc.id);
    expect(result.document.status).toBe("ready");
    expect(result.document.warnings).toHaveLength(0);
    expect(result.document.ingestion?.unresolvedVisuals).toHaveLength(0);
    expect(result.resolvedUnresolvedIds).toEqual([unresolvedId]);
    expect(result.suppressedDuplicateTextCount).toBe(1);

    // Native segment preserved verbatim at index 0.
    expect(result.document.segments).toHaveLength(2);
    expect(result.document.segments[0]).toEqual(doc.segments[0]);
    expect(result.document.segments[0]?.id).toBe(nativeSegmentId);

    const tableSeg = result.document.segments[1]!;
    const tableEvidence = result.document.ingestion!.segmentEvidence[1]!;
    expect(tableEvidence.segmentId).toBe(tableSeg.id);
    expect(tableEvidence.kind).toBe("table");
    expect(tableEvidence.origin).toBe("ai");
    expect(tableEvidence.visualAssetIds).toEqual([asset.id]);
    expect(tableEvidence.aiProvenance).toEqual({
      provider: "@google/genai",
      model: "gemini-4-hydrogen-2026-11",
      promptVersion: VISION_PROMPT_VERSION_V2,
      responseSchemaVersion: VISION_RESPONSE_SCHEMA_VERSION_V2,
    });
    expect(tableEvidence.interpretation).toEqual({
      summary: "Temperature dropped sharply between Trial 1 and Trial 2.",
    });
    // Optional interpretation must NOT leak into canonical compatibility text projection.
    expect(tableSeg.text).toBe(projectSourceSegmentText(tableEvidence));
    expect(tableSeg.text).not.toContain("Temperature dropped sharply");

    if (tableEvidence.kind !== "table") {
      throw new Error("Expected table evidence");
    }
    expect(tableEvidence.table.rowCount).toBe(3);
    expect(tableEvidence.table.columnCount).toBe(5);
    const cell = (r: number, c: number) =>
      tableEvidence.table.cells.find((item) => item.row === r && item.column === c)!;
    expect(cell(1, 2)).toMatchObject({
      rowSpan: 1,
      columnSpan: 1,
      role: "header",
      content: { state: "text", text: "Temp (°C)" },
    });
    expect(cell(2, 2).content).toEqual({ state: "text", text: "20.0" });
    expect(cell(2, 3).content).toEqual({ state: "text", text: "0" });
    expect(cell(2, 4).content).toEqual({ state: "text", text: "NA" });
    expect(cell(2, 5).content).toEqual({ state: "text", text: "  42 m/s  " });
    expect(cell(3, 2).content).toEqual({ state: "text", text: "-12.5" });
    expect(cell(3, 3).content).toEqual({ state: "empty" });
    expect(cell(3, 4).content).toEqual({ state: "text", text: "α → β ±0.5" });

    // SourceContext resolves cleanly and strips optional interpretation from structuredContext.
    const ctx = resolveSourceContext([{ documentId: result.document.id }], [result.document]);
    expect(ctx.ok).toBe(true);
    if (!ctx.ok) {
      throw new Error("Expected SourceContext resolution to succeed");
    }
    const structured = ctx.context.sources[0]!.structuredContext;
    expect(structured).toBeDefined();
    expect(structured?.segmentEvidence).toHaveLength(2);
    expect("interpretation" in structured!.segmentEvidence[1]!).toBe(false);
    expect(structured?.visualAssets).toHaveLength(1);
  });

  it("distinguishes blank, missing, unreadable, and literal NA table cells and retains unresolved warnings for missing/unreadable data", () => {
    const { doc, jobId, unresolvedId, target } = buildNativeMixedDoc();

    const observation = makeBaseObservation(target.regionId, {
      contentClassification: "table",
      tables: [
        {
          caption: "Table 2. Sensor Readings",
          headers: ["Sensor", "Blank", "Missing", "Unreadable", "LiteralNA"],
          rows: [
            [
              { displayText: "S1", status: "present" },
              { displayText: "", status: "blank" },
              { displayText: "", status: "missing" },
              { displayText: "", status: "unreadable" },
              { displayText: "NA", status: "present" },
            ],
          ],
        },
      ],
    });

    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation,
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    expect(result.document.status).toBe("partial");
    expect(result.retainedUnresolvedIds).toEqual([unresolvedId]);
    expect(result.document.ingestion!.unresolvedVisuals).toHaveLength(1);

    const tableEv = result.document.ingestion!.segmentEvidence[1]!;
    if (tableEv.kind !== "table") {
      throw new Error("Expected table evidence");
    }
    const cell = (r: number, c: number) =>
      tableEv.table.cells.find((item) => item.row === r && item.column === c)!;

    expect(cell(2, 2).content).toEqual({ state: "empty" });
    expect(cell(2, 3).content).toEqual({ state: "empty" });
    expect(cell(2, 4).content).toEqual({ state: "unreadable" });
    expect(cell(2, 5).content).toEqual({ state: "text", text: "NA" });

    // Missing vs blank distinction is preserved explicitly via omitted-content extraction loss & limitations.
    expect(tableEv.extractionLosses?.some((l) => l.reason === "unreadable-content")).toBe(true);
    expect(tableEv.extractionLosses?.some((l) => l.reason === "omitted-content")).toBe(true);
    expect(
      tableEv.limitations?.some((note) => note.includes("r2c3") && note.includes("Missing")),
    ).toBe(true);
    // Blank cell r2c2 is NOT reported as missing.
    expect(tableEv.limitations?.some((note) => note.includes("r2c2"))).toBe(false);
  });

  it("omits unreadable/blank-only tables without coercing invalid SourceTable structures", () => {
    const { doc, jobId, unresolvedId, target } = buildNativeMixedDoc();

    const observation = makeBaseObservation(target.regionId, {
      contentClassification: "table",
      tables: [
        {
          caption: null,
          headers: [],
          rows: [
            [
              { displayText: "", status: "unreadable" },
              { displayText: "", status: "blank" },
            ],
          ],
        },
      ],
    });

    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation,
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    expect(result.document.status).toBe("partial");
    expect(result.document.segments).toHaveLength(1); // Only original native segment
    expect(result.retainedUnresolvedIds).toEqual([unresolvedId]);
    expect(result.document.ingestion?.unresolvedVisuals[0]?.reasonCode).toBe("UNREADABLE_SOURCE");
  });

  it("reports a table gap without a count when one visual contains two unreadable tables", () => {
    const { doc, jobId, target } = buildNativeMixedDoc();
    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation: makeBaseObservation(target.regionId, {
            contentClassification: "table",
            tables: ["Table 1. Sensor readings", "Table 2. Calibration results"].map((caption) => ({
              caption,
              headers: [],
              rows: [[{ displayText: "", status: "unreadable" }]],
            })),
          }),
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    expect(buildSourceUnderstanding(result.document).readiness).toEqual({
      state: "needs-check",
      reasons: [
        {
          code: "tables",
          severity: "gap",
          message: "Some tables could not be fully read.",
          location: { unit: "page", numbers: [1] },
        },
      ],
    });
  });

  it("normalizes mathematical expressions with inferred derivation, approximation, uncertainty, and rejects formatting-only math without speculative repair", () => {
    const { doc, jobId, unresolvedId, target } = buildNativeMixedDoc();

    const observation = makeBaseObservation(target.regionId, {
      contentClassification: "equation",
      mathematicalExpressions: [
        {
          latex: "E = mc^2",
          displayText: "E = mc²",
          isApproximated: true,
          uncertain: true,
          notes: "Exponent 2 slightly blurred in scan.",
        },
        {
          latex: "\\displaystyle \\quad",
          displayText: "F = ma",
          isApproximated: false,
          uncertain: false,
          notes: null,
        },
        {
          latex: "\\displaystyle \\quad",
          displayText: "$$  $$",
          isApproximated: false,
          uncertain: false,
          notes: null,
        },
      ],
    });

    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation,
          provenance: makeVisionProvenance(target, { returnedModelVersion: null }),
        },
      ],
    });

    // 1 native + 2 valid equations (3rd completely invalid equation omitted).
    expect(result.document.segments).toHaveLength(3);
    expect(result.document.status).toBe("partial");
    expect(result.retainedUnresolvedIds).toEqual([unresolvedId]);

    const eq1 = result.document.ingestion!.segmentEvidence[1]!;
    if (eq1.kind !== "equation") {
      throw new Error("Expected equation 1");
    }
    expect(eq1.equation).toEqual({
      displayText: "E = mc²",
      latex: { source: "E = mc^2", derivation: "inferred" },
      isApproximate: true,
    });
    expect(eq1.uncertainty).toEqual({
      level: "medium",
      notes: ["Exponent 2 slightly blurred in scan."],
    });
    // Never fabricates returnedModelVersion when null — uses requestedModel truthfully.
    expect(eq1.aiProvenance?.model).toBe(GEMINI_4_HYDROGEN_MODEL_ID);

    const eq2 = result.document.ingestion!.segmentEvidence[2]!;
    if (eq2.kind !== "equation") {
      throw new Error("Expected equation 2");
    }
    // Invalid LaTeX omitted without repair; valid displayText retained with limitation.
    expect(eq2.equation).toEqual({ displayText: "F = ma" });
    expect(eq2.limitations?.some((l) => l.includes("Inferred LaTeX"))).toBe(true);
  });

  it("preserves figure components, directed/undirected edges, flags bidirectional semantics explicitly, drops dangling edges, and links unreadable elements", () => {
    const { doc, jobId, unresolvedId, target } = buildNativeMixedDoc();

    const observation = makeBaseObservation(target.regionId, {
      contentClassification: "diagram",
      observableComponents: [
        { id: "n1", label: "Input", componentType: "node", approximatedValue: null },
        { id: "n2", label: "Controller", componentType: "process", approximatedValue: "~5V" },
      ],
      observableRelationships: [
        {
          from: "n1",
          to: "n2",
          relationType: "flow",
          label: "signal",
          direction: "directed",
        },
        {
          from: "n1",
          to: "n2",
          relationType: "sync",
          label: "feedback",
          direction: "bidirectional",
        },
        {
          from: "n2",
          to: "ghost-node",
          relationType: "unknown",
          label: null,
          direction: "undirected",
        },
      ],
      unreadableOrUncertain: ["Small footer annotation under Controller is blurry."],
    });

    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation,
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    expect(result.document.status).toBe("partial");
    expect(result.retainedUnresolvedIds).toEqual([unresolvedId]);

    const figEv = result.document.ingestion!.segmentEvidence[1]!;
    if (figEv.kind !== "figure") {
      throw new Error("Expected figure evidence");
    }
    expect(figEv.figure.components).toHaveLength(2);
    expect(figEv.figure.relationships).toEqual([
      { fromComponentId: "n1", toComponentId: "n2", direction: "directed", label: "signal" },
      { fromComponentId: "n1", toComponentId: "n2", direction: "unknown", label: "feedback" },
    ]);
    expect(figEv.figure.unreadableElements).toEqual([
      "Small footer annotation under Controller is blurry.",
    ]);
    expect(figEv.limitations?.some((l) => l.includes("Bidirectional relationship"))).toBe(true);
    expect(figEv.limitations?.some((l) => l.includes("ghost-node"))).toBe(true);
    expect(figEv.extractionLosses?.some((l) => l.reason === "unreadable-content")).toBe(true);
  });

  it("preserves chart approximations without converting to exact values and keeps multi-series/unstructured approximations as limitations", () => {
    const { doc, jobId, target } = buildNativeMixedDoc();

    const singleSeriesObs = makeBaseObservation(target.regionId, {
      contentClassification: "chart",
      chartObservations: [
        {
          chartType: "bar",
          title: "Annual Enrollment",
          axes: [
            { axisRole: "x", label: "Year", units: null, tickLabels: ["2023", "2024"] },
            { axisRole: "y", label: "Students", units: "count", tickLabels: ["0", "50", "100"] },
          ],
          seriesLabels: ["CS"],
          observableTrends: ["Enrollment rose between 2023 and 2024."],
          approximatedValues: ["2023: ~45", "2024: ~80"],
          uncertain: false,
        },
      ],
    });

    const cleanChart = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation: singleSeriesObs,
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    expect(cleanChart.document.status).toBe("ready");
    const chartEv = cleanChart.document.ingestion!.segmentEvidence[1]!;
    if (chartEv.kind !== "chart") {
      throw new Error("Expected chart evidence");
    }
    expect(chartEv.chart.chartType).toBe("bar");
    expect(chartEv.chart.observedValues).toHaveLength(2);
    for (const point of chartEv.chart.observedValues) {
      expect(point.precision).toBe("approximate");
    }
    expect(chartEv.chart.yAxis).toEqual({
      label: "Students",
      unit: "count",
      ticks: ["0", "50", "100"],
      scaleAvailable: true,
    });

    // Multi-series + secondary axis + free-form estimate -> kept as limitations rather than inventing series/axis bindings.
    const multiSeriesObs = makeBaseObservation(target.regionId, {
      contentClassification: "chart",
      chartObservations: [
        {
          chartType: "dual-axis radar",
          title: "Multi-Series Comparison",
          axes: [
            { axisRole: "x", label: "Month", units: null, tickLabels: ["Jan", "Feb"] },
            { axisRole: "y", label: "Temp", units: "C", tickLabels: ["0", "20"] },
            { axisRole: "y2", label: "Humidity", units: "%", tickLabels: ["0", "100"] },
          ],
          seriesLabels: ["Series A", "Series B"],
          observableTrends: ["Both series climb in February."],
          approximatedValues: ["Jan: ~15", "Peaks near 90% in Feb"],
          uncertain: true,
        },
      ],
    });

    const multiChart = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation: multiSeriesObs,
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    expect(multiChart.document.status).toBe("partial");
    const multiEv = multiChart.document.ingestion!.segmentEvidence[1]!;
    if (multiEv.kind !== "chart") {
      throw new Error("Expected chart evidence");
    }
    expect(multiEv.chart.chartType).toBe("other");
    expect(multiEv.chart.observedValues).toHaveLength(0);
    expect(multiEv.uncertainty?.level).toBe("medium");
    expect(multiEv.limitations?.some((l) => l.includes("role=y2"))).toBe(true);
    expect(multiEv.limitations?.some((l) => l.includes("Jan: ~15"))).toBe(true);
  });

  it("preserves recovered visual text across overlapping and cross-page regions including exact intra-target repeats, short labels, math symbols, distinct numbers, and units", () => {
    const docId = randomUUID();
    const jobId = randomUUID();
    const p1NativeId = randomUUID();
    const p2NativeId = randomUUID();
    const p1UnresolvedId = randomUUID();
    const p2UnresolvedId = randomUUID();
    const p1Prov = makeRegionProvenance(1, "p1-r1", { x0: 0.1, y0: 0.2, x1: 0.85, y1: 0.35 });
    const p2Prov = makeRegionProvenance(2, "p2-r1");
    const p1Asset = makeVisualAsset(p1Prov, { sha256: SAMPLE_SHA });
    const p2Asset = makeVisualAsset(p2Prov, { sha256: SAMPLE_SHA_2 });

    const doc = SourceDocumentSchema.parse({
      id: docId,
      fileName: "two-page-dedup.pdf",
      format: "pdf",
      status: "partial",
      segments: [
        {
          id: p1NativeId,
          text: "Experiment 1 measures temperature across four trials at 20.0 C and standard pressure.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
        {
          id: p2NativeId,
          text: "Page two introduces independent circuit analysis.",
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
      ],
      warnings: [
        {
          code: "OMITTED_VISUAL_CONTENT",
          message: "Page 1 visual",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
        {
          code: "OMITTED_VISUAL_CONTENT",
          message: "Page 2 visual",
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
      ],
      ingestion: {
        version: SOURCE_INGESTION_SCHEMA_VERSION,
        segmentEvidence: [
          {
            segmentId: p1NativeId,
            kind: "text",
            origin: "native",
            // Different regionId with near-identical bounds (IoU > 0.95): under OBS-P044-014 (R2),
            // geometric overlap cannot establish identical text occurrence and must NOT suppress!
            provenance: makeRegionProvenance(1, "p1-txt-1", {
              x0: 0.105,
              y0: 0.202,
              x1: 0.845,
              y1: 0.348,
            }),
          },
          {
            segmentId: p2NativeId,
            kind: "text",
            origin: "native",
            provenance: makePageProvenance(2),
          },
        ],
        visualAssets: [p1Asset, p2Asset],
        auxiliaryContent: [],
        unresolvedVisuals: [
          {
            id: p1UnresolvedId,
            reasonCode: "VISUAL_PROCESSING_DISABLED",
            explanation: "Page 1 region.",
            provenance: p1Prov,
            visualAssetIds: [p1Asset.id],
            warningIndex: 0,
          },
          {
            id: p2UnresolvedId,
            reasonCode: "VISUAL_PROCESSING_DISABLED",
            explanation: "Page 2 region.",
            provenance: p2Prov,
            visualAssetIds: [p2Asset.id],
            warningIndex: 1,
          },
        ],
      },
    });

    const target1: VerifiedVisualTargetDescriptor = {
      jobId,
      prospectiveSourceId: doc.id,
      unresolvedVisualId: p1UnresolvedId,
      regionId: "p1-r1",
      visualAsset: p1Asset,
      expectedProvenance: p1Prov,
    };
    const target2: VerifiedVisualTargetDescriptor = {
      jobId,
      prospectiveSourceId: doc.id,
      unresolvedVisualId: p2UnresolvedId,
      regionId: "p2-r1",
      visualAsset: p2Asset,
      expectedProvenance: p2Prov,
    };

    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: [...digitalPage, { pageNumber: 2, textLayer: "digital" }],
      jobId,
      targetResults: [
        {
          kind: "observation",
          target: target1,
          observation: makeBaseObservation("p1-r1", {
            contentClassification: "mixed-visual",
            newlyRecoveredText: [
              // Matching text across different regionIds with near-identical overlap -> MUST be preserved!
              "Experiment 1 measures temperature across four trials at 20.0 C",
              // A second occurrence on this page must also survive.
              "Experiment 1 measures temperature across four trials at 20.0 C",
              // Different numerical value -> preserved!
              "Experiment 1 measures temperature across four trials at 20.5 C",
              // Short label, math symbol, unit -> preserved!
              "20.0 C",
              "ΔT = 5.0 K",
              "kPa",
            ],
          }),
          provenance: makeVisionProvenance(target1),
        },
        {
          kind: "observation",
          target: target2,
          observation: makeBaseObservation("p2-r1", {
            contentClassification: "mixed-visual",
            newlyRecoveredText: [
              // Same prose repeated on PAGE 2 (different page!) -> MUST be preserved!
              "Experiment 1 measures temperature across four trials at 20.0 C and standard pressure.",
            ],
          }),
          provenance: makeVisionProvenance(target2),
        },
      ],
    });

    expect(result.suppressedDuplicateTextCount).toBe(0);
    expect(result.document.status).toBe("ready");

    // Verify deterministic page-ordered segments:
    // Page 1 native -> Page 1 AI (6 items) -> Page 2 native -> Page 2 AI (1 item)
    expect(
      result.document.segments.map((s) =>
        s.locator?.kind === "pdf-page" ? s.locator.pageNumber : -1,
      ),
    ).toEqual([1, 1, 1, 1, 1, 1, 1, 2, 2]);
    expect(result.document.segments[0]?.id).toBe(p1NativeId);
    expect(result.document.segments[7]?.id).toBe(p2NativeId);

    const p1Recovered = result.document
      .ingestion!.segmentEvidence.slice(1, 7)
      .map((e) => (e.kind === "text" ? e.recoveredText : ""));
    expect(p1Recovered).toEqual([
      "Experiment 1 measures temperature across four trials at 20.0 C",
      "Experiment 1 measures temperature across four trials at 20.0 C",
      "Experiment 1 measures temperature across four trials at 20.5 C",
      "20.0 C",
      "ΔT = 5.0 K",
      "kPa",
    ]);

    const p2Recovered = result.document.ingestion!.segmentEvidence[8]!;
    expect(p2Recovered.kind === "text" && p2Recovered.recoveredText).toBe(
      "Experiment 1 measures temperature across four trials at 20.0 C and standard pressure.",
    );
  });

  it("requires an explicit decoration observation without conflicting loss evidence", () => {
    const { doc, jobId, target } = buildNativeMixedDoc();
    function result(extractionLimitations: string[], unreadableOrUncertain: string[] = []) {
      return normalizeHybridPdfDocument({
        nativeDocument: doc,
        pdfPages: digitalPage,
        jobId,
        targetResults: [
          {
            kind: "observation",
            target,
            provenance: makeVisionProvenance(target, {
              providerKind: "openai-compatible",
              providerName: "openai-compatible",
              promptVersion: COMPATIBLE_PROMPT_VERSION_V2,
            }),
            observation: makeBaseObservation(target.regionId, {
              extractionLimitations,
              unreadableOrUncertain,
            }),
          },
        ],
      }).document.ingestion!.unresolvedVisuals[0]!;
    }
    expect(result([DECORATION_ONLY])).toMatchObject({
      reasonCode: "OTHER_LIMITATION",
      explanation: expect.stringMatching(/^No reading needed\./),
    });
    expect(result([]).explanation).not.toMatch(/^No reading needed\./);
    expect(result([DECORATION_ONLY], ["Data blurred"]).reasonCode).toBe("UNREADABLE_SOURCE");
  });

  it("keeps repeated marks and choices in order and distinguishes advisory notes from lost content", () => {
    const { doc, jobId, target } = buildNativeMixedDoc();
    const lines = [
      "19. Draw the graph",
      "A.",
      "B.",
      "[5 marks]",
      "20. Label the graph",
      "A.",
      "B.",
      "[5 marks]",
    ];
    const notes = ["No axis labels present", "Placement in the source is unverified"];
    const recover = (unreadableOrUncertain: string[]) =>
      normalizeHybridPdfDocument({
        nativeDocument: doc,
        pdfPages: digitalPage,
        jobId,
        targetResults: [
          {
            kind: "observation",
            target,
            provenance: makeVisionProvenance(target),
            observation: makeBaseObservation(target.regionId, {
              newlyRecoveredText: lines,
              extractionLimitations: notes,
              unreadableOrUncertain,
            }),
          },
        ],
      }).document;
    const clean = recover([]);
    expect(clean.status).toBe("ready");
    expect(clean.ingestion?.unresolvedVisuals).toEqual([]);
    const recovered = clean.ingestion!.segmentEvidence.slice(1);
    expect(recovered.map((item) => item.kind === "text" && item.recoveredText)).toEqual(lines);
    expect(recovered[0]?.limitations).toEqual(notes);
    const partial = recover(["The last digit is blurred"]);
    expect(partial.ingestion?.unresolvedVisuals).toMatchObject([
      {
        reasonCode: "UNREADABLE_SOURCE",
        explanation: expect.stringMatching(/^Partially read\./),
      },
    ]);
  });

  it("keeps handwriting for the lecturer but out of everything generation reads", () => {
    const { doc, jobId, target } = buildNativeMixedDoc();
    const read = (newlyRecoveredText: string[]) =>
      normalizeHybridPdfDocument({
        nativeDocument: doc,
        pdfPages: digitalPage,
        jobId,
        targetResults: [
          {
            kind: "observation",
            target,
            provenance: makeVisionProvenance(target),
            observation: makeBaseObservation(target.regionId, {
              newlyRecoveredText,
              handwrittenText: ["The moon melts rivers", " ", "Wrong, see me"],
            }),
          },
        ],
      }).document;
    const note = {
      code: "handwriting",
      severity: "note",
      message: "Handwritten notes were found and left out.",
      location: { unit: "page", numbers: [1] },
    };

    const marked = read(["4. Name one process that shapes a river."]);
    expect(marked.status).toBe("ready");
    expect(marked.ingestion?.auxiliaryContent).toMatchObject([
      {
        kind: "handwriting",
        origin: "ai",
        text: "The moon melts rivers\nWrong, see me",
        provenance: target.expectedProvenance,
        visualAssetIds: [target.visualAsset.id],
      },
    ]);
    const understanding = buildSourceUnderstanding(marked);
    expect(understanding.readiness).toEqual({ state: "ready", reasons: [note] });
    const context = resolveSourceContext([{ documentId: marked.id }], [marked]);
    expect(context.ok).toBe(true);
    const visible = JSON.stringify([marked.segments, understanding, context]);
    expect(visible).toContain("Name one process");
    expect(visible).not.toMatch(/melts|see me/);

    // An image with only handwriting has been read. It must not be reported as a gap.
    const answers = read([]);
    expect(answers.ingestion?.unresolvedVisuals[0]?.explanation).toBe(
      "No reading needed. This image holds only handwriting.",
    );
    expect(buildSourceUnderstanding(answers).readiness).toEqual({
      state: "ready",
      reasons: [note],
    });
  });

  it("remaps unrelated native warning indices and upgrades full-page unusable scans cleanly when recovered", () => {
    const docId = randomUUID();
    const jobId = randomUUID();
    const p1UnresolvedId = randomUUID();
    const p2NativeId = randomUUID();
    const p1Prov = makePageProvenance(1);
    const p1Asset = makeVisualAsset(p1Prov);

    // Page 1 is a scanned page (0 native segments), Page 2 has native text with provenance loss.
    const doc = SourceDocumentSchema.parse({
      id: docId,
      fileName: "scan-plus-native.pdf",
      format: "pdf",
      status: "partial",
      segments: [
        {
          id: p2NativeId,
          text: "Native text on page two with page-level provenance.",
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
      ],
      warnings: [
        {
          code: "OMITTED_VISUAL_CONTENT",
          message: "Page 1 full-page scan unresolved.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
        {
          code: "PROVENANCE_UNAVAILABLE",
          message: "Page 2 native provenance unavailable.",
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
      ],
      ingestion: {
        version: SOURCE_INGESTION_SCHEMA_VERSION,
        segmentEvidence: [
          {
            segmentId: p2NativeId,
            kind: "text",
            origin: "native",
            provenance: makePageProvenance(2),
            extractionLosses: [
              {
                reason: "provenance-loss",
                explanation: "No reliable bbox.",
                warningIndex: 1,
              },
            ],
          },
        ],
        visualAssets: [p1Asset],
        auxiliaryContent: [],
        unresolvedVisuals: [
          {
            id: p1UnresolvedId,
            reasonCode: "VISUAL_PROCESSING_DISABLED",
            explanation: "Full-page scan.",
            provenance: p1Prov,
            visualAssetIds: [p1Asset.id],
            warningIndex: 0,
          },
        ],
      },
    });

    const target: VerifiedVisualTargetDescriptor = {
      jobId,
      prospectiveSourceId: doc.id,
      unresolvedVisualId: p1UnresolvedId,
      regionId: "p1-full-page",
      visualAsset: p1Asset,
      expectedProvenance: p1Prov,
    };

    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation: makeBaseObservation("p1-full-page", {
            contentClassification: "document-scan",
            newlyRecoveredText: ["Scanned question 1: Define Newton's second law."],
          }),
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    // Page 1 AI segment precedes Page 2 native segment; Page 1 OMITTED_VISUAL_CONTENT removed;
    // Page 2 PROVENANCE_UNAVAILABLE shifts from index 1 -> index 0 and native extractionLoss remaps!
    expect(result.document.status).toBe("partial");
    expect(result.document.warnings).toHaveLength(1);
    expect(result.document.warnings[0]?.code).toBe("PROVENANCE_UNAVAILABLE");
    expect(
      result.document.segments.map((s) =>
        s.locator?.kind === "pdf-page" ? s.locator.pageNumber : -1,
      ),
    ).toEqual([1, 2]);
    expect(result.document.segments[1]?.id).toBe(p2NativeId);
    expect(result.document.ingestion!.segmentEvidence[1]!.extractionLosses?.[0]?.warningIndex).toBe(
      0,
    );
  });

  it("rejects development mock output and mock provider/model identifiers", () => {
    const { doc, jobId, target } = buildNativeMixedDoc();
    const obs = makeBaseObservation(target.regionId, {
      newlyRecoveredText: ["Synthetic mock text"],
    });

    const cases: Array<Partial<VisionExtractionProvenance>> = [
      { providerKind: "development-mock", isMockDerived: true, providerName: "paperforge-mock" },
      { providerKind: "live-gemini", isMockDerived: true },
      { providerKind: "live-gemini", isMockDerived: false, providerName: "mock-gemini" },
      {
        providerKind: "live-gemini",
        isMockDerived: false,
        returnedModelVersion: "gemini-mock-v1",
      },
    ];

    for (const badProv of cases) {
      let failure: unknown;
      try {
        normalizeHybridPdfDocument({
          nativeDocument: doc,
          pdfPages: digitalPage,
          jobId,
          targetResults: [
            {
              kind: "observation",
              target,
              observation: obs,
              provenance: makeVisionProvenance(target, badProv),
            },
          ],
        });
      } catch (err) {
        failure = err;
      }
      expect(failure).toBeInstanceOf(VisualNormalizationError);
      expect(failure).toMatchObject({ normalizationCode: "MOCK_EVIDENCE_PROHIBITED" });
    }
  });

  it("rejects identity, region, asset hash/dimension, provenance mismatches, and duplicate target results", () => {
    const { doc, jobId, target } = buildNativeMixedDoc();
    const obs = makeBaseObservation(target.regionId, {
      newlyRecoveredText: ["Recovered line"],
    });

    const runWith = (targetResults: HybridVisualTargetResult[]) =>
      normalizeHybridPdfDocument({
        nativeDocument: doc,
        pdfPages: digitalPage,
        jobId,
        targetResults,
      });

    // Mismatched jobId
    expect(() =>
      runWith([
        {
          kind: "observation",
          target,
          observation: obs,
          provenance: makeVisionProvenance(target, { jobId: randomUUID() }),
        },
      ]),
    ).toThrowError(/jobId/);

    // Mismatched prospectiveSourceId
    expect(() =>
      runWith([
        {
          kind: "observation",
          target,
          observation: obs,
          provenance: makeVisionProvenance(target, { prospectiveSourceId: randomUUID() }),
        },
      ]),
    ).toThrowError(/prospectiveSourceId/);

    // Mismatched regionId on observation
    expect(() =>
      runWith([
        {
          kind: "observation",
          target,
          observation: { ...obs, regionId: "wrong-region" },
          provenance: makeVisionProvenance(target),
        },
      ]),
    ).toThrowError(/regionId/);

    // Mismatched asset SHA-256
    expect(() =>
      runWith([
        {
          kind: "observation",
          target,
          observation: obs,
          provenance: makeVisionProvenance(target, { imageSha256: "f".repeat(64) }),
        },
      ]),
    ).toThrowError(/integrity/);

    // Mismatched asset dimensions
    expect(() =>
      runWith([
        {
          kind: "observation",
          target,
          observation: obs,
          provenance: makeVisionProvenance(target, { imageWidthPx: 999 }),
        },
      ]),
    ).toThrowError(/integrity/);

    // Mismatched provenance page
    expect(() =>
      runWith([
        {
          kind: "observation",
          target,
          observation: obs,
          provenance: makeVisionProvenance(target, {
            sourceProvenance: makeRegionProvenance(2, target.regionId),
          }),
        },
      ]),
    ).toThrowError(/sourceProvenance/);

    // Duplicate target results for same unresolvedVisualId
    const validEntry: HybridVisualTargetResult = {
      kind: "observation",
      target,
      observation: obs,
      provenance: makeVisionProvenance(target),
    };
    expect(() => runWith([validEntry, validEntry])).toThrowError(/Duplicate/);
  });

  it("upgrades an unusable image-only scan cleanly to ready when recovered and keeps unusable with NO_USABLE_TEXT when unresolved", () => {
    const docId = randomUUID();
    const jobId = randomUUID();
    const unresolvedId = randomUUID();
    const pageProv = makePageProvenance(1);
    const pageAsset = makeVisualAsset(pageProv);

    const unusableScan = SourceDocumentSchema.parse({
      id: docId,
      fileName: "scanned-worksheet.pdf",
      format: "pdf",
      status: "unusable",
      segments: [],
      warnings: [
        {
          code: "OMITTED_VISUAL_CONTENT",
          message: "Page 1: Full-page scan requires visual recovery.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
        {
          code: "NO_USABLE_TEXT",
          message: "No usable native text was extracted across 1 page(s).",
        },
      ],
      ingestion: {
        version: SOURCE_INGESTION_SCHEMA_VERSION,
        segmentEvidence: [],
        visualAssets: [pageAsset],
        auxiliaryContent: [],
        unresolvedVisuals: [
          {
            id: unresolvedId,
            reasonCode: "VISUAL_PROCESSING_DISABLED",
            explanation: "Full-page scan.",
            provenance: pageProv,
            visualAssetIds: [pageAsset.id],
            warningIndex: 0,
          },
        ],
      },
    });

    const target: VerifiedVisualTargetDescriptor = {
      jobId,
      prospectiveSourceId: unusableScan.id,
      unresolvedVisualId: unresolvedId,
      regionId: "p1-full-page",
      visualAsset: pageAsset,
      expectedProvenance: pageProv,
    };

    const recovered = normalizeHybridPdfDocument({
      nativeDocument: unusableScan,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation: makeBaseObservation("p1-full-page", {
            contentClassification: "document-scan",
            newlyRecoveredText: ["Question 1: State Ohm's law."],
          }),
          provenance: makeVisionProvenance(target),
        },
      ],
    });
    expect(recovered.document.status).toBe("ready");
    expect(recovered.document.warnings).toHaveLength(0);
    expect(recovered.document.segments).toHaveLength(1);
    const resolvedCtx = resolveSourceContext(
      [{ documentId: recovered.document.id }],
      [recovered.document],
    );
    expect(resolvedCtx.ok).toBe(true);

    const handwritten = normalizeHybridPdfDocument({
      nativeDocument: unusableScan,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation: makeBaseObservation("p1-full-page", {
            contentClassification: "document-scan",
            handwrittenText: ["Voltage is current times resistance"],
          }),
          provenance: makeVisionProvenance(target),
        },
      ],
    });
    expect(handwritten.document.segments).toEqual([]);
    expect(buildSourceUnderstanding(handwritten.document).readiness).toMatchObject({
      state: "unusable",
      reasons: [{ code: "empty" }, { code: "handwriting", severity: "note" }],
    });

    const failedScan = normalizeHybridPdfDocument({
      nativeDocument: unusableScan,
      jobId,
      targetResults: [
        {
          kind: "unresolved",
          target,
          reasonCode: "PROVIDER_UNAVAILABLE",
          explanation: "Visual extraction provider was unavailable.",
        },
      ],
    });
    expect(failedScan.document.status).toBe("unusable");
    expect(failedScan.document.segments).toHaveLength(0);
    expect(failedScan.document.warnings.some((w) => w.code === "NO_USABLE_TEXT")).toBe(true);
    expect(failedScan.document.ingestion?.unresolvedVisuals[0]?.reasonCode).toBe(
      "PROVIDER_UNAVAILABLE",
    );
  });

  it("handles ragged table rows as missing cells rather than silent blanks and avoids duplicating emitted diagram labels", () => {
    const { doc, jobId, target } = buildNativeMixedDoc();

    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation: makeBaseObservation(target.regionId, {
            contentClassification: "diagram",
            newlyRecoveredText: ["Sensor Node", "Distinct side annotation"],
            observableComponents: [
              { id: "c1", label: "Sensor Node", componentType: "block", approximatedValue: null },
            ],
            tables: [
              {
                caption: null,
                headers: ["Col A", "Col B"],
                rows: [[{ displayText: "Only A", status: "present" }]], // ragged row missing col 2
              },
            ],
          }),
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    expect(result.document.status).toBe("partial");
    expect(result.suppressedDuplicateTextCount).toBe(1); // "Sensor Node" suppressed against figure component label
    const kinds = result.document.ingestion!.segmentEvidence.map((e) => e.kind);
    expect(kinds).toEqual(["text", "table", "figure", "text"]);
    const tableEv = result.document.ingestion!.segmentEvidence[1]!;
    expect(tableEv.kind === "table" && tableEv.extractionLosses?.[0]?.reason).toBe(
      "omitted-content",
    );
    expect(tableEv.limitations?.some((l) => l.includes("r2c2"))).toBe(true);
    const recoveredTextEv = result.document.ingestion!.segmentEvidence[3]!;
    expect(recoveredTextEv.kind === "text" && recoveredTextEv.recoveredText).toBe(
      "Distinct side annotation",
    );
  });

  it("OBS-P044-014 (R2): preserves recovered visual text across high overlap, near-identical bounds, matching enclosing regionIds, disjoint bounds, broad containers, and page-level provenance while keeping repeated lines and empty-target unresolved status", () => {
    const repeatedInstruction =
      "Measure the voltage across resistor R1 before closing switch S2 at each station.";

    const runScenario = (
      nativeProvenance: SourcePdfProvenance,
      targetProvenance: SourcePdfProvenance,
      recoveredLines: readonly string[],
    ) => {
      const docId = randomUUID();
      const jobId = randomUUID();
      const nativeSegId = randomUUID();
      const unresolvedId = randomUUID();
      const regionId =
        targetProvenance.granularity === "region" && targetProvenance.regionId
          ? targetProvenance.regionId
          : "p1-full-page";
      const asset = makeVisualAsset(targetProvenance);

      const doc = SourceDocumentSchema.parse({
        id: docId,
        fileName: "station-card.pdf",
        format: "pdf",
        status: "partial",
        segments: [
          {
            id: nativeSegId,
            text: repeatedInstruction,
            locator: { kind: "pdf-page", pageNumber: 1 },
          },
        ],
        warnings: [
          {
            code: "OMITTED_VISUAL_CONTENT",
            message: "Page 1 visual region.",
            locator: { kind: "pdf-page", pageNumber: 1 },
          },
        ],
        ingestion: {
          version: SOURCE_INGESTION_SCHEMA_VERSION,
          segmentEvidence: [
            {
              segmentId: nativeSegId,
              kind: "text",
              origin: "native",
              provenance: nativeProvenance,
            },
          ],
          visualAssets: [asset],
          auxiliaryContent: [],
          unresolvedVisuals: [
            {
              id: unresolvedId,
              reasonCode: "VISUAL_PROCESSING_DISABLED",
              explanation: "Raster lab card on page 1.",
              provenance: targetProvenance,
              visualAssetIds: [asset.id],
              warningIndex: 0,
            },
          ],
        },
      });

      const target: VerifiedVisualTargetDescriptor = {
        jobId,
        prospectiveSourceId: doc.id,
        unresolvedVisualId: unresolvedId,
        regionId,
        visualAsset: asset,
        expectedProvenance: targetProvenance,
      };

      return normalizeHybridPdfDocument({
        nativeDocument: doc,
        pdfPages: digitalPage,
        jobId,
        targetResults: [
          {
            kind: "observation",
            target,
            observation: makeBaseObservation(regionId, {
              contentClassification: "mixed-visual",
              newlyRecoveredText: [...recoveredLines],
            }),
            provenance: makeVisionProvenance(target),
          },
        ],
      });
    };

    // 1. Disjoint bounds (top native instruction vs lower raster lab-station card) -> MUST retain!
    const disjoint = runScenario(
      makeRegionProvenance(1, "p1-txt-top", { x0: 0.08, y0: 0.06, x1: 0.9, y1: 0.14 }),
      makeRegionProvenance(1, "p1-r1-card", { x0: 0.12, y0: 0.42, x1: 0.88, y1: 0.72 }),
      ["Station A Card", repeatedInstruction],
    );
    expect(disjoint.suppressedDuplicateTextCount).toBe(0);
    expect(disjoint.document.status).toBe("ready");
    expect(disjoint.document.segments).toHaveLength(3);
    expect(
      disjoint.document.ingestion!.segmentEvidence.filter((e) => e.origin === "ai"),
    ).toHaveLength(2);
    const aiInstructionSeg = disjoint.document.segments[2]!;
    const aiInstructionEv = disjoint.document.ingestion!.segmentEvidence[2]!;
    expect(aiInstructionEv.kind === "text" && aiInstructionEv.recoveredText).toBe(
      repeatedInstruction,
    );
    expect(aiInstructionSeg.text).toContain(repeatedInstruction);
    const visualCtx = resolveSourceContext(
      [{ documentId: disjoint.document.id, segmentId: aiInstructionSeg.id }],
      [disjoint.document],
    );
    expect(visualCtx.ok).toBe(true);
    if (visualCtx.ok) {
      expect(visualCtx.context.sources[0]?.selectedSegments[0]?.text).toContain(
        repeatedInstruction,
      );
    }

    // 2. Different regionIds with HIGH overlap (IoU ~ 0.86, previously suppressed by R1!) -> MUST retain!
    const highOverlap = runScenario(
      makeRegionProvenance(1, "p1-txt-1", { x0: 0.18, y0: 0.34, x1: 0.76, y1: 0.62 }),
      makeRegionProvenance(1, "p01-r01-embedded-image", {
        x0: 0.17,
        y0: 0.32,
        x1: 0.78,
        y1: 0.64,
      }),
      ["Station C Card", repeatedInstruction],
    );
    expect(highOverlap.suppressedDuplicateTextCount).toBe(0);
    expect(highOverlap.document.status).toBe("ready");
    expect(highOverlap.document.segments).toHaveLength(3);
    expect(
      highOverlap.document.ingestion!.segmentEvidence[2]?.kind === "text" &&
        highOverlap.document.ingestion!.segmentEvidence[2]?.recoveredText,
    ).toBe(repeatedInstruction);

    // 3. Different regionIds with NEAR-IDENTICAL bounds (IoU ~ 0.98, previously suppressed by R1!) -> MUST retain!
    const nearIdentical = runScenario(
      makeRegionProvenance(1, "p1-txt-1", { x0: 0.181, y0: 0.322, x1: 0.779, y1: 0.638 }),
      makeRegionProvenance(1, "p01-r01-embedded-image", {
        x0: 0.18,
        y0: 0.32,
        x1: 0.78,
        y1: 0.64,
      }),
      ["Station D Card", repeatedInstruction],
    );
    expect(nearIdentical.suppressedDuplicateTextCount).toBe(0);
    expect(nearIdentical.document.status).toBe("ready");
    expect(nearIdentical.document.segments).toHaveLength(3);
    expect(
      nearIdentical.document.ingestion!.segmentEvidence[2]?.kind === "text" &&
        nearIdentical.document.ingestion!.segmentEvidence[2]?.recoveredText,
    ).toBe(repeatedInstruction);

    // 4. Matching enclosing regionId and identical bounds -> still represents an enclosing region
    //    without per-span occurrence identity under current PDF worker/Gemini v2 contracts -> MUST retain!
    const sameBox = { x0: 0.1, y0: 0.2, x1: 0.85, y1: 0.52 };
    const sameEnclosingRegion = runScenario(
      makeRegionProvenance(1, "p1-r1-same", sameBox),
      makeRegionProvenance(1, "p1-r1-same", sameBox),
      ["Station E Card", repeatedInstruction],
    );
    expect(sameEnclosingRegion.suppressedDuplicateTextCount).toBe(0);
    expect(sameEnclosingRegion.document.status).toBe("ready");
    expect(sameEnclosingRegion.document.segments).toHaveLength(3);

    // 5. Page-level provenance on native segment -> MUST retain!
    const pageLevelNative = runScenario(
      makePageProvenance(1),
      makeRegionProvenance(1, "p1-r1-card", { x0: 0.12, y0: 0.42, x1: 0.88, y1: 0.72 }),
      [repeatedInstruction],
    );
    expect(pageLevelNative.suppressedDuplicateTextCount).toBe(0);
    expect(pageLevelNative.document.segments).toHaveLength(2);

    // 6. Page-level provenance on visual target (full-page render) -> MUST retain!
    const pageLevelTarget = runScenario(
      makeRegionProvenance(1, "p1-txt-top", { x0: 0.08, y0: 0.06, x1: 0.9, y1: 0.14 }),
      makePageProvenance(1),
      [repeatedInstruction],
    );
    expect(pageLevelTarget.suppressedDuplicateTextCount).toBe(0);
    expect(pageLevelTarget.document.segments).toHaveLength(2);

    // 7. Broad visual container covering a small native text line -> MUST retain!
    const broadContainer = runScenario(
      makeRegionProvenance(1, "p1-txt-top", { x0: 0.12, y0: 0.12, x1: 0.82, y1: 0.17 }),
      makeRegionProvenance(1, "p1-r1-frame", { x0: 0.05, y0: 0.05, x1: 0.95, y1: 0.85 }),
      [repeatedInstruction],
    );
    expect(broadContainer.suppressedDuplicateTextCount).toBe(0);
    expect(broadContainer.document.segments).toHaveLength(2);

    const intraTargetDuplicate = runScenario(
      makeRegionProvenance(1, "p1-txt-top", { x0: 0.08, y0: 0.06, x1: 0.9, y1: 0.14 }),
      makeRegionProvenance(1, "p1-r1-card", { x0: 0.12, y0: 0.42, x1: 0.88, y1: 0.72 }),
      [repeatedInstruction, `  ${repeatedInstruction}  `],
    );
    expect(intraTargetDuplicate.suppressedDuplicateTextCount).toBe(0);
    expect(intraTargetDuplicate.document.segments).toHaveLength(3);
    expect(intraTargetDuplicate.document.status).toBe("ready");

    const emptyRecovery = runScenario(
      makeRegionProvenance(1, "p1-txt-top", { x0: 0.08, y0: 0.06, x1: 0.9, y1: 0.14 }),
      makeRegionProvenance(1, "p1-r1-card", { x0: 0.12, y0: 0.42, x1: 0.88, y1: 0.72 }),
      [],
    );
    expect(emptyRecovery.document.segments).toHaveLength(1);
    expect(emptyRecovery.document.status).toBe("partial");
    expect(emptyRecovery.retainedUnresolvedIds).toHaveLength(1);
    expect(emptyRecovery.document.ingestion?.unresolvedVisuals[0]?.reasonCode).toBe(
      "OTHER_LIMITATION",
    );
  });

  it("OBS-P044-014: never suppresses independently recoverable text using echo strings from omitted or invalid tables, equations, figures, or charts", () => {
    const { doc, jobId, target } = buildNativeMixedDoc();

    const result = normalizeHybridPdfDocument({
      nativeDocument: doc,
      pdfPages: digitalPage,
      jobId,
      targetResults: [
        {
          kind: "observation",
          target,
          observation: makeBaseObservation(target.regionId, {
            contentClassification: "diagram",
            // Omitted table (zero readable cells) has a caption that matches newlyRecoveredText!
            tables: [
              {
                caption: "Table 9. Unreadable Scan Caption",
                headers: [],
                rows: [[{ displayText: "", status: "unreadable" }]],
              },
            ],
            // Omitted figure (component id is whitespace-only -> fails canonical figure validation)
            observableComponents: [
              {
                id: "   ",
                label: "Omitted Diagram Component Label",
                componentType: "block",
                approximatedValue: null,
              },
            ],
            // Omitted chart (no canonical observable title/axes/series/values/trends -> omitted)
            chartObservations: [
              {
                chartType: "bar",
                title: null,
                axes: [],
                seriesLabels: [],
                observableTrends: [],
                approximatedValues: ["Peak near 80%"],
                uncertain: false,
              },
            ],
            // Omitted equation (formatting-only invalid LaTeX & displayText)!
            mathematicalExpressions: [
              {
                latex: "\\displaystyle \\quad",
                displayText: "$$  $$",
                isApproximated: false,
                uncertain: false,
                notes: null,
              },
            ],
            newlyRecoveredText: [
              "Table 9. Unreadable Scan Caption",
              "Omitted Diagram Component Label",
              "Peak near 80%",
              "Independent footnote retained cleanly.",
            ],
          }),
          provenance: makeVisionProvenance(target),
        },
      ],
    });

    // All four invalid structured observations were omitted, so NONE may emit structured segments
    // or suppress independently recoverable text!
    expect(result.suppressedDuplicateTextCount).toBe(0);
    expect(result.document.status).toBe("partial");
    expect(
      result.document.ingestion!.segmentEvidence.filter(
        (ev) => ev.origin === "ai" && ev.kind !== "text",
      ),
    ).toHaveLength(0);
    const recoveredTexts = result.document
      .ingestion!.segmentEvidence.filter((ev) => ev.origin === "ai" && ev.kind === "text")
      .map((ev) => (ev.kind === "text" ? ev.recoveredText : ""));
    expect(recoveredTexts).toEqual([
      "Table 9. Unreadable Scan Caption",
      "Omitted Diagram Component Label",
      "Peak near 80%",
      "Independent footnote retained cleanly.",
    ]);
    expect(result.document.ingestion?.unresolvedVisuals).toMatchObject([
      {
        explanation: expect.stringMatching(/^Partially read\./),
        limitations: expect.arrayContaining([
          "Table contained no readable text cells and could not be emitted as canonical SourceTable evidence.",
        ]),
      },
    ]);
    const tables = {
      code: "tables",
      severity: "gap",
      message: "Some tables could not be fully read.",
      location: { unit: "page", numbers: [1] },
    };
    expect(buildSourceUnderstanding(result.document).readiness).toEqual({
      state: "needs-check",
      reasons: [tables],
    });
    const withOrder = SourceDocumentSchema.parse({
      ...result.document,
      warnings: [
        ...result.document.warnings,
        {
          code: "LAYOUT_UNCERTAIN",
          message: orderCheck,
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
      ],
    });
    expect(buildSourceUnderstanding(withOrder).readiness).toEqual({
      state: "needs-check",
      reasons: [tables, { ...tables, code: "order", severity: "note", message: orderCheck }],
    });
  });
});
