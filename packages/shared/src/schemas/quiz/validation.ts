import { QuizAssessmentSchema, type QuizAssessment } from "./assessment.js";
import {
  QuizGenerationConfigSchema,
  type QuizGenerationConfig,
  type QuizQuestionKind,
} from "./config.js";
import {
  type QuizMarksSummary,
  UuidV4Schema,
  computeQuizMarksSummaryOrThrow,
  deepClonePlain,
  formatZodPath,
  getEffectiveDefaultMarksHundredths,
  normalizeUuid,
} from "./internal.js";
import { QuizQuestionSchema, type QuizQuestion } from "./questions.js";

export type { QuizMarksSummary };

const ORDERED_QUIZ_QUESTION_KINDS: readonly QuizQuestionKind[] = [
  "mcq",
  "trueFalse",
  "fillInBlank",
  "shortAnswer",
];

export function calculateQuizAssessmentMarks(assessment: QuizAssessment): QuizMarksSummary {
  return computeQuizMarksSummaryOrThrow(assessment.questions);
}

export type QuizGenerationConformityIssueCode =
  | "QUESTION_TYPE_COUNT_MISMATCH"
  | "UNREQUESTED_QUESTION_TYPE"
  | "COGNITIVE_LEVEL_NOT_REQUESTED"
  | "DEFAULT_MARKS_MISMATCH";

export type QuizGenerationConformityIssue = {
  code: QuizGenerationConformityIssueCode;
  path: string;
  message: string;
};

export type QuizGenerationConformityResult =
  | {
      conforms: true;
      issues: [];
    }
  | {
      conforms: false;
      issues: QuizGenerationConformityIssue[];
    };

export function checkQuizGenerationConformity(
  assessment: QuizAssessment,
  config: QuizGenerationConfig,
): QuizGenerationConformityResult {
  const issues: QuizGenerationConformityIssue[] = [];

  const actualCounts: Record<QuizQuestionKind, number> = {
    mcq: 0,
    trueFalse: 0,
    fillInBlank: 0,
    shortAnswer: 0,
  };

  for (const question of assessment.questions) {
    actualCounts[question.kind] += 1;
  }

  for (const kind of ORDERED_QUIZ_QUESTION_KINDS) {
    const requestedCount = config.questionCounts[kind];
    if (requestedCount !== undefined && actualCounts[kind] !== requestedCount) {
      issues.push({
        code: "QUESTION_TYPE_COUNT_MISMATCH",
        path: `questionCounts.${kind}`,
        message: `Expected ${requestedCount} "${kind}" question(s) but found ${actualCounts[kind]}`,
      });
    }
  }

  const allowedCognitiveLevels =
    config.cognitiveLevels !== undefined ? new Set(config.cognitiveLevels) : null;
  const expectedMarksHundredths = getEffectiveDefaultMarksHundredths(config.defaultMarksHundredths);

  for (let index = 0; index < assessment.questions.length; index += 1) {
    const question = assessment.questions[index];
    if (!question) {
      continue;
    }

    if (config.questionCounts[question.kind] === undefined) {
      issues.push({
        code: "UNREQUESTED_QUESTION_TYPE",
        path: `questions[${index}].kind`,
        message: `Question kind "${question.kind}" was not requested by the generation configuration`,
      });
    }

    if (
      allowedCognitiveLevels !== null &&
      (question.cognitiveLevel === undefined ||
        !allowedCognitiveLevels.has(question.cognitiveLevel))
    ) {
      issues.push({
        code: "COGNITIVE_LEVEL_NOT_REQUESTED",
        path: `questions[${index}].cognitiveLevel`,
        message:
          question.cognitiveLevel !== undefined
            ? `Question cognitiveLevel "${question.cognitiveLevel}" is not in the requested cognitiveLevels set`
            : "Question is missing required cognitiveLevel constrained by generation configuration",
      });
    }

    if (question.marksHundredths !== expectedMarksHundredths) {
      issues.push({
        code: "DEFAULT_MARKS_MISMATCH",
        path: `questions[${index}].marksHundredths`,
        message: `Expected ${expectedMarksHundredths} mark hundredths per question but received ${question.marksHundredths}`,
      });
    }
  }

  if (issues.length === 0) {
    return { conforms: true, issues: [] };
  }

  return { conforms: false, issues };
}

