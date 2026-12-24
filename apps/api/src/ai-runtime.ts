import { generationDeadlineMs } from "./services/ai/operation.js";
import { createEducationalExamServiceRuntime } from "./services/ai/exam-runtime.js";
import type { AppEnv } from "./config/env.js";
import { createIngestionRuntime, type LocalPersistence } from "./ingestion-runtime.js";
import { createCompatibleBlueprintController } from "./modules/exam/compatible-blueprint.js";
import type { ExamRouteDependencies } from "./modules/exam/routes.js";
import { createQuizAiGeneration } from "./modules/quiz/quiz-ai-generation.js";
import {
  buildQuizAiResponseJsonSchema,
  MAX_QUIZ_AI_RESPONSE_BYTES,
} from "./modules/quiz/quiz-ai-response.js";
import { createGeminiSlideRefiner } from "./modules/slides/gemini-slide-refiner.js";
import type { GeminiSlideTransport } from "./services/ai/gemini-slide-transport.js";
import { configuredModel } from "./services/ai/openai-compatible-client.js";
import { MAX_QUIZ_QUESTIONS } from "./services/ai/quiz-generation.js";

import {
  createLiveBlueprintExtractionController,
  loadOperatorBlueprintAuthorizationsFromFile,
} from "./modules/exam/live-blueprint-extraction.js";

import {
  createLiveExamGenerationController,
  loadOperatorExamAuthorizationsFromFile,
} from "./modules/exam/live-exam-generation.js";

export function createAiRuntime(
  env: AppEnv,
  local: LocalPersistence,
  shutdown?: AbortSignal,
  liveExamGenerationTestOverrides?: {
    readonly testEndpointBaseUrl?: string;
    readonly now?: () => Date;
  },
) {
  const timeoutMs = env.AI_TIMEOUT_MS ?? 120000;
  const routeTimeoutMs = timeoutMs + 5000;
  const generationTimeoutMs = generationDeadlineMs(timeoutMs);
  const client =
    env.AI_PROVIDER === "openai-compatible" || env.PAPERFORGE_VISION_MODE === "openai-compatible"
      ? configuredModel(env, shutdown)
      : undefined;
  const { jobs, routeDependencies: ingestion } = createIngestionRuntime({ env, local, client });
  const { sources, assessments, examBlueprintLifecycle: blueprintLifecycle } = local.repositories;
  const authorizationFilePath = env.PAPERFORGE_BLUEPRINT_AUTHORIZATION_FILE;
  const geminiBlueprint =
    env.PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED === true
      ? createLiveBlueprintExtractionController({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          listAuthorizations: () => {
            if (!authorizationFilePath) {
              return [];
            }
            try {
              return loadOperatorBlueprintAuthorizationsFromFile(authorizationFilePath);
            } catch (error) {
              const errorName = error instanceof Error ? error.name : "UnknownError";
              console.error(
                `[api] Failed to load operator blueprint authorizations (${errorName}); refusing live blueprint dispatch.`,
              );
              return [];
            }
          },
        })
      : undefined;

  const examAuthorizationFilePath = env.PAPERFORGE_EXAM_AUTHORIZATION_FILE;
  const liveExamGeneration =
    env.AI_PROVIDER === "gemini" && env.PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED === true
      ? createLiveExamGenerationController({
          env,
          usageLedger: local.usageLedger,
          sources,
          blueprintLifecycle,
          assessments,
          ...(liveExamGenerationTestOverrides?.testEndpointBaseUrl !== undefined
            ? {
                testEndpointBaseUrl: liveExamGenerationTestOverrides.testEndpointBaseUrl,
              }
            : {}),
          ...(liveExamGenerationTestOverrides?.now !== undefined
            ? { now: liveExamGenerationTestOverrides.now }
            : {}),
          listAuthorizations: () => {
            if (!examAuthorizationFilePath) {
              return [];
            }
            try {
              return loadOperatorExamAuthorizationsFromFile(examAuthorizationFilePath);
            } catch (error) {
              const errorName = error instanceof Error ? error.name : "UnknownError";
              console.error(
                `[api] Failed to load operator examination authorizations (${errorName}); refusing live examination dispatch.`,
              );
              return [];
            }
          },
        })
      : undefined;

  const model = env.AI_PROVIDER === "openai-compatible" ? client : undefined;
  const exam: ExamRouteDependencies = {
    rewriteModel: model,
    sources,
    assessments,
    blueprintLifecycle,
    liveExamGeneration,
    liveBlueprintExtraction: model
      ? createCompatibleBlueprintController(model, sources, routeTimeoutMs)
      : geminiBlueprint,
    generation: model
      ? {
          mode: model.provider,
          timeoutMs: generationTimeoutMs,
          adapter: createEducationalExamServiceRuntime({
            env,
            usageLedger: local.usageLedger,
            client: model,
          }).generation,
        }
      : undefined,
  };
  const quiz = {
    rewriteModel: model,
    sources,
    assessments,
    timeoutMs: model ? generationTimeoutMs : undefined,
    adapter: model
      ? createQuizAiGeneration({
          limits: { maxQuestions: MAX_QUIZ_QUESTIONS, maxPromptBytes: 4 * 1024 * 1024 },
          provider: async (prompt, options, dispatchBudget) =>
            (
              await model.generate({
                schemaName: "quiz",
                systemInstruction: prompt.systemInstruction,
                userText: prompt.contents,
                jsonSchema: buildQuizAiResponseJsonSchema(),
                maxTextBytes: MAX_QUIZ_AI_RESPONSE_BYTES,
                signal: options?.signal,
                dispatchBudget,
              })
            ).text,
        })
      : undefined,
  };
  // INT-011: Gemini slide flags alone never install a live transport at startup.
  const transport: GeminiSlideTransport | undefined = model
    ? async (request, signal) =>
        (
          await model.generate({
            schemaName: request.operation ?? "wording",
            systemInstruction: request.systemInstruction,
            userText: request.contents,
            jsonSchema: request.responseJsonSchema,
            maxTextBytes: 1024 * 1024,
            signal,
          })
        ).text
    : undefined;
  const slideAuthoring = {
    sources,
    model,
    transport,
    refineWording: transport ? createGeminiSlideRefiner(transport) : undefined,
  };
  return { jobs, ingestion, exam, quiz, slideAuthoring };
}
