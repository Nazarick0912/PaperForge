import { describe, expect, it } from "vitest";
import {
  ExamAssessmentSchema,
  ExamLeafQuestionSchema,
  ExamMarkingCriterionSchema,
  ExamMarkingGuidanceSchema,
  ExamQuestionGroupSchema,
  ExamQuestionItemSchema,
  ExamSectionSchema,
  ExamSubquestionGroupSchema,
  ExamSubquestionItemSchema,
  calculateExamAssessmentMarks,
  sourceReferenceResolves,
  type ExamAssessment,
  type ExamLeafQuestion,
} from "../src/index.js";
import {
  invalidSourceReferenceListExamples,
  malformedLatexContentFixture,
  plainTextContentFixture,
} from "./fixtures/assessments/index.js";
import {
  EXAM_FIXTURE_IDS,
  scenarioAAssessmentFixture,
  scenarioBAssessmentFixture,
  scenarioCAssessmentFixture,
  scenarioDAssessmentFixture,
  scenarioEAssessmentFixture,
  scenarioFAssessmentFixture,
  scenarioGAssessmentFixture,
  scenarioHAssessmentFixture,
  scenarioIAssessmentFixture,
  scenarioJAssessmentFixture,
  scenarioKPostHandoffEditedFixture,
} from "./fixtures/exams/index.js";
import { readableDocxFixture, readablePdfFixture } from "./fixtures/source-documents/index.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

