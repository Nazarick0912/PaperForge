import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createCanvas } from "@napi-rs/canvas";
import {
  AssessmentSchema,
  SlideDeckSchema,
  projectSourceSegmentText,
  sourceReferenceResolves,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  ConfirmedBlueprintImmutableError,
  ExamBlueprintDraftRevisionConflictError,
  ExamBlueprintDuplicateConfirmationError,
  SourceDocumentInUseError,
  openLocalPersistence,
  UsageLedgerDispatchRefusedError,
  UsageLedgerOwnershipError,
  type SourceVisualAssetMapping,
} from "../src/infrastructure/database/index.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { AssessmentAlreadyExistsError } from "../src/infrastructure/database/repositories.js";
import { openPrivateStorage, type PrivateFileKey } from "../src/infrastructure/storage/index.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { resolveSourceContext } from "../src/services/source-context.js";

function makeRealPng(width: number, height: number, fillHex: string): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = fillHex;
  ctx.fillRect(0, 0, width, height);
  return canvas.toBuffer("image/png");
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-persistence-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("local persistence", () => {
  it.each(["slides", "exam", "quiz", "blueprint"] as const)(
    "protects PDFs referenced by a saved %s",
    (kind) => {
      const { slides, exam, quiz, sources } = createServiceFixtures();
      const local = openLocalPersistence(root);
      try {
        const { slideDecks, assessments, blueprints } = local.repositories;
        const pdf = kind === "blueprint" ? sources.partialPastPaper : sources.instructional;
        const bytes = Buffer.from("Synthetic PDF");
        local.persistSourceImport(pdf, bytes, () => {});
        // Leave the citation only in nested slide/section references.
        if (kind === "slides")
          slideDecks.save({ ...slides.deck, sourceReferences: [{ documentId: randomUUID() }] });
        if (kind === "exam") assessments.save(exam.assessment);
        if (kind === "quiz") assessments.save(quiz.assessment);
        if (kind === "blueprint") blueprints.save(exam.blueprint);
        expect(local.deleteUploadedPdf(pdf.id.toUpperCase())).toBe("in-use");
        const saved = local.repositories.sources.get(pdf.id)!;
        expect(saved.document).toEqual(pdf);
        expect(local.sourceFiles.read(saved.originalFileKey!)).toEqual(bytes);
        if (kind === "slides")
          expect(slideDecks.get(slides.deck.id)?.sections).toEqual(slides.deck.sections);
        if (kind === "exam") expect(assessments.get(exam.assessment.id)).toEqual(exam.assessment);
        if (kind === "quiz") expect(assessments.get(quiz.assessment.id)).toEqual(quiz.assessment);
        if (kind === "blueprint") expect(blueprints.get(exam.blueprint.id)).toEqual(exam.blueprint);
      } finally {
        local.close();
      }
    },
  );

  it("cleans up the uploaded copy and retained visuals by ID without touching another PDF or its original", () => {
    const local = openLocalPersistence(root);
    const fixture = buildEnrichedVisualFixture();
    const bytes = Buffer.from("%PDF-1.7 synthetic");
    const outside = path.join(root, "original.pdf");
    writeFileSync(outside, bytes);
    try {
      const mappings = local.persistPdfImportWithVisualAssets(fixture, bytes, () => {});
      const key = local.repositories.sources.get(fixture.document.id)!.originalFileKey!;
      const other = buildEnrichedVisualFixture();
      const otherAssets = local.persistPdfImportWithVisualAssets(other, bytes, () => {});
      expect(local.deleteUploadedPdf(fixture.document.id.toUpperCase())).toBe("deleted");
      expect(local.sourceFiles.exists(key)).toBe(false);
      expect(local.repositories.sources.getVisualAssets(fixture.document.id)).toEqual([]);
      expect(mappings.every((m) => !local.sourceVisualFiles.exists(m.storageKey))).toBe(true);
      expect(otherAssets.every((m) => local.sourceVisualFiles.exists(m.storageKey))).toBe(true);
      expect(existsSync(outside)).toBe(true);
    } finally {
      local.close();
    }
    const reopened = openLocalPersistence(root);
    try {
      expect(reopened.repositories.sources.get(fixture.document.id)).toBeUndefined();
      expect(reopened.repositories.sources.list().sources).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });

  it("refuses non-uploaded snapshots, non-PDFs, and private files with extra links", () => {
    const local = openLocalPersistence(root);
    const pdf = createServiceFixtures().sources.instructional;
    try {
      local.repositories.sources.save(pdf);
      expect(local.deleteUploadedPdf(pdf.id)).toBe("protected");
      const office = {
        ...pdf,
        id: randomUUID(),
        fileName: "lesson.docx",
        format: "docx" as const,
        segments: [{ id: randomUUID(), text: "Lesson" }],
      };
      local.persistSourceImport(office, Buffer.from("office"), () => {});
      expect(local.deleteUploadedPdf(office.id)).toBe("protected");
      const key = local.sourceFiles.write(Buffer.from("test"));
      local.repositories.sources.save(pdf, key);
      const privateFile = path.join(root, ".data", "sources", key);
      linkSync(privateFile, path.join(root, "other.pdf"));
      expect(() => local.deleteUploadedPdf(pdf.id)).toThrow();
      expect(local.repositories.sources.get(pdf.id)?.originalFileKey).toBe(key);
      expect(existsSync(privateFile)).toBe(true);
    } finally {
      local.close();
    }
  });

  it("keeps PDF usage records and their referenced document intact", () => {
    const local = openLocalPersistence(root);
    const pdf = createServiceFixtures().sources.instructional;
    try {
      local.persistSourceImport(pdf, Buffer.from("pdf"), () => {});
      const attemptId = randomUUID();
      expect(
        local.usageLedger.reserveAttempt({
          attemptId,
          jobId: randomUUID(),
          prospectiveSourceId: pdf.id,
          regionId: "p1",
          visualAssetId: randomUUID(),
          ownerProcessId: String(process.pid),
          requestedModel: "gemini-4-hydrogen",
          promptVersion: "exp07-prompt-v2",
          responseSchemaVersion: "exp07-response-v2",
          accountingMonth: "2026-12",
          pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
          usdToMyrRate: 5,
          reservedMicroMyr: 100_000,
          createdAt: "2026-12-06T12:07:00.000Z",
          limits: {
            effectiveMonthlyCapMicroMyr: 2_500_000,
            perDocumentCapMicroMyr: 1_000_000,
            maxAttemptsPerDocument: 5,
          },
        }).ok,
      ).toBe(true);
      const before = local.usageLedger.get(attemptId);
      expect(local.deleteUploadedPdf(pdf.id)).toBe("accounting");
      expect(local.usageLedger.get(attemptId)).toEqual(before);
      expect(local.repositories.sources.get(pdf.id)?.document).toEqual(pdf);
    } finally {
      local.close();
    }
  });

  it("reopens all document families and source originals in one database", () => {
    const { exam, quiz, slides, sources } = createServiceFixtures();
    const original = Buffer.from("Synthetic source contents");
    const first = openLocalPersistence(root, ".data/workspace-03");
    let originalKey;
    try {
      first.repositories.assessments.save(exam.assessment);
      first.repositories.assessments.save(quiz.assessment);
      first.repositories.blueprints.save(exam.blueprint);
      first.repositories.slideDecks.save(slides.deck);
      originalKey = first.sourceFiles.write(original);
      first.repositories.sources.save(sources.instructional, originalKey);
    } finally {
      first.close();
    }

    const second = openLocalPersistence(root, ".data/workspace-03");
    try {
      expect(second.repositories.assessments.get(exam.assessment.id.toUpperCase())).toEqual(
        exam.assessment,
      );
      expect(second.repositories.assessments.get(quiz.assessment.id)).toEqual(quiz.assessment);
      expect(second.repositories.blueprints.get(exam.blueprint.id)).toEqual(exam.blueprint);
      expect(second.repositories.slideDecks.get(slides.deck.id)).toEqual(slides.deck);
      expect(second.repositories.sources.get(sources.instructional.id)).toEqual({
        document: sources.instructional,
        originalFileKey: originalKey,
      });
      expect(second.sourceFiles.read(originalKey)).toEqual(original);
      expect(second.repositories.sources.get(sources.unusableScan.id)).toBeUndefined();
    } finally {
      second.close();
    }
    expect(existsSync(path.join(root, ".data", "workspace-03", "paperforge.sqlite"))).toBe(true);
  });

  it("preserves a saved draft when validation or an assessment-kind change fails", () => {
    const { exam, quiz } = createServiceFixtures();
    const store = openLocalPersistence(root);
    try {
      const repository = store.repositories.assessments;
      repository.save(exam.assessment);
      expect(() => repository.save({ ...exam.assessment, title: "" })).toThrow();
      expect(() => repository.save({ ...quiz.assessment, id: exam.assessment.id })).toThrow();
      expect(repository.get(exam.assessment.id)).toEqual(exam.assessment);

      const edited = { ...exam.assessment, title: "Synthetic revised exam" };
      repository.save(edited);
      expect(repository.get(edited.id)).toEqual(edited);
    } finally {
      store.close();
    }
  });

  it("creates assessments atomically by case-insensitive ID while retaining save upserts", () => {
    const { exam, quiz } = createServiceFixtures();
    const local = openLocalPersistence(root);
    try {
      const { assessments } = local.repositories;
      const original = exam.assessment;
      const upperId = original.id.toUpperCase();
      expect(upperId).not.toBe(original.id);

      assessments.create(original);
      expect(() => assessments.create({ ...original, title: "Duplicate" })).toThrow(
        AssessmentAlreadyExistsError,
      );
      expect(() =>
        assessments.create({ ...original, id: upperId, title: "Case-variant duplicate" }),
      ).toThrow(AssessmentAlreadyExistsError);
      expect(assessments.get(upperId)).toStrictEqual(original);

      assessments.create(quiz.assessment);
      expect(assessments.get(quiz.assessment.id)).toStrictEqual(quiz.assessment);
      const edited = { ...original, id: upperId, title: "Edited exam" };
      assessments.save(edited);
      expect(assessments.get(original.id)).toStrictEqual(edited);
    } finally {
      local.close();
    }
  });

  it("validates canonically invalid assessments before insertion", () => {
    const { assessment } = createServiceFixtures().exam;
    const local = openLocalPersistence(root);
    try {
      const { assessments } = local.repositories;
      expect(() => assessments.create({ ...assessment, title: "" })).toThrow();
      expect(assessments.get(assessment.id)).toBeUndefined();
    } finally {
      local.close();
    }
  });

  it("normalizes absent optionals while preserving canonical quiz and slide values", () => {
    const { quiz, slides } = createServiceFixtures();
    const expectedQuiz = quiz.assessment;
    const expectedDeck = slides.deck;
    const question = expectedQuiz.questions[0];
    const section = expectedDeck.sections[0];
    if (question === undefined || section === undefined) {
      throw new Error("The quiz and slide fixtures must have content.");
    }
    delete question.cognitiveLevel;
    delete section.outlineSectionId;
    const quizWithUndefined = {
      ...expectedQuiz,
      questions: [{ ...question, cognitiveLevel: undefined }, ...expectedQuiz.questions.slice(1)],
    };
    const deckWithUndefined = {
      ...expectedDeck,
      sections: [{ ...section, outlineSectionId: undefined }, ...expectedDeck.sections.slice(1)],
    };
    expect(AssessmentSchema.parse(quizWithUndefined)).toStrictEqual(quizWithUndefined);
    expect(SlideDeckSchema.parse(deckWithUndefined)).toStrictEqual(deckWithUndefined);

    const first = openLocalPersistence(root);
    try {
      first.repositories.assessments.save(quizWithUndefined);
      first.repositories.slideDecks.save(deckWithUndefined);
    } finally {
      first.close();
    }

    const second = openLocalPersistence(root);
    try {
      expect(second.repositories.assessments.get(expectedQuiz.id)).toStrictEqual(expectedQuiz);
      expect(second.repositories.slideDecks.get(expectedDeck.id)).toStrictEqual(expectedDeck);
    } finally {
      second.close();
    }
  });

  it("preserves source attachment rules and accepts equivalent repeated saves", () => {
    const { sources } = createServiceFixtures();
    const { instructional } = sources;
    const snapshot = {
      ...instructional,
      segments: instructional.segments.map(({ id, text }) => ({ id, text })),
    };
    const store = openLocalPersistence(root);
    try {
      const key = store.sourceFiles.write(Buffer.from("Original synthetic content"));
      const otherOriginal = store.sourceFiles.write(Buffer.from("Different original"));
      const artifact = store.artifacts.write(Buffer.from("Temporary synthetic artifact"));
      const repository = store.repositories.sources;
      repository.save(snapshot);
      expect(repository.get(snapshot.id)).toStrictEqual({
        document: snapshot,
        originalFileKey: null,
      });
      expect(() => repository.save(snapshot, artifact)).toThrow("missing");
      expect(() =>
        repository.save({ ...snapshot, fileName: "Conflicting.pdf" }, otherOriginal),
      ).toThrow("different snapshot");
      expect(repository.get(snapshot.id)).toStrictEqual({
        document: snapshot,
        originalFileKey: null,
      });

      repository.save(
        {
          ...snapshot,
          id: snapshot.id.toUpperCase(),
          segments: snapshot.segments.map(({ id, text }) => ({
            text,
            id: id.toUpperCase(),
            locator: undefined,
          })),
        },
        key,
      );
      repository.save(snapshot);
      repository.save(snapshot, key);
      expect(() => repository.save(sources.partialPastPaper, key)).toThrow();
      expect(repository.get(sources.partialPastPaper.id)).toBeUndefined();
      expect(() => repository.save(snapshot, otherOriginal)).toThrow("different original");
      expect(repository.get(snapshot.id)).toStrictEqual({
        document: snapshot,
        originalFileKey: key,
      });
      expect(store.sourceFiles.read(key)?.toString()).toBe("Original synthetic content");
      expect(store.sourceFiles).not.toHaveProperty("remove");
      expect(store.artifacts.read(artifact)?.toString()).toBe("Temporary synthetic artifact");
      expect(store.artifacts.remove(artifact)).toBe(true);
      expect(store.artifacts.read(artifact)).toBeUndefined();
      expect(store.artifacts.remove(artifact)).toBe(false);
    } finally {
      store.close();
    }
  });

  it("preserves existing source reference content across reopen and fresh-ID re-extraction", () => {
    const snapshot = createServiceFixtures().sources.instructional;
    const segment = snapshot.segments[0];
    if (segment === undefined) {
      throw new Error("The instructional fixture must have a segment.");
    }
    const reference = { documentId: snapshot.id, segmentId: segment.id };
    const changed = {
      ...snapshot,
      segments: [
        { ...segment, text: "Synthetic re-extracted text" },
        ...snapshot.segments.slice(1),
      ],
    };
    const reextracted = {
      ...changed,
      id: randomUUID(),
      segments: changed.segments.map((item) => ({ ...item, id: randomUUID() })),
    };
    const original = Buffer.from("Synthetic original bytes");
    const first = openLocalPersistence(root);
    try {
      const originalKey = first.sourceFiles.write(original);
      first.repositories.sources.save(snapshot, originalKey);
      expect(() => first.repositories.sources.save(changed)).toThrow("different snapshot");
      expect(() =>
        first.repositories.sources.save({ ...snapshot, fileName: "Renamed.pdf" }),
      ).toThrow("different snapshot");
      expect(() =>
        first.repositories.sources.save({
          ...snapshot,
          segments: [...snapshot.segments].reverse(),
        }),
      ).toThrow("different snapshot");
      first.repositories.sources.save(reextracted, first.sourceFiles.write(original));
    } finally {
      first.close();
    }

    const second = openLocalPersistence(root);
    try {
      const stored = second.repositories.sources.get(snapshot.id)?.document;
      const subsequent = second.repositories.sources.get(reextracted.id)?.document;
      expect(stored).toStrictEqual(snapshot);
      expect(subsequent).toStrictEqual(reextracted);
      if (stored === undefined || subsequent === undefined) {
        throw new Error("Both snapshots must survive reopen.");
      }
      expect(sourceReferenceResolves(reference, stored)).toBe(true);
      expect(sourceReferenceResolves(reference, subsequent)).toBe(false);
      const resolved = resolveSourceContext([reference], [stored, subsequent]);
      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.context.sources[0]?.selectedSegments).toStrictEqual([segment]);
      }
    } finally {
      second.close();
    }
  });

  it("rolls back schema changes when a migration fails", () => {
    const { databasePath } = openPrivateStorage(root);
    const initial = new DatabaseSync(databasePath);
    try {
      initial.exec("CREATE TABLE source_documents (existing TEXT)");
    } finally {
      initial.close();
    }

    expect(() => openLocalPersistence(root)).toThrow();
    const after = new DatabaseSync(databasePath);
    try {
      expect(after.prepare("PRAGMA user_version").get()).toEqual({ user_version: 0 });
      expect(after.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()).toEqual([
        { name: "source_documents" },
      ]);
    } finally {
      after.close();
    }
  });

  it("refuses to open a database version it cannot interpret", () => {
    const { databasePath } = openPrivateStorage(root);
    const future = new DatabaseSync(databasePath);
    try {
      future.exec("PRAGMA user_version = 999");
    } finally {
      future.close();
    }
    expect(() => openLocalPersistence(root)).toThrow("newer version");
  });

  it("preserves the original error when SQLite rolls back a migration", () => {
    const database = new DatabaseSync(":memory:");
    try {
      database.exec(`
        CREATE TABLE existing_data (id INTEGER PRIMARY KEY);
        INSERT INTO existing_data VALUES (1);
        CREATE TRIGGER abort_migration BEFORE INSERT ON existing_data
        BEGIN
          SELECT RAISE(ROLLBACK, 'synthetic migration aborted');
        END;
      `);
      const exec = database.exec.bind(database);
      vi.spyOn(database, "exec")
        .mockImplementationOnce(exec)
        .mockImplementationOnce(() => exec("INSERT INTO existing_data VALUES (2)"));

      expect(() => migrate(database)).toThrow("synthetic migration aborted");
      expect(database.prepare("PRAGMA user_version").get()).toEqual({ user_version: 0 });
      expect(database.prepare("SELECT id FROM existing_data").all()).toEqual([{ id: 1 }]);
    } finally {
      database.close();
    }
  });

  it("validates saved content when loading it from SQLite", () => {
    const { assessment } = createServiceFixtures().exam;
    const { databasePath } = openPrivateStorage(root);
    const store = openLocalPersistence(root);
    const direct = new DatabaseSync(databasePath);
    try {
      store.repositories.assessments.save(assessment);
      direct.prepare("UPDATE assessments SET payload = ? WHERE id = ?").run("{}", assessment.id);
      expect(() => store.repositories.assessments.get(assessment.id)).toThrow();
    } finally {
      direct.close();
      store.close();
    }
  });

  it("uses SQLite schema version 2 while preserving legacy reads, enriched round-trips, UUID case equivalence, and snapshot immutability (PF-04.2 / PF42-D06)", () => {
    const legacyDoc = createServiceFixtures().sources.instructional;
    const origEmfBytes = Buffer.alloc(4096, 0x11);
    const derivedPngBytes = makeRealPng(640, 200, "#2466cc");
    const footnotePngBytes = makeRealPng(64, 48, "#228844");
    const unresolvedEmfBytes = Buffer.alloc(2048, 0x22);

    const docId = "d1000001-000a-4a01-8a01-0000000000a1";
    const seg1Id = "d1000001-000a-4a11-9a11-0000000000a1";
    const seg2Id = "d1000001-000a-4a12-aa12-0000000000a2";
    const origAssetId = "d1000001-000a-4a21-8a21-0000000000a1";
    const derivedAssetId = "d1000001-000a-4a22-9a22-0000000000a2";
    const footnoteAssetId = "d1000001-000a-4a23-aa23-0000000000a3";
    const unresolvedEmfAssetId = "d1000001-000a-4a24-ba24-0000000000a4";
    const auxId = "d1000001-000a-4a31-8a31-0000000000a1";
    const unresolvedId = "d1000001-000a-4a41-8a41-0000000000a1";

    const ev1: SourceSegmentEvidence = {
      segmentId: seg1Id,
      kind: "text",
      origin: "native",
      provenance: {
        kind: "docx",
        granularity: "structural-element",
        section: "body",
        elementId: "w:p[1]",
        paragraphNumber: 1,
        sourcePart: "word/document.xml",
      },
      extractionLosses: [
        {
          reason: "layout-loss",
          explanation: "Inline column tab stops collapsed to single spaces.",
          warningIndex: 1,
        },
      ],
    };
    const ev2: SourceSegmentEvidence = {
      segmentId: seg2Id,
      kind: "equation",
      origin: "ai",
      aiProvenance: {
        provider: "gemini",
        model: "gemini-2.5-flash",
        promptVersion: "v2",
      },
      provenance: {
        kind: "docx",
        granularity: "structural-element",
        section: "body",
        elementId: "w:p[2]/w:drawing[1]",
        sourcePart: "word/document.xml",
        relationshipId: "rId7",
      },
      visualAssetIds: [derivedAssetId],
      equation: {
        displayText: "X̄ <= 20.0",
        latex: { source: "\\bar{X} \\le 20.0", derivation: "inferred" },
      },
      interpretation: { summary: "Upper bound on sample mean." },
    };

    const enrichedDoc: SourceDocument = {
      id: docId,
      fileName: "Synthetic-Enriched-Persistence.docx",
      format: "docx",
      status: "partial",
      segments: [
        {
          id: seg1Id,
          text: "Native DOCX paragraph content.",
          locator: { kind: "docx-paragraph", paragraphNumber: 1 },
        },
        {
          id: seg2Id,
          text: projectSourceSegmentText(ev2),
        },
      ],
      warnings: [
        {
          code: "OMITTED_VISUAL_CONTENT",
          message: "Unresolved EMF figure in paragraph 3.",
          locator: { kind: "docx-paragraph", paragraphNumber: 3 },
        },
        {
          code: "LAYOUT_UNCERTAIN",
          message: "Paragraph 1 tab alignment was flattened during native extraction.",
          locator: { kind: "docx-paragraph", paragraphNumber: 1 },
        },
      ],
      ingestion: {
        version: 1,
        segmentEvidence: [ev1, ev2],
        visualAssets: [
          {
            id: origAssetId,
            kind: "embedded-original",
            mimeType: "image/x-emf",
            sha256: sha256Hex(origEmfBytes),
            byteLength: origEmfBytes.byteLength,
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section: "body",
              elementId: "w:p[2]/w:drawing[1]",
              sourcePart: "word/media/image1.emf",
              relationshipId: "rId7",
            },
          },
          {
            id: derivedAssetId,
            kind: "derived-image",
            mimeType: "image/png",
            sha256: sha256Hex(derivedPngBytes),
            byteLength: derivedPngBytes.byteLength,
            widthPx: 640,
            heightPx: 200,
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section: "body",
              elementId: "w:p[2]/w:drawing[1]",
              sourcePart: "word/document.xml",
              relationshipId: "rId7",
            },
            derivedFrom: {
              assetId: origAssetId,
              transformation: "convert-emf-to-png",
            },
          },
          {
            id: footnoteAssetId,
            kind: "embedded-original",
            mimeType: "image/png",
            sha256: sha256Hex(footnotePngBytes),
            byteLength: footnotePngBytes.byteLength,
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section: "footnote",
              elementId: "w:footnote[1]/w:drawing[1]",
              sourcePart: "word/media/image2.png",
              relationshipId: "rId9",
            },
          },
          {
            id: unresolvedEmfAssetId,
            kind: "embedded-original",
            mimeType: "image/x-emf",
            sha256: sha256Hex(unresolvedEmfBytes),
            byteLength: unresolvedEmfBytes.byteLength,
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section: "body",
              elementId: "w:p[3]/w:drawing[1]",
              paragraphNumber: 3,
              sourcePart: "word/media/image3.emf",
              relationshipId: "rId10",
            },
          },
        ],
        auxiliaryContent: [
          {
            id: auxId,
            kind: "footnote",
            text: "Footnote with asset reference.",
            origin: "native",
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section: "footnote",
              elementId: "w:footnote[1]",
              sourcePart: "word/footnotes.xml",
            },
            visualAssetIds: [footnoteAssetId],
          },
        ],
        unresolvedVisuals: [
          {
            id: unresolvedId,
            reasonCode: "UNSUPPORTED_MEDIA_FORMAT",
            explanation: "EMF diagram skipped.",
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section: "body",
              elementId: "w:p[3]/w:drawing[1]",
              paragraphNumber: 3,
            },
            visualAssetIds: [unresolvedEmfAssetId],
            warningIndex: 0,
          },
        ],
      },
    };

    const originalBytes = Buffer.from("Synthetic DOCX binary bytes");
    let attachedKey: PrivateFileKey;
    const first = openLocalPersistence(root);
    try {
      // Save legacy snapshot without ingestion
      first.repositories.sources.save(legacyDoc);
      // OBS-P044-001: legacy save() must reject new asset-bearing snapshots
      expect(() => first.repositories.sources.save(enrichedDoc)).toThrow("saveWithVisualAssets");
      expect(first.repositories.sources.get(enrichedDoc.id)).toBeUndefined();

      attachedKey = first.sourceFiles.write(originalBytes);
      const enrichedMappings: SourceVisualAssetMapping[] = [
        { assetId: origAssetId, storageKey: first.sourceVisualFiles.write(origEmfBytes) },
        { assetId: derivedAssetId, storageKey: first.sourceVisualFiles.write(derivedPngBytes) },
        { assetId: footnoteAssetId, storageKey: first.sourceVisualFiles.write(footnotePngBytes) },
        {
          assetId: unresolvedEmfAssetId,
          storageKey: first.sourceVisualFiles.write(unresolvedEmfBytes),
        },
      ];
      first.repositories.sources.saveWithVisualAssets(enrichedDoc, attachedKey, enrichedMappings);

      // Re-save enriched snapshot with UPPERCASE UUIDs across every UUID identity/reference
      // and explicit undefined optional fields -> must be accepted idempotently
      const upperUuidVariant = structuredClone(enrichedDoc);
      upperUuidVariant.id = upperUuidVariant.id.toUpperCase();
      upperUuidVariant.segments[0]!.id = upperUuidVariant.segments[0]!.id.toUpperCase();
      upperUuidVariant.segments[1]!.id = upperUuidVariant.segments[1]!.id.toUpperCase();
      upperUuidVariant.segments[1]!.locator = undefined;
      upperUuidVariant.ingestion!.segmentEvidence[0]!.segmentId =
        upperUuidVariant.ingestion!.segmentEvidence[0]!.segmentId.toUpperCase();
      upperUuidVariant.ingestion!.segmentEvidence[1]!.segmentId =
        upperUuidVariant.ingestion!.segmentEvidence[1]!.segmentId.toUpperCase();
      upperUuidVariant.ingestion!.segmentEvidence[1]!.visualAssetIds = [
        derivedAssetId.toUpperCase(),
      ];
      upperUuidVariant.ingestion!.visualAssets[0]!.id = origAssetId.toUpperCase();
      upperUuidVariant.ingestion!.visualAssets[1]!.id = derivedAssetId.toUpperCase();
      upperUuidVariant.ingestion!.visualAssets[2]!.id = footnoteAssetId.toUpperCase();
      upperUuidVariant.ingestion!.visualAssets[3]!.id = unresolvedEmfAssetId.toUpperCase();
      if (upperUuidVariant.ingestion!.visualAssets[1]!.kind === "derived-image") {
        upperUuidVariant.ingestion!.visualAssets[1]!.derivedFrom.assetId =
          origAssetId.toUpperCase();
      }
      upperUuidVariant.ingestion!.auxiliaryContent[0]!.id = auxId.toUpperCase();
      upperUuidVariant.ingestion!.auxiliaryContent[0]!.visualAssetIds = [
        footnoteAssetId.toUpperCase(),
      ];
      upperUuidVariant.ingestion!.unresolvedVisuals[0]!.id = unresolvedId.toUpperCase();
      upperUuidVariant.ingestion!.unresolvedVisuals[0]!.visualAssetIds = [
        unresolvedEmfAssetId.toUpperCase(),
      ];

      first.repositories.sources.saveWithVisualAssets(
        upperUuidVariant,
        attachedKey,
        enrichedMappings.map((m) => ({
          assetId: m.assetId.toUpperCase(),
          storageKey: m.storageKey,
        })),
      );

      // Conflicting extractionLosses metadata under same ID rejected
      const differentExtractionLoss = structuredClone(enrichedDoc);
      differentExtractionLoss.ingestion!.segmentEvidence[0]!.extractionLosses![0]!.explanation =
        "Altered loss explanation.";
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(
          differentExtractionLoss,
          attachedKey,
          enrichedMappings,
        ),
      ).toThrow("different snapshot");

      // Case-sensitive non-UUID fields must NOT be lowercased during comparison
      const differentElementIdCase = structuredClone(enrichedDoc);
      if (differentElementIdCase.ingestion!.segmentEvidence[0]!.provenance.kind === "docx") {
        differentElementIdCase.ingestion!.segmentEvidence[0]!.provenance.elementId = "W:P[1]";
      }
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(
          differentElementIdCase,
          attachedKey,
          enrichedMappings,
        ),
      ).toThrow("different snapshot");

      const differentLatexCase = structuredClone(enrichedDoc);
      if (differentLatexCase.ingestion!.segmentEvidence[1]!.kind === "equation") {
        differentLatexCase.ingestion!.segmentEvidence[1]!.equation.latex = {
          source: "\\bar{x} \\le 20.0",
          derivation: "inferred",
        };
        differentLatexCase.segments[1]!.text = projectSourceSegmentText(
          differentLatexCase.ingestion!.segmentEvidence[1]!,
        );
      }
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(
          differentLatexCase,
          attachedKey,
          enrichedMappings,
        ),
      ).toThrow("different snapshot");

      // Conflicting evidence (e.g. altered interpretation) under same ID rejected
      const differentEvidence = structuredClone(enrichedDoc);
      differentEvidence.ingestion!.segmentEvidence[1]!.interpretation = {
        summary: "Altered interpretation.",
      };
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(
          differentEvidence,
          attachedKey,
          enrichedMappings,
        ),
      ).toThrow("different snapshot");

      // Conflicting asset metadata under same ID rejected
      const differentAssetMeta = structuredClone(enrichedDoc);
      const alteredEmf = Buffer.alloc(4097, 0x11);
      differentAssetMeta.ingestion!.visualAssets[0]!.byteLength = alteredEmf.byteLength;
      differentAssetMeta.ingestion!.visualAssets[0]!.sha256 = sha256Hex(alteredEmf);
      const alteredEmfKey = first.sourceVisualFiles.write(alteredEmf);
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(differentAssetMeta, attachedKey, [
          { assetId: origAssetId, storageKey: alteredEmfKey },
          ...enrichedMappings.slice(1),
        ]),
      ).toThrow("different snapshot");

      // Conflicting array ordering (reordered visualAssets) under same ID rejected
      const reorderedAssets = structuredClone(enrichedDoc);
      reorderedAssets.ingestion!.visualAssets.reverse();
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(
          reorderedAssets,
          attachedKey,
          [...enrichedMappings].reverse(),
        ),
      ).toThrow("different snapshot");

      // Adding ingestion enrichment to an already persisted legacy snapshot under same ID rejected
      const enrichedLegacySameId: SourceDocument = {
        ...legacyDoc,
        ingestion: {
          version: 1,
          segmentEvidence: legacyDoc.segments.map((segment, index) => ({
            segmentId: segment.id,
            kind: "text",
            origin: "native",
            provenance: { kind: "pdf", pageNumber: index + 1, granularity: "page" },
          })),
          visualAssets: [],
          auxiliaryContent: [],
          unresolvedVisuals: [],
        },
      };
      expect(() => first.repositories.sources.save(enrichedLegacySameId)).toThrow(
        "different snapshot",
      );

      // Re-extracting as an enriched snapshot with fresh document and segment UUIDs succeeds
      const freshReextractedEnriched: SourceDocument = {
        ...legacyDoc,
        id: randomUUID(),
        segments: legacyDoc.segments.map((segment) => ({ ...segment, id: randomUUID() })),
      };
      freshReextractedEnriched.ingestion = {
        version: 1,
        segmentEvidence: freshReextractedEnriched.segments.map((segment, index) => ({
          segmentId: segment.id,
          kind: "text",
          origin: "native",
          provenance: { kind: "pdf", pageNumber: index + 1, granularity: "page" },
        })),
        visualAssets: [],
        auxiliaryContent: [],
        unresolvedVisuals: [],
      };
      first.repositories.sources.save(freshReextractedEnriched);
    } finally {
      first.close();
    }

    // Verify SQLite schema version is 2 and raw historical JSON without `ingestion` loads cleanly
    const { databasePath } = openPrivateStorage(root);
    const historicalId = "d0000001-000a-4a01-8a01-000000000001";
    const historicalSegId = "d0000001-000a-4a11-9a11-000000000001";
    const historicalPayload = JSON.stringify({
      id: historicalId,
      fileName: "Historical-Phase03-Legacy.pdf",
      format: "pdf",
      status: "ready",
      segments: [
        {
          id: historicalSegId,
          text: "Legacy Phase 03 persisted text without ingestion metadata.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
      ],
      warnings: [],
    });
    const direct = new DatabaseSync(databasePath);
    try {
      expect(direct.prepare("PRAGMA user_version").get()).toEqual({
        user_version: CURRENT_DATABASE_SCHEMA_VERSION,
      });
      direct
        .prepare(
          "INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, NULL)",
        )
        .run(historicalId, historicalPayload);
    } finally {
      direct.close();
    }

    // Reopen and verify legacy, raw historical, and enriched snapshots survive verbatim
    const second = openLocalPersistence(root);
    try {
      const reloadedLegacy = second.repositories.sources.get(legacyDoc.id);
      expect(reloadedLegacy).toStrictEqual({ document: legacyDoc, originalFileKey: null });
      expect(Object.hasOwn(reloadedLegacy!.document, "ingestion")).toBe(false);

      const reloadedHistorical = second.repositories.sources.get(historicalId);
      expect(reloadedHistorical).toStrictEqual({
        document: JSON.parse(historicalPayload),
        originalFileKey: null,
      });
      expect(Object.hasOwn(reloadedHistorical!.document, "ingestion")).toBe(false);

      const reloadedEnriched = second.repositories.sources.get(docId.toUpperCase());
      expect(reloadedEnriched).toStrictEqual({
        document: enrichedDoc,
        originalFileKey: attachedKey,
      });
      expect(second.sourceFiles.read(attachedKey)).toEqual(originalBytes);
    } finally {
      second.close();
    }
  });
});

