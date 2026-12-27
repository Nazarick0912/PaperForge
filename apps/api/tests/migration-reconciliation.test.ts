import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  openLocalPersistence,
} from "../src/infrastructure/database/index.js";
import { LEGACY_MODULE_4_V8_SQL } from "../src/infrastructure/database/legacy-module4-v8.js";
import { DATABASE_MIGRATIONS, migrate } from "../src/infrastructure/database/migrations.js";
import { openPrivateStorage } from "../src/infrastructure/storage/index.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { applyCanonicalUpTo } from "./helpers/database-migrations.js";

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function makePng(width: number, height: number): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#2255aa";
  ctx.fillRect(0, 0, width, height);
  return canvas.toBuffer("image/png");
}

function buildLegacyModule4V8Database(databasePath: string): void {
  const db = new DatabaseSync(databasePath);
  try {
    applyCanonicalUpTo(db, 7);
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(LEGACY_MODULE_4_V8_SQL);
      db.exec("PRAGMA user_version = 8");
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

function normalizeSql(sql: string | null): string {
  return (sql ?? "").replace(/\s+/g, " ").trim();
}

function captureCanonicalSchemaSignature(databasePath: string) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const userVersion = (
      db.prepare("PRAGMA user_version").get() as { readonly user_version: number }
    ).user_version;
    const fkCheck = db.prepare("PRAGMA foreign_key_check").all();
    const integrity = db.prepare("PRAGMA integrity_check").all();
    const objects = (
      db
        .prepare(
          `
          SELECT type, name, tbl_name, sql
          FROM sqlite_schema
          WHERE name NOT LIKE 'sqlite_%'
          ORDER BY type ASC, name ASC
          `,
        )
        .all() as Array<{
        readonly type: string;
        readonly name: string;
        readonly tbl_name: string;
        readonly sql: string | null;
      }>
    ).map((row) => ({
      type: row.type,
      name: row.name,
      table: row.tbl_name,
      sql: normalizeSql(row.sql),
    }));

    const tableNames = objects.filter((o) => o.type === "table").map((o) => o.name);
    const columnsByTable: Record<
      string,
      readonly { name: string; type: string; notnull: number }[]
    > = {};
    for (const table of tableNames) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
        readonly name: string;
        readonly type: string;
        readonly notnull: number;
      }>;
      columnsByTable[table] = cols.map((c) => ({
        name: c.name,
        type: c.type,
        notnull: c.notnull,
      }));
    }

    return {
      userVersion,
      fkCheck,
      integrity,
      objects,
      columnsByTable,
    };
  } finally {
    db.close();
  }
}

let roots: string[] = [];

function createTempRoot(label: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `paperforge-mig-${label}-`));
  roots.push(dir);
  return dir;
}

beforeEach(() => {
  roots = [];
});

