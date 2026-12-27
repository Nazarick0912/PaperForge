import { win32 } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  DocumentMetadataResponseSchema,
  DocumentMetadataUpdateSchema,
  DocumentRevisionSchema,
  LEGACY_DOCUMENT_REVISION,
  SourceAssignmentSchema,
  SourceAssignmentResponseSchema,
  type SourceAssignment,
  SourceMetadataUpdateSchema,
  SourceMetadataSchema,
  SlideDeckSummarySchema,
  type DocumentMetadataUpdate,
  type SourceMetadataUpdate,
  AssessmentSchema,
  ExamAssessmentSchema,
  ExamBlueprintSchema,
  ExamGenerationModeSchema,
  SOURCE_LIST_PAGE_SIZE,
  SlideDeckSchema,
  slideFigures,
  slideVisual,
  type SlideFigure,
  SourceDocumentSchema,
  SourceListSchema,
  sourceReferenceResolves,
  type Assessment,
  type ExamAssessment,
  type ExamGenerationMode,
  type ExamQuestionItem,
  type SlideDeck,
  type SourceDocument,
  type SourceIngestionDetails,
  type SourceList,
  type SourceReference,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { z } from "zod";
import {
  configureOwnership,
  currentOwnerId,
  owned,
  rejectForeignId,
  RecordOwnershipConflictError,
} from "./ownership.js";
import { createAccountRepositories, type RemovalStorage } from "./accounts.js";
import {
  currentTimestamp as timestamps,
  nextRevision,
  RevisionConflictError,
  storedRevision,
} from "./document-revisions.js";

import { indexSource, sourceUnderstandingRepository } from "./source-understanding.js";
import { DEC002_NATIVE_PDF_LIMITS } from "../../services/documents/limits.js";
import { verifyVisualAssetBytesAgainstDescriptor } from "../../services/documents/visual-verification.js";
import {
  ConfirmedBlueprintImmutableError,
  createExamBlueprintLifecycleRepository,
} from "./exam-blueprint-lifecycle.js";

export { verifyVisualAssetBytesAgainstDescriptor } from "../../services/documents/visual-verification.js";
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

export type RetainedVisualFileReader = (
  key: PrivateFileKey,
  expectedByteLength: number,
  maxByteLength: number,
) =>
  | { readonly ok: true; readonly bytes: Buffer }
  | {
      readonly ok: false;
      readonly reason: "missing" | "size-mismatch";
      readonly actualSize?: number;
    };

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

const metadataFields = "course_code AS courseCode, draft_status AS status, created_at AS createdAt";
const documentMetadataFields = `${metadataFields}, CASE WHEN updated_at IS NOT NULL THEN ${storedRevision} END AS updatedAt`;
const sourceFields =
  "title, category, course_code AS courseCode, draft_status AS draftStatus, created_at AS createdAt, updated_at AS updatedAt";

function checkRevision(
  database: DatabaseSync,
  table: "assessments" | "slide_decks",
  id: string,
  expected: string | undefined,
  operation: "save" | "delete",
) {
  if (expected === undefined) return;
  const row = database
    .prepare(`SELECT ${storedRevision} AS revision FROM ${table} WHERE id=? AND ${owned}`)
    .get(id);
  if (!row && operation === "delete") return;
  if (row?.revision !== expected) throw new RevisionConflictError();
}

function metadataValues(metadata?: DocumentMetadataUpdate) {
  const parsed = metadata && DocumentMetadataUpdateSchema.parse(metadata);
  return [parsed?.courseCode ?? null, parsed?.status ?? "draft"] as const;
}

function documentRepository<T extends { id: string }>(
  database: DatabaseSync,
  table: DocumentTable,
  schema: z.ZodType<T>,
) {
  const blueprint = table === "exam_blueprints";
  const revision = blueprint
    ? `coalesce(updated_at,'${LEGACY_DOCUMENT_REVISION}')`
    : storedRevision;
  const fields = blueprint ? `${metadataFields}, updated_at AS updatedAt` : documentMetadataFields;
  const select = database.prepare(
    `SELECT payload, ${revision} AS revision FROM ${table} WHERE id = ? AND ${owned}`,
  );
  function getWithRevision(id: string) {
    const row = select.get(id);
    if (!row) return;
    return {
      value: parseDocument(schema, payloadRow.parse(row).payload, id),
      revision: DocumentRevisionSchema.parse(row.revision),
    };
  }
  const stamp = blueprint ? timestamps : nextRevision;
  const sameKind =
    table === "assessments"
      ? "AND json_extract(assessments.payload, '$.kind') = json_extract(excluded.payload, '$.kind')"
      : "";
  const upsert = database.prepare(`
    INSERT INTO ${table} (id, payload,owner_user_id,created_at,updated_at,course_code,draft_status) VALUES (?, ?,pf_owner(),${timestamps},${timestamps},?,?)
    ON CONFLICT(id) DO UPDATE SET payload = excluded.payload,updated_at=${stamp},
    course_code=CASE WHEN ? THEN excluded.course_code ELSE course_code END,
    draft_status=CASE WHEN ? THEN excluded.draft_status ELSE draft_status END
    WHERE ${owned} ${sameKind}
    RETURNING updated_at
  `);
  return {
    updateMetadata(id: string, metadata: DocumentMetadataUpdate) {
      const patch = DocumentMetadataUpdateSchema.parse(metadata);
      const row = database
        .prepare(
          `UPDATE ${table} SET course_code=CASE WHEN ? THEN ? ELSE course_code END,draft_status=coalesce(?,draft_status),updated_at=${stamp} WHERE id=? AND ${owned} RETURNING id,${fields}`,
        )
        .get(
          Number(patch.courseCode !== undefined),
          patch.courseCode ?? null,
          patch.status ?? null,
          id,
        );
      return row && DocumentMetadataResponseSchema.parse(row);
    },
    getWithRevision,
    get(id: string): T | undefined {
      return getWithRevision(id)?.value;
    },
    save(value: T, metadata?: DocumentMetadataUpdate) {
      const document = schema.parse(value);
      try {
        const row = upsert.get(
          document.id,
          JSON.stringify(document),
          ...metadataValues(metadata),
          Number(metadata?.courseCode !== undefined),
          Number(metadata?.status !== undefined),
        );
        if (!row) {
          rejectForeignId(database, table, document.id);
          throw new Error("An existing assessment cannot change kind.");
        }
        return { value: document, revision: DocumentRevisionSchema.parse(row.updated_at) };
      } catch (error) {
        if (
          table === "exam_blueprints" &&
          error instanceof Error &&
          error.message.includes("Confirmed examination blueprint snapshots are immutable")
        ) {
          throw new ConfirmedBlueprintImmutableError(document.id);
        }
        throw error;
      }
    },
  };
}

