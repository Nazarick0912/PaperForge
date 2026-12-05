import { ServiceError, type ServiceErrorCode, type ServiceErrorOptions } from "../errors.js";

/**
 * Narrow backend-internal failure classification for native PDF extraction so PF-04.3-B2
 * job orchestration can distinguish caller cancellation, native extraction deadline expiry,
 * busy single-worker rejection, input validation failure, and worker operational failures
 * without parsing human-readable error strings.
 */
export type PdfExtractionFailureReason =
  | "CALLER_CANCELLED"
  | "EXTRACTION_DEADLINE_EXCEEDED"
  | "INPUT_VALIDATION_FAILED"
  | "WORKER_BUSY"
  | "WORKER_OPERATIONAL_FAILURE";

export interface PdfExtractionServiceErrorOptions extends ServiceErrorOptions {
  readonly extractionReason: PdfExtractionFailureReason;
}

/**
 * Backward-compatible `ServiceError` subclass carrying a structured `extractionReason`.
 * Preserves `err instanceof ServiceError`, `err.name === "ServiceError"`, and existing
 * `ServiceErrorCode` values.
 */
export class PdfExtractionServiceError extends ServiceError {
  readonly extractionReason: PdfExtractionFailureReason;

  constructor(code: ServiceErrorCode, message: string, options: PdfExtractionServiceErrorOptions) {
    super(code, message, options);
    this.extractionReason = options.extractionReason;
  }
}

export function getPdfExtractionFailureReason(
  error: unknown,
): PdfExtractionFailureReason | undefined {
  if (error instanceof PdfExtractionServiceError) {
    return error.extractionReason;
  }
  return undefined;
}
