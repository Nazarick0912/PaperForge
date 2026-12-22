import { INGESTION_INTENT_HEADER, INGESTION_INTENT_VALUE } from "@paperforge/shared";

import {
  DeleteResponseSchema,
  sessionRequest,
  SlideDecksResponseSchema,
  SourceMetadataResponseSchema,
  type SourceMetadataPatch,
} from "./overhaul-contracts";

export function listSlideDecks(signal?: AbortSignal) {
  return sessionRequest({ path: "/api/v1/slides", schema: SlideDecksResponseSchema, signal });
}

export function deleteSlideDeck(id: string, signal?: AbortSignal) {
  return sessionRequest({
    path: `/api/v1/slides/${encodeURIComponent(id)}`,
    method: "DELETE",
    headers: { "X-PaperForge-Intent": "slide-authoring" },
    schema: DeleteResponseSchema(id),
    signal,
  });
}

export function updateSourceMetadata(id: string, patch: SourceMetadataPatch, signal?: AbortSignal) {
  return sessionRequest({
    path: `/api/v1/sources/${encodeURIComponent(id)}`,
    method: "PATCH",
    headers: { [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE },
    body: patch,
    schema: SourceMetadataResponseSchema,
    signal,
  });
}
