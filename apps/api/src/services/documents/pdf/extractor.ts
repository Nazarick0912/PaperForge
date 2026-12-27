import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Canvas } from "@napi-rs/canvas";
import type { SourceDocument, SourceNormalizedBoundingBox } from "@paperforge/shared";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { ServiceError } from "../../errors.js";
import { isBlankVisual, prioritizeVisuals } from "../visual-triage.js";
import {
  hasPdfFileSignature,
  resolveNativePdfLimits,
  type NativePdfExtractionLimitOverrides,
  type NativePdfExtractionLimits,
} from "../limits.js";
import {
  computeBoundedRenderScale,
  createBudgetedPdfJsCanvasFactory,
  LiveSurfaceBudget,
  SurfaceBudgetExceededError,
} from "./canvas-budget.js";
import {
  bboxArea,
  intersectBBox,
  unionArea,
  IDENTITY_MATRIX,
  multiplyMatrix,
  normalizeRect,
  transformRect,
} from "./geometry.js";
import {
  appendUnresolvedVisualLimitations,
  buildNativePdfSourceDocumentWithRenderPlan,
} from "./source-document.js";
import { assemblePageNativeText, type RunningTextBudget } from "./text-assembly.js";
import type {
  EmbeddedImageCandidate,
  Matrix6,
  MutableMatrix6,
  NativePdfTextBlock,
  PageVisualInputs,
  PdfExtractionDiagnostics,
  RawVectorPrimitive,
  UnsupportedVisualOperatorRecord,
  WorkerVisualManifest,
  WorkerVisualRenderPlan,
} from "./types.js";
import { clusterPageVectorPrimitives, detectDocumentVisualRegions } from "./visual-detection.js";
import { normalizePdfRotationDegrees, renderPlannedPdfVisuals } from "./visual-renderer.js";

const OPS = pdfjsLib.OPS;
// A scan inset by 10% on each edge still occupies 64% of the page.
const LARGE_RASTER_SHARE = 0.6;
const MIXED_RASTER_SHARE = 0.1;
const TEXT_SAMPLE_COLUMNS = 32;
const TEXT_SAMPLE_ROWS = 8;
// Text under a highlighter keeps far more light than this. Under solid paint it keeps none.
const MIN_VISIBLE_LIGHT = 0.1;

// Verified pdfjs-dist 6.5.438 internal DrawOPS paint operator classification
const PAINT_OPS = new Set<number>([
  OPS.stroke,
  OPS.closeStroke,
  OPS.fill,
  OPS.eoFill,
  OPS.fillStroke,
  OPS.eoFillStroke,
  OPS.closeFillStroke,
  OPS.closeEOFillStroke,
  OPS.rawFillPath,
]);

const STROKE_OPS = new Set<number>([
  OPS.stroke,
  OPS.closeStroke,
  OPS.fillStroke,
  OPS.eoFillStroke,
  OPS.closeFillStroke,
  OPS.closeEOFillStroke,
]);

const FILL_OPS = new Set<number>([
  OPS.fill,
  OPS.eoFill,
  OPS.fillStroke,
  OPS.eoFillStroke,
  OPS.closeFillStroke,
  OPS.closeEOFillStroke,
  OPS.rawFillPath,
]);

const UNSUPPORTED_VISUAL_OPS = new Map<number, string>([
  [OPS.shadingFill, "shadingFill"],
  [OPS.paintXObject, "paintXObject"],
  [OPS.paintImageXObjectRepeat, "paintImageXObjectRepeat"],
  [OPS.paintImageMaskXObjectRepeat, "paintImageMaskXObjectRepeat"],
  [OPS.paintImageMaskXObjectGroup, "paintImageMaskXObjectGroup"],
  [OPS.paintInlineImageXObjectGroup, "paintInlineImageXObjectGroup"],
  [OPS.paintSolidColorImageMask, "paintSolidColorImageMask"],
]);

const OVERSIZED_IMAGE_WARNING_FRAGMENT = "Image exceeded maximum allowed size";

export interface PdfJsResourcePaths {
  readonly packageRoot: string;
  readonly cMapUrl: string;
  readonly standardFontDataUrl: string;
  readonly iccUrl: string;
  readonly wasmUrl: string;
}

let cachedResourcePaths: PdfJsResourcePaths | null = null;

function ensureTrailingSlashPath(dirPath: string): string {
  // PDF.js `getFactoryUrlProp` strictly requires a trailing "/" while `NodeBinaryDataFactory`
  // passes `${baseUrl}${filename}` directly to `fs.promises.readFile`. Using a native absolute
  // path with "/" separators satisfies both PDF.js validation and Windows/POSIX `fs.readFile`.
  const normalized = path.resolve(dirPath).replaceAll("\\", "/");
  return normalized.endsWith("/") ? normalized : `${normalized}/`;
}

/**
 * Resolves installed `pdfjs-dist` resource directories relative to module resolution
 * (independent of `process.cwd()` and compatible with pnpm workspace layout).
 *
 * Uses native absolute directory paths with trailing `path.sep` rather than `file://` URLs
 * because PDF.js's `NodeBinaryDataFactory` passes `${baseUrl}${filename}` directly to
 * `fs.promises.readFile(pathString)`, which fails on Windows `file:///` strings.
 */
export function resolvePdfJsResourcePaths(): PdfJsResourcePaths {
  if (cachedResourcePaths) {
    return cachedResourcePaths;
  }

  const requireFromHere = createRequire(import.meta.url);
  const packageJsonPath = requireFromHere.resolve("pdfjs-dist/package.json");
  const packageRoot = path.dirname(packageJsonPath);

  const cmapsDir = path.join(packageRoot, "cmaps");
  const standardFontsDir = path.join(packageRoot, "standard_fonts");
  const iccsDir = path.join(packageRoot, "iccs");
  const wasmDir = path.join(packageRoot, "wasm");

  for (const [label, dir] of [
    ["cmaps", cmapsDir],
    ["standard_fonts", standardFontsDir],
    ["iccs", iccsDir],
    ["wasm", wasmDir],
  ] as const) {
    if (!existsSync(dir)) {
      throw new ServiceError(
        "INTERNAL_ERROR",
        `Required pdfjs-dist resource directory "${label}" is missing from installation.`,
      );
    }
  }

  cachedResourcePaths = Object.freeze({
    packageRoot,
    cMapUrl: ensureTrailingSlashPath(cmapsDir),
    standardFontDataUrl: ensureTrailingSlashPath(standardFontsDir),
    iccUrl: ensureTrailingSlashPath(iccsDir),
    wasmUrl: ensureTrailingSlashPath(wasmDir),
  });

  return cachedResourcePaths;
}

