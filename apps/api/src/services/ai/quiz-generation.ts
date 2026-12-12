import { randomUUID } from "node:crypto";
import {
  MARK_UNITS_PER_MARK,
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  QuizQuestionKindSchema,
  checkQuizGenerationConformity,
  type QuizQuestion,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import {
  admittedReferenceValidator,
  nativeTextPassages,
  prepareNativeTextContext,
  requireInstructionalSelection,
  uniqueEvidenceReferences,
} from "./evidence.js";
import type { QuizGenerationService } from "./index.js";
import {
  checkGenerationCancellation,
  checkGenerationOutputSize,
  invokeGeneration,
  textExcerpt,
  textParagraphs,
} from "./operation.js";

type QuizGeneration = Pick<QuizGenerationService, "generateQuiz">;
const MAX_QUIZ_QUESTIONS = 64;
const MAX_QUIZ_BYTES = 256 * 1024;
const MATCHING = { caseSensitive: false, trimWhitespace: true };

function createMockQuizGeneration(allocateId: () => string = randomUUID): QuizGeneration {
  return {
    async generateQuiz({ config, instructionalSources }) {
      const passages = nativeTextPassages(instructionalSources);
      const questions: QuizQuestion[] = [];
      for (const kind of QuizQuestionKindSchema.options) {
        const count = config.questionCounts[kind] ?? 0;
        for (let index = 0; index < count; index += 1) {
          const position = questions.length;
          const passage = passages[position % passages.length]!;
          const excerpt = textExcerpt(passage.text, 240);
          const words = [...excerpt.matchAll(/\S+/gu)];
          const selectedWord = words[Math.min(4, words.length - 1)]!;
          const answerWord = selectedWord[0];
          const lead = excerpt.slice(0, selectedWord.index).trimEnd();
          const cue = lead ? `follows “${lead}”` : "opens the excerpt";
          const cognitiveLevel = config.cognitiveLevels?.[position % config.cognitiveLevels.length];
          const context = textParagraphs(excerpt);
          const base = {
            id: allocateId(),
            marksHundredths: config.defaultMarksHundredths ?? MARK_UNITS_PER_MARK,
            ...(cognitiveLevel === undefined ? {} : { cognitiveLevel }),
            ...(config.targetDifficulty === undefined
              ? {}
              : { difficulty: config.targetDifficulty }),
            sourceReferences: [passage.reference],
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
                      prompt: textParagraphs("Summarize the excerpt in one sentence.", excerpt),
                      explanation: textParagraphs(
                        "Compare the summary with the points in the cited excerpt.",
                      ),
                      answer: {
                        mode: "modelAnswer",
                        modelAnswer: context,
                        guidance: textParagraphs(
                          "Credit a brief summary that accurately reflects the excerpt.",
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
      checkGenerationCancellation(options?.signal);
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
      requireInstructionalSelection(config.data.sourceReferences, input.instructionalSources);
      const instructionalSources = prepareNativeTextContext(input.instructionalSources);
      const validateReferences = admittedReferenceValidator(instructionalSources);
      const output = await invokeGeneration(
        () =>
          adapter.generateQuiz(
            { config: structuredClone(config.data), instructionalSources },
            options,
          ),
        options,
      );
      const quiz = QuizAssessmentSchema.safeParse(output);
      if (!quiz.success || !checkQuizGenerationConformity(quiz.data, config.data).conforms) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The generated quiz failed canonical validation or configuration conformity.",
        );
      }
      checkGenerationOutputSize(quiz.data, MAX_QUIZ_BYTES, "The generated quiz");
      validateReferences(quiz.data.sourceReferences);
      for (const question of quiz.data.questions) {
        validateReferences(question.sourceReferences, true);
      }
      checkGenerationCancellation(options?.signal);
      return quiz.data;
    },
  };
}
