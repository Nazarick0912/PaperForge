import { IngestionIdSchema, SourceRetrievalSchema } from "@paperforge/shared";

import { apiRequest } from "./client";
import { ApiClientError } from "./errors";

export async function requestSource(id: string, signal: AbortSignal) {
  const parsed = IngestionIdSchema.safeParse(id.trim());
  if (!parsed.success) {
    throw new ApiClientError({ kind: "validation", message: "Enter a valid source ID." });
  }
  return apiRequest({
    path: `/api/v1/sources/${parsed.data}`,
    schema: SourceRetrievalSchema,
    signal,
  });
}
