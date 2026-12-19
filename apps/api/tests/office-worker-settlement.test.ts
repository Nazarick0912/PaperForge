import { ChildProcess, spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import type { SourceDocument } from "@paperforge/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNativeOfficeDocumentExtractor } from "../src/services/documents/office/supervisor.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: vi.fn(() => {
    throw new Error("Unexpected watchdog spawn");
  }),
}));

const result: SourceDocument = {
  id: "f0000001-000a-4a01-8a01-000000000001",
  fileName: "settlement.docx",
  format: "docx",
  status: "ready",
  segments: [{ id: "f0000001-000a-4a11-9a11-000000000001", text: "Valid provisional text" }],
  warnings: [],
};
const input = {
  fileName: result.fileName,
  format: "docx" as const,
  content: buildSimpleDocx(["Valid provisional text"]),
};

function createHarness(deadlineMs = 60_000) {
  const onWatchdogSpawned = vi.fn<(info: { jobId: string }) => void>();
  const onWorkerExited = vi.fn();
  const extractor = createNativeOfficeDocumentExtractor({
    limits: { nativeExtractionDeadlineMs: deadlineMs },
    lifecycleObserver: { onWatchdogSpawned, onWorkerExited },
  });

  const start = (signal?: AbortSignal) => {
    // Real event emitter with controlled lifecycle events. No subprocess is started.
    const watchdog = Object.assign(new ChildProcess(), {
      pid: 1001,
      connected: true,
      stdin: new PassThrough(),
      send: vi.fn(() => true),
      kill: vi.fn(() => true),
    });
    vi.mocked(spawn).mockReturnValueOnce(watchdog);
    const operation = extractor.extract(input, { signal });
    const onSuccess = vi.fn();
    const onFailure = vi.fn();
    void operation.then(onSuccess, onFailure);
    watchdog.emit("spawn");
    const { jobId } = onWatchdogSpawned.mock.lastCall![0];
    watchdog.emit("message", { type: "watchdog-worker-spawned", jobId, workerPid: 1002 });
    watchdog.emit("message", { type: "ready", jobId });

    return {
      operation,
      onSuccess,
      onFailure,
      sendResult: (payloadJson = JSON.stringify(result)) => {
        watchdog.emit("message", { type: "result", jobId, payloadJson });
      },
      confirmWorkerExit: (forcedKill = false) => {
        watchdog.emit("message", {
          type: "watchdog-worker-exited",
          jobId,
          workerPid: 1002,
          exitCode: 0,
          exitSignal: null,
          forcedKill,
        });
      },
      exitWatchdog: () => {
        Object.assign(watchdog, { exitCode: 0 });
        watchdog.emit("exit", 0, null);
      },
      closeWatchdog: () => {
        Object.assign(watchdog, { connected: false });
        watchdog.emit("disconnect");
        watchdog.emit("close", 0, null);
      },
    };
  };

  return { extractor, start, onWorkerExited };
}

afterEach(() => {
  vi.mocked(spawn).mockReset();
  vi.useRealTimers();
});

