import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { SourceDocumentSchema } from "@paperforge/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveDefaultPdfWorkerCommand } from "../src/services/documents/index.js";
import { WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS } from "../src/services/documents/pdf/watchdog-status.js";
import {
  PdfExtractionServiceError,
  ServiceError,
  createNativePdfDocumentExtractor,
  getPdfExtractionFailureReason,
} from "../src/services/index.js";
import { buildSyntheticPdf, pdfTextOp } from "./helpers/synthetic-pdf.js";
import { renderingExtractor } from "./helpers/pdf-rendering.js";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForProcessExit(pid: number, timeoutMs = 4_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
  return !isProcessAlive(pid);
}

const VALID_SYNTHETIC_RESULT_DOC = {
  id: "f0000001-000a-4a01-8a01-000000000001",
  fileName: "provisional.pdf",
  format: "pdf",
  status: "ready",
  segments: [{ id: "f0000001-000a-4a11-9a11-000000000001", text: "Valid provisional text" }],
  warnings: [],
};

describe("Supervised native PDF extraction worker & watchdog (PF-04.3-B1 + R1)", () => {
  let tempDir: string;
  let samplePdf: Uint8Array;
  const trackedPids = new Set<number>();
  const trackedChildren = new Set<ChildProcess>();

  function trackPid(pid: number | undefined): void {
    if (typeof pid === "number" && pid > 0 && pid !== process.pid) {
      trackedPids.add(pid);
    }
  }

  beforeAll(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "paperforge-pdf-worker-test-"));
    samplePdf = buildSyntheticPdf([
      {
        operations: [
          pdfTextOp("Supervised Worker Test Document", 72, 720, 16, "F2"),
          pdfTextOp(
            "Real PDF.js and Canvas execution inside isolated child process.",
            72,
            686,
            12,
            "F1",
          ),
        ],
      },
    ]);
  });

  afterEach(async () => {
    // Deterministic safety reaper so failed assertions can never orphan test processes.
    for (const child of trackedChildren) {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      } catch {
        // Ignore already-dead child handles
      }
      await expect.poll(() => child.exitCode !== null || child.signalCode !== null).toBe(true);
    }
    trackedChildren.clear();

    for (const pid of trackedPids) {
      if (isProcessAlive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Ignore ESRCH
        }
        expect(await waitForProcessExit(pid)).toBe(true);
      }
    }
    trackedPids.clear();
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeMockWorkerScript(
    name: string,
    source: string,
  ): { command: string; args: string[] } {
    const filePath = path.join(tempDir, name);
    writeFileSync(filePath, source, "utf8");
    return { command: process.execPath, args: [filePath] };
  }

  function createActiveNativeCanvasLoopWorker(name: string): { command: string; args: string[] } {
    const canvasModuleUrl = import.meta.resolve("@napi-rs/canvas");
    return writeMockWorkerScript(
      name,
      `
        import { createCanvas } from ${JSON.stringify(canvasModuleUrl)};
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            const canvas = createCanvas(1800, 1800);
            const ctx = canvas.getContext("2d");
            for (let y = 0; y < canvas.height; y += 20) {
              ctx.fillStyle = "rgb(" + (y % 255) + ", 120, 200)";
              ctx.fillRect(0, y, canvas.width, 10);
            }
            // Execute an actual synchronous Skia PNG encode BEFORE signaling active native stage.
            const initialPng = canvas.toBuffer("image/png");
            if (initialPng.byteLength === 0) {
              process.exit(2);
            }
            process.send(
              { type: "stage", jobId, stage: "canvas-render-started", pageNumber: 1 },
              undefined,
              undefined,
              () => {
                // Non-cooperative synchronous native Skia loop blocking the JS event loop.
                while (true) {
                  canvas.toBuffer("image/png");
                }
              },
            );
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
  }

  it("runs real PDF.js parsing and Canvas rendering under watchdog supervision, confirms clean exit, and preserves caller bytes", async () => {
    const events: string[] = [];
    let observedWorkerPid: number | undefined;
    let observedWatchdogPid: number | undefined;
    let canvasStageObserved = false;
    let exitObservedBeforeResolve = false;

    const extractor = renderingExtractor(undefined, {
      onWorkerSpawned: ({ pid, watchdogPid }) => {
        observedWorkerPid = pid;
        observedWatchdogPid = watchdogPid;
        trackPid(pid);
        trackPid(watchdogPid);
        events.push("spawned");
      },
      onWorkerReady: () => {
        events.push("ready");
      },
      onWorkerStage: ({ stage }) => {
        if (stage === "canvas-render-started") {
          canvasStageObserved = true;
        }
      },
      onWorkerExited: ({ code, signal, forcedKill }) => {
        exitObservedBeforeResolve = true;
        events.push(`exited:${String(code)}:${String(signal)}:${String(forcedKill)}`);
      },
    });

    const callerSnapshot = new Uint8Array(samplePdf);
    const doc = await extractor.extract({
      fileName: "supervised-real.pdf",
      format: "pdf",
      content: samplePdf,
    });

    expect(SourceDocumentSchema.safeParse(doc).success).toBe(true);
    expect(doc.status).toBe("ready");
    expect(doc.segments.map((s) => s.text)).toStrictEqual([
      "Supervised Worker Test Document",
      "Real PDF.js and Canvas execution inside isolated child process.",
    ]);
    expect(canvasStageObserved).toBe(true);
    expect(exitObservedBeforeResolve).toBe(true);
    expect(events).toStrictEqual(["spawned", "ready", "exited:0:null:false"]);
    expect(observedWorkerPid).toBeTypeOf("number");
    expect(observedWatchdogPid).toBeTypeOf("number");
    expect(observedWorkerPid).not.toBe(process.pid);
    expect(observedWatchdogPid).not.toBe(observedWorkerPid);
    expect(isProcessAlive(observedWorkerPid!)).toBe(false);
    expect(isProcessAlive(observedWatchdogPid!)).toBe(false);
    expect(extractor.active).toBe(false);

    expect(samplePdf.byteLength).toBe(callerSnapshot.byteLength);
    expect(Buffer.compare(Buffer.from(samplePdf), Buffer.from(callerSnapshot))).toBe(0);
  });

  it("forcibly terminates a non-cooperative worker after confirmed active native Canvas execution at the hard deadline with typed EXTRACTION_DEADLINE_EXCEEDED reason", async () => {
    const nonCooperativeCmd = createActiveNativeCanvasLoopWorker("non-cooperative-canvas.mjs");

    let confirmedActiveCanvasStage = false;
    let exitedBeforeReject = false;
    let killedWorkerPid: number | undefined;
    let killedWatchdogPid: number | undefined;
    let exitSignal: NodeJS.Signals | null = null;

    // The watchdog has an independent real backstop. Advance only the parent
    // deadline after the worker confirms a native PNG encode, never during boot.
    const deadlineMs = 30_000;
    const timedExtractor = createNativePdfDocumentExtractor({
      limits: { nativeExtractionDeadlineMs: deadlineMs },
      workerCommand: nonCooperativeCmd,
      lifecycleObserver: {
        onWorkerSpawned: ({ pid, watchdogPid }) => {
          killedWorkerPid = pid;
          killedWatchdogPid = watchdogPid;
          trackPid(pid);
          trackPid(watchdogPid);
        },
        onWorkerStage: ({ stage, pid }) => {
          if (stage === "canvas-render-started") {
            confirmedActiveCanvasStage = true;
            killedWorkerPid = pid;
            vi.advanceTimersByTime(deadlineMs);
          }
        },
        onWorkerExited: ({ signal }) => {
          exitedBeforeReject = true;
          exitSignal = signal;
        },
      },
    });

    const startedAt = Date.now();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await expect(
      timedExtractor
        .extract({
          fileName: "stuck-canvas.pdf",
          format: "pdf",
          content: samplePdf,
        })
        .finally(() => vi.useRealTimers()),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err instanceof PdfExtractionServiceError &&
        err.code === "CANCELLED" &&
        getPdfExtractionFailureReason(err) === "EXTRACTION_DEADLINE_EXCEEDED",
    );
    const elapsedMs = Date.now() - startedAt;

    expect(confirmedActiveCanvasStage).toBe(true);
    expect(exitedBeforeReject).toBe(true);
    expect(killedWorkerPid).toBeTypeOf("number");
    expect(killedWatchdogPid).toBeTypeOf("number");
    expect(isProcessAlive(killedWorkerPid!)).toBe(false);
    expect(isProcessAlive(killedWatchdogPid!)).toBe(false);
    expect(exitSignal).toBe("SIGKILL");
    expect(elapsedMs).toBeLessThan(6_000);
    expect(timedExtractor.active).toBe(false);

    // Subsequent real extraction succeeds cleanly after teardown
    const realExtractor = renderingExtractor();
    const recoveredDoc = await realExtractor.extract({
      fileName: "recovered-after-deadline.pdf",
      format: "pdf",
      content: samplePdf,
    });
    expect(recoveredDoc.status).toBe("ready");
    expect(recoveredDoc.segments[0]?.text).toBe("Supervised Worker Test Document");
  });

  it("supports AbortSignal cancellation with typed CALLER_CANCELLED reason, rejects late results, confirms worker exit, and prevents overlapping workers (WORKER_BUSY)", async () => {
    const lateResultCmd = writeMockWorkerScript(
      "late-result-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "cancel") {
            setTimeout(() => {
              if (process.connected) {
                process.send({
                  type: "result",
                  jobId,
                  payloadJson: ${JSON.stringify(JSON.stringify(VALID_SYNTHETIC_RESULT_DOC))},
                });
              }
            }, 25);
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    const controller = new AbortController();
    let workerPid: number | undefined;
    let watchdogPid: number | undefined;
    let workerExited = false;
    let overlapReason: string | undefined;

    const extractor = createNativePdfDocumentExtractor({
      limits: {
        nativeExtractionDeadlineMs: 5_000,
        cooperativeShutdownGraceMs: 120,
      },
      workerCommand: lateResultCmd,
      lifecycleObserver: {
        onWorkerReady: ({ pid, watchdogPid: wdPid }) => {
          workerPid = pid;
          watchdogPid = wdPid;
          trackPid(pid);
          trackPid(wdPid);
          void extractor
            .extract({
              fileName: "overlapping.pdf",
              format: "pdf",
              content: samplePdf,
            })
            .catch((overlapErr: unknown) => {
              if (
                overlapErr instanceof ServiceError &&
                overlapErr.code === "PROVIDER_UNAVAILABLE" &&
                overlapErr.retryable
              ) {
                overlapReason = getPdfExtractionFailureReason(overlapErr);
              }
            })
            .finally(() => {
              controller.abort();
            });
        },
        onWorkerExited: () => {
          workerExited = true;
        },
      },
    });

    await expect(
      extractor.extract(
        {
          fileName: "cancel-me.pdf",
          format: "pdf",
          content: samplePdf,
        },
        { signal: controller.signal },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "CANCELLED" &&
        getPdfExtractionFailureReason(err) === "CALLER_CANCELLED",
    );

    expect(overlapReason).toBe("WORKER_BUSY");
    expect(workerExited).toBe(true);
    expect(workerPid).toBeTypeOf("number");
    expect(watchdogPid).toBeTypeOf("number");
    expect(isProcessAlive(workerPid!)).toBe(false);
    expect(isProcessAlive(watchdogPid!)).toBe(false);
    expect(extractor.active).toBe(false);

    // Pre-aborted signal rejects immediately with CALLER_CANCELLED without spawning any process
    let spawnedForPreAborted = false;
    const preAbortedExtractor = createNativePdfDocumentExtractor({
      lifecycleObserver: {
        onWatchdogSpawned: () => {
          spawnedForPreAborted = true;
        },
        onWorkerSpawned: () => {
          spawnedForPreAborted = true;
        },
      },
    });
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      preAbortedExtractor.extract(
        { fileName: "pre-aborted.pdf", format: "pdf", content: samplePdf },
        { signal: preAborted.signal },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "CANCELLED" &&
        getPdfExtractionFailureReason(err) === "CALLER_CANCELLED",
    );
    expect(spawnedForPreAborted).toBe(false);
  });

  it("OBS-P043-004: treats worker results strictly as provisional until clean worker and watchdog completion", async () => {
    const validPayloadStr = JSON.stringify(VALID_SYNTHETIC_RESULT_DOC);

    // 1. Valid result followed by exit code 42 -> REJECT!
    const resultThenExit42Cmd = writeMockWorkerScript(
      "result-then-exit42.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.send(
              { type: "result", jobId, payloadJson: ${JSON.stringify(validPayloadStr)} },
              undefined,
              undefined,
              () => {
                process.exit(42);
              },
            );
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    let exit42Pid: number | undefined;
    const exit42Extractor = createNativePdfDocumentExtractor({
      workerCommand: resultThenExit42Cmd,
      lifecycleObserver: {
        onWorkerSpawned: ({ pid, watchdogPid }) => {
          exit42Pid = pid;
          trackPid(pid);
          trackPid(watchdogPid);
        },
      },
    });

    await expect(
      exit42Extractor.extract({
        fileName: "result-then-42.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INTERNAL_ERROR" &&
        getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE" &&
        /exit code 42/i.test(err.message),
    );
    expect(isProcessAlive(exit42Pid!)).toBe(false);
    expect(exit42Extractor.active).toBe(false);

    // 2. Valid result followed by a hang and forced termination -> REJECT!
    const resultThenHangCmd = writeMockWorkerScript(
      "result-then-hang.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        const keepAlive = setInterval(() => {}, 1000);
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.send({
              type: "result",
              jobId,
              payloadJson: ${JSON.stringify(validPayloadStr)},
            });
            // Deliberately hang and ignore shutdown!
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    let hungPid: number | undefined;
    let hungForcedKill = false;
    const hangExtractor = createNativePdfDocumentExtractor({
      limits: {
        cooperativeShutdownGraceMs: 180,
        nativeExtractionDeadlineMs: 4_000,
      },
      workerCommand: resultThenHangCmd,
      lifecycleObserver: {
        onWorkerSpawned: ({ pid, watchdogPid }) => {
          hungPid = pid;
          trackPid(pid);
          trackPid(watchdogPid);
        },
        onWorkerExited: ({ forcedKill }) => {
          hungForcedKill = forcedKill;
        },
      },
    });

    await expect(
      hangExtractor.extract({
        fileName: "result-then-hang.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INTERNAL_ERROR" &&
        getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE" &&
        /forced termination/i.test(err.message),
    );
    expect(hungForcedKill).toBe(true);
    expect(isProcessAlive(hungPid!)).toBe(false);
    expect(hangExtractor.active).toBe(false);

    // 3. Valid result followed by caller cancellation BEFORE worker exits -> REJECT with CALLER_CANCELLED!
    const resultThenDelayedExitCmd = writeMockWorkerScript(
      "result-then-delayed-exit.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "cancel") {
            process.exit(0);
          }
          if (msg && msg.type === "start") {
            process.send(
              { type: "result", jobId, payloadJson: ${JSON.stringify(validPayloadStr)} },
              undefined,
              undefined,
              () => {
                process.send({ type: "stage", jobId, stage: "pdf-loaded" });
                // Wait for cancellation. The watchdog owns the hang deadline.
              },
            );
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    const cancelAfterProvisional = new AbortController();
    let cancelAfterPid: number | undefined;
    const cancelAfterExtractor = createNativePdfDocumentExtractor({
      limits: { cooperativeShutdownGraceMs: 800, nativeExtractionDeadlineMs: 5_000 },
      workerCommand: resultThenDelayedExitCmd,
      lifecycleObserver: {
        onWorkerSpawned: ({ pid, watchdogPid }) => {
          cancelAfterPid = pid;
          trackPid(pid);
          trackPid(watchdogPid);
        },
        onWorkerStage: ({ stage }) => {
          if (stage === "pdf-loaded") {
            // Provisional result was already sent, but worker has NOT exited yet!
            cancelAfterProvisional.abort();
          }
        },
      },
    });

    await expect(
      cancelAfterExtractor.extract(
        {
          fileName: "cancel-after-provisional.pdf",
          format: "pdf",
          content: samplePdf,
        },
        { signal: cancelAfterProvisional.signal },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "CANCELLED" &&
        getPdfExtractionFailureReason(err) === "CALLER_CANCELLED",
    );
    expect(isProcessAlive(cancelAfterPid!)).toBe(false);
    expect(cancelAfterExtractor.active).toBe(false);

    // 4. Clean exit 0 WITHOUT sending a result (missing result) -> REJECT!
    const silentExit0Cmd = writeMockWorkerScript(
      "silent-exit0.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.exit(0);
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const silentExtractor = createNativePdfDocumentExtractor({ workerCommand: silentExit0Cmd });
    await expect(
      silentExtractor.extract({
        fileName: "missing-result.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INTERNAL_ERROR" &&
        getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE",
    );

    // 5. Duplicate result messages before exit -> REJECT!
    const duplicateResultCmd = writeMockWorkerScript(
      "duplicate-result.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.send({ type: "result", jobId, payloadJson: ${JSON.stringify(validPayloadStr)} });
            process.send(
              { type: "result", jobId, payloadJson: ${JSON.stringify(validPayloadStr)} },
              undefined,
              undefined,
              () => process.exit(0),
            );
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const duplicateExtractor = createNativePdfDocumentExtractor({
      workerCommand: duplicateResultCmd,
    });
    await expect(
      duplicateExtractor.extract({
        fileName: "duplicate-result.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_OUTPUT" &&
        getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE",
    );

    // 6. Valid result followed by clean exit 0, AND subsequent real extraction after cleanup -> ACCEPT!
    const cleanProvisionalCmd = writeMockWorkerScript(
      "clean-provisional.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.stdin.resume();
            process.stdin.on("end", () => {
              process.send(
                { type: "result", jobId, payloadJson: ${JSON.stringify(validPayloadStr)} },
                undefined,
                undefined,
                () => process.exit(0),
              );
            });
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );
    const cleanExtractor = createNativePdfDocumentExtractor({ workerCommand: cleanProvisionalCmd });
    const acceptedDoc = await cleanExtractor.extract({
      fileName: "clean-provisional.pdf",
      format: "pdf",
      content: samplePdf,
    });
    expect(acceptedDoc.segments[0]?.text).toBe("Valid provisional text");
    expect(cleanExtractor.active).toBe(false);

    const realFollowUp = renderingExtractor();
    const realDoc = await realFollowUp.extract({
      fileName: "subsequent-real.pdf",
      format: "pdf",
      content: samplePdf,
    });
    expect(realDoc.status).toBe("ready");
    expect(realDoc.segments[0]?.text).toBe("Supervised Worker Test Document");
  });

  it.each([
    "watchdog error",
    "failed cancellation send",
    "unanswered termination",
    "unconfirmed watchdog exit",
  ] as const)(
    "OBS-P043-005: gates native Canvas extraction after %s",
    async (fault) => {
      const watchdogPreload = writeMockWorkerScript(
        "watchdog-fault-preload.mjs",
        `
        import childProcess from "node:child_process";
        import { syncBuiltinESMExports } from "node:module";
        const spawn = childProcess.spawn;
        // Remove Windows' automatic descendant cleanup to reproduce Unix ownership semantics.
        childProcess.spawn = (command, args, options) => spawn(command, args, { ...options, detached: true });
        syncBuiltinESMExports();
        process.prependListener("message", (msg) => {
          if (msg?.type === "exit-without-reaping-for-test") process.exit(89);
        });
      `,
      ).args[0]!;
      const completionMarker = path.join(tempDir, fault + ".finished");
      const workerCommand = writeMockWorkerScript(
        fault + ".mjs",
        `
        import { writeFileSync } from "node:fs";
        import { createCanvas } from ${JSON.stringify(import.meta.resolve("@napi-rs/canvas"))};
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.once("message", (msg) => {
          if (msg.fileName === "next.pdf") {
            process.send({ type: "result", jobId, payloadJson: ${JSON.stringify(JSON.stringify(VALID_SYNTHETIC_RESULT_DOC))} }, () => process.exit(0));
            return;
          }
          const canvas = createCanvas(1300, 1300);
          canvas.getContext("2d").fillRect(0, 0, 1300, 1300);
          canvas.toBuffer("image/png");
          process.send({ type: "stage", jobId, stage: "canvas-render-started" }, () => {
            const until = Date.now() + 3500;
            do {
              canvas.toBuffer("image/png");
            } while (Date.now() < until);
            writeFileSync(${JSON.stringify(completionMarker)}, "finished");
            process.exit(0);
          });
        });
        process.send({ type: "ready", jobId });
      `,
      );
      const controller = new AbortController();
      const { spawn: actualSpawn } =
        await vi.importActual<typeof import("node:child_process")>("node:child_process");
      let watchdog!: ChildProcess;
      let watchdogExit!: Promise<number | null>;
      let abruptExit!: () => void;
      let workerPid: number | undefined;
      let directWatchdogKills = 0;
      const workerExits: { pid?: number; forcedKill: boolean }[] = [];
      const epipe = Object.assign(new Error("Injected IPC write failure"), { code: "EPIPE" });
      vi.mocked(spawn).mockImplementationOnce((command, args, options) => {
        watchdog = actualSpawn(
          command,
          ["--import", pathToFileURL(watchdogPreload).href, ...args!],
          options,
        );
        trackedChildren.add(watchdog);
        watchdogExit = new Promise((resolve) => watchdog.once("exit", resolve));
        const send = watchdog.send.bind(watchdog);
        abruptExit = () => send({ type: "exit-without-reaping-for-test" }, () => {});
        // Give watchdog-only termination the same orphaning behavior on both platforms.
        const killSpy = vi.spyOn(watchdog, "kill").mockImplementation(() => {
          directWatchdogKills++;
          abruptExit();
          return true;
        });
        void watchdogExit.then(() => killSpy.mockRestore());
        if (fault === "failed cancellation send" || fault === "unanswered termination") {
          vi.spyOn(watchdog, "send").mockImplementation((msg, handle, options, callback) => {
            if (typeof msg === "object" && msg !== null && "type" in msg) {
              if (fault === "unanswered termination" && msg.type === "terminate") {
                callback?.(null);
                return true;
              }
              if (
                fault === "failed cancellation send" &&
                (msg.type === "cancel" || msg.type === "terminate")
              ) {
                if (callback) queueMicrotask(() => callback(epipe));
                else queueMicrotask(() => watchdog.emit("error", epipe));
                return false;
              }
            }
            return send(msg, handle, options, callback);
          });
        }
        return watchdog;
      });

      let signalStage!: () => void;
      const nativeActive = new Promise<void>((resolve) => {
        signalStage = resolve;
      });
      const extractor = createNativePdfDocumentExtractor({
        limits: { nativeExtractionDeadlineMs: 7_000 },
        workerCommand,
        lifecycleObserver: {
          onWorkerStage: ({ pid, stage }) => {
            if (stage === "canvas-render-started") {
              workerPid = pid;
              signalStage();
            }
          },
          onWorkerExited: ({ pid, forcedKill }) => workerExits.push({ pid, forcedKill }),
        },
      });
      const input = { fileName: "native.pdf", format: "pdf", content: samplePdf } as const;
      const nextInput = { ...input, fileName: "next.pdf" };
      const first = extractor
        .extract(input, { signal: controller.signal })
        .catch((error: unknown) => error);
      try {
        await Promise.race([
          nativeActive,
          first.then(() => {
            throw new Error("Extraction settled before native Canvas stage");
          }),
        ]);
        expect(workerPid).toBeTypeOf("number");
        if (fault === "watchdog error" || fault === "unanswered termination")
          watchdog.emit("error", epipe);
        else if (fault === "failed cancellation send") controller.abort();
        else abruptExit();

        await expect(extractor.extract(nextInput)).rejects.toMatchObject({
          extractionReason: "WORKER_BUSY",
        });
        expect(await first).toMatchObject({
          extractionReason:
            fault === "failed cancellation send"
              ? "CALLER_CANCELLED"
              : "WORKER_OPERATIONAL_FAILURE",
        });
        if (fault === "unconfirmed watchdog exit") {
          expect(extractor.active).toBe(true);
          await expect(extractor.extract(nextInput)).rejects.toMatchObject({
            code: "PROVIDER_UNAVAILABLE",
            message: expect.stringMatching(/cleanup could not be confirmed/i),
            retryable: false,
          });
          await expect.poll(() => existsSync(completionMarker), { timeout: 5_000 }).toBe(true);
          expect(workerExits).toEqual([]);
          expect(extractor.active).toBe(true);
        } else {
          if (fault === "unanswered termination") {
            await expect(extractor.extract(nextInput)).rejects.toMatchObject({
              code: "PROVIDER_UNAVAILABLE",
              retryable: false,
            });
          }
          expect(await watchdogExit).toBe(
            fault === "watchdog error" ? 0 : WATCHDOG_CLEANUP_CONFIRMED_AFTER_IPC_LOSS,
          );
          // Check before any harness cleanup. A late natural exit is also a failure.
          const exitedBeforeReadmission = !isProcessAlive(workerPid!);
          const next = await extractor.extract(nextInput);
          expect(next).toEqual(VALID_SYNTHETIC_RESULT_DOC);
          expect(exitedBeforeReadmission, "Native Canvas worker survived readmission").toBe(true);
          expect(directWatchdogKills).toBe(0);
          expect(existsSync(completionMarker)).toBe(false);
          expect(workerExits).toHaveLength(fault === "watchdog error" ? 2 : 1);
          if (fault === "watchdog error") {
            expect(workerExits[0]).toEqual({ pid: workerPid, forcedKill: true });
          }
        }
      } finally {
        // This finite worker exits even if the fault exposes an orphan. Wait before removing its files.
        if (fault === "unconfirmed watchdog exit") {
          await expect.poll(() => existsSync(completionMarker), { timeout: 5_000 }).toBe(true);
        } else if (workerPid !== undefined) {
          expect(await waitForProcessExit(workerPid, 5_000)).toBe(true);
        }
      }
    },
    15_000,
  );

  it("OBS-P043-005: reaps blocked native Canvas extraction workers upon IPC disconnect, startup failure, and abrupt API parent-process termination", async () => {
    const activeNativeCmd = createActiveNativeCanvasLoopWorker("parent-loss-native-canvas.mjs");

    // 1. IPC loss during confirmed active non-cooperative native Skia Canvas execution via SupervisedNativePdfExtractor
    let ipcLossWorkerPid: number | undefined;
    let ipcLossWatchdogPid: number | undefined;
    let triggerDisconnect: (() => void) | undefined;
    let ipcStageReached = false;

    const ipcLossExtractor = createNativePdfDocumentExtractor({
      limits: { nativeExtractionDeadlineMs: 15_000 },
      workerCommand: activeNativeCmd,
      lifecycleObserver: {
        onWatchdogSpawned: ({ watchdogPid, disconnectIpcForTest }) => {
          ipcLossWatchdogPid = watchdogPid;
          triggerDisconnect = disconnectIpcForTest;
          trackPid(watchdogPid);
        },
        onWorkerSpawned: ({ pid }) => {
          ipcLossWorkerPid = pid;
          trackPid(pid);
        },
        onWorkerStage: ({ stage }) => {
          if (stage === "canvas-render-started") {
            ipcStageReached = true;
            triggerDisconnect?.();
          }
        },
      },
    });

    await expect(
      ipcLossExtractor.extract({
        fileName: "ipc-loss-during-canvas.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE",
    );

    expect(ipcStageReached).toBe(true);
    expect(ipcLossWorkerPid).toBeTypeOf("number");
    expect(ipcLossWatchdogPid).toBeTypeOf("number");
    expect(await waitForProcessExit(ipcLossWorkerPid!, 3_000)).toBe(true);
    expect(await waitForProcessExit(ipcLossWatchdogPid!, 3_000)).toBe(true);
    await expect.poll(() => ipcLossExtractor.active, { timeout: 5_000 }).toBe(false);

    // 2. Direct IPC disconnect on `resolveDefaultPdfWorkerCommand()` during active native Canvas execution
    const defaultSupervisedCmd = resolveDefaultPdfWorkerCommand();
    const directJobId = "direct-ipc-loss-job";
    const directChild = spawn(defaultSupervisedCmd.command, [...defaultSupervisedCmd.args], {
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      env: {
        ...process.env,
        PAPERFORGE_PDF_WORKER_JOB_ID: directJobId,
        PAPERFORGE_PDF_INNER_WORKER_CMD: JSON.stringify(activeNativeCmd),
      },
      windowsHide: true,
    });
    trackedChildren.add(directChild);
    trackPid(directChild.pid);

    let directInnerWorkerPid: number | undefined;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for direct child exit")),
        8_000,
      );
      directChild.on("message", (raw: unknown) => {
        const msg = raw as { type?: string; workerPid?: number; stage?: string };
        if (msg.type === "watchdog-worker-spawned" && typeof msg.workerPid === "number") {
          directInnerWorkerPid = msg.workerPid;
          trackPid(msg.workerPid);
        } else if (msg.type === "ready") {
          directChild.send({
            type: "start",
            jobId: directJobId,
            fileName: "direct.pdf",
            expectedByteLength: samplePdf.byteLength,
            limits: {
              maxInputFileBytes: 25 * 1024 * 1024,
              maxPhysicalPages: 100,
              maxExtractedCharacters: 500_000,
              maxExtractedBlocks: 10_000,
              maxOperatorsPerPage: 250_000,
              maxVectorPrimitivesPerPage: 15_000,
              maxProposedVisualRegionsPerPage: 24,
              analysisRenderDpi: 150,
              maxImageOrRenderPixels: 16_000_000,
              maxAggregateLiveSurfacePixels: 20_000_000,
              maxLiveSurfaces: 4,
              maxSurfaceDimensionPx: 8_192,
              maxWorkerResultBytes: 16 * 1024 * 1024,
              maxWorkerDiagnosticBytes: 16 * 1024,
              maxActiveNativeWorkers: 1,
              nativeExtractionDeadlineMs: 30_000,
              cooperativeShutdownGraceMs: 750,
            },
          });
          directChild.stdin?.end(Buffer.from(samplePdf));
        } else if (msg.type === "stage" && msg.stage === "canvas-render-started") {
          // Disconnect IPC without calling kill() — watchdog must reap blocked native worker itself!
          directChild.disconnect();
        }
      });
      directChild.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });

    expect(directInnerWorkerPid).toBeTypeOf("number");
    expect(await waitForProcessExit(directInnerWorkerPid!, 3_000)).toBe(true);
    expect(await waitForProcessExit(directChild.pid!, 3_000)).toBe(true);

    // 3. Actual abrupt API parent-process termination (`SIGKILL` / `TerminateProcess`) during active native Skia Canvas execution!
    const tsxLoaderUrl = import.meta.resolve("tsx");
    const supervisorModuleUrl = pathToFileURL(
      path.resolve(import.meta.dirname, "../src/services/index.ts"),
    ).href;
    const parentHarnessPath = path.join(tempDir, "abrupt-parent-harness.mjs");
    writeFileSync(
      parentHarnessPath,
      `
        import { createNativePdfDocumentExtractor } from ${JSON.stringify(supervisorModuleUrl)};
        const pdfBytes = Buffer.from(${JSON.stringify(Buffer.from(samplePdf).toString("base64"))}, "base64");
        let watchdogPid;
        let workerPid;
        const extractor = createNativePdfDocumentExtractor({
          limits: { nativeExtractionDeadlineMs: 30_000 },
          workerCommand: ${JSON.stringify(activeNativeCmd)},
          lifecycleObserver: {
            onWatchdogSpawned: (info) => {
              watchdogPid = info.watchdogPid;
            },
            onWorkerSpawned: (info) => {
              workerPid = info.pid;
            },
            onWorkerStage: (info) => {
              if (info.stage === "canvas-render-started") {
                process.stdout.write(JSON.stringify({ readyToKillParent: true, watchdogPid, workerPid }) + "\\n");
              }
            },
          },
        });
        extractor.extract({ fileName: "parent-crash.pdf", format: "pdf", content: pdfBytes }).catch(() => {});
      `,
      "utf8",
    );

    const doomedParent = spawn(process.execPath, ["--import", tsxLoaderUrl, parentHarnessPath], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    trackedChildren.add(doomedParent);
    trackPid(doomedParent.pid);

    const reportedPids = await new Promise<{ watchdogPid: number; workerPid: number }>(
      (resolve, reject) => {
        const timeout = setTimeout(
          () =>
            reject(new Error("Timed out waiting for doomed parent to reach active Canvas stage")),
          12_000,
        );
        let stdoutBuf = "";
        doomedParent.stdout?.on("data", (chunk: Buffer) => {
          stdoutBuf += chunk.toString("utf8");
          const newlineIdx = stdoutBuf.indexOf("\n");
          if (newlineIdx >= 0) {
            const line = stdoutBuf.slice(0, newlineIdx).trim();
            try {
              const parsed = JSON.parse(line) as {
                readyToKillParent?: boolean;
                watchdogPid?: number;
                workerPid?: number;
              };
              if (
                parsed.readyToKillParent &&
                typeof parsed.watchdogPid === "number" &&
                typeof parsed.workerPid === "number"
              ) {
                clearTimeout(timeout);
                resolve({ watchdogPid: parsed.watchdogPid, workerPid: parsed.workerPid });
              }
            } catch {
              // Wait for full JSON line
            }
          }
        });
        doomedParent.once("exit", (code) => {
          clearTimeout(timeout);
          reject(new Error(`Doomed parent exited prematurely with code ${String(code)}`));
        });
      },
    );

    trackPid(reportedPids.watchdogPid);
    trackPid(reportedPids.workerPid);
    expect(isProcessAlive(reportedPids.workerPid)).toBe(true);
    expect(isProcessAlive(reportedPids.watchdogPid)).toBe(true);

    // Abruptly kill ONLY the parent process (`SIGKILL` / `TerminateProcess`) — never signal watchdog or worker!
    doomedParent.kill("SIGKILL");
    expect(await waitForProcessExit(doomedParent.pid!, 3_000)).toBe(true);

    // Watchdog must independently detect parent loss, SIGKILL the blocked native Canvas worker, and exit!
    expect(await waitForProcessExit(reportedPids.workerPid, 4_000)).toBe(true);
    expect(await waitForProcessExit(reportedPids.watchdogPid, 4_000)).toBe(true);

    // 4. Startup failure (non-existent inner worker binary) -> clean rejection, zero surviving processes!
    let startupWatchdogPid: number | undefined;
    let startupWorkerExitReported = false;
    const startupFailExtractor = createNativePdfDocumentExtractor({
      workerCommand: {
        command: path.join(tempDir, "definitely-missing-executable-binary"),
        args: [],
      },
      lifecycleObserver: {
        onWatchdogSpawned: ({ watchdogPid }) => {
          startupWatchdogPid = watchdogPid;
          trackPid(watchdogPid);
        },
        onWorkerExited: () => {
          startupWorkerExitReported = true;
        },
      },
    });
    await expect(
      startupFailExtractor.extract({
        fileName: "startup-fail.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INTERNAL_ERROR" &&
        getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE",
    );
    if (startupWatchdogPid !== undefined) {
      expect(await waitForProcessExit(startupWatchdogPid, 3_000)).toBe(true);
    }
    expect(startupFailExtractor.active).toBe(false);
    expect(startupWorkerExitReported).toBe(false);
  });

  it("handles invalid worker protocol/schema outputs cleanly and remains reusable afterward", async () => {
    const invalidDocCmd = writeMockWorkerScript(
      "invalid-doc-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.send({
              type: "result",
              jobId,
              payloadJson: JSON.stringify({ invalid: true }),
            });
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    const invalidExtractor = createNativePdfDocumentExtractor({
      workerCommand: invalidDocCmd,
    });

    await expect(
      invalidExtractor.extract({
        fileName: "invalid-result.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_OUTPUT" &&
        getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE",
    );
    expect(invalidExtractor.active).toBe(false);

    const wrongJobIdCmd = writeMockWorkerScript(
      "wrong-job-id-worker.mjs",
      `
        process.send({ type: "ready", jobId: "wrong-job-id" });
      `,
    );

    const wrongJobExtractor = createNativePdfDocumentExtractor({
      workerCommand: wrongJobIdCmd,
    });

    await expect(
      wrongJobExtractor.extract({
        fileName: "wrong-job.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_OUTPUT" &&
        getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE",
    );
    expect(wrongJobExtractor.active).toBe(false);

    const oversizedResultCmd = writeMockWorkerScript(
      "oversized-result-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.send({
              type: "result",
              jobId,
              payloadJson: "x".repeat(4096),
            });
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    const oversizedExtractor = createNativePdfDocumentExtractor({
      limits: { maxWorkerResultBytes: 512 },
      workerCommand: oversizedResultCmd,
    });

    await expect(
      oversizedExtractor.extract({
        fileName: "oversized-result.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_OUTPUT" &&
        getPdfExtractionFailureReason(err) === "WORKER_OPERATIONAL_FAILURE" &&
        /IPC limit/i.test(err.message),
    );
    expect(oversizedExtractor.active).toBe(false);

    const reusable = renderingExtractor();
    await expect(
      reusable.extract({
        fileName: "corrupt-first.pdf",
        format: "pdf",
        content: new TextEncoder().encode("%PDF-1.7\n%%CORRUPT"),
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_INPUT" &&
        getPdfExtractionFailureReason(err) === "INPUT_VALIDATION_FAILED",
    );
    expect(reusable.active).toBe(false);

    const secondSuccess = await reusable.extract({
      fileName: "clean-second.pdf",
      format: "pdf",
      content: samplePdf,
    });
    expect(secondSuccess.status).toBe("ready");
    expect(secondSuccess.segments[0]?.text).toBe("Supervised Worker Test Document");
    expect(reusable.active).toBe(false);
  });

  it("cancels a real multi-page PDF extraction worker in flight via AbortSignal after canvas rendering begins, confirms OS exit, and runs a subsequent extraction cleanly", async () => {
    const multiPagePdf = buildSyntheticPdf(
      Array.from({ length: 20 }, (_, i) => ({
        operations: [
          pdfTextOp(`Multi-page cancellation test page ${i + 1}`, 72, 720, 14, "F2"),
          pdfTextOp(
            "Rendering and operator inspection under cooperative cancellation.",
            72,
            680,
            12,
            "F1",
          ),
        ],
      })),
    );

    const controller = new AbortController();
    let spawnedPid: number | undefined;
    let canvasStageSeen = false;
    let exitedObserved = false;

    const extractor = renderingExtractor(undefined, {
      onWorkerSpawned: ({ pid, watchdogPid }) => {
        spawnedPid = pid;
        trackPid(pid);
        trackPid(watchdogPid);
      },
      onWorkerStage: ({ stage }) => {
        if (stage === "canvas-render-started" && !canvasStageSeen) {
          canvasStageSeen = true;
          controller.abort();
        }
      },
      onWorkerExited: () => {
        exitedObserved = true;
      },
    });

    await expect(
      extractor.extract(
        {
          fileName: "cancel-real-20pages.pdf",
          format: "pdf",
          content: multiPagePdf,
        },
        { signal: controller.signal },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "CANCELLED" &&
        getPdfExtractionFailureReason(err) === "CALLER_CANCELLED",
    );

    expect(canvasStageSeen).toBe(true);
    expect(exitedObserved).toBe(true);
    expect(spawnedPid).toBeTypeOf("number");
    expect(isProcessAlive(spawnedPid!)).toBe(false);
    expect(extractor.active).toBe(false);

    const doc = await extractor.extract({
      fileName: "after-real-cancel.pdf",
      format: "pdf",
      content: samplePdf,
    });
    expect(doc.status).toBe("ready");
    expect(doc.segments[0]?.text).toBe("Supervised Worker Test Document");
  });
});
