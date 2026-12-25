import {
  SourceDocumentSchema,
  computeExamBlueprintFindingContextFingerprint,
  createWorkingDraftFromCandidate,
  evaluateExamBlueprintFindingReview,
  projectSourceSegmentText,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type SourceDocument,
} from "@paperforge/shared";
import { describe, expect, it } from "vitest";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { readSignals } from "../src/services/ai/blueprint-signals.js";
import { buildGeminiBlueprintPrompt } from "../src/services/ai/gemini-blueprint-prompt.js";
import {
  prepareStructuralEvidence,
  prepareSupplementalStructuralEvidence,
  resolveStructuralContext,
} from "../src/services/ai/structural-evidence.js";
import { extractNativeDocxDocument } from "../src/services/documents/index.js";
import { OoxmlSecurityError } from "../src/services/documents/office/ooxml-security.js";
import { extractNativePdfDocument } from "../src/services/documents/pdf/extractor.js";
import { fixtureId, paper } from "./helpers/exam-structural-sources.js";
import { buildDocxArchive, buildPngHeaderBytes } from "./helpers/synthetic-docx.js";
import { buildSyntheticPdf, pdfRectOp, pdfTextOp } from "./helpers/synthetic-pdf.js";

type ShapeNode = "L" | readonly ShapeNode[];
type MarkNode = number | null | readonly MarkNode[];

interface BenchmarkExpectation {
  readonly id: string;
  readonly label: string;
  readonly sections: readonly {
    readonly policy: string;
    readonly items: readonly MarkNode[];
    readonly statedTotals?: readonly number[];
  }[];
  readonly requireUnmarkedNotice?: boolean;
  readonly requireLayoutNotice?: boolean;
}

export interface BenchmarkMetricScore {
  readonly matched: number;
  readonly total: number;
  readonly pct: number;
}

export interface PaperBenchmarkScore {
  readonly id: string;
  readonly label: string;
  readonly questionsFound: BenchmarkMetricScore;
  readonly nesting: BenchmarkMetricScore;
  readonly marks: BenchmarkMetricScore;
  readonly sectionRules: BenchmarkMetricScore;
  readonly error?: string;
}

function toMarkNode(item: ExamBlueprintCandidateItem): MarkNode {
  return item.kind === "question"
    ? (item.marksHundredths ?? null)
    : item.children.map((child) => toMarkNode(child));
}

function toShapeNode(node: MarkNode): ShapeNode {
  return Array.isArray(node) ? node.map((child) => toShapeNode(child)) : "L";
}

function flattenLeaves(nodes: readonly MarkNode[]): (number | null)[] {
  const out: (number | null)[] = [];
  for (const node of nodes) {
    if (Array.isArray(node)) out.push(...flattenLeaves(node));
    else out.push(node as number | null);
  }
  return out;
}

function countShapeMatches(
  expected: readonly ShapeNode[],
  actual: readonly ShapeNode[],
): {
  matched: number;
  total: number;
} {
  let matched = 0;
  let total = 0;
  const maxLen = Math.max(expected.length, actual.length);
  for (let i = 0; i < maxLen; i += 1) {
    const exp = expected[i];
    const act = actual[i];
    if (exp === undefined) {
      // Extra unexpected node penalizes denominator slightly via total? Keep total = expected nodes.
      continue;
    }
    total += 1;
    if (exp === "L") {
      if (act === "L") matched += 1;
    } else if (Array.isArray(act)) {
      matched += 1;
      const child = countShapeMatches(exp, act);
      matched += child.matched;
      total += child.total;
    } else {
      const child = countShapeMatches(exp, []);
      total += child.total;
    }
  }
  return { matched, total };
}

function scoreMetric(matched: number, total: number): BenchmarkMetricScore {
  const safeTotal = Math.max(1, total);
  return {
    matched,
    total: safeTotal,
    pct: Math.round((matched / safeTotal) * 100),
  };
}

