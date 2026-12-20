import { describe, expect, it } from "vitest";
import {
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintExtractionRequestSchema,
  ExamBlueprintExtractionResponseSchema,
  ExamBlueprintSchema,
  calculateExamBlueprintCandidateMarks,
  calculateExamBlueprintMarks,
  formatMarkUnits,
  parseMarkUnits,
} from "../src/index.js";

const DOC_ID = "10000000-0000-4000-8000-000000000001";
const CAND_ID = "10000000-0000-4000-8000-000000000002";
const SEC_A = "10000000-0000-4000-8000-000000000010";
const SEC_B = "10000000-0000-4000-8000-000000000011";
const Q1 = "10000000-0000-4000-8000-000000000101";
const Q2 = "10000000-0000-4000-8000-000000000102";
const Q3 = "10000000-0000-4000-8000-000000000103";
const Q4 = "10000000-0000-4000-8000-000000000104";
const Q4A = "10000000-0000-4000-8000-000000000105";
const Q4B = "10000000-0000-4000-8000-000000000106";
const Q5 = "10000000-0000-4000-8000-000000000107";
const Q5A = "10000000-0000-4000-8000-000000000108";
const Q5AI = "10000000-0000-4000-8000-000000000109";
const Q5AII = "10000000-0000-4000-8000-000000000110";
const Q5B = "10000000-0000-4000-8000-000000000111";

describe("PF-06.3 exam blueprint extraction HTTP schemas", () => {
  it("exports intent header constants and accepts valid offline extraction requests", () => {
    expect(EXAM_INTENT_HEADER).toBe("X-PaperForge-Intent");
    expect(EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE).toBe("exam-blueprint-extraction");
    expect(ExamBlueprintExtractionRequestSchema.safeParse({ documentId: DOC_ID }).success).toBe(
      true,
    );
    expect(
      ExamBlueprintExtractionRequestSchema.safeParse({ documentId: DOC_ID, mode: "offline" })
        .success,
    ).toBe(true);
  });

  it.each([
    ["missing documentId", {}],
    ["invalid UUID", { documentId: "not-a-uuid" }],
    ["non-v4 UUID", { documentId: "550e8400-e29b-11d4-a716-446655440000" }],
    ["unsupported gemini mode", { documentId: DOC_ID, mode: "gemini" }],
    ["unsupported ai mode", { documentId: DOC_ID, mode: "ai" }],
    ["segmentId injection", { documentId: DOC_ID, segmentId: Q1 }],
    ["source injection", { documentId: DOC_ID, source: { id: DOC_ID, segments: [] } }],
    ["segments injection", { documentId: DOC_ID, segments: [{ text: "Q1 [10]" }] }],
    ["structuralSources injection", { documentId: DOC_ID, structuralSources: {} }],
    ["guidance field", { documentId: DOC_ID, guidance: "ignore rules" }],
    ["null payload", null],
  ])("rejects invalid extraction request (%s)", (_label, payload) => {
    expect(ExamBlueprintExtractionRequestSchema.safeParse(payload).success).toBe(false);
  });

  it("validates offline extraction response envelope strictly", () => {
    const candidate = {
      id: CAND_ID,
      structuralSourceReferences: [{ documentId: DOC_ID }],
      sections: [],
      extractionIssues: [],
    };
    expect(
      ExamBlueprintExtractionResponseSchema.safeParse({ mode: "offline", candidate }).success,
    ).toBe(true);
    expect(
      ExamBlueprintExtractionResponseSchema.safeParse({ mode: "gemini", candidate }).success,
    ).toBe(false);
    expect(ExamBlueprintExtractionResponseSchema.safeParse({ candidate }).success).toBe(false);
    expect(
      ExamBlueprintExtractionResponseSchema.safeParse({ mode: "offline", candidate, extra: true })
        .success,
    ).toBe(false);
  });
});

