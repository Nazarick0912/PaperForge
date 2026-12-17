import {
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintExtractionRequestSchema,
  ExamBlueprintExtractionResponseSchema,
  type ExamBlueprintExtractionResponse,
} from "@paperforge/shared";
import { Hono } from "hono";
import type { AppEnv } from "../../config/env.js";
import { createErrorResponse } from "../../middleware/errors.js";
import { isJsonContentType, readBoundedJsonBody } from "../../middleware/json.js";
import { createLocalOnlyMiddleware } from "../../middleware/local-only.js";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";
import { ServiceError } from "../../services/errors.js";
import { createExamBlueprintExtraction } from "./extract-exam-blueprint.js";

const MAX_EXTRACTION_REQUEST_BYTES = 4 * 1024;
const DEFAULT_EXTRACTION_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_CONCURRENT_EXTRACTIONS = 4;

export interface ExamRouteDependencies {
  readonly sources: InstructionalSourceReader;
  /**
   * Optional override strictly for deterministic backend testing (defaults to
   * `createExamBlueprintExtraction(sources)` using `createOfflineBlueprintExtractor()`).
   */
  readonly extractBlueprint?: ReturnType<typeof createExamBlueprintExtraction>;
  readonly timeoutMs?: number;
  readonly maxConcurrentExtractions?: number;
}

/**
 * Minimal Module 1 HTTP surface for PF-06.3: exposes deterministic offline blueprint candidate
 * extraction from one persisted whole source document without persisting or confirming blueprints
 * and without dispatching live AI requests.
 */
