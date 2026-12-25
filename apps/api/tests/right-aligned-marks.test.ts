import type { ExamBlueprintCandidateItem, SourceDocument } from "@paperforge/shared";
import { describe, expect, it, vi } from "vitest";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { createCompatibleBlueprintExtractor } from "../src/services/ai/gemini-blueprint.js";
import type { GeminiBlueprintResponsePayload } from "../src/services/ai/gemini-blueprint-response.js";
import type { StructuredModelRequest } from "../src/services/ai/structured-model.js";
import { extractNativePdfDocument } from "../src/services/documents/pdf/extractor.js";
import { topLeaf } from "./helpers/blueprint-ai-evaluation.js";
import { paper } from "./helpers/exam-structural-sources.js";
import { buildSyntheticPdf, pdfRectOp, pdfTextOp } from "./helpers/synthetic-pdf.js";

type Section = GeminiBlueprintResponsePayload["sections"][number];
type Report = GeminiBlueprintResponsePayload["uncertainties"][number];

const LEFT = 55;
const RIGHT = 490;
const at = (text: string, x: number, y: number) => pdfTextOp(text, x, y, 11);

async function read(...pages: string[][]) {
  const { document } = await extractNativePdfDocument({
    fileName: "practice.pdf",
    content: buildSyntheticPdf(pages.map((operations) => ({ operations }))),
  });
  return document;
}

async function extract(document: SourceDocument, answer?: GeminiBlueprintResponsePayload) {
  const requests: StructuredModelRequest[] = [];
  const reader = { get: () => ({ document, originalFileKey: null }) };
  const candidate = await createExamBlueprintExtraction(
    reader,
    answer &&
      createCompatibleBlueprintExtractor({
        provider: "openai-compatible",
        modelId: "synthetic",
        async generate(request) {
          requests.push(request);
          return { text: JSON.stringify(answer) };
        },
      }),
  )([{ documentId: document.id }], answer && { allowSupplementalEvidence: true });
  return { candidate, requests, notes: candidate.extractionIssues.map(({ message }) => message) };
}

const marks = (item: ExamBlueprintCandidateItem): unknown =>
  item.kind === "question" ? (item.marksHundredths ?? null) : item.children.map(marks);

function section(title: string, rule: string, ruleAlias: string, items: Section["items"]): Section {
  return {
    title,
    instructions: rule,
    answeringPolicy: {
      mode: "all",
      requiredCount: null,
      offeredCount: null,
      note: null,
      evidenceAlias: ruleAlias,
      excerpt: rule,
    },
    statedTotals: [],
    evidenceAliases: [ruleAlias],
    items,
  };
}

function group(label: string, alias: string, parts: [string, string, ...string[]][]) {
  return {
    ...topLeaf(label, null, alias, label),
    kind: "group" as const,
    children: parts.map(([printedLabel, marksText, ...evidenceAliases]) => ({
      kind: "question" as const,
      printedLabel,
      marksText,
      statedTotals: [],
      evidenceAliases,
      children: [],
    })),
  };
}

const answerWith = (
  sections: Section[],
  ...uncertainties: Report[]
): GeminiBlueprintResponsePayload => ({
  title: "Weather Practice",
  statedTotals: [],
  sections,
  uncertainties,
});

const missingMark: Report = {
  category: "missing-marks",
  severity: "blocking",
  message: "No mark is printed for Question 2.",
  targetSectionIndex: 0,
  targetItemIndex: 1,
  evidenceAlias: null,
  excerpt: null,
};

