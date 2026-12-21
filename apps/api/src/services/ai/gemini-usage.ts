import type {
  UsageAttemptModalityDetails,
  UsageOutcomeCategory,
} from "../../infrastructure/database/usage-ledger.js";
import {
  evaluateMeasuredUsageExpenditure,
  evaluateReturnedModelVersion,
  type ProductionModelPricingSpec,
  type RawModalityTokenDetailInput,
} from "../documents/vision/pricing.js";

export interface RawGeminiSdkResponseLike {
  readonly text?: unknown;
  readonly modelVersion?: unknown;
  readonly automaticFunctionCallingHistory?: unknown;
  readonly promptFeedback?: unknown;
  readonly candidates?: readonly {
    readonly finishReason?: unknown;
    readonly content?: {
      readonly parts?: readonly {
        readonly text?: unknown;
        readonly thought?: unknown;
      }[];
    };
  }[];
  readonly usageMetadata?: {
    readonly promptTokenCount?: unknown;
    readonly cachedContentTokenCount?: unknown;
    readonly candidatesTokenCount?: unknown;
    readonly thoughtsTokenCount?: unknown;
    readonly toolUsePromptTokenCount?: unknown;
    readonly totalTokenCount?: unknown;
    readonly initialPromptTokenCount?: unknown;
    readonly trafficType?: unknown;
    readonly promptTokensDetails?: unknown;
    readonly candidatesTokensDetails?: unknown;
    readonly cacheTokensDetails?: unknown;
    readonly toolUsePromptTokensDetails?: unknown;
  };
}

function readOptionalNumberField(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === "number" ? value : Number.NaN;
}

function hasVisibleCandidateText(response: RawGeminiSdkResponseLike): boolean {
  if (typeof response.text === "string" && response.text.trim().length > 0) {
    return true;
  }
  if (!Array.isArray(response.candidates)) {
    return false;
  }
  for (const candidate of response.candidates) {
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts)) {
      continue;
    }
    for (const part of parts) {
      if (part?.thought === true) {
        continue;
      }
      if (typeof part?.text === "string" && part.text.trim().length > 0) {
        return true;
      }
    }
  }
  return false;
}

