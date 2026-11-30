import { randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { z } from "zod";

export const PrivateFileKeySchema = z
  .uuidv4()
  .regex(/^[0-9a-f-]+$/)
  .brand<"PrivateFileKey">();
export type PrivateFileKey = z.infer<typeof PrivateFileKeySchema>;

const folderName = /^[a-z0-9_-]+$/i;
const windowsDeviceName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const databaseName = "paperforge.sqlite";

function directorySegments(dataDir: string): string[] {
  const [root, ...segments] = dataDir.split("/");
  if (
    root !== ".data" ||
    segments.some((segment) => !folderName.test(segment) || windowsDeviceName.test(segment))
  ) {
    throw new Error("DATA_DIR must be .data or a slash-separated subdirectory of .data.");
  }
  return [root, ...segments];
}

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

function privateFileExists(filePath: string): boolean {
  const stats = lstatSync(filePath, { throwIfNoEntry: false });
  if (stats === undefined) {
    return false;
  }
  if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) {
    throw new Error("Private storage requires regular files with no additional links.");
  }
  return true;
}

export function openPrivateStorage(repositoryRoot: string, dataDir = ".data") {
  const dataSegments = directorySegments(dataDir);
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

  function files(bucket: "sources" | "artifacts") {
    const segments = [...dataSegments, bucket];
    resolveDirectory(segments, true);

    function resolveFile(key: PrivateFileKey): string {
      return path.join(resolveDirectory(segments, false), PrivateFileKeySchema.parse(key));
    }

    return {
      write(contents: Uint8Array): PrivateFileKey {
        const key = PrivateFileKeySchema.parse(randomUUID());
        const filePath = resolveFile(key);
        const stagingPath = `${filePath}.tmp`;
        const stagingFile = openSync(stagingPath, "wx", 0o600);
        try {
          try {
            writeFileSync(stagingFile, contents);
          } finally {
            closeSync(stagingFile);
          }
          renameSync(stagingPath, filePath);
        } catch (error) {
          unlinkSync(stagingPath);
          throw error;
        }
        return key;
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

  const { write, exists, read } = files("sources");
  return {
    databasePath,
    sources: { write, exists, read },
    artifacts: files("artifacts"),
  };
}
