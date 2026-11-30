import { describe, expect, it } from "vitest";
import {
  ExamAnsweringPolicySchema,
  ExamBlueprintGroupSlotSchema,
  ExamBlueprintItemSchema,
  ExamBlueprintLeafSlotSchema,
  ExamBlueprintSchema,
  ExamBlueprintSectionSchema,
  ExamBlueprintSubGroupSlotSchema,
  ExamBlueprintSubItemSchema,
  calculateExamBlueprintMarks,
  type ExamBlueprint,
} from "../src/index.js";
import {
  EXAM_FIXTURE_IDS,
  scenarioABlueprintFixture,
  scenarioBBlueprintFixture,
  scenarioCBlueprintFixture,
  scenarioDBlueprintFixture,
  scenarioEBlueprintFixture,
  scenarioFBlueprintFixture,
  scenarioGBlueprintFixture,
} from "./fixtures/exams/index.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

const INVALID_UUID_V4_SAMPLES: ReadonlyArray<readonly [string, unknown]> = [
  ["empty string", ""],
  ["non-uuid", "slot-1"],
  ["nil uuid", "00000000-0000-0000-0000-000000000000"],
  ["uuid v1 version", "550e8400-e29b-11d4-a716-446655440000"],
  ["uuid v3 version", "550e8400-e29b-31d4-a716-446655440000"],
  ["uuid v5 version", "550e8400-e29b-51d4-a716-446655440000"],
  ["invalid variant nibble 0", "550e8400-e29b-41d4-0716-446655440000"],
  ["invalid variant nibble c", "550e8400-e29b-41d4-c716-446655440000"],
  ["invalid variant nibble f", "550e8400-e29b-41d4-f716-446655440000"],
];

describe("ExamAnsweringPolicySchema", () => {
  it("accepts compulsory mode and valid positive integer choose mode", () => {
    expect(ExamAnsweringPolicySchema.safeParse({ mode: "all" }).success).toBe(true);
    expect(ExamAnsweringPolicySchema.safeParse({ mode: "choose", requiredCount: 2 }).success).toBe(
      true,
    );
  });

  it.each<readonly [string, unknown]>([
    ["all mode with requiredCount", { mode: "all", requiredCount: 2 }],
    ["all mode with extra key", { mode: "all", label: "all" }],
    ["choose mode missing requiredCount", { mode: "choose" }],
    ["choose mode zero requiredCount", { mode: "choose", requiredCount: 0 }],
    ["choose mode negative requiredCount", { mode: "choose", requiredCount: -1 }],
    ["choose mode fractional requiredCount", { mode: "choose", requiredCount: 1.5 }],
    [
      "choose mode unsafe requiredCount",
      { mode: "choose", requiredCount: Number.MAX_SAFE_INTEGER + 1 },
    ],
    ["choose mode string requiredCount", { mode: "choose", requiredCount: "2" }],
    ["choose mode extra key", { mode: "choose", requiredCount: 2, extra: true }],
    ["unknown mode", { mode: "any", requiredCount: 1 }],
    ["null payload", null],
  ])("rejects invalid answering policy (%s)", (_label, payload) => {
    expect(ExamAnsweringPolicySchema.safeParse(payload).success).toBe(false);
  });
});

