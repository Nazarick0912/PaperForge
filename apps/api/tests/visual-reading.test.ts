import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { checkOutputs } from "./helpers/reading-outputs.js";
import { createCanvas } from "@napi-rs/canvas";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import {
  StructuredModelError,
  type StructuredModelClient,
  type StructuredModelRequest,
} from "../src/services/ai/structured-model.js";
import { runHybridPdfIngestion } from "../src/services/documents/hybrid-ingestion.js";
import { resolveNativePdfLimits } from "../src/services/documents/limits.js";
import { detectDocumentVisualRegions } from "../src/services/documents/pdf/visual-detection.js";
import type { ExtractedPdfWithVisualAssets } from "../src/services/documents/pdf/supervisor.js";
import { extractNativePdfDocument } from "../src/services/documents/pdf/extractor.js";
import { extractStagedPdf, renderingExtractor } from "./helpers/pdf-rendering.js";
import { createCompatibleVisionService } from "../src/services/documents/vision/compatible-provider.js";
import { isBlankVisual } from "../src/services/documents/visual-triage.js";
import { buildSourceUnderstanding } from "../src/services/documents/understanding/builder.js";
import {
  buildSyntheticPdf,
  makePatternedRgbImage,
  makeSolidRgbImage,
  pdfImageOp,
  pdfTextOp,
} from "./helpers/synthetic-pdf.js";

const root = mkdtempSync(path.join(tmpdir(), "paperforge-visual-priority-"));
const local = openLocalPersistence(root);
const stagingRootDir = local.resolveVisualStagingRoot();
const picture = makePatternedRgbImage("Diagram", 100, 80, "diagram-mixed");
const scan = {
  width: 180,
  height: 140,
  images: [picture],
  operations: [pdfImageOp("Diagram", 0, 0, 180, 140)],
};
const input = {
  fileName: "scans.pdf",
  format: "pdf" as const,
  content: buildSyntheticPdf(Array.from({ length: 5 }, () => scan)),
};
const authorization = { authorized: true as const, purpose: "Synthetic visual test" };
let extracted: ExtractedPdfWithVisualAssets;

beforeAll(async () => {
  extracted = await renderingExtractor().extractWithVisualAssets(input, {
    stagingRootDir,
  });
  expect(extracted.visualAssets).toHaveLength(5);
});
afterAll(() => {
  extracted?.cleanupStaging();
  local.close();
  rmSync(root, { recursive: true, force: true });
});

function pageOf(request: StructuredModelRequest) {
  return Number(/physicalPageNumber: (\d+)/.exec(request.userText)?.[1]);
}
function answer(request: StructuredModelRequest, overrides: Record<string, unknown> = {}) {
  return {
    text: JSON.stringify({
      regionId: /- regionId: (\S+)/.exec(request.userText)?.[1],
      contentClassification: "document-scan",
      newlyRecoveredText: ["Recovered " + pageOf(request)],
      handwrittenText: [],
      tables: [],
      mathematicalExpressions: [],
      observableComponents: [],
      observableRelationships: [],
      chartObservations: [],
      ...overrides,
      optionalInterpretation: null,
      unreadableOrUncertain: [],
      extractionLimitations: [],
    }),
  };
}
function run(
  generate: StructuredModelClient["generate"],
  {
    controller = new AbortController(),
    remaining = (): number => 120000,
    concurrency = 2,
    pdf = extracted,
  } = {},
) {
  const persist = vi.fn(() => []);
  const progress: number[] = [];
  const result = runHybridPdfIngestion({
    jobId: randomUUID(),
    input,
    liveInferenceAuthorization: authorization,
    signal: controller.signal,
    getRemainingDeadlineMs: remaining,
    checkDeadline() {
      controller.signal.throwIfAborted();
      if (remaining() <= 0) throw new Error("deadline");
    },
    onStageChange(update) {
      if (update.status === "extracting-visuals") progress.push(update.visualProgress!.completed);
    },
    runtime: {
      extractor: { active: false, extractWithVisualAssets: async () => pdf },
      stagingRootDir,
      usageLedger: local.usageLedger,
      persistWithVisualAssets: persist,
      visionService: createCompatibleVisionService(
        { provider: "openai-compatible", modelId: "offline", generate },
        120000,
      ),
      concurrency,
      isAvailable: () => ({ available: true }),
    },
  });
  return { result, progress, persist };
}

