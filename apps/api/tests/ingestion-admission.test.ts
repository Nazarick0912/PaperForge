import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SourceDocument } from "@paperforge/shared";
import { runAsOwner } from "../src/infrastructure/database/index.js";
import type { DocumentExtractionInput } from "../src/services/documents/index.js";
import type {
  HybridIngestionRuntimeOptions,
  RunHybridPdfIngestionParams,
  RunHybridPdfIngestionResult,
} from "../src/services/documents/hybrid-ingestion.js";
import { IngestionJobs, type IngestionOptions } from "../src/services/documents/ingestion-jobs.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";

const runHybrid =
  vi.fn<(params: RunHybridPdfIngestionParams) => Promise<RunHybridPdfIngestionResult>>();
vi.mock("../src/services/documents/hybrid-ingestion.js", async (load) => ({
  ...(await load<typeof import("../src/services/documents/hybrid-ingestion.js")>()),
  runHybridPdfIngestion: (params: RunHybridPdfIngestionParams) => runHybrid(params),
}));

const input: DocumentExtractionInput = {
  fileName: "sample.pdf",
  format: "pdf",
  content: Buffer.from("%PDF-1.7\nSynthetic"),
};
const alice = randomUUID();
const bob = randomUUID();

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** A visual job that keeps the native worker until `rendered`, then reads images until `read`. */
function visualJob() {
  const rendered = deferred<void>();
  const read = deferred<void>();
  runHybrid.mockImplementationOnce(async ({ signal, onStageChange }) => {
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
    onStageChange({ status: "extracting" });
    await Promise.race([rendered.promise, aborted]);
    onStageChange({ status: "extracting-visuals", visualProgress: { completed: 0, total: 1 } });
    await Promise.race([read.promise, aborted]);
    return { source: document(), overviewBlocked: false };
  });
  return { rendered, read };
}

function document(): SourceDocument {
  return { ...createServiceFixtures().sources.instructional, id: randomUUID() };
}

const extract = vi.fn<IngestionOptions["extractor"]["extract"]>();
let workerActive: boolean;
beforeEach(() => {
  workerActive = false;
  extract.mockReset().mockImplementation(async () => document());
  runHybrid.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Lets the last job begin, then runs every timer of the next second. A late start shows too. */
async function settle() {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(1_000);
}

function createJobs(deadlineMs?: number) {
  const extractor = {
    get active() {
      return workerActive;
    },
    extract,
  };
  return new IngestionJobs({
    extractor,
    deadlineMs,
    persist: () => {},
    hybrid: {
      extractor,
      visionService: { providerKind: "openai-compatible" },
      isAvailable: () => ({ available: true }),
    } as unknown as HybridIngestionRuntimeOptions,
  });
}

function admit(jobs: IngestionJobs, owner: string, mode: "native-only" | "hybrid") {
  return runAsOwner(owner, () =>
    jobs.admit({
      mode,
      liveInferenceAuthorization: { authorized: true, purpose: "synthetic test" },
    }),
  );
}
function start(jobs: IngestionJobs, owner: string, mode: "native-only" | "hybrid") {
  const ticket = admit(jobs, owner, mode);
  if (ticket.kind !== "admitted") throw new Error("Expected admission, received " + ticket.kind);
  const { jobId } = ticket.accept(input);
  return {
    jobId,
    status: () => runAsOwner(owner, () => jobs.get(jobId)?.status),
    cancel: () => runAsOwner(owner, () => jobs.cancel(jobId)?.status),
  };
}

it("reads text for one account while another account's images are being read", async () => {
  const jobs = createJobs();
  const { rendered, read } = visualJob();
  const visual = start(jobs, alice, "hybrid");
  rendered.resolve();
  await vi.waitFor(() => expect(visual.status()).toBe("extracting-visuals"));

  const text = start(jobs, bob, "native-only");
  await vi.waitFor(() => expect(text.status()).toBe("completed"));
  expect(visual.status()).toBe("extracting-visuals");
  expect(jobs.processing).toBe(true);
  read.resolve();
  await vi.waitFor(() => expect(visual.status()).toBe("completed"));
  expect(jobs.processing).toBe(false);
});

it("refuses a second job of the same mode as busy and admits it once the first ends", async () => {
  const jobs = createJobs();
  const { rendered, read } = visualJob();
  const visual = start(jobs, alice, "hybrid");
  const pending = deferred<SourceDocument>();
  extract.mockImplementationOnce(() => pending.promise);
  rendered.resolve();
  const text = start(jobs, bob, "native-only");

  expect(admit(jobs, bob, "hybrid").kind).toBe("busy");
  expect(admit(jobs, alice, "native-only").kind).toBe("busy");
  pending.resolve(document());
  await vi.waitFor(() => expect(text.status()).toBe("completed"));
  expect(admit(jobs, bob, "hybrid").kind).toBe("busy");
  const next = admit(jobs, alice, "native-only");
  expect(next.kind).toBe("admitted");
  if (next.kind === "admitted") next.abandon();
  read.resolve();
  await vi.waitFor(() => expect(visual.status()).toBe("completed"));
  expect(admit(jobs, bob, "hybrid").kind).toBe("admitted");
});

it("never runs two native workers at once, whichever job arrives first", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const jobs = createJobs();
  const first = visualJob();
  const visual = start(jobs, alice, "hybrid");
  await vi.waitFor(() => expect(visual.status()).toBe("extracting"));
  const pending = deferred<SourceDocument>();
  extract.mockImplementationOnce(() => pending.promise);
  const text = start(jobs, bob, "native-only");
  await settle();
  expect(text.status()).toBe("queued");
  expect(extract).not.toHaveBeenCalled();

  first.rendered.resolve();
  await vi.waitFor(() => expect(text.status()).toBe("extracting"));
  first.read.resolve();
  await vi.waitFor(() => expect(visual.status()).toBe("completed"));
  visualJob();
  const waiting = start(jobs, alice, "hybrid");
  await settle();
  expect(waiting.status()).toBe("queued");
  expect(runHybrid).toHaveBeenCalledTimes(1);

  pending.resolve(document());
  await vi.waitFor(() => expect(waiting.status()).toBe("extracting"));
  expect(text.status()).toBe("completed");
  await jobs.shutdown();
});

it("cancels only the owner's job while it waits for the worker", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const jobs = createJobs();
  const { rendered, read } = visualJob();
  const visual = start(jobs, alice, "hybrid");
  const text = start(jobs, bob, "native-only");
  await vi.waitFor(() => expect(visual.status()).toBe("extracting"));
  for (const [owner, { jobId }] of [
    [alice, text],
    [bob, visual],
  ] as const) {
    expect(runAsOwner(owner, () => jobs.get(jobId))).toBeUndefined();
    expect(runAsOwner(owner, () => jobs.cancel(jobId))).toBeUndefined();
  }
  expect(text.cancel()).toBe("cancelling");
  await vi.waitFor(() => expect(text.status()).toBe("cancelled"));
  expect(extract).not.toHaveBeenCalled();
  expect(visual.status()).toBe("extracting");

  // The cancelled job must not have taken or released the other job's turn.
  const next = start(jobs, bob, "native-only");
  await settle();
  expect(next.status()).toBe("queued");
  rendered.resolve();
  await vi.waitFor(() => expect(next.status()).toBe("completed"));
  read.resolve();
  await vi.waitFor(() => expect(visual.status()).toBe("completed"));
});

