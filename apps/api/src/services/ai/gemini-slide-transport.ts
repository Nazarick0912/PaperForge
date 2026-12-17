import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
import {
  ApiError,
  FinishReason,
  ThinkingLevel,
  type GenerateContentParameters,
} from "@google/genai";
import type { UsageLedgerRepository } from "../../infrastructure/database/usage-ledger.js";
import {
  GEMINI_4_HYDROGEN_MODEL_ID,
  projectConservativeEducationalExamExpenditure,
  resolveProductionModelPricing,
} from "../documents/vision/pricing.js";
import { ServiceError } from "../errors.js";
import { EducationalExamExpenditureGuard } from "./exam-accounting.js";
import { createGeminiDeveloperClient } from "./gemini-client.js";
import { evaluateGeminiResponseAccounting, type RawGeminiSdkResponseLike } from "./gemini-usage.js";

export interface GeminiSlideRequest {
  readonly operation?: "deck";
  readonly systemInstruction: string;
  readonly contents: string;
  readonly responseMimeType: "application/json";
  readonly responseJsonSchema: Record<string, unknown>;
}

export type GeminiSlideTransport = (
  request: GeminiSlideRequest,
  signal?: AbortSignal,
) => Promise<string>;

const deadlineMs = 120_000;
const deckTokens = 32_768;
const freeModel = "gemini-3.5-flash-lite";
const maxOutputTokens = 512;
const modelId = GEMINI_4_HYDROGEN_MODEL_ID;

function slideRequest(request: GeminiSlideRequest, model: string): GenerateContentParameters {
  return {
    model,
    contents: request.contents,
    config: {
      systemInstruction: request.systemInstruction,
      responseMimeType: request.responseMimeType,
      responseJsonSchema: request.responseJsonSchema,
      maxOutputTokens: request.operation ? deckTokens : maxOutputTokens,
      candidateCount: 1,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      httpOptions: { timeout: deadlineMs, retryOptions: { attempts: 1 } },
    },
  };
}

function draftText(response: RawGeminiSdkResponseLike): string {
  if (
    response.candidates?.length !== 1 ||
    response.candidates[0]?.finishReason !== FinishReason.STOP ||
    typeof response.text !== "string" ||
    !response.text.trim()
  ) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "The AI response was incomplete. Try a smaller selection or fewer slides.",
    );
  }
  return response.text;
}

/** The operator supplies a key for a billing-disabled project. Google enforces that project's quota. */
export function createFreeTierGeminiSlideTransport(apiKey: string): GeminiSlideTransport {
  const client = createGeminiDeveloperClient(apiKey);
  let inFlight = false;
  let requests = 0;
  let limitedUntil = 0;
  const quota = () =>
    new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "The AI usage limit was reached. Wait at least a minute before retrying. If this continues, check your project quota.",
      { retryable: true },
    );

  return async (request, callerSignal) => {
    if (callerSignal?.aborted) {
      throw new ServiceError("CANCELLED", "Slide generation was cancelled.");
    }
    if (limitedUntil > Date.now()) throw quota();
    if (inFlight) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Another AI slide request is running. Wait for it to finish and try again.",
      );
    }

    const timeout = AbortSignal.timeout(deadlineMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
    const parameters = slideRequest(request, freeModel);
    inFlight = true;
    try {
      for (let attempt = 1; ; attempt++) {
        const requestNumber = ++requests;
        let response;
        try {
          response = await client.models.generateContent({
            ...parameters,
            config: { ...parameters.config, abortSignal: signal },
          });
        } catch (error) {
          const status = error instanceof ApiError ? error.status : undefined;
          console.info("slides.gemini", {
            model: freeModel,
            requestNumber,
            attempt,
            status: status ?? "network",
            tokens: null,
          });
          if (status === 429) limitedUntil = Date.now() + 60_000;
          if (
            attempt === 1 &&
            !signal.aborted &&
            (status === 502 || status === 503 || status === 504)
          ) {
            await delay(1500 + Math.random() * 500, undefined, { signal });
            continue;
          }
          throw error;
        }
        const usage = response.usageMetadata;
        console.info("slides.gemini", {
          model: freeModel,
          requestNumber,
          attempt,
          status: 200,
          input: usage?.promptTokenCount ?? null,
          output: usage?.candidatesTokenCount ?? null,
          thinking: usage?.thoughtsTokenCount ?? null,
          tokens: usage?.totalTokenCount ?? null,
        });
        return draftText(response);
      }
    } catch (error) {
      if (callerSignal?.aborted) {
        throw new ServiceError("CANCELLED", "Slide generation was cancelled.");
      }
      if (signal.aborted) {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "Slide generation timed out. Try a smaller selection.",
        );
      }
      if (error instanceof ServiceError) throw error;
      if (error instanceof ApiError) {
        if (error.status === 429) throw quota();
        if (error.status === 400)
          throw new ServiceError(
            "PROVIDER_UNAVAILABLE",
            "The AI service rejected the request. Check the API key, model and structured output settings.",
          );
        if ([401, 403, 404].includes(error.status))
          throw new ServiceError(
            "PROVIDER_UNAVAILABLE",
            "Check the server API key and project access to the configured AI model.",
          );
      }
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "The AI service is unavailable. Check your connection and try again later.",
      );
    } finally {
      inFlight = false;
    }
  };
}

