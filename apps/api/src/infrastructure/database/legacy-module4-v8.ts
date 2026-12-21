/**
 * Exact committed legacy Module 4 SQLite v8 migration SQL from commit
 * 266b15e03188359b3bcf075908fb4268b21849d2 (`ivan` / PR #13).
 * Used to verify historical schema definitions in an isolated in-memory database.
 */
export const LEGACY_MODULE_4_V8_SQL = `
  DROP INDEX idx_ai_usage_attempts_operation_month_state;
  DROP INDEX idx_ai_usage_attempts_operation_job_state;
  DROP INDEX idx_ai_usage_attempts_single_inflight_exam;
  DROP INDEX idx_ai_usage_attempts_single_use_authorization;
  DROP INDEX idx_ai_usage_attempts_active_transport;
  DROP TRIGGER trg_ai_usage_attempts_immutable_operation_identity;
  ALTER TABLE ai_usage_attempts DROP CONSTRAINT chk_ai_usage_operation_invariants;
  ALTER TABLE ai_usage_attempts DROP CONSTRAINT chk_ai_usage_v7_lifecycle_and_auth;
  ALTER TABLE ai_usage_attempts RENAME COLUMN operation_kind TO old_operation_kind;
  ALTER TABLE ai_usage_attempts ADD COLUMN operation_kind TEXT NOT NULL DEFAULT 'vision'
    CHECK (operation_kind IN ('vision', 'exam-generation', 'slide-generation'));
  UPDATE ai_usage_attempts SET operation_kind = old_operation_kind;
  ALTER TABLE ai_usage_attempts DROP COLUMN old_operation_kind;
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
        operation_kind IN ('exam-generation', 'slide-generation')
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
          operation_kind IN ('exam-generation', 'slide-generation')
          AND authorization_id IS NOT NULL
        )
      )
    );
  CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_exam
    ON ai_usage_attempts ((1))
    WHERE operation_kind IN ('exam-generation', 'slide-generation')
      AND (accounting_state = 'reserved' OR transport_state = 'active');
  CREATE UNIQUE INDEX idx_ai_usage_attempts_single_use_authorization
    ON ai_usage_attempts (authorization_id)
    WHERE operation_kind IN ('exam-generation', 'slide-generation')
      AND authorization_id IS NOT NULL
      AND accounting_state != 'confirmed-not-dispatched';
  CREATE INDEX idx_ai_usage_attempts_active_transport
    ON ai_usage_attempts (operation_kind, transport_state)
    WHERE transport_state = 'active';
`;
