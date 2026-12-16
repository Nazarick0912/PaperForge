import { randomUUID } from "node:crypto";
import {
  BlockedReason,
  FinishReason,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";
import { z } from "zod";
import { ServiceError } from "../errors.js";
import { registerVerifiedProviderBinding } from "./blueprint-associations.js";
import { validateBlueprintCandidate } from "./blueprint-validation.js";
import {
  buildGeminiBlueprintPrompt,
  MAX_BLUEPRINT_REQUEST_BYTES,
  type BlueprintPromptPlan,
} from "./gemini-blueprint-prompt.js";
import {
  buildGeminiBlueprintResponseSchema,
  convertGeminiBlueprintResponse,
  MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES,
} from "./gemini-blueprint-response.js";
import {
  GEMINI_EXAM_MODEL,
  resolveGeminiExamModelProfile,
  type GeminiExamModelProfile,
  type GeminiExamSupportedModel,
} from "./gemini-exam.js";
import type { ExamBlueprintExtractor } from "./index.js";
import { checkGenerationCancellation } from "./operation.js";
import { prepareStructuralEvidence } from "./structural-evidence.js";

/** Primary pinned educational model for structured blueprint extraction (no live dispatch in PF-06.2A). */
export const GEMINI_BLUEPRINT_MODEL = GEMINI_EXAM_MODEL;
export const GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS = 4_096;
export const GEMINI_BLUEPRINT_DEADLINE_MS = 60_000;

export type GeminiBlueprintRequest = ReturnType<typeof buildBlueprintRequest>;
export type GeminiBlueprintTransportResponse = Pick<
  GenerateContentResponse,
  | "automaticFunctionCallingHistory"
  | "candidates"
  | "modelVersion"
  | "promptFeedback"
  | "usageMetadata"
>;

/**
 * Explicitly injected transport for structured blueprint extraction.
 * This module never constructs a Gemini client, reads API credentials, or performs live dispatch.
 */
export type GeminiBlueprintTransport = (
  request: GeminiBlueprintRequest & {
    config: GeminiBlueprintRequest["config"] & { abortSignal: AbortSignal };
  },
) => Promise<GeminiBlueprintTransportResponse>;

const USAGE_FIELDS = [
  "promptTokenCount",
  "cachedContentTokenCount",
  "candidatesTokenCount",
  "thoughtsTokenCount",
  "toolUsePromptTokenCount",
  "totalTokenCount",
] as const;

export type GeminiBlueprintUsage = Readonly<Partial<Record<(typeof USAGE_FIELDS)[number], number>>>;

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

const TextPartSchema = z.strictObject({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().min(1).optional(),
  partMetadata: z.record(z.string(), z.unknown()).optional(),
});

function readUsage(response: GeminiBlueprintTransportResponse): GeminiBlueprintUsage {
  const usage: Partial<Record<(typeof USAGE_FIELDS)[number], number>> = {};
  for (const field of USAGE_FIELDS) {
    const value = response?.usageMetadata?.[field];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
      usage[field] = value;
    }
  }
  return usage;
}

function buildBlueprintRequest(
  plan: BlueprintPromptPlan,
  profile: GeminiExamModelProfile,
  deadlineMs: number,
) {
  const request = {
    model: profile.model,
    contents: plan.contents,
    config: {
      systemInstruction: plan.systemInstruction,
      responseMimeType: "application/json",
      responseJsonSchema: buildGeminiBlueprintResponseSchema(),
      candidateCount: 1,
      maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
      thinkingConfig: { thinkingLevel: profile.thinkingLevel },
      httpOptions: { timeout: deadlineMs, retryOptions: { attempts: 1 } },
    },
  } satisfies GenerateContentParameters;
  if (Buffer.byteLength(JSON.stringify(request), "utf8") > MAX_BLUEPRINT_REQUEST_BYTES) {
    throw new ServiceError(
      "INVALID_INPUT",
      `The serialized Gemini blueprint request exceeds ${MAX_BLUEPRINT_REQUEST_BYTES / 1024} KiB.`,
    );
  }
  return request;
}

async function dispatchOnce(
  transport: GeminiBlueprintTransport,
  request: GeminiBlueprintRequest,
  deadlineMs: number,
  signal?: AbortSignal,
): Promise<GeminiBlueprintTransportResponse> {
  checkGenerationCancellation(signal);
  const deadline = new AbortController();
  const dispatchSignal =
    signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(), deadlineMs);
  let onAbort!: () => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () =>
      reject(
        new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini blueprint extraction request did not complete.",
        ),
      );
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
        "The Gemini blueprint extraction request reached its deadline.",
      );
    }
    if (error instanceof ServiceError) {
      throw error;
    }
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "The Gemini blueprint extraction request failed.",
    );
  } finally {
    clearTimeout(timer);
    dispatchSignal.removeEventListener("abort", onAbort);
  }
}

