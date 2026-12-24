import {
  ExamAssessmentSchema,
  MarkUnitsSchema,
  checkExamBlueprintConformity,
  type ExamAssessment,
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
const responseSchema = z.strictObject({
  leaves: z
    .array(
      z.strictObject({
        slot: z.string(),
        question,
        modelAnswer: answer,
        markingGuidance: note,
        criteria: z
          .array(z.strictObject({ description: note, marksHundredths: MarkUnitsSchema }))
          .max(6),
        citations: z.array(z.string()).min(1),
      }),
    )
    .min(1),
});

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

type ExamPrompt = ReturnType<typeof buildGeminiExamPrompt>;

export function convertGeminiExamResponse(
  text: string,
  plan: ExamPrompt,
  allocateId: () => string,
): ExamAssessment {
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
  const bySlotId = new Map<string, (typeof payload.data.leaves)[number]>();
  for (const leaf of payload.data.leaves) {
    const slotId = plan.slots.get(leaf.slot);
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
    bySlotId.set(slotId, leaf);
  }
  if (bySlotId.size !== plan.slots.size) {
    const missing = [...plan.slots].filter(([, id]) => !bySlotId.has(id)).map(([alias]) => alias);
    throw new ServiceError("INVALID_OUTPUT", "The model omitted a required examination leaf.", {
      repairInstruction: `Include the missing examination slots: ${missing.join(", ")}.`,
    });
  }

  const id = allocateId();
  const references: SourceReference[] = [];
  const sections = buildExamSections(plan.blueprint, allocateId, (slot) => {
    const leaf = bySlotId.get(slot.id)!;
    const admitted = new Set<string>();
    const sourceReferences = uniqueEvidenceReferences(
      leaf.citations.flatMap((citation) => {
        const reference = plan.references.get(citation);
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
    if (marking.mode === "criteria") {
      const total = marking.criteria.reduce((sum, item) => sum + BigInt(item.marksHundredths), 0n);
      if (total !== BigInt(slot.marksHundredths)) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The marking criteria do not add up to the confirmed marks.",
          {
            repairInstruction: `Slot ${leaf.slot} has criteria totaling ${total} hundredths of a mark. It requires ${slot.marksHundredths} hundredths. Correct the marks.`,
          },
        );
      }
    }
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
    title: plan.blueprint.title,
    blueprintId: plan.blueprint.id,
    sourceReferences: uniqueEvidenceReferences(references),
    sections,
  });
  if (!exam.success || !checkExamBlueprintConformity(exam.data, plan.blueprint).conforms) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "The generated examination failed validation against the blueprint or exam format.",
    );
  }
  checkAssessmentSize(exam.data, "The generated exam");
  return exam.data;
}
