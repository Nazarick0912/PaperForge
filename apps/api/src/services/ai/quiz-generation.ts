import { randomUUID } from "node:crypto";
import {
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  QuizQuestionKindSchema,
  checkQuizGenerationConformity,
  quizQuestionMarks,
  type DifficultyLevel,
  type QuizGenerationConfig,
  type QuizQuestion,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import {
  admittedReferenceValidator,
  evidencePassages,
  prepareEvidence,
  uniqueEvidenceReferences,
} from "./evidence.js";
import { interleavePassages } from "./passage-packing.js";
import type { QuizGenerationService } from "./index.js";
import {
  checkGenerationCancellation,
  checkAssessmentSize,
  invokeGeneration,
  textExcerpt,
  textParagraphs,
} from "./operation.js";

type QuizGeneration = Pick<QuizGenerationService, "generateQuiz">;
export const MAX_QUIZ_QUESTIONS = 64;
const mixed = ["medium", "easy", "hard"] as const;
const MATCHING = { caseSensitive: false, trimWhitespace: true };

/** A config without a target is Mixed, so its questions take turns. */
export function quizDifficulty(config: QuizGenerationConfig, position: number): DifficultyLevel {
  return config.targetDifficulty ?? mixed[position % mixed.length]!;
}

function promptWord(passage: string) {
  const text = passage.trimStart();
  const tokens = [...text.matchAll(/\S+/gu)];
  // Start near the beginning, with enough preceding text to identify the word.
  const anchor = Math.min(4, tokens.length - 1);
  const candidates = [...tokens.slice(anchor), ...tokens.slice(0, anchor).reverse()];
  for (const token of candidates) {
    const word = token[0].match(
      /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[.'’_‐‑-][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*/u,
    );
    if (word === null || word[0].length > 80) continue;
    const before = text.slice(0, token.index + word.index!);
    const tail = Array.from(before).slice(-96).join("");
    const omitted = tail.length < before.length;
    const lead = `${omitted ? "…" : ""}${tail.trim()}`;
    const excerpt = `${omitted ? "…" : ""}${textExcerpt(text.slice(before.length - tail.length), omitted ? 239 : 240)}`;
    return { answerWord: word[0], cue: lead ? `follows “${lead}”` : "opens the passage", excerpt };
  }
  throw new ServiceError(
    "SOURCE_UNUSABLE",
    "The selected passage has no suitable quiz answer word.",
  );
}

function createMockQuizGeneration(allocateId: () => string = randomUUID): QuizGeneration {
  return {
    async generateQuiz({ config, instructionalSources }) {
      const passages = interleavePassages(evidencePassages(instructionalSources));
      const questions: QuizQuestion[] = [];
      for (const kind of QuizQuestionKindSchema.options) {
        const count = config.questionCounts[kind] ?? 0;
        for (let index = 0; index < count; index += 1) {
          const position = questions.length;
          const passage = passages[position % passages.length]!;
          const { answerWord, cue, excerpt } = promptWord(passage.text);
          const cognitiveLevel = config.cognitiveLevels?.[position % config.cognitiveLevels.length];
          const context = textParagraphs(excerpt);
          const base = {
            id: allocateId(),
            marksHundredths: quizQuestionMarks(config, kind),
            ...(cognitiveLevel === undefined ? {} : { cognitiveLevel }),
            difficulty: quizDifficulty(config, position),
            sourceReferences: passage.references,
            explanation: textParagraphs(`The word that ${cue} is “${answerWord}”.`),
          };
          switch (kind) {
            case "mcq": {
              const correctOptionId = allocateId();
              const correct = { id: correctOptionId, content: textParagraphs(answerWord) };
              const distractor = { id: allocateId(), content: textParagraphs(`Not-${answerWord}`) };
              questions.push({
                ...base,
                kind,
                correctOptionId,
                prompt: textParagraphs(`Which word ${cue}?`, excerpt),
                options: index % 2 === 0 ? [correct, distractor] : [distractor, correct],
              });
              break;
            }
            case "trueFalse": {
              const correctAnswer = index % 2 === 0;
              const proposed = correctAnswer ? answerWord : `Not-${answerWord}`;
              questions.push({
                ...base,
                kind,
                correctAnswer,
                prompt: textParagraphs(`The word that ${cue} is “${proposed}”.`, excerpt),
              });
              break;
            }
            case "fillInBlank":
              questions.push({
                ...base,
                kind,
                context,
                blankSentence: {
                  before: [{ type: "text", text: `The word that ${cue} is ` }],
                  after: [],
                },
                acceptedAnswers: [answerWord],
                matchingPolicy: MATCHING,
              });
              break;
            case "shortAnswer":
              questions.push(
                index % 2 === 0
                  ? {
                      ...base,
                      kind,
                      prompt: textParagraphs(`Write the word that ${cue}.`, excerpt),
                      answer: {
                        mode: "exact",
                        acceptedAnswers: [answerWord],
                        matchingPolicy: MATCHING,
                      },
                    }
                  : {
                      ...base,
                      kind,
                      prompt: textParagraphs("Summarize the passage in one sentence.", excerpt),
                      explanation: textParagraphs(
                        "Compare the summary with the points in the cited passage.",
                      ),
                      answer: {
                        mode: "modelAnswer",
                        modelAnswer: context,
                        guidance: textParagraphs(
                          "Credit a brief summary that accurately reflects the passage.",
                        ),
                      },
                    },
              );
          }
        }
      }
      return {
        kind: "quiz",
        id: allocateId(),
        title: `[Deterministic mock] ${config.title}${config.topicFocus ? ` — ${config.topicFocus}` : ""}`,
        sourceReferences: uniqueEvidenceReferences(
          questions.flatMap((question) => question.sourceReferences),
        ),
        questions,
      };
    },
  };
}

/** Authoritative quiz generation boundary. The injected adapter receives only admitted evidence. */
export function createQuizGeneration(
  adapter: QuizGeneration = createMockQuizGeneration(),
): QuizGeneration {
  return {
    async generateQuiz(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      const config = QuizGenerationConfigSchema.safeParse(input.config);
      if (!config.success)
        throw new ServiceError("INVALID_INPUT", "Supply a valid quiz generation configuration.");
      const count = Object.values(config.data.questionCounts).reduce(
        (sum, value) => sum + (value ?? 0),
        0,
      );
      if (count > MAX_QUIZ_QUESTIONS) {
        throw new ServiceError(
          "INVALID_INPUT",
          `Request at most ${MAX_QUIZ_QUESTIONS} quiz questions.`,
        );
      }
      const instructionalSources = prepareEvidence(input.instructionalSources, {
        selection: config.data.sourceReferences,
        query: config.data.topicFocus,
      });
      const validateReferences = admittedReferenceValidator(instructionalSources);
      const output = await invokeGeneration(
        (adapterOptions) =>
          adapter.generateQuiz(
            { config: structuredClone(config.data), instructionalSources },
            adapterOptions,
          ),
        signal,
      );
      const quiz = QuizAssessmentSchema.safeParse(output);
      if (!quiz.success || !checkQuizGenerationConformity(quiz.data, config.data).conforms) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The generated quiz failed canonical validation or configuration conformity.",
        );
      }
      checkAssessmentSize(quiz.data, "The generated quiz");
      validateReferences(quiz.data.sourceReferences);
      for (const question of quiz.data.questions) {
        validateReferences(question.sourceReferences, true);
      }
      checkGenerationCancellation(signal);
      return quiz.data;
    },
  };
}