it("ignores white, transparent and speckled pixels but keeps a faint line", () => {
  const canvas = createCanvas(300, 200);
  const ctx = canvas.getContext("2d");
  expect(isBlankVisual(canvas)).toBe(true);
  ctx.fillStyle = "#f9f9f9";
  ctx.fillRect(0, 0, 300, 200);
  expect(isBlankVisual(canvas)).toBe(true);
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 300, 200);
  expect(isBlankVisual(canvas)).toBe(true);
  ctx.fillStyle = "black";
  for (let i = 0; i < 22; i++) ctx.fillRect(i * 10, 0, 1, 1);
  expect(isBlankVisual(canvas)).toBe(true);
  ctx.fillStyle = "#fafafa";
  ctx.fillRect(70, 140, 60, 1);
  expect(isBlankVisual(canvas)).toBe(false);
  ctx.fillStyle = "red";
  ctx.fillRect(0, 0, 300, 200);
  ctx.fillStyle = "blue";
  ctx.fillRect(90, 55, 80, 30);
  expect(isBlankVisual(canvas)).toBe(false);
});

it("requests full-page reading at the same symbol loss threshold as readiness", () => {
  const text = "Definition ".repeat(20) + "\uE000 + \uE001 = \uE002";
  const page = {
    pageNumber: 1,
    extractedNativeText: text,
    nativeTextBlocks: [
      {
        id: "block",
        text,
        hasCorruptedChars: true,
        corruptedCharCount: 3,
        hasProvenanceLoss: false,
      },
    ],
    embeddedImages: [],
    vectorCandidates: [],
    tableCandidates: [],
    unsupportedVisualOperators: [],
    oversizedImageRemovedCount: 0,
    visualInspectionIncomplete: false,
    visualInspectionLimitations: [],
    readingOrderUncertain: false,
  };
  expect(detectDocumentVisualRegions([page], resolveNativePdfLimits(), true)[0]).toMatchObject({
    pageRouting: "native-plus-full-page",
    escalationCause: "unreadable-text",
  });
});

it("includes nearby labels outside a diagram crop and excludes distant prose", () => {
  const page = {
    pageNumber: 1,
    extractedNativeText: "Diagram label\nUnrelated text",
    nativeTextBlocks: [0.34, 0.12].map((y0, index) => ({
      id: String(index),
      text: index ? "Unrelated text" : "Diagram label",
      bounds: { x0: 0.35, y0, x1: 0.55, y1: y0 + 0.03 },
      hasCorruptedChars: false,
      corruptedCharCount: 0,
      hasProvenanceLoss: false,
    })),
    embeddedImages: [],
    vectorCandidates: [
      {
        id: "graphic",
        bbox: { x0: 0.2, y0: 0.4, x1: 0.75, y1: 0.6 },
        primitiveCount: 6,
        hasStroke: true,
        hasFill: false,
        hasCurves: true,
        isGridLike: false,
        isDecorativeCandidate: false,
        notes: [],
      },
    ],
    tableCandidates: [],
    unsupportedVisualOperators: [],
    oversizedImageRemovedCount: 0,
    visualInspectionIncomplete: false,
    visualInspectionLimitations: [],
    readingOrderUncertain: false,
  };
  const [result] = detectDocumentVisualRegions([page], resolveNativePdfLimits(), true);
  const top = result?.proposedVisualRegions[0]?.bbox.y0;
  expect(top).toBeLessThanOrEqual(0.34);
  expect(top).toBeGreaterThan(0.15);
});

