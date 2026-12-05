import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SourceDocumentSchema, type SourceDocument } from "@paperforge/shared";
import type { ServiceCallOptions } from "../../errors.js";
import { PdfExtractionServiceError, type PdfExtractionFailureReason } from "../errors.js";
import type { DocumentExtractionInput, DocumentExtractor } from "../index.js";
import {
  hasPdfFileSignature,
  resolveNativePdfLimits,
  type NativePdfExtractionLimitOverrides,
  type NativePdfExtractionLimits,
} from "../limits.js";
import {
  WorkerToParentMessageSchema,
  type ParentToWatchdogMessage,
  type WorkerStageName,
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
   * Optional custom extraction worker command override (intended for supervision tests).
   * Executed beneath the pure-JS parent-loss watchdog so supervision semantics match production.
   */
  readonly workerCommand?: WorkerCommandSpec;
  /** Optional observation hooks fired across watchdog & worker lifecycle stages. */
  readonly lifecycleObserver?: {
    readonly onWatchdogSpawned?: (info: {
      readonly jobId: string;
      readonly watchdogPid?: number;
      /** Test-only hook to simulate abrupt IPC channel disconnect without killing watchdog directly. */
      readonly disconnectIpcForTest: () => void;
    }) => void;
    readonly onWorkerSpawned?: (info: {
      readonly jobId: string;
      readonly pid?: number;
      readonly watchdogPid?: number;
    }) => void;
    readonly onWorkerReady?: (info: {
      readonly jobId: string;
      readonly pid?: number;
      readonly watchdogPid?: number;
    }) => void;
    readonly onWorkerStage?: (info: {
      readonly jobId: string;
      readonly pid?: number;
      readonly watchdogPid?: number;
      readonly stage: WorkerStageName;
      readonly pageNumber?: number;
    }) => void;
    readonly onWorkerExited?: (info: {
      readonly jobId: string;
      readonly pid?: number;
      readonly watchdogPid?: number;
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
      readonly forcedKill: boolean;
    }) => void;
  };
}

/**
 * Resolves the supervised entry command (the pure-JS `watchdog-entry` owning `worker-entry`)
 * for both TypeScript development/test execution (via `--import tsx`) and compiled JavaScript
 * production execution (`node dist/.../watchdog-entry.js` with zero `tsx` dependency).
 */
export function resolveDefaultPdfWorkerCommand(): WorkerCommandSpec {
  const currentFile = fileURLToPath(import.meta.url);
  if (currentFile.endsWith(".ts")) {
    const entryPath = fileURLToPath(new URL("./watchdog-entry.ts", import.meta.url));
    const tsxLoaderUrl = import.meta.resolve("tsx");
    return {
      command: process.execPath,
      args: ["--import", tsxLoaderUrl, entryPath],
    };
  }

  const entryPath = fileURLToPath(new URL("./watchdog-entry.js", import.meta.url));
  return {
    command: process.execPath,
    args: [entryPath],
  };
}

/**
 * Resolves the inner native PDF extraction worker command (`worker-entry`) supervised by
 * `watchdog-entry`.
 */
export function resolveInnerPdfWorkerCommand(): WorkerCommandSpec {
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

function buildSanitizedWatchdogEnv(
  jobId: string,
  limits: NativePdfExtractionLimits,
  workerCommandOverride?: WorkerCommandSpec,
): NodeJS.ProcessEnv {
  const cleanEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("NODE_CHANNEL_")) {
      continue;
    }
    cleanEnv[key] = value;
  }
  cleanEnv.PAPERFORGE_PDF_WORKER_JOB_ID = jobId;
  cleanEnv.PAPERFORGE_PDF_DEADLINE_MS = String(limits.nativeExtractionDeadlineMs);
  cleanEnv.PAPERFORGE_PDF_GRACE_MS = String(limits.cooperativeShutdownGraceMs);
  if (workerCommandOverride) {
    cleanEnv.PAPERFORGE_PDF_INNER_WORKER_CMD = JSON.stringify(workerCommandOverride);
  }
  return cleanEnv;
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

