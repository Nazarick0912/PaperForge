import { missedSources } from "../../services/ai/passage-packing.js";
import type { QuizGenerationService } from "../../services/ai/index.js";
import { checkGenerationCancellation, invokeGeneration } from "../../services/ai/operation.js";
import type { ServiceCallOptions } from "../../services/errors.js";
import {
  buildQuizAiPrompt,
  type QuizAiPromptLimits,
  type QuizAiPromptPlan,
} from "./quiz-ai-prompt.js";
import { convertQuizAiResponse } from "./quiz-ai-response.js";

export type QuizAiProvider = (
  prompt: QuizAiPromptPlan["providerPrompt"],
  options?: ServiceCallOptions,
) => Promise<unknown>;

/** Offline composition point. Only an explicitly injected provider can dispatch. */
export function createQuizAiGeneration({
  provider,
  limits,
}: {
  readonly provider: QuizAiProvider;
  readonly limits: QuizAiPromptLimits;
}): Pick<QuizGenerationService, "generateQuiz"> {
  const promptLimits = { ...limits };

  return {
    async generateQuiz(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);

      const plan = buildQuizAiPrompt(input, promptLimits);

      const generate = (repair = "") =>
        invokeGeneration(
          (providerOptions) =>
            provider(
              {
                systemInstruction: plan.providerPrompt.systemInstruction + repair,
                contents: plan.providerPrompt.contents,
              },
              providerOptions,
            ),
          signal,
          "The quiz provider failed.",
        );

      const quiz = convertQuizAiResponse(await generate(), plan);
      const missed = missedSources(
        [...plan.evidence.values()],
        quiz.questions.length,
        quiz.sourceReferences,
      );
      if (missed.length) {
        try {
          const retry = convertQuizAiResponse(
            await generate(
              "\nRevise the full quiz. You missed sources " +
                missed.join(", ") +
                ". Meet the per-source targets using supported citations.",
            ),
            plan,
          );
          if (
            missedSources(
              [...plan.evidence.values()],
              retry.questions.length,
              retry.sourceReferences,
            ).length < missed.length
          )
            return retry;
        } catch {
          checkGenerationCancellation(signal);
        }
      }
      checkGenerationCancellation(signal);

      return quiz;
    },
  };
}
