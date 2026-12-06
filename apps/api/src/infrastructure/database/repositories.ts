import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  AssessmentSchema,
  ExamBlueprintSchema,
  SlideDeckSchema,
  SourceDocumentSchema,
  type SourceDocument,
  type SourceIngestionDetails,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { z } from "zod";
import { PrivateFileKeySchema, type PrivateFileKey } from "../storage/index.js";

const UuidV4Schema = z.uuidv4();
const payloadRow = z.object({ payload: z.string() });
const sourceRow = payloadRow.extend({ original_file_key: PrivateFileKeySchema.nullable() });
const visualAssetRow = z.object({
  asset_id: UuidV4Schema,
  storage_key: PrivateFileKeySchema,
});

export interface SourceVisualAssetMapping {
  readonly assetId: string;
  readonly storageKey: PrivateFileKey;
}

export interface OwnedVisualAssetWrite {
  readonly assetId: string;
  readonly key: PrivateFileKey;
  readonly removeIfOwned: () => void;
}

type DocumentTable = "assessments" | "exam_blueprints" | "slide_decks";

function parseDocument<T extends { id: string }>(
  schema: z.ZodType<T>,
  payload: string,
  id: string,
): T {
  const document = schema.parse(JSON.parse(payload));
  if (document.id.toLowerCase() !== id.toLowerCase()) {
    throw new Error("The saved document ID differs from its database key.");
  }
  return document;
}

function documentRepository<T extends { id: string }>(
  database: DatabaseSync,
  table: DocumentTable,
  schema: z.ZodType<T>,
) {
  const select = database.prepare(`SELECT payload FROM ${table} WHERE id = ?`);
  const sameKind =
    table === "assessments"
      ? "WHERE json_extract(assessments.payload, '$.kind') = json_extract(excluded.payload, '$.kind')"
      : "";
  const upsert = database.prepare(`
    INSERT INTO ${table} (id, payload) VALUES (?, ?)
    ON CONFLICT(id) DO UPDATE SET payload = excluded.payload
    ${sameKind}
  `);
  return {
    get(id: string): T | undefined {
      const row = select.get(id);
      return row === undefined
        ? undefined
        : parseDocument(schema, payloadRow.parse(row).payload, id);
    },
    save(value: T): void {
      const document = schema.parse(value);
      if (upsert.run(document.id, JSON.stringify(document)).changes === 0) {
        throw new Error("An existing assessment cannot change kind.");
      }
    },
  };
}

function lowercaseUuids(ids: readonly string[]): string[] {
  return ids.map((id) => id.toLowerCase());
}

function normalizeComparableAsset(asset: SourceVisualAsset): SourceVisualAsset {
  if (asset.kind === "derived-image") {
    return {
      ...asset,
      id: asset.id.toLowerCase(),
      derivedFrom: {
        ...asset.derivedFrom,
        assetId: asset.derivedFrom.assetId.toLowerCase(),
      },
    };
  }
  if (asset.kind === "rendered-region" && asset.derivedFrom !== undefined) {
    return {
      ...asset,
      id: asset.id.toLowerCase(),
      derivedFrom: {
        ...asset.derivedFrom,
        assetId: asset.derivedFrom.assetId.toLowerCase(),
      },
    };
  }
  return {
    ...asset,
    id: asset.id.toLowerCase(),
  };
}

function normalizeComparableIngestion(ingestion: SourceIngestionDetails): SourceIngestionDetails {
  return {
    ...ingestion,
    segmentEvidence: ingestion.segmentEvidence.map((evidence) => ({
      ...evidence,
      segmentId: evidence.segmentId.toLowerCase(),
      ...(evidence.visualAssetIds !== undefined
        ? { visualAssetIds: lowercaseUuids(evidence.visualAssetIds) }
        : {}),
    })),
    visualAssets: ingestion.visualAssets.map(normalizeComparableAsset),
    auxiliaryContent: ingestion.auxiliaryContent.map((auxiliary) => ({
      ...auxiliary,
      id: auxiliary.id.toLowerCase(),
      ...(auxiliary.visualAssetIds !== undefined
        ? { visualAssetIds: lowercaseUuids(auxiliary.visualAssetIds) }
        : {}),
    })),
    unresolvedVisuals: ingestion.unresolvedVisuals.map((unresolved) => ({
      ...unresolved,
      id: unresolved.id.toLowerCase(),
      ...(unresolved.visualAssetIds !== undefined
        ? { visualAssetIds: lowercaseUuids(unresolved.visualAssetIds) }
        : {}),
    })),
  };
}

