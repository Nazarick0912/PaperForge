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
import { resolveDefaultPdfWorkerCommand, type WorkerCommandSpec } from "../pdf/supervisor.js";
import { createOwnedVisualStagingSession } from "../pdf/visual-staging.js";
import { readPreparedOfficeVisuals, type PreparedOfficeVisuals } from "./visual-staging.js";
import { WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS } from "../pdf/watchdog-status.js";
import {
  hasOle2CompoundSignature,
  hasZipLocalHeaderSignature,
  isOle2EncryptedOoxmlPackage,
  resolveNativeOfficeLimits,
  type NativeOfficeExtractionLimitOverrides,
  type NativeOfficeExtractionLimits,
} from "./limits.js";
import {
  OfficeWorkerToParentMessageSchema,
  type OfficeWorkerToParentMessage,
  type ParentToOfficeWatchdogMessage,
} from "./types.js";

export interface NativeOfficeExtractorOptions {
  readonly limits?: NativeOfficeExtractionLimitOverrides;
  /** Optional custom extraction worker command override for supervision tests. */
  readonly workerCommand?: WorkerCommandSpec;
  readonly lifecycleObserver?: {
    readonly onWatchdogSpawned?: (info: {
      readonly jobId: string;
      readonly watchdogPid?: number;
    }) => void;
    readonly onWorkerSpawned?: (info: {
      readonly jobId: string;
      readonly pid?: number;
      readonly watchdogPid?: number;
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
 * Resolves the inner native Office extraction worker command (`office/worker-entry`)
 * for both TypeScript development/test execution (via `--import tsx`) and compiled
 * JavaScript production execution (`node dist/.../office/worker-entry.js`).
 */
export function resolveInnerOfficeWorkerCommand(): WorkerCommandSpec {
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

function buildSanitizedOfficeWatchdogEnv(
  jobId: string,
  limits: NativeOfficeExtractionLimits,
  innerWorkerCommand: WorkerCommandSpec,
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
  cleanEnv.PAPERFORGE_PDF_INNER_WORKER_CMD = JSON.stringify(innerWorkerCommand);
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
  "Native Office extraction is unavailable because prior worker cleanup could not be confirmed.";

/**
 * Externally supervised native Office extractor (DOCX in PF-04.5-B; PPTX added in PF-04.5-C)
 * implementing `DocumentExtractor`.
 *
 * Reuses PaperForge's pure-JS parent-loss watchdog (`pdf/watchdog-entry`) so Office archive and
 * XML parsing share the exact same OS-level `SIGKILL` deadline, credential-stripped child env,
 * cooperative cancellation, and provisional-result-until-confirmed-exit guarantees.
 */
export class SupervisedNativeOfficeExtractor implements DocumentExtractor {
  private readonly limits: NativeOfficeExtractionLimits;
  private readonly workerCommand?: WorkerCommandSpec;
  private readonly lifecycleObserver?: NativeOfficeExtractorOptions["lifecycleObserver"];
  private activeJobId: string | null = null;
  private cleanupUnconfirmed = false;

  constructor(options: NativeOfficeExtractorOptions = {}) {
    this.limits = resolveNativeOfficeLimits(options.limits);
    this.workerCommand = options.workerCommand;
    this.lifecycleObserver = options.lifecycleObserver;
  }

  get active(): boolean {
    return this.activeJobId !== null || this.cleanupUnconfirmed;
  }

  async extract(
    input: DocumentExtractionInput,
    options?: ServiceCallOptions,
  ): Promise<SourceDocument> {
    return (await this.runExtraction(input, options)).document;
  }

  prepareWithVisualAssets(
    input: DocumentExtractionInput,
    options: ServiceCallOptions & { readonly stagingRootDir: string },
  ): Promise<PreparedOfficeVisuals> {
    return this.runExtraction(input, options, options.stagingRootDir);
  }

  private async runExtraction(
    input: DocumentExtractionInput,
    options?: ServiceCallOptions,
    stagingRootDir?: string,
  ): Promise<PreparedOfficeVisuals> {
    if (input.format !== "docx" && input.format !== "pptx") {
      throw new PdfExtractionServiceError(
        "UNSUPPORTED_FORMAT",
        `Native Office extractor only supports "docx" and "pptx" (received "${String(input.format)}").`,
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }
    const officeFormat = input.format;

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
      throw new PdfExtractionServiceError("INVALID_INPUT", "Office input is empty (0 bytes).", {
        extractionReason: "INPUT_VALIDATION_FAILED",
      });
    }

    if (input.content.byteLength > this.limits.maxInputFileBytes) {
      throw new PdfExtractionServiceError(
        "INVALID_INPUT",
        `Office input size (${input.content.byteLength} bytes) exceeds the ${this.limits.maxInputFileBytes}-byte limit.`,
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }

    if (hasOle2CompoundSignature(input.content)) {
      const encrypted = isOle2EncryptedOoxmlPackage(input.content);
      throw new PdfExtractionServiceError(
        "INVALID_INPUT",
        encrypted
          ? "Password-protected or encrypted Office document detected; encrypted packages cannot be extracted."
          : "Legacy binary Office container (OLE2 .doc/.ppt) detected; upload a modern .docx/.pptx file or export to PDF.",
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }

    if (!hasZipLocalHeaderSignature(input.content)) {
      throw new PdfExtractionServiceError(
        "INVALID_INPUT",
        "Input bytes do not carry a valid ZIP/OOXML file signature.",
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }

    if (options?.signal?.aborted) {
      throw new PdfExtractionServiceError(
        "CANCELLED",
        "Native Office extraction was cancelled before startup.",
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
        "A native Office extraction worker is already active; overlapping workers are not permitted.",
        { retryable: true, extractionReason: "WORKER_BUSY" },
      );
    }

    const jobId = randomUUID();
    const watchdogCmd = resolveDefaultPdfWorkerCommand();
    const innerCmd = this.workerCommand ?? resolveInnerOfficeWorkerCommand();

    for (const [label, cmd] of [
      ["watchdog", watchdogCmd],
      ["worker", innerCmd],
    ] as const) {
      const entryCandidate = cmd.args[cmd.args.length - 1];
      if (entryCandidate && path.isAbsolute(entryCandidate) && !existsSync(entryCandidate)) {
        throw new PdfExtractionServiceError(
          "INTERNAL_ERROR",
          `Native Office ${label} entry file does not exist: ${entryCandidate}`,
          { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
        );
      }
    }

    const staging =
      stagingRootDir === undefined
        ? undefined
        : createOwnedVisualStagingSession(stagingRootDir, jobId);
    this.activeJobId = jobId;
    return new Promise<PreparedOfficeVisuals>((resolve, reject) => {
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
      let resultCount = 0;
      let terminalError: PdfExtractionServiceError | null = null;
      let diagnosticOutput = "";

      let watchdog: ChildProcess | null = null;
      let forceKillTimer: NodeJS.Timeout | null = null;
      let postProvisionalKillTimer: NodeJS.Timeout | null = null;
      let watchdogBackstopTimer: NodeJS.Timeout | null = null;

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

      const formatDiagnosticSuffix = (): string => {
        const trimmed = diagnosticOutput.trim();
        return trimmed.length > 0 ? ` Worker diagnostic: ${trimmed}` : "";
      };

      const buildFailureError = (
        watchdogCode: number | null,
        watchdogSignal: NodeJS.Signals | null,
      ): PdfExtractionServiceError => {
        if (callerCancelled) {
          return new PdfExtractionServiceError(
            "CANCELLED",
            "Native Office extraction was cancelled.",
            { extractionReason: "CALLER_CANCELLED" },
          );
        }
        if (deadlineExpired) {
          return new PdfExtractionServiceError(
            "PROVIDER_UNAVAILABLE",
            `Native Office extraction exceeded the ${this.limits.nativeExtractionDeadlineMs}ms hard deadline and was terminated.`,
            { retryable: true, extractionReason: "EXTRACTION_DEADLINE_EXCEEDED" },
          );
        }
        if (terminalError !== null) {
          return terminalError;
        }
        if (observedWorkerExit !== null) {
          const exitDesc =
            observedWorkerExit.exitSignal !== null
              ? `signal ${observedWorkerExit.exitSignal}`
              : `exit code ${String(observedWorkerExit.exitCode)}`;
          return new PdfExtractionServiceError(
            "INTERNAL_ERROR",
            `Native Office extraction worker terminated unexpectedly (${exitDesc}).${formatDiagnosticSuffix()}`,
            { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
          );
        }
        const wdDesc =
          watchdogSignal !== null
            ? `signal ${watchdogSignal}`
            : `exit code ${String(watchdogCode)}`;
        return new PdfExtractionServiceError(
          "INTERNAL_ERROR",
          `Native Office watchdog terminated unexpectedly (${wdDesc}).${formatDiagnosticSuffix()}`,
          { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
        );
      };

      const settleOnce = (outcome: {
        readonly ok: boolean;
        readonly prepared?: PreparedOfficeVisuals;
        readonly error?: PdfExtractionServiceError;
        readonly releaseActiveSlot: boolean;
      }): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearAllTimers();
        cleanupListeners();
        if (outcome.releaseActiveSlot) {
          if (this.activeJobId === jobId) this.activeJobId = null;
          try {
            if (staging && !staging.cleanup().ok) throw new Error("Staging cleanup failed.");
          } catch {
            reject(
              new PdfExtractionServiceError(
                "INTERNAL_ERROR",
                "Office visual staging could not be safely removed.",
                { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
              ),
            );
            return;
          }
        }
        if (outcome.ok && outcome.prepared) {
          resolve(outcome.prepared);
        } else {
          reject(
            outcome.error ??
              new PdfExtractionServiceError("INTERNAL_ERROR", "Native Office extraction failed.", {
                extractionReason: "WORKER_OPERATIONAL_FAILURE",
              }),
          );
        }
      };

      const sendToWatchdog = (message: ParentToOfficeWatchdogMessage): boolean => {
        if (!watchdog || !watchdog.connected || isChildTerminated(watchdog)) {
          return false;
        }
        try {
          watchdog.send(message);
          return true;
        } catch {
          return false;
        }
      };

      const requestHardTermination = (reason: string): void => {
        supervisorForcedKill = true;
        try {
          watchdog?.stdin?.destroy();
        } catch {
          // Ignore stdin teardown errors
        }

        const sent = sendToWatchdog({
          type: "terminate",
          jobId,
          reason,
          immediateHardKill: true,
        });

        if (!sent && watchdog && !isChildTerminated(watchdog)) {
          try {
            watchdog.kill("SIGKILL");
          } catch {
            // Ignore ESRCH
          }
        }

        if (watchdogBackstopTimer === null && watchdog && !isChildTerminated(watchdog)) {
          watchdogBackstopTimer = setTimeout(() => {
            watchdogBackstopTimer = null;
            if (watchdog && !isChildTerminated(watchdog)) {
              try {
                watchdog.kill("SIGKILL");
              } catch {
                // Ignore ESRCH
              }
            }
          }, WATCHDOG_EXIT_BACKSTOP_MS);
          watchdogBackstopTimer.unref();
        }
      };

      const requestCooperativeCancellation = (reason: string): void => {
        try {
          watchdog?.stdin?.destroy();
        } catch {
          // Ignore stdin teardown errors
        }

        const sent = sendToWatchdog({ type: "cancel", jobId, reason });
        if (!sent) {
          requestHardTermination(reason);
          return;
        }

        if (forceKillTimer === null) {
          const elapsed = Date.now() - startedAtMs;
          const remainingDeadline = Math.max(0, this.limits.nativeExtractionDeadlineMs - elapsed);
          const waitMs = Math.min(this.limits.cooperativeShutdownGraceMs, remainingDeadline);
          if (waitMs <= 0) {
            requestHardTermination(reason);
          } else {
            forceKillTimer = setTimeout(() => {
              forceKillTimer = null;
              requestHardTermination(reason);
            }, waitMs);
            forceKillTimer.unref();
          }
        }
      };

      const onCallerAbort = (): void => {
        if (settled || callerCancelled) {
          return;
        }
        callerCancelled = true;
        recordErrorOnce(
          new PdfExtractionServiceError("CANCELLED", "Native Office extraction was cancelled.", {
            extractionReason: "CALLER_CANCELLED",
          }),
        );
        requestCooperativeCancellation("Caller AbortSignal aborted");
      };

      const deadlineTimer = setTimeout(() => {
        if (settled || deadlineExpired) {
          return;
        }
        deadlineExpired = true;
        recordErrorOnce(
          new PdfExtractionServiceError(
            "PROVIDER_UNAVAILABLE",
            `Native Office extraction exceeded the ${this.limits.nativeExtractionDeadlineMs}ms hard deadline and was terminated.`,
            { retryable: true, extractionReason: "EXTRACTION_DEADLINE_EXCEEDED" },
          ),
        );
        requestHardTermination("Native extraction deadline exceeded");
      }, this.limits.nativeExtractionDeadlineMs);
      deadlineTimer.unref();

      if (options?.signal) {
        options.signal.addEventListener("abort", onCallerAbort, { once: true });
      }

      try {
        watchdog = spawn(watchdogCmd.command, [...watchdogCmd.args], {
          stdio: ["pipe", "pipe", "pipe", "ipc"],
          env: buildSanitizedOfficeWatchdogEnv(jobId, this.limits, innerCmd),
          windowsHide: true,
        });
      } catch (spawnError) {
        settleOnce({
          ok: false,
          error: new PdfExtractionServiceError(
            "INTERNAL_ERROR",
            `Failed to spawn native Office watchdog: ${spawnError instanceof Error ? spawnError.message : String(spawnError)}`,
            { cause: spawnError, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
          ),
          releaseActiveSlot: true,
        });
        return;
      }

      const spawnedWatchdog = watchdog;

      spawnedWatchdog.once("spawn", () => {
        hasSpawnedWatchdog = true;
        this.lifecycleObserver?.onWatchdogSpawned?.({
          jobId,
          watchdogPid: spawnedWatchdog.pid,
        });
      });

      spawnedWatchdog.stdin?.on("error", () => {});

      spawnedWatchdog.stdout?.on("data", (chunk: Buffer) => {
        diagnosticOutput = appendBoundedDiagnostic(
          diagnosticOutput,
          chunk,
          this.limits.maxWorkerDiagnosticBytes,
        );
      });

      spawnedWatchdog.stderr?.on("data", (chunk: Buffer) => {
        diagnosticOutput = appendBoundedDiagnostic(
          diagnosticOutput,
          chunk,
          this.limits.maxWorkerDiagnosticBytes,
        );
      });

      const notifyWorkerExitOnce = (exitInfo: ObservedWorkerExit): void => {
        if (workerExitNotified) {
          return;
        }
        workerExitNotified = true;
        this.lifecycleObserver?.onWorkerExited?.({
          jobId,
          pid: exitInfo.workerPid ?? observedWorkerPid,
          watchdogPid: spawnedWatchdog.pid,
          code: exitInfo.exitCode,
          signal: exitInfo.exitSignal,
          forcedKill: exitInfo.forcedKill || supervisorForcedKill,
        });
      };

      const startPayloadStreaming = (): void => {
        if (callerCancelled || deadlineExpired || settled) {
          return;
        }
        const sent = sendToWatchdog({
          type: "start",
          jobId,
          fileName: input.fileName,
          format: officeFormat,
          expectedByteLength: input.content.byteLength,
          limits: this.limits,
          ...(staging ? { visualStagingDir: staging.stagingDir } : {}),
        });
        if (!sent) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              "Failed to send start command to Office extraction watchdog.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Failed to send start message");
          return;
        }

        const stdin = spawnedWatchdog.stdin;
        if (!stdin || stdin.destroyed) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              "Office watchdog stdin stream was unavailable.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Watchdog stdin unavailable");
          return;
        }
        stdin.end(
          Buffer.from(input.content.buffer, input.content.byteOffset, input.content.byteLength),
        );
      };

      spawnedWatchdog.on("message", (rawMessage: unknown) => {
        if (settled) {
          return;
        }

        const parsed = OfficeWorkerToParentMessageSchema.safeParse(rawMessage);
        if (!parsed.success) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native Office worker emitted an invalid IPC message.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Invalid IPC message from worker");
          return;
        }

        const message: OfficeWorkerToParentMessage = parsed.data;
        if (message.jobId !== jobId) {
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native Office worker jobId mismatch.",
              {
                extractionReason: "WORKER_OPERATIONAL_FAILURE",
              },
            ),
          );
          requestHardTermination("Worker jobId mismatch");
          return;
        }

        if (message.type === "watchdog-worker-spawned") {
          observedWorkerPid = message.workerPid;
          if (!workerSpawnedNotified) {
            workerSpawnedNotified = true;
            this.lifecycleObserver?.onWorkerSpawned?.({
              jobId,
              pid: observedWorkerPid,
              watchdogPid: spawnedWatchdog.pid,
            });
          }
          return;
        }

        if (message.type === "watchdog-spawn-error") {
          workerLaunchFailed = true;
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              `Failed to spawn native Office extraction worker: ${message.message}`,
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          return;
        }

        if (message.type === "watchdog-worker-exited") {
          observedWorkerExit = {
            workerPid: message.workerPid,
            exitCode: message.exitCode,
            exitSignal: message.exitSignal as NodeJS.Signals | null,
            forcedKill: message.forcedKill,
          };
          notifyWorkerExitOnce(observedWorkerExit);
          return;
        }

        if (message.type === "ready") {
          startPayloadStreaming();
          return;
        }

        if (message.type === "error") {
          const reason: PdfExtractionFailureReason =
            message.code === "CANCELLED"
              ? "CALLER_CANCELLED"
              : message.code === "INVALID_INPUT" || message.code === "UNSUPPORTED_FORMAT"
                ? "INPUT_VALIDATION_FAILED"
                : "WORKER_OPERATIONAL_FAILURE";
          recordErrorOnce(
            new PdfExtractionServiceError(message.code, message.message, {
              retryable: message.retryable,
              extractionReason: reason,
            }),
          );
          return;
        }

        // Provisional `"result"` — never resolve until clean OS exit of BOTH worker and watchdog is confirmed.
        resultCount += 1;
        if (resultCount > 1) {
          provisionalDocument = null;
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              "Native Office worker emitted multiple result payloads.",
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Duplicate result message");
          return;
        }

        const payloadBytes = Buffer.byteLength(message.payloadJson, "utf8");
        if (payloadBytes > this.limits.maxWorkerResultBytes) {
          provisionalDocument = null;
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              `Native Office worker result payload (${payloadBytes} bytes) exceeded the ${this.limits.maxWorkerResultBytes}-byte limit.`,
              { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Oversized result payload");
          return;
        }

        try {
          const parsedJson: unknown = JSON.parse(message.payloadJson);
          const validated = SourceDocumentSchema.parse(parsedJson);
          if (validated.format !== input.format) {
            throw new Error(
              `Worker returned format "${validated.format}" for "${input.format}" input.`,
            );
          }
          if (!staging && validated.ingestion?.visualAssets.length) {
            throw new Error("Native Office worker returned assets without visual preparation.");
          }
          provisionalDocument = validated;
        } catch (validationErr) {
          provisionalDocument = null;
          recordErrorOnce(
            new PdfExtractionServiceError(
              "INVALID_OUTPUT",
              `Native Office worker returned an invalid SourceDocument: ${validationErr instanceof Error ? validationErr.message : String(validationErr)}`,
              { cause: validationErr, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
          );
          requestHardTermination("Invalid SourceDocument payload");
          return;
        }

        if (postProvisionalKillTimer === null) {
          const elapsed = Date.now() - startedAtMs;
          const remaining = Math.max(0, this.limits.nativeExtractionDeadlineMs - elapsed);
          const waitMs = Math.min(
            this.limits.cooperativeShutdownGraceMs + WATCHDOG_EXIT_BACKSTOP_MS,
            remaining,
          );
          postProvisionalKillTimer = setTimeout(() => {
            postProvisionalKillTimer = null;
            requestHardTermination("Worker failed to exit cleanly after emitting result");
          }, waitMs);
          postProvisionalKillTimer.unref();
        }
      });

      spawnedWatchdog.once("error", (err: Error) => {
        if (!hasSpawnedWatchdog && typeof spawnedWatchdog.pid !== "number") {
          settleOnce({
            ok: false,
            error: new PdfExtractionServiceError(
              "INTERNAL_ERROR",
              `Failed to spawn native Office watchdog: ${err.message}`,
              { cause: err, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
            ),
            releaseActiveSlot: true,
          });
          return;
        }
        recordErrorOnce(
          new PdfExtractionServiceError(
            "INTERNAL_ERROR",
            `Native Office watchdog process error: ${err.message}`,
            { cause: err, extractionReason: "WORKER_OPERATIONAL_FAILURE" },
          ),
        );
        requestHardTermination("Watchdog process error");
      });

      // OS exit can precede delivery of the watchdog's buffered worker-exit report.
      // ChildProcess close follows process exit and closure of the watchdog's IPC and stdio.
      spawnedWatchdog.once("close", (watchdogCode, watchdogSignal) => {
        if (settled) return; // A failed spawn can emit close after the error has settled it.

        const cleanupConfirmed =
          workerLaunchFailed ||
          observedWorkerExit !== null ||
          watchdogCode === WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS;

        if (!cleanupConfirmed) {
          this.cleanupUnconfirmed = true;
          recordErrorOnce(
            new PdfExtractionServiceError("PROVIDER_UNAVAILABLE", UNCONFIRMED_CLEANUP_MESSAGE, {
              extractionReason: "WORKER_OPERATIONAL_FAILURE",
            }),
          );
        }

        const workerCleanExit =
          observedWorkerExit !== null &&
          observedWorkerExit.exitCode === 0 &&
          observedWorkerExit.exitSignal === null &&
          !observedWorkerExit.forcedKill;

        const watchdogCleanExit = watchdogCode === 0 && watchdogSignal === null;

        if (
          !callerCancelled &&
          !deadlineExpired &&
          !supervisorForcedKill &&
          terminalError === null &&
          provisionalDocument !== null &&
          resultCount === 1 &&
          workerCleanExit &&
          watchdogCleanExit
        ) {
          let prepared: PreparedOfficeVisuals;
          try {
            prepared = staging
              ? readPreparedOfficeVisuals(
                  provisionalDocument,
                  staging,
                  this.limits.maxStagedVisualAssetsPerDocument,
                )
              : { document: provisionalDocument, visualAssets: [], targets: [] };
          } catch {
            settleOnce({
              ok: false,
              error: new PdfExtractionServiceError(
                "INVALID_OUTPUT",
                "Office visual staging failed parent verification.",
                { extractionReason: "WORKER_OPERATIONAL_FAILURE" },
              ),
              releaseActiveSlot: cleanupConfirmed,
            });
            return;
          }
          settleOnce({ ok: true, prepared, releaseActiveSlot: cleanupConfirmed });
          return;
        }

        settleOnce({
          ok: false,
          error: buildFailureError(watchdogCode, watchdogSignal),
          releaseActiveSlot: cleanupConfirmed,
        });
      });
    });
  }
}

export function createNativeOfficeDocumentExtractor(
  options?: NativeOfficeExtractorOptions,
): SupervisedNativeOfficeExtractor {
  return new SupervisedNativeOfficeExtractor(options);
}
