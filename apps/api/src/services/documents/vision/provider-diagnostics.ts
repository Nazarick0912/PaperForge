import { z } from "zod";
import type { UsageOutcomeCategory } from "../../../infrastructure/database/usage-ledger.js";

/**
 * Closed allowlist of canonical Google API / gRPC status codes observed in Gemini JSON error
 * responses. Arbitrary or unrecognized status strings are never retained or emitted.
 */
export const RECOGNIZED_PROVIDER_RPC_STATUSES = [
  "INVALID_ARGUMENT",
  "FAILED_PRECONDITION",
  "OUT_OF_RANGE",
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  "NOT_FOUND",
  "ABORTED",
  "ALREADY_EXISTS",
  "RESOURCE_EXHAUSTED",
  "CANCELLED",
  "DATA_LOSS",
  "UNKNOWN",
  "INTERNAL",
  "UNIMPLEMENTED",
  "UNAVAILABLE",
  "DEADLINE_EXCEEDED",
] as const;

export type RecognizedProviderRpcStatus = (typeof RECOGNIZED_PROVIDER_RPC_STATUSES)[number];

const RECOGNIZED_RPC_STATUS_SET: ReadonlySet<string> = new Set(RECOGNIZED_PROVIDER_RPC_STATUSES);

/**
 * Locally assigned backend-private failure categories, kept explicitly distinct from observed
 * provider RPC status codes.
 */
export const VISION_PROVIDER_FAILURE_CATEGORIES = [
  "request-rejected",
  "auth-or-permission",
  "model-or-route-not-found",
  "quota-or-billing",
  "provider-server-error",
  "network-or-transport",
  "timeout",
  "cancelled",
  "unknown-provider-failure",
] as const;

export type VisionProviderFailureCategory = (typeof VISION_PROVIDER_FAILURE_CATEGORIES)[number];

/**
 * Bounded closed-set safe failure subtypes. Never contains raw provider text, error stacks,
 * hostnames, paths, headers, or credentials.
 */
export const VISION_PROVIDER_FAILURE_SUBTYPES = [
  "none",
  "schema-complexity-rejected",
  "unsupported-request-parameter",
  "request-payload-invalid",
  "precondition-or-region-restricted",
  "credentials-invalid",
  "permission-denied",
  "model-not-found-or-unsupported",
  "resource-not-found",
  "rate-limit-or-quota-exhausted",
  "billing-or-payment-required",
  "provider-internal-error",
  "provider-service-unavailable",
  "connection-refused",
  "connection-reset-or-closed",
  "dns-resolution-failed",
  "tls-or-certificate-error",
  "malformed-error-response",
  "network-fetch-failed",
  "local-deadline-exceeded",
  "caller-cancelled",
  "hung-after-abort",
] as const;

export type VisionProviderFailureSubtype = (typeof VISION_PROVIDER_FAILURE_SUBTYPES)[number];

export const VISION_PROVIDER_DIAGNOSTIC_LOG_PREFIX = "[paperforge:vision-diagnostic]" as const;

/**
 * Strictly bounded, nonsecret backend-private diagnostic record for dispatched vision provider
 * failures (`OBS-P044-015`). Excluded from `@paperforge/shared` and canonical `SourceDocument`.
 */
export const VisionProviderFailureDiagnosticSchema = z.strictObject({
  event: z.literal("vision-provider-failure"),
  timestamp: z.string().min(1).max(64),
  attemptId: z.string().min(1).max(128).nullable(),
  jobId: z.string().min(1).max(128),
  prospectiveSourceId: z.string().min(1).max(128),
  regionId: z.string().min(1).max(128),
  visualAssetId: z.string().min(1).max(128),
  providerName: z.string().min(1).max(64),
  requestedModel: z.string().min(1).max(128),
  failureCategory: z.enum(VISION_PROVIDER_FAILURE_CATEGORIES),
  httpStatus: z.number().int().min(100).max(599).nullable(),
  providerStatus: z.enum(RECOGNIZED_PROVIDER_RPC_STATUSES).nullable(),
  providerStatusUnrecognized: z.boolean(),
  failureSubtype: z.enum(VISION_PROVIDER_FAILURE_SUBTYPES),
  dispatchDurationMs: z.number().finite().nonnegative().nullable(),
  safeSummary: z.string().min(1).max(256),
});

