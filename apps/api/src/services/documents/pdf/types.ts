import {
  SourceNormalizedBoundingBoxSchema,
  type SourceNormalizedBoundingBox,
} from "@paperforge/shared";
import { z } from "zod";
import { NativePdfExtractionLimitsSchema } from "../limits.js";

export type Matrix6 = readonly [number, number, number, number, number, number];

export type MutableMatrix6 = [number, number, number, number, number, number];

export interface NativePdfTextBlock {
  readonly id: string;
  readonly text: string;
  /** Strictly valid displayed-page normalized bounds (`0 <= x0 < x1 <= 1`, `0 <= y0 < y1 <= 1`), or undefined when reliable geometry is unavailable. */
  readonly bounds?: SourceNormalizedBoundingBox;
  readonly hasCorruptedChars: boolean;
  readonly corruptedCharCount: number;
  readonly hasProvenanceLoss: boolean;
}

export interface EmbeddedImageCandidate {
  readonly id: string;
  readonly bbox: SourceNormalizedBoundingBox;
  readonly pixelWidth?: number;
  readonly pixelHeight?: number;
  readonly displayedDpiX?: number;
  readonly displayedDpiY?: number;
  readonly isAxisAligned?: boolean;
  readonly effectiveNativeDpi?: number;
  readonly lowResolutionWarning?: string;
  readonly contentHash?: string;
  readonly objectKey?: string;
  isFullPageCandidate: boolean;
  isDecorativeCandidate: boolean;
  notes: string[];
}

export interface RawVectorPrimitive {
  readonly bbox: SourceNormalizedBoundingBox;
  readonly hasStroke: boolean;
  readonly hasFill: boolean;
  readonly hasCurves: boolean;
  readonly isWhiteOrNearWhiteFillOnly: boolean;
  readonly segmentCount: number;
}

export interface VectorDrawingCandidate {
  readonly id: string;
  readonly bbox: SourceNormalizedBoundingBox;
  readonly primitiveCount: number;
  readonly hasStroke: boolean;
  readonly hasFill: boolean;
  readonly hasCurves: boolean;
  readonly isGridLike: boolean;
  readonly contentHash?: string;
  isDecorativeCandidate: boolean;
  notes: string[];
}

export interface TableCandidate {
  readonly id: string;
  readonly bbox: SourceNormalizedBoundingBox;
  readonly rowCount?: number;
  readonly colCount?: number;
  readonly confidenceNote?: string;
}

export interface UnsupportedVisualOperatorRecord {
  readonly opCode: number;
  readonly opName: string;
  readonly count: number;
}

export type VisualRegionKind =
  | "embedded-image"
  | "vector-graphic"
  | "table"
  | "mixed-visual"
  | "equation-candidate"
  | "decorative"
  | "uncertain"
  | "full-page";

export interface ProposedVisualRegion {
  readonly id: string;
  readonly kind: VisualRegionKind;
  readonly bbox: SourceNormalizedBoundingBox;
  readonly originalBbox?: SourceNormalizedBoundingBox;
  readonly expansionNotes?: readonly string[];
  readonly includedForVision: boolean;
  readonly isDecorative: boolean;
  readonly reasons: readonly string[];
  readonly sourceCandidateIds: readonly string[];
  readonly nearbyCaption?: string;
}

export type PageVisualRouting =
  | "native-only"
  | "native-plus-regions"
  | "native-plus-full-page"
  | "full-page-vision"
  | "blank-page";

export interface PageVisualInputs {
  readonly invisibleText?: boolean;
  readonly textLayer?: WorkerPlannedPageGeometry["textLayer"];
  readonly pageNumber: number;
  readonly displayedWidthPt?: number;
  readonly displayedHeightPt?: number;
  readonly rotationDegrees?: 0 | 90 | 180 | 270;
  readonly renderScale?: number;
  readonly extractedNativeText: string;
  readonly nativeTextBlocks: readonly NativePdfTextBlock[];
  readonly embeddedImages: readonly EmbeddedImageCandidate[];
  readonly vectorCandidates: readonly VectorDrawingCandidate[];
  readonly tableCandidates: readonly TableCandidate[];
  readonly unsupportedVisualOperators: readonly UnsupportedVisualOperatorRecord[];
  readonly oversizedImageRemovedCount: number;
  readonly visualInspectionIncomplete: boolean;
  readonly visualInspectionLimitations: readonly string[];
  readonly hasVisibleInk?: boolean;
  readonly readingOrderUncertain: boolean;
  readonly readingOrderReason?: string;
  readonly renderClampedNote?: string;
}

