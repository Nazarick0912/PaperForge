import {
  ExamAssessmentSchema,
  ExamLeafQuestionSchema,
  replaceExamLeafQuestion,
  type ExamAssessment,
  type ExamQuestionItem,
  type SourceReference,
} from "@paperforge/shared";
import {
  admittedReferenceValidator,
  prepareEvidence,
  resolveInstructionalContext,
  uniqueEvidenceReferences,
  type InstructionalSourceReader,
} from "../../services/ai/evidence.js";
import {
  createExamLeafRegenerationTask,
  MAX_EXAM_DRAFT_BYTES,
  readExamRegenerationTarget,
  type ExamLeafRegenerationAdapter,
} from "../../services/ai/exam-generation-rules.js";
import type { RegenerateExamLeafInput } from "../../services/ai/index.js";
import { questionQuery } from "../../services/ai/question-rewrite.js";
import { createMockExamLeafRegeneration } from "../../services/ai/mock-exam.js";
import {
  checkGenerationCancellation,
  checkGenerationOutputSize,
  invokeGeneration,
} from "../../services/ai/operation.js";
import { ServiceError, type ServiceCallOptions } from "../../services/errors.js";

type RegenerateExamDraftInput = Omit<RegenerateExamLeafInput, "instructionalSources"> & {
  readonly instructionalReferences: readonly SourceReference[];
};

function collectItemReferences(item: ExamQuestionItem): SourceReference[] {
  return item.kind === "group"
    ? [...item.sourceReferences, ...item.children.flatMap(collectItemReferences)]
    : item.sourceReferences;
}

/** Regenerate one question for educator review. This workflow has no assessment write dependency. */
export function createExamDraftRegenerator(
  sources: InstructionalSourceReader,
  generation: ExamLeafRegenerationAdapter = createMockExamLeafRegeneration(),
) {
  return async (
    input: RegenerateExamDraftInput,
    options?: ServiceCallOptions,
  ): Promise<ExamAssessment> => {
    const signal = options?.signal;
    checkGenerationCancellation(signal);
    const { assessment, blueprint, target } = readExamRegenerationTarget(input);
    if (input.instruction !== undefined && typeof input.instruction !== "string") {
      throw new ServiceError("INVALID_INPUT", "The regeneration instruction must be text.");
    }
    const instructionalSources = prepareEvidence(
      resolveInstructionalContext(
        input.instructionalReferences,
        sources,
        blueprint?.structuralSourceReferences,
      ),
      { query: questionQuery(target) + " " + (input.instruction ?? "") },
    );
    const validateReferences = admittedReferenceValidator(instructionalSources);
    const output = await invokeGeneration(
      (adapterOptions) =>
        generation.regenerateExamLeaf(
          createExamLeafRegenerationTask(
            target,
            blueprint,
            instructionalSources,
            input.instruction,
          ),
          adapterOptions,
        ),
      signal,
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
    // Canonical assessments do not tag aggregate versus assessment-level citations.
    const updated = ExamAssessmentSchema.safeParse({
      ...revised.assessment,
      sourceReferences: uniqueEvidenceReferences([
        ...revised.assessment.sourceReferences,
        ...revised.assessment.sections.flatMap((section) =>
          section.items.flatMap(collectItemReferences),
        ),
      ]),
    });
    if (!updated.success) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "The revised examination failed canonical validation.",
      );
    }
    checkGenerationOutputSize(updated.data, MAX_EXAM_DRAFT_BYTES, "The revised exam");
    checkGenerationCancellation(signal);
    return updated.data;
  };
}
