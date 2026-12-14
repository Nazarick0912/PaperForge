import { randomUUID } from "node:crypto";
import {
  BlockedReason,
  FinishReason,
  ThinkingLevel,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";
import { z } from "zod";
import { GEMINI_4_HYDROGEN_MODEL_ID } from "../documents/vision/pricing.js";
import { ServiceError } from "../errors.js";
import { buildGeminiExamPrompt } from "./gemini-exam-prompt.js";
import {
  buildGeminiExamResponseSchema,
  convertGeminiExamResponse,
  MAX_GEMINI_EXAM_RESPONSE_BYTES,
} from "./gemini-exam-response.js";
import type { ExamGenerationService } from "./index.js";
import { checkGenerationCancellation } from "./operation.js";

/** Primary pinned educational examination model (Gemini 4 Hydrogen). */
export const GEMINI_EXAM_MODEL = GEMINI_4_HYDROGEN_MODEL_ID;
/** Future explicitly selectable alternative (never an automatic fallback; requires separate pricing/authorization for live use). */
export const GEMINI_EXAM_FLASH_LITE_MODEL = "gemini-3.5-flash-lite" as const;

export const GEMINI_EXAM_SUPPORTED_MODELS = [
  GEMINI_EXAM_MODEL,
  GEMINI_EXAM_FLASH_LITE_MODEL,
] as const;
export type GeminiExamSupportedModel = (typeof GEMINI_EXAM_SUPPORTED_MODELS)[number];

export interface GeminiExamModelProfile {
  readonly model: GeminiExamSupportedModel;
  readonly thinkingLevel: ThinkingLevel;
}

/**
 * Explicit per-model request settings.
 * - `gemini-4-hydrogen` supports LOW/MEDIUM/HIGH/XHIGH (MINIMAL is rejected with HTTP 400); LOW is selected for pilot latency and cost bounds.
 * - `gemini-3.5-flash-lite` supports MINIMAL and remains explicitly selectable for offline/future experiments without automatic fallback.
 */
export const GEMINI_EXAM_MODEL_PROFILES: Readonly<
  Record<GeminiExamSupportedModel, GeminiExamModelProfile>
> = Object.freeze({
  [GEMINI_EXAM_MODEL]: Object.freeze({
    model: GEMINI_EXAM_MODEL,
    thinkingLevel: ThinkingLevel.LOW,
  }),
  [GEMINI_EXAM_FLASH_LITE_MODEL]: Object.freeze({
    model: GEMINI_EXAM_FLASH_LITE_MODEL,
    thinkingLevel: ThinkingLevel.MINIMAL,
  }),
});

export function resolveGeminiExamModelProfile(model: string): GeminiExamModelProfile {
  const normalized = model.trim();
  if (normalized === GEMINI_EXAM_MODEL || normalized === GEMINI_EXAM_FLASH_LITE_MODEL) {
    return GEMINI_EXAM_MODEL_PROFILES[normalized];
  }
  throw new ServiceError(
    "INVALID_INPUT",
    `Unsupported Gemini examination model "${normalized}"; refusing automatic substitution.`,
  );
}

export const GEMINI_EXAM_MAX_OUTPUT_TOKENS = 4_096;
export const GEMINI_EXAM_DEADLINE_MS = 60_000;
export const MAX_GEMINI_EXAM_REQUEST_BYTES = 32 * 1024;

export type GeminiExamRequest = ReturnType<typeof buildExamRequest>;
export type GeminiExamTransportResponse = Pick<
  GenerateContentResponse,
  | "automaticFunctionCallingHistory"
  | "candidates"
  | "modelVersion"
  | "promptFeedback"
  | "usageMetadata"
>;

/** The caller provides a transport. This module does not construct a client or send a request. */
export type GeminiExamTransport = (
  request: GeminiExamRequest & {
    config: GeminiExamRequest["config"] & { abortSignal: AbortSignal };
  },
) => Promise<GeminiExamTransportResponse>;

const USAGE_FIELDS = [
  "promptTokenCount",
  "cachedContentTokenCount",
  "candidatesTokenCount",
  "thoughtsTokenCount",
  "toolUsePromptTokenCount",
  "totalTokenCount",
] as const;
export type GeminiExamUsage = Readonly<Partial<Record<(typeof USAGE_FIELDS)[number], number>>>;

const SafetyRatingsSchema = z.array(z.object({ blocked: z.boolean().optional() })).optional();

const ResponseEnvelopeSchema = z.object({
  automaticFunctionCallingHistory: z.array(z.unknown()).max(0).optional(),
  promptFeedback: z
    .object({
      blockReason: z.string().min(1).optional(),
      blockReasonMessage: z.string().optional(),
      safetyRatings: SafetyRatingsSchema,
    })
    .optional(),
  candidates: z.array(z.unknown()).optional(),
});

const CandidateEnvelopeSchema = z.object({
  index: z.literal(0).optional(),
  finishReason: z.string().optional(),
  continuationToken: z.string().optional(),
  safetyRatings: SafetyRatingsSchema,
  content: z.unknown(),
});

const CandidateContentSchema = z.strictObject({
  role: z.literal("model").optional(),
  parts: z.array(z.unknown()),
});

// SDK Part can also represent tool calls, media, or executable code, even alongside text.
// Accept only text and its metadata, including on parts marked as thought.
const TextPartSchema = z.strictObject({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().min(1).optional(),
  partMetadata: z.record(z.string(), z.unknown()).optional(),
});

function readUsage(response: GeminiExamTransportResponse): GeminiExamUsage {
  const usage: Partial<Record<(typeof USAGE_FIELDS)[number], number>> = {};
  for (const field of USAGE_FIELDS) {
    const value = response?.usageMetadata?.[field];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
      usage[field] = value;
  }
  return usage;
}

function buildExamRequest(
  prompt: ReturnType<typeof buildGeminiExamPrompt>,
  profile: GeminiExamModelProfile,
) {
  const request = {
    model: profile.model,
    contents: prompt.contents,
    config: {
      systemInstruction: prompt.systemInstruction,
      responseMimeType: "application/json",
      responseJsonSchema: buildGeminiExamResponseSchema(),
      candidateCount: 1,
      maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS,
      thinkingConfig: { thinkingLevel: profile.thinkingLevel },
      httpOptions: { timeout: GEMINI_EXAM_DEADLINE_MS, retryOptions: { attempts: 1 } },
    },
  } satisfies GenerateContentParameters;
  if (Buffer.byteLength(JSON.stringify(request), "utf8") > MAX_GEMINI_EXAM_REQUEST_BYTES) {
    throw new ServiceError("INVALID_INPUT", "The serialized Gemini exam request exceeds 32 KiB.");
  }
  return request;
}

async function dispatchOnce(
  transport: GeminiExamTransport,
  request: GeminiExamRequest,
  signal?: AbortSignal,
) {
  checkGenerationCancellation(signal);
  const deadline = new AbortController();
  const dispatchSignal =
    signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(), GEMINI_EXAM_DEADLINE_MS);
  let onAbort!: () => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () =>
      reject(new ServiceError("PROVIDER_UNAVAILABLE", "The Gemini exam request did not complete."));
    dispatchSignal.addEventListener("abort", onAbort, { once: true });
  });
  const transportPromise = Promise.resolve().then(() => {
    checkGenerationCancellation(signal);
    return transport({
      ...request,
      config: { ...request.config, abortSignal: dispatchSignal },
    });
  });
  // Suppress unhandled rejection if `stopped` wins the race before `transportPromise` settles.
  transportPromise.catch(() => {});
  try {
    const response = await Promise.race([stopped, transportPromise]);
    checkGenerationCancellation(signal);
    return response;
  } catch (error) {
    checkGenerationCancellation(signal);
    if (deadline.signal.aborted) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "The Gemini exam request reached its deadline.",
      );
    }
    if (error instanceof ServiceError) {
      throw error;
    }
    throw new ServiceError("PROVIDER_UNAVAILABLE", "The Gemini exam request failed.");
  } finally {
    clearTimeout(timer);
    dispatchSignal.removeEventListener("abort", onAbort);
  }
}

