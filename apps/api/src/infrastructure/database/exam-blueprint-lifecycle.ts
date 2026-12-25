import { configureOwnership, owned, rejectForeignId } from "./ownership.js";
import { win32 } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  ExamBlueprintCandidateSchema,
  ExamBlueprintExtractionModeSchema,
  ExamBlueprintReviewDecisionSchema,
  ExamBlueprintReviewDecisionSnapshotEntrySchema,
  ExamBlueprintSchema,
  ExamBlueprintWorkingDraftSchema,
  SourceDocumentSchema,
  type ExamBlueprint,
  type ExamBlueprintCandidate,
  type ExamBlueprintExtractionMode,
  type ExamBlueprintReviewDecision,
  type ExamBlueprintReviewDecisionSnapshotEntry,
  type ExamBlueprintWorkingDraft,
  type SourceDocument,
} from "@paperforge/shared";
import { z } from "zod";

const UuidV4Schema = z.uuidv4();
const ReviewDecisionsArraySchema = z.array(ExamBlueprintReviewDecisionSchema);
const ReviewDecisionSnapshotArraySchema = z.array(ExamBlueprintReviewDecisionSnapshotEntrySchema);

const DraftDbRowSchema = z.object({
  id: UuidV4Schema,
  source_document_id: UuidV4Schema,
  source_file_name: z.string().nullable(),
  extraction_mode: ExamBlueprintExtractionModeSchema,
  original_candidate_payload: z.string(),
  working_draft_payload: z.string(),
  review_decisions_payload: z.string(),
  revision: z.number().int().positive(),
  created_at: z.string(),
  updated_at: z.string(),
});

const ConfirmationDbRowSchema = z.object({
  blueprint_id: UuidV4Schema,
  draft_id: UuidV4Schema,
  draft_revision: z.number().int().positive(),
  source_document_id: UuidV4Schema,
  source_file_name: z.string().nullable(),
  original_candidate_id: UuidV4Schema,
  original_candidate_payload: z.string(),
  blueprint_payload: z.string(),
  review_decisions_snapshot: z.string(),
  confirmed_at: z.string(),
});

const SourcePayloadRowSchema = z.object({
  payload: z.string(),
});

export class ExamBlueprintDraftAlreadyExistsError extends Error {
  readonly draftId: string;

  constructor(draftId: string) {
    super("An examination blueprint draft already exists with this ID.");
    this.name = "ExamBlueprintDraftAlreadyExistsError";
    this.draftId = draftId;
  }
}

export class ExamBlueprintDraftNotFoundError extends Error {
  readonly draftId: string;

  constructor(draftId: string) {
    super("The saved examination blueprint draft was not found.");
    this.name = "ExamBlueprintDraftNotFoundError";
    this.draftId = draftId;
  }
}

export class ExamBlueprintDraftRevisionConflictError extends Error {
  readonly draftId: string;
  readonly expectedRevision: number;
  readonly actualRevision: number;

