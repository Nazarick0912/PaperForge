import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SourceDocumentSchema, type SourceDocument } from "@paperforge/shared";
import { ServiceError, type ServiceCallOptions } from "../../errors.js";
import type { DocumentExtractionInput, DocumentExtractor } from "../index.js";
import {
  hasPdfFileSignature,
  resolveNativePdfLimits,
  type NativePdfExtractionLimitOverrides,
  type NativePdfExtractionLimits,
} from "../limits.js";
import {
  WorkerToParentMessageSchema,
  type ParentToWorkerMessage,
  type WorkerToParentMessage,
} from "./types.js";

export interface WorkerCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
}

export interface NativePdfExtractorOptions {
  /** Optional overrides for approved DEC-002 limits (intended primarily for deterministic tests). */
  readonly limits?: NativePdfExtractionLimitOverrides;
  /**
   * Optional custom worker command override (intended for supervision & compiled-worker tests).
   * Production callers omit this to use the built-in dev/compiled worker-entry resolution.
   */
  readonly workerCommand?: WorkerCommandSpec;
  /** Optional test observation hook fired when the worker confirms readiness / exit. */
  readonly lifecycleObserver?: {
    readonly onWorkerSpawned?: (info: { readonly jobId: string; readonly pid?: number }) => void;
    readonly onWorkerReady?: (info: { readonly jobId: string; readonly pid?: number }) => void;
    readonly onWorkerExited?: (info: {
      readonly jobId: string;
      readonly pid?: number;
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    }) => void;
  };
}

/**
 * Resolves the worker command for both TypeScript development/test execution (via `--import tsx`)
 * and compiled JavaScript production execution (direct `node dist/.../worker-entry.js` without
 * requiring devDependency `tsx`).
 */
export function resolveDefaultPdfWorkerCommand(): WorkerCommandSpec {
  const currentFile = fileURLToPath(import.meta.url);
  if (currentFile.endsWith(".ts")) {
    const entryPath = fileURLToPath(new URL("./worker-entry.ts", import.meta.url));
    const tsxLoaderUrl = import.meta.resolve("tsx");
    return {
      command: process.execPath,
      args: ["--import", tsxLoaderUrl, entryPath],
    };
  }

  const entryPath = fileURLToPath(new URL("./worker-entry.js", import.meta.url));
  return {
    command: process.execPath,
    args: [entryPath],
  };
}

