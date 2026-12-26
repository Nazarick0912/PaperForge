import {
  AcceptedIngestionJobSchema,
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  IngestionCapabilitiesResponseSchema,
  IngestionJobSchema,
  type ExtractionMode,
} from "@paperforge/shared";
import { apiRequest } from "./client";
import { isApiClientError } from "./errors";

const intent = { [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE };

export interface UploadDocumentOptions {
  readonly owner: string;
  readonly mode?: ExtractionMode;
  readonly externalVisualConsent?: boolean;
  readonly courseCode?: string;
}

export function requestCapabilities(signal: AbortSignal) {
  return apiRequest({
    path: "/api/v1/sources/ingestion-capabilities",
    schema: IngestionCapabilitiesResponseSchema,
    signal,
  });
}

export function uploadDocument(file: File, signal: AbortSignal, options: UploadDocumentOptions) {
  const body = new FormData();
  body.append("file", file);
  const headers: Record<string, string> = { ...intent, "X-PaperForge-Upload-Owner": options.owner };
  if (options.mode === "hybrid") {
    headers[INGESTION_EXTRACTION_MODE_HEADER] = "hybrid";
    if (options.externalVisualConsent === true) {
      headers[INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER] = INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE;
    }
  }
  return apiRequest({
    path:
      "/api/v1/sources/upload" +
      (options.courseCode ? "?" + new URLSearchParams({ courseCode: options.courseCode }) : ""),
    method: "POST",
    headers,
    body,
    signal,
    timeoutMs: 305_000,
    schema: AcceptedIngestionJobSchema,
  });
}

const MAX_BUSY_WAIT_SECONDS = 60;

/** How long the server asked us to wait, or undefined if it did not refuse the upload as busy. */
export function busyWaitMs(error: unknown): number | undefined {
  if (!isApiClientError(error) || error.status !== 409 || error.apiCode !== "INGESTION_BUSY")
    return undefined;
  const header = error.headers?.get("Retry-After") ?? "";
  return /^\d+$/.test(header) ? Math.min(Number(header), MAX_BUSY_WAIT_SECONDS) * 1000 : 0;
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
