import { randomUUID } from "node:crypto";
import {
  ExamAssessmentSchema,
  ExamBlueprintSchema,
  MARK_UNITS_PER_MARK,
  formatMarkUnits,
  type ExamAssessment,
  type ExamBlueprintGroupSlot,
  type ExamBlueprintLeafSlot,
  type ExamBlueprintSubGroupSlot,
  type ExamLeafQuestion,
  type ExamQuestionGroup,
  type PortableContent,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import { prepareNativeTextContext } from "./evidence.js";
import type { ExamGenerationService } from "./index.js";

function paragraphs(...texts: string[]): PortableContent {
  return {
    blocks: texts.map((text) => ({ type: "paragraph", inlines: [{ type: "text", text }] })),
  };
}

/** Offline mock. Equivalent inputs yield the same content with a fixed ID allocator. */
export function createMockExamGeneration(
  allocateId: () => string = randomUUID,
): Pick<ExamGenerationService, "generateExam"> {
  return {
    async generateExam(input, options) {
      if (options?.signal?.aborted) {
        throw new ServiceError("CANCELLED", "Examination generation was cancelled.");
      }
      const parsedBlueprint = ExamBlueprintSchema.safeParse(input.blueprint);
      if (!parsedBlueprint.success) {
        throw new ServiceError("INVALID_INPUT", "Supply a valid confirmed examination blueprint.");
      }
      const blueprint = parsedBlueprint.data;
      const context = prepareNativeTextContext(input.instructionalSources);
      const passages = context.sources.flatMap((source) =>
        source.selectedSegments.map((segment) => ({
          text: segment.text,
          reference: { documentId: source.document.id, segmentId: segment.id },
        })),
      );
      let nextPassage = 0;

      function buildLeaf(slot: ExamBlueprintLeafSlot): ExamLeafQuestion {
        const passage = passages[nextPassage % passages.length];
        nextPassage += 1;
        if (passage === undefined) {
          throw new ServiceError(
            "SOURCE_UNUSABLE",
            "Select at least one usable native text segment.",
          );
        }

        const sample = passage.text.trimStart();
        const preview = sample.match(/^.{1,64}/su)?.[0] ?? sample;
        const opening = preview.trimEnd() + (preview.length < sample.length ? "…" : "");
        const question = `Summarize the key points in the selected passage beginning “${opening}”.`;
        const modelAnswer = paragraphs(passage.text);
        const markLabel = formatMarkUnits(slot.marksHundredths);
        const markUnit = slot.marksHundredths === MARK_UNITS_PER_MARK ? "mark" : "marks";
        const id = allocateId();
        const marking: ExamLeafQuestion["marking"] =
          slot.cognitiveLevel === undefined ||
          slot.cognitiveLevel === "remember" ||
          slot.cognitiveLevel === "understand"
            ? {
                mode: "descriptive",
                modelAnswer,
                guidance: paragraphs(
                  `Award up to ${markLabel} ${markUnit} for accurately summarizing the relevant points in the passage.`,
                ),
              }
            : {
                mode: "criteria",
                modelAnswer,
                criteria: [
                  {
                    id: allocateId(),
                    description: paragraphs(
                      "Accurately summarize the relevant points in the passage.",
                    ),
                    marksHundredths: slot.marksHundredths,
                  },
                ],
              };

        return {
          kind: "question",
          id,
          blueprintSlotId: slot.id,
          marksHundredths: slot.marksHundredths,
          ...(slot.cognitiveLevel === undefined ? {} : { cognitiveLevel: slot.cognitiveLevel }),
          ...(slot.difficulty === undefined ? {} : { difficulty: slot.difficulty }),
          prompt:
            slot.guidance === undefined
              ? paragraphs(question)
              : paragraphs(question, slot.guidance),
          sourceReferences: [passage.reference],
          marking,
        };
      }

      function groupFields(
        slot: ExamBlueprintGroupSlot | ExamBlueprintSubGroupSlot,
      ): Omit<ExamQuestionGroup, "children"> {
        return {
          kind: "group",
          id: allocateId(),
          blueprintSlotId: slot.id,
          ...(slot.guidance === undefined ? {} : { prompt: paragraphs(slot.guidance) }),
          sourceReferences: [],
        };
      }

      const draftId = allocateId();
      const sections: ExamAssessment["sections"] = blueprint.sections.map((section) => ({
        id: allocateId(),
        blueprintSectionId: section.id,
        title: section.title,
        ...(section.instructions === undefined
          ? {}
          : { instructions: paragraphs(section.instructions) }),
        answeringPolicy: section.answeringPolicy,
        items: section.items.map((slot) =>
          slot.kind === "question"
            ? buildLeaf(slot)
            : {
                ...groupFields(slot),
                children: slot.children.map((child) =>
                  child.kind === "question"
                    ? buildLeaf(child)
                    : { ...groupFields(child), children: child.children.map(buildLeaf) },
                ),
              },
        ),
      }));
      const draft: ExamAssessment = {
        id: draftId,
        kind: "exam",
        title: `[Deterministic mock] ${blueprint.title}`,
        blueprintId: blueprint.id,
        sourceReferences: passages.slice(0, nextPassage).map(({ reference }) => reference),
        sections,
      };
      const output = ExamAssessmentSchema.safeParse(draft);
      if (!output.success) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The deterministic mock produced an invalid exam.",
        );
      }
      return output.data;
    },
  };
}
