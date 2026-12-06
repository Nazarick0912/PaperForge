import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { SourceDocumentSchema, type SourceDocument } from "@paperforge/shared";
import { openPrivateStorage, type PrivateFileKey } from "../storage/index.js";
import { migrate } from "./migrations.js";
import {
  createRepositories,
  type OwnedVisualAssetWrite,
  type SourceVisualAssetMapping,
} from "./repositories.js";

export type { OwnedVisualAssetWrite, SourceVisualAssetMapping } from "./repositories.js";

export interface PersistableVisualAsset {
  readonly assetId: string;
  readonly bytes: Uint8Array;
}

export interface PersistPdfWithVisualAssetsInput {
  readonly document: SourceDocument;
  readonly visualAssets: readonly PersistableVisualAsset[];
  readonly cleanupStaging?: () => void;
}

export function openLocalPersistence(repositoryRoot: string, dataDir?: string) {
  const storage = openPrivateStorage(repositoryRoot, dataDir);
  const database = new DatabaseSync(storage.databasePath, { timeout: 1000 });
  try {
    database.exec("PRAGMA foreign_keys = ON");
    migrate(database);
    const repositories = createRepositories(
      database,
      storage.sources.exists,
      storage.sourceVisuals.exists,
    );
    return {
      repositories,
      sourceFiles: storage.sources,
      sourceVisualFiles: storage.sourceVisuals,
      visualStagingRoot: storage.visualStagingRoot,
      resolveVisualStagingRoot: storage.resolveVisualStagingRoot,
      artifacts: storage.artifacts,
      persistPdfImport(
        document: SourceDocument,
        content: Uint8Array,
        checkDeadline: () => void,
      ): void {
        const original = storage.writeSourceImport(content);
        try {
          checkDeadline();
          repositories.sources.save(document, original.key);
        } catch (error) {
          if (
            !repositories.sources.reconcileFailedImport(
              document,
              original.key,
              original.removeIfOwned,
            )
          ) {
            throw error;
          }
        }
      },
      persistPdfImportWithVisualAssets(
        extraction: PersistPdfWithVisualAssetsInput,
        content: Uint8Array,
        checkDeadline: () => void,
      ): readonly SourceVisualAssetMapping[] {
        try {
          const document = SourceDocumentSchema.parse(extraction.document);
          const descriptors = document.ingestion?.visualAssets ?? [];
          if (extraction.visualAssets.length !== descriptors.length) {
            throw new Error(
              "Validated visual assets do not match the source document descriptors.",
            );
          }

          const descriptorByLowerId = new Map(
            descriptors.map((descriptor) => [descriptor.id.toLowerCase(), descriptor] as const),
          );
          const seenAssetIds = new Set<string>();
          const verifiedAssets: { readonly assetId: string; readonly bytes: Uint8Array }[] = [];

          for (const asset of extraction.visualAssets) {
            const lowerId = asset.assetId.toLowerCase();
            if (seenAssetIds.has(lowerId)) {
              throw new Error("Duplicate validated visual asset ID cannot be persisted.");
            }
            seenAssetIds.add(lowerId);
            const descriptor = descriptorByLowerId.get(lowerId);
            if (descriptor === undefined) {
              throw new Error("Validated visual asset does not match any source descriptor.");
            }
            if (asset.bytes.byteLength !== descriptor.byteLength) {
              throw new Error("Validated visual asset byte length does not match descriptor.");
            }
            const actualSha256 = createHash("sha256").update(asset.bytes).digest("hex");
            if (actualSha256 !== descriptor.sha256) {
              throw new Error("Validated visual asset SHA-256 digest does not match descriptor.");
            }
            verifiedAssets.push({ assetId: descriptor.id, bytes: asset.bytes });
          }

          checkDeadline();

          const promotedVisuals: OwnedVisualAssetWrite[] = [];
          let original:
            { readonly key: PrivateFileKey; readonly removeIfOwned: () => void } | undefined;

          try {
            for (const asset of verifiedAssets) {
              checkDeadline();
              const owned = storage.writeSourceVisual(asset.bytes);
              promotedVisuals.push({
                assetId: asset.assetId,
                key: owned.key,
                removeIfOwned: owned.removeIfOwned,
              });
            }
            checkDeadline();
            original = storage.writeSourceImport(content);
          } catch (writeError) {
            if (original !== undefined) {
              try {
                original.removeIfOwned();
              } catch {
                // Best-effort cleanup for unreferenced files never passed to SQLite.
              }
            }
            for (const visual of promotedVisuals) {
              try {
                visual.removeIfOwned();
              } catch {
                // Best-effort cleanup for unreferenced files never passed to SQLite.
              }
            }
            throw writeError;
          }

          const mappings: SourceVisualAssetMapping[] = promotedVisuals.map((item) => ({
            assetId: item.assetId,
            storageKey: item.key,
          }));

          try {
            checkDeadline();
            repositories.sources.saveWithVisualAssets(document, original.key, mappings);
            return mappings;
          } catch (error) {
            if (
              repositories.sources.reconcileFailedImportWithVisualAssets(
                document,
                original,
                promotedVisuals,
              )
            ) {
              return mappings;
            }
            throw error;
          }
        } finally {
          extraction.cleanupStaging?.();
        }
      },
      close: () => database.close(),
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
