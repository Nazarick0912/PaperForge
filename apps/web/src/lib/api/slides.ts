import {
  SlideSchema,
  type Slide,
  SlideDeckSchema,
  SlideOutlineSchema,
  type SlideDeck,
  type SlideGenerationConfig,
  type SlideOutline,
  type SlideOutlineSlide,
  type SlideThemeId,
  type SourceReference,
} from "@paperforge/shared";

import { apiDownload, apiRequest } from "./client";
import { ApiClientError } from "./errors";

export type GeminiSlideMode = "funded" | "free-tier";

function deckPath(id: string) {
  const parsed = SlideDeckSchema.shape.id.safeParse(id);
  if (!parsed.success) {
    throw new ApiClientError({
      kind: "validation",
      message: "This saved deck link has an invalid ID.",
    });
  }
  return `/api/v1/slides/${parsed.data}`;
}

const SLIDE_AUTHORING_HEADERS = { "X-PaperForge-Intent": "slide-authoring" } as const;

export async function openSlideDeck(id: string, signal?: AbortSignal): Promise<SlideDeck> {
  return apiRequest({ path: deckPath(id), schema: SlideDeckSchema, signal });
}

export async function saveSlideDeck(deck: SlideDeck, signal?: AbortSignal): Promise<SlideDeck> {
  return apiRequest({
    path: deckPath(deck.id),
    method: "PUT",
    headers: SLIDE_AUTHORING_HEADERS,
    body: deck,
    schema: SlideDeckSchema,
    signal,
  });
}

export function getSlideGenerationOptions(signal: AbortSignal) {
  return apiRequest<GeminiSlideMode | null>({
    path: "/api/v1/slides/generation/options",
    schema: {
      safeParse: (data) => {
        if (data === true) return { success: true, data: "funded" };
        if (data === "free-tier") return { success: true, data };
        if (data === false) return { success: true, data: null };
        return { success: false };
      },
    },
    signal,
  });
}

export function requestSlideOutline(config: SlideGenerationConfig, signal: AbortSignal) {
  return apiRequest({
    path: "/api/v1/slides/generate-outline",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: config,
    schema: SlideOutlineSchema,
    signal,
  });
}

export function requestGeneratedDeck(
  outline: SlideOutline,
  theme: SlideThemeId,
  sourceReferences: readonly SourceReference[],
  signal: AbortSignal,
) {
  return apiRequest({
    path: "/api/v1/slides/generate-deck",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: { outline, theme, sourceReferences },
    schema: SlideDeckSchema,
    signal,
  });
}

export function requestSlideWording(
  { summary, sourceReferences }: Pick<SlideOutlineSlide, "summary" | "sourceReferences">,
  mode: GeminiSlideMode,
  signal: AbortSignal,
) {
  return apiRequest<{ summary: string }>({
    path: "/api/v1/slides/refine-wording",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: {
      summary,
      sourceReferences,
      sendExtractedText: true,
      ...(mode === "free-tier" ? { freeTier: true } : {}),
    },
    schema: {
      safeParse(data) {
        if (
          typeof data !== "object" ||
          data === null ||
          !("summary" in data) ||
          typeof data.summary !== "string" ||
          !data.summary.trim()
        ) {
          return { success: false };
        }
        return { success: true, data: { summary: data.summary } };
      },
    },
    signal,
    timeoutMs: 125_000,
  });
}

const PPTX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export async function downloadSlideDeck(id: string, signal: AbortSignal) {
  const { body, headers } = await apiDownload(
    { path: `${deckPath(id)}/export.pptx`, signal, timeoutMs: 30_000 },
    PPTX_MEDIA_TYPE,
  );
  const disposition = headers.get("Content-Disposition");
  const filename =
    disposition?.match(/\bfilename="([a-z0-9-]+\.pptx)"/i)?.[1] ?? "PaperForge-Slides.pptx";
  return { file: body, filename };
}

export function generateTeachingDeck(
  config: SlideGenerationConfig,
  mode: GeminiSlideMode,
  acceptPartial: boolean,
  signal: AbortSignal,
) {
  return apiRequest({
    path: "/api/v1/slides/generate-deck",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: { mode, config, acceptPartial, sendExtractedText: true },
    schema: SlideDeckSchema,
    timeoutMs: 600_000,
    signal,
  });
}

export function reviseTeachingSlides(
  selected: Slide[],
  instructions: string,
  mode: GeminiSlideMode,
  signal: AbortSignal,
) {
  return apiRequest({
    path: "/api/v1/slides/generate-deck",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: { mode, selected, instructions, sendExtractedText: true },
    schema: SlideSchema.array(),
    timeoutMs: 600_000,
    signal,
  });
}
