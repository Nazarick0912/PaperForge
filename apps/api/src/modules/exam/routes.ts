import { createHash } from "node:crypto";
import { ownerKey } from "../../infrastructure/database/ownership.js";
import { StructuredModelError } from "../../services/ai/structured-model.js";
import {
  ConfirmExamBlueprintDraftRequestSchema,
  ConfirmExamBlueprintResponseSchema,
  ConfirmedExamBlueprintDetailResponseSchema,
  ConfirmedExamBlueprintListResponseSchema,
  CreateExamBlueprintDraftRequestSchema,
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamAssessmentSchema,
  ExamBlueprintDraftDetailResponseSchema,
  ExamBlueprintDraftListResponseSchema,
  ExamBlueprintExtractionCapabilitiesResponseSchema,
  ExamBlueprintExtractionRecoveryRequestSchema,
  ExamBlueprintExtractionRequestSchema,
  ExamBlueprintExtractionResponseSchema,
  ExamGenerationCapabilitiesResponseSchema,
  GenerateExamAssessmentRequestSchema,
  GenerateExamAssessmentResponseSchema,
  GeneratedExamAssessmentDetailResponseSchema,
  GeneratedExamAssessmentListResponseSchema,
  RecoverGeneratedExamRequestSchema,
  SaveExamBlueprintDraftRequestSchema,
  SourceReferenceListSchema,
  type ConfirmExamBlueprintResponse,
  type ConfirmedExamBlueprintDetailResponse,
  type ConfirmedExamBlueprintListResponse,
  type ExamBlueprintDraftDetailResponse,
  type ExamBlueprintDraftListResponse,
  type ExamBlueprintExtractionCapabilitiesResponse,
  type ExamBlueprintExtractionResponse,
  type ExamGenerationCapabilitiesResponse,
  type ExamGenerationMode,
  type GenerateExamAssessmentResponse,
  type GeneratedExamAssessmentDetailResponse,
  type GeneratedExamAssessmentListResponse,
  type SourceReference,
} from "@paperforge/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../config/env.js";
import {
  ExamBlueprintDraftNotFoundError,
  ExamBlueprintDraftRevisionConflictError,
  ExamBlueprintDuplicateConfirmationError,
  SourceDocumentNotFoundError,
  type ExamBlueprintLifecycleRepository,
} from "../../infrastructure/database/exam-blueprint-lifecycle.js";
import type {
  ExamAssessmentProvenanceRecord,
  createRepositories,
} from "../../infrastructure/database/repositories.js";
import { createErrorResponse } from "../../middleware/errors.js";
import { isJsonContentType, readBoundedJsonBody } from "../../middleware/json.js";
import { createLocalOnlyMiddleware } from "../../middleware/local-only.js";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";
import {
  registerQuestionRewrite,
  type RewriteDependencies,
} from "../../routes/question-rewrite.js";
import { ServiceError } from "../../services/errors.js";
import {
  ExamBlueprintIneligibleError,
  ExamBlueprintValidationError,
  createExamBlueprintLifecycleService,
} from "./blueprint-lifecycle.js";
import { createExamBlueprintExtraction } from "./extract-exam-blueprint.js";
import { createExamDraftGenerator, MAX_GENERATION_REQUEST_BYTES } from "./generate-exam-draft.js";
import {
  LiveBlueprintExtractionHttpError,
  type LiveBlueprintExtractionController,
} from "./live-blueprint-extraction.js";
import {
  LiveExamGenerationHttpError,
  summarizeExamAssessment,
  type LiveExamGenerationController,
} from "./live-exam-generation.js";

const MAX_EXTRACTION_REQUEST_BYTES = 4 * 1024;
const MAX_DRAFT_SAVE_REQUEST_BYTES = 384 * 1024;
const DEFAULT_EXTRACTION_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_CONCURRENT_EXTRACTIONS = 4;
const MAX_COMPLETED_GENERATION_CACHE_ENTRIES = 200;
const UuidV4ParamSchema = z.uuidv4();

type AssessmentRepository = ReturnType<typeof createRepositories>["assessments"];

export interface ExamRouteDependencies extends RewriteDependencies {
  readonly sources: InstructionalSourceReader;
  readonly blueprintLifecycle?: ExamBlueprintLifecycleRepository;
  readonly assessments?: Pick<
    AssessmentRepository,
    | "create"
    | "createGeneratedExam"
    | "recordExamProvenance"
    | "get"
    | "getExam"
    | "getExamWithProvenance"
    | "listExams"
    | "listExamsWithProvenance"
  >;
  /**
   * Optional override strictly for deterministic backend testing (defaults to
   * `createExamBlueprintExtraction(sources)` using `createOfflineBlueprintExtractor()`).
   */
  readonly extractBlueprint?: ReturnType<typeof createExamBlueprintExtraction>;
  /**
   * Optional live blueprint extraction controller.
   * Omitted/disabled by default so blueprint extraction remains strictly offline.
   */
  readonly liveBlueprintExtraction?: LiveBlueprintExtractionController;
  readonly generation?: {
    mode: "openai-compatible";
    adapter: NonNullable<Parameters<typeof createExamDraftGenerator>[1]>;
    timeoutMs: number;
  };
  /**
   * Optional guarded live Gemini examination generation controller (`PF-06.4C.2`).
   * Omitted/disabled by default so examination generation remains strictly offline mock.
   */
  readonly liveExamGeneration?: LiveExamGenerationController;
  /**
   * Optional override strictly for deterministic backend testing (defaults to
   * `createExamDraftGenerator({ sources, assessments })` using `createMockExamGeneration()`).
   */
  readonly generateExamDraft?: ReturnType<typeof createExamDraftGenerator>;
  readonly timeoutMs?: number;
  readonly maxConcurrentExtractions?: number;
}

