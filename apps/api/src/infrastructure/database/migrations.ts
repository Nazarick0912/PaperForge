import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { LEGACY_MODULE_4_V8_SQL } from "./legacy-module4-v8.js";
import { rebuildUnderstanding } from "./source-understanding.js";

interface DatabaseMigration {
  readonly version: number;
  readonly sql: string;
  readonly requiresForeignKeysOff?: boolean;
  readonly verify?: (database: DatabaseSync) => void;
}

const v15Tables = ["users", "sessions", "courses", "account_erasures", "slide_decks"];
const v15ContentTables = [
  "assessments",
  "slide_decks",
  "source_documents",
  "exam_blueprints",
  "exam_blueprint_drafts",
];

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
  {
    version: 7,
    sql: `
      ALTER TABLE ai_usage_attempts
        ADD COLUMN authorization_id TEXT COLLATE NOCASE;
      ALTER TABLE ai_usage_attempts
        ADD COLUMN authorization_binding_sha256 TEXT
          CHECK (
            authorization_binding_sha256 IS NULL OR
            (length(authorization_binding_sha256) = 64 AND authorization_binding_sha256 NOT GLOB '*[^0-9a-f]*')
          );
      ALTER TABLE ai_usage_attempts
        ADD COLUMN transport_state TEXT NOT NULL DEFAULT 'not-dispatched'
          CHECK (transport_state IN ('not-dispatched', 'active', 'completed', 'recovered-abandoned'));
      ALTER TABLE ai_usage_attempts
        ADD COLUMN transport_completed_at TEXT;
      ALTER TABLE ai_usage_attempts
        ADD COLUMN transport_recovery_audit_json TEXT
          CHECK (transport_recovery_audit_json IS NULL OR json_valid(transport_recovery_audit_json));

      UPDATE ai_usage_attempts
      SET transport_state = 'active'
      WHERE dispatched_at IS NOT NULL
        AND (
          accounting_state = 'reserved'
          OR outcome_category IN ('unsettled-after-abort', 'recovered-abandoned-reservation')
        );

      UPDATE ai_usage_attempts
      SET
        transport_state = 'completed',
        transport_completed_at = COALESCE(settled_at, dispatched_at)
      WHERE dispatched_at IS NOT NULL
        AND transport_state = 'not-dispatched';

      UPDATE ai_usage_attempts
      SET authorization_id = job_id
      WHERE operation_kind = 'exam-generation'
        AND authorization_id IS NULL;

      ALTER TABLE ai_usage_attempts
        ADD CONSTRAINT chk_ai_usage_v7_lifecycle_and_auth CHECK (
          (
            accounting_state != 'confirmed-not-dispatched'
            OR (dispatched_at IS NULL AND transport_state = 'not-dispatched')
          )
          AND (
            (
              transport_state = 'not-dispatched'
              AND dispatched_at IS NULL
              AND transport_completed_at IS NULL
              AND transport_recovery_audit_json IS NULL
            )
            OR (
              transport_state = 'active'
              AND dispatched_at IS NOT NULL
              AND transport_completed_at IS NULL
              AND transport_recovery_audit_json IS NULL
            )
            OR (
              transport_state = 'completed'
              AND dispatched_at IS NOT NULL
              AND transport_completed_at IS NOT NULL
              AND transport_recovery_audit_json IS NULL
            )
            OR (
              transport_state = 'recovered-abandoned'
              AND dispatched_at IS NOT NULL
              AND transport_completed_at IS NOT NULL
              AND transport_recovery_audit_json IS NOT NULL
            )
          )
          AND (
            (
              operation_kind = 'vision'
              AND authorization_id IS NULL
              AND authorization_binding_sha256 IS NULL
            )
            OR (
              operation_kind = 'exam-generation'
              AND authorization_id IS NOT NULL
            )
          )
        );

      CREATE TRIGGER trg_ai_usage_attempts_immutable_authorization_binding
      BEFORE UPDATE OF
        authorization_id,
        authorization_binding_sha256
      ON ai_usage_attempts
      BEGIN
        SELECT RAISE(
          ABORT,
          'Usage attempt pilot authorization identity and binding digest are immutable.'
        );
      END;

      CREATE TRIGGER trg_ai_usage_attempts_irreversible_dispatch
      BEFORE UPDATE OF
        dispatched_at,
        transport_state
      ON ai_usage_attempts
      WHEN OLD.dispatched_at IS NOT NULL
        AND (
          NEW.dispatched_at IS NULL
          OR NEW.dispatched_at != OLD.dispatched_at
          OR NEW.transport_state = 'not-dispatched'
        )
      BEGIN
        SELECT RAISE(
          ABORT,
          'Dispatched usage attempt cannot revert dispatch timestamp or transport lifecycle to not-dispatched.'
        );
      END;

      CREATE TRIGGER trg_ai_usage_attempts_terminal_transport_state
      BEFORE UPDATE OF
        transport_state,
        transport_completed_at,
        transport_recovery_audit_json
      ON ai_usage_attempts
      WHEN OLD.transport_state IN ('completed', 'recovered-abandoned')
        AND (
          NEW.transport_state != OLD.transport_state
          OR NEW.transport_completed_at IS NOT OLD.transport_completed_at
          OR NEW.transport_recovery_audit_json IS NOT OLD.transport_recovery_audit_json
        )
      BEGIN
        SELECT RAISE(
          ABORT,
          'Terminal transport lifecycle state and recovery audit metadata are immutable.'
        );
      END;

      DROP INDEX idx_ai_usage_attempts_single_inflight_exam;
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_exam
        ON ai_usage_attempts (operation_kind)
        WHERE operation_kind = 'exam-generation'
          AND (accounting_state = 'reserved' OR transport_state = 'active');

      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_use_authorization
        ON ai_usage_attempts (authorization_id)
        WHERE operation_kind = 'exam-generation'
          AND authorization_id IS NOT NULL
          AND accounting_state != 'confirmed-not-dispatched';

      CREATE INDEX idx_ai_usage_attempts_authorization_id
        ON ai_usage_attempts (authorization_id)
        WHERE authorization_id IS NOT NULL;

      CREATE INDEX idx_ai_usage_attempts_active_transport
        ON ai_usage_attempts (operation_kind, transport_state)
        WHERE transport_state = 'active';
    `,
    verify(database) {
      const fkViolations = database.prepare("PRAGMA foreign_key_check").all();
      if (fkViolations.length > 0) {
        throw new Error(
          `SQLite v7 migration invariant failed: detected ${fkViolations.length} foreign key violation(s).`,
        );
      }
      const integrityRows = database.prepare("PRAGMA integrity_check").all() as Array<{
        readonly integrity_check?: unknown;
      }>;
      if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
        throw new Error(
          "SQLite v7 migration invariant failed: PRAGMA integrity_check did not return ok.",
        );
      }
      const columns = database.prepare("PRAGMA table_info(ai_usage_attempts)").all() as Array<{
        readonly name?: unknown;
      }>;
      const columnNames = new Set(columns.map((col) => String(col.name)));
      for (const requiredCol of [
        "authorization_id",
        "authorization_binding_sha256",
        "transport_state",
        "transport_completed_at",
        "transport_recovery_audit_json",
      ]) {
        if (!columnNames.has(requiredCol)) {
          throw new Error(
            `SQLite v7 migration invariant failed: missing column "${requiredCol}" on ai_usage_attempts.`,
          );
        }
      }
      const expectedObjects: ReadonlyArray<readonly [string, string]> = [
        ["index", "idx_ai_usage_attempts_single_inflight_exam"],
        ["index", "idx_ai_usage_attempts_single_use_authorization"],
        ["index", "idx_ai_usage_attempts_authorization_id"],
        ["index", "idx_ai_usage_attempts_active_transport"],
        ["trigger", "trg_ai_usage_attempts_immutable_authorized_limits"],
        ["trigger", "trg_ai_usage_attempts_immutable_operation_identity"],
        ["trigger", "trg_ai_usage_attempts_immutable_authorization_binding"],
        ["trigger", "trg_ai_usage_attempts_irreversible_dispatch"],
        ["trigger", "trg_ai_usage_attempts_terminal_transport_state"],
      ];
      const checkSchemaObj = database.prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?",
      );
      for (const [objType, objName] of expectedObjects) {
        if (checkSchemaObj.get(objType, objName) === undefined) {
          throw new Error(`SQLite v7 migration invariant failed: missing ${objType} "${objName}".`);
        }
      }
      const invalidRows = database
        .prepare(
          `
          SELECT COUNT(*) AS count
          FROM ai_usage_attempts
          WHERE transport_state NOT IN ('not-dispatched', 'active', 'completed', 'recovered-abandoned')
             OR (operation_kind = 'exam-generation' AND authorization_id IS NULL)
             OR (operation_kind = 'vision' AND (authorization_id IS NOT NULL OR authorization_binding_sha256 IS NOT NULL))
          `,
        )
        .get() as { readonly count?: unknown };
      if (invalidRows.count !== 0) {
        throw new Error(
          "SQLite v7 migration invariant failed: unexpected transport lifecycle or authorization binding state present in ai_usage_attempts.",
        );
      }
    },
  },
  {
    version: 8,
    sql: `
      CREATE TABLE exam_blueprint_drafts (
        id TEXT PRIMARY KEY COLLATE NOCASE,
        source_document_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id) ON DELETE RESTRICT,
        extraction_mode TEXT NOT NULL CHECK (extraction_mode IN ('offline')),
        original_candidate_payload TEXT NOT NULL CHECK (json_valid(original_candidate_payload)),
        working_draft_payload TEXT NOT NULL CHECK (json_valid(working_draft_payload)),
        review_decisions_payload TEXT NOT NULL CHECK (json_valid(review_decisions_payload)),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX idx_exam_blueprint_drafts_updated_at
        ON exam_blueprint_drafts (updated_at DESC, id);
      CREATE INDEX idx_exam_blueprint_drafts_source_document
        ON exam_blueprint_drafts (source_document_id, updated_at DESC);

      CREATE TRIGGER trg_exam_blueprint_drafts_immutable_origin
      BEFORE UPDATE OF id, source_document_id, extraction_mode, original_candidate_payload, created_at
      ON exam_blueprint_drafts
      BEGIN
        SELECT RAISE(
          ABORT,
          'Exam blueprint draft origin and original extraction candidate are immutable.'
        );
      END;

      CREATE TRIGGER trg_exam_blueprint_drafts_monotonic_revision
      BEFORE UPDATE ON exam_blueprint_drafts
      WHEN NEW.revision != OLD.revision + 1
      BEGIN
        SELECT RAISE(
          ABORT,
          'Exam blueprint draft revision must advance monotonically by 1 on every update.'
        );
      END;

      CREATE TABLE exam_blueprint_confirmations (
        blueprint_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES exam_blueprints(id) ON DELETE RESTRICT,
        draft_id TEXT NOT NULL COLLATE NOCASE REFERENCES exam_blueprint_drafts(id) ON DELETE RESTRICT,
        draft_revision INTEGER NOT NULL CHECK (draft_revision >= 1),
        source_document_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id) ON DELETE RESTRICT,
        original_candidate_id TEXT NOT NULL COLLATE NOCASE,
        review_decisions_snapshot TEXT NOT NULL CHECK (json_valid(review_decisions_snapshot)),
        confirmed_at TEXT NOT NULL,
        UNIQUE (draft_id, draft_revision)
      ) STRICT;

      CREATE INDEX idx_exam_blueprint_confirmations_draft
        ON exam_blueprint_confirmations (draft_id, confirmed_at DESC);
      CREATE INDEX idx_exam_blueprint_confirmations_confirmed_at
        ON exam_blueprint_confirmations (confirmed_at DESC, blueprint_id);

      CREATE TRIGGER trg_exam_blueprint_confirmations_immutable_update
      BEFORE UPDATE ON exam_blueprint_confirmations
      BEGIN
        SELECT RAISE(ABORT, 'Exam blueprint confirmation records are immutable.');
      END;

      CREATE TRIGGER trg_exam_blueprint_confirmations_immutable_delete
      BEFORE DELETE ON exam_blueprint_confirmations
      BEGIN
        SELECT RAISE(ABORT, 'Exam blueprint confirmation records cannot be deleted.');
      END;

      CREATE TRIGGER trg_exam_blueprints_immutable_confirmed
      BEFORE UPDATE ON exam_blueprints
      WHEN EXISTS (
        SELECT 1 FROM exam_blueprint_confirmations WHERE blueprint_id = OLD.id
      )
      BEGIN
        SELECT RAISE(ABORT, 'Confirmed examination blueprint snapshots are immutable.');
      END;

      CREATE TRIGGER trg_exam_blueprints_no_delete_confirmed
      BEFORE DELETE ON exam_blueprints
      WHEN EXISTS (
        SELECT 1 FROM exam_blueprint_confirmations WHERE blueprint_id = OLD.id
      )
      BEGIN
        SELECT RAISE(ABORT, 'Confirmed examination blueprint snapshots cannot be deleted.');
      END;
    `,
    verify(database) {
      const fkViolations = database.prepare("PRAGMA foreign_key_check").all();
      if (fkViolations.length > 0) {
        throw new Error(
          `SQLite v8 migration invariant failed: detected ${fkViolations.length} foreign key violation(s).`,
        );
      }
      const integrityRows = database.prepare("PRAGMA integrity_check").all() as Array<{
        readonly integrity_check?: unknown;
      }>;
      if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
        throw new Error(
          "SQLite v8 migration invariant failed: PRAGMA integrity_check did not return ok.",
        );
      }
      const draftColumns = new Set(
        (
          database.prepare("PRAGMA table_info(exam_blueprint_drafts)").all() as Array<{
            readonly name?: unknown;
          }>
        ).map((col) => String(col.name)),
      );
      for (const requiredCol of [
        "id",
        "source_document_id",
        "extraction_mode",
        "original_candidate_payload",
        "working_draft_payload",
        "review_decisions_payload",
        "revision",
        "created_at",
        "updated_at",
      ]) {
        if (!draftColumns.has(requiredCol)) {
          throw new Error(
            `SQLite v8 migration invariant failed: missing column "${requiredCol}" on exam_blueprint_drafts.`,
          );
        }
      }
      const confirmColumns = new Set(
        (
          database.prepare("PRAGMA table_info(exam_blueprint_confirmations)").all() as Array<{
            readonly name?: unknown;
          }>
        ).map((col) => String(col.name)),
      );
      for (const requiredCol of [
        "blueprint_id",
        "draft_id",
        "draft_revision",
        "source_document_id",
        "original_candidate_id",
        "review_decisions_snapshot",
        "confirmed_at",
      ]) {
        if (!confirmColumns.has(requiredCol)) {
          throw new Error(
            `SQLite v8 migration invariant failed: missing column "${requiredCol}" on exam_blueprint_confirmations.`,
          );
        }
      }
      const expectedObjects: ReadonlyArray<readonly [string, string]> = [
        ["table", "exam_blueprint_drafts"],
        ["table", "exam_blueprint_confirmations"],
        ["index", "idx_exam_blueprint_drafts_updated_at"],
        ["index", "idx_exam_blueprint_drafts_source_document"],
        ["index", "idx_exam_blueprint_confirmations_draft"],
        ["index", "idx_exam_blueprint_confirmations_confirmed_at"],
        ["trigger", "trg_exam_blueprint_drafts_immutable_origin"],
        ["trigger", "trg_exam_blueprint_drafts_monotonic_revision"],
        ["trigger", "trg_exam_blueprint_confirmations_immutable_update"],
        ["trigger", "trg_exam_blueprint_confirmations_immutable_delete"],
        ["trigger", "trg_exam_blueprints_immutable_confirmed"],
        ["trigger", "trg_exam_blueprints_no_delete_confirmed"],
      ];
      const checkSchemaObj = database.prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?",
      );
      for (const [objType, objName] of expectedObjects) {
        if (checkSchemaObj.get(objType, objName) === undefined) {
          throw new Error(`SQLite v8 migration invariant failed: missing ${objType} "${objName}".`);
        }
      }
    },
  },
  {
    version: 9,
    sql: `
      CREATE TABLE exam_assessment_provenance (
        assessment_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES assessments(id) ON DELETE RESTRICT,
        generation_mode TEXT NOT NULL CHECK (generation_mode IN ('mock')),
        confirmed_blueprint_id TEXT NOT NULL COLLATE NOCASE REFERENCES exam_blueprint_confirmations(blueprint_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX idx_exam_assessment_provenance_blueprint
        ON exam_assessment_provenance (confirmed_blueprint_id, created_at DESC);

      CREATE TRIGGER trg_exam_assessment_provenance_immutable_update
      BEFORE UPDATE ON exam_assessment_provenance
      BEGIN
        SELECT RAISE(ABORT, 'Exam assessment generation provenance records are immutable.');
      END;

      CREATE TRIGGER trg_exam_assessment_provenance_immutable_delete
      BEFORE DELETE ON exam_assessment_provenance
      BEGIN
        SELECT RAISE(ABORT, 'Exam assessment generation provenance records cannot be deleted.');
      END;
    `,
    verify(database) {
      const fkViolations = database.prepare("PRAGMA foreign_key_check").all();
      if (fkViolations.length > 0) {
        throw new Error(
          `SQLite v9 migration invariant failed: detected ${fkViolations.length} foreign key violation(s).`,
        );
      }
      const integrityRows = database.prepare("PRAGMA integrity_check").all() as Array<{
        readonly integrity_check?: unknown;
      }>;
      if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
        throw new Error(
          "SQLite v9 migration invariant failed: PRAGMA integrity_check did not return ok.",
        );
      }
      const columns = new Set(
        (
          database.prepare("PRAGMA table_info(exam_assessment_provenance)").all() as Array<{
            readonly name?: unknown;
          }>
        ).map((col) => String(col.name)),
      );
      for (const requiredCol of [
        "assessment_id",
        "generation_mode",
        "confirmed_blueprint_id",
        "created_at",
      ]) {
        if (!columns.has(requiredCol)) {
          throw new Error(
            `SQLite v9 migration invariant failed: missing column "${requiredCol}" on exam_assessment_provenance.`,
          );
        }
      }
      const expectedObjects: ReadonlyArray<readonly [string, string]> = [
        ["table", "exam_assessment_provenance"],
        ["index", "idx_exam_assessment_provenance_blueprint"],
        ["trigger", "trg_exam_assessment_provenance_immutable_update"],
        ["trigger", "trg_exam_assessment_provenance_immutable_delete"],
      ];
      const checkSchemaObj = database.prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?",
      );
      for (const [objType, objName] of expectedObjects) {
        if (checkSchemaObj.get(objType, objName) === undefined) {
          throw new Error(`SQLite v9 migration invariant failed: missing ${objType} "${objName}".`);
        }
      }
    },
  },
  {
    version: 10,
    requiresForeignKeysOff: true,
    sql: `
      CREATE TABLE ai_usage_attempts_v10 (
        attempt_id TEXT PRIMARY KEY COLLATE NOCASE,
        job_id TEXT NOT NULL COLLATE NOCASE,
        prospective_source_id TEXT COLLATE NOCASE,
        finalized_source_id TEXT COLLATE NOCASE REFERENCES source_documents(id),
        region_id TEXT,
        visual_asset_id TEXT COLLATE NOCASE,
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
        settled_at TEXT,
        authorized_monthly_cap_micro_myr INTEGER CHECK (
          authorized_monthly_cap_micro_myr IS NULL OR
          (authorized_monthly_cap_micro_myr >= 0 AND authorized_monthly_cap_micro_myr <= 30000000)
        ),
        authorized_document_cap_micro_myr INTEGER CHECK (
          authorized_document_cap_micro_myr IS NULL OR
          (authorized_document_cap_micro_myr >= 0 AND authorized_document_cap_micro_myr <= 2000000)
        ),
        authorized_max_attempts_per_document INTEGER CHECK (
          authorized_max_attempts_per_document IS NULL OR
          (authorized_max_attempts_per_document >= 1 AND authorized_max_attempts_per_document <= 20)
        ),
        operation_kind TEXT NOT NULL DEFAULT 'vision' CHECK (
          operation_kind IN ('vision', 'exam-generation', 'blueprint-extraction')
        ),
        authorized_run_cap_micro_myr INTEGER CHECK (
          authorized_run_cap_micro_myr IS NULL OR
          (authorized_run_cap_micro_myr >= 1 AND authorized_run_cap_micro_myr <= 8000000)
        ),
        authorized_max_attempts_per_run INTEGER CHECK (
          authorized_max_attempts_per_run IS NULL OR
          (authorized_max_attempts_per_run >= 1 AND authorized_max_attempts_per_run <= 1)
        ),
        authorization_id TEXT COLLATE NOCASE,
        authorization_binding_sha256 TEXT CHECK (
          authorization_binding_sha256 IS NULL OR
          (length(authorization_binding_sha256) = 64 AND authorization_binding_sha256 NOT GLOB '*[^0-9a-f]*')
        ),
        transport_state TEXT NOT NULL DEFAULT 'not-dispatched' CHECK (
          transport_state IN ('not-dispatched', 'active', 'completed', 'recovered-abandoned')
        ),
        transport_completed_at TEXT,
        transport_recovery_audit_json TEXT CHECK (
          transport_recovery_audit_json IS NULL OR json_valid(transport_recovery_audit_json)
        ),
        CONSTRAINT chk_ai_usage_operation_invariants CHECK (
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
            operation_kind IN ('exam-generation', 'blueprint-extraction')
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
        ),
        CONSTRAINT chk_ai_usage_v10_lifecycle_and_auth CHECK (
          (
            accounting_state != 'confirmed-not-dispatched'
            OR (dispatched_at IS NULL AND transport_state = 'not-dispatched')
          )
          AND (
            (
              transport_state = 'not-dispatched'
              AND dispatched_at IS NULL
              AND transport_completed_at IS NULL
              AND transport_recovery_audit_json IS NULL
            )
            OR (
              transport_state = 'active'
              AND dispatched_at IS NOT NULL
              AND transport_completed_at IS NULL
              AND transport_recovery_audit_json IS NULL
            )
            OR (
              transport_state = 'completed'
              AND dispatched_at IS NOT NULL
              AND transport_completed_at IS NOT NULL
              AND transport_recovery_audit_json IS NULL
            )
            OR (
              transport_state = 'recovered-abandoned'
              AND dispatched_at IS NOT NULL
              AND transport_completed_at IS NOT NULL
              AND transport_recovery_audit_json IS NOT NULL
            )
          )
          AND (
            (
              operation_kind = 'vision'
              AND authorization_id IS NULL
              AND authorization_binding_sha256 IS NULL
            )
            OR (
              operation_kind IN ('exam-generation', 'blueprint-extraction')
              AND authorization_id IS NOT NULL
            )
          )
        )
      ) STRICT;

      INSERT INTO ai_usage_attempts_v10 (
        attempt_id,
        job_id,
        prospective_source_id,
        finalized_source_id,
        region_id,
        visual_asset_id,
        owner_process_id,
        requested_model,
        returned_model_version,
        prompt_version,
        response_schema_version,
        accounting_month,
        pricing_version,
        usd_to_myr_rate,
        reserved_micro_myr,
        accounting_state,
        input_token_count,
        cached_input_token_count,
        output_token_count,
        thinking_token_count,
        total_token_count,
        modality_details_json,
        measured_micro_myr,
        effective_micro_myr,
        overage_micro_myr,
        outcome_category,
        created_at,
        dispatched_at,
        settled_at,
        authorized_monthly_cap_micro_myr,
        authorized_document_cap_micro_myr,
        authorized_max_attempts_per_document,
        operation_kind,
        authorized_run_cap_micro_myr,
        authorized_max_attempts_per_run,
        authorization_id,
        authorization_binding_sha256,
        transport_state,
        transport_completed_at,
        transport_recovery_audit_json
      )
      SELECT
        attempt_id,
        job_id,
        prospective_source_id,
        finalized_source_id,
        region_id,
        visual_asset_id,
        owner_process_id,
        requested_model,
        returned_model_version,
        prompt_version,
        response_schema_version,
        accounting_month,
        pricing_version,
        usd_to_myr_rate,
        reserved_micro_myr,
        accounting_state,
        input_token_count,
        cached_input_token_count,
        output_token_count,
        thinking_token_count,
        total_token_count,
        modality_details_json,
        measured_micro_myr,
        effective_micro_myr,
        overage_micro_myr,
        outcome_category,
        created_at,
        dispatched_at,
        settled_at,
        authorized_monthly_cap_micro_myr,
        authorized_document_cap_micro_myr,
        authorized_max_attempts_per_document,
        operation_kind,
        authorized_run_cap_micro_myr,
        authorized_max_attempts_per_run,
        authorization_id,
        authorization_binding_sha256,
        transport_state,
        transport_completed_at,
        transport_recovery_audit_json
      FROM ai_usage_attempts;

      DROP TABLE ai_usage_attempts;
      ALTER TABLE ai_usage_attempts_v10 RENAME TO ai_usage_attempts;

      CREATE INDEX idx_ai_usage_attempts_month_state
        ON ai_usage_attempts (accounting_month, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_prospective_source
        ON ai_usage_attempts (prospective_source_id, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_job_id
        ON ai_usage_attempts (job_id);
      CREATE INDEX idx_ai_usage_attempts_finalized_source
        ON ai_usage_attempts (finalized_source_id)
        WHERE finalized_source_id IS NOT NULL;
      CREATE INDEX idx_ai_usage_attempts_exceptional_outcome
        ON ai_usage_attempts (outcome_category)
        WHERE outcome_category = 'unrepresentable-usage';
      CREATE INDEX idx_ai_usage_attempts_operation_month_state
        ON ai_usage_attempts (operation_kind, accounting_month, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_operation_job_state
        ON ai_usage_attempts (operation_kind, job_id, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_overage_halt
        ON ai_usage_attempts (outcome_category)
        WHERE outcome_category = 'reservation-overage';
      CREATE INDEX idx_ai_usage_attempts_authorization_id
        ON ai_usage_attempts (authorization_id)
        WHERE authorization_id IS NOT NULL;
      CREATE INDEX idx_ai_usage_attempts_active_transport
        ON ai_usage_attempts (operation_kind, transport_state)
        WHERE transport_state = 'active';
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_exam
        ON ai_usage_attempts (operation_kind)
        WHERE operation_kind = 'exam-generation'
          AND (accounting_state = 'reserved' OR transport_state = 'active');
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_blueprint
        ON ai_usage_attempts (operation_kind)
        WHERE operation_kind = 'blueprint-extraction'
          AND (accounting_state = 'reserved' OR transport_state = 'active');
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_educational
        ON ai_usage_attempts ((1))
        WHERE operation_kind IN ('exam-generation', 'blueprint-extraction')
          AND (accounting_state = 'reserved' OR transport_state = 'active');
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_use_authorization
        ON ai_usage_attempts (authorization_id)
        WHERE operation_kind IN ('exam-generation', 'blueprint-extraction')
          AND authorization_id IS NOT NULL
          AND accounting_state != 'confirmed-not-dispatched';

      CREATE TRIGGER trg_ai_usage_attempts_immutable_authorized_limits
      BEFORE UPDATE OF
        authorized_monthly_cap_micro_myr,
        authorized_document_cap_micro_myr,
        authorized_max_attempts_per_document
      ON ai_usage_attempts
      BEGIN
        SELECT RAISE(ABORT, 'Reservation authorized admission limits are immutable.');
      END;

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

      CREATE TRIGGER trg_ai_usage_attempts_immutable_authorization_binding
      BEFORE UPDATE OF
        authorization_id,
        authorization_binding_sha256
      ON ai_usage_attempts
      BEGIN
        SELECT RAISE(
          ABORT,
          'Usage attempt pilot authorization identity and binding digest are immutable.'
        );
      END;

      CREATE TRIGGER trg_ai_usage_attempts_irreversible_dispatch
      BEFORE UPDATE OF
        dispatched_at,
        transport_state
      ON ai_usage_attempts
      WHEN OLD.dispatched_at IS NOT NULL
        AND (
          NEW.dispatched_at IS NULL
          OR NEW.dispatched_at != OLD.dispatched_at
          OR NEW.transport_state = 'not-dispatched'
        )
      BEGIN
        SELECT RAISE(
          ABORT,
          'Dispatched usage attempt cannot revert dispatch timestamp or transport lifecycle to not-dispatched.'
        );
      END;

      CREATE TRIGGER trg_ai_usage_attempts_terminal_transport_state
      BEFORE UPDATE OF
        transport_state,
        transport_completed_at,
        transport_recovery_audit_json
      ON ai_usage_attempts
      WHEN OLD.transport_state IN ('completed', 'recovered-abandoned')
        AND (
          NEW.transport_state != OLD.transport_state
          OR NEW.transport_completed_at IS NOT OLD.transport_completed_at
          OR NEW.transport_recovery_audit_json IS NOT OLD.transport_recovery_audit_json
        )
      BEGIN
        SELECT RAISE(
          ABORT,
          'Terminal transport lifecycle state and recovery audit metadata are immutable.'
        );
      END;
    `,
    verify(database) {
      const fkViolations = database.prepare("PRAGMA foreign_key_check").all();
      if (fkViolations.length > 0) {
        throw new Error(
          `SQLite v10 migration invariant failed: detected ${fkViolations.length} foreign key violation(s).`,
        );
      }
      const integrityRows = database.prepare("PRAGMA integrity_check").all() as Array<{
        readonly integrity_check?: unknown;
      }>;
      if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
        throw new Error(
          "SQLite v10 migration invariant failed: PRAGMA integrity_check did not return ok.",
        );
      }
      const expectedObjects: ReadonlyArray<readonly [string, string]> = [
        ["table", "ai_usage_attempts"],
        ["index", "idx_ai_usage_attempts_month_state"],
        ["index", "idx_ai_usage_attempts_prospective_source"],
        ["index", "idx_ai_usage_attempts_job_id"],
        ["index", "idx_ai_usage_attempts_finalized_source"],
        ["index", "idx_ai_usage_attempts_exceptional_outcome"],
        ["index", "idx_ai_usage_attempts_operation_month_state"],
        ["index", "idx_ai_usage_attempts_operation_job_state"],
        ["index", "idx_ai_usage_attempts_overage_halt"],
        ["index", "idx_ai_usage_attempts_authorization_id"],
        ["index", "idx_ai_usage_attempts_active_transport"],
        ["index", "idx_ai_usage_attempts_single_inflight_exam"],
        ["index", "idx_ai_usage_attempts_single_inflight_blueprint"],
        ["index", "idx_ai_usage_attempts_single_inflight_educational"],
        ["index", "idx_ai_usage_attempts_single_use_authorization"],
        ["trigger", "trg_ai_usage_attempts_immutable_authorized_limits"],
        ["trigger", "trg_ai_usage_attempts_immutable_operation_identity"],
        ["trigger", "trg_ai_usage_attempts_immutable_authorization_binding"],
        ["trigger", "trg_ai_usage_attempts_irreversible_dispatch"],
        ["trigger", "trg_ai_usage_attempts_terminal_transport_state"],
      ];
      const checkSchemaObj = database.prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?",
      );
      for (const [objType, objName] of expectedObjects) {
        if (checkSchemaObj.get(objType, objName) === undefined) {
          throw new Error(
            `SQLite v10 migration invariant failed: missing ${objType} "${objName}".`,
          );
        }
      }
      const invalidRows = database
        .prepare(
          `
          SELECT COUNT(*) AS count
          FROM ai_usage_attempts
          WHERE operation_kind NOT IN ('vision', 'exam-generation', 'blueprint-extraction')
             OR transport_state NOT IN ('not-dispatched', 'active', 'completed', 'recovered-abandoned')
             OR (operation_kind IN ('exam-generation', 'blueprint-extraction') AND authorization_id IS NULL)
             OR (operation_kind = 'vision' AND (authorization_id IS NOT NULL OR authorization_binding_sha256 IS NOT NULL))
          `,
        )
        .get() as { readonly count?: unknown };
      if (invalidRows.count !== 0) {
        throw new Error(
          "SQLite v10 migration invariant failed: unexpected operation_kind, transport lifecycle, or authorization binding state present in ai_usage_attempts.",
        );
      }
    },
  },
  {
    version: 11,
    requiresForeignKeysOff: true,
    sql: `
      CREATE TABLE exam_blueprint_drafts_v11 (
        id TEXT PRIMARY KEY COLLATE NOCASE,
        source_document_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id) ON DELETE RESTRICT,
        extraction_mode TEXT NOT NULL CHECK (extraction_mode IN ('offline', 'live-gemini')),
        original_candidate_payload TEXT NOT NULL CHECK (json_valid(original_candidate_payload)),
        working_draft_payload TEXT NOT NULL CHECK (json_valid(working_draft_payload)),
        review_decisions_payload TEXT NOT NULL CHECK (json_valid(review_decisions_payload)),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      INSERT INTO exam_blueprint_drafts_v11 (
        id,
        source_document_id,
        extraction_mode,
        original_candidate_payload,
        working_draft_payload,
        review_decisions_payload,
        revision,
        created_at,
        updated_at
      )
      SELECT
        id,
        source_document_id,
        extraction_mode,
        original_candidate_payload,
        working_draft_payload,
        review_decisions_payload,
        revision,
        created_at,
        updated_at
      FROM exam_blueprint_drafts;

      DROP TABLE exam_blueprint_drafts;
      ALTER TABLE exam_blueprint_drafts_v11 RENAME TO exam_blueprint_drafts;

      CREATE INDEX idx_exam_blueprint_drafts_updated_at
        ON exam_blueprint_drafts (updated_at DESC, id);
      CREATE INDEX idx_exam_blueprint_drafts_source_document
        ON exam_blueprint_drafts (source_document_id, updated_at DESC);

      CREATE TRIGGER trg_exam_blueprint_drafts_immutable_origin
      BEFORE UPDATE OF id, source_document_id, extraction_mode, original_candidate_payload, created_at
      ON exam_blueprint_drafts
      BEGIN
        SELECT RAISE(
          ABORT,
          'Exam blueprint draft origin and original extraction candidate are immutable.'
        );
      END;

      CREATE TRIGGER trg_exam_blueprint_drafts_monotonic_revision
      BEFORE UPDATE ON exam_blueprint_drafts
      WHEN NEW.revision != OLD.revision + 1
      BEGIN
        SELECT RAISE(
          ABORT,
          'Exam blueprint draft revision must advance monotonically by 1 on every update.'
        );
      END;
    `,
    verify(database) {
      const fkViolations = database.prepare("PRAGMA foreign_key_check").all();
      if (fkViolations.length > 0) {
        throw new Error(
          `SQLite v11 migration invariant failed: detected ${fkViolations.length} foreign key violation(s).`,
        );
      }
      const integrityRows = database.prepare("PRAGMA integrity_check").all() as Array<{
        readonly integrity_check?: unknown;
      }>;
      if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
        throw new Error(
          "SQLite v11 migration invariant failed: PRAGMA integrity_check did not return ok.",
        );
      }
      const expectedObjects: ReadonlyArray<readonly [string, string]> = [
        ["table", "exam_blueprint_drafts"],
        ["index", "idx_exam_blueprint_drafts_updated_at"],
        ["index", "idx_exam_blueprint_drafts_source_document"],
        ["trigger", "trg_exam_blueprint_drafts_immutable_origin"],
        ["trigger", "trg_exam_blueprint_drafts_monotonic_revision"],
      ];
      const checkSchemaObj = database.prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?",
      );
      for (const [objType, objName] of expectedObjects) {
        if (checkSchemaObj.get(objType, objName) === undefined) {
          throw new Error(
            `SQLite v11 migration invariant failed: missing ${objType} "${objName}".`,
          );
        }
      }
      const invalidRows = database
        .prepare(
          `
          SELECT COUNT(*) AS count
          FROM exam_blueprint_drafts
          WHERE extraction_mode NOT IN ('offline', 'live-gemini')
          `,
        )
        .get() as { readonly count?: unknown };
      if (invalidRows.count !== 0) {
        throw new Error(
          "SQLite v11 migration invariant failed: unexpected extraction_mode present in exam_blueprint_drafts.",
        );
      }
    },
  },
  {
    version: 12,
    requiresForeignKeysOff: true,
    sql: `
      CREATE TABLE ai_usage_attempts_v12 (
        attempt_id TEXT PRIMARY KEY COLLATE NOCASE,
        job_id TEXT NOT NULL COLLATE NOCASE,
        prospective_source_id TEXT COLLATE NOCASE,
        finalized_source_id TEXT COLLATE NOCASE REFERENCES source_documents(id),
        region_id TEXT,
        visual_asset_id TEXT COLLATE NOCASE,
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
        settled_at TEXT,
        authorized_monthly_cap_micro_myr INTEGER CHECK (
          authorized_monthly_cap_micro_myr IS NULL OR
          (authorized_monthly_cap_micro_myr >= 0 AND authorized_monthly_cap_micro_myr <= 30000000)
        ),
        authorized_document_cap_micro_myr INTEGER CHECK (
          authorized_document_cap_micro_myr IS NULL OR
          (authorized_document_cap_micro_myr >= 0 AND authorized_document_cap_micro_myr <= 2000000)
        ),
        authorized_max_attempts_per_document INTEGER CHECK (
          authorized_max_attempts_per_document IS NULL OR
          (authorized_max_attempts_per_document >= 1 AND authorized_max_attempts_per_document <= 20)
        ),
        operation_kind TEXT NOT NULL DEFAULT 'vision' CHECK (
          operation_kind IN ('vision', 'exam-generation', 'blueprint-extraction', 'slide-generation')
        ),
        authorized_run_cap_micro_myr INTEGER CHECK (
          authorized_run_cap_micro_myr IS NULL OR
          (authorized_run_cap_micro_myr >= 1 AND authorized_run_cap_micro_myr <= 8000000)
        ),
        authorized_max_attempts_per_run INTEGER CHECK (
          authorized_max_attempts_per_run IS NULL OR
          (authorized_max_attempts_per_run >= 1 AND authorized_max_attempts_per_run <= 1)
        ),
        authorization_id TEXT COLLATE NOCASE,
        authorization_binding_sha256 TEXT CHECK (
          authorization_binding_sha256 IS NULL OR
          (length(authorization_binding_sha256) = 64 AND authorization_binding_sha256 NOT GLOB '*[^0-9a-f]*')
        ),
        transport_state TEXT NOT NULL DEFAULT 'not-dispatched' CHECK (
          transport_state IN ('not-dispatched', 'active', 'completed', 'recovered-abandoned')
        ),
        transport_completed_at TEXT,
        transport_recovery_audit_json TEXT CHECK (
          transport_recovery_audit_json IS NULL OR json_valid(transport_recovery_audit_json)
        ),
        CONSTRAINT chk_ai_usage_operation_invariants CHECK (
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
            operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation')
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
        ),
        CONSTRAINT chk_ai_usage_v12_lifecycle_and_auth CHECK (
          (
            accounting_state != 'confirmed-not-dispatched'
            OR (dispatched_at IS NULL AND transport_state = 'not-dispatched')
          )
          AND (
            (
              transport_state = 'not-dispatched'
              AND dispatched_at IS NULL
              AND transport_completed_at IS NULL
              AND transport_recovery_audit_json IS NULL
            )
            OR (
              transport_state = 'active'
              AND dispatched_at IS NOT NULL
              AND transport_completed_at IS NULL
              AND transport_recovery_audit_json IS NULL
            )
            OR (
              transport_state = 'completed'
              AND dispatched_at IS NOT NULL
              AND transport_completed_at IS NOT NULL
              AND transport_recovery_audit_json IS NULL
            )
            OR (
              transport_state = 'recovered-abandoned'
              AND dispatched_at IS NOT NULL
              AND transport_completed_at IS NOT NULL
              AND transport_recovery_audit_json IS NOT NULL
            )
          )
          AND (
            (
              operation_kind = 'vision'
              AND authorization_id IS NULL
              AND authorization_binding_sha256 IS NULL
            )
            OR (
              operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation')
              AND authorization_id IS NOT NULL
            )
          )
        )
      ) STRICT;

      INSERT INTO ai_usage_attempts_v12 (
        attempt_id,
        job_id,
        prospective_source_id,
        finalized_source_id,
        region_id,
        visual_asset_id,
        owner_process_id,
        requested_model,
        returned_model_version,
        prompt_version,
        response_schema_version,
        accounting_month,
        pricing_version,
        usd_to_myr_rate,
        reserved_micro_myr,
        accounting_state,
        input_token_count,
        cached_input_token_count,
        output_token_count,
        thinking_token_count,
        total_token_count,
        modality_details_json,
        measured_micro_myr,
        effective_micro_myr,
        overage_micro_myr,
        outcome_category,
        created_at,
        dispatched_at,
        settled_at,
        authorized_monthly_cap_micro_myr,
        authorized_document_cap_micro_myr,
        authorized_max_attempts_per_document,
        operation_kind,
        authorized_run_cap_micro_myr,
        authorized_max_attempts_per_run,
        authorization_id,
        authorization_binding_sha256,
        transport_state,
        transport_completed_at,
        transport_recovery_audit_json
      )
      SELECT
        attempt_id,
        job_id,
        prospective_source_id,
        finalized_source_id,
        region_id,
        visual_asset_id,
        owner_process_id,
        requested_model,
        returned_model_version,
        prompt_version,
        response_schema_version,
        accounting_month,
        pricing_version,
        usd_to_myr_rate,
        reserved_micro_myr,
        accounting_state,
        input_token_count,
        cached_input_token_count,
        output_token_count,
        thinking_token_count,
        total_token_count,
        modality_details_json,
        measured_micro_myr,
        effective_micro_myr,
        overage_micro_myr,
        outcome_category,
        created_at,
        dispatched_at,
        settled_at,
        authorized_monthly_cap_micro_myr,
        authorized_document_cap_micro_myr,
        authorized_max_attempts_per_document,
        operation_kind,
        authorized_run_cap_micro_myr,
        authorized_max_attempts_per_run,
        authorization_id,
        authorization_binding_sha256,
        transport_state,
        transport_completed_at,
        transport_recovery_audit_json
      FROM ai_usage_attempts;

      DROP TABLE ai_usage_attempts;
      ALTER TABLE ai_usage_attempts_v12 RENAME TO ai_usage_attempts;

      CREATE INDEX idx_ai_usage_attempts_month_state
        ON ai_usage_attempts (accounting_month, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_prospective_source
        ON ai_usage_attempts (prospective_source_id, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_job_id
        ON ai_usage_attempts (job_id);
      CREATE INDEX idx_ai_usage_attempts_finalized_source
        ON ai_usage_attempts (finalized_source_id)
        WHERE finalized_source_id IS NOT NULL;
      CREATE INDEX idx_ai_usage_attempts_exceptional_outcome
        ON ai_usage_attempts (outcome_category)
        WHERE outcome_category = 'unrepresentable-usage';
      CREATE INDEX idx_ai_usage_attempts_operation_month_state
        ON ai_usage_attempts (operation_kind, accounting_month, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_operation_job_state
        ON ai_usage_attempts (operation_kind, job_id, accounting_state);
      CREATE INDEX idx_ai_usage_attempts_overage_halt
        ON ai_usage_attempts (outcome_category)
        WHERE outcome_category = 'reservation-overage';
      CREATE INDEX idx_ai_usage_attempts_authorization_id
        ON ai_usage_attempts (authorization_id)
        WHERE authorization_id IS NOT NULL;
      CREATE INDEX idx_ai_usage_attempts_active_transport
        ON ai_usage_attempts (operation_kind, transport_state)
        WHERE transport_state = 'active';
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_exam
        ON ai_usage_attempts (operation_kind)
        WHERE operation_kind = 'exam-generation'
          AND (accounting_state = 'reserved' OR transport_state = 'active');
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_blueprint
        ON ai_usage_attempts (operation_kind)
        WHERE operation_kind = 'blueprint-extraction'
          AND (accounting_state = 'reserved' OR transport_state = 'active');
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_slide
        ON ai_usage_attempts (operation_kind)
        WHERE operation_kind = 'slide-generation'
          AND (accounting_state = 'reserved' OR transport_state = 'active');
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_educational
        ON ai_usage_attempts ((1))
        WHERE operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation')
          AND (accounting_state = 'reserved' OR transport_state = 'active');
      CREATE UNIQUE INDEX idx_ai_usage_attempts_single_use_authorization
        ON ai_usage_attempts (authorization_id)
        WHERE operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation')
          AND authorization_id IS NOT NULL
          AND accounting_state != 'confirmed-not-dispatched';

      CREATE TRIGGER trg_ai_usage_attempts_immutable_authorized_limits
      BEFORE UPDATE OF
        authorized_monthly_cap_micro_myr,
        authorized_document_cap_micro_myr,
        authorized_max_attempts_per_document
      ON ai_usage_attempts
      BEGIN
        SELECT RAISE(ABORT, 'Reservation authorized admission limits are immutable.');
      END;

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

      CREATE TRIGGER trg_ai_usage_attempts_immutable_authorization_binding
      BEFORE UPDATE OF
        authorization_id,
        authorization_binding_sha256
      ON ai_usage_attempts
      BEGIN
        SELECT RAISE(
          ABORT,
          'Usage attempt pilot authorization identity and binding digest are immutable.'
        );
      END;

      CREATE TRIGGER trg_ai_usage_attempts_irreversible_dispatch
      BEFORE UPDATE OF
        dispatched_at,
        transport_state
      ON ai_usage_attempts
      WHEN OLD.dispatched_at IS NOT NULL
        AND (
          NEW.dispatched_at IS NULL
          OR NEW.dispatched_at != OLD.dispatched_at
          OR NEW.transport_state = 'not-dispatched'
        )
      BEGIN
        SELECT RAISE(
          ABORT,
          'Dispatched usage attempt cannot revert dispatch timestamp or transport lifecycle to not-dispatched.'
        );
      END;

      CREATE TRIGGER trg_ai_usage_attempts_terminal_transport_state
      BEFORE UPDATE OF
        transport_state,
        transport_completed_at,
        transport_recovery_audit_json
      ON ai_usage_attempts
      WHEN OLD.transport_state IN ('completed', 'recovered-abandoned')
        AND (
          NEW.transport_state != OLD.transport_state
          OR NEW.transport_completed_at IS NOT OLD.transport_completed_at
          OR NEW.transport_recovery_audit_json IS NOT OLD.transport_recovery_audit_json
        )
      BEGIN
        SELECT RAISE(
          ABORT,
          'Terminal transport lifecycle state and recovery audit metadata are immutable.'
        );
      END;
    `,
    verify(database) {
      verifyCanonicalSchema(database, 12);
    },
  },
  {
    version: 13,
    requiresForeignKeysOff: true,
    sql: `
      CREATE TABLE exam_assessment_provenance_v13 (
        assessment_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES assessments(id) ON DELETE RESTRICT,
        generation_mode TEXT NOT NULL CHECK (generation_mode IN ('mock', 'live-gemini')),
        confirmed_blueprint_id TEXT NOT NULL COLLATE NOCASE REFERENCES exam_blueprint_confirmations(blueprint_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL
      ) STRICT;

      INSERT INTO exam_assessment_provenance_v13 (
        assessment_id,
        generation_mode,
        confirmed_blueprint_id,
        created_at
      )
      SELECT
        assessment_id,
        generation_mode,
        confirmed_blueprint_id,
        created_at
      FROM exam_assessment_provenance;

      DROP TABLE exam_assessment_provenance;
      ALTER TABLE exam_assessment_provenance_v13 RENAME TO exam_assessment_provenance;

      CREATE INDEX idx_exam_assessment_provenance_blueprint
        ON exam_assessment_provenance (confirmed_blueprint_id, created_at DESC);

      CREATE TRIGGER trg_exam_assessment_provenance_immutable_update
      BEFORE UPDATE ON exam_assessment_provenance
      BEGIN
        SELECT RAISE(ABORT, 'Exam assessment generation provenance records are immutable.');
      END;

      CREATE TRIGGER trg_exam_assessment_provenance_immutable_delete
      BEFORE DELETE ON exam_assessment_provenance
      BEGIN
        SELECT RAISE(ABORT, 'Exam assessment generation provenance records cannot be deleted.');
      END;
    `,
    verify(database) {
      verifyCanonicalSchema(database, 13);
    },
  },
  {
    version: 14,
    requiresForeignKeysOff: true,
    sql: `
      CREATE TABLE exam_blueprint_drafts_v14 (
        id TEXT PRIMARY KEY COLLATE NOCASE,
        source_document_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id) ON DELETE RESTRICT,
        extraction_mode TEXT NOT NULL CHECK (extraction_mode IN ('offline', 'live-gemini', 'openai-compatible')),
        original_candidate_payload TEXT NOT NULL CHECK (json_valid(original_candidate_payload)),
        working_draft_payload TEXT NOT NULL CHECK (json_valid(working_draft_payload)),
        review_decisions_payload TEXT NOT NULL CHECK (json_valid(review_decisions_payload)),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      INSERT INTO exam_blueprint_drafts_v14 (
        id,
        source_document_id,
        extraction_mode,
        original_candidate_payload,
        working_draft_payload,
        review_decisions_payload,
        revision,
        created_at,
        updated_at
      )
      SELECT
        id,
        source_document_id,
        extraction_mode,
        original_candidate_payload,
        working_draft_payload,
        review_decisions_payload,
        revision,
        created_at,
        updated_at
      FROM exam_blueprint_drafts;

      DROP TABLE exam_blueprint_drafts;
      ALTER TABLE exam_blueprint_drafts_v14 RENAME TO exam_blueprint_drafts;

      CREATE INDEX idx_exam_blueprint_drafts_updated_at
        ON exam_blueprint_drafts (updated_at DESC, id);
      CREATE INDEX idx_exam_blueprint_drafts_source_document
        ON exam_blueprint_drafts (source_document_id, updated_at DESC);

      CREATE TRIGGER trg_exam_blueprint_drafts_immutable_origin
      BEFORE UPDATE OF id, source_document_id, extraction_mode, original_candidate_payload, created_at
      ON exam_blueprint_drafts
      BEGIN
        SELECT RAISE(
          ABORT,
          'Exam blueprint draft origin and original extraction candidate are immutable.'
        );
      END;

      CREATE TRIGGER trg_exam_blueprint_drafts_monotonic_revision
      BEFORE UPDATE ON exam_blueprint_drafts
      WHEN NEW.revision != OLD.revision + 1
      BEGIN
        SELECT RAISE(
          ABORT,
          'Exam blueprint draft revision must advance monotonically by 1 on every update.'
        );
      END;

      CREATE TABLE exam_assessment_provenance_v14 (
        assessment_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES assessments(id) ON DELETE RESTRICT,
        generation_mode TEXT NOT NULL CHECK (generation_mode IN ('mock', 'live-gemini', 'openai-compatible')),
        confirmed_blueprint_id TEXT NOT NULL COLLATE NOCASE REFERENCES exam_blueprint_confirmations(blueprint_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL
      ) STRICT;

      INSERT INTO exam_assessment_provenance_v14
        SELECT assessment_id, generation_mode, confirmed_blueprint_id, created_at
        FROM exam_assessment_provenance;
      DROP TABLE exam_assessment_provenance;
      ALTER TABLE exam_assessment_provenance_v14 RENAME TO exam_assessment_provenance;

      CREATE INDEX idx_exam_assessment_provenance_blueprint
        ON exam_assessment_provenance (confirmed_blueprint_id, created_at DESC);

      CREATE TRIGGER trg_exam_assessment_provenance_immutable_update
      BEFORE UPDATE ON exam_assessment_provenance
      BEGIN
        SELECT RAISE(ABORT, 'Exam assessment generation provenance records are immutable.');
      END;

      CREATE TRIGGER trg_exam_assessment_provenance_immutable_delete
      BEFORE DELETE ON exam_assessment_provenance
      BEGIN
        SELECT RAISE(ABORT, 'Exam assessment generation provenance records cannot be deleted.');
      END;
    `,
    verify(database) {
      verifyCanonicalSchema(database, 14);
    },
  },
  {
    version: 15,
    sql: `
      CREATE TABLE users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL, password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('educator','admin')),
        disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL, created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX idx_sessions_user ON sessions(user_id);
      CREATE INDEX idx_sessions_expiry ON sessions(expires_at);
      CREATE TABLE courses (
        id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(owner_user_id, code COLLATE NOCASE)
      ) STRICT;
      CREATE TABLE account_erasures (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
      ) STRICT;
      ${v15ContentTables
        .map(
          (table) => `
        ALTER TABLE ${table} ADD COLUMN owner_user_id TEXT REFERENCES users(id);
        ALTER TABLE ${table} ADD COLUMN course_code TEXT;
        ALTER TABLE ${table} ADD COLUMN draft_status TEXT NOT NULL DEFAULT 'draft' CHECK(draft_status IN ('draft','ready'));
        CREATE INDEX idx_${table}_owner ON ${table}(owner_user_id);
        ${
          table === "exam_blueprint_drafts"
            ? ""
            : `
          ALTER TABLE ${table} ADD COLUMN created_at TEXT;
          ALTER TABLE ${table} ADD COLUMN updated_at TEXT;`
        }
      `,
        )
        .join("\n")}
      ALTER TABLE source_documents ADD COLUMN title TEXT;
      ALTER TABLE source_documents ADD COLUMN category TEXT;
      ${[...v15ContentTables, "courses"]
        .map(
          (table) => `
        CREATE TRIGGER trg_${table}_immutable_owner
        BEFORE UPDATE OF owner_user_id ON ${table}
        WHEN OLD.owner_user_id IS NOT NULL AND NEW.owner_user_id IS NOT OLD.owner_user_id
        BEGIN
          SELECT RAISE(ABORT, 'Owner cannot change.');
        END;
      `,
        )
        .join("\n")}

      DROP TRIGGER trg_exam_blueprint_drafts_monotonic_revision;
      CREATE TRIGGER trg_exam_blueprint_drafts_monotonic_revision
      BEFORE UPDATE OF working_draft_payload, review_decisions_payload, revision ON exam_blueprint_drafts
      WHEN NEW.revision != OLD.revision + 1
      BEGIN
        SELECT RAISE(ABORT, 'Exam blueprint draft revision must advance monotonically by 1 on every update.');
      END;
      DROP TRIGGER trg_exam_blueprints_immutable_confirmed;
      CREATE TRIGGER trg_exam_blueprints_immutable_confirmed
      BEFORE UPDATE OF id, payload ON exam_blueprints
      WHEN EXISTS (SELECT 1 FROM exam_blueprint_confirmations WHERE blueprint_id = OLD.id)
      BEGIN
        SELECT RAISE(ABORT, 'Confirmed examination blueprint snapshots are immutable.');
      END;
      DROP TRIGGER trg_exam_blueprint_confirmations_immutable_delete;
      CREATE TRIGGER trg_exam_blueprint_confirmations_immutable_delete
      BEFORE DELETE ON exam_blueprint_confirmations
      WHEN NOT EXISTS (SELECT 1 FROM exam_blueprints b JOIN account_erasures e ON e.user_id=b.owner_user_id WHERE b.id=OLD.blueprint_id)
      BEGIN
        SELECT RAISE(ABORT, 'Exam blueprint confirmation records cannot be deleted.');
      END;
      DROP TRIGGER trg_exam_assessment_provenance_immutable_delete;
      CREATE TRIGGER trg_exam_assessment_provenance_immutable_delete
      BEFORE DELETE ON exam_assessment_provenance
      WHEN NOT EXISTS (SELECT 1 FROM assessments a JOIN account_erasures e ON e.user_id=a.owner_user_id WHERE a.id=OLD.assessment_id)
      BEGIN
        SELECT RAISE(ABORT, 'Exam assessment provenance records cannot be deleted.');
      END;
    `,
    verify(database) {
      verifyCanonicalSchema(database, 15);
    },
  },
  {
    version: 16,
    sql: `
      CREATE TABLE source_understanding (
        source_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES source_documents(id) ON DELETE CASCADE,
        builder_version INTEGER NOT NULL,
        listing TEXT NOT NULL CHECK(json_valid(listing)),
        overview TEXT NOT NULL CHECK(json_valid(overview))
      ) STRICT;
      CREATE TABLE source_passages (
        id INTEGER PRIMARY KEY,
        source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_understanding(source_id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        section_index INTEGER NOT NULL,
        provenance TEXT NOT NULL CHECK(json_valid(provenance)),
        body TEXT NOT NULL,
        heading TEXT NOT NULL,
        topics TEXT NOT NULL,
        UNIQUE(source_id, ordinal)
      ) STRICT;
      CREATE VIRTUAL TABLE source_fts USING fts5(
        body, heading, topics, content='source_passages', content_rowid='id'
      );
      CREATE TRIGGER trg_passage_insert AFTER INSERT ON source_passages BEGIN
        INSERT INTO source_fts(rowid,body,heading,topics) VALUES(NEW.id,NEW.body,NEW.heading,NEW.topics);
      END;
      CREATE TRIGGER trg_passage_delete AFTER DELETE ON source_passages BEGIN
        INSERT INTO source_fts(source_fts,rowid,body,heading,topics) VALUES('delete',OLD.id,OLD.body,OLD.heading,OLD.topics);
      END;
      CREATE TRIGGER trg_passage_update AFTER UPDATE ON source_passages BEGIN
        INSERT INTO source_fts(source_fts,rowid,body,heading,topics) VALUES('delete',OLD.id,OLD.body,OLD.heading,OLD.topics);
        INSERT INTO source_fts(rowid,body,heading,topics) VALUES(NEW.id,NEW.body,NEW.heading,NEW.topics);
      END;
    `,
    verify(database) {
      verifyCanonicalSchema(database, 16);
    },
  },
];

