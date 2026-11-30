import type { ExamBlueprint } from "../../../src/index.js";
import { FIXTURE_IDS } from "../source-documents/index.js";
import { EXAM_FIXTURE_IDS } from "./ids.js";

/**
 * Scenario A (Synthetic) — Flat compulsory examination blueprint: 5 + 5 + 10 + 10 = 30 marks.
 */
export const scenarioABlueprintFixture: ExamBlueprint = {
  id: EXAM_FIXTURE_IDS.scenarioA.blueprintId,
  title: "Synthetic CAT304 Midterm Examination (Flat Compulsory)",
  targetDifficulty: "medium",
  structuralSourceReferences: [],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioA.bpSection1Id,
      title: "Compulsory Questions",
      instructions: "Answer all four questions.",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioA.bpSlot1Id,
          kind: "question",
          marksHundredths: 500,
          cognitiveLevel: "remember",
          difficulty: "easy",
          guidance: "Foundational graph terminology",
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioA.bpSlot2Id,
          kind: "question",
          marksHundredths: 500,
          cognitiveLevel: "understand",
          difficulty: "easy",
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioA.bpSlot3Id,
          kind: "question",
          marksHundredths: 1000,
          cognitiveLevel: "apply",
          difficulty: "medium",
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioA.bpSlot4Id,
          kind: "question",
          marksHundredths: 1000,
          cognitiveLevel: "analyze",
          difficulty: "hard",
        },
      ],
    },
  ],
};

/**
 * Scenario B (Synthetic) — Multi-section examination blueprint: 3x5 + 2x15 = 45 marks.
 */
export const scenarioBBlueprintFixture: ExamBlueprint = {
  id: EXAM_FIXTURE_IDS.scenarioB.blueprintId,
  title: "Synthetic Software Engineering Examination (Two Sections)",
  structuralSourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment1Id,
    },
  ],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioB.bpSectionAId,
      title: "Part I — Short Structured Questions",
      instructions: "Answer all questions in Part I.",
      answeringPolicy: { mode: "all" },
      targetDifficulty: "easy",
      items: [
        { id: EXAM_FIXTURE_IDS.scenarioB.bpSlotA1Id, kind: "question", marksHundredths: 500 },
        { id: EXAM_FIXTURE_IDS.scenarioB.bpSlotA2Id, kind: "question", marksHundredths: 500 },
        { id: EXAM_FIXTURE_IDS.scenarioB.bpSlotA3Id, kind: "question", marksHundredths: 500 },
      ],
    },
    {
      id: EXAM_FIXTURE_IDS.scenarioB.bpSectionBId,
      title: "Part II — Long Design Questions",
      instructions: "Answer both questions in Part II.",
      answeringPolicy: { mode: "all" },
      targetDifficulty: "hard",
      items: [
        { id: EXAM_FIXTURE_IDS.scenarioB.bpSlotB1Id, kind: "question", marksHundredths: 1500 },
        { id: EXAM_FIXTURE_IDS.scenarioB.bpSlotB2Id, kind: "question", marksHundredths: 1500 },
      ],
    },
  ],
};

/**
 * Scenario C (Synthetic) — Promptless parent container blueprint: 4 + 6 = 10 marks.
 */
export const scenarioCBlueprintFixture: ExamBlueprint = {
  id: EXAM_FIXTURE_IDS.scenarioC.blueprintId,
  title: "Synthetic Promptless Container Blueprint",
  structuralSourceReferences: [],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioC.bpSection1Id,
      title: "Structured Question",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioC.bpGroup1Id,
          kind: "group",
          children: [
            { id: EXAM_FIXTURE_IDS.scenarioC.bpPartAId, kind: "question", marksHundredths: 400 },
            { id: EXAM_FIXTURE_IDS.scenarioC.bpPartBId, kind: "question", marksHundredths: 600 },
          ],
        },
      ],
    },
  ],
};

/**
 * Scenario D (Synthetic) — Three-level hierarchy blueprint: ((3 + 5) + 7) = 15 marks.
 */
