import {
  SlideSchema,
  type Slide,
  SlideDeckSchema,
  SlideOutlineSchema,
  type SlideDeck,
  type SlideDiagram,
  type SlideGenerationConfig,
  type SlideOutline,
  type SlideOutlineSlide,
  type SlideThemeId,
  type SourceReference,
} from "@paperforge/shared";

import {
  metadataQuery,
  apiDownload,
  apiRequest,
  documentRequest,
  revisionHeaders,
  COMPATIBLE_MODEL_TIMEOUT_MS,
} from "./client";
import { ApiClientError } from "./errors";

// A long outline takes several model calls. The server stops after 600 seconds.
const OUTLINE_TIMEOUT_MS = 610_000;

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

export function openSlideDeck(id: string, signal?: AbortSignal) {
  return documentRequest({ path: deckPath(id), schema: SlideDeckSchema, signal });
}

export function saveSlideDeck(
  deck: SlideDeck,
  signal?: AbortSignal,
  meta?: Parameters<typeof metadataQuery>[0],
  expected?: string,
) {
  return documentRequest({
    path: deckPath(deck.id) + metadataQuery(meta),
    method: "PUT",
    headers: { ...SLIDE_AUTHORING_HEADERS, ...revisionHeaders(expected) },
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

function geminiConsent(mode?: SlideAiMode) {
  return mode && mode !== "openai-compatible" ? { mode, sendExtractedText: true } : undefined;
}

export function requestSlideOutline(
  config: SlideGenerationConfig,
  signal: AbortSignal,
  mode?: SlideAiMode,
) {
  return apiRequest({
    path: "/api/v1/slides/generate-outline",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: geminiConsent(mode) ? { ...geminiConsent(mode), config } : config,
    schema: SlideOutlineSchema,
    signal,
    timeoutMs: OUTLINE_TIMEOUT_MS,
  });
}

/** Writes the slides in `outline`, which can be part of a longer deck. */
export function requestGeneratedDeck(
  outline: SlideOutline,
  otherSlides: string[],
  theme: SlideThemeId,
  sourceReferences: readonly SourceReference[],
  signal: AbortSignal,
  mode?: SlideAiMode,
) {
  return apiRequest({
    path: "/api/v1/slides/generate-deck",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: { outline, otherSlides, theme, sourceReferences, ...geminiConsent(mode) },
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
  const { body } = await apiDownload(
    { path: `${deckPath(id)}/export.pptx`, signal, timeoutMs: 30_000 },
    PPTX_MEDIA_TYPE,
  );
  return body;
}

/** What is selected on the slide and how to change it. Without an action the server reads the request. */
export interface SlideRefinement {
  selection: "text" | "visual";
  action?:
    | "to-table"
    | "to-chart"
    | "to-diagram"
    | "diagram-style"
    | "to-text"
    | "simplify-visual"
    | "custom";
  diagramStructure?: SlideDiagram["structure"];
}

/** Rewrites text and keeps visuals, unless `change` allows one slide's visual to change. */
export function reviseTeachingSlides(
  selected: Slide[],
  instructions: string,
  mode: SlideAiMode,
  signal: AbortSignal,
  change?: { refine: SlideRefinement; theme: SlideThemeId },
) {
  return apiRequest({
    path: "/api/v1/slides/generate-deck",
    method: "POST",
    headers: SLIDE_AUTHORING_HEADERS,
    body: { mode, selected, instructions, sendExtractedText: true, ...change },
    schema: SlideSchema.array(),
    timeoutMs: mode === "openai-compatible" ? 1_800_000 : 600_000,
    signal,
  });
}
