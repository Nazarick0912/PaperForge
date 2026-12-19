import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS } from "./watchdog-status.js";

interface InnerWorkerCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
}

const HARD_MAX_IPC_MESSAGE_BYTES = 32 * 1024 * 1024;
const DEFAULT_DEADLINE_MS = 60_000;
const DEFAULT_GRACE_MS = 750;
const DEFAULT_MAX_DIAG_BYTES = 16 * 1024;
const DEFAULT_MAX_INPUT_BYTES = 25 * 1024 * 1024;

function resolveInnerWorkerCommand(): InnerWorkerCommandSpec {
  const overrideRaw = process.env.PAPERFORGE_PDF_INNER_WORKER_CMD;
  if (overrideRaw) {
    const parsed: unknown = JSON.parse(overrideRaw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { command?: unknown }).command === "string" &&
      Array.isArray((parsed as { args?: unknown }).args) &&
      (parsed as { args: unknown[] }).args.every((arg) => typeof arg === "string")
    ) {
      return {
        command: (parsed as { command: string }).command,
        args: (parsed as { args: string[] }).args,
      };
    }
    throw new Error("Invalid PAPERFORGE_PDF_INNER_WORKER_CMD configuration.");
  }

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

function isSensitiveCredentialEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  return (
    upper === "GEMINI_API_KEY" ||
    upper === "GOOGLE_API_KEY" ||
    upper === "GOOGLE_APPLICATION_CREDENTIALS" ||
    upper.startsWith("GOOGLE_GENAI_") ||
    upper.startsWith("GOOGLE_GEMINI_") ||
    upper.startsWith("GOOGLE_VERTEX_") ||
    upper.startsWith("GOOGLE_CLOUD_") ||
    upper.startsWith("PAPERFORGE_GEMINI_") ||
    upper.startsWith("PAPERFORGE_VISION_")
  );
}

function buildSanitizedInnerWorkerEnv(jobId: string): NodeJS.ProcessEnv {
  const cleanEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      key.startsWith("NODE_CHANNEL_") ||
      key === "PAPERFORGE_PDF_INNER_WORKER_CMD" ||
      key === "PAPERFORGE_PDF_DEADLINE_MS" ||
      key === "PAPERFORGE_PDF_GRACE_MS" ||
      isSensitiveCredentialEnvKey(key)
    ) {
      continue;
    }
    cleanEnv[key] = value;
  }
  cleanEnv.PAPERFORGE_PDF_WORKER_JOB_ID = jobId;
  return cleanEnv;
}

