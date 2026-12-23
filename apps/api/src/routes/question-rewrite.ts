import {
  QuestionRewriteRequestSchema,
  type Assessment,
  type ExamQuestionItem,
} from "@paperforge/shared";
import type { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../config/env.js";
import { createErrorResponse } from "../middleware/errors.js";
import { isJsonContentType, readBoundedJsonBody } from "../middleware/json.js";
import { createLocalOnlyMiddleware } from "../middleware/local-only.js";
import { rewriteEvidence, type InstructionalSourceReader } from "../services/ai/evidence.js";
import { questionQuery, rewriteQuestion } from "../services/ai/question-rewrite.js";
import {
  StructuredModelError,
  type StructuredModelClient,
} from "../services/ai/structured-model.js";
import { ServiceError } from "../services/errors.js";

export interface RewriteDependencies {
  readonly sources: InstructionalSourceReader;
  readonly assessments?: { get?(id: string): Assessment | undefined };
  readonly rewriteModel?: StructuredModelClient;
  readonly timeoutMs?: number;
}

function findItem(items: ExamQuestionItem[], id: string): ExamQuestionItem | undefined {
  for (const item of items) {
    if (item.id.toLowerCase() === id) return item;
    if (item.kind === "group") {
      const found = findItem(item.children, id);
      if (found) return found;
    }
  }
}

const params = z.object({ assessmentId: z.uuidv4(), questionId: z.uuidv4() });

export function registerQuestionRewrite(
  routes: Hono,
  config: AppEnv,
  kind: Assessment["kind"],
  dependencies: RewriteDependencies,
) {
  const guard = createLocalOnlyMiddleware(config, {
    deniedMessage: "Open the question in PaperForge and try again.",
  });
  let active = 0;
  routes.post("/assessments/:assessmentId/questions/:questionId/rewrite", guard, async (c) => {
    const ids = params.safeParse(c.req.param());
    if (!ids.success || !isJsonContentType(c.req.header("content-type"))) {
      return createErrorResponse(
        c,
        400,
        "VALIDATION_ERROR",
        "Use valid assessment and question IDs and send JSON.",
      );
    }
    const cancelled = () =>
      createErrorResponse(
        c,
        408,
        "HTTP_ERROR",
        "The rewrite was cancelled or timed out. Try again.",
      );
    if (c.req.raw.signal.aborted) return cancelled();
    if (active >= 4) {
      return createErrorResponse(
        c,
        409,
        "HTTP_ERROR",
        "Wait for another rewrite to finish and try again.",
      );
    }
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(),
      dependencies.timeoutMs ?? config.AI_TIMEOUT_MS ?? 30_000,
    );
    const signal = AbortSignal.any([c.req.raw.signal, deadline.signal]);
    active++;
    try {
      const body = await readBoundedJsonBody(c.req.raw, 16 * 1024, signal);
      if (signal.aborted) return cancelled();
      if (!body.ok) {
        if (body.kind === "too-large")
          return createErrorResponse(c, 413, "HTTP_ERROR", "Send a shorter rewrite request.");
        return createErrorResponse(c, 400, "INVALID_JSON", "Send the instruction as valid JSON.");
      }
      const request = QuestionRewriteRequestSchema.safeParse(body.data);
      if (!request.success) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Enter a rewrite instruction of 1 to 2,000 characters and select up to 16 different sources.",
        );
      }

      const assessment = dependencies.assessments?.get?.(ids.data.assessmentId);
      if (assessment?.kind !== kind) {
        return createErrorResponse(
          c,
          404,
          "NOT_FOUND",
          "Assessment not found. Reopen it from your library.",
        );
      }
      const id = ids.data.questionId.toLowerCase();
      const question =
        assessment.kind === "quiz"
          ? assessment.questions.find((q) => q.id.toLowerCase() === id)
          : findItem(
              assessment.sections.flatMap((section) => section.items),
              id,
            );
      if (!question)
        return createErrorResponse(
          c,
          404,
          "NOT_FOUND",
          "Question not found. Refresh the assessment.",
        );
      if (question.kind === "group")
        return createErrorResponse(
          c,
          422,
          "HTTP_ERROR",
          "Choose one of the group's sub-questions to rewrite.",
        );

      const { selectedSourceIds, ...rewrite } = request.data;
      const evidence = rewriteEvidence(
        dependencies.sources,
        assessment.sourceReferences.length
          ? assessment.sourceReferences
          : question.sourceReferences,
        selectedSourceIds,
        questionQuery(question) + " " + rewrite.instruction,
        config.AI_EVIDENCE_CHARACTERS,
      );
      if (!evidence)
        return createErrorResponse(
          c,
          404,
          "NOT_FOUND",
          "A selected source is missing. Choose it again from your library.",
        );
      if (selectedSourceIds && !evidence.length) {
        return createErrorResponse(
          c,
          422,
          "HTTP_ERROR",
          "Choose a readable source or upload a clearer copy.",
        );
      }
      const model =
        config.AI_PROVIDER === "openai-compatible" ? dependencies.rewriteModel : undefined;
      if (!model && config.AI_PROVIDER === "openai-compatible") {
        return createErrorResponse(
          c,
          503,
          "HTTP_ERROR",
          "The AI server is unavailable. Check the model settings.",
        );
      }
      const preview = await rewriteQuestion(assessment, question, rewrite, evidence, model, signal);
      return signal.aborted ? cancelled() : c.json(preview);
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof StructuredModelError && error.reason === "timeout") ||
        (error instanceof ServiceError && error.code === "CANCELLED")
      )
        return cancelled();
      if (error instanceof ServiceError && error.code === "INVALID_OUTPUT") {
        return createErrorResponse(
          c,
          502,
          "HTTP_ERROR",
          "The AI could not produce a valid replacement. Try a more specific instruction.",
        );
      }
      if (error instanceof ServiceError && error.code === "PROVIDER_UNAVAILABLE") {
        return createErrorResponse(
          c,
          503,
          "HTTP_ERROR",
          "The AI server is unavailable. Check the model settings or try again later.",
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
      active--;
    }
  });
}
