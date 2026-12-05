import { randomUUID } from "node:crypto";
import { SourceDocumentSchema, type IngestionJob, type SourceDocument } from "@paperforge/shared";
import {
  getPdfExtractionFailureReason,
  type DocumentExtractionInput,
  type DocumentExtractor,
} from "./index.js";

type Failure = Extract<IngestionJob, { status: "failed" }>["failure"];
const failureMessages: Record<Failure["code"], string> = {
  INGESTION_TIMEOUT: "The ingestion deadline expired.",
  NATIVE_TIMEOUT: "Native PDF extraction exceeded its time limit.",
  INVALID_DOCUMENT: "The PDF could not be processed as a supported document.",
  SUPERVISION_UNAVAILABLE: "Native PDF supervision is unavailable.",
  EXTRACTION_FAILED: "Native PDF extraction failed.",
  PERSISTENCE_FAILED: "PaperForge could not confirm that the source was saved.",
};

interface IngestionOptions {
  extractor: DocumentExtractor & { readonly active: boolean };
  persist: (source: SourceDocument, content: Uint8Array, checkDeadline: () => void) => void;
  deadlineMs?: number;
  terminalLimit?: number;
  retentionMs?: number;
}

interface ActiveIngestion {
  controller: AbortController;
  job: IngestionJob;
  admittedAt: number;
  deadline: NodeJS.Timeout;
  accepted: boolean;
  finished: Promise<void>;
  finish: () => void;
}

export class IngestionJobs {
  private active: ActiveIngestion | undefined;
  private readonly terminal = new Map<string, { job: IngestionJob; finishedAt: number }>();
  private stopping = false;
  private readonly deadlineMs: number;

  constructor(private readonly options: IngestionOptions) {
    this.deadlineMs = options.deadlineMs ?? 5 * 60_000;
  }

  private expireTerminal(): void {
    const cutoff = performance.now() - (this.options.retentionMs ?? 15 * 60_000);
    for (const [id, entry] of this.terminal) {
      if (entry.finishedAt > cutoff && this.terminal.size <= (this.options.terminalLimit ?? 32))
        break;
      this.terminal.delete(id);
    }
  }

  admit() {
    if (this.stopping) return { kind: "unavailable" } as const;
    if (this.active) return { kind: "busy" } as const;
    if (this.options.extractor.active) return { kind: "unavailable" } as const;

    const controller = new AbortController();
    const jobId = randomUUID();
    let resolve!: () => void;
    const promise = new Promise<void>((finish) => {
      resolve = finish;
    });
    const active: ActiveIngestion = {
      controller,
      job: { jobId, status: "queued" },
      admittedAt: performance.now(),
      deadline: setTimeout(() => this.abort(active, "deadline"), this.deadlineMs),
      accepted: false,
      finished: promise,
      finish: resolve,
    };
    active.deadline.unref();
    this.active = active;

    return {
      kind: "admitted",
      signal: controller.signal,
      accept: (input: DocumentExtractionInput) => {
        this.checkDeadline(active);
        active.accepted = true;
        setImmediate(() => {
          void this.run(active, input);
        });
        return { jobId, status: "queued" as const };
      },
      abandon: () => {
        if (!active.accepted) this.finish(active);
      },
    } as const;
  }

  get(jobId: string): IngestionJob | undefined {
    this.expireTerminal();
    if (this.active?.accepted && this.active.job.jobId === jobId) return this.active.job;
    return this.terminal.get(jobId)?.job;
  }

  cancel(jobId: string): IngestionJob | undefined {
    const active = this.active;
    if (active?.accepted && active.job.jobId === jobId) {
      this.abort(active, "user");
    }
    return this.get(jobId);
  }

  async shutdown(): Promise<boolean> {
    this.stopping = true;
    const active = this.active;
    if (active) {
      this.abort(active, "shutdown");
      await active.finished;
    }
    return !this.options.extractor.active;
  }

  private abort(active: ActiveIngestion, cause: "user" | "deadline" | "shutdown"): void {
    if (active.controller.signal.aborted) return;
    if (active.accepted) active.job = { jobId: active.job.jobId, status: "cancelling" };
    active.controller.abort(cause);
  }

  private checkDeadline(active: ActiveIngestion): void {
    if (performance.now() - active.admittedAt >= this.deadlineMs) this.abort(active, "deadline");
    active.controller.signal.throwIfAborted();
  }

  private finish(active: ActiveIngestion, job?: IngestionJob): void {
    clearTimeout(active.deadline);
    if (job) {
      this.terminal.set(job.jobId, { job, finishedAt: performance.now() });
      this.expireTerminal();
    }
    if (this.active === active) this.active = undefined;
    active.finish();
  }

  private async run(active: ActiveIngestion, input: DocumentExtractionInput): Promise<void> {
    const { jobId } = active.job;
    let finalizing = false;
    let outcome: IngestionJob;
    try {
      this.checkDeadline(active);
      active.job = { jobId, status: "extracting" };
      const extracted = await this.options.extractor.extract(input, {
        signal: active.controller.signal,
      });
      this.checkDeadline(active);
      const source = SourceDocumentSchema.parse(extracted);
      if (source.format !== "pdf" || source.id === jobId)
        throw new Error("Invalid PDF worker result");
      this.checkDeadline(active);
      finalizing = true;
      active.job = { jobId, status: "finalizing" };
      this.options.persist(source, input.content, () => this.checkDeadline(active));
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
              : this.extractionFailure(error);
        outcome = { jobId, status: "failed", failure: { code, message: failureMessages[code] } };
      }
    }
    this.finish(active, outcome);
  }

  private extractionFailure(error: unknown): Failure["code"] {
    switch (getPdfExtractionFailureReason(error)) {
      case "EXTRACTION_DEADLINE_EXCEEDED":
        return "NATIVE_TIMEOUT";
      case "INPUT_VALIDATION_FAILED":
        return "INVALID_DOCUMENT";
      case "WORKER_BUSY":
        return "SUPERVISION_UNAVAILABLE";
      default:
        return this.options.extractor.active ? "SUPERVISION_UNAVAILABLE" : "EXTRACTION_FAILED";
    }
  }
}
