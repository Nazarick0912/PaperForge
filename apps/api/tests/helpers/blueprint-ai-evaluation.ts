import { FinishReason, type GenerateContentResponse } from "@google/genai";
import {
  projectSourceSegmentText,
  SourceDocumentSchema,
  type SourceDocument,
  type SourceSegmentEvidence,
  type SourceTable,
} from "@paperforge/shared";
import type { GeminiBlueprintResponsePayload } from "../../src/services/ai/gemini-blueprint-response.js";
import type { GeminiBlueprintTransportResponse } from "../../src/services/ai/gemini-blueprint.js";
import { compulsory, examples, fixtureId, paper } from "./exam-structural-sources.js";
import { following, replays } from "./blueprint-corrections.js";

type Section = GeminiBlueprintResponsePayload["sections"][number];
type TopItem = Section["items"][number];
type SubItem = TopItem["children"][number];
type LeafItem = SubItem["children"][number];
type StatedTotal = GeminiBlueprintResponsePayload["statedTotals"][number];
type Uncertainty = GeminiBlueprintResponsePayload["uncertainties"][number];

export function makeReply(
  payload: GeminiBlueprintResponsePayload | string,
  usageMetadata: GenerateContentResponse["usageMetadata"] = {
    promptTokenCount: 1_200,
    candidatesTokenCount: 450,
    thoughtsTokenCount: 120,
    totalTokenCount: 1_770,
  },
): GeminiBlueprintTransportResponse {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  return {
    candidates: [{ finishReason: FinishReason.STOP, content: { parts: [{ text }] } }],
    usageMetadata,
  };
}

export function leaf3(
  printedLabel: string | null,
  marksText: string | null,
  evidenceAliases: string[],
): LeafItem {
  return { kind: "question", printedLabel, marksText, evidenceAliases };
}

export function subLeaf(
  printedLabel: string | null,
  marksText: string | null,
  evidenceAliases: string[],
): SubItem {
  return {
    kind: "question",
    printedLabel,
    marksText,
    statedTotals: [],
    evidenceAliases,
    children: [],
  };
}

export function subGroup(
  printedLabel: string | null,
  evidenceAliases: string[],
  children: LeafItem[],
  statedTotals: StatedTotal[] = [],
): SubItem {
  return {
    kind: "group",
    printedLabel,
    marksText: null,
    statedTotals,
    evidenceAliases,
    children,
  };
}

export function topLeaf(
  printedLabel: string | null,
  marksText: string | null,
  labelEvidenceAlias: string | null,
  labelExcerpt: string | null,
  evidenceAliases: string[] = labelEvidenceAlias ? [labelEvidenceAlias] : [],
): TopItem {
  return {
    kind: "question",
    printedLabel,
    marksText,
    statedTotals: [],
    evidenceAliases,
    labelEvidenceAlias,
    labelExcerpt,
    children: [],
  };
}

export function topGroup(
  printedLabel: string | null,
  labelEvidenceAlias: string | null,
  labelExcerpt: string | null,
  children: SubItem[],
  options: {
    evidenceAliases?: string[];
    statedTotals?: StatedTotal[];
  } = {},
): TopItem {
  return {
    kind: "group",
    printedLabel,
    marksText: null,
    statedTotals: options.statedTotals ?? [],
    evidenceAliases: options.evidenceAliases ?? (labelEvidenceAlias ? [labelEvidenceAlias] : []),
    labelEvidenceAlias,
    labelExcerpt,
    children,
  };
}

export function makePayload(
  overrides: Partial<GeminiBlueprintResponsePayload> & { sections: Section[] },
): GeminiBlueprintResponsePayload {
  return {
    title: null,
    statedTotals: [],
    uncertainties: [],
    ...overrides,
  };
}