describe("OBS-45-19 Office watchdog settlement", () => {
  it.each(["before", "after"] as const)(
    "accepts worker-exit confirmation arriving %s watchdog exit and releases admission once",
    async (order) => {
      const { extractor, start, onWorkerExited } = createHarness();
      const first = start();
      first.sendResult();
      if (order === "before") first.confirmWorkerExit();
      first.exitWatchdog();

      await expect(extractor.extract(input)).rejects.toMatchObject({
        extractionReason: "WORKER_BUSY",
      });
      expect(first.onSuccess).not.toHaveBeenCalled();
      expect(first.onFailure).not.toHaveBeenCalled();
      if (order === "after") {
        first.confirmWorkerExit();
        await expect(extractor.extract(input)).rejects.toMatchObject({
          extractionReason: "WORKER_BUSY",
        });
        expect(first.onSuccess).not.toHaveBeenCalled();
        expect(first.onFailure).not.toHaveBeenCalled();
      }
      expect(extractor.active).toBe(true);
      expect(onWorkerExited).toHaveBeenCalledTimes(1);

      first.closeWatchdog();
      await expect(first.operation).resolves.toEqual(result);
      expect(extractor.active).toBe(false);
      expect(first.onSuccess).toHaveBeenCalledTimes(1);

      const second = start();
      first.sendResult("invalid late payload");
      first.confirmWorkerExit();
      first.closeWatchdog();
      expect(onWorkerExited).toHaveBeenCalledTimes(1);
      expect(first.onFailure).not.toHaveBeenCalled();
      expect(extractor.active).toBe(true);

      second.sendResult();
      second.confirmWorkerExit();
      second.exitWatchdog();
      second.closeWatchdog();
      await expect(second.operation).resolves.toEqual(result);
      expect(onWorkerExited).toHaveBeenCalledTimes(2);
      expect(extractor.active).toBe(false);
    },
  );

  it("fails closed when communication ends without worker cleanup confirmation", async () => {
    const { extractor, start, onWorkerExited } = createHarness();
    const job = start();
    job.sendResult();
    job.exitWatchdog();
    job.closeWatchdog();
    await expect(job.operation).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
      message: expect.stringContaining("cleanup could not be confirmed"),
    });

    job.confirmWorkerExit();
    expect(onWorkerExited).not.toHaveBeenCalled();
    expect(extractor.active).toBe(true);
    await expect(extractor.extract(input)).rejects.toMatchObject({
      extractionReason: "WORKER_OPERATIONAL_FAILURE",
      message: expect.stringContaining("cleanup could not be confirmed"),
    });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("keeps admission available when a failed watchdog spawn emits error and close", async () => {
    const { extractor, start } = createHarness();
    const watchdog = new ChildProcess();
    vi.mocked(spawn).mockReturnValueOnce(watchdog);
    const operation = extractor.extract(input);
    watchdog.emit("error", new Error("Fixture watchdog failed to launch"));
    watchdog.emit("close", -1, null);
    await expect(operation).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      message: expect.stringContaining("Failed to spawn native Office watchdog"),
    });
    expect(extractor.active).toBe(false);

    const next = start();
    next.sendResult();
    next.confirmWorkerExit();
    next.exitWatchdog();
    next.closeWatchdog();
    await expect(next.operation).resolves.toEqual(result);
    expect(extractor.active).toBe(false);
  });

  it.each(["missing result", "invalid result", "forced worker exit"] as const)(
    "rejects %s even when cleanup is confirmed after watchdog exit",
    async (failure) => {
      const { extractor, start } = createHarness();
      const job = start();
      if (failure === "invalid result") job.sendResult("{}");
      if (failure === "forced worker exit") job.sendResult();
      job.exitWatchdog();
      job.confirmWorkerExit(failure === "forced worker exit");
      job.closeWatchdog();
      await expect(job.operation).rejects.toMatchObject({
        code: failure === "invalid result" ? "INVALID_OUTPUT" : "INTERNAL_ERROR",
        extractionReason: "WORKER_OPERATIONAL_FAILURE",
      });
      expect(extractor.active).toBe(false);
    },
  );

  it.each(["cancellation", "deadline"] as const)(
    "rejects a provisional result after %s while waiting for cleanup",
    async (failure) => {
      vi.useFakeTimers();
      const { extractor, start } = createHarness(100);
      const controller = new AbortController();
      const job = start(controller.signal);
      job.sendResult();
      job.exitWatchdog();
      if (failure === "cancellation") controller.abort();
      else await vi.advanceTimersByTimeAsync(100);
      job.confirmWorkerExit();
      job.closeWatchdog();
      await expect(job.operation).rejects.toMatchObject({
        extractionReason:
          failure === "cancellation" ? "CALLER_CANCELLED" : "EXTRACTION_DEADLINE_EXCEEDED",
      });
      expect(extractor.active).toBe(false);
    },
  );
});
