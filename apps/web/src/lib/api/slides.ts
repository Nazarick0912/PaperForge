import { SlideDeckSchema, type SlideDeck } from "@paperforge/shared";

import { apiDownload, apiRequest } from "./client";
import { ApiClientError } from "./errors";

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

export async function openSlideDeck(id: string, signal?: AbortSignal): Promise<SlideDeck> {
  return apiRequest({ path: deckPath(id), schema: SlideDeckSchema, signal });
}

export async function saveSlideDeck(deck: SlideDeck, signal?: AbortSignal): Promise<SlideDeck> {
  return apiRequest({
    path: deckPath(deck.id),
    method: "PUT",
    body: deck,
    schema: SlideDeckSchema,
    signal,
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