describe("private storage containment", () => {
  it.each(["../outside", ".data/../outside", "C:\\outside", "/.data", ".data//a", ".data/NUL"])(
    "rejects DATA_DIR=%s before creating private storage",
    (dataDir) => {
      expect(() => openPrivateStorage(root, dataDir)).toThrow("DATA_DIR");
      expect(existsSync(path.join(root, ".data"))).toBe(false);
    },
  );

  it("rejects a directory redirected outside .data on Windows and Linux", () => {
    const { sources } = openPrivateStorage(root);
    const key = sources.write(Buffer.from("Original"));
    const sourcePath = path.join(root, ".data", "sources");
    const other = path.join(root, "outside");
    mkdirSync(other);
    rmSync(sourcePath, { recursive: true });
    writeFileSync(path.join(other, key), "Outside");
    symlinkSync(other, sourcePath, process.platform === "win32" ? "junction" : "dir");

    expect(() => sources.read(key)).toThrow("physical directories");
    expect(() => sources.write(Buffer.from("Blocked"))).toThrow("physical directories");
    expect(() => openLocalPersistence(root)).toThrow("physical directories");
    expect(existsSync(path.join(other, key))).toBe(true);
  });

  it.each(["", "-journal", "-wal", "-shm"])("rejects a linked database path%s", (suffix) => {
    const { databasePath } = openPrivateStorage(root);
    const other = path.join(root, "outside.sqlite");
    writeFileSync(other, "Outside");
    linkSync(other, databasePath + suffix);
    expect(() => openLocalPersistence(root)).toThrow("no additional links");
  });

  it("rejects redirected source-visuals and visual-staging directories and hardlinked visual files", () => {
    const storage = openPrivateStorage(root);
    const visualKey = storage.sourceVisuals.write(Buffer.from("Synthetic PNG bytes"));
    const visualPath = path.join(root, ".data", "source-visuals", visualKey);
    const linkedVisual = path.join(root, "linked-visual.png");
    linkSync(visualPath, linkedVisual);

    expect(() => storage.sourceVisuals.exists(visualKey)).toThrow("no additional links");
    expect(() => storage.sourceVisuals.read(visualKey)).toThrow("no additional links");
    rmSync(linkedVisual, { force: true });
    expect(storage.sourceVisuals.read(visualKey)).toEqual(Buffer.from("Synthetic PNG bytes"));

    const visualsDir = path.join(root, ".data", "source-visuals");
    const outsideVisuals = path.join(root, "outside-visuals");
    mkdirSync(outsideVisuals);
    rmSync(visualsDir, { recursive: true });
    symlinkSync(outsideVisuals, visualsDir, process.platform === "win32" ? "junction" : "dir");
    expect(() => storage.sourceVisuals.write(Buffer.from("Blocked"))).toThrow(
      "physical directories",
    );
    expect(() => openLocalPersistence(root)).toThrow("physical directories");

    rmSync(visualsDir, { force: true });
    mkdirSync(visualsDir);

    const stagingDir = path.join(root, ".data", "visual-staging");
    const outsideStaging = path.join(root, "outside-staging");
    mkdirSync(outsideStaging);
    rmSync(stagingDir, { recursive: true });
    symlinkSync(outsideStaging, stagingDir, process.platform === "win32" ? "junction" : "dir");
    expect(() => storage.resolveVisualStagingRoot()).toThrow("physical directories");
    expect(() => openLocalPersistence(root)).toThrow("physical directories");
  });
});

