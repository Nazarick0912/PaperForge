import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { z } from "zod";
import { DataDirectorySchema } from "../../config/data-directory.js";

export const PrivateFileKeySchema = z
  .uuidv4()
  .regex(/^[0-9a-f-]+$/)
  .brand<"PrivateFileKey">();
export type PrivateFileKey = z.infer<typeof PrivateFileKeySchema>;

const databaseName = "paperforge.sqlite";

function physicalDirectory(directory: string): boolean {
  const stats = lstatSync(directory, { throwIfNoEntry: false });
  if (stats === undefined) {
    return false;
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error("Private storage requires physical directories inside .data.");
  }
  return true;
}

function privateFileStats(filePath: string) {
  const stats = lstatSync(filePath, { throwIfNoEntry: false });
  if (stats === undefined) {
    return undefined;
  }
  if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) {
    throw new Error("Private storage requires regular files with no additional links.");
  }
  return stats;
}

function privateFileExists(filePath: string): boolean {
  return privateFileStats(filePath) !== undefined;
}

export function openPrivateStorage(repositoryRoot: string, dataDir = ".data") {
  const dataSegments = DataDirectorySchema.parse(dataDir).split("/");
  const root = realpathSync(repositoryRoot);

  function resolveDirectory(segments: readonly string[], create: boolean): string {
    let directory = root;
    for (const segment of segments) {
      directory = path.join(directory, segment);
      if (!physicalDirectory(directory)) {
        if (!create) {
          throw new Error("A private storage directory is missing.");
        }
        // Recursive mkdir tolerates a second process creating the same directory first.
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        if (!physicalDirectory(directory)) {
          throw new Error("Could not initialize private storage.");
        }
      }
    }
    return directory;
  }

  function files(bucket: "sources" | "artifacts" | "source-visuals") {
    const segments = [...dataSegments, bucket];
    resolveDirectory(segments, true);

    function resolveFile(key: PrivateFileKey): string {
      return path.join(resolveDirectory(segments, false), PrivateFileKeySchema.parse(key));
    }

    // Recheck file identity at cleanup time. Never unlink a replacement or a linked file.
    function ownedRemoval(key: PrivateFileKey, identity: import("node:fs").BigIntStats) {
      return () => {
        const filePath = resolveFile(key);
        if (!privateFileExists(filePath)) return false;
        const current = lstatSync(filePath, { bigint: true });
        if (
          !current.isFile() ||
          current.nlink !== 1n ||
          current.dev !== identity.dev ||
          current.ino !== identity.ino ||
          current.birthtimeNs !== identity.birthtimeNs
        )
          return false;
        unlinkSync(filePath);
        return true;
      };
    }

    function writeOwned(contents: Uint8Array) {
      const key = PrivateFileKeySchema.parse(randomUUID());
      const filePath = resolveFile(key);
      const stagingPath = `${filePath}.tmp`;
      const stagingFile = openSync(stagingPath, "wx", 0o600);
      try {
        let identity;
        try {
          writeFileSync(stagingFile, contents);
          identity = fstatSync(stagingFile, { bigint: true });
        } finally {
          closeSync(stagingFile);
        }
        if (privateFileExists(filePath)) {
          throw new Error("A private file already uses this key.");
        }
        renameSync(stagingPath, filePath);
        return { key, removeIfOwned: ownedRemoval(key, identity) };
      } catch (error) {
        try {
          rmSync(stagingPath, { force: true });
        } catch (cleanupError) {
          const message = error instanceof Error ? error.message : "Private file write failed.";
          throw new AggregateError([error, cleanupError], message, { cause: cleanupError });
        }
        throw error;
      }
    }

    return {
      writeOwned,
      prepareRemoval(key: PrivateFileKey) {
        const filePath = resolveFile(key);
        if (!privateFileExists(filePath)) return undefined;
        return ownedRemoval(key, lstatSync(filePath, { bigint: true }));
      },
      write(contents: Uint8Array): PrivateFileKey {
        return writeOwned(contents).key;
      },
      exists(key: PrivateFileKey): boolean {
        return privateFileExists(resolveFile(key));
      },
      read(key: PrivateFileKey): Buffer | undefined {
        const filePath = resolveFile(key);
        return privateFileExists(filePath) ? readFileSync(filePath) : undefined;
      },
      /**
       * Opens a retained private regular single-link file once (`O_NOFOLLOW` where supported),
       * verifies its `lstat`/`fstat` identity and exact expected byte length before allocating
       * a single exact-sized Buffer, and reads the retained bytes for repository integrity checks.
       */
      readExactRegular(
        key: PrivateFileKey,
        expectedByteLength: number,
        maxByteLength: number,
      ):
        | { readonly ok: true; readonly bytes: Buffer }
        | {
            readonly ok: false;
            readonly reason: "missing" | "size-mismatch";
            readonly actualSize?: number;
          } {
        if (
          !Number.isInteger(expectedByteLength) ||
          expectedByteLength <= 0 ||
          expectedByteLength > maxByteLength
        ) {
          throw new Error("Expected retained visual asset byte length exceeds allowed bounds.");
        }
        const filePath = resolveFile(key);
        const lstat = lstatSync(filePath, { throwIfNoEntry: false, bigint: true });
        if (lstat === undefined) {
          return { ok: false, reason: "missing" };
        }
        if (!lstat.isFile() || lstat.isSymbolicLink() || lstat.nlink !== 1n) {
          throw new Error("Private storage requires regular files with no additional links.");
        }
        const noFollowFlag =
          typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
        const fd = openSync(filePath, fsConstants.O_RDONLY | noFollowFlag);
        try {
          const fstat = fstatSync(fd, { bigint: true });
          if (
            !fstat.isFile() ||
            fstat.nlink !== 1n ||
            fstat.dev !== lstat.dev ||
            fstat.ino !== lstat.ino
          ) {
            throw new Error("Private storage requires regular files with no additional links.");
          }
          if (fstat.size !== BigInt(expectedByteLength)) {
            return {
              ok: false,
              reason: "size-mismatch",
              actualSize: Number(fstat.size),
            };
          }
          const buffer = Buffer.allocUnsafe(expectedByteLength);
          let offset = 0;
          while (offset < expectedByteLength) {
            const bytesRead = readSync(fd, buffer, offset, expectedByteLength - offset, offset);
            if (bytesRead <= 0) {
              return { ok: false, reason: "size-mismatch", actualSize: offset };
            }
            offset += bytesRead;
          }
          const eofProbe = Buffer.allocUnsafe(1);
          if (readSync(fd, eofProbe, 0, 1, offset) > 0) {
            return { ok: false, reason: "size-mismatch", actualSize: expectedByteLength + 1 };
          }
          return { ok: true, bytes: buffer };
        } finally {
          closeSync(fd);
        }
      },
      remove(key: PrivateFileKey): boolean {
        const filePath = resolveFile(key);
        if (!privateFileExists(filePath)) {
          return false;
        }
        unlinkSync(filePath);
        return true;
      },
    };
  }

  const dataPath = resolveDirectory(dataSegments, true);
  const databasePath = path.join(dataPath, databaseName);
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    privateFileExists(databasePath + suffix);
  }

  const {
    write,
    exists,
    read,
    writeOwned,
    prepareRemoval: prepareOriginalRemoval,
  } = files("sources");
  const {
    write: writeVisual,
    exists: visualExists,
    read: readVisual,
    readExactRegular: readExactVisual,
    writeOwned: writeVisualOwned,
    prepareRemoval: prepareVisualRemoval,
  } = files("source-visuals");
  const {
    write: writeArtifact,
    exists: artifactExists,
    read: readArtifact,
    remove,
  } = files("artifacts");
  const visualStagingSegments = [...dataSegments, "visual-staging"];
  const visualStagingRoot = resolveDirectory(visualStagingSegments, true);
  return {
    databasePath,
    sources: { write, exists, read },
    writeSourceImport: writeOwned,
    prepareOriginalRemoval,
    prepareVisualRemoval,
    sourceVisuals: { write: writeVisual, exists: visualExists, read: readVisual },
    readExactSourceVisual: readExactVisual,
    writeSourceVisual: writeVisualOwned,
    visualStagingRoot,
    resolveVisualStagingRoot: () => resolveDirectory(visualStagingSegments, true),
    artifacts: { write: writeArtifact, exists: artifactExists, read: readArtifact, remove },
  };
}
