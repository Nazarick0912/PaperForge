import {
  MAX_DECK_SLIDES,
  SlideSchema,
  SlideGenerationConfigSchema,
  SlideOutlineSchema,
  SlideThemeIdSchema,
  SourceReferenceListSchema,
} from "@paperforge/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AppEnv } from "../../config/env.js";
import { createErrorResponse } from "../../middleware/errors.js";
import { isJsonContentType } from "../../middleware/json.js";
import { createLocalOnlyMiddleware } from "../../middleware/local-only.js";
import { SLIDE_INTENT_HEADER, SLIDE_INTENT_VALUE } from "./persistence-routes.js";
import {
  resolveInstructionalContext,
  prepareEvidence,
  type InstructionalSourceReader,
} from "../../services/ai/evidence.js";
import { createSlideGeneration } from "../../services/ai/slide-generation.js";
import type { StructuredModelClient } from "../../services/ai/structured-model.js";
import {
  createCompatibleSlideGeneration,
  createGeminiSlideGeneration,
} from "./compatible-generation.js";
import { generationDeadlineMs } from "../../services/ai/operation.js";
import { ServiceError } from "../../services/errors.js";
import { createGeminiDeckGenerator } from "./gemini-deck.js";
import { planRefinement, refineSchema } from "./refine-request.js";
import { createVisualRefiner } from "./refine-visual.js";
import type { GeminiSlideTransport } from "../../services/ai/gemini-slide-transport.js";
import type { createGeminiSlideRefiner } from "./gemini-slide-refiner.js";

export interface SlideAuthoringDependencies {
  sources: InstructionalSourceReader;
  model?: StructuredModelClient;
  transport?: GeminiSlideTransport;
  generation?: ReturnType<typeof createSlideGeneration>;
  refineWording?: ReturnType<typeof createGeminiSlideRefiner>;
  freeTier?: boolean;
}

// The studio waits 610 seconds. A long outline takes several model calls.
const OUTLINE_DEADLINE_MS = 600_000;

const geminiConsent = z.strictObject({
  mode: z.enum(["funded", "free-tier"]),
  sendExtractedText: z.literal(true),
});
const buildDeckRequest = z.strictObject({
  outline: SlideOutlineSchema,
  otherSlides: z.string().max(400).array().max(MAX_DECK_SLIDES).optional(),
  theme: SlideThemeIdSchema,
  sourceReferences: SourceReferenceListSchema,
});
const reviseRequest = z
  .strictObject({
    mode: z.enum(["free-tier", "funded", "openai-compatible"]),
    selected: SlideSchema.array().min(1).max(60),
    instructions: z.string().trim().min(1).max(1600),
    sendExtractedText: z.literal(true),
    refine: refineSchema.optional(),
    theme: SlideThemeIdSchema.optional(),
  })
  .refine(({ refine, selected }) => !refine || selected.length === 1, {
    path: ["selected"],
    message: "Refine one slide at a time",
  });
const refineWordingRequest = z.strictObject({
  summary: z.string().trim().max(1_200).optional(),
  sourceReferences: SourceReferenceListSchema,
  sendExtractedText: z.literal(true),
  mode: z.literal("openai-compatible").optional(),
  freeTier: z.literal(true).optional(),
});