describe("a paper with right-aligned marks", () => {
  const operations = [
    pdfRectOp({ x: 0, y: 700, width: 612, height: 92, fillRgb: [0.1, 0.3, 0.5] }),
    at("PRACTICE EXAMINATION", LEFT, 760),
    at("Weather Practice", LEFT, 730),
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
    at("(a) Design a table that stores each reading and name", 75, 430),
    at("its units.", 75, 415),
    at("[10 marks]", RIGHT, 415),
    at("(b) Explain a sea breeze.", 75, 395),
    at("[8 marks]", RIGHT, 395),
  ];
  const answer = answerWith(
    [
      section("Section A: Clouds", "Answer all questions.", "e5", [
        group("1.", "e6", [
          ["(a)", "4", "e7", "e8"],
          ["(b)", "4", "e9", "e10"],
        ]),
        topLeaf("2.", null, "e11", "2."),
      ]),
      section("Section B: Winds", "Answer all questions.", "e13", [
        group("3.", "e14", [
          ["(a)", "10", "e15", "e16", "e17"],
          ["(b)", "8", "e18", "e19"],
        ]),
      ]),
    ],
    missingMark,
  );

  it("asks only for the mark that is missing and keeps both section rules", async () => {
    const document = await read(operations);
    expect(document).toMatchObject({ status: "ready", warnings: [] });

    const { candidate } = await extract(document, answer);

    expect(candidate.extractionIssues).toMatchObject([
      { code: "MISSING_MARKS", targetId: candidate.sections[0]!.items[1]!.id },
    ]);
    expect(candidate.sections).toMatchObject([
      { instructions: "Answer all questions.", answeringPolicy: { mode: "all" } },
      { instructions: "Answer all questions.", answeringPolicy: { mode: "all" } },
    ]);
    expect(candidate.sections.map(({ items }) => items.map(marks))).toEqual([
      [[400, 400], null],
      [[1000, 800]],
    ]);
  });

  it("lets every section cite a rule printed for the whole paper", async () => {
    const cited = structuredClone(answer);
    for (const { evidenceAliases } of cited.sections) evidenceAliases.push("e3");
    const { candidate } = await extract(await read(operations), cited);
    expect(candidate.extractionIssues.map(({ code }) => code)).toEqual(["MISSING_MARKS"]);
  });

  it("still questions a section that cites another section's rule", async () => {
    const cited = structuredClone(answer);
    cited.sections[0]!.evidenceAliases.push("e13");
    const { notes } = await extract(await read(operations), cited);
    expect(notes).toContain(
      "Verify this section. Some of it comes from a different section of the paper.",
    );
  });
});

describe("reading order", () => {
  const rows = [1, 2, 3, 4];
  const y = (row: number) => 740 - row * 40;
  it.each(["[4 marks]", "(4 marks)", "4 marks", "[4]", "(4)", "[Total: 4 marks]"])(
    "accepts %s at the right margin",
    async (mark) => {
      const document = await read(
        rows.flatMap((n) => [at(`${n}. Explain.`, LEFT, y(n)), at(mark, RIGHT, y(n))]),
      );
      expect(document.warnings).toEqual([]);
    },
  );

  it.each<[string, string[]]>([
    [
      "two columns with marks at the end of each line",
      rows.flatMap((n) => [
        at(`${n}. Explain.`, LEFT, y(n)),
        at("[4 marks]", 220, y(n)),
        at(`${n + 4}. Describe.`, 330, y(n)),
        at("[5 marks]", RIGHT, y(n)),
      ]),
    ],
    [
      "one column drawn after the other",
      [LEFT, 330].flatMap((x) => rows.map((n) => at(`Column line ${n}`, x, y(n)))),
    ],
    [
      "interleaved boxes",
      rows.flatMap((n) => [at(`Box A ${n}`, LEFT, y(n)), at(`Box B ${n}`, 330, y(n))]),
    ],
    [
      "marks drawn before their questions",
      rows.flatMap((n) => [at("[4 marks]", RIGHT, y(n)), at(`${n}. Explain.`, LEFT, y(n))]),
    ],
    [
      "marks drawn after all the questions",
      [
        ...rows.map((n) => at(`${n}. Explain.`, LEFT, y(n))),
        ...rows.map((n) => at("[4 marks]", RIGHT, y(n))),
      ],
    ],
    [
      "a column of plain numbers",
      rows.flatMap((n) => [at(`Station ${n}`, LEFT, y(n)), at(String(n * 5), RIGHT, y(n))]),
    ],
  ])("still flags %s", async (_name, operations) => {
    const { warnings } = await read(operations);
    expect(warnings.map(({ code }) => code)).toContain("LAYOUT_UNCERTAIN");
  });

  it("still reports a smaller filled box, which can be a labelled figure", async () => {
    const { warnings } = await read([
      pdfRectOp({ x: 100, y: 500, width: 200, height: 120, fillRgb: [0.8, 0.8, 0.8] }),
      at("8 cm", 180, 600),
      at("5 cm", 110, 560),
    ]);
    expect(warnings.map(({ code }) => code)).toContain("OMITTED_VISUAL_CONTENT");
  });

  it("gives one plain note for every page with the same problem", async () => {
    const columns = rows.flatMap((n) => [
      at(`${n}. Explain. [4 marks]`, LEFT, y(n)),
      at(`Side note ${n}`, 330, y(n)),
    ]);
    const document = await read(columns, [at("Turn over.", LEFT, 740)], columns);
    const { requests, notes } = await extract(document, answerWith([], leaky));

    expect(notes.filter((note) => /out of order/.test(note))).toEqual([
      "The text may be out of order on pages 1 and 3. Check that each question has its own wording and marks.",
    ]);
    expect(new Set(notes).size).toBe(notes.length);
    expect(notes.join()).not.toMatch(/[A-Z]+_[A-Z]+/);
    expect(requests[0]!.userText).not.toContain("LAYOUT_UNCERTAIN");
  });

  const leaky: Report = {
    category: "source-limitation",
    severity: "warning",
    message: "Page 1 has LAYOUT_UNCERTAIN.",
    targetSectionIndex: null,
    targetItemIndex: null,
    evidenceAlias: null,
    excerpt: null,
  };
  it("rewrites a warning code that the model repeats", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { notes } = await extract(paper(["Section A", "Q1 [5]"]), answerWith([], leaky));
    expect(notes).toContain("Check this part against the paper.");
    expect(notes.join()).not.toContain("LAYOUT_UNCERTAIN");
  });
});

