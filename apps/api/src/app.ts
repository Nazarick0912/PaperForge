import { createAuthRoutes } from "./routes/auth.js";
import { requireSession, requireAdmin } from "./middleware/auth.js";
import { createLocalOnlyMiddleware } from "./middleware/local-only.js";
import type { AuthService } from "./services/auth.js";
import type { createAccountRepositories } from "./infrastructure/database/accounts.js";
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
import {
  createSlideGenerationRoutes,
  type SlideAuthoringDependencies,
} from "./modules/slides/generation-routes.js";
import {
  createSlidePersistenceRoutes,
  type SlideDeckRepository,
} from "./modules/slides/persistence-routes.js";
import { createDevRoutes } from "./routes/dev.js";
import { createAdminRoutes } from "./routes/admin.js";
import { createCourseRoutes } from "./routes/courses.js";
import { createHealthRoutes } from "./routes/health.js";
import { createIngestionRoutes, type IngestionRouteDependencies } from "./routes/ingestion.js";

export interface CreateAppOptions {
  auth?: AuthService;
  accounts?: Pick<ReturnType<typeof createAccountRepositories>, "users" | "courses">;
  frontendDistDir?: string;
  frontendOptions?: RegisterFrontendServingOptions;
  slideDecks?: SlideDeckRepository;
  slideAuthoring?: SlideAuthoringDependencies;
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
  // Keep the shared source library stable while any module is executing a write or
  // generation operation that resolves instructional or structural source evidence
  // before committing dependent records to SQLite (INT-010).
  let activeSourceConsumers = 0;
  const trackSourceConsumerWrite = async (
    c: { req: { method: string } },
    next: () => Promise<void>,
  ) => {
    if (c.req.method !== "POST" && c.req.method !== "PUT" && c.req.method !== "PATCH") {
      return next();
    }
    activeSourceConsumers++;
    try {
      await next();
    } finally {
      activeSourceConsumers--;
    }
  };
  apiV1.use("/slides/*", trackSourceConsumerWrite);
  apiV1.use("/exams/*", trackSourceConsumerWrite);
  apiV1.use("/quizzes/*", trackSourceConsumerWrite);
  apiV1.use("/assessments/*", trackSourceConsumerWrite);
  apiV1.route(
    "/health",
    createHealthRoutes(
      config.AI_PROVIDER === "openai-compatible" && config.AI_MODEL
        ? { provider: config.AI_PROVIDER, modelId: config.AI_MODEL }
        : undefined,
    ),
  );

  if (config.NODE_ENV !== "production") {
    apiV1.route("/dev", createDevRoutes());
  }

  // Public handlers above (and the auth router) terminate before this boundary.
  apiV1.route("/auth", createAuthRoutes(config, options.auth));
  apiV1.use("/*", requireSession(options.auth));
  apiV1.use("/admin/*", createLocalOnlyMiddleware(config), requireAdmin);
  apiV1.use("/courses/*", createLocalOnlyMiddleware(config));

  if (options.accounts) {
    apiV1.route(
      "/admin",
      createAdminRoutes(
        config,
        options.accounts.users,
        () => activeSourceConsumers > 0 || options.ingestion?.jobs.processing === true,
      ),
    );
    apiV1.route("/courses", createCourseRoutes(options.accounts.courses));
  }

  if (options.ingestion) {
    apiV1.route(
      "/",
      createIngestionRoutes(config, options.ingestion, () => activeSourceConsumers > 0),
    );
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

  if (options.slideDecks !== undefined) {
    apiV1.route("/slides", createSlidePersistenceRoutes(config, options.slideDecks));
  }
  if (options.slideAuthoring !== undefined) {
    apiV1.route("/slides", createSlideGenerationRoutes(config, options.slideAuthoring));
  }

  app.route("/api/v1", apiV1);

  if (options.frontendDistDir !== undefined) {
    registerFrontendServing(app, options.frontendDistDir, options.frontendOptions);
  }

  return app;
}
