import { randomUUID } from "node:crypto";
import {
  QuizAssessmentSchema,
  QuizQuestionSchema,
  checkQuizGenerationConformity,
  type InlineNode,
  type QuizAssessment,
  type QuizGenerationConfig,
  type QuizQuestion,
  type QuizTextMatchingPolicy,
} from "@paperforge/shared";
import { z } from "zod";
import { generatedContent } from "../../services/ai/generated-content.js";
import { uniqueEvidenceReferences } from "../../services/ai/evidence.js";
import {
  checkAssessmentSize,
  checkGenerationOutputSize,
  textExcerpt,
} from "../../services/ai/operation.js";
import { ServiceError } from "../../services/errors.js";
import type { QuizAiPromptPlan } from "./quiz-ai-prompt.js";

export const MAX_QUIZ_AI_RESPONSE_BYTES = 256 * 1024;

const MATCHING_POLICY: QuizTextMatchingPolicy = {
  caseSensitive: false,
  trimWhitespace: true,
};

const nonemptyText = z.string().refine((value) => value.trim().length > 0, "Text is required.");
const shortSlotAlias = /^q[1-9]\d{0,3}$/u;

const acceptedAnswers = z.array(nonemptyText).min(1);

const questionFields = {
  slot: z.string().regex(/^q[1-9][0-9]*$/u),
  explanation: nonemptyText,
  citations: z.array(z.string()).min(1),
};

function optionKey(text: string) {
  const { blocks } = generatedContent(text);
  for (const block of blocks) {
    if (block.type === "codeBlock") continue;
    for (const run of block.inlines) {
      if (run.type === "text") run.text = run.text.trim().replace(/\s+/gu, " ").toLowerCase();
    }
  }
  return JSON.stringify(blocks);
}

const mcqSchema = z
  .strictObject({
    ...questionFields,
    kind: z.literal("mcq"),
    prompt: nonemptyText,
    options: z.array(nonemptyText).min(2),
    correctOptionIndex: z.int().nonnegative(),
  })
  .superRefine((question, ctx) => {
    if (question.correctOptionIndex >= question.options.length) {
      ctx.addIssue({
        code: "custom",
        path: ["correctOptionIndex"],
        message: "The correct option index is outside the option list.",
      });
    }

    const normalized = question.options.map(optionKey);

    if (new Set(normalized).size !== normalized.length) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "Multiple-choice options must be distinct.",
      });
    }
  });

const trueFalseSchema = z.strictObject({
  ...questionFields,
  kind: z.literal("trueFalse"),
  prompt: nonemptyText,
  correctAnswer: z.boolean(),
});

const fillInBlankSchema = z.strictObject({
  ...questionFields,
  kind: z.literal("fillInBlank"),
  context: nonemptyText.optional(),
  blankSentence: z
    .strictObject({
      before: z.string(),
      after: z.string(),
    })
    .refine(
      ({ before, after }) => before.trim().length > 0 || after.trim().length > 0,
      "Text is required.",
    ),
  acceptedAnswers,
});

const shortAnswerSchema = z.strictObject({
  ...questionFields,
  kind: z.literal("shortAnswer"),
  prompt: nonemptyText,
  answer: z.discriminatedUnion("mode", [
    z.strictObject({
      mode: z.literal("exact"),
      acceptedAnswers,
    }),
    z.strictObject({
      mode: z.literal("modelAnswer"),
      modelAnswer: nonemptyText,
      guidance: nonemptyText.optional(),
    }),
  ]),
});

const providerQuestionSchema = z
  .discriminatedUnion("kind", [mcqSchema, trueFalseSchema, fillInBlankSchema, shortAnswerSchema])
  .superRefine((question, ctx) => {
    if (question.citations.some((alias) => !/^e[1-9]\d*$/u.test(alias))) {
      const slot = shortSlotAlias.test(question.slot) ? `Slot ${question.slot}` : "A quiz slot";
      ctx.addIssue({
        code: "custom",
        path: ["citations"],
        message: `${slot} cites unknown evidence.`,
      });
    }
  });

export const QuizAiProviderResponseSchema = z.strictObject({
  questions: z.array(providerQuestionSchema).min(1),
});

export type QuizAiProviderResponse = z.infer<typeof QuizAiProviderResponseSchema>;

