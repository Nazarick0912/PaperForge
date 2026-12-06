import { randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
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
        return {
          key,
          removeIfOwned() {
            const currentPath = resolveFile(key);
            if (!privateFileExists(currentPath)) return;
            const current = lstatSync(currentPath, { bigint: true });
            if (
              current.isFile() &&
              current.nlink === 1n &&
              current.dev === identity.dev &&
              current.ino === identity.ino &&
              current.birthtimeNs === identity.birthtimeNs
            ) {
              unlinkSync(currentPath);
            }
          },
        };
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

  const { write, exists, read, writeOwned } = files("sources");
  const {
    write: writeVisual,
    exists: visualExists,
    read: readVisual,
    writeOwned: writeVisualOwned,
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
    sourceVisuals: { write: writeVisual, exists: visualExists, read: readVisual },
    writeSourceVisual: writeVisualOwned,
    visualStagingRoot,
    resolveVisualStagingRoot: () => resolveDirectory(visualStagingSegments, true),
    artifacts: { write: writeArtifact, exists: artifactExists, read: readArtifact, remove },
  };
}
