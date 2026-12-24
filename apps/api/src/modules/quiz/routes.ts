import { StructuredModelError } from "../../services/ai/structured-model.js";
import { QuizAssessmentSchema, QuizGenerationConfigSchema } from "@paperforge/shared";
import { Hono } from "hono";
import type { AppEnv } from "../../config/env.js";
import { createErrorResponse } from "../../middleware/errors.js";
import { isJsonContentType, readBoundedJsonBody } from "../../middleware/json.js";
import { createLocalOnlyMiddleware } from "../../middleware/local-only.js";
import {
  registerQuestionRewrite,
  type RewriteDependencies,
} from "../../routes/question-rewrite.js";
import { UnusableSelection, type InstructionalSourceReader } from "../../services/ai/evidence.js";
import type { QuizGenerationService } from "../../services/ai/index.js";
import { ServiceError } from "../../services/errors.js";
import {
  createQuizDraftGenerator,
  QuizPersistenceError,
  type QuizDraftAssessmentsWriter,
} from "./generate-quiz-draft.js";

const MAX_QUIZ_REQUEST_BYTES = 512 * 1024;
const QUIZ_REQUEST_TIMEOUT_MS = 30_000;
const MAX_CONCURRENT_QUIZ_REQUESTS = 4;
const CANCELLED_MESSAGE = "Quiz generation was cancelled or exceeded its time limit.";

export interface QuizRouteDependencies extends RewriteDependencies {
  readonly sources: InstructionalSourceReader;
  readonly assessments: QuizDraftAssessmentsWriter & RewriteDependencies["assessments"];
  readonly timeoutMs?: number;
  readonly adapter?: Pick<QuizGenerationService, "generateQuiz">;
}

export function createQuizRoutes(config: AppEnv, dependencies: QuizRouteDependencies): Hono {
  const routes = new Hono();
  registerQuestionRewrite(routes, config, "quiz", dependencies);

  const generateQuizDraft = createQuizDraftGenerator(
    {
      sources: dependencies.sources,
      assessments: dependencies.assessments,
    },
    dependencies.adapter,
  );

  let inFlight = 0;

  const localOnly = createLocalOnlyMiddleware(config, {
    intentHeader: "X-PaperForge-Intent",
    intentValue: "quiz-generation",
    deniedMessage: "The request lacks permitted local quiz generation intent.",
    protectedMethods: ["POST"],
  });

  routes.post("/generate", localOnly, async (c) => {
    const configuredGenerator =
      config.AI_PROVIDER === "openai-compatible" ? "openai-compatible" : "mock";
    const requestedGenerator = c.req.header("X-PaperForge-Generator") ?? "mock";
    if (requestedGenerator !== configuredGenerator) {
      return createErrorResponse(
        c,
        409,
        "HTTP_ERROR",
        "The configured quiz generator has changed. Reload PaperForge.",
      );
    }

    if (!isJsonContentType(c.req.header("content-type"))) {
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Use application/json request data.");
    }

    if (c.req.raw.signal.aborted) {
      return createErrorResponse(c, 408, "HTTP_ERROR", CANCELLED_MESSAGE);
    }

    if (inFlight >= MAX_CONCURRENT_QUIZ_REQUESTS) {
      return createErrorResponse(
        c,
        409,
        "HTTP_ERROR",
        "Too many quiz generation requests are active.",
      );
    }

    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(),
      dependencies.timeoutMs ?? QUIZ_REQUEST_TIMEOUT_MS,
    );

    const signal = AbortSignal.any([c.req.raw.signal, deadline.signal]);

    inFlight += 1;

    try {
      const body = await readBoundedJsonBody(c.req.raw, MAX_QUIZ_REQUEST_BYTES, signal);

      if (!body.ok) {
        if (signal.aborted || body.kind === "aborted") {
          return createErrorResponse(c, 408, "HTTP_ERROR", CANCELLED_MESSAGE);
        }

        if (body.kind === "too-large") {
          return createErrorResponse(c, 413, "HTTP_ERROR", "The quiz request body is too large.");
        }

        return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body.");
      }

      const parsed = QuizGenerationConfigSchema.safeParse(body.data);

      if (
        !parsed.success ||
        Buffer.byteLength(JSON.stringify({ ...parsed.data, sourceReferences: [] })) > 16 * 1024
      ) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Check the quiz configuration and selected sources.",
        );
      }

      const quiz = await generateQuizDraft(parsed.data, {
        signal,
        budget: config.AI_EVIDENCE_CHARACTERS,
        onCoverage: (rows) =>
          c.header(
            "X-PaperForge-Coverage",
            JSON.stringify(rows.map((r) => [r.covered, r.selected])),
          ),
      });

      if (signal.aborted) {
        return createErrorResponse(c, 408, "HTTP_ERROR", CANCELLED_MESSAGE);
      }

      return c.json(QuizAssessmentSchema.parse(quiz), 200);
    } catch (error) {
      if (signal.aborted) {
        return createErrorResponse(c, 408, "HTTP_ERROR", CANCELLED_MESSAGE);
      }

      if (error instanceof ServiceError) {
        switch (error.code) {
          case "INVALID_INPUT":
            return createErrorResponse(
              c,
              400,
              "VALIDATION_ERROR",
              "Check the quiz configuration and requested question counts.",
            );

          case "SOURCE_UNUSABLE":
          case "UNSUPPORTED_FORMAT":
            return createErrorResponse(
              c,
              422,
              "HTTP_ERROR",
              error instanceof UnusableSelection
                ? error.message
                : "Choose a readable source or upload a clearer copy.",
            );

          case "CANCELLED":
            return createErrorResponse(c, 408, "HTTP_ERROR", CANCELLED_MESSAGE);

          case "INVALID_OUTPUT":
            return createErrorResponse(
              c,
              500,
              "INTERNAL_ERROR",
              "The AI returned an invalid quiz. Generate the quiz again.",
            );

          case "PROVIDER_UNAVAILABLE":
            return createErrorResponse(
              c,
              503,
              "HTTP_ERROR",
              error instanceof StructuredModelError
                ? error.message
                : "Quiz generation is temporarily unavailable.",
            );

          default:
            break;
        }
      }

      if (error instanceof QuizPersistenceError) {
        console.error("[api] Quiz persistence failed.");

        return createErrorResponse(
          c,
          500,
          "INTERNAL_ERROR",
          "The generated quiz could not be saved.",
        );
      }

      console.error("[api] Quiz generation failed.");

      return createErrorResponse(c, 500, "INTERNAL_ERROR", "Quiz generation failed.");
    } finally {
      clearTimeout(timer);
      inFlight -= 1;
    }
  });

  return routes;
}