export class AssessmentAlreadyExistsError extends Error {
  constructor() {
    super("An assessment already exists with this ID.");
    this.name = "AssessmentAlreadyExistsError";
  }
}

export class AssessmentProvenanceImmutableError extends Error {
  readonly assessmentId: string;
  readonly confirmedBlueprintId: string;

  constructor(
    assessmentId: string,
    confirmedBlueprintId: string,
    message = "Cannot replace or remove the confirmed blueprint association of a provenance-linked examination.",
  ) {
    super(message);
    this.name = "AssessmentProvenanceImmutableError";
    this.assessmentId = assessmentId;
    this.confirmedBlueprintId = confirmedBlueprintId;
  }
}

export class AssessmentProtectedDeleteError extends Error {
  readonly assessmentId: string;
  readonly confirmedBlueprintId?: string;

  constructor(assessmentId: string, confirmedBlueprintId?: string) {
    super(
      "Cannot delete this examination because it is linked to immutable generation provenance.",
    );
    this.name = "AssessmentProtectedDeleteError";
    this.assessmentId = assessmentId;
    if (confirmedBlueprintId !== undefined) {
      this.confirmedBlueprintId = confirmedBlueprintId;
    }
  }
}

export interface SourceDocumentReferenceCounts {
  readonly blueprintDraftCount: number;
  readonly blueprintConfirmationCount: number;
  readonly standaloneBlueprintCount: number;
  readonly assessmentCount: number;
  readonly slideDeckCount: number;
  readonly visualAssetCount: number;
  readonly usageAttemptCount: number;
}

export interface SourceUse {
  readonly kind: "exam" | "quiz" | "presentation" | "confirmed-plan";
  readonly title: string;
  /** False when nothing in the app can remove the item. */
  readonly removable: boolean;
}

export interface SourceDeletionContext {
  /** Saved work the source owner can open, by the title they see. */
  readonly uses: readonly SourceUse[];
  /** A record the source owner cannot open also depends on the source. */
  readonly otherRecords: boolean;
  readonly usageRecords: boolean;
  readonly unconfirmedPlans: readonly {
    readonly id: string;
    readonly revision: number;
    readonly title: string;
  }[];
}

const planRow = z.object({
  id: UuidV4Schema,
  revision: z.number(),
  title: z.string().nullable(),
  own: z.number(),
  direct: z.number(),
  confirmed: z.number(),
});

export class SourceDocumentInUseError extends Error {
  readonly sourceId: string;
  readonly references: SourceDocumentReferenceCounts;

  constructor(sourceId: string, references: SourceDocumentReferenceCounts) {
    const parts: string[] = [];
    if (references.blueprintDraftCount > 0) {
      parts.push(
        `${references.blueprintDraftCount} saved blueprint ${references.blueprintDraftCount === 1 ? "draft" : "drafts"}`,
      );
    }
    if (references.blueprintConfirmationCount > 0) {
      parts.push(
        `${references.blueprintConfirmationCount} confirmed ${references.blueprintConfirmationCount === 1 ? "blueprint" : "blueprints"}`,
      );
    }
    if (references.standaloneBlueprintCount > 0) {
      parts.push(
        `${references.standaloneBlueprintCount} standalone ${references.standaloneBlueprintCount === 1 ? "blueprint" : "blueprints"}`,
      );
    }
    if (references.assessmentCount > 0) {
      parts.push(
        `${references.assessmentCount} saved ${references.assessmentCount === 1 ? "assessment" : "assessments"}`,
      );
    }
    if (references.slideDeckCount > 0) {
      parts.push(
        `${references.slideDeckCount} saved slide ${references.slideDeckCount === 1 ? "deck" : "decks"}`,
      );
    }
    if (references.visualAssetCount > 0) {
      parts.push(
        `${references.visualAssetCount} retained visual ${references.visualAssetCount === 1 ? "asset" : "assets"}`,
      );
    }
    if (references.usageAttemptCount > 0) {
      parts.push(
        `${references.usageAttemptCount} usage ledger ${references.usageAttemptCount === 1 ? "record" : "records"}`,
      );
    }
    const detail = parts.length > 0 ? parts.join(", ") : "dependent examination records";
    super(`Cannot delete source document because it is referenced by ${detail}.`);
    this.name = "SourceDocumentInUseError";
    this.sourceId = sourceId;
    this.references = references;
  }
}

function referencesSource(references: readonly SourceReference[], lowerSourceId: string): boolean {
  return references.some((ref) => ref.documentId.toLowerCase() === lowerSourceId);
}

function normalizeSourceReferenceKey(reference: SourceReference): string {
  const documentKey = reference.documentId.toLowerCase();
  const segmentKey = reference.segmentId !== undefined ? reference.segmentId.toLowerCase() : "";
  return `${documentKey}::${segmentKey}`;
}

function sameSourceReferences(
  expected: readonly SourceReference[],
  actual: readonly SourceReference[],
): boolean {
  if (expected.length !== actual.length) {
    return false;
  }
  for (let index = 0; index < expected.length; index += 1) {
    if (
      normalizeSourceReferenceKey(expected[index]!) !== normalizeSourceReferenceKey(actual[index]!)
    ) {
      return false;
    }
  }
  return true;
}

function collectExamItemSourceReferences(
  item: ExamQuestionItem,
  byNodeId: Map<string, readonly SourceReference[]>,
): void {
  byNodeId.set(item.id.toLowerCase(), item.sourceReferences);
  if (item.kind === "group") {
    for (const child of item.children) {
      collectExamItemSourceReferences(child, byNodeId);
    }
  }
}

function collectExamNodeSourceReferences(
  exam: ExamAssessment,
): Map<string, readonly SourceReference[]> {
  const byNodeId = new Map<string, readonly SourceReference[]>();
  for (const section of exam.sections) {
    for (const item of section.items) {
      collectExamItemSourceReferences(item, byNodeId);
    }
  }
  return byNodeId;
}

function examItemReferencesSource(item: ExamQuestionItem, lowerSourceId: string): boolean {
  if (referencesSource(item.sourceReferences, lowerSourceId)) {
    return true;
  }
  if (item.kind === "group") {
    return item.children.some((child) => examItemReferencesSource(child, lowerSourceId));
  }
  return false;
}

function assessmentReferencesSource(assessment: Assessment, lowerSourceId: string): boolean {
  if (referencesSource(assessment.sourceReferences, lowerSourceId)) {
    return true;
  }
  if (assessment.kind === "exam") {
    return assessment.sections.some((section) =>
      section.items.some((item) => examItemReferencesSource(item, lowerSourceId)),
    );
  }
  return assessment.questions.some((question) =>
    referencesSource(question.sourceReferences, lowerSourceId),
  );
}

function slideDeckReferencesSource(deck: SlideDeck, lowerSourceId: string): boolean {
  if (referencesSource(deck.sourceReferences, lowerSourceId)) {
    return true;
  }
  return deck.sections.some(
    (section) =>
      referencesSource(section.sourceReferences, lowerSourceId) ||
      section.slides.some((slide) => referencesSource(slide.sourceReferences, lowerSourceId)),
  );
}