export type VisionProviderFailureDiagnostic = z.infer<typeof VisionProviderFailureDiagnosticSchema>;

export type VisionProviderDiagnosticSink = (diagnostic: VisionProviderFailureDiagnostic) => void;

export interface ClassifiedProviderDispatchFailure {
  readonly failureCategory: VisionProviderFailureCategory;
  readonly httpStatus: number | null;
  readonly providerStatus: RecognizedProviderRpcStatus | null;
  readonly providerStatusUnrecognized: boolean;
  readonly failureSubtype: VisionProviderFailureSubtype;
  readonly outcomeCategory: UsageOutcomeCategory;
  readonly safeSummary: string;
  readonly diagnostic: VisionProviderFailureDiagnostic;
}

const MAX_PARSED_ERROR_BODY_CHARS = 262_144;
const MAX_TRANSIENT_MESSAGE_INSPECT_CHARS = 2_048;
const MAX_CAUSE_WALK_DEPTH = 4;

interface ParsedSdkErrorPayload {
  readonly httpStatus: number | null;
  readonly providerStatus: RecognizedProviderRpcStatus | null;
  readonly providerStatusUnrecognized: boolean;
  readonly errorInfoReason: string | null;
  readonly transientMessageSample: string;
}

function readValidatedHttpStatus(candidate: unknown): number | null {
  if (
    typeof candidate === "number" &&
    Number.isInteger(candidate) &&
    candidate >= 100 &&
    candidate <= 599
  ) {
    return candidate;
  }
  return null;
}

function matchRecognizedRpcStatus(raw: unknown): {
  readonly status: RecognizedProviderRpcStatus | null;
  readonly unrecognized: boolean;
} {
  if (raw === null || raw === undefined) {
    return { status: null, unrecognized: false };
  }
  if (typeof raw !== "string") {
    return { status: null, unrecognized: true };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { status: null, unrecognized: false };
  }
  if (RECOGNIZED_RPC_STATUS_SET.has(trimmed)) {
    return { status: trimmed as RecognizedProviderRpcStatus, unrecognized: false };
  }
  return { status: null, unrecognized: true };
}

function extractErrorInfoReason(details: unknown): string | null {
  if (!Array.isArray(details)) {
    return null;
  }
  const limit = Math.min(details.length, 8);
  for (let i = 0; i < limit; i += 1) {
    const entry = details[i];
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const reason = (entry as { reason?: unknown }).reason;
    if (typeof reason === "string" && reason.trim().length > 0 && reason.length <= 128) {
      return reason.trim().toUpperCase();
    }
  }
  return null;
}

/**
 * Inspects actual `@google/genai@3.7.0` `ApiError` and HTTP/JSON error payloads strictly
 * transiently. In `@google/genai@3.7.0`, `throwErrorIfNotOK()` raises `new ApiError({ status,
 * message: JSON.stringify(errorBody) })`, where `errorBody` is either the parsed Google JSON
 * `{ error: { code, message, status, details } }` or a synthesized `{ error: { message, code,
 * status: statusText } }` wrapper for non-JSON responses.
 *
 * Raw error text is NEVER returned in the diagnostic record; only validated integers, closed-set
 * allowlisted codes, and a bounded transient sample (discarded before returning diagnostics) are
 * inspected.
 */
