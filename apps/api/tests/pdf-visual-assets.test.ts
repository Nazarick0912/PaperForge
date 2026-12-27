import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { SourceDocumentSchema, type SourceDocument } from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openLocalPersistence,
  type SourceVisualAssetMapping,
} from "../src/infrastructure/database/index.js";
import {
  DEC002_NATIVE_PDF_LIMITS,
  ServiceError,
  createNativePdfDocumentExtractor,
  getPdfExtractionFailureReason,
} from "../src/services/index.js";
import { computeBoundedRenderScale } from "../src/services/documents/pdf/canvas-budget.js";
import { extractNativePdfDocument } from "../src/services/documents/pdf/extractor.js";
import { renderingExtractor } from "./helpers/pdf-rendering.js";
import { validateBoundedPngBytes } from "../src/services/documents/pdf/png-validation.js";
import type { WorkerVisualRenderPlan } from "../src/services/documents/pdf/types.js";
import {
  computeBoundedPageCanvasSize,
  computeOutwardPixelCropRect,
} from "../src/services/documents/pdf/visual-renderer.js";
import {
  StagedVisualFileIdSchema,
  createOwnedVisualStagingSession,
  writeStagedPngExclusively,
} from "../src/services/documents/pdf/visual-staging.js";
import { validateAndAttachStagedVisualAssets } from "../src/services/documents/pdf/visual-validation.js";
import {
  buildSyntheticPdf,
  makePatternedRgbImage,
  makeSolidRgbImage,
  pdfImageOp,
  pdfLineOp,
  pdfRectOp,
  pdfRotated90ImageOp,
  pdfRotated90TextOp,
  pdfTextOp,
} from "./helpers/synthetic-pdf.js";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

interface PixelStats {
  readonly width: number;
  readonly height: number;
  readonly blue: number;
  readonly skyBlue: number;
  readonly red: number;
  readonly green: number;
  readonly yellow: number;
  readonly darkInk: number;
  readonly leftBlue: number;
  readonly topRightRed: number;
  readonly bottomRightGreen: number;
}

async function analyzePngPixels(pngBytes: Uint8Array): Promise<PixelStats> {
  const image = await loadImage(Buffer.from(pngBytes));
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);

  let blue = 0;
  let skyBlue = 0;
  let red = 0;
  let green = 0;
  let yellow = 0;
  let darkInk = 0;
  let leftBlue = 0;
  let topRightRed = 0;
  let bottomRightGreen = 0;

  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const idx = (y * image.width + x) * 4;
      const r = data[idx]!;
      const g = data[idx + 1]!;
      const b = data[idx + 2]!;
      if (b > 170 && r < 90 && g > 70 && g < 160) {
        blue += 1;
        if (x < image.width * 0.45) leftBlue += 1;
      }
      if (b > 165 && b - r >= 35) {
        skyBlue += 1;
      }
      if (r > 180 && g < 120 && b < 90) {
        red += 1;
        if (x > image.width * 0.35 && y < image.height * 0.55) topRightRed += 1;
      }
      if (g > 130 && r < 90 && b > 60 && b < 140) {
        green += 1;
        if (x > image.width * 0.35 && y > image.height * 0.45) bottomRightGreen += 1;
      }
      if (r > 210 && g > 190 && b < 70) {
        yellow += 1;
      }
      if (r < 85 && g < 85 && b < 85) {
        darkInk += 1;
      }
    }
  }

  return {
    width: image.width,
    height: image.height,
    blue,
    skyBlue,
    red,
    green,
    yellow,
    darkInk,
    leftBlue,
    topRightRed,
    bottomRightGreen,
  };
}

function makeSmallValidPng(width = 32, height = 24): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#286ed2";
  ctx.fillRect(0, 0, width, height);
  const buf = canvas.toBuffer("image/png");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function makeSyntheticPartialDocument(
  unresolvedCount = 1,
  pageNumber = 1,
  granularity: "region" | "page" = "region",
): SourceDocument {
  const segId = randomUUID();
  const unresolvedVisuals = Array.from({ length: unresolvedCount }, (_, index) => ({
    id: randomUUID(),
    reasonCode: "VISUAL_PROCESSING_DISABLED" as const,
    explanation: `Synthetic visual candidate ${index + 1}.`,
    warningIndex: 0,
    provenance:
      granularity === "page"
        ? { kind: "pdf" as const, pageNumber, granularity: "page" as const }
        : {
            kind: "pdf" as const,
            pageNumber,
            granularity: "region" as const,
            bounds: {
              x0: 0.1 + index * 0.2,
              y0: 0.2,
              x1: Math.min(0.95, 0.28 + index * 0.2),
              y1: 0.45,
            },
          },
  }));

  return SourceDocumentSchema.parse({
    id: randomUUID(),
    fileName: "synthetic-manifest-test.pdf",
    format: "pdf",
    status: "partial",
    segments: [
      {
        id: segId,
        text: "Native text retained alongside synthetic visual regions.",
        locator: { kind: "pdf-page", pageNumber },
      },
    ],
    warnings: [
      {
        code: "OMITTED_VISUAL_CONTENT",
        message: "Synthetic unresolved visuals present.",
      },
    ],
    ingestion: {
      version: 1,
      segmentEvidence: [
        {
          segmentId: segId,
          kind: "text",
          origin: "native",
          provenance: { kind: "pdf", pageNumber, granularity: "page" },
        },
      ],
      visualAssets: [],
      auxiliaryContent: [],
      unresolvedVisuals,
    },
  });
}

let tempRoot: string;
let stagingRoot: string;
const trackedPids = new Set<number>();

function writeMockWorkerScript(name: string, body: string) {
  const scriptPath = path.join(tempRoot, name);
  writeFileSync(scriptPath, body, "utf8");
  return { command: process.execPath, args: [scriptPath] };
}

beforeEach(() => {
  tempRoot = mkdtempSync(path.join(tmpdir(), "paperforge-visual-assets-test-"));
  stagingRoot = path.join(tempRoot, "visual-staging");
  mkdirSync(stagingRoot, { recursive: true });
});

afterEach(async () => {
  for (const pid of trackedPids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
    await expect
      .poll(
        () => {
          try {
            process.kill(pid, 0);
            return true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
            return false;
          }
        },
        { timeout: 5_000 },
      )
      .toBe(false);
  }
  trackedPids.clear();
  vi.clearAllMocks();
  rmSync(tempRoot, { recursive: true, force: true });
});

describe("bounded PNG validation", () => {
  it("accepts valid PNG bytes and rejects corrupted signatures, CRCs, trailing data, missing IDAT, and oversized headers", () => {
    const validPng = makeSmallValidPng(40, 30);
    const ok = validateBoundedPngBytes(validPng, {
      maxByteLength: 1024 * 1024,
      maxPixels: 16_000_000,
      maxDimensionPx: 8192,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.widthPx).toBe(40);
      expect(ok.heightPx).toBe(30);
      expect(ok.sha256).toBe(createHash("sha256").update(validPng).digest("hex"));
    }

    // Wrong signature
    const badSig = new Uint8Array(validPng);
    badSig[0] = 0x00;
    expect(
      validateBoundedPngBytes(badSig, {
        maxByteLength: 1024 * 1024,
        maxPixels: 16_000_000,
        maxDimensionPx: 8192,
      }).ok,
    ).toBe(false);

    // Corrupted CRC on IHDR
    const badCrc = new Uint8Array(validPng);
    badCrc[29] = badCrc[29]! ^ 0xff;
    expect(
      validateBoundedPngBytes(badCrc, {
        maxByteLength: 1024 * 1024,
        maxPixels: 16_000_000,
        maxDimensionPx: 8192,
      }).ok,
    ).toBe(false);

    // Trailing garbage after IEND
    const withTrailing = new Uint8Array(validPng.byteLength + 4);
    withTrailing.set(validPng, 0);
    withTrailing.set([1, 2, 3, 4], validPng.byteLength);
    expect(
      validateBoundedPngBytes(withTrailing, {
        maxByteLength: 1024 * 1024,
        maxPixels: 16_000_000,
        maxDimensionPx: 8192,
      }).ok,
    ).toBe(false);

    // Exceeds maxByteLength
    expect(
      validateBoundedPngBytes(validPng, {
        maxByteLength: validPng.byteLength - 1,
        maxPixels: 16_000_000,
        maxDimensionPx: 8192,
      }).ok,
    ).toBe(false);

    // Exceeds maxPixels (checked strictly from IHDR without decoding)
    expect(
      validateBoundedPngBytes(validPng, {
        maxByteLength: 1024 * 1024,
        maxPixels: 100,
        maxDimensionPx: 8192,
      }).ok,
    ).toBe(false);

    // Exceeds maxDimensionPx
    expect(
      validateBoundedPngBytes(validPng, {
        maxByteLength: 1024 * 1024,
        maxPixels: 16_000_000,
        maxDimensionPx: 20,
      }).ok,
    ).toBe(false);
  });
});

