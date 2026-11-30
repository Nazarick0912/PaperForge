import type { ExamBlueprintCandidate } from "../../../src/index.js";
import { FIXTURE_IDS } from "../source-documents/index.js";
import { EXAM_FIXTURE_IDS } from "./ids.js";

/**
 * Candidate Fixture 1 (Synthetic) — Already valid extracted candidate requiring no edits before promotion.
 */
export const validExtractedCandidateFixture: ExamBlueprintCandidate = {
  id: EXAM_FIXTURE_IDS.candidates.validId,
  title: "Synthetic Past-Year Algorithms Paper (Clean Extraction)",
  targetDifficulty: "medium",
  structuralSourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment1Id,
    },
  ],
  statedTotals: [
    { marksHundredths: 2000, basis: "offered" },
    { marksHundredths: 2000, basis: "required" },
  ],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.candidates.validSec1Id,
      title: "Section A",
      instructions: "Answer all questions.",
      answeringPolicy: { mode: "all" },
      statedTotals: [{ marksHundredths: 2000, basis: "required" }],
      items: [
        {
          id: EXAM_FIXTURE_IDS.candidates.validSlot1Id,
          kind: "question",
          marksHundredths: 800,
          cognitiveLevel: "understand",
          difficulty: "easy",
        },
        {
          id: EXAM_FIXTURE_IDS.candidates.validSlot2Id,
          kind: "question",
          marksHundredths: 1200,
          cognitiveLevel: "apply",
          difficulty: "medium",
        },
      ],
    },
  ],
  extractionIssues: [],
};

/**
 * Candidate Fixture 2 (Synthetic) — Incomplete candidate with missing title, missing policy,
 * missing leaf marks, empty section, empty extracted group, blocking issues, and advisory warning.
 */
export const incompleteCandidateFixture: ExamBlueprintCandidate = {
  id: EXAM_FIXTURE_IDS.candidates.incompleteId,
  structuralSourceReferences: [
    {
      documentId: FIXTURE_IDS.partialPdf.documentId,
      segmentId: FIXTURE_IDS.partialPdf.segment1Id,
    },
  ],
  statedTotals: [{ marksHundredths: 5000, basis: "unknown" }],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.candidates.incompleteSec1Id,
      title: "Section A (Partially Extracted)",
      items: [
        {
          id: EXAM_FIXTURE_IDS.candidates.incompleteGroup1Id,
          kind: "group",
          statedTotals: [{ marksHundredths: 1000, basis: "required" }],
          children: [
            {
              id: EXAM_FIXTURE_IDS.candidates.incompleteSlotMissingMarksId,
              kind: "question",
              guidance: "Subpart mark unreadable on scanned page",
            },
            {
              id: EXAM_FIXTURE_IDS.candidates.incompleteSlotValidMarksId,
              kind: "question",
              marksHundredths: 600,
            },
          ],
        },
        {
          id: EXAM_FIXTURE_IDS.candidates.incompleteEmptyGroupId,
          kind: "group",
          children: [],
        },
      ],
    },
    {
      id: EXAM_FIXTURE_IDS.candidates.incompleteSec2Id,
      items: [],
    },
  ],
  extractionIssues: [
    {
      code: "MISSING_MARKS",
      severity: "blocking",
      message: "Question slot mark allocation could not be recovered from source text.",
      targetId: EXAM_FIXTURE_IDS.candidates.incompleteSlotMissingMarksId,
      sourceReference: {
        documentId: FIXTURE_IDS.partialPdf.documentId,
        segmentId: FIXTURE_IDS.partialPdf.segment1Id,
      },
      evidenceText: "Q1(a) [unreadable marks]",
    },
    {
      code: "EMPTY_GROUP",
      severity: "blocking",
      message: "Extracted question group contains no recoverable subquestions.",
      targetId: EXAM_FIXTURE_IDS.candidates.incompleteEmptyGroupId,
    },
    {
      code: "EMPTY_SECTION",
      severity: "blocking",
      message: "Section header was detected without recoverable question items.",
      targetId: EXAM_FIXTURE_IDS.candidates.incompleteSec2Id,
    },
    {
      code: "GROUP_TOTAL_MISMATCH",
      severity: "warning",
      message:
        "Extracted group stated total (10) cannot yet be verified against incomplete leaves.",
      targetId: EXAM_FIXTURE_IDS.candidates.incompleteGroup1Id,
      evidenceText: "  [Total: 10 marks]  ",
    },
    {
      code: "UNREADABLE_STRUCTURE",
      severity: "warning",
      message: "Paper cover title could not be identified reliably.",
      targetId: EXAM_FIXTURE_IDS.candidates.incompleteId,
    },
  ],
};

/**
 * Candidate Fixture 3 (Synthetic) — Rich evidence fixture covering:
 * - Known offered (65) and required (50) stated totals + conflicting stated totals
 * - Unsatisfiable typed answeringPolicy (requiredCount: 5 for 3 items)
 * - Unequal optional marks
 * - Unsupported optional pattern, depth limit exceeded, invalid raw mark evidence, invalid raw choice rule
 */