function inspectSdkErrorPayload(error: unknown): ParsedSdkErrorPayload {
  let httpStatus: number | null = null;
  let rawMessage = "";

  if (typeof error === "object" && error !== null) {
    const obj = error as {
      status?: unknown;
      statusCode?: unknown;
      message?: unknown;
      error?: unknown;
    };
    httpStatus = readValidatedHttpStatus(obj.status) ?? readValidatedHttpStatus(obj.statusCode);
    if (typeof obj.message === "string") {
      rawMessage = obj.message;
    }
  }

  let providerStatus: RecognizedProviderRpcStatus | null = null;
  let providerStatusUnrecognized = false;
  let errorInfoReason: string | null = null;
  let transientMessageSample = "";

  // Attempt bounded JSON parsing of `@google/genai` ApiError.message (which holds JSON.stringify(errorBody)).
  let parsedObj: Record<string, unknown> | null = null;
  if (rawMessage.length > 0 && rawMessage.length <= MAX_PARSED_ERROR_BODY_CHARS) {
    const trimmed = rawMessage.trimStart();
    if (trimmed.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          parsedObj = parsed as Record<string, unknown>;
        }
      } catch {
        // Non-JSON or truncated message; fall back safely without throwing.
      }
    }
  }

  // Also check structured `.error` property (used by some SDK error subclasses).
  if (
    parsedObj === null &&
    typeof error === "object" &&
    error !== null &&
    typeof (error as { error?: unknown }).error === "object" &&
    (error as { error?: unknown }).error !== null
  ) {
    parsedObj = (error as { error: Record<string, unknown> }).error;
  }

  if (parsedObj !== null) {
    const inner =
      typeof parsedObj.error === "object" &&
      parsedObj.error !== null &&
      !Array.isArray(parsedObj.error)
        ? (parsedObj.error as Record<string, unknown>)
        : parsedObj;

    if (httpStatus === null) {
      httpStatus = readValidatedHttpStatus(inner.code) ?? readValidatedHttpStatus(parsedObj.code);
    }

    const statusCandidate = inner.status !== undefined ? inner.status : parsedObj.status;
    const statusCheck = matchRecognizedRpcStatus(statusCandidate);
    providerStatus = statusCheck.status;
    providerStatusUnrecognized = statusCheck.unrecognized;

    errorInfoReason =
      extractErrorInfoReason(inner.details) ?? extractErrorInfoReason(parsedObj.details);

    const innerMessage =
      typeof inner.message === "string"
        ? inner.message
        : typeof parsedObj.message === "string"
          ? parsedObj.message
          : "";
    transientMessageSample = innerMessage.slice(0, MAX_TRANSIENT_MESSAGE_INSPECT_CHARS);
  } else if (rawMessage.length > 0) {
    transientMessageSample = rawMessage.slice(0, MAX_TRANSIENT_MESSAGE_INSPECT_CHARS);
  }

  return {
    httpStatus,
    providerStatus,
    providerStatusUnrecognized,
    errorInfoReason,
    transientMessageSample,
  };
}

function collectCauseCodes(error: unknown): readonly string[] {
  const codes: string[] = [];
  const visited = new Set<unknown>();
  const queue: Array<{ readonly value: unknown; readonly depth: number }> = [
    { value: error, depth: 0 },
  ];

  while (queue.length > 0 && codes.length < 8) {
    const item = queue.shift()!;
    const current = item.value;
    if (
      typeof current !== "object" ||
      current === null ||
      visited.has(current) ||
      item.depth > MAX_CAUSE_WALK_DEPTH
    ) {
      continue;
    }
    visited.add(current);

    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.trim().length > 0 && code.length <= 64) {
      codes.push(code.trim().toUpperCase());
    }

    const cause = (current as { cause?: unknown }).cause;
    if (cause !== undefined) {
      queue.push({ value: cause, depth: item.depth + 1 });
    }

    const errors = (current as { errors?: unknown }).errors;
    if (Array.isArray(errors)) {
      for (let i = 0; i < Math.min(errors.length, 4); i += 1) {
        queue.push({ value: errors[i], depth: item.depth + 1 });
      }
    }
  }

  return codes;
}

