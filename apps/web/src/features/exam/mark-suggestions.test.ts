import { describe, expect, it } from "vitest";
import {
  ExamBlueprintCandidateSchema,
  createWorkingDraftFromCandidate,
  type ExamBlueprintCandidate,
} from "@paperforge/shared";
import { evaluateWorkingDraft, normalizeId } from "./blueprint-draft";
import { applyDraftLeafMarks, computeMarkFillPlans, splitMarkUnits } from "./mark-suggestions";

const uid = () => crypto.randomUUID();

function buildFixture(candidateInput: Record<string, unknown>) {
  const candidate: ExamBlueprintCandidate = ExamBlueprintCandidateSchema.parse(candidateInput);
  const draft = createWorkingDraftFromCandidate(candidate);
  const evaluation = evaluateWorkingDraft(draft, candidate);
  return { candidate, draft, evaluation };
}

describe("splitMarkUnits", () => {
  it("produces exact equal splits when cleanly divisible", () => {
    expect(splitMarkUnits(1500, 3)).toEqual([500, 500, 500]);
    expect(splitMarkUnits(6000, 15)).toEqual(Array.from({ length: 15 }, () => 400));
    expect(splitMarkUnits(500, 2)).toEqual([250, 250]);
    expect(splitMarkUnits(1000, 4)).toEqual([250, 250, 250, 250]);
  });

  it("prefers whole marks then half marks then hundredths with exact deterministic sums", () => {
    expect(splitMarkUnits(1000, 3)).toEqual([300, 300, 400]);
    expect(splitMarkUnits(500, 3)).toEqual([100, 200, 200]);
    expect(splitMarkUnits(250, 3)).toEqual([50, 100, 100]);
    expect(splitMarkUnits(100, 3)).toEqual([33, 33, 34]);
  });

  it("returns null when budget cannot assign at least 0.01 marks per part", () => {
    expect(splitMarkUnits(0, 2)).toBeNull();
    expect(splitMarkUnits(2, 3)).toBeNull();
    expect(splitMarkUnits(-100, 2)).toBeNull();
  });
});

