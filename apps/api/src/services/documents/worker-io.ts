import { ServiceError } from "../errors.js";

export function sendIpcAndExit(message: object, exitCode: number): void {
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

export function readBoundedStdin(
  label: "PDF" | "Office",
  expectedByteLength: number,
  maxByteLength: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    if (expectedByteLength > maxByteLength) {
      const inputName = label === "PDF" ? "PDF input" : "Office document";
      reject(
        new ServiceError(
          "INVALID_INPUT",
          `${inputName} size (${expectedByteLength} bytes) exceeds the ${maxByteLength}-byte limit.`,
        ),
      );
      return;
    }

    if (signal.aborted) {
      reject(new ServiceError("CANCELLED", `Native ${label} extraction was cancelled.`));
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
      fail(new ServiceError("CANCELLED", `Native ${label} extraction was cancelled.`));
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      receivedBytes += buf.byteLength;
      if (receivedBytes > maxByteLength || receivedBytes > expectedByteLength) {
        const streamName = label === "PDF" ? "PDF stream" : "Office byte stream";
        fail(
          new ServiceError(
            "INVALID_INPUT",
            `Received ${streamName} exceeded expected or maximum allowed byte length.`,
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
            `${label} byte stream truncated (expected ${expectedByteLength} bytes, received ${receivedBytes}).`,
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
          `Worker failed reading ${label} input stream: ${err.message}`,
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
