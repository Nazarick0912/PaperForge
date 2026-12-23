import {
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  type QuizAssessment,
  type QuizGenerationConfig,
} from "@paperforge/shared";
import {
  AssessmentAlreadyExistsError,
  type createRepositories,
} from "../../infrastructure/database/repositories.js";
import {
  resolveInstructionalContext,
  prepareEvidence,
  type InstructionalSourceReader,
} from "../../services/ai/evidence.js";
import type { PackOptions } from "../../services/ai/passage-packing.js";
import type { QuizGenerationService } from "../../services/ai/index.js";
import { checkGenerationCancellation } from "../../services/ai/operation.js";
import { createQuizGeneration } from "../../services/ai/quiz-generation.js";
import { ServiceError, type ServiceCallOptions } from "../../services/errors.js";

export type QuizDraftAssessmentsWriter = Pick<
  ReturnType<typeof createRepositories>["assessments"],
  "create"
>;

export interface QuizDraftRepositories {
  readonly sources: InstructionalSourceReader;
  readonly assessments: QuizDraftAssessmentsWriter;
}

export class QuizPersistenceError extends Error {
  constructor(message = "The generated quiz could not be saved.", options?: ErrorOptions) {
    super(message, options);
    this.name = "QuizPersistenceError";
  }
}

/** Generate and durably persist a canonical quiz from saved instructional sources. */
export function createQuizDraftGenerator(
  repositories: QuizDraftRepositories,
  adapter?: Pick<QuizGenerationService, "generateQuiz">,
) {
  const generation = createQuizGeneration(adapter);

  return async function generateQuizDraft(
    config: QuizGenerationConfig,
    options?: ServiceCallOptions & Pick<PackOptions, "onCoverage" | "budget">,
  ): Promise<QuizAssessment> {
    const signal = options?.signal;
    checkGenerationCancellation(signal);

    const validatedConfig = QuizGenerationConfigSchema.safeParse(config);

    if (!validatedConfig.success) {
      throw new ServiceError("INVALID_INPUT", "Supply a valid quiz generation configuration.");
    }

    const instructionalSources = prepareEvidence(
      resolveInstructionalContext(validatedConfig.data.sourceReferences, repositories.sources),
      {
        query: validatedConfig.data.topicFocus,
        budget: options?.budget,
        onCoverage: options?.onCoverage,
      },
    );

    const generated = await generation.generateQuiz(
      {
        config: validatedConfig.data,
        instructionalSources,
      },
      signal === undefined ? undefined : { signal },
    );

    const parsedQuiz = QuizAssessmentSchema.safeParse(generated);
    if (!parsedQuiz.success) {
      throw new ServiceError("INVALID_OUTPUT", "The generated quiz failed canonical validation.");
    }

    checkGenerationCancellation(signal);

    try {
      repositories.assessments.create(parsedQuiz.data);
    } catch (cause) {
      if (cause instanceof AssessmentAlreadyExistsError) {
        throw new QuizPersistenceError(
          "The generated quiz could not be saved because its assessment ID already exists.",
          { cause },
        );
      }
      throw new QuizPersistenceError("The generated quiz could not be saved.", { cause });
    }

    return parsedQuiz.data;
  };
}
