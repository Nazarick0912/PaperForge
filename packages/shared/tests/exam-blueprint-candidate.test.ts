import { describe, expect, it } from "vitest";
import {
  ExamBlueprintCandidateGroupSlotSchema,
  ExamBlueprintCandidateItemSchema,
  ExamBlueprintCandidateLeafSlotSchema,
  ExamBlueprintCandidateSchema,
  ExamBlueprintCandidateSectionSchema,
  ExamBlueprintCandidateSubGroupSlotSchema,
  ExamBlueprintCandidateSubItemSchema,
  ExamBlueprintExtractionIssueCodeSchema,
  ExamBlueprintExtractionIssueSchema,
  ExamBlueprintSchema,
  StatedMarkTotalSchema,
  type ExamBlueprint,
  type ExamBlueprintCandidate,
} from "../src/index.js";
import {
  EXAM_FIXTURE_IDS,
  duplicateCandidateIdFixture,
  incompleteCandidateFixture,
  invalidCandidateTargetFixture,
  richEvidenceCandidateFixture,
  validExtractedCandidateFixture,
} from "./fixtures/exams/index.js";

describe("StatedMarkTotalSchema and ExamBlueprintExtractionIssueSchema", () => {
  it("accepts offered, required, and unknown stated-total bases", () => {
    for (const basis of ["offered", "required", "unknown"] as const) {
      const result = StatedMarkTotalSchema.safeParse({ marksHundredths: 5000, basis });
      expect(result.success).toBe(true);
    }
  });

  it("rejects invalid stated-total basis, nonpositive marks, or unknown keys", () => {
    expect(StatedMarkTotalSchema.safeParse({ marksHundredths: 5000, basis: "total" }).success).toBe(
      false,
    );
    expect(StatedMarkTotalSchema.safeParse({ marksHundredths: 0, basis: "required" }).success).toBe(
      false,
    );
    expect(
      StatedMarkTotalSchema.safeParse({ marksHundredths: 5000, basis: "offered", extra: 1 })
        .success,
    ).toBe(false);
  });

  it("supports all 13 approved extraction issue codes and rejects unknown codes", () => {
    const approvedCodes = [
      "MISSING_MARKS",
      "INVALID_MARKS",
      "UNREADABLE_STRUCTURE",
      "TOTAL_MISMATCH",
      "SECTION_TOTAL_MISMATCH",
      "GROUP_TOTAL_MISMATCH",
      "UNEQUAL_OPTIONAL_MARKS",
      "INVALID_CHOICE_RULE",
      "UNSUPPORTED_OPTIONAL_PATTERN",
      "DEPTH_LIMIT_EXCEEDED",
      "EMPTY_SECTION",
      "EMPTY_GROUP",
      "OTHER_EXTRACTION_ISSUE",
    ] as const;

    expect(ExamBlueprintExtractionIssueCodeSchema.options).toEqual(approvedCodes);
    expect(ExamBlueprintExtractionIssueCodeSchema.safeParse("UNKNOWN_CODE").success).toBe(false);
  });

  it("requires explicit severity and preserves evidenceText verbatim", () => {
    const validIssue = ExamBlueprintExtractionIssueSchema.safeParse({
      code: "INVALID_CHOICE_RULE",
      severity: "blocking",
      message: "Selection count cannot be satisfied.",
      evidenceText: "  Answer any 5 of the following 3 questions.\n",
    });

    expect(validIssue.success).toBe(true);
    if (validIssue.success) {
      expect(validIssue.data.evidenceText).toBe("  Answer any 5 of the following 3 questions.\n");
    }

    // Missing severity rejected
    expect(
      ExamBlueprintExtractionIssueSchema.safeParse({
        code: "MISSING_MARKS",
        message: "Missing mark allocation",
      }).success,
    ).toBe(false);

    // Invalid severity rejected
    expect(
      ExamBlueprintExtractionIssueSchema.safeParse({
        code: "MISSING_MARKS",
        severity: "error",
        message: "Missing mark allocation",
      }).success,
    ).toBe(false);

    // Blank evidenceText rejected
    expect(
      ExamBlueprintExtractionIssueSchema.safeParse({
        code: "MISSING_MARKS",
        severity: "warning",
        message: "Missing mark allocation",
        evidenceText: "   ",
      }).success,
    ).toBe(false);
  });
});

