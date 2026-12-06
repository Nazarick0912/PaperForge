import { randomUUID } from "node:crypto";
import {
  SourceDocumentSchema,
  type SourceDocument,
  type SourceNormalizedBoundingBox,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { PdfExtractionServiceError } from "../errors.js";
import type { NativePdfExtractionLimits } from "../limits.js";
import { validateBoundedPngBytes } from "./png-validation.js";
import { WorkerVisualManifestSchema } from "./types.js";
import { StagedVisualFileIdSchema, type OwnedVisualStagingSession } from "./visual-staging.js";

export interface ValidatedVisualAsset {
  readonly assetId: string;
  readonly unresolvedVisualId: string;
  readonly stagedFileId: string;
  readonly descriptor: SourceVisualAsset;
  /** Exact validated PNG bytes read from the single open staged file descriptor. */
  readonly bytes: Uint8Array;
}

export type RejectedStagedVisualAssetCode =
  | "MISSING_STAGED_FILE"
  | "EXCEEDS_BYTE_LIMIT"
  | "BYTE_LENGTH_MISMATCH"
  | "AGGREGATE_BYTES_EXCEEDED"
  | "INVALID_PNG"
  | "DIMENSION_MISMATCH"
  | "HASH_MISMATCH";

export interface RejectedStagedVisualAsset {
  readonly unresolvedVisualId: string;
  readonly stagedFileId: string;
  readonly code: RejectedStagedVisualAssetCode;
  readonly message: string;
}

export interface ParentVisualValidationOutput {
  readonly document: SourceDocument;
  readonly visualAssets: readonly ValidatedVisualAsset[];
  readonly rejectedAssets: readonly RejectedStagedVisualAsset[];
}

function boxesOverlap(a: SourceNormalizedBoundingBox, b: SourceNormalizedBoundingBox): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

function mintDisjointUuid(usedIds: Set<string>): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = randomUUID();
    const key = id.toLowerCase();
    if (!usedIds.has(key)) {
      usedIds.add(key);
      return id;
    }
  }
  throw new PdfExtractionServiceError(
    "INTERNAL_ERROR",
    "Unable to mint a unique UUID v4 identity for a verified visual asset.",
    { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
  );
}

function deduplicateStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function failManifestIntegrity(message: string, cause?: unknown): never {
  throw new PdfExtractionServiceError("INVALID_OUTPUT", message, {
    ...(cause !== undefined ? { cause } : {}),
    extractionReason: "WORKER_OPERATIONAL_FAILURE",
  });
}

/**
 * Parent-side independent verification of worker-staged visual assets (`PF-04.4-B1`).
 *
 * Security & integrity boundary:
 * - Fails conservatively (`INVALID_OUTPUT`) whenever staging directory ownership or manifest
 *   integrity cannot be established (malformed manifest, jobId mismatch, unsafe file ID / path
 *   traversal, symlink/hardlink/non-regular file, unexpected extra staged file, unknown or
 *   duplicate unresolved visual ID, duplicate staged file ID, page mismatch, incompatible
 *   provenance, unexpected MIME type, or count above limit).
 * - When staging ownership and manifest integrity are intact, independently reads each regular
 *   file from a single open file descriptor and validates actual byte length, aggregate bytes,
 *   bounded PNG structure/CRC-32, pixel dimensions, and SHA-256. Any individual asset failing
 *   content verification is rejected without promotion while preserving its unresolved visual
 *   record with an explicit limitation.
 */
