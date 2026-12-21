import { SlideDeckSchema } from "@paperforge/shared";
import { Hono } from "hono";
import type { AppEnv } from "../../config/env.js";
import type { openLocalPersistence } from "../../infrastructure/database/index.js";
import { SlideSourceUnavailableError } from "../../infrastructure/database/repositories.js";
import { createErrorResponse } from "../../middleware/errors.js";
import { isJsonContentType } from "../../middleware/json.js";
import { createLocalOnlyMiddleware } from "../../middleware/local-only.js";
import {
  exportSlideDeck,
  PPTX_MEDIA_TYPE,
  pptxFilename,
  UnsupportedPptxTextError,
} from "./pptx-export.js";

export type SlideDeckRepository = ReturnType<
  typeof openLocalPersistence
>["repositories"]["slideDecks"];

export const SLIDE_INTENT_HEADER = "X-PaperForge-Intent";
export const SLIDE_INTENT_VALUE = "slide-authoring";

export function createSlidePersistenceRoutes(config: AppEnv, decks: SlideDeckRepository): Hono {
  const routes = new Hono();
  const localOnly = createLocalOnlyMiddleware(config, {
    intentHeader: SLIDE_INTENT_HEADER,
    intentValue: SLIDE_INTENT_VALUE,
    deniedMessage: "The request lacks permitted local slide authoring intent.",
    protectedMethods: ["POST", "PUT"],
  });
  routes.use("/*", localOnly);

  routes.get("/:deckId", (c) => {
    c.header("Cache-Control", "no-store");
    const id = SlideDeckSchema.shape.id.safeParse(c.req.param("deckId"));
    if (!id.success) return createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid deck ID");

    const deck = decks.get(id.data);
    if (deck === undefined) return createErrorResponse(c, 404, "NOT_FOUND", "Saved deck not found");
    return c.json(deck, 200);
  });

  routes.get("/:deckId/export.pptx", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = SlideDeckSchema.shape.id.safeParse(c.req.param("deckId"));
    if (!id.success) return createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid deck ID");

    const deck = decks.get(id.data);
    if (deck === undefined) return createErrorResponse(c, 404, "NOT_FOUND", "Saved deck not found");

    try {
      const file = await exportSlideDeck(deck);
      return c.body(file, 200, {
        "Content-Type": PPTX_MEDIA_TYPE,
        "Content-Disposition": `attachment; filename="${pptxFilename(deck.title)}"`,
      });
    } catch (error) {
      if (error instanceof UnsupportedPptxTextError) {
        return createErrorResponse(c, 422, "VALIDATION_ERROR", error.message);
      }
      throw error;
    }
  });

  routes.put("/:deckId", async (c) => {
    const id = SlideDeckSchema.shape.id.safeParse(c.req.param("deckId"));
    if (!id.success || !isJsonContentType(c.req.header("content-type"))) {
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid deck save request");
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body");
    }

    const parsed = SlideDeckSchema.safeParse(body);
    if (!parsed.success || parsed.data.id.toLowerCase() !== id.data.toLowerCase()) {
      return createErrorResponse(
        c,
        400,
        "VALIDATION_ERROR",
        "Invalid slide deck or mismatched deck ID",
      );
    }

    try {
      decks.save(parsed.data);
    } catch (error) {
      if (error instanceof SlideSourceUnavailableError) {
        return createErrorResponse(c, 409, "HTTP_ERROR", error.message);
      }
      throw error;
    }
    return c.json(parsed.data, 200);
  });

  return routes;
}