function classifyNetworkCause(
  error: unknown,
  causeCodes: readonly string[],
): { readonly kind: "timeout" | "network"; readonly subtype: VisionProviderFailureSubtype } | null {
  for (const code of causeCodes) {
    if (
      code === "ETIMEDOUT" ||
      code === "UND_ERR_CONNECT_TIMEOUT" ||
      code === "UND_ERR_HEADERS_TIMEOUT" ||
      code === "UND_ERR_BODY_TIMEOUT"
    ) {
      return { kind: "timeout", subtype: "local-deadline-exceeded" };
    }
    if (code === "ECONNREFUSED") {
      return { kind: "network", subtype: "connection-refused" };
    }
    if (
      code === "ECONNRESET" ||
      code === "EPIPE" ||
      code === "ECONNABORTED" ||
      code === "UND_ERR_SOCKET" ||
      code === "UND_ERR_CLOSED" ||
      code === "ERR_SOCKET_CLOSED" ||
      code === "ENETUNREACH" ||
      code === "EHOSTUNREACH"
    ) {
      return { kind: "network", subtype: "connection-reset-or-closed" };
    }
    if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME") {
      return { kind: "network", subtype: "dns-resolution-failed" };
    }
    if (
      code.startsWith("ERR_TLS_") ||
      code.startsWith("CERT_") ||
      code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
      code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
      code === "SELF_SIGNED_CERT_IN_CHAIN"
    ) {
      return { kind: "network", subtype: "tls-or-certificate-error" };
    }
  }

  if (
    error instanceof TypeError &&
    typeof error.message === "string" &&
    error.message.toLowerCase().includes("fetch failed")
  ) {
    return { kind: "network", subtype: "network-fetch-failed" };
  }

  return null;
}

function isAbortOrTimeoutSdkError(error: unknown): boolean {
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return true;
    }
    const lower = error.message.slice(0, MAX_TRANSIENT_MESSAGE_INSPECT_CHARS).toLowerCase();
    if (lower.includes("aborted") || lower.includes("timeout") || lower.includes("timed out")) {
      return true;
    }
  }
  return false;
}

function isSchemaComplexityMessage(lowerSample: string): boolean {
  if (
    lowerSample.includes("too many states for serving") ||
    lowerSample.includes("constraint that has too many states") ||
    lowerSample.includes("schema produces a constraint") ||
    lowerSample.includes("too many states")
  ) {
    return true;
  }
  const mentionsSchemaField =
    lowerSample.includes("response_json_schema") ||
    lowerSample.includes("responsejsonschema") ||
    lowerSample.includes("response_schema") ||
    lowerSample.includes("responseschema") ||
    lowerSample.includes("json schema");
  const mentionsComplexityOrNesting =
    lowerSample.includes("nesting depth") ||
    lowerSample.includes("too complex") ||
    lowerSample.includes("state limit") ||
    lowerSample.includes("maxitems") ||
    lowerSample.includes("schema is too large");
  return mentionsSchemaField && mentionsComplexityOrNesting;
}

function isUnsupportedRequestParameterMessage(lowerSample: string): boolean {
  const mentionsKnownParam =
    lowerSample.includes("temperature") ||
    lowerSample.includes("top_p") ||
    lowerSample.includes("top_k") ||
    lowerSample.includes("media_resolution") ||
    lowerSample.includes("mediaresolution") ||
    lowerSample.includes("thinking_level") ||
    lowerSample.includes("thinkinglevel") ||
    lowerSample.includes("thinking_config") ||
    lowerSample.includes("thinkingconfig") ||
    lowerSample.includes("response_json_schema") ||
    lowerSample.includes("responsejsonschema");
  if (!mentionsKnownParam) {
    return false;
  }
  return (
    lowerSample.includes("unknown name") ||
    lowerSample.includes("not supported") ||
    lowerSample.includes("unsupported") ||
    lowerSample.includes("is not allowed") ||
    lowerSample.includes("invalid value at")
  );
}

function isModelNotFoundMessage(lowerSample: string): boolean {
  return (
    lowerSample.includes("is not found for api version") ||
    lowerSample.includes("is not supported for generatecontent") ||
    (lowerSample.includes("models/") && lowerSample.includes("not found")) ||
    lowerSample.includes("model_not_found")
  );
}

