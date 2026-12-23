import { DEC002_NATIVE_PDF_LIMITS } from "../limits.js";
import { z } from "zod";

/**
 * Approved DEC-002 operational resource limits for native Office (DOCX / PPTX) extraction.
 *
 * The worker bounds retained archive bytes and extracted output. Transient decompression
 * buffers and XML DOMs also use memory. The supervisor's wall-clock deadline limits worker
 * execution time.
 */
export const DEC002_NATIVE_OFFICE_LIMITS = Object.freeze({
  /** Maximum uploaded Office binary input size (25 MiB). */
  maxInputFileBytes: 25 * 1024 * 1024,
  /** Maximum total ZIP archive entries (including directory markers). */
  maxZipEntries: 2_000,
  /** Maximum cumulative actual inflated bytes across the entire archive (100 MiB). */
  maxTotalDecompressedBytes: 100 * 1024 * 1024,
  /** Maximum actual inflated bytes for any single ZIP archive entry (25 MiB). */
  maxEntryDecompressedBytes: 25 * 1024 * 1024,
  /** Maximum actual inflated bytes for each XML part, including unused parts and .rels (15 MiB). */
  maxXmlBytes: 15 * 1024 * 1024,
  /** Maximum actual inflated bytes for classified embedded image entries (10 MiB). */
  maxImageBytes: 10 * 1024 * 1024,
  /** Maximum pixel area (width * height) for any inspected embedded raster image (16 MP). */
  maxImagePixels: 16_000_000,
  maxStagedVisualAssetsPerDocument: DEC002_NATIVE_PDF_LIMITS.maxStagedVisualAssetsPerDocument,
  /** Maximum presentation slides accepted for PPTX extraction (enforced in PF-04.5-C). */
  maxPptxSlides: 150,
  /** Maximum cumulative extracted characters across canonical and auxiliary content. */
  maxExtractedCharacters: 500_000,
  /** Maximum cumulative extracted blocks across canonical and auxiliary content. */
  maxExtractedBlocks: 10_000,
  /** Maximum overlapping active native extraction workers globally. */
  maxActiveNativeWorkers: 1,
  /** Hard wall-clock deadline enforced by the parent supervisor (60 seconds). */
  nativeExtractionDeadlineMs: 60_000,
  /** Grace window for cooperative worker cancellation before hard OS termination. */
  cooperativeShutdownGraceMs: 250,
  /** Maximum serialized UTF-8 byte length of a worker IPC result payload (16 MiB). */
  maxWorkerResultBytes: 16 * 1024 * 1024,
  /** Maximum diagnostic stderr/stdout bytes retained per worker invocation (16 KiB). */
  maxWorkerDiagnosticBytes: 16 * 1024,
} as const);

const PositiveIntSchema = z.number().int().positive();

export const NativeOfficeExtractionLimitsSchema = z
  .strictObject({
    maxInputFileBytes: PositiveIntSchema,
    maxZipEntries: PositiveIntSchema,
    maxTotalDecompressedBytes: PositiveIntSchema,
    maxEntryDecompressedBytes: PositiveIntSchema,
    maxXmlBytes: PositiveIntSchema,
    maxImageBytes: PositiveIntSchema,
    maxImagePixels: PositiveIntSchema,
    maxStagedVisualAssetsPerDocument: PositiveIntSchema,
    maxPptxSlides: PositiveIntSchema,
    maxExtractedCharacters: PositiveIntSchema,
    maxExtractedBlocks: PositiveIntSchema,
    maxActiveNativeWorkers: z.literal(1),
    nativeExtractionDeadlineMs: PositiveIntSchema,
    cooperativeShutdownGraceMs: z.number().int().nonnegative(),
    maxWorkerResultBytes: PositiveIntSchema,
    maxWorkerDiagnosticBytes: PositiveIntSchema,
  })
  .superRefine((limits, ctx) => {
    if (limits.maxTotalDecompressedBytes < limits.maxEntryDecompressedBytes) {
      ctx.addIssue({
        code: "custom",
        path: ["maxTotalDecompressedBytes"],
        message: "maxTotalDecompressedBytes must be >= maxEntryDecompressedBytes",
      });
    }
  });

export type NativeOfficeExtractionLimits = z.infer<typeof NativeOfficeExtractionLimitsSchema>;

export type NativeOfficeExtractionLimitOverrides = Partial<
  Omit<NativeOfficeExtractionLimits, "maxActiveNativeWorkers">
>;

export function resolveNativeOfficeLimits(
  overrides?: NativeOfficeExtractionLimitOverrides,
): NativeOfficeExtractionLimits {
  if (!overrides) {
    return { ...DEC002_NATIVE_OFFICE_LIMITS };
  }

  const merged: NativeOfficeExtractionLimits = {
    ...DEC002_NATIVE_OFFICE_LIMITS,
    ...overrides,
    maxActiveNativeWorkers: 1,
  };

  if (
    overrides.maxEntryDecompressedBytes !== undefined &&
    overrides.maxTotalDecompressedBytes === undefined &&
    merged.maxTotalDecompressedBytes < merged.maxEntryDecompressedBytes
  ) {
    merged.maxTotalDecompressedBytes = merged.maxEntryDecompressedBytes;
  }

  if (
    overrides.maxTotalDecompressedBytes !== undefined &&
    overrides.maxEntryDecompressedBytes === undefined &&
    merged.maxEntryDecompressedBytes > merged.maxTotalDecompressedBytes
  ) {
    merged.maxEntryDecompressedBytes = merged.maxTotalDecompressedBytes;
  }

  return NativeOfficeExtractionLimitsSchema.parse(merged);
}

/**
 * Checks for the ZIP local file header magic bytes (`PK\x03\x04`) at offset 0.
 */
export function hasZipLocalHeaderSignature(content: Uint8Array): boolean {
  return (
    content.byteLength >= 4 &&
    content[0] === 0x50 &&
    content[1] === 0x4b &&
    content[2] === 0x03 &&
    content[3] === 0x04
  );
}

/**
 * Checks for the OLE2 Compound File Binary magic header (`D0 CF 11 E0 A1 B1 1A E1`),
 * used by encrypted/password-protected OOXML files and legacy binary `.doc` / `.ppt` documents.
 */
export function hasOle2CompoundSignature(content: Uint8Array): boolean {
  return (
    content.byteLength >= 8 &&
    content[0] === 0xd0 &&
    content[1] === 0xcf &&
    content[2] === 0x11 &&
    content[3] === 0xe0 &&
    content[4] === 0xa1 &&
    content[5] === 0xb1 &&
    content[6] === 0x1a &&
    content[7] === 0xe1
  );
}

/**
 * Inspects an OLE2 container for standard OOXML Agile/Standard encryption stream markers
 * (`EncryptedPackage` / `EncryptionInfo`).
 */
export function isOle2EncryptedOoxmlPackage(content: Uint8Array): boolean {
  if (!hasOle2CompoundSignature(content)) {
    return false;
  }
  const probe = Buffer.from(
    content.buffer,
    content.byteOffset,
    Math.min(content.byteLength, 256 * 1024),
  );
  const latin1 = probe.toString("latin1");
  if (latin1.includes("EncryptedPackage") || latin1.includes("EncryptionInfo")) {
    return true;
  }
  const utf16 = probe.toString("utf16le");
  return utf16.includes("EncryptedPackage") || utf16.includes("EncryptionInfo");
}
