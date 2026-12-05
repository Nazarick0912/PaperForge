import { createCanvas, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";

export class SurfaceBudgetExceededError extends Error {
  readonly requestedWidth: number;
  readonly requestedHeight: number;
  readonly requestedPixels: number;

  constructor(
    message: string,
    details: { requestedWidth: number; requestedHeight: number; requestedPixels: number },
  ) {
    super(message);
    this.name = "SurfaceBudgetExceededError";
    this.requestedWidth = details.requestedWidth;
    this.requestedHeight = details.requestedHeight;
    this.requestedPixels = details.requestedPixels;
  }
}

export interface LiveSurfaceBudgetConfig {
  readonly maxSingleSurfacePixels: number;
  readonly maxAggregateLiveSurfacePixels: number;
  readonly maxLiveSurfaces: number;
  readonly maxSurfaceDimensionPx: number;
}

export interface LiveSurfaceSnapshot {
  readonly liveSurfaces: number;
  readonly livePixels: number;
  readonly peakLiveSurfaces: number;
  readonly peakLivePixels: number;
}

function toSafeRoundedDimension(raw: number, label: string): number {
  if (!Number.isFinite(raw) || raw <= 0) {
    throw new SurfaceBudgetExceededError(`Invalid canvas ${label}: ${String(raw)}`, {
      requestedWidth: 0,
      requestedHeight: 0,
      requestedPixels: 0,
    });
  }
  return Math.max(1, Math.ceil(raw));
}

/**
 * Shared live canvas surface budget covering both application-created analysis canvases
 * (page render canvas, 16x16 visual-hash thumbnail canvas) and PDF.js internal scratch
 * canvases created via a custom `CanvasFactory`.
 *
 * Checks actual rounded integer dimensions BEFORE allocation so oversized requests fail
 * prior to allocating Skia backing buffers.
 */
export class LiveSurfaceBudget {
  private readonly config: LiveSurfaceBudgetConfig;
  private readonly trackedPixels = new Map<Canvas, number>();
  private livePixels = 0;
  private peakLivePixels = 0;
  private peakLiveSurfaces = 0;

  constructor(config: LiveSurfaceBudgetConfig) {
    this.config = config;
  }

  private validateAndMeasure(
    rawWidth: number,
    rawHeight: number,
    existingPixels: number,
    isNewSurface: boolean,
  ): { width: number; height: number; pixels: number } {
    const width = toSafeRoundedDimension(rawWidth, "width");
    const height = toSafeRoundedDimension(rawHeight, "height");

    if (width > this.config.maxSurfaceDimensionPx || height > this.config.maxSurfaceDimensionPx) {
      throw new SurfaceBudgetExceededError(
        `Canvas dimension ${width}x${height} exceeds maximum surface dimension ${this.config.maxSurfaceDimensionPx}px`,
        {
          requestedWidth: width,
          requestedHeight: height,
          requestedPixels: Number(BigInt(width) * BigInt(height)),
        },
      );
    }

    const pixelsBig = BigInt(width) * BigInt(height);
    if (pixelsBig > BigInt(this.config.maxSingleSurfacePixels)) {
      throw new SurfaceBudgetExceededError(
        `Canvas surface ${width}x${height} (${pixelsBig.toString()} px) exceeds per-surface pixel limit (${this.config.maxSingleSurfacePixels} px)`,
        {
          requestedWidth: width,
          requestedHeight: height,
          requestedPixels: Number(pixelsBig),
        },
      );
    }

    const pixels = Number(pixelsBig);
    const nextSurfaces = this.trackedPixels.size + (isNewSurface ? 1 : 0);
    if (nextSurfaces > this.config.maxLiveSurfaces) {
      throw new SurfaceBudgetExceededError(
        `Live canvas surface count (${nextSurfaces}) exceeds limit (${this.config.maxLiveSurfaces})`,
        {
          requestedWidth: width,
          requestedHeight: height,
          requestedPixels: pixels,
        },
      );
    }

    const nextLivePixels = this.livePixels - existingPixels + pixels;
    if (nextLivePixels > this.config.maxAggregateLiveSurfacePixels) {
      throw new SurfaceBudgetExceededError(
        `Aggregate live canvas pixels (${nextLivePixels} px) exceeds budget (${this.config.maxAggregateLiveSurfacePixels} px)`,
        {
          requestedWidth: width,
          requestedHeight: height,
          requestedPixels: pixels,
        },
      );
    }

    return { width, height, pixels };
  }

  allocate(rawWidth: number, rawHeight: number): { canvas: Canvas; context: SKRSContext2D } {
    const { width, height, pixels } = this.validateAndMeasure(rawWidth, rawHeight, 0, true);
    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");

    // Re-measure actual allocated integer dimensions in case backend differs.
    const actualPixels = Math.max(pixels, canvas.width * canvas.height);
    this.trackedPixels.set(canvas, actualPixels);
    this.livePixels += actualPixels;
    if (this.livePixels > this.peakLivePixels) {
      this.peakLivePixels = this.livePixels;
    }
    if (this.trackedPixels.size > this.peakLiveSurfaces) {
      this.peakLiveSurfaces = this.trackedPixels.size;
    }

    return { canvas, context };
  }

  private readActualSurfaceDimensions(canvas: Canvas): {
    readonly width: number;
    readonly height: number;
    readonly pixels: number;
  } {
    const width = Math.max(0, Math.trunc(canvas.width));
    const height = Math.max(0, Math.trunc(canvas.height));
    return {
      width,
      height,
      pixels: Number(BigInt(width) * BigInt(height)),
    };
  }

  private recordTrackedPixels(canvas: Canvas, otherLivePixels: number, actualPixels: number): void {
    this.trackedPixels.set(canvas, actualPixels);
    this.livePixels = otherLivePixels + actualPixels;
    if (this.livePixels > this.peakLivePixels) {
      this.peakLivePixels = this.livePixels;
    }
    if (this.trackedPixels.size > this.peakLiveSurfaces) {
      this.peakLiveSurfaces = this.trackedPixels.size;
    }
  }

  resize(canvas: Canvas, rawWidth: number, rawHeight: number): void {
    const wasTracked = this.trackedPixels.has(canvas);
    const priorTracked = this.trackedPixels.get(canvas) ?? 0;
    const otherLivePixels = Math.max(0, this.livePixels - priorTracked);

    const current = this.readActualSurfaceDimensions(canvas);
    if (wasTracked && current.pixels !== priorTracked) {
      this.trackedPixels.set(canvas, current.pixels);
      this.livePixels = otherLivePixels + current.pixels;
    }

    // Validate target dimensions and both per-surface and aggregate budgets BEFORE any native setter.
    const baselineExistingPixels = wasTracked ? current.pixels : 0;
    const { width, height, pixels } = this.validateAndMeasure(
      rawWidth,
      rawHeight,
      baselineExistingPixels,
      !wasTracked,
    );

    try {
      // If an untracked external canvas starts larger than the per-surface/aggregate budget,
      // collapse width to 0 first so no non-zero intermediate surface can exceed budget.
      if (
        !wasTracked &&
        (BigInt(current.width) * BigInt(current.height) >
          BigInt(this.config.maxSingleSurfacePixels) ||
          otherLivePixels + current.pixels > this.config.maxAggregateLiveSurfacePixels)
      ) {
        canvas.width = 0;
        this.recordTrackedPixels(
          canvas,
          otherLivePixels,
          this.readActualSurfaceDimensions(canvas).pixels,
        );
      }

      const curBeforeStep = this.readActualSurfaceDimensions(canvas);

      // OBS-P043-003: Always shrink a decreasing dimension BEFORE growing an increasing dimension
      // so every intermediate native Skia surface stays strictly within per-surface and aggregate budgets.
      if (width < curBeforeStep.width && height > curBeforeStep.height) {
        canvas.width = width;
        this.recordTrackedPixels(
          canvas,
          otherLivePixels,
          this.readActualSurfaceDimensions(canvas).pixels,
        );
        canvas.height = height;
        this.recordTrackedPixels(
          canvas,
          otherLivePixels,
          Math.max(pixels, this.readActualSurfaceDimensions(canvas).pixels),
        );
      } else if (height < curBeforeStep.height && width > curBeforeStep.width) {
        canvas.height = height;
        this.recordTrackedPixels(
          canvas,
          otherLivePixels,
          this.readActualSurfaceDimensions(canvas).pixels,
        );
        canvas.width = width;
        this.recordTrackedPixels(
          canvas,
          otherLivePixels,
          Math.max(pixels, this.readActualSurfaceDimensions(canvas).pixels),
        );
      } else {
        if (curBeforeStep.width !== width) {
          canvas.width = width;
          this.recordTrackedPixels(
            canvas,
            otherLivePixels,
            this.readActualSurfaceDimensions(canvas).pixels,
          );
        }
        if (this.readActualSurfaceDimensions(canvas).height !== height) {
          canvas.height = height;
        }
        this.recordTrackedPixels(
          canvas,
          otherLivePixels,
          Math.max(pixels, this.readActualSurfaceDimensions(canvas).pixels),
        );
      }
    } catch (resizeError) {
      // Safely release intermediate backing buffer on partial resize failure and keep tracked
      // accounting strictly synchronized with any surviving native dimensions.
      try {
        canvas.width = 0;
      } catch {
        // Ignore cleanup setter failure
      }
      try {
        canvas.height = 0;
      } catch {
        // Ignore cleanup setter failure
      }

      let survivingPixels: number;
      try {
        survivingPixels = this.readActualSurfaceDimensions(canvas).pixels;
      } catch {
        survivingPixels = 0;
      }

      if (survivingPixels > 0) {
        this.trackedPixels.set(canvas, survivingPixels);
        this.livePixels = otherLivePixels + survivingPixels;
      } else {
        this.trackedPixels.delete(canvas);
        this.livePixels = otherLivePixels;
      }

      throw resizeError;
    }
  }

  release(canvas: Canvas | null | undefined): void {
    if (!canvas) {
      return;
    }
    const tracked = this.trackedPixels.get(canvas);
    if (tracked !== undefined) {
      this.trackedPixels.delete(canvas);
      this.livePixels = Math.max(0, this.livePixels - tracked);
    }
    try {
      canvas.width = 0;
      canvas.height = 0;
    } catch {
      // Ignore already-disposed surface errors during cleanup
    }
  }

  releaseAll(): void {
    const allCanvases = [...this.trackedPixels.keys()];
    for (const canvas of allCanvases) {
      this.release(canvas);
    }
    this.trackedPixels.clear();
    this.livePixels = 0;
  }

  snapshot(): LiveSurfaceSnapshot {
    return {
      liveSurfaces: this.trackedPixels.size,
      livePixels: this.livePixels,
      peakLiveSurfaces: this.peakLiveSurfaces,
      peakLivePixels: this.peakLivePixels,
    };
  }
}

export interface PdfJsCanvasAndContext {
  canvas: Canvas | null;
  context: SKRSContext2D | null;
}

/**
 * Returns a PDF.js-compatible `CanvasFactory` class bound to the shared `LiveSurfaceBudget`.
 * PDF.js instantiates `new CanvasFactory({ ownerDocument, enableHWA })` inside `getDocument`.
 */
export function createBudgetedPdfJsCanvasFactory(budget: LiveSurfaceBudget) {
  return class BudgetedNodeCanvasFactory {
    create(width: number, height: number): PdfJsCanvasAndContext {
      const { canvas, context } = budget.allocate(width, height);
      return { canvas, context };
    }

    reset(canvasAndContext: PdfJsCanvasAndContext, width: number, height: number): void {
      if (!canvasAndContext.canvas) {
        throw new Error("Canvas is not specified");
      }
      budget.resize(canvasAndContext.canvas, width, height);
    }

    destroy(canvasAndContext: PdfJsCanvasAndContext): void {
      if (!canvasAndContext.canvas) {
        return;
      }
      budget.release(canvasAndContext.canvas);
      canvasAndContext.canvas = null;
      canvasAndContext.context = null;
    }

    getNoAlphaContext(canvas: Canvas): SKRSContext2D {
      return canvas.getContext("2d", { alpha: false } as never);
    }
  };
}

/**
 * Computes a safe analysis render scale strictly enforcing that the rounded integer canvas
 * dimensions (`ceil(vp.width) * ceil(vp.height)`) never exceed `maxPixels` or `maxDimensionPx`.
 */
export function computeBoundedRenderScale(
  displayedWidthPt: number,
  displayedHeightPt: number,
  requestedDpi: number,
  maxPixels: number,
  maxDimensionPx: number,
):
  | {
      readonly ok: true;
      readonly scale: number;
      readonly effectiveDpi: number;
      readonly clamped: boolean;
    }
  | { readonly ok: false; readonly reason: string } {
  if (
    !Number.isFinite(displayedWidthPt) ||
    !Number.isFinite(displayedHeightPt) ||
    displayedWidthPt <= 0 ||
    displayedHeightPt <= 0
  ) {
    return { ok: false, reason: "Page viewport has non-positive or non-finite dimensions." };
  }

  const requestedScale = requestedDpi / 72;
  let scale = requestedScale;
  let clamped = false;

  const maxScaleByWidth = maxDimensionPx / displayedWidthPt;
  const maxScaleByHeight = maxDimensionPx / displayedHeightPt;
  const maxScaleByDim = Math.min(maxScaleByWidth, maxScaleByHeight);
  if (scale > maxScaleByDim) {
    scale = maxScaleByDim;
    clamped = true;
  }

  const estW = Math.max(1, Math.ceil(displayedWidthPt * scale));
  const estH = Math.max(1, Math.ceil(displayedHeightPt * scale));
  if (BigInt(estW) * BigInt(estH) > BigInt(maxPixels)) {
    const areaFactor = Math.sqrt(maxPixels / (displayedWidthPt * displayedHeightPt));
    scale = Math.min(scale, areaFactor);
    clamped = true;
  }

  // Tightly refine downward if ceiling rounding pushes w * h over maxPixels.
  for (let guard = 0; guard < 16; guard += 1) {
    const w = Math.max(1, Math.ceil(displayedWidthPt * scale));
    const h = Math.max(1, Math.ceil(displayedHeightPt * scale));
    if (w <= maxDimensionPx && h <= maxDimensionPx && BigInt(w) * BigInt(h) <= BigInt(maxPixels)) {
      const effectiveDpi = Math.max(1, Math.round(scale * 72));
      return { ok: true, scale, effectiveDpi, clamped };
    }
    scale *= 0.95;
    clamped = true;
    if (scale <= 1e-6) {
      break;
    }
  }

  return {
    ok: false,
    reason: `Unable to fit page (${displayedWidthPt.toFixed(1)}x${displayedHeightPt.toFixed(1)} pt) within pixel budget (${maxPixels} px, max dim ${maxDimensionPx} px).`,
  };
}