function isNearWhiteRgb(rgb: readonly [number, number, number]): boolean {
  return rgb[0] >= 0.96 && rgb[1] >= 0.96 && rgb[2] >= 0.96;
}

function parseHexOrRgb(args: readonly unknown[]): [number, number, number] | null {
  if (
    args.length === 1 &&
    typeof args[0] === "string" &&
    args[0].startsWith("#") &&
    args[0].length === 7
  ) {
    const hex = args[0];
    const r = Number.parseInt(hex.slice(1, 3), 16);
    const g = Number.parseInt(hex.slice(3, 5), 16);
    const b = Number.parseInt(hex.slice(5, 7), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r / 255, g / 255, b / 255];
    }
  }
  if (
    args.length >= 3 &&
    typeof args[0] === "number" &&
    typeof args[1] === "number" &&
    typeof args[2] === "number"
  ) {
    const scale = args[0] > 1 || args[1] > 1 || args[2] > 1 ? 255 : 1;
    return [args[0] / scale, args[1] / scale, args[2] / scale];
  }
  if (args.length === 1 && typeof args[0] === "number") {
    const g = args[0] > 1 ? args[0] / 255 : args[0];
    return [g, g, g];
  }
  return null;
}

function computeRegionVisualHash(
  refCanvas: Canvas,
  bbox: SourceNormalizedBoundingBox,
  budget: LiveSurfaceBudget,
): string | undefined {
  const w = refCanvas.width;
  const h = refCanvas.height;
  if (w <= 0 || h <= 0) {
    return undefined;
  }

  const sx = Math.max(0, Math.floor(bbox.x0 * w));
  const sy = Math.max(0, Math.floor(bbox.y0 * h));
  const sw = Math.max(1, Math.min(w - sx, Math.ceil((bbox.x1 - bbox.x0) * w)));
  const sh = Math.max(1, Math.min(h - sy, Math.ceil((bbox.y1 - bbox.y0) * h)));

  let thumbCanvas: Canvas | null = null;
  try {
    const allocated = budget.allocate(16, 16);
    thumbCanvas = allocated.canvas;
    const tctx = allocated.context;
    tctx.fillStyle = "#ffffff";
    tctx.fillRect(0, 0, 16, 16);
    tctx.drawImage(refCanvas, sx, sy, sw, sh, 0, 0, 16, 16);
    const rgba = tctx.getImageData(0, 0, 16, 16).data;
    // Quantize RGB into 4-bit buckets (16 levels) to tolerate sub-pixel rendering jitter across pages
    const quantized = Buffer.alloc(16 * 16 * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      quantized[j] = (rgba[i]! >> 4) & 0x0f;
      quantized[j + 1] = (rgba[i + 1]! >> 4) & 0x0f;
      quantized[j + 2] = (rgba[i + 2]! >> 4) & 0x0f;
    }
    return crypto.createHash("sha256").update(quantized).digest("hex").slice(0, 16);
  } catch {
    return undefined;
  } finally {
    budget.release(thumbCanvas);
  }
}

interface GraphicsState {
  uncertainCover: boolean;
  textMode: number;
  ctm: MutableMatrix6;
  fillRgb: [number, number, number];
  strokeRgb: [number, number, number];
  fillAlpha: number;
  strokeAlpha: number;
}

interface RawImagePlacement {
  readonly grouped: boolean;
  readonly paintIndex: number;
  readonly canCoverText: boolean;
  readonly inlineKind?: unknown;
  readonly id: string;
  readonly bbox: SourceNormalizedBoundingBox;
  readonly displayedTransform: Matrix6;
  readonly objectKey?: string;
  readonly inlineWidth?: number;
  readonly inlineHeight?: number;
}

// PDF.js batches repeated tiles into one paint operation. Expand their
// placements for coverage while keeping the original full-page visual routing.
function* imageMatrices(fn: number, args: unknown[], ctm: Matrix6): Generator<Matrix6> {
  if (fn === OPS.paintImageXObjectRepeat || fn === OPS.paintImageMaskXObjectRepeat) {
    const mask = fn === OPS.paintImageMaskXObjectRepeat;
    const positions = args[mask ? 5 : 3];
    if (!(positions instanceof Float32Array)) return;
    const [a, b, c, d] = mask ? args.slice(1, 5) : [args[1], 0, 0, args[2]];
    if (
      typeof a !== "number" ||
      typeof b !== "number" ||
      typeof c !== "number" ||
      typeof d !== "number"
    )
      return;
    for (let j = 0; j + 1 < positions.length; j += 2)
      yield multiplyMatrix(ctm, [a, b, c, d, positions[j]!, positions[j + 1]!]);
  } else if (fn === OPS.paintInlineImageXObjectGroup || fn === OPS.paintImageMaskXObjectGroup) {
    const parts = args[fn === OPS.paintInlineImageXObjectGroup ? 1 : 0];
    if (!Array.isArray(parts)) return;
    for (const part of parts as { transform?: Matrix6 }[])
      if (part?.transform?.length === 6) yield multiplyMatrix(ctm, part.transform);
  } else yield ctm;
}

interface OperatorListInspection {
  readonly firstVisibleText: number;
  readonly lastVisibleText: number;
  readonly invisibleText: boolean;
  readonly imagePlacements: readonly RawImagePlacement[];
  readonly vectorPrimitives: readonly RawVectorPrimitive[];
  readonly unsupportedVisualOperators: readonly UnsupportedVisualOperatorRecord[];
  readonly truncatedByLimits: boolean;
  readonly truncationLimitations: readonly string[];
}