function buildEnrichedVisualFixture(params?: {
  readonly docId?: string;
  readonly visualSpecs?: readonly {
    readonly width: number;
    readonly height: number;
    readonly bytes: Uint8Array;
  }[];
}) {
  const docId = params?.docId ?? randomUUID();
  const segId = randomUUID();
  const specs = params?.visualSpecs ?? [
    { width: 120, height: 80, bytes: makeRealPng(120, 80, "#286ed2") },
    { width: 140, height: 90, bytes: makeRealPng(140, 90, "#23a55f") },
  ];
  const assets = specs.map((spec, index) => {
    const assetId = randomUUID();
    const sha256 = sha256Hex(spec.bytes);
    return {
      assetId,
      bytes: spec.bytes,
      descriptor: {
        id: assetId,
        kind: "rendered-region" as const,
        mimeType: "image/png" as const,
        byteLength: spec.bytes.byteLength,
        sha256,
        widthPx: spec.width,
        heightPx: spec.height,
        provenance: {
          kind: "pdf" as const,
          pageNumber: 1,
          granularity: "region" as const,
          bounds: {
            x0: 0.1 + index * 0.35,
            y0: 0.2,
            x1: 0.35 + index * 0.35,
            y1: 0.4,
          },
        },
      },
    };
  });

  const document: SourceDocument = {
    id: docId,
    fileName: "Mixed-Visuals.pdf",
    format: "pdf",
    status: "partial",
    segments: [
      {
        id: segId,
        text: "Native text block accompanying retained visual regions.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    warnings: [
      {
        code: "OMITTED_VISUAL_CONTENT",
        message: "Visual regions were detected and rendered for inspection.",
      },
    ],
    ingestion: {
      version: 1,
      segmentEvidence: [
        {
          segmentId: segId,
          kind: "text",
          origin: "native",
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
        },
      ],
      visualAssets: assets.map((item) => item.descriptor),
      auxiliaryContent: [],
      unresolvedVisuals: assets.map((item, index) => ({
        id: randomUUID(),
        reasonCode: "VISUAL_PROCESSING_DISABLED" as const,
        explanation: "Visual diagram region preserved for visual inspection.",
        warningIndex: 0,
        provenance: {
          kind: "pdf" as const,
          pageNumber: 1,
          granularity: "region" as const,
          bounds: {
            x0: 0.1 + index * 0.35,
            y0: 0.2,
            x1: 0.35 + index * 0.35,
            y1: 0.4,
          },
        },
        visualAssetIds: [item.assetId],
      })),
    },
  };

  return {
    document,
    visualAssets: assets.map(({ assetId, bytes }) => ({ assetId, bytes })),
  };
}

describe("SQLite v2 visual asset persistence and v1 migration", () => {
  it("upgrades an existing v1 database to v2 without modifying existing snapshots", () => {
    const { sources } = createServiceFixtures();
    const { databasePath, sources: sourceFiles } = openPrivateStorage(root);
    const v1OriginalBytes = Buffer.from("%PDF-1.4 v1 legacy original");
    const v1OriginalKey = sourceFiles.write(v1OriginalBytes);
    const v1RawPayload = JSON.stringify(sources.instructional);

    // Construct a genuine SQLite v1 database directly with user_version = 1.
    const v1Db = new DatabaseSync(databasePath);
    try {
      v1Db.exec(`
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
        PRAGMA user_version = 1;
      `);
      v1Db
        .prepare("INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, ?)")
        .run(sources.instructional.id, v1RawPayload, v1OriginalKey);
    } finally {
      v1Db.close();
    }

    // Reopen through openLocalPersistence: upgrades to v2 while leaving v1 rows untouched.
    const upgraded = openLocalPersistence(root);
    try {
      const v1Record = upgraded.repositories.sources.get(sources.instructional.id);
      expect(v1Record).toStrictEqual({
        document: sources.instructional,
        originalFileKey: v1OriginalKey,
      });
      expect(upgraded.sourceFiles.read(v1OriginalKey)).toEqual(v1OriginalBytes);
      expect(upgraded.repositories.sources.getVisualAssets(sources.instructional.id)).toEqual([]);

      // Verify raw JSON payload in source_documents was not rewritten and FK enforcement works.
      const checkDb = new DatabaseSync(databasePath);
      try {
        expect(checkDb.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
        const usageTable = checkDb
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'ai_usage_attempts'",
          )
          .get() as { name?: string } | undefined;
        expect(usageTable?.name).toBe("ai_usage_attempts");
        const rawRow = checkDb
          .prepare("SELECT payload, original_file_key FROM source_documents WHERE id = ?")
          .get(sources.instructional.id) as { payload: string; original_file_key: string };
        expect(rawRow.payload).toBe(v1RawPayload);
        expect(rawRow.original_file_key).toBe(v1OriginalKey);

        checkDb.exec("PRAGMA foreign_keys = ON");
        expect(() =>
          checkDb
            .prepare(
              "INSERT INTO source_visual_assets (asset_id, source_id, storage_key) VALUES (?, ?, ?)",
            )
            .run(randomUUID(), randomUUID(), randomUUID()),
        ).toThrow(/FOREIGN KEY/i);
      } finally {
        checkDb.close();
      }

      // New v2 visual-asset import coexists cleanly alongside upgraded v1 records.
      const fixture = buildEnrichedVisualFixture();
      const pdfBytes = Buffer.from("%PDF-1.4 v2 visual source");
      const mappings = upgraded.persistPdfImportWithVisualAssets(fixture, pdfBytes, () => {});
      expect(mappings).toHaveLength(2);
      expect(upgraded.repositories.sources.getVisualAssets(fixture.document.id)).toStrictEqual(
        mappings,
      );
    } finally {
      upgraded.close();
    }
  });

  it("upgrades a genuine v2 database to v3 without modifying existing sources, originals, or visual assets", () => {
    const fixture = buildEnrichedVisualFixture();
    const { databasePath, sources: sourceFiles, sourceVisuals } = openPrivateStorage(root);
    const v2OriginalBytes = Buffer.from("%PDF-1.4 genuine v2 source with visuals");
    const v2OriginalKey = sourceFiles.write(v2OriginalBytes);
    const visualKeys = fixture.visualAssets.map((a) => ({
      assetId: a.assetId,
      storageKey: sourceVisuals.write(a.bytes),
    }));
    const v2RawPayload = JSON.stringify(fixture.document);

    const v2Db = new DatabaseSync(databasePath);
    try {
      v2Db.exec(`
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
        CREATE TABLE source_visual_assets (
          asset_id TEXT PRIMARY KEY COLLATE NOCASE,
          source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id),
          storage_key TEXT NOT NULL UNIQUE
        ) STRICT;
        CREATE INDEX idx_source_visual_assets_source_id
          ON source_visual_assets (source_id);
        PRAGMA user_version = 2;
      `);
      v2Db
        .prepare("INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, ?)")
        .run(fixture.document.id, v2RawPayload, v2OriginalKey);
      for (const mapping of visualKeys) {
        v2Db
          .prepare(
            "INSERT INTO source_visual_assets (asset_id, source_id, storage_key) VALUES (?, ?, ?)",
          )
          .run(mapping.assetId, fixture.document.id, mapping.storageKey);
      }
    } finally {
      v2Db.close();
    }

    const upgraded = openLocalPersistence(root);
    try {
      expect(upgraded.repositories.sources.get(fixture.document.id)).toStrictEqual({
        document: fixture.document,
        originalFileKey: v2OriginalKey,
      });
      expect(upgraded.sourceFiles.read(v2OriginalKey)).toEqual(v2OriginalBytes);
      expect(upgraded.repositories.sources.getVisualAssets(fixture.document.id)).toStrictEqual(
        visualKeys,
      );
      for (let i = 0; i < visualKeys.length; i += 1) {
        expect(upgraded.sourceVisualFiles.read(visualKeys[i]!.storageKey)).toEqual(
          Buffer.from(fixture.visualAssets[i]!.bytes),
        );
      }

      const checkDb = new DatabaseSync(databasePath, { readOnly: true });
      try {
        expect(checkDb.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
        const rawRow = checkDb
          .prepare("SELECT payload, original_file_key FROM source_documents WHERE id = ?")
          .get(fixture.document.id) as { payload: string; original_file_key: string };
        expect(rawRow.payload).toBe(v2RawPayload);
        expect(rawRow.original_file_key).toBe(v2OriginalKey);
        const usageTable = checkDb
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'ai_usage_attempts'",
          )
          .get() as { name?: string } | undefined;
        expect(usageTable?.name).toBe("ai_usage_attempts");
        const reconTable = checkDb
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'ai_usage_fault_reconciliations'",
          )
          .get() as { name?: string } | undefined;
        expect(reconTable?.name).toBe("ai_usage_fault_reconciliations");
      } finally {
        checkDb.close();
      }
    } finally {
      upgraded.close();
    }
  });

  it("upgrades a genuine v3 database to v4 while preserving historical usage rows and immediately enforcing pre-existing exceptional accounting faults", () => {
    const databasePath = path.join(root, ".data", "paperforge.sqlite");
    mkdirSync(path.dirname(databasePath), { recursive: true });
    const preExistingFaultId = randomUUID();
    const preExistingJobId = randomUUID();
    const preExistingSourceId = randomUUID();
    const preExistingVisualId = randomUUID();

    const v3Db = new DatabaseSync(databasePath);
    try {
      v3Db.exec(`
        PRAGMA foreign_keys = ON;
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
        CREATE TABLE source_visual_assets (
          asset_id TEXT PRIMARY KEY COLLATE NOCASE,
          source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id),
          storage_key TEXT NOT NULL UNIQUE
        ) STRICT;
        CREATE INDEX idx_source_visual_assets_source_id ON source_visual_assets (source_id);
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
            accounting_state IN ('reserved', 'measured', 'unknown-potentially-chargeable', 'confirmed-not-dispatched')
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
        PRAGMA user_version = 3;
      `);
      v3Db
        .prepare(
          `INSERT INTO ai_usage_attempts (
            attempt_id, job_id, prospective_source_id, finalized_source_id, region_id,
            visual_asset_id, owner_process_id, requested_model, returned_model_version,
            prompt_version, response_schema_version, accounting_month, pricing_version,
            usd_to_myr_rate, reserved_micro_myr, accounting_state, effective_micro_myr,
            overage_micro_myr, outcome_category, created_at, dispatched_at, settled_at
          ) VALUES (?, ?, ?, NULL, 'p1-r1', ?, 'pid:100:00000000-0000-4000-8000-000000000001',
            'gemini-4-hydrogen', NULL, 'exp07-prompt-v2', 'exp07-response-v2', '2026-12',
            'gemini-4-hydrogen-paid-standard-2026-12-06', 5.0, 200265,
            'unknown-potentially-chargeable', 200265, 0, 'unrepresentable-usage',
            '2026-12-06T12:00:00.000Z', '2026-12-06T12:00:00.100Z', '2026-12-06T12:00:01.000Z')`,
        )
        .run(preExistingFaultId, preExistingJobId, preExistingSourceId, preExistingVisualId);
    } finally {
      v3Db.close();
    }

    const upgraded = openLocalPersistence(root);
    try {
      const checkDb = new DatabaseSync(databasePath, { readOnly: true });
      try {
        expect(checkDb.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
      } finally {
        checkDb.close();
      }
      expect(upgraded.usageLedger.hasUnresolvedExceptionalFault()).toBe(true);
      const faults = upgraded.usageLedger.listUnresolvedExceptionalFaults();
      expect(faults).toHaveLength(1);
      expect(faults[0]?.attemptId).toBe(preExistingFaultId);
      expect(faults[0]?.effectiveMicroMyr).toBe(200_265);
    } finally {
      upgraded.close();
    }
  });

  it("upgrades a genuine v4 database to v5 without fabricating historical limits, preserves sources/visuals/reconciled accounting, and conservatively refuses dispatch on legacy pending reservations", () => {
    const fixture = buildEnrichedVisualFixture();
    const { databasePath, sources: sourceFiles, sourceVisuals } = openPrivateStorage(root);
    const v4OriginalBytes = Buffer.from("%PDF-1.4 genuine v4 source with visuals");
    const v4OriginalKey = sourceFiles.write(v4OriginalBytes);
    const visualKeys = fixture.visualAssets.map((a) => ({
      assetId: a.assetId,
      storageKey: sourceVisuals.write(a.bytes),
    }));
    const v4RawPayload = JSON.stringify(fixture.document);

    const settledMeasuredId = randomUUID();
    const reconciledFaultId = randomUUID();
    const legacyPendingOwnedId = randomUUID();
    const legacyPendingDeadId = randomUUID();
    const legacyOwnerAlive = `pid:${process.pid}:${randomUUID()}`;
    const legacyOwnerDead = `pid:999999:${randomUUID()}`;

    const v4Db = new DatabaseSync(databasePath);
    try {
      v4Db.exec(`
        PRAGMA foreign_keys = ON;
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
        CREATE TABLE source_visual_assets (
          asset_id TEXT PRIMARY KEY COLLATE NOCASE,
          source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id),
          storage_key TEXT NOT NULL UNIQUE
        ) STRICT;
        CREATE INDEX idx_source_visual_assets_source_id ON source_visual_assets (source_id);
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
            accounting_state IN ('reserved', 'measured', 'unknown-potentially-chargeable', 'confirmed-not-dispatched')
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
        PRAGMA user_version = 4;
      `);

      v4Db
        .prepare("INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, ?)")
        .run(fixture.document.id, v4RawPayload, v4OriginalKey);
      for (const mapping of visualKeys) {
        v4Db
          .prepare(
            "INSERT INTO source_visual_assets (asset_id, source_id, storage_key) VALUES (?, ?, ?)",
          )
          .run(mapping.assetId, fixture.document.id, mapping.storageKey);
      }

      const insertAttempt = v4Db.prepare(`
        INSERT INTO ai_usage_attempts (
          attempt_id, job_id, prospective_source_id, finalized_source_id, region_id,
          visual_asset_id, owner_process_id, requested_model, returned_model_version,
          prompt_version, response_schema_version, accounting_month, pricing_version,
          usd_to_myr_rate, reserved_micro_myr, accounting_state, input_token_count,
          cached_input_token_count, output_token_count, thinking_token_count, total_token_count,
          measured_micro_myr, effective_micro_myr, overage_micro_myr, outcome_category,
          created_at, dispatched_at, settled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'gemini-4-hydrogen', ?, 'exp07-prompt-v2', 'exp07-response-v2',
          '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 5.0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
      `);

      // 1. Historical settled measured attempt linked to finalized source
      insertAttempt.run(
        settledMeasuredId,
        randomUUID(),
        fixture.document.id,
        fixture.document.id,
        "p1-r1",
        visualKeys[0]!.assetId,
        legacyOwnerAlive,
        "gemini-4-hydrogen-2026-11",
        200_000,
        "measured",
        1650,
        0,
        320,
        180,
        2150,
        31_125,
        31_125,
        "validated-observation",
        "2026-12-06T12:00:00.000Z",
        "2026-12-06T12:00:00.100Z",
        "2026-12-06T12:00:01.000Z",
      );

      // 2. Historical reconciled fault attempt
      insertAttempt.run(
        reconciledFaultId,
        randomUUID(),
        randomUUID(),
        null,
        "p2-r1",
        randomUUID(),
        legacyOwnerAlive,
        null,
        200_000,
        "unknown-potentially-chargeable",
        1000,
        null,
        null,
        0,
        null,
        null,
        200_000,
        "unrepresentable-usage",
        "2026-12-06T12:01:00.000Z",
        "2026-12-06T12:01:00.100Z",
        "2026-12-06T12:01:01.000Z",
      );
      v4Db
        .prepare(
          `INSERT INTO ai_usage_fault_reconciliations (
            attempt_id, operator_id, billing_evidence_ref, reconciliation_note,
            verified_micro_myr, adjustment_micro_myr, reconciled_at
          ) VALUES (?, 'ops-admin', 'GCP-V4-001', 'Verified RM0.35 charge.', 350000, 150000, '2026-12-06T12:02:00.000Z')`,
        )
        .run(reconciledFaultId);

      // 3. Historical pending reservations WITHOUT recorded admission limits
      insertAttempt.run(
        legacyPendingOwnedId,
        randomUUID(),
        randomUUID(),
        null,
        "p3-r1-owned",
        randomUUID(),
        legacyOwnerAlive,
        null,
        150_000,
        "reserved",
        null,
        null,
        null,
        null,
        null,
        null,
        150_000,
        null,
        "2026-12-06T12:03:00.000Z",
        null,
        null,
      );
      insertAttempt.run(
        legacyPendingDeadId,
        randomUUID(),
        randomUUID(),
        null,
        "p4-r1-dead",
        randomUUID(),
        legacyOwnerDead,
        null,
        175_000,
        "reserved",
        null,
        null,
        null,
        null,
        null,
        null,
        175_000,
        null,
        "2026-12-06T12:04:00.000Z",
        null,
        null,
      );
    } finally {
      v4Db.close();
    }

    const upgraded = openLocalPersistence(root);
    try {
      // Source & visual asset persistence intact
      expect(upgraded.repositories.sources.get(fixture.document.id)).toStrictEqual({
        document: fixture.document,
        originalFileKey: v4OriginalKey,
      });
      expect(upgraded.sourceFiles.read(v4OriginalKey)).toEqual(v4OriginalBytes);
      expect(upgraded.repositories.sources.getVisualAssets(fixture.document.id)).toStrictEqual(
        visualKeys,
      );

      // Historical rows remain readable with authorizedLimits === null (zero invented limits!)
      const measuredRow = upgraded.usageLedger.get(settledMeasuredId)!;
      expect(measuredRow.authorizedLimits).toBeNull();
      expect(measuredRow.measuredMicroMyr).toBe(31_125);
      expect(measuredRow.accountingMonth).toBe("2026-12");
      expect(measuredRow.pricingVersion).toBe("gemini-4-hydrogen-paid-standard-2026-12-06");

      const reconRow = upgraded.usageLedger.get(reconciledFaultId)!;
      expect(reconRow.authorizedLimits).toBeNull();
      expect(reconRow.reconciliation?.verifiedMicroMyr).toBe(350_000);
      expect(upgraded.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);

      // Monthly total includes 31,125 + 350,000 + 150,000 + 175,000 = 706,125
      expect(upgraded.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(706_125);

      // Foreign owner on legacy pending reservation still rejected with UsageLedgerOwnershipError
      expect(() =>
        upgraded.usageLedger.markAttemptDispatched(
          legacyPendingOwnedId,
          legacyOwnerDead,
          "2026-12-06T12:05:00.000Z",
        ),
      ).toThrow(UsageLedgerOwnershipError);

      // Even the matching owner CANNOT obtain dispatch authorization on a legacy pending reservation
      // lacking recorded admission limits (neither with omitted limits nor with explicit limits),
      // and the reservation is NOT released as confirmed-not-dispatched!
      const claimOmitted = upgraded.usageLedger.claimAttemptDispatch({
        attemptId: legacyPendingOwnedId,
        ownerProcessId: legacyOwnerAlive,
        dispatchedAt: "2026-12-06T12:05:00.000Z",
      });
      expect(claimOmitted.ok).toBe(false);
      if (!claimOmitted.ok) expect(claimOmitted.reason).toBe("MISSING_AUTHORIZED_LIMITS");

      const claimExplicit = upgraded.usageLedger.claimAttemptDispatch({
        attemptId: legacyPendingOwnedId,
        ownerProcessId: legacyOwnerAlive,
        dispatchedAt: "2026-12-06T12:05:00.000Z",
        limits: {
          effectiveMonthlyCapMicroMyr: 30_000_000,
          perDocumentCapMicroMyr: 2_000_000,
          maxAttemptsPerDocument: 20,
        },
      });
      expect(claimExplicit.ok).toBe(false);
      if (!claimExplicit.ok) expect(claimExplicit.reason).toBe("MISSING_AUTHORIZED_LIMITS");

      expect(() =>
        upgraded.usageLedger.markAttemptDispatched(
          legacyPendingOwnedId,
          legacyOwnerAlive,
          "2026-12-06T12:05:00.000Z",
        ),
      ).toThrow(UsageLedgerDispatchRefusedError);

      const legacyOwnedAfter = upgraded.usageLedger.get(legacyPendingOwnedId)!;
      expect(legacyOwnedAfter.accountingState).toBe("reserved");
      expect(legacyOwnedAfter.dispatchedAt).toBeNull();
      expect(legacyOwnedAfter.effectiveMicroMyr).toBe(150_000);

      // Recovery handles legacy reservations conservatively (dead owner -> unknown-potentially-chargeable;
      // unconfirmed owner -> kept reserved; committed total stays 706,125)
      const rec = upgraded.usageLedger.recoverAbandonedReservations({
        currentOwnerProcessId: legacyOwnerAlive,
        isOwnerProcessConfirmedDead: (id) => id === legacyOwnerDead,
        recoveredAt: "2026-12-06T12:06:00.000Z",
      });
      expect(rec.recovered.map((r) => r.attemptId)).toEqual([legacyPendingDeadId]);
      expect(rec.stillOwnedOrUnconfirmed.map((r) => r.attemptId)).toEqual([legacyPendingOwnedId]);
      expect(upgraded.usageLedger.get(legacyPendingDeadId)?.accountingState).toBe(
        "unknown-potentially-chargeable",
      );
      expect(upgraded.usageLedger.get(legacyPendingDeadId)?.effectiveMicroMyr).toBe(175_000);
      expect(upgraded.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(706_125);

      // New v5 reservation persists immutable limits and SQLite trigger blocks raw SQL mutation!
      const newAttemptId = randomUUID();
      const newRes = upgraded.usageLedger.reserveAttempt({
        attemptId: newAttemptId,
        jobId: randomUUID(),
        prospectiveSourceId: randomUUID(),
        regionId: "p5-r1",
        visualAssetId: randomUUID(),
        ownerProcessId: legacyOwnerAlive,
        requestedModel: "gemini-4-hydrogen",
        promptVersion: "exp07-prompt-v2",
        responseSchemaVersion: "exp07-response-v2",
        accountingMonth: "2026-12",
        pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
        usdToMyrRate: 5.0,
        reservedMicroMyr: 100_000,
        createdAt: "2026-12-06T12:07:00.000Z",
        limits: {
          effectiveMonthlyCapMicroMyr: 2_500_000,
          perDocumentCapMicroMyr: 1_000_000,
          maxAttemptsPerDocument: 5,
        },
      });
      expect(newRes.ok).toBe(true);
      expect(upgraded.usageLedger.get(newAttemptId)?.authorizedLimits).toEqual({
        effectiveMonthlyCapMicroMyr: 2_500_000,
        perDocumentCapMicroMyr: 1_000_000,
        maxAttemptsPerDocument: 5,
      });

      const checkDb = new DatabaseSync(databasePath);
      try {
        expect(checkDb.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
        expect(() =>
          checkDb
            .prepare(
              "UPDATE ai_usage_attempts SET authorized_monthly_cap_micro_myr = 30000000 WHERE attempt_id = ?",
            )
            .run(newAttemptId),
        ).toThrow(/immutable/i);
      } finally {
        checkDb.close();
      }
    } finally {
      upgraded.close();
    }
  });

  it("migrates a genuine v5 database in place to v6, preserving historical/active/unresolved/reconciled rows and enforcing conditional invariants", () => {
    const fixture = buildEnrichedVisualFixture();
    const { databasePath, sources: sourceFiles, sourceVisuals } = openPrivateStorage(root);
    const originalBytes = Buffer.from("%PDF-1.4 genuine v5 source with visuals");
    const originalKey = sourceFiles.write(originalBytes);
    const visualKeys = fixture.visualAssets.map((a) => ({
      assetId: a.assetId,
      storageKey: sourceVisuals.write(a.bytes),
    }));

    const historicalMeasuredId = randomUUID();
    const reconciledFaultId = randomUUID();
    const activeReservedId = randomUUID();
    const unresolvedUnknownId = randomUUID();
    const activeOwner = `pid:${process.pid}:${randomUUID()}`;

    const v5Db = new DatabaseSync(databasePath);
    try {
      v5Db.exec(`
        PRAGMA foreign_keys = ON;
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
        CREATE TABLE source_visual_assets (
          asset_id TEXT PRIMARY KEY COLLATE NOCASE,
          source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id),
          storage_key TEXT NOT NULL UNIQUE
        ) STRICT;
        CREATE INDEX idx_source_visual_assets_source_id ON source_visual_assets (source_id);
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
            accounting_state IN ('reserved', 'measured', 'unknown-potentially-chargeable', 'confirmed-not-dispatched')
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
          )
        ) STRICT;
        CREATE INDEX idx_ai_usage_attempts_month_state ON ai_usage_attempts (accounting_month, accounting_state);
        CREATE INDEX idx_ai_usage_attempts_prospective_source ON ai_usage_attempts (prospective_source_id, accounting_state);
        CREATE INDEX idx_ai_usage_attempts_job_id ON ai_usage_attempts (job_id);
        CREATE INDEX idx_ai_usage_attempts_finalized_source ON ai_usage_attempts (finalized_source_id) WHERE finalized_source_id IS NOT NULL;
        CREATE INDEX idx_ai_usage_attempts_exceptional_outcome ON ai_usage_attempts (outcome_category) WHERE outcome_category = 'unrepresentable-usage';
        CREATE TABLE ai_usage_fault_reconciliations (
          attempt_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES ai_usage_attempts(attempt_id) ON DELETE RESTRICT,
          operator_id TEXT NOT NULL,
          billing_evidence_ref TEXT NOT NULL,
          reconciliation_note TEXT NOT NULL,
          verified_micro_myr INTEGER NOT NULL CHECK (verified_micro_myr >= 0),
          adjustment_micro_myr INTEGER NOT NULL,
          reconciled_at TEXT NOT NULL
        ) STRICT;
        CREATE TRIGGER trg_ai_usage_attempts_immutable_authorized_limits
        BEFORE UPDATE OF
          authorized_monthly_cap_micro_myr,
          authorized_document_cap_micro_myr,
          authorized_max_attempts_per_document
        ON ai_usage_attempts
        BEGIN
          SELECT RAISE(ABORT, 'Reservation authorized admission limits are immutable.');
        END;
        PRAGMA user_version = 5;
      `);

      v5Db
        .prepare("INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, ?)")
        .run(fixture.document.id, JSON.stringify(fixture.document), originalKey);
      for (const mapping of visualKeys) {
        v5Db
          .prepare(
            "INSERT INTO source_visual_assets (asset_id, source_id, storage_key) VALUES (?, ?, ?)",
          )
          .run(mapping.assetId, fixture.document.id, mapping.storageKey);
      }

      const insertV5 = v5Db.prepare(`
        INSERT INTO ai_usage_attempts (
          attempt_id, job_id, prospective_source_id, finalized_source_id, region_id,
          visual_asset_id, owner_process_id, requested_model, returned_model_version,
          prompt_version, response_schema_version, accounting_month, pricing_version,
          usd_to_myr_rate, reserved_micro_myr, accounting_state, input_token_count,
          cached_input_token_count, output_token_count, thinking_token_count, total_token_count,
          measured_micro_myr, effective_micro_myr, overage_micro_myr, outcome_category,
          created_at, dispatched_at, settled_at,
          authorized_monthly_cap_micro_myr, authorized_document_cap_micro_myr, authorized_max_attempts_per_document
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'gemini-4-hydrogen', ?, 'exp07-prompt-v2', 'exp07-response-v2',
          '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 4.5, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)
      `);

      // 1. Historical measured vision record linked to finalized source
      insertV5.run(
        historicalMeasuredId,
        randomUUID(),
        fixture.document.id,
        fixture.document.id,
        "p1-r1",
        visualKeys[0]!.assetId,
        activeOwner,
        "gemini-4-hydrogen-2026-11",
        250_000,
        "measured",
        1_600,
        0,
        300,
        200,
        2_100,
        27_675,
        27_675,
        "validated-observation",
        "2026-12-10T10:00:00.000Z",
        "2026-12-10T10:00:00.100Z",
        "2026-12-10T10:00:01.000Z",
        25_000_000,
        2_000_000,
        20,
      );

      // 2. Reconciled exceptional fault vision record
      insertV5.run(
        reconciledFaultId,
        randomUUID(),
        randomUUID(),
        null,
        "p2-r1",
        randomUUID(),
        activeOwner,
        null,
        200_000,
        "unknown-potentially-chargeable",
        1_000,
        null,
        null,
        0,
        null,
        null,
        200_000,
        "unrepresentable-usage",
        "2026-12-10T10:01:00.000Z",
        "2026-12-10T10:01:00.100Z",
        "2026-12-10T10:01:01.000Z",
        25_000_000,
        2_000_000,
        20,
      );
      v5Db
        .prepare(
          `INSERT INTO ai_usage_fault_reconciliations (
            attempt_id, operator_id, billing_evidence_ref, reconciliation_note,
            verified_micro_myr, adjustment_micro_myr, reconciled_at
          ) VALUES (?, 'ops-admin', 'GCP-V5-001', 'Verified RM0.30 invoice line.', 300000, 100000, '2026-12-10T10:02:00.000Z')`,
        )
        .run(reconciledFaultId);

      // 3. Active pending reservation with v5 limits
      insertV5.run(
        activeReservedId,
        randomUUID(),
        randomUUID(),
        null,
        "p3-r1-active",
        randomUUID(),
        activeOwner,
        null,
        180_000,
        "reserved",
        null,
        null,
        null,
        null,
        null,
        null,
        180_000,
        null,
        "2026-12-10T10:03:00.000Z",
        null,
        null,
        25_000_000,
        2_000_000,
        20,
      );

      // 4. Unresolved potentially chargeable vision record (timeout)
      insertV5.run(
        unresolvedUnknownId,
        randomUUID(),
        randomUUID(),
        null,
        "p4-r1-timeout",
        randomUUID(),
        activeOwner,
        null,
        220_000,
        "unknown-potentially-chargeable",
        null,
        null,
        null,
        null,
        null,
        null,
        220_000,
        "timeout",
        "2026-12-10T10:04:00.000Z",
        "2026-12-10T10:04:00.100Z",
        "2026-12-10T10:04:45.000Z",
        25_000_000,
        2_000_000,
        20,
      );
    } finally {
      v5Db.close();
    }

    const upgraded = openLocalPersistence(root);
    try {
      // Every v5 record is preserved intact and defaults to operationKind = 'vision'.
      const measured = upgraded.usageLedger.get(historicalMeasuredId)!;
      expect(measured.operationKind).toBe("vision");
      expect(measured.finalizedSourceId).toBe(fixture.document.id);
      expect(measured.measuredMicroMyr).toBe(27_675);
      expect(measured.authorizedLimits).toEqual({
        effectiveMonthlyCapMicroMyr: 25_000_000,
        perDocumentCapMicroMyr: 2_000_000,
        maxAttemptsPerDocument: 20,
      });
      expect(measured.authorizedRunLimits).toBeNull();

      const reconciled = upgraded.usageLedger.get(reconciledFaultId)!;
      expect(reconciled.operationKind).toBe("vision");
      expect(reconciled.reconciliation?.verifiedMicroMyr).toBe(300_000);
      expect(upgraded.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);

      const activeReserved = upgraded.usageLedger.get(activeReservedId)!;
      expect(activeReserved.operationKind).toBe("vision");
      expect(activeReserved.accountingState).toBe("reserved");
      expect(activeReserved.effectiveMicroMyr).toBe(180_000);

      const unresolved = upgraded.usageLedger.get(unresolvedUnknownId)!;
      expect(unresolved.operationKind).toBe("vision");
      expect(unresolved.accountingState).toBe("unknown-potentially-chargeable");
      expect(unresolved.effectiveMicroMyr).toBe(220_000);

      // Total committed across historical + reconciled + active + unresolved:
      // 27,675 + 300,000 + 180,000 + 220,000 = 727,675 micro-MYR.
      expect(upgraded.usageLedger.getMonthlySummary("2026-12").committedMicroMyr).toBe(727_675);

      // New educational exam reservation works without fabricating vision source/region/asset IDs
      // and adds directly onto the same monthly committed total.
      const examAttemptId = randomUUID();
      const examRunId = randomUUID();
      const examAuthId = randomUUID();
      const examBinding = "a".repeat(64);
      const examRes = upgraded.usageLedger.reserveExamAttempt({
        attemptId: examAttemptId,
        runId: examRunId,
        authorizationId: examAuthId,
        authorizationBindingSha256: examBinding,
        ownerProcessId: activeOwner,
        requestedModel: "gemini-4-hydrogen",
        promptVersion: "exam-prompt-v1",
        responseSchemaVersion: "exam-leaves-v1",
        accountingMonth: "2026-12",
        pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
        createdAt: "2026-12-10T10:05:00.000Z",
        limits: {
          effectiveMonthlyCapMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          maxAttemptsPerRun: 1,
        },
      });
      expect(examRes.ok).toBe(true);
      if (examRes.ok) {
        expect(examRes.record.operationKind).toBe("exam-generation");
        expect(examRes.record.authorizationId).toBe(examAuthId);
        expect(examRes.record.authorizationBindingSha256).toBe(examBinding);
        expect(examRes.record.transportState).toBe("not-dispatched");
        expect(examRes.record.prospectiveSourceId).toBeNull();
        expect(examRes.record.finalizedSourceId).toBeNull();
        expect(examRes.record.regionId).toBeNull();
        expect(examRes.record.visualAssetId).toBeNull();
        expect(examRes.record.authorizedLimits).toBeNull();
        expect(examRes.record.authorizedRunLimits).toEqual({
          effectiveMonthlyCapMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          maxAttemptsPerRun: 1,
        });
        expect(examRes.monthlyCommittedAfterMicroMyr).toBe(727_675 + 7_216_128);
      }

      // Direct SQL verification of v7 schema version, integrity, conditional CHECKs, triggers, and partial unique indexes.
      const rawDb = new DatabaseSync(databasePath);
      try {
        rawDb.exec("PRAGMA foreign_keys = ON");
        expect(rawDb.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
        expect(rawDb.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(rawDb.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);

        // Rejects exam-generation row with fabricated region_id
        expect(() =>
          rawDb.exec(`
            INSERT INTO ai_usage_attempts (
              attempt_id, operation_kind, job_id, authorization_id, region_id, owner_process_id, requested_model,
              prompt_version, response_schema_version, accounting_month, pricing_version,
              usd_to_myr_rate, reserved_micro_myr, accounting_state, effective_micro_myr,
              created_at, authorized_monthly_cap_micro_myr, authorized_run_cap_micro_myr, authorized_max_attempts_per_run
            ) VALUES (
              '${randomUUID()}', 'exam-generation', '${randomUUID()}', '${randomUUID()}', 'fabricated-region', '${activeOwner}',
              'gemini-4-hydrogen', 'exam-prompt-v1', 'exam-leaves-v1', '2026-12', 'pv', 4.5, 1000,
              'measured', 1000, '2026-12-10T10:06:00.000Z', 25000000, 8000000, 1
            )
          `),
        ).toThrow(/CHECK constraint failed/i);

        // Rejects vision row with NULL region_id
        expect(() =>
          rawDb.exec(`
            INSERT INTO ai_usage_attempts (
              attempt_id, operation_kind, job_id, prospective_source_id, region_id, visual_asset_id,
              owner_process_id, requested_model, prompt_version, response_schema_version,
              accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr,
              accounting_state, effective_micro_myr, created_at
            ) VALUES (
              '${randomUUID()}', 'vision', '${randomUUID()}', '${randomUUID()}', NULL, '${randomUUID()}',
              '${activeOwner}', 'gemini-4-hydrogen', 'p', 's', '2026-12', 'pv', 4.5, 1000,
              'measured', 1000, '2026-12-10T10:06:00.000Z'
            )
          `),
        ).toThrow(/CHECK constraint failed/i);

        // Rejects second concurrent in-flight 'exam-generation' reserved row via partial unique index
        expect(() =>
          rawDb.exec(`
            INSERT INTO ai_usage_attempts (
              attempt_id, operation_kind, job_id, authorization_id, owner_process_id, requested_model,
              prompt_version, response_schema_version, accounting_month, pricing_version,
              usd_to_myr_rate, reserved_micro_myr, accounting_state, effective_micro_myr,
              created_at, authorized_monthly_cap_micro_myr, authorized_run_cap_micro_myr, authorized_max_attempts_per_run
            ) VALUES (
              '${randomUUID()}', 'exam-generation', '${randomUUID()}', '${randomUUID()}', '${activeOwner}',
              'gemini-4-hydrogen', 'exam-prompt-v1', 'exam-leaves-v1', '2026-12', 'pv', 4.5, 1000,
              'reserved', 1000, '2026-12-10T10:06:00.000Z', 25000000, 8000000, 1
            )
          `),
        ).toThrow(/UNIQUE constraint failed/i);

        // Immutable operation_kind, run limits, and authorization binding triggers block raw SQL tampering
        expect(() =>
          rawDb
            .prepare("UPDATE ai_usage_attempts SET operation_kind = 'vision' WHERE attempt_id = ?")
            .run(examAttemptId),
        ).toThrow(/cannot be modified/i);
        expect(() =>
          rawDb
            .prepare(
              "UPDATE ai_usage_attempts SET authorized_run_cap_micro_myr = 100 WHERE attempt_id = ?",
            )
            .run(examAttemptId),
        ).toThrow(/cannot be modified/i);
        expect(() =>
          rawDb
            .prepare("UPDATE ai_usage_attempts SET authorization_id = ? WHERE attempt_id = ?")
            .run(randomUUID(), examAttemptId),
        ).toThrow(/immutable/i);
      } finally {
        rawDb.close();
      }
    } finally {
      upgraded.close();
    }
  });

  it("upgrades populated SQLite v6 data to the current schema with transport and authorization intact and rolls back invalid v6 state", () => {
    // 1. Construct a genuine populated v6 database using SQLite v6 DDL directly.
    const { databasePath } = openPrivateStorage(root);
    const visionMeasuredId = randomUUID();
    const examCompletedId = randomUUID();
    const examCompletedRunId = randomUUID();
    const examHungId = randomUUID();
    const examHungRunId = randomUUID();
    const v6Owner = `pid:999990:${randomUUID()}`;

    const v6Db = new DatabaseSync(databasePath);
    try {
      v6Db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE assessments (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
        CREATE TABLE exam_blueprints (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
        CREATE TABLE slide_decks (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
        CREATE TABLE source_documents (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload)), original_file_key TEXT UNIQUE) STRICT;
        CREATE TABLE source_visual_assets (asset_id TEXT PRIMARY KEY COLLATE NOCASE, source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id), storage_key TEXT NOT NULL UNIQUE) STRICT;
        CREATE TABLE ai_usage_attempts (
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
          accounting_state TEXT NOT NULL CHECK (accounting_state IN ('reserved', 'measured', 'unknown-potentially-chargeable', 'confirmed-not-dispatched')),
          input_token_count INTEGER, cached_input_token_count INTEGER, output_token_count INTEGER, thinking_token_count INTEGER, total_token_count INTEGER,
          modality_details_json TEXT, measured_micro_myr INTEGER,
          effective_micro_myr INTEGER NOT NULL CHECK (effective_micro_myr >= 0),
          overage_micro_myr INTEGER NOT NULL DEFAULT 0 CHECK (overage_micro_myr >= 0),
          outcome_category TEXT, created_at TEXT NOT NULL, dispatched_at TEXT, settled_at TEXT,
          authorized_monthly_cap_micro_myr INTEGER,
          authorized_document_cap_micro_myr INTEGER,
          authorized_max_attempts_per_document INTEGER,
          operation_kind TEXT NOT NULL DEFAULT 'vision' CHECK (operation_kind IN ('vision', 'exam-generation')),
          authorized_run_cap_micro_myr INTEGER,
          authorized_max_attempts_per_run INTEGER,
          CONSTRAINT chk_ai_usage_operation_invariants CHECK (
            (
              operation_kind = 'vision' AND prospective_source_id IS NOT NULL
              AND region_id IS NOT NULL AND visual_asset_id IS NOT NULL
              AND authorized_run_cap_micro_myr IS NULL AND authorized_max_attempts_per_run IS NULL
              AND (authorized_monthly_cap_micro_myr IS NULL) = (authorized_document_cap_micro_myr IS NULL)
              AND (authorized_monthly_cap_micro_myr IS NULL) = (authorized_max_attempts_per_document IS NULL)
            ) OR (
              operation_kind = 'exam-generation' AND prospective_source_id IS NULL AND finalized_source_id IS NULL
              AND region_id IS NULL AND visual_asset_id IS NULL AND authorized_document_cap_micro_myr IS NULL
              AND authorized_max_attempts_per_document IS NULL AND authorized_monthly_cap_micro_myr IS NOT NULL
              AND authorized_monthly_cap_micro_myr >= 1 AND authorized_run_cap_micro_myr IS NOT NULL
              AND authorized_max_attempts_per_run IS NOT NULL
            )
          )
        ) STRICT;
        CREATE TABLE ai_usage_fault_reconciliations (
          attempt_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES ai_usage_attempts(attempt_id) ON DELETE RESTRICT,
          operator_id TEXT NOT NULL, billing_evidence_ref TEXT NOT NULL, reconciliation_note TEXT NOT NULL,
          verified_micro_myr INTEGER NOT NULL CHECK (verified_micro_myr >= 0), adjustment_micro_myr INTEGER NOT NULL, reconciled_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE ai_monthly_expenditure_policy (
          accounting_month TEXT PRIMARY KEY CHECK (accounting_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
          authorized_monthly_cap_micro_myr INTEGER NOT NULL CHECK (authorized_monthly_cap_micro_myr >= 1 AND authorized_monthly_cap_micro_myr <= 30000000),
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE TRIGGER trg_ai_usage_attempts_immutable_authorized_limits
          BEFORE UPDATE OF authorized_monthly_cap_micro_myr, authorized_document_cap_micro_myr, authorized_max_attempts_per_document
          ON ai_usage_attempts BEGIN SELECT RAISE(ABORT, 'immutable'); END;
        CREATE TRIGGER trg_ai_usage_attempts_immutable_operation_identity
          BEFORE UPDATE OF operation_kind, job_id, prospective_source_id, region_id, visual_asset_id, accounting_month, reserved_micro_myr, authorized_run_cap_micro_myr, authorized_max_attempts_per_run
          ON ai_usage_attempts BEGIN SELECT RAISE(ABORT, 'immutable'); END;
        CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_exam
          ON ai_usage_attempts (operation_kind)
          WHERE operation_kind = 'exam-generation' AND accounting_state = 'reserved';
        CREATE INDEX idx_ai_usage_attempts_operation_month_state
          ON ai_usage_attempts (operation_kind, accounting_month, accounting_state);
        CREATE INDEX idx_ai_usage_attempts_operation_job_state
          ON ai_usage_attempts (operation_kind, job_id, accounting_state);
        PRAGMA user_version = 6;
      `);

      // Seed: (a) historical measured vision, (b) completed exam, (c) hung unsettled-after-abort exam, (d) monthly policy
      v6Db
        .prepare(
          `INSERT INTO ai_usage_attempts (
            attempt_id, operation_kind, job_id, prospective_source_id, region_id, visual_asset_id,
            owner_process_id, requested_model, returned_model_version, prompt_version, response_schema_version,
            accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr, accounting_state,
            input_token_count, cached_input_token_count, output_token_count, thinking_token_count, total_token_count,
            measured_micro_myr, effective_micro_myr, overage_micro_myr, outcome_category,
            created_at, dispatched_at, settled_at,
            authorized_monthly_cap_micro_myr, authorized_document_cap_micro_myr, authorized_max_attempts_per_document
          ) VALUES (?, 'vision', ?, ?, 'p1-r1', ?, ?, 'gemini-4-hydrogen', 'gemini-4-hydrogen', 'p2', 's2',
            '2026-12', 'pv', 4.5, 250000, 'measured', 1000, 0, 200, 100, 1300,
            25000, 25000, 0, 'validated-observation',
            '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:01.000Z', '2026-12-12T08:00:02.000Z',
            20000000, 2000000, 20)`,
        )
        .run(visionMeasuredId, randomUUID(), randomUUID(), randomUUID(), v6Owner);

      v6Db
        .prepare(
          `INSERT INTO ai_usage_attempts (
            attempt_id, operation_kind, job_id, owner_process_id, requested_model, returned_model_version,
            prompt_version, response_schema_version, accounting_month, pricing_version, usd_to_myr_rate,
            reserved_micro_myr, accounting_state, input_token_count, cached_input_token_count,
            output_token_count, thinking_token_count, total_token_count, measured_micro_myr, effective_micro_myr,
            overage_micro_myr, outcome_category, created_at, dispatched_at, settled_at,
            authorized_monthly_cap_micro_myr, authorized_run_cap_micro_myr, authorized_max_attempts_per_run
          ) VALUES (?, 'exam-generation', ?, ?, 'gemini-4-hydrogen', 'gemini-4-hydrogen',
            'exam-prompt-v1', 'exam-leaves-v1', '2026-12', 'pv', 4.5, 7216128, 'measured',
            1000, 0, 500, 100, 1600, 27000, 27000, 0, 'provider-response-received',
            '2026-12-12T09:00:00.000Z', '2026-12-12T09:00:01.000Z', '2026-12-12T09:00:05.000Z',
            20000000, 8000000, 1)`,
        )
        .run(examCompletedId, examCompletedRunId, v6Owner);

      v6Db
        .prepare(
          `INSERT INTO ai_usage_attempts (
            attempt_id, operation_kind, job_id, owner_process_id, requested_model,
            prompt_version, response_schema_version, accounting_month, pricing_version, usd_to_myr_rate,
            reserved_micro_myr, accounting_state, effective_micro_myr, overage_micro_myr, outcome_category,
            created_at, dispatched_at, settled_at,
            authorized_monthly_cap_micro_myr, authorized_run_cap_micro_myr, authorized_max_attempts_per_run
          ) VALUES (?, 'exam-generation', ?, ?, 'gemini-4-hydrogen',
            'exam-prompt-v1', 'exam-leaves-v1', '2026-12', 'pv', 4.5, 7216128,
            'unknown-potentially-chargeable', 7216128, 0, 'unsettled-after-abort',
            '2026-12-12T10:00:00.000Z', '2026-12-12T10:00:01.000Z', '2026-12-12T10:01:03.000Z',
            20000000, 8000000, 1)`,
        )
        .run(examHungId, examHungRunId, v6Owner);

      v6Db
        .prepare(
          "INSERT INTO ai_monthly_expenditure_policy (accounting_month, authorized_monthly_cap_micro_myr, updated_at) VALUES ('2026-12', 20000000, '2026-12-12T08:00:00.000Z')",
        )
        .run();
    } finally {
      v6Db.close();
    }

    const upgraded = openLocalPersistence(root);
    try {
      const vis = upgraded.usageLedger.get(visionMeasuredId)!;
      expect(vis.transportState).toBe("completed");
      expect(vis.transportCompletedAt).toBe("2026-12-12T08:00:02.000Z");
      expect(vis.authorizationId).toBeNull();

      const doneExam = upgraded.usageLedger.get(examCompletedId)!;
      expect(doneExam.transportState).toBe("completed");
      expect(doneExam.authorizationId).toBe(examCompletedRunId);

      // Conservatively backfilled: pre-v7 unsettled-after-abort exam row retains active transport exclusion!
      const hungExam = upgraded.usageLedger.get(examHungId)!;
      expect(hungExam.transportState).toBe("active");
      expect(hungExam.transportCompletedAt).toBeNull();
      expect(hungExam.authorizationId).toBe(examHungRunId);
      expect(
        upgraded.usageLedger.getMonthlyBudgetPolicy("2026-12")?.authorizedMonthlyCapMicroMyr,
      ).toBe(20_000_000);

      // New exam reservation is immediately blocked until explicit audited operator recovery!
      const blocked = upgraded.usageLedger.reserveExamAttempt({
        attemptId: randomUUID(),
        runId: randomUUID(),
        authorizationId: randomUUID(),
        authorizationBindingSha256: "b".repeat(64),
        ownerProcessId: `pid:${process.pid}:${randomUUID()}`,
        requestedModel: "gemini-4-hydrogen",
        promptVersion: "exam-prompt-v1",
        responseSchemaVersion: "exam-leaves-v1",
        accountingMonth: "2026-12",
        pricingVersion: "pv",
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
        createdAt: "2026-12-13T10:00:00.000Z",
        limits: {
          effectiveMonthlyCapMicroMyr: 20_000_000,
          perRunCapMicroMyr: 8_000_000,
          maxAttemptsPerRun: 1,
        },
      });
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.reason).toBe("CONCURRENT_OPERATION_ACTIVE");
      }

      // Raw SQL trigger check: cannot revert dispatched_at or mutate terminal completed transport
      const rawDb = new DatabaseSync(databasePath);
      try {
        expect(rawDb.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
        expect(() =>
          rawDb
            .prepare("UPDATE ai_usage_attempts SET dispatched_at = NULL WHERE attempt_id = ?")
            .run(examHungId),
        ).toThrow(/cannot revert dispatch/i);
        expect(() =>
          rawDb
            .prepare("UPDATE ai_usage_attempts SET transport_state = 'active' WHERE attempt_id = ?")
            .run(examCompletedId),
        ).toThrow(/Terminal transport lifecycle state/i);
      } finally {
        rawDb.close();
      }
    } finally {
      upgraded.close();
    }

    // 2. Rollback check: a corrupt v6 DB (confirmed-not-dispatched with non-null dispatched_at) rolls back cleanly to v6
    const rollbackRoot = mkdtempSync(path.join(tmpdir(), "paperforge-v6-rollback-"));
    try {
      const { databasePath: rollbackPath } = openPrivateStorage(rollbackRoot);
      const corruptV6 = new DatabaseSync(rollbackPath);
      try {
        corruptV6.exec(`
          PRAGMA foreign_keys = ON;
          CREATE TABLE assessments (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
          CREATE TABLE exam_blueprints (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
          CREATE TABLE slide_decks (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
          CREATE TABLE source_documents (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload)), original_file_key TEXT UNIQUE) STRICT;
          CREATE TABLE source_visual_assets (asset_id TEXT PRIMARY KEY COLLATE NOCASE, source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id), storage_key TEXT NOT NULL UNIQUE) STRICT;
          CREATE TABLE ai_usage_attempts (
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
            accounting_state TEXT NOT NULL CHECK (accounting_state IN ('reserved', 'measured', 'unknown-potentially-chargeable', 'confirmed-not-dispatched')),
            input_token_count INTEGER, cached_input_token_count INTEGER, output_token_count INTEGER, thinking_token_count INTEGER, total_token_count INTEGER,
            modality_details_json TEXT, measured_micro_myr INTEGER,
            effective_micro_myr INTEGER NOT NULL CHECK (effective_micro_myr >= 0),
            overage_micro_myr INTEGER NOT NULL DEFAULT 0 CHECK (overage_micro_myr >= 0),
            outcome_category TEXT, created_at TEXT NOT NULL, dispatched_at TEXT, settled_at TEXT,
            authorized_monthly_cap_micro_myr INTEGER,
            authorized_document_cap_micro_myr INTEGER,
            authorized_max_attempts_per_document INTEGER,
            operation_kind TEXT NOT NULL DEFAULT 'vision' CHECK (operation_kind IN ('vision', 'exam-generation')),
            authorized_run_cap_micro_myr INTEGER,
            authorized_max_attempts_per_run INTEGER
          ) STRICT;
          CREATE TABLE ai_usage_fault_reconciliations (
            attempt_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES ai_usage_attempts(attempt_id) ON DELETE RESTRICT,
            operator_id TEXT NOT NULL, billing_evidence_ref TEXT NOT NULL, reconciliation_note TEXT NOT NULL,
            verified_micro_myr INTEGER NOT NULL CHECK (verified_micro_myr >= 0), adjustment_micro_myr INTEGER NOT NULL, reconciled_at TEXT NOT NULL
          ) STRICT;
          CREATE TABLE ai_monthly_expenditure_policy (
            accounting_month TEXT PRIMARY KEY,
            authorized_monthly_cap_micro_myr INTEGER NOT NULL,
            updated_at TEXT NOT NULL
          ) STRICT;
          CREATE UNIQUE INDEX idx_ai_usage_attempts_single_inflight_exam
            ON ai_usage_attempts (operation_kind)
            WHERE operation_kind = 'exam-generation' AND accounting_state = 'reserved';
          PRAGMA user_version = 6;
        `);
        corruptV6
          .prepare(
            `INSERT INTO ai_usage_attempts (
              attempt_id, operation_kind, job_id, prospective_source_id, region_id, visual_asset_id,
              owner_process_id, requested_model, prompt_version, response_schema_version,
              accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr,
              accounting_state, effective_micro_myr, created_at, dispatched_at, settled_at
            ) VALUES (?, 'vision', ?, ?, 'p1-r1', ?, 'pid:1:x', 'gemini-4-hydrogen', 'p', 's',
              '2026-12', 'pv', 4.5, 1000, 'confirmed-not-dispatched', 0,
              '2026-12-10T10:00:00.000Z', '2026-12-10T10:00:01.000Z', '2026-12-10T10:00:02.000Z')`,
          )
          .run(randomUUID(), randomUUID(), randomUUID(), randomUUID());
      } finally {
        corruptV6.close();
      }

      expect(() => openLocalPersistence(rollbackRoot)).toThrow();
      const checkRollback = new DatabaseSync(rollbackPath, { readOnly: true });
      try {
        expect(checkRollback.prepare("PRAGMA user_version").get()).toEqual({ user_version: 6 });
        const cols = checkRollback.prepare("PRAGMA table_info(ai_usage_attempts)").all() as Array<{
          readonly name: string;
        }>;
        expect(cols.some((c) => c.name === "transport_state")).toBe(false);
        expect(cols.some((c) => c.name === "authorization_id")).toBe(false);
      } finally {
        checkRollback.close();
      }
    } finally {
      rmSync(rollbackRoot, { recursive: true, force: true });
    }
  });

  it("rolls back v5-to-v6 migration atomically without advancing user_version when an existing row violates v6 invariants", () => {
    const { databasePath } = openPrivateStorage(root);
    const badRowId = randomUUID();
    const corruptV5Db = new DatabaseSync(databasePath);
    try {
      corruptV5Db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE assessments (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
        CREATE TABLE exam_blueprints (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
        CREATE TABLE slide_decks (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
        CREATE TABLE source_documents (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload)), original_file_key TEXT UNIQUE) STRICT;
        CREATE TABLE source_visual_assets (asset_id TEXT PRIMARY KEY COLLATE NOCASE, source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id), storage_key TEXT NOT NULL UNIQUE) STRICT;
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
          accounting_state TEXT NOT NULL CHECK (accounting_state IN ('reserved', 'measured', 'unknown-potentially-chargeable', 'confirmed-not-dispatched')),
          input_token_count INTEGER, cached_input_token_count INTEGER, output_token_count INTEGER, thinking_token_count INTEGER, total_token_count INTEGER,
          modality_details_json TEXT, measured_micro_myr INTEGER,
          effective_micro_myr INTEGER NOT NULL CHECK (effective_micro_myr >= 0),
          overage_micro_myr INTEGER NOT NULL DEFAULT 0 CHECK (overage_micro_myr >= 0),
          outcome_category TEXT, created_at TEXT NOT NULL, dispatched_at TEXT, settled_at TEXT,
          authorized_monthly_cap_micro_myr INTEGER,
          authorized_document_cap_micro_myr INTEGER,
          authorized_max_attempts_per_document INTEGER
        ) STRICT;
        CREATE TABLE ai_usage_fault_reconciliations (
          attempt_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES ai_usage_attempts(attempt_id) ON DELETE RESTRICT,
          operator_id TEXT NOT NULL, billing_evidence_ref TEXT NOT NULL, reconciliation_note TEXT NOT NULL,
          verified_micro_myr INTEGER NOT NULL CHECK (verified_micro_myr >= 0), adjustment_micro_myr INTEGER NOT NULL, reconciled_at TEXT NOT NULL
        ) STRICT;
        PRAGMA user_version = 5;
      `);

      // Deliberately insert inconsistent v5 limit columns (monthly set, document NULL) so v6 CHECK fails!
      corruptV5Db
        .prepare(
          `INSERT INTO ai_usage_attempts (
            attempt_id, job_id, prospective_source_id, region_id, visual_asset_id,
            owner_process_id, requested_model, prompt_version, response_schema_version,
            accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr,
            accounting_state, effective_micro_myr, created_at,
            authorized_monthly_cap_micro_myr, authorized_document_cap_micro_myr, authorized_max_attempts_per_document
          ) VALUES (?, ?, ?, 'p1-r1', ?, 'pid:1:x', 'gemini-4-hydrogen', 'p', 's',
            '2026-12', 'pv', 4.5, 1000, 'measured', 1000, '2026-12-10T10:00:00.000Z',
            25000000, NULL, NULL)`,
        )
        .run(badRowId, randomUUID(), randomUUID(), randomUUID());
    } finally {
      corruptV5Db.close();
    }

    expect(() => openLocalPersistence(root)).toThrow();

    const inspectDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(inspectDb.prepare("PRAGMA user_version").get()).toEqual({ user_version: 5 });
      const cols = inspectDb.prepare("PRAGMA table_info(ai_usage_attempts)").all() as Array<{
        readonly name: string;
      }>;
      expect(cols.some((c) => c.name === "operation_kind")).toBe(false);
      expect(
        inspectDb
          .prepare("SELECT COUNT(*) AS count FROM ai_usage_attempts WHERE attempt_id = ?")
          .get(badRowId),
      ).toEqual({ count: 1 });
    } finally {
      inspectDb.close();
    }
  });

  it("persists visual assets atomically, enforces 1:1 immutability, isolates across sources, and survives reopen", () => {
    const fixtureA = buildEnrichedVisualFixture();
    const fixtureB = buildEnrichedVisualFixture({
      visualSpecs: [{ width: 96, height: 64, bytes: makeRealPng(96, 64, "#c84b31") }],
    });
    const pdfBytesA = Buffer.from("%PDF-1.4 mixed-A");
    const pdfBytesB = Buffer.from("%PDF-1.4 mixed-B");
    let cleanedA = false;
    let cleanedB = false;

    const first = openLocalPersistence(root);
    let mappingsA: readonly SourceVisualAssetMapping[];
    let mappingsB: readonly SourceVisualAssetMapping[];
    try {
      expect(first.sourceVisualFiles).not.toHaveProperty("remove");
      mappingsA = first.persistPdfImportWithVisualAssets(
        {
          ...fixtureA,
          cleanupStaging: () => {
            cleanedA = true;
          },
        },
        pdfBytesA,
        () => {},
      );
      mappingsB = first.persistPdfImportWithVisualAssets(
        {
          ...fixtureB,
          cleanupStaging: () => {
            cleanedB = true;
          },
        },
        pdfBytesB,
        () => {},
      );
      expect(cleanedA).toBe(true);
      expect(cleanedB).toBe(true);

      // Idempotent retry with uppercase UUIDs succeeds without mutating rows.
      const origKeyA = first.repositories.sources.get(fixtureA.document.id)!.originalFileKey!;
      first.repositories.sources.saveWithVisualAssets(
        {
          ...fixtureA.document,
          id: fixtureA.document.id.toUpperCase(),
        },
        origKeyA,
        mappingsA.map((m) => ({ assetId: m.assetId.toUpperCase(), storageKey: m.storageKey })),
      );

      // Mutating visual associations under the same source ID is rejected even when bytes match.
      const duplicateValidVisualKey = first.sourceVisualFiles.write(
        fixtureA.visualAssets[0]!.bytes,
      );
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(fixtureA.document, origKeyA, [
          { assetId: mappingsA[0]!.assetId, storageKey: duplicateValidVisualKey },
          mappingsA[1]!,
        ]),
      ).toThrow("different visual asset associations");

      // Missing mapping, extra mapping, missing file, and reused storage key are all rejected.
      const fixtureC = buildEnrichedVisualFixture({
        visualSpecs: [{ width: 120, height: 80, bytes: fixtureA.visualAssets[0]!.bytes }],
      });
      const origKeyC = first.sourceFiles.write(Buffer.from("%PDF-1.4 mixed-C"));
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(fixtureC.document, origKeyC, []),
      ).toThrow("1:1");
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(fixtureC.document, origKeyC, [
          { assetId: randomUUID(), storageKey: duplicateValidVisualKey },
        ]),
      ).toThrow("missing its storage mapping");
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(fixtureC.document, origKeyC, [
          {
            assetId: fixtureC.visualAssets[0]!.assetId,
            storageKey: randomUUID() as typeof origKeyC,
          },
        ]),
      ).toThrow("visual asset file is missing");
      // Reusing another source's storage_key violates UNIQUE and rolls back source_documents insert.
      expect(() =>
        first.repositories.sources.saveWithVisualAssets(fixtureC.document, origKeyC, [
          {
            assetId: fixtureC.visualAssets[0]!.assetId,
            storageKey: mappingsA[0]!.storageKey,
          },
        ]),
      ).toThrow();
      expect(first.repositories.sources.get(fixtureC.document.id)).toBeUndefined();

      // Hash mismatch in persistPdfImportWithVisualAssets is rejected before writing files.
      const expectedPng = makeRealPng(80, 60, "#1144aa");
      const tamperedPng = makeRealPng(80, 60, "#aa1144");
      const badBytesFixture = buildEnrichedVisualFixture({
        visualSpecs: [{ width: 80, height: 60, bytes: expectedPng }],
      });
      const filesBefore = readdirSync(path.join(root, ".data", "source-visuals"));
      expect(() =>
        first.persistPdfImportWithVisualAssets(
          {
            document: badBytesFixture.document,
            visualAssets: [
              {
                assetId: badBytesFixture.visualAssets[0]!.assetId,
                bytes: tamperedPng,
              },
            ],
          },
          Buffer.from("%PDF-1.4 tampered"),
          () => {},
        ),
      ).toThrow(/byte length|SHA-256/i);
      expect(readdirSync(path.join(root, ".data", "source-visuals"))).toEqual(filesBefore);
    } finally {
      first.close();
    }

    // Reopen persistence and verify restart durability + cross-source isolation.
    const second = openLocalPersistence(root);
    try {
      const reloadedA = second.repositories.sources.get(fixtureA.document.id);
      expect(reloadedA?.document).toStrictEqual(fixtureA.document);
      expect(second.sourceFiles.read(reloadedA!.originalFileKey!)).toEqual(pdfBytesA);

      const reloadedMappingsA = second.repositories.sources.getVisualAssets(fixtureA.document.id);
      expect(reloadedMappingsA).toStrictEqual(mappingsA);
      for (let i = 0; i < reloadedMappingsA.length; i += 1) {
        const mapping = reloadedMappingsA[i]!;
        expect(
          second.repositories.sources.getVisualAsset(fixtureA.document.id, mapping.assetId),
        ).toStrictEqual(mapping);
        // Cross-source lookup must return undefined.
        expect(
          second.repositories.sources.getVisualAsset(fixtureB.document.id, mapping.assetId),
        ).toBeUndefined();
        expect(second.sourceVisualFiles.read(mapping.storageKey)).toEqual(
          Buffer.from(fixtureA.visualAssets[i]!.bytes),
        );
      }

      const reloadedMappingsB = second.repositories.sources.getVisualAssets(fixtureB.document.id);
      expect(reloadedMappingsB).toStrictEqual(mappingsB);
      expect(second.sourceVisualFiles.read(reloadedMappingsB[0]!.storageKey)).toEqual(
        Buffer.from(fixtureB.visualAssets[0]!.bytes),
      );
      expect(second.repositories.sources.getVisualAsset("not-a-uuid", "also-bad")).toBeUndefined();
      expect(second.repositories.sources.getVisualAssets("not-a-uuid")).toEqual([]);
    } finally {
      second.close();
    }
  });

  it("reconciles failed visual imports safely across pre-commit, post-commit, and ambiguous failure modes", () => {
    const store = openLocalPersistence(root);
    try {
      const sourcesDir = path.join(root, ".data", "sources");
      const visualsDir = path.join(root, ".data", "source-visuals");

      // 1. Pre-commit deadline error cleans up newly written original + visual files and staging.
      const fixturePre = buildEnrichedVisualFixture();
      let stagingCleanedPre = false;
      let deadlineCalls = 0;
      expect(() =>
        store.persistPdfImportWithVisualAssets(
          {
            ...fixturePre,
            cleanupStaging: () => {
              stagingCleanedPre = true;
            },
          },
          Buffer.from("%PDF-1.4 pre-commit"),
          () => {
            deadlineCalls += 1;
            // Let asset writes and original write run, fail right before saveWithVisualAssets.
            if (deadlineCalls === 5) {
              throw new Error("Deadline exceeded right before commit");
            }
          },
        ),
      ).toThrow("Deadline exceeded right before commit");
      expect(stagingCleanedPre).toBe(true);
      expect(store.repositories.sources.get(fixturePre.document.id)).toBeUndefined();
      expect(readdirSync(sourcesDir)).toEqual([]);
      expect(readdirSync(visualsDir)).toEqual([]);

      // 2. Post-commit exception: reconciliation confirms committed row + files and preserves everything.
      const fixturePost = buildEnrichedVisualFixture();
      const origSave = store.repositories.sources.saveWithVisualAssets.bind(
        store.repositories.sources,
      );
      const saveSpy = vi
        .spyOn(store.repositories.sources, "saveWithVisualAssets")
        .mockImplementationOnce((doc, origKey, mappings) => {
          origSave(doc, origKey, mappings);
          throw new Error("Simulated transient error after SQLite commit");
        });

      const recoveredMappings = store.persistPdfImportWithVisualAssets(
        fixturePost,
        Buffer.from("%PDF-1.4 post-commit"),
        () => {},
      );
      saveSpy.mockRestore();
      expect(recoveredMappings).toHaveLength(2);
      expect(store.repositories.sources.get(fixturePost.document.id)?.document).toStrictEqual(
        fixturePost.document,
      );
      expect(store.repositories.sources.getVisualAssets(fixturePost.document.id)).toStrictEqual(
        recoveredMappings,
      );
      for (const mapping of recoveredMappings) {
        expect(store.sourceVisualFiles.exists(mapping.storageKey)).toBe(true);
      }

      // 3. Conflicting save under same source ID preserves existing files and deletes only new orphans.
      const sourcesBeforeConflict = new Set(readdirSync(sourcesDir));
      const visualsBeforeConflict = new Set(readdirSync(visualsDir));
      expect(() =>
        store.persistPdfImportWithVisualAssets(
          {
            ...fixturePost,
            document: {
              ...fixturePost.document,
              fileName: "Conflicting-Copy.pdf",
            },
          },
          Buffer.from("%PDF-1.4 conflicting-copy"),
          () => {},
        ),
      ).toThrow("different snapshot");
      expect(new Set(readdirSync(sourcesDir))).toEqual(sourcesBeforeConflict);
      expect(new Set(readdirSync(visualsDir))).toEqual(visualsBeforeConflict);

      // 4. Ambiguous commit outcome during reconciliation retains newly written files conservatively.
      const fixtureAmbiguous = buildEnrichedVisualFixture({
        visualSpecs: [{ width: 64, height: 48, bytes: makeRealPng(64, 48, "#6a4c93") }],
      });
      const sourcesBeforeAmbiguous = readdirSync(sourcesDir).length;
      const visualsBeforeAmbiguous = readdirSync(visualsDir).length;
      const saveFailSpy = vi
        .spyOn(store.repositories.sources, "saveWithVisualAssets")
        .mockImplementationOnce(() => {
          throw new Error("Simulated I/O error during commit");
        });
      const reconcileFailSpy = vi
        .spyOn(store.repositories.sources, "reconcileFailedImportWithVisualAssets")
        .mockImplementationOnce(() => {
          throw new Error("SQLITE_BUSY: ambiguous commit state during reconciliation");
        });

      expect(() =>
        store.persistPdfImportWithVisualAssets(
          fixtureAmbiguous,
          Buffer.from("%PDF-1.4 ambiguous"),
          () => {},
        ),
      ).toThrow("ambiguous commit state");
      saveFailSpy.mockRestore();
      reconcileFailSpy.mockRestore();

      // Newly written original + visual files must NOT have been deleted under ambiguous status.
      expect(readdirSync(sourcesDir).length).toBe(sourcesBeforeAmbiguous + 1);
      expect(readdirSync(visualsDir).length).toBe(visualsBeforeAmbiguous + 1);
    } finally {
      store.close();
    }
  });

  it("OBS-P044-001: enforces descriptor-to-retained-file integrity across legacy save, legacy import, and direct saveWithVisualAssets", () => {
    const store = openLocalPersistence(root);
    const dbPath = path.join(root, ".data", "paperforge.sqlite");
    const countSourceRows = (id: string): number => {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return (
          db.prepare("SELECT COUNT(*) AS count FROM source_documents WHERE id = ?").get(id) as {
            count: number;
          }
        ).count;
      } finally {
        db.close();
      }
    };
    const countVisualRows = (id: string): number => {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return (
          db
            .prepare("SELECT COUNT(*) AS count FROM source_visual_assets WHERE source_id = ?")
            .get(id) as { count: number }
        ).count;
      } finally {
        db.close();
      }
    };

    try {
      const sourcesDir = path.join(root, ".data", "sources");
      const assetBearing = buildEnrichedVisualFixture();
      const origPdfBytes = Buffer.from("%PDF-1.4 obs-p044-001");

      // 1. Legacy save() rejects new asset-bearing source and writes zero DB rows.
      expect(() => store.repositories.sources.save(assetBearing.document)).toThrow(
        "saveWithVisualAssets",
      );
      expect(countSourceRows(assetBearing.document.id)).toBe(0);
      expect(countVisualRows(assetBearing.document.id)).toBe(0);

      // 2. Legacy persistPdfImport() rejects new asset-bearing source without writing original file or DB rows.
      const sourceFilesBefore = readdirSync(sourcesDir);
      expect(() => store.persistPdfImport(assetBearing.document, origPdfBytes, () => {})).toThrow(
        "persistPdfImportWithVisualAssets",
      );
      expect(countSourceRows(assetBearing.document.id)).toBe(0);
      expect(countVisualRows(assetBearing.document.id)).toBe(0);
      expect(readdirSync(sourcesDir)).toEqual(sourceFilesBefore);

      // 3. Direct saveWithVisualAssets() rejects a different retained PNG of the EXACT same dimensions and byte length (SHA-256 mismatch).
      const pngA = makeRealPng(120, 80, "#286ed2");
      const pngSameSizeDifferentPixels = makeRealPng(120, 80, "#d26e28");
      const sameDimFixture = buildEnrichedVisualFixture({
        visualSpecs: [{ width: 120, height: 80, bytes: pngA }],
      });
      const origKey1 = store.sourceFiles.write(origPdfBytes);
      const wrongContentKey = store.sourceVisualFiles.write(pngSameSizeDifferentPixels);
      expect(() =>
        store.repositories.sources.saveWithVisualAssets(sameDimFixture.document, origKey1, [
          { assetId: sameDimFixture.visualAssets[0]!.assetId, storageKey: wrongContentKey },
        ]),
      ).toThrow(/SHA-256|byte length/i);
      expect(countSourceRows(sameDimFixture.document.id)).toBe(0);
      expect(countVisualRows(sameDimFixture.document.id)).toBe(0);

      // 4. Direct saveWithVisualAssets() rejects mismatched byte length explicitly.
      const differentSizePng = makeRealPng(200, 150, "#197278");
      const differentSizeKey = store.sourceVisualFiles.write(differentSizePng);
      expect(() =>
        store.repositories.sources.saveWithVisualAssets(sameDimFixture.document, origKey1, [
          { assetId: sameDimFixture.visualAssets[0]!.assetId, storageKey: differentSizeKey },
        ]),
      ).toThrow(/byte length/i);
      expect(countSourceRows(sameDimFixture.document.id)).toBe(0);

      // 5. Direct saveWithVisualAssets() rejects PNG whose IHDR dimensions disagree with descriptor widthPx/heightPx (even if byteLength and SHA-256 match).
      const actualSmallPng = makeRealPng(40, 30, "#336699");
      const wrongDimFixture = buildEnrichedVisualFixture({
        visualSpecs: [{ width: 120, height: 80, bytes: actualSmallPng }],
      });
      const actualSmallKey = store.sourceVisualFiles.write(actualSmallPng);
      expect(() =>
        store.repositories.sources.saveWithVisualAssets(wrongDimFixture.document, origKey1, [
          { assetId: wrongDimFixture.visualAssets[0]!.assetId, storageKey: actualSmallKey },
        ]),
      ).toThrow(/PNG width|PNG height/i);
      expect(countSourceRows(wrongDimFixture.document.id)).toBe(0);
      expect(countVisualRows(wrongDimFixture.document.id)).toBe(0);

      // 6. Direct saveWithVisualAssets() rejects non-PNG bytes declared as image/png (even if byteLength and SHA-256 match).
      const fakePngBytes = Buffer.from("NOT-A-VALID-PNG-BINARY-STREAM");
      const fakePngFixture = buildEnrichedVisualFixture({
        visualSpecs: [{ width: 40, height: 30, bytes: fakePngBytes }],
      });
      const fakePngKey = store.sourceVisualFiles.write(fakePngBytes);
      expect(() =>
        store.repositories.sources.saveWithVisualAssets(fakePngFixture.document, origKey1, [
          { assetId: fakePngFixture.visualAssets[0]!.assetId, storageKey: fakePngKey },
        ]),
      ).toThrow(/PNG verification/i);
      expect(countSourceRows(fakePngFixture.document.id)).toBe(0);

      // 7. Direct saveWithVisualAssets() rejects extra association absent from snapshot and duplicate storage key.
      const twoAssetFixture = buildEnrichedVisualFixture();
      const k0 = store.sourceVisualFiles.write(twoAssetFixture.visualAssets[0]!.bytes);
      const k1 = store.sourceVisualFiles.write(twoAssetFixture.visualAssets[1]!.bytes);
      expect(() =>
        store.repositories.sources.saveWithVisualAssets(twoAssetFixture.document, origKey1, [
          { assetId: twoAssetFixture.visualAssets[0]!.assetId, storageKey: k0 },
          { assetId: twoAssetFixture.visualAssets[1]!.assetId, storageKey: k1 },
          { assetId: randomUUID(), storageKey: actualSmallKey },
        ]),
      ).toThrow("1:1");
      expect(() =>
        store.repositories.sources.saveWithVisualAssets(twoAssetFixture.document, origKey1, [
          { assetId: twoAssetFixture.visualAssets[0]!.assetId, storageKey: k0 },
          { assetId: twoAssetFixture.visualAssets[1]!.assetId, storageKey: k0 },
        ]),
      ).toThrow(/Duplicate visual asset storage key/i);
      expect(countSourceRows(twoAssetFixture.document.id)).toBe(0);

      // 8. Exact valid asset-aware save commits atomically with 1:1 rows and exact retained bytes.
      const validMappings: SourceVisualAssetMapping[] = [
        { assetId: twoAssetFixture.visualAssets[0]!.assetId, storageKey: k0 },
        { assetId: twoAssetFixture.visualAssets[1]!.assetId, storageKey: k1 },
      ];
      store.repositories.sources.saveWithVisualAssets(
        twoAssetFixture.document,
        origKey1,
        validMappings,
      );
      expect(countSourceRows(twoAssetFixture.document.id)).toBe(1);
      expect(countVisualRows(twoAssetFixture.document.id)).toBe(2);
      expect(store.sourceVisualFiles.read(k0)).toEqual(
        Buffer.from(twoAssetFixture.visualAssets[0]!.bytes),
      );
      expect(store.sourceVisualFiles.read(k1)).toEqual(
        Buffer.from(twoAssetFixture.visualAssets[1]!.bytes),
      );

      // 9. Legacy save() cannot bypass or mutate an existing asset-bearing source.
      expect(() => store.repositories.sources.save(twoAssetFixture.document)).toThrow(
        "saveWithVisualAssets",
      );
      const strippedSameId: SourceDocument = {
        ...twoAssetFixture.document,
        ingestion: {
          ...twoAssetFixture.document.ingestion!,
          visualAssets: [],
          unresolvedVisuals: twoAssetFixture.document.ingestion!.unresolvedVisuals.map((uv) => ({
            ...uv,
            visualAssetIds: undefined,
          })),
        },
      };
      expect(() => store.repositories.sources.save(strippedSameId)).toThrow("different snapshot");
      expect(countVisualRows(twoAssetFixture.document.id)).toBe(2);

      // 10. Ordinary asset-free native source persistence via save() and persistPdfImport() remains intact.
      const nativeOnlyDoc = createServiceFixtures().sources.instructional;
      store.persistPdfImport(nativeOnlyDoc, Buffer.from("%PDF-1.4 native-only"), () => {});
      expect(countSourceRows(nativeOnlyDoc.id)).toBe(1);
      expect(countVisualRows(nativeOnlyDoc.id)).toBe(0);
    } finally {
      store.close();
    }
  });

  it("migrates existing SQLite v7 databases to v8, enforces immutability/revision triggers, and protects referenced sources", () => {
    const { exam, sources } = createServiceFixtures();
    const { databasePath } = openPrivateStorage(root);

    // Seed a genuine v7 database with an assessment, source, and standalone blueprint.
    const v7 = new DatabaseSync(databasePath);
    try {
      v7.exec("PRAGMA foreign_keys = ON");
      v7.exec(`
        CREATE TABLE assessments (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
        CREATE TABLE exam_blueprints (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
        CREATE TABLE slide_decks (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload))) STRICT;
        CREATE TABLE source_documents (id TEXT PRIMARY KEY COLLATE NOCASE, payload TEXT NOT NULL CHECK (json_valid(payload)), original_file_key TEXT UNIQUE) STRICT;
        CREATE TABLE source_visual_assets (asset_id TEXT PRIMARY KEY COLLATE NOCASE, source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id), storage_key TEXT NOT NULL UNIQUE) STRICT;
        CREATE TABLE ai_usage_attempts (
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
          accounting_state TEXT NOT NULL CHECK (accounting_state IN ('reserved', 'measured', 'unknown-potentially-chargeable', 'confirmed-not-dispatched')),
          input_token_count INTEGER, cached_input_token_count INTEGER, output_token_count INTEGER, thinking_token_count INTEGER, total_token_count INTEGER,
          modality_details_json TEXT, measured_micro_myr INTEGER,
          effective_micro_myr INTEGER NOT NULL CHECK (effective_micro_myr >= 0),
          overage_micro_myr INTEGER NOT NULL DEFAULT 0 CHECK (overage_micro_myr >= 0),
          outcome_category TEXT, created_at TEXT NOT NULL, dispatched_at TEXT, settled_at TEXT,
          authorized_monthly_cap_micro_myr INTEGER,
          authorized_document_cap_micro_myr INTEGER,
          authorized_max_attempts_per_document INTEGER,
          operation_kind TEXT NOT NULL DEFAULT 'vision' CHECK (operation_kind IN ('vision', 'exam-generation')),
          authorized_run_cap_micro_myr INTEGER,
          authorized_max_attempts_per_run INTEGER,
          authorization_id TEXT COLLATE NOCASE,
          authorization_binding_sha256 TEXT,
          transport_state TEXT NOT NULL DEFAULT 'not-dispatched' CHECK (transport_state IN ('not-dispatched', 'active', 'completed', 'recovered-abandoned')),
          transport_completed_at TEXT,
          transport_recovery_audit_json TEXT
        ) STRICT;
        CREATE TABLE ai_usage_fault_reconciliations (
          attempt_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES ai_usage_attempts(attempt_id) ON DELETE RESTRICT,
          operator_id TEXT NOT NULL, billing_evidence_ref TEXT NOT NULL, reconciliation_note TEXT NOT NULL,
          verified_micro_myr INTEGER NOT NULL CHECK (verified_micro_myr >= 0), adjustment_micro_myr INTEGER NOT NULL, reconciled_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE ai_monthly_expenditure_policy (
          accounting_month TEXT PRIMARY KEY CHECK (accounting_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
          authorized_monthly_cap_micro_myr INTEGER NOT NULL CHECK (authorized_monthly_cap_micro_myr >= 1 AND authorized_monthly_cap_micro_myr <= 30000000),
          updated_at TEXT NOT NULL
        ) STRICT;
        PRAGMA user_version = 7;
      `);
      v7.prepare(
        "INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, NULL)",
      ).run(sources.instructional.id, JSON.stringify(sources.instructional));
      v7.prepare("INSERT INTO exam_blueprints (id, payload) VALUES (?, ?)").run(
        exam.blueprint.id,
        JSON.stringify(exam.blueprint),
      );
      v7.prepare("INSERT INTO assessments (id, payload) VALUES (?, ?)").run(
        exam.assessment.id,
        JSON.stringify(exam.assessment),
      );
    } finally {
      v7.close();
    }

    const store = openLocalPersistence(root);
    try {
      // Existing v7 data preserved, and standalone unconfirmed blueprint remains updatable.
      expect(store.repositories.sources.get(sources.instructional.id)?.document).toEqual(
        sources.instructional,
      );
      expect(store.repositories.blueprints.get(exam.blueprint.id)).toEqual(exam.blueprint);
      expect(store.repositories.assessments.list()).toEqual([exam.assessment]);
      const updatedStandalone = { ...exam.blueprint, title: "Updated standalone blueprint" };
      store.repositories.blueprints.save(updatedStandalone);
      expect(store.repositories.blueprints.get(exam.blueprint.id)).toEqual(updatedStandalone);

      // Create durable draft bound to the persisted source.
      const candidate = {
        ...exam.candidate,
        structuralSourceReferences: [{ documentId: sources.instructional.id }],
      };
      const workingDraft = {
        id: candidate.id,
        title: "Reviewed Exam Blueprint",
        structuralSourceReferences: [{ documentId: sources.instructional.id }],
        sections: [
          {
            id: exam.blueprint.sections[0]!.id,
            title: "Section A",
            instructions: "Answer all questions.",
            policyMode: "all" as const,
            rawRequiredCount: "",
            items: [
              {
                id: exam.blueprint.sections[0]!.items[0]!.id,
                kind: "question" as const,
                rawMarks: "10",
                guidance: "",
              },
            ],
          },
        ],
      };

      const created = store.repositories.examBlueprintLifecycle.createDraft({
        id: candidate.id,
        sourceDocumentId: sources.instructional.id,
        extractionMode: "offline",
        originalCandidate: candidate,
        workingDraft,
        reviewDecisions: [],
        nowIso: "2026-12-19T14:00:00.000Z",
      });
      expect(created.revision).toBe(1);

      // Advance revision cleanly and reject stale revision without mutating persisted state.
      const rev2 = store.repositories.examBlueprintLifecycle.updateDraft({
        draftId: created.id,
        expectedRevision: 1,
        workingDraft: { ...workingDraft, title: "Revision 2 Title" },
        reviewDecisions: [],
        nowIso: "2026-12-19T14:01:00.000Z",
      });
      expect(rev2.revision).toBe(2);

      expect(() =>
        store.repositories.examBlueprintLifecycle.updateDraft({
          draftId: created.id,
          expectedRevision: 1,
          workingDraft: { ...workingDraft, title: "Stale overwrite" },
          reviewDecisions: [],
          nowIso: "2026-12-19T14:02:00.000Z",
        }),
      ).toThrow(ExamBlueprintDraftRevisionConflictError);
      expect(
        store.repositories.examBlueprintLifecycle.getDraft(created.id)?.workingDraft.title,
      ).toBe("Revision 2 Title");

      // Confirm atomically into exam_blueprints + exam_blueprint_confirmations.
      const confirmedBlueprintId = randomUUID();
      const confirmedBlueprint = {
        ...exam.blueprint,
        id: confirmedBlueprintId,
        structuralSourceReferences: [{ documentId: sources.instructional.id }],
      };
      const confirmation = store.repositories.examBlueprintLifecycle.confirmDraftAtomically({
        draftId: created.id,
        expectedRevision: 2,
        buildConfirmation: () => ({
          blueprint: confirmedBlueprint,
          reviewDecisionsSnapshot: [],
          confirmedAt: "2026-12-19T14:03:00.000Z",
        }),
      });
      expect(confirmation.blueprintId).toBe(confirmedBlueprintId);
      expect(store.repositories.blueprints.get(confirmedBlueprintId)).toEqual(confirmedBlueprint);

      // Duplicate confirmation on the same revision rejected atomically.
      expect(() =>
        store.repositories.examBlueprintLifecycle.confirmDraftAtomically({
          draftId: created.id,
          expectedRevision: 2,
          buildConfirmation: () => ({
            blueprint: { ...confirmedBlueprint, id: randomUUID() },
            reviewDecisionsSnapshot: [],
            confirmedAt: "2026-12-19T14:04:00.000Z",
          }),
        }),
      ).toThrow(ExamBlueprintDuplicateConfirmationError);

      // Confirmed snapshot in exam_blueprints cannot be overwritten via repositories.blueprints.save().
      expect(() =>
        store.repositories.blueprints.save({ ...confirmedBlueprint, title: "Tampered" }),
      ).toThrow(ConfirmedBlueprintImmutableError);
      expect(store.repositories.blueprints.get(confirmedBlueprintId)).toEqual(confirmedBlueprint);

      // Deleting a source referenced by a draft + confirmation produces typed SourceDocumentInUseError.
      let caughtInUse: unknown;
      try {
        store.repositories.sources.delete(sources.instructional.id);
      } catch (err) {
        caughtInUse = err;
      }
      expect(caughtInUse).toBeInstanceOf(SourceDocumentInUseError);
      if (caughtInUse instanceof SourceDocumentInUseError) {
        expect(caughtInUse.references.blueprintDraftCount).toBe(1);
        expect(caughtInUse.references.blueprintConfirmationCount).toBe(1);
      }

      // Unreferenced source can be deleted cleanly.
      const unreferenced = { ...sources.partialPastPaper, id: randomUUID() };
      store.repositories.sources.save(unreferenced);
      expect(store.repositories.sources.delete(unreferenced.id)).toBe(true);
      expect(store.repositories.sources.get(unreferenced.id)).toBeUndefined();

      // PF064A-03: Deleting a source referenced by a standalone ExamBlueprint (without draft/confirmation) must be rejected.
      const standaloneSource = { ...sources.partialPastPaper, id: randomUUID() };
      store.repositories.sources.save(standaloneSource);
      const standaloneBp = {
        ...exam.blueprint,
        id: randomUUID(),
        structuralSourceReferences: [{ documentId: standaloneSource.id.toUpperCase() }],
      };
      store.repositories.blueprints.save(standaloneBp);
      let standaloneErr: unknown;
      try {
        store.repositories.sources.delete(standaloneSource.id);
      } catch (err) {
        standaloneErr = err;
      }
      expect(standaloneErr).toBeInstanceOf(SourceDocumentInUseError);
      if (standaloneErr instanceof SourceDocumentInUseError) {
        expect(standaloneErr.references.standaloneBlueprintCount).toBe(1);
        expect(standaloneErr.message).toMatch(/1 standalone blueprint/i);
      }
      expect(store.repositories.sources.get(standaloneSource.id)?.document).toEqual(
        standaloneSource,
      );
      expect(store.repositories.blueprints.get(standaloneBp.id)).toEqual(standaloneBp);

      // PF064A-03 (broader persisted dependencies): source referenced by a saved assessment or slide deck cannot be deleted.
      const assessmentSource = { ...sources.partialPastPaper, id: randomUUID() };
      store.repositories.sources.save(assessmentSource);
      store.repositories.assessments.save({
        ...exam.assessment,
        id: randomUUID(),
        sourceReferences: [{ documentId: assessmentSource.id }],
      });
      expect(() => store.repositories.sources.delete(assessmentSource.id)).toThrow(
        SourceDocumentInUseError,
      );

      const { slides } = createServiceFixtures();
      const deckSource = { ...sources.partialPastPaper, id: randomUUID() };
      store.repositories.sources.save(deckSource);
      store.repositories.slideDecks.save({
        ...slides.deck,
        id: randomUUID(),
        sourceReferences: [{ documentId: deckSource.id }],
      });
      expect(() => store.repositories.sources.delete(deckSource.id)).toThrow(
        SourceDocumentInUseError,
      );

      // Raw SQL trigger & FK checks.
      const raw = new DatabaseSync(databasePath);
      try {
        raw.exec("PRAGMA foreign_keys = ON");
        expect(raw.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
        expect(() =>
          raw
            .prepare("UPDATE exam_blueprint_drafts SET working_draft_payload = ? WHERE id = ?")
            .run(JSON.stringify(workingDraft), created.id),
        ).toThrow(/advance monotonically by 1/i);
        expect(() =>
          raw
            .prepare(
              "UPDATE exam_blueprint_drafts SET original_candidate_payload = ?, revision = revision + 1 WHERE id = ?",
            )
            .run(JSON.stringify(candidate), created.id),
        ).toThrow(/immutable/i);
        expect(() =>
          raw.prepare("DELETE FROM exam_blueprints WHERE id = ?").run(confirmedBlueprintId),
        ).toThrow(/cannot be deleted/i);
        expect(() =>
          raw
            .prepare("DELETE FROM exam_blueprint_confirmations WHERE blueprint_id = ?")
            .run(confirmedBlueprintId),
        ).toThrow(/cannot be deleted/i);
        expect(() =>
          raw.prepare("DELETE FROM source_documents WHERE id = ?").run(sources.instructional.id),
        ).toThrow(/FOREIGN KEY/i);
      } finally {
        raw.close();
      }
    } finally {
      store.close();
    }
  });

  it("PF064A-03 (R2): protects sources referenced only by individual slides (whole-document and segment-level) without inflating per-deck counts", () => {
    const store = openLocalPersistence(root);

    try {
      const { sources, slides } = createServiceFixtures();
      const baseSource = sources.instructional;
      const otherSource = { ...baseSource, id: randomUUID() };
      const slideWholeSource = { ...baseSource, id: randomUUID() };
      const slideSegmentSource = { ...baseSource, id: randomUUID() };
      const multiRefSource = { ...baseSource, id: randomUUID() };
      const unreferencedSource = { ...baseSource, id: randomUUID() };

      store.repositories.sources.save(otherSource);
      store.repositories.sources.save(slideWholeSource);
      store.repositories.sources.save(slideSegmentSource);
      store.repositories.sources.save(multiRefSource);
      store.repositories.sources.save(unreferencedSource);

      const baseSection = slides.deck.sections[0]!;
      const baseSlide = baseSection.slides[0]!;
      const segmentId = slideSegmentSource.segments[0]!.id;

      // 1. Whole-document reference ONLY inside sections[0].slides[0].sourceReferences (uppercase UUID).
      const wholeRefDeckId = randomUUID();
      store.repositories.slideDecks.save({
        ...slides.deck,
        id: wholeRefDeckId,
        outlineId: undefined,
        sourceReferences: [{ documentId: otherSource.id }],
        sections: [
          {
            ...baseSection,
            id: randomUUID(),
            outlineSectionId: undefined,
            sourceReferences: [{ documentId: otherSource.id }],
            slides: [
              {
                ...baseSlide,
                id: randomUUID(),
                outlineSlideId: undefined,
                sourceReferences: [{ documentId: slideWholeSource.id.toUpperCase() }],
              },
            ],
          },
        ],
      });

      let wholeErr: unknown;
      try {
        store.repositories.sources.delete(slideWholeSource.id);
      } catch (err) {
        wholeErr = err;
      }
      expect(wholeErr).toBeInstanceOf(SourceDocumentInUseError);
      if (wholeErr instanceof SourceDocumentInUseError) {
        expect(wholeErr.references.slideDeckCount).toBe(1);
        expect(wholeErr.message).toMatch(/1 saved slide deck/i);
      }
      expect(store.repositories.sources.get(slideWholeSource.id)?.document).toEqual(
        slideWholeSource,
      );

      // 2. Segment-level reference ONLY inside sections[0].slides[0].sourceReferences.
      const segmentRefDeckId = randomUUID();
      store.repositories.slideDecks.save({
        ...slides.deck,
        id: segmentRefDeckId,
        outlineId: undefined,
        sourceReferences: [{ documentId: otherSource.id }],
        sections: [
          {
            ...baseSection,
            id: randomUUID(),
            outlineSectionId: undefined,
            sourceReferences: [{ documentId: otherSource.id }],
            slides: [
              {
                ...baseSlide,
                id: randomUUID(),
                outlineSlideId: undefined,
                sourceReferences: [{ documentId: slideSegmentSource.id, segmentId }],
              },
            ],
          },
        ],
      });

      let segmentErr: unknown;
      try {
        store.repositories.sources.delete(slideSegmentSource.id);
      } catch (err) {
        segmentErr = err;
      }
      expect(segmentErr).toBeInstanceOf(SourceDocumentInUseError);
      if (segmentErr instanceof SourceDocumentInUseError) {
        expect(segmentErr.references.slideDeckCount).toBe(1);
        expect(segmentErr.message).toMatch(/1 saved slide deck/i);
      }
      expect(store.repositories.sources.get(slideSegmentSource.id)?.document).toEqual(
        slideSegmentSource,
      );

      // 3. Multiple references across deck, section, and multiple slides within ONE deck count as 1 deck.
      store.repositories.slideDecks.save({
        ...slides.deck,
        id: randomUUID(),
        outlineId: undefined,
        sourceReferences: [{ documentId: multiRefSource.id }],
        sections: [
          {
            ...baseSection,
            id: randomUUID(),
            outlineSectionId: undefined,
            sourceReferences: [{ documentId: multiRefSource.id }],
            slides: [
              {
                ...baseSlide,
                id: randomUUID(),
                outlineSlideId: undefined,
                sourceReferences: [{ documentId: multiRefSource.id }],
              },
              {
                ...baseSlide,
                id: randomUUID(),
                outlineSlideId: undefined,
                sourceReferences: [
                  {
                    documentId: multiRefSource.id.toUpperCase(),
                    segmentId: multiRefSource.segments[0]!.id,
                  },
                ],
              },
            ],
          },
        ],
      });

      let multiErr: unknown;
      try {
        store.repositories.sources.delete(multiRefSource.id);
      } catch (err) {
        multiErr = err;
      }
      expect(multiErr).toBeInstanceOf(SourceDocumentInUseError);
      if (multiErr instanceof SourceDocumentInUseError) {
        expect(multiErr.references.slideDeckCount).toBe(1);
        expect(multiErr.message).toMatch(/1 saved slide deck/i);
      }

      // 4. Unreferenced source remains deletable; replacing the slide reference unblocks deletion.
      expect(store.repositories.sources.delete(unreferencedSource.id)).toBe(true);
      expect(store.repositories.sources.get(unreferencedSource.id)).toBeUndefined();
      store.repositories.slideDecks.save({
        ...slides.deck,
        id: wholeRefDeckId,
        outlineId: undefined,
        sourceReferences: [{ documentId: otherSource.id }],
        sections: [
          {
            ...baseSection,
            id: randomUUID(),
            outlineSectionId: undefined,
            sourceReferences: [{ documentId: otherSource.id }],
            slides: [
              {
                ...baseSlide,
                id: randomUUID(),
                outlineSlideId: undefined,
                sourceReferences: [{ documentId: otherSource.id }],
              },
            ],
          },
        ],
      });
      expect(store.repositories.sources.delete(slideWholeSource.id)).toBe(true);
      expect(store.repositories.sources.get(slideWholeSource.id)).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it("migrates SQLite v8 databases to v9 and enforces immutable exam assessment provenance", () => {
    const store = openLocalPersistence(root);
    const databasePath = path.join(root, ".data", "paperforge.sqlite");
    try {
      const { sources, exam } = createServiceFixtures();
      store.repositories.sources.save(sources.instructional);
      const legacyAssessment = {
        ...exam.assessment,
        id: randomUUID(),
        title: "[Deterministic mock] Legacy manually authored paper",
        sourceReferences: [],
      };
      store.repositories.assessments.save(legacyAssessment);

      // Legacy assessment saved directly has NO provenance row.
      const loadedLegacy = store.repositories.assessments.getExamWithProvenance(
        legacyAssessment.id,
      );
      expect(loadedLegacy?.assessment.id).toBe(legacyAssessment.id);
      expect(loadedLegacy?.provenance).toBeUndefined();

      // Create a genuine confirmed blueprint and atomically persist a mock-generated assessment + provenance.
      const draftId = randomUUID();
      const candidate = {
        ...exam.candidate,
        id: draftId,
        structuralSourceReferences: [{ documentId: sources.instructional.id }],
      };
      const workingDraft = {
        id: draftId,
        title: "Confirmed v9 Blueprint",
        structuralSourceReferences: [{ documentId: sources.instructional.id }],
        sections: [
          {
            id: exam.blueprint.sections[0]!.id,
            title: "Section A",
            instructions: "Answer all questions.",
            policyMode: "all" as const,
            rawRequiredCount: "",
            items: [
              {
                id: exam.blueprint.sections[0]!.items[0]!.id,
                kind: "question" as const,
                rawMarks: "10",
                guidance: "",
              },
            ],
          },
        ],
      };
      store.repositories.examBlueprintLifecycle.createDraft({
        id: draftId,
        sourceDocumentId: sources.instructional.id,
        extractionMode: "offline",
        originalCandidate: candidate,
        workingDraft,
        reviewDecisions: [],
        nowIso: "2026-12-20T03:00:00.000Z",
      });
      const confirmedBpId = randomUUID();
      const confirmedBlueprint = {
        ...exam.blueprint,
        id: confirmedBpId,
        structuralSourceReferences: [{ documentId: sources.instructional.id }],
      };
      store.repositories.examBlueprintLifecycle.confirmDraftAtomically({
        draftId,
        expectedRevision: 1,
        buildConfirmation: () => ({
          blueprint: confirmedBlueprint,
          reviewDecisionsSnapshot: [],
          confirmedAt: "2026-12-20T03:01:00.000Z",
        }),
      });

      const generatedAssessment = {
        ...exam.assessment,
        id: randomUUID(),
        blueprintId: confirmedBpId,
      };
      store.repositories.assessments.createGeneratedExam({
        assessment: generatedAssessment,
        generationMode: "mock",
        confirmedBlueprintId: confirmedBpId,
        createdAt: "2026-12-20T03:02:00.000Z",
      });

      const loadedGenerated = store.repositories.assessments.getExamWithProvenance(
        generatedAssessment.id,
      );
      expect(loadedGenerated?.provenance).toEqual({
        assessmentId: generatedAssessment.id,
        generationMode: "mock",
        confirmedBlueprintId: confirmedBpId,
        createdAt: "2026-12-20T03:02:00.000Z",
      });

      // Verify raw SQLite schema version and immutability triggers on exam_assessment_provenance.
      const raw = new DatabaseSync(databasePath);
      try {
        raw.exec("PRAGMA foreign_keys = ON");
        expect(raw.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
        expect(() =>
          raw
            .prepare("UPDATE exam_assessment_provenance SET created_at = ? WHERE assessment_id = ?")
            .run("2026-12-21T00:00:00.000Z", generatedAssessment.id),
        ).toThrow(/immutable/i);
        expect(() =>
          raw
            .prepare("DELETE FROM exam_assessment_provenance WHERE assessment_id = ?")
            .run(generatedAssessment.id),
        ).toThrow(/cannot be deleted/i);
      } finally {
        raw.close();
      }
    } finally {
      store.close();
    }
  });

  it("migrates populated SQLite v9 databases to v10 preserving all existing records, FKs, reconciliations, and enabling blueprint-extraction accounting (PF-06.2B)", () => {
    const dataDir = path.join(root, ".data");
    mkdirSync(dataDir, { recursive: true });
    const databasePath = path.join(dataDir, "paperforge.sqlite");

    const fixtures = createServiceFixtures();
    const sourceDoc = fixtures.sources.instructional;
    const visualAssetId = randomUUID();
    const visionAttemptId = randomUUID();
    const visionJobId = randomUUID();
    const examAttemptId = randomUUID();
    const examRunId = randomUUID();
    const examAuthId = randomUUID();
    const examBinding = "a".repeat(64);
    const blueprintAttemptId = randomUUID();
    const blueprintRunId = randomUUID();
    const blueprintAuthId = randomUUID();
    const blueprintBinding = "b".repeat(64);
    const draftId = randomUUID();
    const confirmedBpId = randomUUID();
    const assessmentId = randomUUID();
    const legacyV9 = new DatabaseSync(databasePath);
    try {
      legacyV9.exec("PRAGMA foreign_keys = ON");
      // Build a genuine SQLite v9 schema with populated rows across every table including
      // ai_usage_fault_reconciliations referencing ai_usage_attempts(attempt_id).
      legacyV9.exec(`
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
        CREATE TABLE source_visual_assets (
          asset_id TEXT PRIMARY KEY COLLATE NOCASE,
          source_id TEXT NOT NULL COLLATE NOCASE REFERENCES source_documents(id),
          storage_key TEXT NOT NULL UNIQUE
        ) STRICT;
        CREATE TABLE ai_usage_attempts (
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
            accounting_state IN ('reserved', 'measured', 'unknown-potentially-chargeable', 'confirmed-not-dispatched')
          ),
          input_token_count INTEGER,
          cached_input_token_count INTEGER,
          output_token_count INTEGER,
          thinking_token_count INTEGER,
          total_token_count INTEGER,
          modality_details_json TEXT,
          measured_micro_myr INTEGER,
          effective_micro_myr INTEGER NOT NULL CHECK (effective_micro_myr >= 0),
          overage_micro_myr INTEGER NOT NULL DEFAULT 0 CHECK (overage_micro_myr >= 0),
          outcome_category TEXT,
          created_at TEXT NOT NULL,
          dispatched_at TEXT,
          settled_at TEXT,
          authorized_monthly_cap_micro_myr INTEGER,
          authorized_document_cap_micro_myr INTEGER,
          authorized_max_attempts_per_document INTEGER,
          operation_kind TEXT NOT NULL DEFAULT 'vision' CHECK (operation_kind IN ('vision', 'exam-generation')),
          authorized_run_cap_micro_myr INTEGER,
          authorized_max_attempts_per_run INTEGER,
          authorization_id TEXT COLLATE NOCASE,
          authorization_binding_sha256 TEXT,
          transport_state TEXT NOT NULL DEFAULT 'not-dispatched',
          transport_completed_at TEXT,
          transport_recovery_audit_json TEXT
        ) STRICT;
        CREATE TABLE ai_usage_fault_reconciliations (
          attempt_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES ai_usage_attempts(attempt_id) ON DELETE RESTRICT,
          operator_id TEXT NOT NULL,
          billing_evidence_ref TEXT NOT NULL,
          reconciliation_note TEXT NOT NULL,
          verified_micro_myr INTEGER NOT NULL CHECK (verified_micro_myr >= 0),
          adjustment_micro_myr INTEGER NOT NULL,
          reconciled_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE ai_monthly_expenditure_policy (
          accounting_month TEXT PRIMARY KEY CHECK (accounting_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
          authorized_monthly_cap_micro_myr INTEGER NOT NULL CHECK (
            authorized_monthly_cap_micro_myr >= 1 AND authorized_monthly_cap_micro_myr <= 30000000
          ),
          updated_at TEXT NOT NULL
        ) STRICT;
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
        CREATE TABLE exam_assessment_provenance (
          assessment_id TEXT PRIMARY KEY COLLATE NOCASE REFERENCES assessments(id) ON DELETE RESTRICT,
          generation_mode TEXT NOT NULL CHECK (generation_mode IN ('mock')),
          confirmed_blueprint_id TEXT NOT NULL COLLATE NOCASE REFERENCES exam_blueprint_confirmations(blueprint_id) ON DELETE RESTRICT,
          created_at TEXT NOT NULL
        ) STRICT;
      `);

      legacyV9
        .prepare(
          "INSERT INTO source_documents (id, payload, original_file_key) VALUES (?, ?, NULL)",
        )
        .run(sourceDoc.id, JSON.stringify(sourceDoc));
      legacyV9
        .prepare(
          "INSERT INTO source_visual_assets (asset_id, source_id, storage_key) VALUES (?, ?, ?)",
        )
        .run(visualAssetId, sourceDoc.id, randomUUID());
      legacyV9
        .prepare("INSERT INTO slide_decks (id, payload) VALUES (?, ?)")
        .run(fixtures.slides.deck.id, JSON.stringify(fixtures.slides.deck));
      legacyV9
        .prepare(
          "INSERT INTO ai_monthly_expenditure_policy (accounting_month, authorized_monthly_cap_micro_myr, updated_at) VALUES (?, ?, ?)",
        )
        .run("2026-12", 25_000_000, "2026-12-20T00:00:00.000Z");

      // Vision row with reconciled exceptional fault (exercises FK on ai_usage_fault_reconciliations during rebuild!)
      legacyV9
        .prepare(
          `
          INSERT INTO ai_usage_attempts (
            attempt_id, job_id, prospective_source_id, finalized_source_id, region_id, visual_asset_id,
            owner_process_id, requested_model, returned_model_version, prompt_version, response_schema_version,
            accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr, accounting_state,
            effective_micro_myr, overage_micro_myr, outcome_category, created_at, dispatched_at, settled_at,
            authorized_monthly_cap_micro_myr, authorized_document_cap_micro_myr, authorized_max_attempts_per_document,
            operation_kind, transport_state, transport_completed_at
          ) VALUES (?, ?, ?, ?, 'p1-r1', ?, 'pid-legacy-v9', 'gemini-4-hydrogen', NULL, 'vision-v2', 'exp07-response-v2',
            '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 4.5, 50000, 'unknown-potentially-chargeable',
            50000, 0, 'unrepresentable-usage', '2026-12-20T01:00:00.000Z', '2026-12-20T01:00:01.000Z', '2026-12-20T01:00:02.000Z',
            25000000, 2000000, 20, 'vision', 'completed', '2026-12-20T01:00:02.000Z')
        `,
        )
        .run(visionAttemptId, visionJobId, sourceDoc.id, sourceDoc.id, visualAssetId);
      legacyV9
        .prepare(
          `
          INSERT INTO ai_usage_fault_reconciliations (
            attempt_id, operator_id, billing_evidence_ref, reconciliation_note, verified_micro_myr, adjustment_micro_myr, reconciled_at
          ) VALUES (?, 'op-1', 'INV-2026-12-01', 'Verified exact billing.', 12000, -38000, '2026-12-20T01:05:00.000Z')
        `,
        )
        .run(visionAttemptId);

      // Exam-generation row
      legacyV9
        .prepare(
          `
          INSERT INTO ai_usage_attempts (
            attempt_id, job_id, owner_process_id, requested_model, returned_model_version, prompt_version,
            response_schema_version, accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr,
            accounting_state, input_token_count, cached_input_token_count, output_token_count, thinking_token_count,
            total_token_count, measured_micro_myr, effective_micro_myr, overage_micro_myr, outcome_category,
            created_at, dispatched_at, settled_at, authorized_monthly_cap_micro_myr, operation_kind,
            authorized_run_cap_micro_myr, authorized_max_attempts_per_run, authorization_id, authorization_binding_sha256,
            transport_state, transport_completed_at
          ) VALUES (?, ?, 'pid-legacy-v9', 'gemini-4-hydrogen', 'gemini-4-hydrogen', 'exam-prompt-v1',
            'exam-leaves-v1', '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 4.5, 7216128,
            'measured', 1000, 0, 500, 200, 1700, 30375, 30375, 0, 'provider-response-received',
            '2026-12-20T02:00:00.000Z', '2026-12-20T02:00:01.000Z', '2026-12-20T02:00:03.000Z', 25000000, 'exam-generation',
            8000000, 1, ?, ?, 'completed', '2026-12-20T02:00:03.000Z')
        `,
        )
        .run(examAttemptId, examRunId, examAuthId, examBinding);

      // Blueprint + draft + confirmation + assessment + provenance rows
      const confirmedBp = { ...fixtures.exam.blueprint, id: confirmedBpId };
      legacyV9
        .prepare("INSERT INTO exam_blueprints (id, payload) VALUES (?, ?)")
        .run(confirmedBpId, JSON.stringify(confirmedBp));
      legacyV9
        .prepare(
          "INSERT INTO exam_blueprint_drafts (id, source_document_id, extraction_mode, original_candidate_payload, working_draft_payload, review_decisions_payload, revision, created_at, updated_at) VALUES (?, ?, 'offline', ?, ?, '[]', 1, '2026-12-20T02:00:00.000Z', '2026-12-20T02:00:00.000Z')",
        )
        .run(
          draftId,
          sourceDoc.id,
          JSON.stringify(fixtures.exam.candidate),
          JSON.stringify({
            id: draftId,
            title: "Draft",
            structuralSourceReferences: [{ documentId: sourceDoc.id }],
            sections: [],
          }),
        );
      legacyV9
        .prepare(
          "INSERT INTO exam_blueprint_confirmations (blueprint_id, draft_id, draft_revision, source_document_id, original_candidate_id, review_decisions_snapshot, confirmed_at) VALUES (?, ?, 1, ?, ?, '[]', '2026-12-20T02:01:00.000Z')",
        )
        .run(confirmedBpId, draftId, sourceDoc.id, fixtures.exam.candidate.id);
      const savedAssessment = {
        ...fixtures.exam.assessment,
        id: assessmentId,
        blueprintId: confirmedBpId,
      };
      legacyV9
        .prepare("INSERT INTO assessments (id, payload) VALUES (?, ?)")
        .run(assessmentId, JSON.stringify(savedAssessment));
      legacyV9
        .prepare(
          "INSERT INTO exam_assessment_provenance (assessment_id, generation_mode, confirmed_blueprint_id, created_at) VALUES (?, 'mock', ?, '2026-12-20T02:02:00.000Z')",
        )
        .run(assessmentId, confirmedBpId);

      legacyV9.exec("PRAGMA user_version = 9");
    } finally {
      legacyV9.close();
    }

    // Open with openLocalPersistence -> migrates v9 -> v10 atomically.
    const store = openLocalPersistence(root);
    try {
      // Every existing record survived migration verbatim!
      expect(store.repositories.sources.get(sourceDoc.id)?.document.id).toBe(sourceDoc.id);
      expect(store.repositories.sources.getVisualAssets(sourceDoc.id)).toHaveLength(1);
      expect(store.repositories.slideDecks.get(fixtures.slides.deck.id)?.id).toBe(
        fixtures.slides.deck.id,
      );
      expect(store.repositories.blueprints.get(confirmedBpId)?.id).toBe(confirmedBpId);
      expect(
        store.repositories.examBlueprintLifecycle.getConfirmation(confirmedBpId)?.blueprintId,
      ).toBe(confirmedBpId);
      expect(
        store.repositories.assessments.getExamWithProvenance(assessmentId)?.provenance
          ?.generationMode,
      ).toBe("mock");
      expect(
        store.usageLedger.getMonthlyBudgetPolicy("2026-12")?.authorizedMonthlyCapMicroMyr,
      ).toBe(25_000_000);

      const visionRow = store.usageLedger.get(visionAttemptId);
      expect(visionRow?.operationKind).toBe("vision");
      expect(visionRow?.reconciliation?.verifiedMicroMyr).toBe(12_000);
      expect(store.usageLedger.hasUnresolvedExceptionalFault()).toBe(false);

      const examRow = store.usageLedger.get(examAttemptId);
      expect(examRow?.operationKind).toBe("exam-generation");
      expect(examRow?.measuredMicroMyr).toBe(30_375);

      // New dedicated 'blueprint-extraction' operation works cleanly under v10!
      const reserved = store.usageLedger.reserveBlueprintExtractionAttempt({
        attemptId: blueprintAttemptId,
        runId: blueprintRunId,
        authorizationId: blueprintAuthId,
        authorizationBindingSha256: blueprintBinding,
        ownerProcessId: "pid-v10-test",
        requestedModel: "gemini-4-hydrogen",
        promptVersion: "blueprint-extract-prompt-v1",
        responseSchemaVersion: "blueprint-extract-v1",
        accountingMonth: "2026-12",
        pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
        usdToMyrRate: 4.5,
        reservedMicroMyr: 7_216_128,
        createdAt: "2026-12-20T03:00:00.000Z",
        limits: {
          effectiveMonthlyCapMicroMyr: 25_000_000,
          perRunCapMicroMyr: 8_000_000,
          maxAttemptsPerRun: 1,
        },
      });
      expect(reserved.ok).toBe(true);
      if (reserved.ok) {
        expect(reserved.record.operationKind).toBe("blueprint-extraction");
      }

      // Inspect raw SQLite PRAGMAs and CHECK/trigger invariants.
      const raw = new DatabaseSync(databasePath);
      try {
        raw.exec("PRAGMA foreign_keys = ON");
        expect(raw.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
        expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(raw.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);

        // Invalid operation_kind is rejected by SQLite CHECK constraint.
        expect(() =>
          raw
            .prepare(
              `INSERT INTO ai_usage_attempts (
                attempt_id, job_id, owner_process_id, requested_model, prompt_version, response_schema_version,
                accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr, accounting_state,
                effective_micro_myr, created_at, operation_kind, authorization_id,
                authorized_monthly_cap_micro_myr, authorized_run_cap_micro_myr, authorized_max_attempts_per_run
              ) VALUES (?, ?, 'pid-x', 'gemini-4-hydrogen', 'p1', 's1', '2026-12', 'pv1', 4.5, 1000, 'reserved',
                1000, '2026-12-20T03:00:00.000Z', 'quiz-generation', ?, 25000000, 8000000, 1)`,
            )
            .run(randomUUID(), randomUUID(), randomUUID()),
        ).toThrow(/CHECK constraint failed/i);
      } finally {
        raw.close();
      }
    } finally {
      store.close();
    }
  });

  it("migrates populated SQLite v10 databases to v11 preserving offline drafts/confirmations, triggers, and enabling live-gemini drafts", () => {
    const fixtures = createServiceFixtures();
    const databasePath = path.join(root, ".data", "paperforge.sqlite");
    const sourceDoc = fixtures.sources.instructional;
    const offlineDraftId = randomUUID();
    const liveDraftId = randomUUID();
    const confirmedBpId = randomUUID();

    // Seed a realistic v10 database first using the exact v10 exam_blueprint_drafts schema + triggers.
    const v10Store = openLocalPersistence(root);
    try {
      v10Store.repositories.sources.save(sourceDoc);
    } finally {
      v10Store.close();
    }

    // Downgrade exam_blueprint_drafts back to v10 CHECK ('offline') with triggers and seed a populated draft + confirmation.
    const v10Db = new DatabaseSync(databasePath);
    try {
      v10Db.exec("PRAGMA foreign_keys = OFF;");
      v10Db.exec(`
        DROP TABLE exam_blueprint_confirmations;
        DROP TABLE exam_blueprint_drafts;
        DROP TABLE ai_usage_attempts;
        CREATE TABLE ai_usage_attempts (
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
          accounting_state TEXT NOT NULL CHECK (accounting_state IN ('reserved','measured','unknown-potentially-chargeable','confirmed-not-dispatched')),
          input_token_count INTEGER,
          cached_input_token_count INTEGER,
          output_token_count INTEGER,
          thinking_token_count INTEGER,
          total_token_count INTEGER,
          modality_details_json TEXT,
          measured_micro_myr INTEGER,
          effective_micro_myr INTEGER NOT NULL,
          overage_micro_myr INTEGER NOT NULL DEFAULT 0,
          outcome_category TEXT,
          created_at TEXT NOT NULL,
          dispatched_at TEXT,
          settled_at TEXT,
          authorized_monthly_cap_micro_myr INTEGER,
          authorized_document_cap_micro_myr INTEGER,
          authorized_max_attempts_per_document INTEGER,
          operation_kind TEXT NOT NULL DEFAULT 'vision' CHECK (operation_kind IN ('vision', 'exam-generation', 'blueprint-extraction')),
          authorized_run_cap_micro_myr INTEGER,
          authorized_max_attempts_per_run INTEGER,
          authorization_id TEXT COLLATE NOCASE,
          authorization_binding_sha256 TEXT,
          transport_state TEXT NOT NULL DEFAULT 'not-dispatched',
          transport_completed_at TEXT,
          transport_recovery_audit_json TEXT
        ) STRICT;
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
          ON exam_blueprint_drafts(updated_at DESC);
        CREATE INDEX idx_exam_blueprint_drafts_source_document
          ON exam_blueprint_drafts(source_document_id);
        CREATE TRIGGER trg_exam_blueprint_drafts_immutable_origin
        BEFORE UPDATE ON exam_blueprint_drafts
        WHEN NEW.id != OLD.id
          OR NEW.source_document_id != OLD.source_document_id
          OR NEW.extraction_mode != OLD.extraction_mode
          OR NEW.original_candidate_payload != OLD.original_candidate_payload
          OR NEW.created_at != OLD.created_at
        BEGIN
          SELECT RAISE(ABORT, 'Immutable original blueprint candidate fields cannot be modified');
        END;
        CREATE TRIGGER trg_exam_blueprint_drafts_monotonic_revision
        BEFORE UPDATE ON exam_blueprint_drafts
        WHEN NEW.revision != OLD.revision + 1
        BEGIN
          SELECT RAISE(ABORT, 'Draft revision must advance monotonically by 1');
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
      `);

      const confirmedBp = { ...fixtures.exam.blueprint, id: confirmedBpId };
      v10Db
        .prepare("INSERT INTO exam_blueprints (id, payload) VALUES (?, ?)")
        .run(confirmedBpId, JSON.stringify(confirmedBp));
      v10Db
        .prepare(
          "INSERT INTO exam_blueprint_drafts (id, source_document_id, extraction_mode, original_candidate_payload, working_draft_payload, review_decisions_payload, revision, created_at, updated_at) VALUES (?, ?, 'offline', ?, ?, '[]', 2, '2026-12-21T00:00:00.000Z', '2026-12-21T00:05:00.000Z')",
        )
        .run(
          offlineDraftId,
          sourceDoc.id,
          JSON.stringify({ ...fixtures.exam.candidate, id: offlineDraftId }),
          JSON.stringify({
            id: offlineDraftId,
            title: "Existing v10 Offline Draft",
            structuralSourceReferences: [{ documentId: sourceDoc.id }],
            sections: [],
          }),
        );
      v10Db
        .prepare(
          "INSERT INTO exam_blueprint_confirmations (blueprint_id, draft_id, draft_revision, source_document_id, original_candidate_id, review_decisions_snapshot, confirmed_at) VALUES (?, ?, 2, ?, ?, '[]', '2026-12-21T00:06:00.000Z')",
        )
        .run(confirmedBpId, offlineDraftId, sourceDoc.id, offlineDraftId);
      v10Db.exec("PRAGMA user_version = 10;");
      v10Db.exec("PRAGMA foreign_keys = ON;");
      expect(v10Db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      v10Db.close();
    }

    // Reopen through openLocalPersistence -> runs v10 -> v11 migration atomically.
    const upgraded = openLocalPersistence(root);
    try {
      const existingDraft = upgraded.repositories.examBlueprintLifecycle.getDraft(offlineDraftId);
      expect(existingDraft).toBeDefined();
      expect(existingDraft?.extractionMode).toBe("offline");
      expect(existingDraft?.revision).toBe(2);
      expect(existingDraft?.workingDraft.title).toBe("Existing v10 Offline Draft");

      const existingConfirmation =
        upgraded.repositories.examBlueprintLifecycle.getConfirmation(confirmedBpId);
      expect(existingConfirmation?.draftId).toBe(offlineDraftId);
      expect(existingConfirmation?.draftRevision).toBe(2);

      // Now persisting a live-gemini draft succeeds on v11
      const createdLive = upgraded.repositories.examBlueprintLifecycle.createDraft({
        id: liveDraftId,
        sourceDocumentId: sourceDoc.id,
        extractionMode: "live-gemini",
        originalCandidate: { ...fixtures.exam.candidate, id: liveDraftId },
        workingDraft: {
          id: liveDraftId,
          title: "Live Gemini Draft",
          structuralSourceReferences: [{ documentId: sourceDoc.id }],
          sections: [],
        },
        reviewDecisions: [],
        nowIso: "2026-12-21T01:00:00.000Z",
      });
      expect(createdLive.extractionMode).toBe("live-gemini");
      expect(createdLive.revision).toBe(1);

      const raw = new DatabaseSync(databasePath);
      try {
        raw.exec("PRAGMA foreign_keys = ON;");
        expect(raw.prepare("PRAGMA user_version").get()).toEqual({
          user_version: CURRENT_DATABASE_SCHEMA_VERSION,
        });
        expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(raw.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);

        // CHECK constraint rejects unknown extraction modes
        expect(() =>
          raw
            .prepare(
              "INSERT INTO exam_blueprint_drafts (id, source_document_id, extraction_mode, original_candidate_payload, working_draft_payload, review_decisions_payload, revision, created_at, updated_at) VALUES (?, ?, 'forged-mode', ?, ?, '[]', 1, '2026-12-21T01:00:00.000Z', '2026-12-21T01:00:00.000Z')",
            )
            .run(
              randomUUID(),
              sourceDoc.id,
              JSON.stringify(fixtures.exam.candidate),
              JSON.stringify({
                id: randomUUID(),
                title: "Bad",
                structuralSourceReferences: [{ documentId: sourceDoc.id }],
                sections: [],
              }),
            ),
        ).toThrow(/CHECK constraint failed/i);

        // Immutability trigger still prevents mutating extraction_mode after creation
        expect(() =>
          raw
            .prepare(
              "UPDATE exam_blueprint_drafts SET extraction_mode = 'offline', revision = revision + 1 WHERE id = ?",
            )
            .run(liveDraftId),
        ).toThrow(/immutable/i);

        // Monotonic revision trigger still prevents skipping revisions
        expect(() =>
          raw
            .prepare("UPDATE exam_blueprint_drafts SET revision = revision + 2 WHERE id = ?")
            .run(liveDraftId),
        ).toThrow(/revision|monotonic/i);
      } finally {
        raw.close();
      }
    } finally {
      upgraded.close();
    }
  });
});
