import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { z } from "zod";

export const StagedVisualFileIdSchema = z
  .uuidv4()
  .regex(/^[0-9a-f-]+$/, "Staged visual file ID must be a lowercase UUID v4")
  .brand<"StagedVisualFileId">();

export type StagedVisualFileId = z.infer<typeof StagedVisualFileIdSchema>;

const JobIdSchema = z.uuidv4();

function assertPhysicalDirectory(directory: string, label: string): void {
  const stats = lstatSync(directory, { throwIfNoEntry: false });
  if (stats === undefined || !stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error(`${label} must be a physical non-symlink directory.`);
  }
}

type StagedImageExtension = "png" | "jpeg";

function resolveStagedFilePath(
  stagingDir: string,
  fileId: StagedVisualFileId,
  extension: StagedImageExtension,
): string {
  const parsed = StagedVisualFileIdSchema.parse(fileId);
  const filePath = path.join(stagingDir, `${parsed}.${extension}`);
  if (path.dirname(filePath) !== stagingDir) {
    throw new Error("Staged visual file path escaped job staging directory.");
  }
  return filePath;
}

export type StagedFileReadResult =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly byteLength: number;
    }
  | {
      readonly ok: false;
      readonly code:
        | "UNSAFE_FILE_ID"
        | "STAGING_COMPROMISED"
        | "MISSING_STAGED_FILE"
        | "NOT_REGULAR_FILE"
        | "EXCEEDS_BYTE_LIMIT";
      readonly message: string;
    };

export type StagingCleanupResult =
  | { readonly ok: true; readonly status: "removed" | "already-absent" }
  | {
      readonly ok: false;
      readonly status: "ownership-mismatch" | "cleanup-failed";
      readonly detail: string;
    };

export interface OwnedVisualStagingSession {
  readonly jobId: string;
  readonly stagingDir: string;
  /** Lists physical filenames inside the verified job-owned staging directory. */
  readonly listEntries: () => readonly string[];
  /**
   * Opens the staged regular file once (`O_NOFOLLOW` where supported), verifies regular-file
   * identity (`dev`/`ino`, `nlink === 1`), enforces `maxBytes` before allocation, and reads the
   * exact bytes from that open descriptor so validated bytes cannot be swapped before promotion.
   */
  readonly readRegularStagedFile: (
    fileId: string,
    maxBytes: number,
    extension?: StagedImageExtension,
  ) => StagedFileReadResult;
  /** Idempotently removes only verified files inside this job-owned staging directory and the directory itself. */
  readonly cleanup: () => StagingCleanupResult;
}

/**
 * Creates a parent-owned, job-scoped private staging directory `<stagingRootDir>/<jobId>`.
 * Never uses uploaded filenames or caller-supplied relative paths.
 */