export function inspectPdfOperatorList(params: {
  readonly opList: Awaited<ReturnType<pdfjsLib.PDFPageProxy["getOperatorList"]>>;
  readonly viewportTransform: Matrix6;
  readonly displayedWidthPt: number;
  readonly displayedHeightPt: number;
  readonly pageNumber: number;
  readonly limits: NativePdfExtractionLimits;
}): OperatorListInspection {
  const { opList, viewportTransform, displayedWidthPt, displayedHeightPt, pageNumber, limits } =
    params;

  const imagePlacements: RawImagePlacement[] = [];
  const vectorPrimitives: RawVectorPrimitive[] = [];
  const unsupportedCounts = new Map<string, { opCode: number; opName: string; count: number }>();
  const truncationLimitations: string[] = [];
  let imageCapReached = false;
  let vectorCapReached = false;

  const recordUnsupported = (opCode: number, opName: string): void => {
    const key = `${opCode}:${opName}`;
    const existing = unsupportedCounts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      unsupportedCounts.set(key, { opCode, opName, count: 1 });
    }
  };

  const stack: GraphicsState[] = [];
  let invisibleText = false;
  let firstVisibleText = Infinity;
  let lastVisibleText = -1;
  let state: GraphicsState = {
    uncertainCover: false,
    textMode: 0,
    ctm: [...IDENTITY_MATRIX] as MutableMatrix6,
    fillRgb: [0, 0, 0],
    strokeRgb: [0, 0, 0],
    fillAlpha: 1,
    strokeAlpha: 1,
  };

  const pushState = (): void => {
    stack.push({
      uncertainCover: state.uncertainCover,
      textMode: state.textMode,
      ctm: [...state.ctm] as MutableMatrix6,
      fillRgb: [...state.fillRgb] as [number, number, number],
      strokeRgb: [...state.strokeRgb] as [number, number, number],
      fillAlpha: state.fillAlpha,
      strokeAlpha: state.strokeAlpha,
    });
  };

  const popState = (): void => {
    const prev = stack.pop();
    if (prev) {
      state = prev;
    }
  };

  let imgIdx = 0;

  for (let i = 0; i < opList.fnArray.length; i += 1) {
    const fn = opList.fnArray[i]!;
    const args = (opList.argsArray[i] ?? []) as unknown[];

    switch (fn) {
      case OPS.setTextRenderingMode:
        state.textMode = Number(args[0]);
        break;
      case OPS.showText:
      case OPS.showSpacedText:
      case OPS.nextLineShowText:
      case OPS.nextLineSetSpacingShowText: {
        const mode = state.textMode & 3;
        const fill = mode !== 1 && mode !== 3 && state.fillAlpha > 0;
        const stroke = (mode === 1 || mode === 2) && state.strokeAlpha > 0;
        if (!fill && !stroke) invisibleText = true;
        else {
          firstVisibleText = Math.min(firstVisibleText, i);
          lastVisibleText = i;
        }
        break;
      }
      case OPS.clip:
      case OPS.eoClip:
        state.uncertainCover = true;
        break;
      case OPS.save:
        pushState();
        break;
      case OPS.restore:
        popState();
        break;
      case OPS.transform: {
        if (args.length >= 6) {
          const m: Matrix6 = [
            Number(args[0]),
            Number(args[1]),
            Number(args[2]),
            Number(args[3]),
            Number(args[4]),
            Number(args[5]),
          ];
          if (m.every(Number.isFinite)) {
            state.ctm = multiplyMatrix(state.ctm, m);
          }
        }
        break;
      }
      case OPS.paintFormXObjectBegin: {
        pushState();
        const matrix = args[0] as number[] | null | undefined;
        if (Array.isArray(matrix) && matrix.length === 6 && matrix.every(Number.isFinite)) {
          state.ctm = multiplyMatrix(state.ctm, matrix as unknown as Matrix6);
        }
        break;
      }
      case OPS.paintFormXObjectEnd:
        popState();
        break;
      case OPS.setFillRGBColor:
      case OPS.setFillGray: {
        const rgb = parseHexOrRgb(args);
        if (rgb) {
          state.fillRgb = rgb;
        }
        break;
      }
      case OPS.setStrokeRGBColor:
      case OPS.setStrokeGray: {
        const rgb = parseHexOrRgb(args);
        if (rgb) {
          state.strokeRgb = rgb;
        }
        break;
      }
      case OPS.setFillTransparent:
        state.fillAlpha = 0;
        break;
      case OPS.setStrokeTransparent:
        state.strokeAlpha = 0;
        break;
      case OPS.setGState: {
        const entries = Array.isArray(args[0]) ? (args[0] as Array<[string, unknown]>) : [];
        for (const entry of entries) {
          if (!Array.isArray(entry) || entry.length < 2) {
            continue;
          }
          const [key, val] = entry;
          if (key === "SMask" || key === "BM") state.uncertainCover = true;
          if (key === "ca" && typeof val === "number" && Number.isFinite(val)) {
            state.fillAlpha = val;
          } else if (key === "CA" && typeof val === "number" && Number.isFinite(val)) {
            state.strokeAlpha = val;
          }
        }
        break;
      }
      case OPS.paintImageMaskXObjectGroup:
      case OPS.paintImageMaskXObjectRepeat:
      case OPS.paintImageXObjectRepeat:
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintInlineImageXObject: {
        const objectKey = typeof args[0] === "string" ? args[0] : undefined;
        const inlineData =
          typeof args[0] === "object" && args[0] !== null
            ? (args[0] as { width?: unknown; height?: unknown; kind?: unknown })
            : undefined;
        const inlineWidth =
          typeof inlineData?.width === "number" && inlineData.width > 0
            ? inlineData.width
            : fn === OPS.paintImageXObject &&
                typeof args[1] === "number" &&
                Number.isFinite(args[1]) &&
                args[1] > 0
              ? args[1]
              : undefined;
        const inlineHeight =
          typeof inlineData?.height === "number" && inlineData.height > 0
            ? inlineData.height
            : fn === OPS.paintImageXObject &&
                typeof args[2] === "number" &&
                Number.isFinite(args[2]) &&
                args[2] > 0
              ? args[2]
              : undefined;

        const unsupported = UNSUPPORTED_VISUAL_OPS.get(fn);
        if (unsupported) recordUnsupported(fn, unsupported);
        for (const matrix of imageMatrices(fn, args, state.ctm)) {
          if (imagePlacements.length >= limits.maxEmbeddedImagesPerPage) {
            if (!imageCapReached) {
              imageCapReached = true;
              truncationLimitations.push(
                `Page ${pageNumber} exceeded the bounded per-page embedded image candidate limit (${limits.maxEmbeddedImagesPerPage}).`,
              );
            }
            break;
          }

          const totalMatrix = multiplyMatrix(viewportTransform, matrix);
          const [dx0, dy0, dx1, dy1] = transformRect(totalMatrix, 0, 0, 1, 1);
          const norm = normalizeRect(dx0, dy0, dx1, dy1, displayedWidthPt, displayedHeightPt);
          if (norm) {
            imgIdx += 1;
            imagePlacements.push({
              grouped: !!unsupported,
              paintIndex: i,
              canCoverText:
                !state.uncertainCover &&
                state.fillAlpha === 1 &&
                fn !== OPS.paintImageMaskXObject &&
                fn !== OPS.paintImageMaskXObjectGroup &&
                fn !== OPS.paintImageMaskXObjectRepeat,
              inlineKind: inlineData?.kind,
              id: `p${pageNumber}-img-${imgIdx}`,
              bbox: norm,
              displayedTransform: totalMatrix,
              ...(objectKey ? { objectKey } : {}),
              ...(inlineWidth !== undefined ? { inlineWidth } : {}),
              ...(inlineHeight !== undefined ? { inlineHeight } : {}),
            });
          }
        }
        break;
      }
      case OPS.constructPath: {
        // Defensive validation for pdfjs-dist 6.5.438 OPS.constructPath layout:
        // [paintOp, [pathData], minMax]
        if (args.length < 3 || typeof args[0] !== "number") {
          recordUnsupported(fn, "constructPath(unexpected-arg-shape)");
          break;
        }
        const paintOp = args[0];
        if (!PAINT_OPS.has(paintOp)) {
          // Clipping-only or endPath operator (not painted)
          break;
        }

        const pathBufWrapper = Array.isArray(args[1]) ? args[1] : null;
        if (!pathBufWrapper) {
          recordUnsupported(fn, "constructPath(unexpected-path-wrapper)");
          break;
        }
        const rawPathData = pathBufWrapper[0];
        const pathData =
          rawPathData === undefined || rawPathData === null
            ? null
            : Array.isArray(rawPathData) || ArrayBuffer.isView(rawPathData)
              ? (rawPathData as ArrayLike<number>)
              : undefined;
        if (pathData === undefined) {
          recordUnsupported(fn, "constructPath(unexpected-path-buffer)");
          break;
        }

        const minMax = args[2] as ArrayLike<unknown> | null | undefined;
        if (
          !minMax ||
          typeof minMax.length !== "number" ||
          minMax.length < 4 ||
          typeof minMax[0] !== "number" ||
          typeof minMax[1] !== "number" ||
          typeof minMax[2] !== "number" ||
          typeof minMax[3] !== "number" ||
          !Number.isFinite(minMax[0]) ||
          !Number.isFinite(minMax[1]) ||
          !Number.isFinite(minMax[2]) ||
          !Number.isFinite(minMax[3])
        ) {
          recordUnsupported(fn, "constructPath(invalid-minMax)");
          break;
        }

        const hasStroke = STROKE_OPS.has(paintOp) && state.strokeAlpha > 0;
        const hasFill = FILL_OPS.has(paintOp) && state.fillAlpha > 0;
        if (!hasStroke && !hasFill) {
          break;
        }

        if (vectorPrimitives.length >= limits.maxVectorPrimitivesPerPage) {
          if (!vectorCapReached) {
            vectorCapReached = true;
            truncationLimitations.push(
              `Page ${pageNumber} exceeded the bounded per-page vector primitive clustering limit (${limits.maxVectorPrimitivesPerPage}).`,
            );
          }
          break;
        }

        let hasCurves = false;
        let segmentCount = 0;
        let malformedPathCmd = false;
        if (pathData && pathData.length > 0) {
          for (let k = 0; k < pathData.length;) {
            const cmd = pathData[k++];
            if (cmd === 0 || cmd === 1) {
              k += 2;
              segmentCount += 1;
            } else if (cmd === 2) {
              k += 6;
              hasCurves = true;
              segmentCount += 1;
            } else if (cmd === 3) {
              k += 4;
              hasCurves = true;
              segmentCount += 1;
            } else if (cmd === 4) {
              // closePath
            } else {
              malformedPathCmd = true;
              break;
            }
          }
        }
        if (malformedPathCmd) {
          recordUnsupported(fn, "constructPath(unknown-path-cmd)");
          break;
        }

        const totalMatrix = multiplyMatrix(viewportTransform, state.ctm);
        const [dx0, dy0, dx1, dy1] = transformRect(
          totalMatrix,
          minMax[0],
          minMax[1],
          minMax[2],
          minMax[3],
        );
        const norm = normalizeRect(dx0, dy0, dx1, dy1, displayedWidthPt, displayedHeightPt);
        if (!norm) {
          break;
        }

        const isWhiteFillOnly = hasFill && !hasStroke && isNearWhiteRgb(state.fillRgb);
        vectorPrimitives.push({
          bbox: norm,
          hasStroke,
          hasFill,
          hasCurves,
          isWhiteOrNearWhiteFillOnly: isWhiteFillOnly,
          segmentCount: Math.max(1, segmentCount),
        });
        break;
      }
      default: {
        const unsupportedName = UNSUPPORTED_VISUAL_OPS.get(fn);
        if (unsupportedName) {
          recordUnsupported(fn, unsupportedName);
        }
        break;
      }
    }
  }

  return {
    firstVisibleText,
    lastVisibleText,
    invisibleText,
    imagePlacements,
    vectorPrimitives,
    unsupportedVisualOperators: [...unsupportedCounts.values()],
    truncatedByLimits: imageCapReached || vectorCapReached,
    truncationLimitations,
  };
}

