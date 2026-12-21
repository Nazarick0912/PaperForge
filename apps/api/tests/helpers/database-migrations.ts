import type { DatabaseSync } from "node:sqlite";
import { DATABASE_MIGRATIONS } from "../../src/infrastructure/database/migrations.js";

export function applyCanonicalUpTo(database: DatabaseSync, targetVersion: number): void {
  database.exec("PRAGMA foreign_keys = OFF");
  try {
    database.exec("BEGIN IMMEDIATE");
    try {
      for (const step of DATABASE_MIGRATIONS.filter((m) => m.version <= targetVersion)) {
        database.exec(step.sql);
        database.exec(`PRAGMA user_version = ${step.version}`);
      }
      database.exec("COMMIT");
    } catch (error) {
      if (database.isTransaction) database.exec("ROLLBACK");
      throw error;
    }
  } finally {
    database.exec("PRAGMA foreign_keys = ON");
  }
}
