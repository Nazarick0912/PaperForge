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
  const draft = createWorkingDraftFromCandidate(candidate, candidate.title);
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
  it.each([
    ["paper", [0, 1, 2, 3, 4]],
    ["section", [1, 2, 3, 4]],
    ["choose", [1, 2, 3, 4]],
    ["group", [2, 3, 4]],
    ["subgroup", [3, 4]],
  ] as const)("names the section of every part under a %s total", (owner, expected) => {
    const sectionIds = [uid(), uid().toUpperCase()] as const;
    const questions = Array.from({ length: 5 }, () => ({ id: uid(), kind: "question" }));
    const total = (...owners: string[]) =>
      owners.includes(owner)
        ? { statedTotals: [{ basis: "required", marksHundredths: 1200 }] }
        : {};
    const group = (level: string, children: unknown[]) => ({
      id: uid(),
      kind: "group",
      children,
      ...total(level),
    });
    const nested = group("group", [questions[2], group("subgroup", questions.slice(3))]);
    const { candidate, draft, evaluation } = buildFixture({
      id: uid(),
      title: "Synthetic Section Allocation Exam",
      structuralSourceReferences: [{ documentId: uid() }],
      ...total("paper"),
      sections: [
        { id: sectionIds[0], answeringPolicy: { mode: "all" }, items: [questions[0]] },
        {
          id: sectionIds[1],
          answeringPolicy:
            owner === "choose" ? { mode: "choose", requiredCount: 1 } : { mode: "all" },
          ...total("section", "choose"),
          items: [questions[1], nested],
        },
      ],
      extractionIssues: [],
    });
    const { plansByOwnerId } = computeMarkFillPlans(draft, candidate, evaluation);
    expect(
      [...plansByOwnerId.values()].map(({ allocations }) =>
        allocations.map(({ leafId, sectionId }) => [leafId, sectionId]),
      ),
    ).toEqual([expected.map((n) => [questions[n]!.id, sectionIds[n === 0 ? 0 : 1]])]);
  });

  it.each([
    [300, "Calculated: 1 mark (printed total 3 − 2 assigned)"],
    [250, "Calculated: 0.5 marks (printed total 2.5 − 2 assigned)"],
  ])("counts a calculated mark in words for a printed total of %i hundredths", (total, text) => {
    const { candidate, draft, evaluation } = buildFixture({
      id: uid(),
      title: "Synthetic Singular Mark Paper",
      structuralSourceReferences: [{ documentId: uid() }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: uid(),
              kind: "group",
              statedTotals: [{ basis: "required", marksHundredths: total }],
              children: [
                { id: uid(), kind: "question", marksHundredths: 200 },
                { id: uid(), kind: "question" },
              ],
            },
          ],
        },
      ],
      extractionIssues: [],
    });
    const plans = computeMarkFillPlans(draft, candidate, evaluation);
    expect([...plans.plansByOwnerId.values()].map((plan) => plan.explanation)).toEqual([text]);
  });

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

  it("respects child group printed totals inside a wider compulsory section without proposing contradictory marks", () => {
    const sectionId = uid();
    const groupId = uid();
    const q1aId = uid();
    const q1bId = uid();
    const q2Id = uid();
    const { candidate, draft, evaluation } = buildFixture({
      id: uid(),
      title: "Synthetic Scoped Section Total Exam",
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
              statedTotals: [{ basis: "required", marksHundredths: 800 }],
              children: [
                { id: q1aId, kind: "question" },
                { id: q1bId, kind: "question" },
              ],
            },
            { id: q2Id, kind: "question" },
          ],
        },
      ],
      extractionIssues: [],
    });

    const summary = computeMarkFillPlans(draft, candidate, evaluation);
    const groupPlan = summary.plansByOwnerId.get(normalizeId(groupId));
    expect(groupPlan?.kind).toBe("suggested");
    expect(groupPlan?.allocations.map((a) => a.marksHundredths)).toEqual([400, 400]);

    const sectionPlan = summary.plansByOwnerId.get(normalizeId(sectionId));
    expect(sectionPlan).toMatchObject({
      kind: "calculated",
      printedTotalHundredths: 2000,
      assignedHundredths: 800,
      remainingHundredths: 1200,
      explanation: "Calculated: 12 marks (printed total 20 − 8 assigned)",
      allocations: [{ leafId: q2Id, marksHundredths: 1200, formattedMarks: "12" }],
    });
    expect(summary.calculatedByLeafId.get(normalizeId(q2Id))?.allocation.formattedMarks).toBe("12");
  });

  it("refuses wider section and paper suggestions over a child group with conflicting printed totals", () => {
    const conflicting = [
      { basis: "required", marksHundredths: 1000 },
      { basis: "required", marksHundredths: 1200 },
    ];
    const total = [{ basis: "required", marksHundredths: 2000 }];
    const plansFor = (mode: "section" | "paper" | "choose") => {
      const { candidate, draft, evaluation } = buildFixture({
        id: uid(),
        title: "Synthetic Conflicting Child Total Exam",
        structuralSourceReferences: [{ documentId: uid() }],
        ...(mode === "paper" ? { statedTotals: total } : {}),
        sections: [
          {
            id: uid(),
            title: "Section A",
            answeringPolicy:
              mode === "choose" ? { mode: "choose", requiredCount: 1 } : { mode: "all" },
            ...(mode === "paper" ? {} : { statedTotals: total }),
            items: [
              {
                id: uid(),
                kind: "group",
                statedTotals: conflicting,
                children: [
                  { id: uid(), kind: "question" },
                  { id: uid(), kind: "question" },
                ],
              },
              { id: uid(), kind: "question" },
            ],
          },
        ],
        extractionIssues: [],
      });
      return computeMarkFillPlans(draft, candidate, evaluation).plansByOwnerId.size;
    };
    expect(plansFor("section")).toBe(0);
    expect(plansFor("paper")).toBe(0);
    expect(plansFor("choose")).toBe(0);
  });

  it("only offers a choose-N section split when subgroup printed totals reach the per-question mark", () => {
    const plansFor = (siblingMarks: number, questionTotal?: number) => {
      const sectionId = uid();
      const subgroupId = uid();
      const { candidate, draft, evaluation } = buildFixture({
        id: uid(),
        title: "Synthetic Nested Choose-N Exam",
        structuralSourceReferences: [{ documentId: uid() }],
        sections: [
          {
            id: sectionId,
            title: "Section B",
            answeringPolicy: { mode: "choose", requiredCount: 2 },
            statedTotals: [{ basis: "required", marksHundredths: 2000 }],
            items: [
              {
                id: uid(),
                kind: "group",
                ...(questionTotal
                  ? { statedTotals: [{ basis: "required", marksHundredths: questionTotal }] }
                  : {}),
                children: [
                  {
                    id: subgroupId,
                    kind: "group",
                    statedTotals: [{ basis: "required", marksHundredths: 500 }],
                    children: [
                      { id: uid(), kind: "question" },
                      { id: uid(), kind: "question" },
                    ],
                  },
                  { id: uid(), kind: "question", marksHundredths: siblingMarks },
                ],
              },
              { id: uid(), kind: "question" },
              { id: uid(), kind: "question" },
            ],
          },
        ],
        extractionIssues: [],
      });
      const { plansByOwnerId } = computeMarkFillPlans(draft, candidate, evaluation);
      expect(plansByOwnerId.has(normalizeId(subgroupId))).toBe(true);
      return plansByOwnerId.get(normalizeId(sectionId))?.allocations.map((a) => a.marksHundredths);
    };
    expect(plansFor(200)).toBeUndefined();
    expect(plansFor(200, 1000)).toBeUndefined();
    expect(plansFor(500)).toEqual([1000, 1000]);
  });

  it("includes sibling subtraction in grouped choose-N calculated explanation and validates choose-N edits + overflow safely", () => {
    const sectionId = uid();
    const missingPartId = uid();
    const { candidate, draft, evaluation } = buildFixture({
      id: uid(),
      title: "Synthetic Grouped Choose-N Exam",
      structuralSourceReferences: [{ documentId: uid() }],
      sections: [
        {
          id: sectionId,
          title: "Section B",
          answeringPolicy: { mode: "choose", requiredCount: 2 },
          statedTotals: [{ basis: "required", marksHundredths: 2000 }],
          items: [
            {
              id: uid(),
              kind: "group",
              children: [
                { id: uid(), kind: "question", marksHundredths: 400 },
                { id: missingPartId, kind: "question" },
              ],
            },
            { id: uid(), kind: "question", marksHundredths: 1000 },
            { id: uid(), kind: "question", marksHundredths: 1000 },
          ],
        },
      ],
      extractionIssues: [],
    });

    const summary = computeMarkFillPlans(draft, candidate, evaluation);
    const plan = summary.plansByOwnerId.get(normalizeId(sectionId));
    expect(plan).toMatchObject({
      kind: "calculated",
      explanation:
        "Calculated: 6 marks (10 per question from printed section total 20 ÷ 2 required − 4 assigned)",
      allocations: [{ leafId: missingPartId, marksHundredths: 600, formattedMarks: "6" }],
    });
  });
});
