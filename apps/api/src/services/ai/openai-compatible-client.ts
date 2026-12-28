import type { AppEnv } from "../../config/env.js";
import { z } from "zod";
import { serverSentEvents } from "./server-sent-events.js";
import {
  StructuredModelError,
  type StructuredModelClient,
  type StructuredModelRequest,
  type StructuredModelResult,
} from "./structured-model.js";

const maxBodyBytes = 4 * 1024 * 1024;
const maxErrorBodyBytes = 16 * 1024;

const messageSchema = z.object({
  refusal: z.string().nullish(),
  content: z
    .union([z.string(), z.array(z.object({ type: z.literal("text"), text: z.string() }))])
    .nullish(),
});
const metadataSchema = z.object({
  model: z.string().optional().catch(undefined),
  usage: z
    .object({
      prompt_tokens: z.int().nonnegative().optional(),
      completion_tokens: z.int().nonnegative().optional(),
      total_tokens: z.int().nonnegative().optional(),
    })
    .optional()
    .catch(undefined),
});
const envelopeSchema = metadataSchema.extend({
  choices: z
    .array(z.object({ finish_reason: z.string().nullish(), message: messageSchema }))
    .length(1),
});
const providerErrorSchema = z.object({
  code: z.union([z.string(), z.number()]).nullish().catch(undefined),
  type: z.string().nullish().catch(undefined),
});
const streamChunkSchema = z.union([
  z.object({ error: providerErrorSchema }),
  metadataSchema.extend({
    choices: z
      .array(
        z.object({
          index: z.literal(0).optional(),
          finish_reason: z.string().nullish(),
          delta: messageSchema.nullish(),
        }),
      )
      .max(1),
  }),
]);

type ProviderErrorDetails = z.infer<typeof providerErrorSchema>;

async function readJson(response: Response, maxBytes: number): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new StructuredModelError("too-large");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new StructuredModelError("too-large");
      }
      chunks.push(value);
    }
  }
  return parseJson(Buffer.concat(chunks).toString("utf8"));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new StructuredModelError("invalid-response");
  }
}

function retryAfterMs(response: Response) {
  const header = response.headers.get("retry-after")?.trim();
  const retryAfter = !header
    ? NaN
    : /^\d+$/.test(header)
      ? Number(header) * 1000
      : Date.parse(header) - Date.now();
  return Number.isFinite(retryAfter) ? Math.max(0, retryAfter) : undefined;
}

function isQuotaCode(value: unknown): boolean {
  return (
    typeof value === "string" &&
    /^(?:insufficient_quota|billing_hard_limit_reached|quota_exceeded|insufficient_balance|billing_not_active|credit_balance_too_low)$/i.test(
      value,
    )
  );
}

function isRequestTooLargeCode(value: unknown): boolean {
  return (
    typeof value === "string" &&
    /^(?:context_length_exceeded|string_above_max_length|request_too_large|payload_too_large|max_tokens_exceeded|prompt_too_long)$/i.test(
      value,
    )
  );
}