describe("ExamBlueprintSchema — positive fixtures and value preservation", () => {
  const validBlueprints: ReadonlyArray<readonly [string, ExamBlueprint]> = [
    ["Scenario A (flat compulsory, 30 marks)", scenarioABlueprintFixture],
    ["Scenario B (multi-section, 45 marks)", scenarioBBlueprintFixture],
    ["Scenario C (promptless container, 10 marks)", scenarioCBlueprintFixture],
    ["Scenario D (three-level hierarchy, 15 marks)", scenarioDBlueprintFixture],
    ["Scenario E (shared stimulus, 20 marks)", scenarioEBlueprintFixture],
    ["Scenario F (equal-mark optional, 65 offered / 50 required)", scenarioFBlueprintFixture],
    ["Scenario G (fractional marks, 10 marks)", scenarioGBlueprintFixture],
  ];

  it.each(validBlueprints)("accepts %s and preserves exact values", (_label, fixture) => {
    const result = ExamBlueprintSchema.safeParse(fixture);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(fixture);
    }
  });

  it("preserves exact UUID casing and surrounding whitespace on accepted blueprint text", () => {
    const uppercaseId = EXAM_FIXTURE_IDS.scenarioA.blueprintId.toUpperCase();
    expect(uppercaseId).not.toBe(EXAM_FIXTURE_IDS.scenarioA.blueprintId);

    const candidate: ExamBlueprint = {
      ...scenarioABlueprintFixture,
      id: uppercaseId,
      title: "  Preserved Exam Title  ",
      sections: [
        {
          ...scenarioABlueprintFixture.sections[0]!,
          title: "  Section I  ",
          instructions: "  Answer all items carefully.  ",
        },
      ],
    };

    const result = ExamBlueprintSchema.safeParse(candidate);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.id).toBe(uppercaseId);
      expect(result.data.title).toBe("  Preserved Exam Title  ");
      expect(result.data.sections[0]?.title).toBe("  Section I  ");
      expect(result.data.sections[0]?.instructions).toBe("  Answer all items carefully.  ");
    }
  });

  it("accepts a single-child validated blueprint group at depth 1 and depth 2", () => {
    const singleChildBlueprint: ExamBlueprint = {
      id: EXAM_FIXTURE_IDS.scenarioC.blueprintId,
      title: "Single-Child Group Blueprint",
      structuralSourceReferences: [],
      sections: [
        {
          id: EXAM_FIXTURE_IDS.scenarioC.bpSection1Id,
          title: "Section 1",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioD.bpQ1GroupId,
              kind: "group",
              children: [
                {
                  id: EXAM_FIXTURE_IDS.scenarioD.bpPartASubGroupId,
                  kind: "group",
                  children: [
                    {
                      id: EXAM_FIXTURE_IDS.scenarioD.bpPartAiId,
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
    };

    expect(ExamBlueprintSchema.safeParse(singleChildBlueprint).success).toBe(true);
  });
});

describe("ExamBlueprintSchema — hierarchy, strictness, and excluded fields", () => {
  it("rejects fourth-level nesting structurally", () => {
    const depth4 = {
      ...scenarioDBlueprintFixture,
      sections: [
        {
          ...scenarioDBlueprintFixture.sections[0]!,
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioD.bpQ1GroupId,
              kind: "group",
              children: [
                {
                  id: EXAM_FIXTURE_IDS.scenarioD.bpPartASubGroupId,
                  kind: "group",
                  children: [
                    {
                      id: EXAM_FIXTURE_IDS.extra.extraGroupId,
                      kind: "group",
                      children: [
                        {
                          id: EXAM_FIXTURE_IDS.scenarioD.bpPartAiId,
                          kind: "question",
                          marksHundredths: 300,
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
    };

    expect(ExamBlueprintSchema.safeParse(depth4).success).toBe(false);
    expect(
      ExamBlueprintSubGroupSlotSchema.safeParse(depth4.sections[0]!.items[0]!.children[0]).success,
    ).toBe(false);
  });

  it("rejects empty sections and empty groups at depth 1 and depth 2", () => {
    expect(
      ExamBlueprintSchema.safeParse({ ...scenarioABlueprintFixture, sections: [] }).success,
    ).toBe(false);

    expect(
      ExamBlueprintSectionSchema.safeParse({
        ...scenarioABlueprintFixture.sections[0]!,
        items: [],
      }).success,
    ).toBe(false);

    expect(
      ExamBlueprintGroupSlotSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioC.bpGroup1Id,
        kind: "group",
        children: [],
      }).success,
    ).toBe(false);

    expect(
      ExamBlueprintSubGroupSlotSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioD.bpPartASubGroupId,
        kind: "group",
        children: [],
      }).success,
    ).toBe(false);
  });

  it("rejects marks on containers, children on leaves, and excluded blueprint fields", () => {
    expect(
      ExamBlueprintGroupSlotSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioC.bpGroup1Id,
        kind: "group",
        marksHundredths: 1000,
        children: [
          { id: EXAM_FIXTURE_IDS.scenarioC.bpPartAId, kind: "question", marksHundredths: 400 },
        ],
      }).success,
    ).toBe(false);

    expect(
      ExamBlueprintLeafSlotSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioA.bpSlot1Id,
        kind: "question",
        marksHundredths: 500,
        children: [],
      }).success,
    ).toBe(false);

    expect(
      ExamBlueprintLeafSlotSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioA.bpSlot1Id,
        kind: "question",
        marksHundredths: 500,
        prompt: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "No prompt" }] }] },
      }).success,
    ).toBe(false);

    for (const extra of [
      { totalMarksHundredths: 3000 },
      { offeredMarksHundredths: 3000 },
      { requiredMarksHundredths: 3000 },
      { statedTotals: [{ marksHundredths: 3000, basis: "required" }] },
      { extractionIssues: [] },
      { confirmed: true },
      { status: "confirmed" },
    ]) {
      expect(
        ExamBlueprintSchema.safeParse({ ...scenarioABlueprintFixture, ...extra }).success,
      ).toBe(false);
    }
  });

  it("validates standalone sub-item and item discriminated unions", () => {
    expect(
      ExamBlueprintItemSchema.safeParse(scenarioDBlueprintFixture.sections[0]!.items[0]).success,
    ).toBe(true);
    expect(
      ExamBlueprintSubItemSchema.safeParse(
        (scenarioDBlueprintFixture.sections[0]!.items[0] as { children: unknown[] }).children[0],
      ).success,
    ).toBe(true);
    expect(
      ExamBlueprintLeafSlotSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioA.bpSlot1Id,
        kind: "question",
        marksHundredths: 500,
        guidance: "   \t  ",
      }).success,
    ).toBe(false);
  });
});

