import { ServiceError } from "../../errors.js";
import { extractNativePdfDocument } from "./extractor.js";
import {
  ParentToWorkerMessageSchema,
  type ParentToWorkerMessage,
  type WorkerErrorMessageSchema,
  type WorkerToParentMessage,
} from "./types.js";
import type { z } from "zod";

type WorkerErrorCode = z.infer<typeof WorkerErrorMessageSchema>["code"];

function toWorkerErrorCode(code: ServiceError["code"]): WorkerErrorCode {
  if (code === "SOURCE_UNUSABLE") {
    return "INTERNAL_ERROR";
  }
  return code;
}

function sendIpcAndExit(message: WorkerToParentMessage, exitCode: number): void {
  if (typeof process.send !== "function" || !process.connected) {
    process.exit(exitCode);
    return;
  }

  let finished = false;
  const finish = (): void => {
    if (finished) {
      return;
    }
    finished = true;
    process.exit(exitCode);
  };

  // Bound IPC flush wait so a broken channel cannot hang the child indefinitely.
  const flushTimer = setTimeout(finish, 250);
  flushTimer.unref();

  try {
    process.send(message, undefined, undefined, () => {
      clearTimeout(flushTimer);
      finish();
    });
  } catch {
    clearTimeout(flushTimer);
    finish();
  }
}

function readBoundedStdin(
  expectedByteLength: number,
  maxByteLength: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    if (expectedByteLength > maxByteLength) {
      reject(
        new ServiceError(
          "INVALID_INPUT",
          `PDF input size (${expectedByteLength} bytes) exceeds the ${maxByteLength}-byte limit.`,
        ),
      );
      return;
    }

    if (signal.aborted) {
      reject(new ServiceError("CANCELLED", "Native PDF extraction was cancelled."));
      return;
    }

    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    let settled = false;

    const cleanup = (): void => {
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.off("error", onError);
      signal.removeEventListener("abort", onAbort);
    };

    const fail = (error: ServiceError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      process.stdin.destroy();
      reject(error);
    };

    const onAbort = (): void => {
      fail(new ServiceError("CANCELLED", "Native PDF extraction was cancelled."));
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      receivedBytes += buf.byteLength;
      if (receivedBytes > maxByteLength || receivedBytes > expectedByteLength) {
        fail(
          new ServiceError(
            "INVALID_INPUT",
            "Received PDF stream exceeded expected or maximum allowed byte length.",
          ),
        );
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      if (receivedBytes !== expectedByteLength) {
        fail(
          new ServiceError(
            "INVALID_INPUT",
            `PDF byte stream truncated (expected ${expectedByteLength} bytes, received ${receivedBytes}).`,
          ),
        );
        return;
      }
      settled = true;
      cleanup();
      const combined = Buffer.concat(chunks, receivedBytes);
      resolve(new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength));
    };

    const onError = (err: Error): void => {
      fail(
        new ServiceError(
          "INTERNAL_ERROR",
          `Worker failed reading PDF input stream: ${err.message}`,
        ),
      );
    };

    signal.addEventListener("abort", onAbort, { once: true });
    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("error", onError);
    process.stdin.resume();
  });
}

