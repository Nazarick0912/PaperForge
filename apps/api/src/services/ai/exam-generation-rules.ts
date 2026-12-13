import {
  ExamAssessmentSchema,
  ExamBlueprintSchema,
  type ExamBlueprint,
  type ExamLeafQuestion,
  type ExamQuestionItem,
} from "@paperforge/shared";
import { ServiceError, type ServiceCallOptions } from "../errors.js";
import type { SourceContext } from "../source-context.js";
import type { RegenerateExamLeafInput } from "./index.js";

export const MAX_EXAM_DRAFT_BYTES = 512 * 1024;

export interface ExamLeafRegenerationTask {
  readonly target: Readonly<
    Pick<
      ExamLeafQuestion,
      "id" | "blueprintSlotId" | "marksHundredths" | "cognitiveLevel" | "difficulty"
    >
  > & {
    readonly markingMode: ExamLeafQuestion["marking"]["mode"];
  };
  readonly instructionalSources: SourceContext;
  readonly instruction?: string;
}

export interface ExamLeafRegenerationAdapter {
  regenerateExamLeaf(
    task: ExamLeafRegenerationTask,
    options?: ServiceCallOptions,
  ): Promise<ExamLeafQuestion>;
}

export function createExamLeafRegenerationTask(
  target: ExamLeafQuestion,
  blueprint: ExamBlueprint | undefined,
  instructionalSources: SourceContext,
  instruction?: string,
): ExamLeafRegenerationTask {
  const slotId = target.blueprintSlotId?.toLowerCase();
  const slot = blueprint?.sections
    .flatMap((section) =>
      section.items.flatMap((item) =>
        item.kind === "question"
          ? [item]
          : item.children.flatMap((child) =>
              child.kind === "question" ? [child] : child.children,
            ),
      ),
    )
    .find((leaf) => leaf.id.toLowerCase() === slotId);
  return {
    target: {
      id: target.id,
      blueprintSlotId: target.blueprintSlotId,
      marksHundredths: target.marksHundredths,
      markingMode: target.marking.mode,
      cognitiveLevel: slot?.cognitiveLevel ?? target.cognitiveLevel,
      difficulty: slot?.difficulty ?? target.difficulty,
    },
    instructionalSources,
    ...(instruction === undefined ? {} : { instruction }),
  };
}

export function readExamRegenerationTarget(
  input: Pick<RegenerateExamLeafInput, "assessment" | "blueprint" | "targetQuestionId">,
) {
  const assessment = ExamAssessmentSchema.safeParse(input?.assessment);
  const blueprint = ExamBlueprintSchema.optional().safeParse(input?.blueprint);
  if (!assessment.success || !blueprint.success || typeof input.targetQuestionId !== "string") {
    throw new ServiceError(
      "INVALID_INPUT",
      "Supply a valid examination, optional blueprint, and target ID.",
    );
  }
  const id = input.targetQuestionId.toLowerCase();
  function find(item: ExamQuestionItem): ExamLeafQuestion | undefined {
    if (item.kind === "question") return item.id.toLowerCase() === id ? item : undefined;
    for (const child of item.children) {
      const leaf = find(child);
      if (leaf) return leaf;
    }
  }
  for (const section of assessment.data.sections) {
    for (const item of section.items) {
      const target = find(item);
      if (target) return { assessment: assessment.data, blueprint: blueprint.data, target };
    }
  }
  throw new ServiceError("INVALID_INPUT", "Select an existing examination leaf question.");
}