describe("ExamBlueprintSchema — identity uniqueness and UUID v4 rules", () => {
  it.each(INVALID_UUID_V4_SAMPLES)("rejects invalid root UUID (%s)", (_label, invalidId) => {
    expect(
      ExamBlueprintSchema.safeParse({ ...scenarioABlueprintFixture, id: invalidId }).success,
    ).toBe(false);
  });

  it("rejects root/section and cross-section case-variant duplicate IDs", () => {
    const upperRootId = scenarioABlueprintFixture.id.toUpperCase();
    expect(upperRootId).not.toBe(scenarioABlueprintFixture.id);

    const rootSectionCollision = ExamBlueprintSchema.safeParse({
      ...scenarioABlueprintFixture,
      sections: [
        {
          ...scenarioABlueprintFixture.sections[0]!,
          id: upperRootId,
        },
      ],
    });
    expect(rootSectionCollision.success).toBe(false);
    if (!rootSectionCollision.success) {
      expect(
        rootSectionCollision.error.issues.some((i) => i.path.join(".") === "sections.0.id"),
      ).toBe(true);
    }

    const upperSlotA1 = EXAM_FIXTURE_IDS.scenarioB.bpSlotA1Id.toUpperCase();
    expect(upperSlotA1).not.toBe(EXAM_FIXTURE_IDS.scenarioB.bpSlotA1Id);
    const crossSectionCollision = ExamBlueprintSchema.safeParse({
      ...scenarioBBlueprintFixture,
      sections: [
        scenarioBBlueprintFixture.sections[0]!,
        {
          ...scenarioBBlueprintFixture.sections[1]!,
          items: [
            {
              ...scenarioBBlueprintFixture.sections[1]!.items[0]!,
              id: upperSlotA1,
            },
            scenarioBBlueprintFixture.sections[1]!.items[1]!,
          ],
        },
      ],
    });
    expect(crossSectionCollision.success).toBe(false);
    if (!crossSectionCollision.success) {
      expect(
        crossSectionCollision.error.issues.some(
          (i) => i.path.join(".") === "sections.1.items.0.id",
        ),
      ).toBe(true);
    }
  });
});