it("only excuses an image-only end page when the rendered page is blank or decorative", async () => {
  const white = { ...scan, images: [makeSolidRgbImage("Diagram", 100, 80, [255, 255, 255])] };
  const body = { width: 180, height: 140, operations: [pdfTextOp("Flowering plants", 10, 80, 12)] };
  const read = async (last: typeof scan) => {
    const { document } = await extractNativePdfDocument({
      fileName: input.fileName,
      content: buildSyntheticPdf([white, body, last]),
    });
    return buildSourceUnderstanding(document).readiness;
  };
  expect(await read(white)).toEqual({ state: "ready", reasons: [] });
  expect(await read(scan)).toMatchObject({
    state: "needs-check",
    reasons: [{ code: "unread", location: { numbers: [3] } }],
  });
});

it("budgets across the document before staging and joins fragmented figures", async () => {
  const page = (text: string, full = true) => ({
    width: 400,
    height: 300,
    images: [picture],
    operations: [
      ...(full
        ? [pdfImageOp("Diagram", 0, 0, 400, 300)]
        : [pdfImageOp("Diagram", 45, 100, 70, 50), pdfImageOp("Diagram", 250, 100, 75, 55)]),
      pdfTextOp(text, 15, 270, 12),
      pdfTextOp("By the same instructor", 20, 15, 9),
    ],
  });
  const content = buildSyntheticPdf([
    page("A readable summary with a photographic background"),
    page("Two parts of one diagram", false),
    page("CamScanner"),
    page("4"),
  ]);
  const result = await extractStagedPdf(
    { ...input, content },
    { stagingRootDir, combineRegions: true },
    { maxStagedVisualAssetsPerDocument: 3 },
  );
  try {
    expect(result.visualAssets.map((asset) => asset.descriptor.provenance)).toMatchObject([
      { pageNumber: 3, granularity: "page" },
      { pageNumber: 4, granularity: "page" },
      { pageNumber: 2, granularity: "page" },
    ]);
    expect(result.document.ingestion?.unresolvedVisuals).toHaveLength(4);
    expect(result.document.ingestion?.unresolvedVisuals[0]?.reasonCode).toBe(
      "PROCESSING_LIMIT_EXCEEDED",
    );
  } finally {
    result.cleanupStaging();
  }
});

it("distinguishes margin scans, opaque covers and digital backgrounds across retries", async () => {
  const page = { width: 600, height: 800, images: [picture] };
  const margin = pdfImageOp("Diagram", 40, 80, 520, 640);
  const full = pdfImageOp("Diagram", 0, 0, 600, 800);
  const note = pdfTextOp("Oxbow meanders", 100, 500, 12);
  const hidden = note.replace("BT", "BT 3 Tr");
  const content = buildSyntheticPdf([
    { ...page, operations: [margin, note] },
    { ...page, operations: [note, pdfTextOp("Concealed OCR", 100, 400, 12), margin] },
    { ...page, operations: [full, pdfTextOp("Background instruction", 100, 600, 12), note] },
    {
      ...page,
      operations: [
        pdfImageOp("Diagram", 50, 50, 200, 140),
        pdfTextOp("Photosynthesis", 100, 500, 12),
      ],
    },
    { ...page, operations: [pdfTextOp("Visible instruction", 100, 600, 12), hidden] },
    { ...page, operations: [margin, hidden] },
    {
      ...page,
      operations: [
        pdfTextOp("Outside clipping", 100, 500, 12),
        "q 40 80 520 100 re W n",
        margin,
        "Q",
      ],
    },
  ]);
  const pdf = await extractStagedPdf(
    { ...input, content },
    { stagingRootDir, combineRegions: true },
  );
  try {
    const pages = new Map(pdf.pages?.map((p) => [p.pageNumber, p.textLayer]));
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => pages.get(n))).toEqual([
      "mixed",
      "scan",
      "mixed",
      "digital",
      "mixed",
      "scan",
      "mixed",
    ]);
    let attempts = 0;
    const { source } = await run(
      async (request) => {
        const page = pageOf(request);
        if (page === 1 && ++attempts === 1) throw new StructuredModelError("timeout");
        return answer(request, {
          handwrittenText: [page === 4 ? "Photosynthesis" : "Oxbow meanders."],
          newlyRecoveredText:
            page === 1 ? ["Recovered 1", "Ox-bow", "meanders"] : ["Recovered " + page],
        });
      },
      { pdf },
    ).result;
    expect(attempts).toBe(2);
    const text = checkOutputs(source, "Photosynthesis", ["Concealed", "oxbow", "meanders"]);
    expect(text).toContain("Recovered 1");
    expect(text).toContain("Recovered 2");
    expect(text).toContain("Background instruction");
    expect(text).toContain("Visible instruction");
    expect(text).toContain("Outside clipping");
    const { readiness } = buildSourceUnderstanding(source);
    expect(readiness.state).toBe("needs-check");
    expect(readiness.reasons).toContainEqual(
      expect.objectContaining({
        code: "handwriting",
        severity: "gap",
        message: expect.stringContaining("may still be included"),
      }),
    );
  } finally {
    pdf.cleanupStaging();
  }
});