export class SlideSourceUnavailableError extends Error {
  constructor(level: "deck" | "section" | "slide", missing: "document" | "segment" | "figure") {
    super(
      `A source ${missing} referenced by this ${level} is no longer available. Regenerate the draft using sources from the Source library.`,
    );
    this.name = "SlideSourceUnavailableError";
  }
}

function slideDeckRepository(database: DatabaseSync, sources: ReturnType<typeof sourceRepository>) {
  const decks = documentRepository(database, "slide_decks", SlideDeckSchema);
  function readFigure(figure: SlideFigure) {
    const { documentId, segmentId } = figure.citation;
    const document = sources.get(documentId.toLowerCase())?.document;
    if (!document) return;
    const match = slideFigures(document).find(
      ({ asset, citation }) =>
        asset.id.toLowerCase() === figure.assetId.toLowerCase() &&
        citation.segmentId.toLowerCase() === segmentId.toLowerCase(),
    );
    if (!match) return;
    const image = sources.readVisualAsset(document.id, match.asset.id);
    if (image.kind === "ok") return image;
  }
  return {
    get: decks.get,
    getWithRevision: decks.getWithRevision,
    readFigure,
    readSource: (id: string) => sources.get(id.toLowerCase())?.document,
    updateMetadata: decks.updateMetadata,
    delete(id: string, expectedRevision?: string) {
      const ownsTransaction = expectedRevision !== undefined && !database.isTransaction;
      if (ownsTransaction) database.exec("BEGIN IMMEDIATE");
      try {
        checkRevision(database, "slide_decks", id, expectedRevision, "delete");
        const deleted =
          database.prepare(`DELETE FROM slide_decks WHERE id=? AND ${owned}`).run(id).changes === 1;
        if (ownsTransaction) database.exec("COMMIT");
        return deleted;
      } finally {
        if (ownsTransaction && database.isTransaction) database.exec("ROLLBACK");
      }
    },
    listSummaries() {
      return database
        .prepare(
          `SELECT id,payload,${documentMetadataFields} FROM slide_decks WHERE ${owned} ORDER BY updated_at DESC,id`,
        )
        .all()
        .map(({ payload, ...row }) => {
          const deck = parseDocument(
            SlideDeckSchema,
            z.string().parse(payload),
            UuidV4Schema.parse(row.id),
          );
          return SlideDeckSummarySchema.parse({
            ...row,
            title: deck.title,
            themeId: deck.theme,
            slideCount: deck.sections.reduce((n, s) => n + s.slides.length, 0),
          });
        });
    },
    save(value: SlideDeck, metadata?: DocumentMetadataUpdate, expectedRevision?: string) {
      const deck = SlideDeckSchema.parse(value);
      const documents = new Map<string, SourceDocument>();
      function validate(
        references: readonly SourceReference[],
        level: "deck" | "section" | "slide",
      ): void {
        for (const reference of references) {
          const id = reference.documentId.toLowerCase();
          const document = documents.get(id) ?? sources.get(id)?.document;
          if (!document) throw new SlideSourceUnavailableError(level, "document");
          if (!sourceReferenceResolves(reference, document)) {
            throw new SlideSourceUnavailableError(level, "segment");
          }
          documents.set(id, document);
        }
      }

      // Share the write lock used by source deletion from validation through persistence.
      database.exec("BEGIN IMMEDIATE");
      try {
        checkRevision(database, "slide_decks", deck.id, expectedRevision, "save");
        rejectForeignId(database, "slide_decks", deck.id);
        validate(deck.sourceReferences, "deck");
        for (const section of deck.sections) {
          validate(section.sourceReferences, "section");
          for (const slide of section.slides) {
            validate(slide.sourceReferences, "slide");
            const visual = slideVisual(slide);
            if (visual?.kind === "figure" && !readFigure(visual))
              throw new SlideSourceUnavailableError("slide", "figure");
          }
        }
        const saved = decks.save(deck, metadata);
        database.exec("COMMIT");
        return saved;
      } finally {
        if (database.isTransaction) database.exec("ROLLBACK");
      }
    },
  };
}

export interface ExamAssessmentProvenanceRecord {
  readonly assessmentId: string;
  readonly generationMode: ExamGenerationMode;
  readonly confirmedBlueprintId: string;
  readonly createdAt: string;
}

export interface PersistedExamAssessmentWithProvenance {
  readonly assessment: ExamAssessment;
  readonly provenance?: ExamAssessmentProvenanceRecord;
}

function parseProvenanceRow(row: {
  readonly assessment_id?: unknown;
  readonly generation_mode?: unknown;
  readonly confirmed_blueprint_id?: unknown;
  readonly created_at?: unknown;
}): ExamAssessmentProvenanceRecord | undefined {
  if (row.generation_mode === null || row.generation_mode === undefined) {
    return undefined;
  }
  const parsedMode = ExamGenerationModeSchema.safeParse(row.generation_mode);
  if (!parsedMode.success) {
    throw new Error(`Unsupported persisted exam generation mode "${String(row.generation_mode)}".`);
  }
  return {
    assessmentId: UuidV4Schema.parse(row.assessment_id),
    generationMode: parsedMode.data,
    confirmedBlueprintId: UuidV4Schema.parse(row.confirmed_blueprint_id),
    createdAt: z.string().min(1).parse(row.created_at),
  };
}

