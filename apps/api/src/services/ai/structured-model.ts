import { ServiceError } from "../errors.js";

export interface StructuredModelRequest {
  schemaName: string;
  systemInstruction: string;
  userText: string;
  images?: readonly { mimeType: "image/png"; bytes: Uint8Array }[];
  jsonSchema: Record<string, unknown>;
  maxTextBytes: number;
  timeoutMs?: number;
  /** Replaces the configured timeout when several calls share one longer deadline. */
  remainingMs?: number;
  signal?: AbortSignal;
}
export interface StructuredModelResult {
  text: string;
  model?: string;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
}
export interface StructuredModelClient {
  readonly provider: "openai-compatible";
  readonly modelId: string;
  generate(request: StructuredModelRequest): Promise<StructuredModelResult>;
}

const messages = {
  timeout: "The AI server took too long to respond.",
  network: "Could not reach the AI server.",
  auth: "The AI server rejected access. Check AI_API_KEY.",
  "not-found": "Model or endpoint not found. Check AI_MODEL and AI_BASE_URL.",
  quota: "The AI server rejected the request because of a quota or billing limit.",
  "rate-limited": "The AI server is busy or its quota was reached.",
  unavailable: "The AI server is having problems. Try again later.",
  "request-too-large":
    "The request exceeded the AI server's input or output size limit. Select fewer sources or try a smaller blueprint.",
  http: "The AI server rejected the request. Check the configured model and server compatibility.",
  incomplete: "The AI server did not complete the answer.",
  refused: "The AI server declined the request.",
  "invalid-response": "The AI server returned an invalid answer.",
  "too-large": "The AI server returned too much data.",
  cancelled: "The AI request was cancelled.",
};
export class StructuredModelError extends ServiceError {
  constructor(
    readonly reason: keyof typeof messages,
    readonly httpStatus?: number,
    readonly retryAfterMs?: number,
  ) {
    super(
      reason === "cancelled"
        ? "CANCELLED"
        : ["incomplete", "refused", "invalid-response", "too-large"].includes(reason)
          ? "INVALID_OUTPUT"
          : "PROVIDER_UNAVAILABLE",
      messages[reason],
      {
        retryable:
          reason === "rate-limited" ||
          reason === "unavailable" ||
          httpStatus === 408 ||
          (httpStatus !== undefined && httpStatus >= 500),
      },
    );
    this.name = "StructuredModelError";
  }
}