interface PdfJsImage {
  readonly width?: unknown;
  readonly height?: unknown;
  readonly kind?: unknown;
  readonly data?: unknown;
}

// Images on the operator list decode separately from the rendered page and can finish after it.
// PDF.js answers null for an image it cannot decode, and never answers after an abort.
function loadImage(
  store: pdfjsLib.PDFPageProxy["objs"],
  key: string,
  signal: AbortSignal | undefined,
): Promise<PdfJsImage | null> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("PDF extraction was aborted."));
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    store.get(key, (image: PdfJsImage | null) => {
      signal?.removeEventListener("abort", abort);
      resolve(image);
    });
  });
}

interface AlphaImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

// Returns an image only when at least half of its pixels are fully clear.
function readClearImage({ width, height, kind, data }: PdfJsImage): AlphaImage | undefined {
  if (kind !== pdfjsLib.ImageKind.RGBA_32BPP || !ArrayBuffer.isView(data)) return undefined;
  if (typeof width !== "number" || typeof height !== "number") return undefined;
  const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const pixels = width * height;
  if (!pixels || rgba.length !== pixels * 4) return undefined;
  let clear = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 0) clear += 1;
  return clear >= pixels / 2 ? { width, height, rgba } : undefined;
}

// Dims a fixed grid of points across one text block, so the cost does not grow with image size.
// `light` keeps the share of the text that shows through every image checked so far.
function dimTextUnderImage(
  light: Float32Array,
  bounds: SourceNormalizedBoundingBox,
  { width, height, rgba }: AlphaImage,
  [a, b, c, d, e, f]: Matrix6,
  pageWidth: number,
  pageHeight: number,
): void {
  const determinant = a * d - b * c;
  for (let i = 0; i < light.length; i += 1) {
    const column = ((i % TEXT_SAMPLE_COLUMNS) + 0.5) / TEXT_SAMPLE_COLUMNS;
    const row = (Math.floor(i / TEXT_SAMPLE_COLUMNS) + 0.5) / TEXT_SAMPLE_ROWS;
    const x = (bounds.x0 + column * (bounds.x1 - bounds.x0)) * pageWidth - e;
    const y = (bounds.y0 + row * (bounds.y1 - bounds.y0)) * pageHeight - f;
    // PDF images fill a unit square with their first row at the top, where y is 1.
    const px = Math.floor(((d * x - c * y) / determinant) * width);
    const py = Math.floor((1 - (a * y - b * x) / determinant) * height);
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    light[i]! *= 1 - rgba[(py * width + px) * 4 + 3]! / 255;
  }
}

