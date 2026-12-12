import {
  ExamAssessmentSchema,
  ExamBlueprintSchema,
  type ExamLeafQuestion,
  type ExamQuestionItem,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import type { RegenerateExamLeafInput } from "./index.js";

export const MAX_EXAM_DRAFT_BYTES = 512 * 1024;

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