/** Version of the provider-facing structured-output contract. */
export const QUIZ_AI_RESPONSE_SCHEMA_VERSION = "quiz-questions-v1" as const;

/**
 * Derive a finite provider-facing schema from the authoritative local response schema.
 * Use the conservative vocabulary of the educational generation adapters.
 * Array bounds, alias patterns, safe-integer bounds and custom refinements remain local.
 * The resulting schema is guidance until provider compatibility is verified separately.
 */
export function buildQuizAiResponseJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(QuizAiProviderResponseSchema, {
    target: "draft-07",
    io: "input",
    metadata: z.registry(),
    cycles: "throw",
    reused: "inline",
    unrepresentable: "throw",
    override: ({ jsonSchema }) => {
      delete jsonSchema.minItems;
      delete jsonSchema.maxItems;
      delete jsonSchema.pattern;
      delete jsonSchema.minLength;
      delete jsonSchema.maxLength;
      delete jsonSchema.maximum;

      if (jsonSchema.const !== undefined) {
        jsonSchema.enum = [jsonSchema.const];
        delete jsonSchema.const;
      }

      // The current kind and mode unions have distinct literal discriminators.
      if (jsonSchema.oneOf !== undefined) {
        jsonSchema.anyOf = jsonSchema.oneOf;
        delete jsonSchema.oneOf;
      }
    },
  });

  delete schema.$schema;
  return schema;
}

type ProviderQuestion = z.infer<typeof providerQuestionSchema>;

function parseProviderResponse(response: unknown): QuizAiProviderResponse {
  try {
    let data: unknown = response;

    if (typeof response === "string") {
      if (Buffer.byteLength(response, "utf8") > MAX_QUIZ_AI_RESPONSE_BYTES) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The quiz provider response exceeds the byte limit.",
        );
      }

      data = JSON.parse(response) as unknown;
    } else {
      checkGenerationOutputSize(response, MAX_QUIZ_AI_RESPONSE_BYTES, "The quiz provider response");
    }

    const parsed = QuizAiProviderResponseSchema.safeParse(data);

    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      const detail = issue?.code === "unrecognized_keys" ? "Remove extra fields." : issue?.message;
      throw new ServiceError(
        "INVALID_OUTPUT",
        "The quiz provider response does not match the response schema.",
        {
          repairInstruction:
            `The answer failed schema validation at ${issue?.path.join(".") || "the root object"}. ${detail ?? ""}`.trimEnd(),
        },
      );
    }

    return parsed.data;
  } catch (error) {
    if (error instanceof ServiceError) throw error;

    throw new ServiceError("INVALID_OUTPUT", "The quiz provider response is not valid JSON.");
  }
}

/** Keep boundary whitespace in blank sentences so the missing word is displayed correctly. */
function blankInlines(text: string): InlineNode[] {
  return text.length === 0 ? [] : [{ type: "text", text }];
}

/** Convert untrusted provider content using only the backend-owned prompt plan. */
export function convertQuizAiResponse(
  response: unknown,
  plan: QuizAiPromptPlan,
  allocateId: () => string = randomUUID,
): QuizAssessment {
  const { questions } = convertQuizAiBatch(response, plan, allocateId);
  return assembleQuiz(questions, plan.config, allocateId);
}