  constructor(draftId: string, expectedRevision: number, actualRevision: number) {
    super(
      `This draft has a newer saved revision (revision ${actualRevision}; expected ${expectedRevision}). Reload the latest saved draft before saving or confirming.`,
    );
    this.name = "ExamBlueprintDraftRevisionConflictError";
    this.draftId = draftId;
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

export class ExamBlueprintDuplicateConfirmationError extends Error {
  readonly draftId: string;
  readonly draftRevision: number;
  readonly existingBlueprintId: string;

  constructor(draftId: string, draftRevision: number, existingBlueprintId: string) {
    super(
      `Revision ${draftRevision} of this examination blueprint draft has already been confirmed.`,
    );
    this.name = "ExamBlueprintDuplicateConfirmationError";
    this.draftId = draftId;
    this.draftRevision = draftRevision;
    this.existingBlueprintId = existingBlueprintId;
  }
}

export class ConfirmedBlueprintImmutableError extends Error {
  readonly blueprintId: string;

  constructor(blueprintId: string) {
    super("Confirmed examination blueprint snapshots are immutable and cannot be overwritten.");
    this.name = "ConfirmedBlueprintImmutableError";
    this.blueprintId = blueprintId;
  }
}

export class SourceDocumentNotFoundError extends Error {
  readonly sourceDocumentId: string;

  constructor(sourceDocumentId: string) {
    super("The referenced source document was not found.");
    this.name = "SourceDocumentNotFoundError";
    this.sourceDocumentId = sourceDocumentId;
  }
}

export interface PersistedExamBlueprintDraft {
  readonly id: string;
  readonly sourceDocumentId: string;
  readonly sourceFileName: string;
  readonly extractionMode: ExamBlueprintExtractionMode;
  readonly originalCandidate: ExamBlueprintCandidate;
  readonly workingDraft: ExamBlueprintWorkingDraft;
  readonly reviewDecisions: readonly ExamBlueprintReviewDecision[];
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PersistedExamBlueprintConfirmation {
  readonly blueprintId: string;
  readonly draftId: string;
  readonly draftRevision: number;
  readonly sourceDocumentId: string;
  readonly sourceFileName: string;
  readonly originalCandidateId: string;
  readonly originalCandidate: ExamBlueprintCandidate;
  readonly blueprint: ExamBlueprint;
  readonly reviewDecisionsSnapshot: readonly ExamBlueprintReviewDecisionSnapshotEntry[];
  readonly confirmedAt: string;
}

export interface CreateExamBlueprintDraftRecordInput {
  readonly id: string;
  readonly sourceDocumentId: string;
  readonly extractionMode: ExamBlueprintExtractionMode;
  readonly originalCandidate: ExamBlueprintCandidate;
  readonly workingDraft: ExamBlueprintWorkingDraft;
  readonly reviewDecisions: readonly ExamBlueprintReviewDecision[];
  readonly nowIso: string;
}

export interface UpdateExamBlueprintDraftRecordInput {
  readonly draftId: string;
  readonly expectedRevision: number;
  readonly workingDraft: ExamBlueprintWorkingDraft;
  readonly reviewDecisions: readonly ExamBlueprintReviewDecision[];
  readonly nowIso: string;
}

export interface ConfirmExamBlueprintDraftTxContext {
  readonly draft: PersistedExamBlueprintDraft;
  readonly sourceDocument: SourceDocument | undefined;
}

export interface ConfirmExamBlueprintDraftTxResult {
  readonly blueprint: ExamBlueprint;
  readonly reviewDecisionsSnapshot: readonly ExamBlueprintReviewDecisionSnapshotEntry[];
  readonly confirmedAt: string;
}

export interface ConfirmExamBlueprintDraftAtomicallyInput {
  readonly draftId: string;
  readonly expectedRevision: number;
  readonly buildConfirmation: (
    ctx: ConfirmExamBlueprintDraftTxContext,
  ) => ConfirmExamBlueprintDraftTxResult;
}

function sanitizeSourceFileName(raw: string | null): string {
  if (typeof raw !== "string") return "source-document";
  const base = win32.basename(raw).trim();
  if (base.length === 0 || base === "." || base === "..") {
    return "source-document";
  }
  return base.slice(0, 255);
}

function parseDraftRow(rawRow: unknown): PersistedExamBlueprintDraft {
  const row = DraftDbRowSchema.parse(rawRow);
  const originalCandidate = ExamBlueprintCandidateSchema.parse(
    JSON.parse(row.original_candidate_payload),
  );
  if (originalCandidate.id.toLowerCase() !== row.id.toLowerCase()) {
    throw new Error("Persisted original extraction candidate ID differs from draft ID.");
  }
  const workingDraft = ExamBlueprintWorkingDraftSchema.parse(JSON.parse(row.working_draft_payload));
  if (workingDraft.id.toLowerCase() !== row.id.toLowerCase()) {
    throw new Error("Persisted working draft ID differs from draft ID.");
  }
  const reviewDecisions = ReviewDecisionsArraySchema.parse(
    JSON.parse(row.review_decisions_payload),
  );
  return {
    id: row.id,
    sourceDocumentId: row.source_document_id,
    sourceFileName: sanitizeSourceFileName(row.source_file_name),
    extractionMode: row.extraction_mode,
    originalCandidate,
    workingDraft,
    reviewDecisions,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseConfirmationRow(rawRow: unknown): PersistedExamBlueprintConfirmation {
  const row = ConfirmationDbRowSchema.parse(rawRow);
  const blueprint = ExamBlueprintSchema.parse(JSON.parse(row.blueprint_payload));
  if (blueprint.id.toLowerCase() !== row.blueprint_id.toLowerCase()) {
    throw new Error("Persisted confirmed blueprint ID differs from its database key.");
  }
  const originalCandidate = ExamBlueprintCandidateSchema.parse(
    JSON.parse(row.original_candidate_payload),
  );
  const reviewDecisionsSnapshot = ReviewDecisionSnapshotArraySchema.parse(
    JSON.parse(row.review_decisions_snapshot),
  );
  return {
    blueprintId: row.blueprint_id,
    draftId: row.draft_id,
    draftRevision: row.draft_revision,
    sourceDocumentId: row.source_document_id,
    sourceFileName: sanitizeSourceFileName(row.source_file_name),
    originalCandidateId: row.original_candidate_id,
    originalCandidate,
    blueprint,
    reviewDecisionsSnapshot,
    confirmedAt: row.confirmed_at,
  };
}

const DRAFT_SELECT_BASE = `
  SELECT
    d.id,
    d.source_document_id,
    json_extract(s.payload, '$.fileName') AS source_file_name,
    d.extraction_mode,
    d.original_candidate_payload,
    d.working_draft_payload,
    d.review_decisions_payload,
    d.revision,
    d.created_at,
    d.updated_at
  FROM exam_blueprint_drafts d
  LEFT JOIN source_documents s ON s.id = d.source_document_id AND (pf_owner() IS NULL OR s.owner_user_id=pf_owner())
`;

const CONFIRMATION_SELECT_BASE = `
  SELECT
    c.blueprint_id,
    c.draft_id,
    c.draft_revision,
    c.source_document_id,
    json_extract(s.payload, '$.fileName') AS source_file_name,
    c.original_candidate_id,
    d.original_candidate_payload,
    b.payload AS blueprint_payload,
    c.review_decisions_snapshot,
    c.confirmed_at
  FROM exam_blueprint_confirmations c
  INNER JOIN exam_blueprints b ON b.id = c.blueprint_id
  INNER JOIN exam_blueprint_drafts d ON d.id = c.draft_id
  LEFT JOIN source_documents s ON s.id = c.source_document_id AND (pf_owner() IS NULL OR s.owner_user_id=pf_owner())
`;

export function createExamBlueprintLifecycleRepository(database: DatabaseSync) {
  configureOwnership(database);
  const selectSourcePayload = database.prepare(
    `SELECT payload FROM source_documents WHERE id = ? AND ${owned}`,
  );
  const selectDraftById = database.prepare(
    `${DRAFT_SELECT_BASE} WHERE (pf_owner() IS NULL OR d.owner_user_id=pf_owner()) AND d.id = ?`,
  );
  const listDraftsStmt = database.prepare(
    `${DRAFT_SELECT_BASE} WHERE (pf_owner() IS NULL OR d.owner_user_id=pf_owner()) ORDER BY d.updated_at DESC, d.id ASC LIMIT ?`,
  );
  const insertDraftStmt = database.prepare(`
    INSERT INTO exam_blueprint_drafts (
      id,
      source_document_id,
      extraction_mode,
      original_candidate_payload,
      working_draft_payload,
      review_decisions_payload,
      revision,
      created_at,
      updated_at,owner_user_id
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?,pf_owner())
  `);
  const updateDraftStmt = database.prepare(`
    UPDATE exam_blueprint_drafts
    SET
      working_draft_payload = ?,
      review_decisions_payload = ?,
      revision = revision + 1,
      updated_at = ?
    WHERE id = ? AND revision = ? AND ${owned}
  `);
  const deleteUnconfirmedDraftsStmt = database.prepare(`
    DELETE FROM exam_blueprint_drafts
    WHERE source_document_id = ? AND ${owned}
      AND NOT EXISTS (
        SELECT 1 FROM exam_blueprint_confirmations WHERE draft_id = exam_blueprint_drafts.id
      )
  `);

  const selectConfirmationByDraftRev = database.prepare(
    "SELECT blueprint_id FROM exam_blueprint_confirmations WHERE draft_id = ? AND draft_revision = ? AND blueprint_id IN (SELECT id FROM exam_blueprints WHERE pf_owner() IS NULL OR owner_user_id=pf_owner())",
  );
  const selectConfirmationById = database.prepare(
    `${CONFIRMATION_SELECT_BASE} WHERE (pf_owner() IS NULL OR (b.owner_user_id=pf_owner() AND d.owner_user_id=pf_owner())) AND c.blueprint_id = ?`,
  );
  const listConfirmationsByDraftStmt = database.prepare(
    `${CONFIRMATION_SELECT_BASE} WHERE (pf_owner() IS NULL OR (b.owner_user_id=pf_owner() AND d.owner_user_id=pf_owner())) AND c.draft_id = ? ORDER BY c.confirmed_at DESC, c.blueprint_id ASC`,
  );
  const listConfirmationsStmt = database.prepare(
    `${CONFIRMATION_SELECT_BASE} WHERE (pf_owner() IS NULL OR (b.owner_user_id=pf_owner() AND d.owner_user_id=pf_owner())) ORDER BY c.confirmed_at DESC, c.blueprint_id ASC LIMIT ?`,
  );
  const insertBlueprintStmt = database.prepare(`
    INSERT INTO exam_blueprints (id, payload,owner_user_id,created_at,updated_at) VALUES (?, ?,pf_owner(),?,?)
  `);
  const insertConfirmationStmt = database.prepare(`
    INSERT INTO exam_blueprint_confirmations (
      blueprint_id,
      draft_id,
      draft_revision,
      source_document_id,
      original_candidate_id,
      review_decisions_snapshot,
      confirmed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function getDraft(draftId: string): PersistedExamBlueprintDraft | undefined {
    const parsedId = UuidV4Schema.safeParse(draftId);
    if (!parsedId.success) return undefined;
    const row = selectDraftById.get(parsedId.data);
    return row === undefined ? undefined : parseDraftRow(row);
  }

  function getConfirmation(blueprintId: string): PersistedExamBlueprintConfirmation | undefined {
    const parsedId = UuidV4Schema.safeParse(blueprintId);
    if (!parsedId.success) return undefined;
    const row = selectConfirmationById.get(parsedId.data);
    return row === undefined ? undefined : parseConfirmationRow(row);
  }

  return {
    createDraft(input: CreateExamBlueprintDraftRecordInput): PersistedExamBlueprintDraft {
      const id = UuidV4Schema.parse(input.id);
      const sourceDocumentId = UuidV4Schema.parse(input.sourceDocumentId);
      const extractionMode = ExamBlueprintExtractionModeSchema.parse(input.extractionMode);
      const originalCandidate = ExamBlueprintCandidateSchema.parse(input.originalCandidate);
      const workingDraft = ExamBlueprintWorkingDraftSchema.parse(input.workingDraft);
      const reviewDecisions = ReviewDecisionsArraySchema.parse(input.reviewDecisions);

      if (originalCandidate.id.toLowerCase() !== id.toLowerCase()) {
        throw new Error("Draft ID must match original candidate ID.");
      }
      if (workingDraft.id.toLowerCase() !== id.toLowerCase()) {
        throw new Error("Working draft ID must match draft ID.");
      }

      database.exec("BEGIN IMMEDIATE");
      try {
        if (selectSourcePayload.get(sourceDocumentId) === undefined) {
          throw new SourceDocumentNotFoundError(sourceDocumentId);
        }
        if (selectDraftById.get(id) !== undefined) {
          throw new ExamBlueprintDraftAlreadyExistsError(id);
        }
        rejectForeignId(database, "exam_blueprint_drafts", id);
        insertDraftStmt.run(
          id,
          sourceDocumentId,
          extractionMode,
          JSON.stringify(originalCandidate),
          JSON.stringify(workingDraft),
          JSON.stringify(reviewDecisions),
          input.nowIso,
          input.nowIso,
        );
        const created = parseDraftRow(selectDraftById.get(id));
        database.exec("COMMIT");
        return created;
      } catch (error) {
        if (database.isTransaction) {
          database.exec("ROLLBACK");
        }
        throw error;
      }
    },

    getDraft,

    listDrafts(limit = 100): PersistedExamBlueprintDraft[] {
      const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
      return listDraftsStmt.all(bounded).map(parseDraftRow);
    },

    updateDraft(input: UpdateExamBlueprintDraftRecordInput): PersistedExamBlueprintDraft {
      const draftId = UuidV4Schema.parse(input.draftId);
      const workingDraft = ExamBlueprintWorkingDraftSchema.parse(input.workingDraft);
      const reviewDecisions = ReviewDecisionsArraySchema.parse(input.reviewDecisions);
      if (workingDraft.id.toLowerCase() !== draftId.toLowerCase()) {
        throw new Error("Working draft ID must match draft ID.");
      }

      database.exec("BEGIN IMMEDIATE");
      try {
        const existingRow = selectDraftById.get(draftId);
        if (existingRow === undefined) {
          throw new ExamBlueprintDraftNotFoundError(draftId);
        }
        const existing = parseDraftRow(existingRow);
        if (existing.revision !== input.expectedRevision) {
          throw new ExamBlueprintDraftRevisionConflictError(
            draftId,
            input.expectedRevision,
            existing.revision,
          );
        }

        const result = updateDraftStmt.run(
          JSON.stringify(workingDraft),
          JSON.stringify(reviewDecisions),
          input.nowIso,
          existing.id,
          input.expectedRevision,
        );
        if (result.changes !== 1) {
          throw new ExamBlueprintDraftRevisionConflictError(
            draftId,
            input.expectedRevision,
            existing.revision,
          );
        }

        const updated = parseDraftRow(selectDraftById.get(existing.id));
        database.exec("COMMIT");
        return updated;
      } catch (error) {
        if (database.isTransaction) {
          database.exec("ROLLBACK");
        }
        throw error;
      }
    },

    /** Runs inside the caller's transaction so the drafts and their source go together. */
    deleteUnconfirmedDrafts(sourceDocumentId: string): number {
      return Number(deleteUnconfirmedDraftsStmt.run(sourceDocumentId).changes);
    },

    confirmDraftAtomically(
      input: ConfirmExamBlueprintDraftAtomicallyInput,
    ): PersistedExamBlueprintConfirmation {
      const draftId = UuidV4Schema.parse(input.draftId);

      database.exec("BEGIN IMMEDIATE");
      try {
        const existingRow = selectDraftById.get(draftId);
        if (existingRow === undefined) {
          throw new ExamBlueprintDraftNotFoundError(draftId);
        }
        const draft = parseDraftRow(existingRow);
        if (draft.revision !== input.expectedRevision) {
          throw new ExamBlueprintDraftRevisionConflictError(
            draft.id,
            input.expectedRevision,
            draft.revision,
          );
        }

        const duplicateRow = selectConfirmationByDraftRev.get(draft.id, draft.revision) as
          { readonly blueprint_id?: unknown } | undefined;
        if (duplicateRow !== undefined && typeof duplicateRow.blueprint_id === "string") {
          throw new ExamBlueprintDuplicateConfirmationError(
            draft.id,
            draft.revision,
            duplicateRow.blueprint_id,
          );
        }

        const rawSourceRow = selectSourcePayload.get(draft.sourceDocumentId);
        const sourceDocument =
          rawSourceRow === undefined
            ? undefined
            : SourceDocumentSchema.parse(
                JSON.parse(SourcePayloadRowSchema.parse(rawSourceRow).payload),
              );

        const built = input.buildConfirmation({ draft, sourceDocument });
        const validatedBlueprint = ExamBlueprintSchema.parse(built.blueprint);
        const validatedSnapshot = ReviewDecisionSnapshotArraySchema.parse(
          built.reviewDecisionsSnapshot,
        );

        rejectForeignId(database, "exam_blueprints", validatedBlueprint.id);
        insertBlueprintStmt.run(
          validatedBlueprint.id,
          JSON.stringify(validatedBlueprint),
          built.confirmedAt,
          built.confirmedAt,
        );
        insertConfirmationStmt.run(
          validatedBlueprint.id,
          draft.id,
          draft.revision,
          draft.sourceDocumentId,
          draft.originalCandidate.id,
          JSON.stringify(validatedSnapshot),
          built.confirmedAt,
        );

        const persisted = parseConfirmationRow(selectConfirmationById.get(validatedBlueprint.id));
        database.exec("COMMIT");
        return persisted;
      } catch (error) {
        if (database.isTransaction) {
          database.exec("ROLLBACK");
        }
        throw error;
      }
    },

    getConfirmation,

    listConfirmationsForDraft(draftId: string): PersistedExamBlueprintConfirmation[] {
      const parsedId = UuidV4Schema.safeParse(draftId);
      if (!parsedId.success) return [];
      return listConfirmationsByDraftStmt.all(parsedId.data).map(parseConfirmationRow);
    },

    listConfirmations(limit = 100): PersistedExamBlueprintConfirmation[] {
      const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
      return listConfirmationsStmt.all(bounded).map(parseConfirmationRow);
    },
  };
}

export type ExamBlueprintLifecycleRepository = ReturnType<
  typeof createExamBlueprintLifecycleRepository
>;
