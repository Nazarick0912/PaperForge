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
import { checkAssessmentSize, textParagraphs } from "./operation.js";

const question = z.string().trim().min(1).max(1_200);
const answer = z.string().trim().min(1).max(2_000);
const guidance = z.string().trim().min(1).max(1_200);
function responseSchema(plan: ExamPrompt) {
  return z.strictObject({
    leaves: z
      .array(
        z.strictObject({
          slot: z.string().refine((slot) => plan.slots.has(slot), "Use a supplied slot alias."),
          question,
          modelAnswer: answer,
          markingGuidance: guidance,
          criteria: z
            .array(z.strictObject({ description: guidance, marksHundredths: MarkUnitsSchema }))
            .max(6),
          citations: z
            .array(
              z.string().refine((id) => plan.references.has(id), "Use a supplied evidence alias."),
            )
            .min(1)
            .max(plan.references.size),
        }),
      )
      .min(1)
      .max(plan.slots.size),
  });
}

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

export class ExamCriteriaTotalError extends ServiceError {
  constructor(
    slot: string,
    given: bigint,
    required: number,
    readonly criteriaSlots: ReadonlySet<string>,
  ) {
    super("INVALID_OUTPUT", "The marking criteria do not add up to the confirmed marks.", {
      repairInstruction:
        `Slot ${slot} has criteria totaling ${given} hundredths of a mark. It requires ${required} hundredths. ` +
        "Correct the marks and keep the same marking mode for each slot.",
    });
  }
}

export function convertGeminiExamResponse(
  text: string,
  plan: ExamPrompt,
  allocateId: () => string,
  preserveCriteria?: ReadonlySet<string>,
): ExamAssessment {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ServiceError("INVALID_OUTPUT", "The model returned invalid examination JSON.");
  }
  const payload = responseSchema(plan).safeParse(json);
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

  const criteriaSlots = new Set(
    payload.data.leaves.filter((leaf) => leaf.criteria.length).map((leaf) => leaf.slot),
  );
  if (
    preserveCriteria &&
    (criteriaSlots.size !== preserveCriteria.size ||
      [...criteriaSlots].some((slot) => !preserveCriteria.has(slot)))
  ) {
    throw new ServiceError("INVALID_OUTPUT", "The AI changed the marking mode.");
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
          );
        }
        admitted.add(citation);
        return reference;
      }),
    );
    references.push(...sourceReferences);
    const modelAnswer = textParagraphs(leaf.modelAnswer);
    const guidance = textParagraphs(leaf.markingGuidance);
    const marking: ExamLeafQuestion["marking"] =
      leaf.criteria.length === 0
        ? { mode: "descriptive", modelAnswer, guidance }
        : {
            mode: "criteria",
            modelAnswer,
            notes: guidance,
            criteria: leaf.criteria.map((criterion) => ({
              id: allocateId(),
              description: textParagraphs(criterion.description),
              marksHundredths: criterion.marksHundredths,
            })),
          };
    if (marking.mode === "criteria") {
      const total = marking.criteria.reduce((sum, item) => sum + BigInt(item.marksHundredths), 0n);
      if (total !== BigInt(slot.marksHundredths)) {
        throw new ExamCriteriaTotalError(leaf.slot, total, slot.marksHundredths, criteriaSlots);
      }
    }
    return {
      kind: "question",
      id: allocateId(),
      blueprintSlotId: slot.id,
      marksHundredths: slot.marksHundredths,
      ...(slot.cognitiveLevel === undefined ? {} : { cognitiveLevel: slot.cognitiveLevel }),
      ...(slot.difficulty === undefined ? {} : { difficulty: slot.difficulty }),
      prompt: textParagraphs(leaf.question),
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
