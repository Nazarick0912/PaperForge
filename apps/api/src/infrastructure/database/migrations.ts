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
  {
    version: 3,
    sql: `
      CREATE TABLE ai_usage_attempts (
        attempt_id TEXT PRIMARY KEY COLLATE NOCASE,
        job_id TEXT NOT NULL COLLATE NOCASE,
        prospective_source_id TEXT NOT NULL COLLATE NOCASE,
        finalized_source_id TEXT COLLATE NOCASE REFERENCES source_documents(id),
        region_id TEXT NOT NULL,
        visual_asset_id TEXT NOT NULL COLLATE NOCASE,
        owner_process_id TEXT NOT NULL,
        requested_model TEXT NOT NULL,
        returned_model_version TEXT,
        prompt_version TEXT NOT NULL,
        response_schema_version TEXT NOT NULL,
        accounting_month TEXT NOT NULL CHECK (accounting_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
        pricing_version TEXT NOT NULL,
        usd_to_myr_rate REAL NOT NULL CHECK (usd_to_myr_rate > 0),
        reserved_micro_myr INTEGER NOT NULL CHECK (reserved_micro_myr >= 0),
        accounting_state TEXT NOT NULL CHECK (
          accounting_state IN (
            'reserved',
            'measured',
            'unknown-potentially-chargeable',
            'confirmed-not-dispatched'
          )
        ),
        input_token_count INTEGER CHECK (input_token_count IS NULL OR input_token_count >= 0),
        cached_input_token_count INTEGER CHECK (cached_input_token_count IS NULL OR cached_input_token_count >= 0),
        output_token_count INTEGER CHECK (output_token_count IS NULL OR output_token_count >= 0),
        thinking_token_count INTEGER CHECK (thinking_token_count IS NULL OR thinking_token_count >= 0),
        total_token_count INTEGER CHECK (total_token_count IS NULL OR total_token_count >= 0),
        modality_details_json TEXT CHECK (modality_details_json IS NULL OR json_valid(modality_details_json)),
        measured_micro_myr INTEGER CHECK (measured_micro_myr IS NULL OR measured_micro_myr >= 0),
        effective_micro_myr INTEGER NOT NULL CHECK (effective_micro_myr >= 0),
        overage_micro_myr INTEGER NOT NULL DEFAULT 0 CHECK (overage_micro_myr >= 0),
        outcome_category TEXT,
        created_at TEXT NOT NULL,
        dispatched_at TEXT,
        settled_at TEXT
      ) STRICT;
      CREATE INDEX idx_ai_usage_attempts_month_state
        ON ai_usage_attempts (accounting_month, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_prospective_source
        ON ai_usage_attempts (prospective_source_id, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_job_id
        ON ai_usage_attempts (job_id);
      CREATE INDEX idx_ai_usage_attempts_finalized_source
        ON ai_usage_attempts (finalized_source_id)
        WHERE finalized_source_id IS NOT NULL;
    `,
  },
  {
    version: 4,
    sql: `
      CREATE INDEX idx_ai_usage_attempts_exceptional_outcome
        ON ai_usage_attempts (outcome_category)
        WHERE outcome_category = 'unrepresentable-usage';
      CREATE TABLE ai_usage_fault_reconciliations (
        attempt_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES ai_usage_attempts(attempt_id) ON DELETE RESTRICT,
        operator_id TEXT NOT NULL,
        billing_evidence_ref TEXT NOT NULL,
        reconciliation_note TEXT NOT NULL,
        verified_micro_myr INTEGER NOT NULL CHECK (verified_micro_myr >= 0),
        adjustment_micro_myr INTEGER NOT NULL,
        reconciled_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 5,
    sql: `
      ALTER TABLE ai_usage_attempts
        ADD COLUMN authorized_monthly_cap_micro_myr INTEGER
          CHECK (
            authorized_monthly_cap_micro_myr IS NULL OR
            (authorized_monthly_cap_micro_myr >= 0 AND authorized_monthly_cap_micro_myr <= 30000000)
          );
      ALTER TABLE ai_usage_attempts
        ADD COLUMN authorized_document_cap_micro_myr INTEGER
          CHECK (
            authorized_document_cap_micro_myr IS NULL OR
            (authorized_document_cap_micro_myr >= 0 AND authorized_document_cap_micro_myr <= 2000000)
          );
      ALTER TABLE ai_usage_attempts
        ADD COLUMN authorized_max_attempts_per_document INTEGER
          CHECK (
            authorized_max_attempts_per_document IS NULL OR
            (authorized_max_attempts_per_document >= 1 AND authorized_max_attempts_per_document <= 20)
          );
      CREATE TRIGGER trg_ai_usage_attempts_immutable_authorized_limits
      BEFORE UPDATE OF
        authorized_monthly_cap_micro_myr,
        authorized_document_cap_micro_myr,
        authorized_max_attempts_per_document
      ON ai_usage_attempts
      BEGIN
        SELECT RAISE(ABORT, 'Reservation authorized admission limits are immutable.');
      END;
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
