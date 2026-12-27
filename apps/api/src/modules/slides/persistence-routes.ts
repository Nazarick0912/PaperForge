import {
  exportFilename,
  slidePresentation,
  slideVisual,
  MAX_DECK_SLIDES,
  type SlideDeck,
  DeletedResponseSchema,
  DOCUMENT_REVISION_HEADER,
  DocumentMetadataResponseSchema,
  DocumentMetadataUpdateSchema,
  SlideDeckListResponseSchema,
  SlideDeckSchema,
} from "@paperforge/shared";
import { equationTree } from "./slide-equation.js";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../../config/env.js";
import type { openLocalPersistence } from "../../infrastructure/database/index.js";
import { SlideSourceUnavailableError } from "../../infrastructure/database/repositories.js";
import { createErrorResponse } from "../../middleware/errors.js";
import { readJsonRequest } from "../../middleware/json.js";
import { createLocalOnlyMiddleware } from "../../middleware/local-only.js";
import { expectedRevision, parseMetadataQuery } from "../../routes/metadata-query.js";
import {
  exportSlideDeck,
  PPTX_MEDIA_TYPE,
  UnsupportedPptxTextError,
  VisualExportError,
} from "./pptx-export.js";

export type SlideDeckRepository = ReturnType<
  typeof openLocalPersistence
>["repositories"]["slideDecks"];

export const SLIDE_INTENT_HEADER = "X-PaperForge-Intent";
export const SLIDE_INTENT_VALUE = "slide-authoring";
const missing = (c: Context) => createErrorResponse(c, 404, "NOT_FOUND", "Saved deck not found");
const invalidId = (c: Context) =>
  createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid deck ID");

function slideCount(deck: SlideDeck) {
  return deck.sections.reduce((total, section) => total + section.slides.length, 0);
}

export function createSlidePersistenceRoutes(config: AppEnv, decks: SlideDeckRepository): Hono {
  const routes = new Hono();
  const localOnly = createLocalOnlyMiddleware(config, {
    intentHeader: SLIDE_INTENT_HEADER,
    intentValue: SLIDE_INTENT_VALUE,
    deniedMessage: "The request lacks permitted local slide authoring intent.",
    protectedMethods: ["POST", "PUT"],
  });
  routes.use("/*", localOnly);

  routes.get("/", (c) =>
    c.json(SlideDeckListResponseSchema.parse({ decks: decks.listSummaries() })),
  );

  routes.get("/:deckId", (c) => {
    c.header("Cache-Control", "no-store");
    const id = SlideDeckSchema.shape.id.safeParse(c.req.param("deckId"));
    if (!id.success) return invalidId(c);

    const saved = decks.getWithRevision(id.data);
    if (!saved) return missing(c);
    c.header(DOCUMENT_REVISION_HEADER, saved.revision);
    return c.json(saved.value, 200);
  });

  routes.get("/:deckId/export.pptx", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = SlideDeckSchema.shape.id.safeParse(c.req.param("deckId"));
    if (!id.success) return invalidId(c);

    const deck = decks.get(id.data);
    if (deck === undefined) return missing(c);

    try {
      const file = await exportSlideDeck(deck, decks);
      return c.body(file, 200, {
        "Content-Type": PPTX_MEDIA_TYPE,
        "Content-Disposition": `attachment; filename="${exportFilename(deck.title, "pptx")}"`,
      });
    } catch (error) {
      if (error instanceof UnsupportedPptxTextError || error instanceof VisualExportError) {
        return createErrorResponse(c, 422, "VALIDATION_ERROR", error.message);
      }
      throw error;
    }
  });

  routes.put("/:deckId", async (c) => {
    const id = SlideDeckSchema.shape.id.safeParse(c.req.param("deckId"));
    if (!id.success) {
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid deck save request");
    }
    const metadata = parseMetadataQuery(c.req.url);
    if (!metadata.success)
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid document metadata query.");
    const body = await readJsonRequest(
      c,
      SlideDeckSchema,
      "Invalid slide deck or mismatched deck ID",
      16 * 1024 * 1024,
    );
    if (body.response) return body.response;
    if (body.data.id.toLowerCase() !== id.data.toLowerCase()) {
      return createErrorResponse(
        c,
        400,
        "VALIDATION_ERROR",
        "Invalid slide deck or mismatched deck ID",
      );
    }

    const expected = expectedRevision(c);
    if (expected.response) return expected.response;
    const font = slidePresentation.themes[body.data.theme].body.label;
    for (const section of body.data.sections)
      for (const slide of section.slides) {
        const visual = slideVisual(slide);
        if (!visual || !slide.boxes?.visual) continue;
        const area = slidePresentation.visualArea(
          visual,
          slide.boxes.visual,
          font,
          slide.sourceReferences.length > 0,
          equationTree,
        );
        if (area.error)
          return createErrorResponse(
            c,
            422,
            "VALIDATION_ERROR",
            `On “${slide.title}”, enlarge the visual box or reset the slide layout.`,
          );
      }
    const count = slideCount(body.data);
    if (count > MAX_DECK_SLIDES) {
      const previous = decks.get(id.data);
      if (!previous || count > slideCount(previous))
        return createErrorResponse(
          c,
          422,
          "VALIDATION_ERROR",
          `A deck can have up to ${MAX_DECK_SLIDES} slides.`,
        );
    }

    try {
      const saved = decks.save(body.data, metadata.data, expected.value);
      c.header(DOCUMENT_REVISION_HEADER, saved.revision);
      return c.json(saved.value, 200);
    } catch (error) {
      if (error instanceof SlideSourceUnavailableError) {
        return createErrorResponse(c, 409, "HTTP_ERROR", error.message);
      }
      throw error;
    }
  });

  routes.patch("/:deckId", async (c) => {
    const id = SlideDeckSchema.shape.id.safeParse(c.req.param("deckId"));
    if (!id.success) return invalidId(c);
    const body = await readJsonRequest(c, DocumentMetadataUpdateSchema, "Invalid deck metadata.");
    if (body.response) return body.response;
    const metadata = decks.updateMetadata(id.data, body.data);
    return metadata ? c.json(DocumentMetadataResponseSchema.parse(metadata)) : missing(c);
  });

  routes.delete("/:deckId", (c) => {
    const id = SlideDeckSchema.shape.id.safeParse(c.req.param("deckId"));
    if (!id.success) return invalidId(c);
    const expected = expectedRevision(c);
    if (expected.response) return expected.response;
    return decks.delete(id.data, expected.value)
      ? c.json(DeletedResponseSchema.parse({ deleted: true, id: id.data }))
      : missing(c);
  });

  return routes;
}
