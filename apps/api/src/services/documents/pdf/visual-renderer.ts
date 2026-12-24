import { createHash, randomUUID } from "node:crypto";
import type { Canvas } from "@napi-rs/canvas";
import type { SourceNormalizedBoundingBox } from "@paperforge/shared";
import type * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { ServiceError } from "../../errors.js";
import { isBlankVisual } from "../visual-triage.js";
import type { NativePdfExtractionLimits } from "../limits.js";
import {
  computeBoundedRenderScale,
  SurfaceBudgetExceededError,
  type LiveSurfaceBudget,
} from "./canvas-budget.js";
import type {
  PlannedNativeFullPageRaster,
  WorkerPlannedPageGeometry,
  WorkerPlannedVisualRenderTarget,
  WorkerStagedVisualAssetEntry,
  WorkerVisualManifest,
} from "./types.js";
import { StagedVisualFileIdSchema, writeStagedPngExclusively } from "./visual-staging.js";

export type PlannedPdfVisualRenderTarget = WorkerPlannedVisualRenderTarget;

export interface PixelCropGeometry {
  readonly sx: number;
  readonly sy: number;
  readonly width: number;
  readonly height: number;
  readonly actualRenderedBounds: SourceNormalizedBoundingBox;
}

const PAGE_GEOMETRY_FLOAT_EPSILON = 1e-6;