export interface PageVisualDetectionOutput {
  readonly pageNumber: number;
  readonly embeddedImageCandidates: readonly EmbeddedImageCandidate[];
  readonly vectorDrawingCandidates: readonly VectorDrawingCandidate[];
  readonly tableCandidates: readonly TableCandidate[];
  readonly proposedVisualRegions: readonly ProposedVisualRegion[];
  readonly hasFullPageRaster?: boolean;
  readonly pageRouting: PageVisualRouting;
  readonly routingReasons: readonly string[];
  readonly limitations: readonly string[];
  readonly escalationCause:
    | "none"
    | "processing-limit"
    | "unsupported-visual"
    | "unreadable-text"
    | "visual-processing-disabled";
}

export interface PdfExtractionDiagnostics {
  readonly physicalPageCount: number;
  readonly peakLiveSurfacePixels: number;
  readonly peakLiveSurfaces: number;
  readonly finalLiveSurfacePixels: number;
  readonly finalLiveSurfaces: number;
  readonly pdfjsWarnings: readonly string[];
}

// --- Supervisor <-> Worker IPC Protocol Schemas ---

export const WorkerVisualRenderingRequestSchema = z.strictObject({
  /** Parent-created, job-owned physical private staging directory. */
  stagingDir: z.string().min(1),
  combineRegions: z.boolean().optional(),
});

export type WorkerVisualRenderingRequest = z.infer<typeof WorkerVisualRenderingRequestSchema>;

export const PlannedNativeFullPageRasterSchema = z.strictObject({
  displayedDpiX: z.number().finite().positive(),
  displayedDpiY: z.number().finite().positive(),
  isAxisAligned: z.boolean(),
  effectiveNativeDpi: z.number().finite().positive().optional(),
});

export type PlannedNativeFullPageRaster = z.infer<typeof PlannedNativeFullPageRasterSchema>;

export const WorkerPlannedPageGeometrySchema = z.strictObject({
  textLayer: z.enum(["digital", "annotated", "scan", "mixed"]).optional(),
  pageNumber: z.number().int().positive(),
  displayedWidthPt: z.number().finite().positive(),
  displayedHeightPt: z.number().finite().positive(),
  rotationDegrees: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  renderScale: z.number().finite().positive().optional(),
});

export type WorkerPlannedPageGeometry = z.infer<typeof WorkerPlannedPageGeometrySchema>;

export const WorkerPlannedVisualRenderTargetSchema = z.discriminatedUnion("granularity", [
  z.strictObject({
    unresolvedVisualId: z.uuidv4(),
    pageNumber: z.number().int().positive(),
    granularity: z.literal("page"),
    nativeFullPageRaster: PlannedNativeFullPageRasterSchema.optional(),
  }),
  z.strictObject({
    unresolvedVisualId: z.uuidv4(),
    pageNumber: z.number().int().positive(),
    granularity: z.literal("region"),
    regionId: z.string().min(1).optional(),
    detectedBounds: SourceNormalizedBoundingBoxSchema,
    intendedCropBounds: SourceNormalizedBoundingBoxSchema,
  }),
]);

export type WorkerPlannedVisualRenderTarget = z.infer<typeof WorkerPlannedVisualRenderTargetSchema>;

export const WorkerVisualRenderPlanSchema = z.strictObject({
  jobId: z.string().min(1),
  pages: z.array(WorkerPlannedPageGeometrySchema),
  targets: z.array(WorkerPlannedVisualRenderTargetSchema),
});

export type WorkerVisualRenderPlan = z.infer<typeof WorkerVisualRenderPlanSchema>;

export const WorkerStagedVisualAssetEntrySchema = z.strictObject({
  unresolvedVisualId: z.uuidv4(),
  stagedFileId: z.string().min(1),
  pageNumber: z.number().int().positive(),
  kind: z.enum(["rendered-page", "rendered-region"]),
  renderedBounds: SourceNormalizedBoundingBoxSchema.optional(),
  mimeType: z.string().min(1),
  widthPx: z.number().int().positive(),
  heightPx: z.number().int().positive(),
  byteLength: z.number().int().positive(),
  sha256: z.string().min(1).optional(),
  limitations: z.array(z.string().min(1)).min(1).optional(),
});

export type WorkerStagedVisualAssetEntry = z.infer<typeof WorkerStagedVisualAssetEntrySchema>;

