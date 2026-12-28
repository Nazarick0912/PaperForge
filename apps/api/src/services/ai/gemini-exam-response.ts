import {
  ExamAssessmentSchema,
  MarkUnitsSchema,
  checkExamBlueprintConformity,
  type ExamAssessment,
  type ExamBlueprint,
  type ExamLeafQuestion,
  type SourceReference,
} from "@paperforge/shared";
import { z } from "zod";
import { ServiceError } from "../errors.js";
import { uniqueEvidenceReferences } from "./evidence.js";
import { buildExamSections } from "./exam-generation-rules.js";
import { type buildGeminiExamPrompt } from "./gemini-exam-prompt.js";
import { generatedContent } from "./generated-content.js";
import { checkAssessmentSize } from "./operation.js";

const note = z.string().trim().min(1, "Text is required.").max(1_200);
// Leave room for a high-mark question with its own scenario, and an answer of about 600 words.
const question = z.string().trim().min(1, "Text is required.").max(4_000);
const answer = z.string().trim().min(1, "Text is required.").max(8_000);
const leafSchema = z.strictObject({
  slot: z.string(),
  question,
  modelAnswer: answer,
  markingGuidance: note,
  criteria: z.array(z.strictObject({ description: note, marksHundredths: MarkUnitsSchema })).max(6),
  citations: z.array(z.string()).min(1),
});
const responseSchema = z.strictObject({
  leaves: z.array(leafSchema).min(1),
});

export type ParsedExamResponseLeaf = z.infer<typeof leafSchema>;

export const GEMINI_EXAM_SCHEMA_VERSION = "exam-leaves-v1";
export const MAX_GEMINI_EXAM_RESPONSE_BYTES = 64 * 1024;

/** Minimal supported Gemini JSON Schema vocabulary. Local validation is stricter. */
export function buildGeminiExamResponseSchema() {
  const text = { type: "string" };
  return {
    type: "object",
    additionalProperties: false,
    required: ["leaves"],
    properties: {
      leaves: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["slot", "question", "modelAnswer", "markingGuidance", "criteria", "citations"],
          properties: {
            slot: text,
            question: text,
            modelAnswer: text,
            markingGuidance: text,
            criteria: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["description", "marksHundredths"],
                properties: { description: text, marksHundredths: { type: "integer", minimum: 1 } },
              },
            },
            citations: { type: "array", items: text },
          },
        },
      },
    },
  };
}

export interface ValidatedExamLeaf {
  readonly slotAlias: string;
  readonly slotId: string;
  readonly leaf: ParsedExamResponseLeaf;
  readonly sourceReferences: SourceReference[];
}

/**
 * Parses and validates one response payload against an expected subset (or full set) of
 * blueprint leaf slots, verifying schema shape, slot coverage, citations, and exact BigInt
 * criteria mark totals.
 */
export function parseExamResponseLeaves(
  text: string,
  expectedSlots: ReadonlyMap<string, string>,
  references: ReadonlyMap<string, SourceReference[]>,
  slotMarksById: ReadonlyMap<string, number>,
): Map<string, ValidatedExamLeaf> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ServiceError("INVALID_OUTPUT", "The model returned invalid examination JSON.");
  }
  const payload = responseSchema.safeParse(json);
  if (!payload.success) {
    const [issue] = payload.error.issues;
    const detail = issue?.code === "unrecognized_keys" ? "Remove extra fields." : issue?.message;
    throw new ServiceError(
      "INVALID_OUTPUT",
      "The model returned examination content outside the response schema.",
      {
        repairInstruction:
          `The answer failed schema validation at ${issue?.path.join(".") || "the root object"}. ${detail ?? ""}`.trimEnd(),
      },
    );
  }
  const bySlotId = new Map<string, ValidatedExamLeaf>();
  for (const leaf of payload.data.leaves) {
    const slotId = expectedSlots.get(leaf.slot);
    if (slotId === undefined || bySlotId.has(slotId)) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "The model returned an unknown or repeated examination slot.",
        {
          repairInstruction:
            slotId !== undefined
              ? `Slot ${leaf.slot} is repeated.`
              : /^q[1-9]\d{0,3}$/u.test(leaf.slot)
                ? `Slot ${leaf.slot} is unknown. Use a supplied slot.`
                : "Use a supplied slot. The response has an unknown slot.",
        },
      );
    }
    const admitted = new Set<string>();
    const sourceReferences = uniqueEvidenceReferences(
      leaf.citations.flatMap((citation) => {
        const reference = references.get(citation);
        if (!reference || admitted.has(citation)) {
          throw new ServiceError(
            "INVALID_OUTPUT",
            "The model returned an unknown or repeated evidence citation.",
            {
              repairInstruction: reference
                ? `Slot ${leaf.slot} repeats evidence alias ${citation}.`
                : `Slot ${leaf.slot} cites unknown evidence${/^e[1-9]\d{0,3}$/u.test(citation) ? ` alias ${citation}` : ""}.`,
            },
          );
        }
        admitted.add(citation);
        return reference;
      }),
    );
    const expectedMarks = slotMarksById.get(slotId);
    if (expectedMarks !== undefined && leaf.criteria.length > 0) {
      const total = leaf.criteria.reduce((sum, item) => sum + BigInt(item.marksHundredths), 0n);
      if (total !== BigInt(expectedMarks)) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The marking criteria do not add up to the confirmed marks.",
          {
            repairInstruction: `Slot ${leaf.slot} has criteria totaling ${total} hundredths of a mark. It requires ${expectedMarks} hundredths. Correct the marks.`,
          },
        );
      }
    }
    bySlotId.set(slotId, { slotAlias: leaf.slot, slotId, leaf, sourceReferences });
  }
  if (bySlotId.size !== expectedSlots.size) {
    const missing = [...expectedSlots]
      .filter(([, id]) => !bySlotId.has(id))
      .map(([alias]) => alias);
    throw new ServiceError("INVALID_OUTPUT", "The model omitted a required examination leaf.", {
      repairInstruction: `Include the missing examination slots: ${missing.join(", ")}.`,
    });
  }
  return bySlotId;
}