export const equalGroupsWithSectionTotal = paper([
  "Section A",
  "Answer all questions.",
  "Q1 [7 marks]",
  "(a) [3 marks]",
  "(b) [4 marks]",
  "Q2",
  "(a) [2 marks]",
  "(b) [5 marks]",
  "Section required total: 14 marks",
]);

export const repeatedSectionsPaper = paper([
  "Section A",
  "Answer all questions.",
  "Q1 [7 marks]",
  "(a) [3 marks]",
  "(b) [4 marks]",
  "Q2 [5 marks]",
  "Section B",
  "Answer all questions.",
  "Q1 [9 marks]",
  "(a) [4 marks]",
  "(b) [5 marks]",
  "Q2 [6 marks]",
]);

export const irregularInterpretablePaper = paper([
  "Assessment Overview: Cloud Architecture",
  "Part Alpha — Foundations",
  "All tasks below are compulsory.",
  "Task One: Define consensus protocols — 4.5 marks",
  "Task Two: Compare replication strategies (5.5 marks)",
  "Part Beta — Case Analysis",
  "Select any one of the two scenarios.",
  "Scenario A: Evaluate regional failover (10 marks)",
  "Scenario B: Evaluate multi-region write queues (10 marks)",
]);

export const unsupportedConstraintsPaper = paper([
  "Section A",
  "Answer Question 1 and any two remaining questions.",
  "Q1 [4 marks]",
  "Q2 [4 marks]",
  "Q3 [4 marks]",
  "Q4 [4 marks]",
  "Section B",
  following + ":",
  "one from each group.",
  "Q1 [5 marks]",
  "Q2 [5 marks]",
  "Q3 [5 marks]",
]);