function runWorker(): void {
  const expectedJobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
  if (!expectedJobId || typeof process.send !== "function") {
    process.exit(1);
    return;
  }

  // Hold stdin paused until the parent delivers validated limits in the `start` IPC message.
  process.stdin.pause();

  const abortController = new AbortController();
  let started = false;
  let completed = false;

  const failAndExit = (error: unknown): void => {
    if (completed) {
      return;
    }
    completed = true;
    const serviceError =
      error instanceof ServiceError
        ? error
        : new ServiceError(
            abortController.signal.aborted ? "CANCELLED" : "INTERNAL_ERROR",
            error instanceof Error ? error.message : String(error),
          );

    sendIpcAndExit(
      {
        type: "error",
        jobId: expectedJobId,
        code: toWorkerErrorCode(serviceError.code),
        message: serviceError.message,
        retryable: serviceError.retryable,
      },
      0,
    );
  };

  process.on("disconnect", () => {
    abortController.abort(new Error("Parent supervisor disconnected"));
    if (!completed) {
      completed = true;
      process.exit(1);
    }
  });

  process.on("SIGTERM", () => {
    abortController.abort(new Error("Worker received SIGTERM"));
  });

  process.on("SIGINT", () => {
    abortController.abort(new Error("Worker received SIGINT"));
  });

  process.on("uncaughtException", (err) => {
    failAndExit(new ServiceError("INTERNAL_ERROR", `Uncaught worker exception: ${err.message}`));
  });

  process.on("unhandledRejection", (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    failAndExit(new ServiceError("INTERNAL_ERROR", `Unhandled worker rejection: ${msg}`));
  });

  process.on("message", (raw: unknown) => {
    const parsed = ParentToWorkerMessageSchema.safeParse(raw);
    if (!parsed.success) {
      failAndExit(
        new ServiceError(
          "INVALID_INPUT",
          "Worker received an invalid supervisor protocol message.",
        ),
      );
      return;
    }

    const message: ParentToWorkerMessage = parsed.data;
    if (message.jobId !== expectedJobId) {
      failAndExit(
        new ServiceError("INVALID_INPUT", "Worker received a message with mismatched jobId."),
      );
      return;
    }

    if (message.type === "cancel") {
      abortController.abort(new Error(message.reason));
      return;
    }

    if (started) {
      return;
    }
    started = true;

    void (async () => {
      try {
        const pdfBytes = await readBoundedStdin(
          message.expectedByteLength,
          message.limits.maxInputFileBytes,
          abortController.signal,
        );

        let renderPlanJsonBytes = 0;

        const { document, visualManifest } = await extractNativePdfDocument({
          fileName: message.fileName,
          content: pdfBytes,
          limits: message.limits,
          signal: abortController.signal,
          ...(message.visualRendering !== undefined
            ? {
                visualRendering: {
                  stagingDir: message.visualRendering.stagingDir,
                  jobId: expectedJobId,
                },
                onRenderPlan: (plan) => {
                  if (abortController.signal.aborted || completed) {
                    return;
                  }
                  const renderPlanJson = JSON.stringify(plan);
                  renderPlanJsonBytes = Buffer.byteLength(renderPlanJson, "utf8");
                  if (renderPlanJsonBytes > message.limits.maxWorkerResultBytes) {
                    throw new ServiceError(
                      "INVALID_OUTPUT",
                      `Visual render plan JSON (${renderPlanJsonBytes} bytes) exceeds the ${message.limits.maxWorkerResultBytes}-byte worker result limit.`,
                    );
                  }
                  if (typeof process.send === "function" && process.connected) {
                    process.send({
                      type: "render-plan",
                      jobId: expectedJobId,
                      renderPlanJson,
                    } satisfies WorkerToParentMessage);
                  }
                },
              }
            : {}),
          onStage: (stage, pageNumber) => {
            if (typeof process.send === "function" && process.connected && !completed) {
              try {
                process.send({
                  type: "stage",
                  jobId: expectedJobId,
                  stage,
                  ...(pageNumber !== undefined ? { pageNumber } : {}),
                } satisfies WorkerToParentMessage);
              } catch {
                // Ignore non-fatal telemetry send errors if channel is closing
              }
            }
          },
        });

        if (abortController.signal.aborted || completed) {
          failAndExit(new ServiceError("CANCELLED", "Native PDF extraction was cancelled."));
          return;
        }

        const payloadJson = JSON.stringify(document);
        const visualManifestJson =
          visualManifest !== undefined ? JSON.stringify(visualManifest) : undefined;
        const payloadBytes =
          renderPlanJsonBytes +
          Buffer.byteLength(payloadJson, "utf8") +
          (visualManifestJson !== undefined ? Buffer.byteLength(visualManifestJson, "utf8") : 0);
        if (payloadBytes > message.limits.maxWorkerResultBytes) {
          failAndExit(
            new ServiceError(
              "INVALID_OUTPUT",
              `Extracted SourceDocument JSON (${payloadBytes} bytes) exceeds the ${message.limits.maxWorkerResultBytes}-byte worker result limit.`,
            ),
          );
          return;
        }

        completed = true;
        sendIpcAndExit(
          {
            type: "result",
            jobId: expectedJobId,
            payloadJson,
            ...(visualManifestJson !== undefined ? { visualManifestJson } : {}),
          },
          0,
        );
      } catch (error) {
        failAndExit(error);
      }
    })();
  });

  // Notify parent that worker process loaded and entered active IPC loop.
  process.send({ type: "ready", jobId: expectedJobId } satisfies WorkerToParentMessage);
}

runWorker();
