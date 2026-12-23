import type { z } from "zod";
import { ServiceError } from "../../errors.js";
import { extractNativeDocxDocument } from "./docx-extractor.js";
import { OoxmlSecurityError } from "./ooxml-security.js";
import { extractNativePptxDocument } from "./pptx-extractor.js";
import {
  ParentToOfficeWorkerMessageSchema,
  type OfficeWorkerErrorCodeSchema,
  type OfficeWorkerToParentMessage,
  type ParentToOfficeWorkerMessage,
} from "./types.js";

type WorkerErrorCode = z.infer<typeof OfficeWorkerErrorCodeSchema>;

function toWorkerError(
  error: unknown,
  aborted: boolean,
): {
  readonly code: WorkerErrorCode;
  readonly message: string;
  readonly retryable: boolean;
} {
  if (error instanceof OoxmlSecurityError) {
    if (error.code === "CANCELLED") {
      return { code: "CANCELLED", message: error.message, retryable: false };
    }
    if (error.code === "UNSUPPORTED_FILE_TYPE") {
      return { code: "UNSUPPORTED_FORMAT", message: error.message, retryable: false };
    }
    return { code: "INVALID_INPUT", message: error.message, retryable: false };
  }
  if (error instanceof ServiceError) {
    const code: WorkerErrorCode = error.code === "SOURCE_UNUSABLE" ? "INTERNAL_ERROR" : error.code;
    return { code, message: error.message, retryable: error.retryable };
  }
  return {
    code: aborted ? "CANCELLED" : "INTERNAL_ERROR",
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
  };
}

function sendIpcAndExit(message: OfficeWorkerToParentMessage, exitCode: number): void {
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
          `Office document size (${expectedByteLength} bytes) exceeds the ${maxByteLength}-byte limit.`,
        ),
      );
      return;
    }

    if (signal.aborted) {
      reject(new ServiceError("CANCELLED", "Native Office extraction was cancelled."));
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
      fail(new ServiceError("CANCELLED", "Native Office extraction was cancelled."));
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      receivedBytes += buf.byteLength;
      if (receivedBytes > maxByteLength || receivedBytes > expectedByteLength) {
        fail(
          new ServiceError(
            "INVALID_INPUT",
            "Received Office byte stream exceeded expected or maximum allowed byte length.",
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
            `Office byte stream truncated (expected ${expectedByteLength} bytes, received ${receivedBytes}).`,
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
          `Worker failed reading Office input stream: ${err.message}`,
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

function runOfficeWorker(): void {
  const expectedJobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
  if (!expectedJobId || typeof process.send !== "function") {
    process.exit(1);
    return;
  }

  process.stdin.pause();

  const abortController = new AbortController();
  let started = false;
  let completed = false;

  const failAndExit = (error: unknown): void => {
    if (completed) {
      return;
    }
    completed = true;
    const mapped = toWorkerError(error, abortController.signal.aborted);
    sendIpcAndExit(
      {
        type: "error",
        jobId: expectedJobId,
        code: mapped.code,
        message: mapped.message,
        retryable: mapped.retryable,
      },
      1,
    );
  };

  process.on("disconnect", () => {
    abortController.abort(new Error("Watchdog IPC disconnected"));
    if (!completed) {
      process.exit(1);
    }
  });

  process.on("SIGTERM", () => {
    abortController.abort(new Error("Received SIGTERM"));
  });

  process.on("SIGINT", () => {
    abortController.abort(new Error("Received SIGINT"));
  });

  process.on("uncaughtException", (err) => {
    failAndExit(err);
  });

  process.on("unhandledRejection", (reason) => {
    failAndExit(reason);
  });

  process.on("message", (rawMessage: unknown) => {
    const parsed = ParentToOfficeWorkerMessageSchema.safeParse(rawMessage);
    if (!parsed.success) {
      failAndExit(new ServiceError("INVALID_INPUT", "Invalid parent IPC command."));
      return;
    }

    const message: ParentToOfficeWorkerMessage = parsed.data;
    if (message.jobId !== expectedJobId) {
      failAndExit(new ServiceError("INVALID_INPUT", "Parent IPC jobId mismatch."));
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
        const bytes = await readBoundedStdin(
          message.expectedByteLength,
          message.limits.maxInputFileBytes,
          abortController.signal,
        );

        const preparation = message.visualStagingDir
          ? (await import("./prepare-visuals.js")).createOfficeVisualPreparation(
              message.visualStagingDir,
              abortController.signal,
              message.limits.maxStagedVisualAssetsPerDocument,
            )
          : undefined;
        const extractionOptions = {
          limits: message.limits,
          signal: abortController.signal,
          ...(preparation ? { collectImage: preparation.collectImage } : {}),
        };
        const nativeDocument =
          message.format === "pptx"
            ? extractNativePptxDocument(
                { fileName: message.fileName, content: bytes },
                extractionOptions,
              )
            : extractNativeDocxDocument(
                { fileName: message.fileName, content: bytes },
                extractionOptions,
              );

        const document = preparation ? await preparation.prepare(nativeDocument) : nativeDocument;

        if (abortController.signal.aborted) {
          throw new ServiceError("CANCELLED", "Native Office extraction was cancelled.");
        }

        const payloadJson = JSON.stringify(document);
        const payloadBytes = Buffer.byteLength(payloadJson, "utf8");
        if (payloadBytes > message.limits.maxWorkerResultBytes) {
          throw new ServiceError(
            "INVALID_OUTPUT",
            `Office worker result payload (${payloadBytes} bytes) exceeded the ${message.limits.maxWorkerResultBytes}-byte limit.`,
          );
        }

        if (completed) {
          return;
        }
        completed = true;
        sendIpcAndExit(
          {
            type: "result",
            jobId: expectedJobId,
            payloadJson,
          },
          0,
        );
      } catch (err) {
        failAndExit(err);
      }
    })();
  });

  try {
    process.send({ type: "ready", jobId: expectedJobId } satisfies OfficeWorkerToParentMessage);
  } catch {
    process.exit(1);
  }
}

runOfficeWorker();
