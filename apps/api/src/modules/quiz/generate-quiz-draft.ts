import {
  QuizGenerationConfigSchema,
  type QuizAssessment,
  type QuizGenerationConfig,
} from "@paperforge/shared";
import {
  resolveInstructionalContext,
  type InstructionalSourceReader,
} from "../../services/ai/evidence.js";
import type { QuizGenerationService } from "../../services/ai/index.js";
import { checkGenerationCancellation } from "../../services/ai/operation.js";
import { createQuizGeneration } from "../../services/ai/quiz-generation.js";
import { ServiceError, type ServiceCallOptions } from "../../services/errors.js";

/** Generate an unsaved quiz draft from persisted instructional sources. */
export function createQuizDraftGenerator(
  sources: InstructionalSourceReader,
  adapter?: Pick<QuizGenerationService, "generateQuiz">,
) {
  const generation = createQuizGeneration(adapter);

  return async function generateQuizDraft(
    config: QuizGenerationConfig,
    options?: ServiceCallOptions,
  ): Promise<QuizAssessment> {
    const signal = options?.signal;
    checkGenerationCancellation(signal);

    const validatedConfig = QuizGenerationConfigSchema.safeParse(config);

    if (!validatedConfig.success) {
      throw new ServiceError("INVALID_INPUT", "Supply a valid quiz generation configuration.");
    }

    const instructionalSources = resolveInstructionalContext(
      validatedConfig.data.sourceReferences,
      sources,
    );

    return generation.generateQuiz(
      {
        config: validatedConfig.data,
        instructionalSources,
      },
      signal === undefined ? undefined : { signal },
    );
  };
}
