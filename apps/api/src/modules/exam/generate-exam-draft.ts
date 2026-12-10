import {
  ExamAssessmentSchema,
  ExamBlueprintSchema,
  SourceReferenceListSchema,
  checkExamBlueprintConformity,
  type ExamAssessment,
  type ExamBlueprint,
  type ExamQuestionItem,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";
import {
  AssessmentAlreadyExistsError,
  type createRepositories,
} from "../../infrastructure/database/repositories.js";
import { prepareNativeTextContext } from "../../services/ai/evidence.js";
import type { ExamGenerationService } from "../../services/ai/index.js";
import { createMockExamGeneration } from "../../services/ai/mock-exam.js";
import { ServiceError, type ServiceCallOptions } from "../../services/errors.js";
import { resolveSourceContext } from "../../services/source-context.js";

const MAX_EXAM_DRAFT_BYTES = 512 * 1024;

type Repositories = ReturnType<typeof createRepositories>;
type ExamDraftRepositories = {
  readonly sources: Pick<Repositories["sources"], "get">;
  readonly assessments: Pick<Repositories["assessments"], "create">;
};

interface GenerateExamDraftInput {
  readonly blueprint: ExamBlueprint;
  readonly instructionalReferences: readonly SourceReference[];
}

function checkCancellation(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ServiceError("CANCELLED", "Examination generation was cancelled.");
  }
}

type AdmittedSources = ReadonlyMap<
  string,
  { readonly wholeDocument: boolean; readonly segments: ReadonlySet<string> }
>;

function validateReferences(references: readonly SourceReference[], admitted: AdmittedSources) {
  for (const reference of references) {
    const source = admitted.get(reference.documentId.toLowerCase());
    const permitted =
      reference.segmentId === undefined
        ? source?.wholeDocument
        : source?.segments.has(reference.segmentId.toLowerCase());
    if (!permitted) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "The exam cites evidence outside the admitted selection.",
      );
    }
  }
}

function validateItemReferences(item: ExamQuestionItem, admitted: AdmittedSources): void {
  validateReferences(item.sourceReferences, admitted);
  if (item.kind === "group") {
    for (const child of item.children) {
      validateItemReferences(child, admitted);
    }
  } else if (!item.sourceReferences.some((reference) => reference.segmentId !== undefined)) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Each generated question must cite a selected segment.",
    );
  }
}

function validateDraft(
  output: unknown,
  blueprint: ExamBlueprint,
  admitted: AdmittedSources,
): ExamAssessment {
  const parsed = ExamAssessmentSchema.safeParse(output);
  if (!parsed.success) {
    throw new ServiceError("INVALID_OUTPUT", "The generated exam failed canonical validation.");
  }
  const draft = parsed.data;
  if (Buffer.byteLength(JSON.stringify(draft), "utf8") > MAX_EXAM_DRAFT_BYTES) {
    throw new ServiceError("INVALID_OUTPUT", "The generated exam exceeds the 512 KiB draft limit.");
  }
  if (!checkExamBlueprintConformity(draft, blueprint).conforms) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "The generated exam does not conform to the blueprint.",
    );
  }

  // Membership proves citation permission only. An educator must review the draft's content.
  validateReferences(draft.sourceReferences, admitted);
  for (const section of draft.sections) {
    for (const item of section.items) {
      validateItemReferences(item, admitted);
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
    options?: ServiceCallOptions,
  ): Promise<ExamAssessment> {
    const signal = options?.signal;
    checkCancellation(signal);

    try {
      const blueprint = ExamBlueprintSchema.safeParse(input?.blueprint);
      const references = SourceReferenceListSchema.safeParse(input?.instructionalReferences);
      if (!blueprint.success) {
        throw new ServiceError("INVALID_INPUT", "Supply a valid confirmed examination blueprint.");
      }
      if (!references.success || references.data.length === 0) {
        throw new ServiceError(
          "INVALID_INPUT",
          "Supply a nonempty, valid instructional selection.",
        );
      }

      const structuralIds = new Set(
        blueprint.data.structuralSourceReferences.map((reference) =>
          reference.documentId.toLowerCase(),
        ),
      );
      const requestedIds = new Set(
        references.data.map((reference) => reference.documentId.toLowerCase()),
      );
      if ([...requestedIds].some((id) => structuralIds.has(id))) {
        throw new ServiceError(
          "SOURCE_UNUSABLE",
          "Blueprint structural sources cannot ground this draft.",
        );
      }
      const documents: SourceDocument[] = [];
      for (const id of requestedIds) {
        const saved = repositories.sources.get(id);
        if (saved !== undefined) {
          documents.push(saved.document);
        }
      }

      const resolved = resolveSourceContext(references.data, documents);
      if (!resolved.ok) {
        throw new ServiceError(
          "SOURCE_UNUSABLE",
          "The instructional selection could not be resolved.",
        );
      }
      const instructionalSources = prepareNativeTextContext(resolved.context);
      const admitted: AdmittedSources = new Map(
        instructionalSources.sources.map((source) => [
          source.document.id.toLowerCase(),
          {
            wholeDocument: source.selectionScope === "document",
            segments: new Set(source.selectedSegments.map((segment) => segment.id.toLowerCase())),
          },
        ]),
      );

      checkCancellation(signal);
      const output = await generation
        .generateExam({ blueprint: structuredClone(blueprint.data), instructionalSources }, options)
        .catch((cause: unknown) => {
          checkCancellation(signal);
          throw cause;
        });
      checkCancellation(signal);
      const draft = validateDraft(output, blueprint.data, admitted);
      checkCancellation(signal);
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