function assessmentRepository(database: DatabaseSync) {
  const insert = database.prepare(`
    INSERT INTO assessments (id, payload,owner_user_id,created_at,updated_at,course_code,draft_status) VALUES (?, ?,pf_owner(),${timestamps},${timestamps},?,?)
    ON CONFLICT(id) DO NOTHING
  `);
  const insertProvenance = database.prepare(`
    INSERT INTO exam_assessment_provenance (
      assessment_id,
      generation_mode,
      confirmed_blueprint_id,
      created_at
    ) SELECT ?, ?, ?, ? WHERE pf_owner() IS NULL OR (
    EXISTS(SELECT 1 FROM assessments WHERE id=? AND owner_user_id=pf_owner()) AND
    EXISTS(SELECT 1 FROM exam_blueprints WHERE id=? AND owner_user_id=pf_owner()))
    ON CONFLICT(assessment_id) DO NOTHING
  `);
  function persistProvenance(
    assessmentId: string,
    generationMode: ExamGenerationMode,
    confirmedBlueprintId: string,
    createdAt: string,
  ) {
    const result = insertProvenance.run(
      assessmentId,
      generationMode,
      confirmedBlueprintId,
      createdAt,
      assessmentId,
      confirmedBlueprintId,
    );
    if (!result.changes && !selectProvenanceByAssessment.get(assessmentId))
      throw new RecordOwnershipConflictError();
  }
  const selectExamWithProvenance = database.prepare(`
    SELECT
      a.id AS id,
      a.payload AS payload,
      p.assessment_id AS assessment_id,
      p.generation_mode AS generation_mode,
      p.confirmed_blueprint_id AS confirmed_blueprint_id,
      p.created_at AS created_at
    FROM assessments a
    LEFT JOIN exam_assessment_provenance p ON p.assessment_id = a.id
    WHERE (pf_owner() IS NULL OR a.owner_user_id=pf_owner()) AND a.id = ?
      AND json_extract(a.payload, '$.kind') = 'exam'
  `);
  const listAllExamsWithProvenance = database.prepare(`
    SELECT
      a.id AS id,
      a.payload AS payload,
      p.assessment_id AS assessment_id,
      p.generation_mode AS generation_mode,
      p.confirmed_blueprint_id AS confirmed_blueprint_id,
      p.created_at AS created_at
    FROM assessments a
    LEFT JOIN exam_assessment_provenance p ON p.assessment_id = a.id
    WHERE (pf_owner() IS NULL OR a.owner_user_id=pf_owner()) AND json_extract(a.payload, '$.kind') = 'exam'
    ORDER BY a.rowid DESC
  `);
  const listExamsForBlueprintWithProvenance = database.prepare(`
    SELECT
      a.id AS id,
      a.payload AS payload,
      p.assessment_id AS assessment_id,
      p.generation_mode AS generation_mode,
      p.confirmed_blueprint_id AS confirmed_blueprint_id,
      p.created_at AS created_at
    FROM assessments a
    LEFT JOIN exam_assessment_provenance p ON p.assessment_id = a.id
    WHERE (pf_owner() IS NULL OR a.owner_user_id=pf_owner()) AND json_extract(a.payload, '$.kind') = 'exam'
      AND LOWER(json_extract(a.payload, '$.blueprintId')) = LOWER(?)
    ORDER BY a.rowid DESC
  `);
  const base = documentRepository(database, "assessments", AssessmentSchema);
  const selectAllAssessments = database.prepare(
    `SELECT id, payload,${documentMetadataFields} FROM assessments WHERE ${owned} ORDER BY id`,
  );
  const selectCourseCode = database.prepare(
    `SELECT course_code AS courseCode FROM assessments WHERE id = ? AND ${owned}`,
  );
  const selectProvenanceByAssessment = database.prepare(`
    SELECT
      assessment_id,
      generation_mode,
      confirmed_blueprint_id,
      created_at
    FROM exam_assessment_provenance
    WHERE assessment_id = ? AND assessment_id IN (SELECT id FROM assessments WHERE ${owned})
  `);
  const deleteAssessment = database.prepare(`DELETE FROM assessments WHERE id = ? AND ${owned}`);
  type JoinedExamRow = {
    readonly id: string;
    readonly payload: string;
    readonly assessment_id: string | null;
    readonly generation_mode: string | null;
    readonly confirmed_blueprint_id: string | null;
    readonly created_at: string | null;
  };
  const mapJoinedRow = (row: JoinedExamRow): PersistedExamAssessmentWithProvenance => {
    const assessment = parseDocument(ExamAssessmentSchema, row.payload, row.id);
    const provenance = parseProvenanceRow(row);
    return provenance !== undefined ? { assessment, provenance } : { assessment };
  };
  return {
    get: base.get,
    getWithRevision: base.getWithRevision,
    updateMetadata: base.updateMetadata,
    save(value: Assessment, metadata?: DocumentMetadataUpdate, expectedRevision?: string) {
      const assessment = AssessmentSchema.parse(value);
      const ownsTransaction = !database.isTransaction;
      if (ownsTransaction) {
        database.exec("BEGIN IMMEDIATE");
      }
      try {
        const current = base.getWithRevision(assessment.id);
        if (expectedRevision !== undefined && current?.revision !== expectedRevision)
          throw new RevisionConflictError();
        const existing = current?.value;
        if (existing !== undefined && existing.kind !== assessment.kind) {
          throw new Error("An existing assessment cannot change kind.");
        }

        const provRow = selectProvenanceByAssessment.get(assessment.id) as
          | {
              readonly assessment_id?: unknown;
              readonly generation_mode?: unknown;
              readonly confirmed_blueprint_id?: unknown;
              readonly created_at?: unknown;
            }
          | undefined;
        const provenance = provRow !== undefined ? parseProvenanceRow(provRow) : undefined;
        let assessmentToSave: Assessment = assessment;
        if (provenance !== undefined) {
          if (assessment.kind !== "exam") {
            throw new Error("An existing assessment cannot change kind.");
          }
          if (
            assessment.blueprintId === undefined ||
            assessment.blueprintId.toLowerCase() !== provenance.confirmedBlueprintId.toLowerCase()
          ) {
            throw new AssessmentProvenanceImmutableError(
              provenance.assessmentId,
              provenance.confirmedBlueprintId,
            );
          }

          if (existing !== undefined && existing.kind === "exam") {
            if (!sameSourceReferences(existing.sourceReferences, assessment.sourceReferences)) {
              throw new AssessmentProvenanceImmutableError(
                provenance.assessmentId,
                provenance.confirmedBlueprintId,
                "Cannot remove or modify instructional source references of a provenance-linked examination.",
              );
            }

            const existingNodeRefs = collectExamNodeSourceReferences(existing);
            const incomingNodeRefs = collectExamNodeSourceReferences(assessment);
            const retainedAssessmentRefs = [...assessment.sourceReferences];
            const assessmentRefKeys = new Set(
              assessment.sourceReferences.map(normalizeSourceReferenceKey),
            );

            for (const [nodeId, expectedRefs] of existingNodeRefs) {
              const actualRefs = incomingNodeRefs.get(nodeId);
              if (actualRefs !== undefined) {
                if (!sameSourceReferences(expectedRefs, actualRefs)) {
                  throw new AssessmentProvenanceImmutableError(
                    provenance.assessmentId,
                    provenance.confirmedBlueprintId,
                    "Cannot remove or modify instructional source references on surviving questions or groups of a provenance-linked examination.",
                  );
                }
              } else {
                // Retain historical source dependencies from removed questions/groups at
                // assessment level so structural editing cannot silently sever source protection.
                for (const ref of expectedRefs) {
                  const key = normalizeSourceReferenceKey(ref);
                  if (!assessmentRefKeys.has(key)) {
                    assessmentRefKeys.add(key);
                    retainedAssessmentRefs.push(ref);
                  }
                }
              }
            }

            if (retainedAssessmentRefs.length > assessment.sourceReferences.length) {
              assessmentToSave = ExamAssessmentSchema.parse({
                ...assessment,
                sourceReferences: retainedAssessmentRefs,
              });
            }
          }
        }

        const saved = base.save(assessmentToSave, metadata);
        if (ownsTransaction) {
          database.exec("COMMIT");
        }
        return saved;
      } catch (error) {
        if (ownsTransaction && database.isTransaction) {
          database.exec("ROLLBACK");
        }
        throw error;
      }
    },
    courseCode(id: string) {
      const row = selectCourseCode.get(id);
      return row ? DocumentMetadataResponseSchema.shape.courseCode.parse(row.courseCode) : null;
    },
    listWithMetadata() {
      return selectAllAssessments.all().map(({ payload, ...row }) => ({
        assessment: parseDocument(
          AssessmentSchema,
          z.string().parse(payload),
          UuidV4Schema.parse(row.id),
        ),
        ...DocumentMetadataResponseSchema.parse(row),
      }));
    },
    list(): Assessment[] {
      return selectAllAssessments.all().map((row) => {
        const { id, payload } = payloadRow.extend({ id: UuidV4Schema }).parse(row);
        return parseDocument(AssessmentSchema, payload, id);
      });
    },
    delete(id: string, expectedRevision?: string): boolean {
      const parsedId = UuidV4Schema.parse(id);
      const ownsTransaction = !database.isTransaction;
      if (ownsTransaction) {
        database.exec("BEGIN IMMEDIATE");
      }
      try {
        checkRevision(database, "assessments", parsedId, expectedRevision, "delete");
        const provRow = selectProvenanceByAssessment.get(parsedId) as
          | {
              readonly assessment_id?: unknown;
              readonly generation_mode?: unknown;
              readonly confirmed_blueprint_id?: unknown;
              readonly created_at?: unknown;
            }
          | undefined;
        const provenance = provRow !== undefined ? parseProvenanceRow(provRow) : undefined;
        if (provenance !== undefined) {
          throw new AssessmentProtectedDeleteError(
            provenance.assessmentId,
            provenance.confirmedBlueprintId,
          );
        }

        let deleted: boolean;
        try {
          deleted = deleteAssessment.run(parsedId).changes === 1;
        } catch (error) {
          if (error instanceof Error && /FOREIGN KEY constraint failed/i.test(error.message)) {
            throw new AssessmentProtectedDeleteError(parsedId);
          }
          throw error;
        }
        if (ownsTransaction) {
          database.exec("COMMIT");
        }
        return deleted;
      } catch (error) {
        if (ownsTransaction && database.isTransaction) {
          database.exec("ROLLBACK");
        }
        throw error;
      }
    },
    create(value: Assessment, metadata?: DocumentMetadataUpdate): void {
      const assessment = AssessmentSchema.parse(value);
      // The NOCASE primary key arbitrates UUID identity across SQLite connections.
      if (
        insert.run(assessment.id, JSON.stringify(assessment), ...metadataValues(metadata))
          .changes === 0
      ) {
        rejectForeignId(database, "assessments", assessment.id);
        throw new AssessmentAlreadyExistsError();
      }
    },
    createGeneratedExam(
      input: {
        readonly assessment: ExamAssessment;
        readonly generationMode: ExamGenerationMode;
        readonly confirmedBlueprintId: string;
        readonly createdAt?: string;
      },
      metadata?: DocumentMetadataUpdate,
    ): ExamAssessmentProvenanceRecord {
      const assessment = ExamAssessmentSchema.parse(input.assessment);
      const generationMode = ExamGenerationModeSchema.parse(input.generationMode);
      const confirmedBlueprintId = UuidV4Schema.parse(input.confirmedBlueprintId);
      const createdAt = input.createdAt ?? new Date().toISOString();
      database.exec("BEGIN IMMEDIATE");
      try {
        if (
          insert.run(assessment.id, JSON.stringify(assessment), ...metadataValues(metadata))
            .changes === 0
        ) {
          rejectForeignId(database, "assessments", assessment.id);
          throw new AssessmentAlreadyExistsError();
        }
        persistProvenance(assessment.id, generationMode, confirmedBlueprintId, createdAt);
        database.exec("COMMIT");
      } catch (error) {
        if (database.isTransaction) {
          database.exec("ROLLBACK");
        }
        throw error;
      }
      return {
        assessmentId: assessment.id,
        generationMode,
        confirmedBlueprintId,
        createdAt,
      };
    },
    recordExamProvenance(input: {
      readonly assessmentId: string;
      readonly generationMode: ExamGenerationMode;
      readonly confirmedBlueprintId: string;
      readonly createdAt?: string;
    }): void {
      const assessmentId = UuidV4Schema.parse(input.assessmentId);
      const generationMode = ExamGenerationModeSchema.parse(input.generationMode);
      const confirmedBlueprintId = UuidV4Schema.parse(input.confirmedBlueprintId);
      const createdAt = input.createdAt ?? new Date().toISOString();
      persistProvenance(assessmentId, generationMode, confirmedBlueprintId, createdAt);
    },
    getExam(id: string): ExamAssessment | undefined {
      const found = base.get(id);
      return found?.kind === "exam" ? found : undefined;
    },
    getExamWithProvenance(id: string): PersistedExamAssessmentWithProvenance | undefined {
      const row = selectExamWithProvenance.get(id) as JoinedExamRow | undefined;
      return row === undefined ? undefined : mapJoinedRow(row);
    },
    listExams(blueprintId?: string): ExamAssessment[] {
      const rows = (
        blueprintId !== undefined
          ? listExamsForBlueprintWithProvenance.all(blueprintId)
          : listAllExamsWithProvenance.all()
      ) as JoinedExamRow[];
      return rows.map((row) => parseDocument(ExamAssessmentSchema, row.payload, row.id));
    },
    listExamsWithProvenance(blueprintId?: string): PersistedExamAssessmentWithProvenance[] {
      const rows = (
        blueprintId !== undefined
          ? listExamsForBlueprintWithProvenance.all(blueprintId)
          : listAllExamsWithProvenance.all()
      ) as JoinedExamRow[];
      return rows.map(mapJoinedRow);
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
): readonly {
  readonly descriptor: SourceVisualAsset;
  readonly mapping: SourceVisualAssetMapping;
}[] {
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

  const orderedPairs: {
    readonly descriptor: SourceVisualAsset;
    readonly mapping: SourceVisualAssetMapping;
  }[] = [];
  for (const descriptor of descriptors) {
    const storageKey = incomingByLowerId.get(descriptor.id.toLowerCase());
    if (storageKey === undefined) {
      throw new Error("A source document visual asset descriptor is missing its storage mapping.");
    }
    orderedPairs.push({
      descriptor,
      mapping: {
        assetId: descriptor.id,
        storageKey,
      },
    });
  }
  return orderedPairs;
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
  readExactVisualFile?: RetainedVisualFileReader,
) {
  const select = database.prepare(
    `SELECT payload, original_file_key FROM source_documents WHERE id = ? AND ${owned}`,
  );
  const selectOwnedId = database.prepare(
    `SELECT 1 FROM source_documents WHERE id = ? AND ${owned}`,
  );
  const listPage = database.prepare(`
    SELECT id,${sourceFields}, listing
    FROM source_documents d JOIN source_understanding ON source_id=d.id
    WHERE ${owned} AND d.rowid <= CASE WHEN ? IS NULL THEN 9223372036854775807
      ELSE (SELECT rowid - 1 FROM source_documents WHERE id = ? AND ${owned})
    END
    ORDER BY d.rowid DESC
    LIMIT ?
  `);
  const insert = database.prepare(
    `INSERT INTO source_documents (id, payload, original_file_key,owner_user_id,created_at,updated_at,course_code,draft_status) VALUES (?, ?, ?,pf_owner(),${timestamps},${timestamps},?,?)`,
  );
  const importCourse = database.prepare(
    "SELECT code FROM courses WHERE owner_user_id = pf_owner() AND code = ? COLLATE NOCASE",
  );
  function insertDocument(
    document: SourceDocument,
    key: PrivateFileKey | null,
    metadata?: DocumentMetadataUpdate,
  ) {
    rejectForeignId(database, "source_documents", document.id);
    const [course, status] = metadataValues(metadata);
    // A course can disappear while the document is being read. Check inside the import transaction.
    const code =
      key && course && currentOwnerId() ? (importCourse.get(course)?.code ?? null) : course;
    insert.run(document.id, JSON.stringify(document), key, code, status);
    indexSource(database, document);
  }
  const attachOriginal = database.prepare(
    `UPDATE source_documents SET original_file_key = ?,updated_at=${timestamps} WHERE id = ? AND ${owned}`,
  );
  const reference = database.prepare("SELECT 1 FROM source_documents WHERE original_file_key = ?");
  const selectVisualAssetsBySource = database.prepare(
    `SELECT asset_id, storage_key FROM source_visual_assets WHERE source_id = ? AND source_id IN (SELECT id FROM source_documents WHERE ${owned}) ORDER BY rowid ASC`,
  );
  const selectVisualAsset = database.prepare(
    `SELECT asset_id, storage_key FROM source_visual_assets WHERE source_id = ? AND source_id IN (SELECT id FROM source_documents WHERE ${owned}) AND asset_id = ?`,
  );
  const insertVisualAsset = database.prepare(
    "INSERT INTO source_visual_assets (asset_id, source_id, storage_key) VALUES (?, ?, ?)",
  );
  const visualKeyReference = database.prepare(
    "SELECT 1 FROM source_visual_assets WHERE storage_key = ?",
  );
  const hasUsageAttemptsTable =
    database
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'ai_usage_attempts'")
      .get() !== undefined;
  const hasBlueprintDraftsTable =
    database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'exam_blueprint_drafts'",
      )
      .get() !== undefined;
  const hasBlueprintConfirmationsTable =
    database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'exam_blueprint_confirmations'",
      )
      .get() !== undefined;
  const sameSourceOwner =
    "owner_user_id IS (SELECT owner_user_id FROM source_documents WHERE id = :sourceId)";
  const planCitesSource = `(
    source_document_id = :sourceId
    OR EXISTS (
      SELECT 1 FROM json_tree(working_draft_payload)
      WHERE key = 'documentId' AND atom = :sourceId COLLATE NOCASE
    )
    OR EXISTS (
      SELECT 1 FROM json_tree(original_candidate_payload)
      WHERE key = 'documentId' AND atom = :sourceId COLLATE NOCASE
    )
  )`;
  const countBlueprintDraftRefs = hasBlueprintDraftsTable
    ? database.prepare(`
        SELECT COUNT(*) AS count
        FROM exam_blueprint_drafts
        WHERE ${sameSourceOwner} AND ${planCitesSource}
      `)
    : undefined;
  const countBlueprintConfirmationRefs = hasBlueprintConfirmationsTable
    ? database.prepare(
        "SELECT COUNT(*) AS count FROM exam_blueprint_confirmations WHERE source_document_id = :sourceId",
      )
    : undefined;
  const countVisualAssetRefs = database.prepare(
    "SELECT COUNT(*) AS count FROM source_visual_assets WHERE source_id = :sourceId",
  );
  const countUsageAttemptRefs = hasUsageAttemptsTable
    ? database.prepare(`
        SELECT COUNT(*) AS count
        FROM ai_usage_attempts
        WHERE finalized_source_id = :sourceId
           OR prospective_source_id = :sourceId
           OR visual_asset_id IN (
             SELECT asset_id FROM source_visual_assets WHERE source_id = :sourceId
           )
      `)
    : undefined;
  const selectUnconfirmedBlueprints = hasBlueprintConfirmationsTable
    ? database.prepare(`
        SELECT b.payload
        FROM exam_blueprints b
        WHERE ${sameSourceOwner} AND NOT EXISTS (
          SELECT 1
          FROM exam_blueprint_confirmations c
          WHERE c.blueprint_id = b.id AND c.source_document_id = :sourceId
        )
      `)
    : database.prepare(`SELECT payload FROM exam_blueprints WHERE ${sameSourceOwner}`);
  const selectSourceOwnerAssessments = database.prepare(
    `SELECT payload FROM assessments WHERE ${sameSourceOwner}`,
  );
  const selectSourceOwnerSlideDecks = database.prepare(
    `SELECT payload FROM slide_decks WHERE ${sameSourceOwner}`,
  );
  const deleteSourceStmt = database.prepare(
    `DELETE FROM source_documents WHERE id = ? AND ${owned}`,
  );
  const selectUsageAttemptsForProspective = hasUsageAttemptsTable
    ? database.prepare(
        "SELECT attempt_id, finalized_source_id FROM ai_usage_attempts WHERE prospective_source_id = ?",
      )
    : undefined;
  const associateUsageAttemptsStmt = hasUsageAttemptsTable
    ? database.prepare(
        "UPDATE ai_usage_attempts SET finalized_source_id = ? WHERE prospective_source_id = ? AND (finalized_source_id IS NULL OR finalized_source_id = ?)",
      )
    : undefined;

  function associateMatchingUsageAttemptsInTx(documentId: string): void {
    if (!selectUsageAttemptsForProspective || !associateUsageAttemptsStmt) {
      return;
    }
    const prospectiveLower = documentId.toLowerCase();
    const rows = selectUsageAttemptsForProspective.all(prospectiveLower) as Array<{
      readonly attempt_id?: unknown;
      readonly finalized_source_id?: unknown;
    }>;
    for (const row of rows) {
      if (
        typeof row.finalized_source_id === "string" &&
        row.finalized_source_id.toLowerCase() !== prospectiveLower
      ) {
        throw new Error(
          `Usage attempt "${String(row.attempt_id)}" is already linked to a different finalized source.`,
        );
      }
    }
    if (rows.length > 0) {
      associateUsageAttemptsStmt.run(documentId, prospectiveLower, documentId);
    }
  }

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

  function readCount(
    statement: ReturnType<DatabaseSync["prepare"]> | undefined,
    sourceId: string,
  ): number {
    if (!statement) return 0;
    const row = statement.get({ sourceId }) as { readonly count?: unknown } | undefined;
    return typeof row?.count === "number" ? row.count : 0;
  }

  function countStandaloneBlueprintReferences(sourceId: string): number {
    const lowerSourceId = sourceId.toLowerCase();
    let count = 0;
    for (const row of selectUnconfirmedBlueprints.all({ sourceId })) {
      const blueprint = ExamBlueprintSchema.parse(JSON.parse(payloadRow.parse(row).payload));
      if (referencesSource(blueprint.structuralSourceReferences, lowerSourceId)) {
        count += 1;
      }
    }
    return count;
  }

  function sourceOwnerAssessments(sourceId: string): Assessment[] {
    return selectSourceOwnerAssessments
      .all({ sourceId })
      .map((row) => AssessmentSchema.parse(JSON.parse(payloadRow.parse(row).payload)));
  }

  function referencingSlideDecks(sourceId: string): SlideDeck[] {
    const lowerSourceId = sourceId.toLowerCase();
    return selectSourceOwnerSlideDecks
      .all({ sourceId })
      .map((row) => SlideDeckSchema.parse(JSON.parse(payloadRow.parse(row).payload)))
      .filter((deck) => slideDeckReferencesSource(deck, lowerSourceId));
  }

  function deletionContext(id: string, fileName: string): SourceDeletionContext {
    const sourceId = UuidV4Schema.parse(id);
    const lowerSourceId = sourceId.toLowerCase();
    const plans = database
      .prepare(
        `SELECT id, revision, json_extract(working_draft_payload, '$.title') AS title,
          ${sameSourceOwner} AS own,
          source_document_id = :sourceId AS direct,
          EXISTS (SELECT 1 FROM exam_blueprint_confirmations WHERE draft_id = d.id) AS confirmed
        FROM exam_blueprint_drafts d
        WHERE source_document_id = :sourceId OR (${sameSourceOwner} AND ${planCitesSource})
        ORDER BY updated_at DESC, id`,
      )
      .all({ sourceId })
      .map((row) => {
        const plan = planRow.parse(row);
        return { ...plan, title: plan.title?.trim() || fileName };
      });
    const planIds = new Set(plans.filter((plan) => plan.own).map((plan) => plan.id.toLowerCase()));
    const confirmations = database
      .prepare(
        "SELECT blueprint_id, draft_id FROM exam_blueprint_confirmations WHERE source_document_id = ?",
      )
      .all(sourceId)
      .map((row) => ({
        blueprintId: String(row.blueprint_id).toLowerCase(),
        draftId: String(row.draft_id).toLowerCase(),
      }));
    const confirmedIds = new Set(confirmations.map((item) => item.blueprintId));
    const hasProvenance = database.prepare(
      "SELECT 1 FROM exam_assessment_provenance WHERE assessment_id = ?",
    );
    const assessments = sourceOwnerAssessments(sourceId)
      .filter(
        (item) =>
          assessmentReferencesSource(item, lowerSourceId) ||
          (item.kind === "exam" &&
            item.blueprintId !== undefined &&
            confirmedIds.has(item.blueprintId.toLowerCase())),
      )
      .map((item) => ({
        kind: item.kind,
        title: item.title,
        removable: hasProvenance.get(item.id) === undefined,
      }));
    return {
      uses: [
        ...assessments.filter((item) => item.kind === "exam"),
        ...assessments.filter((item) => item.kind === "quiz"),
        ...referencingSlideDecks(sourceId).map(({ title }) => ({
          kind: "presentation" as const,
          title,
          removable: true,
        })),
        ...plans
          .filter((plan) => plan.own && plan.confirmed)
          .map(({ title }) => ({ kind: "confirmed-plan" as const, title, removable: false })),
      ],
      otherRecords:
        plans.some((plan) => !plan.own || (!plan.direct && !plan.confirmed)) ||
        confirmations.some((item) => !planIds.has(item.draftId)) ||
        countStandaloneBlueprintReferences(sourceId) > 0,
      usageRecords: readCount(countUsageAttemptRefs, sourceId) > 0,
      unconfirmedPlans: plans
        .filter((plan) => plan.own && plan.direct && !plan.confirmed)
        .map(({ id, revision, title }) => ({ id, revision, title })),
    };
  }

  function countReferences(sourceId: string): SourceDocumentReferenceCounts {
    const parsedId = UuidV4Schema.parse(sourceId);
    return {
      blueprintDraftCount: readCount(countBlueprintDraftRefs, parsedId),
      blueprintConfirmationCount: readCount(countBlueprintConfirmationRefs, parsedId),
      standaloneBlueprintCount: countStandaloneBlueprintReferences(parsedId),
      assessmentCount: sourceOwnerAssessments(parsedId).filter((item) =>
        assessmentReferencesSource(item, parsedId.toLowerCase()),
      ).length,
      slideDeckCount: referencingSlideDecks(parsedId).length,
      visualAssetCount: readCount(countVisualAssetRefs, parsedId),
      usageAttemptCount: readCount(countUsageAttemptRefs, parsedId),
    };
  }

  return {
    ...sourceUnderstandingRepository(database),
    deletionContext,
    exists(id: string) {
      return selectOwnedId.get(id) !== undefined;
    },
    get,
    getVisualAssets,
    getVisualAsset,
    readVisualAsset(sourceId: string, assetId: string) {
      const document = get(sourceId.toLowerCase())?.document;
      const asset = document?.ingestion?.visualAssets.find(
        (item) => item.id.toLowerCase() === assetId.toLowerCase(),
      );
      if (!document || !asset) return { kind: "not-found" } as const;
      const mapping = getVisualAsset(document.id, asset.id);
      if (!mapping) return { kind: "not-found" } as const;
      const { mimeType, byteLength } = asset;
      if (mimeType !== "image/png" && mimeType !== "image/jpeg")
        return { kind: "integrity-error" } as const;
      try {
        const result = readExactVisualFile?.(
          mapping.storageKey,
          byteLength,
          DEC002_NATIVE_PDF_LIMITS.maxVisualAssetBytes,
        );
        if (!result?.ok) return { kind: "integrity-error" } as const;
        verifyVisualAssetBytesAgainstDescriptor(result.bytes, asset);
        return { kind: "ok", bytes: result.bytes, mimeType } as const;
      } catch {
        return { kind: "integrity-error" } as const;
      }
    },
    countReferences(id: string) {
      if (!select.get(id))
        return {
          blueprintDraftCount: 0,
          blueprintConfirmationCount: 0,
          standaloneBlueprintCount: 0,
          assessmentCount: 0,
          slideDeckCount: 0,
          visualAssetCount: 0,
          usageAttemptCount: 0,
        };
      return countReferences(id);
    },
    assignCourse(input: SourceAssignment) {
      const { ids, courseCode } = SourceAssignmentSchema.parse(input);
      database.exec("BEGIN IMMEDIATE");
      try {
        const sources = database
          .prepare(
            `UPDATE source_documents SET course_code=?,updated_at=${timestamps}
             WHERE id IN (SELECT value FROM json_each(?)) AND ${owned}
             RETURNING id,${sourceFields}`,
          )
          .all(courseCode, JSON.stringify(ids));
        const result = SourceAssignmentResponseSchema.parse({ sources });
        database.exec("COMMIT");
        return result;
      } catch (error) {
        if (database.isTransaction) database.exec("ROLLBACK");
        throw error;
      }
    },
    updateMetadata(id: string, metadata: SourceMetadataUpdate) {
      const patch = SourceMetadataUpdateSchema.parse(metadata);
      const row = database
        .prepare(
          `UPDATE source_documents SET course_code=CASE WHEN ? THEN ? ELSE course_code END,draft_status=coalesce(?,draft_status),title=coalesce(?,title),category=CASE WHEN ? THEN ? ELSE category END,updated_at=${timestamps} WHERE id=? AND ${owned} RETURNING id,${sourceFields}`,
        )
        .get(
          Number(patch.courseCode !== undefined),
          patch.courseCode ?? null,
          patch.status ?? null,
          patch.title ?? null,
          Number(patch.category !== undefined),
          patch.category ?? null,
          id,
        );
      return row && SourceMetadataSchema.parse(row);
    },
    delete(id: string): boolean {
      const parsedId = UuidV4Schema.safeParse(id);
      if (!parsedId.success) {
        return false;
      }
      database.exec("BEGIN IMMEDIATE");
      try {
        const existing = get(parsedId.data);
        if (existing === undefined) {
          database.exec("COMMIT");
          return false;
        }
        const references = countReferences(existing.document.id);
        if (
          references.blueprintDraftCount > 0 ||
          references.blueprintConfirmationCount > 0 ||
          references.standaloneBlueprintCount > 0 ||
          references.assessmentCount > 0 ||
          references.slideDeckCount > 0 ||
          references.visualAssetCount > 0 ||
          references.usageAttemptCount > 0
        ) {
          throw new SourceDocumentInUseError(existing.document.id, references);
        }
        const deleted = deleteSourceStmt.run(existing.document.id).changes > 0;
        database.exec("COMMIT");
        return deleted;
      } catch (error) {
        if (database.isTransaction) {
          database.exec("ROLLBACK");
        }
        throw error;
      }
    },
    list(cursor?: string): SourceList {
      const id = cursor === undefined ? null : UuidV4Schema.parse(cursor);
      const rows = listPage.all(id, id, SOURCE_LIST_PAGE_SIZE + 1);
      return SourceListSchema.parse({
        sources: rows.slice(0, SOURCE_LIST_PAGE_SIZE).map(({ listing, ...row }) => {
          const { fileName, ...summary }: Record<string, unknown> = JSON.parse(
            z.string().parse(listing),
          );
          const displayName = typeof fileName === "string" ? win32.basename(fileName) : "";
          return {
            ...summary,
            ...row,
            ...(displayName.trim() && displayName !== "." && displayName !== ".."
              ? { fileName: displayName.slice(0, 255) }
              : {}),
          };
        }),
        ...(rows.length > SOURCE_LIST_PAGE_SIZE
          ? { nextCursor: rows[SOURCE_LIST_PAGE_SIZE - 1]?.id }
          : {}),
      });
    },
    save(
      value: SourceDocument,
      originalFileKey?: PrivateFileKey,
      metadata?: DocumentMetadataUpdate,
    ): void {
      const document = SourceDocumentSchema.parse(value);
      if ((document.ingestion?.visualAssets.length ?? 0) > 0) {
        throw new Error(
          "Sources with visual assets must be saved through saveWithVisualAssets with verified retained visual files.",
        );
      }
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
          insertDocument(document, key, metadata);
        } else if (
          !isDeepStrictEqual(
            comparableSourceSnapshot(existing.document),
            comparableSourceSnapshot(document),
          )
        ) {
          throw new Error("A saved source already has a different snapshot with this ID.");
        } else if (getVisualAssets(document.id).length > 0) {
          throw new Error(
            "A saved source with visual asset associations cannot be modified through save().",
          );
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
      metadata?: DocumentMetadataUpdate,
    ): void {
      const document = SourceDocumentSchema.parse(value);
      const key = PrivateFileKeySchema.parse(originalFileKey);
      const normalizedPairs = normalizeAndValidateVisualMappings(document, visualAssets);
      const normalizedMappings = normalizedPairs.map((pair) => pair.mapping);

      database.exec("BEGIN IMMEDIATE");
      try {
        if (!originalFileExists(key)) {
          throw new Error("The original file is missing from private source storage.");
        }
        for (const { descriptor, mapping } of normalizedPairs) {
          if (readExactVisualFile === undefined) {
            throw new Error(
              "Private visual storage reader is required to verify retained visual assets.",
            );
          }
          const inspected = readExactVisualFile(
            mapping.storageKey,
            descriptor.byteLength,
            DEC002_NATIVE_PDF_LIMITS.maxVisualAssetBytes,
          );
          if (!inspected.ok) {
            if (inspected.reason === "missing") {
              throw new Error("A visual asset file is missing from private visual storage.");
            }
            throw new Error(
              `Retained visual asset byte length (${String(inspected.actualSize ?? "unknown")}) does not match descriptor (${descriptor.byteLength}).`,
            );
          }
          verifyVisualAssetBytesAgainstDescriptor(inspected.bytes, descriptor);
        }
        const existing = get(document.id);
        if (existing === undefined) {
          insertDocument(document, key, metadata);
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
        associateMatchingUsageAttemptsInTx(document.id);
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
        const existingHasVisuals =
          existing !== undefined &&
          ((existing.document.ingestion?.visualAssets.length ?? 0) > 0 ||
            getVisualAssets(document.id).length > 0);
        const committed =
          !existingHasVisuals &&
          (document.ingestion?.visualAssets.length ?? 0) === 0 &&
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
  readExactVisualFile?: RetainedVisualFileReader,
  storage?: RemovalStorage,
) {
  configureOwnership(database);
  const sources = sourceRepository(
    database,
    originalFileExists,
    visualFileExists,
    readExactVisualFile,
  );
  return {
    ...createAccountRepositories(database, storage),
    assessments: assessmentRepository(database),
    blueprints: documentRepository(database, "exam_blueprints", ExamBlueprintSchema),
    slideDecks: slideDeckRepository(database, sources),
    sources,
    examBlueprintLifecycle: createExamBlueprintLifecycleRepository(database),
  };
}