/** Assembles and canonically validates one full `ExamAssessment` from validated leaf payloads. */
export function assembleExamAssessment(
  blueprint: ExamBlueprint,
  bySlotId: ReadonlyMap<string, ValidatedExamLeaf>,
  allocateId: () => string,
): ExamAssessment {
  const id = allocateId();
  const references: SourceReference[] = [];
  const sections = buildExamSections(blueprint, allocateId, (slot) => {
    const entry = bySlotId.get(slot.id);
    if (!entry) {
      throw new ServiceError("INVALID_OUTPUT", "The model omitted a required examination leaf.");
    }
    const { leaf, sourceReferences } = entry;
    references.push(...sourceReferences);
    const modelAnswer = generatedContent(leaf.modelAnswer);
    const guidance = generatedContent(leaf.markingGuidance);
    const marking: ExamLeafQuestion["marking"] =
      leaf.criteria.length === 0
        ? { mode: "descriptive", modelAnswer, guidance }
        : {
            mode: "criteria",
            modelAnswer,
            notes: guidance,
            criteria: leaf.criteria.map((criterion) => ({
              id: allocateId(),
              description: generatedContent(criterion.description),
              marksHundredths: criterion.marksHundredths,
            })),
          };
    return {
      kind: "question",
      id: allocateId(),
      blueprintSlotId: slot.id,
      marksHundredths: slot.marksHundredths,
      ...(slot.cognitiveLevel === undefined ? {} : { cognitiveLevel: slot.cognitiveLevel }),
      ...(slot.difficulty === undefined ? {} : { difficulty: slot.difficulty }),
      prompt: generatedContent(leaf.question),
      marking,
      sourceReferences,
    };
  });
  const exam = ExamAssessmentSchema.safeParse({
    kind: "exam",
    id,
    title: blueprint.title,
    blueprintId: blueprint.id,
    sourceReferences: uniqueEvidenceReferences(references),
    sections,
  });
  if (!exam.success || !checkExamBlueprintConformity(exam.data, blueprint).conforms) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "The generated examination failed validation against the blueprint or exam format.",
    );
  }
  checkAssessmentSize(exam.data, "The generated exam");
  return exam.data;
}

function collectBlueprintLeafMarks(blueprint: ExamBlueprint): Map<string, number> {
  const marks = new Map<string, number>();
  for (const section of blueprint.sections) {
    for (const item of section.items) {
      if (item.kind === "question") {
        marks.set(item.id, item.marksHundredths);
      } else {
        for (const child of item.children) {
          if (child.kind === "question") {
            marks.set(child.id, child.marksHundredths);
          } else {
            for (const leaf of child.children) {
              marks.set(leaf.id, leaf.marksHundredths);
            }
          }
        }
      }
    }
  }
  return marks;
}

type ExamPrompt = ReturnType<typeof buildGeminiExamPrompt>;

export function convertGeminiExamResponse(
  text: string,
  plan: ExamPrompt,
  allocateId: () => string,
): ExamAssessment {
  const bySlotId = parseExamResponseLeaves(
    text,
    plan.slots,
    plan.references,
    collectBlueprintLeafMarks(plan.blueprint),
  );
  return assembleExamAssessment(plan.blueprint, bySlotId, allocateId);
}
