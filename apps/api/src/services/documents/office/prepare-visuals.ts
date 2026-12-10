import { createHash, randomUUID } from "node:crypto";
import { createCanvas, loadImage, type Image } from "@napi-rs/canvas";
import {
  SourceDocumentSchema,
  type SourceDocument,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { readJpegDimensions } from "../jpeg-validation.js";
import { DEC002_NATIVE_PDF_LIMITS as limits } from "../limits.js";
import { validateBoundedPngBytes } from "../pdf/png-validation.js";
import { StagedVisualFileIdSchema, writeStagedImageExclusively } from "../pdf/visual-staging.js";
import { OoxmlSecurityError } from "./ooxml-security.js";
import { hasCompleteOfficePngPixelData } from "./png-pixels.js";
import type { CollectOfficeImage, OfficeImage } from "./visual-staging.js";

const pngLimits = {
  maxByteLength: limits.maxVisualAssetBytes,
  maxPixels: limits.maxImageOrRenderPixels,
  maxDimensionPx: limits.maxSurfaceDimensionPx,
};

export function createOfficeVisualPreparation(stagingDir: string, signal: AbortSignal) {
  const candidates = new Map<string, OfficeImage>();
  let candidateBytes = 0;
  const collectImage: CollectOfficeImage = (visualId, image) => {
    if (
      candidates.size >= limits.maxStagedVisualAssetsPerDocument ||
      candidateBytes + image.bytes.byteLength > limits.maxAggregateStagedVisualBytes
    )
      return false;
    candidates.set(visualId, image);
    candidateBytes += image.bytes.byteLength;
    return true;
  };

  const prepare = async (document: SourceDocument): Promise<SourceDocument> => {
    const ingestion = document.ingestion;
    if (!ingestion) return document;
    const warnings = [...document.warnings];
    const visualAssets: SourceVisualAsset[] = [];
    const unresolvedVisuals: typeof ingestion.unresolvedVisuals = [];
    let stagedBytes = 0;
    const canStage = (bytes: Uint8Array): boolean =>
      visualAssets.length < limits.maxStagedVisualAssetsPerDocument &&
      bytes.byteLength <= limits.maxVisualAssetBytes &&
      stagedBytes + bytes.byteLength <= limits.maxAggregateStagedVisualBytes;

    const stage = (asset: SourceVisualAsset, bytes: Uint8Array): void => {
      writeStagedImageExclusively(
        stagingDir,
        StagedVisualFileIdSchema.parse(asset.id),
        bytes,
        asset.mimeType === "image/jpeg" ? "jpeg" : "png",
      );
      visualAssets.push(asset);
      stagedBytes += bytes.byteLength;
    };

    for (const visual of ingestion.unresolvedVisuals) {
      if (signal.aborted)
        throw new OoxmlSecurityError("CANCELLED", "Office image preparation was cancelled.");
      const image = candidates.get(visual.id);
      if (!image) {
        unresolvedVisuals.push(visual);
        continue;
      }
      const { bytes, mimeType } = image;
      const ids: string[] = [];
      let reasonCode = visual.reasonCode;
      let detail: string;
      const originalExplanation = visual.explanation;
      if (!canStage(bytes)) {
        detail = "Office visual staging reached its asset count or byte budget.";
        reasonCode = "PROCESSING_LIMIT_EXCEEDED";
      } else {
        const png =
          mimeType === "image/png" ? validateBoundedPngBytes(bytes, pngLimits) : undefined;
        const dimensions = png?.ok
          ? png
          : mimeType === "image/jpeg"
            ? readJpegDimensions(bytes)
            : undefined;
        let decoded: Image | undefined;
        if (
          dimensions &&
          dimensions.widthPx <= pngLimits.maxDimensionPx &&
          dimensions.heightPx <= pngLimits.maxDimensionPx &&
          dimensions.widthPx * dimensions.heightPx <= pngLimits.maxPixels &&
          (!png?.ok || (await hasCompleteOfficePngPixelData(bytes, png))) &&
          !signal.aborted
        ) {
          try {
            // Canvas loadImage waits for bitmap decoding. Pass only bounded binary input.
            const candidate = await loadImage(bytes);
            if (candidate.width === dimensions.widthPx && candidate.height === dimensions.heightPx)
              decoded = candidate;
          } catch {
            // An unverifiable original is left unresolved with no physical asset.
          }
        }
        if (signal.aborted)
          throw new OoxmlSecurityError("CANCELLED", "Office image preparation was cancelled.");
        if (!dimensions || !decoded) {
          detail = dimensions
            ? "The embedded image's pixels could not be decoded for Office visual preparation."
            : "The embedded image could not be verified for Office visual preparation.";
          reasonCode = "UNREADABLE_SOURCE";
        } else {
          const original: SourceVisualAsset = {
            id: randomUUID(),
            kind: "embedded-original",
            mimeType,
            sha256: png?.ok ? png.sha256 : createHash("sha256").update(bytes).digest("hex"),
            byteLength: bytes.byteLength,
            widthPx: dimensions.widthPx,
            heightPx: dimensions.heightPx,
            provenance: visual.provenance,
          };
          stage(original, bytes);
          ids.push(original.id);
          detail = "Verified original PNG is available for subsequent visual extraction.";
          if (mimeType === "image/jpeg") {
            let converted: Buffer | undefined;
            const hasRoomForDerived = visualAssets.length < limits.maxStagedVisualAssetsPerDocument;
            if (hasRoomForDerived) {
              try {
                const canvas = createCanvas(dimensions.widthPx, dimensions.heightPx);
                canvas.getContext("2d").drawImage(decoded, 0, 0);
                converted = canvas.encodeSync("png");
              } catch {
                // Keep the already verified and staged original when conversion fails.
              }
            }
            const checked = converted && validateBoundedPngBytes(converted, pngLimits);
            if (converted && checked && checked.ok && canStage(converted)) {
              const derived: SourceVisualAsset = {
                ...original,
                id: randomUUID(),
                kind: "derived-image",
                mimeType: "image/png",
                byteLength: checked.byteLength,
                sha256: checked.sha256,
                widthPx: checked.widthPx,
                heightPx: checked.heightPx,
                derivedFrom: {
                  assetId: original.id,
                  transformation:
                    "Decoded embedded JPEG and encoded PNG at the original pixel dimensions.",
                },
              };
              stage(derived, converted);
              ids.push(derived.id);
              detail = "Verified JPEG original and its PNG conversion are available.";
            } else {
              const exceeded =
                !hasRoomForDerived || (converted !== undefined && !canStage(converted));
              detail = exceeded
                ? "Verified JPEG original retained. The derived PNG exceeded the staging budget."
                : "Verified JPEG original retained. A compatible PNG conversion could not be verified.";
              reasonCode = exceeded ? "PROCESSING_LIMIT_EXCEEDED" : "UNREADABLE_SOURCE";
            }
          }
        }
      }
      const explanation = `${detail} ${originalExplanation}`;
      warnings[visual.warningIndex] = { ...warnings[visual.warningIndex]!, message: explanation };
      unresolvedVisuals.push({
        ...visual,
        reasonCode,
        explanation,
        ...(ids.length > 0 ? { visualAssetIds: ids } : {}),
      });
    }
    return SourceDocumentSchema.parse({
      ...document,
      warnings,
      ingestion: { ...ingestion, unresolvedVisuals, visualAssets },
    });
  };
  return { collectImage, prepare };
}
