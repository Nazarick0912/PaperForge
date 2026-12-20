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
  SourceRetrievalSchema,
  summarizeExtraction,
  type ExtractionMode,
  type IngestionAccountingSummary,
  type SourceDocument,
  type SourceList,
} from "@paperforge/shared";
import { Hono } from "hono";
import type { AppEnv } from "../config/env.js";
import type { PdfDeletionResult } from "../infrastructure/database/index.js";
import { createErrorResponse } from "../middleware/errors.js";
import type { IngestionJobs } from "../services/documents/ingestion-jobs.js";
import {
  DocumentUploadError,
  readDocumentUpload,
} from "../services/documents/upload-validation.js";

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
  deleteUploadedPdf?(id: string): PdfDeletionResult;
  readSource(id: string): SourceDocument | undefined;
  listSources?(cursor?: string): SourceList;
  readSourceAccountingSummary?(sourceId: string): IngestionAccountingSummary | undefined;
  readSourceVisualAsset?(sourceId: string, assetId: string): ReadSourceVisualAssetResult;
}

export function createIngestionRoutes(
  config: AppEnv,
  {
    jobs,
    readSource,
    listSources,
    deleteUploadedPdf,
    readSourceAccountingSummary,
    readSourceVisualAsset,
  }: IngestionRouteDependencies,
  slidesBusy: () => boolean = () => false,
) {
  const routes = new Hono();
  const hosts = new Set([new URL("http://" + config.HOST + ":" + config.PORT).host]);
  // Vite's development proxy preserves the original Host. Production only uses the API host.
  if (config.NODE_ENV === "development") hosts.add("127.0.0.1:5173");

  routes.use("/sources/*", localOnly);
  routes.use("/sources", localOnly);
  routes.use("/ingestion-jobs/*", localOnly);

  async function localOnly(c: import("hono").Context, next: import("hono").Next) {
    c.header("Cache-Control", "no-store");
    const host = c.req.header("host");
    if (!host || !hosts.has(host)) {
      return createErrorResponse(
        c,
        403,
        "HTTP_ERROR",
        "Use the configured PaperForge loopback address.",
      );
    }
    if (c.req.method === "POST" || c.req.method === "DELETE") {
      const origin = c.req.header("origin");
      if (
        c.req.header(INGESTION_INTENT_HEADER) !== INGESTION_INTENT_VALUE ||
        (origin !== undefined && origin !== "http://" + host) ||
        (origin === undefined && c.req.header("sec-fetch-site") !== undefined)
      ) {
        return createErrorResponse(
          c,
          403,
          "HTTP_ERROR",
          "The request lacks permitted local ingestion intent.",
        );
      }
    }
    await next();
  }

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
            ...(consentHeader === INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE
              ? {
                  liveInferenceAuthorization: {
                    authorized: true as const,
                    purpose: "educator-explicit-hybrid-upload",
                  },
                }
              : {}),
          })
        : jobs.admit();

    if (admission.kind === "busy") {
      return createErrorResponse(c, 409, "HTTP_ERROR", "Another document ingestion is active.");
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
        "Delete PDFs from the local PaperForge window.",
      );
    }
    const id = IngestionIdSchema.safeParse(c.req.param("sourceId"));
    if (!id.success)
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid source ID.");
    if (!deleteUploadedPdf || jobs.processing === undefined) {
      return createErrorResponse(c, 503, "HTTP_ERROR", "PDF deletion is unavailable.");
    }
    if (jobs.processing || slidesBusy()) {
      return createErrorResponse(
        c,
        409,
        "HTTP_ERROR",
        "PaperForge is processing a document or working on slides. Wait for it to finish, then try again.",
      );
    }
    switch (deleteUploadedPdf(id.data.toLowerCase())) {
      case "missing":
        return createErrorResponse(
          c,
          404,
          "NOT_FOUND",
          "This PDF is no longer in the source library.",
        );
      case "protected":
        return createErrorResponse(
          c,
          403,
          "HTTP_ERROR",
          "Only uploaded PDFs in this workspace can be deleted.",
        );
      case "in-use":
        return createErrorResponse(
          c,
          409,
          "HTTP_ERROR",
          "This PDF is used by a saved presentation, quiz, exam or blueprint. Remove those references before deleting it.",
        );
      case "accounting":
        return createErrorResponse(
          c,
          409,
          "HTTP_ERROR",
          "This PDF is linked to an AI usage record and must be kept for accounting.",
        );
      case "cleanup-incomplete":
        c.header("X-PaperForge-Cleanup", "incomplete");
        return c.body(null, 204);
      case "deleted":
        return c.body(null, 204);
    }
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
        extractionSummary: summarizeExtraction(source),
        accountingSummary,
      }),
    );
  });

  return routes;
}