describe("ExamBlueprintSchema — optional answering policies", () => {
  it("rejects choosing all available items, more than available, or optional on one item", () => {
    // Choose 3 of 3
    expect(
      ExamBlueprintSectionSchema.safeParse({
        ...scenarioFBlueprintFixture.sections[1]!,
        answeringPolicy: { mode: "choose", requiredCount: 3 },
      }).success,
    ).toBe(false);

    // Choose 4 of 3
    expect(
      ExamBlueprintSectionSchema.safeParse({
        ...scenarioFBlueprintFixture.sections[1]!,
        answeringPolicy: { mode: "choose", requiredCount: 4 },
      }).success,
    ).toBe(false);

    // Choose 1 of 1
    expect(
      ExamBlueprintSectionSchema.safeParse({
        id: EXAM_FIXTURE_IDS.scenarioC.bpSection1Id,
        title: "One Item Only",
        answeringPolicy: { mode: "choose", requiredCount: 1 },
        items: [
          { id: EXAM_FIXTURE_IDS.scenarioC.bpPartAId, kind: "question", marksHundredths: 1000 },
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects unequal derived top-level marks in an optional section", () => {
    const unequalSection = {
      ...scenarioFBlueprintFixture.sections[1]!,
      items: [
        { id: EXAM_FIXTURE_IDS.scenarioF.bpQ3LeafId, kind: "question", marksHundredths: 1500 },
        {
          id: EXAM_FIXTURE_IDS.scenarioF.bpQ4GroupId,
          kind: "group",
          children: [
            { id: EXAM_FIXTURE_IDS.scenarioF.bpQ4aId, kind: "question", marksHundredths: 600 },
            { id: EXAM_FIXTURE_IDS.scenarioF.bpQ4bId, kind: "question", marksHundredths: 800 }, // 1400 != 1500
          ],
        },
        scenarioFBlueprintFixture.sections[1]!.items[2]!,
      ],
    };

    const result = ExamBlueprintSectionSchema.safeParse(unequalSection);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path.join(".") === "items.1")).toBe(true);
    }
  });
});

describe("calculateExamBlueprintMarks and aggregate arithmetic boundaries", () => {
  it("computes exact offered, required, section, and pre-order node summaries for Scenario F (65/50)", () => {
    const frozen = deepFreeze(structuredClone(scenarioFBlueprintFixture));
    const summary = calculateExamBlueprintMarks(frozen);

    expect(summary).toEqual({
      offeredMarksHundredths: 6500,
      requiredMarksHundredths: 5000,
      sections: [
        {
          sectionId: EXAM_FIXTURE_IDS.scenarioF.bpSectionAId,
          offeredMarksHundredths: 2000,
          requiredMarksHundredths: 2000,
        },
        {
          sectionId: EXAM_FIXTURE_IDS.scenarioF.bpSectionBId,
          offeredMarksHundredths: 4500,
          requiredMarksHundredths: 3000,
        },
      ],
      nodes: [
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ1Id, marksHundredths: 1000 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ2Id, marksHundredths: 1000 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ3LeafId, marksHundredths: 1500 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ4GroupId, marksHundredths: 1500 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ4aId, marksHundredths: 600 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ4bId, marksHundredths: 900 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ5GroupId, marksHundredths: 1500 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ5aId, marksHundredths: 500 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ5bId, marksHundredths: 500 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioF.bpQ5cId, marksHundredths: 500 },
      ],
    });

    // No BigInt leaks anywhere in returned summary
    expect(typeof summary.offeredMarksHundredths).toBe("number");
    expect(typeof summary.requiredMarksHundredths).toBe("number");
    for (const node of summary.nodes) {
      expect(typeof node.marksHundredths).toBe("number");
    }
  });

  it("computes exact independently derived totals for Scenarios A, B, C, D, E, and G", () => {
    expect(calculateExamBlueprintMarks(scenarioABlueprintFixture)).toMatchObject({
      offeredMarksHundredths: 3000,
      requiredMarksHundredths: 3000,
    });
    expect(calculateExamBlueprintMarks(scenarioBBlueprintFixture)).toMatchObject({
      offeredMarksHundredths: 4500,
      requiredMarksHundredths: 4500,
    });
    expect(calculateExamBlueprintMarks(scenarioCBlueprintFixture)).toMatchObject({
      offeredMarksHundredths: 1000,
      requiredMarksHundredths: 1000,
      nodes: [
        { nodeId: EXAM_FIXTURE_IDS.scenarioC.bpGroup1Id, marksHundredths: 1000 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioC.bpPartAId, marksHundredths: 400 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioC.bpPartBId, marksHundredths: 600 },
      ],
    });
    expect(calculateExamBlueprintMarks(scenarioDBlueprintFixture)).toMatchObject({
      offeredMarksHundredths: 1500,
      requiredMarksHundredths: 1500,
      nodes: [
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.bpQ1GroupId, marksHundredths: 1500 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.bpPartASubGroupId, marksHundredths: 800 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.bpPartAiId, marksHundredths: 300 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.bpPartAiiId, marksHundredths: 500 },
        { nodeId: EXAM_FIXTURE_IDS.scenarioD.bpPartBId, marksHundredths: 700 },
      ],
    });
    expect(calculateExamBlueprintMarks(scenarioEBlueprintFixture)).toMatchObject({
      offeredMarksHundredths: 2000,
      requiredMarksHundredths: 2000,
    });
    expect(calculateExamBlueprintMarks(scenarioGBlueprintFixture)).toMatchObject({
      offeredMarksHundredths: 1000,
      requiredMarksHundredths: 1000,
    });
  });

  it("accepts exact MAX_SAFE_INTEGER (9007199254740990 + 1) and rejects overflow (+ 2)", () => {
    const exactMax: ExamBlueprint = {
      id: EXAM_FIXTURE_IDS.scenarioC.blueprintId,
      title: "Exact Safe Max Blueprint",
      structuralSourceReferences: [],
      sections: [
        {
          id: EXAM_FIXTURE_IDS.scenarioC.bpSection1Id,
          title: "Boundary Section",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioC.bpGroup1Id,
              kind: "group",
              children: [
                {
                  id: EXAM_FIXTURE_IDS.scenarioC.bpPartAId,
                  kind: "question",
                  marksHundredths: 9007199254740990,
                },
                {
                  id: EXAM_FIXTURE_IDS.scenarioC.bpPartBId,
                  kind: "question",
                  marksHundredths: 1,
                },
              ],
            },
          ],
        },
      ],
    };

    const parsedMax = ExamBlueprintSchema.safeParse(exactMax);
    expect(parsedMax.success).toBe(true);
    if (parsedMax.success) {
      expect(calculateExamBlueprintMarks(parsedMax.data).offeredMarksHundredths).toBe(
        Number.MAX_SAFE_INTEGER,
      );
    }

    const overflowGroup: ExamBlueprint = {
      ...exactMax,
      sections: [
        {
          ...exactMax.sections[0]!,
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioC.bpGroup1Id,
              kind: "group",
              children: [
                {
                  id: EXAM_FIXTURE_IDS.scenarioC.bpPartAId,
                  kind: "question",
                  marksHundredths: 9007199254740990,
                },
                {
                  id: EXAM_FIXTURE_IDS.scenarioC.bpPartBId,
                  kind: "question",
                  marksHundredths: 2,
                },
              ],
            },
          ],
        },
      ],
    };

    expect(ExamBlueprintSchema.safeParse(overflowGroup).success).toBe(false);
    expect(() => calculateExamBlueprintMarks(overflowGroup)).toThrow(RangeError);
  });

  it("rejects overflow across items, across sections, and on optional offered even when required fits", () => {
    const acrossItems: ExamBlueprint = {
      id: EXAM_FIXTURE_IDS.scenarioA.blueprintId,
      title: "Section Offered Overflow",
      structuralSourceReferences: [],
      sections: [
        {
          id: EXAM_FIXTURE_IDS.scenarioA.bpSection1Id,
          title: "S1",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioA.bpSlot1Id,
              kind: "question",
              marksHundredths: 9007199254740990,
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioA.bpSlot2Id,
              kind: "question",
              marksHundredths: 2,
            },
          ],
        },
      ],
    };
    expect(ExamBlueprintSchema.safeParse(acrossItems).success).toBe(false);

    const acrossSections: ExamBlueprint = {
      id: EXAM_FIXTURE_IDS.scenarioB.blueprintId,
      title: "Paper Cross-Section Overflow",
      structuralSourceReferences: [],
      sections: [
        {
          id: EXAM_FIXTURE_IDS.scenarioB.bpSectionAId,
          title: "S1",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioB.bpSlotA1Id,
              kind: "question",
              marksHundredths: 9007199254740990,
            },
          ],
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioB.bpSectionBId,
          title: "S2",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioB.bpSlotB1Id,
              kind: "question",
              marksHundredths: 2,
            },
          ],
        },
      ],
    };
    expect(ExamBlueprintSchema.safeParse(acrossSections).success).toBe(false);
    expect(() => calculateExamBlueprintMarks(acrossSections)).toThrow(RangeError);

    // Choose 1 of 3 where each item = 4_000_000_000_000_000:
    // Required = 4_000_000_000_000_000 (safe), Offered = 12_000_000_000_000_000 (overflow!)
    const optionalOfferedOverflow: ExamBlueprint = {
      id: EXAM_FIXTURE_IDS.scenarioA.blueprintId,
      title: "Optional Offered Overflow Only",
      structuralSourceReferences: [],
      sections: [
        {
          id: EXAM_FIXTURE_IDS.scenarioA.bpSection1Id,
          title: "Optional",
          answeringPolicy: { mode: "choose", requiredCount: 1 },
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioA.bpSlot1Id,
              kind: "question",
              marksHundredths: 4_000_000_000_000_000,
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioA.bpSlot2Id,
              kind: "question",
              marksHundredths: 4_000_000_000_000_000,
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioA.bpSlot3Id,
              kind: "question",
              marksHundredths: 4_000_000_000_000_000,
            },
          ],
        },
      ],
    };
    expect(ExamBlueprintSchema.safeParse(optionalOfferedOverflow).success).toBe(false);
    expect(() => calculateExamBlueprintMarks(optionalOfferedOverflow)).toThrow(RangeError);

    // Choose 2 of 3 where each item = 4_503_599_627_370_496 -> both offered and required overflow
    const optionalRequiredOverflow: ExamBlueprint = {
      ...optionalOfferedOverflow,
      sections: [
        {
          ...optionalOfferedOverflow.sections[0]!,
          answeringPolicy: { mode: "choose", requiredCount: 2 },
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioA.bpSlot1Id,
              kind: "question",
              marksHundredths: 4_503_599_627_370_496,
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioA.bpSlot2Id,
              kind: "question",
              marksHundredths: 4_503_599_627_370_496,
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioA.bpSlot3Id,
              kind: "question",
              marksHundredths: 4_503_599_627_370_496,
            },
          ],
        },
      ],
    };
    expect(ExamBlueprintSchema.safeParse(optionalRequiredOverflow).success).toBe(false);
  });

  it("handles malformed JSON-compatible inputs via safeParse without throwing", () => {
    const malformedPayloads: unknown[] = [
      null,
      undefined,
      "blueprint",
      42,
      [],
      {},
      {
        id: 123,
        title: "Bad",
        structuralSourceReferences: [],
        sections: [
          {
            id: null,
            title: "S1",
            answeringPolicy: { mode: "choose", requiredCount: 1.5 },
            items: [{ id: 99, kind: "question", marksHundredths: 2.5 }],
          },
        ],
      },
      {
        id: EXAM_FIXTURE_IDS.scenarioA.blueprintId,
        title: "Non-array items",
        structuralSourceReferences: [],
        sections: [
          {
            id: EXAM_FIXTURE_IDS.scenarioA.bpSection1Id,
            title: "S1",
            answeringPolicy: { mode: "all" },
            items: [{ id: EXAM_FIXTURE_IDS.scenarioA.bpSlot1Id, kind: "group", children: "nope" }],
          },
        ],
      },
    ];

    for (const payload of malformedPayloads) {
      expect(() => ExamBlueprintSchema.safeParse(payload)).not.toThrow();
      expect(ExamBlueprintSchema.safeParse(payload).success).toBe(false);
    }
  });
});
