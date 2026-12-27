import {
  DeletedResponseSchema,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  SlideDeckListResponseSchema,
  SourceAssignmentResponseSchema,
  type SourceAssignment,
  SourceMetadataResponseSchema,
  type SourceMetadataUpdate,
} from "@paperforge/shared";

import { apiRequest, revisionHeaders } from "./client";

export async function listSlideDecks(signal?: AbortSignal) {
  const { decks } = await apiRequest({
    path: "/api/v1/slides",
    schema: SlideDeckListResponseSchema,
    signal,
  });
  return decks;
}

export function deleteSlideDeck(id: string, signal?: AbortSignal, expected?: string) {
  return apiRequest({
    path: `/api/v1/slides/${encodeURIComponent(id)}`,
    method: "DELETE",
    headers: { "X-PaperForge-Intent": "slide-authoring", ...revisionHeaders(expected) },
    schema: DeletedResponseSchema.refine((result) => result.id.toLowerCase() === id.toLowerCase()),
    signal,
  });
}

export async function assignSourceCourse(body: SourceAssignment) {
  const { sources } = await apiRequest({
    path: "/api/v1/sources",
    method: "PATCH",
    headers: { [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE },
    body,
    schema: SourceAssignmentResponseSchema,
  });
  return sources;
}

export async function updateSourceMetadata(
  id: string,
  patch: SourceMetadataUpdate,
  signal?: AbortSignal,
) {
  const { source } = await apiRequest({
    path: `/api/v1/sources/${encodeURIComponent(id)}`,
    method: "PATCH",
    headers: { [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE },
    body: patch,
    schema: SourceMetadataResponseSchema,
    signal,
  });
  return source;
}