export function evaluateGeminiResponseAccounting(params: {
  readonly rawResponse: RawGeminiSdkResponseLike;
  readonly modelId: string;
  readonly pricingSpec: ProductionModelPricingSpec;
  readonly fxRate: number;
  readonly reservedMicroMyr: number;
  readonly isLate: boolean;
  readonly callerCancelled: boolean;
}) {
  const modelVersionEval = evaluateReturnedModelVersion(
    params.rawResponse.modelVersion,
    params.modelId,
  );
  const returnedModelVersion = modelVersionEval.normalized;
  const modelVersionUnrecognized = modelVersionEval.status === "unrecognized";

  const rawUsage = params.rawResponse.usageMetadata;
  const usageEval = evaluateMeasuredUsageExpenditure({
    usage: rawUsage
      ? {
          promptTokenCount: readOptionalNumberField(rawUsage.promptTokenCount),
          cachedContentTokenCount: readOptionalNumberField(rawUsage.cachedContentTokenCount),
          candidatesTokenCount: readOptionalNumberField(rawUsage.candidatesTokenCount),
          thoughtsTokenCount: readOptionalNumberField(rawUsage.thoughtsTokenCount),
          toolUsePromptTokenCount: readOptionalNumberField(rawUsage.toolUsePromptTokenCount),
          totalTokenCount: readOptionalNumberField(rawUsage.totalTokenCount),
          initialPromptTokenCount: readOptionalNumberField(rawUsage.initialPromptTokenCount),
          trafficType: rawUsage.trafficType,
          promptTokensDetails: rawUsage.promptTokensDetails as
            readonly RawModalityTokenDetailInput[] | null | undefined,
          candidatesTokensDetails: rawUsage.candidatesTokensDetails as
            readonly RawModalityTokenDetailInput[] | null | undefined,
          cacheTokensDetails: rawUsage.cacheTokensDetails as
            readonly RawModalityTokenDetailInput[] | null | undefined,
          toolUsePromptTokensDetails: rawUsage.toolUsePromptTokensDetails as
            readonly RawModalityTokenDetailInput[] | null | undefined,
        }
      : null,
    pricing: params.pricingSpec,
    usdToMyrRate: params.fxRate,
    rawTextPresent: hasVisibleCandidateText(params.rawResponse),
  });

  const validatedPromptDetails = usageEval.complete
    ? usageEval.usage.promptTokensDetails
    : usageEval.partialUsage.promptTokensDetails;
  const validatedCandidateDetails = usageEval.complete
    ? usageEval.usage.candidatesTokensDetails
    : usageEval.partialUsage.candidatesTokensDetails;

  const modalityDetails: UsageAttemptModalityDetails | null =
    validatedPromptDetails !== null || validatedCandidateDetails !== null
      ? {
          promptTokensDetails: validatedPromptDetails,
          candidatesTokensDetails: validatedCandidateDetails,
        }
      : null;

  if (usageEval.unrepresentable) {
    return {
      modelVersionUnrecognized,
      usageUnrepresentable: true,
      settlement: {
        accountingState: "unknown-potentially-chargeable" as const,
        returnedModelVersion: null,
        inputTokenCount: usageEval.partialUsage.inputTokenCount,
        cachedInputTokenCount: usageEval.partialUsage.cachedInputTokenCount,
        outputTokenCount: usageEval.partialUsage.outputTokenCount,
        thinkingTokenCount: usageEval.partialUsage.thinkingTokenCount,
        totalTokenCount: usageEval.partialUsage.totalTokenCount,
        modalityDetails,
        knownLowerBoundMicroMyr: usageEval.knownLowerBoundMicroMyr,
        outcomeCategory: "unrepresentable-usage" as const,
      },
    };
  }

  if (modelVersionUnrecognized) {
    const lowerBound = usageEval.complete
      ? usageEval.measuredMicroMyr
      : usageEval.knownLowerBoundMicroMyr;
    const outcomeCategory: UsageOutcomeCategory =
      lowerBound > params.reservedMicroMyr ? "reservation-overage" : "unrecognized-model-version";
    return {
      modelVersionUnrecognized: true,
      usageUnrepresentable: false,
      settlement: {
        accountingState: "unknown-potentially-chargeable" as const,
        returnedModelVersion: null,
        inputTokenCount: usageEval.complete
          ? usageEval.usage.inputTokenCount
          : usageEval.partialUsage.inputTokenCount,
        cachedInputTokenCount: usageEval.complete
          ? usageEval.usage.cachedInputTokenCount
          : usageEval.partialUsage.cachedInputTokenCount,
        outputTokenCount: usageEval.complete
          ? usageEval.usage.outputTokenCount
          : usageEval.partialUsage.outputTokenCount,
        thinkingTokenCount: usageEval.complete
          ? usageEval.usage.thinkingTokenCount
          : usageEval.partialUsage.thinkingTokenCount,
        totalTokenCount: usageEval.complete
          ? usageEval.usage.totalTokenCount
          : usageEval.partialUsage.totalTokenCount,
        modalityDetails,
        knownLowerBoundMicroMyr: lowerBound,
        outcomeCategory,
      },
    };
  }

  if (usageEval.complete) {
    const exceededReserve = usageEval.measuredMicroMyr > params.reservedMicroMyr;
    const outcomeCategory: UsageOutcomeCategory = exceededReserve
      ? "reservation-overage"
      : params.isLate
        ? params.callerCancelled
          ? "cancelled-after-dispatch"
          : "timeout"
        : "provider-response-received";
    return {
      modelVersionUnrecognized: false,
      usageUnrepresentable: false,
      settlement: {
        accountingState: "measured" as const,
        returnedModelVersion,
        inputTokenCount: usageEval.usage.inputTokenCount,
        cachedInputTokenCount: usageEval.usage.cachedInputTokenCount,
        outputTokenCount: usageEval.usage.outputTokenCount,
        thinkingTokenCount: usageEval.usage.thinkingTokenCount,
        totalTokenCount: usageEval.usage.totalTokenCount,
        modalityDetails,
        measuredMicroMyr: usageEval.measuredMicroMyr,
        outcomeCategory,
      },
    };
  }

  const lowerBound = usageEval.knownLowerBoundMicroMyr;
  const exceededReserve = lowerBound > params.reservedMicroMyr;
  const outcomeCategory: UsageOutcomeCategory = exceededReserve
    ? "reservation-overage"
    : params.isLate
      ? params.callerCancelled
        ? "cancelled-after-dispatch"
        : "timeout"
      : "provider-response-received";

  return {
    modelVersionUnrecognized: false,
    usageUnrepresentable: false,
    settlement: {
      accountingState: "unknown-potentially-chargeable" as const,
      returnedModelVersion,
      inputTokenCount: usageEval.partialUsage.inputTokenCount,
      cachedInputTokenCount: usageEval.partialUsage.cachedInputTokenCount,
      outputTokenCount: usageEval.partialUsage.outputTokenCount,
      thinkingTokenCount: usageEval.partialUsage.thinkingTokenCount,
      totalTokenCount: usageEval.partialUsage.totalTokenCount,
      modalityDetails,
      knownLowerBoundMicroMyr: lowerBound,
      outcomeCategory,
    },
  };
}
