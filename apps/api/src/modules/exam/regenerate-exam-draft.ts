import {
  ExamLeafQuestionSchema,
  replaceExamLeafQuestion,
  type ExamAssessment,
  type SourceReference,
} from "@paperforge/shared";
import {
  admittedReferenceValidator,
  prepareNativeTextContext,
  resolveInstructionalContext,
  type InstructionalSourceReader,
} from "../../services/ai/evidence.js";
import {
  MAX_EXAM_DRAFT_BYTES,
  readExamRegenerationTarget,
} from "../../services/ai/exam-generation-rules.js";
import type { ExamGenerationService, RegenerateExamLeafInput } from "../../services/ai/index.js";
import { createMockExamGeneration } from "../../services/ai/mock-exam.js";
import {
  checkGenerationCancellation,
  checkGenerationOutputSize,
  invokeGeneration,
} from "../../services/ai/operation.js";
import { ServiceError, type ServiceCallOptions } from "../../services/errors.js";

type RegenerateExamDraftInput = Omit<RegenerateExamLeafInput, "instructionalSources"> & {
  readonly instructionalReferences: readonly SourceReference[];
};

/** Regenerate one question for educator review. This workflow has no assessment write dependency. */
export function createExamDraftRegenerator(
  sources: InstructionalSourceReader,
  generation: Pick<ExamGenerationService, "regenerateExamLeaf"> = createMockExamGeneration(),
) {
  return async (
    input: RegenerateExamDraftInput,
    options?: ServiceCallOptions,
  ): Promise<ExamAssessment> => {
    checkGenerationCancellation(options?.signal);
    const { assessment, blueprint, target } = readExamRegenerationTarget(input);
    if (input.instruction !== undefined && typeof input.instruction !== "string") {
      throw new ServiceError("INVALID_INPUT", "The regeneration instruction must be text.");
    }
    const instructionalSources = prepareNativeTextContext(
      resolveInstructionalContext(
        input.instructionalReferences,
        sources,
        blueprint?.structuralSourceReferences,
      ),
    );
    const validateReferences = admittedReferenceValidator(instructionalSources);
    const output = await invokeGeneration(
      () =>
        generation.regenerateExamLeaf(
          {
            assessment: structuredClone(assessment),
            targetQuestionId: target.id,
            ...(blueprint === undefined ? {} : { blueprint: structuredClone(blueprint) }),
            instructionalSources,
            ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
          },
          options,
        ),
      options,
    );
    const replacement = ExamLeafQuestionSchema.safeParse(output);
    if (!replacement.success) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "The replacement failed canonical examination leaf validation.",
      );
    }
    validateReferences(replacement.data.sourceReferences, true);
    const revised = replaceExamLeafQuestion(
      assessment,
      target.id,
      replacement.data,
      blueprint === undefined ? undefined : { blueprint },
    );
    if (!revised.ok) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "The replacement does not preserve required examination constraints.",
      );
    }
    checkGenerationOutputSize(revised.assessment, MAX_EXAM_DRAFT_BYTES, "The revised exam");
    checkGenerationCancellation(options?.signal);
    return revised.assessment;
  };
}