it("checks tiled, partial and transformed scans even with faint or tiny OCR", async () => {
  const page = { width: 600, height: 800, images: [picture] };
  const tiles = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      pdfImageOp("Diagram", 0, (i * 800) / count, 600, 800 / count),
    );
  const note = pdfTextOp("StudentA", 100, 398, 12);
  const inset = pdfImageOp("Diagram", 0, 0, 600, 400);
  const pages = [
    { ...page, operations: [note, ...tiles(2)] },
    { ...page, operations: [note, ...tiles(16)] },
    {
      ...page,
      operations: [pdfImageOp("Diagram", 0, 0, 600, 59 * 8), pdfTextOp("StudentA", 100, 150, 12)],
    },
    { ...page, rotate: 90, operations: [...tiles(2), note] },
    { ...page, rotate: 270, cropBox: [30, 30, 570, 770], operations: [inset, note] },
    { ...page, operations: [inset, "0.999 g", note] },
    { ...page, operations: [inset, pdfTextOp("StudentA", 100, 150, 0.5)] },
    // Two separate 5% images hit the mixed threshold, even away from the text.
    {
      ...page,
      operations: [
        pdfImageOp("Diagram", 0, 0, 150, 160),
        pdfImageOp("Diagram", 300, 0, 150, 160),
        note,
      ],
    },
    // A smaller image can still cover the text.
    { ...page, operations: [note, pdfImageOp("Diagram", 80, 360, 150, 160)] },
  ] satisfies Parameters<typeof buildSyntheticPdf>[0];
  const pdf = await extractStagedPdf(
    { ...input, content: buildSyntheticPdf(pages) },
    { stagingRootDir, combineRegions: true },
  );
  try {
    expect(pdf.pages?.map((p) => p.textLayer)).toEqual([
      "scan",
      "scan",
      ...Array<string>(pages.length - 2).fill("mixed"),
    ]);
    expect(pdf.document.segments.filter((s) => s.text.includes("StudentA"))).toHaveLength(
      pages.length,
    );
    const { source } = await run(
      async (request) => answer(request, { handwrittenText: ["StudentA."] }),
      { pdf },
    ).result;
    const text = checkOutputs(source, "Recovered", ["StudentA"]);
    for (let page = 1; page <= pages.length; page++)
      expect(text.split("\n")).toContain("Recovered " + page);
    expect(buildSourceUnderstanding(source).readiness).toMatchObject({
      state: "needs-check",
      reasons: expect.arrayContaining([
        expect.objectContaining({
          code: "handwriting",
          severity: "gap",
          message: expect.stringContaining("may still be included"),
        }),
      ]),
    });
  } finally {
    pdf.cleanupStaging();
  }
});

