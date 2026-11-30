import type { QuizGenerationConfig } from "../../../src/index.js";
import { FIXTURE_IDS } from "../source-documents/index.js";

/**
 * Conforming uniform mixed-type config with omitted defaultMarksHundredths
 * (effective default = 100 units per question, 5 requested questions -> 500 units).
 */
export const uniformMixedQuizConfigFixture: QuizGenerationConfig = {
  title: "Synthetic Algorithms Formative Quiz (Uniform 1-Mark Default)",
  sourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment1Id,
    },
    {
      documentId: FIXTURE_IDS.readablePptx.documentId,
      segmentId: FIXTURE_IDS.readablePptx.segment1Id,
    },
  ],
  questionCounts: {
    mcq: 1,
    trueFalse: 1,
    fillInBlank: 1,
    shortAnswer: 2,
  },
  cognitiveLevels: ["remember", "understand", "apply", "analyze"],
  targetDifficulty: "medium",
  topicFocus: "Core data structures and asymptotic complexity",
};

/**
 * Conforming config with explicit custom defaultMarksHundredths = 250 (2.5 marks each)
 * and no cognitiveLevels constraint.
 */
export const customDefaultQuizConfigFixture: QuizGenerationConfig = {
  title: "Synthetic Database Concepts Check (2.5 Marks Each)",
  sourceReferences: [{ documentId: FIXTURE_IDS.readableDocx.documentId }],
  questionCounts: {
    trueFalse: 1,
    shortAnswer: 1,
  },
  defaultMarksHundredths: 250,
};

/**
 * MCQ-only generation config matching Scenario A (4 MCQs x 100 units = 400 units).
 */
export const mcqOnlyQuizConfigFixture: QuizGenerationConfig = {
  title: "Synthetic MCQ-Only Quiz",
  sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  questionCounts: {
    mcq: 4,
  },
};