function appendBoundedDiagnostic(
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

function isChildTerminated(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function forceKillOwnedChild(child: ChildProcess): void {
  if (isChildTerminated(child)) {
    return;
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Ignore ESRCH / already-exited errors on the owned child handle
  }
}

type TerminalOutcome =
  | { readonly kind: "success"; readonly document: SourceDocument }
  | { readonly kind: "error"; readonly error: ServiceError };

/**
 * Externally supervised native PDF extractor implementing `DocumentExtractor`.
 *
 * Isolation & reliability guarantees:
 * - Executes PDF.js + `@napi-rs/canvas` strictly in an isolated child process so native Skia
 *   operations can be preempted immediately via OS-level termination (`SIGKILL` / `TerminateProcess`)
 *   and native crashes/OOMs cannot terminate the API process.
 * - Starts the parent wall-clock deadline (default 60 seconds) BEFORE spawning the worker.
 * - Enforces at most one active native extraction worker at a time (including teardown window).
 * - Preserves caller-owned `Uint8Array` bytes without mutation or ArrayBuffer transfer/detachment.
 * - Awaits confirmed OS child-process exit before settling any success, error, timeout, or cancel.
 * - Validates every IPC message and output `SourceDocument` with Zod and rejects stale/late results.
 * - Supervises ONLY the specific `ChildProcess` handle owned by the current job.
 */
export class SupervisedNativePdfExtractor implements DocumentExtractor {
  private readonly limits: NativePdfExtractionLimits;
  private readonly workerCommand?: WorkerCommandSpec;
  private readonly lifecycleObserver?: NativePdfExtractorOptions["lifecycleObserver"];
  private activeJobId: string | null = null;

  constructor(options: NativePdfExtractorOptions = {}) {
    this.limits = resolveNativePdfLimits(options.limits);
    this.workerCommand = options.workerCommand;
    this.lifecycleObserver = options.lifecycleObserver;
  }

  get active(): boolean {
    return this.activeJobId !== null;
  }

  async extract(
    input: DocumentExtractionInput,
    options?: ServiceCallOptions,
  ): Promise<SourceDocument> {
    if (input.format !== "pdf") {
      throw new ServiceError(
        "UNSUPPORTED_FORMAT",
        `Native PDF extractor only supports format "pdf" (received "${String(input.format)}").`,
      );
    }

    if (typeof input.fileName !== "string" || input.fileName.trim().length === 0) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Document fileName must contain non-whitespace text.",
      );
    }

    if (!(input.content instanceof Uint8Array)) {
      throw new ServiceError("INVALID_INPUT", "Document content must be a Uint8Array.");
    }

    if (input.content.byteLength === 0) {
      throw new ServiceError("INVALID_INPUT", "PDF input is empty (0 bytes).");
    }

    if (input.content.byteLength > this.limits.maxInputFileBytes) {
      throw new ServiceError(
        "INVALID_INPUT",
        `PDF input size (${input.content.byteLength} bytes) exceeds the ${this.limits.maxInputFileBytes}-byte limit.`,
      );
    }

    if (!hasPdfFileSignature(input.content)) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Input bytes do not carry a valid %PDF- file signature.",
      );
    }

    if (options?.signal?.aborted) {
      throw new ServiceError("CANCELLED", "Native PDF extraction was cancelled before startup.");
    }

    // Enforce DEC-002 single active native extraction worker (reject overlapping calls).
    if (this.activeJobId !== null) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "A native PDF extraction worker is already active; overlapping extraction workers are not permitted.",
        { retryable: true },
      );
    }

    const jobId = randomUUID();
    this.activeJobId = jobId;

    const workerCmd = this.workerCommand ?? resolveDefaultPdfWorkerCommand();
    const entryCandidate = workerCmd.args[workerCmd.args.length - 1];
    if (entryCandidate && path.isAbsolute(entryCandidate) && !existsSync(entryCandidate)) {
      this.activeJobId = null;
      throw new ServiceError(
        "INTERNAL_ERROR",
        `Native PDF worker entry file does not exist: ${entryCandidate}`,
      );
    }

    return new Promise<SourceDocument>((resolve, reject) => {
      const startedAtMs = Date.now();
      let settled = false;
      let hasSpawned = false;
      let outcome: TerminalOutcome | null = null;
      let child: ChildProcess | null = null;
      let forceKillTimer: NodeJS.Timeout | null = null;
      let postOutcomeKillTimer: NodeJS.Timeout | null = null;
      let diagnosticOutput = "";

      const clearAllTimers = (): void => {
        clearTimeout(deadlineTimer);
        if (forceKillTimer !== null) {
          clearTimeout(forceKillTimer);
          forceKillTimer = null;
        }
        if (postOutcomeKillTimer !== null) {
          clearTimeout(postOutcomeKillTimer);
          postOutcomeKillTimer = null;
        }
      };

      const cleanupListeners = (): void => {
        if (options?.signal) {
          options.signal.removeEventListener("abort", onCallerAbort);
        }
      };

      const finalize = (finalOutcome: TerminalOutcome): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearAllTimers();
        cleanupListeners();
        if (this.activeJobId === jobId) {
          this.activeJobId = null;
        }
        if (finalOutcome.kind === "success") {
          resolve(finalOutcome.document);
        } else {
          reject(finalOutcome.error);
        }
      };

      const setOutcomeOnce = (next: TerminalOutcome): boolean => {
        if (outcome !== null) {
          return false;
        }
        outcome = next;
        return true;
      };

      const armPostOutcomeKillTimer = (): void => {
        if (postOutcomeKillTimer !== null || !child || isChildTerminated(child)) {
          return;
        }
        const elapsed = Date.now() - startedAtMs;
        const remainingDeadline = Math.max(0, this.limits.nativeExtractionDeadlineMs - elapsed);
        const graceMs = Math.min(this.limits.cooperativeShutdownGraceMs, remainingDeadline);
        if (graceMs <= 0) {
          forceKillOwnedChild(child);
          return;
        }
        postOutcomeKillTimer = setTimeout(() => {
          postOutcomeKillTimer = null;
          if (child) {
            forceKillOwnedChild(child);
          }
        }, graceMs);
        postOutcomeKillTimer.unref();
      };

      const terminateForCancellation = (reason: string, immediateHardKill: boolean): void => {
        setOutcomeOnce({
          kind: "error",
          error: new ServiceError("CANCELLED", reason),
        });

        if (!child) {
          return;
        }

        try {
          child.stdin?.destroy();
        } catch {
          // Ignore stdin teardown errors
        }

        if (isChildTerminated(child)) {
          return;
        }

        if (immediateHardKill) {
          forceKillOwnedChild(child);
          return;
        }

        // Attempt cooperative cancellation first, bounded by cooperativeShutdownGraceMs and remaining deadline.
        if (child.connected) {
          try {
            const cancelMsg: ParentToWorkerMessage = { type: "cancel", jobId, reason };
            child.send(cancelMsg);
          } catch {
            // Fall through to hard kill timer
          }
        }

        if (forceKillTimer === null) {
          const elapsed = Date.now() - startedAtMs;
          const remainingDeadline = Math.max(0, this.limits.nativeExtractionDeadlineMs - elapsed);
          const graceMs = Math.min(this.limits.cooperativeShutdownGraceMs, remainingDeadline);
          if (graceMs <= 0) {
            forceKillOwnedChild(child);
          } else {
            forceKillTimer = setTimeout(() => {
              forceKillTimer = null;
              if (child) {
                forceKillOwnedChild(child);
              }
            }, graceMs);
            forceKillTimer.unref();
          }
        }
      };

      // 1. Start the parent hard deadline BEFORE spawning the worker.
      const deadlineTimer = setTimeout(() => {
        terminateForCancellation(
          `Native PDF extraction exceeded the ${this.limits.nativeExtractionDeadlineMs}ms hard deadline.`,
          true,
        );
      }, this.limits.nativeExtractionDeadlineMs);
      deadlineTimer.unref();

      const onCallerAbort = (): void => {
        terminateForCancellation("Native PDF extraction was cancelled via AbortSignal.", false);
      };

      if (options?.signal) {
        if (options.signal.aborted) {
          finalize({
            kind: "error",
            error: new ServiceError("CANCELLED", "Native PDF extraction was cancelled."),
          });
          return;
        }
        options.signal.addEventListener("abort", onCallerAbort, { once: true });
      }

      // 2. Spawn the isolated child process owned strictly by this job.
      try {
        child = spawn(workerCmd.command, [...workerCmd.args], {
          stdio: ["pipe", "pipe", "pipe", "ipc"],
          env: {
            ...process.env,
            PAPERFORGE_PDF_WORKER_JOB_ID: jobId,
          },
          windowsHide: true,
        });
      } catch (spawnError) {
        finalize({
          kind: "error",
          error: new ServiceError(
            "INTERNAL_ERROR",
            `Failed to spawn native PDF extraction worker: ${spawnError instanceof Error ? spawnError.message : String(spawnError)}`,
            { cause: spawnError },
          ),
        });
        return;
      }

      const ownedChild = child;
      hasSpawned = typeof ownedChild.pid === "number";
      this.lifecycleObserver?.onWorkerSpawned?.({ jobId, pid: ownedChild.pid });

      ownedChild.once("spawn", () => {
        hasSpawned = true;
      });

      // Suppress expected EPIPE when child is killed before consuming full stdin.
      ownedChild.stdin?.on("error", () => {});

      ownedChild.stdout?.on("data", (chunk: Buffer) => {
        diagnosticOutput = appendBoundedDiagnostic(
          diagnosticOutput,
          chunk,
          this.limits.maxWorkerDiagnosticBytes,
        );
      });
      ownedChild.stderr?.on("data", (chunk: Buffer) => {
        diagnosticOutput = appendBoundedDiagnostic(
          diagnosticOutput,
          chunk,
          this.limits.maxWorkerDiagnosticBytes,
        );
      });

      let startSent = false;

      const sendStartAndBytes = (): void => {
        if (startSent || outcome !== null || isChildTerminated(ownedChild)) {
          return;
        }
        startSent = true;

        const startMsg: ParentToWorkerMessage = {
          type: "start",
          jobId,
          fileName: input.fileName,
          expectedByteLength: input.content.byteLength,
          limits: this.limits,
        };

        try {
          if (ownedChild.connected) {
            ownedChild.send(startMsg);
          }
          // Stream caller-owned Uint8Array via a non-mutating, non-detaching Buffer view.
          const readOnlyView = Buffer.from(
            input.content.buffer,
            input.content.byteOffset,
            input.content.byteLength,
          );
          ownedChild.stdin?.end(readOnlyView);
        } catch (sendError) {
          setOutcomeOnce({
            kind: "error",
            error: new ServiceError(
              "INTERNAL_ERROR",
              `Failed to transmit PDF payload to extraction worker: ${sendError instanceof Error ? sendError.message : String(sendError)}`,
              { cause: sendError },
            ),
          });
          forceKillOwnedChild(ownedChild);
        }
      };

      ownedChild.on("message", (rawMessage: unknown) => {
        // Reject stale or late messages whenever a terminal outcome has already been recorded.
        if (outcome !== null) {
          return;
        }

        const parsedEnvelope = WorkerToParentMessageSchema.safeParse(rawMessage);
        if (!parsedEnvelope.success) {
          setOutcomeOnce({
            kind: "error",
            error: new ServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker emitted an invalid protocol message.",
            ),
          });
          forceKillOwnedChild(ownedChild);
          return;
        }

        const msg: WorkerToParentMessage = parsedEnvelope.data;
        if (msg.jobId !== jobId) {
          setOutcomeOnce({
            kind: "error",
            error: new ServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker emitted a message for an unexpected jobId.",
            ),
          });
          forceKillOwnedChild(ownedChild);
          return;
        }

        if (msg.type === "ready") {
          this.lifecycleObserver?.onWorkerReady?.({ jobId, pid: ownedChild.pid });
          if (outcome === null) {
            sendStartAndBytes();
          }
          return;
        }

        if (msg.type === "error") {
          setOutcomeOnce({
            kind: "error",
            error: new ServiceError(msg.code, msg.message, { retryable: msg.retryable }),
          });
          armPostOutcomeKillTimer();
          return;
        }

        // msg.type === "result"
        const payloadBytes = Buffer.byteLength(msg.payloadJson, "utf8");
        if (payloadBytes > this.limits.maxWorkerResultBytes) {
          setOutcomeOnce({
            kind: "error",
            error: new ServiceError(
              "INVALID_OUTPUT",
              `Native PDF extraction worker result (${payloadBytes} bytes) exceeded the ${this.limits.maxWorkerResultBytes}-byte IPC limit.`,
            ),
          });
          forceKillOwnedChild(ownedChild);
          return;
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(msg.payloadJson);
        } catch (parseErr) {
          setOutcomeOnce({
            kind: "error",
            error: new ServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker returned malformed JSON.",
              { cause: parseErr },
            ),
          });
          forceKillOwnedChild(ownedChild);
          return;
        }

        const validatedDoc = SourceDocumentSchema.safeParse(parsedJson);
        if (!validatedDoc.success) {
          setOutcomeOnce({
            kind: "error",
            error: new ServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker returned a SourceDocument failing schema validation.",
              { cause: validatedDoc.error },
            ),
          });
          forceKillOwnedChild(ownedChild);
          return;
        }

        setOutcomeOnce({
          kind: "success",
          document: validatedDoc.data,
        });
        armPostOutcomeKillTimer();
      });

      ownedChild.on("error", (err: Error) => {
        if (!hasSpawned && typeof ownedChild.pid !== "number") {
          finalize({
            kind: "error",
            error: new ServiceError(
              "INTERNAL_ERROR",
              `Failed to launch native PDF extraction worker: ${err.message}`,
              { cause: err },
            ),
          });
          return;
        }
        setOutcomeOnce({
          kind: "error",
          error: new ServiceError(
            "INTERNAL_ERROR",
            `Native PDF extraction worker process error: ${err.message}`,
            { cause: err },
          ),
        });
        forceKillOwnedChild(ownedChild);
      });

      // Only settle AFTER confirmed OS termination of the owned child process.
      ownedChild.once("exit", (code, signal) => {
        this.lifecycleObserver?.onWorkerExited?.({
          jobId,
          pid: ownedChild.pid,
          code,
          signal,
        });

        if (outcome !== null) {
          finalize(outcome);
          return;
        }

        const exitSummary = code !== null ? `exit code ${code}` : `signal ${signal ?? "unknown"}`;
        const diagDetail =
          diagnosticOutput.trim().length > 0
            ? ` (stderr/stdout truncated: ${diagnosticOutput.trim().slice(0, 240)})`
            : "";

        finalize({
          kind: "error",
          error: new ServiceError(
            "INTERNAL_ERROR",
            `Native PDF extraction worker terminated abnormally (${exitSummary}) without producing a valid result.${diagDetail}`,
          ),
        });
      });

      // Handle cancellation if deadline or abort fired synchronously during spawn setup.
      if (outcome !== null) {
        forceKillOwnedChild(ownedChild);
      }
    });
  }
}

export function createNativePdfDocumentExtractor(
  options?: NativePdfExtractorOptions,
): SupervisedNativePdfExtractor {
  return new SupervisedNativePdfExtractor(options);
}