export function validateAndAttachStagedVisualAssets(params: {
  readonly document: SourceDocument;
  readonly jobId: string;
  readonly rawManifest: unknown;
  readonly stagingSession: OwnedVisualStagingSession;
  readonly limits: NativePdfExtractionLimits;
}): ParentVisualValidationOutput {
  const { document, jobId, rawManifest, stagingSession, limits } = params;

  const parsedManifest = WorkerVisualManifestSchema.safeParse(rawManifest);
  if (!parsedManifest.success) {
    failManifestIntegrity(
      "Native PDF extraction worker emitted a malformed visual asset manifest.",
      parsedManifest.error,
    );
  }

  const manifest = parsedManifest.data;
  if (manifest.jobId.toLowerCase() !== jobId.toLowerCase()) {
    failManifestIntegrity(
      `Visual asset manifest jobId ("${manifest.jobId}") does not match active job "${jobId}".`,
    );
  }

  if (manifest.assets.length > limits.maxStagedVisualAssetsPerDocument) {
    failManifestIntegrity(
      `Visual asset manifest declared ${manifest.assets.length} asset(s), exceeding the ${limits.maxStagedVisualAssetsPerDocument}-asset limit.`,
    );
  }

  if (!document.ingestion && manifest.assets.length > 0) {
    failManifestIntegrity(
      "Visual asset manifest declared assets for a SourceDocument without ingestion details.",
    );
  }

  const unresolvedByKey = new Map<
    string,
    NonNullable<SourceDocument["ingestion"]>["unresolvedVisuals"][number]
  >();
  for (const unresolved of document.ingestion?.unresolvedVisuals ?? []) {
    unresolvedByKey.set(unresolved.id.toLowerCase(), unresolved);
  }

  const seenStagedFileIds = new Set<string>();
  const seenUnresolvedKeys = new Set<string>();
  const expectedFilenames = new Set<string>();

  for (const entry of manifest.assets) {
    const parsedFileId = StagedVisualFileIdSchema.safeParse(entry.stagedFileId);
    if (!parsedFileId.success) {
      failManifestIntegrity(
        `Visual asset manifest declared an invalid or unsafe stagedFileId ("${entry.stagedFileId}").`,
      );
    }

    if (seenStagedFileIds.has(parsedFileId.data)) {
      failManifestIntegrity(
        `Visual asset manifest contains duplicate stagedFileId "${parsedFileId.data}".`,
      );
    }
    seenStagedFileIds.add(parsedFileId.data);
    expectedFilenames.add(`${parsedFileId.data}.png`);

    const unresolvedKey = entry.unresolvedVisualId.toLowerCase();
    if (seenUnresolvedKeys.has(unresolvedKey)) {
      failManifestIntegrity(
        `Visual asset manifest contains duplicate unresolvedVisualId "${entry.unresolvedVisualId}".`,
      );
    }
    seenUnresolvedKeys.add(unresolvedKey);

    const unresolved = unresolvedByKey.get(unresolvedKey);
    if (!unresolved) {
      failManifestIntegrity(
        `Visual asset manifest references unknown unresolvedVisualId "${entry.unresolvedVisualId}".`,
      );
    }

    if (unresolved.provenance.kind !== "pdf") {
      failManifestIntegrity(
        `Visual asset manifest references non-PDF unresolved visual "${unresolved.id}".`,
      );
    }

    if (entry.pageNumber !== unresolved.provenance.pageNumber) {
      failManifestIntegrity(
        `Visual asset manifest pageNumber (${entry.pageNumber}) disagrees with unresolved visual pageNumber (${unresolved.provenance.pageNumber}).`,
      );
    }

    if (entry.mimeType !== "image/png") {
      failManifestIntegrity(
        `Visual asset manifest declared unsupported MIME type "${entry.mimeType}" (expected "image/png").`,
      );
    }

    if (entry.kind === "rendered-page") {
      if (entry.renderedBounds !== undefined) {
        failManifestIntegrity(
          'Visual asset manifest entry with kind "rendered-page" must not declare renderedBounds.',
        );
      }
    } else {
      if (entry.renderedBounds === undefined) {
        failManifestIntegrity(
          'Visual asset manifest entry with kind "rendered-region" requires renderedBounds.',
        );
      }
      if (
        unresolved.provenance.granularity === "region" &&
        unresolved.provenance.bounds !== undefined &&
        !boxesOverlap(unresolved.provenance.bounds, entry.renderedBounds)
      ) {
        failManifestIntegrity(
          `Visual asset manifest renderedBounds for "${unresolved.id}" are disjoint from detected region bounds on page ${entry.pageNumber}.`,
        );
      }
    }
  }

  let actualEntries: readonly string[];
  try {
    actualEntries = stagingSession.listEntries();
  } catch (error) {
    failManifestIntegrity(
      `Failed to verify visual staging directory ownership: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }

  for (const filename of actualEntries) {
    if (!expectedFilenames.has(filename)) {
      failManifestIntegrity(
        `Unexpected undeclared file "${filename}" detected inside job-owned visual staging directory.`,
      );
    }
  }

  const usedIds = new Set<string>([document.id.toLowerCase()]);
  for (const seg of document.segments) {
    usedIds.add(seg.id.toLowerCase());
  }
  for (const asset of document.ingestion?.visualAssets ?? []) {
    usedIds.add(asset.id.toLowerCase());
  }
  for (const aux of document.ingestion?.auxiliaryContent ?? []) {
    usedIds.add(aux.id.toLowerCase());
  }
  for (const uv of document.ingestion?.unresolvedVisuals ?? []) {
    usedIds.add(uv.id.toLowerCase());
  }

  const validatedAssets: ValidatedVisualAsset[] = [];
  const rejectedAssets: RejectedStagedVisualAsset[] = [];
  const assetIdsByUnresolvedKey = new Map<string, string[]>();
  const extraLimitationsByUnresolvedKey = new Map<string, string[]>();

  const recordRejection = (
    unresolvedVisualId: string,
    stagedFileId: string,
    code: RejectedStagedVisualAssetCode,
    message: string,
  ): void => {
    rejectedAssets.push({ unresolvedVisualId, stagedFileId, code, message });
    const key = unresolvedVisualId.toLowerCase();
    const list = extraLimitationsByUnresolvedKey.get(key);
    const limitation = `Staged visual asset rejected during parent verification (${code}): ${message}`;
    if (list) {
      list.push(limitation);
    } else {
      extraLimitationsByUnresolvedKey.set(key, [limitation]);
    }
  };

  let verifiedAggregateBytes = 0;

  for (const entry of manifest.assets) {
    const unresolvedKey = entry.unresolvedVisualId.toLowerCase();
    const unresolved = unresolvedByKey.get(unresolvedKey)!;

    const readResult = stagingSession.readRegularStagedFile(
      entry.stagedFileId,
      limits.maxVisualAssetBytes,
    );

    if (!readResult.ok) {
      if (
        readResult.code === "STAGING_COMPROMISED" ||
        readResult.code === "UNSAFE_FILE_ID" ||
        readResult.code === "NOT_REGULAR_FILE"
      ) {
        failManifestIntegrity(readResult.message);
      }
      recordRejection(unresolved.id, entry.stagedFileId, readResult.code, readResult.message);
      continue;
    }

    if (readResult.byteLength !== entry.byteLength) {
      recordRejection(
        unresolved.id,
        entry.stagedFileId,
        "BYTE_LENGTH_MISMATCH",
        `Actual staged PNG byte length (${readResult.byteLength}) disagreed with worker-reported length (${entry.byteLength}).`,
      );
      continue;
    }

    if (verifiedAggregateBytes + readResult.byteLength > limits.maxAggregateStagedVisualBytes) {
      recordRejection(
        unresolved.id,
        entry.stagedFileId,
        "AGGREGATE_BYTES_EXCEEDED",
        `Cumulative verified visual asset bytes (${verifiedAggregateBytes + readResult.byteLength}) exceeded the ${limits.maxAggregateStagedVisualBytes}-byte limit.`,
      );
      continue;
    }

    const png = validateBoundedPngBytes(readResult.bytes, {
      maxByteLength: limits.maxVisualAssetBytes,
      maxPixels: limits.maxImageOrRenderPixels,
      maxDimensionPx: limits.maxSurfaceDimensionPx,
    });

    if (!png.ok) {
      recordRejection(unresolved.id, entry.stagedFileId, "INVALID_PNG", png.reason);
      continue;
    }

    if (png.widthPx !== entry.widthPx || png.heightPx !== entry.heightPx) {
      recordRejection(
        unresolved.id,
        entry.stagedFileId,
        "DIMENSION_MISMATCH",
        `Actual PNG dimensions (${png.widthPx}x${png.heightPx}) disagreed with worker-reported dimensions (${entry.widthPx}x${entry.heightPx}).`,
      );
      continue;
    }

    if (entry.sha256 !== undefined && png.sha256 !== entry.sha256.toLowerCase()) {
      recordRejection(
        unresolved.id,
        entry.stagedFileId,
        "HASH_MISMATCH",
        "Actual SHA-256 digest of staged PNG bytes disagreed with worker-reported digest.",
      );
      continue;
    }

    verifiedAggregateBytes += readResult.byteLength;
    const assetId = mintDisjointUuid(usedIds);

    const descriptor: SourceVisualAsset =
      entry.kind === "rendered-page"
        ? {
            id: assetId,
            kind: "rendered-page",
            mimeType: "image/png",
            sha256: png.sha256,
            byteLength: png.byteLength,
            widthPx: png.widthPx,
            heightPx: png.heightPx,
            provenance: {
              kind: "pdf",
              pageNumber: entry.pageNumber,
              granularity: "page",
            },
          }
        : {
            id: assetId,
            kind: "rendered-region",
            mimeType: "image/png",
            sha256: png.sha256,
            byteLength: png.byteLength,
            widthPx: png.widthPx,
            heightPx: png.heightPx,
            provenance: {
              kind: "pdf",
              pageNumber: entry.pageNumber,
              granularity: "region",
              ...(unresolved.provenance.kind === "pdf" &&
              unresolved.provenance.granularity === "region" &&
              unresolved.provenance.regionId !== undefined
                ? { regionId: unresolved.provenance.regionId }
                : {}),
              bounds: entry.renderedBounds!,
            },
          };

    validatedAssets.push({
      assetId,
      unresolvedVisualId: unresolved.id,
      stagedFileId: entry.stagedFileId,
      descriptor,
      bytes: readResult.bytes,
    });

    const linked = assetIdsByUnresolvedKey.get(unresolvedKey);
    if (linked) {
      linked.push(assetId);
    } else {
      assetIdsByUnresolvedKey.set(unresolvedKey, [assetId]);
    }
  }

  if (!document.ingestion) {
    return {
      document,
      visualAssets: [],
      rejectedAssets: [],
    };
  }

  const enrichedUnresolved = document.ingestion.unresolvedVisuals.map((unresolved) => {
    const key = unresolved.id.toLowerCase();
    const linkedAssetIds = assetIdsByUnresolvedKey.get(key);
    const extraLimitations = extraLimitationsByUnresolvedKey.get(key);
    if (!linkedAssetIds && !extraLimitations) {
      return unresolved;
    }
    const mergedLimitations = extraLimitations
      ? deduplicateStrings([...(unresolved.limitations ?? []), ...extraLimitations])
      : unresolved.limitations;

    return {
      ...unresolved,
      ...(linkedAssetIds && linkedAssetIds.length > 0 ? { visualAssetIds: linkedAssetIds } : {}),
      ...(mergedLimitations && mergedLimitations.length > 0
        ? { limitations: mergedLimitations }
        : {}),
    };
  });

  const enrichedCandidate: SourceDocument = {
    ...document,
    ingestion: {
      ...document.ingestion,
      visualAssets: [
        ...document.ingestion.visualAssets,
        ...validatedAssets.map((item) => item.descriptor),
      ],
      unresolvedVisuals: enrichedUnresolved,
    },
  };

  const validatedDocument = SourceDocumentSchema.safeParse(enrichedCandidate);
  if (!validatedDocument.success) {
    failManifestIntegrity(
      "Enriched SourceDocument with verified visual assets failed canonical schema validation.",
      validatedDocument.error,
    );
  }

  return {
    document: validatedDocument.data,
    visualAssets: validatedAssets,
    rejectedAssets,
  };
}
