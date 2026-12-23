import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SourceDocumentSchema, type SourceDocument } from "@paperforge/shared";
import { isSensitiveCredentialEnvKey } from "../../../config/env.js";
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
  WorkerVisualRenderPlanSchema,
  type ParentToWatchdogMessage,
  type WorkerStageName,
  type WorkerToParentMessage,
  type WorkerVisualRenderPlan,
} from "./types.js";
import {
  createOwnedVisualStagingSession,
  type OwnedVisualStagingSession,
} from "./visual-staging.js";
import {
  validateAndAttachStagedVisualAssets,
  type RejectedStagedVisualAsset,
  type ValidatedVisualAsset,
} from "./visual-validation.js";
import { WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS } from "./watchdog-status.js";

export interface WorkerCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
}

export interface ExtractPdfWithVisualAssetsOptions extends ServiceCallOptions {
  /**
   * Parent-owned physical directory under which this job's exclusive staging subdirectory
   * `<stagingRootDir>/<jobId>` is created and cleaned up.
   */
  readonly stagingRootDir: string;
  readonly combineRegions?: boolean;
  /** Optional stage progress notification emitted as the supervised worker advances. */
  readonly onStage?: (stage: WorkerStageName) => void;
}

export interface ExtractedPdfWithVisualAssets {
  readonly document: SourceDocument;
  readonly visualAssets: readonly ValidatedVisualAsset[];
  readonly rejectedAssets: readonly RejectedStagedVisualAsset[];
  readonly stagingJobDir: string;
  /** Idempotently removes the job-owned staging directory once promotion or safe disposal finishes. */
  readonly cleanupStaging: () => void;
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
    readonly onStagingCleanup?: (info: {
      readonly jobId: string;
      readonly stagingDir: string;
      readonly status: "removed" | "already-absent" | "ownership-mismatch" | "cleanup-failed";
      readonly lateConfirmed: boolean;
      readonly detail?: string;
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
    if (key.startsWith("NODE_CHANNEL_") || isSensitiveCredentialEnvKey(key)) {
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

interface ObservedWorkerExit {
  readonly workerPid?: number;
  readonly exitCode: number | null;
  readonly exitSignal: NodeJS.Signals | null;
  readonly forcedKill: boolean;
}

const WATCHDOG_EXIT_BACKSTOP_MS = 750;
const UNCONFIRMED_CLEANUP_MESSAGE =
  "Native PDF extraction is unavailable because cleanup could not be confirmed.";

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
  private cleanupUnconfirmed = false;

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
    const result = await this.runSupervisedExtraction(input, options, undefined);
    return result.document;
  }

  /**
   * Opt-in backend-private extraction entry point that renders selected unresolved visual regions
   * and necessary full pages inside the same supervised extraction session, validates staged PNG
   * files independently after confirmed clean worker + watchdog exit, and returns canonical
   * `SourceVisualAsset` descriptors paired with their exact verified PNG bytes.
   */
  async extractWithVisualAssets(
    input: DocumentExtractionInput,
    options: ExtractPdfWithVisualAssetsOptions,
  ): Promise<ExtractedPdfWithVisualAssets> {
    const { signal, ...visualConfig } = options;
    const result = await this.runSupervisedExtraction(input, { signal }, visualConfig);
    if (!result.visualOutcome) {
      throw new PdfExtractionServiceError(
        "INTERNAL_ERROR",
        "Supervised visual extraction completed without a visual staging outcome.",
        { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
      );
    }
    return {
      document: result.document,
      visualAssets: result.visualOutcome.visualAssets,
      rejectedAssets: result.visualOutcome.rejectedAssets,
      stagingJobDir: result.visualOutcome.stagingJobDir,
      cleanupStaging: result.visualOutcome.cleanupStaging,
    };
  }

  private async runSupervisedExtraction(
    input: DocumentExtractionInput,
    options: ServiceCallOptions | undefined,
    visualConfig: ExtractPdfWithVisualAssetsOptions | undefined,
  ): Promise<{
    readonly document: SourceDocument;
    readonly visualOutcome?: {
      readonly visualAssets: readonly ValidatedVisualAsset[];
      readonly rejectedAssets: readonly RejectedStagedVisualAsset[];
      readonly stagingJobDir: string;
      readonly cleanupStaging: () => void;
    };
  }> {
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

    if (this.cleanupUnconfirmed) {
      throw new PdfExtractionServiceError("PROVIDER_UNAVAILABLE", UNCONFIRMED_CLEANUP_MESSAGE, {
        extractionReason: "WORKER_OPERATIONAL_FAILURE",
      });
    }

    if (this.activeJobId !== null) {
      throw new PdfExtractionServiceError(
        "PROVIDER_UNAVAILABLE",
        "A native PDF extraction worker is already active; overlapping extraction workers are not permitted.",
        { retryable: true, extractionReason: "WORKER_BUSY" },
      );
    }

    const jobId = randomUUID();

    const watchdogCmd = resolveDefaultPdfWorkerCommand();
    const innerCmd = this.workerCommand ?? resolveInnerPdfWorkerCommand();

    for (const [label, cmd] of [
      ["watchdog", watchdogCmd],
      ["worker", innerCmd],
    ] as const) {
      const entryCandidate = cmd.args[cmd.args.length - 1];
      if (entryCandidate && path.isAbsolute(entryCandidate) && !existsSync(entryCandidate)) {
        throw new PdfExtractionServiceError(
          "INTERNAL_ERROR",
          `Native PDF ${label} entry file does not exist: ${entryCandidate}`,
          { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
        );
      }
    }

    let stagingSession: OwnedVisualStagingSession | undefined;
    if (visualConfig !== undefined) {
      try {
        stagingSession = createOwnedVisualStagingSession(visualConfig.stagingRootDir, jobId);
      } catch (stagingErr) {
        throw new PdfExtractionServiceError(
          "INTERNAL_ERROR",
          `Failed to initialize private visual staging directory: ${stagingErr instanceof Error ? stagingErr.message : String(stagingErr)}`,
          { cause: stagingErr, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
        );
      }
    }

    this.activeJobId = jobId;
    return new Promise((resolve, reject) => {
      const startedAtMs = Date.now();
      let settled = false;
      let hasSpawnedWatchdog = false;
      let workerSpawnedNotified = false;
      let workerExitNotified = false;
      let observedWorkerPid: number | undefined;
      let observedWorkerExit: ObservedWorkerExit | null = null;
      let workerLaunchFailed = false;
      let supervisorForcedKill = false;
      let callerCancelled = false;
      let deadlineExpired = false;

      let provisionalDocument: SourceDocument | null = null;
      let establishedRenderPlan: WorkerVisualRenderPlan | undefined;
      let establishedRenderPlanBytes = 0;
      let renderPlanCount = 0;
      let visualRenderStarted = false;
      let provisionalManifestJson: string | undefined;
      let resultCount = 0;
      let terminalError: PdfExtractionServiceError | null = null;
      let stagingOwnership: "supervisor" | "handed-off" | "disposed" =
        stagingSession !== undefined ? "supervisor" : "disposed";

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
          pid: info.workerPid,
          watchdogPid: watchdog?.pid,
          code: info.exitCode,
          signal: info.exitSignal,
          forcedKill: info.forcedKill,
        });
      };

      const releaseAdmission = (): void => {
        if (this.activeJobId === jobId) {
          this.activeJobId = null;
          this.cleanupUnconfirmed = false;
        }
      };

      const disposeOwnedFailedStaging = (lateConfirmed: boolean): void => {
        if (!stagingSession || stagingOwnership !== "supervisor") {
          return;
        }
        const cleanupResult = stagingSession.cleanup();
        if (cleanupResult.ok) {
          stagingOwnership = "disposed";
        }
        this.lifecycleObserver?.onStagingCleanup?.({
          jobId,
          stagingDir: stagingSession.stagingDir,
          status: cleanupResult.status,
          lateConfirmed,
          ...(!cleanupResult.ok ? { detail: cleanupResult.detail } : {}),
        });
      };

      const settleSuccess = (result: {
        readonly document: SourceDocument;
        readonly visualOutcome?: {
          readonly visualAssets: readonly ValidatedVisualAsset[];
          readonly rejectedAssets: readonly RejectedStagedVisualAsset[];
          readonly stagingJobDir: string;
          readonly cleanupStaging: () => void;
        };
      }): void => {
        if (settled) {
          return;
        }
        if (result.visualOutcome !== undefined) {
          stagingOwnership = "handed-off";
        }
        settled = true;
        clearAllTimers();
        cleanupListeners();
        resolve(result);
      };

      const settleError = (error: PdfExtractionServiceError): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearAllTimers();
        cleanupListeners();
        if (!this.cleanupUnconfirmed) {
          disposeOwnedFailedStaging(false);
        }
        reject(error);
      };

      const reportUnconfirmedCleanup = (): void => {
        this.cleanupUnconfirmed = true;
        // Deliberately do NOT remove stagingSession while worker cleanup remains unconfirmed.
        settleError(
          terminalError ??
            new PdfExtractionServiceError("INTERNAL_ERROR", UNCONFIRMED_CLEANUP_MESSAGE, {
              extractionReason: "WORKER_OPERATIONAL_FAILURE",
            }),
        );
      };

      const disconnectWatchdog = (): void => {
        if (!watchdog?.connected) {
          return;
        }
        try {
          watchdog.disconnect();
        } catch {
          // The watchdog's independent deadline still applies if disconnect fails.
        }
      };

      const armWatchdogBackstop = (): void => {
        if (settled || watchdogBackstopTimer !== null || !watchdog || isChildTerminated(watchdog)) {
          return;
        }
        watchdogBackstopTimer = setTimeout(() => {
          watchdogBackstopTimer = null;
          disconnectWatchdog();
          reportUnconfirmedCleanup();
        }, WATCHDOG_EXIT_BACKSTOP_MS);
        watchdogBackstopTimer.unref();
      };

      const sendToWatchdog = (message: ParentToWatchdogMessage, onFailure: () => void): void => {
        if (!watchdog?.connected) {
          onFailure();
          return;
        }
        try {
          watchdog.send(message, undefined, undefined, (error) => {
            if (error && watchdog && !isChildTerminated(watchdog)) {
              onFailure();
            }
          });
        } catch {
          onFailure();
        }
      };

      const requestHardTermination = (reason: string): void => {
        if (!watchdog || isChildTerminated(watchdog)) {
          return;
        }
        armWatchdogBackstop();
        if (supervisorForcedKill) {
          return;
        }
        supervisorForcedKill = true;
        try {
          watchdog.stdin?.destroy();
        } catch {
          // Ignore stdin teardown errors
        }
        sendToWatchdog(
          { type: "terminate", jobId, reason, immediateHardKill: true },
          disconnectWatchdog,
        );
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

        sendToWatchdog({ type: "cancel", jobId, reason: "Caller AbortSignal aborted" }, () =>
          requestHardTermination("Failed sending cooperative cancel"),
        );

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
          releaseAdmission();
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
        releaseAdmission();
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
          ...(stagingSession !== undefined
            ? {
                visualRendering: {
                  stagingDir: stagingSession.stagingDir,
                  combineRegions: visualConfig?.combineRegions,
                },
              }
            : {}),
        };

        try {
          sendToWatchdog(startMsg, () => {
            recordErrorOnce(
              new PdfExtractionServiceError(
                "INTERNAL_ERROR",
                "Failed to transmit PDF startup message to the extraction watchdog.",
                { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
              ),
            );
            provisionalDocument = null;
            requestHardTermination("Failed transmitting start payload");
          });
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
          workerLaunchFailed = !workerSpawnedNotified;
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
            forcedKill: msg.forcedKill,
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
          if (msg.stage === "visual-render-started") {
            visualRenderStarted = true;
          }
          visualConfig?.onStage?.(msg.stage);
          this.lifecycleObserver?.onWorkerStage?.({
            jobId,
            pid: observedWorkerPid ?? ownedWatchdog.pid,
            watchdogPid: ownedWatchdog.pid,
            stage: msg.stage,
            ...(msg.pageNumber !== undefined ? { pageNumber: msg.pageNumber } : {}),
          });
          return;
        }

        if (msg.type === "render-plan") {
          if (stagingSession === undefined) {
            recordErrorOnce(
              new PdfExtractionServiceError(
                "INVALID_OUTPUT",
                "Native PDF extraction worker emitted a visual render plan when visual rendering was not requested.",
                { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
              ),
            );
            requestHardTermination("Unexpected visual render plan");
            return;
          }
          renderPlanCount += 1;
          if (renderPlanCount > 1 || resultCount > 0 || visualRenderStarted) {
            establishedRenderPlan = undefined;
            recordErrorOnce(
              new PdfExtractionServiceError(
                "INVALID_OUTPUT",
                "Native PDF extraction worker emitted duplicate or out-of-order visual render plans.",
                { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
              ),
            );
            requestHardTermination("Duplicate or out-of-order visual render plan");
            return;
          }
          const planBytes = Buffer.byteLength(msg.renderPlanJson, "utf8");
          if (planBytes > this.limits.maxWorkerResultBytes) {
            recordErrorOnce(
              new PdfExtractionServiceError(
                "INVALID_OUTPUT",
                `Native PDF extraction worker render plan (${planBytes} bytes) exceeded the ${this.limits.maxWorkerResultBytes}-byte IPC limit.`,
                { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
              ),
            );
            requestHardTermination("Oversized visual render plan");
            return;
          }
          let parsedPlanRaw: unknown;
          try {
            parsedPlanRaw = JSON.parse(msg.renderPlanJson);
          } catch (parseErr) {
            recordErrorOnce(
              new PdfExtractionServiceError(
                "INVALID_OUTPUT",
                "Native PDF extraction worker returned malformed visual render plan JSON.",
                { cause: parseErr, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
              ),
            );
            requestHardTermination("Malformed visual render plan JSON");
            return;
          }
          const validatedPlan = WorkerVisualRenderPlanSchema.safeParse(parsedPlanRaw);
          if (
            !validatedPlan.success ||
            validatedPlan.data.jobId.toLowerCase() !== jobId.toLowerCase()
          ) {
            recordErrorOnce(
              new PdfExtractionServiceError(
                "INVALID_OUTPUT",
                "Native PDF extraction worker returned an invalid visual render plan.",
                {
                  ...(!validatedPlan.success ? { cause: validatedPlan.error } : {}),
                  extractionReason: "WORKER_OPERATIONAL_FAILURE",
                },
              ),
            );
            requestHardTermination("Invalid visual render plan schema");
            return;
          }
          establishedRenderPlan = validatedPlan.data;
          establishedRenderPlanBytes = planBytes;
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
          provisionalManifestJson = undefined;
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

        if (msg.visualManifestJson !== undefined && stagingSession === undefined) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker emitted a visual asset manifest when visual rendering was not requested.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Unexpected visual asset manifest");
          return;
        }

        const payloadBytes =
          establishedRenderPlanBytes +
          Buffer.byteLength(msg.payloadJson, "utf8") +
          (msg.visualManifestJson !== undefined
            ? Buffer.byteLength(msg.visualManifestJson, "utf8")
            : 0);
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
        provisionalManifestJson = msg.visualManifestJson;
        armPostProvisionalExitWatch();
      });

      ownedWatchdog.on("error", (err: Error) => {
        if (!hasSpawnedWatchdog && typeof ownedWatchdog.pid !== "number") {
          releaseAdmission();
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
            "Native PDF extraction watchdog encountered a process error.",
            { cause: err, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
          ),
        );
        provisionalDocument = null;
        requestHardTermination("Watchdog process error");
      });

      ownedWatchdog.once("disconnect", armWatchdogBackstop);

      const finishWatchdogExit = (
        watchdogCode: number | null,
        watchdogSignal: NodeJS.Signals | null,
      ): void => {
        const cleanupConfirmedAfterIpcLoss =
          watchdogSignal === null && watchdogCode === WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS;
        if (observedWorkerExit === null && !workerLaunchFailed && !cleanupConfirmedAfterIpcLoss) {
          reportUnconfirmedCleanup();
          return;
        }
        // OBS-P044-004: Separate staging disposal from promise settlement. When genuine worker
        // termination confirmation arrives after the extraction promise already settled under
        // unconfirmed cleanup, dispose failed-job staging BEFORE restoring admission.
        if (settled) {
          disposeOwnedFailedStaging(true);
          releaseAdmission();
          return;
        }
        // The IPC-loss exit code certifies cleanup but carries no worker status for observers.
        releaseAdmission();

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
          settleError(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              "Native PDF extraction lost watchdog IPC before receiving the worker exit report.",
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

        if (stagingSession === undefined) {
          settleSuccess({ document: provisionalDocument });
          return;
        }

        // 6. Parent-side independent validation of staged visual assets ONLY after clean exit.
        if (establishedRenderPlan === undefined) {
          settleError(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker omitted the required visual render plan.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }

        if (provisionalManifestJson === undefined) {
          settleError(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker omitted the required visual asset manifest.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }

        let parsedManifestRaw: unknown;
        try {
          parsedManifestRaw = JSON.parse(provisionalManifestJson);
        } catch (parseErr) {
          settleError(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native PDF extraction worker returned malformed visual asset manifest JSON.",
              { cause: parseErr, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }

        try {
          const validated = validateAndAttachStagedVisualAssets({
            document: provisionalDocument,
            jobId,
            rawRenderPlan: establishedRenderPlan,
            rawManifest: parsedManifestRaw,
            stagingSession,
            limits: this.limits,
          });
          settleSuccess({
            document: validated.document,
            visualOutcome: {
              visualAssets: validated.visualAssets,
              rejectedAssets: validated.rejectedAssets,
              stagingJobDir: stagingSession.stagingDir,
              cleanupStaging: () => {
                stagingSession.cleanup();
              },
            },
          });
        } catch (validationErr) {
          const serviceErr =
            validationErr instanceof PdfExtractionServiceError
              ? validationErr
              : new PdfExtractionServiceError(
                  "INVALID_OUTPUT",
                  validationErr instanceof Error
                    ? validationErr.message
                    : "Visual asset validation failed unexpectedly.",
                  { cause: validationErr, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
                );
          settleError(serviceErr);
        }
      };

      ownedWatchdog.once("exit", (watchdogCode, watchdogSignal) => {
        // An exit event can precede delivery of buffered IPC. Wait for the channel to drain
        // before failing closed if we still expect an exit report.
        if (
          observedWorkerExit === null &&
          !workerLaunchFailed &&
          ownedWatchdog.connected &&
          watchdogCode !== WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS
        ) {
          ownedWatchdog.once("disconnect", () => finishWatchdogExit(watchdogCode, watchdogSignal));
          return;
        }
        finishWatchdogExit(watchdogCode, watchdogSignal);
      });

      this.lifecycleObserver?.onWatchdogSpawned?.({
        jobId,
        watchdogPid: ownedWatchdog.pid,
        disconnectIpcForTest: disconnectWatchdog,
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