export function createOwnedVisualStagingSession(
  stagingRootDir: string,
  jobId: string,
): OwnedVisualStagingSession {
  const normalizedJobId = JobIdSchema.parse(jobId).toLowerCase();
  assertPhysicalDirectory(stagingRootDir, "Visual staging root directory");

  const physicalRoot = realpathSync(stagingRootDir);
  assertPhysicalDirectory(physicalRoot, "Resolved visual staging root directory");

  const stagingDir = path.join(physicalRoot, normalizedJobId);
  if (path.dirname(stagingDir) !== physicalRoot) {
    throw new Error("Computed job staging directory escaped visual staging root.");
  }

  // Non-recursive mkdir fails immediately if a directory/symlink already exists at this jobId.
  mkdirSync(stagingDir, { mode: 0o700 });
  const initialDirStat = lstatSync(stagingDir, { bigint: true });
  if (!initialDirStat.isDirectory() || initialDirStat.isSymbolicLink()) {
    throw new Error("Failed to initialize physical job-owned visual staging directory.");
  }

  let cleaned = false;

  const verifyOwnedStagingDir = (): boolean => {
    const rootStat = lstatSync(physicalRoot, { throwIfNoEntry: false });
    if (rootStat === undefined || !rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return false;
    }
    const curStat = lstatSync(stagingDir, { throwIfNoEntry: false, bigint: true });
    if (
      curStat === undefined ||
      !curStat.isDirectory() ||
      curStat.isSymbolicLink() ||
      curStat.dev !== initialDirStat.dev ||
      curStat.ino !== initialDirStat.ino ||
      curStat.birthtimeNs !== initialDirStat.birthtimeNs
    ) {
      return false;
    }
    return true;
  };

  return {
    jobId: normalizedJobId,
    stagingDir,
    listEntries(): readonly string[] {
      if (!verifyOwnedStagingDir()) {
        throw new Error("Job-owned visual staging directory ownership could not be verified.");
      }
      return readdirSync(stagingDir).sort();
    },
    readRegularStagedFile(
      rawFileId: string,
      maxBytes: number,
      extension: StagedImageExtension = "png",
    ): StagedFileReadResult {
      const parsedId = StagedVisualFileIdSchema.safeParse(rawFileId);
      if (!parsedId.success) {
        return {
          ok: false,
          code: "UNSAFE_FILE_ID",
          message: `Staged visual file identity "${rawFileId}" is invalid or unsafe.`,
        };
      }

      if (!verifyOwnedStagingDir()) {
        return {
          ok: false,
          code: "STAGING_COMPROMISED",
          message: "Job-owned visual staging directory ownership could not be verified.",
        };
      }

      const filePath = resolveStagedFilePath(stagingDir, parsedId.data, extension);
      const lstat = lstatSync(filePath, { throwIfNoEntry: false, bigint: true });
      if (lstat === undefined) {
        return {
          ok: false,
          code: "MISSING_STAGED_FILE",
          message: `Staged visual asset file "${parsedId.data}.${extension}" is missing.`,
        };
      }
      if (!lstat.isFile() || lstat.isSymbolicLink() || lstat.nlink !== 1n) {
        return {
          ok: false,
          code: "NOT_REGULAR_FILE",
          message: `Staged visual asset "${parsedId.data}.${extension}" is not a regular single-link file.`,
        };
      }

      const noFollowFlag = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
      const openFlags = fsConstants.O_RDONLY | noFollowFlag;
      let fd: number | undefined;
      try {
        fd = openSync(filePath, openFlags);
        const fdStat = fstatSync(fd, { bigint: true });
        if (
          !fdStat.isFile() ||
          fdStat.nlink !== 1n ||
          fdStat.dev !== lstat.dev ||
          fdStat.ino !== lstat.ino
        ) {
          return {
            ok: false,
            code: "NOT_REGULAR_FILE",
            message: `Staged visual asset "${parsedId.data}.${extension}" changed identity or link count during open.`,
          };
        }
        if (fdStat.size <= 0n) {
          return {
            ok: false,
            code: "EXCEEDS_BYTE_LIMIT",
            message: `Staged visual asset "${parsedId.data}.${extension}" is empty (0 bytes).`,
          };
        }
        if (fdStat.size > BigInt(maxBytes)) {
          return {
            ok: false,
            code: "EXCEEDS_BYTE_LIMIT",
            message: `Staged visual asset "${parsedId.data}.${extension}" (${fdStat.size.toString()} bytes) exceeds the ${maxBytes}-byte limit.`,
          };
        }

        const expectedSize = Number(fdStat.size);
        const rawBuf = readFileSync(fd);
        if (rawBuf.byteLength !== expectedSize) {
          return {
            ok: false,
            code: "STAGING_COMPROMISED",
            message: `Staged visual asset "${parsedId.data}.${extension}" changed size while reading.`,
          };
        }
        // Copy into a dedicated standalone Uint8Array so caller bytes cannot alias pooled Buffers.
        const isolated = new Uint8Array(rawBuf.byteLength);
        isolated.set(rawBuf);
        return {
          ok: true,
          bytes: isolated,
          byteLength: isolated.byteLength,
        };
      } catch (error) {
        const errCode = (error as NodeJS.ErrnoException).code;
        if (errCode === "ENOENT") {
          return {
            ok: false,
            code: "MISSING_STAGED_FILE",
            message: `Staged visual asset file "${parsedId.data}.${extension}" disappeared before open.`,
          };
        }
        if (errCode === "ELOOP") {
          return {
            ok: false,
            code: "NOT_REGULAR_FILE",
            message: `Staged visual asset "${parsedId.data}.${extension}" resolved to a symbolic link.`,
          };
        }
        return {
          ok: false,
          code: "STAGING_COMPROMISED",
          message: `Failed to read staged visual asset "${parsedId.data}.${extension}": ${error instanceof Error ? error.message : String(error)}`,
        };
      } finally {
        if (fd !== undefined) {
          try {
            closeSync(fd);
          } catch {
            // Ignore close errors
          }
        }
      }
    },
    cleanup(): StagingCleanupResult {
      if (cleaned) {
        return { ok: true, status: "already-absent" };
      }
      const curStat = lstatSync(stagingDir, { throwIfNoEntry: false, bigint: true });
      if (curStat === undefined) {
        cleaned = true;
        return { ok: true, status: "already-absent" };
      }
      if (!verifyOwnedStagingDir()) {
        // Refuse to delete a redirected, substituted, or unverified directory.
        return {
          ok: false,
          status: "ownership-mismatch",
          detail: "Refused to remove visual staging directory because directory identity changed.",
        };
      }
      const entryErrors: string[] = [];
      for (const entry of readdirSync(stagingDir)) {
        const entryPath = path.join(stagingDir, entry);
        if (path.dirname(entryPath) !== stagingDir) {
          continue;
        }
        const entryStat = lstatSync(entryPath, { throwIfNoEntry: false });
        if (entryStat === undefined) {
          continue;
        }
        if (entryStat.isFile() || entryStat.isSymbolicLink()) {
          try {
            unlinkSync(entryPath);
          } catch (unlinkErr) {
            const code = (unlinkErr as NodeJS.ErrnoException).code;
            entryErrors.push(code ? `unlink(${code})` : "unlink-failed");
          }
        }
      }
      try {
        rmdirSync(stagingDir);
        cleaned = true;
        return { ok: true, status: "removed" };
      } catch (rmdirErr) {
        const code = (rmdirErr as NodeJS.ErrnoException).code;
        const rmdirDetail = code ? `rmdir(${code})` : "rmdir-failed";
        const detail =
          entryErrors.length > 0
            ? `Failed to remove visual staging directory (${[...entryErrors, rmdirDetail].join(", ")}); retained conservatively.`
            : `Failed to remove visual staging directory (${rmdirDetail}); retained conservatively.`;
        return {
          ok: false,
          status: "cleanup-failed",
          detail,
        };
      }
    },
  };
}

/**
 * Exclusively writes a staged image file inside the parent-owned job staging directory from the
 * extraction worker process. Fails if the directory is not physical or if the target file exists.
 */
export function writeStagedImageExclusively(
  stagingDir: string,
  fileId: StagedVisualFileId,
  bytes: Uint8Array,
  extension: StagedImageExtension,
): void {
  assertPhysicalDirectory(stagingDir, "Worker visual staging directory");
  const resolvedDir = realpathSync(stagingDir);
  if (resolvedDir !== path.resolve(stagingDir)) {
    throw new Error("Worker visual staging directory contains a symbolic link component.");
  }
  const filePath = resolveStagedFilePath(resolvedDir, fileId, extension);
  const fd = openSync(filePath, "wx", 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) {
      throw new Error("Staged visual file handle is not a single-link regular file.");
    }
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}

export function writeStagedPngExclusively(
  stagingDir: string,
  fileId: StagedVisualFileId,
  bytes: Uint8Array,
): void {
  writeStagedImageExclusively(stagingDir, fileId, bytes, "png");
}