export const WorkerVisualManifestSchema = z.strictObject({
  jobId: z.string().min(1),
  assets: z.array(WorkerStagedVisualAssetEntrySchema),
});

export type WorkerVisualManifest = z.infer<typeof WorkerVisualManifestSchema>;

export const ParentToWorkerStartMessageSchema = z.strictObject({
  type: z.literal("start"),
  jobId: z.string().min(1),
  fileName: z.string().min(1),
  expectedByteLength: z.number().int().positive(),
  limits: NativePdfExtractionLimitsSchema,
  visualRendering: WorkerVisualRenderingRequestSchema.optional(),
});

export const ParentToWorkerCancelMessageSchema = z.strictObject({
  type: z.literal("cancel"),
  jobId: z.string().min(1),
  reason: z.string().min(1),
});

export const ParentToWatchdogTerminateMessageSchema = z.strictObject({
  type: z.literal("terminate"),
  jobId: z.string().min(1),
  reason: z.string().min(1),
  immediateHardKill: z.boolean(),
});

export const ParentToWorkerMessageSchema = z.discriminatedUnion("type", [
  ParentToWorkerStartMessageSchema,
  ParentToWorkerCancelMessageSchema,
]);

export type ParentToWorkerMessage = z.infer<typeof ParentToWorkerMessageSchema>;

export const ParentToWatchdogMessageSchema = z.discriminatedUnion("type", [
  ParentToWorkerStartMessageSchema,
  ParentToWorkerCancelMessageSchema,
  ParentToWatchdogTerminateMessageSchema,
]);

export type ParentToWatchdogMessage = z.infer<typeof ParentToWatchdogMessageSchema>;

export const WorkerReadyMessageSchema = z.strictObject({
  type: z.literal("ready"),
  jobId: z.string().min(1),
});

export const WorkerStageNameSchema = z.enum([
  "pdf-loaded",
  "canvas-render-started",
  "visual-render-started",
]);

export type WorkerStageName = z.infer<typeof WorkerStageNameSchema>;

export const WorkerStageMessageSchema = z.strictObject({
  type: z.literal("stage"),
  jobId: z.string().min(1),
  stage: WorkerStageNameSchema,
  pageNumber: z.number().int().positive().optional(),
});

export const WorkerRenderPlanMessageSchema = z.strictObject({
  type: z.literal("render-plan"),
  jobId: z.string().min(1),
  renderPlanJson: z.string().min(2),
});

export const WorkerResultMessageSchema = z.strictObject({
  type: z.literal("result"),
  jobId: z.string().min(1),
  payloadJson: z.string().min(2),
  visualManifestJson: z.string().min(2).optional(),
});

export const WorkerErrorCodeSchema = z.enum([
  "INVALID_INPUT",
  "UNSUPPORTED_FORMAT",
  "INVALID_OUTPUT",
  "PROVIDER_UNAVAILABLE",
  "CANCELLED",
  "INTERNAL_ERROR",
]);

export const WorkerErrorMessageSchema = z.strictObject({
  type: z.literal("error"),
  jobId: z.string().min(1),
  code: WorkerErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
});

export const WatchdogWorkerSpawnedMessageSchema = z.strictObject({
  type: z.literal("watchdog-worker-spawned"),
  jobId: z.string().min(1),
  workerPid: z.number().int().positive().optional(),
});

export const WatchdogWorkerExitedMessageSchema = z.strictObject({
  type: z.literal("watchdog-worker-exited"),
  jobId: z.string().min(1),
  workerPid: z.number().int().positive().optional(),
  exitCode: z.number().int().nullable(),
  exitSignal: z.string().min(1).nullable(),
  forcedKill: z.boolean(),
});

export const WatchdogSpawnErrorMessageSchema = z.strictObject({
  type: z.literal("watchdog-spawn-error"),
  jobId: z.string().min(1),
  message: z.string().min(1),
});

export const WorkerToParentMessageSchema = z.discriminatedUnion("type", [
  WorkerReadyMessageSchema,
  WorkerStageMessageSchema,
  WorkerRenderPlanMessageSchema,
  WorkerResultMessageSchema,
  WorkerErrorMessageSchema,
  WatchdogWorkerSpawnedMessageSchema,
  WatchdogWorkerExitedMessageSchema,
  WatchdogSpawnErrorMessageSchema,
]);

export type WorkerToParentMessage = z.infer<typeof WorkerToParentMessageSchema>;
