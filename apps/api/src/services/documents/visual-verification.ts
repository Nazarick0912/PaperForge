import { createHash } from "node:crypto";
import type { SourceVisualAsset } from "@paperforge/shared";
import { readJpegDimensions } from "./jpeg-validation.js";
import { DEC002_NATIVE_PDF_LIMITS } from "./limits.js";
import { validateBoundedPngBytes } from "./pdf/png-validation.js";

export function verifyVisualAssetBytesAgainstDescriptor(
  bytes: Uint8Array,
  descriptor: SourceVisualAsset,
): void {
  if (bytes.byteLength !== descriptor.byteLength) {
    throw new Error("Retained visual asset byte length does not match descriptor.");
  }

  const expectedSha256 = descriptor.sha256.toLowerCase();

  if (descriptor.mimeType === "image/png") {
    const png = validateBoundedPngBytes(bytes, {
      maxByteLength: DEC002_NATIVE_PDF_LIMITS.maxVisualAssetBytes,
      maxPixels: DEC002_NATIVE_PDF_LIMITS.maxImageOrRenderPixels,
      maxDimensionPx: DEC002_NATIVE_PDF_LIMITS.maxSurfaceDimensionPx,
    });
    if (!png.ok) {
      throw new Error(`Retained visual asset failed PNG verification: ${png.reason}`);
    }
    if (png.sha256 !== expectedSha256) {
      throw new Error("Retained visual asset SHA-256 digest does not match descriptor.");
    }
    if (descriptor.widthPx !== undefined && png.widthPx !== descriptor.widthPx) {
      throw new Error(
        `Retained visual asset PNG width (${png.widthPx}) does not match descriptor (${descriptor.widthPx}).`,
      );
    }
    if (descriptor.heightPx !== undefined && png.heightPx !== descriptor.heightPx) {
      throw new Error(
        `Retained visual asset PNG height (${png.heightPx}) does not match descriptor (${descriptor.heightPx}).`,
      );
    }
    return;
  }

  if (descriptor.mimeType === "image/jpeg") {
    const dimensions = readJpegDimensions(bytes);
    if (
      bytes.byteLength > DEC002_NATIVE_PDF_LIMITS.maxVisualAssetBytes ||
      !dimensions ||
      dimensions.widthPx > DEC002_NATIVE_PDF_LIMITS.maxSurfaceDimensionPx ||
      dimensions.heightPx > DEC002_NATIVE_PDF_LIMITS.maxSurfaceDimensionPx ||
      dimensions.widthPx * dimensions.heightPx > DEC002_NATIVE_PDF_LIMITS.maxImageOrRenderPixels
    ) {
      throw new Error("Retained visual asset failed bounded JPEG verification.");
    }
    if (
      (descriptor.widthPx !== undefined && dimensions.widthPx !== descriptor.widthPx) ||
      (descriptor.heightPx !== undefined && dimensions.heightPx !== descriptor.heightPx)
    ) {
      throw new Error("Retained visual asset JPEG dimensions do not match descriptor.");
    }
  } else if (descriptor.mimeType === "image/webp") {
    if (
      bytes.byteLength < 12 ||
      bytes[0] !== 0x52 ||
      bytes[1] !== 0x49 ||
      bytes[2] !== 0x46 ||
      bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 ||
      bytes[9] !== 0x45 ||
      bytes[10] !== 0x42 ||
      bytes[11] !== 0x50
    ) {
      throw new Error("Retained visual asset bytes do not match declared MIME type image/webp.");
    }
  }

  if (
    descriptor.mimeType !== "image/jpeg" &&
    (descriptor.widthPx !== undefined || descriptor.heightPx !== undefined)
  ) {
    throw new Error(
      `Cannot verify declared image dimensions for unsupported MIME type "${descriptor.mimeType}".`,
    );
  }

  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  if (actualSha256 !== expectedSha256) {
    throw new Error("Retained visual asset SHA-256 digest does not match descriptor.");
  }
}