it("keeps print under a transparent ink layer but not text that may come from a scan", async () => {
  const [width, height] = [1200, 1600];
  const ink = (name: string, alpha: (pixel: number) => number) => ({
    ...makeSolidRgbImage(name, width, height, [200, 20, 20]),
    alphaData: Uint8Array.from({ length: width * height }, (_, pixel) => alpha(pixel)),
  });
  const page = {
    width: 600,
    height: 800,
    images: [
      picture,
      ink("Ink", (pixel) => (pixel % width < 40 ? 255 : 0)),
      ink("Sheet", () => 255),
    ],
  };
  const full = (name: string) => pdfImageOp(name, 0, 0, 600, 800);
  const print = pdfTextOp("spinWheel(speed);", 100, 500, 12);
  const other = pdfTextOp("Approved", 100, 300, 12);
  const content = buildSyntheticPdf([
    { ...page, operations: [print, other, full("Ink")] },
    { ...page, operations: [print, other, pdfImageOp("Diagram", 400, 600, 60, 60), full("Ink")] },
    { ...page, operations: [full("Diagram"), print, other] },
    { ...page, operations: [full("Ink"), print, other] },
    { ...page, operations: [full("Diagram"), print, other, full("Ink")] },
    { ...page, operations: [print, other.replace("BT", "BT 3 Tr"), full("Ink")] },
    { ...page, operations: [print, full("Diagram"), other] },
    { ...page, operations: [print, other, "q 0 0 600 800 re W n", full("Sheet"), "Q"] },
  ]);
  const pdf = await renderingExtractor().extractWithVisualAssets(
    { ...input, content },
    { stagingRootDir, combineRegions: true },
  );
  try {
    const layers = pdf.pages!.map((p) => p.textLayer);
    expect(layers).toEqual(["annotated", "annotated", ...Array<string>(6).fill("mixed")]);
    const { source } = await run(
      async (request) => answer(request, { handwrittenText: ["SpinWheel (speed)"] }),
      { pdf },
    ).result;
    const kept = source.segments.filter(({ text }) => text.includes("spinWheel"));
    expect(kept.map(({ locator }) => locator)).toEqual([
      { kind: "pdf-page", pageNumber: 1 },
      { kind: "pdf-page", pageNumber: 2 },
    ]);
    expect(buildSourceUnderstanding(source).readiness.reasons).toContainEqual(
      expect.objectContaining({
        code: "handwriting",
        severity: "gap",
        message: expect.stringContaining("may still be included"),
      }),
    );
  } finally {
    pdf.cleanupStaging();
  }
});

it("drops an OCR answer hidden under opaque ink but keeps print under strokes and highlighter", async () => {
  const [width, height] = [600, 800];
  const overlay = (name: string, alpha: (x: number, y: number) => number, rows = height) => ({
    ...makeSolidRgbImage(name, width, rows, [240, 220, 40]),
    alphaData: Uint8Array.from({ length: width * rows }, (_, i) =>
      alpha(i % width, Math.floor(i / width)),
    ),
  });
  const between = (value: number, from: number, to: number) => value >= from && value < to;
  const page = {
    width,
    height,
    images: [
      overlay("Strip", (_, y) => (between(y, 600, 750) ? 255 : 0)),
      overlay("Banner", (_, y) => (y < 30 ? 255 : 0), 67),
      overlay("Left", (x, y) => (x < 116 && between(y, 600, 750) ? 255 : 0)),
      overlay("Right", (x, y) => (x >= 126 && between(y, 600, 750) ? 255 : 0)),
      overlay("Marks", (x, y) => {
        const strike = between(y, 295, 297);
        const tick = between(x, 110, 116) && between(y, 280, 310);
        const highlighter = between(y, 385, 405);
        return strike || tick ? 255 : highlighter ? 110 : 0;
      }),
    ],
  };
  const full = (name: string) => pdfImageOp(name, 0, 0, width, height);
  const question = pdfTextOp("Name the largest planet.", 100, 500, 12);
  const label = pdfTextOp("Rocky worlds", 100, 400, 12);
  const native = pdfTextOp("Jupiter", 100, 100, 12);
  const content = buildSyntheticPdf([
    { ...page, operations: [question, label, full("Marks")] },
    { ...page, operations: [question, native, full("Strip")] },
    { ...page, operations: [question, native, pdfImageOp("Banner", 0, 58, 600, 67), label] },
    { ...page, operations: [question, native, full("Left"), full("Right")] },
    { ...page, operations: [question, label, "q 600 60 -60 800 0 0 cm /Marks Do Q"] },
  ]);
  const pdf = await renderingExtractor().extractWithVisualAssets(
    { ...input, content },
    { stagingRootDir, combineRegions: true },
  );
  try {
    expect(pdf.pages!.map((p) => p.textLayer)).toEqual([
      "annotated",
      ...Array<string>(4).fill("mixed"),
    ]);
    const { source } = await run(
      async (request) =>
        answer(request, {
          newlyRecoveredText: [],
          handwrittenText: [pageOf(request) === 1 ? "Rocky worlds" : "Jupiter"],
        }),
      { pdf },
    ).result;
    checkOutputs(
      {
        ...source,
        ingestion: { ...source.ingestion!, auxiliaryContent: [] },
      },
      "Rocky",
      ["Jupiter"],
    );
  } finally {
    pdf.cleanupStaging();
  }
});