function isExplicitApiKeyInvalid(errorInfoReason: string | null, lowerSample: string): boolean {
  return (
    errorInfoReason === "API_KEY_INVALID" ||
    lowerSample.includes("api_key_invalid") ||
    lowerSample.includes("api key not valid")
  );
}

function isExplicitBillingPrecondition(
  errorInfoReason: string | null,
  lowerSample: string,
): boolean {
  return (
    errorInfoReason === "BILLING_DISABLED" ||
    lowerSample.includes("billing is not enabled") ||
    lowerSample.includes("billing account") ||
    lowerSample.includes("billing disabled") ||
    lowerSample.includes("payment required")
  );
}

function formatCodeSuffix(
  httpStatus: number | null,
  providerStatus: RecognizedProviderRpcStatus | null,
): string {
  const parts: string[] = [];
  if (httpStatus !== null) {
    parts.push(`HTTP ${httpStatus}`);
  }
  if (providerStatus !== null) {
    parts.push(providerStatus);
  }
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

function buildSafeSummary(
  category: VisionProviderFailureCategory,
  subtype: VisionProviderFailureSubtype,
  httpStatus: number | null,
  providerStatus: RecognizedProviderRpcStatus | null,
): string {
  const suffix = formatCodeSuffix(httpStatus, providerStatus);

  switch (category) {
    case "request-rejected":
      switch (subtype) {
        case "schema-complexity-rejected":
          return `Gemini provider rejected the visual extraction request due to structured-output schema complexity${suffix}.`;
        case "unsupported-request-parameter":
          return `Gemini provider rejected an unsupported visual extraction request parameter${suffix}.`;
        case "precondition-or-region-restricted":
          return `Gemini provider rejected the visual extraction request due to an account or region precondition${suffix}.`;
        default:
          return `Gemini provider rejected the visual extraction request${suffix}.`;
      }
    case "auth-or-permission":
      return subtype === "permission-denied"
        ? `Gemini provider denied permission for visual extraction${suffix}.`
        : `Gemini provider rejected credentials or authorization for visual extraction${suffix}.`;
    case "model-or-route-not-found":
      return subtype === "model-not-found-or-unsupported"
        ? `Gemini provider reported the requested model is unavailable or unsupported${suffix}.`
        : `Gemini provider returned not found for the visual extraction endpoint or resource${suffix}.`;
    case "quota-or-billing":
      return subtype === "billing-or-payment-required"
        ? `Gemini provider rejected visual extraction due to billing or payment constraints${suffix}.`
        : `Gemini provider rejected visual extraction due to quota or rate-limit constraints${suffix}.`;
    case "provider-server-error":
      return subtype === "provider-service-unavailable"
        ? `Gemini provider was temporarily unavailable${suffix}.`
        : `Gemini provider encountered a server-side failure${suffix}.`;
    case "network-or-transport":
      return `Network or transport error while contacting Gemini provider (${subtype}).`;
    case "timeout":
      return subtype === "hung-after-abort"
        ? "Gemini provider transport remained unsettled after abort grace period."
        : "Gemini provider request timed out before returning a response.";
    case "cancelled":
      return subtype === "hung-after-abort"
        ? "Gemini provider transport remained unsettled after caller cancellation."
        : "Gemini provider request was cancelled after dispatch.";
    case "unknown-provider-failure":
      return subtype === "malformed-error-response"
        ? `Gemini provider returned a malformed error response${suffix}.`
        : `Gemini provider request failed with an unclassified error${suffix}.`;
  }
}

export interface ClassifyProviderDispatchFailureInput {
  readonly error: unknown;
  readonly hungAfterAbort: boolean;
  readonly callerCancelled: boolean;
  readonly deadlineExceeded: boolean;
  readonly attemptId: string | null;
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly regionId: string;
  readonly visualAssetId: string;
  readonly providerName: string;
  readonly requestedModel: string;
  readonly dispatchDurationMs: number | null;
  readonly timestamp?: string;
}

/**
 * Classifies a dispatched Gemini SDK failure into bounded allowlisted categories, validated
 * HTTP status, closed-set Google RPC status, and safe predefined descriptions.
 */
export function classifyProviderDispatchFailure(
  input: ClassifyProviderDispatchFailureInput,
): ClassifiedProviderDispatchFailure {
  const parsed = inspectSdkErrorPayload(input.error);
  const causeCodes = collectCauseCodes(input.error);
  const lowerSample = parsed.transientMessageSample.toLowerCase();

  let failureCategory: VisionProviderFailureCategory;
  let failureSubtype: VisionProviderFailureSubtype;
  let outcomeCategory: UsageOutcomeCategory;

  const networkMatch = classifyNetworkCause(input.error, causeCodes);

  if (input.hungAfterAbort) {
    failureCategory = input.callerCancelled ? "cancelled" : "timeout";
    failureSubtype = "hung-after-abort";
    outcomeCategory = "unsettled-after-abort";
  } else if (input.callerCancelled) {
    failureCategory = "cancelled";
    failureSubtype = "caller-cancelled";
    outcomeCategory = "cancelled-after-dispatch";
  } else if (
    input.deadlineExceeded ||
    (parsed.httpStatus === null &&
      (networkMatch?.kind === "timeout" || isAbortOrTimeoutSdkError(input.error)))
  ) {
    failureCategory = "timeout";
    failureSubtype = "local-deadline-exceeded";
    outcomeCategory = "timeout";
  } else if (
    parsed.httpStatus === 401 ||
    parsed.httpStatus === 403 ||
    parsed.providerStatus === "UNAUTHENTICATED" ||
    parsed.providerStatus === "PERMISSION_DENIED" ||
    isExplicitApiKeyInvalid(parsed.errorInfoReason, lowerSample)
  ) {
    failureCategory = "auth-or-permission";
    failureSubtype =
      parsed.httpStatus === 401 ||
      parsed.providerStatus === "UNAUTHENTICATED" ||
      isExplicitApiKeyInvalid(parsed.errorInfoReason, lowerSample)
        ? "credentials-invalid"
        : "permission-denied";
    outcomeCategory = "auth-failure";
  } else if (
    parsed.httpStatus === 402 ||
    parsed.httpStatus === 429 ||
    parsed.providerStatus === "RESOURCE_EXHAUSTED" ||
    (parsed.providerStatus === "FAILED_PRECONDITION" &&
      isExplicitBillingPrecondition(parsed.errorInfoReason, lowerSample))
  ) {
    failureCategory = "quota-or-billing";
    failureSubtype =
      parsed.httpStatus === 402 ||
      isExplicitBillingPrecondition(parsed.errorInfoReason, lowerSample)
        ? "billing-or-payment-required"
        : "rate-limit-or-quota-exhausted";
    outcomeCategory = "quota-or-billing-failure";
  } else if (
    parsed.httpStatus === 400 ||
    parsed.providerStatus === "INVALID_ARGUMENT" ||
    parsed.providerStatus === "FAILED_PRECONDITION" ||
    parsed.providerStatus === "OUT_OF_RANGE"
  ) {
    failureCategory = "request-rejected";
    if (isSchemaComplexityMessage(lowerSample)) {
      failureSubtype = "schema-complexity-rejected";
    } else if (isUnsupportedRequestParameterMessage(lowerSample)) {
      failureSubtype = "unsupported-request-parameter";
    } else if (parsed.providerStatus === "FAILED_PRECONDITION") {
      failureSubtype = "precondition-or-region-restricted";
    } else if (parsed.providerStatus === "INVALID_ARGUMENT") {
      failureSubtype = "request-payload-invalid";
    } else {
      failureSubtype = "none";
    }
    outcomeCategory = "provider-error";
  } else if (parsed.httpStatus === 404 || parsed.providerStatus === "NOT_FOUND") {
    failureCategory = "model-or-route-not-found";
    if (isModelNotFoundMessage(lowerSample)) {
      failureSubtype = "model-not-found-or-unsupported";
    } else if (parsed.providerStatus === "NOT_FOUND") {
      failureSubtype = "resource-not-found";
    } else {
      failureSubtype = "none";
    }
    outcomeCategory = "provider-error";
  } else if (
    (parsed.httpStatus !== null && parsed.httpStatus >= 500 && parsed.httpStatus <= 599) ||
    parsed.providerStatus === "INTERNAL" ||
    parsed.providerStatus === "UNAVAILABLE" ||
    parsed.providerStatus === "DEADLINE_EXCEEDED"
  ) {
    failureCategory = "provider-server-error";
    if (parsed.httpStatus === 503 || parsed.providerStatus === "UNAVAILABLE") {
      failureSubtype = "provider-service-unavailable";
    } else if (parsed.httpStatus === 500 || parsed.providerStatus === "INTERNAL") {
      failureSubtype = "provider-internal-error";
    } else {
      failureSubtype = "none";
    }
    outcomeCategory = "provider-error";
  } else if (input.error instanceof SyntaxError) {
    failureCategory = "unknown-provider-failure";
    failureSubtype = "malformed-error-response";
    outcomeCategory = "provider-error";
  } else if (networkMatch !== null) {
    failureCategory = "network-or-transport";
    failureSubtype = networkMatch.subtype;
    outcomeCategory = "provider-error";
  } else {
    failureCategory = "unknown-provider-failure";
    failureSubtype = "none";
    outcomeCategory = "provider-error";
  }

  const safeSummary = buildSafeSummary(
    failureCategory,
    failureSubtype,
    parsed.httpStatus,
    parsed.providerStatus,
  );

  const normalizedDuration =
    input.dispatchDurationMs !== null &&
    Number.isFinite(input.dispatchDurationMs) &&
    input.dispatchDurationMs >= 0
      ? Number(input.dispatchDurationMs.toFixed(2))
      : null;

  const diagnostic: VisionProviderFailureDiagnostic = VisionProviderFailureDiagnosticSchema.parse({
    event: "vision-provider-failure",
    timestamp: input.timestamp ?? new Date().toISOString(),
    attemptId: input.attemptId,
    jobId: input.jobId,
    prospectiveSourceId: input.prospectiveSourceId,
    regionId: input.regionId,
    visualAssetId: input.visualAssetId,
    providerName: input.providerName,
    requestedModel: input.requestedModel,
    failureCategory,
    httpStatus: parsed.httpStatus,
    providerStatus: parsed.providerStatus,
    providerStatusUnrecognized: parsed.providerStatusUnrecognized,
    failureSubtype,
    dispatchDurationMs: normalizedDuration,
    safeSummary,
  });

  return {
    failureCategory,
    httpStatus: parsed.httpStatus,
    providerStatus: parsed.providerStatus,
    providerStatusUnrecognized: parsed.providerStatusUnrecognized,
    failureSubtype,
    outcomeCategory,
    safeSummary,
    diagnostic,
  };
}

/**
 * Default backend-private diagnostic logger emitting a single-line allowlisted JSON event to
 * stderr using PaperForge's standard Node console logging convention.
 */
export function emitDefaultVisionProviderDiagnostic(
  diagnostic: VisionProviderFailureDiagnostic,
): void {
  console.error(`${VISION_PROVIDER_DIAGNOSTIC_LOG_PREFIX} ${JSON.stringify(diagnostic)}`);
}

/**
 * Invokes the configured diagnostic sink defensively so a failing sink can NEVER alter
 * accounting, trigger another dispatch, mask the original failure, or abort partial finalization.
 */
export function emitVisionProviderDiagnosticSafely(
  diagnostic: VisionProviderFailureDiagnostic,
  sink: VisionProviderDiagnosticSink = emitDefaultVisionProviderDiagnostic,
): void {
  try {
    sink(diagnostic);
  } catch {
    // Intentionally swallowed: diagnostic emission must never disrupt extraction or accounting.
  }
}