it("counts the wait for the worker towards the job deadline", async () => {
  const jobs = createJobs(100);
  const pending = deferred<SourceDocument>();
  extract.mockImplementationOnce(() => pending.promise);
  const text = start(jobs, bob, "native-only");
  await vi.waitFor(() => expect(text.status()).toBe("extracting"));
  const visual = start(jobs, alice, "hybrid");
  await vi.waitFor(() => expect(visual.status()).toBe("failed"));
  expect(runAsOwner(alice, () => jobs.get(visual.jobId))).toMatchObject({
    failure: { code: "INGESTION_TIMEOUT" },
  });
  expect(runHybrid).not.toHaveBeenCalled();
  pending.resolve(document());
  await vi.waitFor(() => expect(text.status()).toBe("failed"));
});

it("stops both the running and the waiting job on shutdown", async () => {
  const jobs = createJobs();
  visualJob();
  const visual = start(jobs, alice, "hybrid");
  const text = start(jobs, bob, "native-only");
  await vi.waitFor(() => expect(visual.status()).toBe("extracting"));
  expect(await jobs.shutdown()).toBe(true);
  expect([visual.status(), text.status()]).toEqual(["cancelled", "cancelled"]);
  expect(extract).not.toHaveBeenCalled();
  expect(admit(jobs, bob, "native-only").kind).toBe("unavailable");
});

it("reports unconfirmed cleanup as unavailable, not busy, while images are still being read", async () => {
  const jobs = createJobs();
  const { rendered, read } = visualJob();
  const visual = start(jobs, alice, "hybrid");
  rendered.resolve();
  await vi.waitFor(() => expect(visual.status()).toBe("extracting-visuals"));
  extract.mockImplementationOnce(async () => {
    workerActive = true;
    throw new Error("cleanup unconfirmed");
  });
  const text = start(jobs, bob, "native-only");
  await vi.waitFor(() => expect(text.status()).toBe("failed"));
  expect(runAsOwner(bob, () => jobs.get(text.jobId))).toMatchObject({
    failure: { code: "SUPERVISION_UNAVAILABLE" },
  });
  expect(admit(jobs, bob, "native-only").kind).toBe("unavailable");
  read.resolve();
  await vi.waitFor(() => expect(visual.status()).toBe("completed"));
  workerActive = false;
  expect(admit(jobs, bob, "native-only").kind).toBe("admitted");
});

it("does not blame the native worker when image reading fails during another job's extraction", async () => {
  const jobs = createJobs();
  const { rendered, read } = visualJob();
  const visual = start(jobs, alice, "hybrid");
  rendered.resolve();
  await vi.waitFor(() => expect(visual.status()).toBe("extracting-visuals"));
  const pending = deferred<SourceDocument>();
  extract.mockImplementationOnce(() => {
    workerActive = true;
    return pending.promise;
  });
  const text = start(jobs, bob, "native-only");
  await vi.waitFor(() => expect(text.status()).toBe("extracting"));
  read.reject(new Error("synthetic failure"));
  await vi.waitFor(() => expect(visual.status()).toBe("failed"));
  expect(runAsOwner(alice, () => jobs.get(visual.jobId))).toMatchObject({
    failure: { code: "EXTRACTION_FAILED" },
  });
  workerActive = false;
  pending.resolve(document());
  await vi.waitFor(() => expect(text.status()).toBe("completed"));
});