function scoreCandidate(
  expected: BenchmarkExpectation,
  candidate: ExamBlueprintCandidate | undefined,
  error?: string,
): PaperBenchmarkScore {
  const expectedLeaves = expected.sections.flatMap((s) => flattenLeaves(s.items));
  const expectedTotals = expected.sections.flatMap((s) => s.statedTotals ?? []);
  const expectedShapes = expected.sections.map((s) => s.items.map(toShapeNode));
  const totalNestingNodes = expectedShapes.reduce(
    (sum, shape) => sum + countShapeMatches(shape, []).total,
    0,
  );
  const totalMarkChecks = expectedLeaves.length + expectedTotals.length;

  if (!candidate) {
    return {
      id: expected.id,
      label: expected.label,
      questionsFound: scoreMetric(0, expectedLeaves.length),
      nesting: scoreMetric(0, totalNestingNodes),
      marks: scoreMetric(0, totalMarkChecks),
      sectionRules: scoreMetric(0, expected.sections.length),
      ...(error ? { error } : {}),
    };
  }

  const actualSections = candidate.sections;
  const actualLeaves = actualSections.flatMap((s) =>
    flattenLeaves(s.items.map((item) => toMarkNode(item))),
  );
  const qMatched = Math.min(actualLeaves.length, expectedLeaves.length);
  const qDenom = Math.max(actualLeaves.length, expectedLeaves.length);

  let nestMatched = 0;
  let nestTotal = 0;
  let markMatched = 0;
  let ruleMatched = 0;

  for (let sIdx = 0; sIdx < expected.sections.length; sIdx += 1) {
    const expSec = expected.sections[sIdx]!;
    const actSec = actualSections[sIdx];
    const expShape = expectedShapes[sIdx]!;
    const actShape = actSec ? actSec.items.map((item) => toShapeNode(toMarkNode(item))) : [];
    const nest = countShapeMatches(expShape, actShape);
    nestMatched += nest.matched;
    nestTotal += nest.total;

    const expSecLeaves = flattenLeaves(expSec.items);
    const actSecLeaves = actSec ? flattenLeaves(actSec.items.map(toMarkNode)) : [];
    for (let i = 0; i < expSecLeaves.length; i += 1) {
      if (i < actSecLeaves.length && actSecLeaves[i] === expSecLeaves[i]) {
        markMatched += 1;
      }
    }

    if (expSec.statedTotals) {
      const actTotals = (actSec?.statedTotals ?? []).map((t) => t.marksHundredths);
      for (const expectedTotal of expSec.statedTotals) {
        if (actTotals.includes(expectedTotal)) markMatched += 1;
      }
    }

    const actPolicy =
      actSec?.answeringPolicy?.mode === "choose"
        ? `choose:${actSec.answeringPolicy.requiredCount}`
        : (actSec?.answeringPolicy?.mode ?? "?");
    if (actPolicy === expSec.policy) {
      ruleMatched += 1;
    }
  }

  return {
    id: expected.id,
    label: expected.label,
    questionsFound: scoreMetric(qMatched, qDenom),
    nesting: scoreMetric(nestMatched, nestTotal),
    marks: scoreMetric(markMatched, totalMarkChecks),
    sectionRules: scoreMetric(ruleMatched, expected.sections.length),
  };
}