describe("question numbers without a mark on their line", () => {
  const head = ["Section A", "Answer all questions."];
  const gap = /numbering is incomplete/;
  it.each(["2. Describe a cold front.", "2) Describe a cold front."])(
    "accepts %s between marked questions",
    async (line) => {
      const { candidate, notes } = await extract(
        paper([...head, "1. Explain fog. [4 marks]", line, "3. Name a wind. [2 marks]"]),
      );
      expect(notes.join()).not.toMatch(gap);
      expect(candidate.sections[0]!.items.map(marks)).toEqual([400, null, 200]);
    },
  );

  it.each([
    ["a missing question", ["1. Explain fog. [4 marks]", "3. Name a wind. [2 marks]"]],
    [
      "a missing question after an unmarked one",
      ["1. Explain fog. [4 marks]", "2. Describe a front.", "4. Name a wind. [2 marks]"],
    ],
    [
      "a list inside a question",
      ["1. Follow the list. [4 marks]", "1. Heat", "2. Stir", "3. Name a wind. [2 marks]"],
    ],
  ])("still reports %s", async (_name, lines) => {
    const { notes } = await extract(paper([...head, ...lines]));
    expect(notes.filter((note) => gap.test(note))).toHaveLength(1);
  });

  it("names every place in one note when several numbers are missing", async () => {
    const { notes } = await extract(
      paper([...head, "1. Explain. [4 marks]", "3. Name. [2 marks]", "6. State. [2 marks]"]),
    );
    expect(notes.filter((note) => gap.test(note))).toEqual([
      "Question numbering is incomplete or out of sequence. Check the numbers before Questions 3 and 6.",
    ]);
  });

  it("does not read numbered instructions above the first section as questions", async () => {
    const { candidate } = await extract(
      paper([
        "1. Write your name.",
        "2. Use black ink.",
        ...head,
        "1. Answer both parts.",
        "(a) Explain fog. [4 marks]",
        "(b) Explain dew. [2 marks]",
      ]),
    );
    expect(candidate.sections.map(({ items }) => items.map(marks))).toEqual([[[400, 200]]]);
  });
});

describe("a rule that covers every section", () => {
  const lines = (rule: string) => [rule, "Section A", "Q1 [5]", "Q2 [5]", "Section B", "Q3 [5]"];
  it.each(["in both sections", "in all sections", "from each section", "in both of the sections"])(
    "reads 'Answer all questions %s' as compulsory",
    async (scope) => {
      const { candidate } = await extract(paper(lines(`Answer all questions ${scope}.`)));
      expect(candidate.sections.map((s) => s.answeringPolicy)).toEqual([
        { mode: "all" },
        { mode: "all" },
      ]);
      expect(candidate.extractionIssues).toEqual([]);
    },
  );

  it("still reviews a choice across sections", async () => {
    const { candidate } = await extract(paper(lines("Answer two questions in both sections.")));
    expect(candidate.extractionIssues.map(({ code }) => code)).toContain(
      "UNSUPPORTED_OPTIONAL_PATTERN",
    );
  });
});