it("retains unmarked print with gradients, banners and failed readings", async () => {
  const content = buildSyntheticPdf([
    {
      width: 600,
      height: 800,
      shadings: [{ name: "Sh1" }],
      operations: [
        "q 0 700 600 100 re W n /Sh1 sh Q",
        pdfTextOp("Gradient instruction", 100, 500, 12),
      ],
    },
    {
      ...scan,
      operations: [
        pdfImageOp("Diagram", 0, 90, 180, 50),
        pdfTextOp("Banner instruction", 20, 50, 10),
      ],
    },
    { ...scan, operations: [...scan.operations, pdfTextOp("Background instruction", 15, 80, 10)] },
    {
      width: 600,
      height: 800,
      images: [picture],
      operations: [
        pdfImageOp("Diagram", 20, 40, 120, 160),
        pdfImageOp("Diagram", 20, 40, 120, 160),
        pdfImageOp("Diagram", 300, 40, 120, 160),
        pdfTextOp("Illustrated instruction", 100, 500, 12),
      ],
    },
  ]);
  const pdf = await extractStagedPdf(
    { ...input, content },
    { stagingRootDir, combineRegions: true },
  );
  try {
    const { source } = await run(async (request) => answer(request), { pdf }).result;
    expect(pdf.pages?.[3]?.textLayer).toBe("digital");
    const text = checkOutputs(source, "Gradient");
    expect(text).toContain("Illustrated instruction");
    expect(text).toContain("Banner instruction");
    expect(text).toContain("Background instruction");
    expect(buildSourceUnderstanding(source).readiness).toEqual({ state: "ready", reasons: [] });
    const failed = await run(
      async () => {
        throw new StructuredModelError("network");
      },
      { pdf },
    ).result;
    expect(checkOutputs(failed.source, "Gradient")).toContain("Background instruction");
    expect(buildSourceUnderstanding(failed.source).readiness.state).toBe("needs-check");
  } finally {
    pdf.cleanupStaging();
  }
});

it("keeps output in page order despite retries and out-of-order completions", async () => {
  let active = 0,
    peak = 0;
  const calls = new Map<number, number>();
  let finishSecond!: () => void;
  const secondFinished = new Promise<void>((resolve) => {
    finishSecond = resolve;
  });
  const { result, progress } = run(async (request) => {
    const page = pageOf(request);
    const attempt = (calls.get(page) ?? 0) + 1;
    calls.set(page, attempt);
    peak = Math.max(peak, ++active);
    if (page === 1 && attempt === 1) await secondFinished;
    if (page === 2 && attempt === 1) finishSecond();
    active--;
    if (page === 1 && attempt === 1) throw new StructuredModelError("timeout", 524);
    if (page === 2 && attempt === 1) throw new StructuredModelError("unavailable", 503);
    if (page === 3) throw new StructuredModelError("network");
    if (page === 4) throw new StructuredModelError("http", 400);
    return answer(request);
  });
  const { source } = await result;
  expect(peak).toBe(2);
  expect([...calls.values()]).toEqual([2, 2, 2, 1, 1]);
  expect(progress).toEqual([0, 1, 2, 3, 4, 5]);
  expect(
    source.ingestion?.segmentEvidence.map((i) => i.kind === "text" && i.recoveredText),
  ).toEqual(["Recovered 1", "Recovered 2", "Recovered 5"]);
  expect(source.ingestion?.unresolvedVisuals).toMatchObject([
    { reasonCode: "PROVIDER_UNAVAILABLE", provenance: { pageNumber: 3 } },
    { reasonCode: "PROVIDER_UNAVAILABLE", provenance: { pageNumber: 4 } },
  ]);
});