export function buildHybridSupplementalSource(): SourceDocument {
  const base = paper([
    "Section A",
    "Answer all questions.",
    "Q1 Explain cache coherence [4 marks]",
  ]);
  const provenance = { kind: "pdf", pageNumber: 1, granularity: "page" } as const;
  const assetId = fixtureId(900);
  base.status = "partial";
  base.warnings.push(
    {
      code: "LAYOUT_UNCERTAIN",
      message: "Recovered scanned paragraph on page 1.",
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
    {
      code: "UNREADABLE_CONTENT",
      message: "One table cell on page 1 could not be read.",
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
  );
  base.ingestion!.visualAssets.push({
    id: assetId,
    kind: "rendered-page",
    provenance,
    mimeType: "image/png",
    byteLength: 120,
    sha256: "b".repeat(64),
    widthPx: 800,
    heightPx: 1_100,
  });

  const nativeMultiColTable: SourceTable = {
    rowCount: 3,
    columnCount: 3,
    caption: "Topic mark breakdown",
    cells: [
      {
        row: 1,
        column: 1,
        rowSpan: 1,
        columnSpan: 1,
        role: "header",
        content: { state: "text", text: "Question" },
      },
      {
        row: 1,
        column: 2,
        rowSpan: 1,
        columnSpan: 1,
        role: "header",
        content: { state: "text", text: "Topic" },
      },
      {
        row: 1,
        column: 3,
        rowSpan: 1,
        columnSpan: 1,
        role: "header",
        content: { state: "text", text: "Marks" },
      },
      {
        row: 2,
        column: 1,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "Q1" },
      },
      {
        row: 2,
        column: 2,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "Caching" },
      },
      {
        row: 2,
        column: 3,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "4" },
      },
      {
        row: 3,
        column: 1,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "Q2" },
      },
      {
        row: 3,
        column: 2,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "Indexing" },
      },
      {
        row: 3,
        column: 3,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "6" },
      },
    ],
  };

  const aiTableWithStates: SourceTable = {
    rowCount: 2,
    columnCount: 3,
    caption: "Recovered allocation summary",
    cells: [
      {
        row: 1,
        column: 1,
        rowSpan: 1,
        columnSpan: 1,
        role: "header",
        content: { state: "text", text: "Item" },
      },
      {
        row: 1,
        column: 2,
        rowSpan: 1,
        columnSpan: 1,
        role: "header",
        content: { state: "text", text: "Notes" },
      },
      {
        row: 1,
        column: 3,
        rowSpan: 1,
        columnSpan: 1,
        role: "header",
        content: { state: "text", text: "Marks" },
      },
      {
        row: 2,
        column: 1,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "Q3" },
      },
      { row: 2, column: 2, rowSpan: 1, columnSpan: 1, role: "data", content: { state: "empty" } },
      {
        row: 2,
        column: 3,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "unreadable" },
      },
    ],
  };

  const extra: SourceSegmentEvidence[] = [
    {
      segmentId: fixtureId(601),
      origin: "ai",
      kind: "text",
      provenance,
      visualAssetIds: [assetId],
      aiProvenance: { provider: "gemini", model: "gemini-4-hydrogen" },
      recoveredText: "Q2 Compare B-tree and hash indexing [6 marks]",
      uncertainty: { level: "medium", notes: ["Recovered from low-contrast scan."] },
      extractionLosses: [
        {
          reason: "layout-loss",
          explanation: "Recovered scanned paragraph on page 1.",
          warningIndex: 0,
        },
      ],
      interpretation: { summary: "PRIVATE_INTERPRETATION_MUST_NEVER_LEAK" },
    },
    {
      segmentId: fixtureId(602),
      origin: "native",
      kind: "table",
      provenance,
      table: nativeMultiColTable,
    },
    {
      segmentId: fixtureId(603),
      origin: "ai",
      kind: "table",
      provenance,
      visualAssetIds: [assetId],
      aiProvenance: { provider: "gemini", model: "gemini-4-hydrogen" },
      table: aiTableWithStates,
      uncertainty: { level: "high", notes: ["Marks cell obscured by smudge."] },
      extractionLosses: [
        {
          reason: "unreadable-content",
          explanation: "One table cell on page 1 could not be read.",
          warningIndex: 1,
        },
      ],
    },
    {
      segmentId: fixtureId(604),
      origin: "ai",
      kind: "chart",
      provenance,
      visualAssetIds: [assetId],
      aiProvenance: { provider: "gemini", model: "gemini-4-hydrogen" },
      chart: {
        chartType: "bar",
        title: "PRIVATE_CHART_MUST_STAY_EXCLUDED",
        observedValues: [
          { category: "Q9", precision: "approximate", estimate: "12", basis: "visual bar height" },
        ],
      },
    },
  ];

  for (const ev of extra) {
    base.ingestion!.segmentEvidence.push(ev);
    base.segments.push({ id: ev.segmentId, text: projectSourceSegmentText(ev) });
  }

  return SourceDocumentSchema.parse(base);
}

type Tree = number | null | Tree[];

export interface EvaluationFixture {
  readonly key: string;
  readonly description: string;
  readonly source: SourceDocument;
  readonly response: GeminiBlueprintResponsePayload;
  readonly admitSupplementalEvidence?: boolean;
  readonly expectedTree: Tree[][];
  readonly expectedPolicies: string[];
  readonly expectedPrinted: string[];
  readonly expectedIssues: string[];
  readonly expectedTotals?: [number, number];
}

const r2k = replays.find((item) => item.key === "R2-K")!;

