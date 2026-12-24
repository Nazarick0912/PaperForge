import { generateAssessmentWithRepair } from "../../services/ai/assessment-repair.js";
import { missedSources } from "../../services/ai/passage-packing.js";
import type { QuizGenerationService } from "../../services/ai/index.js";
import { checkGenerationCancellation, invokeGeneration } from "../../services/ai/operation.js";
import type { ProviderDispatchBudget } from "../../services/ai/structured-model.js";
import type { ServiceCallOptions } from "../../services/errors.js";
import {
  buildQuizAiPrompt,
  type QuizAiPromptLimits,
  type QuizAiPromptPlan,
} from "./quiz-ai-prompt.js";
import { convertQuizAiResponse } from "./quiz-ai-response.js";

export type QuizAiProvider = (
  prompt: QuizAiPromptPlan["providerPrompt"],
  options: ServiceCallOptions | undefined,
  dispatchBudget: ProviderDispatchBudget,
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

      const evidence = [...plan.evidence.values()];
      return generateAssessmentWithRepair({
        kind: "quiz",
        generate: (repair, dispatchBudget) =>
          invokeGeneration(
            (providerOptions) =>
              provider(
                {
                  systemInstruction: plan.providerPrompt.systemInstruction + repair,
                  contents: plan.providerPrompt.contents,
                },
                providerOptions,
                dispatchBudget,
              ),
            signal,
            "The quiz provider failed.",
          ),
        convert: (answer) => convertQuizAiResponse(answer, plan),
        missedSources: (quiz) =>
          missedSources(evidence, quiz.questions.length, quiz.sourceReferences),
        signal,
      });
    },
  };
}
