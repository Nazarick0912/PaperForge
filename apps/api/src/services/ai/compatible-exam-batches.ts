import { randomUUID } from "node:crypto";
import {
  ExamBlueprintSchema,
  type ExamAssessment,
  type ExamBlueprint,
  type ExamBlueprintItem,
  type ExamBlueprintSubItem,
  type SourceReference,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import { generateAssessmentWithRepair } from "./assessment-repair.js";
import { evidencePassages, prepareEvidence, uniqueEvidenceReferences } from "./evidence.js";
import { GEMINI_EXAM_PROMPT_VERSION, buildGeminiExamPrompt } from "./gemini-exam-prompt.js";
import {
  assembleExamAssessment,
  buildGeminiExamResponseSchema,
  parseExamResponseLeaves,
  type ValidatedExamLeaf,
} from "./gemini-exam-response.js";
import { codeInstruction } from "./generated-content.js";
import type { GenerateExamInput } from "./index.js";
import { checkGenerationCancellation, textExcerpt } from "./operation.js";
import { describePassage, questionTargets, type EvidencePassage } from "./passage-packing.js";
import { StructuredModelError, type StructuredModelClient } from "./structured-model.js";

export const COMPATIBLE_EXAM_LIMITS = Object.freeze({
  leaves: 64,
  sections: 16,
  nodes: 200,
});

/**
 * Bounded batch thresholds for OpenAI-compatible exam generation.
 * Keeps each completion well inside provider output-token limits and gateway idle timeouts
 * while keeping small exams on a single call and keeping top-level main questions intact.
 */
export const COMPATIBLE_EXAM_BATCH_MAX_LEAVES = 8;
export const COMPATIBLE_EXAM_BATCH_MAX_MARKS = 3_500;

interface PromptLeaf {
  readonly kind: "question";
  readonly slot: string;
  readonly marksHundredths: number;
  readonly answerWords: number;
  readonly cognitiveLevel?: string | undefined;
  readonly difficulty?: string | undefined;
}

type PromptNode = { readonly kind: "group"; readonly children: PromptNode[] } | PromptLeaf;

interface BatchSectionSlice {
  readonly sectionIndex: number;
  readonly answeringPolicy: ExamBlueprint["sections"][number]["answeringPolicy"];
  readonly difficultyPreference?: ExamBlueprint["sections"][number]["targetDifficulty"];
  readonly items: PromptNode[];
}

export interface CompatibleExamBatch {
  readonly batchIndex: number;
  readonly sections: BatchSectionSlice[];
  readonly slots: Map<string, string>;
  readonly slotMarksById: Map<string, number>;
  readonly leafCount: number;
  readonly marksHundredths: number;
  /** Non-empty when this batch continues a single oversized top-level group split across batches. */
  readonly continuedGroupId?: string;
  /** Group IDs whose lead leaf belongs to this batch (used to carry scenario context to continuations). */
  readonly startedSplitGroupIds: readonly string[];
}

export interface PlannedCompatibleExam {
  readonly blueprint: ExamBlueprint;
  readonly totalLeaves: number;
  readonly totalMarksHundredths: number;
  readonly batches: readonly CompatibleExamBatch[];
}

interface HierarchyUnit {
  readonly sectionIndex: number;
  readonly answeringPolicy: ExamBlueprint["sections"][number]["answeringPolicy"];
  readonly difficultyPreference?: ExamBlueprint["sections"][number]["targetDifficulty"];
  readonly node: PromptNode;
  readonly slots: [string, string][];
  readonly slotMarks: [string, number][];
  readonly marksHundredths: number;
  readonly splitGroupId?: string;
  readonly isSplitGroupContinuation?: boolean;
  readonly isSplitGroupStart?: boolean;
}

function answerWords(marksHundredths: number) {
  return Math.min(600, Math.max(20, Math.round(marksHundredths / 10)));
}

function countSubItemLeaves(node: ExamBlueprintSubItem): number {
  return node.kind === "question" ? 1 : node.children.length;
}

function countItemLeaves(node: ExamBlueprintItem): number {
  return node.kind === "question"
    ? 1
    : node.children.reduce((sum, child) => sum + countSubItemLeaves(child), 0);
}

/**
 * Validates the blueprint against OpenAI-compatible limits and plans bounded hierarchy-aligned
 * generation batches. Small exams (<= 8 leaves and <= 35 marks, or a single top-level item with
 * <= 8 leaves) always stay in one batch.
 */
export function planCompatibleExamBatches(
  rawBlueprint: unknown,
  options: {
    readonly maxLeavesPerBatch?: number;
    readonly maxMarksPerBatch?: number;
  } = {},
): PlannedCompatibleExam {
  const parsed = ExamBlueprintSchema.safeParse(rawBlueprint);
  if (!parsed.success) {
    throw new ServiceError("INVALID_INPUT", "Supply a valid confirmed examination blueprint.");
  }
  const blueprint = parsed.data;
  const maxLeaves = options.maxLeavesPerBatch ?? COMPATIBLE_EXAM_BATCH_MAX_LEAVES;
  const maxMarks = options.maxMarksPerBatch ?? COMPATIBLE_EXAM_BATCH_MAX_MARKS;

  if (blueprint.sections.length > COMPATIBLE_EXAM_LIMITS.sections) {
    throw new ServiceError(
      "INVALID_INPUT",
      "The examination blueprint exceeds the model section limit.",
    );
  }

  let nodeCount = 0;
  let leafCounter = 0;
  let totalMarksHundredths = 0;

  function allocateLeaf(leaf: Extract<ExamBlueprintSubItem, { kind: "question" }>): {
    node: PromptLeaf;
    slot: [string, string];
    marks: [string, number];
  } {
    nodeCount += 1;
    if (nodeCount > COMPATIBLE_EXAM_LIMITS.nodes || leafCounter >= COMPATIBLE_EXAM_LIMITS.leaves) {
      throw new ServiceError(
        "INVALID_INPUT",
        "The examination blueprint exceeds the model complexity limit.",
      );
    }
    leafCounter += 1;
    totalMarksHundredths += leaf.marksHundredths;
    const alias = `q${leafCounter}`;
    return {
      node: {
        kind: "question",
        slot: alias,
        marksHundredths: leaf.marksHundredths,
        answerWords: answerWords(leaf.marksHundredths),
        cognitiveLevel: leaf.cognitiveLevel,
        difficulty: leaf.difficulty,
      },
      slot: [alias, leaf.id],
      marks: [leaf.id, leaf.marksHundredths],
    };
  }

  function describeNode(node: ExamBlueprintItem): {
    promptNode: PromptNode;
    slots: [string, string][];
    slotMarks: [string, number][];
    marksHundredths: number;
  } {
    if (node.kind === "question") {
      const built = allocateLeaf(node);
      return {
        promptNode: built.node,
        slots: [built.slot],
        slotMarks: [built.marks],
        marksHundredths: node.marksHundredths,
      };
    }
    nodeCount += 1;
    if (nodeCount > COMPATIBLE_EXAM_LIMITS.nodes) {
      throw new ServiceError(
        "INVALID_INPUT",
        "The examination blueprint exceeds the model complexity limit.",
      );
    }
    const children: PromptNode[] = [];
    const slots: [string, string][] = [];
    const slotMarks: [string, number][] = [];
    let marksHundredths = 0;
    for (const child of node.children) {
      const built = describeNode(child);
      children.push(built.promptNode);
      slots.push(...built.slots);
      slotMarks.push(...built.slotMarks);
      marksHundredths += built.marksHundredths;
    }
    return {
      promptNode: { kind: "group", children },
      slots,
      slotMarks,
      marksHundredths,
    };
  }

  // First build hierarchy units while validating all node and leaf counts in exact traversal order.
  const units: HierarchyUnit[] = [];
  for (let sectionIndex = 0; sectionIndex < blueprint.sections.length; sectionIndex += 1) {
    const section = blueprint.sections[sectionIndex]!;
    for (const item of section.items) {
      const leafCount = countItemLeaves(item);
      if (item.kind === "question" || leafCount <= maxLeaves) {
        const built = describeNode(item);
        units.push({
          sectionIndex,
          answeringPolicy: section.answeringPolicy,
          difficultyPreference: section.targetDifficulty,
          node: built.promptNode,
          slots: built.slots,
          slotMarks: built.slotMarks,
          marksHundredths: built.marksHundredths,
        });
        continue;
      }

      // Single oversized top-level group (> maxLeaves): count group node, then chunk by child boundaries.
      nodeCount += 1;
      if (nodeCount > COMPATIBLE_EXAM_LIMITS.nodes) {
        throw new ServiceError(
          "INVALID_INPUT",
          "The examination blueprint exceeds the model complexity limit.",
        );
      }

      const childUnits: {
        promptNode: PromptNode;
        slots: [string, string][];
        slotMarks: [string, number][];
        marksHundredths: number;
      }[] = [];

      for (const child of item.children) {
        if (child.kind === "question" || child.children.length <= maxLeaves) {
          childUnits.push(describeNode(child));
        } else {
          // Oversized nested sub-group (> maxLeaves): chunk its leaves cleanly.
          nodeCount += 1;
          if (nodeCount > COMPATIBLE_EXAM_LIMITS.nodes) {
            throw new ServiceError(
              "INVALID_INPUT",
              "The examination blueprint exceeds the model complexity limit.",
            );
          }
          for (let offset = 0; offset < child.children.length; offset += maxLeaves) {
            const slice = child.children.slice(offset, offset + maxLeaves);
            const builtLeaves = slice.map(allocateLeaf);
            childUnits.push({
              promptNode: { kind: "group", children: builtLeaves.map((entry) => entry.node) },
              slots: builtLeaves.map((entry) => entry.slot),
              slotMarks: builtLeaves.map((entry) => entry.marks),
              marksHundredths: slice.reduce((sum, leaf) => sum + leaf.marksHundredths, 0),
            });
          }
        }
      }

      // Pack childUnits of this oversized top-level group into consecutive group chunks.
      let chunkChildren: PromptNode[] = [];
      let chunkSlots: [string, string][] = [];
      let chunkMarks: [string, number][] = [];
      let chunkTotalMarks = 0;
      let chunkIndex = 0;

      const flushChunk = () => {
        if (chunkChildren.length === 0) return;
        units.push({
          sectionIndex,
          answeringPolicy: section.answeringPolicy,
          difficultyPreference: section.targetDifficulty,
          node: { kind: "group", children: chunkChildren },
          slots: chunkSlots,
          slotMarks: chunkMarks,
          marksHundredths: chunkTotalMarks,
          splitGroupId: item.id,
          isSplitGroupStart: chunkIndex === 0,
          isSplitGroupContinuation: chunkIndex > 0,
        });
        chunkChildren = [];
        chunkSlots = [];
        chunkMarks = [];
        chunkTotalMarks = 0;
        chunkIndex += 1;
      };

      for (const childUnit of childUnits) {
        const wouldExceedLeaves = chunkSlots.length + childUnit.slots.length > maxLeaves;
        const wouldExceedMarks =
          chunkSlots.length > 0 && chunkTotalMarks + childUnit.marksHundredths > maxMarks;
        if (chunkChildren.length > 0 && (wouldExceedLeaves || wouldExceedMarks)) {
          flushChunk();
        }
        chunkChildren.push(childUnit.promptNode);
        chunkSlots.push(...childUnit.slots);
        chunkMarks.push(...childUnit.slotMarks);
        chunkTotalMarks += childUnit.marksHundredths;
      }
      flushChunk();
    }
  }

  // Pack hierarchy units into bounded batches.
  const batches: CompatibleExamBatch[] = [];
  let currentUnits: HierarchyUnit[] = [];
  let currentLeaves = 0;
  let currentMarks = 0;

  const finalizeBatch = () => {
    if (currentUnits.length === 0) return;
    const sectionMap = new Map<number, BatchSectionSlice>();
    const slots = new Map<string, string>();
    const slotMarksById = new Map<string, number>();
    const startedSplitGroupIds: string[] = [];
    let continuedGroupId: string | undefined;

    for (const unit of currentUnits) {
      let slice = sectionMap.get(unit.sectionIndex);
      if (!slice) {
        slice = {
          sectionIndex: unit.sectionIndex,
          answeringPolicy: unit.answeringPolicy,
          ...(unit.difficultyPreference !== undefined
            ? { difficultyPreference: unit.difficultyPreference }
            : {}),
          items: [],
        };
        sectionMap.set(unit.sectionIndex, slice);
      }
      slice.items.push(unit.node);
      for (const [alias, id] of unit.slots) slots.set(alias, id);
      for (const [id, marks] of unit.slotMarks) slotMarksById.set(id, marks);
      if (unit.isSplitGroupStart && unit.splitGroupId) {
        startedSplitGroupIds.push(unit.splitGroupId);
      }
      if (unit.isSplitGroupContinuation && unit.splitGroupId) {
        continuedGroupId = unit.splitGroupId;
      }
    }

    batches.push({
      batchIndex: batches.length,
      sections: [...sectionMap.values()],
      slots,
      slotMarksById,
      leafCount: currentLeaves,
      marksHundredths: currentMarks,
      ...(continuedGroupId !== undefined ? { continuedGroupId } : {}),
      startedSplitGroupIds,
    });
    currentUnits = [];
    currentLeaves = 0;
    currentMarks = 0;
  };

  for (const unit of units) {
    const unitLeaves = unit.slots.length;
    const forceOwnBatch =
      Boolean(unit.isSplitGroupContinuation) ||
      Boolean(unit.isSplitGroupStart) ||
      (currentUnits.length > 0 &&
        (currentLeaves + unitLeaves > maxLeaves ||
          currentMarks + unit.marksHundredths > maxMarks ||
          Boolean(currentUnits.at(-1)?.splitGroupId)));
    if (currentUnits.length > 0 && forceOwnBatch) {
      finalizeBatch();
    }
    currentUnits.push(unit);
    currentLeaves += unitLeaves;
    currentMarks += unit.marksHundredths;
  }
  finalizeBatch();

  return {
    blueprint,
    totalLeaves: leafCounter,
    totalMarksHundredths,
    batches,
  };
}

/**
 * Distributes paper-wide per-source question targets cleanly across batches so that every
 * batch's targets sum to its leaf count and the per-source sums across all batches equal the
 * overall paper targets.
 */
export function allocateBatchSourceTargets(
  paperTargets: readonly { readonly source: number; readonly questions: number }[],
  batchLeafCounts: readonly number[],
): { source: number; questions: number }[][] {
  const remaining = paperTargets.map((target) => ({ ...target }));
  let cursor = 0;
  return batchLeafCounts.map((leafCount) => {
    const allocated = new Map<number, number>();
    let needed = leafCount;
    let safety = 0;
    while (needed > 0 && remaining.length > 0 && safety < remaining.length * (leafCount + 1)) {
      safety += 1;
      const entry = remaining[cursor % remaining.length]!;
      cursor = (cursor + 1) % remaining.length;
      if (entry.questions <= 0) continue;
      entry.questions -= 1;
      needed -= 1;
      allocated.set(entry.source, (allocated.get(entry.source) ?? 0) + 1);
    }
    return paperTargets
      .map((target) => ({ source: target.source, questions: allocated.get(target.source) ?? 0 }))
      .filter((entry) => entry.questions > 0);
  });
}

function missedBatchSources(
  passages: readonly EvidencePassage[],
  batchTargets: readonly { readonly source: number; readonly questions: number }[],
  leafCount: number,
  refs: readonly SourceReference[],
): number[] {
  if (batchTargets.length > leafCount) return [];
  const citedDocIds = new Set(refs.map((ref) => ref.documentId.toLowerCase()));
  return batchTargets
    .filter(({ source }) => {
      const firstPassage = passages.find((passage) => passage.source === source);
      const docId = firstPassage?.references[0]?.documentId.toLowerCase();
      return docId !== undefined && !citedDocIds.has(docId);
    })
    .map((target) => target.source);
}

interface PriorQuestionSummary {
  readonly slot: string;
  readonly topic: string;
  readonly citations: readonly string[];
}

export async function generateCompatibleExamInBatches(
  input: GenerateExamInput,
  model: Pick<StructuredModelClient, "generate">,
  options: {
    readonly sharedMs: number;
    readonly perBatchTimeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly allocateId?: () => string;
  },
): Promise<ExamAssessment> {
  checkGenerationCancellation(options.signal);
  const allocateId = options.allocateId ?? randomUUID;
  const planned = planCompatibleExamBatches(input?.blueprint);
  const deadline = performance.now() + options.sharedMs;

  // Single-batch fast path: preserves exact single-call prompt and deadline behavior for small exams.
  if (planned.batches.length === 1) {
    const plan = buildGeminiExamPrompt(input, COMPATIBLE_EXAM_LIMITS);
    return generateAssessmentWithRepair({
      kind: "exam",
      generate: (repair) =>
        model.generate({
          schemaName: "exam",
          systemInstruction: plan.systemInstruction + "\n" + codeInstruction + repair,
          userText: plan.contents,
          jsonSchema: buildGeminiExamResponseSchema(),
          maxTextBytes: 256 * 1024,
          remainingMs: deadline - performance.now(),
          signal: options.signal,
        }),
      convert: ({ text }) => {
        const bySlotId = parseExamResponseLeaves(
          text,
          plan.slots,
          plan.references,
          planned.batches[0]!.slotMarksById,
        );
        return assembleExamAssessment(plan.blueprint, bySlotId, allocateId);
      },
      missedSources: (exam) =>
        missedBatchSources(
          plan.passages,
          questionTargets(plan.passages, plan.slots.size),
          plan.slots.size,
          exam.sourceReferences,
        ),
      signal: options.signal,
    });
  }

  // Multi-batch hierarchy-aligned path: prepare admitted evidence once and share across batches.
  const context = prepareEvidence(input.instructionalSources, {
    structuralReferences: planned.blueprint.structuralSourceReferences,
  });
  const references = new Map<string, SourceReference[]>();
  const passages = evidencePassages(context);
  const evidence = passages.map((passage, index) => {
    const id = `e${index + 1}`;
    references.set(id, passage.references);
    return { id, ...describePassage(passage) };
  });

  // Reuse base system instructions from buildGeminiExamPrompt without duplicating prompt prose.
  const baseSystemInstruction = buildGeminiExamPrompt(
    {
      blueprint: {
        ...planned.blueprint,
        sections: [
          {
            id: planned.blueprint.sections[0]!.id,
            title: planned.blueprint.sections[0]!.title,
            answeringPolicy: { mode: "all" },
            items: [{ id: randomUUID(), kind: "question", marksHundredths: 100 }],
          },
        ],
      },
      instructionalSources: context,
    },
    COMPATIBLE_EXAM_LIMITS,
  ).systemInstruction;

  const paperTargets = questionTargets(passages, planned.totalLeaves);
  const batchTargetsList = allocateBatchSourceTargets(
    paperTargets,
    planned.batches.map((batch) => batch.leafCount),
  );
  const responseSchema = buildGeminiExamResponseSchema();

  const mergedLeaves = new Map<string, ValidatedExamLeaf>();
  const priorQuestions: PriorQuestionSummary[] = [];
  const splitGroupLeads = new Map<string, { readonly slot: string; readonly question: string }>();

  for (let i = 0; i < planned.batches.length; i += 1) {
    checkGenerationCancellation(options.signal);
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) {
      throw new StructuredModelError("timeout");
    }

    const batch = planned.batches[i]!;
    const batchTargets = batchTargetsList[i]!;
    const continuedGroup = batch.continuedGroupId
      ? splitGroupLeads.get(batch.continuedGroupId)
      : undefined;

    const batchInstruction = [
      baseSystemInstruction,
      codeInstruction,
      `This request generates batch ${i + 1} of ${planned.batches.length} of one examination. Generate only the leaf slots supplied in this batch.`,
      priorQuestions.length > 0
        ? "Keep questions distinct from priorQuestions; test different concepts, scenarios, and passages unless continuing the shared scenario in continuedGroup."
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    const userText = JSON.stringify({
      promptVersion: GEMINI_EXAM_PROMPT_VERSION,
      batch: { index: i + 1, total: planned.batches.length },
      blueprint: {
        difficultyPreference: planned.blueprint.targetDifficulty,
        sections: batch.sections.map((section) => ({
          answeringPolicy: section.answeringPolicy,
          difficultyPreference: section.difficultyPreference,
          items: section.items,
        })),
      },
      sourceTargets: batchTargets,
      ...(continuedGroup !== undefined ? { continuedGroup } : {}),
      ...(priorQuestions.length > 0 ? { priorQuestions } : {}),
      instructionalEvidence: evidence,
    });

    const batchLeaves = await generateAssessmentWithRepair({
      kind: "exam",
      generate: (repair) => {
        const callRemaining = deadline - performance.now();
        if (callRemaining <= 0) {
          throw new StructuredModelError("timeout");
        }
        return model.generate({
          schemaName: "exam",
          systemInstruction: batchInstruction + repair,
          userText,
          jsonSchema: responseSchema,
          maxTextBytes: 256 * 1024,
          remainingMs: callRemaining,
          ...(options.perBatchTimeoutMs !== undefined
            ? { timeoutMs: options.perBatchTimeoutMs }
            : {}),
          signal: options.signal,
        });
      },
      convert: ({ text }) =>
        parseExamResponseLeaves(text, batch.slots, references, batch.slotMarksById),
      missedSources: (parsedBatch) =>
        missedBatchSources(
          passages,
          batchTargets,
          batch.leafCount,
          uniqueEvidenceReferences(
            [...parsedBatch.values()].flatMap((entry) => entry.sourceReferences),
          ),
        ),
      signal: options.signal,
    });

    for (const [slotId, validated] of batchLeaves) {
      mergedLeaves.set(slotId, validated);
      priorQuestions.push({
        slot: validated.slotAlias,
        topic: textExcerpt(validated.leaf.question, 140),
        citations: validated.leaf.citations,
      });
    }

    if (batch.startedSplitGroupIds.length > 0) {
      const firstValidated = [...batchLeaves.values()][0];
      if (firstValidated) {
        for (const groupId of batch.startedSplitGroupIds) {
          splitGroupLeads.set(groupId, {
            slot: firstValidated.slotAlias,
            question: textExcerpt(firstValidated.leaf.question, 320),
          });
        }
      }
    }
  }

  checkGenerationCancellation(options.signal);
  return assembleExamAssessment(planned.blueprint, mergedLeaves, allocateId);
}