describe("PDF visual rendering fidelity (actual PNG pixel inspection)", () => {
  it("crops a raster diagram with expanded caption bounds while preserving original detection bounds and excluding distant unrelated regions", async () => {
    const diagram = makePatternedRgbImage("ImDiag", 160, 100, "diagram-mixed");
    const yellowDecoy = makeSolidRgbImage("ImDecoy", 90, 90, [245, 225, 25]);
    const pdfBytes = buildSyntheticPdf([
      {
        images: [diagram, yellowDecoy],
        operations: [
          pdfTextOp("Section 1: Signal Partitioning", 72, 730, 16, "F2"),
          pdfImageOp("ImDiag", 72, 470, 220, 140),
          pdfTextOp("Figure 1: Three-region signal diagram.", 72, 452, 10, "F2"),
          // Distant yellow square in lower-right corner
          pdfImageOp("ImDecoy", 450, 80, 100, 100),
        ],
      },
    ]);

    const extractor = renderingExtractor();
    const extracted = await extractor.extractWithVisualAssets(
      { fileName: "raster-diagram-crop.pdf", format: "pdf", content: pdfBytes },
      { stagingRootDir: stagingRoot },
    );

    try {
      expect(SourceDocumentSchema.safeParse(extracted.document).success).toBe(true);
      expect(extracted.document.status).toBe("partial");
      expect(extracted.rejectedAssets).toEqual([]);
      expect(extracted.visualAssets.length).toBeGreaterThanOrEqual(2);

      // Locate the raster diagram crop by pixel analysis and check caption expansion vs detected bounds
      let matchedDiagram = false;
      for (const asset of extracted.visualAssets) {
        const pixels = await analyzePngPixels(asset.bytes);
        expect(pixels.width).toBe(asset.descriptor.widthPx);
        expect(pixels.height).toBe(asset.descriptor.heightPx);
        if (pixels.blue > 250 && pixels.red > 250 && pixels.green > 250) {
          matchedDiagram = true;
          // Must NOT have captured the distant yellow decoy box!
          expect(pixels.yellow).toBeLessThan(10);
          expect(asset.descriptor.kind).toBe("rendered-region");

          const unresolved = extracted.document.ingestion!.unresolvedVisuals.find(
            (uv) => uv.id === asset.unresolvedVisualId,
          );
          expect(unresolved).toBeDefined();
          expect(unresolved!.visualAssetIds).toEqual([asset.assetId]);

          // Original detected bounds vs actual rendered crop extent (caption + outward rounding expansion)
          if (
            unresolved!.provenance.kind === "pdf" &&
            unresolved!.provenance.granularity === "region" &&
            asset.descriptor.provenance.kind === "pdf" &&
            asset.descriptor.provenance.granularity === "region"
          ) {
            const det = unresolved!.provenance.bounds!;
            const ren = asset.descriptor.provenance.bounds!;
            // Rendered crop encompasses the detected region (outward rounding + caption expansion)
            expect(ren.x0).toBeLessThanOrEqual(det.x0 + 0.01);
            expect(ren.y0).toBeLessThanOrEqual(det.y0 + 0.01);
            expect(ren.x1).toBeGreaterThanOrEqual(det.x1 - 0.01);
            expect(ren.y1).toBeGreaterThanOrEqual(det.y1 - 0.01);
            // Caption below diagram expanded y1 beyond the tighter detected raster box
            expect(ren.y1).toBeGreaterThan(det.y1);
          }
        }
      }
      expect(matchedDiagram).toBe(true);
    } finally {
      extracted.cleanupStaging();
    }
    expect(existsSync(extracted.stagingJobDir)).toBe(false);
  });

  it("renders meaningful vector diagrams, ruled visual tables, and equation-candidate crops with verified pixel ink", async () => {
    // Page 1: Vector flowchart
    // Page 2: Ruled grid table
    // Page 3: Vector fraction bar with stacked numerator/denominator (equation-candidate)
    const tx = 72;
    const ty = 460;
    const colW = 110;
    const rowH = 34;
    const tableOps: string[] = [
      pdfTextOp("Experimental Table Measurements", 72, 720, 16, "F2"),
      pdfRectOp({
        x: tx,
        y: ty + 3 * rowH,
        width: colW * 4,
        height: rowH,
        fillRgb: [0.16, 0.43, 0.82],
      }),
    ];
    for (let r = 0; r <= 4; r += 1) {
      tableOps.push(pdfLineOp(tx, ty + r * rowH, tx + colW * 4, ty + r * rowH, 1.5));
    }
    for (let c = 0; c <= 4; c += 1) {
      tableOps.push(pdfLineOp(tx + c * colW, ty, tx + c * colW, ty + 4 * rowH, 1.5));
    }
    tableOps.push(
      pdfTextOp("Trial", tx + 10, ty + 3 * rowH + 12, 11, "F2"),
      pdfTextOp("Run A", tx + 10, ty + 2 * rowH + 12, 11, "F1"),
      pdfTextOp("Run B", tx + 10, ty + 1 * rowH + 12, 11, "F1"),
      pdfTextOp("Run C", tx + 10, ty + 12, 11, "F1"),
      pdfTextOp("Table 1: Controlled results.", tx, ty - 22, 10, "F2"),
    );

    const pdfBytes = buildSyntheticPdf([
      {
        operations: [
          pdfTextOp("Vector Flowchart Diagram", 72, 720, 16, "F2"),
          pdfRectOp({
            x: 160,
            y: 540,
            width: 180,
            height: 60,
            fillRgb: [0.16, 0.43, 0.82],
            strokeRgb: [0.05, 0.1, 0.25],
            lineWidth: 2,
          }),
          pdfLineOp(250, 540, 250, 480, 2, [0.1, 0.1, 0.1]),
          pdfRectOp({
            x: 160,
            y: 420,
            width: 180,
            height: 60,
            fillRgb: [0.14, 0.65, 0.37],
            strokeRgb: [0.05, 0.25, 0.1],
            lineWidth: 2,
          }),
          pdfTextOp("Figure 1: Pipeline stages.", 160, 398, 10, "F2"),
        ],
      },
      { operations: tableOps },
      {
        operations: [
          pdfTextOp("Mathematical Derivation", 72, 720, 16, "F2"),
          pdfTextOp("Consider the rational ratio shown below:", 72, 684, 12, "F1"),
          pdfTextOp("x + 1", 215, 586, 13, "F1"),
          pdfLineOp(195, 578, 285, 578, 1.8, [0.05, 0.05, 0.05]),
          pdfTextOp("2y + 3", 212, 560, 13, "F1"),
        ],
      },
    ]);

    const extractor = renderingExtractor();
    const extracted = await extractor.extractWithVisualAssets(
      { fileName: "vector-table-equation.pdf", format: "pdf", content: pdfBytes },
      { stagingRootDir: stagingRoot },
    );

    try {
      expect(SourceDocumentSchema.safeParse(extracted.document).success).toBe(true);
      expect(extracted.document.status).toBe("partial");
      // Never fabricate AI-derived evidence segments in B1
      expect(
        extracted.document.ingestion!.segmentEvidence.every((ev) => ev.origin === "native"),
      ).toBe(true);

      const p1Assets = extracted.visualAssets.filter(
        (a) => a.descriptor.provenance.kind === "pdf" && a.descriptor.provenance.pageNumber === 1,
      );
      const p2Assets = extracted.visualAssets.filter(
        (a) => a.descriptor.provenance.kind === "pdf" && a.descriptor.provenance.pageNumber === 2,
      );
      const p3Assets = extracted.visualAssets.filter(
        (a) => a.descriptor.provenance.kind === "pdf" && a.descriptor.provenance.pageNumber === 3,
      );

      expect(p1Assets.length).toBeGreaterThanOrEqual(1);
      expect(p2Assets.length).toBeGreaterThanOrEqual(1);
      expect(p3Assets.length).toBeGreaterThanOrEqual(1);

      const p1Pixels = await analyzePngPixels(p1Assets[0]!.bytes);
      expect(p1Pixels.blue).toBeGreaterThan(200);
      expect(p1Pixels.green).toBeGreaterThan(200);

      const p2Pixels = await analyzePngPixels(p2Assets[0]!.bytes);
      expect(p2Pixels.blue).toBeGreaterThan(200);
      expect(p2Pixels.darkInk).toBeGreaterThan(100);

      const p3Pixels = await analyzePngPixels(p3Assets[0]!.bytes);
      expect(p3Pixels.darkInk).toBeGreaterThan(50);
    } finally {
      extracted.cleanupStaging();
    }
  });

  it("handles /Rotate 90, /CropBox inset, edge-hugging regions, low-DPI scanned pages, and shading full-page fallback accurately", async () => {
    const diagram = makePatternedRgbImage("ImDiag", 150, 100, "diagram-mixed");
    const yellowOutside = makeSolidRgbImage("ImOutside", 80, 80, [250, 230, 20]);
    const lowDpiScan = makePatternedRgbImage("ImScan", 300, 390, "diagram-mixed");

    const pdfBytes = buildSyntheticPdf([
      // Page 1: /Rotate 90 with upright rotated diagram
      {
        width: 612,
        height: 792,
        rotate: 90,
        images: [diagram],
        operations: [
          pdfRotated90TextOp("Rotated Page Heading", 90, 64, 16, "F2"),
          pdfRotated90ImageOp("ImDiag", 490, 420, 240, 160),
        ],
      },
      // Page 2: /CropBox inset with yellow decoy outside CropBox and diagram inside CropBox
      {
        width: 612,
        height: 792,
        cropBox: [64, 80, 548, 712],
        images: [yellowOutside, diagram],
        operations: [
          pdfImageOp("ImOutside", 4, 4, 50, 60),
          pdfTextOp("Cropped Interior Title", 96, 650, 15, "F2"),
          pdfImageOp("ImDiag", 110, 360, 210, 140),
        ],
      },
      // Page 3: Region hugging the top-right page boundary (clamping + outward rounding)
      {
        width: 612,
        height: 792,
        images: [diagram],
        operations: [
          pdfTextOp("Page Boundary Clamping Check", 72, 720, 15, "F2"),
          pdfImageOp("ImDiag", 460, 670, 152, 122),
        ],
      },
      // Page 4: Low-DPI full-page image-only scan (native resolution preserved without upscaling)
      {
        width: 612,
        height: 792,
        images: [lowDpiScan],
        operations: [pdfImageOp("ImScan", 0, 0, 612, 792)],
      },
      // Page 5: Unsupported shadingFill operator requiring single full-page fallback (no redundant crops)
      {
        width: 612,
        height: 792,
        shadings: [{ name: "Sh1" }],
        operations: [
          pdfTextOp("Gradient Shading Fallback Page", 72, 720, 15, "F2"),
          "q 72 200 440 320 re W n /Sh1 sh Q",
        ],
      },
    ]);

    const extractor = renderingExtractor();
    const extracted = await extractor.extractWithVisualAssets(
      { fileName: "geometry-and-fallbacks.pdf", format: "pdf", content: pdfBytes },
      { stagingRootDir: stagingRoot },
    );

    try {
      expect(SourceDocumentSchema.safeParse(extracted.document).success).toBe(true);
      expect(extracted.rejectedAssets).toEqual([]);

      const assetsOnPage = (pageNum: number) =>
        extracted.visualAssets.filter(
          (a) =>
            a.descriptor.provenance.kind === "pdf" &&
            a.descriptor.provenance.pageNumber === pageNum,
        );

      // Page 1 (/Rotate 90): upright orientation verified via leftBlue, topRightRed, bottomRightGreen!
      const p1 = assetsOnPage(1);
      expect(p1).toHaveLength(1);
      expect(p1[0]!.descriptor.kind).toBe("rendered-region");
      const p1Pix = await analyzePngPixels(p1[0]!.bytes);
      expect(p1Pix.leftBlue).toBeGreaterThan(200);
      expect(p1Pix.topRightRed).toBeGreaterThan(200);
      expect(p1Pix.bottomRightGreen).toBeGreaterThan(200);

      // Page 2 (/CropBox): interior diagram rendered, out-of-crop yellow decoy completely excluded!
      const p2 = assetsOnPage(2);
      expect(p2).toHaveLength(1);
      const p2Pix = await analyzePngPixels(p2[0]!.bytes);
      expect(p2Pix.blue).toBeGreaterThan(200);
      expect(p2Pix.red).toBeGreaterThan(200);
      expect(p2Pix.green).toBeGreaterThan(200);
      expect(p2Pix.yellow).toBe(0);

      // Page 3 (boundary region): valid clamped bounds within [0, 1] and rendered diagram colors present!
      const p3 = assetsOnPage(3);
      expect(p3).toHaveLength(1);
      expect(p3[0]!.descriptor.provenance.kind).toBe("pdf");
      if (
        p3[0]!.descriptor.provenance.kind === "pdf" &&
        p3[0]!.descriptor.provenance.granularity === "region"
      ) {
        const b = p3[0]!.descriptor.provenance.bounds!;
        expect(b.x0).toBeGreaterThanOrEqual(0);
        expect(b.y0).toBeGreaterThanOrEqual(0);
        expect(b.x1).toBeLessThanOrEqual(1);
        expect(b.y1).toBeLessThanOrEqual(1);
        expect(b.x1).toBeGreaterThan(0.95);
        expect(b.y0).toBeLessThan(0.05);
      }
      const p3Pix = await analyzePngPixels(p3[0]!.bytes);
      expect(p3Pix.blue).toBeGreaterThan(200);

      // Page 4 (low-DPI full-page scan): single rendered-page asset at native low-DPI size (<= 310x400), never upscaled!
      const p4 = assetsOnPage(4);
      expect(p4).toHaveLength(1);
      expect(p4[0]!.descriptor.kind).toBe("rendered-page");
      expect(p4[0]!.descriptor.widthPx).toBeLessThanOrEqual(310);
      expect(p4[0]!.descriptor.heightPx).toBeLessThanOrEqual(400);
      const p4Pix = await analyzePngPixels(p4[0]!.bytes);
      expect(p4Pix.blue).toBeGreaterThan(500);
      expect(p4Pix.red).toBeGreaterThan(500);

      // Page 5 (unsupported shadingFill): single rendered-page fallback (no redundant region crops) with rendered blue gradient!
      const p5 = assetsOnPage(5);
      expect(p5).toHaveLength(1);
      expect(p5[0]!.descriptor.kind).toBe("rendered-page");
      const p5Pix = await analyzePngPixels(p5[0]!.bytes);
      expect(p5Pix.skyBlue).toBeGreaterThan(500);
    } finally {
      extracted.cleanupStaging();
    }
  });

  it("enforces maxStagedVisualAssetsPerDocument, maxVisualAssetBytes, and maxAggregateStagedVisualBytes while keeping explicit unresolved limitations", async () => {
    const img1 = makePatternedRgbImage("Im1", 160, 100, "diagram-mixed");
    const img2 = makePatternedRgbImage("Im2", 160, 100, "checker-green");
    const img3 = makePatternedRgbImage("Im3", 160, 100, "diag-blue");
    const threeRegionPdf = buildSyntheticPdf([
      {
        images: [img1, img2, img3],
        operations: [
          pdfTextOp("Three Distinct Visual Regions", 72, 740, 15, "F2"),
          pdfImageOp("Im1", 72, 540, 180, 120),
          pdfImageOp("Im2", 340, 540, 180, 120),
          pdfImageOp("Im3", 72, 260, 180, 120),
        ],
      },
    ]);

    // 1. Maximum staged file count limit = 1 -> first visual staged, remaining 2 carry explicit limitation.
    const countLimitedExtractor = renderingExtractor({ maxStagedVisualAssetsPerDocument: 1 });
    const countResult = await countLimitedExtractor.extractWithVisualAssets(
      { fileName: "count-capped.pdf", format: "pdf", content: threeRegionPdf },
      { stagingRootDir: stagingRoot },
    );
    try {
      expect(countResult.visualAssets).toHaveLength(1);
      expect(countResult.document.ingestion!.visualAssets).toHaveLength(1);
      const unresolved = countResult.document.ingestion!.unresolvedVisuals;
      expect(unresolved.length).toBeGreaterThanOrEqual(3);
      const unattached = unresolved.filter(
        (uv) => uv.visualAssetIds === undefined || uv.visualAssetIds.length === 0,
      );
      expect(unattached.length).toBeGreaterThanOrEqual(2);
      expect(
        unattached.every((uv) =>
          (uv.limitations ?? []).some((lim) => /per-document staged visual limit/i.test(lim)),
        ),
      ).toBe(true);
    } finally {
      countResult.cleanupStaging();
    }

    // 2. Measure a single PNG size, then set tight maxVisualAssetBytes & maxAggregateStagedVisualBytes.
    const firstPngBytes = countResult.visualAssets[0]!.bytes.byteLength;

    const perFileCappedExtractor = renderingExtractor({
      maxVisualAssetBytes: Math.max(256, Math.floor(firstPngBytes / 2)),
    });
    const perFileResult = await perFileCappedExtractor.extractWithVisualAssets(
      { fileName: "per-file-capped.pdf", format: "pdf", content: threeRegionPdf },
      { stagingRootDir: stagingRoot },
    );
    try {
      expect(perFileResult.visualAssets.length).toBeLessThan(3);
      const limitedUnresolved = perFileResult.document.ingestion!.unresolvedVisuals.filter((uv) =>
        (uv.limitations ?? []).some((lim) => /per-image staging limit/i.test(lim)),
      );
      expect(limitedUnresolved.length).toBeGreaterThanOrEqual(1);
    } finally {
      perFileResult.cleanupStaging();
    }

    const aggregateCappedExtractor = renderingExtractor({
      maxAggregateStagedVisualBytes: firstPngBytes + 512,
    });
    const aggResult = await aggregateCappedExtractor.extractWithVisualAssets(
      { fileName: "aggregate-capped.pdf", format: "pdf", content: threeRegionPdf },
      { stagingRootDir: stagingRoot },
    );
    try {
      expect(aggResult.visualAssets.length).toBeGreaterThanOrEqual(1);
      expect(aggResult.visualAssets.length).toBeLessThan(3);
      const aggLimited = aggResult.document.ingestion!.unresolvedVisuals.filter((uv) =>
        (uv.limitations ?? []).some((lim) => /aggregate document staging limit/i.test(lim)),
      );
      expect(aggLimited.length).toBeGreaterThanOrEqual(1);
    } finally {
      aggResult.cleanupStaging();
    }
  });

  it("keeps dense multi-region pages at region granularity without automatic dense-page full-page escalation", async () => {
    // 10 distinct small interior diagrams spaced apart across one page (total area << 68%)
    const images = Array.from({ length: 10 }, (_, idx) =>
      makePatternedRgbImage(
        `Im${idx + 1}`,
        64,
        48,
        (["diagram-mixed", "checker-green", "diag-blue", "stripes-red", "border-gold"] as const)[
          idx % 5
        ]!,
      ),
    );
    const operations: string[] = [pdfTextOp("Ten Small Distinct Diagrams", 72, 748, 15, "F2")];
    for (let idx = 0; idx < 10; idx += 1) {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = 72 + col * 260;
      const y = 620 - row * 125;
      operations.push(pdfImageOp(`Im${idx + 1}`, x, y, 110, 75));
    }
    const densePdf = buildSyntheticPdf([{ images, operations }]);
    const extractor = renderingExtractor();
    const extracted = await extractor.extractWithVisualAssets(
      { fileName: "ten-regions-no-escalation.pdf", format: "pdf", content: densePdf },
      { stagingRootDir: stagingRoot },
    );
    try {
      expect(extracted.visualAssets).toHaveLength(10);
      expect(extracted.visualAssets.every((a) => a.descriptor.kind === "rendered-region")).toBe(
        true,
      );
      expect(extracted.visualAssets.some((a) => a.descriptor.kind === "rendered-page")).toBe(false);
    } finally {
      extracted.cleanupStaging();
    }
  });
});

