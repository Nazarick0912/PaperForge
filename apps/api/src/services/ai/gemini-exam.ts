import { randomUUID } from "node:crypto";
import {
  ThinkingLevel,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";
import { ServiceError } from "../errors.js";
import { buildGeminiExamPrompt } from "./gemini-exam-prompt.js";
import {
  buildGeminiExamResponseSchema,
  convertGeminiExamResponse,
  MAX_GEMINI_EXAM_RESPONSE_BYTES,
} from "./gemini-exam-response.js";
import type { ExamGenerationService } from "./index.js";
import { checkGenerationCancellation } from "./operation.js";

export const GEMINI_EXAM_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_EXAM_MAX_OUTPUT_TOKENS = 4_096;
export const GEMINI_EXAM_DEADLINE_MS = 60_000;
export const MAX_GEMINI_EXAM_REQUEST_BYTES = 32 * 1024;

type ExamRequest = ReturnType<typeof buildExamRequest>;
export type GeminiExamTransportResponse = Pick<
  GenerateContentResponse,
  "candidates" | "promptFeedback" | "usageMetadata"
>;

/** The caller provides a transport. This module does not construct a client or send a request. */
export type GeminiExamTransport = (
  request: ExamRequest & { config: ExamRequest["config"] & { abortSignal: AbortSignal } },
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

function readUsage(response: GeminiExamTransportResponse): GeminiExamUsage {
  const usage: Partial<Record<(typeof USAGE_FIELDS)[number], number>> = {};
  for (const field of USAGE_FIELDS) {
    const value = response?.usageMetadata?.[field];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
      usage[field] = value;
  }
  return usage;
}

function buildExamRequest(prompt: ReturnType<typeof buildGeminiExamPrompt>) {
  const request = {
    model: GEMINI_EXAM_MODEL,
    contents: prompt.contents,
    config: {
      systemInstruction: prompt.systemInstruction,
      responseMimeType: "application/json",
      responseJsonSchema: buildGeminiExamResponseSchema(),
      candidateCount: 1,
      maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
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
  request: ExamRequest,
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
  try {
    const response = await Promise.race([
      stopped,
      Promise.resolve().then(() => {
        checkGenerationCancellation(signal);
        return transport({
          ...request,
          config: { ...request.config, abortSignal: dispatchSignal },
        });
      }),
    ]);
    checkGenerationCancellation(signal);
    return response;
  } catch {
    checkGenerationCancellation(signal);
    if (deadline.signal.aborted) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "The Gemini exam request reached its deadline.",
      );
    }
    throw new ServiceError("PROVIDER_UNAVAILABLE", "The Gemini exam request failed.");
  } finally {
    clearTimeout(timer);
    dispatchSignal.removeEventListener("abort", onAbort);
  }
}

function readCandidateText(response: GeminiExamTransportResponse): string {
  const blockReason = response?.promptFeedback?.blockReason;
  if (blockReason && blockReason !== "BLOCKED_REASON_UNSPECIFIED") {
    throw new ServiceError("INVALID_OUTPUT", "Gemini blocked the examination prompt.");
  }
  if (!Array.isArray(response?.candidates) || response.candidates.length !== 1) {
    throw new ServiceError("INVALID_OUTPUT", "Gemini did not return one examination candidate.");
  }
  const candidate = response.candidates[0];
  if (candidate?.finishReason === "MAX_TOKENS") {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Gemini exhausted the examination output token budget.",
    );
  }
  if (candidate?.finishReason !== "STOP") {
    throw new ServiceError("INVALID_OUTPUT", "Gemini did not complete the examination candidate.");
  }
  const parts = candidate.content?.parts ?? [];
  if (!Array.isArray(parts)) {
    throw new ServiceError("INVALID_OUTPUT", "Gemini returned invalid examination response parts.");
  }
  const chunks: string[] = [];
  let bytes = 0;
  for (const part of parts) {
    if (part?.thought === true) continue;
    if (
      typeof part?.text !== "string" ||
      part.functionCall !== undefined ||
      part.inlineData !== undefined ||
      part.fileData !== undefined
    ) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "Gemini returned unsupported examination response content.",
      );
    }
    bytes += Buffer.byteLength(part.text, "utf8");
    if (bytes > MAX_GEMINI_EXAM_RESPONSE_BYTES) {
      throw new ServiceError("INVALID_OUTPUT", "Gemini examination response exceeds 64 KiB.");
    }
    chunks.push(part.text);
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
  onUsage,
  allocateId = randomUUID,
}: {
  transport: GeminiExamTransport;
  onUsage?: (usage: GeminiExamUsage) => void;
  allocateId?: () => string;
}): Pick<ExamGenerationService, "generateExam"> {
  return {
    async generateExam(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      const prompt = buildGeminiExamPrompt(input);
      const request = buildExamRequest(prompt);
      const response = await dispatchOnce(transport, request, signal);
      onUsage?.(readUsage(response));
      checkGenerationCancellation(signal);
      const draft = convertGeminiExamResponse(readCandidateText(response), prompt, allocateId);
      checkGenerationCancellation(signal);
      return draft;
    },
  };
}