function isMostlyHidden(light: Float32Array): boolean {
  return light.filter((share) => share < MIN_VISIBLE_LIGHT).length >= light.length / 2;
}

function classifyPdfJsError(error: unknown, aborted: boolean): ServiceError {
  if (error instanceof ServiceError) {
    return error;
  }

  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);

  if (aborted || name === "AbortException" || name === "RenderingCancelledException") {
    return new ServiceError("CANCELLED", "Native PDF extraction was cancelled.", { cause: error });
  }

  if (
    name === "PasswordException" ||
    /password|unknown encryption method|unsupported encryption|invalid crypt filter/i.test(message)
  ) {
    return new ServiceError(
      "INVALID_INPUT",
      "Encrypted or password-protected PDF documents are not supported.",
      { cause: error },
    );
  }

  if (
    name === "InvalidPDFException" ||
    name === "FormatError" ||
    name === "MissingPDFException" ||
    name === "UnexpectedResponseException" ||
    /invalid pdf|corrupt|bad xref|missing pdf|formaterror/i.test(message)
  ) {
    return new ServiceError("INVALID_INPUT", "Malformed or corrupted PDF document.", {
      cause: error,
    });
  }

  return new ServiceError("INTERNAL_ERROR", `PDF extraction failed unexpectedly: ${message}`, {
    cause: error,
  });
}

export type DirectPdfExtractionStage =
  "pdf-loaded" | "canvas-render-started" | "visual-render-started";

export interface DirectPdfExtractionInput {
  readonly fileName: string;
  readonly content: Uint8Array;
  readonly limits?: NativePdfExtractionLimitOverrides;
  readonly signal?: AbortSignal;
  readonly onStage?: (stage: DirectPdfExtractionStage, pageNumber?: number) => void;
  /** Emitted after page/region planning completes and strictly before visual rendering starts. */
  readonly onRenderPlan?: (plan: WorkerVisualRenderPlan) => void;
  /**
   * Opt-in bounded visual asset rendering inside the same open PDF.js session.
   * Omitted for native-only extraction so zero visual assets or staging writes occur.
   */
  readonly visualRendering?: {
    readonly stagingDir: string;
    readonly combineRegions?: boolean;
    readonly jobId: string;
  };
}

export interface DirectPdfExtractionOutput {
  readonly document: SourceDocument;
  readonly visualRenderPlan?: WorkerVisualRenderPlan;
  readonly visualManifest?: WorkerVisualManifest;
  readonly diagnostics: PdfExtractionDiagnostics;
}

/**
 * Core single-page-at-a-time native PDF extraction engine powered by `pdfjs-dist@6.5.438`
 * and `@napi-rs/canvas@1.2.1`.
 *
 * Designed to execute inside the supervised isolated child-process worker (`worker-entry.ts`)
 * rather than directly on the main API process, while remaining directly callable in focused
 * unit tests for diagnostics and memory-budget assertions.
 */