function comparableSourceSnapshot(document: SourceDocument): unknown {
  // Compare persisted JSON values, normalizing only actual UUID identities and references
  // case-insensitively while preserving case-sensitive source text, LaTeX, IDs, and array order.
  return JSON.parse(
    JSON.stringify({
      ...document,
      id: document.id.toLowerCase(),
      segments: document.segments.map((segment) => ({ ...segment, id: segment.id.toLowerCase() })),
      ...(document.ingestion !== undefined
        ? { ingestion: normalizeComparableIngestion(document.ingestion) }
        : {}),
    }),
  );
}

function normalizeAndValidateVisualMappings(
  document: SourceDocument,
  visualAssets: readonly SourceVisualAssetMapping[],
): readonly SourceVisualAssetMapping[] {
  const descriptors = document.ingestion?.visualAssets ?? [];
  if (visualAssets.length !== descriptors.length) {
    throw new Error(
      "Persisted visual asset mappings must match the source document descriptors 1:1.",
    );
  }

  const incomingByLowerId = new Map<string, PrivateFileKey>();
  const seenStorageKeys = new Set<string>();

  for (const mapping of visualAssets) {
    const assetId = UuidV4Schema.parse(mapping.assetId);
    const storageKey = PrivateFileKeySchema.parse(mapping.storageKey);
    const lowerAssetId = assetId.toLowerCase();
    if (incomingByLowerId.has(lowerAssetId)) {
      throw new Error("Duplicate visual asset ID in source visual asset mappings.");
    }
    if (seenStorageKeys.has(storageKey)) {
      throw new Error("Duplicate visual asset storage key in source visual asset mappings.");
    }
    incomingByLowerId.set(lowerAssetId, storageKey);
    seenStorageKeys.add(storageKey);
  }

  const orderedMappings: SourceVisualAssetMapping[] = [];
  for (const descriptor of descriptors) {
    const storageKey = incomingByLowerId.get(descriptor.id.toLowerCase());
    if (storageKey === undefined) {
      throw new Error("A source document visual asset descriptor is missing its storage mapping.");
    }
    orderedMappings.push({
      assetId: descriptor.id,
      storageKey,
    });
  }
  return orderedMappings;
}