function isChildTerminated(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function forceKillOwnedChild(child: ChildProcess | null): void {
  if (!child || isChildTerminated(child)) {
    return;
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Ignore ESRCH / already-exited errors on owned child handle
  }
}

// Call only after owned-worker exit or a confirmed spawn failure.
function reportCleanupAndExit(message: unknown): void {
  const ipcLossCode = WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS;
  if (typeof process.send !== "function" || !process.connected) {
    process.exit(ipcLossCode);
    return;
  }

  let exited = false;
  const finish = (code: number): void => {
    if (exited) {
      return;
    }
    exited = true;
    process.exit(code);
  };

  const flushTimer = setTimeout(finish, 250, ipcLossCode);
  flushTimer.unref();

  try {
    process.send(message, undefined, undefined, (error) => {
      clearTimeout(flushTimer);
      finish(error || !process.connected ? ipcLossCode : 0);
    });
  } catch {
    clearTimeout(flushTimer);
    finish(ipcLossCode);
  }
}

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Pure-JS, zero-native-addon process-lifetime watchdog (`OBS-P043-005`).
 *
 * Why this process exists:
 * `worker-entry` executes synchronous native Skia operations inside `@napi-rs/canvas` that can
 * block its JavaScript event loop. If the owning API parent process crashes/terminates abruptly
 * (`SIGKILL` / `TerminateProcess`) or its IPC channel disconnects during native execution, a JS
 * `disconnect` listener inside `worker-entry` cannot run. Because `watchdog-entry` never loads
 * PDF.js or Canvas, its event loop stays continuously responsive, detects parent IPC loss or
 * deadline expiry immediately, `SIGKILL`s its owned `worker-entry` child handle, awaits confirmed
 * OS exit of `worker-entry`, and only then terminates.
 */
function runWatchdog(): void {
  const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
  if (!jobId || typeof process.send !== "function" || !process.connected) {
    process.exit(1);
    return;
  }

  // Pause stdin until the parent delivers `start` with byte limits.
  process.stdin.pause();
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});

  const startedAtMs = Date.now();
  let deadlineMs = parsePositiveIntEnv(process.env.PAPERFORGE_PDF_DEADLINE_MS, DEFAULT_DEADLINE_MS);
  let graceMs = parsePositiveIntEnv(process.env.PAPERFORGE_PDF_GRACE_MS, DEFAULT_GRACE_MS);
  let maxDiagBytes = DEFAULT_MAX_DIAG_BYTES;
  let maxRelayBytes = DEFAULT_MAX_INPUT_BYTES + 1024;

  let parentDisconnected = false;
  let workerForcedKill = false;
  let workerSpawned = false;
  let workerExited = false;
  let shuttingDown = false;
  let startForwarded = false;
  let innerWorker: ChildProcess | null = null;
  let forceKillTimer: NodeJS.Timeout | null = null;
  let postOutcomeTimer: NodeJS.Timeout | null = null;

  const clearTimers = (): void => {
    clearTimeout(backupDeadlineTimer);
    clearInterval(parentConnectPoll);
    if (forceKillTimer !== null) {
      clearTimeout(forceKillTimer);
      forceKillTimer = null;
    }
    if (postOutcomeTimer !== null) {
      clearTimeout(postOutcomeTimer);
      postOutcomeTimer = null;
    }
  };

  const hardKillWorkerNow = (): void => {
    if (!innerWorker || isChildTerminated(innerWorker)) {
      return;
    }
    workerForcedKill = true;
    try {
      innerWorker.stdin?.destroy();
    } catch {
      // Ignore stdin teardown errors
    }
    forceKillOwnedChild(innerWorker);
  };

  const handleParentLoss = (): void => {
    if (parentDisconnected) {
      return;
    }
    parentDisconnected = true;
    try {
      process.stdin.destroy();
    } catch {
      // Ignore stdin destroy errors
    }

    if (!innerWorker) {
      clearTimers();
      process.exit(WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS);
      return;
    }

    if (workerExited) {
      clearTimers();
      process.exit(WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS);
      return;
    }

    hardKillWorkerNow();
  };

  // Register parent-loss & signal handlers BEFORE resolving or spawning the extraction worker.
  process.on("disconnect", handleParentLoss);
  process.on("SIGTERM", () => {
    hardKillWorkerNow();
  });
  process.on("SIGINT", () => {
    hardKillWorkerNow();
  });

  const parentConnectPoll = setInterval(() => {
    if (!process.connected) {
      handleParentLoss();
    }
  }, 100);
  parentConnectPoll.unref();

  // Independent watchdog deadline backstop (+250ms behind supervisor's primary timer).
  let backupDeadlineTimer = setTimeout(() => {
    hardKillWorkerNow();
  }, deadlineMs + 250);
  backupDeadlineTimer.unref();

  let workerCmd: InnerWorkerCommandSpec;
  try {
    workerCmd = resolveInnerWorkerCommand();
    const entryCandidate = workerCmd.args[workerCmd.args.length - 1];
    if (entryCandidate && path.isAbsolute(entryCandidate) && !existsSync(entryCandidate)) {
      throw new Error(`Extraction worker entry file does not exist: ${entryCandidate}`);
    }
  } catch (resolveErr) {
    clearTimers();
    reportCleanupAndExit({
      type: "watchdog-spawn-error",
      jobId,
      message: resolveErr instanceof Error ? resolveErr.message : String(resolveErr),
    });
    return;
  }

  if (parentDisconnected || !process.connected) {
    clearTimers();
    process.exit(WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS);
    return;
  }

  try {
    // Fresh ["pipe", "pipe", "pipe", "ipc"] ensures ZERO parent IPC/stdio handles leak into worker.
    innerWorker = spawn(workerCmd.command, [...workerCmd.args], {
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      env: buildSanitizedInnerWorkerEnv(jobId),
      windowsHide: true,
    });
  } catch (spawnErr) {
    clearTimers();
    reportCleanupAndExit({
      type: "watchdog-spawn-error",
      jobId,
      message: spawnErr instanceof Error ? spawnErr.message : String(spawnErr),
    });
    return;
  }

  const ownedWorker = innerWorker;
  workerSpawned = typeof ownedWorker.pid === "number";

  ownedWorker.once("spawn", () => {
    workerSpawned = true;
    if (parentDisconnected || !process.connected) {
      hardKillWorkerNow();
      return;
    }
    relayToParent({ type: "watchdog-worker-spawned", jobId, workerPid: ownedWorker.pid });
  });

  ownedWorker.stdin?.on("error", () => {});

  let forwardedDiagBytes = 0;
  const forwardDiagnosticChunk = (target: NodeJS.WriteStream, chunk: Buffer): void => {
    if (forwardedDiagBytes >= maxDiagBytes || parentDisconnected) {
      return;
    }
    const remaining = maxDiagBytes - forwardedDiagBytes;
    const slice = chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining);
    forwardedDiagBytes += slice.byteLength;
    try {
      target.write(slice);
    } catch {
      // Ignore diagnostic pipe write errors
    }
  };

  ownedWorker.stdout?.on("data", (chunk: Buffer) => {
    forwardDiagnosticChunk(process.stdout, chunk);
  });
  ownedWorker.stderr?.on("data", (chunk: Buffer) => {
    forwardDiagnosticChunk(process.stderr, chunk);
  });

  const armPostOutcomeKill = (): void => {
    if (postOutcomeTimer !== null || workerExited || isChildTerminated(ownedWorker)) {
      return;
    }
    const elapsed = Date.now() - startedAtMs;
    const remainingDeadline = Math.max(0, deadlineMs - elapsed);
    const waitMs = Math.min(graceMs, remainingDeadline);
    if (waitMs <= 0) {
      hardKillWorkerNow();
      return;
    }
    postOutcomeTimer = setTimeout(() => {
      postOutcomeTimer = null;
      hardKillWorkerNow();
    }, waitMs);
    postOutcomeTimer.unref();
  };

  function relayToParent(message: object): void {
    try {
      process.send?.(message, undefined, undefined, (error) => {
        if (error) handleParentLoss();
      });
    } catch {
      handleParentLoss();
    }
  }

  ownedWorker.on("message", (rawMessage: unknown) => {
    if (parentDisconnected || !process.connected || typeof process.send !== "function") {
      hardKillWorkerNow();
      return;
    }

    // Only this watchdog can attest to launch and cleanup of its owned worker.
    if (
      typeof rawMessage === "object" &&
      rawMessage !== null &&
      "type" in rawMessage &&
      typeof rawMessage.type === "string" &&
      rawMessage.type.startsWith("watchdog-")
    ) {
      hardKillWorkerNow();
      return;
    }

    let serializedSize: number;
    try {
      serializedSize = Buffer.byteLength(JSON.stringify(rawMessage), "utf8");
    } catch {
      hardKillWorkerNow();
      return;
    }

    if (serializedSize > HARD_MAX_IPC_MESSAGE_BYTES) {
      relayToParent({
        type: "error",
        jobId,
        code: "INVALID_OUTPUT",
        message: `Worker IPC message (${serializedSize} bytes) exceeded hard safety cap.`,
        retryable: false,
      });
      hardKillWorkerNow();
      return;
    }

    relayToParent(rawMessage as object);

    if (
      typeof rawMessage === "object" &&
      rawMessage !== null &&
      ((rawMessage as { type?: unknown }).type === "result" ||
        (rawMessage as { type?: unknown }).type === "error")
    ) {
      armPostOutcomeKill();
    }
  });

  ownedWorker.on("error", (err: Error) => {
    if (!workerSpawned && typeof ownedWorker.pid !== "number") {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      workerExited = true;
      clearTimers();
      reportCleanupAndExit({
        type: "watchdog-spawn-error",
        jobId,
        message: err.message,
      });
      return;
    }
    hardKillWorkerNow();
  });

  ownedWorker.once("exit", (exitCode, exitSignal) => {
    workerExited = true;
    clearTimers();

    try {
      process.stdin.destroy();
    } catch {
      // Ignore stdin destroy errors
    }

    if (parentDisconnected || !process.connected) {
      process.exit(WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS);
      return;
    }

    let finalized = false;
    const finishExitReport = (): void => {
      if (finalized || shuttingDown) {
        return;
      }
      finalized = true;
      shuttingDown = true;
      try {
        ownedWorker.stdout?.destroy();
        ownedWorker.stderr?.destroy();
      } catch {
        // Ignore stream destroy errors
      }

      reportCleanupAndExit({
        type: "watchdog-worker-exited",
        jobId,
        ...(typeof ownedWorker.pid === "number" ? { workerPid: ownedWorker.pid } : {}),
        exitCode,
        exitSignal,
        forcedKill: workerForcedKill,
      });
    };

    // Allow up to 40ms for worker stdout/stderr pipes to flush final diagnostic bytes before exit.
    const drainTimer = setTimeout(finishExitReport, 40);
    drainTimer.unref();
    ownedWorker.once("close", () => {
      clearTimeout(drainTimer);
      finishExitReport();
    });
  });

  // Immediately check whether parent disconnected during spawn setup.
  if (parentDisconnected || !process.connected) {
    hardKillWorkerNow();
    return;
  }

  process.on("message", (raw: unknown) => {
    if (typeof raw !== "object" || raw === null) {
      hardKillWorkerNow();
      return;
    }
    const msg = raw as {
      type?: unknown;
      jobId?: unknown;
      immediateHardKill?: unknown;
      expectedByteLength?: unknown;
      limits?: {
        nativeExtractionDeadlineMs?: unknown;
        cooperativeShutdownGraceMs?: unknown;
        maxWorkerDiagnosticBytes?: unknown;
        maxInputFileBytes?: unknown;
      };
    };

    if (msg.jobId !== jobId) {
      hardKillWorkerNow();
      return;
    }

    if (msg.type === "terminate") {
      if (msg.immediateHardKill === true) {
        hardKillWorkerNow();
      } else {
        if (ownedWorker.connected) {
          try {
            ownedWorker.send({ type: "cancel", jobId, reason: "Supervisor requested termination" });
          } catch {
            // Fall through to grace timer
          }
        }
        if (forceKillTimer === null) {
          forceKillTimer = setTimeout(() => {
            forceKillTimer = null;
            hardKillWorkerNow();
          }, graceMs);
          forceKillTimer.unref();
        }
      }
      return;
    }

    if (msg.type === "cancel") {
      try {
        process.stdin.destroy();
        ownedWorker.stdin?.destroy();
      } catch {
        // Ignore stdin teardown errors
      }
      if (ownedWorker.connected) {
        try {
          ownedWorker.send(raw);
        } catch {
          hardKillWorkerNow();
          return;
        }
      }
      if (forceKillTimer === null) {
        const elapsed = Date.now() - startedAtMs;
        const remaining = Math.max(0, deadlineMs - elapsed);
        const waitMs = Math.min(graceMs, remaining);
        if (waitMs <= 0) {
          hardKillWorkerNow();
        } else {
          forceKillTimer = setTimeout(() => {
            forceKillTimer = null;
            hardKillWorkerNow();
          }, waitMs);
          forceKillTimer.unref();
        }
      }
      return;
    }

    if (msg.type === "start") {
      if (startForwarded) {
        return;
      }
      startForwarded = true;

      if (msg.limits) {
        if (
          typeof msg.limits.nativeExtractionDeadlineMs === "number" &&
          msg.limits.nativeExtractionDeadlineMs > 0
        ) {
          deadlineMs = msg.limits.nativeExtractionDeadlineMs;
          clearTimeout(backupDeadlineTimer);
          const remaining = Math.max(1, deadlineMs - (Date.now() - startedAtMs) + 250);
          backupDeadlineTimer = setTimeout(() => {
            hardKillWorkerNow();
          }, remaining);
          backupDeadlineTimer.unref();
        }
        if (
          typeof msg.limits.cooperativeShutdownGraceMs === "number" &&
          msg.limits.cooperativeShutdownGraceMs >= 0
        ) {
          graceMs = msg.limits.cooperativeShutdownGraceMs;
        }
        if (
          typeof msg.limits.maxWorkerDiagnosticBytes === "number" &&
          msg.limits.maxWorkerDiagnosticBytes > 0
        ) {
          maxDiagBytes = msg.limits.maxWorkerDiagnosticBytes;
        }
        if (typeof msg.limits.maxInputFileBytes === "number" && msg.limits.maxInputFileBytes > 0) {
          const expectedLen =
            typeof msg.expectedByteLength === "number" && msg.expectedByteLength > 0
              ? msg.expectedByteLength
              : msg.limits.maxInputFileBytes;
          // Allow +64 bytes past limit so worker-entry produces its exact validation ServiceError
          // without unbounded buffering inside the watchdog.
          maxRelayBytes = Math.max(expectedLen, msg.limits.maxInputFileBytes) + 64;
        }
      }

      if (!ownedWorker.connected || isChildTerminated(ownedWorker)) {
        hardKillWorkerNow();
        return;
      }

      try {
        ownedWorker.send(raw);
      } catch {
        hardKillWorkerNow();
        return;
      }

      let relayedBytes = 0;
      process.stdin.on("data", (chunk: Buffer | string) => {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        relayedBytes += buf.byteLength;
        if (relayedBytes > maxRelayBytes) {
          try {
            process.stdin.destroy();
            ownedWorker.stdin?.destroy();
          } catch {
            // Ignore stream destroy errors
          }
          return;
        }
        try {
          ownedWorker.stdin?.write(buf);
        } catch {
          // Worker may have rejected early before consuming full stream
        }
      });

      process.stdin.on("end", () => {
        try {
          ownedWorker.stdin?.end();
        } catch {
          // Ignore stream end errors
        }
      });

      process.stdin.on("error", () => {
        try {
          ownedWorker.stdin?.destroy();
        } catch {
          // Ignore stream destroy errors
        }
      });

      process.stdin.resume();
    }
  });
}

runWatchdog();