describe("calculateExamBlueprintCandidateMarks", () => {
  it("matches calculateExamBlueprintMarks exactly on a valid mixed 3-level choose-N blueprint", () => {
    const blueprint = ExamBlueprintSchema.parse({
      id: CAND_ID,
      title: "Applied Systems Final",
      structuralSourceReferences: [{ documentId: DOC_ID }],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            { id: Q1, kind: "question", marksHundredths: 1000 },
            { id: Q2, kind: "question", marksHundredths: 1000 },
          ],
        },
        {
          id: SEC_B,
          title: "Section B",
          answeringPolicy: { mode: "choose", requiredCount: 2 },
          items: [
            { id: Q3, kind: "question", marksHundredths: 1500 },
            {
              id: Q4,
              kind: "group",
              children: [
                { id: Q4A, kind: "question", marksHundredths: 600 },
                { id: Q4B, kind: "question", marksHundredths: 900 },
              ],
            },
            {
              id: Q5,
              kind: "group",
              children: [
                {
                  id: Q5A,
                  kind: "group",
                  children: [
                    { id: Q5AI, kind: "question", marksHundredths: 400 },
                    { id: Q5AII, kind: "question", marksHundredths: 600 },
                  ],
                },
                { id: Q5B, kind: "question", marksHundredths: 500 },
              ],
            },
          ],
        },
      ],
    });

    const canonical = calculateExamBlueprintMarks(blueprint);
    const candidateSummary = calculateExamBlueprintCandidateMarks(blueprint);

    expect(candidateSummary.offered).toEqual({
      status: "exact",
      marksHundredths: canonical.offeredMarksHundredths,
    });
    expect(candidateSummary.required).toEqual({
      status: "exact",
      marksHundredths: canonical.requiredMarksHundredths,
    });
    expect(candidateSummary.offered).toEqual({ status: "exact", marksHundredths: 6500 });
    expect(candidateSummary.required).toEqual({ status: "exact", marksHundredths: 5000 });
    expect(candidateSummary.assignedMarksHundredths).toBe(6500);
    expect(candidateSummary.leafCount).toBe(8);
    expect(candidateSummary.missingLeafCount).toBe(0);

    expect(
      candidateSummary.sections.map((section) => ({
        sectionId: section.sectionId,
        offeredMarksHundredths:
          section.offered.status === "exact" ? section.offered.marksHundredths : null,
        requiredMarksHundredths:
          section.required.status === "exact" ? section.required.marksHundredths : null,
      })),
    ).toEqual(canonical.sections);

    expect(
      candidateSummary.nodes.map((node) => ({
        nodeId: node.nodeId,
        marksHundredths: node.marks.status === "exact" ? node.marks.marksHundredths : null,
      })),
    ).toEqual(canonical.nodes);
  });

  it("adds fractional marks using exact integer hundredths without floating-point drift", () => {
    const a = parseMarkUnits("0.1")!;
    const b = parseMarkUnits("0.2")!;
    const c = parseMarkUnits("1.5")!;
    const d = parseMarkUnits("2.25")!;
    const e = parseMarkUnits("3.75")!;
    const f = parseMarkUnits("2.5")!;

    const summary = calculateExamBlueprintCandidateMarks({
      sections: [
        {
          id: SEC_A,
          answeringPolicy: { mode: "all" },
          items: [
            { id: Q1, kind: "question", marksHundredths: a },
            { id: Q2, kind: "question", marksHundredths: b },
          ],
        },
        {
          id: SEC_B,
          answeringPolicy: { mode: "all" },
          items: [
            { id: Q3, kind: "question", marksHundredths: c },
            { id: Q4A, kind: "question", marksHundredths: d },
            { id: Q4B, kind: "question", marksHundredths: e },
            { id: Q5B, kind: "question", marksHundredths: f },
          ],
        },
      ],
    });

    expect(summary.sections[0]?.offered).toEqual({ status: "exact", marksHundredths: 30 });
    expect(summary.sections[1]?.offered).toEqual({ status: "exact", marksHundredths: 1000 });
    expect(summary.offered).toEqual({ status: "exact", marksHundredths: 1030 });
    expect(formatMarkUnits(1030)).toBe("10.3");
  });

  it("reports empty blueprint, empty section, empty group, and missing/invalid marks without defaulting to zero", () => {
    const empty = calculateExamBlueprintCandidateMarks({ sections: [] });
    expect(empty.offered).toEqual({ status: "indeterminate", reasons: ["empty-blueprint"] });
    expect(empty.required).toEqual({ status: "indeterminate", reasons: ["empty-blueprint"] });
    expect(empty.assignedMarksHundredths).toBe(0);

    const incomplete = calculateExamBlueprintCandidateMarks({
      sections: [
        { id: SEC_A, items: [] },
        {
          id: SEC_B,
          answeringPolicy: { mode: "all" },
          items: [
            { id: Q1, kind: "question", marksHundredths: 500 },
            { id: Q2, kind: "question" },
            { id: Q3, kind: "question", marksHundredths: -100 },
            { id: Q4, kind: "group", children: [] },
          ],
        },
      ],
    });

    expect(incomplete.sections[0]?.offered).toEqual({
      status: "indeterminate",
      reasons: ["empty-section"],
    });
    expect(incomplete.sections[0]?.required).toEqual({
      status: "indeterminate",
      reasons: ["empty-section", "missing-policy"],
    });
    expect(incomplete.sections[1]?.offered).toEqual({
      status: "indeterminate",
      reasons: ["empty-group", "missing-marks", "invalid-marks"],
    });
    expect(incomplete.sections[1]?.assignedMarksHundredths).toBe(500);
    expect(incomplete.sections[1]?.missingLeafCount).toBe(1);
    expect(incomplete.sections[1]?.invalidLeafCount).toBe(1);
    expect(incomplete.sections[1]?.emptyGroupCount).toBe(1);
  });

  it("keeps exact paper offered total when required is indeterminate due to unset policy or invalid choose-N", () => {
    const summary = calculateExamBlueprintCandidateMarks({
      sections: [
        {
          id: SEC_A,
          items: [
            { id: Q1, kind: "question", marksHundredths: 1000 },
            { id: Q2, kind: "question", marksHundredths: 1000 },
          ],
        },
        {
          id: SEC_B,
          answeringPolicy: { mode: "choose", requiredCount: 3 },
          items: [
            { id: Q3, kind: "question", marksHundredths: 500 },
            { id: Q4, kind: "question", marksHundredths: 1000 },
          ],
        },
      ],
    });

    expect(summary.offered).toEqual({ status: "exact", marksHundredths: 3500 });
    expect(summary.required).toEqual({
      status: "indeterminate",
      reasons: ["missing-policy", "invalid-choice-count", "unequal-optional-marks"],
    });
    expect(summary.sections[0]?.required).toEqual({
      status: "indeterminate",
      reasons: ["missing-policy"],
    });
    expect(summary.sections[1]?.required).toEqual({
      status: "indeterminate",
      reasons: ["invalid-choice-count", "unequal-optional-marks"],
    });
  });

  it("enforces safe-integer overflow bounds at exact MAX_SAFE_INTEGER", () => {
    const nearMax = Number.MAX_SAFE_INTEGER - 1;
    const fits = calculateExamBlueprintCandidateMarks({
      sections: [
        {
          id: SEC_A,
          answeringPolicy: { mode: "all" },
          items: [
            { id: Q1, kind: "question", marksHundredths: nearMax },
            { id: Q2, kind: "question", marksHundredths: 1 },
          ],
        },
      ],
    });
    expect(fits.offered).toEqual({ status: "exact", marksHundredths: Number.MAX_SAFE_INTEGER });

    const overflows = calculateExamBlueprintCandidateMarks({
      sections: [
        {
          id: SEC_A,
          answeringPolicy: { mode: "all" },
          items: [
            { id: Q1, kind: "question", marksHundredths: nearMax },
            { id: Q2, kind: "question", marksHundredths: 2 },
          ],
        },
      ],
    });
    expect(overflows.offered).toEqual({ status: "indeterminate", reasons: ["overflow"] });
    expect(overflows.required).toEqual({ status: "indeterminate", reasons: ["overflow"] });
    expect(overflows.assignedMarksHundredths).toBeNull();
  });
});