describe("ExamMarkingCriterionSchema and ExamMarkingGuidanceSchema", () => {
  it("accepts valid descriptive and criteria marking guidance", () => {
    const descriptive = ExamMarkingGuidanceSchema.safeParse({
      mode: "descriptive",
      modelAnswer: plainTextContentFixture,
      guidance: plainTextContentFixture,
    });
    expect(descriptive.success).toBe(true);

    const criteria = ExamMarkingGuidanceSchema.safeParse({
      mode: "criteria",
      modelAnswer: plainTextContentFixture,
      criteria: [
        {
          id: EXAM_FIXTURE_IDS.scenarioH.crit1Id,
          description: plainTextContentFixture,
          marksHundredths: 300,
        },
      ],
      notes: plainTextContentFixture,
    });
    expect(criteria.success).toBe(true);
  });

  it("rejects empty criteria, duplicate case-variant criterion IDs, mixed mode fields, and invalid allocations", () => {
    expect(
      ExamMarkingGuidanceSchema.safeParse({
        mode: "criteria",
        modelAnswer: plainTextContentFixture,
        criteria: [],
      }).success,
    ).toBe(false);

    const upperCritId = EXAM_FIXTURE_IDS.scenarioH.crit1Id.toUpperCase();
    expect(upperCritId).not.toBe(EXAM_FIXTURE_IDS.scenarioH.crit1Id);
    const duplicateCrit = ExamMarkingGuidanceSchema.safeParse({
      mode: "criteria",
      modelAnswer: plainTextContentFixture,
      criteria: [
        {
          id: EXAM_FIXTURE_IDS.scenarioH.crit1Id,
          description: plainTextContentFixture,
          marksHundredths: 500,
        },
        {
          id: upperCritId,
          description: plainTextContentFixture,
          marksHundredths: 500,
        },
      ],
    });
    expect(duplicateCrit.success).toBe(false);
    if (!duplicateCrit.success) {
      expect(duplicateCrit.error.issues.some((i) => i.path.join(".") === "criteria.1.id")).toBe(
        true,
      );
    }

    // Descriptive mode rejects criteria array
    expect(
      ExamMarkingGuidanceSchema.safeParse({
        mode: "descriptive",
        modelAnswer: plainTextContentFixture,
        guidance: plainTextContentFixture,
        criteria: [],
      }).success,
    ).toBe(false);

    // Criteria mode rejects descriptive guidance field
    expect(
      ExamMarkingGuidanceSchema.safeParse({
        mode: "criteria",
        modelAnswer: plainTextContentFixture,
        guidance: plainTextContentFixture,
        criteria: [
          {
            id: EXAM_FIXTURE_IDS.scenarioH.crit1Id,
            description: plainTextContentFixture,
            marksHundredths: 500,
          },
        ],
      }).success,
    ).toBe(false);

    // Missing or nonpositive criterion marks rejected
    expect(
      ExamMarkingCriterionSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioH.crit1Id,
        description: plainTextContentFixture,
      }).success,
    ).toBe(false);
    expect(
      ExamMarkingCriterionSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioH.crit1Id,
        description: plainTextContentFixture,
        marksHundredths: 0,
      }).success,
    ).toBe(false);
    expect(
      ExamMarkingCriterionSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioH.crit1Id,
        description: plainTextContentFixture,
        marksHundredths: -100,
      }).success,
    ).toBe(false);

    // Criterion sum overflow inside marking guidance rejected
    expect(
      ExamMarkingGuidanceSchema.safeParse({
        mode: "criteria",
        modelAnswer: plainTextContentFixture,
        criteria: [
          {
            id: EXAM_FIXTURE_IDS.scenarioH.crit1Id,
            description: plainTextContentFixture,
            marksHundredths: 9007199254740990,
          },
          {
            id: EXAM_FIXTURE_IDS.scenarioH.crit2Id,
            description: plainTextContentFixture,
            marksHundredths: 2,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("preserves nonblank malformed LaTeX inside prompts, answers, and criteria per PF-02.3", () => {
    const leaf = ExamLeafQuestionSchema.safeParse({
      ...(scenarioHAssessmentFixture.sections[0]!.items[0] as ExamLeafQuestion),
      prompt: malformedLatexContentFixture,
      marking: {
        mode: "descriptive",
        modelAnswer: malformedLatexContentFixture,
        guidance: malformedLatexContentFixture,
      },
    });
    expect(leaf.success).toBe(true);
    if (leaf.success) {
      expect(leaf.data.prompt).toEqual(malformedLatexContentFixture);
    }
  });
});

describe("ExamAssessmentSchema — positive scenarios A through K", () => {
  const positiveAssessments: ReadonlyArray<readonly [string, ExamAssessment, number, number]> = [
    ["Scenario A (flat compulsory)", scenarioAAssessmentFixture, 3000, 3000],
    ["Scenario B (multi-section)", scenarioBAssessmentFixture, 4500, 4500],
    ["Scenario C (promptless container)", scenarioCAssessmentFixture, 1000, 1000],
    ["Scenario D (three-level hierarchy)", scenarioDAssessmentFixture, 1500, 1500],
    ["Scenario E (shared stimulus)", scenarioEAssessmentFixture, 2000, 2000],
    ["Scenario F (equal-mark optional)", scenarioFAssessmentFixture, 6500, 5000],
    ["Scenario G (fractional marks)", scenarioGAssessmentFixture, 1000, 1000],
    ["Scenario H (allocated criteria)", scenarioHAssessmentFixture, 1000, 1000],
    ["Scenario I (descriptive guidance)", scenarioIAssessmentFixture, 1500, 1500],
    ["Scenario J (math PortableContent)", scenarioJAssessmentFixture, 800, 800],
    ["Scenario K (post-handoff edited)", scenarioKPostHandoffEditedFixture, 7200, 5700],
  ];

  it.each(positiveAssessments)(
    "accepts %s verbatim and computes exact offered=%d / required=%d hundredths",
    (_label, fixture, expectedOffered, expectedRequired) => {
      const frozen = deepFreeze(structuredClone(fixture));
      const parsed = ExamAssessmentSchema.safeParse(frozen);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual(fixture);
        const marks = calculateExamAssessmentMarks(parsed.data);
        expect(marks.offeredMarksHundredths).toBe(expectedOffered);
        expect(marks.requiredMarksHundredths).toBe(expectedRequired);
      }
    },
  );

  it("verifies fixture instructional sourceReferences resolve against accepted PF-02.2 SourceDocument fixtures", () => {
    const refs = scenarioFAssessmentFixture.sourceReferences;
    expect(sourceReferenceResolves(refs[0]!, readablePdfFixture)).toBe(true);
    expect(sourceReferenceResolves(refs[1]!, readableDocxFixture)).toBe(true);
  });

  it("produces exact pre-order node summaries for Scenario D (3-level) and Scenario F (65/50) without criterion IDs", () => {
    const summaryD = calculateExamAssessmentMarks(scenarioDAssessmentFixture);
    expect(summaryD).toEqual({
      offeredMarksHundredths: 1500,
      requiredMarksHundredths: 1500,
      sections: [
        {
          sectionId: EXAM_FIXTURE_IDS.scenarioD.section1Id,
          offeredMarksHundredths: 1500,
          requiredMarksHundredths: 1500,
        },
      ],
      nodes: [
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.q1GroupId, marksHundredths: 1500 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.partASubGroupId, marksHundredths: 800 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.partAiId, marksHundredths: 300 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.partAiiId, marksHundredths: 500 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.partBId, marksHundredths: 700 },
      ],
    });

    const summaryF = calculateExamAssessmentMarks(scenarioFAssessmentFixture);
    expect(summaryF.sections).toEqual([
      {
        sectionId: EXAM_FIXTURE_IDS.scenarioF.sectionAId,
        offeredMarksHundredths: 2000,
        requiredMarksHundredths: 2000,
      },
      {
        sectionId: EXAM_FIXTURE_IDS.scenarioF.sectionBId,
        offeredMarksHundredths: 4500,
        requiredMarksHundredths: 3000,
      },
    ]);
    // Ensure criterion IDs are NOT included in node summaries
    const nodeIds = summaryF.nodes.map((n) => n.nodeId);
    expect(nodeIds).not.toContain(EXAM_FIXTURE_IDS.scenarioF.q1Crit1Id);
    expect(nodeIds).not.toContain(EXAM_FIXTURE_IDS.scenarioF.q4bCrit1Id);
  });
});

describe("ExamAssessmentSchema — inherited PF-02.3 composition, hierarchy, and criterion sum rules", () => {
  it("retains strict AssessmentBase, GradedQuestionBase, PortableContent, and SourceReferenceList validation", () => {
    // Unknown top-level field rejected
    expect(
      ExamAssessmentSchema.safeParse({ ...scenarioAAssessmentFixture, extraField: true }).success,
    ).toBe(false);

    // Wrong kind discriminator rejected
    expect(
      ExamAssessmentSchema.safeParse({ ...scenarioAAssessmentFixture, kind: "quiz" }).success,
    ).toBe(false);

    // Duplicate sourceReferences rejected
    expect(
      ExamAssessmentSchema.safeParse({
        ...scenarioAAssessmentFixture,
        sourceReferences: invalidSourceReferenceListExamples.caseVariantDuplicateDocumentLevel,
      }).success,
    ).toBe(false);

    // Whitespace-only prompt rejected via PortableContentSchema
    const leaf = scenarioHAssessmentFixture.sections[0]!.items[0] as ExamLeafQuestion;
    expect(
      ExamLeafQuestionSchema.safeParse({
        ...leaf,
        prompt: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "   " }] }] },
      }).success,
    ).toBe(false);

    // Unknown field on leaf rejected
    expect(ExamLeafQuestionSchema.safeParse({ ...leaf, extra: 1 }).success).toBe(false);
  });

  it("rejects criterion sums below or above leaf marksHundredths", () => {
    const leaf = scenarioHAssessmentFixture.sections[0]!.items[0] as ExamLeafQuestion;
    if (leaf.marking.mode !== "criteria") {
      throw new Error("Expected criteria mode");
    }

    // Below (900 < 1000)
    const below = ExamLeafQuestionSchema.safeParse({
      ...leaf,
      marking: {
        ...leaf.marking,
        criteria: [
          leaf.marking.criteria[0]!,
          { ...leaf.marking.criteria[1]!, marksHundredths: 300 },
          leaf.marking.criteria[2]!,
        ],
      },
    });
    expect(below.success).toBe(false);
    if (!below.success) {
      expect(below.error.issues.some((i) => i.path.join(".") === "marking.criteria")).toBe(true);
    }

    // Above (1100 > 1000)
    const above = ExamLeafQuestionSchema.safeParse({
      ...leaf,
      marking: {
        ...leaf.marking,
        criteria: [
          leaf.marking.criteria[0]!,
          { ...leaf.marking.criteria[1]!, marksHundredths: 500 },
          leaf.marking.criteria[2]!,
        ],
      },
    });
    expect(above.success).toBe(false);
  });

  it("rejects marks, marking, difficulty, or cognitiveLevel on containers, and rejects depth-4 nesting", () => {
    const group = scenarioCAssessmentFixture.sections[0]!.items[0]!;
    for (const forbidden of [
      { marksHundredths: 1000 },
      {
        marking: {
          mode: "descriptive",
          modelAnswer: plainTextContentFixture,
          guidance: plainTextContentFixture,
        },
      },
      { difficulty: "hard" },
      { cognitiveLevel: "analyze" },
    ]) {
      expect(ExamQuestionGroupSchema.safeParse({ ...group, ...forbidden }).success).toBe(false);
    }

    // Depth-4 rejected
    const depth4 = {
      id: EXAM_FIXTURE_IDS.scenarioD.partASubGroupId,
      kind: "group",
      sourceReferences: [],
      children: [
        {
          id: EXAM_FIXTURE_IDS.extra.extraGroupId,
          kind: "group",
          sourceReferences: [],
          children: [scenarioHAssessmentFixture.sections[0]!.items[0]!],
        },
      ],
    };
    expect(ExamSubquestionGroupSchema.safeParse(depth4).success).toBe(false);

    // Valid standalone unions
    expect(ExamQuestionItemSchema.safeParse(group).success).toBe(true);
    expect(
      ExamSubquestionItemSchema.safeParse(
        (scenarioDAssessmentFixture.sections[0]!.items[0] as { children: unknown[] }).children[0],
      ).success,
    ).toBe(true);
  });
});

