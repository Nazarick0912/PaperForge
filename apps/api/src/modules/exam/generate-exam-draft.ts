import {
  ExamAssessmentSchema,
  ExamBlueprintSchema,
  checkExamBlueprintConformity,
  type ExamAssessment,
  type ExamBlueprint,
  type ExamQuestionItem,
  type SourceReference,
} from "@paperforge/shared";
import {
  AssessmentAlreadyExistsError,
  type createRepositories,
} from "../../infrastructure/database/repositories.js";
import {
  admittedReferenceValidator,
  prepareEvidence,
  preparePilotEvidence,
  resolveInstructionalContext,
} from "../../services/ai/evidence.js";
import { MAX_EXAM_DRAFT_BYTES } from "../../services/ai/exam-generation-rules.js";
import type { PackOptions } from "../../services/ai/passage-packing.js";
import type { ExamGenerationService } from "../../services/ai/index.js";
import { createMockExamGeneration } from "../../services/ai/mock-exam.js";
import {
  checkGenerationCancellation,
  checkGenerationOutputSize,
  invokeGeneration,
} from "../../services/ai/operation.js";
import { ServiceError, type ServiceCallOptions } from "../../services/errors.js";

type Repositories = ReturnType<typeof createRepositories>;
type ExamDraftRepositories = {
  readonly sources: Pick<Repositories["sources"], "get">;
  readonly assessments: Pick<Repositories["assessments"], "create">;
};

interface GenerateExamDraftInput {
  readonly blueprint: ExamBlueprint;
  readonly transientPlan?: boolean;
  readonly instructionalReferences: readonly SourceReference[];
}

function removePlanLinks(draft: ExamAssessment): void {
  function unlink(item: ExamQuestionItem): void {
    delete item.blueprintSlotId;
    if (item.kind === "group") item.children.forEach(unlink);
  }
  delete draft.blueprintId;
  for (const section of draft.sections) {
    delete section.blueprintSectionId;
    section.items.forEach(unlink);
  }
}

type ValidateReferences = ReturnType<typeof admittedReferenceValidator>;

function validateItemReferences(
  item: ExamQuestionItem,
  validateReferences: ValidateReferences,
): void {
  validateReferences(item.sourceReferences, item.kind === "question");
  if (item.kind === "group") {
    for (const child of item.children) {
      validateItemReferences(child, validateReferences);
    }
  }
}

function validateDraft(
  output: unknown,
  blueprint: ExamBlueprint,
  validateReferences: ValidateReferences,
): ExamAssessment {
  const parsed = ExamAssessmentSchema.safeParse(output);
  if (!parsed.success) {
    throw new ServiceError("INVALID_OUTPUT", "The generated exam failed canonical validation.");
  }
  const draft = parsed.data;
  if (blueprint.presentationProfile) {
    draft.presentationProfile = structuredClone(blueprint.presentationProfile);
  } else {
    delete draft.presentationProfile;
  }
  checkGenerationOutputSize(draft, MAX_EXAM_DRAFT_BYTES, "The generated exam");
  if (!checkExamBlueprintConformity(draft, blueprint).conforms) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "The generated exam does not conform to the blueprint.",
    );
  }

  // Membership proves citation permission only. An educator must review the draft's content.
  validateReferences(draft.sourceReferences);
  for (const section of draft.sections) {
    for (const item of section.items) {
      validateItemReferences(item, validateReferences);
    }
  }
  return draft;
}

/** Compose the production exam draft workflow with local repositories and an offline default. */
export function createExamDraftGenerator(
  repositories: ExamDraftRepositories,
  generation: Pick<ExamGenerationService, "generateExam"> = createMockExamGeneration(),
) {
  return async function generateExamDraft(
    input: GenerateExamDraftInput,
    options?: ServiceCallOptions & Pick<PackOptions, "onCoverage" | "budget"> & { pilot?: boolean },
  ): Promise<ExamAssessment> {
    const signal = options?.signal;
    checkGenerationCancellation(signal);

    try {
      const blueprint = ExamBlueprintSchema.safeParse(input?.blueprint);
      if (!blueprint.success) {
        throw new ServiceError("INVALID_INPUT", "Supply a valid confirmed examination blueprint.");
      }
      const resolvedInstructionalSources = resolveInstructionalContext(
        input.instructionalReferences,
        repositories.sources,
        blueprint.data.structuralSourceReferences,
      );
      const instructionalSources = options?.pilot
        ? preparePilotEvidence(resolvedInstructionalSources)
        : prepareEvidence(resolvedInstructionalSources, {
            budget: options?.budget,
            onCoverage: options?.onCoverage,
            query: blueprint.data.sections
              .flatMap((section) => section.items.map((item) => item.guidance))
              .filter(Boolean)
              .join(" "),
          });
      const validateReferences = admittedReferenceValidator(instructionalSources);
      const output = await invokeGeneration(
        (adapterOptions) =>
          generation.generateExam(
            { blueprint: structuredClone(blueprint.data), instructionalSources },
            adapterOptions,
          ),
        signal,
        "The examination draft could not be generated or saved.",
      );
      const draft = validateDraft(output, blueprint.data, validateReferences);
      // Conformity needs the temporary slot IDs, but only confirmed blueprints can be linked.
      if (input.transientPlan) removePlanLinks(draft);
      checkGenerationCancellation(signal);
      repositories.assessments.create(draft);
      return draft;
    } catch (cause) {
      if (cause instanceof AssessmentAlreadyExistsError) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The generated exam must have a fresh draft identity.",
        );
      }
      if (cause instanceof ServiceError) {
        throw cause;
      }
      throw new ServiceError(
        "INTERNAL_ERROR",
        "The examination draft could not be generated or saved.",
        {
          cause,
        },
      );
    }
  };
}
