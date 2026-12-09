import type { SourceDocument, SourceDocumentFormat } from "@paperforge/shared";
import type { ServiceCallOptions } from "../errors.js";

export interface DocumentExtractionInput {
  /** Untrusted original display filename (never a trusted filesystem path or storage key). */
  readonly fileName: string;
  /** Declared supported document format ("pdf" | "docx" | "pptx"). */
  readonly format: SourceDocumentFormat;
  /** Caller-owned binary document bytes (compatible with Node Buffer via Uint8Array). */
  readonly content: Uint8Array;
}

/**
 * Provider-independent document extraction boundary.
 *
 * Adapter obligations:
 * - Preserve caller-owned bytes (never mutate `input.content`).
 * - Mint fresh UUID v4 identities for the document snapshot, every canonical segment,
 *   and any optional `ingestion` visual assets, auxiliary records, and unresolved visuals.
 * - Validate produced snapshots against `SourceDocumentSchema`, including deterministic
 *   compatibility text projections for structured evidence.
 * - Preserve truthful native vs. AI extraction attribution and never emit mock-derived
 *   observations as canonical native or AI source evidence.
 * - Respect finalized `ExtractionStatus` semantics (`"ready" | "partial" | "unusable"`),
 *   returning domain outcomes normally and throwing `ServiceError` only for operational failures.
 * - Omit provenance rather than fabricating unverified page numbers, slide numbers,
 *   paragraph indices, or bounding boxes.
 *
 * Boundary note for PF-04.3 / PF-04.4:
 * This interface intentionally does not write physical visual asset files to storage.
 * Future hybrid ingestion orchestration will introduce a backend-private staging or
 * artifact-transfer boundary to persist visual asset bytes alongside validated snapshots.
 */
export interface DocumentExtractor {
  extract(input: DocumentExtractionInput, options?: ServiceCallOptions): Promise<SourceDocument>;
}

export {
  PdfExtractionServiceError,
  getPdfExtractionFailureReason,
  type PdfExtractionFailureReason,
  type PdfExtractionServiceErrorOptions,
} from "./errors.js";
export {
  DEC002_NATIVE_PDF_LIMITS,
  NativePdfExtractionLimitsSchema,
  hasPdfFileSignature,
  resolveNativePdfLimits,
  type NativePdfExtractionLimitOverrides,
  type NativePdfExtractionLimits,
} from "./limits.js";
export {
  SupervisedNativePdfExtractor,
  createNativePdfDocumentExtractor,
  resolveDefaultPdfWorkerCommand,
  resolveInnerPdfWorkerCommand,
  type ExtractPdfWithVisualAssetsOptions,
  type ExtractedPdfWithVisualAssets,
  type NativePdfExtractorOptions,
  type WorkerCommandSpec,
} from "./pdf/supervisor.js";
export type {
  RejectedStagedVisualAsset,
  RejectedStagedVisualAssetCode,
  ValidatedVisualAsset,
} from "./pdf/visual-validation.js";
export {
  ACCOUNTING_SUMMARY_DISCLAIMER,
  buildSafeSourceAccountingSummary,
  runHybridPdfIngestion,
  type HybridIngestionRuntimeOptions,
  type HybridIngestionStageUpdate,
  type RunHybridPdfIngestionParams,
  type RunHybridPdfIngestionResult,
  type SafeAccountingSummaryOptions,
} from "./hybrid-ingestion.js";
export {
  CompositeNativeDocumentExtractor,
  createCompositeNativeDocumentExtractor,
  type CompositeNativeExtractorOptions,
} from "./dispatcher.js";
export {
  DEC002_NATIVE_OFFICE_LIMITS,
  NativeOfficeExtractionLimitsSchema,
  hasOle2CompoundSignature,
  hasZipLocalHeaderSignature,
  isOle2EncryptedOoxmlPackage,
  resolveNativeOfficeLimits,
  type NativeOfficeExtractionLimitOverrides,
  type NativeOfficeExtractionLimits,
} from "./office/limits.js";
export {
  OoxmlSecurityError,
  buildPartRelsPath,
  discoverOoxmlMainDocument,
  getPackageEntry,
  inspectEmbeddedImageBytes,
  openBoundedOoxmlPackage,
  parseOoxmlRelationships,
  parseSafeXml,
  resolveOoxmlTargetPath,
  validateAndNormalizeZipEntryPath,
  type BoundedOoxmlPackage,
  type DiscoveredOoxmlMainDocument,
  type InspectedEmbeddedImage,
  type OoxmlRelationship,
  type OoxmlSecurityErrorCode,
} from "./office/ooxml-security.js";
export {
  mapOfficeTableToSourceTable,
  type MappedOfficeTableResult,
  type OfficeTableLossNote,
  type RawOfficeTable,
  type RawOfficeTableCell,
  type RawOfficeTableRow,
} from "./office/table-mapper.js";
export {
  extractNativeDocxDocument,
  type NativeDocxExtractInput,
  type NativeDocxExtractOptions,
} from "./office/docx-extractor.js";
export {
  extractNativePptxDocument,
  type NativePptxExtractInput,
  type NativePptxExtractOptions,
} from "./office/pptx-extractor.js";
export {
  SupervisedNativeOfficeExtractor,
  createNativeOfficeDocumentExtractor,
  resolveInnerOfficeWorkerCommand,
  type NativeOfficeExtractorOptions,
} from "./office/supervisor.js";
export * from "./vision/index.js";
