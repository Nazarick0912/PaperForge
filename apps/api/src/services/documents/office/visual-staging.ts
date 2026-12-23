import { isDeepStrictEqual } from "node:util";
import type { SourceDocument, SourceVisualAsset } from "@paperforge/shared";
import { DEC002_NATIVE_PDF_LIMITS } from "../limits.js";
import type { OwnedVisualStagingSession } from "../pdf/visual-staging.js";
import { verifyVisualAssetBytesAgainstDescriptor } from "../visual-verification.js";

export interface OfficeImage {
  readonly bytes: Buffer;
  readonly mimeType: "image/png" | "image/jpeg";
}

export type CollectOfficeImage = (visualId: string, image: OfficeImage) => void;

export interface PreparedOfficeVisuals {
  readonly document: SourceDocument;
  readonly visualAssets: readonly {
    readonly assetId: string;
    readonly descriptor: SourceVisualAsset;
    readonly bytes: Uint8Array;
  }[];
  /** Each entry identifies a verified PNG and its still-unresolved source occurrence. */
  readonly targets: readonly { readonly unresolvedVisualId: string; readonly assetId: string }[];
}

export function readPreparedOfficeVisuals(
  document: SourceDocument,
  staging: OwnedVisualStagingSession,
  maxAssets: number = DEC002_NATIVE_PDF_LIMITS.maxStagedVisualAssetsPerDocument,
): PreparedOfficeVisuals {
  const descriptors = document.ingestion?.visualAssets ?? [];
  const limits = DEC002_NATIVE_PDF_LIMITS;
  if (
    descriptors.length > maxAssets ||
    descriptors.reduce((total, asset) => total + asset.byteLength, 0) >
      limits.maxAggregateStagedVisualBytes
  ) {
    throw new Error("Office visual manifest exceeds the staging budget.");
  }
  const byId = new Map(descriptors.map((asset) => [asset.id, asset]));
  const associated = new Set<string>();
  const targets: Array<PreparedOfficeVisuals["targets"][number]> = [];
  for (const visual of document.ingestion?.unresolvedVisuals ?? []) {
    const ids = visual.visualAssetIds ?? [];
    if (ids.length === 0) continue;
    const [original, derived] = ids.map((id) => byId.get(id));
    if (
      ids.length > 2 ||
      original?.kind !== "embedded-original" ||
      (ids.length === 2 &&
        (original.mimeType !== "image/jpeg" ||
          derived?.kind !== "derived-image" ||
          derived.mimeType !== "image/png" ||
          derived.derivedFrom.assetId !== original.id ||
          derived.widthPx !== original.widthPx ||
          derived.heightPx !== original.heightPx))
    ) {
      throw new Error("Invalid Office visual occurrence asset lineage.");
    }
    for (const id of ids) {
      const asset = byId.get(id);
      if (!asset || associated.has(id) || !isDeepStrictEqual(asset.provenance, visual.provenance)) {
        throw new Error("Office visual assets must belong to exactly one matching occurrence.");
      }
      associated.add(id);
    }
    const png = derived ?? original;
    if (png.mimeType === "image/png")
      targets.push({ unresolvedVisualId: visual.id, assetId: png.id });
  }
  const entries = new Set(staging.listEntries());
  if (associated.size !== descriptors.length || entries.size !== descriptors.length) {
    throw new Error("Office visual manifest, occurrence associations, and staged files differ.");
  }
  const visualAssets = descriptors.map((descriptor) => {
    const extension =
      descriptor.mimeType === "image/png"
        ? "png"
        : descriptor.mimeType === "image/jpeg"
          ? "jpeg"
          : undefined;
    if (
      !extension ||
      descriptor.widthPx === undefined ||
      descriptor.heightPx === undefined ||
      !entries.has(`${descriptor.id}.${extension}`)
    ) {
      throw new Error("Invalid Office visual staging descriptor.");
    }
    const read = staging.readRegularStagedFile(
      descriptor.id,
      Math.min(descriptor.byteLength, limits.maxVisualAssetBytes),
      extension,
    );
    if (!read.ok) throw new Error("Failed to read a bounded Office visual staging file.");
    verifyVisualAssetBytesAgainstDescriptor(read.bytes, descriptor);
    return { assetId: descriptor.id, descriptor, bytes: read.bytes };
  });
  return { document, visualAssets, targets };
}
