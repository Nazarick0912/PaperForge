import {
  ConfirmExamBlueprintDraftRequestSchema,
  ConfirmExamBlueprintResponseSchema,
  ConfirmedExamBlueprintDetailResponseSchema,
  ConfirmedExamBlueprintListResponseSchema,
  CreateExamBlueprintDraftRequestSchema,
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintDraftDetailResponseSchema,
  ExamBlueprintDraftListResponseSchema,
  ExamBlueprintExtractionRequestSchema,
  ExamBlueprintExtractionResponseSchema,
  SaveExamBlueprintDraftRequestSchema,
  type ConfirmExamBlueprintResponse,
  type ConfirmedExamBlueprintDetailResponse,
  type ConfirmedExamBlueprintListResponse,
  type ExamBlueprintDraftDetailResponse,
  type ExamBlueprintDraftListResponse,
  type ExamBlueprintExtractionResponse,
} from "@paperforge/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../config/env.js";
import {
  ExamBlueprintDraftNotFoundError,
  ExamBlueprintDraftRevisionConflictError,
  ExamBlueprintDuplicateConfirmationError,
  type ExamBlueprintLifecycleRepository,
} from "../../infrastructure/database/exam-blueprint-lifecycle.js";
import { createErrorResponse } from "../../middleware/errors.js";
import { isJsonContentType, readBoundedJsonBody } from "../../middleware/json.js";
import { createLocalOnlyMiddleware } from "../../middleware/local-only.js";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";
import { ServiceError } from "../../services/errors.js";
import {
  ExamBlueprintIneligibleError,
  ExamBlueprintValidationError,
  createExamBlueprintLifecycleService,
} from "./blueprint-lifecycle.js";
import { createExamBlueprintExtraction } from "./extract-exam-blueprint.js";

const MAX_EXTRACTION_REQUEST_BYTES = 4 * 1024;
const MAX_DRAFT_SAVE_REQUEST_BYTES = 384 * 1024;
const DEFAULT_EXTRACTION_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_CONCURRENT_EXTRACTIONS = 4;
const UuidV4ParamSchema = z.uuidv4();

export interface ExamRouteDependencies {
  readonly sources: InstructionalSourceReader;
  readonly blueprintLifecycle?: ExamBlueprintLifecycleRepository;
  /**
   * Optional override strictly for deterministic backend testing (defaults to
   * `createExamBlueprintExtraction(sources)` using `createOfflineBlueprintExtractor()`).
   */
  readonly extractBlueprint?: ReturnType<typeof createExamBlueprintExtraction>;
  readonly timeoutMs?: number;
  readonly maxConcurrentExtractions?: number;
}

/**
 * Module 1 HTTP surface:
 * - PF-06.3: read-only deterministic offline candidate extraction (`POST /blueprint-candidates/extract`).
 * - PF-06.4A: durable working drafts, auditable review decisions, optimistic revision control,
 *   and authoritative atomic blueprint confirmation (`/blueprint-drafts*`, `/blueprints*`).
 */
