import { AsyncLocalStorage } from "node:async_hooks";
import { currentOwnerId } from "../../infrastructure/database/ownership.js";
import { randomUUID } from "node:crypto";
import {
  SourceDocumentSchema,
  type DocumentMetadataUpdate,
  type ExtractionMode,
  type IngestionAccountingSummary,
  type IngestionCapabilitiesResponse,
  type IngestionJob,
  type SourceDocument,
} from "@paperforge/shared";
import {
  buildSafeSourceAccountingSummary,
  runHybridPdfIngestion,
  type HybridIngestionRuntimeOptions,
} from "./hybrid-ingestion.js";
import {
  getPdfExtractionFailureReason,
  type DocumentExtractionInput,
  type DocumentExtractor,
  type LiveInferenceAuthorization,
} from "./index.js";

type Failure = Extract<IngestionJob, { status: "failed" }>["failure"];
const failureMessages: Record<Failure["code"], string> = {
  INGESTION_TIMEOUT: "The ingestion deadline expired.",
  NATIVE_TIMEOUT: "Native document extraction exceeded its time limit.",
  INVALID_DOCUMENT: "The uploaded file could not be processed as a supported document.",
  SUPERVISION_UNAVAILABLE: "Native document supervision is unavailable.",
  EXTRACTION_FAILED: "Document extraction failed.",
  PERSISTENCE_FAILED: "PaperForge could not confirm that the source was saved.",
};

export interface IngestionAdmitOptions {
  readonly mode?: ExtractionMode;
  readonly liveInferenceAuthorization?: LiveInferenceAuthorization;
  readonly metadata?: DocumentMetadataUpdate;
}

export interface IngestionOptions {
  extractor: DocumentExtractor & { readonly active: boolean };
  persist: (
    source: SourceDocument,
    content: Uint8Array,
    checkDeadline: () => void,
    metadata?: DocumentMetadataUpdate,
  ) => void;
  hybrid?: HybridIngestionRuntimeOptions;
  digests?: { enqueue(sourceId: string): void; shutdown(): void };
  deadlineMs?: number;
  terminalLimit?: number;
  retentionMs?: number;
}

interface ActiveIngestion {
  owner: string | null;
  controller: AbortController;
  mode: ExtractionMode;
  metadata?: DocumentMetadataUpdate;
  liveInferenceAuthorization?: LiveInferenceAuthorization;
  job: IngestionJob;
  admittedAt: number;
  deadlineMs: number;
  deadline: NodeJS.Timeout;
  accepted: boolean;
  finished: Promise<void>;
  finish: () => void;
}

export class IngestionJobs {
  // One job per mode, so a long visual reading never blocks text-only uploads. This also bounds
  // the server to two buffered documents.
  private readonly active = new Map<ExtractionMode, ActiveIngestion>();
  private worker:
    { job: ActiveIngestion; released: Promise<void>; release: () => void } | undefined;
  private readonly terminal = new Map<
    string,
    { owner: string | null; job: IngestionJob; finishedAt: number }
  >();
  private stopping = false;
  constructor(private readonly options: IngestionOptions) {}

  getCapabilities(): IngestionCapabilitiesResponse {
    if (!this.options.hybrid) {
      return {
        defaultMode: "native-only",
        hybridAvailable: false,
        unavailableReason: "Hybrid visual extraction is not enabled on this server.",
      };
    }
    const availability = this.options.hybrid.isAvailable();
    if (!availability.available) {
      return {
        defaultMode: "native-only",
        hybridAvailable: false,
        unavailableReason:
          availability.reason ?? "Hybrid visual extraction is currently unavailable.",
      };
    }
    return {
      defaultMode: "native-only",
      hybridAvailable: true,
    };
  }

  private expireTerminal(): void {
    const cutoff = performance.now() - (this.options.retentionMs ?? 15 * 60_000);
    for (const [id, entry] of this.terminal) {
      if (entry.finishedAt > cutoff && this.terminal.size <= (this.options.terminalLimit ?? 32))
        break;
      this.terminal.delete(id);
    }
  }

  get processing(): boolean {
    return this.active.size > 0 || this.isAnyExtractorActive();
  }

  private isAnyExtractorActive(): boolean {
    return this.options.extractor.active || (this.options.hybrid?.extractor.active ?? false);
  }