export const richEvidenceCandidateFixture: ExamBlueprintCandidate = {
  id: EXAM_FIXTURE_IDS.candidates.evidenceId,
  title: "Synthetic Complex Past Paper (Unsupported Patterns & Conflicts)",
  structuralSourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  statedTotals: [
    { marksHundredths: 6500, basis: "offered" },
    { marksHundredths: 5000, basis: "required" },
    { marksHundredths: 6000, basis: "required" },
  ],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.candidates.evidenceSec1Id,
      title: "Section A — Conflicting Optional Rules",
      answeringPolicy: { mode: "choose", requiredCount: 5 },
      statedTotals: [
        { marksHundredths: 4000, basis: "offered" },
        { marksHundredths: 2500, basis: "required" },
      ],
      items: [
        {
          id: EXAM_FIXTURE_IDS.candidates.evidenceSlot1Id,
          kind: "question",
          marksHundredths: 1000,
        },
        {
          id: EXAM_FIXTURE_IDS.candidates.evidenceSlot2Id,
          kind: "question",
          marksHundredths: 1500,
        },
        {
          id: EXAM_FIXTURE_IDS.candidates.evidenceSlot3Id,
          kind: "question",
          // Omitted because raw mark text was invalid ("-5 marks")
        },
      ],
    },
    {
      id: EXAM_FIXTURE_IDS.candidates.evidenceSec2Id,
      title: "Section B — Deep Nesting Evidence",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.candidates.evidenceGroupId,
          kind: "group",
          children: [
            {
              id: EXAM_FIXTURE_IDS.candidates.evidenceSubGroupId,
              kind: "group",
              statedTotals: [{ marksHundredths: 1200, basis: "unknown" }],
              children: [
                {
                  id: EXAM_FIXTURE_IDS.candidates.evidenceLeaf3Id,
                  kind: "question",
                  marksHundredths: 1200,
                },
              ],
            },
          ],
        },
      ],
    },
  ],
  extractionIssues: [
    {
      code: "TOTAL_MISMATCH",
      severity: "blocking",
      message: "Cover page and footer list conflicting required totals (50 vs 60 marks).",
      targetId: EXAM_FIXTURE_IDS.candidates.evidenceId,
      evidenceText: "Total Required: 50 marks / Paper Total: 60 marks",
    },
    {
      code: "SECTION_TOTAL_MISMATCH",
      severity: "warning",
      message: "Section A stated offered total disagrees with extracted items.",
      targetId: EXAM_FIXTURE_IDS.candidates.evidenceSec1Id,
    },
    {
      code: "INVALID_CHOICE_RULE",
      severity: "blocking",
      message: "Selection count cannot be satisfied.",
      targetId: EXAM_FIXTURE_IDS.candidates.evidenceSec1Id,
      evidenceText: "Answer any 5 of the following 3 questions.",
    },
    {
      code: "UNEQUAL_OPTIONAL_MARKS",
      severity: "blocking",
      message: "Optional section contains items with unequal marks (10 vs 15).",
      targetId: EXAM_FIXTURE_IDS.candidates.evidenceSec1Id,
    },
    {
      code: "INVALID_MARKS",
      severity: "blocking",
      message: "Extracted mark string is not a valid positive allocation.",
      targetId: EXAM_FIXTURE_IDS.candidates.evidenceSlot3Id,
      evidenceText: "[-5 marks]",
    },
    {
      code: "UNSUPPORTED_OPTIONAL_PATTERN",
      severity: "blocking",
      message: "Subquestion-level OR choice detected without a represented slot.",
      evidenceText: "Answer EITHER Q2(a) OR Q2(b).",
    },
    {
      code: "DEPTH_LIMIT_EXCEEDED",
      severity: "blocking",
      message: "Fourth-level subpart Q2(a)(i)(A) exceeds the 3-level hierarchy limit.",
      targetId: EXAM_FIXTURE_IDS.candidates.evidenceLeaf3Id,
      evidenceText: "2(a)(i)(A) Derive the recurrence.",
    },
    {
      code: "OTHER_EXTRACTION_ISSUE",
      severity: "warning",
      message: "Ambiguous footer note preserved for educator review.",
      evidenceText: "Formula sheet attached separately.",
    },
  ],
};

/**
 * Negative Candidate Fixtures — for testing invalid targetId resolution and duplicate IDs.
 */
export const invalidCandidateTargetFixture: ExamBlueprintCandidate = {
  ...validExtractedCandidateFixture,
  extractionIssues: [
    {
      code: "MISSING_MARKS",
      severity: "blocking",
      message: "Points to an entity ID that does not exist in this candidate.",
      targetId: EXAM_FIXTURE_IDS.candidates.unmatchedTargetId,
    },
  ],
};

export const duplicateCandidateIdFixture: ExamBlueprintCandidate = {
  ...validExtractedCandidateFixture,
  sections: [
    {
      ...validExtractedCandidateFixture.sections[0]!,
      items: [
        {
          id: EXAM_FIXTURE_IDS.candidates.validSlot1Id,
          kind: "question",
          marksHundredths: 800,
        },
        {
          id: EXAM_FIXTURE_IDS.candidates.validSlot1Id.toUpperCase(),
          kind: "question",
          marksHundredths: 1200,
        },
      ],
    },
  ],
};