export const evaluationCorpus: readonly EvaluationFixture[] = [
  {
    key: "E1",
    description: "Standard compulsory examination",
    source: paper(compulsory),
    response: makePayload({
      statedTotals: [
        {
          marksText: "30",
          basis: "required",
          evidenceAlias: "e7",
          excerpt: "Required total: 30 marks",
        },
      ],
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [
            topLeaf("Question 1", "5", "e3", "Question 1"),
            topLeaf("Q2", "5", "e4", "Q2"),
            topLeaf("3.", "10", "e5", "3."),
            topLeaf("4)", "10", "e6", "4)"),
          ],
        },
      ],
    }),
    expectedTree: [[500, 500, 1000, 1000]],
    expectedPolicies: ["all"],
    expectedPrinted: ["required:3000"],
    expectedIssues: [],
    expectedTotals: [3000, 3000],
  },
  {
    key: "E2",
    description: "Three-level nested questions with group and subgroup printed totals",
    source: examples.find((item) => item.key === "S2")!.source,
    response: makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e1",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1"],
          items: [
            topGroup(
              "Q1",
              "e1",
              "Q1",
              [
                subGroup(
                  "(a)",
                  ["e1"],
                  [leaf3("(i)", "3", ["e1"]), leaf3("(ii)", "5", ["e1"])],
                  [
                    {
                      marksText: "8",
                      basis: "required",
                      evidenceAlias: "e1",
                      excerpt: "[8 marks]",
                    },
                  ],
                ),
                subLeaf("(b)", "7", ["e1"]),
              ],
              {
                evidenceAliases: ["e1"],
                statedTotals: [
                  {
                    marksText: "15",
                    basis: "required",
                    evidenceAlias: "e1",
                    excerpt: "(15 marks)",
                  },
                ],
              },
            ),
          ],
        },
      ],
    }),
    expectedTree: [[[[300, 500], 700]]],
    expectedPolicies: ["all"],
    expectedPrinted: ["required:1500", "required:800"],
    expectedIssues: [],
    expectedTotals: [1500, 1500],
  },
  {
    key: "E3",
    description: "Compulsory and choose-N sections",
    source: examples.find((item) => item.key === "S4")!.source,
    response: makePayload({
      statedTotals: [
        {
          marksText: "65",
          basis: "offered",
          evidenceAlias: "e9",
          excerpt: "Offered total: 65 marks",
        },
        {
          marksText: "50",
          basis: "required",
          evidenceAlias: "e10",
          excerpt: "Required total: 50 marks",
        },
      ],
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all questions",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [topLeaf("Q1", "10", "e3", "Q1"), topLeaf("Q2", "10", "e3", "Q2")],
        },
        {
          title: "Section B",
          instructions: "Answer any two of the three questions.",
          answeringPolicy: {
            mode: "choose",
            requiredCount: 2,
            offeredCount: 3,
            note: null,
            evidenceAlias: "e5",
            excerpt: "Answer any two of the three questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e4", "e5"],
          items: [
            topLeaf("Q3", "15", "e6", "Q3"),
            topGroup("Q4", "e7", "Q4", [subLeaf("(a)", "6", ["e7"]), subLeaf("(b)", "9", ["e7"])]),
            topGroup("Q5", "e8", "Q5", [
              subLeaf("(a)", "5", ["e8"]),
              subLeaf("(b)", "5", ["e8"]),
              subLeaf("(c)", "5", ["e8"]),
            ]),
          ],
        },
      ],
    }),
    expectedTree: [
      [1000, 1000],
      [1500, [600, 900], [500, 500, 500]],
    ],
    expectedPolicies: ["all", "choose2"],
    expectedPrinted: ["offered:6500", "required:5000"],
    expectedIssues: [],
    expectedTotals: [6500, 5000],
  },
  {
    key: "E4",
    description: "Fractional marks converted via parseMarkUnits",
    source: examples.find((item) => item.key === "S5")!.source,
    response: makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e1",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1"],
          items: [
            topLeaf("Q1", "1.5", "e2", "Q1"),
            topLeaf("Q2", "2.25", "e2", "Q2"),
            topLeaf("Q3", "3.75", "e2", "Q3"),
            topLeaf("Q4", "2.5", "e2", "Q4"),
          ],
        },
      ],
    }),
    expectedTree: [[150, 225, 375, 250]],
    expectedPolicies: ["all"],
    expectedPrinted: [],
    expectedIssues: [],
    expectedTotals: [1000, 1000],
  },
  {
    key: "E5",
    description: "Printed group and section totals across equal-sum groups",
    source: equalGroupsWithSectionTotal,
    response: makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all questions.",
          },
          statedTotals: [
            {
              marksText: "14",
              basis: "required",
              evidenceAlias: "e9",
              excerpt: "Section required total: 14 marks",
            },
          ],
          evidenceAliases: ["e1", "e2"],
          items: [
            topGroup("Q1", "e3", "Q1", [subLeaf("(a)", "3", ["e4"]), subLeaf("(b)", "4", ["e5"])], {
              statedTotals: [
                { marksText: "7", basis: "required", evidenceAlias: "e3", excerpt: "[7 marks]" },
              ],
            }),
            topGroup("Q2", "e6", "Q2", [subLeaf("(a)", "2", ["e7"]), subLeaf("(b)", "5", ["e8"])]),
          ],
        },
      ],
    }),
    expectedTree: [
      [
        [300, 400],
        [200, 500],
      ],
    ],
    expectedPolicies: ["all"],
    expectedPrinted: ["required:1400", "required:700"],
    expectedIssues: [],
    expectedTotals: [1400, 1400],
  },
  {
    key: "E6",
    description: "Missing and invalid marks kept unresolved with explicit issues",
    source: examples.find((item) => item.key === "S6")!.source,
    response: makePayload({
      statedTotals: [
        {
          marksText: "10",
          basis: "unknown",
          evidenceAlias: "e5",
          excerpt: "Paper total: 10 marks",
        },
      ],
      sections: [
        {
          title: "Section A",
          instructions: "Answer all",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [topLeaf("Q1", null, "e3", "Q1"), topLeaf("Q2", null, "e4", "Q2")],
        },
      ],
      uncertainties: [
        {
          category: "missing-marks",
          severity: "blocking",
          message: "No mark allocation found for Q1.",
          targetSectionIndex: 0,
          targetItemIndex: 0,
          evidenceAlias: "e3",
          excerpt: "Q1",
        },
        {
          category: "invalid-marks",
          severity: "blocking",
          message: "Negative mark printed for Q2.",
          targetSectionIndex: 0,
          targetItemIndex: 1,
          evidenceAlias: "e4",
          excerpt: "[-5 marks]",
        },
      ],
    }),
    expectedTree: [[null, null]],
    expectedPolicies: ["all"],
    expectedPrinted: ["unknown:1000"],
    expectedIssues: ["B:INVALID_MARKS", "B:MISSING_MARKS", "W:OTHER_EXTRACTION_ISSUE"],
  },
  {
    key: "E7",
    description: "Unsupported answering constraints retained as blocking uncertainty",
    source: unsupportedConstraintsPaper,
    response: makePayload({
      sections: [
        {
          title: "Section A",
          instructions: null,
          answeringPolicy: {
            mode: "unsupported",
            requiredCount: null,
            offeredCount: null,
            note: "Mixed compulsory Question 1 with optional remaining questions.",
            evidenceAlias: "e2",
            excerpt: "Answer Question 1 and any two remaining questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [
            topLeaf("Q1", "4", "e3", "Q1"),
            topLeaf("Q2", "4", "e4", "Q2"),
            topLeaf("Q3", "4", "e5", "Q3"),
            topLeaf("Q4", "4", "e6", "Q4"),
          ],
        },
        {
          title: "Section B",
          instructions: null,
          answeringPolicy: {
            mode: "unsupported",
            requiredCount: null,
            offeredCount: null,
            note: "Cross-group restriction requires one question from each group.",
            evidenceAlias: "e9",
            excerpt: "one from each group.",
          },
          statedTotals: [],
          evidenceAliases: ["e7", "e8", "e9"],
          items: [
            topLeaf("Q1", "5", "e10", "Q1"),
            topLeaf("Q2", "5", "e11", "Q2"),
            topLeaf("Q3", "5", "e12", "Q3"),
          ],
        },
      ],
    }),
    expectedTree: [
      [400, 400, 400, 400],
      [500, 500, 500],
    ],
    expectedPolicies: ["?", "?"],
    expectedPrinted: [],
    expectedIssues: ["B:UNSUPPORTED_OPTIONAL_PATTERN"],
  },
  {
    key: "E8",
    description: "Repeated numbering across sections with verified per-section group totals",
    source: repeatedSectionsPaper,
    response: makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [
            topGroup("Q1", "e3", "Q1", [subLeaf("(a)", "3", ["e4"]), subLeaf("(b)", "4", ["e5"])], {
              statedTotals: [
                { marksText: "7", basis: "required", evidenceAlias: "e3", excerpt: "[7 marks]" },
              ],
            }),
            topLeaf("Q2", "5", "e6", "Q2"),
          ],
        },
        {
          title: "Section B",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e8",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e7", "e8"],
          items: [
            topGroup(
              "Q1",
              "e9",
              "Q1",
              [subLeaf("(a)", "4", ["e10"]), subLeaf("(b)", "5", ["e11"])],
              {
                statedTotals: [
                  { marksText: "9", basis: "required", evidenceAlias: "e9", excerpt: "[9 marks]" },
                ],
              },
            ),
            topLeaf("Q2", "6", "e12", "Q2"),
          ],
        },
      ],
    }),
    expectedTree: [
      [[300, 400], 500],
      [[400, 500], 600],
    ],
    expectedPolicies: ["all", "all"],
    expectedPrinted: ["required:700", "required:900"],
    expectedIssues: [],
    expectedTotals: [2700, 2700],
  },
  {
    key: "E9",
    description: "Irregular but interpretable examination structure without standard Q1 labels",
    source: irregularInterpretablePaper,
    response: makePayload({
      title: "Cloud Architecture",
      sections: [
        {
          title: "Part Alpha — Foundations",
          instructions: "All tasks below are compulsory.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e3",
            excerpt: "All tasks below are compulsory.",
          },
          statedTotals: [],
          evidenceAliases: ["e2", "e3"],
          items: [
            topLeaf("Task One", "4.5", "e4", "Task One"),
            topLeaf("Task Two", "5.5", "e5", "Task Two"),
          ],
        },
        {
          title: "Part Beta — Case Analysis",
          instructions: "Select any one of the two scenarios.",
          answeringPolicy: {
            mode: "choose",
            requiredCount: 1,
            offeredCount: 2,
            note: null,
            evidenceAlias: "e7",
            excerpt: "Select any one of the two scenarios.",
          },
          statedTotals: [],
          evidenceAliases: ["e6", "e7"],
          items: [
            topLeaf("Scenario A", "10", "e8", "Scenario A"),
            topLeaf("Scenario B", "10", "e9", "Scenario B"),
          ],
        },
      ],
    }),
    expectedTree: [
      [450, 550],
      [1000, 1000],
    ],
    expectedPolicies: ["all", "choose1"],
    expectedPrinted: [],
    expectedIssues: [],
    expectedTotals: [3000, 2000],
  },
  {
    key: "E10",
    description: "Representative longer 4-page multi-section examination (R2-K)",
    source: r2k.source,
    response: makePayload({
      title: "Data management and distributed services",
      statedTotals: [
        {
          marksText: "96",
          basis: "offered",
          evidenceAlias: "e58",
          excerpt: "Paper offered total: 96 marks",
        },
        {
          marksText: "84",
          basis: "required",
          evidenceAlias: "e59",
          excerpt: "Paper required total: 84 marks",
        },
      ],
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e6",
            excerpt: "Answer all questions.",
          },
          statedTotals: [
            {
              marksText: "32",
              basis: "required",
              evidenceAlias: "e28",
              excerpt: "Section required total: 32 marks",
            },
          ],
          evidenceAliases: ["e5", "e6", "e18"],
          items: [
            topLeaf("Question 1", "4", "e7", "Question 1", ["e7", "e8", "e9"]),
            topLeaf("Question 2", "6", "e10", "Question 2", ["e10", "e11", "e12"]),
            topGroup("Question 3", "e13", "Question 3", [
              subGroup("(a)", ["e14"], [leaf3("(i)", "2", ["e15"]), leaf3("(ii)", "3", ["e16"])]),
              subLeaf("(b)", "3", ["e17"]),
            ]),
            topLeaf("Question 4", "5", "e19", "Question 4", ["e19", "e20", "e21"]),
            topLeaf("Question 5", "4", "e22", "Question 5", ["e22", "e23", "e24"]),
            topLeaf("Question 6", "5", "e25", "Question 6", ["e25", "e26", "e27"]),
          ],
        },
        {
          title: "Section B",
          instructions: following,
          answeringPolicy: {
            mode: "choose",
            requiredCount: 2,
            offeredCount: 3,
            note: null,
            evidenceAlias: "e30",
            excerpt: following,
          },
          statedTotals: [
            {
              marksText: "36",
              basis: "offered",
              evidenceAlias: "e45",
              excerpt: "Section offered total: 36 marks",
            },
            {
              marksText: "24",
              basis: "required",
              evidenceAlias: "e46",
              excerpt: "Section required total: 24 marks",
            },
          ],
          evidenceAliases: ["e29", "e30", "e36"],
          items: [
            topLeaf("Question 7", "12", "e31", "Question 7", ["e31", "e32", "e33", "e34", "e35"]),
            topLeaf("Question 8", "12", "e37", "Question 8", ["e37", "e38", "e39", "e40"]),
            topLeaf("Question 9", "12", "e41", "Question 9", ["e41", "e42", "e43", "e44"]),
          ],
        },
        {
          title: "Section C",
          instructions: "Answer both questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: 2,
            note: null,
            evidenceAlias: "e48",
            excerpt: "Answer both questions.",
          },
          statedTotals: [
            {
              marksText: "28",
              basis: "required",
              evidenceAlias: "e57",
              excerpt: "Section required total: 28 marks",
            },
          ],
          evidenceAliases: ["e47", "e48"],
          items: [
            topGroup("Q10", "e49", "Q10", [
              subLeaf("(a)", "6", ["e49", "e50"]),
              subLeaf("(b)", "8", ["e51", "e52"]),
            ]),
            topGroup("Q11", "e53", "Q11", [
              subLeaf("(a)", "5", ["e53", "e54"]),
              subLeaf("(b)", "9", ["e55", "e56"]),
            ]),
          ],
        },
      ],
    }),
    expectedTree: r2k.tree,
    expectedPolicies: r2k.policies,
    expectedPrinted: r2k.printed,
    expectedIssues: [],
    expectedTotals: [9600, 8400],
  },
  {
    key: "E11",
    description:
      "Hybrid source admitting bounded AI-recovered text and structured tables while retaining blocking review issues",
    source: buildHybridSupplementalSource(),
    admitSupplementalEvidence: true,
    response: makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [
            topLeaf("Q1", "4", "e3", "Q1", ["e3", "r2"]),
            topLeaf("Q2", "6", "r1", "Q2", ["r1", "r2"]),
            topLeaf("Q3", null, "r3", "Q3", ["r3"]),
          ],
        },
      ],
      uncertainties: [
        {
          category: "missing-marks",
          severity: "blocking",
          message: "Q3 mark cell in recovered table is unreadable.",
          targetSectionIndex: 0,
          targetItemIndex: 2,
          evidenceAlias: "r3",
          excerpt: "Q3",
        } satisfies Uncertainty,
      ],
    }),
    expectedTree: [[400, 600, null]],
    expectedPolicies: ["all"],
    expectedPrinted: [],
    expectedIssues: ["B:MISSING_MARKS", "B:UNREADABLE_STRUCTURE", "W:OTHER_EXTRACTION_ISSUE"],
  },
];