export function createExamRoutes(config: AppEnv, dependencies: ExamRouteDependencies): Hono {
  const routes = new Hono();
  const extractBlueprint =
    dependencies.extractBlueprint ?? createExamBlueprintExtraction(dependencies.sources);
  const timeoutMs = dependencies.timeoutMs ?? DEFAULT_EXTRACTION_TIMEOUT_MS;
  const maxConcurrentExtractions =
    dependencies.maxConcurrentExtractions ?? DEFAULT_MAX_CONCURRENT_EXTRACTIONS;
  let inFlight = 0;

  const localOnly = createLocalOnlyMiddleware(config, {
    intentHeader: EXAM_INTENT_HEADER,
    intentValue: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
    deniedMessage: "The request lacks permitted local blueprint extraction intent.",
    protectedMethods: ["POST"],
  });

  routes.use("/blueprint-candidates/*", localOnly);

  routes.post("/blueprint-candidates/extract", async (c) => {
    if (!isJsonContentType(c.req.header("content-type"))) {
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use application/json request data.");
    }

    const bodyResult = await readBoundedJsonBody(
      c.req.raw,
      MAX_EXTRACTION_REQUEST_BYTES,
      c.req.raw.signal,
    );
    if (!bodyResult.ok) {
      if (bodyResult.kind === "too-large") {
        return createErrorResponse(c, 413, "HTTP_ERROR", "The request body is too large.");
      }
      if (bodyResult.kind === "aborted") {
        return createErrorResponse(c, 408, "HTTP_ERROR", "Blueprint extraction was cancelled.");
      }
      return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body.");
    }

    const parsedRequest = ExamBlueprintExtractionRequestSchema.safeParse(bodyResult.data);
    if (!parsedRequest.success) {
      return createErrorResponse(
        c,
        400,
        "VALIDATION_ERROR",
        "Supply one valid persisted source ID for offline blueprint extraction.",
      );
    }

    if (inFlight >= maxConcurrentExtractions) {
      return createErrorResponse(
        c,
        409,
        "HTTP_ERROR",
        "Too many blueprint extraction requests are active. Try again shortly.",
      );
    }

    const documentId = parsedRequest.data.documentId.toLowerCase();
    let saved;
    try {
      saved = dependencies.sources.get(documentId);
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.error(
        `[api] Failed to read persisted source for blueprint extraction (${errorName})`,
      );
      return createErrorResponse(
        c,
        500,
        "INTERNAL_ERROR",
        "The examination source could not be loaded.",
      );
    }

    if (!saved) {
      return createErrorResponse(c, 404, "NOT_FOUND", "The saved source was not found.");
    }

    if (saved.document.status === "unusable") {
      return createErrorResponse(
        c,
        422,
        "HTTP_ERROR",
        "The selected source is marked unusable and cannot be used for blueprint extraction.",
      );
    }

    if (c.req.raw.signal.aborted) {
      return createErrorResponse(c, 408, "HTTP_ERROR", "Blueprint extraction was cancelled.");
    }

    const timeoutController = new AbortController();
    const timer =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            timeoutController.abort("timeout");
          }, timeoutMs)
        : undefined;
    const signal = AbortSignal.any([c.req.raw.signal, timeoutController.signal]);

    inFlight += 1;
    try {
      const candidate = await extractBlueprint([{ documentId }], { signal });

      if (timeoutController.signal.aborted) {
        return createErrorResponse(
          c,
          408,
          "HTTP_ERROR",
          "Blueprint extraction exceeded the request time limit.",
        );
      }
      if (c.req.raw.signal.aborted) {
        return createErrorResponse(c, 408, "HTTP_ERROR", "Blueprint extraction was cancelled.");
      }

      const [rootReference] = candidate.structuralSourceReferences;
      if (
        candidate.structuralSourceReferences.length !== 1 ||
        rootReference?.documentId.toLowerCase() !== documentId ||
        rootReference.segmentId !== undefined
      ) {
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "Blueprint extraction returned an unexpected source reference.",
        );
      }

      const validatedResponse = ExamBlueprintExtractionResponseSchema.safeParse({
        mode: "offline",
        candidate,
      });
      if (!validatedResponse.success) {
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "The extracted blueprint candidate could not be serialized.",
        );
      }

      return c.json(validatedResponse.data satisfies ExamBlueprintExtractionResponse, 200);
    } catch (error) {
      if (timeoutController.signal.aborted) {
        return createErrorResponse(
          c,
          408,
          "HTTP_ERROR",
          "Blueprint extraction exceeded the request time limit.",
        );
      }
      if (c.req.raw.signal.aborted) {
        return createErrorResponse(c, 408, "HTTP_ERROR", "Blueprint extraction was cancelled.");
      }
      if (error instanceof ServiceError) {
        switch (error.code) {
          case "INVALID_INPUT":
            return createErrorResponse(
              c,
              400,
              "VALIDATION_ERROR",
              "Select one valid persisted whole examination source.",
            );
          case "SOURCE_UNUSABLE":
            return createErrorResponse(c, 422, "HTTP_ERROR", error.message);
          case "UNSUPPORTED_FORMAT":
            return createErrorResponse(
              c,
              422,
              "HTTP_ERROR",
              "The selected source format is not supported for blueprint extraction.",
            );
          case "INVALID_OUTPUT":
            return createErrorResponse(c, 422, "HTTP_ERROR", error.message);
          case "CANCELLED":
            return createErrorResponse(c, 408, "HTTP_ERROR", "Blueprint extraction was cancelled.");
          case "PROVIDER_UNAVAILABLE":
            return createErrorResponse(
              c,
              503,
              "HTTP_ERROR",
              "Blueprint extraction is temporarily unavailable.",
            );
          case "INTERNAL_ERROR": {
            console.error("[api] ServiceError(INTERNAL_ERROR) during blueprint extraction");
            return createErrorResponse(
              c,
              500,
              "INTERNAL_ERROR",
              "Examination blueprint extraction failed.",
            );
          }
        }
      }
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.error(`[api] Unhandled ${errorName} during blueprint extraction`);
      return createErrorResponse(
        c,
        500,
        "INTERNAL_ERROR",
        "Examination blueprint extraction failed.",
      );
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      inFlight -= 1;
    }
  });

  return routes;
}