function buildSyntheticRenderPlanForDoc(
  doc: SourceDocument,
  jobId: string,
  displayedPageWidthPt = 144,
  displayedPageHeightPt = 144,
): {
  readonly renderPlan: WorkerVisualRenderPlan;
  readonly expectedByUnresolvedId: ReadonlyMap<
    string,
    {
      readonly widthPx: number;
      readonly heightPx: number;
      readonly renderedBounds?: { x0: number; y0: number; x1: number; y1: number };
    }
  >;
} {
  const scalePlan = computeBoundedRenderScale(
    displayedPageWidthPt,
    displayedPageHeightPt,
    DEC002_NATIVE_PDF_LIMITS.analysisRenderDpi,
    DEC002_NATIVE_PDF_LIMITS.maxImageOrRenderPixels,
    DEC002_NATIVE_PDF_LIMITS.maxSurfaceDimensionPx,
  );
  if (!scalePlan.ok) {
    throw new Error("Synthetic test page scale plan must succeed.");
  }
  const pageSize = computeBoundedPageCanvasSize(
    displayedPageWidthPt,
    displayedPageHeightPt,
    scalePlan.scale,
  );
  const pagesByNumber = new Map<number, WorkerVisualRenderPlan["pages"][number]>();
  const targets: WorkerVisualRenderPlan["targets"] = [];
  const expectedByUnresolvedId = new Map<
    string,
    {
      readonly widthPx: number;
      readonly heightPx: number;
      readonly renderedBounds?: { x0: number; y0: number; x1: number; y1: number };
    }
  >();

  for (const uv of doc.ingestion?.unresolvedVisuals ?? []) {
    if (uv.provenance.kind !== "pdf") {
      continue;
    }
    const pageNumber = uv.provenance.pageNumber;
    if (!pagesByNumber.has(pageNumber)) {
      pagesByNumber.set(pageNumber, {
        pageNumber,
        displayedWidthPt: displayedPageWidthPt,
        displayedHeightPt: displayedPageHeightPt,
        rotationDegrees: 0,
        renderScale: scalePlan.scale,
      });
    }
    if (uv.provenance.granularity === "page") {
      targets.push({
        unresolvedVisualId: uv.id,
        pageNumber,
        granularity: "page",
      });
      expectedByUnresolvedId.set(uv.id, {
        widthPx: pageSize.widthPx,
        heightPx: pageSize.heightPx,
      });
    } else if (uv.provenance.bounds !== undefined) {
      const detected = uv.provenance.bounds;
      const intended = {
        x0: Math.max(0, Number((detected.x0 - 0.01).toFixed(6))),
        y0: Math.max(0, Number((detected.y0 - 0.01).toFixed(6))),
        x1: Math.min(1, Number((detected.x1 + 0.01).toFixed(6))),
        y1: Math.min(1, Number((detected.y1 + 0.01).toFixed(6))),
      };
      const crop = computeOutwardPixelCropRect(pageSize.widthPx, pageSize.heightPx, intended);
      targets.push({
        unresolvedVisualId: uv.id,
        pageNumber,
        granularity: "region",
        ...(uv.provenance.regionId !== undefined ? { regionId: uv.provenance.regionId } : {}),
        detectedBounds: detected,
        intendedCropBounds: intended,
      });
      expectedByUnresolvedId.set(uv.id, {
        widthPx: crop.width,
        heightPx: crop.height,
        renderedBounds: crop.actualRenderedBounds,
      });
    }
  }

  return {
    renderPlan: {
      jobId,
      pages: [...pagesByNumber.values()].sort((a, b) => a.pageNumber - b.pageNumber),
      targets,
    },
    expectedByUnresolvedId,
  };
}

