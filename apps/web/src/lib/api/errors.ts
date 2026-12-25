import type { ApiErrorCode } from "@paperforge/shared";

export type ApiClientErrorKind =
  "network" | "http" | "invalid_json" | "validation" | "timeout" | "aborted";

export interface ApiClientErrorOptions {
  kind: ApiClientErrorKind;
  message: string;
  status?: number;
  apiCode?: ApiErrorCode;
  headers?: Headers;
  cause?: unknown;
}

export class ApiClientError extends Error {
  readonly kind: ApiClientErrorKind;
  readonly status?: number;
  readonly apiCode?: ApiErrorCode;
  readonly headers?: Headers;

  constructor(options: ApiClientErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "ApiClientError";
    this.kind = options.kind;
    this.status = options.status;
    this.apiCode = options.apiCode;
    this.headers = options.headers;
  }
}

export function isApiClientError(error: unknown): error is ApiClientError {
  return error instanceof ApiClientError;
}

export { ApiClientError as ApiError };

// A well-formed application error tells us the request failed. A missing or
// unreadable response cannot tell us whether a write reached the server.
export function outcomeUnknown(error: unknown) {
  return (
    isApiClientError(error) && (error.kind !== "http" || !error.apiCode || error.status === 408)
  );
}
