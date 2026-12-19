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

const GOOGLE_RPC_ERROR_INFO_TYPE = "type.googleapis.com/google.rpc.ErrorInfo" as const;

type RecognizedErrorInfoReason =
  | "API_KEY_INVALID"
  | "API_KEY_SERVICE_BLOCKED"
  | "API_KEY_HTTP_REFERRER_BLOCKED"
  | "API_KEY_IP_ADDRESS_BLOCKED"
  | "BILLING_DISABLED"
  | "RATE_LIMIT_EXCEEDED"
  | "QUOTA_EXCEEDED";

const RECOGNIZED_ERROR_INFO_REASON_SET: ReadonlySet<string> = new Set<RecognizedErrorInfoReason>([
  "API_KEY_INVALID",
  "API_KEY_SERVICE_BLOCKED",
  "API_KEY_HTTP_REFERRER_BLOCKED",
  "API_KEY_IP_ADDRESS_BLOCKED",
  "BILLING_DISABLED",
  "RATE_LIMIT_EXCEEDED",
  "QUOTA_EXCEEDED",
]);

/**
 * Canonical `google/rpc/code.proto` HTTP status compatibility map used ONLY to detect
 * contradictory metadata inside parsed JSON error bodies (never to manufacture verified RPC
 * provenance from unverified status strings).
 */
const CANONICAL_RPC_STATUS_HTTP_CODES: Readonly<
  Record<RecognizedProviderRpcStatus, readonly number[]>
> = {
  INVALID_ARGUMENT: [400],
  FAILED_PRECONDITION: [400],
  OUT_OF_RANGE: [400],
  UNAUTHENTICATED: [401],
  PERMISSION_DENIED: [403],
  NOT_FOUND: [404],
  ABORTED: [409],
  ALREADY_EXISTS: [409],
  RESOURCE_EXHAUSTED: [429],
  CANCELLED: [499],
  DATA_LOSS: [500],
  UNKNOWN: [500],
  INTERNAL: [500],
  UNIMPLEMENTED: [501],
  UNAVAILABLE: [503],
  DEADLINE_EXCEEDED: [504],
};