it("revalidates a malformed answer once, without retrying refusals", async () => {
  const calls = new Map<number, number>();
  const { result, progress } = run(async (request) => {
    const page = pageOf(request);
    const attempt = (calls.get(page) ?? 0) + 1;
    calls.set(page, attempt);
    if ((page === 1 && attempt === 1) || page === 2)
      return {
        text: answer(request).text.replace('"chartObservations":[]', '"chartObservations":null'),
      };
    if (page === 3) throw new StructuredModelError("refused");
    return answer(request);
  });
  const { source } = await result;
  expect([...calls.values()]).toEqual([2, 2, 1, 1, 1]);
  expect(progress).toEqual([0, 1, 2, 3, 4, 5]);
  expect(source.ingestion?.unresolvedVisuals).toMatchObject([
    { reasonCode: "INVALID_EXTRACTION_RESULT", provenance: { pageNumber: 2 } },
    { reasonCode: "INVALID_EXTRACTION_RESULT", provenance: { pageNumber: 3 } },
  ]);
});

it.each(["auth", "quota"] as const)(
  "stops dispatch and retries on %s while settling work in flight",
  async (reason) => {
    const generate = vi.fn(async (request: StructuredModelRequest) => {
      if (pageOf(request) === 1) throw new StructuredModelError(reason);
      await yieldTurn();
      throw new StructuredModelError("timeout");
    });
    const { source, visualProgress } = await run(generate).result;
    expect(generate).toHaveBeenCalledTimes(2);
    expect(visualProgress).toEqual({ completed: 2, total: 5 });
    expect(source.ingestion?.unresolvedVisuals.map((i) => i.reasonCode)).toEqual(
      Array(5).fill("PROVIDER_UNAVAILABLE"),
    );
  },
);

it("respects Retry-After, reduces parallelism and requeues a throttled page once", async () => {
  const calls: number[] = [];
  let active = 0;
  let resume = 0;
  const { result, progress } = run(async (request) => {
    const page = pageOf(request);
    calls.push(page);
    if (calls.length === 1) {
      resume = performance.now() + 40;
      throw new StructuredModelError("rate-limited", 429, 40);
    }
    if (calls.length > 2) {
      expect(performance.now()).toBeGreaterThanOrEqual(resume);
      expect(active).toBe(0);
    }
    active++;
    await yieldTurn();
    active--;
    return answer(request);
  });
  const { source } = await result;
  expect(calls).toEqual([1, 2, 3, 4, 5, 1]);
  expect(progress).toEqual([0, 1, 2, 3, 4, 5]);
  expect(source.ingestion?.unresolvedVisuals).toEqual([]);
});

it("does not wait past the job deadline for a throttled provider", async () => {
  const generate = vi.fn(async () => {
    throw new StructuredModelError("rate-limited", 429, 180000);
  });
  const { source, visualProgress } = await run(generate, { concurrency: 1 }).result;
  expect(generate).toHaveBeenCalledTimes(1);
  expect(visualProgress).toEqual({ completed: 1, total: 5 });
  expect(source.ingestion?.unresolvedVisuals.map((i) => i.reasonCode)).toEqual([
    "PROVIDER_UNAVAILABLE",
    ...Array(4).fill("PROCESSING_LIMIT_EXCEEDED"),
  ]);
});

