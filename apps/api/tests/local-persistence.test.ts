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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { openPrivateStorage } from "../src/infrastructure/storage/index.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";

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

  it("retains the original through metadata changes and rejects an invalid attachment", () => {
    const { sources } = createServiceFixtures();
    const store = openLocalPersistence(root);
    try {
      const key = store.sourceFiles.write(Buffer.from("Original synthetic content"));
      const artifact = store.artifacts.write(Buffer.from("Temporary synthetic artifact"));
      const repository = store.repositories.sources;
      repository.save(sources.instructional);
      expect(repository.get(sources.instructional.id)?.originalFileKey).toBeNull();
      expect(() => repository.save(sources.instructional, artifact)).toThrow();
      repository.save(sources.instructional, key);
      const revised = { ...sources.instructional, fileName: "Revised.pdf" };
      repository.save(revised);
      expect(() => repository.save(sources.partialPastPaper, key)).toThrow();
      const otherOriginal = store.sourceFiles.write(Buffer.from("Different original"));
      expect(() =>
        repository.save({ ...revised, fileName: "Rejected.pdf" }, otherOriginal),
      ).toThrow("different original");
      expect(repository.get(revised.id)).toEqual({ document: revised, originalFileKey: key });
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
