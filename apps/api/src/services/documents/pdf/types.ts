import type { SourceNormalizedBoundingBox } from "@paperforge/shared";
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
  readonly pageNumber: number;
  readonly extractedNativeText: string;
  readonly nativeTextBlocks: readonly NativePdfTextBlock[];
  readonly embeddedImages: readonly EmbeddedImageCandidate[];
  readonly vectorCandidates: readonly VectorDrawingCandidate[];
  readonly tableCandidates: readonly TableCandidate[];
  readonly unsupportedVisualOperators: readonly UnsupportedVisualOperatorRecord[];
  readonly oversizedImageRemovedCount: number;
  readonly visualInspectionIncomplete: boolean;
  readonly visualInspectionLimitations: readonly string[];
  readonly nonWhitePixelFraction?: number;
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

export const ParentToWorkerStartMessageSchema = z.strictObject({
  type: z.literal("start"),
  jobId: z.string().min(1),
  fileName: z.string().min(1),
  expectedByteLength: z.number().int().positive(),
  limits: NativePdfExtractionLimitsSchema,
});

export const ParentToWorkerCancelMessageSchema = z.strictObject({
  type: z.literal("cancel"),
  jobId: z.string().min(1),
  reason: z.string().min(1),
});

export const ParentToWorkerMessageSchema = z.discriminatedUnion("type", [
  ParentToWorkerStartMessageSchema,
  ParentToWorkerCancelMessageSchema,
]);

export type ParentToWorkerMessage = z.infer<typeof ParentToWorkerMessageSchema>;

export const WorkerReadyMessageSchema = z.strictObject({
  type: z.literal("ready"),
  jobId: z.string().min(1),
});

export const WorkerResultMessageSchema = z.strictObject({
  type: z.literal("result"),
  jobId: z.string().min(1),
  payloadJson: z.string().min(2),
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

export const WorkerToParentMessageSchema = z.discriminatedUnion("type", [
  WorkerReadyMessageSchema,
  WorkerResultMessageSchema,
  WorkerErrorMessageSchema,
]);

export type WorkerToParentMessage = z.infer<typeof WorkerToParentMessageSchema>;
