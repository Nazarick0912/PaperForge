import {
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  IngestionIdSchema,
  SourceListSchema,
  SourceRetrievalSchema,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { apiRequest, apiRequestWithReader } from "./client";
import { ApiClientError } from "./errors";

export function requestSources(signal: AbortSignal, cursor?: string) {
  const query = cursor ? "?cursor=" + encodeURIComponent(IngestionIdSchema.parse(cursor)) : "";
  return apiRequest({ path: "/api/v1/sources" + query, schema: SourceListSchema, signal });
}

const UNCONFIRMED_PLANS_HEADER = "X-PaperForge-Unconfirmed-Plans";

export interface UnconfirmedPlans {
  message: string;
  confirmation: string;
}

export async function deleteUploadedSource(
  id: string,
  confirmation?: string,
): Promise<{ cleanupComplete: boolean } | { unconfirmed: UnconfirmedPlans }> {
  try {
    return await apiRequestWithReader(
      {
        path: "/api/v1/sources/" + encodeURIComponent(IngestionIdSchema.parse(id)),
        method: "DELETE",
        headers: {
          [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
          ...(confirmation ? { [UNCONFIRMED_PLANS_HEADER]: confirmation } : {}),
        },
      },
      async (response) => {
        if (response.status !== 204) {
          throw new ApiClientError({
            kind: "validation",
            message: "Could not confirm source deletion.",
          });
        }
        return { cleanupComplete: response.headers.get("X-PaperForge-Cleanup") !== "incomplete" };
      },
    );
  } catch (error) {
    const required =
      error instanceof ApiClientError && error.headers?.get(UNCONFIRMED_PLANS_HEADER);
    if (!required) throw error;
    return { unconfirmed: { message: error.message, confirmation: required } };
  }
}

export async function requestSource(id: string, signal: AbortSignal) {
  const result = await apiRequest({
    path: "/api/v1/sources/" + encodeURIComponent(IngestionIdSchema.parse(id)),
    schema: SourceRetrievalSchema,
    signal,
  });
  if (result.source.id.toLowerCase() !== id.toLowerCase()) {
    throw new ApiClientError({
      kind: "validation",
      message: "PaperForge returned a different source.",
    });
  }
  return result;
}

const MAX_PREVIEW_BYTES = 10 * 1024 * 1024;

export function isPreviewable(asset: SourceVisualAsset): boolean {
  return (
    (asset.mimeType === "image/png" || asset.mimeType === "image/jpeg") &&
    asset.byteLength <= MAX_PREVIEW_BYTES
  );
}

export function requestVisualPreview(
  sourceId: string,
  asset: SourceVisualAsset,
  signal: AbortSignal,
) {
  if (!isPreviewable(asset)) throw new TypeError("This visual asset is unavailable for preview.");
  const source = IngestionIdSchema.parse(sourceId);
  const id = IngestionIdSchema.parse(asset.id);
  return apiRequestWithReader(
    {
      path: `/api/v1/sources/${source}/assets/${id}`,
      headers: { Accept: asset.mimeType },
      signal,
    },
    async (response) => {
      function invalidPreview(): ApiClientError {
        return new ApiClientError({
          kind: "validation",
          message: "The visual preview did not match its saved descriptor.",
        });
      }
      if (response.headers.get("Content-Type") !== asset.mimeType || !response.body) {
        await response.body?.cancel();
        throw invalidPreview();
      }
      const reader = response.body.getReader();
      const bytes = new Uint8Array(asset.byteLength);
      let offset = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (offset + chunk.value.length > bytes.length) {
            await reader.cancel();
            throw invalidPreview();
          }
          bytes.set(chunk.value, offset);
          offset += chunk.value.length;
        }
      } finally {
        reader.releaseLock();
      }
      if (offset !== bytes.length) throw invalidPreview();
      return new Blob([bytes], { type: asset.mimeType });
    },
  );
}
