import {
  AcceptedIngestionJobSchema,
  ExtractionModeSchema,
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  IngestionCapabilitiesResponseSchema,
  IngestionIdSchema,
  IngestionJobSchema,
  SourceListSchema,
  SourceAssignmentSchema,
  SourceMetadataResponseSchema,
  SourceMetadataUpdateSchema,
  SourceRetrievalSchema,
  summarizeExtraction,
  type ExtractionMode,
  type IngestionAccountingSummary,
  type SourceDocument,
  type SourceList,
} from "@paperforge/shared";
import { Hono } from "hono";
import type { AppEnv } from "../config/env.js";
import { currentOwnerId, type SourceDeletionResult } from "../infrastructure/database/index.js";
import type { createRepositories } from "../infrastructure/database/repositories.js";
import { createErrorResponse } from "../middleware/errors.js";
import { readJsonRequest } from "../middleware/json.js";
import { createLocalOnlyMiddleware } from "../middleware/local-only.js";
import type { IngestionJobs } from "../services/documents/ingestion-jobs.js";
import {
  DocumentUploadError,
  readDocumentUpload,
} from "../services/documents/upload-validation.js";
import { parseMetadataQuery } from "./metadata-query.js";

export type ReadSourceVisualAssetResult =
  | {
      readonly kind: "ok";
      readonly bytes: Uint8Array;
      readonly mimeType: "image/png" | "image/jpeg";
    }
  | { readonly kind: "not-found" }
  | { readonly kind: "integrity-error" };

export interface IngestionRouteDependencies {
  jobs: Pick<IngestionJobs, "admit" | "get" | "cancel"> &
    Partial<Pick<IngestionJobs, "getCapabilities" | "processing">>;
  deleteUploadedSource?(id: string, confirmedPlans?: string): SourceDeletionResult;
  readSource(id: string): SourceDocument | undefined;
  readUnderstanding?: ReturnType<typeof createRepositories>["sources"]["understanding"];
  listSources?(cursor?: string): SourceList;
  assignCourse?: ReturnType<typeof createRepositories>["sources"]["assignCourse"];
  updateSourceMetadata?: ReturnType<typeof createRepositories>["sources"]["updateMetadata"];
  readSourceAccountingSummary?(sourceId: string): IngestionAccountingSummary | undefined;
  readSourceVisualAsset?(sourceId: string, assetId: string): ReadSourceVisualAssetResult;
}

const UNCONFIRMED_PLANS_HEADER = "X-PaperForge-Unconfirmed-Plans";
const MAX_NAMED_ITEMS = 3;
const BUSY_RETRY_SECONDS = "5";

function nameSome(names: readonly string[]): string {
  const rest = names.length - MAX_NAMED_ITEMS;
  const shown = rest > 0 ? [...names.slice(0, MAX_NAMED_ITEMS), `${rest} more`] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown.join();
}

const USE_LABELS = {
  exam: "exam",
  quiz: "quiz",
  presentation: "presentation",
  "confirmed-plan": "confirmed exam plan",
} as const;

function inUseMessage({
  uses,
  otherRecords,
  usageRecords,
}: Extract<SourceDeletionResult, { kind: "in-use" }>): string {
  if (uses.length === 0) {
    return "This document can't be deleted. PaperForge keeps records that depend on it, and they can't be removed from your library.";
  }
  const names = nameSome(uses.map((use) => `the ${USE_LABELS[use.kind]} “${use.title}”`));
  let next = `Delete ${uses.length === 1 ? "it" : "them"} first, then try again.`;
  if (uses.some((use) => !use.removable))
    next =
      "PaperForge keeps confirmed exam plans and the exams made from them, so this document can't be deleted.";
  else if (otherRecords)
    next =
      "PaperForge also keeps other records that depend on it, so this document can't be deleted.";
  else if (usageRecords)
    next = "It is also linked to an AI usage record and must be kept for accounting.";
  return `This document is used by ${names}. ${next}`;
}

function unconfirmedPlansMessage({
  titles,
  changed,
}: Extract<SourceDeletionResult, { kind: "unconfirmed-plans" }>): string {
  const names = nameSome(titles.map((title) => `“${title}”`));
  return (
    (changed ? "Something changed since the last warning, so nothing was deleted. " : "") +
    (titles.length === 1
      ? `This document has an unconfirmed exam plan, ${names}. Deleting the document also deletes that plan.`
      : `This document has ${titles.length} unconfirmed exam plans: ${names}. Deleting the document also deletes those plans.`)
  );
}

