import {
  AcceptedIngestionJobSchema,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  IngestionJobSchema,
  SourceRetrievalSchema,
} from "@paperforge/shared";
import { apiRequest } from "../../lib/api/client";

const intent = { [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE };

export function uploadPdf(file: File, signal: AbortSignal) {
  const body = new FormData();
  body.append("file", file);
  return apiRequest({
    path: "/api/v1/sources/upload",
    method: "POST",
    headers: intent,
    body,
    signal,
    timeoutMs: 305_000,
    schema: AcceptedIngestionJobSchema,
  });
}

export function requestJob(id: string, signal: AbortSignal, cancel = false) {
  return apiRequest({
    path: "/api/v1/ingestion-jobs/" + encodeURIComponent(id),
    method: cancel ? "DELETE" : "GET",
    headers: cancel ? intent : undefined,
    schema: IngestionJobSchema,
    signal,
  });
}

export function requestSource(id: string, signal: AbortSignal) {
  return apiRequest({
    path: "/api/v1/sources/" + encodeURIComponent(id),
    schema: SourceRetrievalSchema,
    signal,
  });
}
