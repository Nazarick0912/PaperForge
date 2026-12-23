import { z } from "zod";

export const COMPATIBLE_VISUAL_TARGET_LIMIT = 64;

/**
 * Approved DEC-002 operational resource limits for native PDF extraction (PF-04.3-B1).
 *
 * Remaining parser-internal bounds that cannot be strictly guaranteed through the PDF.js API
 * alone (such as transient JS AST/stream object allocations during decompression or font
 * decoding inside PDF.js) are contained via isolated child-process execution and enforced
 * wall-clock termination (`nativeExtractionDeadlineMs`).
 */
export const DEC002_NATIVE_PDF_LIMITS = Object.freeze({
  /** Maximum PDF binary input size (25 MiB). */
  maxInputFileBytes: 25 * 1024 * 1024,
  /** Maximum physical PDF pages accepted for extraction. */
  maxPhysicalPages: 100,
  /** Maximum cumulative extracted text characters across the document. */
  maxExtractedCharacters: 500_000,
  /** Maximum cumulative extracted text blocks across the document. */
  maxExtractedBlocks: 10_000,
  /** Maximum pixel area (width * height) for any embedded image or single rendered surface. */
  maxImageOrRenderPixels: 16_000_000,
  /**
   * Shared aggregate live-surface pixel budget covering both application-created analysis
   * canvases and PDF.js internal scratch canvases simultaneously alive (32 MP ~= 128 MiB RGBA).
   */
  maxAggregateLiveSurfacePixels: 32_000_000,
  /** Maximum simultaneous live canvas surfaces allocated at any point during extraction. */
  maxLiveSurfaces: 16,
  /** Maximum single dimension (width or height) in pixels for safe Skia surface allocation. */
  maxSurfaceDimensionPx: 16_384,
  /** Maximum overlapping active native extraction workers. */
  maxActiveNativeWorkers: 1,
  /** Hard wall-clock deadline enforced by the parent supervisor (60 seconds). */
  nativeExtractionDeadlineMs: 60_000,
  /** Grace window for cooperative worker cancellation before hard OS termination. */
  cooperativeShutdownGraceMs: 250,
  /** Target DPI for single-page analysis rendering (clamped to maxImageOrRenderPixels). */
  analysisRenderDpi: 150,
  /** Bounded embedded image candidate tracking per page. */
  maxEmbeddedImagesPerPage: 256,
  /** Bounded vector primitive tracking per page to prevent quadratic clustering blowup. */
  maxVectorPrimitivesPerPage: 2_000,
  /** Bounded proposed visual regions emitted per page. */
  maxProposedVisualRegionsPerPage: 64,
  /** Maximum serialized UTF-8 byte length of a worker IPC result payload (16 MiB). */
  maxWorkerResultBytes: 16 * 1024 * 1024,
  /** Maximum diagnostic stderr/stdout bytes retained per worker invocation (16 KiB). */
  maxWorkerDiagnosticBytes: 16 * 1024,
  /** Maximum encoded PNG byte length for any individual rendered visual asset (10 MiB). */
  maxVisualAssetBytes: 10 * 1024 * 1024,
  /** Maximum number of staged visual asset images produced for a single document (20). */
  maxStagedVisualAssetsPerDocument: 20,
  /** Maximum cumulative staged visual asset bytes for a single document (64 MiB). */
  maxAggregateStagedVisualBytes: 64 * 1024 * 1024,
} as const);

const PositiveIntSchema = z.number().int().positive();

export const NativePdfExtractionLimitsSchema = z
  .strictObject({
    maxInputFileBytes: PositiveIntSchema,
    maxPhysicalPages: PositiveIntSchema,
    maxExtractedCharacters: PositiveIntSchema,
    maxExtractedBlocks: PositiveIntSchema,
    maxImageOrRenderPixels: PositiveIntSchema,
    maxAggregateLiveSurfacePixels: PositiveIntSchema,
    maxLiveSurfaces: PositiveIntSchema,
    maxSurfaceDimensionPx: PositiveIntSchema,
    maxActiveNativeWorkers: z.literal(1),
    nativeExtractionDeadlineMs: PositiveIntSchema,
    cooperativeShutdownGraceMs: z.number().int().nonnegative(),
    analysisRenderDpi: PositiveIntSchema,
    maxEmbeddedImagesPerPage: PositiveIntSchema,
    maxVectorPrimitivesPerPage: PositiveIntSchema,
    maxProposedVisualRegionsPerPage: PositiveIntSchema,
    maxWorkerResultBytes: PositiveIntSchema,
    maxWorkerDiagnosticBytes: PositiveIntSchema,
    maxVisualAssetBytes: PositiveIntSchema,
    maxStagedVisualAssetsPerDocument: PositiveIntSchema,
    maxAggregateStagedVisualBytes: PositiveIntSchema,
  })
  .superRefine((limits, ctx) => {
    if (limits.maxAggregateLiveSurfacePixels < limits.maxImageOrRenderPixels) {
      ctx.addIssue({
        code: "custom",
        path: ["maxAggregateLiveSurfacePixels"],
        message: "maxAggregateLiveSurfacePixels must be >= maxImageOrRenderPixels",
      });
    }
  });

export type NativePdfExtractionLimits = z.infer<typeof NativePdfExtractionLimitsSchema>;

export type NativePdfExtractionLimitOverrides = Partial<
  Omit<NativePdfExtractionLimits, "maxActiveNativeWorkers">
>;

export function resolveNativePdfLimits(
  overrides?: NativePdfExtractionLimitOverrides,
): NativePdfExtractionLimits {
  if (!overrides) {
    return { ...DEC002_NATIVE_PDF_LIMITS };
  }

  const merged: NativePdfExtractionLimits = {
    ...DEC002_NATIVE_PDF_LIMITS,
    ...overrides,
    maxActiveNativeWorkers: 1,
  };

  // Automatically keep aggregate budget >= single surface budget when a test lowers only one side
  if (
    overrides.maxImageOrRenderPixels !== undefined &&
    overrides.maxAggregateLiveSurfacePixels === undefined &&
    merged.maxAggregateLiveSurfacePixels < merged.maxImageOrRenderPixels
  ) {
    merged.maxAggregateLiveSurfacePixels = merged.maxImageOrRenderPixels;
  }

  return NativePdfExtractionLimitsSchema.parse(merged);
}

/**
 * Validates that raw bytes carry a PDF file header signature (`%PDF-`) within the leading
 * 1024 bytes (per PDF 1.7 §7.5.2 implementation notes). Rejects empty files and other formats
 * (ZIP/OOXML, OLE2, PNG/JPEG, plain text) before invoking PDF.js or spawning a worker.
 */
export function hasPdfFileSignature(content: Uint8Array): boolean {
  if (content.byteLength < 5) {
    return false;
  }
  const inspectLength = Math.min(content.byteLength, 1024);
  for (let i = 0; i <= inspectLength - 5; i += 1) {
    if (
      content[i] === 0x25 && // %
      content[i + 1] === 0x50 && // P
      content[i + 2] === 0x44 && // D
      content[i + 3] === 0x46 && // F
      content[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}
