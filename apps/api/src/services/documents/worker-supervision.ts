import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isSensitiveCredentialEnvKey } from "../../config/env.js";
import { PdfExtractionServiceError } from "./errors.js";

export interface WorkerCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
}

export interface ObservedWorkerExit {
  readonly workerPid?: number;
  readonly exitCode: number | null;
  readonly exitSignal: NodeJS.Signals | null;
  readonly forcedKill: boolean;
}

/** Resolves an entry beside `moduleUrl`, using `tsx` only when running from TypeScript source. */
export function resolveEntryCommand(entryName: string, moduleUrl: string): WorkerCommandSpec {
  const isSource = fileURLToPath(moduleUrl).endsWith(".ts");
  const entryPath = fileURLToPath(new URL(`./${entryName}.${isSource ? "ts" : "js"}`, moduleUrl));
  return {
    command: process.execPath,
    args: isSource ? ["--import", import.meta.resolve("tsx"), entryPath] : [entryPath],
  };
}

export function assertWorkerEntriesExist(
  documentLabel: "PDF" | "Office",
  watchdogCmd: WorkerCommandSpec,
  innerCmd: WorkerCommandSpec,
): void {
  for (const [label, cmd] of [
    ["watchdog", watchdogCmd],
    ["worker", innerCmd],
  ] as const) {
    const entryCandidate = cmd.args[cmd.args.length - 1];
    if (entryCandidate && path.isAbsolute(entryCandidate) && !existsSync(entryCandidate)) {
      throw new PdfExtractionServiceError(
        "INTERNAL_ERROR",
        `Native ${documentLabel} ${label} entry file does not exist: ${entryCandidate}`,
        { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
      );
    }
  }
}

export function buildSanitizedWatchdogEnv(
  jobId: string,
  limits: {
    readonly nativeExtractionDeadlineMs: number;
    readonly cooperativeShutdownGraceMs: number;
  },
  innerWorkerCommand?: WorkerCommandSpec,
): NodeJS.ProcessEnv {
  const cleanEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("NODE_CHANNEL_") || isSensitiveCredentialEnvKey(key)) {
      continue;
    }
    cleanEnv[key] = value;
  }
  cleanEnv.PAPERFORGE_PDF_WORKER_JOB_ID = jobId;
  cleanEnv.PAPERFORGE_PDF_DEADLINE_MS = String(limits.nativeExtractionDeadlineMs);
  cleanEnv.PAPERFORGE_PDF_GRACE_MS = String(limits.cooperativeShutdownGraceMs);
  if (innerWorkerCommand) {
    cleanEnv.PAPERFORGE_PDF_INNER_WORKER_CMD = JSON.stringify(innerWorkerCommand);
  }
  return cleanEnv;
}

export function appendBoundedDiagnostic(
  current: string,
  chunk: Buffer | string,
  maxBytes: number,
): string {
  const currentBytes = Buffer.byteLength(current, "utf8");
  if (currentBytes >= maxBytes) {
    return current;
  }
  const piece = typeof chunk === "string" ? chunk : chunk.toString("utf8");
  const remaining = maxBytes - currentBytes;
  if (Buffer.byteLength(piece, "utf8") <= remaining) {
    return current + piece;
  }
  return current + Buffer.from(piece, "utf8").subarray(0, remaining).toString("utf8");
}

export function isChildTerminated(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}
