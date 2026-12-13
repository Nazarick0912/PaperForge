import { randomUUID } from "node:crypto";
import {
  ExamAssessmentSchema,
  ExamBlueprintSchema,
  ExamLeafQuestionSchema,
  MARK_UNITS_PER_MARK,
  formatMarkUnits,
  type ExamAssessment,
  type ExamBlueprintGroupSlot,
  type ExamBlueprintLeafSlot,
  type ExamBlueprintSubGroupSlot,
  type ExamLeafQuestion,
  type ExamQuestionGroup,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import { nativeTextPassages, prepareNativeTextContext } from "./evidence.js";
import {
  createExamLeafRegenerationTask,
  readExamRegenerationTarget,
  type ExamLeafRegenerationAdapter,
} from "./exam-generation-rules.js";
import type { ExamGenerationService } from "./index.js";
import { checkGenerationCancellation, textParagraphs as paragraphs } from "./operation.js";

/** Offline mock. Equivalent inputs yield the same content with a fixed ID allocator. */
export function createMockExamGeneration(
  allocateId: () => string = randomUUID,
): ExamGenerationService {
  const leafAdapter = createMockExamLeafRegeneration(allocateId);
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
      const context = prepareNativeTextContext(input.instructionalSources, {
        structuralReferences: blueprint.structuralSourceReferences,
      });
      const passages = nativeTextPassages(context);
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
    async regenerateExamLeaf(input, options) {
      checkGenerationCancellation(options?.signal);
      const { blueprint, target } = readExamRegenerationTarget(input);
      const instructionalSources = prepareNativeTextContext(input.instructionalSources, {
        structuralReferences: blueprint?.structuralSourceReferences ?? [],
      });
      return leafAdapter.regenerateExamLeaf(
        createExamLeafRegenerationTask(target, blueprint, instructionalSources, input.instruction),
        options,
      );
    },
  };
}

export function createMockExamLeafRegeneration(
  allocateId: () => string = randomUUID,
): ExamLeafRegenerationAdapter {
  return {
    async regenerateExamLeaf(input, options) {
      checkGenerationCancellation(options?.signal);
      const { target } = input;
      const instruction = input.instruction?.trim().toLowerCase() || "explain";
      if (instruction !== "explain" && instruction !== "summarize" && instruction !== "quote") {
        throw new ServiceError(
          "INVALID_INPUT",
          "Mock regeneration supports explain, summarize, or quote.",
        );
      }
      const [passage] = nativeTextPassages(prepareNativeTextContext(input.instructionalSources));
      if (passage === undefined) {
        throw new ServiceError(
          "SOURCE_UNUSABLE",
          "Select at least one usable native text segment.",
        );
      }
      const sample = passage.text.trimStart();
      const preview = sample.match(/^.{1,64}/su)?.[0] ?? sample;
      const opening = preview.trimEnd() + (preview.length < sample.length ? "…" : "");
      const task = {
        explain: "Explain the main idea of",
        summarize: "Write a short summary of",
        quote: "Quote",
      }[instruction];
      const rubric = {
        explain: "Explain the main idea using details from the cited passage.",
        summarize: "Summarize the cited passage accurately in your own words.",
        quote: "Reproduce the cited passage accurately.",
      }[instruction];
      const question = `[Deterministic mock] ${task} the passage beginning “${opening}”.`;
      const modelAnswer = paragraphs(passage.text);
      const marking: ExamLeafQuestion["marking"] =
        target.markingMode === "descriptive"
          ? { mode: "descriptive", modelAnswer, guidance: paragraphs(rubric) }
          : {
              mode: "criteria",
              modelAnswer,
              criteria: [
                {
                  id: allocateId(),
                  description: paragraphs(rubric),
                  marksHundredths: target.marksHundredths,
                },
              ],
            };
      const output = ExamLeafQuestionSchema.safeParse({
        kind: "question",
        id: target.id,
        blueprintSlotId: target.blueprintSlotId,
        marksHundredths: target.marksHundredths,
        cognitiveLevel: target.cognitiveLevel,
        difficulty: target.difficulty,
        prompt: paragraphs(question),
        marking,
        sourceReferences: [passage.reference],
      });
      if (!output.success) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The deterministic mock produced an invalid exam leaf.",
        );
      }
      return output.data;
    },
  };
}
