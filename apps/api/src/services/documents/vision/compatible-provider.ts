import { StructuredModelError, type StructuredModelClient } from "../../ai/structured-model.js";
import {
  buildProductionUserPromptV2,
  COMPATIBLE_SYSTEM_INSTRUCTION_V2,
  COMPATIBLE_PROMPT_VERSION_V2,
} from "./prompt-v2.js";
import {
  buildResponseJsonSchemaV2,
  validateVisualResponseV2Strict,
  VISION_RESPONSE_SCHEMA_VERSION_V2,
} from "./response-v2.js";
import {
  verifyVisualExtractionInput,
  VISION_REQUEST_LIMITS,
  type VisualExtractionService,
  type VisionExtractionProvenance,
  type VisionAttemptUsageSummary,
  type VisionExtractionOutcome,
} from "./types.js";

export const INGESTION_FINISH_RESERVE_MS = 15_000;

export function createCompatibleVisionService(
  client: StructuredModelClient,
  timeoutMs: number,
): VisualExtractionService {
  return {
    providerKind: "openai-compatible",
    providerName: "openai-compatible",
    async extractVisual(input): Promise<VisionExtractionOutcome> {
      const accounting = { recorded: false, state: "not-reserved" } as const;
      if (
        !input.liveInferenceAuthorization?.authorized ||
        !input.liveInferenceAuthorization.purpose.trim()
      )
        return {
          status: "provider-unavailable-or-auth",
          code: "LIVE_NOT_AUTHORIZED",
          message: "Visual extraction requires consent.",
          accounting,
        };
      if (input.signal?.aborted)
        return {
          status: "cancelled",
          stage: "before-dispatch",
          message: "Visual extraction cancelled.",
          accounting,
        };
      const started = Date.now();
      const inputCheck = verifyVisualExtractionInput(input);
      if (!inputCheck.ok)
        return {
          status: "input-validation-failed",
          message: "Invalid visual evidence.",
          diagnostics: inputCheck.diagnostics,
          accounting,
        };
      const visualKind =
        input.visualKind ?? (input.approach === "full-page" ? "full-page" : "mixed-visual");
      const userPrompt = buildProductionUserPromptV2(
        {
          regionId: input.regionId,
          visualKind,
          provenance: inputCheck.verifiedProvenance,
          approach: input.approach,
          ...(input.nearbyCaption !== undefined ? { nearbyCaption: input.nearbyCaption } : {}),
          ...(input.relevantNativeContext !== undefined
            ? { relevantNativeContext: input.relevantNativeContext }
            : {}),
        },
        COMPATIBLE_PROMPT_VERSION_V2,
      );
      const baseProvenance: VisionExtractionProvenance = {
        providerKind: "openai-compatible",
        providerName: "openai-compatible",
        isMockDerived: false,
        requestedModel: client.modelId,
        returnedModelVersion: null,
        promptVersion: COMPATIBLE_PROMPT_VERSION_V2,
        responseSchemaVersion: VISION_RESPONSE_SCHEMA_VERSION_V2,
        approach: input.approach,
        jobId: input.jobId,
        prospectiveSourceId: input.prospectiveSourceId,
        unresolvedVisualId: input.unresolvedVisualId,
        regionId: input.regionId,
        visualAssetId: input.visualAssetId,
        sourceProvenance: inputCheck.verifiedProvenance,
        imageSha256: inputCheck.normalizedSha256,
        imageWidthPx: input.widthPx,
        imageHeightPx: input.heightPx,
        imageByteLength: input.byteLength,
      };

      if (Buffer.byteLength(userPrompt) > VISION_REQUEST_LIMITS.maxUserPromptUtf8Bytes)
        return {
          status: "input-validation-failed",
          message: "Visual prompt is too large.",
          diagnostics: [],
          accounting,
        };
      const deadlineMs = Math.min(
        timeoutMs,
        (input.remainingIngestionDeadlineMs ?? Infinity) -
          (Date.now() - started) -
          INGESTION_FINISH_RESERVE_MS,
      );
      if (!Number.isFinite(deadlineMs) || deadlineMs <= 0)
        return {
          status: "timeout",
          deadlineMs: 0,
          message: "There is not enough time left to process this visual.",
          accounting,
        };
      const usage: VisionAttemptUsageSummary = {
        durationMs: 0,
        finishReason: null,
        inputTokenCount: null,
        cachedInputTokenCount: null,
        outputTokenCount: null,
        thinkingTokenCount: null,
        totalTokenCount: null,
        modalityDetails: null,
        usageSource: "openai-compatible",
      };
      try {
        const result = await client.generate({
          schemaName: "visual",
          systemInstruction: COMPATIBLE_SYSTEM_INSTRUCTION_V2,
          userText: userPrompt,
          images: [{ mimeType: "image/png", bytes: input.pngBytes }],
          jsonSchema: buildResponseJsonSchemaV2(),
          maxTextBytes: VISION_REQUEST_LIMITS.maxRawResponseUtf8Bytes,
          timeoutMs: deadlineMs,
          signal: input.signal,
        });
        const validation = validateVisualResponseV2Strict({
          rawText: result.text,
          expectedRegionId: input.regionId,
          finishReason: "STOP",
        });
        const details = {
          accounting,
          provenance: baseProvenance,
          usage: {
            ...usage,
            durationMs: Date.now() - started,
            finishReason: "STOP" as const,
            inputTokenCount: result.usage?.inputTokens ?? null,
            outputTokenCount: result.usage?.outputTokens ?? null,
            totalTokenCount: result.usage?.totalTokens ?? null,
          },
        };
        if (!validation.ok)
          return {
            ...details,
            status: "invalid-provider-output",
            message: "Invalid visual observation.",
            finishReason: "STOP",
            validationDiagnostics: validation.diagnostics,
          };
        return {
          ...details,
          status: "validated-observation",
          observation: validation.payload,
          extractionWarnings: validation.warnings,
          accountingWarnings: [],
          warnings: validation.warnings,
        };
      } catch (error) {
        if (!(error instanceof StructuredModelError)) throw error;
        const details = { message: error.message, accounting, provenance: baseProvenance };
        if (error.reason === "cancelled")
          return { ...details, status: "cancelled", stage: "after-possible-dispatch" };
        if (error.reason === "timeout") return { ...details, status: "timeout", deadlineMs };
        if (error.reason === "quota")
          return { ...details, status: "quota-or-billing-failure", httpStatus: error.httpStatus };
        if (error.reason === "rate-limited")
          return {
            ...details,
            status: "provider-unavailable-or-auth",
            code: "PROVIDER_UNAVAILABLE",
            httpStatus: 429,
            retryAfterMs: error.retryAfterMs,
          };
        if (error.code === "INVALID_OUTPUT")
          return {
            ...details,
            status: "invalid-provider-output",
            finishReason: null,
            validationDiagnostics: [],
            usage: { ...usage, durationMs: Date.now() - started },
          };
        return {
          ...details,
          status: "provider-unavailable-or-auth",
          code:
            error.reason === "auth"
              ? "CREDENTIALS_MISSING_OR_INVALID"
              : error.reason === "not-found"
                ? "MODEL_NOT_SUPPORTED"
                : "PROVIDER_ERROR",
          httpStatus: error.httpStatus,
        };
      }
    },
  };
}