describe("ExamAssessmentSchema — owned identity uniqueness and blueprint association invariants", () => {
  it("rejects collisions across root, sections, groups, leaves, and criteria (case-insensitive)", () => {
    // 1. Criterion ID equals owning question ID (case-variant)
    const leaf = scenarioHAssessmentFixture.sections[0]!.items[0] as ExamLeafQuestion;
    if (leaf.marking.mode !== "criteria") {
      throw new Error("Expected criteria mode");
    }
    const upperLeafId = leaf.id.toUpperCase();
    expect(upperLeafId).not.toBe(leaf.id);
    expect(
      ExamLeafQuestionSchema.safeParse({
        ...leaf,
        marking: {
          ...leaf.marking,
          criteria: [
            { ...leaf.marking.criteria[0]!, id: upperLeafId },
            ...leaf.marking.criteria.slice(1),
          ],
        },
      }).success,
    ).toBe(false);

    // 2. Criterion ID collides with criterion in another leaf (Scenario F Q1 vs Q4b)
    const upperQ1Crit1 = EXAM_FIXTURE_IDS.scenarioF.q1Crit1Id.toUpperCase();
    expect(upperQ1Crit1).not.toBe(EXAM_FIXTURE_IDS.scenarioF.q1Crit1Id);
    const clonedF = structuredClone(scenarioFAssessmentFixture);
    const q4 = clonedF.sections[1]!.items[1]!;
    if (
      q4.kind === "group" &&
      q4.children[1]?.kind === "question" &&
      q4.children[1].marking.mode === "criteria"
    ) {
      q4.children[1].marking.criteria[0]!.id = upperQ1Crit1;
    }
    const critCollision = ExamAssessmentSchema.safeParse(clonedF);
    expect(critCollision.success).toBe(false);

    // 3. Criterion ID collides with unrelated question ID
    const clonedF2 = structuredClone(scenarioFAssessmentFixture);
    const q1 = clonedF2.sections[0]!.items[0]!;
    if (q1.kind === "question" && q1.marking.mode === "criteria") {
      q1.marking.criteria[0]!.id = EXAM_FIXTURE_IDS.scenarioF.q2Id.toUpperCase();
    }
    expect(ExamAssessmentSchema.safeParse(clonedF2).success).toBe(false);

    // 4. Group ID equals assessment root ID
    const clonedC = structuredClone(scenarioCAssessmentFixture);
    clonedC.sections[0]!.items[0]!.id = clonedC.id.toUpperCase();
    expect(ExamAssessmentSchema.safeParse(clonedC).success).toBe(false);

    // 5. Question ID equals section ID
    const clonedA = structuredClone(scenarioAAssessmentFixture);
    clonedA.sections[0]!.items[0]!.id = clonedA.sections[0]!.id.toUpperCase();
    expect(ExamAssessmentSchema.safeParse(clonedA).success).toBe(false);
  });

  it("enforces optional blueprint association consistency rules (Section 18.2)", () => {
    // Valid: blueprintId present with some unassociated educator-added items (Scenario K)
    expect(ExamAssessmentSchema.safeParse(scenarioKPostHandoffEditedFixture).success).toBe(true);

    // Valid: blueprintId retained even when all section/slot associations are omitted
    const strippedAssocs: ExamAssessment = {
      ...scenarioHAssessmentFixture,
      blueprintId: EXAM_FIXTURE_IDS.extra.foreignBlueprintId,
    };
    expect(ExamAssessmentSchema.safeParse(strippedAssocs).success).toBe(true);

    // Invalid: blueprintSectionId present without assessment.blueprintId
    const sectionAssocWithoutRoot = structuredClone(scenarioHAssessmentFixture);
    sectionAssocWithoutRoot.sections[0]!.blueprintSectionId = EXAM_FIXTURE_IDS.extra.extraSectionId;
    expect(ExamAssessmentSchema.safeParse(sectionAssocWithoutRoot).success).toBe(false);

    // Invalid: blueprintSlotId present without assessment.blueprintId
    const slotAssocWithoutRoot = structuredClone(scenarioHAssessmentFixture);
    slotAssocWithoutRoot.sections[0]!.items[0]!.blueprintSlotId =
      EXAM_FIXTURE_IDS.extra.extraSlotId;
    expect(ExamAssessmentSchema.safeParse(slotAssocWithoutRoot).success).toBe(false);

    // Invalid: duplicate blueprintSectionId (case-variant)
    const dupSecAssoc = structuredClone(scenarioFAssessmentFixture);
    dupSecAssoc.sections[1]!.blueprintSectionId =
      dupSecAssoc.sections[0]!.blueprintSectionId!.toUpperCase();
    expect(ExamAssessmentSchema.safeParse(dupSecAssoc).success).toBe(false);

    // Invalid: duplicate blueprintSlotId (case-variant)
    const dupSlotAssoc = structuredClone(scenarioFAssessmentFixture);
    dupSlotAssoc.sections[0]!.items[1]!.blueprintSlotId =
      dupSlotAssoc.sections[0]!.items[0]!.blueprintSlotId!.toUpperCase();
    expect(ExamAssessmentSchema.safeParse(dupSlotAssoc).success).toBe(false);

    // Invalid: blueprintSectionId overlaps with blueprintSlotId
    const secSlotOverlap = structuredClone(scenarioFAssessmentFixture);
    secSlotOverlap.sections[0]!.items[0]!.blueprintSlotId =
      secSlotOverlap.sections[0]!.blueprintSectionId!.toUpperCase();
    expect(ExamAssessmentSchema.safeParse(secSlotOverlap).success).toBe(false);

    // Invalid: blueprintSectionId equals assessment.blueprintId
    const secEqualsBpRoot = structuredClone(scenarioFAssessmentFixture);
    secEqualsBpRoot.sections[0]!.blueprintSectionId = secEqualsBpRoot.blueprintId!.toUpperCase();
    expect(ExamAssessmentSchema.safeParse(secEqualsBpRoot).success).toBe(false);

    // Invalid: blueprintSlotId equals assessment.blueprintId
    const slotEqualsBpRoot = structuredClone(scenarioFAssessmentFixture);
    slotEqualsBpRoot.sections[0]!.items[0]!.blueprintSlotId =
      slotEqualsBpRoot.blueprintId!.toUpperCase();
    expect(ExamAssessmentSchema.safeParse(slotEqualsBpRoot).success).toBe(false);

    // Invalid: owned examination entity ID collides with assessment.blueprintId
    const ownedEqualsBpId = structuredClone(scenarioFAssessmentFixture);
    ownedEqualsBpId.sections[0]!.items[0]!.id = ownedEqualsBpId.blueprintId!.toUpperCase();
    expect(ExamAssessmentSchema.safeParse(ownedEqualsBpId).success).toBe(false);

    // Invalid: owned examination entity ID collides with a blueprintSlotId
    const ownedEqualsSlotId = structuredClone(scenarioFAssessmentFixture);
    ownedEqualsSlotId.sections[0]!.items[1]!.id =
      ownedEqualsSlotId.sections[0]!.items[0]!.blueprintSlotId!.toUpperCase();
    expect(ExamAssessmentSchema.safeParse(ownedEqualsSlotId).success).toBe(false);
  });

  it("rejects safe-integer aggregate overflow on ExamAssessmentSchema and calculateExamAssessmentMarks", () => {
    const baseLeaf = scenarioIAssessmentFixture.sections[0]!.items[0] as ExamLeafQuestion;

    // Exact MAX_SAFE_INTEGER accepted
    const maxSafeAssessment: ExamAssessment = {
      ...scenarioIAssessmentFixture,
      sections: [
        {
          id: EXAM_FIXTURE_IDS.scenarioI.section1Id,
          title: "Boundary",
          answeringPolicy: { mode: "all" },
          items: [
            {
              ...baseLeaf,
              id: EXAM_FIXTURE_IDS.extra.extraLeafId,
              marksHundredths: 9007199254740990,
            },
            { ...baseLeaf, id: EXAM_FIXTURE_IDS.scenarioI.q1Id, marksHundredths: 1 },
          ],
        },
      ],
    };
    expect(ExamAssessmentSchema.safeParse(maxSafeAssessment).success).toBe(true);
    expect(calculateExamAssessmentMarks(maxSafeAssessment).offeredMarksHundredths).toBe(
      Number.MAX_SAFE_INTEGER,
    );

    // MAX_SAFE_INTEGER + 1 rejected
    const overflowAssessment = structuredClone(maxSafeAssessment);
    (overflowAssessment.sections[0]!.items[1] as ExamLeafQuestion).marksHundredths = 2;
    expect(ExamAssessmentSchema.safeParse(overflowAssessment).success).toBe(false);
    expect(() => calculateExamAssessmentMarks(overflowAssessment)).toThrow(RangeError);

    // Optional section offered overflow even when required fits
    const optionalOverflow: ExamAssessment = {
      ...scenarioIAssessmentFixture,
      sections: [
        {
          id: EXAM_FIXTURE_IDS.scenarioI.section1Id,
          title: "Optional Overflow",
          answeringPolicy: { mode: "choose", requiredCount: 1 },
          items: [
            {
              ...baseLeaf,
              id: EXAM_FIXTURE_IDS.scenarioA.q1Id,
              marksHundredths: 4_000_000_000_000_000,
            },
            {
              ...baseLeaf,
              id: EXAM_FIXTURE_IDS.scenarioA.q2Id,
              marksHundredths: 4_000_000_000_000_000,
            },
            {
              ...baseLeaf,
              id: EXAM_FIXTURE_IDS.scenarioA.q3Id,
              marksHundredths: 4_000_000_000_000_000,
            },
          ],
        },
      ],
    };
    expect(ExamSectionSchema.safeParse(optionalOverflow.sections[0]).success).toBe(false);
    expect(ExamAssessmentSchema.safeParse(optionalOverflow).success).toBe(false);
    expect(() => calculateExamAssessmentMarks(optionalOverflow)).toThrow(RangeError);
  });

  it("handles malformed JSON-compatible payloads cleanly without throwing", () => {
    for (const payload of [
      null,
      undefined,
      123,
      "exam",
      [],
      {},
      {
        id: "not-a-uuid",
        kind: "exam",
        title: "Bad",
        sourceReferences: [],
        sections: [{ id: 1, title: "S", answeringPolicy: { mode: "all" }, items: [null] }],
      },
    ]) {
      expect(() => ExamAssessmentSchema.safeParse(payload)).not.toThrow();
      expect(ExamAssessmentSchema.safeParse(payload).success).toBe(false);
    }
  });
});