export type QuizQuestionReplacementIssueCode =
  | "INVALID_ASSESSMENT"
  | "INVALID_REPLACEMENT"
  | "INVALID_CONFIG"
  | "INVALID_TARGET_ID"
  | "TARGET_NOT_FOUND"
  | "TARGET_NOT_QUESTION"
  | "IDENTITY_MISMATCH"
  | "QUESTION_KIND_MISMATCH"
  | "ANSWER_MODE_MISMATCH"
  | "MARKS_MISMATCH"
  | "INVALID_RESULT"
  | "CONFIG_NONCONFORMITY";

export type QuizQuestionReplacementIssue = {
  code: QuizQuestionReplacementIssueCode;
  path: string;
  message: string;
};

export type QuizQuestionReplacementResult =
  | {
      ok: true;
      assessment: QuizAssessment;
    }
  | {
      ok: false;
      issues: QuizQuestionReplacementIssue[];
    };

export type ReplaceQuizQuestionOptions = {
  config?: QuizGenerationConfig;
};

type QuizTargetLookup =
  | {
      found: true;
      isQuestion: true;
      index: number;
      targetQuestion: QuizQuestion;
      path: string;
    }
  | {
      found: true;
      isQuestion: false;
      entityLabel: string;
      path: string;
    }
  | {
      found: false;
    };

function findQuizTargetEntity(
  assessment: QuizAssessment,
  normalizedTargetId: string,
): QuizTargetLookup {
  if (normalizeUuid(assessment.id) === normalizedTargetId) {
    return {
      found: true,
      isQuestion: false,
      entityLabel: "quiz assessment root",
      path: "id",
    };
  }

  for (let index = 0; index < assessment.questions.length; index += 1) {
    const question = assessment.questions[index];
    if (!question) {
      continue;
    }

    const questionPath = `questions[${index}]`;
    if (normalizeUuid(question.id) === normalizedTargetId) {
      return {
        found: true,
        isQuestion: true,
        index,
        targetQuestion: question,
        path: questionPath,
      };
    }

    if (question.kind === "mcq") {
      for (let optionIndex = 0; optionIndex < question.options.length; optionIndex += 1) {
        const option = question.options[optionIndex];
        if (option && normalizeUuid(option.id) === normalizedTargetId) {
          return {
            found: true,
            isQuestion: false,
            entityLabel: "MCQ option",
            path: `${questionPath}.options[${optionIndex}]`,
          };
        }
      }
    }
  }

  return { found: false };
}