function buildSyntheticWordTableExam(): SourceDocument {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
  <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/circuit.png"/>
</Relationships>`;
  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%1)"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="5"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p><w:r><w:t>Exam title: Synthetic Digital Systems Paper</w:t></w:r></w:p>
    <w:p><w:r><w:t>Section A</w:t></w:r></w:p>
    <w:p><w:r><w:t>Answer all questions.</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>Question</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Details</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Marks</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Q1</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Combinational logic design.</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>[15 marks]</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p/></w:tc>
        <w:tc><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>Define a Karnaugh map.</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>5</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p/></w:tc>
        <w:tc><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>Compare NAND and NOR universality.</w:t></w:r></w:p></w:tc>
        <w:tc><w:p/></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p/></w:tc>
        <w:tc>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>Identify the gates in the figure below.</w:t></w:r></w:p>
          <w:p><w:r><w:drawing><wp:inline><a:blip r:embed="rIdImg"/></wp:inline></w:drawing></w:r></w:p>
        </w:tc>
        <w:tc><w:p><w:r><w:t>5</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Q2</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Explain synchronous sequential counters.</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>6</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

  const bytes = buildDocxArchive({
    "[Content_Types].xml": contentTypes,
    "_rels/.rels": rootRels,
    "word/_rels/document.xml.rels": docRels,
    "word/numbering.xml": numberingXml,
    "word/document.xml": documentXml,
    "word/media/circuit.png": buildPngHeaderBytes(320, 200),
  });
  return extractNativeDocxDocument({ fileName: "synthetic-table-exam.docx", content: bytes });
}

async function buildRightAlignedPdf(): Promise<SourceDocument> {
  const LEFT = 55;
  const RIGHT = 490;
  const at = (text: string, x: number, y: number) => pdfTextOp(text, x, y, 11);
  const operations = [
    pdfRectOp({ x: 0, y: 700, width: 612, height: 92, fillRgb: [0.1, 0.3, 0.5] }),
    at("SYNTHETIC METEOROLOGY EXAM", LEFT, 760),
    at("Atmosphere and Weather", LEFT, 730),
    at("Answer all questions in both sections.", LEFT, 680),
    at("Section A: Clouds", LEFT, 650),
    at("Answer all questions.", LEFT, 630),
    at("1. Answer both parts about clouds.", LEFT, 600),
    at("(a) Explain how a cloud forms.", 75, 580),
    at("[4 marks]", RIGHT, 580),
    at("(b) Explain how fog forms.", 75, 560),
    at("[4 marks]", RIGHT, 560),
    at("2. Describe the main features of a cold front.", LEFT, 530),
    at("Section B: Winds", LEFT, 500),
    at("Answer all questions.", LEFT, 480),
    at("3. A harbour records its winds.", LEFT, 450),
    at("(a) Design a table storing each reading.", 75, 430),
    at("[10 marks]", RIGHT, 430),
    at("(b) Explain a sea breeze.", 75, 410),
    at("[8 marks]", RIGHT, 410),
  ];
  const { document } = await extractNativePdfDocument({
    fileName: "synthetic-right-aligned.pdf",
    content: buildSyntheticPdf([{ operations }]),
  });
  return document;
}

async function buildTwoColumnPdf(): Promise<SourceDocument> {
  const LEFT = 55;
  const RIGHT_COL = 330;
  const at = (text: string, x: number, y: number) => pdfTextOp(text, x, y, 11);
  const operations = [
    at("Section A", LEFT, 740),
    at("Answer all questions.", LEFT, 720),
    at("1. Define entropy.", LEFT, 690),
    at("[4 marks]", 220, 690),
    at("2. Explain enthalpy.", LEFT, 660),
    at("[4 marks]", 220, 660),
    at("3. State Hess's law.", LEFT, 630),
    at("[4 marks]", 220, 630),
    at("4. Describe Gibbs energy.", RIGHT_COL, 690),
    at("[5 marks]", 500, 690),
    at("5. Compare catalysts.", RIGHT_COL, 660),
    at("[5 marks]", 500, 660),
    at("6. Explain reaction rate.", RIGHT_COL, 630),
    at("[5 marks]", 500, 630),
  ];
  const { document } = await extractNativePdfDocument({
    fileName: "synthetic-two-column.pdf",
    content: buildSyntheticPdf([{ operations }]),
  });
  return document;
}

function buildScannedPdfWithSectionTotal(): SourceDocument {
  const lines = [
    "Exam title: Synthetic Object-Oriented Programming Scan",
    "Section A",
    "Answer all questions.",
    "Section A required total: 30 marks",
    "1. Define polymorphism. [5 marks]",
    "2. Explain encapsulation. [5 marks]",
    "3. Describe inheritance.",
    "4. Compare interfaces and abstract classes.",
    "5. Explain method overriding.",
    "6. Discuss composition over inheritance.",
  ];
  const provenance = { kind: "pdf" as const, pageNumber: 1, granularity: "page" as const };
  const assetId = fixtureId(9100);
  const segmentEvidence = lines.map((recoveredText, i) => ({
    segmentId: fixtureId(1100 + i),
    origin: "ai" as const,
    kind: "text" as const,
    provenance,
    visualAssetIds: [assetId],
    aiProvenance: { provider: "gemini" as const, model: "gemini-4-hydrogen" },
    recoveredText,
  }));
  return SourceDocumentSchema.parse({
    id: fixtureId(0),
    fileName: "synthetic-scan.pdf",
    format: "pdf",
    status: "partial",
    warnings: [
      {
        code: "OTHER_LIMITATION",
        message: "Scanned page text was recovered visually.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    segments: segmentEvidence.map((ev) => ({
      id: ev.segmentId,
      text: projectSourceSegmentText(ev),
      locator: { kind: "pdf-page" as const, pageNumber: 1 },
    })),
    ingestion: {
      version: 1,
      segmentEvidence,
      visualAssets: [
        {
          id: assetId,
          kind: "rendered-page",
          provenance,
          mimeType: "image/png",
          byteLength: 120,
          sha256: "b".repeat(64),
          widthPx: 800,
          heightPx: 1_100,
        },
      ],
      auxiliaryContent: [],
      unresolvedVisuals: [],
    },
  });
}

async function buildBenchmarkCases(): Promise<
  readonly {
    readonly expected: BenchmarkExpectation;
    readonly source: SourceDocument;
  }[]
> {
  return [
    {
      expected: {
        id: "numbered-styles",
        label: "1. Numbered styles (1., Q1, (1), 1))",
        sections: [{ policy: "all", items: [400, 600, 500, 500] }],
      },
      source: paper([
        "Exam title: Synthetic Numbering Styles Exam",
        "Section A",
        "Answer all questions.",
        "1. Define a hash collision. [4 marks]",
        "2) Compare open addressing and separate chaining. [6 marks]",
        "(3) Explain load factor and rehashing. [5 marks]",
        "Q4. Derive the amortized lookup time. [5 marks]",
      ]),
    },
    {
      expected: {
        id: "nested-parts",
        label: "2. Nested parts (Q1(a)(i), Q1(a)(ii), Q1(b))",
        sections: [
          {
            policy: "all",
            items: [
              [[300, 400], 500],
              [400, 600],
            ],
          },
        ],
      },
      source: paper([
        "Exam title: Synthetic Operating Systems Exam",
        "Section A",
        "Answer all questions.",
        "Q1 [12 marks]",
        "(a) [7 marks]",
        "(i) Define a semaphore. [3 marks]",
        "(ii) Compare a mutex and a semaphore. [4 marks]",
        "(b) Explain deadlock prevention. [5 marks]",
        "Q2",
        "(a) State two scheduling metrics. [4 marks]",
        "(b) Compare SJF and round robin. [6 marks]",
      ]),
    },
    {
      expected: {
        id: "word-docx-tables",
        label: "3. Word .docx with table + unmarked subpart + diagram cell",
        sections: [{ policy: "all", items: [[500, null, 500], 600] }],
        requireUnmarkedNotice: true,
      },
      source: buildSyntheticWordTableExam(),
    },
    {
      expected: {
        id: "choose-n-section",
        label: "4. Choose-N section (Answer any 3 of 5)",
        sections: [{ policy: "choose:3", items: [1000, 1000, 1000, 1000, 1000] }],
      },
      source: paper([
        "Exam title: Synthetic Database Systems Exam",
        "Section A",
        "Answer any 3 of the following 5 questions.",
        "Q1 Normalize the order schema. [10 marks]",
        "Q2 Explain B+ tree splitting. [10 marks]",
        "Q3 Compare 2PL and MVCC. [10 marks]",
        "Q4 Design a hash join plan. [10 marks]",
        "Q5 Describe write-ahead logging. [10 marks]",
      ]),
    },
    {
      expected: {
        id: "right-aligned-marks",
        label: "5. Right-aligned marks PDF",
        sections: [
          { policy: "all", items: [[400, 400], null] },
          { policy: "all", items: [[1000, 800]] },
        ],
        requireUnmarkedNotice: true,
      },
      source: await buildRightAlignedPdf(),
    },
    {
      expected: {
        id: "two-column-layout",
        label: "6. Two-column layout PDF",
        sections: [{ policy: "all", items: [400, 400, 400, 500, 500, 500] }],
        requireLayoutNotice: true,
      },
      source: await buildTwoColumnPdf(),
    },
    {
      expected: {
        id: "scanned-pdf-unmarked",
        label: "7. Scanned AI-recovered PDF with section total & unmarked questions",
        sections: [
          {
            policy: "all",
            items: [500, 500, null, null, null, null],
            statedTotals: [3000],
          },
        ],
        requireUnmarkedNotice: true,
      },
      source: buildScannedPdfWithSectionTotal(),
    },
  ];
}

/**
 * Baseline scores measured on base revision `c008e0f` prior to the issue #98 extraction fixes.
 */
const BASELINE_SCORES_C008E0F: Readonly<
  Record<
    string,
    {
      readonly questionsFoundPct: number;
      readonly nestingPct: number;
      readonly marksPct: number;
      readonly sectionRulesPct: number;
    }
  >
> = {
  "numbered-styles": { questionsFoundPct: 75, nestingPct: 75, marksPct: 50, sectionRulesPct: 100 },
  "nested-parts": { questionsFoundPct: 100, nestingPct: 100, marksPct: 100, sectionRulesPct: 100 },
  "word-docx-tables": { questionsFoundPct: 0, nestingPct: 0, marksPct: 0, sectionRulesPct: 100 },
  "choose-n-section": {
    questionsFoundPct: 100,
    nestingPct: 100,
    marksPct: 100,
    sectionRulesPct: 100,
  },
  "right-aligned-marks": {
    questionsFoundPct: 100,
    nestingPct: 100,
    marksPct: 100,
    sectionRulesPct: 100,
  },
  "two-column-layout": {
    questionsFoundPct: 100,
    nestingPct: 100,
    marksPct: 100,
    sectionRulesPct: 100,
  },
  "scanned-pdf-unmarked": {
    questionsFoundPct: 0,
    nestingPct: 0,
    marksPct: 0,
    sectionRulesPct: 0,
  },
};

describe("synthetic past-paper accuracy benchmark", () => {
  it("achieves full accuracy across all 7 synthetic paper types with zero regressions vs c008e0f", async () => {
    const cases = await buildBenchmarkCases();
    const scores: PaperBenchmarkScore[] = [];
    const candidatesById = new Map<string, ExamBlueprintCandidate>();

    for (const item of cases) {
      const reader = { get: () => ({ document: item.source, originalFileKey: null }) };
      const extract = createExamBlueprintExtraction(reader);
      const candidate = await extract([{ documentId: item.source.id }]);
      candidatesById.set(item.expected.id, candidate);
      scores.push(scoreCandidate(item.expected, candidate));
    }

    if (process.env.PF_BENCHMARK_REPORT === "1") {
      console.log(JSON.stringify(scores, null, 2));
    }

    expect(scores).toHaveLength(7);
    for (const score of scores) {
      const baseline = BASELINE_SCORES_C008E0F[score.id]!;
      expect(score.questionsFound.pct).toBeGreaterThanOrEqual(baseline.questionsFoundPct);
      expect(score.nesting.pct).toBeGreaterThanOrEqual(baseline.nestingPct);
      expect(score.marks.pct).toBeGreaterThanOrEqual(baseline.marksPct);
      expect(score.sectionRules.pct).toBeGreaterThanOrEqual(baseline.sectionRulesPct);

      expect(score.questionsFound.pct).toBe(100);
      expect(score.nesting.pct).toBe(100);
      expect(score.marks.pct).toBe(100);
      expect(score.sectionRules.pct).toBe(100);
    }

    // Word .docx table: unmarked subpart (b) preserved with MISSING_MARKS + group total [15 marks]
    const wordCandidate = candidatesById.get("word-docx-tables")!;
    const wordQ1 = wordCandidate.sections[0]!.items[0]!;
    expect(wordQ1.kind).toBe("group");
    if (wordQ1.kind === "group") {
      expect(wordQ1.statedTotals).toEqual([{ basis: "required", marksHundredths: 1500 }]);
      expect(wordQ1.children).toHaveLength(3);
      expect(wordQ1.children[1]).toMatchObject({ kind: "question" });
      expect("marksHundredths" in wordQ1.children[1]!).toBe(false);
    }
    expect(wordCandidate.extractionIssues).toContainEqual(
      expect.objectContaining({ code: "MISSING_MARKS", severity: "blocking" }),
    );
    expect(wordCandidate.extractionIssues).toContainEqual(
      expect.objectContaining({ code: "UNREADABLE_STRUCTURE", severity: "blocking" }),
    );

    // Right-aligned marks: keeps Q2 missing mark without false layout warnings
    const rightAligned = candidatesById.get("right-aligned-marks")!;
    expect(rightAligned.extractionIssues).toMatchObject([{ code: "MISSING_MARKS" }]);

    // Two-column layout: flags layout uncertainty for lecturer review
    const twoCol = candidatesById.get("two-column-layout")!;
    expect(twoCol.extractionIssues).toContainEqual(
      expect.objectContaining({ code: "UNREADABLE_STRUCTURE", severity: "blocking" }),
    );

    // Scanned PDF: retains section printed total (30 marks), 4 unmarked questions, and review notice
    const scan = candidatesById.get("scanned-pdf-unmarked")!;
    expect(scan.sections[0]!.statedTotals).toEqual([{ basis: "required", marksHundredths: 3000 }]);
    expect(scan.extractionIssues.filter((i) => i.code === "MISSING_MARKS")).toHaveLength(4);
    expect(scan.extractionIssues).toContainEqual(
      expect.objectContaining({ code: "UNREADABLE_STRUCTURE", severity: "blocking" }),
    );
  });

  it("preserves Word table subpart text alongside embedded visuals, Roman auto-numbering, AlternateContent, and multi-paragraph cells", async () => {
    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
    const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
  <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fig.png"/>
</Relationships>`;
    const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="(%1)"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="9"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
  <w:body>
    <w:p><w:r><w:t>Section A</w:t></w:r></w:p>
    <w:p><w:r><w:t>Answer all questions.</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>Question</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Prompt</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Marks</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Q1</w:t></w:r></w:p></w:tc>
        <w:tc>
          <w:p><w:r><w:t>(a) Explain pipelining.</w:t></w:r></w:p>
          <w:p><mc:AlternateContent><mc:Choice Requires="wps"><w:r><w:t>(b) Identify data hazards.</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>(b) Identify data hazards.</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>
        </w:tc>
        <w:tc>
          <w:p><w:r><w:t>4</w:t></w:r></w:p>
          <w:p/>
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p/></w:tc>
        <w:tc>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr></w:pPr><w:r><w:t>State forwarding paths.</w:t></w:r></w:p>
        </w:tc>
        <w:tc><w:p><w:r><w:t>3</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p/></w:tc>
        <w:tc>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr></w:pPr><w:r><w:t>Draw stall cycles.</w:t></w:r></w:p>
          <w:p><w:r><w:drawing><wp:inline><a:blip r:embed="rIdImg"/></wp:inline></w:drawing></w:r></w:p>
        </w:tc>
        <w:tc><w:p><w:r><w:t>3</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Diagram</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:drawing><wp:inline><a:blip r:embed="rIdImg"/></wp:inline></w:drawing></w:r></w:p></w:tc>
        <w:tc><w:p/></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

    const doc = extractNativeDocxDocument({
      fileName: "synthetic-rich-table.docx",
      content: buildDocxArchive({
        "[Content_Types].xml": contentTypes,
        "_rels/.rels": rootRels,
        "word/_rels/document.xml.rels": docRels,
        "word/numbering.xml": numberingXml,
        "word/document.xml": documentXml,
        "word/media/fig.png": buildPngHeaderBytes(200, 120),
      }),
    });

    const tableEv = doc.ingestion!.segmentEvidence.find((e) => e.kind === "table")!;
    if (tableEv.kind !== "table") throw new Error("Expected table evidence");
    // Image-only cell stays unreadable; text+drawing cell preserves text and emits OMITTED_VISUAL_CONTENT
    const cellText = (r: number, c: number) =>
      tableEv.table.cells.find((cell) => cell.row === r && cell.column === c)?.content;
    expect(cellText(2, 2)).toEqual({
      state: "text",
      text: "(a) Explain pipelining.\n(b) Identify data hazards.",
    });
    expect(cellText(3, 2)).toEqual({ state: "text", text: "(i) State forwarding paths." });
    expect(cellText(4, 2)).toEqual({ state: "text", text: "(ii) Draw stall cycles." });
    expect(cellText(5, 2)).toEqual({ state: "unreadable" });
    expect(doc.warnings.some((w) => w.code === "OMITTED_VISUAL_CONTENT")).toBe(true);

    const reader = { get: () => ({ document: doc, originalFileKey: null }) };
    const candidate = await createExamBlueprintExtraction(reader)([{ documentId: doc.id }]);
    const q1 = candidate.sections[0]!.items[0]!;
    expect(q1.kind).toBe("group");
    if (q1.kind === "group") {
      // (a) [4 marks], (b) -> (i) [3 marks], (ii) [3 marks]
      expect(toMarkNode(q1)).toEqual([400, [300, 300]]);
    }
  });

  it("admits large Word question tables (>40 rows) for compatible models without changing Gemini pilot limits", () => {
    const rowsXml = Array.from(
      { length: 45 },
      (_, i) =>
        `<w:tr><w:tc><w:p><w:r><w:t>Q${i + 1}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Explain topic ${i + 1}.</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr>`,
    ).join("");
    const doc = extractNativeDocxDocument({
      fileName: "synthetic-45-row-table.docx",
      content: buildDocxArchive({
        "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
        "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
        "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Section A</w:t></w:r></w:p>
    <w:p><w:r><w:t>Answer all questions.</w:t></w:r></w:p>
    <w:tbl>
      <w:tr><w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>Question</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Prompt</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Marks</w:t></w:r></w:p></w:tc>
      </w:tr>
      ${rowsXml}
    </w:tbl>
  </w:body>
</w:document>`,
      }),
    });
    const reader = { get: () => ({ document: doc, originalFileKey: null }) };

    // Gemini pilot default keeps the 40-row cap unchanged
    const pilotCtx = resolveStructuralContext([{ documentId: doc.id }], reader, false, false);
    const pilotPlan = buildGeminiBlueprintPrompt(
      { structuralSources: pilotCtx },
      { admitSupplementalEvidence: true },
    );
    expect(JSON.parse(pilotPlan.contents).supplementalEvidence).toEqual([]);

    // Compatible wide mode admits the 46-row Word table cleanly
    const wideCtx = resolveStructuralContext([{ documentId: doc.id }], reader, true, true);
    expect(prepareSupplementalStructuralEvidence(wideCtx)).toHaveLength(1);
  });

  it("preserves mid-line parenthetical numbers in both Gemini literal scanner and offline extraction", async () => {
    const source = paper([
      "Section A",
      "Answer all questions.",
      "1. Explain one (1) reason. [3 marks]",
      "2. Give two (2) examples. [4 marks]",
    ]);
    const reader = { get: () => ({ document: source, originalFileKey: null }) };
    const ctx = resolveStructuralContext([{ documentId: source.id }], reader);
    const evidence = prepareStructuralEvidence(ctx);

    const geminiLabels = readSignals(evidence.entries, "provider", true)
      .filter((event) => event.kind === "label")
      .map((event) => Number(event.text.match(/\d+/)?.[0]));
    expect(geminiLabels).toEqual([1, 2]);

    const localLabels = readSignals(evidence.entries, "local", false)
      .filter((event) => event.kind === "label")
      .map((event) => Number(event.text.match(/\d+/)?.[0]));
    expect(localLabels).toEqual([1, 2]);

    const candidate = await createExamBlueprintExtraction(reader)([{ documentId: source.id }]);
    expect(candidate.sections).toHaveLength(1);
    expect(candidate.sections[0]!.items.map(toMarkNode)).toEqual([300, 400]);
  });

  it("extracts scan-only PDFs through default offline extraction with blocking findings and rejects them when allowSupplementalEvidence is false", async () => {
    const scanDoc = buildScannedPdfWithSectionTotal();
    const reader = { get: () => ({ document: scanDoc, originalFileKey: null }) };
    const extract = createExamBlueprintExtraction(reader);

    const candidate = await extract([{ documentId: scanDoc.id }]);
    expect(candidate.sections).toHaveLength(1);
    expect(candidate.sections[0]!.items).toHaveLength(6);
    expect(candidate.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: candidate.sections[0]!.id,
      }),
    );

    await expect(
      extract([{ documentId: scanDoc.id }], { allowSupplementalEvidence: false }),
    ).rejects.toMatchObject({ code: "SOURCE_UNUSABLE" });
  });

  it("respects allowSupplementalEvidence: false on Word tables and targets Section B for Section B tables", async () => {
    const wordDoc = buildSyntheticWordTableExam();
    const wordReader = { get: () => ({ document: wordDoc, originalFileKey: null }) };
    const blocked = await createExamBlueprintExtraction(wordReader)([{ documentId: wordDoc.id }], {
      allowSupplementalEvidence: false,
    });
    expect(blocked.sections[0]?.items ?? []).toHaveLength(0);

    const multiSectionDoc = extractNativeDocxDocument({
      fileName: "synthetic-section-b-table.docx",
      content: buildDocxArchive({
        "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
        "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
        "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Section A</w:t></w:r></w:p>
    <w:p><w:r><w:t>Answer all questions.</w:t></w:r></w:p>
    <w:p><w:r><w:t>Q1. Explain virtual memory. [10 marks]</w:t></w:r></w:p>
    <w:p><w:r><w:t>Section B</w:t></w:r></w:p>
    <w:p><w:r><w:t>Answer all questions.</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>Question</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Details</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Marks</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Q2</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Describe page replacement policies.</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`,
      }),
    });

    const multiReader = { get: () => ({ document: multiSectionDoc, originalFileKey: null }) };
    const candidate = await createExamBlueprintExtraction(multiReader)([
      { documentId: multiSectionDoc.id },
    ]);
    expect(candidate.sections).toHaveLength(2);
    const [sectionA, sectionB] = candidate.sections;
    const suppIssues = candidate.extractionIssues.filter((issue) =>
      issue.message.includes("AI-recovered or complex table evidence"),
    );
    expect(suppIssues).toHaveLength(1);
    expect(suppIssues[0]!.targetId).toBe(sectionB!.id);
    expect(suppIssues[0]!.targetId).not.toBe(sectionA!.id);
  });

  it("attaches a blocking structural review finding for trailing unmarked numbered instructions that stays open after entering marks", async () => {
    const source = paper([
      "Section A",
      "Answer all questions.",
      "Section A required total: 20 marks",
      "1. Define a binary search tree. [5 marks]",
      "2. Explain tree rotations. [5 marks]",
      "(3) Use black ink.",
      "(4) Show your work.",
    ]);
    const reader = { get: () => ({ document: source, originalFileKey: null }) };
    const candidate = await createExamBlueprintExtraction(reader)([{ documentId: source.id }]);

    const structuralFindings = candidate.extractionIssues.filter(
      (issue) =>
        issue.severity === "blocking" &&
        issue.resolution !== "enter-mark" &&
        /unmarked numbered lines/i.test(issue.message),
    );
    expect(structuralFindings).toHaveLength(1);
    expect(structuralFindings[0]!.resolution).toBeUndefined();

    // Even after filling marks on all 4 leaves, the structural finding stays open (requires explicit review note)
    const workingDraft = createWorkingDraftFromCandidate(candidate);
    for (const item of workingDraft.sections[0]!.items) {
      if (item.kind === "question" && item.rawMarks === "") {
        item.rawMarks = "5";
      }
    }
    const structuralFinding = structuralFindings[0]!;
    const fingerprint = computeExamBlueprintFindingContextFingerprint(
      workingDraft,
      structuralFinding.targetId,
    );
    const reviewState = evaluateExamBlueprintFindingReview(
      structuralFinding,
      fingerprint,
      undefined,
      new Map(),
    );
    expect(reviewState).toBe("open");
  });

  it("flags trailing unmarked instructions at the end of a section that another section follows", async () => {
    const extract = async (lines: string[]) => {
      const source = paper(lines);
      const reader = { get: () => ({ document: source, originalFileKey: null }) };
      const candidate = await createExamBlueprintExtraction(reader)([{ documentId: source.id }]);
      const targets = candidate.extractionIssues
        .filter((issue) => /unmarked numbered lines/i.test(issue.message))
        .map((issue) => [issue.severity, issue.resolution, issue.targetId]);
      return { candidate, targets };
    };
    const sectionA = [
      "Section A",
      "Answer all questions.",
      "1. Define a binary search tree. [5 marks]",
      "2. Explain tree rotations. [5 marks]",
    ];

    const { candidate, targets } = await extract([
      ...sectionA,
      "(3) Use black ink.",
      "(4) Show your work.",
      "Section B",
      "Answer all questions.",
      "1. Compare stacks and queues. [10 marks]",
    ]);
    expect(candidate.sections).toHaveLength(2);
    expect(targets).toEqual([["blocking", undefined, candidate.sections[0]!.id]]);

    // A repeated heading keeps the section open, so question 4 still confirms question 3.
    const continued = await extract([
      ...sectionA,
      "3. Explain tree balancing.",
      "Section A (continued)",
      "4. Compare stacks and queues. [10 marks]",
    ]);
    expect(continued.targets).toEqual([]);
  });

  it("keeps marked subparts when a Word table has another multiline column before the prompt", async () => {
    const cell = (text: string) =>
      `<w:tc>${text
        .split("\n")
        .map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`)
        .join("")}</w:tc>`;
    const extractRows = async (...rows: string[][]) => {
      const document = extractNativeDocxDocument({
        fileName: "synthetic-topic-column.docx",
        content: buildDocxArchive({
          "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
          "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
          "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>Section A</w:t></w:r></w:p>
<w:p><w:r><w:t>Answer all questions.</w:t></w:r></w:p>
<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr>${["No", "Topic", "Prompt", "Marks"].map(cell).join("")}</w:tr>
${rows.map((row) => `<w:tr>${row.map(cell).join("")}</w:tr>`).join("")}</w:tbl>
</w:body></w:document>`,
        }),
      });
      const reader = { get: () => ({ document, originalFileKey: null }) };
      return createExamBlueprintExtraction(reader)([{ documentId: document.id }]);
    };

    for (const topic of ["Memory\nStorage", "Memory", "Part 1\nStorage"]) {
      const candidate = await extractRows(
        ["Q1", "Logic", "Explain gates.", "5"],
        ["Q2", topic, "(a) Explain.\n(b) Discuss.", "4\n6"],
      );
      expect(candidate.sections).toHaveLength(1);
      expect(candidate.sections[0]!.items.map(toMarkNode)).toEqual([500, [400, 600]]);
    }

    // A prompt that does not line up with the marks keeps its subparts and asks for a review.
    const unaligned = await extractRows([
      "Q1",
      "Memory\nStorage",
      "(a) Explain.\nUse a diagram.\n(b) Discuss.",
      "4\n6",
    ]);
    expect(unaligned.sections[0]!.items.map(toMarkNode).map(toShapeNode)).toEqual([
      toShapeNode([400, 600]),
    ]);
    expect(unaligned.extractionIssues).toContainEqual(
      expect.objectContaining({
        severity: "blocking",
        message: "Multiple allocations cannot be associated reliably.",
      }),
    );
  });

  it("honors DOCX w:start on lowerRoman lists and bounds oversized lvlText templates before allocation", () => {
    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
    const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
</Relationships>`;

    const startDoc = extractNativeDocxDocument({
      fileName: "synthetic-roman-start.docx",
      content: buildDocxArchive({
        "[Content_Types].xml": contentTypes,
        "_rels/.rels": rootRels,
        "word/_rels/document.xml.rels": docRels,
        "word/numbering.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0">
      <w:start w:val="4"/>
      <w:numFmt w:val="lowerRoman"/>
      <w:lvlText w:val="(%1)"/>
    </w:lvl>
  </w:abstractNum>
  <w:num w:numId="7"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`,
        "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr></w:pPr><w:r><w:t>Fourth item.</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr></w:pPr><w:r><w:t>Fifth item.</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr></w:pPr><w:r><w:t>Sixth item.</w:t></w:r></w:p>
  </w:body>
</w:document>`,
      }),
    });
    expect(startDoc.segments.map((segment) => segment.text)).toEqual([
      "(iv) Fourth item.",
      "(v) Fifth item.",
      "(vi) Sixth item.",
    ]);

    // Oversized lvlText template (>32 chars) is bounded so it never expands into huge prefixes
    const hugeLvlText = `${"X".repeat(2_000)}(%1)`;
    const boundedDoc = extractNativeDocxDocument({
      fileName: "synthetic-oversized-lvltext.docx",
      content: buildDocxArchive({
        "[Content_Types].xml": contentTypes,
        "_rels/.rels": rootRels,
        "word/_rels/document.xml.rels": docRels,
        "word/numbering.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="2">
    <w:lvl w:ilvl="0">
      <w:numFmt w:val="decimal"/>
      <w:lvlText w:val="${hugeLvlText}"/>
    </w:lvl>
  </w:abstractNum>
  <w:num w:numId="8"><w:abstractNumId w:val="2"/></w:num>
</w:numbering>`,
        "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="8"/></w:numPr></w:pPr><w:r><w:t>Bounded item.</w:t></w:r></w:p>
  </w:body>
</w:document>`,
      }),
    });
    expect(boundedDoc.segments[0]!.text).toBe("1. Bounded item.");
    expect(boundedDoc.segments[0]!.text.length).toBeLessThan(64);

    // Table character limit fails fast incrementally while building cells
    const bigTableRows = Array.from(
      { length: 20 },
      (_, i) =>
        `<w:tr><w:tc><w:p><w:r><w:t>Row ${i}: ${"A".repeat(40)}</w:t></w:r></w:p></w:tc></w:tr>`,
    ).join("");
    expect(() =>
      extractNativeDocxDocument(
        {
          fileName: "synthetic-over-limit-table.docx",
          content: buildDocxArchive({
            "[Content_Types].xml": contentTypes,
            "_rels/.rels": rootRels,
            "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:tbl>${bigTableRows}</w:tbl></w:body>
</w:document>`,
          }),
        },
        { limits: { maxExtractedCharacters: 200 } },
      ),
    ).toThrow(OoxmlSecurityError);
  });
});
