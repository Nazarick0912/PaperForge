import {
  AcceptedIngestionJobSchema,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  IngestionIdSchema,
  IngestionJobSchema,
  SourceRetrievalSchema,
  type SourceDocument,
} from "@paperforge/shared";
import { Hono } from "hono";
import type { AppEnv } from "../config/env.js";
import { createErrorResponse } from "../middleware/errors.js";
import type { IngestionJobs } from "../services/documents/ingestion-jobs.js";
import { PdfUploadError, readPdfUpload } from "../services/documents/upload-validation.js";

export interface IngestionRouteDependencies {
  jobs: Pick<IngestionJobs, "admit" | "get" | "cancel">;
  readSource(id: string): SourceDocument | undefined;
}

export function createIngestionRoutes(
  config: AppEnv,
  { jobs, readSource }: IngestionRouteDependencies,
) {
  const routes = new Hono();
  const hosts = new Set([new URL("http://" + config.HOST + ":" + config.PORT).host]);
  // Vite's development proxy preserves the original Host. Production only uses the API host.
  if (config.NODE_ENV === "development") hosts.add("127.0.0.1:5173");

  routes.use("/sources/*", localOnly);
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

  routes.post("/sources/upload", async (c) => {
    const admission = jobs.admit();
    if (admission.kind === "busy") {
      return createErrorResponse(c, 409, "HTTP_ERROR", "Another PDF ingestion is active.");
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
        "PDF ingestion is unavailable while native cleanup is pending or unconfirmed.",
      );
    }
    try {
      const signal = AbortSignal.any([admission.signal, c.req.raw.signal]);
      const input = await readPdfUpload(c.req.raw, signal);
      if (signal.aborted && !admission.signal.aborted) {
        throw new PdfUploadError(400, "The upload connection was interrupted.");
      }
      const job = AcceptedIngestionJobSchema.parse(admission.accept(input));
      return c.json(job, 202, { Location: "/api/v1/ingestion-jobs/" + job.jobId });
    } catch (error) {
      if (admission.signal.reason === "deadline") {
        return createErrorResponse(
          c,
          408,
          "HTTP_ERROR",
          "The PDF upload exceeded the ingestion deadline.",
        );
      }
      if (admission.signal.reason === "shutdown") {
        return createErrorResponse(c, 503, "HTTP_ERROR", "PaperForge is shutting down.");
      }
      if (error instanceof PdfUploadError) {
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

  routes.get("/sources/:sourceId", (c) => {
    const id = IngestionIdSchema.safeParse(c.req.param("sourceId"));
    if (!id.success)
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid source ID.");
    const source = readSource(id.data.toLowerCase());
    if (!source) return createErrorResponse(c, 404, "NOT_FOUND", "The saved source was not found.");
    return c.json(SourceRetrievalSchema.parse({ source }));
  });

  return routes;
}