export async function extractNativePdfDocument(
  input: DirectPdfExtractionInput,
): Promise<DirectPdfExtractionOutput> {
  const limits = resolveNativePdfLimits(input.limits);

  if (typeof input.fileName !== "string" || input.fileName.trim().length === 0) {
    throw new ServiceError("INVALID_INPUT", "Document fileName must contain non-whitespace text.");
  }
  if (!(input.content instanceof Uint8Array)) {
    throw new ServiceError("INVALID_INPUT", "Document content must be a Uint8Array.");
  }
  if (input.content.byteLength === 0) {
    throw new ServiceError("INVALID_INPUT", "PDF input is empty (0 bytes).");
  }
  if (input.content.byteLength > limits.maxInputFileBytes) {
    throw new ServiceError(
      "INVALID_INPUT",
      `PDF input size (${input.content.byteLength} bytes) exceeds the ${limits.maxInputFileBytes}-byte limit.`,
    );
  }
  if (!hasPdfFileSignature(input.content)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Input bytes do not carry a valid %PDF- file signature.",
    );
  }

  const throwIfAborted = (): void => {
    if (input.signal?.aborted) {
      throw new ServiceError("CANCELLED", "Native PDF extraction was cancelled.");
    }
  };

  throwIfAborted();

  const resources = resolvePdfJsResourcePaths();
  const surfaceBudget = new LiveSurfaceBudget({
    maxSingleSurfacePixels: limits.maxImageOrRenderPixels,
    maxAggregateLiveSurfacePixels: limits.maxAggregateLiveSurfacePixels,
    maxLiveSurfaces: limits.maxLiveSurfaces,
    maxSurfaceDimensionPx: limits.maxSurfaceDimensionPx,
  });

  // Copy caller-owned bytes because PDF.js transfers `data.buffer` internally on GetDocRequest.
  const isolatedCopy = new Uint8Array(input.content.byteLength);
  isolatedCopy.set(input.content);

  // Scoped PDF.js warning collector (isolated inside worker; never leaks to stdout/stderr).
  const collectedPdfJsWarnings: string[] = [];
  let currentPageOversizedImageWarnings = 0;
  const originalConsoleWarn = console.warn;
  console.warn = (...warnArgs: unknown[]) => {
    const rendered = warnArgs.map((arg) => String(arg)).join(" ");
    if (rendered.includes(OVERSIZED_IMAGE_WARNING_FRAGMENT)) {
      currentPageOversizedImageWarnings += 1;
    }
    if (collectedPdfJsWarnings.length < 50) {
      collectedPdfJsWarnings.push(rendered);
    }
  };

  let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
  let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
  let activeRenderTask: pdfjsLib.RenderTask | null = null;

  const cancelActiveRenderTask = (): void => {
    const task = activeRenderTask;
    activeRenderTask = null;
    if (!task) {
      return;
    }
    try {
      task.cancel();
    } catch {
      // Ignore cancel errors during cooperative teardown
    }
  };

  const onAbort = (): void => {
    cancelActiveRenderTask();
    if (loadingTask) {
      void loadingTask.destroy().catch(() => {});
    }
  };

  try {
    loadingTask = pdfjsLib.getDocument({
      data: isolatedCopy,
      verbosity: pdfjsLib.VerbosityLevel.WARNINGS,
      cMapUrl: resources.cMapUrl,
      cMapPacked: true,
      standardFontDataUrl: resources.standardFontDataUrl,
      iccUrl: resources.iccUrl,
      wasmUrl: resources.wasmUrl,
      useWorkerFetch: false,
      useSystemFonts: false,
      enableXfa: false,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true,
      disableFontFace: true,
      disableWorkerRendering: true,
      maxImageSize: limits.maxImageOrRenderPixels,
      canvasMaxAreaInBytes: limits.maxImageOrRenderPixels * 4,
      CanvasFactory: createBudgetedPdfJsCanvasFactory(surfaceBudget),
    });

    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
      } else {
        input.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    throwIfAborted();
    pdfDoc = await loadingTask.promise;
    throwIfAborted();

    // OBS-P043-002: PDF.js silently unlocks encrypted PDFs (including AES-256 V=5 R=5/R=6 and
    // RC4/AES-128 owner-password documents) when an empty user password ("") validates against /U.
    // Inspect both `getMetadata().info.EncryptFilterName` (`xref.encrypt?.filterName`) and
    // `getPermissions()` (`xref.trailer.get("Encrypt")`) before traversing any page.
    const [docMetadata, docPermissions] = await Promise.all([
      pdfDoc.getMetadata(),
      pdfDoc.getPermissions(),
    ]);
    throwIfAborted();

    const docInfo =
      docMetadata && typeof docMetadata.info === "object" && docMetadata.info !== null
        ? (docMetadata.info as Record<string, unknown>)
        : undefined;
    const encryptFilterName = docInfo?.EncryptFilterName;
    const isEncryptedFlag = docInfo?.IsEncrypted;
    const hasEncryptionMetadata =
      (typeof encryptFilterName === "string" && encryptFilterName.trim().length > 0) ||
      isEncryptedFlag === true ||
      (typeof isEncryptedFlag === "string" &&
        isEncryptedFlag.trim().length > 0 &&
        isEncryptedFlag.trim().toLowerCase() !== "no" &&
        isEncryptedFlag.trim().toLowerCase() !== "false") ||
      docPermissions !== null;

    if (hasEncryptionMetadata) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Encrypted or password-protected PDF documents are not supported.",
      );
    }

    input.onStage?.("pdf-loaded");

    const numPages = pdfDoc.numPages;
    if (numPages > limits.maxPhysicalPages) {
      throw new ServiceError(
        "INVALID_INPUT",
        `PDF page count (${numPages}) exceeds the maximum allowed limit of ${limits.maxPhysicalPages} physical pages.`,
      );
    }

    const runningTextBudget: RunningTextBudget = {
      totalCharacters: 0,
      totalBlocks: 0,
    };
    const pageInputs: PageVisualInputs[] = [];

    for (let pageNumber = 1; pageNumber <= numPages; pageNumber += 1) {
      throwIfAborted();
      currentPageOversizedImageWarnings = 0;

      const page = await pdfDoc.getPage(pageNumber);
      let refCanvas: Canvas | null = null;

      try {
        throwIfAborted();
        const viewport1x = page.getViewport({ scale: 1 });
        const dispW = viewport1x.width;
        const dispH = viewport1x.height;
        const viewportTransform = viewport1x.transform as unknown as Matrix6;

        // 1. Native text extraction FIRST so verified native text is always preserved even if
        //    later visual inspection exceeds canvas budgets.
        const textContent = await page.getTextContent({ includeMarkedContent: false });
        throwIfAborted();

        const assembledText = assemblePageNativeText({
          textContent,
          viewportTransform,
          displayedWidthPt: dispW,
          displayedHeightPt: dispH,
          pageNumber,
          limits,
          budget: runningTextBudget,
        });

        // 2. Inspect operator list for embedded images, vector geometry, and unsupported visual ops.
        const opList = await page.getOperatorList();
        throwIfAborted();

        const opInspection = inspectPdfOperatorList({
          opList,
          viewportTransform,
          displayedWidthPt: dispW,
          displayedHeightPt: dispH,
          pageNumber,
          limits,
        });

        // 3. Single-page bounded analysis rendering (released immediately before moving on).
        let visualInspectionIncomplete = opInspection.truncatedByLimits;
        const visualInspectionLimitations: string[] = [...opInspection.truncationLimitations];
        let renderClampedNote: string | undefined;
        let effectiveRenderDpi = limits.analysisRenderDpi;
        let hasVisibleInk: boolean | undefined;

        const scalePlan = computeBoundedRenderScale(
          dispW,
          dispH,
          limits.analysisRenderDpi,
          limits.maxImageOrRenderPixels,
          limits.maxSurfaceDimensionPx,
        );

        if (!scalePlan.ok) {
          visualInspectionIncomplete = true;
          visualInspectionLimitations.push(scalePlan.reason);
        } else {
          effectiveRenderDpi = scalePlan.effectiveDpi;
          if (scalePlan.clamped) {
            renderClampedNote = `Page ${pageNumber} analysis rendering was clamped from ${limits.analysisRenderDpi} DPI to ${scalePlan.effectiveDpi} DPI to stay within the ${limits.maxImageOrRenderPixels.toLocaleString("en-US")}-pixel render limit.`;
          }

          const renderViewport = page.getViewport({ scale: scalePlan.scale });
          const canvasW = Math.max(1, Math.ceil(renderViewport.width));
          const canvasH = Math.max(1, Math.ceil(renderViewport.height));

          try {
            const allocated = surfaceBudget.allocate(canvasW, canvasH);
            refCanvas = allocated.canvas;
            const refCtx = allocated.context;
            refCtx.fillStyle = "#ffffff";
            refCtx.fillRect(0, 0, canvasW, canvasH);

            activeRenderTask = page.render({
              canvasContext: refCtx as never,
              viewport: renderViewport,
              canvas: refCanvas as never,
            });
            input.onStage?.("canvas-render-started", pageNumber);
            await activeRenderTask.promise;
            activeRenderTask = null;
            throwIfAborted();

            hasVisibleInk = !isBlankVisual(refCanvas);
          } catch (renderError) {
            activeRenderTask = null;
            if (input.signal?.aborted) {
              throw renderError;
            }
            if (renderError instanceof SurfaceBudgetExceededError) {
              visualInspectionIncomplete = true;
              visualInspectionLimitations.push(
                `Page ${pageNumber} analysis render exceeded live canvas surface budget (${renderError.message}); native text was preserved.`,
              );
              surfaceBudget.release(refCanvas);
              refCanvas = null;
            } else {
              // Preserve verified native text and record an explicit page-level visual limitation.
              const msg = renderError instanceof Error ? renderError.message : String(renderError);
              visualInspectionIncomplete = true;
              visualInspectionLimitations.push(
                `Page ${pageNumber} analysis render could not complete cleanly (${msg}); native text was preserved.`,
              );
              surfaceBudget.release(refCanvas);
              refCanvas = null;
            }
          }
        }

        // 4. Resolve image dimensions & compute small visual hashes while refCanvas is live.
        let oversizedDetectedInObjs = 0;
        const embeddedImages: EmbeddedImageCandidate[] = [];
        const coverage = unionArea(opInspection.imagePlacements.map((p) => p.bbox));
        const opaqueCovers: SourceNormalizedBoundingBox[] = [];
        const solidImages: SourceNormalizedBoundingBox[] = [];
        const clearImages = new Map<string, AlphaImage | undefined>();
        const textLight = new Map<NativePdfTextBlock, Float32Array>();
        let possiblyCovered = false;
        let hiddenText = false;
        for (const placement of opInspection.imagePlacements) {
          const { objectKey } = placement;
          let kind = placement.inlineKind;
          let pixelWidth = placement.inlineWidth;
          let pixelHeight = placement.inlineHeight;

          if (objectKey) {
            const obj = await loadImage(
              objectKey.startsWith("g_") ? page.commonObjs : page.objs,
              objectKey,
              input.signal,
            );
            if (obj) {
              kind = obj.kind;
              if (typeof obj.width === "number" && obj.width > 0) {
                pixelWidth = obj.width;
              }
              if (typeof obj.height === "number" && obj.height > 0) {
                pixelHeight = obj.height;
              }
              if (!clearImages.has(objectKey)) clearImages.set(objectKey, readClearImage(obj));
            }
          }

          if (
            pixelWidth !== undefined &&
            pixelHeight !== undefined &&
            BigInt(Math.ceil(pixelWidth)) * BigInt(Math.ceil(pixelHeight)) >
              BigInt(limits.maxImageOrRenderPixels)
          ) {
            oversizedDetectedInObjs += 1;
            continue;
          }

          const [ta, tb, tc, td] = placement.displayedTransform;
          const absA = Math.abs(ta);
          const absB = Math.abs(tb);
          const absC = Math.abs(tc);
          const absD = Math.abs(td);
          const isNormalAxisAligned =
            absA > 0.01 && absD > 0.01 && absB <= absA * 1e-3 && absC <= absD * 1e-3;
          const isQuarterTurnAxisAligned =
            absB > 0.01 && absC > 0.01 && absA <= absB * 1e-3 && absD <= absC * 1e-3;
          const isAxisAligned = isNormalAxisAligned || isQuarterTurnAxisAligned;

          const clear = objectKey ? clearImages.get(objectKey) : undefined;
          if (!clear || placement.paintIndex < opInspection.lastVisibleText)
            solidImages.push(placement.bbox);
          if (placement.paintIndex > opInspection.firstVisibleText) {
            const box = placement.bbox;
            for (const block of assembledText.blocks) {
              const { bounds } = block;
              if (bounds && !intersectBBox(bounds, box)) continue;
              possiblyCovered = true;
              if (hiddenText || !bounds || !clear || !isAxisAligned) {
                hiddenText = true;
                break;
              }
              const light =
                textLight.get(block) ??
                new Float32Array(TEXT_SAMPLE_COLUMNS * TEXT_SAMPLE_ROWS).fill(1);
              textLight.set(block, light);
              dimTextUnderImage(light, bounds, clear, placement.displayedTransform, dispW, dispH);
            }
            const opaque =
              kind === pdfjsLib.ImageKind.RGB_24BPP || kind === pdfjsLib.ImageKind.GRAYSCALE_1BPP;
            if (
              placement.paintIndex > opInspection.lastVisibleText &&
              placement.canCoverText &&
              opaque &&
              isAxisAligned
            )
              opaqueCovers.push(box);
          }
          if (placement.grouped) continue;

          let displayedDpiX: number | undefined;
          let displayedDpiY: number | undefined;
          if (pixelWidth !== undefined && pixelHeight !== undefined) {
            if (isNormalAxisAligned) {
              displayedDpiX = pixelWidth / (absA / 72);
              displayedDpiY = pixelHeight / (absD / 72);
            } else if (isQuarterTurnAxisAligned) {
              displayedDpiX = pixelHeight / (absC / 72);
              displayedDpiY = pixelWidth / (absB / 72);
            } else {
              const uSpanPt = Math.hypot(ta, tb);
              const vSpanPt = Math.hypot(tc, td);
              if (uSpanPt > 0.01 && vSpanPt > 0.01) {
                displayedDpiX = pixelWidth / (uSpanPt / 72);
                displayedDpiY = pixelHeight / (vSpanPt / 72);
              }
            }
          }
          const effectiveNativeDpi =
            displayedDpiX !== undefined && displayedDpiY !== undefined
              ? Number(Math.min(displayedDpiX, displayedDpiY).toFixed(1))
              : undefined;
          const lowResolutionWarning =
            effectiveNativeDpi !== undefined &&
            effectiveNativeDpi < Math.min(130, effectiveRenderDpi)
              ? `Native embedded raster resolution (~${effectiveNativeDpi} DPI, ${pixelWidth}x${pixelHeight} px) is below analysis render DPI (${effectiveRenderDpi}).`
              : undefined;

          const contentHash = refCanvas
            ? computeRegionVisualHash(refCanvas, placement.bbox, surfaceBudget)
            : undefined;

          embeddedImages.push({
            id: placement.id,
            bbox: placement.bbox,
            ...(pixelWidth !== undefined ? { pixelWidth } : {}),
            ...(pixelHeight !== undefined ? { pixelHeight } : {}),
            ...(displayedDpiX !== undefined ? { displayedDpiX } : {}),
            ...(displayedDpiY !== undefined ? { displayedDpiY } : {}),
            isAxisAligned,
            ...(effectiveNativeDpi !== undefined ? { effectiveNativeDpi } : {}),
            ...(lowResolutionWarning ? { lowResolutionWarning } : {}),
            ...(contentHash ? { contentHash } : {}),
            ...(placement.objectKey ? { objectKey: placement.objectKey } : {}),
            isFullPageCandidate: false,
            isDecorativeCandidate: false,
            notes: [],
          });
        }

        // Cluster page vectors while single-page refCanvas is still live so small/edge vector
        // candidates receive visual+structural content hashes before refCanvas is freed.
        const { vectorCandidates, tableCandidates } = clusterPageVectorPrimitives({
          pageNumber,
          primitives: opInspection.vectorPrimitives,
          textBlocks: assembledText.blocks,
          computeVisualHash: refCanvas
            ? (bbox) => computeRegionVisualHash(refCanvas!, bbox, surfaceBudget)
            : undefined,
        });

        const visible = opInspection.lastVisibleText >= 0;
        const scan =
          coverage >= LARGE_RASTER_SHARE - 1e-9 &&
          (!visible ||
            assembledText.blocks.every(({ bounds }) => {
              if (!bounds) return false;
              const covers = opaqueCovers
                .map((box) => intersectBBox(bounds, box))
                .filter((box) => box !== null);
              return unionArea(covers) >= bboxArea(bounds) - 1e-9;
            }));
        const inspected =
          visible &&
          !opInspection.invisibleText &&
          !visualInspectionIncomplete &&
          !oversizedDetectedInObjs;
        const digital = inspected && coverage < MIXED_RASTER_SHARE - 1e-9 && !possiblyCovered;
        hiddenText ||= [...textLight.values()].some(isMostlyHidden);
        // Print under a transparent ink layer. Any other large image could be a scan
        // that the text was read from.
        const annotated =
          inspected &&
          !currentPageOversizedImageWarnings &&
          unionArea(solidImages) < MIXED_RASTER_SHARE - 1e-9 &&
          !hiddenText;
        const textLayer = scan ? "scan" : digital ? "digital" : annotated ? "annotated" : "mixed";
        pageInputs.push({
          textLayer,
          invisibleText: opInspection.invisibleText,
          pageNumber,
          displayedWidthPt: dispW,
          displayedHeightPt: dispH,
          rotationDegrees: normalizePdfRotationDegrees(viewport1x.rotation),
          ...(scalePlan.ok ? { renderScale: scalePlan.scale } : {}),
          extractedNativeText: assembledText.fullText,
          nativeTextBlocks: assembledText.blocks,
          embeddedImages,
          vectorCandidates,
          tableCandidates,
          unsupportedVisualOperators: opInspection.unsupportedVisualOperators,
          oversizedImageRemovedCount: currentPageOversizedImageWarnings + oversizedDetectedInObjs,
          visualInspectionIncomplete,
          visualInspectionLimitations,
          hasVisibleInk,
          readingOrderUncertain: assembledText.readingOrderUncertain,
          ...(assembledText.readingOrderReason
            ? { readingOrderReason: assembledText.readingOrderReason }
            : {}),
          ...(renderClampedNote ? { renderClampedNote } : {}),
        });
      } finally {
        // 5. Release page canvas & any PDF.js scratch surfaces, then call page cleanup BEFORE next page.
        activeRenderTask = null;
        surfaceBudget.release(refCanvas);
        refCanvas = null;
        try {
          page.cleanup();
        } catch {
          // Ignore cleanup errors after cancellation/failure
        }
        surfaceBudget.releaseAll();
      }
    }

    throwIfAborted();

    // Document-level classification across lightweight metadata only (zero live canvases).
    const detections = detectDocumentVisualRegions(
      pageInputs,
      limits,
      input.visualRendering?.combineRegions,
    );
    const built = buildNativePdfSourceDocumentWithRenderPlan({
      fileName: input.fileName,
      pageInputs,
      detections,
      nativeOnly: !input.visualRendering,
    });

    let finalDocument = built.document;
    let visualRenderPlan: WorkerVisualRenderPlan | undefined;
    let visualManifest: WorkerVisualManifest | undefined;

    if (input.visualRendering !== undefined) {
      throwIfAborted();
      const backgrounds = new Set(
        detections.filter((page) => page.hasFullPageRaster).map((page) => page.pageNumber),
      );
      const priority = new Map(
        prioritizeVisuals(built.document, backgrounds).map((visual, i) => [visual.id, i]),
      );
      const plan: WorkerVisualRenderPlan = {
        jobId: input.visualRendering.jobId,
        pages: built.renderPages.map((page) => ({
          ...page,
          textLayer: pageInputs[page.pageNumber - 1]!.textLayer,
        })),
        targets: [...built.renderTargets].sort(
          (a, b) => priority.get(a.unresolvedVisualId)! - priority.get(b.unresolvedVisualId)!,
        ),
      };
      visualRenderPlan = plan;
      input.onRenderPlan?.(plan);

      const rendered = await renderPlannedPdfVisuals({
        pdfDoc,
        pages: built.renderPages,
        targets: plan.targets,
        stagingDir: input.visualRendering.stagingDir,
        jobId: input.visualRendering.jobId,
        limits,
        surfaceBudget,
        signal: input.signal,
        onStage: (stage, pageNumber) => input.onStage?.(stage, pageNumber),
        setActiveRenderTask: (task) => {
          activeRenderTask = task;
        },
      });
      throwIfAborted();
      finalDocument = appendUnresolvedVisualLimitations(built.document, rendered);
      visualManifest = rendered.manifest;
    }

    const surfaceSnapshot = surfaceBudget.snapshot();
    return {
      document: finalDocument,
      ...(visualRenderPlan !== undefined ? { visualRenderPlan } : {}),
      ...(visualManifest !== undefined ? { visualManifest } : {}),
      diagnostics: {
        physicalPageCount: numPages,
        peakLiveSurfacePixels: surfaceSnapshot.peakLivePixels,
        peakLiveSurfaces: surfaceSnapshot.peakLiveSurfaces,
        finalLiveSurfacePixels: surfaceSnapshot.livePixels,
        finalLiveSurfaces: surfaceSnapshot.liveSurfaces,
        pdfjsWarnings: collectedPdfJsWarnings,
      },
    };
  } catch (error) {
    throw classifyPdfJsError(error, Boolean(input.signal?.aborted));
  } finally {
    console.warn = originalConsoleWarn;
    if (input.signal) {
      input.signal.removeEventListener("abort", onAbort);
    }
    cancelActiveRenderTask();
    surfaceBudget.releaseAll();
    try {
      if (pdfDoc) {
        await pdfDoc.cleanup();
      }
      if (loadingTask) {
        await loadingTask.destroy();
      }
    } catch {
      // Ignore teardown errors on already-failed or destroyed loading tasks
    }
  }
}