export function createIngestionRoutes(
  config: AppEnv,
  {
    jobs,
    readSource,
    readUnderstanding,
    listSources,
    assignCourse,
    updateSourceMetadata,
    deleteUploadedSource,
    readSourceAccountingSummary,
    readSourceVisualAsset,
  }: IngestionRouteDependencies,
  sourceConsumersBusy: () => boolean = () => false,
) {
  const routes = new Hono();
  const localOnly = createLocalOnlyMiddleware(config, {
    intentHeader: INGESTION_INTENT_HEADER,
    intentValue: INGESTION_INTENT_VALUE,
    protectedMethods: ["POST", "PATCH", "DELETE"],
    deniedMessage: "The request lacks permitted local ingestion intent.",
  });

  routes.use("/sources/*", localOnly);
  routes.use("/sources", localOnly);
  routes.use("/ingestion-jobs/*", localOnly);

  routes.get("/sources", (c) => {
    const cursors = c.req.queries("cursor") ?? [];
    const cursor = cursors[0];
    if (
      cursors.length > 1 ||
      (cursor !== undefined && !IngestionIdSchema.safeParse(cursor).success)
    ) {
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid source listing cursor.");
    }
    if (!listSources) {
      return createErrorResponse(c, 503, "HTTP_ERROR", "Source listing is unavailable.");
    }
    return c.json(SourceListSchema.parse(listSources(cursor)));
  });

  routes.get("/sources/ingestion-capabilities", (c) => {
    const capabilities = jobs.getCapabilities
      ? jobs.getCapabilities()
      : {
          defaultMode: "native-only" as const,
          hybridAvailable: false,
          unavailableReason: "Hybrid visual extraction is not enabled on this server.",
        };
    return c.json(IngestionCapabilitiesResponseSchema.parse(capabilities));
  });

  routes.post("/sources/upload", async (c) => {
    const owner = c.req.header("X-PaperForge-Upload-Owner");
    if (owner !== undefined && owner !== currentOwnerId())
      return createErrorResponse(c, 412, "HTTP_ERROR", "You signed in to another account.");
    const metadata = parseMetadataQuery(c.req.url);
    if (!metadata.success)
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid document metadata query.");
    const rawModeHeader = c.req.header(INGESTION_EXTRACTION_MODE_HEADER);
    let mode: ExtractionMode = "native-only";
    if (rawModeHeader !== undefined) {
      const parsedMode = ExtractionModeSchema.safeParse(rawModeHeader.trim());
      if (!parsedMode.success) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          'Use "native-only" or "hybrid" for the extraction mode header.',
        );
      }
      mode = parsedMode.data;
    }

    const consentHeader = c.req.header(INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER)?.trim();
    const admission =
      mode === "hybrid"
        ? jobs.admit({
            mode: "hybrid",
            metadata: metadata.data,
            ...(consentHeader === INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE
              ? {
                  liveInferenceAuthorization: {
                    authorized: true as const,
                    purpose: "educator-explicit-hybrid-upload",
                  },
                }
              : {}),
          })
        : jobs.admit(metadata.data === undefined ? undefined : { metadata: metadata.data });

    if (admission.kind === "busy") {
      return createErrorResponse(
        c,
        409,
        "INGESTION_BUSY",
        "PaperForge is reading another document. Try again in a few seconds.",
        { "Retry-After": BUSY_RETRY_SECONDS },
      );
    }
    if (admission.kind === "hybrid-unauthorized") {
      return createErrorResponse(c, 403, "HTTP_ERROR", admission.message);
    }
    if (admission.kind === "hybrid-unavailable") {
      return createErrorResponse(c, 503, "HTTP_ERROR", admission.message);
    }
    if (admission.kind === "unavailable") {
      return createErrorResponse(
        c,
        503,
        "HTTP_ERROR",
        "Document ingestion is unavailable while native cleanup is pending or unconfirmed.",
      );
    }
    try {
      const signal = AbortSignal.any([admission.signal, c.req.raw.signal]);
      const input = await readDocumentUpload(c.req.raw, signal);
      if (signal.aborted && !admission.signal.aborted) {
        throw new DocumentUploadError(400, "The upload connection was interrupted.");
      }
      const job = AcceptedIngestionJobSchema.parse(admission.accept(input));
      return c.json(job, 202, { Location: "/api/v1/ingestion-jobs/" + job.jobId });
    } catch (error) {
      if (admission.signal.reason === "deadline") {
        return createErrorResponse(
          c,
          408,
          "HTTP_ERROR",
          "The upload exceeded the ingestion deadline.",
        );
      }
      if (admission.signal.reason === "shutdown") {
        return createErrorResponse(c, 503, "HTTP_ERROR", "PaperForge is shutting down.");
      }
      if (error instanceof DocumentUploadError) {
        return createErrorResponse(
          c,
          error.status,
          error.status === 400 ? "VALIDATION_ERROR" : "HTTP_ERROR",
          error.message,
        );
      }
      throw error;
    } finally {
      admission.abandon();
    }
  });

  routes.on(["GET", "DELETE"], "/ingestion-jobs/:jobId", (c) => {
    const id = IngestionIdSchema.safeParse(c.req.param("jobId"));
    if (!id.success)
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid ingestion job ID.");
    const jobId = id.data.toLowerCase();
    const job = c.req.method === "DELETE" ? jobs.cancel(jobId) : jobs.get(jobId);
    if (!job)
      return createErrorResponse(c, 404, "NOT_FOUND", "The ingestion job is unknown or expired.");
    return c.json(IngestionJobSchema.parse(job));
  });

  routes.get("/sources/:sourceId/assets/:assetId", (c) => {
    const parsedSourceId = IngestionIdSchema.safeParse(c.req.param("sourceId"));
    if (!parsedSourceId.success) {
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid source ID.");
    }
    const parsedAssetId = IngestionIdSchema.safeParse(c.req.param("assetId"));
    if (!parsedAssetId.success) {
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid visual asset ID.");
    }
    if (!readSourceVisualAsset) {
      return createErrorResponse(c, 404, "NOT_FOUND", "The visual asset was not found.");
    }

    const result = readSourceVisualAsset(
      parsedSourceId.data.toLowerCase(),
      parsedAssetId.data.toLowerCase(),
    );
    if (result.kind === "not-found") {
      return createErrorResponse(c, 404, "NOT_FOUND", "The visual asset was not found.");
    }
    if (result.kind === "integrity-error") {
      return createErrorResponse(
        c,
        500,
        "INTERNAL_ERROR",
        "The retained visual asset could not be verified.",
      );
    }

    const body = new Uint8Array(result.bytes);
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": result.mimeType,
        "Content-Length": String(body.byteLength),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  routes.delete("/sources/:sourceId", (c) => {
    if (c.req.header("origin") !== "http://" + c.req.header("host")) {
      return createErrorResponse(
        c,
        403,
        "HTTP_ERROR",
        "Delete documents from the local PaperForge window.",
      );
    }
    const id = IngestionIdSchema.safeParse(c.req.param("sourceId"));
    if (!id.success)
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid source ID.");
    if (!deleteUploadedSource || jobs.processing === undefined) {
      return createErrorResponse(c, 503, "HTTP_ERROR", "Document deletion is unavailable.");
    }
    if (jobs.processing || sourceConsumersBusy()) {
      return createErrorResponse(
        c,
        409,
        "HTTP_ERROR",
        "PaperForge is processing a document or running an authoring operation. Wait for it to finish, then try again.",
      );
    }
    const result = deleteUploadedSource(
      id.data.toLowerCase(),
      c.req.header(UNCONFIRMED_PLANS_HEADER),
    );
    if (typeof result === "object") {
      return result.kind === "in-use"
        ? createErrorResponse(c, 409, "HTTP_ERROR", inUseMessage(result))
        : createErrorResponse(c, 409, "HTTP_ERROR", unconfirmedPlansMessage(result), {
            [UNCONFIRMED_PLANS_HEADER]: result.confirmation,
          });
    }
    switch (result) {
      case "missing":
        return createErrorResponse(
          c,
          404,
          "NOT_FOUND",
          "This document is no longer in the source library.",
        );
      case "protected":
        return createErrorResponse(
          c,
          403,
          "HTTP_ERROR",
          "Only uploaded documents in this workspace can be deleted.",
        );
      case "accounting":
        return createErrorResponse(
          c,
          409,
          "HTTP_ERROR",
          "This document is linked to an AI usage record and must be kept for accounting.",
        );
      case "cleanup-incomplete":
        c.header("X-PaperForge-Cleanup", "incomplete");
        return c.body(null, 204);
      case "deleted":
        return c.body(null, 204);
    }
  });

  routes.patch("/sources", async (c) => {
    const body = await readJsonRequest(c, SourceAssignmentSchema, "Invalid source assignment.");
    if (body.response) return body.response;
    if (!assignCourse)
      return createErrorResponse(c, 503, "HTTP_ERROR", "Source metadata updates are unavailable.");
    return c.json(assignCourse(body.data));
  });

  routes.patch("/sources/:sourceId", async (c) => {
    const id = IngestionIdSchema.safeParse(c.req.param("sourceId"));
    if (!id.success)
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid source ID.");
    const body = await readJsonRequest(c, SourceMetadataUpdateSchema, "Invalid source metadata.");
    if (body.response) return body.response;
    if (!updateSourceMetadata)
      return createErrorResponse(c, 503, "HTTP_ERROR", "Source metadata updates are unavailable.");
    const source = updateSourceMetadata(id.data.toLowerCase(), body.data);
    return source
      ? c.json(SourceMetadataResponseSchema.parse({ source }))
      : createErrorResponse(c, 404, "NOT_FOUND", "The saved source was not found.");
  });

  routes.get("/sources/:sourceId", (c) => {
    const id = IngestionIdSchema.safeParse(c.req.param("sourceId"));
    if (!id.success)
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid source ID.");
    const sourceId = id.data.toLowerCase();
    const source = readSource(sourceId);
    if (!source) return createErrorResponse(c, 404, "NOT_FOUND", "The saved source was not found.");
    const accountingSummary = readSourceAccountingSummary?.(source.id);
    return c.json(
      SourceRetrievalSchema.parse({
        source,
        ...readUnderstanding?.(source.id),
        extractionSummary: summarizeExtraction(source),
        accountingSummary,
      }),
    );
  });

  return routes;
}
