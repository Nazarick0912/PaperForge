import { Hono } from "hono";
import type { AppEnv } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/errors.js";
import {
  registerFrontendServing,
  type RegisterFrontendServingOptions,
} from "./middleware/frontend.js";
import { createAssessmentRoutes, type AssessmentDependencies } from "./modules/editor/routes.js";
import { createExamRoutes, type ExamRouteDependencies } from "./modules/exam/routes.js";
import { createQuizRoutes, type QuizRouteDependencies } from "./modules/quiz/routes.js";
import { createDevRoutes } from "./routes/dev.js";
import { createHealthRoutes } from "./routes/health.js";
import { createIngestionRoutes, type IngestionRouteDependencies } from "./routes/ingestion.js";

export interface CreateAppOptions {
  frontendDistDir?: string;
  frontendOptions?: RegisterFrontendServingOptions;
  ingestion?: IngestionRouteDependencies;
  assessments?: AssessmentDependencies;
  exam?: ExamRouteDependencies;
  quiz?: QuizRouteDependencies;
}

export function createApp(config: AppEnv, options: CreateAppOptions = {}): Hono {
  const app = new Hono();

  app.onError(errorHandler);
  app.notFound(notFoundHandler);

  const apiV1 = new Hono();
  apiV1.route("/health", createHealthRoutes());
  if (config.NODE_ENV !== "production") {
    apiV1.route("/dev", createDevRoutes());
  }

  if (options.ingestion) {
    apiV1.route("/", createIngestionRoutes(config, options.ingestion));
  }

  if (options.exam) {
    apiV1.route("/exams", createExamRoutes(config, options.exam));
  }

  if (options.quiz) {
    apiV1.route("/quizzes", createQuizRoutes(config, options.quiz));
  }

  if (options.assessments) {
    apiV1.route("/assessments", createAssessmentRoutes(config, options.assessments));
  }

  app.route("/api/v1", apiV1);

  if (options.frontendDistDir !== undefined) {
    registerFrontendServing(app, options.frontendDistDir, options.frontendOptions);
  }

  return app;
}