function sanitizeProviderCode(details?: ProviderErrorDetails): string | undefined {
  for (const candidate of [details?.code, details?.type]) {
    if (typeof candidate === "number" && Number.isInteger(candidate)) {
      return String(candidate);
    }
    if (typeof candidate === "string" && /^[a-z0-9_.-]{1,64}$/i.test(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function isIngestion(schema: string) {
  return schema === "visual" || schema === "source_overview";
}

function statusError(
  status: number,
  schema: string,
  response: Response,
  details?: ProviderErrorDetails,
): StructuredModelError {
  if (status === 408 || status === 504 || status === 524)
    return new StructuredModelError("timeout", status, retryAfterMs(response));
  if (status >= 500) return new StructuredModelError("unavailable", status, retryAfterMs(response));
  if (status === 401 || status === 403) return new StructuredModelError("auth", status);
  if (status === 404) return new StructuredModelError("not-found", status);
  if (status === 413) return new StructuredModelError("request-too-large", status);
  if (status === 402 && schema === "visual") return new StructuredModelError("quota", status);
  if (status === 429) {
    if (isIngestion(schema) && [details?.code, details?.type].some(isQuotaCode))
      return new StructuredModelError("quota", status);
    return new StructuredModelError(
      "rate-limited",
      status,
      isIngestion(schema) ? retryAfterMs(response) : undefined,
    );
  }
  if (
    (status === 400 || status === 422) &&
    [details?.code, details?.type].some(isRequestTooLargeCode)
  )
    return new StructuredModelError("request-too-large", status);
  return new StructuredModelError("http", status);
}

function streamError(
  error: ProviderErrorDetails,
  schema: string,
  response: Response,
): StructuredModelError {
  const { code, type } = error;
  const status = typeof code === "string" && /^\d{3}$/.test(code) ? Number(code) : code;
  if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599)
    return statusError(status, schema, response, error);
  const codeName = String(code ?? "").toLowerCase();
  const errorType = String(type ?? "").toLowerCase();
  if (
    codeName === "invalid_api_key" ||
    errorType === "authentication_error" ||
    errorType === "permission_error"
  )
    return statusError(401, schema, response);
  if (codeName === "model_not_found") return statusError(404, schema, response);
  const codes = [codeName, errorType];
  if (codes.some(isRequestTooLargeCode)) return new StructuredModelError("request-too-large", 400);
  if (codes.some(isQuotaCode)) return new StructuredModelError("quota", 429);
  if (codes.some((value) => /^rate_limit(?:_exceeded|_error|ed)?$/.test(value)))
    return statusError(429, schema, response);
  if (codes.includes("invalid_request_error")) return statusError(400, schema, response);
  return new StructuredModelError("unavailable", undefined, retryAfterMs(response));
}

function contentText(content: z.infer<typeof messageSchema>["content"]) {
  return typeof content === "string" ? content : (content?.map((p) => p.text).join("") ?? "");
}

function finishAnswer(
  answer: string,
  refused: boolean,
  finish: string | null | undefined,
  { model, usage }: z.infer<typeof metadataSchema>,
  limit: number,
): StructuredModelResult {
  if (refused || finish === "content_filter") throw new StructuredModelError("refused");
  if (finish != null && finish !== "stop") throw new StructuredModelError("incomplete");
  let text = answer
    .trim()
    .replace(/^<think>[\s\S]*?<\/think>/i, "")
    .trim();
  if (text.length >= 6 && text.startsWith("```") && text.endsWith("```")) {
    text = text.slice(3, -3).replace(/^json/i, "").trim();
  }
  if (!text) throw new StructuredModelError("invalid-response");
  if (Buffer.byteLength(text) > limit) throw new StructuredModelError("too-large");
  return {
    text,
    model,
    usage: usage
      ? {
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          totalTokens: usage.total_tokens,
        }
      : undefined,
  };
}

async function readStream(
  response: Response,
  r: StructuredModelRequest,
  onProviderCode: (code: string | undefined) => void,
) {
  const info: z.infer<typeof metadataSchema> = {};
  let answer = "";
  let bytes = 0;
  let refused = false;
  let finish: string | undefined;
  let done = false;
  for await (const data of serverSentEvents(response, maxBodyBytes)) {
    if (data.trim() === "[DONE]") {
      done = true;
      break;
    }
    const parsed = streamChunkSchema.safeParse(parseJson(data));
    if (!parsed.success) throw new StructuredModelError("invalid-response");
    const chunk = parsed.data;
    if ("error" in chunk) {
      onProviderCode(sanitizeProviderCode(chunk.error));
      throw streamError(chunk.error, r.schemaName, response);
    }
    if (chunk.model) info.model = chunk.model;
    if (chunk.usage) info.usage = chunk.usage;
    const choice = chunk.choices[0];
    if (!choice) continue;
    if (choice.finish_reason && (!finish || finish === "stop")) finish = choice.finish_reason;
    refused ||= Boolean(choice.delta?.refusal);
    const part = contentText(choice.delta?.content);
    bytes += Buffer.byteLength(part);
    if (bytes > maxBodyBytes) throw new StructuredModelError("too-large");
    answer += part;
  }
  if (!done && !finish) throw new StructuredModelError("incomplete");
  return finishAnswer(answer, refused, finish, info, r.maxTextBytes);
}

async function readAnswer(
  response: Response,
  r: StructuredModelRequest,
  onProviderCode: (code: string | undefined) => void,
): Promise<StructuredModelResult> {
  if (!response.ok) {
    let details: ProviderErrorDetails | undefined;
    if (
      response.status === 400 ||
      response.status === 413 ||
      response.status === 422 ||
      (response.status === 429 && isIngestion(r.schemaName))
    ) {
      const body = await readJson(response, maxErrorBodyBytes).catch(() => null);
      details = z.object({ error: providerErrorSchema }).safeParse(body).data?.error;
      onProviderCode(sanitizeProviderCode(details));
    } else {
      void response.body?.cancel().catch(() => {});
    }
    throw statusError(response.status, r.schemaName, response, details);
  }
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type === "text/event-stream") return readStream(response, r, onProviderCode);
  const parsed = envelopeSchema.safeParse(await readJson(response, maxBodyBytes));
  if (!parsed.success) throw new StructuredModelError("invalid-response");
  const choice = parsed.data.choices[0]!;
  return finishAnswer(
    contentText(choice.message.content),
    Boolean(choice.message.refusal),
    choice.finish_reason,
    parsed.data,
    r.maxTextBytes,
  );
}

function messages(r: StructuredModelRequest) {
  const content = r.images?.length
    ? [
        { type: "text", text: r.userText },
        ...r.images.map((image) => ({
          type: "image_url",
          image_url: {
            url: `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString("base64")}`,
          },
        })),
      ]
    : r.userText;
  return [
    {
      role: "system",
      content:
        r.systemInstruction +
        "\nReturn only one JSON object matching this JSON Schema:\n" +
        JSON.stringify(r.jsonSchema),
    },
    { role: "user", content },
  ];
}

function compatibleRequest(model: string, r: StructuredModelRequest) {
  const request = { model, messages: messages(r) };
  const variants = [
    {
      stream: true,
      response_format: {
        type: "json_schema",
        json_schema: { name: r.schemaName, strict: false, schema: r.jsonSchema },
      },
    },
    { stream: true, response_format: { type: "json_object" } },
    { stream: true },
    { stream: false },
  ];
  return {
    count: variants.length,
    body: (index: number) => JSON.stringify({ ...request, ...variants[index] }),
  };
}

/** The first format carries the schema twice and is the largest possible request. */
export function compatibleRequestBytes(model: string, r: StructuredModelRequest) {
  return Buffer.byteLength(compatibleRequest(model, r).body(0));
}

export function configuredModel(env: AppEnv, shutdown?: AbortSignal): StructuredModelClient {
  if (!env.AI_BASE_URL || !env.AI_MODEL) throw new Error("Missing AI_BASE_URL or AI_MODEL");
  return createOpenAiCompatibleClient({
    baseUrl: env.AI_BASE_URL,
    modelId: env.AI_MODEL,
    apiKey: env.AI_API_KEY,
    timeoutMs: env.AI_TIMEOUT_MS ?? 120000,
    shutdown,
  });
}

export function createOpenAiCompatibleClient(config: {
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  timeoutMs: number;
  shutdown?: AbortSignal;
}): StructuredModelClient {
  let preferred = 0;
  return {
    provider: "openai-compatible",
    modelId: config.modelId,
    async generate(r) {
      const started = Date.now();
      const timeoutMs = Math.min(r.remainingMs ?? config.timeoutMs, r.timeoutMs ?? Infinity);
      if (timeoutMs <= 0) throw new StructuredModelError("timeout");
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), timeoutMs);
      const signal = AbortSignal.any([
        timeout.signal,
        ...(r.signal ? [r.signal] : []),
        ...(config.shutdown ? [config.shutdown] : []),
      ]);
      let status: number | undefined;
      let providerCode: string | undefined;
      let requestBytes = 0;
      try {
        signal.throwIfAborted();
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(r.schemaName))
          throw new StructuredModelError("invalid-response");
        const request = compatibleRequest(config.modelId, r);
        for (let i = preferred; i < request.count; i++) {
          status = undefined;
          providerCode = undefined;
          const body = request.body(i);
          requestBytes = Buffer.byteLength(body);
          const response = await fetch(config.baseUrl + "/chat/completions", {
            method: "POST",
            redirect: "manual",
            headers: {
              "Content-Type": "application/json",
              ...(config.apiKey ? { Authorization: "Bearer " + config.apiKey } : {}),
            },
            body,
            signal,
          });
          status = response.status;
          if (status >= 300 && status < 400) {
            void response.body?.cancel().catch(() => {});
            throw new StructuredModelError("network");
          }
          try {
            const result = await readAnswer(response, r, (code) => {
              providerCode = code;
            });
            signal.throwIfAborted();
            preferred = i;
            return result;
          } catch (error) {
            if (
              !signal.aborted &&
              error instanceof StructuredModelError &&
              error.reason === "http" &&
              (error.httpStatus === 400 || error.httpStatus === 422) &&
              i + 1 < request.count
            )
              continue;
            throw error;
          }
        }
        throw new StructuredModelError("http", status);
      } catch (error) {
        const failure = signal.aborted
          ? new StructuredModelError(
              signal.reason === timeout.signal.reason && timeout.signal.aborted
                ? "timeout"
                : "cancelled",
            )
          : error instanceof StructuredModelError
            ? error
            : new StructuredModelError("network");
        console.warn(
          JSON.stringify({
            reason: failure.reason,
            status: failure.httpStatus ?? status ?? null,
            schema: r.schemaName,
            requestBytes,
            durationMs: Date.now() - started,
            ...(providerCode !== undefined ? { providerCode } : {}),
          }),
        );
        throw failure;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