function parseCapabilitiesReferenceQuery(
  rawRefs: readonly string[],
):
  | { readonly ok: true; readonly references: readonly SourceReference[] }
  | { readonly ok: false; readonly message: string } {
  const parsed: SourceReference[] = [];
  for (const raw of rawRefs) {
    const parts = raw.split(":");
    if (parts.length === 1) {
      const docId = UuidV4ParamSchema.safeParse(parts[0]);
      if (!docId.success) {
        return {
          ok: false,
          message: "Use valid UUIDv4 values for ref query parameters (<docId> or <docId>:<segId>).",
        };
      }
      parsed.push({ documentId: docId.data.toLowerCase() });
    } else if (parts.length === 2) {
      const docId = UuidV4ParamSchema.safeParse(parts[0]);
      const segId = UuidV4ParamSchema.safeParse(parts[1]);
      if (!docId.success || !segId.success) {
        return {
          ok: false,
          message: "Use valid UUIDv4 values for ref query parameters (<docId> or <docId>:<segId>).",
        };
      }
      parsed.push({
        documentId: docId.data.toLowerCase(),
        segmentId: segId.data.toLowerCase(),
      });
    } else {
      return {
        ok: false,
        message: "Use valid UUIDv4 values for ref query parameters (<docId> or <docId>:<segId>).",
      };
    }
  }
  const validatedList = SourceReferenceListSchema.safeParse(parsed);
  if (!validatedList.success) {
    return {
      ok: false,
      message: "Supply unique valid instructional source references in ref query parameters.",
    };
  }
  return { ok: true, references: validatedList.data };
}

function buildGenerationFingerprint(
  mode: ExamGenerationMode,
  structureKey: string,
  references: readonly SourceReference[],
): string {
  const normalizedRefs = references.map((ref) =>
    ref.segmentId !== undefined
      ? `${ref.documentId.toLowerCase()}:${ref.segmentId.toLowerCase()}`
      : ref.documentId.toLowerCase(),
  );
  return `${mode}|${structureKey}|${normalizedRefs.join(",")}`;
}

/**
 * Module 1 HTTP surface:
 * - PF-06.3: read-only deterministic offline candidate extraction (`POST /blueprint-candidates/extract`).
 * - PF-06.4A: durable working drafts, auditable review decisions, optimistic revision control,
 *   and authoritative atomic blueprint confirmation (`/blueprint-drafts*`, `/blueprints*`).
 */
