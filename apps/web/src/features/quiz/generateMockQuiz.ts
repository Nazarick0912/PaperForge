import {
  MARK_UNITS_PER_MARK,
  QuizAssessmentSchema,
  QuizQuestionKindSchema,
  checkQuizGenerationConformity,
  type QuizAssessment,
  type QuizGenerationConfig,
  type QuizQuestion,
} from "@paperforge/shared";

import { MOCK_QUIZ_QUESTION_BANK } from "./mockQuizQuestionBank";
import { QUIZ_QUESTION_KIND_LABELS } from "./quizQuestionLabels";

export type MockQuizGenerationResult =
  { ok: true; quiz: QuizAssessment } | { ok: false; message: string };

export function generateMockQuiz(config: QuizGenerationConfig): MockQuizGenerationResult {
  const templates: QuizQuestion[] = [];
  const shortages: string[] = [];

  for (const kind of QuizQuestionKindSchema.options) {
    const requested = config.questionCounts[kind];
    if (requested === undefined) {
      continue;
    }

    const available = MOCK_QUIZ_QUESTION_BANK.filter((question) => question.kind === kind);

    if (requested > available.length) {
      shortages.push(
        `${QUIZ_QUESTION_KIND_LABELS[kind]}: ${requested} requested, ${available.length} available.`,
      );
    } else {
      templates.push(...available.slice(0, requested));
    }
  }

  if (shortages.length > 0) {
    return {
      ok: false,
      message: `The demo bank cannot fill this request. ${shortages.join(" ")} Reduce the affected counts and validate again.`,
    };
  }

  if (typeof globalThis.crypto?.randomUUID !== "function") {
    return {
      ok: false,
      message: "Open PaperForge on localhost or HTTPS to generate the demo quiz.",
    };
  }

  const questions: QuizQuestion[] = [];
  const levels = config.cognitiveLevels ?? [];

  for (const template of templates) {
    const level = levels.length > 0 ? levels[questions.length % levels.length] : undefined;
    const fields = {
      id: globalThis.crypto.randomUUID(),
      sourceReferences: [],
      marksHundredths: config.defaultMarksHundredths ?? MARK_UNITS_PER_MARK,
      ...(level === undefined ? {} : { cognitiveLevel: level }),
      ...(config.targetDifficulty === undefined ? {} : { difficulty: config.targetDifficulty }),
    };

    if (template.kind === "mcq") {
      const correctIndex = template.options.findIndex(
        (option) => option.id.toLowerCase() === template.correctOptionId.toLowerCase(),
      );
      const options = template.options.map((option) => ({
        ...option,
        id: globalThis.crypto.randomUUID(),
      }));
      const correctOption = options[correctIndex];

      if (!correctOption) {
        return { ok: false, message: "A demo question is missing its correct option." };
      }

      questions.push({
        ...template,
        ...fields,
        options,
        correctOptionId: correctOption.id,
      });
    } else {
      questions.push({ ...template, ...fields });
    }
  }

  const assessment = QuizAssessmentSchema.safeParse({
    id: globalThis.crypto.randomUUID(),
    kind: "quiz",
    title: config.title,
    sourceReferences: [],
    questions,
  });

  if (!assessment.success) {
    return { ok: false, message: "The mock quiz did not pass the shared assessment checks." };
  }

  if (!checkQuizGenerationConformity(assessment.data, config).conforms) {
    return { ok: false, message: "The mock quiz did not match the validated settings." };
  }

  return { ok: true, quiz: assessment.data };
}
