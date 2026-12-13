import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

interface DatabaseMigration {
  readonly version: number;
  readonly sql: string;
  readonly verify?: (database: DatabaseSync) => void;
}

const migrations: readonly DatabaseMigration[] = [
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
  {
    version: 6,
    sql: `
      ALTER TABLE ai_usage_attempts
        ADD COLUMN operation_kind TEXT NOT NULL DEFAULT 'vision'
          CHECK (operation_kind IN ('vision', 'exam-generation'));
      ALTER TABLE ai_usage_attempts
        ALTER COLUMN prospective_source_id DROP NOT NULL;
      ALTER TABLE ai_usage_attempts
        ALTER COLUMN region_id DROP NOT NULL;
      ALTER TABLE ai_usage_attempts
        ALTER COLUMN visual_asset_id DROP NOT NULL;
      ALTER TABLE ai_usage_attempts
        ADD COLUMN authorized_run_cap_micro_myr INTEGER
          CHECK (
            authorized_run_cap_micro_myr IS NULL OR
            (authorized_run_cap_micro_myr >= 1 AND authorized_run_cap_micro_myr <= 8000000)
          );
      ALTER TABLE ai_usage_attempts
        ADD COLUMN authorized_max_attempts_per_run INTEGER
          CHECK (
            authorized_max_attempts_per_run IS NULL OR
            (authorized_max_attempts_per_run >= 1 AND authorized_max_attempts_per_run <= 1)
          );
      ALTER TABLE ai_usage_attempts
        ADD CONSTRAINT chk_ai_usage_operation_invariants CHECK (
          (
            operation_kind = 'vision'
            AND prospective_source_id IS NOT NULL
            AND region_id IS NOT NULL
            AND visual_asset_id IS NOT NULL
            AND authorized_run_cap_micro_myr IS NULL
            AND authorized_max_attempts_per_run IS NULL
            AND (authorized_monthly_cap_micro_myr IS NULL) = (authorized_document_cap_micro_myr IS NULL)
            AND (authorized_monthly_cap_micro_myr IS NULL) = (authorized_max_attempts_per_document IS NULL)
          )
          OR (
            operation_kind = 'exam-generation'
            AND prospective_source_id IS NULL
            AND finalized_source_id IS NULL
            AND region_id IS NULL
            AND visual_asset_id IS NULL
            AND authorized_document_cap_micro_myr IS NULL
            AND authorized_max_attempts_per_document IS NULL
            AND authorized_monthly_cap_micro_myr IS NOT NULL
            AND authorized_monthly_cap_micro_myr >= 1
            AND authorized_run_cap_micro_myr IS NOT NULL
            AND authorized_max_attempts_per_run IS NOT NULL
          )
        );
      CREATE TRIGGER trg_ai_usage_attempts_immutable_operation_identity
      BEFORE UPDATE OF
        operation_kind,
        job_id,
        prospective_source_id,
        region_id,
        visual_asset_id,
        accounting_month,
        reserved_micro_myr,
        authorized_run_cap_micro_myr,
        authorized_max_attempts_per_run
      ON ai_usage_attempts
      BEGIN
        SELECT RAISE(
          ABORT,
          'Usage attempt operation identity, run identity, and immutable reservation fields cannot be modified.'
        );
      END;
      CREATE INDEX idx_ai_usage_attempts_operation_month_state
        ON ai_usage_attempts (operation_kind, accounting_month, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_operation_job_state
        ON ai_usage_attempts (operation_kind, job_id, accounting_state);
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_exam
        ON ai_usage_attempts (operation_kind)
        WHERE operation_kind = 'exam-generation' AND accounting_state = 'reserved';
      CREATE INDEX idx_ai_usage_attempts_overage_halt
        ON ai_usage_attempts (outcome_category)
        WHERE outcome_category = 'reservation-overage';
      CREATE TABLE ai_monthly_expenditure_policy (
        accounting_month TEXT PRIMARY KEY CHECK (accounting_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
        authorized_monthly_cap_micro_myr INTEGER NOT NULL CHECK (
          authorized_monthly_cap_micro_myr >= 1 AND authorized_monthly_cap_micro_myr <= 30000000
        ),
        updated_at TEXT NOT NULL
      ) STRICT;
    `,
    verify(database) {
      const fkViolations = database.prepare("PRAGMA foreign_key_check").all();
      if (fkViolations.length > 0) {
        throw new Error(
          `SQLite v6 migration invariant failed: detected ${fkViolations.length} foreign key violation(s).`,
        );
      }
      const integrityRows = database.prepare("PRAGMA integrity_check").all() as Array<{
        readonly integrity_check?: unknown;
      }>;
      if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
        throw new Error(
          "SQLite v6 migration invariant failed: PRAGMA integrity_check did not return ok.",
        );
      }
      const columns = database.prepare("PRAGMA table_info(ai_usage_attempts)").all() as Array<{
        readonly name?: unknown;
        readonly notnull?: unknown;
      }>;
      const columnByName = new Map(columns.map((col) => [String(col.name), col]));
      for (const requiredCol of [
        "operation_kind",
        "authorized_run_cap_micro_myr",
        "authorized_max_attempts_per_run",
      ]) {
        if (!columnByName.has(requiredCol)) {
          throw new Error(
            `SQLite v6 migration invariant failed: missing column "${requiredCol}" on ai_usage_attempts.`,
          );
        }
      }
      for (const nullableCol of ["prospective_source_id", "region_id", "visual_asset_id"]) {
        if (columnByName.get(nullableCol)?.notnull !== 0) {
          throw new Error(
            `SQLite v6 migration invariant failed: column "${nullableCol}" remained NOT NULL.`,
          );
        }
      }
      const expectedObjects: ReadonlyArray<readonly [string, string]> = [
        ["table", "ai_monthly_expenditure_policy"],
        ["index", "idx_ai_usage_attempts_operation_month_state"],
        ["index", "idx_ai_usage_attempts_operation_job_state"],
        ["index", "idx_ai_usage_attempts_single_inflight_exam"],
        ["index", "idx_ai_usage_attempts_overage_halt"],
        ["trigger", "trg_ai_usage_attempts_immutable_authorized_limits"],
        ["trigger", "trg_ai_usage_attempts_immutable_operation_identity"],
      ];
      const checkSchemaObj = database.prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?",
      );
      for (const [objType, objName] of expectedObjects) {
        if (checkSchemaObj.get(objType, objName) === undefined) {
          throw new Error(`SQLite v6 migration invariant failed: missing ${objType} "${objName}".`);
        }
      }
      const invalidOp = database
        .prepare(
          "SELECT COUNT(*) AS count FROM ai_usage_attempts WHERE operation_kind NOT IN ('vision', 'exam-generation')",
        )
        .get() as { readonly count?: unknown };
      if (invalidOp.count !== 0) {
        throw new Error(
          "SQLite v6 migration invariant failed: unexpected operation_kind value present in ai_usage_attempts.",
        );
      }
    },
  },
];

export const CURRENT_DATABASE_SCHEMA_VERSION = migrations.length;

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
      migration.verify?.(database);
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