export function createExamRoutes(config: AppEnv, dependencies: ExamRouteDependencies): Hono {
  const routes = new Hono();
  registerQuestionRewrite(routes, config, "exam", dependencies);
  const configuredMode = dependencies.generation?.mode ?? "mock";
  const liveGeminiDisabledMessage =
    "Live Gemini examination generation is disabled on this server. No provider request was sent.";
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

  const generateLocalOnly = createLocalOnlyMiddleware(config, {
    intentHeader: EXAM_INTENT_HEADER,
    intentValue: EXAM_GENERATION_INTENT_VALUE,
    deniedMessage: "The request lacks permitted local examination generation intent.",
    protectedMethods: ["POST"],
  });

  routes.use("/blueprint-candidates/*", extractLocalOnly);
  routes.use("/blueprint-extraction/*", extractLocalOnly);
  routes.use("/generation/*", generateLocalOnly);

  routes.on(["GET", "POST"], "/generation/capabilities", async (c) => {
    let instructionalReferences: readonly SourceReference[] | undefined;
    let blueprintId: string | undefined;
    if (c.req.method === "POST") {
      if (!isJsonContentType(c.req.header("content-type")))
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Use application/json request data.",
        );
      const body = await readBoundedJsonBody(
        c.req.raw,
        MAX_GENERATION_REQUEST_BYTES,
        c.req.raw.signal,
      );
      if (!body.ok)
        return createErrorResponse(
          c,
          body.kind === "too-large" ? 413 : 400,
          "HTTP_ERROR",
          "Check the request body.",
        );
      const parsed = GenerateExamAssessmentRequestSchema.safeParse(body.data);
      if (!parsed.success || !parsed.data.blueprintId)
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Choose a confirmed blueprint and instructional sources.",
        );
      blueprintId = parsed.data.blueprintId.toLowerCase();
      instructionalReferences = parsed.data.instructionalReferences;
    } else {
      const rawBlueprintIds = c.req.queries("blueprintId") ?? [];
      if (rawBlueprintIds.length > 1) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Supply at most one valid blueprintId query parameter.",
        );
      }
      if (
        rawBlueprintIds.length === 1 &&
        rawBlueprintIds[0] !== undefined &&
        rawBlueprintIds[0].length > 0
      ) {
        const parsedBpId = UuidV4ParamSchema.safeParse(rawBlueprintIds[0]);
        if (!parsedBpId.success) {
          return createErrorResponse(
            c,
            400,
            "VALIDATION_ERROR",
            "Use a valid confirmed blueprintId UUID.",
          );
        }
        blueprintId = parsedBpId.data.toLowerCase();
      }

      const rawRefs = (c.req.queries("ref") ?? []).filter((entry) => entry.length > 0);
      if (rawRefs.length > 0 && blueprintId === undefined) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Supply blueprintId whenever instructional ref query parameters are provided.",
        );
      }

      if (rawRefs.length > 0) {
        const parsedRefs = parseCapabilitiesReferenceQuery(rawRefs);
        if (!parsedRefs.ok) {
          return createErrorResponse(c, 400, "VALIDATION_ERROR", parsedRefs.message);
        }
        instructionalReferences = parsedRefs.references;
      }
    }

    const capabilities: ExamGenerationCapabilitiesResponse = dependencies.liveExamGeneration
      ? dependencies.liveExamGeneration.getCapabilities({
          ...(blueprintId !== undefined ? { blueprintId } : {}),
          ...(instructionalReferences !== undefined ? { instructionalReferences } : {}),
        })
      : {
          defaultMode: configuredMode,
          liveEnabled: false,
          liveAvailable: false,
          unavailableCode: "disabled",
          unavailableMessage:
            configuredMode === "openai-compatible"
              ? liveGeminiDisabledMessage
              : "Live Gemini examination generation is disabled on this server. Offline deterministic mock generation remains the default.",
          requiresExternalDisclosure: true,
        };

    return c.json(
      ExamGenerationCapabilitiesResponseSchema.parse(
        capabilities,
      ) satisfies ExamGenerationCapabilitiesResponse,
      200,
    );
  });

  routes.get("/blueprint-extraction/capabilities", (c) => {
    const rawDocIds = c.req.queries("documentId") ?? [];
    if (rawDocIds.length > 1) {
      return createErrorResponse(
        c,
        400,
        "VALIDATION_ERROR",
        "Supply at most one valid source documentId query parameter.",
      );
    }
    let documentId: string | undefined;
    if (rawDocIds.length === 1 && rawDocIds[0] !== undefined && rawDocIds[0].length > 0) {
      const parsedId = UuidV4ParamSchema.safeParse(rawDocIds[0]);
      if (!parsedId.success) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Use a valid source documentId UUID.",
        );
      }
      documentId = parsedId.data.toLowerCase();
    }

    const capabilities: ExamBlueprintExtractionCapabilitiesResponse =
      dependencies.liveBlueprintExtraction
        ? dependencies.liveBlueprintExtraction.getCapabilities(documentId)
        : {
            defaultMode: "offline",
            aiAssistEnabled: false,
            aiAssistAvailable: false,
            unavailableCode: "disabled",
            unavailableMessage:
              "AI-assisted Gemini blueprint extraction is disabled on this server. Offline deterministic extraction remains the default.",
            requiresExternalDisclosure: true,
          };

    return c.json(
      ExamBlueprintExtractionCapabilitiesResponseSchema.parse(
        capabilities,
      ) satisfies ExamBlueprintExtractionCapabilitiesResponse,
      200,
    );
  });

  // Strict recovery-only endpoint (PF063C-02 R2): retrieves a previously staged result by logical
  // requestId with ZERO execution path into new extraction admission, reservation, or SDK dispatch.
  routes.post("/blueprint-candidates/recover", async (c) => {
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
        return createErrorResponse(c, 408, "HTTP_ERROR", "Staged result recovery was cancelled.");
      }
      return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body.");
    }

    const parsedRequest = ExamBlueprintExtractionRecoveryRequestSchema.safeParse(bodyResult.data);
    if (!parsedRequest.success) {
      return createErrorResponse(
        c,
        400,
        "VALIDATION_ERROR",
        "Supply one valid persisted source ID and original extraction requestId.",
      );
    }

    if (!dependencies.liveBlueprintExtraction) {
      return createErrorResponse(
        c,
        503,
        "HTTP_ERROR",
        "AI-assisted Gemini blueprint extraction is disabled on this server. Offline deterministic extraction remains available.",
      );
    }

    const documentId = parsedRequest.data.documentId.toLowerCase();
    try {
      const result = dependencies.liveBlueprintExtraction.recoverStagedExtraction({
        documentId,
        requestId: parsedRequest.data.requestId,
        ...(parsedRequest.data.guidance !== undefined
          ? { guidance: parsedRequest.data.guidance }
          : {}),
      });

      const [rootReference] = result.candidate.structuralSourceReferences;
      if (
        result.candidate.structuralSourceReferences.length !== 1 ||
        rootReference?.documentId.toLowerCase() !== documentId ||
        rootReference.segmentId !== undefined
      ) {
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "Recovered blueprint candidate has an unexpected source reference.",
        );
      }

      const validatedResponse = ExamBlueprintExtractionResponseSchema.safeParse(result);
      if (!validatedResponse.success) {
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "The recovered AI-assisted blueprint candidate could not be serialized.",
        );
      }

      return c.json(validatedResponse.data satisfies ExamBlueprintExtractionResponse, 200);
    } catch (error) {
      if (error instanceof LiveBlueprintExtractionHttpError) {
        return createErrorResponse(c, error.status, error.errorCode, error.message);
      }
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.error(`[api] Unhandled ${errorName} recovering staged blueprint extraction`);
      return createErrorResponse(
        c,
        500,
        "INTERNAL_ERROR",
        "Staged blueprint extraction result could not be recovered. No new provider request was sent.",
      );
    }
  });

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
        "Supply one valid persisted source ID and supported extraction parameters.",
      );
    }

    const requestedMode = parsedRequest.data.mode ?? "offline";
    const documentId = parsedRequest.data.documentId.toLowerCase();

    if (requestedMode !== "offline") {
      if (requestedMode !== (dependencies.liveBlueprintExtraction?.mode ?? "live-gemini"))
        return createErrorResponse(
          c,
          503,
          "HTTP_ERROR",
          "The requested blueprint provider is disabled on this server.",
        );
      if (parsedRequest.data.externalProviderAcknowledged !== true) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Explicitly acknowledge external provider transmission and potential expenditure before running AI-assisted blueprint extraction.",
        );
      }

      if (!dependencies.liveBlueprintExtraction) {
        return createErrorResponse(
          c,
          503,
          "HTTP_ERROR",
          "AI-assisted Gemini blueprint extraction is disabled on this server. Offline deterministic extraction remains available.",
        );
      }

      if (c.req.raw.signal.aborted) {
        return createErrorResponse(
          c,
          408,
          "HTTP_ERROR",
          "AI-assisted blueprint extraction was cancelled before dispatch.",
        );
      }

      try {
        const result = await dependencies.liveBlueprintExtraction.extractWithGemini({
          documentId,
          ...(parsedRequest.data.guidance !== undefined
            ? { guidance: parsedRequest.data.guidance }
            : {}),
          ...(parsedRequest.data.requestId !== undefined
            ? { requestId: parsedRequest.data.requestId }
            : {}),
          signal: c.req.raw.signal,
        });

        const [rootReference] = result.candidate.structuralSourceReferences;
        if (
          result.candidate.structuralSourceReferences.length !== 1 ||
          rootReference?.documentId.toLowerCase() !== documentId ||
          rootReference.segmentId !== undefined
        ) {
          return createErrorResponse(
            c,
            500,
            "INTERNAL_ERROR",
            "AI-assisted blueprint extraction returned an unexpected source reference.",
          );
        }

        const validatedResponse = ExamBlueprintExtractionResponseSchema.safeParse(result);
        if (!validatedResponse.success) {
          return createErrorResponse(
            c,
            500,
            "INTERNAL_ERROR",
            "The AI-assisted blueprint candidate could not be serialized.",
          );
        }

        return c.json(validatedResponse.data satisfies ExamBlueprintExtractionResponse, 200);
      } catch (error) {
        if (error instanceof LiveBlueprintExtractionHttpError) {
          return createErrorResponse(c, error.status, error.errorCode, error.message);
        }
        const errorName = error instanceof Error ? error.name : "UnknownError";
        console.error(`[api] Unhandled ${errorName} during live blueprint extraction`);
        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "AI-assisted blueprint extraction failed unexpectedly. No automatic retry was performed.",
        );
      }
    }

    if (
      parsedRequest.data.guidance !== undefined &&
      parsedRequest.data.guidance.trim().length > 0
    ) {
      return createErrorResponse(
        c,
        400,
        "VALIDATION_ERROR",
        "Educator guidance is only supported for explicit AI-assisted Gemini extraction.",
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

      const documentId = parsedRequest.data.documentId.toLowerCase();
      const requestedMode = parsedRequest.data.mode ?? "offline";
      const stagedCandidateId = parsedRequest.data.stagedCandidateId;

      if (requestedMode === "offline" && stagedCandidateId !== undefined) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "stagedCandidateId is only valid when saving an AI-assisted Gemini blueprint candidate.",
        );
      }

      if (requestedMode !== "offline") {
        if (requestedMode !== (dependencies.liveBlueprintExtraction?.mode ?? "live-gemini"))
          return createErrorResponse(
            c,
            503,
            "HTTP_ERROR",
            "The requested blueprint provider is disabled on this server.",
          );
        if (stagedCandidateId === undefined) {
          return createErrorResponse(
            c,
            400,
            "VALIDATION_ERROR",
            requestedMode === "live-gemini"
              ? "Provide a server-verified staged Gemini candidate ID to save an AI-assisted blueprint draft."
              : "Provide the staged candidate ID to save an AI-assisted blueprint draft.",
          );
        }
        if (!dependencies.liveBlueprintExtraction) {
          return createErrorResponse(
            c,
            503,
            "HTTP_ERROR",
            "AI-assisted Gemini blueprint extraction is disabled on this server.",
          );
        }
        let savedSource;
        try {
          savedSource = dependencies.sources.get(documentId);
        } catch (error) {
          const errorName = error instanceof Error ? error.name : "UnknownError";
          console.error(
            `[api] Failed to read source for AI blueprint draft creation (${errorName})`,
          );
          return createErrorResponse(
            c,
            500,
            "INTERNAL_ERROR",
            "The examination source could not be loaded.",
          );
        }
        if (!savedSource) {
          return createErrorResponse(c, 404, "NOT_FOUND", "The saved source was not found.");
        }
        if (savedSource.document.status === "unusable") {
          return createErrorResponse(
            c,
            422,
            "HTTP_ERROR",
            "The selected source is marked unusable and cannot be used to create a blueprint draft.",
          );
        }
        const acquired = dependencies.liveBlueprintExtraction.acquireStagedCandidateForSave(
          stagedCandidateId,
          documentId,
        );
        if (acquired.status === "not-found") {
          return createErrorResponse(
            c,
            404,
            "NOT_FOUND",
            "The staged AI-assisted blueprint candidate was not found or expired.",
          );
        }
        if (acquired.status === "in-progress") {
          return createErrorResponse(
            c,
            409,
            "HTTP_ERROR",
            "This staged AI-assisted blueprint candidate is already being saved. Wait for the active save to complete.",
          );
        }
        if (acquired.status === "already-saved") {
          try {
            const existing = lifecycleService.getDraftDetail(acquired.draftId);
            if (!existing) {
              return createErrorResponse(
                c,
                404,
                "NOT_FOUND",
                "The previously saved blueprint draft could not be found.",
              );
            }
            return c.json(
              ExamBlueprintDraftDetailResponseSchema.parse(
                existing,
              ) satisfies ExamBlueprintDraftDetailResponse,
              200,
            );
          } catch (error) {
            const errorName = error instanceof Error ? error.name : "UnknownError";
            console.error(
              `[api] Unhandled ${errorName} reloading previously saved AI blueprint draft`,
            );
            return createErrorResponse(
              c,
              500,
              "INTERNAL_ERROR",
              "The previously saved examination blueprint draft could not be loaded.",
            );
          }
        }
        let committedDraft;
        try {
          committedDraft = lifecycleService.commitDraftFromVerifiedCandidate({
            documentId,
            extractionMode: acquired.staged.extractionMode,
            candidate: acquired.staged.candidate,
            title: parsedRequest.data.title,
          });
        } catch (error) {
          // Pre-commit failure only: release lock and preserve staged candidate for retry.
          acquired.release();
          if (error instanceof ExamBlueprintValidationError) {
            return createErrorResponse(c, 422, "HTTP_ERROR", error.message);
          }
          if (error instanceof SourceDocumentNotFoundError) {
            return createErrorResponse(c, 404, "NOT_FOUND", "The saved source was not found.");
          }
          const errorName = error instanceof Error ? error.name : "UnknownError";
          console.error(`[api] Unhandled ${errorName} saving AI blueprint draft`);
          return createErrorResponse(
            c,
            500,
            "INTERNAL_ERROR",
            "Examination blueprint draft could not be created.",
          );
        }

        // Authoritative SQLite commitment succeeded: IMMEDIATELY record committed draft identity
        // BEFORE any fallible post-commit detail retrieval, serialization, or cancellation check.
        acquired.markSaved(committedDraft.id);

        try {
          const detail = lifecycleService.buildDraftDetailForRecord(committedDraft);
          return c.json(
            ExamBlueprintDraftDetailResponseSchema.parse(
              detail,
            ) satisfies ExamBlueprintDraftDetailResponse,
            201,
          );
        } catch (error) {
          const errorName = error instanceof Error ? error.name : "UnknownError";
          console.error(
            `[api] Post-commit detail failure after saving AI blueprint draft (${errorName})`,
          );
          return createErrorResponse(
            c,
            500,
            "INTERNAL_ERROR",
            "The examination blueprint draft was saved, but its details could not be loaded. Retry saving to open the existing saved draft.",
          );
        }
      }

      if (inFlight >= maxConcurrentExtractions) {
        return createErrorResponse(
          c,
          409,
          "HTTP_ERROR",
          "Too many blueprint extraction requests are active. Try again shortly.",
        );
      }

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
        const detail = await lifecycleService.createDraftFromSource(
          documentId,
          { signal },
          parsedRequest.data.title,
        );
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
        if (error instanceof SourceDocumentNotFoundError) {
          return createErrorResponse(c, 404, "NOT_FOUND", "The saved source was not found.");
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

    if (dependencies.assessments) {
      const assessmentsRepo = dependencies.assessments;
      let inFlightGenerations = 0;
      const inFlightByRequestId = new Set<string>();
      const inFlightByFingerprint = new Set<string>();
      const completedByRequestId = new Map<
        string,
        { readonly fingerprint: string; readonly assessmentId: string }
      >();

      const recordCompletedRequest = (
        reqId: string | undefined,
        fingerprint: string,
        assessmentId: string,
      ): void => {
        if (reqId === undefined) {
          return;
        }
        if (completedByRequestId.size >= MAX_COMPLETED_GENERATION_CACHE_ENTRIES) {
          const oldestKey = completedByRequestId.keys().next().value;
          if (oldestKey !== undefined) {
            completedByRequestId.delete(oldestKey);
          }
        }
        completedByRequestId.set(ownerKey(reqId), {
          fingerprint,
          assessmentId,
        });
      };

      routes.use("/generate", generateLocalOnly);
      routes.use("/generate/*", generateLocalOnly);

      // Strict recovery-only endpoint (PF-06.4C.2): retrieves a previously committed live Gemini
      // examination draft by logical requestId with ZERO execution path into new generation
      // admission, expenditure reservation, authorization consumption, or SDK dispatch.
      routes.post("/generate/recover", async (c) => {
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
          MAX_GENERATION_REQUEST_BYTES,
          c.req.raw.signal,
        );
        if (!bodyResult.ok) {
          if (bodyResult.kind === "too-large") {
            return createErrorResponse(c, 413, "HTTP_ERROR", "The request body is too large.");
          }
          if (bodyResult.kind === "aborted") {
            return createErrorResponse(
              c,
              408,
              "HTTP_ERROR",
              "Committed examination recovery was cancelled.",
            );
          }
          return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body.");
        }

        const parsedRequest = RecoverGeneratedExamRequestSchema.safeParse(bodyResult.data);
        if (!parsedRequest.success) {
          return createErrorResponse(
            c,
            400,
            "VALIDATION_ERROR",
            "Supply a valid confirmed blueprint ID, one or more unique instructional source references, and original generation requestId.",
          );
        }

        if (!dependencies.liveExamGeneration) {
          return createErrorResponse(
            c,
            503,
            "HTTP_ERROR",
            configuredMode === "openai-compatible"
              ? liveGeminiDisabledMessage
              : "Live Gemini examination generation is disabled on this server. Offline deterministic mock generation remains available; no new provider request was sent.",
          );
        }

        try {
          const recovered = dependencies.liveExamGeneration.recoverCommittedGeneration({
            blueprintId: parsedRequest.data.blueprintId.toLowerCase(),
            instructionalReferences: parsedRequest.data.instructionalReferences,
            requestId: parsedRequest.data.requestId.toLowerCase(),
          });
          const validatedResponse = GenerateExamAssessmentResponseSchema.safeParse(recovered);
          if (!validatedResponse.success) {
            return createErrorResponse(
              c,
              500,
              "INTERNAL_ERROR",
              "The recovered live examination draft could not be serialized. No new provider request was sent.",
            );
          }
          return c.json(validatedResponse.data satisfies GenerateExamAssessmentResponse, 200);
        } catch (error) {
          if (error instanceof LiveExamGenerationHttpError) {
            return createErrorResponse(c, error.status, error.errorCode, error.message);
          }
          const errorName = error instanceof Error ? error.name : "UnknownError";
          console.error(`[api] Unhandled ${errorName} recovering committed live exam generation`);
          return createErrorResponse(
            c,
            500,
            "INTERNAL_ERROR",
            "Committed live examination draft could not be recovered. No new provider request was sent.",
          );
        }
      });

      routes.post("/generate", async (c) => {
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
          MAX_GENERATION_REQUEST_BYTES,
          c.req.raw.signal,
        );
        if (!bodyResult.ok) {
          if (bodyResult.kind === "too-large") {
            return createErrorResponse(c, 413, "HTTP_ERROR", "The request body is too large.");
          }
          if (bodyResult.kind === "aborted") {
            return createErrorResponse(
              c,
              408,
              "HTTP_ERROR",
              "Examination generation was cancelled.",
            );
          }
          return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body.");
        }

        const parsedRequest = GenerateExamAssessmentRequestSchema.safeParse(bodyResult.data);
        if (!parsedRequest.success) {
          const specificIssue = parsedRequest.error.issues.find(
            (issue) =>
              issue.path[0] === "externalProviderAcknowledged" || issue.path[0] === "requestId",
          );
          return createErrorResponse(
            c,
            400,
            "VALIDATION_ERROR",
            specificIssue?.message ??
              "Supply either a confirmed blueprint ID or a plan without structural sources, and one or more unique instructional references. Live Gemini requires a confirmed blueprint.",
          );
        }

        if (
          Buffer.byteLength(
            JSON.stringify({ ...parsedRequest.data, instructionalReferences: [] }),
          ) >
          64 * 1024
        )
          return createErrorResponse(c, 413, "HTTP_ERROR", "The exam plan is too large.");
        const requestedMode: ExamGenerationMode = parsedRequest.data.mode ?? configuredMode;
        if (parsedRequest.data.mode === "live-gemini") {
          if (parsedRequest.data.externalProviderAcknowledged !== true) {
            return createErrorResponse(
              c,
              400,
              "VALIDATION_ERROR",
              "Explicitly acknowledge external provider transmission and potential expenditure before requesting live Gemini examination generation.",
            );
          }
          if (parsedRequest.data.requestId === undefined) {
            return createErrorResponse(
              c,
              400,
              "VALIDATION_ERROR",
              "Supply a valid UUIDv4 requestId for opt-in live Gemini examination generation.",
            );
          }
          if (!dependencies.liveExamGeneration) {
            return createErrorResponse(
              c,
              503,
              "HTTP_ERROR",
              configuredMode === "openai-compatible"
                ? liveGeminiDisabledMessage
                : "Live Gemini examination generation is not enabled on this server. Offline deterministic mock generation remains the default and will not be silently substituted.",
            );
          }
          if (c.req.raw.signal.aborted) {
            return createErrorResponse(
              c,
              408,
              "HTTP_ERROR",
              "Live Gemini examination generation was cancelled before dispatch.",
            );
          }

          try {
            const liveResult = await dependencies.liveExamGeneration.generateWithGemini({
              blueprintId: parsedRequest.data.blueprintId.toLowerCase(),
              instructionalReferences: parsedRequest.data.instructionalReferences,
              requestId: parsedRequest.data.requestId.toLowerCase(),
              signal: c.req.raw.signal,
            });
            const validatedResponse = GenerateExamAssessmentResponseSchema.safeParse(liveResult);
            if (!validatedResponse.success) {
              return createErrorResponse(
                c,
                500,
                "INTERNAL_ERROR",
                "The live generated examination draft could not be serialized. Use recovery with the same requestId to retrieve it without re-dispatching.",
              );
            }
            return c.json(
              validatedResponse.data satisfies GenerateExamAssessmentResponse,
              validatedResponse.data.deduplicated ? 200 : 201,
            );
          } catch (error) {
            if (error instanceof LiveExamGenerationHttpError) {
              return createErrorResponse(c, error.status, error.errorCode, error.message);
            }
            const errorName = error instanceof Error ? error.name : "UnknownError";
            console.error(`[api] Unhandled ${errorName} during live examination generation`);
            return createErrorResponse(
              c,
              500,
              "INTERNAL_ERROR",
              "Live Gemini examination generation failed unexpectedly. No automatic retry was performed.",
            );
          }
        }

        if (requestedMode !== configuredMode)
          return createErrorResponse(
            c,
            409,
            "HTTP_ERROR",
            "The configured exam provider has changed. Reload PaperForge.",
          );
        const generationTimeout = dependencies.generation?.timeoutMs ?? timeoutMs;
        const { plan } = parsedRequest.data;
        const requestId = parsedRequest.data.requestId?.toLowerCase();
        let blueprint;
        if (plan !== undefined) {
          blueprint = plan;
        } else {
          const blueprintId = parsedRequest.data.blueprintId.toLowerCase();
          let confirmed;
          try {
            confirmed = lifecycleService.getConfirmedBlueprint(blueprintId);
          } catch (error) {
            const errorName = error instanceof Error ? error.name : "UnknownError";
            console.error(`[api] Failed to load confirmed blueprint for generation (${errorName})`);
            return createErrorResponse(
              c,
              500,
              "INTERNAL_ERROR",
              "The confirmed examination blueprint could not be loaded.",
            );
          }

          if (!confirmed) {
            try {
              const unconfirmedDraft = dependencies.blueprintLifecycle?.getDraft(blueprintId);
              if (unconfirmedDraft) {
                return createErrorResponse(
                  c,
                  422,
                  "HTTP_ERROR",
                  "This examination blueprint draft has not been confirmed yet. Confirm a saved revision before generating an examination.",
                );
              }
            } catch {
              // Fall through to 404 when checking draft existence fails.
            }
            return createErrorResponse(
              c,
              404,
              "NOT_FOUND",
              "The confirmed examination blueprint was not found.",
            );
          }

          blueprint = confirmed.blueprint;
        }
        const submissionFingerprint = buildGenerationFingerprint(
          requestedMode,
          plan
            ? createHash("sha256").update(JSON.stringify(plan)).digest("hex")
            : blueprint.id.toLowerCase(),
          parsedRequest.data.instructionalReferences,
        );
        // A plan has no durable provenance row. Its mode is known here and on matching replays.
        const planProvenance = plan ? { generationMode: requestedMode } : undefined;

        // Enforce structural vs instructional source separation before running generation.
        const structuralDocIds = new Set(
          blueprint.structuralSourceReferences.map((ref) => ref.documentId.toLowerCase()),
        );
        const instructionalDocIds = new Set(
          parsedRequest.data.instructionalReferences.map((ref) => ref.documentId.toLowerCase()),
        );
        for (const docId of instructionalDocIds) {
          if (structuralDocIds.has(docId)) {
            return createErrorResponse(
              c,
              422,
              "HTTP_ERROR",
              "The past examination paper used as the blueprint structural source cannot be selected as instructional content.",
            );
          }
        }

        for (const docId of instructionalDocIds) {
          let saved;
          try {
            saved = dependencies.sources.get(docId);
          } catch (error) {
            const errorName = error instanceof Error ? error.name : "UnknownError";
            console.error(`[api] Failed to read persisted instructional source (${errorName})`);
            return createErrorResponse(
              c,
              500,
              "INTERNAL_ERROR",
              "The selected instructional sources could not be loaded.",
            );
          }
          if (!saved) {
            return createErrorResponse(
              c,
              404,
              "NOT_FOUND",
              "One or more selected instructional sources were not found.",
            );
          }
          if (saved.document.status === "unusable") {
            return createErrorResponse(
              c,
              422,
              "HTTP_ERROR",
              "An unusable source document cannot be used as instructional content for examination generation.",
            );
          }
        }

        // Duplicate submission & idempotency protection.
        if (requestId !== undefined) {
          if (inFlightByRequestId.has(ownerKey(requestId))) {
            return createErrorResponse(
              c,
              409,
              "HTTP_ERROR",
              "An examination generation request with this submission ID is already in progress.",
            );
          }
          const completed = completedByRequestId.get(ownerKey(requestId));
          if (completed !== undefined) {
            if (completed.fingerprint !== submissionFingerprint) {
              return createErrorResponse(
                c,
                409,
                "HTTP_ERROR",
                "This submission ID was already used for a different generation request.",
              );
            }
            let existing;
            try {
              existing = assessmentsRepo.getExamWithProvenance(completed.assessmentId);
            } catch (error) {
              const errorName = error instanceof Error ? error.name : "UnknownError";
              console.error(`[api] Failed to reload committed exam for replay (${errorName})`);
              return createErrorResponse(
                c,
                500,
                "INTERNAL_ERROR",
                "The previously persisted examination draft could not be loaded.",
              );
            }
            if (existing) {
              const replayMode: ExamGenerationMode =
                existing.provenance?.generationMode ?? requestedMode;
              return c.json(
                GenerateExamAssessmentResponseSchema.parse({
                  mode: replayMode,
                  deduplicated: true,
                  assessment: existing.assessment,
                  summary: summarizeExamAssessment(
                    existing.assessment,
                    existing.provenance ?? planProvenance,
                  ),
                }) satisfies GenerateExamAssessmentResponse,
                200,
              );
            }
            completedByRequestId.delete(ownerKey(requestId));
          }
        }

        if (inFlightByFingerprint.has(ownerKey(submissionFingerprint))) {
          return createErrorResponse(
            c,
            409,
            "HTTP_ERROR",
            "An examination generation for this structure and instructional selection is already in progress.",
          );
        }

        if (inFlightGenerations >= maxConcurrentExtractions) {
          return createErrorResponse(
            c,
            409,
            "HTTP_ERROR",
            "Too many examination generation requests are active. Try again shortly.",
          );
        }

        if (c.req.raw.signal.aborted) {
          return createErrorResponse(c, 408, "HTTP_ERROR", "Examination generation was cancelled.");
        }

        const timeoutController = new AbortController();
        const timer =
          Number.isFinite(generationTimeout) && generationTimeout > 0
            ? setTimeout(() => {
                timeoutController.abort("timeout");
              }, generationTimeout)
            : undefined;
        const signal = AbortSignal.any([c.req.raw.signal, timeoutController.signal]);

        inFlightGenerations += 1;
        inFlightByFingerprint.add(ownerKey(submissionFingerprint));
        if (requestId !== undefined) {
          inFlightByRequestId.add(ownerKey(requestId));
        }

        try {
          let committedProvenance: ExamAssessmentProvenanceRecord | undefined;
          const usedDefaultAtomicPersistence = dependencies.generateExamDraft === undefined;
          const runGeneration =
            dependencies.generateExamDraft ??
            createExamDraftGenerator(
              {
                sources: dependencies.sources,
                assessments: {
                  create(value) {
                    const exam = ExamAssessmentSchema.parse(value);
                    if (exam.blueprintId === undefined) {
                      assessmentsRepo.create(exam);
                    } else {
                      committedProvenance = assessmentsRepo.createGeneratedExam({
                        assessment: exam,
                        generationMode: requestedMode,
                        confirmedBlueprintId: exam.blueprintId,
                      });
                    }
                    // Single authoritative persistence completion boundary:
                    // record committed identity immediately after SQLite COMMIT so any subsequent
                    // post-commit interruption or response error still replays this exact assessment.
                    recordCompletedRequest(requestId, submissionFingerprint, exam.id);
                  },
                },
              },
              dependencies.generation?.adapter,
            );

          const assessment = await runGeneration(
            {
              blueprint,
              transientPlan: plan !== undefined,
              instructionalReferences: parsedRequest.data.instructionalReferences,
            },
            {
              signal,
              budget: config.AI_EVIDENCE_CHARACTERS,
              focus: configuredMode === "openai-compatible",
              onCoverage: (rows) =>
                c.header(
                  "X-PaperForge-Coverage",
                  JSON.stringify(rows.map((r) => [r.covered, r.selected])),
                ),
            },
          );

          if (!usedDefaultAtomicPersistence) {
            // Injected test generators persist inside runGeneration(); register committed identity
            // immediately before any post-commit abort check or provenance read/backfill.
            recordCompletedRequest(requestId, submissionFingerprint, assessment.id);
          }

          if (timeoutController.signal.aborted) {
            return createErrorResponse(
              c,
              408,
              "HTTP_ERROR",
              "Examination generation exceeded the request time limit.",
            );
          }
          if (c.req.raw.signal.aborted) {
            return createErrorResponse(
              c,
              408,
              "HTTP_ERROR",
              "Examination generation was cancelled.",
            );
          }

          if (!usedDefaultAtomicPersistence && !plan) {
            const persisted = assessmentsRepo.getExamWithProvenance(assessment.id);
            if (persisted?.provenance !== undefined) {
              committedProvenance = persisted.provenance;
            } else {
              assessmentsRepo.recordExamProvenance({
                assessmentId: assessment.id,
                generationMode: requestedMode,
                confirmedBlueprintId: blueprint.id,
              });
              committedProvenance = assessmentsRepo.getExamWithProvenance(
                assessment.id,
              )?.provenance;
            }
          }

          const responsePayload = GenerateExamAssessmentResponseSchema.safeParse({
            mode: requestedMode,
            deduplicated: false,
            assessment,
            summary: summarizeExamAssessment(assessment, committedProvenance ?? planProvenance),
          });
          if (!responsePayload.success) {
            return createErrorResponse(
              c,
              500,
              "INTERNAL_ERROR",
              "The generated examination draft could not be serialized.",
            );
          }

          return c.json(responsePayload.data satisfies GenerateExamAssessmentResponse, 201);
        } catch (error) {
          if (timeoutController.signal.aborted) {
            return createErrorResponse(
              c,
              408,
              "HTTP_ERROR",
              "Examination generation exceeded the request time limit.",
            );
          }
          if (c.req.raw.signal.aborted) {
            return createErrorResponse(
              c,
              408,
              "HTTP_ERROR",
              "Examination generation was cancelled.",
            );
          }
          if (error instanceof ServiceError) {
            switch (error.code) {
              case "INVALID_INPUT":
                return createErrorResponse(c, 400, "VALIDATION_ERROR", error.message);
              case "SOURCE_UNUSABLE":
              case "UNSUPPORTED_FORMAT":
                return createErrorResponse(c, 422, "HTTP_ERROR", error.message);
              case "INVALID_OUTPUT":
                return createErrorResponse(
                  c,
                  422,
                  "HTTP_ERROR",
                  configuredMode === "openai-compatible"
                    ? error.message + " Generate the exam again."
                    : error.message,
                );
              case "CANCELLED":
                return createErrorResponse(
                  c,
                  408,
                  "HTTP_ERROR",
                  "Examination generation was cancelled.",
                );
              case "PROVIDER_UNAVAILABLE":
                return createErrorResponse(
                  c,
                  503,
                  "HTTP_ERROR",
                  error instanceof StructuredModelError
                    ? error.message
                    : "Examination generation is temporarily unavailable.",
                );
              case "INTERNAL_ERROR": {
                console.error("[api] ServiceError(INTERNAL_ERROR) during examination generation");
                return createErrorResponse(
                  c,
                  500,
                  "INTERNAL_ERROR",
                  "The examination draft could not be generated or saved.",
                );
              }
            }
          }
          const errorName = error instanceof Error ? error.name : "UnknownError";
          console.error(`[api] Unhandled ${errorName} during examination generation`);
          return createErrorResponse(
            c,
            500,
            "INTERNAL_ERROR",
            "The examination draft could not be generated or saved.",
          );
        } finally {
          if (timer !== undefined) {
            clearTimeout(timer);
          }
          inFlightGenerations -= 1;
          inFlightByFingerprint.delete(ownerKey(submissionFingerprint));
          if (requestId !== undefined) {
            inFlightByRequestId.delete(ownerKey(requestId));
          }
        }
      });

      routes.get("/assessments", (c) => {
        const rawBlueprintId = c.req.query("blueprintId");
        let blueprintId: string | undefined;
        if (rawBlueprintId !== undefined && rawBlueprintId.length > 0) {
          const parsedBpId = UuidV4ParamSchema.safeParse(rawBlueprintId);
          if (!parsedBpId.success) {
            return createErrorResponse(
              c,
              400,
              "VALIDATION_ERROR",
              "Use a valid blueprint ID query parameter.",
            );
          }
          blueprintId = parsedBpId.data.toLowerCase();
        }
        try {
          const exams = assessmentsRepo.listExamsWithProvenance(blueprintId);
          return c.json(
            GeneratedExamAssessmentListResponseSchema.parse({
              assessments: exams.map((entry) =>
                summarizeExamAssessment(entry.assessment, entry.provenance),
              ),
            }) satisfies GeneratedExamAssessmentListResponse,
            200,
          );
        } catch (error) {
          const errorName = error instanceof Error ? error.name : "UnknownError";
          console.error(`[api] Unhandled ${errorName} listing generated exam assessments`);
          return createErrorResponse(
            c,
            500,
            "INTERNAL_ERROR",
            "Generated examination drafts could not be loaded.",
          );
        }
      });

      routes.get("/assessments/:assessmentId", (c) => {
        const parsedId = UuidV4ParamSchema.safeParse(c.req.param("assessmentId"));
        if (!parsedId.success) {
          return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use a valid assessment ID.");
        }
        try {
          const found = assessmentsRepo.getExamWithProvenance(parsedId.data.toLowerCase());
          if (!found) {
            return createErrorResponse(
              c,
              404,
              "NOT_FOUND",
              "The generated examination draft was not found.",
            );
          }
          const { assessment, provenance } = found;
          const confirmedRecord =
            assessment.blueprintId !== undefined
              ? lifecycleService.getConfirmedBlueprint(assessment.blueprintId.toLowerCase())
              : undefined;
          const confirmation = confirmedRecord
            ? lifecycleService
                .listConfirmedBlueprints()
                .find(
                  (item) =>
                    item.blueprintId.toLowerCase() === confirmedRecord.blueprintId.toLowerCase(),
                )
            : undefined;
          return c.json(
            GeneratedExamAssessmentDetailResponseSchema.parse({
              assessment,
              summary: summarizeExamAssessment(assessment, provenance),
              ...(confirmation !== undefined ? { confirmation } : {}),
            }) satisfies GeneratedExamAssessmentDetailResponse,
            200,
          );
        } catch (error) {
          const errorName = error instanceof Error ? error.name : "UnknownError";
          console.error(`[api] Unhandled ${errorName} loading generated exam assessment`);
          return createErrorResponse(
            c,
            500,
            "INTERNAL_ERROR",
            "The generated examination draft could not be loaded.",
          );
        }
      });
    }
  }

  return routes;
}
