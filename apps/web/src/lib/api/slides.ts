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

import { metadataQuery, apiDownload, apiRequest, COMPATIBLE_MODEL_TIMEOUT_MS } from "./client";
import { ApiClientError } from "./errors";

export type SlideAiMode = "funded" | "free-tier" | "openai-compatible";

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

export async function saveSlideDeck(
  deck: SlideDeck,
  signal?: AbortSignal,
  meta?: Parameters<typeof metadataQuery>[0],
): Promise<SlideDeck> {
  return apiRequest({
    path: deckPath(deck.id) + metadataQuery(meta),
    method: "PUT",
    headers: SLIDE_AUTHORING_HEADERS,
    body: deck,
    schema: SlideDeckSchema,
    signal,
  });
}

export function getSlideGenerationOptions(signal: AbortSignal) {
  return apiRequest<SlideAiMode | null>({
    path: "/api/v1/slides/generation/options",
    schema: {
      safeParse: (data) => {
        if (data === true) return { success: true, data: "funded" };
        if (data === "free-tier" || data === "openai-compatible") return { success: true, data };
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
    timeoutMs: COMPATIBLE_MODEL_TIMEOUT_MS,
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
    timeoutMs: COMPATIBLE_MODEL_TIMEOUT_MS,
  });
}

export function requestSlideWording(
  { summary, sourceReferences }: Pick<SlideOutlineSlide, "summary" | "sourceReferences">,
  mode: SlideAiMode,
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
      ...(mode === "openai-compatible" ? { mode } : {}),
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
    timeoutMs: mode === "openai-compatible" ? COMPATIBLE_MODEL_TIMEOUT_MS : 125_000,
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
  mode: SlideAiMode,
  acceptPartial: boolean,
  signal: AbortSignal,
) {
  return apiRequest({
    path: "/api/v1/slides/generate-deck",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: { mode, config, acceptPartial, sendExtractedText: true },
    schema: SlideDeckSchema,
    timeoutMs: mode === "openai-compatible" ? 1_800_000 : 600_000,
    signal,
  });
}

export function reviseTeachingSlides(
  selected: Slide[],
  instructions: string,
  mode: SlideAiMode,
  signal: AbortSignal,
) {
  return apiRequest({
    path: "/api/v1/slides/generate-deck",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: { mode, selected, instructions, sendExtractedText: true },
    schema: SlideSchema.array(),
    timeoutMs: mode === "openai-compatible" ? 1_800_000 : 600_000,
    signal,
  });
}