interface ParsedSdkErrorPayload {
  readonly httpStatus: number | null;
  /**
   * Deliberately `null` for `@google/genai@3.7.0` `ApiError` instances: `throwErrorIfNotOK()`
   * discards `Content-Type` and synthesizes `{ error: { message, code, status: statusText } }`
   * for non-JSON responses, so the SDK's public `ApiError` representation cannot reliably
   * distinguish a genuine Google RPC `status` from an HTTP reason phrase.
   */
  readonly providerStatus: RecognizedProviderRpcStatus | null;
  readonly providerStatusUnrecognized: boolean;
  /**
   * Authentic structured `type.googleapis.com/google.rpc.ErrorInfo` reason extracted ONLY from
   * top-level `error.details` (never synthesized by the SDK's non-JSON wrapper and never derived
   * from free-text error messages). Null when absent, unrecognized, ambiguous, or conflicting.
   */
  readonly errorInfoReason: RecognizedErrorInfoReason | null;
  /**
   * True when parsed JSON error metadata contradicts the authoritative observed HTTP status
   * (e.g., mismatched `error.code` or an embedded RPC status incompatible with `httpStatus`).
   */
  readonly hasConflictingMetadata: boolean;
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAllowedGoogleErrorInfoDomain(domain: unknown): boolean {
  if (domain === undefined) {
    return true;
  }
  if (typeof domain !== "string") {
    return false;
  }
  const normalized = domain.trim().toLowerCase();
  return normalized === "googleapis.com" || normalized.endsWith(".googleapis.com");
}

function extractVerifiedGoogleErrorInfo(details: unknown): RecognizedErrorInfoReason | null {
  if (!Array.isArray(details)) {
    return null;
  }
  const matched: RecognizedErrorInfoReason[] = [];
  const limit = Math.min(details.length, 8);
  for (let i = 0; i < limit; i += 1) {
    const entry = details[i];
    if (!isPlainRecord(entry)) {
      continue;
    }
    if (entry["@type"] !== GOOGLE_RPC_ERROR_INFO_TYPE) {
      continue;
    }
    if (!isAllowedGoogleErrorInfoDomain(entry.domain)) {
      continue;
    }
    const rawReason = entry.reason;
    if (typeof rawReason !== "string" || rawReason.length > 128) {
      continue;
    }
    const normalizedReason = rawReason.trim().toUpperCase();
    if (RECOGNIZED_ERROR_INFO_REASON_SET.has(normalizedReason)) {
      matched.push(normalizedReason as RecognizedErrorInfoReason);
    }
  }

  if (matched.length === 0) {
    return null;
  }

  // If multiple distinct recognized ErrorInfo reasons appear in one error payload, treat the
  // structured metadata as ambiguous rather than picking one arbitrarily.
  const uniqueReasons = new Set(matched);
  if (uniqueReasons.size !== 1) {
    return null;
  }
  return matched[0]!;
}

function isErrorInfoCompatibleWithHttpStatus(
  reason: RecognizedErrorInfoReason,
  httpStatus: number,
): boolean {
  switch (reason) {
    case "API_KEY_INVALID":
    case "API_KEY_SERVICE_BLOCKED":
    case "API_KEY_HTTP_REFERRER_BLOCKED":
    case "API_KEY_IP_ADDRESS_BLOCKED":
      return httpStatus === 400 || httpStatus === 401 || httpStatus === 403;
    case "BILLING_DISABLED":
      return httpStatus === 400 || httpStatus === 402 || httpStatus === 403;
    case "RATE_LIMIT_EXCEEDED":
    case "QUOTA_EXCEEDED":
      return httpStatus === 429;
  }
}

function isRpcStatusContradictoryWithHttpStatus(rawStatus: unknown, httpStatus: number): boolean {
  if (typeof rawStatus !== "string") {
    return false;
  }
  const trimmed = rawStatus.trim();
  if (!RECOGNIZED_RPC_STATUS_SET.has(trimmed)) {
    return false;
  }
  const expectedHttpCodes = CANONICAL_RPC_STATUS_HTTP_CODES[trimmed as RecognizedProviderRpcStatus];
  return !expectedHttpCodes.includes(httpStatus);
}

/**
 * Inspects actual `@google/genai@3.7.0` `ApiError` payloads strictly transiently.
 *
 * Provenance guarantee (OBS-P044-015):
 * In `@google/genai@3.7.0`, `throwErrorIfNotOK(response)` constructs `new ApiError({ status,
 * message: JSON.stringify(errorBody) })` for both `application/json` responses and non-JSON
 * responses, where non-JSON responses synthesize `{ error: { message: text, code: response.status,
 * status: response.statusText } }`. Because `ApiError` discards `Content-Type` and exposes no
 * JSON-provenance flag, `providerStatus` CANNOT be reliably attributed without guessing and is
 * deliberately left `null` (`providerStatusUnrecognized: false`).
 *
 * Authoritative observed `httpStatus` comes solely from `error.status` / `error.statusCode`.
 * Structured `google.rpc.ErrorInfo` is read solely from top-level `error.details` (which the SDK's
 * non-JSON fallback never creates) and accepted only when consistent with `httpStatus`.
 */
function inspectSdkErrorPayload(error: unknown): ParsedSdkErrorPayload {
  let httpStatus: number | null = null;
  let rawMessage = "";

  if (typeof error === "object" && error !== null) {
    const obj = error as {
      status?: unknown;
      statusCode?: unknown;
      message?: unknown;
    };
    httpStatus = readValidatedHttpStatus(obj.status) ?? readValidatedHttpStatus(obj.statusCode);
    if (typeof obj.message === "string") {
      rawMessage = obj.message;
    }
  }

  let errorInfoReason: RecognizedErrorInfoReason | null = null;
  let hasConflictingMetadata = false;
  let transientMessageSample = "";

  // Parse `@google/genai` ApiError JSON envelope strictly transiently when an HTTP status was
  // observed on the SDK error object.
  let parsedObj: Record<string, unknown> | null = null;
  if (
    httpStatus !== null &&
    rawMessage.length > 0 &&
    rawMessage.length <= MAX_PARSED_ERROR_BODY_CHARS
  ) {
    const trimmed = rawMessage.trimStart();
    if (trimmed.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isPlainRecord(parsed)) {
          parsedObj = parsed;
        }
      } catch {
        // Non-JSON or truncated message; fall back safely without throwing.
      }
    }
  }

  if (parsedObj !== null && httpStatus !== null) {
    const hasGoogleErrorEnvelope = isPlainRecord(parsedObj.error);
    const inner = hasGoogleErrorEnvelope ? (parsedObj.error as Record<string, unknown>) : parsedObj;

    if (typeof inner.code === "number" && inner.code !== httpStatus) {
      hasConflictingMetadata = true;
    }

    if (isRpcStatusContradictoryWithHttpStatus(inner.status, httpStatus)) {
      hasConflictingMetadata = true;
    }

    if (!hasConflictingMetadata && hasGoogleErrorEnvelope) {
      const candidateReason = extractVerifiedGoogleErrorInfo(inner.details);
      if (candidateReason !== null) {
        if (isErrorInfoCompatibleWithHttpStatus(candidateReason, httpStatus)) {
          errorInfoReason = candidateReason;
        } else {
          hasConflictingMetadata = true;
        }
      }
    }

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
    providerStatus: null,
    providerStatusUnrecognized: false,
    errorInfoReason,
    hasConflictingMetadata,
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
  if (error instanceof SyntaxError) {
    return false;
  }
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
    lowerSample.includes("schema produces a constraint")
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
    lowerSample.includes("schema is too large") ||
    lowerSample.includes("too many states");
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

function isRegionOrPreconditionMessage(lowerSample: string): boolean {
  return (
    lowerSample.includes("user location is not supported") ||
    lowerSample.includes("not available in your country") ||
    lowerSample.includes("not supported in your region")
  );
}

function isExplicitModelNotFoundMessage(lowerSample: string, requestedModel: string): boolean {
  const normalizedModel = requestedModel.trim().toLowerCase();
  const expectedModelPath = normalizedModel.length > 0 ? `models/${normalizedModel}` : "models/";
  if (!lowerSample.includes(expectedModelPath)) {
    return false;
  }
  return (
    lowerSample.includes("is not found for api version") ||
    lowerSample.includes("is not supported for generatecontent")
  );
}

function refineHttp400Subtype(lowerSample: string): VisionProviderFailureSubtype {
  const matches: VisionProviderFailureSubtype[] = [];
  if (isSchemaComplexityMessage(lowerSample)) {
    matches.push("schema-complexity-rejected");
  }
  if (isUnsupportedRequestParameterMessage(lowerSample)) {
    matches.push("unsupported-request-parameter");
  }
  if (isRegionOrPreconditionMessage(lowerSample)) {
    matches.push("precondition-or-region-restricted");
  }
  return matches.length === 1 ? matches[0]! : "none";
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

  /**
   * Explicit 5-tier conservative evidence hierarchy (OBS-P044-015):
   * 1. Authoritative local cancellation, deadline, and unsettled-transport state.
   * 2. Actual observed HTTP status from the SDK (`ApiError.status`).
   * 3. Authentic, HTTP-compatible structured `google.rpc.ErrorInfo` details when present and
   *    unconflicted (never synthesized by the SDK's non-JSON wrapper, never free-text).
   * 4. Bounded message hints ONLY to refine subtype within a compatible HTTP category (never to
   *    override contradictory HTTP status or trigger credential/quota halts on their own).
   * 5. Transport/parse fallback or `unknown-provider-failure` when evidence is insufficient.
   */
  if (input.hungAfterAbort) {
    failureCategory = input.callerCancelled ? "cancelled" : "timeout";
    failureSubtype = "hung-after-abort";
    outcomeCategory = "unsettled-after-abort";
  } else if (input.callerCancelled) {
    failureCategory = "cancelled";
    failureSubtype = "caller-cancelled";
    outcomeCategory = "cancelled-after-dispatch";
  } else if (input.deadlineExceeded) {
    failureCategory = "timeout";
    failureSubtype = "local-deadline-exceeded";
    outcomeCategory = "timeout";
  } else if (parsed.httpStatus !== null) {
    switch (parsed.httpStatus) {
      case 401:
        failureCategory = "auth-or-permission";
        failureSubtype = "credentials-invalid";
        outcomeCategory = "auth-failure";
        break;

      case 403:
        if (parsed.errorInfoReason === "BILLING_DISABLED") {
          failureCategory = "quota-or-billing";
          failureSubtype = "billing-or-payment-required";
          outcomeCategory = "quota-or-billing-failure";
        } else if (parsed.errorInfoReason === "API_KEY_INVALID") {
          failureCategory = "auth-or-permission";
          failureSubtype = "credentials-invalid";
          outcomeCategory = "auth-failure";
        } else {
          failureCategory = "auth-or-permission";
          failureSubtype = "permission-denied";
          outcomeCategory = "auth-failure";
        }
        break;

      case 402:
        failureCategory = "quota-or-billing";
        failureSubtype = "billing-or-payment-required";
        outcomeCategory = "quota-or-billing-failure";
        break;

      case 429:
        failureCategory = "quota-or-billing";
        failureSubtype = "rate-limit-or-quota-exhausted";
        outcomeCategory = "quota-or-billing-failure";
        break;

      case 400:
        if (parsed.errorInfoReason === "API_KEY_INVALID") {
          failureCategory = "auth-or-permission";
          failureSubtype = "credentials-invalid";
          outcomeCategory = "auth-failure";
        } else if (
          parsed.errorInfoReason === "API_KEY_SERVICE_BLOCKED" ||
          parsed.errorInfoReason === "API_KEY_HTTP_REFERRER_BLOCKED" ||
          parsed.errorInfoReason === "API_KEY_IP_ADDRESS_BLOCKED"
        ) {
          failureCategory = "auth-or-permission";
          failureSubtype = "permission-denied";
          outcomeCategory = "auth-failure";
        } else if (parsed.errorInfoReason === "BILLING_DISABLED") {
          failureCategory = "quota-or-billing";
          failureSubtype = "billing-or-payment-required";
          outcomeCategory = "quota-or-billing-failure";
        } else {
          failureCategory = "request-rejected";
          failureSubtype = parsed.hasConflictingMetadata
            ? "none"
            : refineHttp400Subtype(lowerSample);
          outcomeCategory = "provider-error";
        }
        break;

      case 404:
        failureCategory = "model-or-route-not-found";
        failureSubtype =
          !parsed.hasConflictingMetadata &&
          isExplicitModelNotFoundMessage(lowerSample, input.requestedModel)
            ? "model-not-found-or-unsupported"
            : "none";
        outcomeCategory = "provider-error";
        break;

      default:
        if (parsed.httpStatus >= 500 && parsed.httpStatus <= 599) {
          failureCategory = "provider-server-error";
          failureSubtype =
            parsed.httpStatus === 503
              ? "provider-service-unavailable"
              : parsed.httpStatus === 500
                ? "provider-internal-error"
                : "none";
          outcomeCategory = "provider-error";
        } else {
          failureCategory = "unknown-provider-failure";
          failureSubtype = "none";
          outcomeCategory = "provider-error";
        }
        break;
    }
  } else if (networkMatch?.kind === "timeout" || isAbortOrTimeoutSdkError(input.error)) {
    failureCategory = "timeout";
    failureSubtype = "local-deadline-exceeded";
    outcomeCategory = "timeout";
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