export function createSlideGenerationRoutes(
  config: AppEnv,
  {
    sources,
    transport,
    model,
    generation: suppliedGeneration,
    refineWording: suppliedRefiner,
    freeTier = false,
  }: SlideAuthoringDependencies,
) {
  const routes = new Hono();
  const localOnly = createLocalOnlyMiddleware(config, {
    intentHeader: SLIDE_INTENT_HEADER,
    intentValue: SLIDE_INTENT_VALUE,
    deniedMessage: "The request lacks permitted local slide authoring intent.",
    protectedMethods: ["POST", "PUT"],
  });
  routes.use("/*", localOnly);
  // An injected transport alone must never override the shared mock default.
  const compatible = config.AI_PROVIDER === "openai-compatible";
  const generation =
    suppliedGeneration ??
    createSlideGeneration(
      compatible ? createCompatibleSlideGeneration(model, sources) : undefined,
      config.AI_EVIDENCE_CHARACTERS,
    );
  const enabled =
    compatible ||
    (config.AI_PROVIDER === "gemini" &&
      (freeTier
        ? config.PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED
        : config.PAPERFORGE_SLIDES_GEMINI_LIVE_ENABLED));
  const ai = enabled && transport && createGeminiDeckGenerator(transport, sources);
  const refineVisual =
    enabled &&
    transport &&
    createVisualRefiner(transport, sources, {
      // A funded action pays for one dispatch and never retries by itself.
      retries: compatible || freeTier ? 1 : 0,
      budget: config.AI_EVIDENCE_CHARACTERS,
    });
  const gemini =
    !compatible &&
    enabled &&
    transport &&
    createSlideGeneration(
      createGeminiSlideGeneration(transport, sources, freeTier),
      config.AI_EVIDENCE_CHARACTERS,
    );
  function consentedGeneration(mode: "funded" | "free-tier") {
    if (!gemini || mode !== (freeTier ? "free-tier" : "funded"))
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Slide generation settings changed. Reload and check the selected provider.",
      );
    return gemini;
  }
  const refineWording = enabled && suppliedRefiner;
  const hosts = new Set([`${config.HOST}:${config.PORT}`]);
  if (config.NODE_ENV === "development") hosts.add("127.0.0.1:5173");
  const limit = bodyLimit({
    maxSize: 1536 * 1024,
    onError: (c) =>
      createErrorResponse(
        c,
        413,
        "HTTP_ERROR",
        "The slide request is too large. Choose fewer slides or use the whole-source selection.",
      ),
  });

  function handle<T, R extends object>(
    schema: z.ZodType<T>,
    generate: (data: T, signal: AbortSignal, c: Context) => Promise<R>,
    external: boolean | "deck" = false,
    deadlineMs = generationDeadlineMs(config.AI_TIMEOUT_MS),
  ) {
    return async (c: Context) => {
      c.header("Cache-Control", "no-store");
      const host = c.req.header("host");
      const origin = c.req.header("origin");
      if (!host || !hosts.has(host) || (origin !== undefined && origin !== `http://${host}`)) {
        return createErrorResponse(c, 403, "HTTP_ERROR", "Use the PaperForge loopback address.");
      }
      if (external === true && origin !== `http://${host}`) {
        return createErrorResponse(c, 403, "HTTP_ERROR", "Open Lecture Summary in PaperForge.");
      }
      if (!isJsonContentType(c.req.header("content-type"))) {
        return createErrorResponse(c, 415, "HTTP_ERROR", "Send an application/json request.");
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request.");
      }
      const parsed = schema.safeParse(body);
      if (!parsed.success) {
        return createErrorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Check the slide settings and selected sources.",
        );
      }
      const directDeck =
        external === "deck" &&
        typeof parsed.data === "object" &&
        parsed.data !== null &&
        "mode" in parsed.data;
      const live = (compatible && external !== true) || directDeck;
      if (live && origin !== `http://${host}`)
        return createErrorResponse(c, 403, "HTTP_ERROR", "Open the slide generator in PaperForge.");
      try {
        const signal = c.req.raw.signal;
        if (!compatible || external === true || directDeck)
          return c.json(await generate(parsed.data, signal, c));
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]);
        return c.json(await generate(parsed.data, deadline, c));
      } catch (error) {
        if (!(error instanceof ServiceError)) throw error;
        if (compatible && error.code === "PROVIDER_UNAVAILABLE")
          return createErrorResponse(c, 503, "HTTP_ERROR", error.message);
        switch (error.code) {
          case "INVALID_INPUT":
          case "SOURCE_UNUSABLE":
            return createErrorResponse(c, 422, "VALIDATION_ERROR", error.message);
          case "CANCELLED":
            return createErrorResponse(c, 408, "HTTP_ERROR", "The slide request was cancelled.");
          case "INVALID_OUTPUT":
            return createErrorResponse(
              c,
              502,
              "HTTP_ERROR",
              live
                ? error.message
                : external === true
                  ? "The AI service returned invalid wording. Try a shorter summary."
                  : "Slide generation returned an invalid draft.",
            );
          case "PROVIDER_UNAVAILABLE":
            if (live || (external === true && freeTier)) {
              return createErrorResponse(
                c,
                error.retryable ? 429 : 503,
                "HTTP_ERROR",
                error.message,
              );
            }
            return createErrorResponse(
              c,
              503,
              "HTTP_ERROR",
              external === true
                ? "The AI service is unavailable. Check the server settings and spending limit, or try again after the current request finishes."
                : "Slide generation is currently unavailable.",
            );
          default:
            return createErrorResponse(c, 500, "INTERNAL_ERROR", "Slide generation failed.");
        }
      }
    };
  }

  type SlideService = ReturnType<typeof createSlideGeneration>;
  type OutlineRequest = z.infer<typeof SlideGenerationConfigSchema>;
  type DeckRequest = z.infer<typeof buildDeckRequest>;
  const generateOutline = (
    service: SlideService,
    input: OutlineRequest,
    signal: AbortSignal,
    c: Context,
  ) =>
    service.generateSlideOutline(
      {
        config: input,
        instructionalSources: prepareEvidence(
          resolveInstructionalContext(input.sourceReferences, sources),
          {
            query: input.topicFocus ?? input.learningObjectives?.join(" "),
            focus: !!input.topicFocus,
            budget: config.AI_EVIDENCE_CHARACTERS,
            onCoverage: (rows) =>
              c.header(
                "X-PaperForge-Coverage",
                JSON.stringify(rows.map((r) => [r.covered, r.selected])),
              ),
          },
        ),
      },
      { signal },
    );
  const generateDeck = async (service: SlideService, input: DeckRequest, signal: AbortSignal) => {
    const context = resolveInstructionalContext(input.sourceReferences, sources);
    const deck = await service.generateSlideDeck(
      {
        outline: input.outline,
        otherSlides: input.otherSlides,
        theme: input.theme,
        instructionalSources: context,
      },
      { signal },
    );
    const locations = new Map(
      context.sources.flatMap(({ document, selectedSegments }) =>
        selectedSegments.map(({ id, locator }) => {
          const location =
            locator?.kind === "pdf-page"
              ? `page ${locator.pageNumber}`
              : locator?.kind === "pptx-slide"
                ? `slide ${locator.slideNumber}`
                : locator?.kind === "docx-paragraph"
                  ? `paragraph ${locator.paragraphNumber}`
                  : undefined;
          return [
            `${document.id.toLowerCase()}:${id.toLowerCase()}`,
            `Source: ${document.fileName}${location ? `, ${location}` : ""}`,
          ] as const;
        }),
      ),
    );
    for (const slide of deck.sections.flatMap(({ slides }) => slides)) {
      const citations = slide.sourceReferences.flatMap(({ documentId, segmentId }) => {
        const note = locations.get(`${documentId.toLowerCase()}:${segmentId?.toLowerCase() ?? ""}`);
        return note ? [note] : [];
      });
      slide.speakerNotes = [
        ...new Set([...(slide.speakerNotes ? [slide.speakerNotes] : []), ...citations]),
      ].join("\n");
    }
    return deck;
  };
  routes.get("/generation/options", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(
      ai || refineWording
        ? compatible
          ? "openai-compatible"
          : freeTier
            ? "free-tier"
            : true
        : false,
    );
  });
  routes.post(
    "/generate-outline",
    limit,
    handle(
      z.union([
        SlideGenerationConfigSchema,
        geminiConsent.extend({ config: SlideGenerationConfigSchema }),
      ]),
      (input, signal, c) =>
        "mode" in input
          ? generateOutline(consentedGeneration(input.mode), input.config, signal, c)
          : generateOutline(generation, input, signal, c),
      "deck",
      OUTLINE_DEADLINE_MS,
    ),
  );
  routes.post(
    "/generate-deck",
    limit,
    handle(
      z.union([
        buildDeckRequest,
        buildDeckRequest.extend(geminiConsent.shape),
        z.strictObject({
          mode: z.enum(["free-tier", "funded", "openai-compatible"]),
          config: SlideGenerationConfigSchema,
          acceptPartial: z.boolean(),
          sendExtractedText: z.literal(true),
        }),
        reviseRequest,
      ]),
      async (input, signal) => {
        if (!("mode" in input)) return generateDeck(generation, input, signal);
        if ("outline" in input) return generateDeck(consentedGeneration(input.mode), input, signal);
        if (
          !ai ||
          !refineVisual ||
          input.mode !== (compatible ? "openai-compatible" : freeTier ? "free-tier" : "funded")
        )
          throw new ServiceError(
            "PROVIDER_UNAVAILABLE",
            "AI settings for slides have changed or are disabled. Check server settings and reload PaperForge.",
          );
        if ("config" in input) return ai.generate(input.config, input.acceptPartial, signal);
        const { selected, instructions, refine, theme } = input;
        const plan = refine && planRefinement(selected[0]!, refine, instructions);
        return plan
          ? [await refineVisual(selected[0]!, plan, instructions, theme, signal)]
          : ai.revise(selected, instructions, signal);
      },
      "deck",
    ),
  );
  routes.post(
    "/refine-wording",
    limit,
    handle(
      refineWordingRequest,
      ({ mode, freeTier: requestedFreeTier, ...input }, signal) => {
        if (!refineWording) {
          throw new ServiceError(
            "PROVIDER_UNAVAILABLE",
            "AI wording suggestions are disabled on this server.",
          );
        }
        if (
          (mode === "openai-compatible") !== compatible ||
          Boolean(requestedFreeTier) !== freeTier
        ) {
          throw new ServiceError(
            "INVALID_INPUT",
            "AI settings have changed. Reload Lecture Summary and review the wording option again.",
          );
        }
        return refineWording(input, sources, signal);
      },
      true,
    ),
  );
  return routes;
}