function readCandidateText(response: GeminiExamTransportResponse): string {
  const envelope = ResponseEnvelopeSchema.safeParse(response);
  if (!envelope.success) {
    throw new ServiceError("INVALID_OUTPUT", "Gemini returned an invalid examination response.");
  }
  const { promptFeedback, candidates } = envelope.data;
  if (
    (promptFeedback?.blockReason !== undefined &&
      promptFeedback.blockReason !== BlockedReason.BLOCKED_REASON_UNSPECIFIED) ||
    promptFeedback?.blockReasonMessage?.trim() ||
    promptFeedback?.safetyRatings?.some((rating) => rating.blocked)
  ) {
    throw new ServiceError("INVALID_OUTPUT", "Gemini blocked the examination prompt.");
  }
  if (candidates?.length !== 1) {
    throw new ServiceError("INVALID_OUTPUT", "Gemini did not return one examination candidate.");
  }
  const parsedCandidate = CandidateEnvelopeSchema.safeParse(candidates[0]);
  if (!parsedCandidate.success) {
    throw new ServiceError("INVALID_OUTPUT", "Gemini returned an invalid examination candidate.");
  }
  const candidate = parsedCandidate.data;
  if (candidate.safetyRatings?.some((rating) => rating.blocked)) {
    throw new ServiceError("INVALID_OUTPUT", "Gemini blocked the examination candidate.");
  }
  if (candidate.finishReason === FinishReason.MAX_TOKENS) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Gemini exhausted the examination output token budget.",
    );
  }
  if (candidate.finishReason !== FinishReason.STOP || candidate.continuationToken !== undefined) {
    throw new ServiceError("INVALID_OUTPUT", "Gemini did not complete the examination candidate.");
  }
  const content = CandidateContentSchema.safeParse(candidate.content);
  if (!content.success) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Gemini returned invalid examination candidate content.",
    );
  }
  const chunks: string[] = [];
  let bytes = 0;
  for (const rawPart of content.data.parts) {
    const part = TextPartSchema.safeParse(rawPart);
    if (
      !part.success ||
      (part.data.text === undefined && part.data.thoughtSignature === undefined)
    ) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "Gemini returned unsupported examination response content.",
      );
    }
    const { text, thought } = part.data;
    if (text === undefined || thought === true) continue;
    bytes += Buffer.byteLength(text, "utf8");
    if (bytes > MAX_GEMINI_EXAM_RESPONSE_BYTES) {
      throw new ServiceError("INVALID_OUTPUT", "Gemini examination response exceeds 64 KiB.");
    }
    chunks.push(text);
  }
  const text = chunks.join("");
  if (text.trim().length === 0) {
    throw new ServiceError("INVALID_OUTPUT", "Gemini returned no examination response text.");
  }
  return text;
}

/** Generate a structured draft through an explicitly injected transport, with one attempt. */
export function createGeminiExamGeneration({
  transport,
  model = GEMINI_EXAM_MODEL,
  onUsage,
  allocateId = randomUUID,
}: {
  transport: GeminiExamTransport;
  model?: GeminiExamSupportedModel;
  onUsage?: (usage: GeminiExamUsage) => void;
  allocateId?: () => string;
}): Pick<ExamGenerationService, "generateExam"> {
  const profile = resolveGeminiExamModelProfile(model);
  return {
    async generateExam(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      const prompt = buildGeminiExamPrompt(input);
      const request = buildExamRequest(prompt, profile);
      const response = await dispatchOnce(transport, request, signal);
      onUsage?.(readUsage(response));
      checkGenerationCancellation(signal);
      const draft = convertGeminiExamResponse(readCandidateText(response), prompt, allocateId);
      checkGenerationCancellation(signal);
      return draft;
    },
  };
}