const CORE_PRE_V8_TABLES = [
  "assessments",
  "exam_blueprints",
  "slide_decks",
  "source_documents",
  "source_visual_assets",
  "ai_usage_attempts",
  "ai_monthly_expenditure_policy",
  "ai_usage_fault_reconciliations",
] as const;

const CANONICAL_V12_TABLES = [
  ...CORE_PRE_V8_TABLES,
  "exam_blueprint_drafts",
  "exam_blueprint_confirmations",
  "exam_assessment_provenance",
] as const;

const CRITICAL_SCHEMA_TABLES = new Set<string>(
  CANONICAL_V12_TABLES.filter((table) => table !== "slide_decks"),
);
const schemaObjectRow = z.object({
  type: z.string(),
  name: z.string(),
  tbl_name: z.string(),
  sql: z.string(),
});
type SchemaObject = z.infer<typeof schemaObjectRow>;
const expectedCriticalSchemas = new Map<number | "legacy-module4-v8", SchemaObject[]>();

function normalizeSchemaSql(sql: string): string {
  // Ignore formatting and comments while preserving quoted tokens and token boundaries.
  const tokens = sql.matchAll(
    /(--[^\r\n]*|\/\*[\s\S]*?\*\/)|('[^']*(?:''[^']*)*'|"[^"]*(?:""[^"]*)*"|`[^`]*(?:``[^`]*)*`|\[[^\]]*\])|[A-Za-z_][A-Za-z_0-9$]*|[0-9]+|>=|<=|<>|!=|==|\|\||\S/g,
  );
  return Array.from(tokens, ([token, comment, quoted]) =>
    comment ? "" : (quoted ?? token.toLowerCase()),
  )
    .filter(Boolean)
    .join(" ");
}

function readCriticalSchema(database: DatabaseSync, version: number): SchemaObject[] {
  return database
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
    )
    .all()
    .map((row) => schemaObjectRow.parse(row))
    .filter(
      (object) =>
        CRITICAL_SCHEMA_TABLES.has(object.tbl_name) ||
        (version >= 15 && v15Tables.includes(object.tbl_name)) ||
        (version >= 16 &&
          ["source_understanding", "source_passages", "source_fts"].includes(object.tbl_name)),
    )
    .map((object) => ({ ...object, sql: normalizeSchemaSql(object.sql) }));
}

function verifyCriticalSchema(database: DatabaseSync, version: number, legacy = false): void {
  const key = legacy ? "legacy-module4-v8" : version;
  let expected = expectedCriticalSchemas.get(key);
  if (!expected) {
    // Let SQLite apply ALTER TABLE rewrites to the trusted DDL for this version.
    // Historical DDL is replayed only in this empty reference database.
    using reference = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    for (const migration of migrations.slice(0, legacy ? 7 : version)) {
      reference.exec(migration.sql);
    }
    if (legacy) reference.exec(LEGACY_MODULE_4_V8_SQL);
    expected = readCriticalSchema(reference, version);
    expectedCriticalSchemas.set(key, expected);
  }

  const actual = new Map(
    readCriticalSchema(database, version).map((object) => [object.name, object]),
  );
  const label = legacy ? "legacy Module 4 SQLite v8" : `SQLite v${version}`;
  for (const object of expected) {
    // Pre-upgrade performance indexes do not enforce data integrity.
    if (
      object.type === "index" &&
      !object.sql.startsWith("create unique index ") &&
      !(version >= 15 && (object.tbl_name === "sessions" || object.name.endsWith("_owner")))
    )
      continue;
    const found = actual.get(object.name);
    if (!found) {
      throw new Error(
        `${label} schema verification failed: missing ${object.type} "${object.name}".`,
      );
    }
    if (
      found.type !== object.type ||
      found.tbl_name !== object.tbl_name ||
      found.sql !== object.sql
    ) {
      throw new Error(
        `${label} schema verification failed: inconsistent definition for ${object.type} "${object.name}".`,
      );
    }
  }
}

const CANONICAL_AI_USAGE_ATTEMPT_COLUMNS = [
  "attempt_id",
  "job_id",
  "prospective_source_id",
  "finalized_source_id",
  "region_id",
  "visual_asset_id",
  "owner_process_id",
  "requested_model",
  "returned_model_version",
  "prompt_version",
  "response_schema_version",
  "accounting_month",
  "pricing_version",
  "usd_to_myr_rate",
  "reserved_micro_myr",
  "accounting_state",
  "input_token_count",
  "cached_input_token_count",
  "output_token_count",
  "thinking_token_count",
  "total_token_count",
  "modality_details_json",
  "measured_micro_myr",
  "effective_micro_myr",
  "overage_micro_myr",
  "outcome_category",
  "created_at",
  "dispatched_at",
  "settled_at",
  "authorized_monthly_cap_micro_myr",
  "authorized_document_cap_micro_myr",
  "authorized_max_attempts_per_document",
  "operation_kind",
  "authorized_run_cap_micro_myr",
  "authorized_max_attempts_per_run",
  "authorization_id",
  "authorization_binding_sha256",
  "transport_state",
  "transport_completed_at",
  "transport_recovery_audit_json",
] as const;

const V12_AI_USAGE_OBJECTS: ReadonlyArray<readonly [string, string]> = [
  ["table", "ai_usage_attempts"],
  ["index", "idx_ai_usage_attempts_month_state"],
  ["index", "idx_ai_usage_attempts_prospective_source"],
  ["index", "idx_ai_usage_attempts_job_id"],
  ["index", "idx_ai_usage_attempts_finalized_source"],
  ["index", "idx_ai_usage_attempts_exceptional_outcome"],
  ["index", "idx_ai_usage_attempts_operation_month_state"],
  ["index", "idx_ai_usage_attempts_operation_job_state"],
  ["index", "idx_ai_usage_attempts_overage_halt"],
  ["index", "idx_ai_usage_attempts_authorization_id"],
  ["index", "idx_ai_usage_attempts_active_transport"],
  ["index", "idx_ai_usage_attempts_single_inflight_exam"],
  ["index", "idx_ai_usage_attempts_single_inflight_blueprint"],
  ["index", "idx_ai_usage_attempts_single_inflight_slide"],
  ["index", "idx_ai_usage_attempts_single_inflight_educational"],
  ["index", "idx_ai_usage_attempts_single_use_authorization"],
  ["trigger", "trg_ai_usage_attempts_immutable_authorized_limits"],
  ["trigger", "trg_ai_usage_attempts_immutable_operation_identity"],
  ["trigger", "trg_ai_usage_attempts_immutable_authorization_binding"],
  ["trigger", "trg_ai_usage_attempts_irreversible_dispatch"],
  ["trigger", "trg_ai_usage_attempts_terminal_transport_state"],
];

const V11_DRAFT_OBJECTS: ReadonlyArray<readonly [string, string]> = [
  ["table", "exam_blueprint_drafts"],
  ["index", "idx_exam_blueprint_drafts_updated_at"],
  ["index", "idx_exam_blueprint_drafts_source_document"],
  ["trigger", "trg_exam_blueprint_drafts_immutable_origin"],
  ["trigger", "trg_exam_blueprint_drafts_monotonic_revision"],
];

const V13_PROVENANCE_OBJECTS: ReadonlyArray<readonly [string, string]> = [
  ["table", "exam_assessment_provenance"],
  ["index", "idx_exam_assessment_provenance_blueprint"],
  ["trigger", "trg_exam_assessment_provenance_immutable_update"],
  ["trigger", "trg_exam_assessment_provenance_immutable_delete"],
];

function getTableNames(database: DatabaseSync): Set<string> {
  const rows = database
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
    .all() as Array<{ readonly name?: unknown }>;
  return new Set(rows.map((row) => String(row.name)));
}

function getTableColumns(database: DatabaseSync, tableName: string): Set<string> {
  const rows = database.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    readonly name?: unknown;
  }>;
  return new Set(rows.map((row) => String(row.name)));
}

