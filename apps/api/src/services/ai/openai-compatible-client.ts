import type { AppEnv } from "../../config/env.js";
import { z } from "zod";
import {
  StructuredModelError,
  type StructuredModelClient,
  type StructuredModelRequest,
  type StructuredModelResult,
} from "./structured-model.js";

const maxBodyBytes = 4 * 1024 * 1024;
const envelope = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({
          refusal: z.string().nullish(),
          content: z
            .union([z.string(), z.array(z.object({ type: z.literal("text"), text: z.string() }))])
            .nullish(),
        }),
      }),
    )
    .length(1),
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
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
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

async function ingestionThrottle(response: Response): Promise<StructuredModelError> {
  const body = await readJson(response, 16 * 1024).catch(() => null);
  const parsed = z
    .object({ error: z.object({ code: z.string().nullish(), type: z.string().nullish() }) })
    .safeParse(body);
  const error = parsed.data?.error;
  if (
    [error?.code, error?.type].some(
      (value) =>
        value &&
        /^(?:insufficient_quota|billing_hard_limit_reached|quota_exceeded|insufficient_balance|billing_not_active|credit_balance_too_low)$/i.test(
          value,
        ),
    )
  ) {
    return new StructuredModelError("quota", 429);
  }
  return new StructuredModelError("rate-limited", 429, retryAfterMs(response));
}

async function readAnswer(response: Response, limit: number): Promise<StructuredModelResult> {
  const parsed = envelope.safeParse(await readJson(response, maxBodyBytes));
  if (!parsed.success) throw new StructuredModelError("invalid-response");
  const { choices, model, usage } = parsed.data;
  const choice = choices[0]!;
  const { content, refusal } = choice.message;
  if (refusal || choice.finish_reason === "content_filter")
    throw new StructuredModelError("refused");
  if (choice.finish_reason != null && choice.finish_reason !== "stop")
    throw new StructuredModelError("incomplete");
  const answer =
    typeof content === "string" ? content : (content?.map((p) => p.text).join("") ?? "");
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
  const request = { model, stream: false, messages: messages(r) };
  const formats = [
    {
      type: "json_schema",
      json_schema: { name: r.schemaName, strict: false, schema: r.jsonSchema },
    },
    { type: "json_object" },
    undefined,
  ];
  return {
    count: formats.length,
    body: (index: number) => JSON.stringify({ ...request, response_format: formats[index] }),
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
      try {
        signal.throwIfAborted();
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(r.schemaName))
          throw new StructuredModelError("invalid-response");
        const request = compatibleRequest(config.modelId, r);
        for (let i = preferred; i < request.count; i++) {
          status = undefined;
          const response = await fetch(config.baseUrl + "/chat/completions", {
            method: "POST",
            redirect: "error",
            headers: {
              "Content-Type": "application/json",
              ...(config.apiKey ? { Authorization: "Bearer " + config.apiKey } : {}),
            },
            body: request.body(i),
            signal,
          });
          status = response.status;
          if (!response.ok) {
            if (status === 429 && (r.schemaName === "visual" || r.schemaName === "source_overview"))
              throw await ingestionThrottle(response);
            void response.body?.cancel().catch(() => {});
            if (status === 402 && r.schemaName === "visual")
              throw new StructuredModelError("quota", 402);
            if ((status === 400 || status === 422) && i + 1 < request.count) continue;
            throw new StructuredModelError(
              status === 401 || status === 403
                ? "auth"
                : status === 404
                  ? "not-found"
                  : status === 429
                    ? "rate-limited"
                    : "http",
              status,
              status >= 500 ? retryAfterMs(response) : undefined,
            );
          }
          const result = await readAnswer(response, r.maxTextBytes);
          signal.throwIfAborted();
          preferred = i;
          return result;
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
            status: status ?? null,
            durationMs: Date.now() - started,
          }),
        );
        throw failure;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
