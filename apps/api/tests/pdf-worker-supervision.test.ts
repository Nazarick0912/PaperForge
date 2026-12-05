import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SourceDocumentSchema } from "@paperforge/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ServiceError, createNativePdfDocumentExtractor } from "../src/services/index.js";
import { buildSyntheticPdf, pdfTextOp } from "./helpers/synthetic-pdf.js";

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("Supervised native PDF extraction worker (PF-04.3-B1)", () => {
  let tempDir: string;
  let samplePdf: Uint8Array;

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

  it("runs real PDF.js parsing and Canvas rendering in an isolated child process, confirms worker exit, and preserves caller bytes", async () => {
    const events: string[] = [];
    let observedPid: number | undefined;
    let exitObservedBeforeResolve = false;

    const extractor = createNativePdfDocumentExtractor({
      lifecycleObserver: {
        onWorkerSpawned: ({ pid }) => {
          observedPid = pid;
          events.push("spawned");
        },
        onWorkerReady: () => {
          events.push("ready");
        },
        onWorkerExited: ({ code, signal }) => {
          exitObservedBeforeResolve = true;
          events.push(`exited:${String(code)}:${String(signal)}`);
        },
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
    expect(exitObservedBeforeResolve).toBe(true);
    expect(events).toStrictEqual(["spawned", "ready", "exited:0:null"]);
    expect(observedPid).toBeTypeOf("number");
    expect(observedPid).not.toBe(process.pid);
    expect(isProcessAlive(observedPid!)).toBe(false);
    expect(extractor.active).toBe(false);

    // Verify caller-owned bytes remain undetached and byte-for-byte intact
    expect(samplePdf.byteLength).toBe(callerSnapshot.byteLength);
    expect(Buffer.compare(Buffer.from(samplePdf), Buffer.from(callerSnapshot))).toBe(0);
  }, 15_000);

  it("forcibly terminates a non-cooperative worker executing native Canvas work at the hard deadline, confirms OS exit, and recovers for a subsequent real extraction", async () => {
    // Worker confirms active execution via ready, ignores cancel IPC, and runs heavy synchronous native Canvas work indefinitely.
    const canvasModuleUrl = import.meta.resolve("@napi-rs/canvas");
    const nonCooperativeCmd = writeMockWorkerScript(
      "non-cooperative-canvas.mjs",
      `
        import { createCanvas } from ${JSON.stringify(canvasModuleUrl)};
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            const canvas = createCanvas(2000, 2000);
            const ctx = canvas.getContext("2d");
            for (let y = 0; y < 2000; y += 20) {
              ctx.fillStyle = "rgb(" + (y % 255) + ", 120, 200)";
              ctx.fillRect(0, y, 2000, 10);
            }
            // Deliberately ignore cancel and block in native Skia PNG encoding loop
            while (true) {
              canvas.toBuffer("image/png");
            }
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    let enteredActiveExecution = false;
    let exitedBeforeReject = false;
    let killedPid: number | undefined;
    let exitSignal: NodeJS.Signals | null = null;

    const timedExtractor = createNativePdfDocumentExtractor({
      limits: { nativeExtractionDeadlineMs: 1_500 },
      workerCommand: nonCooperativeCmd,
      lifecycleObserver: {
        onWorkerReady: ({ pid }) => {
          enteredActiveExecution = true;
          killedPid = pid;
        },
        onWorkerExited: ({ signal }) => {
          exitedBeforeReject = true;
          exitSignal = signal;
        },
      },
    });

    const startedAt = Date.now();
    await expect(
      timedExtractor.extract({
        fileName: "stuck-canvas.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError && err.code === "CANCELLED" && /deadline/i.test(err.message),
    );
    const elapsedMs = Date.now() - startedAt;

    expect(enteredActiveExecution).toBe(true);
    expect(exitedBeforeReject).toBe(true);
    expect(killedPid).toBeTypeOf("number");
    expect(isProcessAlive(killedPid!)).toBe(false);
    expect(exitSignal).toBe("SIGKILL");
    expect(elapsedMs).toBeLessThan(5_000);
    expect(timedExtractor.active).toBe(false);

    // Subsequent real extraction succeeds cleanly after teardown
    const realExtractor = createNativePdfDocumentExtractor();
    const recoveredDoc = await realExtractor.extract({
      fileName: "recovered-after-deadline.pdf",
      format: "pdf",
      content: samplePdf,
    });
    expect(recoveredDoc.status).toBe("ready");
    expect(recoveredDoc.segments[0]?.text).toBe("Supervised Worker Test Document");
  }, 20_000);

  it("supports AbortSignal cancellation during active execution, rejects late results, confirms worker exit, and prevents overlapping workers", async () => {
    const lateResultCmd = writeMockWorkerScript(
      "late-result-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "cancel") {
            // Deliberately try to emit a late valid result after cancellation!
            setTimeout(() => {
              if (process.connected) {
                process.send({
                  type: "result",
                  jobId,
                  payloadJson: JSON.stringify({
                    id: "f0000001-000a-4a01-8a01-000000000001",
                    fileName: "late.pdf",
                    format: "pdf",
                    status: "ready",
                    segments: [{ id: "f0000001-000a-4a11-9a11-000000000001", text: "Late spoofed text" }],
                    warnings: [],
                  }),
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
    let workerExited = false;
    let overlapRejected = false;

    const extractor = createNativePdfDocumentExtractor({
      limits: {
        nativeExtractionDeadlineMs: 5_000,
        cooperativeShutdownGraceMs: 120,
      },
      workerCommand: lateResultCmd,
      lifecycleObserver: {
        onWorkerReady: ({ pid }) => {
          workerPid = pid;
          // Attempt overlapping concurrent extraction while first worker is active
          void extractor
            .extract({
              fileName: "overlapping.pdf",
              format: "pdf",
              content: samplePdf,
            })
            .catch((overlapErr) => {
              if (
                overlapErr instanceof ServiceError &&
                overlapErr.code === "PROVIDER_UNAVAILABLE" &&
                overlapErr.retryable
              ) {
                overlapRejected = true;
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
    ).rejects.toSatisfy((err: unknown) => err instanceof ServiceError && err.code === "CANCELLED");

    expect(overlapRejected).toBe(true);
    expect(workerExited).toBe(true);
    expect(workerPid).toBeTypeOf("number");
    expect(isProcessAlive(workerPid!)).toBe(false);
    expect(extractor.active).toBe(false);

    // Pre-aborted signal must reject immediately without spawning any worker
    let spawnedForPreAborted = false;
    const preAbortedExtractor = createNativePdfDocumentExtractor({
      lifecycleObserver: {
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
    ).rejects.toSatisfy((err: unknown) => err instanceof ServiceError && err.code === "CANCELLED");
    expect(spawnedForPreAborted).toBe(false);
  }, 15_000);

  it("handles abnormal worker exit and invalid worker protocol/schema outputs cleanly and remains reusable afterward", async () => {
    const crashingCmd = writeMockWorkerScript(
      "crashing-worker.mjs",
      `
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        process.on("message", (msg) => {
          if (msg && msg.type === "start") {
            process.stderr.write("Simulated native crash");
            process.exit(42);
          }
        });
        process.send({ type: "ready", jobId });
      `,
    );

    const crashExtractor = createNativePdfDocumentExtractor({
      workerCommand: crashingCmd,
    });

    await expect(
      crashExtractor.extract({
        fileName: "crash.pdf",
        format: "pdf",
        content: samplePdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INTERNAL_ERROR" &&
        /exit code 42/i.test(err.message),
    );
    expect(crashExtractor.active).toBe(false);

    // Invalid SourceDocument payload emitted by worker -> INVALID_OUTPUT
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
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_OUTPUT",
    );
    expect(invalidExtractor.active).toBe(false);

    // Mismatched jobId protocol violation -> INVALID_OUTPUT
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
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_OUTPUT",
    );
    expect(wrongJobExtractor.active).toBe(false);

    // Oversized IPC result payload -> INVALID_OUTPUT before JSON.parse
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
        /IPC limit/i.test(err.message),
    );
    expect(oversizedExtractor.active).toBe(false);

    // Verify reusing a real extractor across back-to-back calls (error then success) works cleanly
    const reusable = createNativePdfDocumentExtractor();
    await expect(
      reusable.extract({
        fileName: "corrupt-first.pdf",
        format: "pdf",
        content: new TextEncoder().encode("%PDF-1.7\n%%CORRUPT"),
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_INPUT",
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
  }, 20_000);

  it("cancels a real multi-page PDF extraction worker in flight via AbortSignal, confirms OS exit, and runs a subsequent extraction cleanly", async () => {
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
    let exitedObserved = false;

    const extractor = createNativePdfDocumentExtractor({
      lifecycleObserver: {
        onWorkerReady: ({ pid }) => {
          spawnedPid = pid;
          // Abort immediately once the real worker enters active extraction
          controller.abort();
        },
        onWorkerExited: () => {
          exitedObserved = true;
        },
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
    ).rejects.toSatisfy((err: unknown) => err instanceof ServiceError && err.code === "CANCELLED");

    expect(exitedObserved).toBe(true);
    expect(spawnedPid).toBeTypeOf("number");
    expect(isProcessAlive(spawnedPid!)).toBe(false);
    expect(extractor.active).toBe(false);

    // Subsequent extraction on the same supervisor succeeds cleanly
    const doc = await extractor.extract({
      fileName: "after-real-cancel.pdf",
      format: "pdf",
      content: samplePdf,
    });
    expect(doc.status).toBe("ready");
    expect(doc.segments[0]?.text).toBe("Supervised Worker Test Document");
  }, 20_000);
});