export function createGuardedGeminiSlideTransport({
  apiKey,
  usdToMyrRate,
  availableMonthlyBudgetMicroMyr,
  ledger,
}: {
  apiKey: string;
  usdToMyrRate: number;
  availableMonthlyBudgetMicroMyr: number;
  ledger: UsageLedgerRepository;
}): GeminiSlideTransport {
  const pricing = resolveProductionModelPricing(modelId);
  if (!pricing) throw new Error("Gemini slide generation requires verified model pricing.");

  const guard = new EducationalExamExpenditureGuard({
    ledger,
    availableMonthlyBudgetMicroMyr,
    operationKind: "slide-generation",
  });
  const client = createGeminiDeveloperClient(apiKey);

  return async (request, callerSignal) => {
    const cancelled = () => new ServiceError("CANCELLED", "Slide generation was cancelled.");
    if (callerSignal?.aborted) throw cancelled();

    const timeout = AbortSignal.timeout(deadlineMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
    const parameters = slideRequest(request, modelId);
    const projection = projectConservativeEducationalExamExpenditure({
      maxOutputTokens: request.operation ? deckTokens : maxOutputTokens,
      pricing,
      usdToMyrRate,
    });
    const attemptId = randomUUID();
    const authorizationId = randomUUID();
    const binding = createHash("sha256")
      .update(JSON.stringify([authorizationId, parameters]))
      .digest("hex");
    const reservation = guard.reserveBeforeDispatch({
      attemptId,
      runId: randomUUID(),
      authorizationId,
      authorizationBindingSha256: binding,
      requestedModel: modelId,
      promptVersion: request.operation ? "instructional-deck-v1" : "lecture-wording-v1",
      responseSchemaVersion: request.operation ? "instructional-deck-v1" : "lecture-wording-v1",
      pricingVersion: projection.pricingVersion,
      usdToMyrRate,
      reservedMicroMyr: projection.reservedMicroMyr,
    });
    if (!reservation.ok) throw new ServiceError("PROVIDER_UNAVAILABLE", reservation.message);
    const claim = guard.claimDispatch(attemptId, {
      trackTransport: true,
      expectedAuthorizationId: authorizationId,
      expectedAuthorizationBindingSha256: binding,
    });
    if (!claim.ok) throw new ServiceError("PROVIDER_UNAVAILABLE", claim.message);

    const settled = async (): Promise<string> => {
      let response: RawGeminiSdkResponseLike;
      try {
        // Await the SDK's own network timeout to retain ownership if the caller leaves the page.
        response = await client.models.generateContent(parameters);
      } catch {
        guard.settleAttemptAndCompleteTransport({
          attemptId,
          accountingState: "unknown-potentially-chargeable",
          returnedModelVersion: null,
          inputTokenCount: null,
          cachedInputTokenCount: null,
          outputTokenCount: null,
          thinkingTokenCount: null,
          totalTokenCount: null,
          modalityDetails: null,
          knownLowerBoundMicroMyr: 0,
          outcomeCategory: timeout.aborted ? "timeout" : "provider-error",
        });
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The AI service could not complete the request. Check the project and available budget.",
        );
      }
      const evaluation = evaluateGeminiResponseAccounting({
        rawResponse: response,
        modelId,
        pricingSpec: pricing,
        fxRate: usdToMyrRate,
        reservedMicroMyr: projection.reservedMicroMyr,
        isLate: signal.aborted,
        callerCancelled: callerSignal?.aborted ?? false,
      });
      const settlement = guard.settleAttemptAndCompleteTransport({
        attemptId,
        ...evaluation.settlement,
      });
      if (
        !settlement.ok ||
        evaluation.modelVersionUnrecognized ||
        evaluation.usageUnrepresentable ||
        evaluation.settlement.outcomeCategory === "reservation-overage"
      ) {
        throw new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "AI usage could not be verified. Check the usage log before retrying.",
        );
      }
      return draftText(response);
    };

    let onAbort: (() => void) | undefined;
    try {
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () =>
          reject(
            callerSignal?.aborted
              ? cancelled()
              : new ServiceError(
                  "PROVIDER_UNAVAILABLE",
                  "Slide generation timed out. Try a smaller selection.",
                ),
          );
        signal.addEventListener("abort", onAbort, { once: true });
      });
      return await Promise.race([settled(), aborted]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  };
}
