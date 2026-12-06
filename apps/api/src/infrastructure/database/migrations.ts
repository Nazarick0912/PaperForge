import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const migrations = [
  {
    version: 1,
    sql: `
      CREATE TABLE assessments (
        id TEXT PRIMARY KEY COLLATE NOCASE,
        payload TEXT NOT NULL CHECK (json_valid(payload))
      ) STRICT;
      CREATE TABLE exam_blueprints (
        id TEXT PRIMARY KEY COLLATE NOCASE,
        payload TEXT NOT NULL CHECK (json_valid(payload))
      ) STRICT;
      CREATE TABLE slide_decks (
        id TEXT PRIMARY KEY COLLATE NOCASE,
        payload TEXT NOT NULL CHECK (json_valid(payload))
      ) STRICT;
      CREATE TABLE source_documents (
        id TEXT PRIMARY KEY COLLATE NOCASE,
        payload TEXT NOT NULL CHECK (json_valid(payload)),
        original_file_key TEXT UNIQUE
      ) STRICT;
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE source_visual_assets (
        asset_id TEXT PRIMARY KEY COLLATE NOCASE,
        source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id),
        storage_key TEXT NOT NULL UNIQUE
      ) STRICT;
      CREATE INDEX idx_source_visual_assets_source_id
        ON source_visual_assets (source_id);
    `,
  },
];

const versionRow = z.object({ user_version: z.number().int().nonnegative() });

export function migrate(database: DatabaseSync): void {
  database.exec("BEGIN IMMEDIATE");
  try {
    const { user_version: version } = versionRow.parse(
      database.prepare("PRAGMA user_version").get(),
    );
    if (version > migrations.length) {
      throw new Error("The local database was created by a newer version of PaperForge.");
    }
    for (const migration of migrations.slice(version)) {
      database.exec(migration.sql);
      database.exec(`PRAGMA user_version = ${migration.version}`);
    }
    database.exec("COMMIT");
  } catch (error) {
    if (database.isTransaction) {
      database.exec("ROLLBACK");
    }
    throw error;
  }
}