  admit(admitOptions?: IngestionAdmitOptions) {
    const mode: ExtractionMode = admitOptions?.mode ?? "native-only";

    if (mode === "hybrid") {
      if (!this.options.hybrid) {
        return {
          kind: "hybrid-unavailable",
          message: "Hybrid visual extraction is not enabled on this server.",
        } as const;
      }
      const availability = this.options.hybrid.isAvailable();
      if (!availability.available) {
        return {
          kind: "hybrid-unavailable",
          message: availability.reason ?? "Hybrid visual extraction is currently unavailable.",
        } as const;
      }
      const auth = admitOptions?.liveInferenceAuthorization;
      if (auth?.authorized !== true || auth.purpose.trim().length === 0) {
        return {
          kind: "hybrid-unauthorized",
          message:
            "Hybrid extraction requires explicit external visual-processing authorization for this upload.",
        } as const;
      }
    }

    if (this.stopping) return { kind: "unavailable" } as const;
    if (this.active.has(mode)) return { kind: "busy" } as const;
    // A worker still running after its job let go of it has not been confirmed as cleaned up.
    if (!this.worker && this.isAnyExtractorActive()) return { kind: "unavailable" } as const;

    const controller = new AbortController();
    const jobId = randomUUID();
    let resolve!: () => void;
    const promise = new Promise<void>((finish) => {
      resolve = finish;
    });
    const queuedJob: IngestionJob =
      mode === "hybrid" ? { jobId, status: "queued", mode: "hybrid" } : { jobId, status: "queued" };
    const compatible =
      mode === "hybrid" && this.options.hybrid?.visionService.providerKind === "openai-compatible";
    const deadlineMs = this.options.deadlineMs ?? (compatible ? 15 : 5) * 60_000;
    const active: ActiveIngestion = {
      owner: currentOwnerId(),
      controller,
      mode,
      metadata: admitOptions?.metadata,
      ...(admitOptions?.liveInferenceAuthorization !== undefined
        ? { liveInferenceAuthorization: admitOptions.liveInferenceAuthorization }
        : {}),
      job: queuedJob,
      admittedAt: performance.now(),
      deadlineMs,
      deadline: setTimeout(() => this.abort(active, "deadline"), deadlineMs),
      accepted: false,
      finished: promise,
      finish: resolve,
    };
    active.deadline.unref();
    this.active.set(mode, active);

    return {
      kind: "admitted",
      signal: controller.signal,
      accept: AsyncLocalStorage.bind((input: DocumentExtractionInput) => {
        this.checkDeadline(active);
        active.accepted = true;
        setImmediate(() => {
          void this.run(active, input);
        });
        return mode === "hybrid"
          ? { jobId, status: "queued" as const, mode: "hybrid" as const }
          : { jobId, status: "queued" as const };
      }),
      abandon: () => {
        if (!active.accepted) this.finish(active);
      },
    } as const;
  }

  get(jobId: string): IngestionJob | undefined {
    this.expireTerminal();
    const active = this.findActive(jobId);
    if (active) return active.job;
    const entry = this.terminal.get(jobId);
    return entry?.owner === currentOwnerId() ? entry.job : undefined;
  }

  cancel(jobId: string): IngestionJob | undefined {
    const active = this.findActive(jobId);
    if (active) this.abort(active, "user");
    return this.get(jobId);
  }

  private findActive(jobId: string): ActiveIngestion | undefined {
    const owner = currentOwnerId();
    return [...this.active.values()].find(
      (active) => active.accepted && active.owner === owner && active.job.jobId === jobId,
    );
  }

  async shutdown(): Promise<boolean> {
    this.stopping = true;
    this.options.digests?.shutdown();
    const jobs = [...this.active.values()];
    for (const active of jobs) this.abort(active, "shutdown");
    await Promise.all(jobs.map((active) => active.finished));
    return !this.isAnyExtractorActive();
  }

  private abort(active: ActiveIngestion, cause: "user" | "deadline" | "shutdown"): void {
    if (active.controller.signal.aborted) return;
    if (active.accepted) {
      active.job =
        active.mode === "hybrid"
          ? { jobId: active.job.jobId, status: "cancelling", mode: "hybrid" }
          : { jobId: active.job.jobId, status: "cancelling" };
    }
    active.controller.abort(cause);
  }

  private getRemainingDeadlineMs(active: ActiveIngestion): number {
    return Math.max(0, active.deadlineMs - (performance.now() - active.admittedAt));
  }

  private checkDeadline(active: ActiveIngestion): void {
    if (performance.now() - active.admittedAt >= active.deadlineMs) this.abort(active, "deadline");
    active.controller.signal.throwIfAborted();
  }