interface ObservedWorkerExit {
  readonly workerPid?: number;
  readonly exitCode: number | null;
  readonly exitSignal: NodeJS.Signals | null;
  readonly forcedKill: boolean;
}

const WATCHDOG_EXIT_BACKSTOP_MS = 750;

/**
 * Externally supervised native PDF extractor implementing `DocumentExtractor`.
 *
 * Isolation & reliability guarantees:
 * - Executes PDF.js + `@napi-rs/canvas` inside an isolated extraction worker process owned by a
 *   lightweight pure-JS watchdog process (`watchdog-entry`), ensuring immediate OS-level `SIGKILL`
 *   cleanup both on extraction deadlines and if the API parent crashes or loses IPC while the
 *   extraction worker is blocked inside non-yielding native Skia Canvas code (`OBS-P043-005`).
 * - Treats received IPC `"result"` payloads strictly as provisional until clean exit (`code === 0`,
 *   `signal === null`, `forcedKill === false`) of BOTH the extraction worker and watchdog is
 *   confirmed, with cancellation, deadlines, and abnormal exits taking precedence (`OBS-P043-004`).
 * - Emits `PdfExtractionServiceError` (`instanceof ServiceError`) carrying a typed
 *   `extractionReason` distinguishing caller cancellation vs. deadline expiry vs. worker failure.
 * - Enforces at most one active native extraction job per shared instance until full OS cleanup.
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
      throw new PdfExtractionServiceError(
        "UNSUPPORTED_FORMAT",
        `Native PDF extractor only supports format "pdf" (received "${String(input.format)}").`,
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }

    if (typeof input.fileName !== "string" || input.fileName.trim().length === 0) {
      throw new PdfExtractionServiceError(
        "INVALID_INPUT",
        "Document fileName must contain non-whitespace text.",
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }

    if (!(input.content instanceof Uint8Array)) {
      throw new PdfExtractionServiceError(
        "INVALID_INPUT",
        "Document content must be a Uint8Array.",
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }

    if (input.content.byteLength === 0) {
      throw new PdfExtractionServiceError("INVALID_INPUT", "PDF input is empty (0 bytes).", {
        extractionReason: "INPUT_VALIDATION_FAILED",
      });
    }

    if (input.content.byteLength > this.limits.maxInputFileBytes) {
      throw new PdfExtractionServiceError(
        "INVALID_INPUT",
        `PDF input size (${input.content.byteLength} bytes) exceeds the ${this.limits.maxInputFileBytes}-byte limit.`,
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }

    if (!hasPdfFileSignature(input.content)) {
      throw new PdfExtractionServiceError(
        "INVALID_INPUT",
        "Input bytes do not carry a valid %PDF- file signature.",
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }

    if (options?.signal?.aborted) {
      throw new PdfExtractionServiceError(
        "CANCELLED",
        "Native PDF extraction was cancelled before startup.",
        { extractionReason: "CALLER_CANCELLED" },
      );
    }

    if (this.activeJobId !== null) {
      throw new PdfExtractionServiceError(
        "PROVIDER_UNAVAILABLE",
        "A native PDF extraction worker is already active; overlapping extraction workers are not permitted.",
        { retryable: true, extractionReason: "WORKER_BUSY" },
      );
    }

    const jobId = randomUUID();
    this.activeJobId = jobId;

    const watchdogCmd = resolveDefaultPdfWorkerCommand();
    const innerCmd = this.workerCommand ?? resolveInnerPdfWorkerCommand();

    for (const [label, cmd] of [
      ["watchdog", watchdogCmd],
      ["worker", innerCmd],
    ] as const) {
      const entryCandidate = cmd.args[cmd.args.length - 1];
      if (entryCandidate && path.isAbsolute(entryCandidate) && !existsSync(entryCandidate)) {
        this.activeJobId = null;
        throw new PdfExtractionServiceError(
          "INTERNAL_ERROR",
          `Native PDF ${label} entry file does not exist: ${entryCandidate}`,
          { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
        );
      }
    }

    return new Promise<SourceDocument>((resolve, reject) => {
      const startedAtMs = Date.now();
      let settled = false;
      let hasSpawnedWatchdog = false;
      let workerSpawnedNotified = false;
      let workerExitNotified = false;
      let observedWorkerPid: number | undefined;
      let observedWorkerExit: ObservedWorkerExit | null = null;
      let supervisorForcedKill = false;
      let callerCancelled = false;
      let deadlineExpired = false;

      let provisionalDocument: SourceDocument | null = null;
      let resultCount = 0;
      let terminalError: PdfExtractionServiceError | null = null;

      let watchdog: ChildProcess | null = null;
      let forceKillTimer: NodeJS.Timeout | null = null;
      let postProvisionalKillTimer: NodeJS.Timeout | null = null;
      let watchdogBackstopTimer: NodeJS.Timeout | null = null;
      let diagnosticOutput = "";

      const clearAllTimers = (): void => {
        clearTimeout(deadlineTimer);
        if (forceKillTimer !== null) {
          clearTimeout(forceKillTimer);
          forceKillTimer = null;
        }
        if (postProvisionalKillTimer !== null) {
          clearTimeout(postProvisionalKillTimer);
          postProvisionalKillTimer = null;
        }
        if (watchdogBackstopTimer !== null) {
          clearTimeout(watchdogBackstopTimer);
          watchdogBackstopTimer = null;
        }
      };

      const cleanupListeners = (): void => {
        if (options?.signal) {
          options.signal.removeEventListener("abort", onCallerAbort);
        }
      };

      const recordErrorOnce = (error: PdfExtractionServiceError): void => {
        if (terminalError === null) {
          terminalError = error;
        }
      };

      const notifyWorkerExitedOnce = (info: ObservedWorkerExit): void => {
        if (workerExitNotified) {
          return;
        }
        workerExitNotified = true;
        this.lifecycleObserver?.onWorkerExited?.({
          jobId,
          pid: info.workerPid ?? observedWorkerPid ?? watchdog?.pid,
          watchdogPid: watchdog?.pid,
          code: info.exitCode,
          signal: info.exitSignal,
          forcedKill: info.forcedKill,
        });
      };

      const settleSuccess = (document: SourceDocument): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearAllTimers();
        cleanupListeners();
        if (this.activeJobId === jobId) {
          this.activeJobId = null;
        }
        resolve(document);
      };

      const settleError = (error: PdfExtractionServiceError): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearAllTimers();
        cleanupListeners();
        if (this.activeJobId === jobId) {
          this.activeJobId = null;
        }
        reject(error);
      };

      const armWatchdogBackstop = (): void => {
        if (watchdogBackstopTimer !== null || !watchdog || isChildTerminated(watchdog)) {
          return;
        }
        watchdogBackstopTimer = setTimeout(() => {
          watchdogBackstopTimer = null;
          if (watchdog) {
            forceKillOwnedChild(watchdog);
          }
        }, WATCHDOG_EXIT_BACKSTOP_MS);
        watchdogBackstopTimer.unref();
      };

      const requestHardTermination = (reason: string): void => {
        supervisorForcedKill = true;
        if (!watchdog) {
          return;
        }
        try {
          watchdog.stdin?.destroy();
        } catch {
          // Ignore stdin teardown errors
        }
        if (isChildTerminated(watchdog)) {
          return;
        }
        if (watchdog.connected) {
          try {
            const msg: ParentToWatchdogMessage = {
              type: "terminate",
              jobId,
              reason,
              immediateHardKill: true,
            };
            watchdog.send(msg);
            armWatchdogBackstop();
            return;
          } catch {
            // Fall through to direct kill
          }
        }
        forceKillOwnedChild(watchdog);
      };

      const armPostProvisionalExitWatch = (): void => {
        if (postProvisionalKillTimer !== null || !watchdog || isChildTerminated(watchdog)) {
          return;
        }
        const elapsed = Date.now() - startedAtMs;
        const remainingDeadline = Math.max(0, this.limits.nativeExtractionDeadlineMs - elapsed);
        const graceMs = Math.min(this.limits.cooperativeShutdownGraceMs, remainingDeadline);
        if (graceMs <= 0) {
          requestHardTermination("Worker exceeded shutdown window after result/error");
          return;
        }
        postProvisionalKillTimer = setTimeout(() => {
          postProvisionalKillTimer = null;
          if (observedWorkerExit === null) {
            requestHardTermination("Worker hung after emitting provisional result/error");
          }
        }, graceMs);
        postProvisionalKillTimer.unref();
      };

      // 1. Start the parent hard deadline BEFORE spawning watchdog + worker.
      const deadlineTimer = setTimeout(() => {
        if (callerCancelled || deadlineExpired) {
          return;
        }
        deadlineExpired = true;
        // Deadline expiry overrides any unconfirmed provisional result (`OBS-P043-004`).
        terminalError = new PdfExtractionServiceError(
          "CANCELLED",
          `Native PDF extraction exceeded the ${this.limits.nativeExtractionDeadlineMs}ms hard deadline.`,
          { extractionReason: "EXTRACTION_DEADLINE_EXCEEDED" },
        );
        requestHardTermination("Hard extraction deadline exceeded");
      }, this.limits.nativeExtractionDeadlineMs);
      deadlineTimer.unref();

      const onCallerAbort = (): void => {
        if (callerCancelled || deadlineExpired) {
          return;
        }
        callerCancelled = true;
        // Caller cancellation overrides any unconfirmed provisional result (`OBS-P043-004`).
        terminalError = new PdfExtractionServiceError(
          "CANCELLED",
          "Native PDF extraction was cancelled via AbortSignal.",
          { extractionReason: "CALLER_CANCELLED" },
        );

        if (!watchdog) {
          return;
        }
        try {
          watchdog.stdin?.destroy();
        } catch {
          // Ignore stdin teardown errors
        }
        if (isChildTerminated(watchdog)) {
          return;
        }

        if (watchdog.connected) {
          try {
            const cancelMsg: ParentToWatchdogMessage = {
              type: "cancel",
              jobId,
              reason: "Caller AbortSignal aborted",
            };
            watchdog.send(cancelMsg);
          } catch {
            requestHardTermination("Failed sending cooperative cancel");
            return;
          }
        }

        if (forceKillTimer === null) {
          const elapsed = Date.now() - startedAtMs;
          const remainingDeadline = Math.max(0, this.limits.nativeExtractionDeadlineMs - elapsed);
          const graceMs = Math.min(this.limits.cooperativeShutdownGraceMs, remainingDeadline);
          if (graceMs <= 0) {
            requestHardTermination("Zero remaining grace on cancellation");
          } else {
            forceKillTimer = setTimeout(() => {
              forceKillTimer = null;
              requestHardTermination("Cooperative cancellation grace expired");
            }, graceMs);
            forceKillTimer.unref();
          }
        }
      };

      if (options?.signal) {
        if (options.signal.aborted) {
          settleError(
            new PdfExtractionServiceError("CANCELLED", "Native PDF extraction was cancelled.", {
              extractionReason: "CALLER_CANCELLED",
            }),
          );
          return;
        }
        options.signal.addEventListener("abort", onCallerAbort, { once: true });
      }

      // 2. Spawn the pure-JS watchdog process owned strictly by this job.
      try {
        watchdog = spawn(watchdogCmd.command, [...watchdogCmd.args], {
          stdio: ["pipe", "pipe", "pipe", "ipc"],
          env: buildSanitizedWatchdogEnv(jobId, this.limits, this.workerCommand),
          windowsHide: true,
        });
      } catch (spawnError) {
        settleError(
          new PdfExtractionServiceError(
            "INTERNAL_ERROR",
            `Failed to spawn native PDF extraction watchdog: ${spawnError instanceof Error ? spawnError.message : String(spawnError)}`,
            { cause: spawnError, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
          ),
        );
        return;
      }

      const ownedWatchdog = watchdog;
      hasSpawnedWatchdog = typeof ownedWatchdog.pid === "number";

      this.lifecycleObserver?.onWatchdogSpawned?.({
        jobId,
        watchdogPid: ownedWatchdog.pid,
        disconnectIpcForTest: () => {
          if (ownedWatchdog.connected) {
            ownedWatchdog.disconnect();
          }
        },
      });

      ownedWatchdog.once("spawn", () => {
        hasSpawnedWatchdog = true;
      });

      ownedWatchdog.stdin?.on("error", () => {});

      ownedWatchdog.stdout?.on("data", (chunk: Buffer) => {
        diagnosticOutput = appendBoundedDiagnostic(
          diagnosticOutput,
          chunk,
          this.limits.maxWorkerDiagnosticBytes,
        );
      });
      ownedWatchdog.stderr?.on("data", (chunk: Buffer) => {
        diagnosticOutput = appendBoundedDiagnostic(
          diagnosticOutput,
          chunk,
          this.limits.maxWorkerDiagnosticBytes,
        );
      });

      let startSent = false;

      const sendStartAndBytes = (): void => {
        if (
          startSent ||
          terminalError !== null ||
          callerCancelled ||
          deadlineExpired ||
          isChildTerminated(ownedWatchdog)
        ) {
          return;
        }
        startSent = true;

        const startMsg: ParentToWatchdogMessage = {
          type: "start",
          jobId,
          fileName: input.fileName,
          expectedByteLength: input.content.byteLength,
          limits: this.limits,
        };

        try {
          if (ownedWatchdog.connected) {
            ownedWatchdog.send(startMsg);
          }
          // Stream caller-owned Uint8Array via a non-mutating, non-detaching Buffer view.
          const readOnlyView = Buffer.from(
            input.content.buffer,
            input.content.byteOffset,
            input.content.byteLength,
          );
          ownedWatchdog.stdin?.end(readOnlyView);
        } catch (sendError) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              `Failed to transmit PDF payload to extraction worker: ${sendError instanceof Error ? sendError.message : String(sendError)}`,
              { cause: sendError, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Failed transmitting start payload");
        }
      };

      ownedWatchdog.on("message", (rawMessage: unknown) => {
        const parsedEnvelope = WorkerToParentMessageSchema.safeParse(rawMessage);
        if (!parsedEnvelope.success) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker emitted an invalid protocol message.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Invalid worker protocol message");
          return;
        }

        const msg: WorkerToParentMessage = parsedEnvelope.data;
        if (msg.jobId !== jobId) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker emitted a message for an unexpected jobId.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Mismatched worker jobId");
          return;
        }

        if (msg.type === "watchdog-worker-spawned") {
          observedWorkerPid = msg.workerPid;
          if (!workerSpawnedNotified) {
            workerSpawnedNotified = true;
            this.lifecycleObserver?.onWorkerSpawned?.({
              jobId,
              pid: msg.workerPid ?? ownedWatchdog.pid,
              watchdogPid: ownedWatchdog.pid,
            });
          }
          return;
        }

        if (msg.type === "watchdog-spawn-error") {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              `Failed to launch native PDF extraction worker: ${msg.message}`,
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }

        if (msg.type === "watchdog-worker-exited") {
          if (msg.workerPid !== undefined) {
            observedWorkerPid = msg.workerPid;
          }
          const exitSignal = (msg.exitSignal as NodeJS.Signals | null) ?? null;
          observedWorkerExit = {
            workerPid: observedWorkerPid,
            exitCode: msg.exitCode,
            exitSignal,
            forcedKill: msg.forcedKill || supervisorForcedKill,
          };

          if (postProvisionalKillTimer !== null) {
            clearTimeout(postProvisionalKillTimer);
            postProvisionalKillTimer = null;
          }

          notifyWorkerExitedOnce(observedWorkerExit);
          return;
        }

        // Ignore worker application messages once cancelled, timed out, or failed.
        if (callerCancelled || deadlineExpired || terminalError !== null) {
          return;
        }

        if (msg.type === "ready") {
          if (!workerSpawnedNotified) {
            workerSpawnedNotified = true;
            this.lifecycleObserver?.onWorkerSpawned?.({
              jobId,
              pid: observedWorkerPid ?? ownedWatchdog.pid,
              watchdogPid: ownedWatchdog.pid,
            });
          }
          this.lifecycleObserver?.onWorkerReady?.({
            jobId,
            pid: observedWorkerPid ?? ownedWatchdog.pid,
            watchdogPid: ownedWatchdog.pid,
          });
          sendStartAndBytes();
          return;
        }

        if (msg.type === "stage") {
          this.lifecycleObserver?.onWorkerStage?.({
            jobId,
            pid: observedWorkerPid ?? ownedWatchdog.pid,
            watchdogPid: ownedWatchdog.pid,
            stage: msg.stage,
            ...(msg.pageNumber !== undefined ? { pageNumber: msg.pageNumber } : {}),
          });
          return;
        }

        if (msg.type === "error") {
          const mappedCode = msg.code === "CANCELLED" ? ("INTERNAL_ERROR" as const) : msg.code;
          const mappedReason: PdfExtractionFailureReason =
            mappedCode === "INVALID_INPUT" || mappedCode === "UNSUPPORTED_FORMAT"
              ? "INPUT_VALIDATION_FAILED"
              : mappedCode === "PROVIDER_UNAVAILABLE"
                ? "WORKER_BUSY"
                : "WORKER_OPERATIONAL_FAILURE";

          recordErrorOnce(
            new PdfExtractionServiceError(mappedCode, msg.message, {
              retryable: msg.retryable,
              extractionReason: mappedReason,
            }),
          );
          armPostProvisionalExitWatch();
          return;
        }

        // msg.type === "result" — treat strictly as PROVISIONAL until clean exit (`OBS-P043-004`).
        resultCount += 1;
        if (resultCount > 1) {
          provisionalDocument = null;
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker emitted duplicate result messages.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Duplicate worker result messages");
          return;
        }

        const payloadBytes = Buffer.byteLength(msg.payloadJson, "utf8");
        if (payloadBytes > this.limits.maxWorkerResultBytes) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              `Native PDF extraction worker result (${payloadBytes} bytes) exceeded the ${this.limits.maxWorkerResultBytes}-byte IPC limit.`,
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Oversized worker result payload");
          return;
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(msg.payloadJson);
        } catch (parseErr) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker returned malformed JSON.",
              { cause: parseErr, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Malformed worker result JSON");
          return;
        }

        const validatedDoc = SourceDocumentSchema.safeParse(parsedJson);
        if (!validatedDoc.success) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker returned a SourceDocument failing schema validation.",
              { cause: validatedDoc.error, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Invalid worker SourceDocument schema");
          return;
        }

        provisionalDocument = validatedDoc.data;
        armPostProvisionalExitWatch();
      });

      ownedWatchdog.on("error", (err: Error) => {
        if (!hasSpawnedWatchdog && typeof ownedWatchdog.pid !== "number") {
          settleError(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              `Failed to launch native PDF extraction watchdog: ${err.message}`,
              { cause: err, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }
        recordErrorOnce(
          new PdfExtractionServiceError(
            "INTERNAL_ERROR",
            `Native PDF extraction watchdog process error: ${err.message}`,
            { cause: err, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
          ),
        );
        forceKillOwnedChild(ownedWatchdog);
      });

      // Settle ONLY after confirmed OS termination of the watchdog (which awaits worker exit first).
      ownedWatchdog.once("exit", (watchdogCode, watchdogSignal) => {
        if (observedWorkerExit === null) {
          notifyWorkerExitedOnce({
            workerPid: observedWorkerPid,
            exitCode: watchdogCode,
            exitSignal: watchdogSignal,
            forcedKill: supervisorForcedKill,
          });
        }

        // 1. Cancellation and deadline expiry always take precedence over provisional results.
        if (callerCancelled || deadlineExpired) {
          settleError(
            terminalError ??
              new PdfExtractionServiceError("CANCELLED", "Native PDF extraction was cancelled.", {
                extractionReason: deadlineExpired
                  ? "EXTRACTION_DEADLINE_EXCEEDED"
                  : "CALLER_CANCELLED",
              }),
          );
          return;
        }

        // 2. Explicit protocol, validation, or worker-reported errors take precedence.
        if (terminalError !== null) {
          settleError(terminalError);
          return;
        }

        const diagDetail =
          diagnosticOutput.trim().length > 0
            ? ` (stderr/stdout truncated: ${diagnosticOutput.trim().slice(0, 240)})`
            : "";

        // 3. Require confirmed clean inner worker exit (`OBS-P043-004`).
        if (observedWorkerExit === null) {
          const wdSummary =
            watchdogCode !== null
              ? `watchdog exit code ${watchdogCode}`
              : `watchdog signal ${watchdogSignal ?? "unknown"}`;
          settleError(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              `Native PDF extraction supervision terminated (${wdSummary}) without confirmed clean worker exit.${diagDetail}`,
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }

        const workerClean =
          observedWorkerExit.exitCode === 0 &&
          observedWorkerExit.exitSignal === null &&
          !observedWorkerExit.forcedKill &&
          !supervisorForcedKill;

        if (!workerClean) {
          const exitSummary =
            observedWorkerExit.exitCode !== null
              ? `exit code ${observedWorkerExit.exitCode}`
              : `signal ${observedWorkerExit.exitSignal ?? "unknown"}`;
          const forcedNote =
            observedWorkerExit.forcedKill || supervisorForcedKill
              ? " (forced termination required)"
              : "";
          const provisionalNote =
            provisionalDocument !== null ? " after emitting a provisional result" : "";

          settleError(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              `Native PDF extraction worker terminated abnormally (${exitSummary})${forcedNote}${provisionalNote}.${diagDetail}`,
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }

        // 4. Require clean watchdog process completion as well (`OBS-P043-005`).
        if (watchdogCode !== 0 || watchdogSignal !== null) {
          const wdSummary =
            watchdogCode !== null
              ? `watchdog exit code ${watchdogCode}`
              : `watchdog signal ${watchdogSignal ?? "unknown"}`;
          settleError(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              `Native PDF extraction watchdog exited abnormally (${wdSummary}).${diagDetail}`,
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }

        // 5. Require exactly one validated SourceDocument result.
        if (resultCount !== 1 || provisionalDocument === null) {
          settleError(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              `Native PDF extraction worker exited cleanly without producing a valid result.${diagDetail}`,
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }

        settleSuccess(provisionalDocument);
      });

      if (callerCancelled || deadlineExpired || terminalError !== null) {
        requestHardTermination("Aborted during spawn setup");
      }
    });
  }
}

export function createNativePdfDocumentExtractor(
  options?: NativePdfExtractorOptions,
): SupervisedNativePdfExtractor {
  return new SupervisedNativePdfExtractor(options);
}