it("counts dispatched timeouts once and leaves time for finalization", async () => {
  let left = 30000;
  const generate = vi.fn(async () => {
    left = 14999;
    throw new StructuredModelError("timeout");
  });
  const { source, visualProgress } = await run(generate, { remaining: () => left, concurrency: 1 })
    .result;
  expect(generate).toHaveBeenCalledTimes(1);
  expect(visualProgress).toEqual({ completed: 1, total: 5 });
  expect(source.ingestion?.unresolvedVisuals.map((i) => i.reasonCode)).toEqual([
    "PROVIDER_UNAVAILABLE",
    ...Array(4).fill("PROCESSING_LIMIT_EXCEEDED"),
  ]);
});

it.each(["cancel", "deadline"])(
  "settles workers before returning on %s and saves nothing",
  async (kind) => {
    const controller = new AbortController();
    let left = 60000,
      active = 0;
    const generate = vi.fn(async (request: StructuredModelRequest) => {
      active++;
      await yieldTurn();
      if (kind === "cancel") controller.abort(new Error("cancel"));
      else left = 0;
      active--;
      return answer(request);
    });
    const { result, persist } = run(generate, { controller, remaining: () => left });
    await expect(result).rejects.toThrow(kind);
    expect(active).toBe(0);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(persist).not.toHaveBeenCalled();
  },
);

it("extends only compatible hybrid jobs to fifteen minutes", async () => {
  const env = parseEnv({
    NODE_ENV: "test",
    PAPERFORGE_VISION_MODE: "openai-compatible",
    AI_BASE_URL: "http://127.0.0.1:1/v1",
    AI_MODEL: "offline",
  });
  const { jobs } = createIngestionRuntime({ local, env });
  vi.useFakeTimers();
  try {
    for (const mode of ["native-only", "hybrid"] as const) {
      const ticket = jobs.admit({ mode, liveInferenceAuthorization: authorization });
      if (ticket.kind !== "admitted") throw new Error(ticket.kind);
      try {
        vi.advanceTimersByTime(300000);
        expect(ticket.signal.aborted).toBe(mode === "native-only");
        vi.advanceTimersByTime(600000);
        expect(ticket.signal.reason).toBe("deadline");
      } finally {
        ticket.abandon();
      }
    }
  } finally {
    vi.useRealTimers();
    await jobs.shutdown();
  }
});

it("reads past twenty scans, skips a blank before dispatch and uses the configured concurrency", async () => {
  const white = { ...picture, rgbData: new Uint8Array(picture.rgbData.length).fill(255) };
  const content = buildSyntheticPdf([
    { ...scan, images: [white] },
    ...Array.from({ length: 21 }, () => scan),
  ]);
  let active = 0,
    peak = 0;
  const generate = vi.fn(async (request: StructuredModelRequest) => {
    peak = Math.max(peak, ++active);
    await yieldTurn();
    active--;
    return answer(request);
  });
  const env = parseEnv({
    NODE_ENV: "test",
    PAPERFORGE_VISION_MODE: "openai-compatible",
    AI_BASE_URL: "http://127.0.0.1:1/v1",
    AI_MODEL: "offline",
    PAPERFORGE_VISION_CONCURRENCY: "4",
  });
  const { jobs } = createIngestionRuntime({
    local,
    env,
    client: { provider: "openai-compatible", modelId: "offline", generate },
  });
  try {
    const ticket = jobs.admit({ mode: "hybrid", liveInferenceAuthorization: authorization });
    if (ticket.kind !== "admitted") throw new Error(ticket.kind);
    const { jobId } = ticket.accept({ ...input, content });
    await vi.waitFor(() => expect(jobs.processing).toBe(false), { timeout: 15_000 });
    const job = jobs.get(jobId);
    if (job?.status !== "completed") throw new Error(JSON.stringify(job));
    expect(job.visualProgress).toEqual({ completed: 21, total: 22 });
    expect(peak).toBe(4);
    expect(generate).toHaveBeenCalledTimes(21);
    expect(
      local.repositories.sources.get(job.sourceId)?.document.ingestion?.unresolvedVisuals,
    ).toMatchObject([
      {
        reasonCode: "OTHER_LIMITATION",
        explanation: expect.stringMatching(/^No reading needed\./),
        provenance: { pageNumber: 1 },
      },
    ]);
  } finally {
    await jobs.shutdown();
  }
});