export function normalizePdfRotationDegrees(rotation: number): 0 | 90 | 180 | 270 {
  const normalized = (((Math.round(rotation / 90) * 90) % 360) + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

export interface FullPageOutputDimensionPlan {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly mode: "bounded-page" | "native-scan-downscale" | "isotropic-downscale";
  readonly note?: string;
}

export function computeBoundedPageCanvasSize(
  displayedWidthPt: number,
  displayedHeightPt: number,
  scale: number,
): { readonly widthPx: number; readonly heightPx: number } {
  return {
    widthPx: Math.max(1, Math.ceil(displayedWidthPt * scale)),
    heightPx: Math.max(1, Math.ceil(displayedHeightPt * scale)),
  };
}

/**
 * Derives bounded no-upscale output dimensions for a full-page render using the authoritative
 * displayed PDF page viewport and one isotropic scale (handling /Rotate 0/90/180/270, /CropBox,
 * and mild or strong image/page aspect mismatches without introducing additional distortion).
 *
 * The native-size shortcut applies strictly when the single-isotropic-scale output agrees with
 * the native displayed raster pixel counts within ordinary integer-pixel rounding (`<= 0.5 px`).
 */
export function computeFullPageOutputDimensions(params: {
  readonly displayedWidthPt: number;
  readonly displayedHeightPt: number;
  readonly pageCanvasW: number;
  readonly pageCanvasH: number;
  readonly effectiveRenderDpi: number;
  readonly limits: NativePdfExtractionLimits;
  readonly nativeFullPageRaster?: PlannedNativeFullPageRaster;
}): FullPageOutputDimensionPlan {
  const {
    displayedWidthPt,
    displayedHeightPt,
    pageCanvasW,
    pageCanvasH,
    effectiveRenderDpi,
    limits,
    nativeFullPageRaster,
  } = params;

  const fitsLimitsAndDownscales = (w: number, h: number): boolean =>
    w >= 1 &&
    h >= 1 &&
    w <= pageCanvasW &&
    h <= pageCanvasH &&
    (w < pageCanvasW || h < pageCanvasH) &&
    w <= limits.maxSurfaceDimensionPx &&
    h <= limits.maxSurfaceDimensionPx &&
    BigInt(w) * BigInt(h) <= BigInt(limits.maxImageOrRenderPixels);

  if (
    nativeFullPageRaster !== undefined &&
    nativeFullPageRaster.isAxisAligned &&
    nativeFullPageRaster.displayedDpiX > 0 &&
    nativeFullPageRaster.displayedDpiY > 0
  ) {
    const dpiX = nativeFullPageRaster.displayedDpiX;
    const dpiY = nativeFullPageRaster.displayedDpiY;
    const minDpi = Math.min(dpiX, dpiY);
    const maxDpi = Math.max(dpiX, dpiY);

    if (maxDpi < effectiveRenderDpi) {
      // Derive output dimensions from ONE isotropic scale applied to the displayed PDF viewport.
      const exactIsoW = (displayedWidthPt * maxDpi) / 72;
      const exactIsoH = (displayedHeightPt * maxDpi) / 72;
      const isoW = Math.max(1, Math.round(exactIsoW));
      const isoH = Math.max(1, Math.round(exactIsoH));

      if (fitsLimitsAndDownscales(isoW, isoH)) {
        const exactNativeW = (displayedWidthPt * dpiX) / 72;
        const exactNativeH = (displayedHeightPt * dpiY) / 72;
        const nativeW = Math.max(1, Math.round(exactNativeW));
        const nativeH = Math.max(1, Math.round(exactNativeH));
        const matchesNativeWithinIntegerRounding =
          isoW === nativeW &&
          isoH === nativeH &&
          Math.abs(exactIsoW - exactNativeW) <= 0.5 &&
          Math.abs(exactIsoH - exactNativeH) <= 0.5;

        if (matchesNativeWithinIntegerRounding) {
          const reportedDpi = nativeFullPageRaster.effectiveNativeDpi ?? Number(minDpi.toFixed(1));
          return {
            widthPx: isoW,
            heightPx: isoH,
            mode: "native-scan-downscale",
            note: `Full-page scan retained at native displayed dimensions (${isoW}x${isoH} px, ~${reportedDpi} DPI); upscaling does not create additional original detail.`,
          };
        }

        return {
          widthPx: isoW,
          heightPx: isoH,
          mode: "isotropic-downscale",
          note: `Full-page visual rendered at bounded isotropic dimensions (${isoW}x${isoH} px, ~${Number(maxDpi.toFixed(1))} DPI) to preserve displayed page aspect ratio without unnecessary upscaling.`,
        };
      }
    }
  }

  return {
    widthPx: pageCanvasW,
    heightPx: pageCanvasH,
    mode: "bounded-page",
  };
}

function clampNormalized(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return Number(value.toFixed(6));
}

/**
 * Converts normalized displayed-page bounds into integer render pixels using outward rounding
 * (`floor`/`ceil`) and clamping to `[0, canvasW] x [0, canvasH]`, adapted from laboratory
 * `cropRegionPng()`. Returns the exact normalized bounds corresponding to the rendered crop pixels.
 */
export function computeOutwardPixelCropRect(
  canvasW: number,
  canvasH: number,
  bbox: SourceNormalizedBoundingBox,
): PixelCropGeometry {
  let sx = Math.max(0, Math.min(canvasW - 1, Math.floor(bbox.x0 * canvasW)));
  let sy = Math.max(0, Math.min(canvasH - 1, Math.floor(bbox.y0 * canvasH)));
  let ex = Math.max(sx + 1, Math.min(canvasW, Math.ceil(bbox.x1 * canvasW)));
  let ey = Math.max(sy + 1, Math.min(canvasH, Math.ceil(bbox.y1 * canvasH)));

  if (ex <= sx) {
    sx = Math.max(0, canvasW - 1);
    ex = canvasW;
  }
  if (ey <= sy) {
    sy = Math.max(0, canvasH - 1);
    ey = canvasH;
  }

  const width = ex - sx;
  const height = ey - sy;

  let x0 = clampNormalized(sx / canvasW);
  let y0 = clampNormalized(sy / canvasH);
  let x1 = clampNormalized(ex / canvasW);
  let y1 = clampNormalized(ey / canvasH);

  // Preserve strict normalized inequality (`0 <= x0 < x1 <= 1`, `0 <= y0 < y1 <= 1`) after rounding.
  if (!(x0 < x1)) {
    x0 = Math.max(0, sx / canvasW);
    x1 = Math.min(1, ex / canvasW);
  }
  if (!(y0 < y1)) {
    y0 = Math.max(0, sy / canvasH);
    y1 = Math.min(1, ey / canvasH);
  }

  return {
    sx,
    sy,
    width,
    height,
    actualRenderedBounds: { x0, y0, x1, y1 },
  };
}

function formatBoundsSummary(box: SourceNormalizedBoundingBox): string {
  return `[${box.x0.toFixed(3)}, ${box.y0.toFixed(3)}, ${box.x1.toFixed(3)}, ${box.y1.toFixed(3)}]`;
}

function boundsDifferMaterially(
  a: SourceNormalizedBoundingBox,
  b: SourceNormalizedBoundingBox,
): boolean {
  return (
    Math.abs(a.x0 - b.x0) > 0.002 ||
    Math.abs(a.y0 - b.y0) > 0.002 ||
    Math.abs(a.x1 - b.x1) > 0.002 ||
    Math.abs(a.y1 - b.y1) > 0.002
  );
}

function encodeVisual(canvas: Canvas): Buffer | undefined {
  return isBlankVisual(canvas) ? undefined : canvas.toBuffer("image/png");
}

function renderCroppedPng(
  pageCanvas: Canvas,
  crop: PixelCropGeometry,
  surfaceBudget: LiveSurfaceBudget,
): Buffer | undefined {
  const allocated = surfaceBudget.allocate(crop.width, crop.height);
  try {
    const ctx = allocated.context;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, crop.width, crop.height);
    ctx.drawImage(
      pageCanvas,
      crop.sx,
      crop.sy,
      crop.width,
      crop.height,
      0,
      0,
      crop.width,
      crop.height,
    );
    return encodeVisual(allocated.canvas);
  } finally {
    surfaceBudget.release(allocated.canvas);
  }
}

/**
 * Downscales a rendered full-page canvas to native embedded scan dimensions without exceeding
 * `LiveSurfaceBudget`, adapted from laboratory `resizeCanvasPng()`. Never upscales.
 */
function renderBoundedResizedFullPagePng(
  pageCanvas: Canvas,
  targetW: number,
  targetH: number,
  surfaceBudget: LiveSurfaceBudget,
): { readonly buffer: Buffer | undefined; readonly widthPx: number; readonly heightPx: number } {
  const tw = Math.max(1, Math.round(targetW));
  const th = Math.max(1, Math.round(targetH));
  if (tw >= pageCanvas.width && th >= pageCanvas.height) {
    return {
      buffer: encodeVisual(pageCanvas),
      widthPx: pageCanvas.width,
      heightPx: pageCanvas.height,
    };
  }
  const allocated = surfaceBudget.allocate(tw, th);
  try {
    const ctx = allocated.context;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, tw, th);
    ctx.drawImage(pageCanvas, 0, 0, pageCanvas.width, pageCanvas.height, 0, 0, tw, th);
    return {
      buffer: encodeVisual(allocated.canvas),
      widthPx: tw,
      heightPx: th,
    };
  } finally {
    surfaceBudget.release(allocated.canvas);
  }
}