function getTableSql(database: DatabaseSync, tableName: string): string {
  const row = database
    .prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(tableName) as { readonly sql?: unknown } | undefined;
  return typeof row?.sql === "string" ? row.sql : "";
}

function hasSchemaObject(database: DatabaseSync, objType: string, objName: string): boolean {
  return (
    database
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?")
      .get(objType, objName) !== undefined
  );
}

function ddlAllowsOperationKind(tableSql: string, operationKind: string): boolean {
  const escaped = operationKind.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`operation_kind\\s+in\\s*\\([^)]*'${escaped}'`, "i").test(tableSql);
}

function assertColumnsPresent(
  database: DatabaseSync,
  tableName: string,
  requiredColumns: readonly string[],
  context: string,
): void {
  const columns = getTableColumns(database, tableName);
  for (const col of requiredColumns) {
    if (!columns.has(col)) {
      throw new Error(`${context}: missing required column "${col}" on table "${tableName}".`);
    }
  }
}

function assertTablesPresent(
  tables: ReadonlySet<string>,
  requiredTables: readonly string[],
  context: string,
): void {
  for (const table of requiredTables) {
    if (!tables.has(table)) {
      throw new Error(`${context}: missing required table "${table}".`);
    }
  }
}

function verifyCanonicalSchema(database: DatabaseSync, version: 12 | 13 | 14 | 15 | 16): void {
  verifyCriticalSchema(database, version);
  if (version >= 15 && database.prepare("SELECT 1 FROM account_erasures LIMIT 1").get())
    throw new Error(`SQLite v${version} schema verification failed: unexpected account erasure.`);
  const fkViolations = database.prepare("PRAGMA foreign_key_check").all();
  if (fkViolations.length > 0) {
    throw new Error(
      `SQLite v${version} migration invariant failed: detected ${fkViolations.length} foreign key violation(s).`,
    );
  }
  const integrityRows = database.prepare("PRAGMA integrity_check").all() as Array<{
    readonly integrity_check?: unknown;
  }>;
  if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
    throw new Error(
      `SQLite v${version} migration invariant failed: PRAGMA integrity_check did not return ok.`,
    );
  }

  const tables = getTableNames(database);
  assertTablesPresent(
    tables,
    CANONICAL_V12_TABLES,
    `SQLite v${version} schema verification failed`,
  );

  assertColumnsPresent(
    database,
    "ai_usage_attempts",
    CANONICAL_AI_USAGE_ATTEMPT_COLUMNS,
    `SQLite v${version} schema verification failed`,
  );
  assertColumnsPresent(
    database,
    "exam_blueprint_drafts",
    [
      "id",
      "source_document_id",
      "extraction_mode",
      "original_candidate_payload",
      "working_draft_payload",
      "review_decisions_payload",
      "revision",
      "created_at",
      "updated_at",
    ],
    `SQLite v${version} schema verification failed`,
  );
  assertColumnsPresent(
    database,
    "exam_blueprint_confirmations",
    [
      "blueprint_id",
      "draft_id",
      "draft_revision",
      "source_document_id",
      "original_candidate_id",
      "review_decisions_snapshot",
      "confirmed_at",
    ],
    `SQLite v${version} schema verification failed`,
  );
  assertColumnsPresent(
    database,
    "exam_assessment_provenance",
    ["assessment_id", "generation_mode", "confirmed_blueprint_id", "created_at"],
    `SQLite v${version} schema verification failed`,
  );

  for (const [objType, objName] of [
    ...V12_AI_USAGE_OBJECTS,
    ...V11_DRAFT_OBJECTS,
    ...V13_PROVENANCE_OBJECTS,
  ]) {
    if (!hasSchemaObject(database, objType, objName)) {
      throw new Error(
        `SQLite v${version} migration invariant failed: missing ${objType} "${objName}".`,
      );
    }
  }

  const usageSql = getTableSql(database, "ai_usage_attempts");
  for (const kind of ["vision", "exam-generation", "blueprint-extraction", "slide-generation"]) {
    if (!ddlAllowsOperationKind(usageSql, kind)) {
      throw new Error(
        `SQLite v${version} schema verification failed: ai_usage_attempts DDL does not allow operation_kind "${kind}".`,
      );
    }
  }
  const extractionModes =
    version >= 14 ? "'offline', 'live-gemini', 'openai-compatible'" : "'offline', 'live-gemini'";
  const generationModes =
    version >= 14
      ? "'mock', 'live-gemini', 'openai-compatible'"
      : version === 13
        ? "'mock', 'live-gemini'"
        : "'mock'";
  for (const [table, column, modes] of [
    ["exam_blueprint_drafts", "extraction_mode", extractionModes],
    ["exam_assessment_provenance", "generation_mode", generationModes],
  ] as const) {
    const ddl = getTableSql(database, table).toLowerCase().replace(/\s+/g, " ");
    if (!ddl.includes(`${column} in (${modes})`)) {
      throw new Error(
        `SQLite v${version} schema verification failed: ${table} DDL does not match expected ${column} values.`,
      );
    }
    const invalid = database
      .prepare(`SELECT 1 FROM ${table} WHERE ${column} NOT IN (${modes}) LIMIT 1`)
      .get();
    if (invalid) {
      throw new Error(
        `SQLite v${version} migration invariant failed: unexpected ${column} present in ${table}.`,
      );
    }
  }

  const invalidUsageRows = database
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM ai_usage_attempts
      WHERE operation_kind NOT IN ('vision', 'exam-generation', 'blueprint-extraction', 'slide-generation')
         OR transport_state NOT IN ('not-dispatched', 'active', 'completed', 'recovered-abandoned')
         OR (operation_kind IN ('exam-generation', 'blueprint-extraction', 'slide-generation') AND authorization_id IS NULL)
         OR (operation_kind = 'vision' AND (authorization_id IS NOT NULL OR authorization_binding_sha256 IS NOT NULL))
      `,
    )
    .get() as { readonly count?: unknown };
  if (invalidUsageRows.count !== 0) {
    throw new Error(
      `SQLite v${version} migration invariant failed: unexpected operation_kind, transport lifecycle, or authorization binding state present in ai_usage_attempts.`,
    );
  }
}

type Version8SchemaVariant = "accepted-v8" | "legacy-module4-v8";

function classifyVersion8Schema(database: DatabaseSync): Version8SchemaVariant {
  const tables = getTableNames(database);
  assertTablesPresent(
    tables,
    CORE_PRE_V8_TABLES,
    "Unrecognized SQLite v8 database schema; refusing speculative migration",
  );
  assertColumnsPresent(
    database,
    "ai_usage_attempts",
    CANONICAL_AI_USAGE_ATTEMPT_COLUMNS,
    "Unrecognized SQLite v8 database schema; refusing speculative migration",
  );
  if (tables.has("exam_assessment_provenance")) {
    throw new Error(
      "Unrecognized or inconsistent SQLite v8 database schema: exam_assessment_provenance already exists at user_version = 8.",
    );
  }

  const hasBlueprintDrafts = tables.has("exam_blueprint_drafts");
  const hasBlueprintConfirmations = tables.has("exam_blueprint_confirmations");
  if (hasBlueprintDrafts !== hasBlueprintConfirmations) {
    throw new Error(
      "Unrecognized or inconsistent SQLite v8 database schema: partial blueprint lifecycle tables detected at user_version = 8.",
    );
  }

  const usageSql = getTableSql(database, "ai_usage_attempts");
  const allowsSlideGeneration = ddlAllowsOperationKind(usageSql, "slide-generation");
  const allowsBlueprintExtraction = ddlAllowsOperationKind(usageSql, "blueprint-extraction");
  if (allowsBlueprintExtraction) {
    throw new Error(
      "Unrecognized or inconsistent SQLite v8 database schema: blueprint-extraction DDL already exists at user_version = 8.",
    );
  }

  if (hasBlueprintDrafts && hasBlueprintConfirmations && !allowsSlideGeneration) {
    assertColumnsPresent(
      database,
      "exam_blueprint_drafts",
      [
        "id",
        "source_document_id",
        "extraction_mode",
        "original_candidate_payload",
        "working_draft_payload",
        "review_decisions_payload",
        "revision",
        "created_at",
        "updated_at",
      ],
      "Unrecognized accepted SQLite v8 database schema",
    );
    assertColumnsPresent(
      database,
      "exam_blueprint_confirmations",
      [
        "blueprint_id",
        "draft_id",
        "draft_revision",
        "source_document_id",
        "original_candidate_id",
        "review_decisions_snapshot",
        "confirmed_at",
      ],
      "Unrecognized accepted SQLite v8 database schema",
    );
    const unexpectedRows = database
      .prepare(
        "SELECT COUNT(*) AS count FROM ai_usage_attempts WHERE operation_kind NOT IN ('vision', 'exam-generation')",
      )
      .get() as { readonly count?: unknown };
    if (unexpectedRows.count !== 0) {
      throw new Error(
        "Unrecognized or inconsistent SQLite v8 database schema: unexpected operation_kind rows in accepted foundation v8 database.",
      );
    }
    return "accepted-v8";
  }

  if (!hasBlueprintDrafts && !hasBlueprintConfirmations && allowsSlideGeneration) {
    const legacyV8ExpectedObjects: ReadonlyArray<readonly [string, string]> = [
      ["index", "idx_ai_usage_attempts_operation_month_state"],
      ["index", "idx_ai_usage_attempts_operation_job_state"],
      ["index", "idx_ai_usage_attempts_single_inflight_exam"],
      ["index", "idx_ai_usage_attempts_single_use_authorization"],
      ["index", "idx_ai_usage_attempts_active_transport"],
      ["trigger", "trg_ai_usage_attempts_immutable_authorized_limits"],
      ["trigger", "trg_ai_usage_attempts_immutable_operation_identity"],
      ["trigger", "trg_ai_usage_attempts_immutable_authorization_binding"],
      ["trigger", "trg_ai_usage_attempts_irreversible_dispatch"],
      ["trigger", "trg_ai_usage_attempts_terminal_transport_state"],
    ];
    for (const [objType, objName] of legacyV8ExpectedObjects) {
      if (!hasSchemaObject(database, objType, objName)) {
        throw new Error(
          `Unrecognized or inconsistent legacy Module 4 SQLite v8 database schema: missing ${objType} "${objName}".`,
        );
      }
    }
    const unexpectedRows = database
      .prepare(
        "SELECT COUNT(*) AS count FROM ai_usage_attempts WHERE operation_kind NOT IN ('vision', 'exam-generation', 'slide-generation')",
      )
      .get() as { readonly count?: unknown };
    if (unexpectedRows.count !== 0) {
      throw new Error(
        "Unrecognized or inconsistent legacy Module 4 SQLite v8 database schema: unexpected operation_kind rows present.",
      );
    }
    return "legacy-module4-v8";
  }

  throw new Error(
    "Unrecognized or inconsistent SQLite v8 database schema; refusing speculative migration.",
  );
}

function verifyPreMigrationSchema(database: DatabaseSync, version: number): void {
  if (version === 0) {
    return;
  }
  const tables = getTableNames(database);
  const context = `Unrecognized or inconsistent SQLite v${version} database schema`;

  if (version >= 1 && version <= 6) {
    assertTablesPresent(
      tables,
      ["assessments", "exam_blueprints", "slide_decks", "source_documents"],
      context,
    );
    if (version >= 2) assertTablesPresent(tables, ["source_visual_assets"], context);
    if (version >= 3) assertTablesPresent(tables, ["ai_usage_attempts"], context);
    if (version >= 4) assertTablesPresent(tables, ["ai_usage_fault_reconciliations"], context);
    if (version >= 6) assertTablesPresent(tables, ["ai_monthly_expenditure_policy"], context);
    for (const futureTable of [
      "exam_blueprint_drafts",
      "exam_blueprint_confirmations",
      "exam_assessment_provenance",
    ]) {
      if (tables.has(futureTable)) {
        throw new Error(`${context}: unexpected future table "${futureTable}" present.`);
      }
    }
    return;
  }

  if (version === 7) {
    assertTablesPresent(tables, CORE_PRE_V8_TABLES, context);
    assertColumnsPresent(
      database,
      "ai_usage_attempts",
      CANONICAL_AI_USAGE_ATTEMPT_COLUMNS,
      context,
    );
    for (const futureTable of [
      "exam_blueprint_drafts",
      "exam_blueprint_confirmations",
      "exam_assessment_provenance",
    ]) {
      if (tables.has(futureTable)) {
        throw new Error(`${context}: unexpected future table "${futureTable}" present.`);
      }
    }
    const usageSql = getTableSql(database, "ai_usage_attempts");
    if (
      ddlAllowsOperationKind(usageSql, "slide-generation") ||
      ddlAllowsOperationKind(usageSql, "blueprint-extraction")
    ) {
      throw new Error(`${context}: unexpected v8+ operation_kind DDL present at user_version = 7.`);
    }
    return;
  }

  if (version === 9) {
    assertTablesPresent(tables, CANONICAL_V12_TABLES, context);
    assertColumnsPresent(
      database,
      "ai_usage_attempts",
      CANONICAL_AI_USAGE_ATTEMPT_COLUMNS,
      context,
    );
    const usageSql = getTableSql(database, "ai_usage_attempts");
    if (
      ddlAllowsOperationKind(usageSql, "slide-generation") ||
      ddlAllowsOperationKind(usageSql, "blueprint-extraction")
    ) {
      throw new Error(
        `${context}: unexpected v10+ operation_kind DDL present at user_version = 9.`,
      );
    }
    return;
  }

  if (version === 10) {
    assertTablesPresent(tables, CANONICAL_V12_TABLES, context);
    assertColumnsPresent(
      database,
      "ai_usage_attempts",
      CANONICAL_AI_USAGE_ATTEMPT_COLUMNS,
      context,
    );
    const usageSql = getTableSql(database, "ai_usage_attempts");
    if (
      !ddlAllowsOperationKind(usageSql, "blueprint-extraction") ||
      ddlAllowsOperationKind(usageSql, "slide-generation")
    ) {
      throw new Error(
        `${context}: ai_usage_attempts DDL does not match canonical SQLite v10 expectations.`,
      );
    }
    return;
  }

  if (version === 11) {
    assertTablesPresent(tables, CANONICAL_V12_TABLES, context);
    assertColumnsPresent(
      database,
      "ai_usage_attempts",
      CANONICAL_AI_USAGE_ATTEMPT_COLUMNS,
      context,
    );
    const usageSql = getTableSql(database, "ai_usage_attempts");
    if (
      !ddlAllowsOperationKind(usageSql, "blueprint-extraction") ||
      ddlAllowsOperationKind(usageSql, "slide-generation")
    ) {
      throw new Error(
        `${context}: ai_usage_attempts DDL does not match canonical SQLite v11 expectations.`,
      );
    }
    const draftsSql = getTableSql(database, "exam_blueprint_drafts");
    if (!/extraction_mode\s+in\s*\([^)]*'live-gemini'/i.test(draftsSql)) {
      throw new Error(
        `${context}: exam_blueprint_drafts DDL does not match canonical SQLite v11 expectations.`,
      );
    }
    return;
  }

  if (version === 12 || version === 13 || version === 14 || version === 15 || version === 16) {
    verifyCanonicalSchema(database, version);
  }
}

export const CURRENT_DATABASE_SCHEMA_VERSION = migrations.length;

/** Read-only view of canonical migration steps for migration-matrix verification tests. */
export const DATABASE_MIGRATIONS: readonly {
  readonly version: number;
  readonly sql: string;
  readonly requiresForeignKeysOff?: boolean;
}[] = migrations.map(({ version, sql, requiresForeignKeysOff }) => ({
  version,
  sql,
  ...(requiresForeignKeysOff === true ? { requiresForeignKeysOff: true } : {}),
}));

const versionRow = z.object({ user_version: z.number().int().nonnegative() });
const foreignKeysRow = z.object({ foreign_keys: z.number().int() });

export function migrate(database: DatabaseSync): void {
  const { user_version: initialVersion } = versionRow.parse(
    database.prepare("PRAGMA user_version").get(),
  );
  if (initialVersion > migrations.length) {
    throw new Error("The local database was created by a newer version of PaperForge.");
  }

  const fkBefore = foreignKeysRow.parse(database.prepare("PRAGMA foreign_keys").get()).foreign_keys;
  const needsForeignKeysOff =
    fkBefore !== 0 &&
    migrations.slice(initialVersion).some((migration) => migration.requiresForeignKeysOff === true);

  if (needsForeignKeysOff) {
    // SQLite ignores PRAGMA foreign_keys changes inside a transaction; toggle outside
    // BEGIN IMMEDIATE for parent-table rebuilds and verify PRAGMA foreign_key_check before COMMIT.
    database.exec("PRAGMA foreign_keys = OFF");
  }

  try {
    database.exec("BEGIN IMMEDIATE");
    try {
      const { user_version: version } = versionRow.parse(
        database.prepare("PRAGMA user_version").get(),
      );
      if (version > migrations.length) {
        throw new Error("The local database was created by a newer version of PaperForge.");
      }
      let pendingMigrations: readonly DatabaseMigration[];
      if (version === 8) {
        const v8Variant = classifyVersion8Schema(database);
        verifyCriticalSchema(database, version, v8Variant === "legacy-module4-v8");
        if (v8Variant === "legacy-module4-v8") {
          // Legacy Module 4 v8 carries slide-generation accounting without blueprint lifecycle
          // or provenance tables. Apply canonical v8, v9, v11 and later (skipping v10 whose
          // narrower CHECK excludes 'slide-generation') inside one atomic transaction.
          pendingMigrations = [migrations[7]!, migrations[8]!, ...migrations.slice(10)];
        } else {
          pendingMigrations = migrations.slice(8);
        }
      } else {
        verifyPreMigrationSchema(database, version);
        if (version > 0 && version < CURRENT_DATABASE_SCHEMA_VERSION) {
          verifyCriticalSchema(database, version);
        }
        pendingMigrations = migrations.slice(version);
      }
      for (const migration of pendingMigrations) {
        database.exec(migration.sql);
        migration.verify?.(database);
        database.exec(`PRAGMA user_version = ${migration.version}`);
      }
      rebuildUnderstanding(database);
      database.exec("INSERT INTO source_fts(source_fts,rank) VALUES('integrity-check',1)");
      database.exec("COMMIT");
    } catch (error) {
      if (database.isTransaction) {
        database.exec("ROLLBACK");
      }
      throw error;
    }
  } finally {
    if (needsForeignKeysOff) {
      database.exec("PRAGMA foreign_keys = ON");
    }
  }
}