describe("staging containment and parent-side visual manifest validation", () => {
  it("validates bounded manifest, rejects individual bad staged files safely, and fails closed on integrity violations", () => {
    // 1. Valid bounded manifest attaches descriptors and links unresolvedVisualIds
    {
      const jobId = randomUUID();
      const session = createOwnedVisualStagingSession(stagingRoot, jobId);
      try {
        const doc = makeSyntheticPartialDocument(1, 1, "region");
        const uv = doc.ingestion!.unresolvedVisuals[0]!;
        const { renderPlan, expectedByUnresolvedId } = buildSyntheticRenderPlanForDoc(doc, jobId);
        const exp = expectedByUnresolvedId.get(uv.id)!;
        const validPng = makeSmallValidPng(exp.widthPx, exp.heightPx);
        const validSha = createHash("sha256").update(validPng).digest("hex");
        const fileId = StagedVisualFileIdSchema.parse(randomUUID());
        writeStagedPngExclusively(session.stagingDir, fileId, validPng);
        const validated = validateAndAttachStagedVisualAssets({
          document: doc,
          jobId,
          rawRenderPlan: renderPlan,
          rawManifest: {
            jobId,
            assets: [
              {
                unresolvedVisualId: uv.id,
                stagedFileId: fileId,
                pageNumber: 1,
                kind: "rendered-region",
                renderedBounds: exp.renderedBounds,
                mimeType: "image/png",
                widthPx: exp.widthPx,
                heightPx: exp.heightPx,
                byteLength: validPng.byteLength,
                sha256: validSha,
              },
            ],
          },
          stagingSession: session,
          limits: DEC002_NATIVE_PDF_LIMITS,
        });
        expect(validated.rejectedAssets).toEqual([]);
        expect(validated.visualAssets).toHaveLength(1);
        expect(validated.document.ingestion!.visualAssets).toHaveLength(1);
        expect(validated.document.ingestion!.unresolvedVisuals[0]!.visualAssetIds).toEqual([
          validated.visualAssets[0]!.assetId,
        ]);
      } finally {
        session.cleanup();
      }
    }

    // 2. Malformed manifest shape -> INVALID_OUTPUT
    {
      const jobId = randomUUID();
      const session = createOwnedVisualStagingSession(stagingRoot, jobId);
      try {
        const doc = makeSyntheticPartialDocument(1);
        const { renderPlan } = buildSyntheticRenderPlanForDoc(doc, jobId);
        expect(() =>
          validateAndAttachStagedVisualAssets({
            document: doc,
            jobId,
            rawRenderPlan: renderPlan,
            rawManifest: "not-a-manifest-object",
            stagingSession: session,
            limits: DEC002_NATIVE_PDF_LIMITS,
          }),
        ).toThrow(ServiceError);
      } finally {
        session.cleanup();
      }
    }

    // 3. Unknown unresolved UUID, wrong page, duplicate stagedFileId, unexpected MIME, path traversal -> INVALID_OUTPUT
    const doc = makeSyntheticPartialDocument(2, 1, "region");
    const uv1 = doc.ingestion!.unresolvedVisuals[0]!;
    const uv2 = doc.ingestion!.unresolvedVisuals[1]!;
    const basePlanInfo = buildSyntheticRenderPlanForDoc(
      doc,
      "00000000-0000-4000-8000-000000000000",
    );
    const exp1 = basePlanInfo.expectedByUnresolvedId.get(uv1.id)!;
    const exp2 = basePlanInfo.expectedByUnresolvedId.get(uv2.id)!;
    const validPng = makeSmallValidPng(exp1.widthPx, exp1.heightPx);
    const validSha = createHash("sha256").update(validPng).digest("hex");

    const integrityCases: {
      name: string;
      buildManifest: (jobId: string, fileId: string) => unknown;
    }[] = [
      {
        name: "unknown unresolved visual UUID",
        buildManifest: (jobId, fileId) => ({
          jobId,
          assets: [
            {
              unresolvedVisualId: randomUUID(),
              stagedFileId: fileId,
              pageNumber: 1,
              kind: "rendered-region",
              renderedBounds: exp1.renderedBounds,
              mimeType: "image/png",
              widthPx: exp1.widthPx,
              heightPx: exp1.heightPx,
              byteLength: validPng.byteLength,
              sha256: validSha,
            },
          ],
        }),
      },
      {
        name: "incorrect page association",
        buildManifest: (jobId, fileId) => ({
          jobId,
          assets: [
            {
              unresolvedVisualId: uv1.id,
              stagedFileId: fileId,
              pageNumber: 2,
              kind: "rendered-region",
              renderedBounds: exp1.renderedBounds,
              mimeType: "image/png",
              widthPx: exp1.widthPx,
              heightPx: exp1.heightPx,
              byteLength: validPng.byteLength,
              sha256: validSha,
            },
          ],
        }),
      },
      {
        name: "duplicate staged-file identity",
        buildManifest: (jobId, fileId) => ({
          jobId,
          assets: [
            {
              unresolvedVisualId: uv1.id,
              stagedFileId: fileId,
              pageNumber: 1,
              kind: "rendered-region",
              renderedBounds: exp1.renderedBounds,
              mimeType: "image/png",
              widthPx: exp1.widthPx,
              heightPx: exp1.heightPx,
              byteLength: validPng.byteLength,
              sha256: validSha,
            },
            {
              unresolvedVisualId: uv2.id,
              stagedFileId: fileId,
              pageNumber: 1,
              kind: "rendered-region",
              renderedBounds: exp2.renderedBounds,
              mimeType: "image/png",
              widthPx: exp2.widthPx,
              heightPx: exp2.heightPx,
              byteLength: validPng.byteLength,
              sha256: validSha,
            },
          ],
        }),
      },
      {
        name: "unexpected MIME type",
        buildManifest: (jobId, fileId) => ({
          jobId,
          assets: [
            {
              unresolvedVisualId: uv1.id,
              stagedFileId: fileId,
              pageNumber: 1,
              kind: "rendered-region",
              renderedBounds: exp1.renderedBounds,
              mimeType: "image/jpeg",
              widthPx: exp1.widthPx,
              heightPx: exp1.heightPx,
              byteLength: validPng.byteLength,
              sha256: validSha,
            },
          ],
        }),
      },
      {
        name: "path traversal stagedFileId",
        buildManifest: (jobId) => ({
          jobId,
          assets: [
            {
              unresolvedVisualId: uv1.id,
              stagedFileId: "../escape",
              pageNumber: 1,
              kind: "rendered-region",
              renderedBounds: exp1.renderedBounds,
              mimeType: "image/png",
              widthPx: exp1.widthPx,
              heightPx: exp1.heightPx,
              byteLength: validPng.byteLength,
              sha256: validSha,
            },
          ],
        }),
      },
    ];

    for (const tc of integrityCases) {
      const jobId = randomUUID();
      const session = createOwnedVisualStagingSession(stagingRoot, jobId);
      try {
        const { renderPlan } = buildSyntheticRenderPlanForDoc(doc, jobId);
        const fileId = StagedVisualFileIdSchema.parse(randomUUID());
        writeStagedPngExclusively(session.stagingDir, fileId, validPng);
        let caught: unknown;
        try {
          validateAndAttachStagedVisualAssets({
            document: doc,
            jobId,
            rawRenderPlan: renderPlan,
            rawManifest: tc.buildManifest(jobId, fileId),
            stagingSession: session,
            limits: DEC002_NATIVE_PDF_LIMITS,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught, `Expected INVALID_OUTPUT for ${tc.name}`).toBeInstanceOf(ServiceError);
        expect((caught as ServiceError).code).toBe("INVALID_OUTPUT");
      } finally {
        session.cleanup();
      }
    }

    // 4. Unexpected extra file in staging directory -> INVALID_OUTPUT
    {
      const jobId = randomUUID();
      const session = createOwnedVisualStagingSession(stagingRoot, jobId);
      try {
        const { renderPlan } = buildSyntheticRenderPlanForDoc(doc, jobId);
        const fileId = StagedVisualFileIdSchema.parse(randomUUID());
        writeStagedPngExclusively(session.stagingDir, fileId, validPng);
        writeFileSync(path.join(session.stagingDir, "stray-extra.png"), validPng);
        expect(() =>
          validateAndAttachStagedVisualAssets({
            document: doc,
            jobId,
            rawRenderPlan: renderPlan,
            rawManifest: {
              jobId,
              assets: [
                {
                  unresolvedVisualId: uv1.id,
                  stagedFileId: fileId,
                  pageNumber: 1,
                  kind: "rendered-region",
                  renderedBounds: exp1.renderedBounds,
                  mimeType: "image/png",
                  widthPx: exp1.widthPx,
                  heightPx: exp1.heightPx,
                  byteLength: validPng.byteLength,
                  sha256: validSha,
                },
              ],
            },
            stagingSession: session,
            limits: DEC002_NATIVE_PDF_LIMITS,
          }),
        ).toThrow(ServiceError);
      } finally {
        session.cleanup();
      }
    }

    // 5. Missing file, wrong actual PNG dimensions vs planned dimensions, wrong hash -> individual safe rejections!
    const wrongSizedPng = makeSmallValidPng(24, 16);
    const wrongSizedSha = createHash("sha256").update(wrongSizedPng).digest("hex");
    for (const [kind, mutate] of [
      [
        "MISSING_STAGED_FILE",
        (entry: Record<string, unknown>, _sessionDir: string, _fileId: string) => {
          void entry;
        },
      ],
      [
        "DIMENSION_MISMATCH",
        (entry: Record<string, unknown>, sessionDir: string, fileId: string) => {
          // Manifest claims planned dimensions (exp1), while actual staged PNG on disk is 24x16.
          writeStagedPngExclusively(
            sessionDir,
            StagedVisualFileIdSchema.parse(fileId),
            wrongSizedPng,
          );
          entry.byteLength = wrongSizedPng.byteLength;
          entry.sha256 = wrongSizedSha;
        },
      ],
      [
        "HASH_MISMATCH",
        (entry: Record<string, unknown>, sessionDir: string, fileId: string) => {
          writeStagedPngExclusively(sessionDir, StagedVisualFileIdSchema.parse(fileId), validPng);
          entry.sha256 = "0".repeat(64);
        },
      ],
    ] as const) {
      const jobId = randomUUID();
      const session = createOwnedVisualStagingSession(stagingRoot, jobId);
      try {
        const { renderPlan } = buildSyntheticRenderPlanForDoc(doc, jobId);
        const fileId = randomUUID();
        const entry: Record<string, unknown> = {
          unresolvedVisualId: uv1.id,
          stagedFileId: fileId,
          pageNumber: 1,
          kind: "rendered-region",
          renderedBounds: exp1.renderedBounds,
          mimeType: "image/png",
          widthPx: exp1.widthPx,
          heightPx: exp1.heightPx,
          byteLength: validPng.byteLength,
          sha256: validSha,
        };
        mutate(entry, session.stagingDir, fileId);
        const result = validateAndAttachStagedVisualAssets({
          document: doc,
          jobId,
          rawRenderPlan: renderPlan,
          rawManifest: { jobId, assets: [entry] },
          stagingSession: session,
          limits: DEC002_NATIVE_PDF_LIMITS,
        });
        expect(result.visualAssets).toHaveLength(0);
        expect(result.rejectedAssets).toHaveLength(1);
        expect(result.rejectedAssets[0]!.code).toBe(kind);
        expect(result.document.ingestion!.visualAssets).toHaveLength(0);
        const updatedUv = result.document.ingestion!.unresolvedVisuals.find((u) => u.id === uv1.id);
        expect(updatedUv).toBeDefined();
        expect(updatedUv!.visualAssetIds).toBeUndefined();
        expect(
          (updatedUv!.limitations ?? []).some((lim) =>
            /rejected|missing|dimension|sha-256/i.test(lim),
          ),
        ).toBe(true);
      } finally {
        session.cleanup();
      }
    }
  });

  it("rejects hardlinked or symlinked files inside the job staging directory", () => {
    const doc = makeSyntheticPartialDocument(1, 1, "region");
    const uv = doc.ingestion!.unresolvedVisuals[0]!;

    // Hardlink inside staging directory
    {
      const jobId = randomUUID();
      const session = createOwnedVisualStagingSession(stagingRoot, jobId);
      const { renderPlan, expectedByUnresolvedId } = buildSyntheticRenderPlanForDoc(doc, jobId);
      const exp = expectedByUnresolvedId.get(uv.id)!;
      const validPng = makeSmallValidPng(exp.widthPx, exp.heightPx);
      const validSha = createHash("sha256").update(validPng).digest("hex");
      const outside = path.join(tempRoot, "outside-hardlink.png");
      writeFileSync(outside, validPng);
      try {
        const fileId = randomUUID();
        linkSync(outside, path.join(session.stagingDir, `${fileId}.png`));
        expect(() =>
          validateAndAttachStagedVisualAssets({
            document: doc,
            jobId,
            rawRenderPlan: renderPlan,
            rawManifest: {
              jobId,
              assets: [
                {
                  unresolvedVisualId: uv.id,
                  stagedFileId: fileId,
                  pageNumber: 1,
                  kind: "rendered-region",
                  renderedBounds: exp.renderedBounds,
                  mimeType: "image/png",
                  widthPx: exp.widthPx,
                  heightPx: exp.heightPx,
                  byteLength: validPng.byteLength,
                  sha256: validSha,
                },
              ],
            },
            stagingSession: session,
            limits: DEC002_NATIVE_PDF_LIMITS,
          }),
        ).toThrow(ServiceError);
      } finally {
        session.cleanup();
      }
    }

    // Symlinked staging root
    const symlinkedRoot = path.join(tempRoot, "symlink-staging-root");
    const targetDir = path.join(tempRoot, "symlink-target");
    mkdirSync(targetDir);
    symlinkSync(targetDir, symlinkedRoot, process.platform === "win32" ? "junction" : "dir");
    expect(() => createOwnedVisualStagingSession(symlinkedRoot, randomUUID())).toThrow(
      "physical non-symlink directory",
    );
  });
});

describe("supervised worker integration for visual rendering", () => {
  it("renders visuals in the same single owned worker process, releases Canvas surfaces to zero, and rejects unexpected manifest on native-only extract()", async () => {
    const diagram = makePatternedRgbImage("Im1", 120, 80, "diagram-mixed");
    const mixedPdf = buildSyntheticPdf([
      {
        images: [diagram],
        operations: [
          pdfTextOp("Single Worker Visual Rendering", 72, 720, 15, "F2"),
          pdfImageOp("Im1", 90, 460, 200, 140),
        ],
      },
    ]);

    // 1. Direct extraction accounting confirms zero leaked live surfaces after visual rendering.
    const directJobId = randomUUID();
    const directSession = createOwnedVisualStagingSession(stagingRoot, directJobId);
    try {
      const directOut = await extractNativePdfDocument({
        fileName: "direct-accounting.pdf",
        content: mixedPdf,
        visualRendering: {
          stagingDir: directSession.stagingDir,
          jobId: directJobId,
        },
      });
      expect(directOut.diagnostics.finalLiveSurfaces).toBe(0);
      expect(directOut.diagnostics.finalLiveSurfacePixels).toBe(0);
      expect(directOut.visualManifest?.assets.length).toBeGreaterThanOrEqual(1);
    } finally {
      directSession.cleanup();
    }

    // 2. Supervised extraction spawns exactly ONE worker and fires visual-render-started on that same worker.
    let spawnCount = 0;
    const stages: string[] = [];
    const extractor = renderingExtractor(undefined, {
      onWorkerSpawned: () => {
        spawnCount += 1;
      },
      onWorkerStage: ({ stage }) => {
        stages.push(stage);
      },
    });
    const extracted = await extractor.extractWithVisualAssets(
      { fileName: "single-worker.pdf", format: "pdf", content: mixedPdf },
      { stagingRootDir: stagingRoot },
    );
    try {
      expect(spawnCount).toBe(1);
      expect(stages).toContain("canvas-render-started");
      expect(stages).toContain("visual-render-started");
      expect(extracted.visualAssets.length).toBeGreaterThanOrEqual(1);
    } finally {
      extracted.cleanupStaging();
    }

    // 3. Unexpected visualManifestJson on native-only extract() is rejected.
    const validDoc = makeSyntheticPartialDocument(1);
    const unexpectedManifestCmd = writeMockWorkerScript(
      "unexpected-manifest-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.send(
              {
                type: "result",
                jobId,
                payloadJson: ${JSON.stringify(JSON.stringify(validDoc))},
                visualManifestJson: JSON.stringify({ jobId, assets: [] }),
              },
              () => process.exit(0),
            );
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const nativeExtractor = createNativePdfDocumentExtractor({
      workerCommand: unexpectedManifestCmd,
    });
    await expect(
      nativeExtractor.extract({
        fileName: "unexpected-manifest.pdf",
        format: "pdf",
        content: mixedPdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_OUTPUT",
    );

    // 4. Malformed JSON visualManifestJson sent over IPC on extractWithVisualAssets() is rejected and staging is cleaned up.
    const malformedManifestJsonCmd = writeMockWorkerScript(
      "malformed-manifest-json-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.send(
              {
                type: "result",
                jobId,
                payloadJson: ${JSON.stringify(JSON.stringify(validDoc))},
                visualManifestJson: "{malformed-json",
              },
              () => process.exit(0),
            );
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const malformedManifestExtractor = createNativePdfDocumentExtractor({
      workerCommand: malformedManifestJsonCmd,
    });
    await expect(
      malformedManifestExtractor.extractWithVisualAssets(
        { fileName: "malformed-manifest-json.pdf", format: "pdf", content: mixedPdf },
        { stagingRootDir: stagingRoot },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_OUTPUT",
    );
    expect(readdirSync(stagingRoot)).toEqual([]);

    // 5. Combined payloadJson + visualManifestJson exceeding maxWorkerResultBytes is rejected and staging is cleaned up.
    const oversizedCombinedCmd = writeMockWorkerScript(
      "oversized-combined-manifest-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            const payloadJson = ${JSON.stringify(JSON.stringify(validDoc))};
            const padding = "x".repeat(70_000);
            const visualManifestJson = JSON.stringify({ jobId, assets: [], padding });
            process.send({ type: "result", jobId, payloadJson, visualManifestJson }, () =>
              process.exit(0),
            );
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const oversizedCombinedExtractor = createNativePdfDocumentExtractor({
      limits: { maxWorkerResultBytes: 65_536 },
      workerCommand: oversizedCombinedCmd,
    });
    await expect(
      oversizedCombinedExtractor.extractWithVisualAssets(
        { fileName: "oversized-combined-ipc.pdf", format: "pdf", content: mixedPdf },
        { stagingRootDir: stagingRoot },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_OUTPUT",
    );
    expect(readdirSync(stagingRoot)).toEqual([]);
  });

  it("enforces cumulative deadline, cancellation cleanup, and abnormal exit rejection during visual rendering", async () => {
    const samplePdf = buildSyntheticPdf([
      { operations: [pdfTextOp("Supervision lifecycle check", 72, 720, 14, "F1")] },
    ]);
    const validPng = makeSmallValidPng(32, 24);
    const validSha = createHash("sha256").update(validPng).digest("hex");
    const validDoc = makeSyntheticPartialDocument(1);
    const uv = validDoc.ingestion!.unresolvedVisuals[0]!;

    // 1. Cumulative deadline exceeded while inside visual-render-started cleans up staging dir.
    const slowVisualWorker = writeMockWorkerScript(
      "slow-visual-render.mjs",
      `
        import { writeFileSync } from "node:fs";
        import path from "node:path";
        import { createCanvas } from ${JSON.stringify(import.meta.resolve("@napi-rs/canvas"))};
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            if (msg.visualRendering?.stagingDir) {
              writeFileSync(path.join(msg.visualRendering.stagingDir, "partial.tmp"), "in-progress");
            }
            const canvas = createCanvas(900, 900);
            canvas.getContext("2d").fillRect(0, 0, 900, 900);
            process.send({ type: "stage", jobId, stage: "visual-render-started", pageNumber: 1 }, () => {
              while (true) {
                canvas.toBuffer("image/png");
              }
            });
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const deadlineExtractor = createNativePdfDocumentExtractor({
      limits: { nativeExtractionDeadlineMs: 1_200 },
      workerCommand: slowVisualWorker,
    });
    await expect(
      deadlineExtractor.extractWithVisualAssets(
        { fileName: "slow-render.pdf", format: "pdf", content: samplePdf },
        { stagingRootDir: stagingRoot },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => getPdfExtractionFailureReason(err) === "EXTRACTION_DEADLINE_EXCEEDED",
    );
    // A failure can settle before the watchdog confirms cleanup. Staging
    // must remain private until the late exit releases admission.
    await expect.poll(() => deadlineExtractor.active, { timeout: 5_000 }).toBe(false);
    expect(readdirSync(stagingRoot)).toEqual([]);

    // 2. Cancellation during visual-render-started terminates worker and removes staging dir.
    const abortController = new AbortController();
    const cancelExtractor = createNativePdfDocumentExtractor({
      limits: { nativeExtractionDeadlineMs: 20_000 },
      workerCommand: slowVisualWorker,
      lifecycleObserver: {
        onWorkerStage: ({ stage }) => {
          if (stage === "visual-render-started") {
            abortController.abort();
          }
        },
      },
    });
    await expect(
      cancelExtractor.extractWithVisualAssets(
        { fileName: "cancel-render.pdf", format: "pdf", content: samplePdf },
        { stagingRootDir: stagingRoot, signal: abortController.signal },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => getPdfExtractionFailureReason(err) === "CALLER_CANCELLED",
    );
    await expect.poll(() => cancelExtractor.active, { timeout: 5_000 }).toBe(false);
    expect(readdirSync(stagingRoot)).toEqual([]);

    // 3. Abnormal worker exit AFTER emitting valid provisional result + manifest cannot publish assets and cleans up staging.
    const fileId = randomUUID();
    const crashAfterManifestWorker = writeMockWorkerScript(
      "crash-after-manifest.mjs",
      `
        import { writeFileSync } from "node:fs";
        import path from "node:path";
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        const pngBytes = Buffer.from(${JSON.stringify(Buffer.from(validPng).toString("base64"))}, "base64");
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            writeFileSync(path.join(msg.visualRendering.stagingDir, ${JSON.stringify(`${fileId}.png`)}), pngBytes);
            const manifest = {
              jobId,
              assets: [{
                unresolvedVisualId: ${JSON.stringify(uv.id)},
                stagedFileId: ${JSON.stringify(fileId)},
                pageNumber: 1,
                kind: "rendered-region",
                renderedBounds: { x0: 0.1, y0: 0.2, x1: 0.3, y1: 0.4 },
                mimeType: "image/png",
                widthPx: 32,
                heightPx: 24,
                byteLength: pngBytes.byteLength,
                sha256: ${JSON.stringify(validSha)},
              }],
            };
            process.send(
              {
                type: "result",
                jobId,
                payloadJson: ${JSON.stringify(JSON.stringify(validDoc))},
                visualManifestJson: JSON.stringify(manifest),
              },
              () => process.exit(1),
            );
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const crashExtractor = createNativePdfDocumentExtractor({
      workerCommand: crashAfterManifestWorker,
    });
    await expect(
      crashExtractor.extractWithVisualAssets(
        { fileName: "crash-after-manifest.pdf", format: "pdf", content: samplePdf },
        { stagingRootDir: stagingRoot },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE",
    );
    await expect.poll(() => crashExtractor.active, { timeout: 5_000 }).toBe(false);
    expect(readdirSync(stagingRoot)).toEqual([]);
  });

  it("retains admission lock and leaves active staging directory untouched when worker cleanup is unconfirmed", async () => {
    const samplePdf = buildSyntheticPdf([
      { operations: [pdfTextOp("Unconfirmed cleanup staging check", 72, 720, 14, "F1")] },
    ]);
    const watchdogPreload = writeMockWorkerScript(
      "watchdog-unconfirmed-preload.mjs",
      `
        import childProcess from "node:child_process";
        import { syncBuiltinESMExports } from "node:module";
        const origSpawn = childProcess.spawn;
        childProcess.spawn = (command, args, options) => origSpawn(command, args, { ...options, detached: true });
        syncBuiltinESMExports();
        process.prependListener("message", (msg) => {
          if (msg?.type === "exit-without-reaping-for-test") process.exit(89);
        });
      `,
    ).args[0]!;

    const unconfirmedWorker = writeMockWorkerScript(
      "unconfirmed-visual-worker.mjs",
      `
        import { writeFileSync } from "node:fs";
        import path from "node:path";
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            if (msg.visualRendering?.stagingDir) {
              writeFileSync(path.join(msg.visualRendering.stagingDir, "active-staged.png"), "still-in-use");
            }
            process.send({ type: "stage", jobId, stage: "visual-render-started", pageNumber: 1 });
            setTimeout(() => process.exit(0), 25_000);
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    const { spawn: actualSpawn } =
      await vi.importActual<typeof import("node:child_process")>("node:child_process");
    let watchdog!: ChildProcess;
    let spawnedWorkerPid: number | undefined;

    vi.mocked(spawn).mockImplementationOnce((command, args, options) => {
      watchdog = actualSpawn(
        command,
        ["--import", pathToFileURL(watchdogPreload).href, ...args!],
        options,
      );
      return watchdog;
    });

    const extractor = createNativePdfDocumentExtractor({
      limits: { nativeExtractionDeadlineMs: 15_000 },
      workerCommand: unconfirmedWorker,
      lifecycleObserver: {
        onWorkerSpawned: ({ pid }) => {
          spawnedWorkerPid = pid;
          if (pid !== undefined) trackedPids.add(pid);
        },
        onWorkerStage: ({ stage }) => {
          if (stage === "visual-render-started") {
            watchdog.send({ type: "exit-without-reaping-for-test" });
          }
        },
      },
    });

    await expect(
      extractor.extractWithVisualAssets(
        { fileName: "unconfirmed-staging.pdf", format: "pdf", content: samplePdf },
        { stagingRootDir: stagingRoot },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE",
    );

    expect(spawnedWorkerPid).toBeDefined();
    // Active staging directory MUST remain untouched because worker cleanup is unconfirmed!
    const remainingStagingEntries = readdirSync(stagingRoot);
    expect(remainingStagingEntries).toHaveLength(1);
    const activeJobDir = path.join(stagingRoot, remainingStagingEntries[0]!);
    expect(existsSync(path.join(activeJobDir, "active-staged.png"))).toBe(true);

    // Admission lock MUST remain closed while previous worker exit is unconfirmed!
    await expect(
      extractor.extractWithVisualAssets(
        { fileName: "second-blocked.pdf", format: "pdf", content: samplePdf },
        { stagingRootDir: stagingRoot },
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof ServiceError);
  });
});

describe("end-to-end backend-private extraction and persistence integration", () => {
  it("extracts mixed and scanned PDFs, persists original + visuals atomically, and reloads verbatim across restart", async () => {
    const diagram = makePatternedRgbImage("ImDiag", 140, 90, "diagram-mixed");
    const mixedPdf = buildSyntheticPdf([
      {
        images: [diagram],
        operations: [
          pdfTextOp("Integration Persistence Title", 72, 720, 16, "F2"),
          pdfImageOp("ImDiag", 90, 460, 200, 130),
        ],
      },
    ]);

    const repoRoot = path.join(tempRoot, "workspace");
    mkdirSync(repoRoot, { recursive: true });

    const extractor = renderingExtractor();
    const first = openLocalPersistence(repoRoot);
    let sourceId: string;
    let persistedMappings: readonly SourceVisualAssetMapping[];
    let validatedPngBytes: Buffer;
    try {
      const extracted = await extractor.extractWithVisualAssets(
        { fileName: "e2e-mixed.pdf", format: "pdf", content: mixedPdf },
        { stagingRootDir: first.resolveVisualStagingRoot() },
      );
      sourceId = extracted.document.id;
      validatedPngBytes = Buffer.from(extracted.visualAssets[0]!.bytes);
      persistedMappings = first.persistPdfImportWithVisualAssets(extracted, mixedPdf, () => {});
      expect(existsSync(extracted.stagingJobDir)).toBe(false);
    } finally {
      first.close();
    }

    const second = openLocalPersistence(repoRoot);
    try {
      const reloaded = second.repositories.sources.get(sourceId);
      expect(reloaded).toBeDefined();
      expect(second.sourceFiles.read(reloaded!.originalFileKey!)).toEqual(Buffer.from(mixedPdf));
      const reloadedMappings = second.repositories.sources.getVisualAssets(sourceId);
      expect(reloadedMappings).toStrictEqual(persistedMappings);
      expect(second.sourceVisualFiles.read(reloadedMappings[0]!.storageKey)).toEqual(
        validatedPngBytes,
      );
    } finally {
      second.close();
    }
  });
});

function makeScanWithSquareAndAsymmetricMarker(name: string, width: number, height: number) {
  const data = new Uint8Array(width * height * 3);
  data.fill(255);
  const sqX0 = Math.floor(width / 2 - 18);
  const sqX1 = sqX0 + 36;
  const sqY0 = Math.floor(height / 2 - 18);
  const sqY1 = sqY0 + 36;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      if (x >= sqX0 && x < sqX1 && y >= sqY0 && y < sqY1) {
        data[idx] = 220;
        data[idx + 1] = 25;
        data[idx + 2] = 25;
      } else if (
        // Asymmetric blue L-marker near top-left of unrotated image (safe inside CropBox margins)
        (x >= 16 && x < 24 && y >= 24 && y < 56) ||
        (x >= 16 && x < 40 && y >= 48 && y < 56)
      ) {
        data[idx] = 25;
        data[idx + 1] = 80;
        data[idx + 2] = 220;
      }
    }
  }
  return { name, width, height, rgbData: data };
}

async function measureSquareAndAsymmetricMarker(pngBytes: Uint8Array) {
  const image = await loadImage(Buffer.from(pngBytes));
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);

  let rMinX = Infinity;
  let rMaxX = -1;
  let rMinY = Infinity;
  let rMaxY = -1;
  let bSumX = 0;
  let bSumY = 0;
  let bCount = 0;

  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const idx = (y * image.width + x) * 4;
      const r = data[idx]!;
      const g = data[idx + 1]!;
      const b = data[idx + 2]!;
      if (r > 170 && g < 90 && b < 90) {
        if (x < rMinX) rMinX = x;
        if (x > rMaxX) rMaxX = x;
        if (y < rMinY) rMinY = y;
        if (y > rMaxY) rMaxY = y;
      }
      if (b > 170 && r < 90 && g < 130) {
        bSumX += x;
        bSumY += y;
        bCount += 1;
      }
    }
  }

  return {
    width: image.width,
    height: image.height,
    redSquareW: rMaxX >= rMinX ? rMaxX - rMinX + 1 : 0,
    redSquareH: rMaxY >= rMinY ? rMaxY - rMinY + 1 : 0,
    blueCentroidNorm:
      bCount > 0
        ? {
            x: bSumX / bCount / image.width,
            y: bSumY / bCount / image.height,
          }
        : null,
  };
}

describe("OBS-P044-002: rotated and cropped full-page scan geometry preservation", () => {
  it("preserves authoritative displayed viewport aspect ratios and shape proportions across aspect-matched, mild-mismatch, strong-mismatch, rotated, CropBox, and integer-rounding scans", async () => {
    const scan120x160 = makeScanWithSquareAndAsymmetricMarker("ImScan", 120, 160);
    const wideNonMatching = makeScanWithSquareAndAsymmetricMarker("ImWide", 240, 100);
    // Near-matching aspect ratio on 612x792 pt: 150 * (792 / 612) = 194.118 -> rounds to 194 (<= 0.5 px)
    const nearMatch150x194 = makeScanWithSquareAndAsymmetricMarker("ImNear", 150, 194);

    const pdfBytes = buildSyntheticPdf([
      // Page 1: Genuinely aspect-matched native scan (120x160 on 600x800 pt, exact 0.750 aspect)
      {
        width: 600,
        height: 800,
        rotate: 0,
        images: [scan120x160],
        operations: [pdfImageOp("ImScan", 0, 0, 600, 800)],
      },
      // Page 2: 90-degree clockwise rotation on aspect-matched 600x800 pt (displayed 800x600 landscape)
      {
        width: 600,
        height: 800,
        rotate: 90,
        images: [scan120x160],
        operations: [pdfImageOp("ImScan", 0, 0, 600, 800)],
      },
      // Page 3: 180-degree rotation on aspect-matched 600x800 pt (displayed 600x800 upside-down)
      {
        width: 600,
        height: 800,
        rotate: 180,
        images: [scan120x160],
        operations: [pdfImageOp("ImScan", 0, 0, 600, 800)],
      },
      // Page 4: 270-degree rotation on aspect-matched 600x800 pt (displayed 800x600 landscape)
      {
        width: 600,
        height: 800,
        rotate: 270,
        images: [scan120x160],
        operations: [pdfImageOp("ImScan", 0, 0, 600, 800)],
      },
      // Page 5: Rotated 90 + CropBox [50, 100, 550, 700] on aspect-matched 600x800 pt (displayed 600x500 landscape)
      {
        width: 600,
        height: 800,
        rotate: 90,
        cropBox: [50, 100, 550, 700],
        images: [scan120x160],
        operations: [pdfImageOp("ImScan", 0, 0, 600, 800)],
      },
      // Page 6: OBS-P044-002 R2 mild aspect mismatch (120x160 raster on 560x800 pt, displayed aspect 0.700 vs raster 0.750)
      {
        width: 560,
        height: 800,
        rotate: 0,
        images: [scan120x160],
        operations: [pdfImageOp("ImScan", 0, 0, 560, 800)],
      },
      // Page 7: Strong aspect mismatch control (240x100 raster over 612x792 portrait, displayed aspect 0.7727)
      {
        width: 612,
        height: 792,
        rotate: 0,
        images: [wideNonMatching],
        operations: [pdfImageOp("ImWide", 0, 0, 612, 792)],
      },
      // Page 8: Near-matching aspect ratio within ordinary integer-pixel rounding (150x194 on 612x792 pt)
      {
        width: 612,
        height: 792,
        rotate: 0,
        images: [nearMatch150x194],
        operations: [pdfImageOp("ImNear", 0, 0, 612, 792)],
      },
      // Page 9: Mildly mismatched rotated CropBox (120x160 on 612x792 pt, /Rotate 90 + /CropBox [60, 100, 552, 692] -> displayed 592x492)
      {
        width: 612,
        height: 792,
        rotate: 90,
        cropBox: [60, 100, 552, 692],
        images: [scan120x160],
        operations: [pdfImageOp("ImScan", 0, 0, 612, 792)],
      },
    ]);

    const extractor = renderingExtractor();
    const extracted = await extractor.extractWithVisualAssets(
      { fileName: "rotated-scans-obs002.pdf", format: "pdf", content: pdfBytes },
      { stagingRootDir: stagingRoot },
    );

    try {
      expect(SourceDocumentSchema.safeParse(extracted.document).success).toBe(true);
      expect(extracted.rejectedAssets).toEqual([]);
      expect(extracted.visualAssets).toHaveLength(9);

      const pageAsset = (pageNum: number) =>
        extracted.visualAssets.find(
          (a) =>
            a.descriptor.provenance.kind === "pdf" &&
            a.descriptor.provenance.pageNumber === pageNum,
        )!;
      const pageUnresolved = (pageNum: number) =>
        extracted.document.ingestion!.unresolvedVisuals.find(
          (uv) => uv.provenance.kind === "pdf" && uv.provenance.pageNumber === pageNum,
        )!;

      // Page 1: Aspect-matched 120x160 on 600x800 -> exact native 120x160, square 36x36, blue L top-left
      const m1 = await measureSquareAndAsymmetricMarker(pageAsset(1).bytes);
      expect(m1.width).toBe(120);
      expect(m1.height).toBe(160);
      expect(Math.abs(m1.redSquareW - 36)).toBeLessThanOrEqual(2);
      expect(Math.abs(m1.redSquareH - 36)).toBeLessThanOrEqual(2);
      expect(m1.blueCentroidNorm!.x).toBeLessThan(0.4);
      expect(m1.blueCentroidNorm!.y).toBeLessThan(0.45);
      expect(
        (pageUnresolved(1).limitations ?? []).some((lim) =>
          /retained at native displayed dimensions/i.test(lim),
        ),
      ).toBe(true);

      // Page 2: /Rotate 90 on aspect-matched 600x800 -> exact 160x120, square 36x36, blue L rotated CW to top-right
      const m2 = await measureSquareAndAsymmetricMarker(pageAsset(2).bytes);
      expect(m2.width).toBe(160);
      expect(m2.height).toBe(120);
      expect(Math.abs(m2.redSquareW - 36)).toBeLessThanOrEqual(2);
      expect(Math.abs(m2.redSquareH - 36)).toBeLessThanOrEqual(2);
      expect(m2.blueCentroidNorm!.x).toBeGreaterThan(0.55);
      expect(m2.blueCentroidNorm!.y).toBeLessThan(0.4);

      // Page 3: /Rotate 180 on aspect-matched 600x800 -> exact 120x160, square 36x36, blue L rotated 180° to bottom-right
      const m3 = await measureSquareAndAsymmetricMarker(pageAsset(3).bytes);
      expect(m3.width).toBe(120);
      expect(m3.height).toBe(160);
      expect(Math.abs(m3.redSquareW - 36)).toBeLessThanOrEqual(2);
      expect(Math.abs(m3.redSquareH - 36)).toBeLessThanOrEqual(2);
      expect(m3.blueCentroidNorm!.x).toBeGreaterThan(0.6);
      expect(m3.blueCentroidNorm!.y).toBeGreaterThan(0.55);

      // Page 4: /Rotate 270 on aspect-matched 600x800 -> exact 160x120, square 36x36, blue L rotated 270° CW to bottom-left
      const m4 = await measureSquareAndAsymmetricMarker(pageAsset(4).bytes);
      expect(m4.width).toBe(160);
      expect(m4.height).toBe(120);
      expect(Math.abs(m4.redSquareW - 36)).toBeLessThanOrEqual(2);
      expect(Math.abs(m4.redSquareH - 36)).toBeLessThanOrEqual(2);
      expect(m4.blueCentroidNorm!.x).toBeLessThan(0.45);
      expect(m4.blueCentroidNorm!.y).toBeGreaterThan(0.6);

      // Page 5: /Rotate 90 + /CropBox [50, 100, 550, 700] on 600x800 -> displayed 600x500 -> exact 120x100, square 36x36, blue L top-right
      const m5 = await measureSquareAndAsymmetricMarker(pageAsset(5).bytes);
      expect(m5.width).toBe(120);
      expect(m5.height).toBe(100);
      expect(Math.abs(m5.width / m5.height - 600 / 500)).toBeLessThan(0.005);
      expect(Math.abs(m5.redSquareW - 36)).toBeLessThanOrEqual(2);
      expect(Math.abs(m5.redSquareH - 36)).toBeLessThanOrEqual(2);
      expect(m5.blueCentroidNorm!.x).toBeGreaterThan(0.55);
      expect(m5.blueCentroidNorm!.y).toBeLessThan(0.4);

      // Page 6 (OBS-P044-002 R2): 120x160 raster on 560x800 pt (displayed aspect 0.700) -> 120x171 isotropic output (NOT 120x160!)
      const m6 = await measureSquareAndAsymmetricMarker(pageAsset(6).bytes);
      expect(m6.width).toBe(120);
      expect(m6.height).toBe(171);
      expect(Math.abs(m6.width / m6.height - 560 / 800)).toBeLessThan(0.005);
      // In the displayed PDF, the 36x36 source square spans 168x180 pt (aspect 0.9333 -> ~36x38.5 px), NOT 36x36.
      const expectedDisplayedSquareRatio6 = ((36 / 120) * 560) / ((36 / 160) * 800);
      expect(Math.abs(m6.redSquareW - 36)).toBeLessThanOrEqual(2);
      expect(Math.abs(m6.redSquareH - 39)).toBeLessThanOrEqual(2);
      expect(Math.abs(m6.redSquareW / m6.redSquareH - expectedDisplayedSquareRatio6)).toBeLessThan(
        0.04,
      );
      expect(m6.blueCentroidNorm!.x).toBeLessThan(0.4);
      expect(m6.blueCentroidNorm!.y).toBeLessThan(0.45);
      expect(
        (pageUnresolved(6).limitations ?? []).some((lim) =>
          /retained at native displayed dimensions/i.test(lim),
        ),
      ).toBe(false);
      expect(
        (pageUnresolved(6).limitations ?? []).some((lim) =>
          /bounded isotropic dimensions/i.test(lim),
        ),
      ).toBe(true);

      // Page 7: Strong aspect mismatch 240x100 over 612x792 portrait -> 240x311 isotropic, matching displayed PDF shape ratio
      const m7 = await measureSquareAndAsymmetricMarker(pageAsset(7).bytes);
      expect(m7.width).toBe(240);
      expect(m7.height).toBe(311);
      expect(Math.abs(m7.width / m7.height - 612 / 792)).toBeLessThan(0.005);
      const expectedDisplayedSquareRatio7 = ((36 / 240) * 612) / ((36 / 100) * 792);
      expect(Math.abs(m7.redSquareW / m7.redSquareH - expectedDisplayedSquareRatio7)).toBeLessThan(
        0.04,
      );
      expect(
        (pageUnresolved(7).limitations ?? []).some((lim) =>
          /retained at native displayed dimensions/i.test(lim),
        ),
      ).toBe(false);
      expect(
        (pageUnresolved(7).limitations ?? []).some((lim) =>
          /bounded isotropic dimensions/i.test(lim),
        ),
      ).toBe(true);

      // Page 8: Near-matching aspect ratio within ordinary integer-pixel rounding (150x194 on 612x792 pt -> exact 150x194)
      const m8 = await measureSquareAndAsymmetricMarker(pageAsset(8).bytes);
      expect(m8.width).toBe(150);
      expect(m8.height).toBe(194);
      expect(Math.abs(m8.width / m8.height - 612 / 792)).toBeLessThan(0.005);
      expect(Math.abs(m8.redSquareW - 36)).toBeLessThanOrEqual(2);
      expect(Math.abs(m8.redSquareH - 36)).toBeLessThanOrEqual(2);
      expect(m8.blueCentroidNorm!.x).toBeLessThan(0.4);
      expect(m8.blueCentroidNorm!.y).toBeLessThan(0.45);
      expect(
        (pageUnresolved(8).limitations ?? []).some((lim) =>
          /retained at native displayed dimensions/i.test(lim),
        ),
      ).toBe(true);

      // Page 9: Mildly mismatched rotated CropBox (displayed 592x492 pt, aspect 1.2033) -> 120x99 isotropic (NOT distorted 120x96)
      const m9 = await measureSquareAndAsymmetricMarker(pageAsset(9).bytes);
      expect(m9.width).toBe(120);
      expect(m9.height).toBe(99);
      expect(Math.abs(m9.width / m9.height - 592 / 492)).toBeLessThan(0.01);
      expect(m9.blueCentroidNorm!.x).toBeGreaterThan(0.55);
      expect(m9.blueCentroidNorm!.y).toBeLessThan(0.4);
      expect(
        (pageUnresolved(9).limitations ?? []).some((lim) =>
          /bounded isotropic dimensions/i.test(lim),
        ),
      ).toBe(true);
    } finally {
      extracted.cleanupStaging();
    }
  });
});

describe("OBS-P044-003: render-plan provenance reconciliation and rejected metadata probes", () => {
  it("rejects sliver bounds, relabeled full-page crops, shifted/shrunken/enlarged extents, wrong kind/page, and tampered plans while accepting valid geometry", async () => {
    const diagram = makePatternedRgbImage("ImDiag", 160, 100, "diagram-mixed");
    const lowDpiScan = makePatternedRgbImage("ImScan", 120, 160, "diagram-mixed");
    const mixedAndScanPdf = buildSyntheticPdf([
      // Page 1: Region crop with caption expansion
      {
        images: [diagram],
        operations: [
          pdfTextOp("Section 1: Plan Provenance Check", 72, 728, 15, "F2"),
          pdfImageOp("ImDiag", 90, 450, 220, 140),
          pdfTextOp("Figure 1: Captioned diagram for expansion check.", 90, 432, 10, "F2"),
        ],
      },
      // Page 2: Full-page scan
      {
        images: [lowDpiScan],
        operations: [pdfImageOp("ImScan", 0, 0, 612, 792)],
      },
    ]);

    const jobId = randomUUID();
    const session = createOwnedVisualStagingSession(stagingRoot, jobId);
    try {
      const direct = await extractNativePdfDocument({
        fileName: "plan-provenance.pdf",
        content: mixedAndScanPdf,
        visualRendering: { stagingDir: session.stagingDir, jobId },
      });
      const plan = direct.visualRenderPlan!;
      const manifest = direct.visualManifest!;
      expect(plan.targets).toHaveLength(2);
      expect(manifest.assets).toHaveLength(2);

      // Baseline: genuine plan + genuine manifest passes cleanly!
      const baseline = validateAndAttachStagedVisualAssets({
        document: direct.document,
        jobId,
        rawRenderPlan: plan,
        rawManifest: manifest,
        stagingSession: session,
        limits: DEC002_NATIVE_PDF_LIMITS,
      });
      expect(baseline.visualAssets).toHaveLength(2);
      expect(baseline.rejectedAssets).toEqual([]);

      const regionEntry = manifest.assets.find((a) => a.kind === "rendered-region")!;
      const pageEntry = manifest.assets.find((a) => a.kind === "rendered-page")!;
      const regionBounds = regionEntry.renderedBounds!;

      const rejectedProbes: {
        readonly name: string;
        readonly manifest: unknown;
        readonly plan?: unknown;
      }[] = [
        {
          name: "OBS-P044-003 probe 1: tiny overlapping sliver bounds on real region crop",
          manifest: {
            jobId,
            assets: [
              {
                ...regionEntry,
                renderedBounds: {
                  x0: regionBounds.x0,
                  y0: regionBounds.y0,
                  x1: Number((regionBounds.x0 + 0.005).toFixed(6)),
                  y1: Number((regionBounds.y0 + 0.005).toFixed(6)),
                },
              },
              pageEntry,
            ],
          },
        },
        {
          name: "OBS-P044-003 probe 2: relabeling region crop as rendered-page",
          manifest: {
            jobId,
            assets: [
              {
                unresolvedVisualId: regionEntry.unresolvedVisualId,
                stagedFileId: regionEntry.stagedFileId,
                pageNumber: regionEntry.pageNumber,
                kind: "rendered-page",
                mimeType: "image/png",
                widthPx: regionEntry.widthPx,
                heightPx: regionEntry.heightPx,
                byteLength: regionEntry.byteLength,
                sha256: regionEntry.sha256,
              },
              pageEntry,
            ],
          },
        },
        {
          name: "shifted renderedBounds",
          manifest: {
            jobId,
            assets: [
              {
                ...regionEntry,
                renderedBounds: {
                  x0: Math.min(0.95, Number((regionBounds.x0 + 0.04).toFixed(6))),
                  y0: regionBounds.y0,
                  x1: Math.min(1, Number((regionBounds.x1 + 0.04).toFixed(6))),
                  y1: regionBounds.y1,
                },
              },
              pageEntry,
            ],
          },
        },
        {
          name: "shrunken renderedBounds",
          manifest: {
            jobId,
            assets: [
              {
                ...regionEntry,
                renderedBounds: {
                  x0: Number((regionBounds.x0 + 0.03).toFixed(6)),
                  y0: Number((regionBounds.y0 + 0.03).toFixed(6)),
                  x1: Number((regionBounds.x1 - 0.03).toFixed(6)),
                  y1: Number((regionBounds.y1 - 0.03).toFixed(6)),
                },
              },
              pageEntry,
            ],
          },
        },
        {
          name: "enlarged renderedBounds",
          manifest: {
            jobId,
            assets: [
              {
                ...regionEntry,
                renderedBounds: {
                  x0: Math.max(0, Number((regionBounds.x0 - 0.05).toFixed(6))),
                  y0: Math.max(0, Number((regionBounds.y0 - 0.05).toFixed(6))),
                  x1: Math.min(1, Number((regionBounds.x1 + 0.05).toFixed(6))),
                  y1: Math.min(1, Number((regionBounds.y1 + 0.05).toFixed(6))),
                },
              },
              pageEntry,
            ],
          },
        },
        {
          name: "wrong render kind (rendered-region for page-level scan)",
          manifest: {
            jobId,
            assets: [
              regionEntry,
              {
                ...pageEntry,
                kind: "rendered-region",
                renderedBounds: { x0: 0, y0: 0, x1: 1, y1: 1 },
              },
            ],
          },
        },
        {
          name: "wrong page association",
          manifest: {
            jobId,
            assets: [{ ...regionEntry, pageNumber: 2 }, pageEntry],
          },
        },
        {
          name: "mismatched planned vs manifest dimensions",
          manifest: {
            jobId,
            assets: [{ ...regionEntry, widthPx: regionEntry.widthPx + 10 }, pageEntry],
          },
        },
        {
          name: "tampered render plan with intendedCropBounds shrunken inside detectedBounds",
          manifest,
          plan: {
            jobId,
            pages: plan.pages,
            targets: plan.targets.map((t) =>
              t.granularity === "region"
                ? {
                    ...t,
                    intendedCropBounds: {
                      x0: Number((t.detectedBounds.x0 + 0.05).toFixed(6)),
                      y0: Number((t.detectedBounds.y0 + 0.05).toFixed(6)),
                      x1: Number((t.detectedBounds.x1 - 0.05).toFixed(6)),
                      y1: Number((t.detectedBounds.y1 - 0.05).toFixed(6)),
                    },
                  }
                : t,
            ),
          },
        },
        {
          name: "missing render plan",
          manifest,
          plan: undefined,
        },
      ];

      for (const probe of rejectedProbes) {
        let caught: unknown;
        try {
          validateAndAttachStagedVisualAssets({
            document: direct.document,
            jobId,
            rawRenderPlan: "plan" in probe ? probe.plan : plan,
            rawManifest: probe.manifest,
            stagingSession: session,
            limits: DEC002_NATIVE_PDF_LIMITS,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught, `Expected INVALID_OUTPUT for ${probe.name}`).toBeInstanceOf(ServiceError);
        expect((caught as ServiceError).code).toBe("INVALID_OUTPUT");
      }
    } finally {
      session.cleanup();
    }

    // Supervised IPC order enforcement: reject render-plan emitted after visual-render-started, and reject render-plan on native-only extract()!
    const validDoc = makeSyntheticPartialDocument(1);
    const samplePdf = buildSyntheticPdf([
      { operations: [pdfTextOp("Render plan IPC order check", 72, 720, 14, "F1")] },
    ]);
    const latePlanWorker = writeMockWorkerScript(
      "late-render-plan-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.send({ type: "stage", jobId, stage: "visual-render-started", pageNumber: 1 });
            process.send({ type: "render-plan", jobId, renderPlanJson: JSON.stringify({ jobId, pages: [], targets: [] }) });
            process.send({
              type: "result",
              jobId,
              payloadJson: ${JSON.stringify(JSON.stringify(validDoc))},
              visualManifestJson: JSON.stringify({ jobId, assets: [] }),
            }, () => process.exit(0));
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const latePlanExtractor = createNativePdfDocumentExtractor({ workerCommand: latePlanWorker });
    await expect(
      latePlanExtractor.extractWithVisualAssets(
        { fileName: "late-plan.pdf", format: "pdf", content: samplePdf },
        { stagingRootDir: stagingRoot },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_OUTPUT",
    );
    expect(readdirSync(stagingRoot)).toEqual([]);

    const unexpectedPlanNativeWorker = writeMockWorkerScript(
      "unexpected-plan-native-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.send({ type: "render-plan", jobId, renderPlanJson: JSON.stringify({ jobId, pages: [], targets: [] }) });
            process.send({
              type: "result",
              jobId,
              payloadJson: ${JSON.stringify(JSON.stringify(validDoc))},
            }, () => process.exit(0));
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const nativeUnexpectedPlanExtractor = createNativePdfDocumentExtractor({
      workerCommand: unexpectedPlanNativeWorker,
    });
    await expect(
      nativeUnexpectedPlanExtractor.extract({
        fileName: "native-unexpected-plan.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_OUTPUT",
    );
  });

  it("enforces one authoritative viewport per physical page and rejects contradictory sibling viewports, duplicate/missing page geometry, and target-order bypasses while allowing multi-page heterogeneous viewports", async () => {
    const diag = makePatternedRgbImage("ImDiag", 160, 100, "diagram-mixed");
    const landscapeDiag = makePatternedRgbImage("ImLand", 180, 110, "checker-green");
    const multiPagePdf = buildSyntheticPdf([
      // Page 1: Portrait 612x792 with TWO distinct crop targets on the same physical page
      {
        width: 612,
        height: 792,
        rotate: 0,
        images: [diag],
        operations: [
          pdfTextOp("Page 1: Two Sibling Crops", 72, 740, 14, "F2"),
          pdfImageOp("ImDiag", 90, 480, 200, 130),
          pdfRectOp({ x: 100, y: 180, width: 140, height: 70, fillRgb: [0.16, 0.43, 0.82] }),
          pdfLineOp(240, 215, 310, 215, 2, [0.1, 0.1, 0.1]),
          pdfRectOp({ x: 310, y: 180, width: 140, height: 70, fillRgb: [0.14, 0.65, 0.37] }),
        ],
      },
      // Page 2: Landscape A4 842x595 (legitimately different viewport on another physical page)
      {
        width: 842,
        height: 595,
        rotate: 0,
        images: [landscapeDiag],
        operations: [
          pdfTextOp("Page 2: Landscape A4 Viewport", 72, 540, 14, "F2"),
          pdfImageOp("ImLand", 120, 260, 240, 150),
        ],
      },
      // Page 3: Rotated /Rotate 90 + /CropBox [60, 100, 552, 692] (displayed 592x492)
      {
        width: 612,
        height: 792,
        rotate: 90,
        cropBox: [60, 100, 552, 692],
        images: [diag],
        operations: [
          pdfRotated90TextOp("Page 3: Rotated Cropped Heading", 140, 120, 14, "F2"),
          pdfRotated90ImageOp("ImDiag", 440, 360, 200, 130),
        ],
      },
    ]);

    const jobId = randomUUID();
    const session = createOwnedVisualStagingSession(stagingRoot, jobId);
    try {
      const direct = await extractNativePdfDocument({
        fileName: "multi-page-viewport-consistency.pdf",
        content: multiPagePdf,
        visualRendering: { stagingDir: session.stagingDir, jobId },
      });
      const plan = direct.visualRenderPlan!;
      const manifest = direct.visualManifest!;

      // Expect 3 distinct page geometry records (612x792 rot 0, 842x595 rot 0, 592x492 rot 90)
      expect(plan.pages).toHaveLength(3);
      expect(plan.pages[0]!.pageNumber).toBe(1);
      expect(plan.pages[0]!.displayedWidthPt).toBe(612);
      expect(plan.pages[0]!.displayedHeightPt).toBe(792);
      expect(plan.pages[0]!.rotationDegrees).toBe(0);
      expect(plan.pages[1]!.pageNumber).toBe(2);
      expect(plan.pages[1]!.displayedWidthPt).toBe(842);
      expect(plan.pages[1]!.displayedHeightPt).toBe(595);
      expect(plan.pages[1]!.rotationDegrees).toBe(0);
      expect(plan.pages[2]!.pageNumber).toBe(3);
      expect(plan.pages[2]!.displayedWidthPt).toBe(592);
      expect(plan.pages[2]!.displayedHeightPt).toBe(492);
      expect(plan.pages[2]!.rotationDegrees).toBe(90);

      const page1Targets = plan.targets.filter(
        (t): t is Extract<(typeof plan.targets)[number], { granularity: "region" }> =>
          t.pageNumber === 1 && t.granularity === "region",
      );
      expect(page1Targets).toHaveLength(2);
      expect(manifest.assets).toHaveLength(4);

      // 1, 5 & 6. Baseline multi-page heterogeneous viewports (including 2 crops on page 1 and rotated CropBox on page 3) are accepted!
      const validResult = validateAndAttachStagedVisualAssets({
        document: direct.document,
        jobId,
        rawRenderPlan: plan,
        rawManifest: manifest,
        stagingSession: session,
        limits: DEC002_NATIVE_PDF_LIMITS,
      });
      expect(validResult.visualAssets).toHaveLength(4);
      expect(validResult.rejectedAssets).toEqual([]);

      // Reordering targets in a valid plan remains accepted.
      const reorderedValidResult = validateAndAttachStagedVisualAssets({
        document: direct.document,
        jobId,
        rawRenderPlan: {
          ...plan,
          targets: [...plan.targets].reverse(),
        },
        rawManifest: manifest,
        stagingSession: session,
        limits: DEC002_NATIVE_PDF_LIMITS,
      });
      expect(reorderedValidResult.visualAssets).toHaveLength(4);

      // Compute the exact OBS-P044-003 R2 coordinated forgery for sibling target 2 (526.32x681.12 pt)
      // while retaining target 2's actual staged PNG bytes, SHA-256, pixel dimensions, and detected visual ID.
      const siblingTarget = page1Targets[1]!;
      const siblingAsset = manifest.assets.find(
        (a) => a.unresolvedVisualId === siblingTarget.unresolvedVisualId,
      )!;
      const forgedW = 526.32;
      const forgedH = 681.12;
      const forgedScale = computeBoundedRenderScale(
        forgedW,
        forgedH,
        DEC002_NATIVE_PDF_LIMITS.analysisRenderDpi,
        DEC002_NATIVE_PDF_LIMITS.maxImageOrRenderPixels,
        DEC002_NATIVE_PDF_LIMITS.maxSurfaceDimensionPx,
      );
      expect(forgedScale.ok).toBe(true);
      if (!forgedScale.ok) {
        throw new Error("Expected forged scale plan to succeed.");
      }
      const forgedCanvas = computeBoundedPageCanvasSize(forgedW, forgedH, forgedScale.scale);
      const det = siblingTarget.detectedBounds;
      const sx = Math.max(
        0,
        Math.min(
          forgedCanvas.widthPx - siblingAsset.widthPx,
          Math.floor(det.x0 * forgedCanvas.widthPx),
        ),
      );
      const sy = Math.max(
        0,
        Math.min(
          forgedCanvas.heightPx - siblingAsset.heightPx,
          Math.floor(det.y0 * forgedCanvas.heightPx),
        ),
      );
      const ex = sx + siblingAsset.widthPx;
      const ey = sy + siblingAsset.heightPx;
      const forgedIntended = {
        x0: Math.min(det.x0, Math.ceil((sx / forgedCanvas.widthPx) * 1e6) / 1e6),
        y0: Math.min(det.y0, Math.ceil((sy / forgedCanvas.heightPx) * 1e6) / 1e6),
        x1: Math.floor((ex / forgedCanvas.widthPx) * 1e6) / 1e6,
        y1: Math.floor((ey / forgedCanvas.heightPx) * 1e6) / 1e6,
      };
      const forgedCrop = computeOutwardPixelCropRect(
        forgedCanvas.widthPx,
        forgedCanvas.heightPx,
        forgedIntended,
      );
      expect(forgedCrop.width).toBe(siblingAsset.widthPx);
      expect(forgedCrop.height).toBe(siblingAsset.heightPx);

      const recomputedManifest = {
        jobId,
        assets: manifest.assets.map((entry) =>
          entry.unresolvedVisualId === siblingTarget.unresolvedVisualId
            ? {
                ...entry,
                renderedBounds: forgedCrop.actualRenderedBounds,
              }
            : entry,
        ),
      };

      const targetsWithForgedIntended = plan.targets.map((t) =>
        t.unresolvedVisualId === siblingTarget.unresolvedVisualId
          ? { ...t, intendedCropBounds: forgedIntended }
          : t,
      );

      // 2, 3 & 4. All contradictory viewport / duplicate-page / missing-page / scale-tampering / reordered probes MUST be rejected!
      const rejectedProbes: {
        readonly name: string;
        readonly plan: unknown;
        readonly manifest: unknown;
      }[] = [
        {
          name: "sibling target injecting per-target contradictory 526.32x681.12 viewport with recomputed manifest bounds",
          plan: {
            jobId,
            pages: plan.pages,
            targets: plan.targets.map((t) =>
              t.unresolvedVisualId === siblingTarget.unresolvedVisualId
                ? {
                    ...t,
                    displayedPageWidthPt: forgedW,
                    displayedPageHeightPt: forgedH,
                    intendedCropBounds: forgedIntended,
                  }
                : t,
            ),
          },
          manifest: recomputedManifest,
        },
        {
          name: "conflicting second page-geometry record for page 1 (526.32x681.12 alongside 612x792)",
          plan: {
            jobId,
            pages: [
              ...plan.pages,
              {
                pageNumber: 1,
                displayedWidthPt: forgedW,
                displayedHeightPt: forgedH,
                rotationDegrees: 0,
                renderScale: forgedScale.scale,
              },
            ],
            targets: targetsWithForgedIntended,
          },
          manifest: recomputedManifest,
        },
        {
          name: "conflicting page-1 viewport replacing 612x792 with 526.32x681.12 while sibling target 1 retains real 612x792 crop",
          plan: {
            jobId,
            pages: plan.pages.map((p) =>
              p.pageNumber === 1
                ? {
                    ...p,
                    displayedWidthPt: forgedW,
                    displayedHeightPt: forgedH,
                    renderScale: forgedScale.scale,
                  }
                : p,
            ),
            targets: targetsWithForgedIntended,
          },
          manifest: recomputedManifest,
        },
        {
          name: "reordered targets with conflicting page-1 viewport (526.32x681.12)",
          plan: {
            jobId,
            pages: plan.pages.map((p) =>
              p.pageNumber === 1
                ? {
                    ...p,
                    displayedWidthPt: forgedW,
                    displayedHeightPt: forgedH,
                    renderScale: forgedScale.scale,
                  }
                : p,
            ),
            targets: [...targetsWithForgedIntended].reverse(),
          },
          manifest: recomputedManifest,
        },
        {
          name: "reordered targets with duplicate conflicting page-geometry record",
          plan: {
            jobId,
            pages: [
              {
                pageNumber: 1,
                displayedWidthPt: forgedW,
                displayedHeightPt: forgedH,
                rotationDegrees: 0,
                renderScale: forgedScale.scale,
              },
              ...plan.pages,
            ],
            targets: [...targetsWithForgedIntended].reverse(),
          },
          manifest: recomputedManifest,
        },
        {
          name: "duplicate identical page-geometry record for page 1",
          plan: {
            jobId,
            pages: [...plan.pages, plan.pages[0]!],
            targets: plan.targets,
          },
          manifest,
        },
        {
          name: "target referencing missing page geometry (page 1 omitted)",
          plan: {
            jobId,
            pages: plan.pages.filter((p) => p.pageNumber !== 1),
            targets: plan.targets,
          },
          manifest,
        },
        {
          name: "unreferenced dangling page geometry record (page 99)",
          plan: {
            jobId,
            pages: [
              ...plan.pages,
              {
                pageNumber: 99,
                displayedWidthPt: 612,
                displayedHeightPt: 792,
                rotationDegrees: 0,
                renderScale: plan.pages[0]!.renderScale,
              },
            ],
            targets: plan.targets,
          },
          manifest,
        },
        {
          name: "tampered renderScale disagreeing with deterministic bounded scale",
          plan: {
            jobId,
            pages: plan.pages.map((p) =>
              p.pageNumber === 1 ? { ...p, renderScale: (p.renderScale ?? 1) * 0.86 } : p,
            ),
            targets: plan.targets,
          },
          manifest,
        },
      ];

      for (const probe of rejectedProbes) {
        let caught: unknown;
        try {
          validateAndAttachStagedVisualAssets({
            document: direct.document,
            jobId,
            rawRenderPlan: probe.plan,
            rawManifest: probe.manifest,
            stagingSession: session,
            limits: DEC002_NATIVE_PDF_LIMITS,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught, `Expected INVALID_OUTPUT for ${probe.name}`).toBeInstanceOf(ServiceError);
        expect((caught as ServiceError).code).toBe("INVALID_OUTPUT");
      }
    } finally {
      session.cleanup();
    }
  });
});

describe("OBS-P044-004: late-confirmed worker cleanup staging disposal and directory identity protection", () => {
  it("retains staging while unconfirmed, disposes owned failed staging upon genuine late code-73 confirmation, restores admission, and protects substituted directories", async () => {
    const diagram = makePatternedRgbImage("Im1", 100, 80, "diagram-mixed");
    const samplePdf = buildSyntheticPdf([
      {
        images: [diagram],
        operations: [
          pdfTextOp("OBS-P044-004 Late Confirmation Test", 72, 720, 14, "F2"),
          pdfImageOp("Im1", 90, 460, 180, 120),
        ],
      },
    ]);
    const validPng = makeSmallValidPng(32, 24);
    const releaseFile = path.join(tempRoot, "confirm-exit");
    const delayedExitPreload = writeMockWorkerScript(
      "watchdog-delayed-73-preload.mjs",
      `
        import { existsSync } from "node:fs";
        const origExit = process.exit.bind(process);
        process.exit = (code) => {
          if (code === 73) {
            // Hold the real confirmation until the parent has verified quarantine.
            setInterval(() => {
              if (existsSync(${JSON.stringify(releaseFile)})) origExit(73);
            }, 10);
            setTimeout(() => origExit(1), 15000);
            return undefined;
          }
          return origExit(code);
        };
      `,
    ).args[0]!;

    const followUpDoc = makeSyntheticPartialDocument(0);
    const stagingWorker = writeMockWorkerScript(
      "late-confirmed-staging-worker.mjs",
      `
        import { writeFileSync } from "node:fs";
        import path from "node:path";
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        const png = Buffer.from(${JSON.stringify(Buffer.from(validPng).toString("base64"))}, "base64");
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            if (msg.fileName === "admitted-followup.pdf") {
              process.send({
                type: "render-plan",
                jobId,
                renderPlanJson: JSON.stringify({ jobId, pages: [], targets: [] }),
              });
              process.send(
                {
                  type: "result",
                  jobId,
                  payloadJson: ${JSON.stringify(JSON.stringify(followUpDoc))},
                  visualManifestJson: JSON.stringify({ jobId, assets: [] }),
                },
                () => process.exit(0),
              );
              return;
            }
            if (msg.visualRendering?.stagingDir) {
              writeFileSync(
                path.join(msg.visualRendering.stagingDir, "00000000-0000-4000-8000-0000000000aa.png"),
                png,
              );
            }
            process.send({ type: "stage", jobId, stage: "visual-render-started", pageNumber: 1 });
            setTimeout(() => process.exit(0), 25_000);
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    const { spawn: actualSpawn } =
      await vi.importActual<typeof import("node:child_process")>("node:child_process");

    // 1. Late-confirmed cleanup removes owned failed staging and restores admission.
    {
      const cleanupEvents: {
        readonly status: string;
        readonly lateConfirmed: boolean;
      }[] = [];
      let disconnectWatchdogForTest!: () => void;
      const controller = new AbortController();

      vi.mocked(spawn).mockImplementationOnce((command, args, options) =>
        actualSpawn(
          command,
          ["--import", pathToFileURL(delayedExitPreload).href, ...args!],
          options,
        ),
      );

      const extractor = createNativePdfDocumentExtractor({
        limits: { nativeExtractionDeadlineMs: 15_000, cooperativeShutdownGraceMs: 2_000 },
        workerCommand: stagingWorker,
        lifecycleObserver: {
          onWatchdogSpawned: ({ disconnectIpcForTest }) => {
            disconnectWatchdogForTest = disconnectIpcForTest;
          },
          onWorkerSpawned: ({ pid }) => {
            if (pid !== undefined) trackedPids.add(pid);
          },
          onWorkerStage: ({ stage }) => {
            if (stage === "visual-render-started") {
              controller.abort();
              disconnectWatchdogForTest();
            }
          },
          onStagingCleanup: ({ status, lateConfirmed }) => {
            cleanupEvents.push({ status, lateConfirmed });
          },
        },
      });

      await expect(
        extractor.extractWithVisualAssets(
          { fileName: "late-cancel.pdf", format: "pdf", content: samplePdf },
          { stagingRootDir: stagingRoot, signal: controller.signal },
        ),
      ).rejects.toSatisfy(
        (err: unknown) => getPdfExtractionFailureReason(err) === "CALLER_CANCELLED",
      );

      // Immediately after settlement under unconfirmed cleanup: staging MUST still exist and competing extraction MUST be blocked!
      const pendingDirs = readdirSync(stagingRoot);
      expect(pendingDirs).toHaveLength(1);
      expect(
        existsSync(
          path.join(stagingRoot, pendingDirs[0]!, "00000000-0000-4000-8000-0000000000aa.png"),
        ),
      ).toBe(true);
      await expect(
        extractor.extractWithVisualAssets(
          { fileName: "blocked-competing.pdf", format: "pdf", content: samplePdf },
          { stagingRootDir: stagingRoot },
        ),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof ServiceError && err.code === "PROVIDER_UNAVAILABLE",
      );

      // Wait for genuine late watchdog exit code 73 -> owned staging removed and admission restored!
      writeFileSync(releaseFile, "");
      const deadline = Date.now() + 4_000;
      while (Date.now() < deadline && (extractor.active || readdirSync(stagingRoot).length > 0)) {
        await delay(40);
      }
      expect(extractor.active).toBe(false);
      expect(readdirSync(stagingRoot)).toEqual([]);
      expect(cleanupEvents).toEqual([{ status: "removed", lateConfirmed: true }]);
      rmSync(releaseFile);

      // Subsequent extraction is now safely admitted on the EXACT SAME extractor instance.
      const admittedOnSameInstance = await extractor.extractWithVisualAssets(
        { fileName: "admitted-followup.pdf", format: "pdf", content: samplePdf },
        { stagingRootDir: stagingRoot },
      );
      try {
        // Normal successful extraction retains staging through ownership handoff!
        expect(existsSync(admittedOnSameInstance.stagingJobDir)).toBe(true);
      } finally {
        admittedOnSameInstance.cleanupStaging();
      }
      expect(existsSync(admittedOnSameInstance.stagingJobDir)).toBe(false);

      // Real PDF extraction also succeeds and disposes of staging cleanly upon persistence consumption.
      const realExtractor = renderingExtractor();
      const realOut = await realExtractor.extractWithVisualAssets(
        { fileName: "real-followup.pdf", format: "pdf", content: samplePdf },
        { stagingRootDir: stagingRoot },
      );
      try {
        expect(existsSync(realOut.stagingJobDir)).toBe(true);
        expect(realOut.visualAssets.length).toBeGreaterThanOrEqual(1);
      } finally {
        realOut.cleanupStaging();
      }
      expect(existsSync(realOut.stagingJobDir)).toBe(false);
    }

    // 2. Substituted staging directory prevents unsafe deletion on late-confirmed exit!
    {
      const substitutedStagingRoot = path.join(tempRoot, "substituted-staging-root");
      mkdirSync(substitutedStagingRoot, { recursive: true });
      const cleanupEvents: {
        readonly status: string;
        readonly lateConfirmed: boolean;
      }[] = [];
      let disconnectWatchdogForTest!: () => void;
      const controller = new AbortController();

      vi.mocked(spawn).mockImplementationOnce((command, args, options) =>
        actualSpawn(
          command,
          ["--import", pathToFileURL(delayedExitPreload).href, ...args!],
          options,
        ),
      );

      const extractor = createNativePdfDocumentExtractor({
        limits: { nativeExtractionDeadlineMs: 15_000, cooperativeShutdownGraceMs: 50 },
        workerCommand: stagingWorker,
        lifecycleObserver: {
          onWatchdogSpawned: ({ disconnectIpcForTest }) => {
            disconnectWatchdogForTest = disconnectIpcForTest;
          },
          onWorkerSpawned: ({ pid }) => {
            if (pid !== undefined) trackedPids.add(pid);
          },
          onWorkerStage: ({ stage }) => {
            if (stage === "visual-render-started") {
              controller.abort();
              disconnectWatchdogForTest();
            }
          },
          onStagingCleanup: ({ status, lateConfirmed }) => {
            cleanupEvents.push({ status, lateConfirmed });
          },
        },
      });

      await expect(
        extractor.extractWithVisualAssets(
          { fileName: "substituted-cancel.pdf", format: "pdf", content: samplePdf },
          { stagingRootDir: substitutedStagingRoot, signal: controller.signal },
        ),
      ).rejects.toSatisfy(
        (err: unknown) => getPdfExtractionFailureReason(err) === "CALLER_CANCELLED",
      );

      const [jobDirName] = readdirSync(substitutedStagingRoot);
      const jobDirPath = path.join(substitutedStagingRoot, jobDirName!);
      // Substitute the staging directory with a brand-new directory containing a sentinel file
      // Keep the old inode allocated so the replacement cannot inherit its identity.
      renameSync(jobDirPath, path.join(tempRoot, "original-staging-dir"));
      mkdirSync(jobDirPath);
      const sentinelFile = path.join(jobDirPath, "do-not-delete.txt");
      writeFileSync(sentinelFile, "unrelated-data", "utf8");
      writeFileSync(releaseFile, "");

      const deadline = Date.now() + 4_000;
      while (Date.now() < deadline && extractor.active) {
        await delay(40);
      }
      expect(extractor.active).toBe(false);
      // Cleanup MUST refuse to delete the substituted directory and leave sentinel intact!
      expect(existsSync(sentinelFile)).toBe(true);
      expect(cleanupEvents).toEqual([{ status: "ownership-mismatch", lateConfirmed: true }]);
    }
  });
});
