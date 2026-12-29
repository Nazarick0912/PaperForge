import type { QuizQuestion } from "@paperforge/shared";
import { generateAssessmentWithRepair } from "../../services/ai/assessment-repair.js";
import { missedBatchSources } from "../../services/ai/passage-packing.js";
import type { QuizGenerationService } from "../../services/ai/index.js";
import {
  checkGenerationCancellation,
  generationBudgetMs,
  invokeGeneration,
} from "../../services/ai/operation.js";
import { StructuredModelError } from "../../services/ai/structured-model.js";
import { ServiceError, type ServiceCallOptions } from "../../services/errors.js";
import {
  buildQuizAiPrompt,
  quizBatches,
  renderQuizPrompt,
  type QuizAiPromptLimits,
  type QuizAiPromptPlan,
} from "./quiz-ai-prompt.js";
import { assembleQuiz, convertQuizAiBatch, convertQuizAiResponse } from "./quiz-ai-response.js";

export type QuizAiProvider = (
  prompt: QuizAiPromptPlan["providerPrompt"],
  options: ServiceCallOptions & { remainingMs: number },
) => Promise<unknown>;

export function createQuizAiGeneration({
  provider,
  limits,
  timeoutMs,
}: {
  readonly provider: QuizAiProvider;
  readonly limits: QuizAiPromptLimits;
  readonly timeoutMs?: number;
}): Pick<QuizGenerationService, "generateQuiz"> {
  const promptLimits = { ...limits };
  const budget = generationBudgetMs(timeoutMs);

  return {
    async generateQuiz(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);

      const deadline = performance.now() + budget;
      const plan = buildQuizAiPrompt(input, promptLimits);
      const batches = quizBatches(plan);
      const evidence = [...plan.evidence.values()];
      const completedBatches: { selected: QuizQuestion[]; first: QuizQuestion[] }[] = [];
      const priorQuestions: string[] = [];
      for (const [index, batch] of batches.entries()) {
        const reserve = ((batches.length - index - 1) * budget) / batches.length;
        let attemptDeadline = deadline;
        let firstQuestions: QuizQuestion[] | undefined;
        const { assessment, first } = await generateAssessmentWithRepair({
          kind: batches.length === 1 ? "quiz" : "quiz batch",
          generate: (repair, attempt) => {
            const prompt =
              batches.length === 1 && !repair
                ? plan.providerPrompt
                : renderQuizPrompt(batch, promptLimits, priorQuestions, repair);
            attemptDeadline = deadline - (attempt === "coverage" ? reserve : 0);
            const remainingMs = attemptDeadline - performance.now();
            if (remainingMs <= 0) throw new StructuredModelError("timeout");
            return invokeGeneration(
              (options) => provider(prompt, { ...options, remainingMs }),
              signal,
              "The quiz provider failed.",
            );
          },
          convert: (answer) => {
            const assessment =
              batches.length === 1
                ? convertQuizAiResponse(answer, plan)
                : convertQuizAiBatch(answer, batch);
            if (performance.now() >= attemptDeadline) throw new StructuredModelError("timeout");
            firstQuestions ??= assessment.questions;
            return { assessment, first: firstQuestions };
          },
          missedSources: ({ assessment: { questions } }) =>
            missedBatchSources(
              evidence,
              batch.sourceTargets,
              batch.slots.size,
              questions.flatMap((question) => question.sourceReferences),
            ),
          signal,
        });
        checkGenerationCancellation(signal);
        if ("kind" in assessment) return assessment;
        completedBatches.push({ selected: assessment.questions, first });
        priorQuestions.push(...assessment.summaries);
      }
      try {
        return assembleQuiz(
          completedBatches.flatMap((batch) => batch.selected),
          plan.config,
        );
      } catch (error) {
        if (
          !(error instanceof ServiceError) ||
          error.code !== "INVALID_OUTPUT" ||
          completedBatches.every((batch) => batch.selected === batch.first)
        ) {
          throw error;
        }
        return assembleQuiz(
          completedBatches.flatMap((batch) => batch.first),
          plan.config,
        );
      }
    },
  };
}