afterEach(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("INT-008 & INT-009: SQLite v16 migration reconciliation matrix", () => {
  let canonicalBaseline: ReturnType<typeof captureCanonicalSchemaSignature>;

  beforeAll(() => {
    const freshRoot = mkdtempSync(path.join(tmpdir(), "paperforge-mig-fresh-"));
    try {
      openLocalPersistence(freshRoot).close();
      canonicalBaseline = captureCanonicalSchemaSignature(
        openPrivateStorage(freshRoot).databasePath,
      );
    } finally {
      rmSync(freshRoot, { recursive: true, force: true });
    }
  });

  it("converges fresh DB onto the exact canonical v16 schema", () => {
    expect(CURRENT_DATABASE_SCHEMA_VERSION).toBe(16);
    expect(canonicalBaseline.userVersion).toBe(16);
    expect(canonicalBaseline.fkCheck).toEqual([]);
    expect(canonicalBaseline.integrity).toEqual([{ integrity_check: "ok" }]);
    expect(Object.keys(canonicalBaseline.columnsByTable).sort()).toEqual([
      "account_erasures",
      "ai_monthly_expenditure_policy",
      "ai_usage_attempts",
      "ai_usage_fault_reconciliations",
      "assessments",
      "courses",
      "exam_assessment_provenance",
      "exam_blueprint_confirmations",
      "exam_blueprint_drafts",
      "exam_blueprints",
      "sessions",
      "slide_decks",
      "source_documents",
      "source_fts",
      "source_fts_config",
      "source_fts_data",
      "source_fts_docsize",
      "source_fts_idx",
      "source_passages",
      "source_understanding",
      "source_visual_assets",
      "users",
    ]);
  });

  it.each([7, 8, 9, 10, 11, 12, 13, 14, 15])(
    "converges canonical v%i onto the exact fresh DB v16 schema",
    (startVersion) => {
      const dir = createTempRoot(`v${startVersion}`);
      const { databasePath } = openPrivateStorage(dir);
      const fixtures = createServiceFixtures();
      const draftId = randomUUID();
      const confirmedBpId = randomUUID();
      const provExamId = randomUUID();
      const extractionMode = startVersion >= 11 ? "live-gemini" : "offline";
      const generationMode = startVersion === 13 ? "live-gemini" : "mock";
      const seedDb = new DatabaseSync(databasePath);
      try {
        applyCanonicalUpTo(seedDb, startVersion);
        seedDb.exec("BEGIN IMMEDIATE");
        seedDb
          .prepare(
            "INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, NULL)",
          )
          .run(fixtures.sources.instructional.id, JSON.stringify(fixtures.sources.instructional));
        seedDb
          .prepare("INSERT INTO exam_blueprints (id, payload) VALUES (?, ?)")
          .run(fixtures.exam.blueprint.id, JSON.stringify(fixtures.exam.blueprint));
        seedDb
          .prepare("INSERT INTO assessments (id, payload) VALUES (?, ?)")
          .run(fixtures.exam.assessment.id, JSON.stringify(fixtures.exam.assessment));
        seedDb
          .prepare("INSERT INTO slide_decks (id, payload) VALUES (?, ?)")
          .run(fixtures.slides.deck.id, JSON.stringify(fixtures.slides.deck));

        if (startVersion >= 8) {
          const confirmedBp = { ...fixtures.exam.blueprint, id: confirmedBpId };
          seedDb
            .prepare("INSERT INTO exam_blueprints (id, payload) VALUES (?, ?)")
            .run(confirmedBpId, JSON.stringify(confirmedBp));
          seedDb
            .prepare(
              `INSERT INTO exam_blueprint_drafts (
                id, source_document_id, extraction_mode, original_candidate_payload,
                working_draft_payload, review_decisions_payload, revision, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, '[]', 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
            )
            .run(
              draftId,
              fixtures.sources.instructional.id,
              extractionMode,
              JSON.stringify(fixtures.exam.candidate),
              JSON.stringify({
                id: draftId,
                title: `Draft v${startVersion}`,
                structuralSourceReferences: [{ documentId: fixtures.sources.instructional.id }],
                sections: [],
              }),
            );
          seedDb
            .prepare(
              `INSERT INTO exam_blueprint_confirmations (
                blueprint_id, draft_id, draft_revision, source_document_id,
                original_candidate_id, review_decisions_snapshot, confirmed_at
              ) VALUES (?, ?, 1, ?, ?, '[]', '2026-12-20T00:01:00.000Z')`,
            )
            .run(
              confirmedBpId,
              draftId,
              fixtures.sources.instructional.id,
              fixtures.exam.candidate.id,
            );

          if (startVersion >= 9) {
            const provExam = {
              ...fixtures.exam.assessment,
              id: provExamId,
              blueprintId: confirmedBpId,
            };
            seedDb
              .prepare("INSERT INTO assessments (id, payload) VALUES (?, ?)")
              .run(provExamId, JSON.stringify(provExam));
            seedDb
              .prepare(
                `INSERT INTO exam_assessment_provenance (
                  assessment_id, generation_mode, confirmed_blueprint_id, created_at
                ) VALUES (?, ?, ?, '2026-12-20T00:02:00.000Z')`,
              )
              .run(provExamId, generationMode, confirmedBpId);
          }

          if (startVersion >= 10) {
            seedDb
              .prepare(
                `INSERT INTO ai_usage_attempts (
                  attempt_id, job_id, owner_process_id, requested_model, returned_model_version,
                  prompt_version, response_schema_version, accounting_month, pricing_version,
                  usd_to_myr_rate, reserved_micro_myr, accounting_state, input_token_count,
                  cached_input_token_count, output_token_count, thinking_token_count,
                  total_token_count, measured_micro_myr, effective_micro_myr, overage_micro_myr,
                  outcome_category, created_at, dispatched_at, settled_at,
                  authorized_monthly_cap_micro_myr, operation_kind, authorized_run_cap_micro_myr,
                  authorized_max_attempts_per_run, authorization_id, authorization_binding_sha256,
                  transport_state, transport_completed_at
                ) VALUES (
                  ?, ?, 'pid-seed', 'gemini-4-hydrogen', 'gemini-4-hydrogen',
                  'bp-p1', 'bp-s1', '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06',
                  4.5, 500000, 'measured', 500, 0, 200, 50, 750, 25000, 25000, 0,
                  'provider-response-received', '2026-12-20T00:05:00.000Z',
                  '2026-12-20T00:05:01.000Z', '2026-12-20T00:05:02.000Z',
                  25000000, 'blueprint-extraction', 8000000, 1, ?, ?, 'completed',
                  '2026-12-20T00:05:02.000Z'
                )`,
              )
              .run(
                randomUUID(),
                randomUUID(),
                randomUUID(),
                sha256Hex(`bp-binding-v${startVersion}`),
              );
          }
        }
        if (startVersion === 14) {
          seedDb.exec("UPDATE exam_blueprint_drafts SET revision=revision+1");
          seedDb
            .prepare("INSERT INTO source_visual_assets VALUES(?,?,?)")
            .run(randomUUID(), fixtures.sources.instructional.id, randomUUID());
          seedDb.exec(
            "INSERT INTO ai_monthly_expenditure_policy VALUES('2026-12',25000000,'2026-12-20T00:00:00.000Z')",
          );
          seedDb.exec(
            "INSERT INTO ai_usage_fault_reconciliations SELECT attempt_id,'operator','record','verified',25000,0,'2026-12-20T00:00:00.000Z' FROM ai_usage_attempts",
          );
        }
        seedDb.exec("COMMIT");
      } finally {
        seedDb.close();
      }

      const upgraded = openLocalPersistence(dir);
      if (startVersion === 14) {
        using db = new DatabaseSync(databasePath);
        const admin = { email: "admin@example.test", passwordHash: "unused", reset: false };
        const id = upgraded.repositories.users.seed(admin);
        expect(upgraded.repositories.users.seed(admin)).toBe(id);
        expect(
          db.prepare("SELECT revision,owner_user_id FROM exam_blueprint_drafts").get(),
        ).toEqual({ revision: 2, owner_user_id: id });
        expect(
          db
            .prepare(
              "SELECT owner_user_id FROM exam_blueprints WHERE id IN (SELECT blueprint_id FROM exam_blueprint_confirmations)",
            )
            .get(),
        ).toEqual({ owner_user_id: id });
        for (const table of [
          "source_visual_assets",
          "ai_monthly_expenditure_policy",
          "ai_usage_fault_reconciliations",
        ])
          expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 1 });
      }
      try {
        expect(
          upgraded.repositories.sources.get(fixtures.sources.instructional.id)?.document,
        ).toEqual(fixtures.sources.instructional);
        expect(upgraded.repositories.blueprints.get(fixtures.exam.blueprint.id)).toEqual(
          fixtures.exam.blueprint,
        );
        expect(upgraded.repositories.assessments.get(fixtures.exam.assessment.id)).toEqual(
          fixtures.exam.assessment,
        );
        expect(upgraded.repositories.slideDecks.get(fixtures.slides.deck.id)).toEqual(
          fixtures.slides.deck,
        );
        if (startVersion >= 10) {
          expect(
            upgraded.usageLedger.listForOperationAndMonth("blueprint-extraction", "2026-12"),
          ).toHaveLength(1);
        }
      } finally {
        upgraded.close();
      }

      expect(captureCanonicalSchemaSignature(databasePath)).toStrictEqual(canonicalBaseline);

      if (startVersion >= 8) {
        using db = new DatabaseSync(databasePath);
        expect(
          db
            .prepare(
              `SELECT d.extraction_mode, c.blueprint_id, c.source_document_id,
                      p.assessment_id, p.generation_mode
                 FROM exam_blueprint_drafts d
                 JOIN exam_blueprint_confirmations c ON c.draft_id = d.id
                 LEFT JOIN exam_assessment_provenance p ON p.confirmed_blueprint_id = c.blueprint_id
                WHERE d.id = ?`,
            )
            .all(draftId),
        ).toEqual([
          {
            extraction_mode: extractionMode,
            blueprint_id: confirmedBpId,
            source_document_id: fixtures.sources.instructional.id,
            assessment_id: startVersion >= 9 ? provExamId : null,
            generation_mode: startVersion >= 9 ? generationMode : null,
          },
        ]);
        if (startVersion >= 12) {
          expect(() =>
            db.exec("UPDATE exam_assessment_provenance SET generation_mode='openai-compatible'"),
          ).toThrow(/immutable/i);
        }
      }
      // Idempotent reopen of already-upgraded v16 database
      const reopened = openLocalPersistence(dir);
      try {
        expect(reopened.repositories.slideDecks.get(fixtures.slides.deck.id)).toEqual(
          fixtures.slides.deck,
        );
      } finally {
        reopened.close();
      }
      expect(captureCanonicalSchemaSignature(databasePath)).toStrictEqual(canonicalBaseline);
    },
  );

  it("converges legacy Module 4 v8 with application data onto the exact fresh DB v16 schema", () => {
    const legacyAppRoot = createTempRoot("legacy-m4-v8-app");
    const legacyAppStorage = openPrivateStorage(legacyAppRoot);
    buildLegacyModule4V8Database(legacyAppStorage.databasePath);
    const appFixtures = createServiceFixtures();
    const pngBytes = makePng(80, 60);
    const pdfKey = legacyAppStorage.sources.write(Buffer.from("%PDF-1.7 legacy m4"));
    const visualKey = legacyAppStorage.sourceVisuals.write(pngBytes);
    const visualAssetId = randomUUID();
    const seedAppDb = new DatabaseSync(legacyAppStorage.databasePath);
    try {
      seedAppDb.exec("PRAGMA foreign_keys = ON");
      seedAppDb.exec("BEGIN IMMEDIATE");
      seedAppDb
        .prepare("INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, ?)")
        .run(
          appFixtures.sources.instructional.id,
          JSON.stringify(appFixtures.sources.instructional),
          pdfKey,
        );
      seedAppDb
        .prepare(
          "INSERT INTO source_visual_assets (asset_id, source_id, storage_key) VALUES (?, ?, ?)",
        )
        .run(visualAssetId, appFixtures.sources.instructional.id, visualKey);
      seedAppDb
        .prepare("INSERT INTO slide_decks (id, payload) VALUES (?, ?)")
        .run(appFixtures.slides.deck.id, JSON.stringify(appFixtures.slides.deck));
      seedAppDb
        .prepare("INSERT INTO assessments (id, payload) VALUES (?, ?)")
        .run(appFixtures.quiz.assessment.id, JSON.stringify(appFixtures.quiz.assessment));
      seedAppDb
        .prepare("INSERT INTO exam_blueprints (id, payload) VALUES (?, ?)")
        .run(appFixtures.exam.blueprint.id, JSON.stringify(appFixtures.exam.blueprint));
      seedAppDb.exec("COMMIT");
    } finally {
      seedAppDb.close();
    }

    const upgradedApp = openLocalPersistence(legacyAppRoot);
    try {
      expect(
        upgradedApp.repositories.sources.get(appFixtures.sources.instructional.id),
      ).toStrictEqual({
        document: appFixtures.sources.instructional,
        originalFileKey: pdfKey,
      });
      expect(
        upgradedApp.repositories.sources.getVisualAssets(appFixtures.sources.instructional.id),
      ).toEqual([{ assetId: visualAssetId, storageKey: visualKey }]);
      expect(upgradedApp.repositories.slideDecks.get(appFixtures.slides.deck.id)).toEqual(
        appFixtures.slides.deck,
      );
      expect(upgradedApp.repositories.assessments.get(appFixtures.quiz.assessment.id)).toEqual(
        appFixtures.quiz.assessment,
      );
      expect(upgradedApp.repositories.blueprints.get(appFixtures.exam.blueprint.id)).toEqual(
        appFixtures.exam.blueprint,
      );
      // Newly installed blueprint lifecycle & provenance capabilities work immediately on upgraded DB
      const draftId = randomUUID();
      const draft = upgradedApp.repositories.examBlueprintLifecycle.createDraft({
        id: draftId,
        sourceDocumentId: appFixtures.sources.instructional.id,
        extractionMode: "live-gemini",
        originalCandidate: { ...appFixtures.exam.candidate, id: draftId },
        workingDraft: {
          id: draftId,
          title: "Post-upgrade draft",
          structuralSourceReferences: [{ documentId: appFixtures.sources.instructional.id }],
          sections: [],
        },
        reviewDecisions: [],
        nowIso: "2026-12-22T01:00:00.000Z",
      });
      expect(draft.extractionMode).toBe("live-gemini");
    } finally {
      upgradedApp.close();
    }

    expect(captureCanonicalSchemaSignature(legacyAppStorage.databasePath)).toStrictEqual(
      canonicalBaseline,
    );
  });

  it("migrates legacy Module 4 v8 with historical slide-generation, vision, and exam accounting records losslessly without reinterpretation (fixture #8)", () => {
    const dir = createTempRoot("legacy-m4-v8-accounting");
    const { databasePath } = openPrivateStorage(dir);
    buildLegacyModule4V8Database(databasePath);

    const fixtures = createServiceFixtures();
    const sourceId = fixtures.sources.instructional.id;
    const visionAttemptId = randomUUID();
    const visionJobId = randomUUID();
    const visualAssetId = randomUUID();
    const examAttemptId = randomUUID();
    const examRunId = randomUUID();
    const examAuthId = randomUUID();
    const slideMeasuredAttemptId = randomUUID();
    const slideMeasuredRunId = randomUUID();
    const slideMeasuredAuthId = randomUUID();
    const slideUnknownAttemptId = randomUUID();
    const slideUnknownRunId = randomUUID();
    const slideUnknownAuthId = randomUUID();
    const slideCancelledAttemptId = randomUUID();
    const slideCancelledRunId = randomUUID();
    const slideCancelledAuthId = randomUUID();

    const db = new DatabaseSync(databasePath);
    try {
      db.exec("PRAGMA foreign_keys = ON");
      db.prepare(
        "INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, NULL)",
      ).run(sourceId, JSON.stringify(fixtures.sources.instructional));
      db.prepare(
        "INSERT INTO ai_monthly_expenditure_policy (accounting_month, authorized_monthly_cap_micro_myr, updated_at) VALUES (?, ?, ?)",
      ).run("2026-12", 20_000_000, "2026-12-20T00:00:00.000Z");

      // Vision reconciled fault (exercises FK on ai_usage_fault_reconciliations during rebuild)
      db.prepare(
        `INSERT INTO ai_usage_attempts (
          attempt_id, job_id, prospective_source_id, finalized_source_id, region_id, visual_asset_id,
          owner_process_id, requested_model, returned_model_version, prompt_version, response_schema_version,
          accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr, accounting_state,
          effective_micro_myr, overage_micro_myr, outcome_category, created_at, dispatched_at, settled_at,
          authorized_monthly_cap_micro_myr, authorized_document_cap_micro_myr, authorized_max_attempts_per_document,
          operation_kind, transport_state, transport_completed_at
        ) VALUES (?, ?, ?, ?, 'p1-r1', ?, 'pid-m4', 'gemini-4-hydrogen', NULL, 'vision-v2', 'resp-v2',
          '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 4.5, 80000, 'unknown-potentially-chargeable',
          80000, 0, 'unrepresentable-usage', '2026-12-20T01:00:00.000Z', '2026-12-20T01:00:01.000Z',
          '2026-12-20T01:00:02.000Z', 20000000, 2000000, 20, 'vision', 'completed', '2026-12-20T01:00:02.000Z')`,
      ).run(visionAttemptId, visionJobId, sourceId, sourceId, visualAssetId);
      db.prepare(
        `INSERT INTO ai_usage_fault_reconciliations (
          attempt_id, operator_id, billing_evidence_ref, reconciliation_note,
          verified_micro_myr, adjustment_micro_myr, reconciled_at
        ) VALUES (?, 'op-audit', 'INV-2026-12-09', 'Exact provider charge confirmed.', 15000, -65000, '2026-12-20T01:10:00.000Z')`,
      ).run(visionAttemptId);

      // Exam-generation measured attempt (40,000 micro-MYR)
      db.prepare(
        `INSERT INTO ai_usage_attempts (
          attempt_id, job_id, owner_process_id, requested_model, returned_model_version, prompt_version,
          response_schema_version, accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr,
          accounting_state, input_token_count, cached_input_token_count, output_token_count,
          thinking_token_count, total_token_count, measured_micro_myr, effective_micro_myr, overage_micro_myr,
          outcome_category, created_at, dispatched_at, settled_at, authorized_monthly_cap_micro_myr,
          operation_kind, authorized_run_cap_micro_myr, authorized_max_attempts_per_run,
          authorization_id, authorization_binding_sha256, transport_state, transport_completed_at
        ) VALUES (?, ?, 'pid-m4', 'gemini-4-hydrogen', 'gemini-4-hydrogen', 'exam-p1', 'exam-s1',
          '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 4.5, 500000, 'measured',
          1000, 0, 500, 100, 1600, 40000, 40000, 0, 'provider-response-received',
          '2026-12-20T02:00:00.000Z', '2026-12-20T02:00:01.000Z', '2026-12-20T02:00:05.000Z',
          20000000, 'exam-generation', 8000000, 1, ?, ?, 'completed', '2026-12-20T02:00:05.000Z')`,
      ).run(examAttemptId, examRunId, examAuthId, sha256Hex("exam-auth-1"));

      // Historical slide-generation measured attempt (125,000 micro-MYR)
      db.prepare(
        `INSERT INTO ai_usage_attempts (
          attempt_id, job_id, owner_process_id, requested_model, returned_model_version, prompt_version,
          response_schema_version, accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr,
          accounting_state, input_token_count, cached_input_token_count, output_token_count,
          thinking_token_count, total_token_count, measured_micro_myr, effective_micro_myr, overage_micro_myr,
          outcome_category, created_at, dispatched_at, settled_at, authorized_monthly_cap_micro_myr,
          operation_kind, authorized_run_cap_micro_myr, authorized_max_attempts_per_run,
          authorization_id, authorization_binding_sha256, transport_state, transport_completed_at
        ) VALUES (?, ?, 'pid-m4', 'gemini-4-hydrogen', 'gemini-4-hydrogen', 'slide-p1', 'slide-s1',
          '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 4.5, 7000000, 'measured',
          2400, 0, 1100, 300, 3800, 125000, 125000, 0, 'provider-response-received',
          '2026-12-20T03:00:00.000Z', '2026-12-20T03:00:01.000Z', '2026-12-20T03:00:06.000Z',
          20000000, 'slide-generation', 8000000, 1, ?, ?, 'completed', '2026-12-20T03:00:06.000Z')`,
      ).run(
        slideMeasuredAttemptId,
        slideMeasuredRunId,
        slideMeasuredAuthId,
        sha256Hex("slide-auth-measured"),
      );

      // Historical slide-generation unknown-potentially-chargeable attempt (350,000 micro-MYR)
      db.prepare(
        `INSERT INTO ai_usage_attempts (
          attempt_id, job_id, owner_process_id, requested_model, returned_model_version, prompt_version,
          response_schema_version, accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr,
          accounting_state, effective_micro_myr, overage_micro_myr, outcome_category,
          created_at, dispatched_at, settled_at, authorized_monthly_cap_micro_myr,
          operation_kind, authorized_run_cap_micro_myr, authorized_max_attempts_per_run,
          authorization_id, authorization_binding_sha256, transport_state, transport_completed_at
        ) VALUES (?, ?, 'pid-m4', 'gemini-4-hydrogen', NULL, 'slide-p1', 'slide-s1',
          '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 4.5, 350000,
          'unknown-potentially-chargeable', 350000, 0, 'timeout',
          '2026-12-20T04:00:00.000Z', '2026-12-20T04:00:01.000Z', '2026-12-20T04:01:00.000Z',
          20000000, 'slide-generation', 8000000, 1, ?, ?, 'completed', '2026-12-20T04:01:00.000Z')`,
      ).run(
        slideUnknownAttemptId,
        slideUnknownRunId,
        slideUnknownAuthId,
        sha256Hex("slide-auth-unknown"),
      );

      // Historical slide-generation confirmed-not-dispatched attempt (0 effective micro-MYR)
      db.prepare(
        `INSERT INTO ai_usage_attempts (
          attempt_id, job_id, owner_process_id, requested_model, prompt_version,
          response_schema_version, accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr,
          accounting_state, effective_micro_myr, overage_micro_myr, outcome_category,
          created_at, settled_at, authorized_monthly_cap_micro_myr,
          operation_kind, authorized_run_cap_micro_myr, authorized_max_attempts_per_run,
          authorization_id, authorization_binding_sha256, transport_state
        ) VALUES (?, ?, 'pid-m4', 'gemini-4-hydrogen', 'slide-p1', 'slide-s1',
          '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 4.5, 400000,
          'confirmed-not-dispatched', 0, 0, 'cancelled-before-dispatch',
          '2026-12-20T05:00:00.000Z', '2026-12-20T05:00:01.000Z',
          20000000, 'slide-generation', 8000000, 1, ?, ?, 'not-dispatched')`,
      ).run(
        slideCancelledAttemptId,
        slideCancelledRunId,
        slideCancelledAuthId,
        sha256Hex("slide-auth-cancelled"),
      );
    } finally {
      db.close();
    }

    const upgraded = openLocalPersistence(dir);
    try {
      // Every historical slide record retains its exact operationKind='slide-generation' (never reinterpreted)
      const slideRows = upgraded.usageLedger.listForOperationAndMonth(
        "slide-generation",
        "2026-12",
      );
      expect(slideRows).toHaveLength(3);
      expect(
        slideRows.map((r) => [
          r.attemptId,
          r.operationKind,
          r.accountingState,
          r.effectiveMicroMyr,
        ]),
      ).toEqual([
        [slideMeasuredAttemptId.toLowerCase(), "slide-generation", "measured", 125_000],
        [
          slideUnknownAttemptId.toLowerCase(),
          "slide-generation",
          "unknown-potentially-chargeable",
          350_000,
        ],
        [slideCancelledAttemptId.toLowerCase(), "slide-generation", "confirmed-not-dispatched", 0],
      ]);

      // Aggregate monthly accounting includes vision reconciled (15k) + exam (40k) + slide measured (125k) + slide unknown (350k) = 530k
      const monthly = upgraded.usageLedger.getMonthlySummary("2026-12");
      expect(monthly.committedMicroMyr).toBe(15_000 + 40_000 + 125_000 + 350_000);
      expect(monthly.measuredMicroMyr).toBe(15_000 + 40_000 + 125_000);
      expect(monthly.reservedOrUnknownMicroMyr).toBe(350_000);
      expect(monthly.confirmedNotDispatchedCount).toBe(1);
      expect(upgraded.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);
      expect(upgraded.usageLedger.getReconciliation(visionAttemptId)?.verifiedMicroMyr).toBe(
        15_000,
      );

      // Single-use authorization protection still blocks replaying a historical slide authorizationId
      const replayBlocked = upgraded.usageLedger.reserveBlueprintExtractionAttempt({
        attemptId: randomUUID(),
        runId: randomUUID(),
        authorizationId: slideMeasuredAuthId,
        authorizationBindingSha256: sha256Hex("new-bp-binding"),
        ownerProcessId: "pid-post-upgrade",
        requestedModel: "gemini-4-hydrogen",
        promptVersion: "bp-p1",
        responseSchemaVersion: "bp-s1",
        accountingMonth: "2026-12",
        pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
        usdToMyrRate: 4.5,
        reservedMicroMyr: 100_000,
        createdAt: "2026-12-22T01:00:00.000Z",
        limits: {
          effectiveMonthlyCapMicroMyr: 20_000_000,
          perRunCapMicroMyr: 8_000_000,
          maxAttemptsPerRun: 1,
        },
      });
      expect(replayBlocked.ok).toBe(false);
      if (!replayBlocked.ok) {
        expect(replayBlocked.reason).toBe("AUTHORIZATION_BINDING_MISMATCH");
      }

      // New blueprint-extraction reservation sees the full 530,000 micro-MYR historical commitment
      const bpReserved = upgraded.usageLedger.reserveBlueprintExtractionAttempt({
        attemptId: randomUUID(),
        runId: randomUUID(),
        authorizationId: randomUUID(),
        authorizationBindingSha256: sha256Hex("bp-post-upgrade-ok"),
        ownerProcessId: "pid-post-upgrade",
        requestedModel: "gemini-4-hydrogen",
        promptVersion: "bp-p1",
        responseSchemaVersion: "bp-s1",
        accountingMonth: "2026-12",
        pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
        usdToMyrRate: 4.5,
        reservedMicroMyr: 200_000,
        createdAt: "2026-12-22T01:05:00.000Z",
        limits: {
          effectiveMonthlyCapMicroMyr: 20_000_000,
          perRunCapMicroMyr: 8_000_000,
          maxAttemptsPerRun: 1,
        },
      });
      expect(bpReserved.ok).toBe(true);
      if (bpReserved.ok) {
        expect(bpReserved.monthlyCommittedAfterMicroMyr).toBe(530_000 + 200_000);
        // Active blueprint-extraction reservation blocks concurrent vision/exam/slide reservations
        const concurrentSlide = upgraded.usageLedger.reserveExamAttempt({
          operationKind: "slide-generation",
          attemptId: randomUUID(),
          runId: randomUUID(),
          authorizationId: randomUUID(),
          authorizationBindingSha256: sha256Hex("concurrent-slide"),
          ownerProcessId: "pid-post-upgrade",
          requestedModel: "gemini-4-hydrogen",
          promptVersion: "slide-p1",
          responseSchemaVersion: "slide-s1",
          accountingMonth: "2026-12",
          pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
          usdToMyrRate: 4.5,
          reservedMicroMyr: 100_000,
          createdAt: "2026-12-22T01:06:00.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 20_000_000,
            perRunCapMicroMyr: 8_000_000,
            maxAttemptsPerRun: 1,
          },
        });
        expect(concurrentSlide.ok).toBe(false);
        if (!concurrentSlide.ok) {
          expect(concurrentSlide.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
        }
      }
    } finally {
      upgraded.close();
    }

    // Reopen idempotency & immutable triggers verified on raw SQLite handle
    const reopened = openLocalPersistence(dir);
    reopened.close();
    const raw = new DatabaseSync(databasePath);
    try {
      raw.exec("PRAGMA foreign_keys = ON");
      expect(raw.prepare("PRAGMA user_version").get()).toEqual({ user_version: 16 });
      expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(raw.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
      expect(() =>
        raw
          .prepare(
            "UPDATE ai_usage_attempts SET operation_kind = 'exam-generation' WHERE attempt_id = ?",
          )
          .run(slideMeasuredAttemptId),
      ).toThrow(/cannot be modified/i);
    } finally {
      raw.close();
    }
  });

  it("rejects the unshipped compatible-only v13 provenance schema", () => {
    using db = new DatabaseSync(":memory:");
    applyCanonicalUpTo(db, 12);
    const oldSql = DATABASE_MIGRATIONS[13]!.sql.replace(
      "'mock', 'live-gemini', 'openai-compatible'",
      "'mock', 'openai-compatible'",
    );
    db.exec(oldSql);
    db.exec("PRAGMA user_version = 13");
    expect(() => migrate(db)).toThrow(/exam_assessment_provenance|exam_blueprint_drafts/);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 13 });
  });

  it("rejects canonical v11 with missing immutable provenance protection (INT-015)", () => {
    using db = new DatabaseSync(":memory:");
    applyCanonicalUpTo(db, 11);
    const source = createServiceFixtures().sources.instructional;
    db.prepare("INSERT INTO source_documents (id, payload) VALUES (?, ?)").run(
      source.id,
      JSON.stringify(source),
    );
    db.exec("DROP TRIGGER trg_exam_assessment_provenance_immutable_delete");

    expect(() => migrate(db)).toThrow(/trg_exam_assessment_provenance_immutable_delete/);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 11 });
    expect(db.prepare("SELECT id, payload FROM source_documents").all()).toEqual([
      { id: source.id, payload: JSON.stringify(source) },
    ]);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  });

  it.each([
    [8, "trg_exam_blueprints_no_delete_confirmed"],
    [9, "trg_exam_blueprint_confirmations_immutable_update"],
    [10, "trg_ai_usage_attempts_immutable_authorized_limits"],
    [12, "trg_exam_assessment_provenance_immutable_update"],
    [13, "trg_exam_assessment_provenance_immutable_update"],
    [13, "trg_exam_assessment_provenance_immutable_delete"],
    [14, "trg_exam_assessment_provenance_immutable_update"],
    [14, "trg_exam_assessment_provenance_immutable_delete"],
    [15, "trg_source_documents_immutable_owner"],
    [15, "trg_courses_immutable_owner"],
    [16, "trg_passage_delete"],
    [16, "trg_passage_update"],
    [16, "trg_passage_insert"],
  ] as const)("rejects v%i with missing protection %s", (version, trigger) => {
    using db = new DatabaseSync(":memory:");
    applyCanonicalUpTo(db, version);
    db.exec(`DROP TRIGGER ${trigger}`);
    expect(() => migrate(db)).toThrow(`missing trigger "${trigger}"`);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: version });
  });

  it("rejects a same-name no-op trigger and retains historical expenditure rows", () => {
    using db = new DatabaseSync(":memory:");
    applyCanonicalUpTo(db, 11);
    db.exec(`
      INSERT INTO ai_usage_attempts (
        attempt_id, job_id, prospective_source_id, region_id, visual_asset_id, owner_process_id,
        requested_model, prompt_version, response_schema_version, accounting_month, pricing_version,
        usd_to_myr_rate, reserved_micro_myr, accounting_state, effective_micro_myr, created_at
      ) VALUES (
        'historic-attempt', 'job', 'source', 'r1', 'asset', 'pid', 'historical-model',
        'p1', 's1', '2026-12', 'price', 4.5, 25000, 'reserved', 25000, '2026-12-20T00:00:00.000Z'
      );
      INSERT INTO ai_usage_fault_reconciliations VALUES (
        'historic-attempt', 'operator', 'receipt', 'reconciled', 15000, -10000,
        '2026-12-20T01:00:00.000Z'
      );
      DROP TRIGGER trg_ai_usage_attempts_immutable_authorized_limits;
      CREATE TRIGGER trg_ai_usage_attempts_immutable_authorized_limits
      BEFORE UPDATE ON ai_usage_attempts BEGIN SELECT 1; END;
    `);
    const attempts = db.prepare("SELECT * FROM ai_usage_attempts").all();
    const reconciliations = db.prepare("SELECT * FROM ai_usage_fault_reconciliations").all();

    expect(() => migrate(db)).toThrow(
      'inconsistent definition for trigger "trg_ai_usage_attempts_immutable_authorized_limits"',
    );
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 11 });
    expect(db.prepare("SELECT * FROM ai_usage_attempts").all()).toEqual(attempts);
    expect(db.prepare("SELECT * FROM ai_usage_fault_reconciliations").all()).toEqual(
      reconciliations,
    );

    // Restore the authentic trigger in the fixture and cause the post-rebuild FK check to fail.
    using reference = new DatabaseSync(":memory:");
    applyCanonicalUpTo(reference, 11);
    const { sql } = reference
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name = 'trg_ai_usage_attempts_immutable_authorized_limits'",
      )
      .get() as { sql: string };
    db.exec(`
      DROP TRIGGER trg_ai_usage_attempts_immutable_authorized_limits;
      ${sql};
      PRAGMA foreign_keys = OFF;
      INSERT INTO source_visual_assets VALUES ('orphan-asset', 'missing-source', 'key');
      PRAGMA foreign_keys = ON;
    `);
    expect(() => migrate(db)).toThrow(/foreign key violation/i);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 11 });
    expect(db.prepare("SELECT * FROM ai_usage_attempts").all()).toEqual(attempts);
    expect(db.prepare("SELECT * FROM ai_usage_fault_reconciliations").all()).toEqual(
      reconciliations,
    );
  });

  it("rejects v16 reconciliation DDL with a substituted foreign-key action on reopen", () => {
    const dir = createTempRoot("reconciliation-fk-v16");
    openLocalPersistence(dir).close();
    {
      using db = new DatabaseSync(openPrivateStorage(dir).databasePath);
      const row = db
        .prepare(
          `
        SELECT sql FROM sqlite_schema WHERE name = 'ai_usage_fault_reconciliations'
      `,
        )
        .get() as { sql: string };
      db.exec(`
        DROP TABLE ai_usage_fault_reconciliations;
        ${row.sql.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")};
      `);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    }
    expect(() => openLocalPersistence(dir)).toThrow(
      'inconsistent definition for table "ai_usage_fault_reconciliations"',
    );
  });

  it("refuses unrecognized or inconsistent schemas and rolls back cleanly without advancing user_version (fixture #9)", () => {
    // 9a. Spoofed user_version = 8 on a v7 schema (neither accepted v8 tables nor legacy Module 4 v8 DDL)
    const bogusV8Root = createTempRoot("bogus-v8");
    const bogusV8Path = openPrivateStorage(bogusV8Root).databasePath;
    const bogusDb = new DatabaseSync(bogusV8Path);
    try {
      applyCanonicalUpTo(bogusDb, 7);
      bogusDb.exec("PRAGMA user_version = 8");
    } finally {
      bogusDb.close();
    }
    expect(() => openLocalPersistence(bogusV8Root)).toThrow(
      /Unrecognized or inconsistent SQLite v8/i,
    );
    const verifyBogus = new DatabaseSync(bogusV8Path, { readOnly: true });
    try {
      expect(verifyBogus.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
    } finally {
      verifyBogus.close();
    }

    // 9b. Partial v8 schema (has exam_blueprint_drafts without exam_blueprint_confirmations)
    const partialV8Root = createTempRoot("partial-v8");
    const partialV8Path = openPrivateStorage(partialV8Root).databasePath;
    const partialDb = new DatabaseSync(partialV8Path);
    try {
      applyCanonicalUpTo(partialDb, 8);
      partialDb.exec(
        "PRAGMA foreign_keys = OFF; DROP TABLE exam_blueprint_confirmations; PRAGMA foreign_keys = ON;",
      );
    } finally {
      partialDb.close();
    }
    expect(() => openLocalPersistence(partialV8Root)).toThrow(
      /partial blueprint lifecycle tables/i,
    );

    // 9c. Hybrid inconsistent v8 (has BOTH accepted v8 blueprint tables AND legacy slide-generation DDL)
    const hybridV8Root = createTempRoot("hybrid-v8");
    const hybridV8Path = openPrivateStorage(hybridV8Root).databasePath;
    buildLegacyModule4V8Database(hybridV8Path);
    const hybridDb = new DatabaseSync(hybridV8Path);
    try {
      hybridDb.exec(DATABASE_MIGRATIONS[7]!.sql); // add blueprint tables on top of legacy m4 v8
      hybridDb.exec("PRAGMA user_version = 8");
    } finally {
      hybridDb.close();
    }
    expect(() => openLocalPersistence(hybridV8Root)).toThrow(
      /Unrecognized or inconsistent SQLite v8/i,
    );

    // 9d. Legacy Module 4 v8 missing a required immutable trigger
    const brokenTriggerRoot = createTempRoot("broken-trigger-v8");
    const brokenTriggerPath = openPrivateStorage(brokenTriggerRoot).databasePath;
    buildLegacyModule4V8Database(brokenTriggerPath);
    const brokenTriggerDb = new DatabaseSync(brokenTriggerPath);
    try {
      brokenTriggerDb.exec("DROP TRIGGER trg_ai_usage_attempts_immutable_operation_identity");
    } finally {
      brokenTriggerDb.close();
    }
    expect(() => openLocalPersistence(brokenTriggerRoot)).toThrow(
      /trg_ai_usage_attempts_immutable_operation_identity/i,
    );

    // 9e. Corrupted v16 database missing an immutable trigger must not silently pass reopen
    const corruptV16Root = createTempRoot("corrupt-v16");
    const store = openLocalPersistence(corruptV16Root);
    const corruptV16Path = openPrivateStorage(corruptV16Root).databasePath;
    store.close();
    const tamper = new DatabaseSync(corruptV16Path);
    try {
      tamper.exec("DROP TRIGGER trg_ai_usage_attempts_terminal_transport_state");
    } finally {
      tamper.close();
    }
    expect(() => openLocalPersistence(corruptV16Root)).toThrow(
      /trg_ai_usage_attempts_terminal_transport_state/i,
    );

    // 9f. Future user_version rejected directly via migrate()
    const futureMem = new DatabaseSync(":memory:");
    try {
      futureMem.exec(`PRAGMA user_version = ${CURRENT_DATABASE_SCHEMA_VERSION + 1}`);
      expect(() => migrate(futureMem)).toThrow(/newer version/i);
    } finally {
      futureMem.close();
    }
  });
});
