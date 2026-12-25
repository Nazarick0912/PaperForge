import type { ExamBlueprintCandidateItem, SourceDocument } from "@paperforge/shared";
import { describe, expect, it, vi } from "vitest";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import {
  createCompatibleBlueprintExtractor,
  createGeminiBlueprintExtractor,
} from "../src/services/ai/gemini-blueprint.js";
import type { GeminiBlueprintResponsePayload } from "../src/services/ai/gemini-blueprint-response.js";
import type { StructuredModelRequest } from "../src/services/ai/structured-model.js";
import { extractNativePdfDocument } from "../src/services/documents/pdf/extractor.js";
import { makeReply, topLeaf } from "./helpers/blueprint-ai-evaluation.js";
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

const adapters = ["openai-compatible", "gemini"] as const;
type Adapter = (typeof adapters)[number];

async function extract(
  document: SourceDocument,
  answer?: GeminiBlueprintResponsePayload,
  adapter: Adapter = "openai-compatible",
) {
  const requests: StructuredModelRequest[] = [];
  const extractor =
    adapter === "gemini"
      ? createGeminiBlueprintExtractor({
          transport: async () => makeReply(answer!),
          admitSupplementalEvidence: true,
        })
      : createCompatibleBlueprintExtractor({
          provider: "openai-compatible",
          modelId: "synthetic",
          async generate(request) {
            requests.push(request);
            return { text: JSON.stringify(answer) };
          },
        });
  const candidate = await createExamBlueprintExtraction(
    { get: () => ({ document, originalFileKey: null }) },
    answer && extractor,
  )(
    [{ documentId: document.id }],
    answer && adapter !== "gemini" ? { allowSupplementalEvidence: true } : undefined,
  );
  const required = candidate.extractionIssues.filter(({ severity }) => severity === "blocking");
  return { candidate, requests, required, notes: candidate.extractionIssues.map((i) => i.message) };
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

  it("trusts a larger mark that shares a line, but not one between two lines", async () => {
    const parts = (offset: number) => [
      ...rows.flatMap((n) => [at(`${n}. Explain.`, LEFT, y(n)), at("[4 marks]", RIGHT, y(n))]),
      at("(a) Name a cloud.", LEFT, 520),
      at("(b) Name a wind.", LEFT, 509),
      pdfTextOp("[2 marks]", RIGHT, 520 - offset, 14),
    ];
    // pdf.js reads in drawing order, so the mark must follow the part it is drawn beside.
    const beside = (offset: number) => {
      const [mark, second, ...rest] = parts(offset).reverse();
      return [...rest.reverse(), mark!, second!];
    };
    expect((await read(beside(0))).warnings).toEqual([]);
    for (const operations of [beside(6), parts(5)])
      expect((await read(operations)).warnings.map(({ code }) => code)).toEqual([
        "LAYOUT_UNCERTAIN",
      ]);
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
  it.each(adapters)(
    "puts repeated warning codes in words and keeps each finding (%s)",
    async (adapter) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const report = (message: string) => ({ ...leaky, message });
      const { notes } = await extract(
        paper(["Section A", "Q1 [5]"]),
        answerWith(
          [],
          report("LAYOUT_UNCERTAIN on page 1: the mark for Question 1 may belong to Question 2."),
          report("Question 3 may be cut off (layout_uncertain)."),
          report("The sourceWarnings field lists OTHER_LIMITATION."),
        ),
        adapter,
      );
      expect(notes).toEqual(
        expect.arrayContaining([
          "Uncertain layout on page 1: the mark for Question 1 may belong to Question 2.",
          "Question 3 may be cut off (uncertain layout).",
          "Check this part against the paper.",
        ]),
      );
      expect(notes.join()).not.toMatch(/layout_uncertain|other_limitation/i);
    },
  );

  const limitation = (pageNumber: number, message: string) => ({
    code: "OTHER_LIMITATION" as const,
    message,
    locator: { kind: "pdf-page" as const, pageNumber },
  });
  const limited = (warnings: ReturnType<typeof limitation>[]): SourceDocument => ({
    ...paper(["Section A", "Answer all questions.", "Q1 [5]"]),
    status: "partial",
    warnings,
  });
  const harmless = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => limitation(n, "Omitted a decorative logo."));
  const answered = answerWith([
    section("Section A", "Answer all questions.", "e2", [topLeaf("Q1", "5", "e3", "Q1")]),
  ]);
  const inFull = (where: string) =>
    `Some content may not have been read in full on ${where}. Check it against the original paper.`;

  it.each([undefined, ...adapters])(
    "keeps a required page apart from the harmless ones (%s)",
    async (adapter) => {
      const document = limited([...harmless, limitation(12, "Question labels are unreadable.")]);
      const { candidate } = await extract(document, adapter && answered, adapter);
      expect(candidate.extractionIssues).toMatchObject([
        { severity: "blocking", message: inFull("page 12") },
        { severity: "warning", message: inFull("pages 1–8") },
      ]);
    },
  );

  it("lists every page of a required check, and no page twice", async () => {
    const pages = [1, 2, 3, 5, 7, 9, 11, 13, 15, 17, 19];
    const document = limited([
      ...harmless.slice(0, 5),
      ...pages.map((n) => limitation(n, "Question labels are unreadable.")),
    ]);
    const { notes } = await extract(document);
    expect(notes).toEqual([inFull("pages 1–3, 5, 7, 9, 11, 13, 15, 17, and 19"), inFull("page 4")]);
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

  const dropped = "Question 2 is printed in the paper but missing here.";
  const lines = [
    ...head,
    "1. Explain fog. [4 marks]",
    "2. Describe a cold front.",
    "3. Name a wind. [2 marks]",
  ];
  const first = topLeaf("1.", "4", "e3", "1.");
  const second = topLeaf("2.", null, "e4", "2.");
  const third = topLeaf("3.", "2", "e5", "3.");
  const answer = (...items: Section["items"]) =>
    answerWith([section("Section A", "Answer all questions.", "e2", items)]);

  it.each(adapters)("requires a check when the model drops the question (%s)", async (adapter) => {
    const { candidate, required } = await extract(paper(lines), answer(first, third), adapter);
    expect(required).toMatchObject([
      {
        targetId: candidate.sections[0]!.id,
        evidenceText: "2.",
        message: expect.stringContaining(dropped),
      },
    ]);
  });

  it.each(adapters)("names every dropped question in one check (%s)", async (adapter) => {
    const source = paper([
      ...lines.slice(0, 4),
      "3. Describe a warm front.",
      "4. Name a wind. [2 marks]",
    ]);
    const last = topLeaf("4.", "2", "e6", "4.");
    const { required } = await extract(source, answer(first, last), adapter);
    expect(required.map(({ message }) => message)).toEqual([
      "Questions 2 and 3 are printed in the paper but missing here. Add them, or confirm they are not questions.",
    ]);
  });

  it.each(adapters)(
    "asks only for the mark when the model keeps the question (%s)",
    async (adapter) => {
      for (const kept of [second, { ...second, printedLabel: null }]) {
        const { required } = await extract(paper(lines), answer(first, kept, third), adapter);
        expect(required.map(({ code }) => code)).toEqual(["MISSING_MARKS"]);
      }
    },
  );

  it.each(adapters)("does not accept the number from another section (%s)", async (adapter) => {
    const source = paper([
      ...lines,
      "Section B",
      "Answer all questions.",
      "1. State. [1 mark]",
      "2. List. [3 marks]",
    ]);
    const other = section("Section B", "Answer all questions.", "e7", [
      topLeaf("1.", "1", "e8", "1."),
      topLeaf("2.", "3", "e9", "2."),
    ]);
    const { sections } = answer(first, third);
    const { required } = await extract(source, answerWith([...sections, other]), adapter);
    expect(required.map(({ message }) => message)).toEqual([expect.stringContaining(dropped)]);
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

  it.each([undefined, ...adapters])(
    "reviews a section whose own rule contradicts it (%s)",
    async (adapter) => {
      const source = paper([
        "Answer all questions in both sections.",
        ...["Section A", "Answer all questions.", "Q1 [5]"],
        ...["Section B", "Answer one question.", "Q2 [5]", "Q3 [5]"],
      ]);
      const choice = section("Section B", "Answer one question.", "e6", [
        topLeaf("Q2", "5", "e7", "Q2"),
        topLeaf("Q3", "5", "e8", "Q3"),
      ]);
      Object.assign(choice.answeringPolicy!, { mode: "choose", requiredCount: 1 });
      const answer = answerWith([
        section("Section A", "Answer all questions.", "e3", [topLeaf("Q1", "5", "e4", "Q1")]),
        choice,
      ]);
      const { candidate, required } = await extract(source, adapter && answer, adapter);
      expect(required).toMatchObject([
        { code: "INVALID_CHOICE_RULE", targetId: candidate.sections[1]!.id },
      ]);
      expect(candidate.sections.map((s) => s.answeringPolicy)).toEqual([
        { mode: "all" },
        undefined,
      ]);
    },
  );
});