function sameVisualMappings(
  left: readonly SourceVisualAssetMapping[],
  right: readonly SourceVisualAssetMapping[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const leftByLowerId = new Map(
    left.map((item) => [item.assetId.toLowerCase(), item.storageKey] as const),
  );
  if (leftByLowerId.size !== left.length) {
    return false;
  }
  for (const item of right) {
    if (leftByLowerId.get(item.assetId.toLowerCase()) !== item.storageKey) {
      return false;
    }
  }
  return true;
}

function sourceRepository(
  database: DatabaseSync,
  originalFileExists: (key: PrivateFileKey) => boolean,
  visualFileExists: (key: PrivateFileKey) => boolean,
) {
  const select = database.prepare(
    "SELECT payload, original_file_key FROM source_documents WHERE id = ?",
  );
  const insert = database.prepare(
    "INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, ?)",
  );
  const attachOriginal = database.prepare(
    "UPDATE source_documents SET original_file_key = ? WHERE id = ?",
  );
  const reference = database.prepare("SELECT 1 FROM source_documents WHERE original_file_key = ?");
  const selectVisualAssetsBySource = database.prepare(
    "SELECT asset_id, storage_key FROM source_visual_assets WHERE source_id = ? ORDER BY rowid ASC",
  );
  const selectVisualAsset = database.prepare(
    "SELECT asset_id, storage_key FROM source_visual_assets WHERE source_id = ? AND asset_id = ?",
  );
  const insertVisualAsset = database.prepare(
    "INSERT INTO source_visual_assets (asset_id, source_id, storage_key) VALUES (?, ?, ?)",
  );
  const visualKeyReference = database.prepare(
    "SELECT 1 FROM source_visual_assets WHERE storage_key = ?",
  );

  function get(
    id: string,
  ): { document: SourceDocument; originalFileKey: PrivateFileKey | null } | undefined {
    const row = select.get(id);
    if (row === undefined) {
      return undefined;
    }
    const { payload, original_file_key: originalFileKey } = sourceRow.parse(row);
    return { document: parseDocument(SourceDocumentSchema, payload, id), originalFileKey };
  }

  function getVisualAssets(sourceId: string): SourceVisualAssetMapping[] {
    const parsedSourceId = UuidV4Schema.safeParse(sourceId);
    if (!parsedSourceId.success) {
      return [];
    }
    return selectVisualAssetsBySource.all(parsedSourceId.data).map((row) => {
      const parsed = visualAssetRow.parse(row);
      return {
        assetId: parsed.asset_id,
        storageKey: parsed.storage_key,
      };
    });
  }

  function getVisualAsset(sourceId: string, assetId: string): SourceVisualAssetMapping | undefined {
    const parsedSourceId = UuidV4Schema.safeParse(sourceId);
    const parsedAssetId = UuidV4Schema.safeParse(assetId);
    if (!parsedSourceId.success || !parsedAssetId.success) {
      return undefined;
    }
    const row = selectVisualAsset.get(parsedSourceId.data, parsedAssetId.data);
    if (row === undefined) {
      return undefined;
    }
    const parsed = visualAssetRow.parse(row);
    return {
      assetId: parsed.asset_id,
      storageKey: parsed.storage_key,
    };
  }

  return {
    get,
    getVisualAssets,
    getVisualAsset,
    save(value: SourceDocument, originalFileKey?: PrivateFileKey): void {
      const document = SourceDocumentSchema.parse(value);
      const key =
        originalFileKey === undefined ? null : PrivateFileKeySchema.parse(originalFileKey);
      // Hold the write lock from the snapshot read through insertion or attachment.
      database.exec("BEGIN IMMEDIATE");
      try {
        if (key !== null && !originalFileExists(key)) {
          throw new Error("The original file is missing from private source storage.");
        }
        const existing = get(document.id);
        if (existing === undefined) {
          insert.run(document.id, JSON.stringify(document), key);
        } else if (
          !isDeepStrictEqual(
            comparableSourceSnapshot(existing.document),
            comparableSourceSnapshot(document),
          )
        ) {
          throw new Error("A saved source already has a different snapshot with this ID.");
        } else if (key !== null && key !== existing.originalFileKey) {
          if (existing.originalFileKey !== null) {
            throw new Error("A saved source already has a different original file.");
          }
          attachOriginal.run(key, document.id);
        }
        database.exec("COMMIT");
      } catch (error) {
        if (database.isTransaction) {
          database.exec("ROLLBACK");
        }
        throw error;
      }
    },
    saveWithVisualAssets(
      value: SourceDocument,
      originalFileKey: PrivateFileKey,
      visualAssets: readonly SourceVisualAssetMapping[],
    ): void {
      const document = SourceDocumentSchema.parse(value);
      const key = PrivateFileKeySchema.parse(originalFileKey);
      const normalizedMappings = normalizeAndValidateVisualMappings(document, visualAssets);

      database.exec("BEGIN IMMEDIATE");
      try {
        if (!originalFileExists(key)) {
          throw new Error("The original file is missing from private source storage.");
        }
        for (const mapping of normalizedMappings) {
          if (!visualFileExists(mapping.storageKey)) {
            throw new Error("A visual asset file is missing from private visual storage.");
          }
        }
        const existing = get(document.id);
        if (existing === undefined) {
          insert.run(document.id, JSON.stringify(document), key);
          for (const mapping of normalizedMappings) {
            insertVisualAsset.run(mapping.assetId, document.id, mapping.storageKey);
          }
        } else {
          if (
            !isDeepStrictEqual(
              comparableSourceSnapshot(existing.document),
              comparableSourceSnapshot(document),
            )
          ) {
            throw new Error("A saved source already has a different snapshot with this ID.");
          }
          if (existing.originalFileKey !== null && existing.originalFileKey !== key) {
            throw new Error("A saved source already has a different original file.");
          }
          const existingMappings = getVisualAssets(document.id);
          if (!sameVisualMappings(existingMappings, normalizedMappings)) {
            throw new Error("A saved source already has different visual asset associations.");
          }
          if (existing.originalFileKey === null) {
            attachOriginal.run(key, document.id);
          }
        }
        database.exec("COMMIT");
      } catch (error) {
        if (database.isTransaction) {
          database.exec("ROLLBACK");
        }
        throw error;
      }
    },
    reconcileFailedImport(
      document: SourceDocument,
      key: PrivateFileKey,
      removeIfOwned: () => void,
    ): boolean {
      database.exec("BEGIN IMMEDIATE");
      try {
        const existing = get(document.id);
        const committed =
          existing?.originalFileKey === key &&
          isDeepStrictEqual(
            comparableSourceSnapshot(existing.document),
            comparableSourceSnapshot(document),
          );
        if (committed) return originalFileExists(key);
        // Save checks file existence under this same SQLite write lock.
        if (reference.get(key) === undefined) removeIfOwned();
        return false;
      } finally {
        if (database.isTransaction) {
          database.exec("ROLLBACK");
        }
      }
    },
    reconcileFailedImportWithVisualAssets(
      document: SourceDocument,
      original: { readonly key: PrivateFileKey; readonly removeIfOwned: () => void },
      visualAssets: readonly OwnedVisualAssetWrite[],
    ): boolean {
      const expectedMappings: SourceVisualAssetMapping[] = visualAssets.map((item) => ({
        assetId: item.assetId,
        storageKey: item.key,
      }));
      database.exec("BEGIN IMMEDIATE");
      try {
        const existing = get(document.id);
        const existingMappings = existing === undefined ? [] : getVisualAssets(document.id);
        const committed =
          existing !== undefined &&
          existing.originalFileKey === original.key &&
          isDeepStrictEqual(
            comparableSourceSnapshot(existing.document),
            comparableSourceSnapshot(document),
          ) &&
          sameVisualMappings(existingMappings, expectedMappings);
        if (committed) {
          return (
            originalFileExists(original.key) &&
            visualAssets.every((item) => visualFileExists(item.key))
          );
        }

        const cleanupErrors: unknown[] = [];
        if (reference.get(original.key) === undefined) {
          try {
            original.removeIfOwned();
          } catch (cleanupError) {
            cleanupErrors.push(cleanupError);
          }
        }
        for (const item of visualAssets) {
          if (visualKeyReference.get(item.key) === undefined) {
            try {
              item.removeIfOwned();
            } catch (cleanupError) {
              cleanupErrors.push(cleanupError);
            }
          }
        }
        if (cleanupErrors.length > 0) {
          throw new AggregateError(
            cleanupErrors,
            "Failed to clean up unreferenced files during failed-import reconciliation.",
          );
        }
        return false;
      } finally {
        if (database.isTransaction) {
          database.exec("ROLLBACK");
        }
      }
    },
  };
}

export function createRepositories(
  database: DatabaseSync,
  originalFileExists: (key: PrivateFileKey) => boolean,
  visualFileExists: (key: PrivateFileKey) => boolean = () => false,
) {
  return {
    assessments: documentRepository(database, "assessments", AssessmentSchema),
    blueprints: documentRepository(database, "exam_blueprints", ExamBlueprintSchema),
    slideDecks: documentRepository(database, "slide_decks", SlideDeckSchema),
    sources: sourceRepository(database, originalFileExists, visualFileExists),
  };
}