  /** DEC-002 allows one native worker, so a text-only and a visual job take turns to use it. */
  private async takeWorker(active: ActiveIngestion): Promise<void> {
    this.checkDeadline(active);
    const { signal } = active.controller;
    while (this.worker) {
      const { released } = this.worker;
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
        void released.then(resolve);
      });
      this.checkDeadline(active);
    }
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.worker = { job: active, released, release };
  }

  private releaseWorker(active: ActiveIngestion): void {
    if (this.worker?.job !== active) return;
    const { release } = this.worker;
    this.worker = undefined;
    release();
  }

  private finish(active: ActiveIngestion, job?: IngestionJob): void {
    clearTimeout(active.deadline);
    if (job) {
      this.terminal.set(job.jobId, { owner: active.owner, job, finishedAt: performance.now() });
      this.expireTerminal();
    }
    this.releaseWorker(active);
    this.active.delete(active.mode);
    active.finish();
  }

  private async run(active: ActiveIngestion, input: DocumentExtractionInput): Promise<void> {
    if (active.mode === "hybrid") {
      await this.runHybrid(active, input);
      return;
    }

    const { jobId } = active.job;
    let finalizing = false;
    let outcome: IngestionJob;
    try {
      await this.takeWorker(active);
      active.job = { jobId, status: "extracting" };
      const extracted = await this.options.extractor.extract(input, {
        signal: active.controller.signal,
      });
      this.checkDeadline(active);
      const source = SourceDocumentSchema.parse(extracted);
      if (source.format !== input.format || source.id === jobId)
        throw new Error("Invalid extraction worker result");
      this.checkDeadline(active);
      finalizing = true;
      active.job = { jobId, status: "finalizing" };
      this.options.persist(
        source,
        input.content,
        () => this.checkDeadline(active),
        active.metadata,
      );
      outcome = { jobId, status: "completed", sourceId: source.id };
    } catch (error) {
      const cause: unknown = active.controller.signal.reason;
      if (cause === "user" || cause === "shutdown") {
        outcome = { jobId, status: "cancelled" };
      } else {
        const code =
          cause === "deadline"
            ? "INGESTION_TIMEOUT"
            : finalizing
              ? "PERSISTENCE_FAILED"
              : this.extractionFailure(active, error);
        outcome = { jobId, status: "failed", failure: { code, message: failureMessages[code] } };
      }
    }
    this.finish(active, outcome);
  }

  private async runHybrid(active: ActiveIngestion, input: DocumentExtractionInput): Promise<void> {
    const { jobId } = active.job;
    const hybrid = this.options.hybrid;
    let finalizing = false;
    let prospectiveSourceId: string | undefined;
    let overviewBlocked = false;
    let outcome: IngestionJob;

    try {
      if (!hybrid || !active.liveInferenceAuthorization) {
        throw new Error("Hybrid ingestion runtime or authorization is missing.");
      }

      await this.takeWorker(active);
      const result = await runHybridPdfIngestion({
        jobId,
        input,
        metadata: active.metadata,
        liveInferenceAuthorization: active.liveInferenceAuthorization,
        signal: active.controller.signal,
        getRemainingDeadlineMs: () => this.getRemainingDeadlineMs(active),
        checkDeadline: () => this.checkDeadline(active),
        onProspectiveSourceId: (id) => {
          prospectiveSourceId = id;
        },
        onFinalizingStart: () => {
          finalizing = true;
        },
        onStageChange: (update) => {
          // Native extraction and rendering are over, so a text-only job can start.
          if (update.status === "extracting-visuals" || update.status === "finalizing")
            this.releaseWorker(active);
          if (active.controller.signal.aborted) return;
          active.job = {
            jobId,
            status: update.status,
            mode: "hybrid",
            ...(update.visualProgress !== undefined
              ? { visualProgress: update.visualProgress }
              : {}),
          };
        },
        runtime: hybrid,
      });

      overviewBlocked = result.overviewBlocked;
      outcome = {
        jobId,
        status: "completed",
        sourceId: result.source.id,
        mode: "hybrid",
        ...(result.visualProgress !== undefined ? { visualProgress: result.visualProgress } : {}),
        ...(result.accountingSummary ? { accountingSummary: result.accountingSummary } : {}),
      };
    } catch (error) {
      const cause: unknown = active.controller.signal.reason;
      if (cause === "user" || cause === "shutdown") {
        outcome = { jobId, status: "cancelled", mode: "hybrid" };
      } else {
        const code =
          cause === "deadline"
            ? "INGESTION_TIMEOUT"
            : finalizing
              ? "PERSISTENCE_FAILED"
              : this.extractionFailure(active, error);

        let accountingSummary: IngestionAccountingSummary | undefined;
        if (
          hybrid &&
          hybrid.visionService.providerKind !== "openai-compatible" &&
          prospectiveSourceId !== undefined
        ) {
          try {
            const attempts = hybrid.usageLedger.listForProspectiveSource(prospectiveSourceId);
            if (attempts.length > 0) {
              accountingSummary = buildSafeSourceAccountingSummary(
                hybrid.usageLedger,
                prospectiveSourceId,
              );
            }
          } catch {
            accountingSummary = buildSafeSourceAccountingSummary(
              hybrid.usageLedger,
              prospectiveSourceId,
              { accountingUnavailable: true },
            );
          }
        }

        outcome = {
          jobId,
          status: "failed",
          mode: "hybrid",
          failure: { code, message: failureMessages[code] },
          ...(accountingSummary !== undefined ? { accountingSummary } : {}),
        };
      }
    }

    this.finish(active, outcome);
    if (
      outcome.status === "completed" &&
      active.liveInferenceAuthorization?.authorized &&
      !overviewBlocked
    ) {
      this.options.digests?.enqueue(outcome.sourceId);
    }
  }

  private extractionFailure(active: ActiveIngestion, error: unknown): Failure["code"] {
    switch (getPdfExtractionFailureReason(error)) {
      case "EXTRACTION_DEADLINE_EXCEEDED":
        return "NATIVE_TIMEOUT";
      case "INPUT_VALIDATION_FAILED":
        return "INVALID_DOCUMENT";
      case "WORKER_BUSY":
        return "SUPERVISION_UNAVAILABLE";
      default:
        return this.worker?.job === active && this.isAnyExtractorActive()
          ? "SUPERVISION_UNAVAILABLE"
          : "EXTRACTION_FAILED";
    }
  }
}
