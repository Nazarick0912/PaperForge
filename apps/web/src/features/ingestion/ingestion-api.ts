import {
  AcceptedIngestionJobSchema,
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  IngestionCapabilitiesResponseSchema,
  IngestionJobSchema,
  SourceRetrievalSchema,
  type ExtractionMode,
} from "@paperforge/shared";
import { apiRequest } from "../../lib/api/client";

const intent = { [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE };

export interface UploadPdfOptions {
  readonly mode?: ExtractionMode;
  readonly externalVisualConsent?: boolean;
}

export function requestCapabilities(signal: AbortSignal) {
  return apiRequest({
    path: "/api/v1/sources/ingestion-capabilities",
    schema: IngestionCapabilitiesResponseSchema,
    signal,
  });
}

export function uploadPdf(file: File, signal: AbortSignal, options?: UploadPdfOptions) {
  const body = new FormData();
  body.append("file", file);
  const headers: Record<string, string> = { ...intent };
  if (options?.mode === "hybrid") {
    headers[INGESTION_EXTRACTION_MODE_HEADER] = "hybrid";
    if (options.externalVisualConsent === true) {
      headers[INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER] = INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE;
    }
  }
  return apiRequest({
    path: "/api/v1/sources/upload",
    method: "POST",
    headers,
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

export function buildVisualAssetUrl(sourceId: string, assetId: string): string {
  return (
    "/api/v1/sources/" + encodeURIComponent(sourceId) + "/assets/" + encodeURIComponent(assetId)
  );
}
