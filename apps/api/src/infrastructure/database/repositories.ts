import type { DatabaseSync } from "node:sqlite";
import {
  AssessmentSchema,
  ExamBlueprintSchema,
  SlideDeckSchema,
  SourceDocumentSchema,
  type SourceDocument,
} from "@paperforge/shared";
import { z } from "zod";
import { PrivateFileKeySchema, type PrivateFileKey } from "../storage/index.js";

const payloadRow = z.object({ payload: z.string() });
const sourceRow = payloadRow.extend({ original_file_key: PrivateFileKeySchema.nullable() });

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

function sourceRepository(
  database: DatabaseSync,
  originalFileExists: (key: PrivateFileKey) => boolean,
) {
  const select = database.prepare(
    "SELECT payload, original_file_key FROM source_documents WHERE id = ?",
  );
  const upsert = database.prepare(`
    INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET payload = excluded.payload,
      original_file_key = coalesce(source_documents.original_file_key, excluded.original_file_key)
    WHERE source_documents.original_file_key IS NULL OR excluded.original_file_key IS NULL
      OR source_documents.original_file_key = excluded.original_file_key
  `);
  return {
    get(
      id: string,
    ): { document: SourceDocument; originalFileKey: PrivateFileKey | null } | undefined {
      const row = select.get(id);
      if (row === undefined) {
        return undefined;
      }
      const { payload, original_file_key: originalFileKey } = sourceRow.parse(row);
      return { document: parseDocument(SourceDocumentSchema, payload, id), originalFileKey };
    },
    save(value: SourceDocument, originalFileKey?: PrivateFileKey): void {
      const document = SourceDocumentSchema.parse(value);
      const key =
        originalFileKey === undefined ? null : PrivateFileKeySchema.parse(originalFileKey);
      if (key !== null && !originalFileExists(key)) {
        throw new Error("The original file is missing from private source storage.");
      }
      if (upsert.run(document.id, JSON.stringify(document), key).changes === 0) {
        throw new Error("A saved source already has a different original file.");
      }
    },
  };
}

export function createRepositories(
  database: DatabaseSync,
  originalFileExists: (key: PrivateFileKey) => boolean,
) {
  return {
    assessments: documentRepository(database, "assessments", AssessmentSchema),
    blueprints: documentRepository(database, "exam_blueprints", ExamBlueprintSchema),
    slideDecks: documentRepository(database, "slide_decks", SlideDeckSchema),
    sources: sourceRepository(database, originalFileExists),
  };
}
