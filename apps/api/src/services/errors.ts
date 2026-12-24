export interface ServiceCallOptions {
  /** Optional cooperative cancellation signal propagated by future adapters. */
  readonly signal?: AbortSignal;
}

export type ServiceErrorCode =
  | "INVALID_INPUT"
  | "SOURCE_UNUSABLE"
  | "UNSUPPORTED_FORMAT"
  | "INVALID_OUTPUT"
  | "PROVIDER_UNAVAILABLE"
  | "CANCELLED"
  | "INTERNAL_ERROR";

export interface ServiceErrorOptions {
  readonly cause?: unknown;
  readonly retryable?: boolean;
  readonly repairInstruction?: string;
}

/**
 * Typed operational error for backend service boundaries.
 * Decoupled from HTTP status codes and sanitized from raw upstream payloads;
 * callers and HTTP handlers must never automatically serialize `cause`.
 */
export class ServiceError extends Error {
  readonly code: ServiceErrorCode;
  readonly retryable: boolean;
  readonly repairInstruction: string | undefined;

  constructor(code: ServiceErrorCode, message: string, options: ServiceErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "ServiceError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.repairInstruction = options.repairInstruction;
  }
}
