import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as SharedExports from "../src/index.js";
import {
  ExamAssessmentSchema,
  ExamBlueprintCandidateSchema,
  ExamBlueprintSchema,
  calculateExamAssessmentMarks,
  checkExamBlueprintConformity,
  replaceExamLeafQuestion,
  type ExamAssessment,
  type ExamBlueprint,
  type ExamLeafQuestion,
} from "../src/index.js";
import { plainTextContentFixture } from "./fixtures/assessments/index.js";
import {
  EXAM_FIXTURE_IDS,
  scenarioAAssessmentFixture,
  scenarioABlueprintFixture,
  scenarioBAssessmentFixture,
  scenarioBBlueprintFixture,
  scenarioCAssessmentFixture,
  scenarioCBlueprintFixture,
  scenarioDAssessmentFixture,
  scenarioDBlueprintFixture,
  scenarioEAssessmentFixture,
  scenarioEBlueprintFixture,
  scenarioFAssessmentFixture,
  scenarioFBlueprintFixture,
  scenarioGAssessmentFixture,
  scenarioGBlueprintFixture,
  scenarioHAssessmentFixture,
  scenarioKPostHandoffEditedFixture,
  scenarioLDepth1ReplacementLeafFixture,
  scenarioLDepth2ReplacementLeafFixture,
  scenarioLDepth3ReplacementLeafFixture,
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

describe("checkExamBlueprintConformity", () => {
  const conformingPairs: ReadonlyArray<readonly [string, ExamAssessment, ExamBlueprint]> = [
    ["Scenario A", scenarioAAssessmentFixture, scenarioABlueprintFixture],
    ["Scenario B", scenarioBAssessmentFixture, scenarioBBlueprintFixture],
    ["Scenario C", scenarioCAssessmentFixture, scenarioCBlueprintFixture],
    ["Scenario D", scenarioDAssessmentFixture, scenarioDBlueprintFixture],
    ["Scenario E", scenarioEAssessmentFixture, scenarioEBlueprintFixture],
    ["Scenario F", scenarioFAssessmentFixture, scenarioFBlueprintFixture],
    ["Scenario G", scenarioGAssessmentFixture, scenarioGBlueprintFixture],
  ];

  it.each(conformingPairs)("confirms conforming pair (%s)", (_label, assessment, blueprint) => {
    expect(ExamAssessmentSchema.safeParse(assessment).success).toBe(true);
    expect(ExamBlueprintSchema.safeParse(blueprint).success).toBe(true);
    expect(checkExamBlueprintConformity(assessment, blueprint)).toEqual({
      conforms: true,
      issues: [],
    });
  });

  it("permits case-insensitive blueprint IDs, title/instruction wording changes, and varied leaf difficulty under advisory targetDifficulty", () => {
    const modified = structuredClone(scenarioFAssessmentFixture);
    const upperBpId = scenarioFBlueprintFixture.id.toUpperCase();
    expect(upperBpId).not.toBe(scenarioFBlueprintFixture.id);

    modified.blueprintId = upperBpId;
    modified.title = "Refined Final Examination Title";
    modified.sections[0]!.blueprintSectionId =
      scenarioFBlueprintFixture.sections[0]!.id.toUpperCase();
    modified.sections[0]!.title = "Part A (Renamed)";
    modified.sections[0]!.instructions = {
      blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Updated instructions." }] }],
    };
    modified.sections[0]!.items[0]!.blueprintSlotId =
      EXAM_FIXTURE_IDS.scenarioF.bpQ1Id.toUpperCase();
    // Q2 slot has no explicit slot difficulty; advisory section targetDifficulty is "medium",
    // yet Q2 leaf carries "easy" — must still conform!
    expect((modified.sections[0]!.items[1] as ExamLeafQuestion).difficulty).toBe("easy");

    expect(ExamAssessmentSchema.safeParse(modified).success).toBe(true);
    expect(checkExamBlueprintConformity(modified, scenarioFBlueprintFixture)).toEqual({
      conforms: true,
      issues: [],
    });
  });

  it("reports Scenario K post-handoff edited assessment as internally valid yet non-conforming", () => {
    expect(ExamAssessmentSchema.safeParse(scenarioKPostHandoffEditedFixture).success).toBe(true);
    const conformity = checkExamBlueprintConformity(
      scenarioKPostHandoffEditedFixture,
      scenarioFBlueprintFixture,
    );
    expect(conformity.conforms).toBe(false);
    if (!conformity.conforms) {
      const codes = conformity.issues.map((i) => i.code);
      expect(codes).toContain("ITEM_COUNT_MISMATCH");
      expect(codes).toContain("QUESTION_SLOT_MISMATCH");
      expect(codes).toContain("MARKS_MISMATCH");
      expect(codes).toContain("TOTAL_MARKS_MISMATCH");
    }
  });

  it("independently exercises every ExamBlueprintConformityIssueCode on independently schema-valid inputs", () => {
    // 1. BLUEPRINT_ID_MISMATCH (missing blueprintId)
    const noBp = structuredClone(scenarioHAssessmentFixture);
    expect(ExamAssessmentSchema.safeParse(noBp).success).toBe(true);
    const resMissingBp = checkExamBlueprintConformity(noBp, scenarioCBlueprintFixture);
    expect(resMissingBp.conforms).toBe(false);
    if (!resMissingBp.conforms) {
      expect(resMissingBp.issues.some((i) => i.code === "BLUEPRINT_ID_MISMATCH")).toBe(true);
    }

    // 1b. BLUEPRINT_ID_MISMATCH (wrong blueprintId)
    const wrongBp = structuredClone(scenarioCAssessmentFixture);
    wrongBp.blueprintId = EXAM_FIXTURE_IDS.extra.foreignBlueprintId;
    expect(ExamAssessmentSchema.safeParse(wrongBp).success).toBe(true);
    const resWrongBp = checkExamBlueprintConformity(wrongBp, scenarioCBlueprintFixture);
    expect(resWrongBp.conforms).toBe(false);
    if (!resWrongBp.conforms) {
      expect(
        resWrongBp.issues.some(
          (i) => i.code === "BLUEPRINT_ID_MISMATCH" && i.path === "blueprintId",
        ),
      ).toBe(true);
    }

    // 2. BLUEPRINT_ENTITY_ID_COLLISION (assessment owned entity reuses an unassociated blueprint slot ID)
    const collidingBp = structuredClone(scenarioCAssessmentFixture);
    collidingBp.sections[0]!.items[0]!.id = EXAM_FIXTURE_IDS.scenarioC.bpPartBId.toUpperCase();
    // Clear bpPartBId association on child so assessment remains independently schema-valid!
    const g = collidingBp.sections[0]!.items[0]!;
    if (g.kind === "group") {
      delete g.children[1]!.blueprintSlotId;
    }
    expect(ExamAssessmentSchema.safeParse(collidingBp).success).toBe(true);
    const resCollision = checkExamBlueprintConformity(collidingBp, scenarioCBlueprintFixture);
    expect(resCollision.conforms).toBe(false);
    if (!resCollision.conforms) {
      expect(resCollision.issues.some((i) => i.code === "BLUEPRINT_ENTITY_ID_COLLISION")).toBe(
        true,
      );
    }

    // 3. SECTION_COUNT_MISMATCH
    const fewerSections = structuredClone(scenarioBAssessmentFixture);
    fewerSections.sections = [fewerSections.sections[0]!];
    expect(ExamAssessmentSchema.safeParse(fewerSections).success).toBe(true);
    const resSecCount = checkExamBlueprintConformity(fewerSections, scenarioBBlueprintFixture);
    expect(resSecCount.conforms).toBe(false);
    if (!resSecCount.conforms) {
      expect(resSecCount.issues.some((i) => i.code === "SECTION_COUNT_MISMATCH")).toBe(true);
    }

    // 4. SECTION_SLOT_MISMATCH (swapped section order)
    const swappedSections = structuredClone(scenarioBAssessmentFixture);
    swappedSections.sections = [swappedSections.sections[1]!, swappedSections.sections[0]!];
    expect(ExamAssessmentSchema.safeParse(swappedSections).success).toBe(true);
    const resSecSlot = checkExamBlueprintConformity(swappedSections, scenarioBBlueprintFixture);
    expect(resSecSlot.conforms).toBe(false);
    if (!resSecSlot.conforms) {
      expect(resSecSlot.issues.some((i) => i.code === "SECTION_SLOT_MISMATCH")).toBe(true);
    }

    // 5. ANSWERING_POLICY_MISMATCH (choose 1 instead of choose 2)
    const wrongPolicy = structuredClone(scenarioFAssessmentFixture);
    wrongPolicy.sections[1]!.answeringPolicy = { mode: "choose", requiredCount: 1 };
    expect(ExamAssessmentSchema.safeParse(wrongPolicy).success).toBe(true);
    const resPolicy = checkExamBlueprintConformity(wrongPolicy, scenarioFBlueprintFixture);
    expect(resPolicy.conforms).toBe(false);
    if (!resPolicy.conforms) {
      expect(resPolicy.issues.some((i) => i.code === "ANSWERING_POLICY_MISMATCH")).toBe(true);
      expect(resPolicy.issues.some((i) => i.code === "TOTAL_MARKS_MISMATCH")).toBe(true);
    }

    // 6. ITEM_COUNT_MISMATCH (nested child count mismatch)
    const fewerChildren = structuredClone(scenarioCAssessmentFixture);
    if (fewerChildren.sections[0]!.items[0]!.kind === "group") {
      fewerChildren.sections[0]!.items[0]!.children = [
        fewerChildren.sections[0]!.items[0]!.children[0]!,
      ];
    }
    expect(ExamAssessmentSchema.safeParse(fewerChildren).success).toBe(true);
    const resChildCount = checkExamBlueprintConformity(fewerChildren, scenarioCBlueprintFixture);
    expect(resChildCount.conforms).toBe(false);
    if (!resChildCount.conforms) {
      expect(
        resChildCount.issues.some(
          (i) => i.code === "ITEM_COUNT_MISMATCH" && i.path === "sections[0].items[0].children",
        ),
      ).toBe(true);
    }

    // 7. NODE_KIND_MISMATCH (leaf instead of group)
    const leafInsteadOfGroup: ExamAssessment = {
      ...scenarioCAssessmentFixture,
      sections: [
        {
          ...scenarioCAssessmentFixture.sections[0]!,
          items: [
            {
              id: EXAM_FIXTURE_IDS.scenarioC.group1Id,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioC.bpGroup1Id,
              prompt: plainTextContentFixture,
              sourceReferences: [],
              marksHundredths: 1000,
              marking: {
                mode: "descriptive",
                modelAnswer: plainTextContentFixture,
                guidance: plainTextContentFixture,
              },
            },
          ],
        },
      ],
    };
    expect(ExamAssessmentSchema.safeParse(leafInsteadOfGroup).success).toBe(true);
    const resKind = checkExamBlueprintConformity(leafInsteadOfGroup, scenarioCBlueprintFixture);
    expect(resKind.conforms).toBe(false);
    if (!resKind.conforms) {
      expect(
        resKind.issues.some(
          (i) => i.code === "NODE_KIND_MISMATCH" && i.path === "sections[0].items[0].kind",
        ),
      ).toBe(true);
    }

    // 8. QUESTION_SLOT_MISMATCH
    const wrongSlot = structuredClone(scenarioCAssessmentFixture);
    delete wrongSlot.sections[0]!.items[0]!.blueprintSlotId;
    expect(ExamAssessmentSchema.safeParse(wrongSlot).success).toBe(true);
    const resQSlot = checkExamBlueprintConformity(wrongSlot, scenarioCBlueprintFixture);
    expect(resQSlot.conforms).toBe(false);
    if (!resQSlot.conforms) {
      expect(resQSlot.issues.some((i) => i.code === "QUESTION_SLOT_MISMATCH")).toBe(true);
    }

    // 9. MARKS_MISMATCH & TOTAL_MARKS_MISMATCH
    const wrongMarks = structuredClone(scenarioCAssessmentFixture);
    if (wrongMarks.sections[0]!.items[0]!.kind === "group") {
      (wrongMarks.sections[0]!.items[0]!.children[0] as ExamLeafQuestion).marksHundredths = 500;
    }
    expect(ExamAssessmentSchema.safeParse(wrongMarks).success).toBe(true);
    const resMarks = checkExamBlueprintConformity(wrongMarks, scenarioCBlueprintFixture);
    expect(resMarks.conforms).toBe(false);
    if (!resMarks.conforms) {
      expect(
        resMarks.issues.some(
          (i) =>
            i.code === "MARKS_MISMATCH" &&
            i.path === "sections[0].items[0].children[0].marksHundredths",
        ),
      ).toBe(true);
      expect(
        resMarks.issues.some(
          (i) => i.code === "TOTAL_MARKS_MISMATCH" && i.path === "offeredMarksHundredths",
        ),
      ).toBe(true);
    }

    // 10. COGNITIVE_LEVEL_MISMATCH
    const wrongCog = structuredClone(scenarioAAssessmentFixture);
    (wrongCog.sections[0]!.items[0] as ExamLeafQuestion).cognitiveLevel = "evaluate";
    expect(ExamAssessmentSchema.safeParse(wrongCog).success).toBe(true);
    const resCog = checkExamBlueprintConformity(wrongCog, scenarioABlueprintFixture);
    expect(resCog.conforms).toBe(false);
    if (!resCog.conforms) {
      expect(
        resCog.issues.some(
          (i) =>
            i.code === "COGNITIVE_LEVEL_MISMATCH" &&
            i.path === "sections[0].items[0].cognitiveLevel",
        ),
      ).toBe(true);
    }

    // 11. DIFFICULTY_MISMATCH
    const wrongDiff = structuredClone(scenarioAAssessmentFixture);
    (wrongDiff.sections[0]!.items[0] as ExamLeafQuestion).difficulty = "hard";
    expect(ExamAssessmentSchema.safeParse(wrongDiff).success).toBe(true);
    const resDiff = checkExamBlueprintConformity(wrongDiff, scenarioABlueprintFixture);
    expect(resDiff.conforms).toBe(false);
    if (!resDiff.conforms) {
      expect(
        resDiff.issues.some(
          (i) => i.code === "DIFFICULTY_MISMATCH" && i.path === "sections[0].items[0].difficulty",
        ),
      ).toBe(true);
    }
  });
});

describe("replaceExamLeafQuestion — safe selective leaf regeneration", () => {
  it("replaces leaves cleanly at depths 1, 2, and 3 while preserving frozen inputs, unrelated subtrees, exact spelling, and conformity", () => {
    // Depth 2 (Scenario L primary: 9-mark leaf Q4(b) inside Scenario F)
    const frozenF = deepFreeze(structuredClone(scenarioFAssessmentFixture));
    const upperTargetId = EXAM_FIXTURE_IDS.scenarioF.q4bId.toUpperCase();
    expect(upperTargetId).not.toBe(EXAM_FIXTURE_IDS.scenarioF.q4bId);

    const upperCaseReplacement = deepFreeze({
      ...structuredClone(scenarioLDepth2ReplacementLeafFixture),
      id: upperTargetId,
      blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ4bId.toUpperCase(),
    });

    const depth2Res = replaceExamLeafQuestion(frozenF, upperTargetId, upperCaseReplacement, {
      blueprint: scenarioFBlueprintFixture,
    });

    expect(depth2Res.ok).toBe(true);
    if (depth2Res.ok) {
      const updatedQ4 = depth2Res.assessment.sections[1]!.items[1]!;
      expect(updatedQ4.kind).toBe("group");
      if (updatedQ4.kind === "group") {
        // Exact original target ID & blueprintSlotId casing preserved (lowercase)
        expect(updatedQ4.children[1]?.id).toBe(EXAM_FIXTURE_IDS.scenarioF.q4bId);
        expect(updatedQ4.children[1]?.blueprintSlotId).toBe(EXAM_FIXTURE_IDS.scenarioF.bpQ4bId);
        // Unrelated sibling & parent stimulus preserved by exact value
        expect(updatedQ4.prompt).toEqual(
          (scenarioFAssessmentFixture.sections[1]!.items[1] as { prompt?: unknown }).prompt,
        );
        expect(updatedQ4.children[0]).toEqual(
          (scenarioFAssessmentFixture.sections[1]!.items[1] as { children: unknown[] }).children[0],
        );
      }
      // Unrelated Section A and Q3/Q5 preserved by exact value
      expect(depth2Res.assessment.sections[0]).toEqual(scenarioFAssessmentFixture.sections[0]);
      expect(depth2Res.assessment.sections[1]!.items[0]).toEqual(
        scenarioFAssessmentFixture.sections[1]!.items[0],
      );
      expect(depth2Res.assessment.sections[1]!.items[2]).toEqual(
        scenarioFAssessmentFixture.sections[1]!.items[2],
      );

      // Totals unchanged (6500 / 5000) and conformity preserved
      expect(calculateExamAssessmentMarks(depth2Res.assessment)).toMatchObject({
        offeredMarksHundredths: 6500,
        requiredMarksHundredths: 5000,
      });
      expect(
        checkExamBlueprintConformity(depth2Res.assessment, scenarioFBlueprintFixture).conforms,
      ).toBe(true);
    }

    // Original frozen inputs completely untouched
    expect(frozenF).toEqual(scenarioFAssessmentFixture);

    // Depth 1 leaf replacement (Scenario F Q3)
    const depth1Res = replaceExamLeafQuestion(
      frozenF,
      EXAM_FIXTURE_IDS.scenarioF.q3LeafId,
      deepFreeze(structuredClone(scenarioLDepth1ReplacementLeafFixture)),
      { blueprint: scenarioFBlueprintFixture },
    );
    expect(depth1Res.ok).toBe(true);

    // Depth 3 leaf replacement (Scenario D Q1(a)(ii))
    const frozenD = deepFreeze(structuredClone(scenarioDAssessmentFixture));
    const depth3Res = replaceExamLeafQuestion(
      frozenD,
      EXAM_FIXTURE_IDS.scenarioD.partAiiId,
      deepFreeze(structuredClone(scenarioLDepth3ReplacementLeafFixture)),
      { blueprint: scenarioDBlueprintFixture },
    );
    expect(depth3Res.ok).toBe(true);
    if (depth3Res.ok) {
      expect(
        checkExamBlueprintConformity(depth3Res.assessment, scenarioDBlueprintFixture).conforms,
      ).toBe(true);
    }
  });

  it("preserves omitted blueprintSlotId on unassociated leaves and permits reusing replaced leaf criterion IDs", () => {
    const frozenH = deepFreeze(structuredClone(scenarioHAssessmentFixture));
    const origLeaf = scenarioHAssessmentFixture.sections[0]!.items[0] as ExamLeafQuestion;
    const replacementReusingCritId: ExamLeafQuestion = {
      ...structuredClone(origLeaf),
      prompt: {
        blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Updated proof prompt." }] }],
      },
    };
    const res = replaceExamLeafQuestion(frozenH, origLeaf.id, replacementReusingCritId);
    expect(res.ok).toBe(true);
    if (res.ok) {
      const replaced = res.assessment.sections[0]!.items[0]!;
      expect("blueprintSlotId" in replaced).toBe(false);
    }
  });

  describe("OBS-P02-009 — exact blueprintSlotId own-property presence preservation", () => {
    type AssociationRepresentation = "omitted" | "explicit-undefined";

    function buildUnassociatedThreeLevelAssessment(
      targetDepth: 1 | 2 | 3,
      targetRepresentation: AssociationRepresentation,
    ): { assessment: ExamAssessment; targetId: string } {
      const makeLeaf = (
        id: string,
        promptText: string,
        marksHundredths: number,
        representation: AssociationRepresentation,
        extra?: {
          cognitiveLevel?: ExamLeafQuestion["cognitiveLevel"];
          difficulty?: ExamLeafQuestion["difficulty"];
        },
      ): ExamLeafQuestion => {
        const base: ExamLeafQuestion = {
          id,
          kind: "question",
          prompt: {
            blocks: [{ type: "paragraph", inlines: [{ type: "text", text: promptText }] }],
          },
          sourceReferences: [],
          ...(extra?.cognitiveLevel !== undefined ? { cognitiveLevel: extra.cognitiveLevel } : {}),
          ...(extra?.difficulty !== undefined ? { difficulty: extra.difficulty } : {}),
          marksHundredths,
          marking: {
            mode: "descriptive",
            modelAnswer: plainTextContentFixture,
            guidance: plainTextContentFixture,
          },
        };
        if (representation === "explicit-undefined") {
          base.blueprintSlotId = undefined;
        }
        return base;
      };

      const depth1Id = EXAM_FIXTURE_IDS.scenarioA.q1Id;
      const depth2Id = EXAM_FIXTURE_IDS.scenarioD.partBId;
      const depth3Id = EXAM_FIXTURE_IDS.scenarioD.partAiiId;

      const assessment: ExamAssessment = {
        id: EXAM_FIXTURE_IDS.scenarioD.assessmentId,
        kind: "exam",
        title: "Unassociated Three-Level Regression Exam",
        sourceReferences: [],
        sections: [
          {
            id: EXAM_FIXTURE_IDS.scenarioD.section1Id,
            title: "Section 1",
            answeringPolicy: { mode: "all" },
            items: [
              makeLeaf(
                depth1Id,
                "Depth 1 leaf prompt.",
                500,
                targetDepth === 1 ? targetRepresentation : "omitted",
                { cognitiveLevel: "understand", difficulty: "easy" },
              ),
              {
                id: EXAM_FIXTURE_IDS.scenarioD.q1GroupId,
                kind: "group",
                prompt: plainTextContentFixture,
                sourceReferences: [],
                children: [
                  {
                    id: EXAM_FIXTURE_IDS.scenarioD.partASubGroupId,
                    kind: "group",
                    sourceReferences: [],
                    children: [
                      makeLeaf(
                        EXAM_FIXTURE_IDS.scenarioD.partAiId,
                        "Unrelated depth 3 sibling.",
                        300,
                        "omitted",
                        { cognitiveLevel: "apply" },
                      ),
                      makeLeaf(
                        depth3Id,
                        "Depth 3 leaf prompt.",
                        500,
                        targetDepth === 3 ? targetRepresentation : "omitted",
                        { cognitiveLevel: "analyze" },
                      ),
                    ],
                  },
                  makeLeaf(
                    depth2Id,
                    "Depth 2 leaf prompt.",
                    700,
                    targetDepth === 2 ? targetRepresentation : "omitted",
                    { difficulty: "medium" },
                  ),
                ],
              },
            ],
          },
        ],
      };

      const targetId = targetDepth === 1 ? depth1Id : targetDepth === 2 ? depth2Id : depth3Id;
      return { assessment, targetId };
    }

    function extractLeafAtDepth(assessment: ExamAssessment, depth: 1 | 2 | 3): ExamLeafQuestion {
      const section = assessment.sections[0]!;
      if (depth === 1) {
        return section.items[0] as ExamLeafQuestion;
      }
      const group = section.items[1]!;
      if (group.kind !== "group") {
        throw new Error("Expected depth-1 group");
      }
      if (depth === 2) {
        return group.children[1] as ExamLeafQuestion;
      }
      const subGroup = group.children[0]!;
      if (subGroup.kind !== "group") {
        throw new Error("Expected depth-2 subgroup");
      }
      return subGroup.children[1]!;
    }

    const presenceMatrix: ReadonlyArray<
      readonly [1 | 2 | 3, AssociationRepresentation, AssociationRepresentation, boolean]
    > = [
      [1, "omitted", "omitted", false],
      [1, "omitted", "explicit-undefined", false],
      [1, "explicit-undefined", "omitted", true],
      [1, "explicit-undefined", "explicit-undefined", true],
      [2, "omitted", "omitted", false],
      [2, "omitted", "explicit-undefined", false],
      [2, "explicit-undefined", "omitted", true],
      [2, "explicit-undefined", "explicit-undefined", true],
      [3, "omitted", "omitted", false],
      [3, "omitted", "explicit-undefined", false],
      [3, "explicit-undefined", "omitted", true],
      [3, "explicit-undefined", "explicit-undefined", true],
    ];

    it.each(presenceMatrix)(
      "depth %d: original=%s + replacement=%s => returned hasOwn(blueprintSlotId)=%s",
      (depth, originalRep, replacementRep, expectedHasOwn) => {
        const { assessment, targetId } = buildUnassociatedThreeLevelAssessment(depth, originalRep);
        const originalSnapshot = structuredClone(assessment);
        const targetLeaf = extractLeafAtDepth(assessment, depth);

        const parsedOriginal = ExamAssessmentSchema.safeParse(assessment);
        expect(parsedOriginal.success).toBe(true);
        if (parsedOriginal.success) {
          const parsedTarget = extractLeafAtDepth(parsedOriginal.data, depth);
          expect(Object.hasOwn(parsedTarget, "blueprintSlotId")).toBe(expectedHasOwn);
          expect(parsedTarget.blueprintSlotId).toBeUndefined();
        }

        const replacementLeaf: ExamLeafQuestion = {
          id: targetId.toUpperCase(),
          kind: "question",
          prompt: {
            blocks: [
              {
                type: "paragraph",
                inlines: [{ type: "text", text: `Updated prompt for depth ${depth}.` }],
              },
            ],
          },
          sourceReferences: [],
          cognitiveLevel: "evaluate",
          marksHundredths: targetLeaf.marksHundredths,
          marking: {
            mode: "descriptive",
            modelAnswer: plainTextContentFixture,
            guidance: plainTextContentFixture,
          },
        };
        if (replacementRep === "explicit-undefined") {
          replacementLeaf.blueprintSlotId = undefined;
        }
        const replacementSnapshot = structuredClone(replacementLeaf);

        const frozenAssessment = deepFreeze(assessment);
        const frozenReplacement = deepFreeze(replacementLeaf);

        const result = replaceExamLeafQuestion(frozenAssessment, targetId, frozenReplacement);
        expect(result.ok).toBe(true);
        if (result.ok) {
          const resultLeaf = extractLeafAtDepth(result.assessment, depth);
          expect(Object.hasOwn(resultLeaf, "blueprintSlotId")).toBe(expectedHasOwn);
          expect(resultLeaf.blueprintSlotId).toBeUndefined();
          expect(resultLeaf.id).toBe(targetId);

          const expectedLeaf: ExamLeafQuestion = {
            id: targetId,
            kind: "question",
            ...(expectedHasOwn ? { blueprintSlotId: undefined } : {}),
            prompt: replacementSnapshot.prompt,
            sourceReferences: [],
            cognitiveLevel: "evaluate",
            marksHundredths: targetLeaf.marksHundredths,
            marking: replacementSnapshot.marking,
          };
          expect(resultLeaf).toStrictEqual(expectedLeaf);

          // Unrelated optional properties on untouched siblings remain preserved
          if (depth !== 1) {
            const untouchedDepth1 = extractLeafAtDepth(result.assessment, 1);
            expect(untouchedDepth1).toStrictEqual(extractLeafAtDepth(originalSnapshot, 1));
            expect(untouchedDepth1.cognitiveLevel).toBe("understand");
            expect(untouchedDepth1.difficulty).toBe("easy");
            expect(Object.hasOwn(untouchedDepth1, "blueprintSlotId")).toBe(false);
          }
          if (depth !== 2) {
            expect(extractLeafAtDepth(result.assessment, 2)).toStrictEqual(
              extractLeafAtDepth(originalSnapshot, 2),
            );
          }
          if (depth !== 3) {
            expect(extractLeafAtDepth(result.assessment, 3)).toStrictEqual(
              extractLeafAtDepth(originalSnapshot, 3),
            );
          }
        }

        // Frozen inputs remain strictly unchanged
        expect(frozenAssessment).toStrictEqual(originalSnapshot);
        expect(frozenReplacement).toStrictEqual(replacementSnapshot);
      },
    );

    it("enforces assigned association preservation, rejects removal via explicit undefined, and rejects adding an association to explicit-undefined targets", () => {
      // Assigned association with differently cased UUID preserves original spelling
      const frozenF = deepFreeze(structuredClone(scenarioFAssessmentFixture));
      const mixedCaseSlotRep = deepFreeze({
        ...structuredClone(scenarioLDepth2ReplacementLeafFixture),
        blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ4bId.toUpperCase(),
      });
      const assignedRes = replaceExamLeafQuestion(
        frozenF,
        EXAM_FIXTURE_IDS.scenarioF.q4bId,
        mixedCaseSlotRep,
      );
      expect(assignedRes.ok).toBe(true);
      if (assignedRes.ok) {
        const q4 = assignedRes.assessment.sections[1]!.items[1]!;
        expect(q4.kind).toBe("group");
        if (q4.kind === "group") {
          const leaf = q4.children[1] as ExamLeafQuestion;
          expect(Object.hasOwn(leaf, "blueprintSlotId")).toBe(true);
          expect(leaf.blueprintSlotId).toBe(EXAM_FIXTURE_IDS.scenarioF.bpQ4bId);
        }
      }

      // Removing assigned association via explicit undefined is rejected
      const explicitUndefinedRemoval = deepFreeze({
        ...structuredClone(scenarioLDepth2ReplacementLeafFixture),
        blueprintSlotId: undefined,
      });
      const resExplicitRemoval = replaceExamLeafQuestion(
        frozenF,
        EXAM_FIXTURE_IDS.scenarioF.q4bId,
        explicitUndefinedRemoval,
      );
      expect(resExplicitRemoval.ok).toBe(false);
      if (!resExplicitRemoval.ok) {
        expect(resExplicitRemoval.issues.some((i) => i.code === "BLUEPRINT_SLOT_MISMATCH")).toBe(
          true,
        );
      }

      // Adding assigned association to an explicit-undefined unassigned target is rejected
      const { assessment: explicitUndefAssessment, targetId } =
        buildUnassociatedThreeLevelAssessment(1, "explicit-undefined");
      const frozenExplicitUndef = deepFreeze(explicitUndefAssessment);
      const targetLeaf = extractLeafAtDepth(explicitUndefAssessment, 1);
      const addAssocRep = deepFreeze({
        ...structuredClone(targetLeaf),
        blueprintSlotId: EXAM_FIXTURE_IDS.extra.extraSlotId,
      });
      const resAddToExplicitUndef = replaceExamLeafQuestion(
        frozenExplicitUndef,
        targetId,
        addAssocRep,
      );
      expect(resAddToExplicitUndef.ok).toBe(false);
      if (!resAddToExplicitUndef.ok) {
        expect(resAddToExplicitUndef.issues.some((i) => i.code === "BLUEPRINT_SLOT_MISMATCH")).toBe(
          true,
        );
      }
    });
  });

  it("permits internally valid metadata changes when no blueprint is supplied, but rejects slot metadata mismatch when blueprint IS supplied", () => {
    const changedMetaReplacement: ExamLeafQuestion = {
      ...structuredClone(scenarioLDepth2ReplacementLeafFixture),
      difficulty: "easy", // blueprint slot bpQ4b requires "hard"
    };

    const withoutBp = replaceExamLeafQuestion(
      scenarioFAssessmentFixture,
      EXAM_FIXTURE_IDS.scenarioF.q4bId,
      changedMetaReplacement,
    );
    expect(withoutBp.ok).toBe(true);

    const withBp = replaceExamLeafQuestion(
      scenarioFAssessmentFixture,
      EXAM_FIXTURE_IDS.scenarioF.q4bId,
      changedMetaReplacement,
      { blueprint: scenarioFBlueprintFixture },
    );
    expect(withBp.ok).toBe(false);
    if (!withBp.ok) {
      expect(withBp.issues.some((i) => i.code === "BLUEPRINT_NONCONFORMITY")).toBe(true);
    }
  });

  it("rejects every invalid replacement failure code atomically without mutating inputs", () => {
    const frozenF = deepFreeze(structuredClone(scenarioFAssessmentFixture));
    const frozenRep = deepFreeze(structuredClone(scenarioLDepth2ReplacementLeafFixture));

    // INVALID_ASSESSMENT
    const badAssessment = replaceExamLeafQuestion(
      { ...scenarioFAssessmentFixture, sections: [] } as unknown as ExamAssessment,
      EXAM_FIXTURE_IDS.scenarioF.q4bId,
      frozenRep,
    );
    expect(badAssessment.ok).toBe(false);
    if (!badAssessment.ok) {
      expect(badAssessment.issues.some((i) => i.code === "INVALID_ASSESSMENT")).toBe(true);
    }

    // INVALID_REPLACEMENT (bad criterion sum)
    const badRep = structuredClone(scenarioLDepth2ReplacementLeafFixture);
    if (badRep.marking.mode === "criteria") {
      badRep.marking.criteria[0]!.marksHundredths = 100;
    }
    const resBadRep = replaceExamLeafQuestion(frozenF, EXAM_FIXTURE_IDS.scenarioF.q4bId, badRep);
    expect(resBadRep.ok).toBe(false);
    if (!resBadRep.ok) {
      expect(resBadRep.issues.some((i) => i.code === "INVALID_REPLACEMENT")).toBe(true);
    }

    // INVALID_BLUEPRINT
    const resBadBp = replaceExamLeafQuestion(frozenF, EXAM_FIXTURE_IDS.scenarioF.q4bId, frozenRep, {
      blueprint: { ...scenarioFBlueprintFixture, sections: [] } as unknown as ExamBlueprint,
    });
    expect(resBadBp.ok).toBe(false);
    if (!resBadBp.ok) {
      expect(resBadBp.issues.some((i) => i.code === "INVALID_BLUEPRINT")).toBe(true);
    }

    // INVALID_TARGET_ID
    const resBadTarget = replaceExamLeafQuestion(frozenF, "not-a-uuid", frozenRep);
    expect(resBadTarget.ok).toBe(false);
    if (!resBadTarget.ok) {
      expect(resBadTarget.issues.some((i) => i.code === "INVALID_TARGET_ID")).toBe(true);
    }

    // TARGET_NOT_FOUND
    const resMissing = replaceExamLeafQuestion(
      frozenF,
      EXAM_FIXTURE_IDS.extra.unknownTargetId,
      frozenRep,
    );
    expect(resMissing.ok).toBe(false);
    if (!resMissing.ok) {
      expect(resMissing.issues.some((i) => i.code === "TARGET_NOT_FOUND")).toBe(true);
    }

    // TARGET_NOT_LEAF: root, section, group, criterion
    for (const nonLeafId of [
      EXAM_FIXTURE_IDS.scenarioF.assessmentId,
      EXAM_FIXTURE_IDS.scenarioF.sectionAId,
      EXAM_FIXTURE_IDS.scenarioF.q4GroupId,
      EXAM_FIXTURE_IDS.scenarioF.q4bCrit1Id,
    ]) {
      const resNonLeaf = replaceExamLeafQuestion(frozenF, nonLeafId, frozenRep);
      expect(resNonLeaf.ok).toBe(false);
      if (!resNonLeaf.ok) {
        expect(resNonLeaf.issues.some((i) => i.code === "TARGET_NOT_LEAF")).toBe(true);
      }
    }

    // IDENTITY_MISMATCH
    const resIdMismatch = replaceExamLeafQuestion(frozenF, EXAM_FIXTURE_IDS.scenarioF.q4bId, {
      ...scenarioLDepth2ReplacementLeafFixture,
      id: EXAM_FIXTURE_IDS.extra.extraLeafId,
    });
    expect(resIdMismatch.ok).toBe(false);
    if (!resIdMismatch.ok) {
      expect(resIdMismatch.issues.some((i) => i.code === "IDENTITY_MISMATCH")).toBe(true);
    }

    // BLUEPRINT_SLOT_MISMATCH (removed, changed, and added on unassociated leaf)
    const removedSlot = structuredClone(scenarioLDepth2ReplacementLeafFixture);
    delete removedSlot.blueprintSlotId;
    const resSlotRemoved = replaceExamLeafQuestion(
      frozenF,
      EXAM_FIXTURE_IDS.scenarioF.q4bId,
      removedSlot,
    );
    expect(resSlotRemoved.ok).toBe(false);
    if (!resSlotRemoved.ok) {
      expect(resSlotRemoved.issues.some((i) => i.code === "BLUEPRINT_SLOT_MISMATCH")).toBe(true);
    }

    const resSlotChanged = replaceExamLeafQuestion(frozenF, EXAM_FIXTURE_IDS.scenarioF.q4bId, {
      ...scenarioLDepth2ReplacementLeafFixture,
      blueprintSlotId: EXAM_FIXTURE_IDS.extra.extraSlotId,
    });
    expect(resSlotChanged.ok).toBe(false);
    if (!resSlotChanged.ok) {
      expect(resSlotChanged.issues.some((i) => i.code === "BLUEPRINT_SLOT_MISMATCH")).toBe(true);
    }

    const unassocLeaf = scenarioHAssessmentFixture.sections[0]!.items[0] as ExamLeafQuestion;
    const resSlotAdded = replaceExamLeafQuestion(scenarioHAssessmentFixture, unassocLeaf.id, {
      ...structuredClone(unassocLeaf),
      blueprintSlotId: EXAM_FIXTURE_IDS.extra.extraSlotId,
    });
    expect(resSlotAdded.ok).toBe(false);
    if (!resSlotAdded.ok) {
      expect(resSlotAdded.issues.some((i) => i.code === "BLUEPRINT_SLOT_MISMATCH")).toBe(true);
    }

    // MARKS_MISMATCH
    const changedMarks = structuredClone(scenarioLDepth2ReplacementLeafFixture);
    changedMarks.marksHundredths = 800;
    if (changedMarks.marking.mode === "criteria") {
      changedMarks.marking.criteria[0]!.marksHundredths = 350;
    }
    const resMarksMismatch = replaceExamLeafQuestion(
      frozenF,
      EXAM_FIXTURE_IDS.scenarioF.q4bId,
      changedMarks,
    );
    expect(resMarksMismatch.ok).toBe(false);
    if (!resMarksMismatch.ok) {
      expect(resMarksMismatch.issues.some((i) => i.code === "MARKS_MISMATCH")).toBe(true);
    }

    // INVALID_RESULT (new criterion ID collides with unrelated Q1 criterion ID)
    const collidingCritRep = structuredClone(scenarioLDepth2ReplacementLeafFixture);
    if (collidingCritRep.marking.mode === "criteria") {
      collidingCritRep.marking.criteria[0]!.id = EXAM_FIXTURE_IDS.scenarioF.q1Crit1Id.toUpperCase();
    }
    const resCollision = replaceExamLeafQuestion(
      frozenF,
      EXAM_FIXTURE_IDS.scenarioF.q4bId,
      collidingCritRep,
    );
    expect(resCollision.ok).toBe(false);
    if (!resCollision.ok) {
      expect(resCollision.issues.some((i) => i.code === "INVALID_RESULT")).toBe(true);
    }
  });
});

describe("Public @paperforge/shared runtime export surface and Zod 4.6.7 JSON Schema probe", () => {
  it("exposes exactly the 66 approved runtime exports (35 prior + 27 exam schemas + 4 utilities)", () => {
    const expectedAllRuntimeExports = [
      // Infrastructure (5)
      "ApiErrorCodeSchema",
      "ApiErrorResponseSchema",
      "EchoRequestSchema",
      "EchoResponseSchema",
      "HealthResponseSchema",
      // SourceDocument PF-02.2 (9)
      "ExtractionStatusSchema",
      "ExtractionWarningCodeSchema",
      "ExtractionWarningSchema",
      "SourceDocumentFormatSchema",
      "SourceDocumentSchema",
      "SourceLocatorSchema",
      "SourceReferenceSchema",
      "SourceSegmentSchema",
      "sourceReferenceResolves",
      // PortableContent PF-02.3 (11)
      "BlockMathSchema",
      "ContentBlockSchema",
      "InlineMathNodeSchema",
      "InlineNodeSchema",
      "ListItemSchema",
      "OrderedListBlockSchema",
      "ParagraphBlockSchema",
      "PortableContentSchema",
      "TextInlineNodeSchema",
      "TextMarkSchema",
      "UnorderedListBlockSchema",
      // Assessment foundation & mark utilities PF-02.3 (10)
      "AssessmentBaseSchema",
      "CognitiveLevelSchema",
      "DifficultyLevelSchema",
      "GradedQuestionBaseSchema",
      "MARK_UNITS_PER_MARK",
      "MarkUnitsSchema",
      "QuestionBaseSchema",
      "SourceReferenceListSchema",
      "formatMarkUnits",
      "parseMarkUnits",
      // Examination common schemas PF-02.4 (3)
      "ExamAnsweringPolicySchema",
      "ExamMarkingCriterionSchema",
      "ExamMarkingGuidanceSchema",
      // Examination validated blueprint schemas PF-02.4 (7)
      "ExamBlueprintLeafSlotSchema",
      "ExamBlueprintSubGroupSlotSchema",
      "ExamBlueprintSubItemSchema",
      "ExamBlueprintGroupSlotSchema",
      "ExamBlueprintItemSchema",
      "ExamBlueprintSectionSchema",
      "ExamBlueprintSchema",
      // Examination candidate evidence schemas PF-02.4 (3)
      "StatedMarkTotalSchema",
      "ExamBlueprintExtractionIssueCodeSchema",
      "ExamBlueprintExtractionIssueSchema",
      // Examination candidate blueprint schemas PF-02.4 (7)
      "ExamBlueprintCandidateLeafSlotSchema",
      "ExamBlueprintCandidateSubGroupSlotSchema",
      "ExamBlueprintCandidateSubItemSchema",
      "ExamBlueprintCandidateGroupSlotSchema",
      "ExamBlueprintCandidateItemSchema",
      "ExamBlueprintCandidateSectionSchema",
      "ExamBlueprintCandidateSchema",
      // Examination actual assessment schemas PF-02.4 (7)
      "ExamLeafQuestionSchema",
      "ExamSubquestionGroupSchema",
      "ExamSubquestionItemSchema",
      "ExamQuestionGroupSchema",
      "ExamQuestionItemSchema",
      "ExamSectionSchema",
      "ExamAssessmentSchema",
      // Examination public utilities PF-02.4 (4)
      "calculateExamBlueprintMarks",
      "calculateExamAssessmentMarks",
      "checkExamBlueprintConformity",
      "replaceExamLeafQuestion",
    ].sort();

    expect(Object.keys(SharedExports).sort()).toEqual(expectedAllRuntimeExports);
    expect(Object.keys(SharedExports)).toHaveLength(66);
  });

  it("emits acyclic JSON Schema via z.toJSONSchema() for implemented fixed-depth examination schemas", () => {
    // Note: JSON Schema conversion proves acyclic structural exportability only;
    // it does NOT encode custom BigInt/uniqueness/conformity refinements and does NOT
    // prove live Gemini structured-output compatibility.
    for (const schema of [
      ExamBlueprintSchema,
      ExamBlueprintCandidateSchema,
      ExamAssessmentSchema,
    ]) {
      const jsonSchema = z.toJSONSchema(schema);
      const serialized = JSON.stringify(jsonSchema);
      expect(jsonSchema).toBeTypeOf("object");
      expect(serialized).not.toContain('"$ref"');
    }
  });
});