describe("computeMarkFillPlans", () => {
  it("calculates an exact single missing mark inside a question group with printed total", () => {
    const groupId = uid();
    const missingLeafId = uid();
    const { candidate, draft, evaluation } = buildFixture({
      id: uid(),
      title: "Synthetic Group Calculation Exam",
      structuralSourceReferences: [{ documentId: uid() }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: groupId,
              kind: "group",
              statedTotals: [{ basis: "required", marksHundredths: 2000 }],
              children: [
                { id: uid(), kind: "question", marksHundredths: 800 },
                { id: uid(), kind: "question", marksHundredths: 700 },
                { id: missingLeafId, kind: "question" },
              ],
            },
          ],
        },
      ],
      extractionIssues: [],
    });

    const summary = computeMarkFillPlans(draft, candidate, evaluation);
    const plan = summary.plansByOwnerId.get(normalizeId(groupId));
    expect(plan).toMatchObject({
      ownerId: groupId,
      ownerKind: "group",
      kind: "calculated",
      printedTotalHundredths: 2000,
      assignedHundredths: 1500,
      remainingHundredths: 500,
      explanation: "Calculated: 5 marks (printed total 20 − 15 assigned)",
      allocations: [
        {
          leafId: missingLeafId,
          label: "Q1(c)",
          marksHundredths: 500,
          formattedMarks: "5",
        },
      ],
    });
    expect(
      summary.calculatedByLeafId.get(normalizeId(missingLeafId))?.allocation.formattedMarks,
    ).toBe("5");
  });

  it("suggests an exact split across 15 unmarked questions under a section total of 60 marks", () => {
    const sectionId = uid();
    const items = Array.from({ length: 15 }, () => ({ id: uid(), kind: "question" as const }));
    const { candidate, draft, evaluation } = buildFixture({
      id: uid(),
      title: "Synthetic Scanned Section Exam",
      structuralSourceReferences: [{ documentId: uid() }],
      sections: [
        {
          id: sectionId,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          statedTotals: [{ basis: "required", marksHundredths: 6000 }],
          items,
        },
      ],
      extractionIssues: [],
    });

    const summary = computeMarkFillPlans(draft, candidate, evaluation);
    const plan = summary.plansByOwnerId.get(normalizeId(sectionId));
    expect(plan?.kind).toBe("suggested");
    expect(plan?.allocations).toHaveLength(15);
    expect(plan?.allocations.every((a) => a.marksHundredths === 400)).toBe(true);
    expect(plan?.explanation).toContain("Suggested split (not printed)");
    expect(summary.calculatedByLeafId.size).toBe(0);

    // Applying all marks in one batch makes the draft structurally valid with exact 60 marks
    const updated = applyDraftLeafMarks(
      draft,
      new Map(plan!.allocations.map((a) => [a.leafId, a.formattedMarks])),
    );
    const nextEval = evaluateWorkingDraft(updated, candidate);
    expect(nextEval.isStructurallyValid).toBe(true);
    expect(nextEval.canonicalMarks?.requiredMarksHundredths).toBe(6000);
  });

  it("handles choose-N sections for both calculated single missing item and suggested multi-item split", () => {
    const sectionId = uid();
    const missingIds = [uid(), uid(), uid()];
    const { candidate, draft, evaluation } = buildFixture({
      id: uid(),
      title: "Synthetic Choose-3 Exam",
      structuralSourceReferences: [{ documentId: uid() }],
      sections: [
        {
          id: sectionId,
          title: "Section B",
          answeringPolicy: { mode: "choose", requiredCount: 3 },
          statedTotals: [{ basis: "required", marksHundredths: 3000 }],
          items: [
            { id: uid(), kind: "question", marksHundredths: 1000 },
            { id: uid(), kind: "question", marksHundredths: 1000 },
            { id: missingIds[0]!, kind: "question" },
            { id: missingIds[1]!, kind: "question" },
            { id: missingIds[2]!, kind: "question" },
          ],
        },
      ],
      extractionIssues: [],
    });

    const summary = computeMarkFillPlans(draft, candidate, evaluation);
    const plan = summary.plansByOwnerId.get(normalizeId(sectionId));
    expect(plan).toMatchObject({
      kind: "suggested",
      printedTotalHundredths: 3000,
    });
    expect(plan?.allocations.map((a) => a.marksHundredths)).toEqual([1000, 1000, 1000]);

    // Fill 2 of the 3 missing items -> remaining single missing item becomes calculated
    const twoFilled = applyDraftLeafMarks(
      draft,
      new Map([
        [missingIds[0]!, "10"],
        [missingIds[1]!, "10"],
      ]),
    );
    const evalTwo = evaluateWorkingDraft(twoFilled, candidate);
    const singleSummary = computeMarkFillPlans(twoFilled, candidate, evalTwo);
    const singlePlan = singleSummary.plansByOwnerId.get(normalizeId(sectionId));
    expect(singlePlan).toMatchObject({
      kind: "calculated",
      explanation: "Calculated: 10 marks (printed section total 30 ÷ 3 required questions)",
      allocations: [{ leafId: missingIds[2]!, marksHundredths: 1000, formattedMarks: "10" }],
    });
  });

  it("refuses to calculate or suggest when printed totals conflict, marks are invalid, or remainder is non-positive", () => {
    const conflictGroupId = uid();
    const invalidGroupId = uid();
    const overGroupId = uid();
    const invalidLeafId = uid();
    const { candidate, draft } = buildFixture({
      id: uid(),
      title: "Synthetic Guardrails Exam",
      structuralSourceReferences: [{ documentId: uid() }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: conflictGroupId,
              kind: "group",
              statedTotals: [
                { basis: "required", marksHundredths: 1000 },
                { basis: "required", marksHundredths: 1200 },
              ],
              children: [
                { id: uid(), kind: "question", marksHundredths: 400 },
                { id: uid(), kind: "question" },
              ],
            },
            {
              id: invalidGroupId,
              kind: "group",
              statedTotals: [{ basis: "required", marksHundredths: 1000 }],
              children: [
                { id: invalidLeafId, kind: "question", marksHundredths: 400 },
                { id: uid(), kind: "question" },
              ],
            },
            {
              id: overGroupId,
              kind: "group",
              statedTotals: [{ basis: "required", marksHundredths: 1000 }],
              children: [
                { id: uid(), kind: "question", marksHundredths: 1200 },
                { id: uid(), kind: "question" },
              ],
            },
          ],
        },
      ],
      extractionIssues: [],
    });

    const withInvalid = applyDraftLeafMarks(draft, new Map([[invalidLeafId, "0"]]));
    const evaluation = evaluateWorkingDraft(withInvalid, candidate);
    const summary = computeMarkFillPlans(withInvalid, candidate, evaluation);
    expect(summary.plansByOwnerId.size).toBe(0);
    expect(summary.calculatedByLeafId.size).toBe(0);
  });

  it("avoids duplicating a section-level suggestion when group totals already cover all unmarked leaves", () => {
    const sectionId = uid();
    const groupId = uid();
    const { candidate, draft, evaluation } = buildFixture({
      id: uid(),
      title: "Synthetic Tighter Scope Exam",
      structuralSourceReferences: [{ documentId: uid() }],
      sections: [
        {
          id: sectionId,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          statedTotals: [{ basis: "required", marksHundredths: 2000 }],
          items: [
            {
              id: groupId,
              kind: "group",
              statedTotals: [{ basis: "required", marksHundredths: 1500 }],
              children: [
                { id: uid(), kind: "question", marksHundredths: 500 },
                { id: uid(), kind: "question" },
                { id: uid(), kind: "question" },
              ],
            },
            { id: uid(), kind: "question", marksHundredths: 500 },
          ],
        },
      ],
      extractionIssues: [],
    });

    const summary = computeMarkFillPlans(draft, candidate, evaluation);
    expect(summary.plansByOwnerId.has(normalizeId(groupId))).toBe(true);
    expect(summary.plansByOwnerId.has(normalizeId(sectionId))).toBe(false);
  });
});