function readCandidateText(response: GeminiBlueprintTransportResponse): string {
  const envelope = ResponseEnvelopeSchema.safeParse(response);
  if (!envelope.success) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider returned an invalid blueprint extraction response envelope.",
    );
  }
  const { promptFeedback, candidates } = envelope.data;
  if (
    (promptFeedback?.blockReason !== undefined &&
      promptFeedback.blockReason !== BlockedReason.BLOCKED_REASON_UNSPECIFIED) ||
    promptFeedback?.blockReasonMessage?.trim() ||
    promptFeedback?.safetyRatings?.some((rating) => rating.blocked)
  ) {
    throw new ServiceError("INVALID_OUTPUT", "Provider blocked the blueprint extraction prompt.");
  }
  if (candidates?.length !== 1) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider did not return exactly one blueprint extraction candidate.",
    );
  }
  const parsedCandidate = CandidateEnvelopeSchema.safeParse(candidates[0]);
  if (!parsedCandidate.success) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider returned an invalid blueprint extraction candidate.",
    );
  }
  const candidate = parsedCandidate.data;
  if (candidate.safetyRatings?.some((rating) => rating.blocked)) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider blocked the blueprint extraction candidate.",
    );
  }
  if (candidate.finishReason === FinishReason.MAX_TOKENS) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider exhausted the blueprint extraction output token budget.",
    );
  }
  if (candidate.finishReason !== FinishReason.STOP || candidate.continuationToken !== undefined) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider did not complete the blueprint extraction candidate.",
    );
  }
  const content = CandidateContentSchema.safeParse(candidate.content);
  if (!content.success) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider returned invalid blueprint extraction candidate content.",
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
        "Provider returned unsupported blueprint extraction response content.",
      );
    }
    const { text, thought } = part.data;
    if (text === undefined || thought === true) continue;
    bytes += Buffer.byteLength(text, "utf8");
    if (bytes > MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        `Provider blueprint extraction response exceeds ${MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES / 1024} KiB.`,
      );
    }
    chunks.push(text);
  }
  const text = chunks.join("");
  if (text.trim().length === 0) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider returned no blueprint extraction response text.",
    );
  }
  return text;
}

export interface CreateGeminiBlueprintExtractorOptions {
  /** Injected structured transport. No credentials or live network dispatch occur here. */
  readonly transport: GeminiBlueprintTransport;
  readonly model?: GeminiExamSupportedModel;
  /**
   * Opt-in admission of bounded eligible supplemental evidence (AI-recovered text, native
   * non-register structured tables, and AI-recovered tables with explicit cell states).
   * Defaults to `false` (strict native-only projection).
   */
  readonly admitSupplementalEvidence?: boolean;
  readonly deadlineMs?: number;
  readonly onUsage?: (usage: GeminiBlueprintUsage) => void;
  readonly allocateId?: () => string;
}

/**
 * Structured AI-assisted `ExamBlueprintExtractor` operating strictly over an explicitly injected
 * transport. Never falls back silently to deterministic extraction on provider failure.
 */
export function createGeminiBlueprintExtractor({
  transport,
  model = GEMINI_BLUEPRINT_MODEL,
  admitSupplementalEvidence = false,
  deadlineMs = GEMINI_BLUEPRINT_DEADLINE_MS,
  onUsage,
  allocateId = randomUUID,
}: CreateGeminiBlueprintExtractorOptions): ExamBlueprintExtractor {
  const profile = resolveGeminiExamModelProfile(model);
  if (
    !Number.isSafeInteger(deadlineMs) ||
    deadlineMs < 1 ||
    deadlineMs > GEMINI_BLUEPRINT_DEADLINE_MS
  ) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Blueprint extraction deadlineMs must be an integer between 1 and ${GEMINI_BLUEPRINT_DEADLINE_MS}.`,
    );
  }
  return {
    async extractBlueprintCandidate(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      const plan = buildGeminiBlueprintPrompt(input, { admitSupplementalEvidence });
      const request = buildBlueprintRequest(plan, profile, deadlineMs);
      const response = await dispatchOnce(transport, request, deadlineMs, signal);
      onUsage?.(readUsage(response));
      checkGenerationCancellation(signal);
      const rawText = readCandidateText(response);
      const converted = convertGeminiBlueprintResponse(rawText, plan, allocateId);
      // Recheck issued context integrity after provider dispatch before binding or returning.
      const freshEvidence = prepareStructuralEvidence(input.structuralSources);
      const validated = validateBlueprintCandidate(
        converted.candidate,
        freshEvidence,
        plan.observations,
        () => ({
          groupLabels: converted.verifiedGroupLabels,
          strictTopLevelGroups: true,
          supplementalEntries: converted.admittedSupplementalBySegmentId,
        }),
      );
      registerVerifiedProviderBinding(
        input.structuralSources,
        validated.sections,
        converted.verifiedGroupLabels,
        converted.admittedSupplementalBySegmentId,
      );
      checkGenerationCancellation(signal);
      return validated;
    },
  };
}
