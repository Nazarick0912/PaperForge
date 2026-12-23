import { z } from "zod";
import { ExtractionSummarySchema } from "../extraction-summary.js";
import { SourceMetadataSchema } from "./document-metadata.js";
import { SourceDocumentSchema } from "./source-document.js";
import {
  ExtractionStatusSchema,
  SourceDocumentFormatSchema,
  nonWhitespaceString,
} from "./source-primitives.js";

export const IngestionIdSchema = z.uuidv4();

export const INGESTION_INTENT_HEADER = "X-PaperForge-Intent";
export const INGESTION_INTENT_VALUE = "ingestion";

export const INGESTION_EXTRACTION_MODE_HEADER = "X-PaperForge-Extraction-Mode";
export const INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER = "X-PaperForge-External-Visual-Consent";
export const INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE = "authorized";

export const ExtractionModeSchema = z.enum(["native-only", "hybrid"]);
export type ExtractionMode = z.infer<typeof ExtractionModeSchema>;

export const IngestionCapabilitiesResponseSchema = z.strictObject({
  defaultMode: z.literal("native-only"),
  hybridAvailable: z.boolean(),
  unavailableReason: z.string().min(1).optional(),
});
export type IngestionCapabilitiesResponse = z.infer<typeof IngestionCapabilitiesResponseSchema>;

export const IngestionVisualProgressSchema = z
  .strictObject({
    completed: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })
  .refine(
    (progress) => progress.completed <= progress.total,
    "completed visual target count must not exceed total visual target count",
  );
export type IngestionVisualProgress = z.infer<typeof IngestionVisualProgressSchema>;

export const IngestionAccountingSummarySchema = z.strictObject({
  currency: z.literal("MYR"),
  state: z.enum([
    "no-vision-requests",
    "measured",
    "contains-reserved-or-unknown",
    "accounting-unavailable",
  ]),
  measuredMicroMyr: z.number().int().nonnegative(),
  reservedOrUnknownMicroMyr: z.number().int().nonnegative(),
  committedMicroMyr: z.number().int().nonnegative(),
  activeAttemptCount: z.number().int().nonnegative(),
  measuredCount: z.number().int().nonnegative(),
  unknownOrReservedCount: z.number().int().nonnegative(),
  stoppedByLimit: z.boolean().optional(),
  limitNotice: z.string().min(1).optional(),
  disclaimer: z.string().min(1),
});
export type IngestionAccountingSummary = z.infer<typeof IngestionAccountingSummarySchema>;

export const AcceptedIngestionJobSchema = z.strictObject({
  jobId: IngestionIdSchema,
  status: z.enum(["queued", "extracting"]),
  mode: ExtractionModeSchema.optional(),
});

const job = z.strictObject({ jobId: IngestionIdSchema });
export const IngestionJobSchema = z.discriminatedUnion("status", [
  job.extend({
    status: z.enum([
      "queued",
      "extracting",
      "rendering-visuals",
      "extracting-visuals",
      "finalizing",
      "cancelling",
      "cancelled",
    ]),
    mode: ExtractionModeSchema.optional(),
    visualProgress: IngestionVisualProgressSchema.optional(),
  }),
  job.extend({
    status: z.literal("completed"),
    sourceId: IngestionIdSchema,
    mode: ExtractionModeSchema.optional(),
    visualProgress: IngestionVisualProgressSchema.optional(),
    accountingSummary: IngestionAccountingSummarySchema.optional(),
  }),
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
    mode: ExtractionModeSchema.optional(),
    accountingSummary: IngestionAccountingSummarySchema.optional(),
  }),
]);
export type IngestionJob = z.infer<typeof IngestionJobSchema>;

const unit = z.enum(["page", "slide", "paragraph"]);
const label = nonWhitespaceString("Expected nonempty text");
export const SourceReadinessSchema = z
  .strictObject({
    state: z.enum(["ready", "needs-check", "unusable"]),
    reasons: z.array(
      z.strictObject({
        code: label,
        severity: z.enum(["note", "gap"]),
        message: label,
        location: z.strictObject({ unit, numbers: z.array(z.int().positive()).min(1) }).optional(),
      }),
    ),
  })
  .refine(
    ({ state, reasons }) =>
      state === "unusable" ||
      (state === "needs-check") === reasons.some((reason) => reason.severity === "gap"),
  );
export type SourceReadiness = z.infer<typeof SourceReadinessSchema>;

export const SourceContentSummarySchema = z.strictObject({
  unit: z.enum(["page", "slide", "section"]),
  count: z.int().nonnegative(),
});
export type SourceContentSummary = z.infer<typeof SourceContentSummarySchema>;

export const SourceOverviewSchema = z.strictObject({
  origin: z.enum(["structural", "ai"]),
  summary: label,
  topics: z.array(label),
  sections: z.array(
    z.strictObject({
      title: label,
      summary: label.optional(),
      keyConcepts: z.array(label),
      location: z
        .strictObject({ unit, from: z.int().positive(), to: z.int().positive() })
        .refine((range) => range.to >= range.from)
        .optional(),
      segmentIds: z.array(IngestionIdSchema).min(1),
      characterCount: z.int().positive(),
    }),
  ),
});
export type SourceOverview = z.infer<typeof SourceOverviewSchema>;

const sourceSummary = {
  readiness: SourceReadinessSchema.optional(),
  contentSummary: SourceContentSummarySchema.optional(),
};

export const SourceRetrievalSchema = z.strictObject({
  source: SourceDocumentSchema,
  ...sourceSummary,
  overview: SourceOverviewSchema.optional(),
  extractionSummary: ExtractionSummarySchema.optional(),
  accountingSummary: IngestionAccountingSummarySchema.optional(),
});
export type SourceRetrieval = z.infer<typeof SourceRetrievalSchema>;

export const SOURCE_LIST_PAGE_SIZE = 50;

export const SourceListSchema = z.strictObject({
  sources: z
    .array(
      z.strictObject({
        ...SourceMetadataSchema.omit({ id: true }).partial().shape,
        id: IngestionIdSchema,
        fileName: nonWhitespaceString("Source filename must contain non-whitespace text")
          .max(255)
          .refine((name) => !/[\\/]/.test(name))
          .optional(),
        format: SourceDocumentFormatSchema,
        status: ExtractionStatusSchema,
        segmentCount: z.int().nonnegative(),
        generationEligible: z.boolean().optional(),
        ...sourceSummary,
        warningCount: z.int().nonnegative(),
        retainedVisualCount: z.int().nonnegative(),
        unresolvedVisualCount: z.int().nonnegative(),
      }),
    )
    .max(SOURCE_LIST_PAGE_SIZE),
  nextCursor: IngestionIdSchema.optional(),
});

export type SourceList = z.infer<typeof SourceListSchema>;