export function replaceQuizQuestion(
  assessment: QuizAssessment,
  targetQuestionId: string,
  replacement: QuizQuestion,
  options?: ReplaceQuizQuestionOptions,
): QuizQuestionReplacementResult {
  const inputIssues: QuizQuestionReplacementIssue[] = [];

  const parsedAssessment = QuizAssessmentSchema.safeParse(assessment);
  if (!parsedAssessment.success) {
    for (const issue of parsedAssessment.error.issues) {
      inputIssues.push({
        code: "INVALID_ASSESSMENT",
        path: formatZodPath(issue.path) || "assessment",
        message: issue.message,
      });
    }
  }

  const parsedTargetId = UuidV4Schema.safeParse(targetQuestionId);
  if (!parsedTargetId.success) {
    inputIssues.push({
      code: "INVALID_TARGET_ID",
      path: "targetQuestionId",
      message:
        parsedTargetId.error.issues[0]?.message ?? "targetQuestionId must be a valid UUID v4",
    });
  }

  const parsedReplacement = QuizQuestionSchema.safeParse(replacement);
  if (!parsedReplacement.success) {
    for (const issue of parsedReplacement.error.issues) {
      const subPath = formatZodPath(issue.path);
      inputIssues.push({
        code: "INVALID_REPLACEMENT",
        path: subPath.length > 0 ? `replacement.${subPath}` : "replacement",
        message: issue.message,
      });
    }
  }

  let parsedConfig: QuizGenerationConfig | undefined;
  if (options?.config !== undefined) {
    const configResult = QuizGenerationConfigSchema.safeParse(options.config);
    if (!configResult.success) {
      for (const issue of configResult.error.issues) {
        const subPath = formatZodPath(issue.path);
        inputIssues.push({
          code: "INVALID_CONFIG",
          path: subPath.length > 0 ? `config.${subPath}` : "config",
          message: issue.message,
        });
      }
    } else {
      parsedConfig = configResult.data;
    }
  }

  if (
    inputIssues.length > 0 ||
    !parsedAssessment.success ||
    !parsedTargetId.success ||
    !parsedReplacement.success
  ) {
    return { ok: false, issues: inputIssues };
  }

  const normalizedTargetId = normalizeUuid(parsedTargetId.data);
  const lookup = findQuizTargetEntity(parsedAssessment.data, normalizedTargetId);

  if (!lookup.found) {
    return {
      ok: false,
      issues: [
        {
          code: "TARGET_NOT_FOUND",
          path: "targetQuestionId",
          message: `No quiz question with ID "${parsedTargetId.data}" was found in this quiz`,
        },
      ],
    };
  }

  if (!lookup.isQuestion) {
    return {
      ok: false,
      issues: [
        {
          code: "TARGET_NOT_QUESTION",
          path: lookup.path,
          message: `Target ID "${parsedTargetId.data}" refers to a ${lookup.entityLabel}, not a quiz question`,
        },
      ],
    };
  }

  const { targetQuestion, index: targetIndex } = lookup;
  const replacementData = parsedReplacement.data;
  const constraintIssues: QuizQuestionReplacementIssue[] = [];

  if (normalizeUuid(replacementData.id) !== normalizeUuid(targetQuestion.id)) {
    constraintIssues.push({
      code: "IDENTITY_MISMATCH",
      path: `${lookup.path}.id`,
      message: `Replacement ID "${replacementData.id}" does not match target question ID "${targetQuestion.id}"`,
    });
  }

  if (replacementData.kind !== targetQuestion.kind) {
    constraintIssues.push({
      code: "QUESTION_KIND_MISMATCH",
      path: `${lookup.path}.kind`,
      message: `Replacement kind "${replacementData.kind}" must preserve target question kind "${targetQuestion.kind}"`,
    });
  } else if (
    targetQuestion.kind === "shortAnswer" &&
    replacementData.kind === "shortAnswer" &&
    replacementData.answer.mode !== targetQuestion.answer.mode
  ) {
    constraintIssues.push({
      code: "ANSWER_MODE_MISMATCH",
      path: `${lookup.path}.answer.mode`,
      message: `Replacement short-answer mode "${replacementData.answer.mode}" must preserve target answer mode "${targetQuestion.answer.mode}"`,
    });
  }

  if (replacementData.marksHundredths !== targetQuestion.marksHundredths) {
    constraintIssues.push({
      code: "MARKS_MISMATCH",
      path: `${lookup.path}.marksHundredths`,
      message: `Replacement marks (${replacementData.marksHundredths} hundredths) must preserve target marks (${targetQuestion.marksHundredths} hundredths)`,
    });
  }

  if (constraintIssues.length > 0) {
    return { ok: false, issues: constraintIssues };
  }

  const preservedReplacement = deepClonePlain(replacementData);
  preservedReplacement.id = targetQuestion.id;

  const candidateAssessment: QuizAssessment = {
    ...deepClonePlain(parsedAssessment.data),
    questions: parsedAssessment.data.questions.map((question, index) =>
      index === targetIndex ? preservedReplacement : deepClonePlain(question),
    ),
  };

  const validatedResult = QuizAssessmentSchema.safeParse(candidateAssessment);
  if (!validatedResult.success) {
    return {
      ok: false,
      issues: validatedResult.error.issues.map((issue) => ({
        code: "INVALID_RESULT",
        path: formatZodPath(issue.path) || "assessment",
        message: issue.message,
      })),
    };
  }

  if (parsedConfig !== undefined) {
    const conformity = checkQuizGenerationConformity(validatedResult.data, parsedConfig);
    if (!conformity.conforms) {
      return {
        ok: false,
        issues: conformity.issues.map((issue) => ({
          code: "CONFIG_NONCONFORMITY",
          path: issue.path,
          message: `[${issue.code}] ${issue.message}`,
        })),
      };
    }
  }

  return {
    ok: true,
    assessment: validatedResult.data,
  };
}