export interface RenderPlannedPdfVisualsInput {
  readonly pdfDoc: pdfjsLib.PDFDocumentProxy;
  readonly pages?: readonly WorkerPlannedPageGeometry[];
  readonly targets: readonly PlannedPdfVisualRenderTarget[];
  readonly stagingDir: string;
  readonly jobId: string;
  readonly limits: NativePdfExtractionLimits;
  readonly surfaceBudget: LiveSurfaceBudget;
  readonly signal?: AbortSignal;
  readonly onStage?: (stage: "visual-render-started", pageNumber: number) => void;
  readonly setActiveRenderTask?: (task: pdfjsLib.RenderTask | null) => void;
}

export interface RenderPlannedPdfVisualsOutput {
  readonly manifest: WorkerVisualManifest;
  readonly skipped: ReadonlyMap<string, "blank" | "limit" | "render">;
  readonly limitationsByUnresolvedId: ReadonlyMap<string, readonly string[]>;
}

/**
 * Revisits only selected PDF pages in priority order using the same open
 * `PDFDocumentProxy`, rendering one PNG crop or full page at a time under `LiveSurfaceBudget`
 * and writing exclusively into the parent-owned job staging directory.
 */
export async function renderPlannedPdfVisuals(
  input: RenderPlannedPdfVisualsInput,
): Promise<RenderPlannedPdfVisualsOutput> {
  const { pdfDoc, targets, stagingDir, jobId, limits, surfaceBudget, signal } = input;

  const throwIfAborted = (): void => {
    if (signal?.aborted) {
      throw new ServiceError("CANCELLED", "Native PDF visual rendering was cancelled.");
    }
  };

  const skipped = new Map<string, "blank" | "limit" | "render">();
  const limitationsByUnresolvedId = new Map<string, string[]>();
  const addLimitation = (unresolvedVisualId: string, note: string): void => {
    const list = limitationsByUnresolvedId.get(unresolvedVisualId);
    if (list) {
      if (!list.includes(note)) {
        list.push(note);
      }
    } else {
      limitationsByUnresolvedId.set(unresolvedVisualId, [note]);
    }
  };

  if (targets.length === 0) {
    return {
      manifest: { jobId, assets: [] },
      limitationsByUnresolvedId,
      skipped,
    };
  }

  // Group deterministically by priority while preserving per-page order.
  const plannedPagesByNumber = new Map<number, WorkerPlannedPageGeometry>();
  for (const plannedPage of input.pages ?? []) {
    plannedPagesByNumber.set(plannedPage.pageNumber, plannedPage);
  }

  const pageNumbers: number[] = [];
  const targetsByPage = new Map<number, PlannedPdfVisualRenderTarget[]>();
  for (const target of targets) {
    const existing = targetsByPage.get(target.pageNumber);
    if (existing) {
      existing.push(target);
    } else {
      targetsByPage.set(target.pageNumber, [target]);
      pageNumbers.push(target.pageNumber);
    }
  }

  const stagedAssets: WorkerStagedVisualAssetEntry[] = [];
  let stagedCount = 0;
  let aggregateStagedBytes = 0;

  for (const pageNumber of pageNumbers) {
    throwIfAborted();
    const pageTargets = targetsByPage.get(pageNumber) ?? [];

    if (stagedCount >= limits.maxStagedVisualAssetsPerDocument) {
      for (const target of pageTargets) {
        skipped.set(target.unresolvedVisualId, "limit");
        addLimitation(
          target.unresolvedVisualId,
          `Visual asset was not rendered because the per-document staged visual limit (${limits.maxStagedVisualAssetsPerDocument} images) was reached.`,
        );
      }
      continue;
    }

    const page = await pdfDoc.getPage(pageNumber);
    let pageCanvas: Canvas | null = null;

    try {
      throwIfAborted();
      const viewport1x = page.getViewport({ scale: 1 });
      const rotationDegrees = normalizePdfRotationDegrees(viewport1x.rotation);
      const scalePlan = computeBoundedRenderScale(
        viewport1x.width,
        viewport1x.height,
        limits.analysisRenderDpi,
        limits.maxImageOrRenderPixels,
        limits.maxSurfaceDimensionPx,
      );

      const plannedPage = plannedPagesByNumber.get(pageNumber);
      if (plannedPage !== undefined) {
        const widthDiff = Math.abs(plannedPage.displayedWidthPt - viewport1x.width);
        const heightDiff = Math.abs(plannedPage.displayedHeightPt - viewport1x.height);
        if (
          widthDiff > PAGE_GEOMETRY_FLOAT_EPSILON * Math.max(1, viewport1x.width) ||
          heightDiff > PAGE_GEOMETRY_FLOAT_EPSILON * Math.max(1, viewport1x.height) ||
          plannedPage.rotationDegrees !== rotationDegrees
        ) {
          throw new ServiceError(
            "INVALID_OUTPUT",
            `Planned page geometry for page ${pageNumber} diverged from PDF.js displayed viewport.`,
          );
        }
        if (scalePlan.ok) {
          if (
            plannedPage.renderScale === undefined ||
            Math.abs(plannedPage.renderScale - scalePlan.scale) >
              PAGE_GEOMETRY_FLOAT_EPSILON * Math.max(1, scalePlan.scale)
          ) {
            throw new ServiceError(
              "INVALID_OUTPUT",
              `Planned renderScale for page ${pageNumber} diverged from bounded page render scale.`,
            );
          }
        } else if (plannedPage.renderScale !== undefined) {
          throw new ServiceError(
            "INVALID_OUTPUT",
            `Planned renderScale for page ${pageNumber} was declared for an unrenderable page.`,
          );
        }
      }

      if (!scalePlan.ok) {
        for (const target of pageTargets) {
          skipped.set(target.unresolvedVisualId, "limit");
          addLimitation(
            target.unresolvedVisualId,
            `Visual rendering skipped on page ${pageNumber}: ${scalePlan.reason}`,
          );
        }
        continue;
      }

      const renderViewport = page.getViewport({ scale: scalePlan.scale });
      const { widthPx: canvasW, heightPx: canvasH } = computeBoundedPageCanvasSize(
        viewport1x.width,
        viewport1x.height,
        scalePlan.scale,
      );

      try {
        const allocated = surfaceBudget.allocate(canvasW, canvasH);
        pageCanvas = allocated.canvas;
        const ctx = allocated.context;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvasW, canvasH);

        const renderTask = page.render({
          canvasContext: ctx as never,
          viewport: renderViewport,
          canvas: pageCanvas as never,
        });
        input.setActiveRenderTask?.(renderTask);
        input.onStage?.("visual-render-started", pageNumber);
        await renderTask.promise;
        input.setActiveRenderTask?.(null);
        throwIfAborted();
      } catch (renderErr) {
        input.setActiveRenderTask?.(null);
        if (signal?.aborted) {
          throw renderErr;
        }
        const detail =
          renderErr instanceof SurfaceBudgetExceededError
            ? `exceeded live canvas surface budget (${renderErr.message})`
            : renderErr instanceof Error
              ? renderErr.message
              : String(renderErr);
        for (const target of pageTargets) {
          skipped.set(target.unresolvedVisualId, "render");
          addLimitation(
            target.unresolvedVisualId,
            `Visual rendering on page ${pageNumber} did not complete cleanly (${detail}); visual retained unresolved without rendered image.`,
          );
        }
        continue;
      }

      for (const target of pageTargets) {
        throwIfAborted();

        if (stagedCount >= limits.maxStagedVisualAssetsPerDocument) {
          skipped.set(target.unresolvedVisualId, "limit");
          addLimitation(
            target.unresolvedVisualId,
            `Visual asset was not rendered because the per-document staged visual limit (${limits.maxStagedVisualAssetsPerDocument} images) was reached.`,
          );
          continue;
        }

        const targetNotes: string[] = [];
        if (scalePlan.clamped) {
          targetNotes.push(
            `Page ${pageNumber} visual render was clamped from ${limits.analysisRenderDpi} DPI to ${scalePlan.effectiveDpi} DPI to stay within pixel limits.`,
          );
        }

        let pngBuffer: Buffer | undefined;
        let widthPx: number;
        let heightPx: number;
        let renderedBounds: SourceNormalizedBoundingBox | undefined;

        try {
          if (target.granularity === "page") {
            const fullPagePlan = computeFullPageOutputDimensions({
              displayedWidthPt: viewport1x.width,
              displayedHeightPt: viewport1x.height,
              pageCanvasW: pageCanvas.width,
              pageCanvasH: pageCanvas.height,
              effectiveRenderDpi: scalePlan.effectiveDpi,
              limits,
              ...(target.nativeFullPageRaster !== undefined
                ? { nativeFullPageRaster: target.nativeFullPageRaster }
                : {}),
            });

            if (fullPagePlan.mode !== "bounded-page") {
              const resized = renderBoundedResizedFullPagePng(
                pageCanvas,
                fullPagePlan.widthPx,
                fullPagePlan.heightPx,
                surfaceBudget,
              );
              pngBuffer = resized.buffer;
              widthPx = resized.widthPx;
              heightPx = resized.heightPx;
            } else {
              pngBuffer = encodeVisual(pageCanvas);
              widthPx = pageCanvas.width;
              heightPx = pageCanvas.height;
            }
            if (fullPagePlan.note !== undefined) {
              targetNotes.push(fullPagePlan.note);
            }
          } else {
            const crop = computeOutwardPixelCropRect(
              pageCanvas.width,
              pageCanvas.height,
              target.intendedCropBounds,
            );
            pngBuffer = renderCroppedPng(pageCanvas, crop, surfaceBudget);
            widthPx = crop.width;
            heightPx = crop.height;
            renderedBounds = crop.actualRenderedBounds;

            if (boundsDifferMaterially(target.detectedBounds, crop.actualRenderedBounds)) {
              targetNotes.push(
                `Rendered crop extent ${formatBoundsSummary(crop.actualRenderedBounds)} expanded beyond original detected region ${formatBoundsSummary(target.detectedBounds)} to preserve context and outward pixel alignment.`,
              );
            }
          }
        } catch (encodeErr) {
          if (signal?.aborted) {
            throw encodeErr;
          }
          const detail = encodeErr instanceof Error ? encodeErr.message : String(encodeErr);
          skipped.set(target.unresolvedVisualId, "render");
          addLimitation(
            target.unresolvedVisualId,
            `Visual asset encoding failed on page ${pageNumber} (${detail}); visual retained unresolved without rendered image.`,
          );
          continue;
        }

        if (!pngBuffer) {
          skipped.set(target.unresolvedVisualId, "blank");
          continue;
        }
        const byteLength = pngBuffer.byteLength;
        if (byteLength > limits.maxVisualAssetBytes) {
          skipped.set(target.unresolvedVisualId, "limit");
          addLimitation(
            target.unresolvedVisualId,
            `Encoded PNG (${byteLength} bytes) exceeded the ${limits.maxVisualAssetBytes}-byte per-image staging limit; visual retained unresolved without rendered image.`,
          );
          continue;
        }

        if (aggregateStagedBytes + byteLength > limits.maxAggregateStagedVisualBytes) {
          skipped.set(target.unresolvedVisualId, "limit");
          addLimitation(
            target.unresolvedVisualId,
            `Staging encoded PNG (${byteLength} bytes) would exceed the ${limits.maxAggregateStagedVisualBytes}-byte aggregate document staging limit; visual retained unresolved without rendered image.`,
          );
          continue;
        }

        const stagedFileId = StagedVisualFileIdSchema.parse(randomUUID().toLowerCase());
        writeStagedPngExclusively(stagingDir, stagedFileId, pngBuffer);
        const sha256 = createHash("sha256").update(pngBuffer).digest("hex");

        stagedCount += 1;
        aggregateStagedBytes += byteLength;

        for (const note of targetNotes) {
          addLimitation(target.unresolvedVisualId, note);
        }

        stagedAssets.push({
          unresolvedVisualId: target.unresolvedVisualId,
          stagedFileId,
          pageNumber,
          kind: target.granularity === "page" ? "rendered-page" : "rendered-region",
          ...(renderedBounds ? { renderedBounds } : {}),
          mimeType: "image/png",
          widthPx,
          heightPx,
          byteLength,
          sha256,
          ...(targetNotes.length > 0 ? { limitations: targetNotes } : {}),
        });
      }
    } finally {
      input.setActiveRenderTask?.(null);
      surfaceBudget.release(pageCanvas);
      try {
        page.cleanup();
      } catch {
        // Ignore cleanup errors during cancellation/teardown
      }
      surfaceBudget.releaseAll();
    }
  }

  return {
    manifest: {
      jobId,
      assets: stagedAssets,
    },
    limitationsByUnresolvedId,
    skipped,
  };
}