export const scenarioDBlueprintFixture: ExamBlueprint = {
  id: EXAM_FIXTURE_IDS.scenarioD.blueprintId,
  title: "Synthetic Three-Level Hierarchy Blueprint",
  structuralSourceReferences: [],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioD.bpSection1Id,
      title: "Nested Structured Question",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioD.bpQ1GroupId,
          kind: "group",
          guidance: "Relational schema analysis and normalization",
          children: [
            {
              id: EXAM_FIXTURE_IDS.scenarioD.bpPartASubGroupId,
              kind: "group",
              guidance: "Functional dependency derivation",
              children: [
                {
                  id: EXAM_FIXTURE_IDS.scenarioD.bpPartAiId,
                  kind: "question",
                  marksHundredths: 300,
                  cognitiveLevel: "apply",
                },
                {
                  id: EXAM_FIXTURE_IDS.scenarioD.bpPartAiiId,
                  kind: "question",
                  marksHundredths: 500,
                  cognitiveLevel: "analyze",
                },
              ],
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioD.bpPartBId,
              kind: "question",
              marksHundredths: 700,
              cognitiveLevel: "evaluate",
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Scenario E (Synthetic) — Shared introductory stimulus blueprint: 4 + 6 + 10 = 20 marks.
 */
export const scenarioEBlueprintFixture: ExamBlueprint = {
  id: EXAM_FIXTURE_IDS.scenarioE.blueprintId,
  title: "Synthetic Shared Stimulus Blueprint",
  structuralSourceReferences: [],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioE.bpSection1Id,
      title: "Case Study",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioE.bpStimulusGroupId,
          kind: "group",
          guidance: "Shared distributed systems case study stem",
          children: [
            { id: EXAM_FIXTURE_IDS.scenarioE.bpPartAId, kind: "question", marksHundredths: 400 },
            { id: EXAM_FIXTURE_IDS.scenarioE.bpPartBId, kind: "question", marksHundredths: 600 },
            { id: EXAM_FIXTURE_IDS.scenarioE.bpPartCId, kind: "question", marksHundredths: 1000 },
          ],
        },
      ],
    },
  ],
};

/**
 * Scenario F (Synthetic) — Equal-mark optional section blueprint:
 * Section A (all): 10 + 10 = 20 offered / 20 required
 * Section B (choose 2 of 3): 15, (6+9=15), (5+5+5=15) = 45 offered / 30 required
 * Total: 65 offered (6500) / 50 required (5000).
 */
export const scenarioFBlueprintFixture: ExamBlueprint = {
  id: EXAM_FIXTURE_IDS.scenarioF.blueprintId,
  title: "Synthetic Final Examination Blueprint (65 Offered / 50 Required)",
  targetDifficulty: "medium",
  structuralSourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioF.bpSectionAId,
      title: "Section A — Compulsory Questions",
      instructions: "Answer ALL questions in this section.",
      answeringPolicy: { mode: "all" },
      targetDifficulty: "medium",
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioF.bpQ1Id,
          kind: "question",
          marksHundredths: 1000,
          cognitiveLevel: "apply",
          difficulty: "medium",
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioF.bpQ2Id,
          kind: "question",
          marksHundredths: 1000,
          cognitiveLevel: "analyze",
        },
      ],
    },
    {
      id: EXAM_FIXTURE_IDS.scenarioF.bpSectionBId,
      title: "Section B — Optional Questions",
      instructions: "Answer ANY TWO of the three questions in this section.",
      answeringPolicy: { mode: "choose", requiredCount: 2 },
      targetDifficulty: "hard",
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioF.bpQ3LeafId,
          kind: "question",
          marksHundredths: 1500,
          difficulty: "hard",
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioF.bpQ4GroupId,
          kind: "group",
          children: [
            {
              id: EXAM_FIXTURE_IDS.scenarioF.bpQ4aId,
              kind: "question",
              marksHundredths: 600,
              cognitiveLevel: "understand",
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioF.bpQ4bId,
              kind: "question",
              marksHundredths: 900,
              cognitiveLevel: "evaluate",
              difficulty: "hard",
            },
          ],
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioF.bpQ5GroupId,
          kind: "group",
          children: [
            { id: EXAM_FIXTURE_IDS.scenarioF.bpQ5aId, kind: "question", marksHundredths: 500 },
            { id: EXAM_FIXTURE_IDS.scenarioF.bpQ5bId, kind: "question", marksHundredths: 500 },
            { id: EXAM_FIXTURE_IDS.scenarioF.bpQ5cId, kind: "question", marksHundredths: 500 },
          ],
        },
      ],
    },
  ],
};

/**
 * Scenario G (Synthetic) — Fractional mark blueprint: 1.5 + 2.25 + 3.75 + 2.5 = 10 marks.
 */
export const scenarioGBlueprintFixture: ExamBlueprint = {
  id: EXAM_FIXTURE_IDS.scenarioG.blueprintId,
  title: "Synthetic Fractional Marks Blueprint",
  structuralSourceReferences: [],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioG.bpSection1Id,
      title: "Short Calculation Questions",
      answeringPolicy: { mode: "all" },
      items: [
        { id: EXAM_FIXTURE_IDS.scenarioG.bpQ1Id, kind: "question", marksHundredths: 150 },
        { id: EXAM_FIXTURE_IDS.scenarioG.bpQ2Id, kind: "question", marksHundredths: 225 },
        { id: EXAM_FIXTURE_IDS.scenarioG.bpQ3Id, kind: "question", marksHundredths: 375 },
        { id: EXAM_FIXTURE_IDS.scenarioG.bpQ4Id, kind: "question", marksHundredths: 250 },
      ],
    },
  ],
};
