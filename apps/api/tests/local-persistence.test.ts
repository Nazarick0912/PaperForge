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
import { AssessmentSchema, SlideDeckSchema, sourceReferenceResolves } from "@paperforge/shared";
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
