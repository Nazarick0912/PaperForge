import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AssessmentSchema,
  SlideDeckSchema,
  projectSourceSegmentText,
  sourceReferenceResolves,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { openPrivateStorage } from "../src/infrastructure/storage/index.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { resolveSourceContext } from "../src/services/source-context.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-persistence-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("local persistence", () => {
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

  it("retains SQLite schema version 1 and supports legacy reads, enriched round-trips, UUID case equivalence, and snapshot immutability (PF-04.2 / PF42-D06)", () => {
    const legacyDoc = createServiceFixtures().sources.instructional;
    const shaA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const shaB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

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
            sha256: shaA,
            byteLength: 4096,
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
            sha256: shaB,
            byteLength: 8192,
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
            sha256: shaA,
            byteLength: 1024,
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
            sha256: shaB,
            byteLength: 2048,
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
    let attachedKey;
    const first = openLocalPersistence(root);
    try {
      // Save legacy snapshot without ingestion
      first.repositories.sources.save(legacyDoc);
      // Save enriched snapshot without original file first
      first.repositories.sources.save(enrichedDoc);
      attachedKey = first.sourceFiles.write(originalBytes);

      // Re-save enriched snapshot with UPPERCASE UUIDs across every UUID identity/reference
      // and explicit undefined optional fields -> must be accepted and attach originalFileKey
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

      first.repositories.sources.save(upperUuidVariant, attachedKey);

      // Conflicting extractionLosses metadata under same ID rejected
      const differentExtractionLoss = structuredClone(enrichedDoc);
      differentExtractionLoss.ingestion!.segmentEvidence[0]!.extractionLosses![0]!.explanation =
        "Altered loss explanation.";
      expect(() => first.repositories.sources.save(differentExtractionLoss)).toThrow(
        "different snapshot",
      );

      // Case-sensitive non-UUID fields must NOT be lowercased during comparison
      const differentElementIdCase = structuredClone(enrichedDoc);
      if (differentElementIdCase.ingestion!.segmentEvidence[0]!.provenance.kind === "docx") {
        differentElementIdCase.ingestion!.segmentEvidence[0]!.provenance.elementId = "W:P[1]";
      }
      expect(() => first.repositories.sources.save(differentElementIdCase)).toThrow(
        "different snapshot",
      );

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
      expect(() => first.repositories.sources.save(differentLatexCase)).toThrow(
        "different snapshot",
      );

      // Conflicting evidence (e.g. altered interpretation) under same ID rejected
      const differentEvidence = structuredClone(enrichedDoc);
      differentEvidence.ingestion!.segmentEvidence[1]!.interpretation = {
        summary: "Altered interpretation.",
      };
      expect(() => first.repositories.sources.save(differentEvidence)).toThrow(
        "different snapshot",
      );

      // Conflicting asset metadata under same ID rejected
      const differentAssetMeta = structuredClone(enrichedDoc);
      differentAssetMeta.ingestion!.visualAssets[0]!.byteLength = 4097;
      expect(() => first.repositories.sources.save(differentAssetMeta)).toThrow(
        "different snapshot",
      );

      // Conflicting array ordering (reordered visualAssets) under same ID rejected
      const reorderedAssets = structuredClone(enrichedDoc);
      reorderedAssets.ingestion!.visualAssets.reverse();
      expect(() => first.repositories.sources.save(reorderedAssets)).toThrow("different snapshot");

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

    // Verify SQLite schema version remains 1 and raw historical JSON without `ingestion` loads cleanly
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
      expect(direct.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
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
});