export function createExamRoutes(config: AppEnv, dependencies: ExamRouteDependencies): Hono {
  const routes = new Hono();
  const extractBlueprint =
    dependencies.extractBlueprint ?? createExamBlueprintExtraction(dependencies.sources);
  const timeoutMs = dependencies.timeoutMs ?? DEFAULT_EXTRACTION_TIMEOUT_MS;
  const maxConcurrentExtractions =
    dependencies.maxConcurrentExtractions ?? DEFAULT_MAX_CONCURRENT_EXTRACTIONS;
  let inFlight = 0;

  const extractLocalOnly = createLocalOnlyMiddleware(config, {
    intentHeader: EXAM_INTENT_HEADER,
    intentValue: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
    deniedMessage: "The request lacks permitted local blueprint extraction intent.",
    protectedMethods: ["POST"],
  });

  routes.use("/blueprint-candidates/*", extractLocalOnly);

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

  if (dependencies.blueprintLifecycle) {
    const lifecycleService = createExamBlueprintLifecycleService({
      sources: dependencies.sources,
      lifecycle: dependencies.blueprintLifecycle,
      extractBlueprint,
    });

    const lifecycleLocalOnly = createLocalOnlyMiddleware(config, {
      intentHeader: EXAM_INTENT_HEADER,
      intentValue: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
      deniedMessage: "The request lacks permitted local blueprint lifecycle intent.",
      protectedMethods: ["POST", "PUT", "DELETE"],
    });

    routes.use("/blueprint-drafts", lifecycleLocalOnly);
    routes.use("/blueprint-drafts/*", lifecycleLocalOnly);
    routes.use("/blueprints", lifecycleLocalOnly);
    routes.use("/blueprints/*", lifecycleLocalOnly);

    routes.get("/blueprint-drafts", (c) => {
      try {
        const drafts = lifecycleService.listDrafts();
        return c.json(
          ExamBlueprintDraftListResponseSchema.parse({
            drafts,
          }) satisfies ExamBlueprintDraftListResponse,
          200,
        );
      } catch (error) {
        const errorName = error instanceof Error ? error.name : "UnknownError";
        console.error(`[api] Unhandled ${errorName} listing blueprint drafts`);
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "Saved examination blueprint drafts could not be loaded.",
        );
      }
    });

    routes.post("/blueprint-drafts", async (c) => {
      if (!isJsonContentType(c.req.header("content-type"))) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Use application/json request data.",
        );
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
          return createErrorResponse(c, 408, "HTTP_ERROR", "Draft creation was cancelled.");
        }
        return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body.");
      }

      const parsedRequest = CreateExamBlueprintDraftRequestSchema.safeParse(bodyResult.data);
      if (!parsedRequest.success) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Supply one valid persisted source ID to create a saved blueprint draft.",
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
        console.error(`[api] Failed to read source for blueprint draft creation (${errorName})`);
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
          "The selected source is marked unusable and cannot be used to create a blueprint draft.",
        );
      }
      if (c.req.raw.signal.aborted) {
        return createErrorResponse(c, 408, "HTTP_ERROR", "Draft creation was cancelled.");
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
        const detail = await lifecycleService.createDraftFromSource(documentId, { signal });
        if (timeoutController.signal.aborted) {
          return createErrorResponse(
            c,
            408,
            "HTTP_ERROR",
            "Blueprint draft creation exceeded the request time limit.",
          );
        }
        if (c.req.raw.signal.aborted) {
          return createErrorResponse(c, 408, "HTTP_ERROR", "Draft creation was cancelled.");
        }
        return c.json(
          ExamBlueprintDraftDetailResponseSchema.parse(
            detail,
          ) satisfies ExamBlueprintDraftDetailResponse,
          201,
        );
      } catch (error) {
        if (timeoutController.signal.aborted) {
          return createErrorResponse(
            c,
            408,
            "HTTP_ERROR",
            "Blueprint draft creation exceeded the request time limit.",
          );
        }
        if (c.req.raw.signal.aborted) {
          return createErrorResponse(c, 408, "HTTP_ERROR", "Draft creation was cancelled.");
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
            case "INVALID_OUTPUT":
              return createErrorResponse(c, 422, "HTTP_ERROR", error.message);
            case "UNSUPPORTED_FORMAT":
              return createErrorResponse(
                c,
                422,
                "HTTP_ERROR",
                "The selected source format is not supported for blueprint extraction.",
              );
            case "CANCELLED":
              return createErrorResponse(c, 408, "HTTP_ERROR", "Draft creation was cancelled.");
            case "PROVIDER_UNAVAILABLE":
              return createErrorResponse(
                c,
                503,
                "HTTP_ERROR",
                "Blueprint extraction is temporarily unavailable.",
              );
            case "INTERNAL_ERROR":
              console.error("[api] ServiceError(INTERNAL_ERROR) during draft creation");
              return createErrorResponse(
                c,
                500,
                "INTERNAL_ERROR",
                "Examination blueprint draft could not be created.",
              );
          }
        }
        const errorName = error instanceof Error ? error.name : "UnknownError";
        console.error(`[api] Unhandled ${errorName} during blueprint draft creation`);
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "Examination blueprint draft could not be created.",
        );
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        inFlight -= 1;
      }
    });

    routes.get("/blueprint-drafts/:draftId", (c) => {
      const parsedId = UuidV4ParamSchema.safeParse(c.req.param("draftId"));
      if (!parsedId.success) {
        return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid blueprint draft ID.");
      }
      try {
        const detail = lifecycleService.getDraftDetail(parsedId.data.toLowerCase());
        if (!detail) {
          return createErrorResponse(
            c,
            404,
            "NOT_FOUND",
            "The saved examination blueprint draft was not found.",
          );
        }
        return c.json(
          ExamBlueprintDraftDetailResponseSchema.parse(
            detail,
          ) satisfies ExamBlueprintDraftDetailResponse,
          200,
        );
      } catch (error) {
        const errorName = error instanceof Error ? error.name : "UnknownError";
        console.error(`[api] Unhandled ${errorName} loading blueprint draft`);
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "The saved examination blueprint draft could not be loaded.",
        );
      }
    });

    routes.put("/blueprint-drafts/:draftId", async (c) => {
      const parsedId = UuidV4ParamSchema.safeParse(c.req.param("draftId"));
      if (!parsedId.success) {
        return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid blueprint draft ID.");
      }
      if (!isJsonContentType(c.req.header("content-type"))) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Use application/json request data.",
        );
      }

      const bodyResult = await readBoundedJsonBody(
        c.req.raw,
        MAX_DRAFT_SAVE_REQUEST_BYTES,
        c.req.raw.signal,
      );
      if (!bodyResult.ok) {
        if (bodyResult.kind === "too-large") {
          return createErrorResponse(c, 413, "HTTP_ERROR", "The draft payload is too large.");
        }
        if (bodyResult.kind === "aborted") {
          return createErrorResponse(c, 408, "HTTP_ERROR", "Draft save was cancelled.");
        }
        return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body.");
      }

      const parsedRequest = SaveExamBlueprintDraftRequestSchema.safeParse(bodyResult.data);
      if (!parsedRequest.success) {
        const firstIssue = parsedRequest.error.issues[0]?.message;
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          firstIssue ?? "Supply a valid blueprint working draft, review decisions, and revision.",
        );
      }

      try {
        const detail = lifecycleService.saveDraft({
          draftId: parsedId.data.toLowerCase(),
          expectedRevision: parsedRequest.data.expectedRevision,
          workingDraft: parsedRequest.data.workingDraft,
          reviewDecisions: parsedRequest.data.reviewDecisions,
        });
        if (!detail) {
          return createErrorResponse(
            c,
            404,
            "NOT_FOUND",
            "The saved examination blueprint draft was not found.",
          );
        }
        return c.json(
          ExamBlueprintDraftDetailResponseSchema.parse(
            detail,
          ) satisfies ExamBlueprintDraftDetailResponse,
          200,
        );
      } catch (error) {
        if (error instanceof ExamBlueprintDraftNotFoundError) {
          return createErrorResponse(c, 404, "NOT_FOUND", error.message);
        }
        if (error instanceof ExamBlueprintDraftRevisionConflictError) {
          return createErrorResponse(c, 409, "HTTP_ERROR", error.message);
        }
        if (error instanceof ExamBlueprintValidationError) {
          return createErrorResponse(c, 400, "VALIDATION_ERROR", error.message);
        }
        const errorName = error instanceof Error ? error.name : "UnknownError";
        console.error(`[api] Unhandled ${errorName} saving blueprint draft`);
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "The examination blueprint draft could not be saved.",
        );
      }
    });

    routes.post("/blueprint-drafts/:draftId/confirm", async (c) => {
      const parsedId = UuidV4ParamSchema.safeParse(c.req.param("draftId"));
      if (!parsedId.success) {
        return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid blueprint draft ID.");
      }
      if (!isJsonContentType(c.req.header("content-type"))) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Use application/json request data.",
        );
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
          return createErrorResponse(c, 408, "HTTP_ERROR", "Confirmation was cancelled.");
        }
        return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body.");
      }

      const parsedRequest = ConfirmExamBlueprintDraftRequestSchema.safeParse(bodyResult.data);
      if (!parsedRequest.success) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Supply the exact saved draft revision to confirm.",
        );
      }

      try {
        const result = lifecycleService.confirmDraft({
          draftId: parsedId.data.toLowerCase(),
          expectedRevision: parsedRequest.data.expectedRevision,
        });
        return c.json(
          ConfirmExamBlueprintResponseSchema.parse(result) satisfies ConfirmExamBlueprintResponse,
          201,
        );
      } catch (error) {
        if (error instanceof ExamBlueprintDraftNotFoundError) {
          return createErrorResponse(c, 404, "NOT_FOUND", error.message);
        }
        if (error instanceof ExamBlueprintDraftRevisionConflictError) {
          return createErrorResponse(c, 409, "HTTP_ERROR", error.message);
        }
        if (error instanceof ExamBlueprintDuplicateConfirmationError) {
          return createErrorResponse(c, 409, "HTTP_ERROR", error.message);
        }
        if (error instanceof ExamBlueprintIneligibleError) {
          return createErrorResponse(c, 422, "HTTP_ERROR", error.message);
        }
        const errorName = error instanceof Error ? error.name : "UnknownError";
        console.error(`[api] Unhandled ${errorName} confirming blueprint draft`);
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "The examination blueprint could not be confirmed.",
        );
      }
    });

    routes.get("/blueprints", (c) => {
      try {
        const blueprints = lifecycleService.listConfirmedBlueprints();
        return c.json(
          ConfirmedExamBlueprintListResponseSchema.parse({
            blueprints,
          }) satisfies ConfirmedExamBlueprintListResponse,
          200,
        );
      } catch (error) {
        const errorName = error instanceof Error ? error.name : "UnknownError";
        console.error(`[api] Unhandled ${errorName} listing confirmed blueprints`);
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "Confirmed examination blueprints could not be loaded.",
        );
      }
    });

    routes.get("/blueprints/:blueprintId", (c) => {
      const parsedId = UuidV4ParamSchema.safeParse(c.req.param("blueprintId"));
      if (!parsedId.success) {
        return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid blueprint ID.");
      }
      try {
        const confirmation = lifecycleService.getConfirmedBlueprint(parsedId.data.toLowerCase());
        if (!confirmation) {
          return createErrorResponse(
            c,
            404,
            "NOT_FOUND",
            "The confirmed examination blueprint was not found.",
          );
        }
        return c.json(
          ConfirmedExamBlueprintDetailResponseSchema.parse({
            confirmation,
          }) satisfies ConfirmedExamBlueprintDetailResponse,
          200,
        );
      } catch (error) {
        const errorName = error instanceof Error ? error.name : "UnknownError";
        console.error(`[api] Unhandled ${errorName} loading confirmed blueprint`);
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "The confirmed examination blueprint could not be loaded.",
        );
      }
    });
  }

  return routes;
}