export function convertQuizAiBatch(
  response: unknown,
  plan: Pick<QuizAiPromptPlan, "slots" | "evidence">,
  allocateId: () => string = randomUUID,
) {
  const payload = parseProviderResponse(response);

  const bySlot = new Map<string, ProviderQuestion>();

  for (const question of payload.questions) {
    const slot = plan.slots.get(question.slot);

    if (!slot || bySlot.has(question.slot)) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "The quiz provider returned an unknown or repeated question slot.",
        {
          repairInstruction: slot
            ? `Slot ${question.slot} is repeated.`
            : shortSlotAlias.test(question.slot)
              ? `Slot ${question.slot} is unknown. Use a supplied slot.`
              : "Use a supplied slot. The response has an unknown slot.",
        },
      );
    }

    if (question.kind !== slot.kind) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "The quiz provider returned a question kind inconsistent with its slot.",
        {
          repairInstruction: `Slot ${question.slot} has kind ${question.kind}. It requires kind ${slot.kind}.`,
        },
      );
    }

    bySlot.set(question.slot, question);
  }

  if (bySlot.size !== plan.slots.size) {
    const missing = [...plan.slots.keys()].filter((slot) => !bySlot.has(slot));
    throw new ServiceError(
      "INVALID_OUTPUT",
      "The quiz provider omitted a required question slot.",
      {
        repairInstruction: `Include the missing quiz slots: ${missing.join(", ")}.`,
      },
    );
  }

  const questions: QuizQuestion[] = [];
  const summaries: string[] = [];

  for (const [slotId, slot] of plan.slots) {
    const question = bySlot.get(slotId)!;
    const prompt =
      question.kind === "fillInBlank"
        ? `${question.blankSentence.before}___${question.blankSentence.after}`
        : question.prompt;
    summaries.push(textExcerpt(prompt, 140));

    const seenAliases = new Set<string>();

    const sourceReferences = uniqueEvidenceReferences(
      question.citations.flatMap((alias) => {
        const evidence = plan.evidence.get(alias);

        if (!evidence || seenAliases.has(alias)) {
          throw new ServiceError(
            "INVALID_OUTPUT",
            "The quiz provider returned an unknown or repeated evidence citation.",
            {
              repairInstruction: evidence
                ? `Slot ${slotId} repeats evidence alias ${alias}.`
                : `Slot ${slotId} cites unknown evidence${/^e[1-9]\d{0,3}$/u.test(alias) ? ` alias ${alias}` : ""}.`,
            },
          );
        }

        seenAliases.add(alias);

        return evidence.references;
      }),
    );

    const base = {
      id: allocateId(),
      marksHundredths: slot.marksHundredths,
      ...(slot.cognitiveLevel === undefined ? {} : { cognitiveLevel: slot.cognitiveLevel }),
      difficulty: slot.difficulty,
      sourceReferences,
      explanation: generatedContent(question.explanation),
    };

    switch (question.kind) {
      case "mcq": {
        const options = question.options.map((text) => ({
          id: allocateId(),
          content: generatedContent(text),
        }));

        questions.push({
          ...base,
          kind: "mcq",
          prompt: generatedContent(question.prompt),
          options,
          correctOptionId: options[question.correctOptionIndex]!.id,
        });

        break;
      }

      case "trueFalse":
        questions.push({
          ...base,
          kind: "trueFalse",
          prompt: generatedContent(question.prompt),
          correctAnswer: question.correctAnswer,
        });

        break;

      case "fillInBlank":
        questions.push({
          ...base,
          kind: "fillInBlank",
          ...(question.context === undefined
            ? {}
            : { context: generatedContent(question.context) }),
          blankSentence: {
            before: blankInlines(question.blankSentence.before),
            after: blankInlines(question.blankSentence.after),
          },
          acceptedAnswers: question.acceptedAnswers,
          matchingPolicy: MATCHING_POLICY,
        });

        break;

      case "shortAnswer":
        questions.push({
          ...base,
          kind: "shortAnswer",
          prompt: generatedContent(question.prompt),
          answer:
            question.answer.mode === "exact"
              ? {
                  mode: "exact",
                  acceptedAnswers: question.answer.acceptedAnswers,
                  matchingPolicy: MATCHING_POLICY,
                }
              : {
                  mode: "modelAnswer",
                  modelAnswer: generatedContent(question.answer.modelAnswer),
                  ...(question.answer.guidance === undefined
                    ? {}
                    : { guidance: generatedContent(question.answer.guidance) }),
                },
        });

        break;
    }
  }

  if (!QuizQuestionSchema.array().safeParse(questions).success) {
    throw new ServiceError("INVALID_OUTPUT", "The generated quiz questions failed validation.");
  }
  return { questions, summaries };
}

export function assembleQuiz(
  questions: QuizQuestion[],
  config: QuizGenerationConfig,
  allocateId: () => string = randomUUID,
): QuizAssessment {
  const quiz = QuizAssessmentSchema.safeParse({
    id: allocateId(),
    kind: "quiz",
    title: config.title,
    sourceReferences: uniqueEvidenceReferences(
      questions.flatMap((question) => question.sourceReferences),
    ),
    questions,
  });

  if (!quiz.success || !checkQuizGenerationConformity(quiz.data, config).conforms) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "The generated quiz failed canonical validation or configuration conformity.",
    );
  }

  checkAssessmentSize(quiz.data, "The generated quiz");

  return quiz.data;
}