describe("ExamBlueprintCandidateSchema — tolerant extraction evidence", () => {
  it("accepts clean, incomplete, and rich-evidence candidate fixtures verbatim", () => {
    for (const fixture of [
      validExtractedCandidateFixture,
      incompleteCandidateFixture,
      richEvidenceCandidateFixture,
    ]) {
      const result = ExamBlueprintCandidateSchema.safeParse(fixture);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(fixture);
      }
    }
  });

  it("accepts empty candidate sections array and empty groups while preserving missing marks as absent", () => {
    const emptyCandidate: ExamBlueprintCandidate = {
      id: EXAM_FIXTURE_IDS.candidates.incompleteId,
      structuralSourceReferences: [],
      sections: [],
      extractionIssues: [
        {
          code: "UNREADABLE_STRUCTURE",
          severity: "blocking",
          message: "No sections could be extracted from the reference document.",
        },
      ],
    };

    const parsed = ExamBlueprintCandidateSchema.safeParse(emptyCandidate);
    expect(parsed.success).toBe(true);

    const missingMarkLeaf = ExamBlueprintCandidateLeafSlotSchema.safeParse({
      id: EXAM_FIXTURE_IDS.candidates.incompleteSlotMissingMarksId,
      kind: "question",
    });
    expect(missingMarkLeaf.success).toBe(true);
    if (missingMarkLeaf.success) {
      expect("marksHundredths" in missingMarkLeaf.data).toBe(false);
    }

    expect(
      ExamBlueprintCandidateGroupSlotSchema.safeParse({
        id: EXAM_FIXTURE_IDS.candidates.incompleteEmptyGroupId,
        kind: "group",
        children: [],
      }).success,
    ).toBe(true);

    expect(
      ExamBlueprintCandidateSubGroupSlotSchema.safeParse({
        id: EXAM_FIXTURE_IDS.candidates.evidenceSubGroupId,
        kind: "group",
        children: [],
      }).success,
    ).toBe(true);
  });

  it("preserves aggregate-overflow candidate evidence without rejecting for aggregate overflow", () => {
    const overflowCandidate: ExamBlueprintCandidate = {
      id: EXAM_FIXTURE_IDS.candidates.evidenceId,
      title: "Candidate with individually valid marks exceeding safe sum",
      structuralSourceReferences: [],
      sections: [
        {
          id: EXAM_FIXTURE_IDS.candidates.evidenceSec1Id,
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: EXAM_FIXTURE_IDS.candidates.evidenceSlot1Id,
              kind: "question",
              marksHundredths: Number.MAX_SAFE_INTEGER,
            },
            {
              id: EXAM_FIXTURE_IDS.candidates.evidenceSlot2Id,
              kind: "question",
              marksHundredths: Number.MAX_SAFE_INTEGER,
            },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "TOTAL_MISMATCH",
          severity: "blocking",
          message: "Corrupted numeric marks recovered from OCR-like text require manual fix.",
        },
      ],
    };

    expect(ExamBlueprintCandidateSchema.safeParse(overflowCandidate).success).toBe(true);
  });

  it("rejects invalid typed marks, invalid typed answering policies, empty statedTotals, and old statedTotalMarksHundredths", () => {
    // Zero, negative, NaN, and string marks rejected inside typed field
    for (const badMark of [0, -500, 2.5, Number.NaN, "500"]) {
      expect(
        ExamBlueprintCandidateLeafSlotSchema.safeParse({
          id: EXAM_FIXTURE_IDS.candidates.incompleteSlotMissingMarksId,
          kind: "question",
          marksHundredths: badMark,
        }).success,
      ).toBe(false);
    }

    // Structurally invalid answeringPolicy rejected
    expect(
      ExamBlueprintCandidateSectionSchema.safeParse({
        id: EXAM_FIXTURE_IDS.candidates.evidenceSec1Id,
        answeringPolicy: { mode: "choose", requiredCount: 0 },
        items: [],
      }).success,
    ).toBe(false);

    // Empty statedTotals rejected on root, section, and groups
    expect(
      ExamBlueprintCandidateSchema.safeParse({
        ...validExtractedCandidateFixture,
        statedTotals: [],
      }).success,
    ).toBe(false);

    expect(
      ExamBlueprintCandidateSectionSchema.safeParse({
        id: EXAM_FIXTURE_IDS.candidates.validSec1Id,
        statedTotals: [],
        items: [],
      }).success,
    ).toBe(false);

    // Old ambiguous field strictly rejected
    expect(
      ExamBlueprintCandidateSchema.safeParse({
        ...validExtractedCandidateFixture,
        statedTotalMarksHundredths: 2000,
      }).success,
    ).toBe(false);
  });

  it("enforces case-insensitive targetId resolution, owned ID uniqueness, and max depth 3", () => {
    // Case-insensitive valid targetId passes
    const upperTargetId = EXAM_FIXTURE_IDS.candidates.validSlot1Id.toUpperCase();
    expect(upperTargetId).not.toBe(EXAM_FIXTURE_IDS.candidates.validSlot1Id);
    const upperCaseTargetResult = ExamBlueprintCandidateSchema.safeParse({
      ...validExtractedCandidateFixture,
      extractionIssues: [
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Note on slot 1.",
          targetId: upperTargetId,
        },
      ],
    });
    expect(upperCaseTargetResult.success).toBe(true);

    // Unresolvable targetId rejected
    const invalidTargetResult = ExamBlueprintCandidateSchema.safeParse(
      invalidCandidateTargetFixture,
    );
    expect(invalidTargetResult.success).toBe(false);
    if (!invalidTargetResult.success) {
      expect(
        invalidTargetResult.error.issues.some(
          (i) => i.path.join(".") === "extractionIssues.0.targetId",
        ),
      ).toBe(true);
    }

    // Duplicate case-variant candidate entity IDs rejected
    const dupResult = ExamBlueprintCandidateSchema.safeParse(duplicateCandidateIdFixture);
    expect(dupResult.success).toBe(false);
    if (!dupResult.success) {
      expect(dupResult.error.issues.some((i) => i.path.join(".") === "sections.0.items.1.id")).toBe(
        true,
      );
    }

    // Fourth-level candidate object rejected
    const depth4Candidate = {
      id: EXAM_FIXTURE_IDS.candidates.evidenceId,
      structuralSourceReferences: [],
      sections: [
        {
          id: EXAM_FIXTURE_IDS.candidates.evidenceSec2Id,
          items: [
            {
              id: EXAM_FIXTURE_IDS.candidates.evidenceGroupId,
              kind: "group",
              children: [
                {
                  id: EXAM_FIXTURE_IDS.candidates.evidenceSubGroupId,
                  kind: "group",
                  children: [
                    {
                      id: EXAM_FIXTURE_IDS.extra.extraGroupId,
                      kind: "group",
                      children: [
                        {
                          id: EXAM_FIXTURE_IDS.candidates.evidenceLeaf3Id,
                          kind: "question",
                          marksHundredths: 500,
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      extractionIssues: [],
    };
    expect(ExamBlueprintCandidateSchema.safeParse(depth4Candidate).success).toBe(false);
    expect(
      ExamBlueprintCandidateItemSchema.safeParse(depth4Candidate.sections[0]!.items[0]).success,
    ).toBe(false);
    expect(
      ExamBlueprintCandidateSubItemSchema.safeParse(
        depth4Candidate.sections[0]!.items[0]!.children[0],
      ).success,
    ).toBe(false);
  });

  it("demonstrates structural field-selection representation of a clean candidate as a valid ExamBlueprint without educator changes", () => {
    // Raw candidate with extraction fields is rejected directly by ExamBlueprintSchema
    expect(ExamBlueprintSchema.safeParse(validExtractedCandidateFixture).success).toBe(false);

    // Test-local explicit field selection (NOT a production utility and NOT educator confirmation)
    const promotedBlueprint: ExamBlueprint = {
      id: validExtractedCandidateFixture.id,
      title: validExtractedCandidateFixture.title!,
      targetDifficulty: validExtractedCandidateFixture.targetDifficulty,
      structuralSourceReferences: validExtractedCandidateFixture.structuralSourceReferences,
      sections: validExtractedCandidateFixture.sections.map((section) => ({
        id: section.id,
        title: section.title!,
        instructions: section.instructions,
        answeringPolicy: section.answeringPolicy!,
        items: section.items.map((item) => {
          if (item.kind !== "question") {
            throw new Error("Expected leaf items in clean candidate fixture");
          }
          return {
            id: item.id,
            kind: "question" as const,
            marksHundredths: item.marksHundredths!,
            cognitiveLevel: item.cognitiveLevel,
            difficulty: item.difficulty,
          };
        }),
      })),
    };

    const parsed = ExamBlueprintSchema.safeParse(promotedBlueprint);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.id).toBe(validExtractedCandidateFixture.id);
      expect(parsed.data.sections[0]?.id).toBe(validExtractedCandidateFixture.sections[0]?.id);
    }
  });

  it("handles malformed JSON-compatible candidate inputs cleanly via safeParse", () => {
    for (const payload of [
      null,
      undefined,
      "candidate",
      [],
      {},
      {
        id: 42,
        structuralSourceReferences: [],
        sections: [{ id: null, items: [{ kind: "unknown" }] }],
        extractionIssues: [{ code: "MISSING_MARKS", severity: "blocking", targetId: 99 }],
      },
    ]) {
      expect(() => ExamBlueprintCandidateSchema.safeParse(payload)).not.toThrow();
      expect(ExamBlueprintCandidateSchema.safeParse(payload).success).toBe(false);
    }
  });
});
