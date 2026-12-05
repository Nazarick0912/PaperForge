import { z } from "zod";
import { SourceDocumentSchema } from "./source-document.js";

export const IngestionIdSchema = z.uuidv4();

export const INGESTION_INTENT_HEADER = "X-PaperForge-Intent";
export const INGESTION_INTENT_VALUE = "ingestion";

export const AcceptedIngestionJobSchema = z.strictObject({
  jobId: IngestionIdSchema,
  status: z.enum(["queued", "extracting"]),
});

const job = z.strictObject({ jobId: IngestionIdSchema });
export const IngestionJobSchema = z.discriminatedUnion("status", [
  job.extend({ status: z.enum(["queued", "extracting", "finalizing", "cancelling", "cancelled"]) }),
  job.extend({ status: z.literal("completed"), sourceId: IngestionIdSchema }),
  job.extend({
    status: z.literal("failed"),
    failure: z.strictObject({
      code: z.enum([
        "INGESTION_TIMEOUT",
        "NATIVE_TIMEOUT",
        "INVALID_DOCUMENT",
        "SUPERVISION_UNAVAILABLE",
        "EXTRACTION_FAILED",
        "PERSISTENCE_FAILED",
      ]),
      message: z.string().min(1),
    }),
  }),
]);
export type IngestionJob = z.infer<typeof IngestionJobSchema>;

export const SourceRetrievalSchema = z.strictObject({ source: SourceDocumentSchema });
