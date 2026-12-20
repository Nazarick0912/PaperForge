import { Hono } from "hono";
import type { AppEnv } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/errors.js";
import {
  registerFrontendServing,
  type RegisterFrontendServingOptions,
} from "./middleware/frontend.js";
import {
  createSlideGenerationRoutes,
  type SlideAuthoringDependencies,
} from "./modules/slides/generation-routes.js";
import {
  createSlidePersistenceRoutes,
  type SlideDeckRepository,
} from "./modules/slides/persistence-routes.js";
import { createDevRoutes } from "./routes/dev.js";
import { createHealthRoutes } from "./routes/health.js";
import { createIngestionRoutes, type IngestionRouteDependencies } from "./routes/ingestion.js";

export interface CreateAppOptions {
  frontendDistDir?: string;
  frontendOptions?: RegisterFrontendServingOptions;
  slideDecks?: SlideDeckRepository;
  slideAuthoring?: SlideAuthoringDependencies;
  ingestion?: IngestionRouteDependencies;
}

export function createApp(config: AppEnv, options: CreateAppOptions = {}): Hono {
  const app = new Hono();

  app.onError(errorHandler);
  app.notFound(notFoundHandler);

  const apiV1 = new Hono();
  // The local workspace has one writer. Keep its source library stable while
  // asynchronous slide generation, revision or saving is in progress.
  let slideWrites = 0;
  apiV1.use("/slides/*", async (c, next) => {
    if (c.req.method !== "POST" && c.req.method !== "PUT") return next();
    slideWrites++;
    try {
      await next();
    } finally {
      slideWrites--;
    }
  });
  apiV1.route("/health", createHealthRoutes());
  if (options.slideDecks !== undefined) {
    apiV1.route("/slides", createSlidePersistenceRoutes(options.slideDecks));
  }
  if (options.slideAuthoring !== undefined) {
    apiV1.route("/slides", createSlideGenerationRoutes(config, options.slideAuthoring));
  }

  if (config.NODE_ENV !== "production") {
    apiV1.route("/dev", createDevRoutes());
  }

  if (options.ingestion) {
    apiV1.route(
      "/",
      createIngestionRoutes(config, options.ingestion, () => slideWrites > 0),
    );
  }

  app.route("/api/v1", apiV1);

  if (options.frontendDistDir !== undefined) {
    registerFrontendServing(app, options.frontendDistDir, options.frontendOptions);
  }

  return app;
}
