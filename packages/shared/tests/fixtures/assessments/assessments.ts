import type { AssessmentBase, GradedQuestionBase, QuestionBase } from "../../../src/index.js";
import { FIXTURE_IDS } from "../source-documents/index.js";
import { ASSESSMENT_FIXTURE_IDS } from "./ids.js";
import {
  inlineMathContentFixture,
  mixedEducationalContentFixture,
  multiParagraphContentFixture,
  orderedListContentFixture,
  plainTextContentFixture,
} from "./portable-content.js";
import { validSourceReferenceListFixtures } from "./references.js";

/**
 * Fixture L — Assessment with title and empty source references.
 */
export const unreferencedAssessmentFixture: AssessmentBase = {
  id: ASSESSMENT_FIXTURE_IDS.assessments.unreferencedId,
  title: "CAT304 Midterm Practice Assessment",
  sourceReferences: validSourceReferenceListFixtures.empty,
};

/**
 * Fixture M — Assessment with document-level and segment-level source references.
 */
export const sourcedAssessmentFixture: AssessmentBase = {
  id: ASSESSMENT_FIXTURE_IDS.assessments.sourcedId,
  title: "Week 3 Data Structures & Syllabus Quiz Draft",
  sourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
    },
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment2Id,
    },
    {
      documentId: FIXTURE_IDS.readableDocx.documentId,
      segmentId: FIXTURE_IDS.readableDocx.segment1Id,
    },
  ],
};

/**
 * Fixture N — Ungraded common question (QuestionBase carries no marksHundredths).
 */
export const ungradedQuestionFixture: QuestionBase = {
  id: ASSESSMENT_FIXTURE_IDS.questions.ungradedId,
  prompt: multiParagraphContentFixture,
  sourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment1Id,
    },
  ],
  cognitiveLevel: "understand",
};

/**
 * Fixture O — Graded question with whole-number marks (5 marks = 500 internal hundredths).
 */
export const wholeMarkQuestionFixture: GradedQuestionBase = {
  id: ASSESSMENT_FIXTURE_IDS.questions.wholeMarkId,
  prompt: orderedListContentFixture,
  sourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment3Id,
    },
  ],
  cognitiveLevel: "apply",
  difficulty: "medium",
  marksHundredths: 500,
};

/**
 * Fixture P — Graded question with fractional marks (2.75 marks = 275 internal hundredths).
 */
export const fractionalMarkQuestionFixture: GradedQuestionBase = {
  id: ASSESSMENT_FIXTURE_IDS.questions.fractionalMarkId,
  prompt: inlineMathContentFixture,
  sourceReferences: validSourceReferenceListFixtures.empty,
  marksHundredths: 275,
};

/**
 * Fixture Q — Graded question with both cognitiveLevel and difficulty metadata.
 */
export const annotatedGradedQuestionFixture: GradedQuestionBase = {
  id: ASSESSMENT_FIXTURE_IDS.questions.annotatedId,
  prompt: mixedEducationalContentFixture,
  sourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment2Id,
    },
  ],
  cognitiveLevel: "analyze",
  difficulty: "hard",
  marksHundredths: 1000,
};

/**
 * Fixture R — Graded question with optional cognitiveLevel and difficulty omitted.
 */
export const minimalGradedQuestionFixture: GradedQuestionBase = {
  id: ASSESSMENT_FIXTURE_IDS.questions.minimalGradedId,
  prompt: plainTextContentFixture,
  sourceReferences: validSourceReferenceListFixtures.empty,
  marksHundredths: 100,
};

export const validAssessmentFixtures: ReadonlyArray<readonly [string, AssessmentBase]> = [
  ["L-unreferenced-assessment", unreferencedAssessmentFixture],
  ["M-sourced-assessment", sourcedAssessmentFixture],
];

export const validGradedQuestionFixtures: ReadonlyArray<readonly [string, GradedQuestionBase]> = [
  ["O-whole-mark-question", wholeMarkQuestionFixture],
  ["P-fractional-mark-question", fractionalMarkQuestionFixture],
  ["Q-annotated-graded-question", annotatedGradedQuestionFixture],
  ["R-minimal-graded-question", minimalGradedQuestionFixture],
];
