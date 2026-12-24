import { DatabaseSync } from "node:sqlite";
import {
  AssessmentPresentationProfileSchema,
  ExamBlueprintCandidateSchema,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type SourceDocument,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { describe, expect, it, vi } from "vitest";
import { createRepositories } from "../src/infrastructure/database/repositories.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { readSignals } from "../src/services/ai/blueprint-signals.js";
import { MAX_BLUEPRINT_CANDIDATE_BYTES } from "../src/services/ai/blueprint-validation.js";
import { buildGeminiBlueprintPrompt } from "../src/services/ai/gemini-blueprint-prompt.js";
import { createOfflineBlueprintExtractor } from "../src/services/ai/offline-blueprint-extractor.js";
import {
  resolveStructuralContext,
  prepareStructuralEvidence,
} from "../src/services/ai/structural-evidence.js";
import { extractNativeDocxDocument } from "../src/services/documents/index.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";
import {
  examples,
  paper,
  fixtureId,
  compulsory,
  withTable,
} from "./helpers/exam-structural-sources.js";
import { corrections, following, pages, replays } from "./helpers/blueprint-corrections.js";
import { buildSyntheticPdf, pdfTextOp } from "./helpers/synthetic-pdf.js";
import { extractNativePdfDocument } from "../src/services/documents/pdf/extractor.js";

function setup(source: SourceDocument) {
  const reader = { get: () => ({ document: source, originalFileKey: null }) };
  const refs = [{ documentId: source.id }];
  return { reader, refs, extract: createExamBlueprintExtraction(reader) };
}
async function extractText(...lines: string[]) {
  const { extract, refs } = setup(paper(lines));
  return extract(refs);
}
function summarize(candidate: ExamBlueprintCandidate) {
  const printed: string[] = [];
  function record(value: { statedTotals?: StatedMarkTotal[] }) {
    for (const t of value.statedTotals ?? []) printed.push(t.basis + ":" + t.marksHundredths);
  }
  record(candidate);
  function item(node: ExamBlueprintCandidateItem): unknown {
    if (node.kind === "question") return node.marksHundredths ?? null;
    record(node);
    return node.children.map(item);
  }
  const tree = candidate.sections.map((section) => {
    record(section);
    return section.items.map(item);
  });
  const policies = candidate.sections.map(({ answeringPolicy: p }) =>
    p?.mode === "choose" ? "choose" + p.requiredCount : (p?.mode ?? "?"),
  );
  const issues = [
    ...new Set(
      candidate.extractionIssues.map((i) => (i.severity === "warning" ? "W:" : "B:") + i.code),
    ),
  ].sort();
  return { tree, policies, printed, issues };
}

describe("offline structural interpretation", () => {
  it("uses confirmed fractions for parent and child marks without changing model facts", async () => {
    const { reader, refs, extract } = setup(
      paper([
        "Section A",
        "1. Explain (30/100)",
        "(a) State (10/100)",
        "(b) Discuss (20/100)",
        "2. Complete (70/100)",
      ]),
    );
    const plan = buildGeminiBlueprintPrompt({
      structuralSources: resolveStructuralContext(refs, reader),
    });
    expect(JSON.parse(plan.contents).observedFacts).toEqual({
      sectionHeadings: [{ sectionKey: "section a", alias: "e1" }],
      questionNumbersBySection: [],
      statedTotals: [],
      unsupportedConstraints: [],
      hasPageSequenceBreaks: false,
      hasNumberingGaps: false,
    });
    expect(plan.observations.totals).toMatchObject([
      { scope: "group", question: 1, value: { marksHundredths: 3000 } },
    ]);
    expect(summarize(await extract(refs))).toMatchObject({
      tree: [[[1000, 2000], 7000]],
      printed: ["required:3000"],
    });
  });

  it.each([
    ["probability", "1/4", "3/4"],
    ["date", "12/24", "11/24"],
    ["ratio", "7/20", "8/20"],
  ])("ignores %s fractions on a paper with ordinary marks", async (topic, first, second) => {
    const result = await extractText(
      "Answer all questions.",
      "Q1 Consider the " + topic + " shown here (" + first + ")",
      "(a) Explain [2]",
      "(b) Describe [3]",
      "Q2 Consider the " + topic + " shown here (" + second + ")",
      "(a) Explain [2]",
      "(b) Describe [3]",
    );
    expect(summarize(result)).toMatchObject({
      tree: [
        [
          [200, 300],
          [200, 300],
        ],
      ],
      printed: [],
      issues: [],
    });
  });

  it("keeps the original provider signals for all ordinary allocation styles", () => {
    const lines = ["Q1 Compare (12/24)", "Q2 Describe (11/24)"];
    for (const source of [
      ...["[2]", "(2 marks)", "2 marks"].map((mark) => paper([...lines, "Q3 Explain " + mark])),
      paper(["Q1 Compare [2] (12/24)", "Q2 Describe [3] (11/24)"]),
      withTable(paper(lines), [
        ["Question", "Marks"],
        ["Q1", "2"],
        ["Q2", "3"],
      ]),
    ]) {
      const { refs, reader } = setup(source);
      const { entries } = prepareStructuralEvidence(resolveStructuralContext(refs, reader));
      expect(readSignals(entries)).toEqual(readSignals(entries, "provider"));
    }
  });

  it("recovers separate allocations when the entire paper uses fractions", async () => {
    const result = await extractText(
      "Answer all questions.",
      "1. Calculate",
      "(20/100)",
      "2. Explain",
      "(80/100)",
    );
    expect(summarize(result)).toMatchObject({ tree: [[2000, 8000]], issues: [] });
  });

  it("requires a denominator of at least ten, even for a stated total", async () => {
    const result = await extractText("Total marks: 9", "Q1 Consider (4/9)", "Q2 Consider (5/9)");
    expect(summarize(result).tree).toEqual([[null, null]]);
    expect(result.presentationProfile?.markNotation).not.toBe("fraction-total");
    expect(summarize(await extractText("Q1 State (4/10)", "Q2 Compare (6/10)")).tree).toEqual([
      [400, 600],
    ]);
  });

  it("accepts a stated denominator, separate marks and redundant labels only once", async () => {
    expect(summarize(await extractText("Total marks: 20", "Q1 Describe (20/20)")).tree).toEqual([
      [2000],
    ]);
    expect(
      summarize(
        await extractText(
          "Answer all questions.",
          "Q1 Explain (10 marks) (10/100)",
          "Q2 Explain (10 marks)",
          "(10/100)",
          "3. Describe (80 marks)",
        ),
      ),
    ).toMatchObject({ tree: [[1000, 1000, 8000]], issues: [] });
  });

  it.each([
    "Q1 Simplify (3/24)",
    "Q1 ratio (3/24)",
    "Q1 Date: (3/24)",
    "Q1 Explain (0/24)",
    "Q1 Explain (25/24)",
    "Q1 Explain (3/24) now",
    "Q1 Explain (3/7)",
  ])("rejects %s even with other confirmed marks", async (line) => {
    expect(summarize(await extractText(line, "Q2 State (2/24)", "Q3 State (2/24)")).tree).toEqual([
      [null, 200, 200],
    ]);
  });
  it("counts the local profile against the candidate limit before staging", async () => {
    const { reader, refs, extract } = setup(paper(["SULIT", ...compulsory]));
    const candidate = await extract(refs);
    delete candidate.presentationProfile;
    candidate.title = "";
    candidate.title = "X".repeat(
      MAX_BLUEPRINT_CANDIDATE_BYTES - Buffer.byteLength(JSON.stringify(candidate)),
    );
    const oversized = createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate() {
        return candidate;
      },
    });
    await expect(oversized(refs)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
      message: expect.stringContaining("256 KiB"),
    });
  });

  it("uses omitted native tables only for presentation and preserves the provider projection", async () => {
    const source = withTable(paper(["Exam title: Design", "Q1 Explain"]), [
      ["MAT301", "–", "Applied Geometry"],
      ["1.", "(a)", "Describe (5/20)"],
      ["2.", "(b)", "Explain (15/20)"],
    ]);
    const { reader, refs } = setup(source);
    const structuralSources = resolveStructuralContext(refs, reader);
    const baseline = buildGeminiBlueprintPrompt({ structuralSources });
    const offline = createOfflineBlueprintExtractor();
    const extract = createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, options) {
        const prompt = buildGeminiBlueprintPrompt(input);
        expect(prompt.contents).toBe(baseline.contents);
        expect(prompt.contents).not.toContain("MAT301");
        expect(prompt.evidence).toEqual(baseline.evidence);
        return offline.extractBlueprintCandidate(input, options);
      },
    });
    const candidate = await extract(refs);
    expect(candidate.presentationProfile).toMatchObject({
      markNotation: "fraction-total",
      numberingStyle: "academic-nested",
    });
    expect(candidate.presentationProfile?.headerMeta).toBeUndefined();
    expect(candidate.sections[0]?.items).toHaveLength(1);
    expect(candidate.extractionIssues).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining("Excluded 1 native table"),
      }),
    );
    await expect(
      extract([{ documentId: source.id, segmentId: source.segments[0]!.id }]),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it.each([true, false])(
    "keeps header/footer inference local and replaces adapter presentation (chrome %s)",
    async (hasChrome) => {
      const source = paper(["Q1 Describe"]);
      for (const kind of ["comment", "header", "footer"] as const) {
        if (!hasChrome && kind !== "comment") continue;
        source.ingestion!.auxiliaryContent.push({
          id: fixtureId(500 + source.ingestion!.auxiliaryContent.length),
          kind,
          origin: "native",
          text:
            kind === "comment" ? "STRICTLY CONFIDENTIAL" : kind === "header" ? "SULIT" : "ABC310",
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
        });
      }
      const { reader, refs } = setup(source);
      const offline = createOfflineBlueprintExtractor();
      const extract = createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate(input, options) {
          expect(JSON.stringify(input)).not.toMatch(/ABC310|SULIT|STRICTLY CONFIDENTIAL/);
          return {
            ...(await offline.extractBlueprintCandidate(input, options)),
            presentationProfile: AssessmentPresentationProfileSchema.parse({
              confidentialityLabel: "Invented",
            }),
          };
        },
      });
      const candidate = await extract(refs);
      if (hasChrome)
        expect(candidate.presentationProfile).toMatchObject({
          confidentialityLabel: "SULIT",
          headerMeta: { runningCode: "ABC310" },
        });
      else expect(candidate).not.toHaveProperty("presentationProfile");
    },
  );

  it.each([...examples, ...corrections, ...replays])(
    "$key matches independently specified structure and uncertainty",
    async (example) => {
      const { reader, refs, extract } = setup(example.source);
      const original = structuredClone(example.source);
      const result = await extract(refs);
      const actual = summarize(result);
      expect(actual).toEqual({
        tree: example.tree,
        policies: example.policies,
        printed: example.printed,
        issues: [...example.issues].sort(),
      });
      expect(result.structuralSourceReferences).toEqual(refs);
      expect(ExamBlueprintCandidateSchema.parse(result)).toEqual(result);
      expect(example.source).toEqual(original);
      if (example.totals) {
        function sum(node: ExamBlueprintCandidateItem): number {
          return node.kind === "question"
            ? node.marksHundredths!
            : node.children.reduce((s, n) => s + sum(n), 0);
        }
        const totals = result.sections.reduce(
          ([offered, required], section) => {
            const values = section.items.map(sum);
            const all = values.reduce((s, n) => s + n, 0);
            const p = section.answeringPolicy!;
            return [
              offered! + all,
              required! + (p.mode === "all" ? all : values[0]! * p.requiredCount),
            ];
          },
          [0, 0],
        );
        expect(totals).toEqual(example.totals);
      }
      const evidence = prepareStructuralEvidence(resolveStructuralContext(refs, reader));
      if (process.env.PF_REPORT_FIXTURES === "1")
        console.log(example.key, evidence.entryCount, evidence.textUnits, JSON.stringify(actual));
    },
  );

  it("preserves named sections and does not infer a missing title or policy", async () => {
    const multiple = await setup(examples[2]!.source).extract([{ documentId: fixtureId(0) }]);
    expect(multiple.sections.map((s) => s.title)).toEqual([
      "Part I — Fundamentals",
      "Part II — Design",
    ]);
    const implicit = await extractText("Q1 State [2 marks]");
    expect(implicit.title).toBeUndefined();
    expect(implicit.sections[0]?.title).toBeUndefined();
    expect(implicit.sections[0]?.answeringPolicy).toBeUndefined();
    expect(summarize(implicit).issues).toContain("B:UNREADABLE_STRUCTURE");
  });
  it.each([
    ["(a) [2 marks]", "UNREADABLE_STRUCTURE"],
    ["Q1 [2] Q1 [3]", "UNREADABLE_STRUCTURE"],
    ["Q1(a)(i)(A) [2]", "DEPTH_LIMIT_EXCEEDED"],
    ["Q1 [3] Q3 [4]", "UNREADABLE_STRUCTURE"],
    ["Q1 [5 marks] (a) [1] (b) [2]", "GROUP_TOTAL_MISMATCH"],
    ["Q1 [3]\nSection total: 5 marks", "SECTION_TOTAL_MISMATCH"],
    ["Q1 [3]\nRequired total: 3 marks\nRequired total: 5 marks", "TOTAL_MISMATCH"],
    ["Q1 [0.001 marks]", "INVALID_MARKS"],
    ["Q1 [2 marks] [3 marks]", "UNREADABLE_STRUCTURE"],
    ["1. Compare [4 marks]\n2. Explain without printed marks", "UNREADABLE_STRUCTURE"],
  ])("reports ambiguity in %s", async (text, code) => {
    const result = await extractText("Section A", "Answer all", text);
    expect(summarize(result).issues).toContain("B:" + code);
  });
  it("distinguishes an unknown basis from a conflicting required total", async () => {
    const result = await extractText(
      "Section B",
      "Choose 1 of 2",
      "Q1 [10] Q2 [10]",
      "Total: 20 marks",
    );
    expect(summarize(result).issues).toEqual(["W:OTHER_EXTRACTION_ISSUE"]);
  });
  it("does not turn a numbered checklist into questions", async () => {
    const result = await extractText("1. Bring a calculator", "2. Write your name");
    expect(result.sections).toEqual([]);
    expect(summarize(result).issues).toContain("B:UNREADABLE_STRUCTURE");
  });
  it("does not reopen examination sections inside the marking scheme", async () => {
    const result = await extractText(
      "Part I",
      "Answer all",
      "Q1 [8 marks]",
      "Marking scheme",
      "Section A",
      "Q7 [3 marks]",
    );
    expect(summarize(result).tree).toEqual([[800]]);
  });
  it("joins adjacent mark fragments but never crosses a missing page", async () => {
    const adjacent = await extractText(
      "Section A",
      "Answer all",
      "1. Describe",
      "[5 marks]",
      "2. State",
      "[3 marks]",
    );
    expect(summarize(adjacent).tree).toEqual([[500, 300]]);
    const doc = paper(["Q1 Explain", "[5 marks]"], true);
    doc.segments[1]!.locator = { kind: "pdf-page", pageNumber: 3 };
    const { refs, extract } = setup(doc);
    const result = await extract(refs);
    expect(summarize(result).tree).toEqual([[null]]);
    expect(summarize(result).issues).toContain("B:MISSING_MARKS");
  });
  it("preserves combined labels and explicitly printed group totals", async () => {
    const result = await extractText(
      "Section A",
      "Answer all",
      "1(a)(i) [2]",
      "1(a)(ii) [3]",
      "1(b) [4]",
      "Group total: 8 marks",
    );
    expect(summarize(result).tree).toEqual([[[[200, 300], 400]]]);
    expect(summarize(result).printed).toEqual(["unknown:800"]);
    expect(summarize(result).issues).toContain("B:GROUP_TOTAL_MISMATCH");
  });
  it("does not treat subpart choice as a section-wide policy", async () => {
    const result = await extractText(
      "Section A",
      "Q1",
      "Answer any 2 subquestions",
      "(a) [2]",
      "OR",
      "(b) [2]",
    );
    expect(summarize(result).policies).toEqual(["?"]);
    expect(summarize(result).issues).toContain("B:UNSUPPORTED_OPTIONAL_PATTERN");
  });
  it("keeps matching labels and excerpts on targeted issues without copying guidance", async () => {
    const result = await extractText(
      "Section A",
      "Answer all",
      "Q1 Define secrets",
      "Q2 Evaluate [3]",
    );
    const issue = result.extractionIssues.find((i) => i.code === "MISSING_MARKS");
    expect(issue).toMatchObject({
      evidenceText: "Q1",
      targetId: result.sections[0]!.items[0]!.id,
      sourceReference: { documentId: fixtureId(0), segmentId: fixtureId(3) },
    });
    expect(JSON.stringify(result)).not.toMatch(/secrets|guidance|difficulty|cognitiveLevel/);
  });
  it("assigns fresh identities with deterministic allocation available to tests", async () => {
    const { reader, refs, extract } = setup(paper(compulsory));
    const run = () => {
      let id = 100;
      return createExamBlueprintExtraction(
        reader,
        createOfflineBlueprintExtractor(() => fixtureId(id++)),
      )(refs);
    };
    expect(await run()).toEqual(await run());
    expect((await extract(refs)).id).not.toEqual((await extract(refs)).id);
    await expect(
      createExamBlueprintExtraction(
        reader,
        createOfflineBlueprintExtractor(() => fixtureId(12)),
      )(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });
});

describe("structural context regressions", () => {
  const head = ["Section A", "Answer all questions."];
  it.each([
    ["A complete instruction", [following + "."], 400],
    ["B comma qualifier", ["Answer any two questions, one from each group."], undefined],
    [
      "C fragmented comma qualifier",
      ["Answer any two questions,", "one from each group."],
      undefined,
    ],
    ["D colon continuation", [following + ":", "one from each group."], undefined],
    ["E inline colon qualifier", [following + ": one from each group."], undefined],
    ["F colon before questions", [following + ":"], 400],
  ] as const)("recognizes answering clause %s", async (_name, lines, required) => {
    const result = await extractText(
      "Section A",
      ...lines,
      "Q1 Analyse [2 marks]",
      "Q2 Explain [2 marks]",
      "Q3 Evaluate [2 marks]",
    );
    const section = result.sections[0]!;
    const marks = section.items.map((item) =>
      item.kind === "question" ? item.marksHundredths : undefined,
    );
    expect(marks).toEqual([200, 200, 200]);
    expect(marks.reduce<number>((sum, mark) => sum + mark!, 0)).toBe(600);
    if (required === undefined) {
      expect(section.answeringPolicy).toBeUndefined();
      expect(summarize(result).issues).toEqual(["B:UNSUPPORTED_OPTIONAL_PATTERN"]);
    } else {
      expect(section.answeringPolicy).toEqual({ mode: "choose", requiredCount: 2 });
      if (section.answeringPolicy?.mode !== "choose") throw new Error("Expected choose policy");
      expect(section.answeringPolicy.requiredCount * marks[0]!).toBe(required);
      expect(result.extractionIssues).toEqual([]);
    }
  });
  it.each([following, "Answer any 2 of the following 3 questions."])(
    "applies the full supported rule %s",
    async (rule) => {
      const result = await extractText("Section A", rule, "Q1 [5] Q2 [5] Q3 [5]");
      expect(summarize(result)).toMatchObject({ policies: ["choose2"], issues: [] });
    },
  );
  it.each([
    ["Answer ALL three (3) questions.", "all"],
    ["Answer all THREE(3) multiple choice questions (MCQ).", "all"],
    ["Answer any two (2) questions.", "choose2"],
    ["Answer any two (2) of the following three (3) questions.", "choose2"],
  ])("reads a count restated in brackets in %s", async (rule, policy) => {
    const result = await extractText("Section A", rule, "Q1 [5] Q2 [5] Q3 [5]");
    expect(summarize(result)).toMatchObject({ policies: [policy], issues: [] });
  });
  it.each([
    ["Answer any two (3) questions.", "UNSUPPORTED_OPTIONAL_PATTERN"],
    ["Answer all forty (40) questions.", "INVALID_CHOICE_RULE"],
    ["Answer all fourty two (42) questions.", "INVALID_CHOICE_RULE"],
  ])("reviews a count that does not fit in %s", async (rule, issue) => {
    const result = await extractText("Section A", rule, "Q1 [5] Q2 [5] Q3 [5]");
    expect(summarize(result).issues).toEqual(["B:" + issue]);
  });
  it.each([
    [following, "Q1 [5] Q2 [5] Q3 [5] Q4 [5]"],
    ["Answer any 3 of the following 2 questions", "Q1 [5] Q2 [5]"],
  ])("checks stated counts against the section for %s", async (rule, questions) => {
    const result = await extractText("Section A", rule, questions);
    expect(summarize(result).issues).toContain("B:INVALID_CHOICE_RULE");
  });
  it("blocks a nested choice after a sentence in the same entry", async () => {
    const result = await extractText(
      ...head,
      "Q1 Discuss. Answer any two (2) questions.",
      "(a) Explain [5]",
      "(b) Compare [5]",
      "(c) Evaluate [5]",
      "Q2 Describe [10]",
    );
    expect(summarize(result).issues).toContain("B:UNSUPPORTED_OPTIONAL_PATTERN");
  });

  it.each([
    "Answer any two (2) questions.",
    "Answer any two questions.",
    "Answer all two (2) questions.",
    "Choose any two (2) items.",
    "Select two (2) of three.",
  ])("reviews a rule printed inside a question: %s", async (rule) => {
    const result = await extractText(
      ...head,
      "Q1 Discuss the case.",
      rule,
      "(a) Explain [5]",
      "(b) Compare [5]",
      "(c) Evaluate [5]",
      "Q2 Describe [10]",
    );
    expect(summarize(result)).toMatchObject({
      tree: [[[500, 500, 500], 1000]],
      policies: ["?"],
      issues: ["B:UNSUPPORTED_OPTIONAL_PATTERN"],
    });
    expect(result.extractionIssues).toContainEqual(
      expect.objectContaining({
        targetId: result.sections[0]!.id,
        evidenceText: rule.slice(0, -1),
      }),
    );
  });
  it("accepts parts that are all compulsory, option prompts and a repeated page header", async () => {
    const rule = "Answer all two (2) questions.";
    const result = await extractText(
      "Section A",
      rule,
      "Q1 Discuss the case. Answer all parts.",
      "Answer all questions.",
      "(a) Explain [5]",
      "(b) Select one.",
      "[5 marks]",
      rule,
      "Q2 Describe [10]",
    );
    expect(summarize(result)).toMatchObject({ policies: ["all"], issues: [] });
  });
  it.each<[string, string[], string[]]>([
    ["Answer all four (4) questions.", ["all", "all"], []],
    ["Answer all five (5) questions.", ["all", "all"], ["B:INVALID_CHOICE_RULE"]],
  ])("checks the paper-wide rule %s against every section", async (rule, policies, issues) => {
    const result = await extractText(
      rule,
      ...["Section A", "Q1 [5] Q2 [5]", "Section B", "Q3 [5] Q4 [5]"],
    );
    expect(summarize(result)).toMatchObject({ policies, issues });
  });
  it("keeps the opening imperative and ignores indirect and quoted question references", async () => {
    const result = await extractText(
      ...head,
      "Question 1 Refer to Question 2 in the preceding section when framing your response. [5 marks]",
      "Question 2 refers to the preceding diagram.",
      'The log says "Question 3".',
    );
    expect(summarize(result)).toMatchObject({ tree: [[500]], issues: [] });
  });
  it("preserves an open question across unheaded steps and a separated mark", async () => {
    const result = await extractText(
      ...head,
      "Question 1 Inspect the result.",
      "1. Load the test data.\n2. Read the system log.",
      "Discuss your observations.",
      "[5 marks]",
      "Q2 [7 marks]",
    );
    expect(summarize(result)).toMatchObject({ tree: [[500, 700]], issues: [] });
  });
  it("keeps ambiguity when a numbered line could be a new question", async () => {
    const result = await extractText(
      ...head,
      "Question 1 Explain.",
      "2. Describe the outcome.",
      "State your assumptions.",
      "[5 marks]",
      "Q3 [7 marks]",
    );
    expect(summarize(result)).toMatchObject({ tree: [[null, 700]] });
    expect(summarize(result).issues).toContain("B:UNREADABLE_STRUCTURE");
  });
  it.each([
    following + ", one from each group.",
    "Answer Question 1 and any two remaining questions.",
    "Answer any two questions, one from each group.",
    "Answer any two questions (one from each group).",
    "Answer either part (a) or part (b).",
    "Answer one question from each group.",
    "Answer any two questions,\none from each group.",
    "Answer any two questions\nfrom different groups.",
  ])("blocks the whole arrangement in %s", async (rule) => {
    const result = await extractText("Section A", ...rule.split("\n"), "Q1 [2] Q2 [2] Q3 [2]");
    expect(summarize(result)).toMatchObject({
      tree: [[200, 200, 200]],
      policies: ["?"],
      issues: ["B:UNSUPPORTED_OPTIONAL_PATTERN"],
    });
  });
  it("applies an explicit paper-wide compulsory rule to later sections without creating an empty section", async () => {
    const result = await extractText(
      "Answer all questions.",
      "Section A",
      "Q1 [5]",
      "Section B",
      "Q1 [4]",
    );
    expect(summarize(result)).toMatchObject({
      tree: [[500], [400]],
      policies: ["all", "all"],
      issues: [],
    });
  });
  it("retains five marks after quoted labels and array indexing", async () => {
    const result = await extractText(
      ...head,
      "Question 1 [5 marks]",
      'Sample log: print("Question 2"); value = records[3]',
    );
    expect(summarize(result)).toMatchObject({ tree: [[500]], issues: [] });
  });
  it("recognizes a policy and delimited inline questions on one line", async () => {
    const result = await extractText(
      "Section A: Answer all questions. Q1 Compare [3] Q2 Explain [5]",
    );
    expect(summarize(result)).toMatchObject({ tree: [[300, 500]], policies: ["all"], issues: [] });
  });
  it("does not duplicate an equivalent mark repeated on the next page", async () => {
    const { extract, refs } = setup(
      pages(
        [...head, "Question 1 [5 marks]"],
        ["Section A", "Question 1 (continued)", "[5 marks]"],
      ),
    );
    expect(summarize(await extract(refs))).toMatchObject({ tree: [[500]], issues: [] });
  });
  it("leaves an unscoped total in a multi-section paper unresolved", async () => {
    const result = await extractText(
      ...head,
      "Q1 [3]",
      "Section B",
      "Answer all",
      "Q1 [2]",
      "Total: 2 marks",
    );
    expect(summarize(result)).toMatchObject({ printed: [], issues: ["B:UNREADABLE_STRUCTURE"] });
  });
  it("reports the gap in a standalone register", async () => {
    const doc = withTable(paper(head), [
      ["Question", "Marks"],
      ["1", "4"],
      ["3", "6"],
    ]);
    const { extract, refs } = setup(doc);
    expect(summarize(await extract(refs))).toMatchObject({
      tree: [[400, 600]],
      issues: ["B:UNREADABLE_STRUCTURE"],
    });
  });
  it("separates examples, output, citations and prose from genuine inline and separated marks", async () => {
    const result = await extractText(
      ...head,
      "Question 1 Select three examples.",
      "Examples:",
      "1. Merge",
      "2. Sort",
      "Sample output:",
      "1. records[3]",
      'Explain "Question 2" with reference to Question 4.',
      "See [3] for details.",
      "[5 marks]",
      "Q2 Apply [3] Q3 Analyse [4]",
    );
    expect(summarize(result)).toMatchObject({ tree: [[500, 300, 400]], issues: [] });
  });
  it("resolves Roman children without indentation when the next label confirms the sequence", async () => {
    const result = await extractText(...head, "Q1", "(a)(i) [1]", "(ii) [2]", "(b) [3]");
    expect(summarize(result)).toMatchObject({ tree: [[[[100, 200], 300]]], issues: [] });
  });
  it("does not turn an ambiguous i into a confident leaf", async () => {
    const result = await extractText(
      ...head,
      "Q1",
      ...Array.from("abcdefg", (x) => "(" + x + ") [1]"),
      "(h)",
      "(i) [3 marks]",
    );
    expect(
      result.extractionIssues.some((i) => i.severity === "blocking" && /Roman/.test(i.message)),
    ).toBe(true);
    expect(JSON.stringify(summarize(result).tree)).not.toContain("300");
  });
  it.each(["section", "gap", "duplicate"])(
    "does not transfer continuation marks across %s",
    async (mode) => {
      const doc = pages([...head, "Question 1 Start"], ...(mode === "gap" ? [[]] : []), [
        mode === "section" ? "Section B" : "Section A",
        mode === "duplicate" ? "Question 1" : "Question 1 (continued)",
        "[6 marks]",
      ]);
      const { refs, extract } = setup(doc);
      const result = await extract(refs);
      expect(result.sections[0]?.items[0]).not.toHaveProperty("marksHundredths");
      expect(
        result.extractionIssues.some(
          (i) => i.severity === "blocking" && /continuation|duplicate/i.test(i.message),
        ),
      ).toBe(true);
    },
  );
  it("keeps qualified totals on their explicit owners including earlier sections", async () => {
    const result = await extractText(
      ...head,
      "Q1 [5]",
      "Section B",
      "Answer any two questions",
      "Q1 [4] Q2 [4] Q3 [4]",
      "Section required total: 8 marks",
      "Section offered total: 12 marks",
      "Section A required total: 5 marks",
      "Offered total for Section A: 5 marks",
      "Required paper total: 13 marks",
    );
    expect(summarize(result)).toMatchObject({
      printed: ["required:1300", "required:500", "offered:500", "required:800", "offered:1200"],
      issues: [],
    });
  });
  it("does not move unresolved section totals to the paper", async () => {
    const result = await extractText(...head, "Q1 [5]", "Total for Section B: 9 marks");
    expect(summarize(result)).toMatchObject({ printed: [], issues: ["B:UNREADABLE_STRUCTURE"] });
  });
  it("honors explicit earlier ownership over proximity with reversed columns", async () => {
    const doc = withTable(
      paper([
        ...head,
        "Q1",
        "Section B",
        "Answer all",
        "Q1",
        "The following mark register applies to Section A",
      ]),
      [
        ["Marks", "Question"],
        ["7", "Question 1"],
      ],
    );
    const { extract, refs } = setup(doc);
    expect(summarize(await extract(refs))).toMatchObject({
      tree: [[700], [null]],
      issues: ["B:MISSING_MARKS"],
    });
  });
  it.each([
    ["equivalent rows", "Q1", "4", 400, []],
    ["conflicting rows", "Q1", "5", null, ["B:MISSING_MARKS", "B:UNREADABLE_STRUCTURE"]],
    ["conflicting native text", "Q1 [7]", "4", 700, ["B:UNREADABLE_STRUCTURE"]],
  ] as const)(
    "resolves %s before committing register marks",
    async (_name, question, value, marks, issues) => {
      const doc = withTable(paper([...head, question]), [
        ["Question", "Marks"],
        ["1", "4"],
        ["Q1", value],
      ]);
      const { extract, refs } = setup(doc);
      expect(summarize(await extract(refs))).toMatchObject({ tree: [[marks]], issues });
    },
  );
  it("extracts a native synthetic PDF with repeated headings and a continuation", async () => {
    const content = buildSyntheticPdf(
      [
        [...head, "Question 1 Start"],
        ["Section A", "Question 1 (continued)", "[6 marks]", "Question 2 [4 marks]"],
      ].map((lines) => ({
        operations: lines.map((line, i) => pdfTextOp(line, 72, 720 - 24 * i, 12, "F1")),
      })),
    );
    const { document } = await extractNativePdfDocument({ fileName: "paper.pdf", content });
    const { extract, refs } = setup(document);
    expect(summarize(await extract(refs))).toMatchObject({ tree: [[600, 400]], issues: [] });
  });
});

describe("independent workflow boundary", () => {
  const source = paper(["Section A", "Answer all", "Q1 [2]"]);
  const { reader, refs, extract } = setup(source);
  it.each([
    [
      "empty structural selection",
      (c: ExamBlueprintCandidate) => {
        c.structuralSourceReferences = [];
      },
    ],
    [
      "wrong paper",
      (c: ExamBlueprintCandidate) => {
        c.structuralSourceReferences = [{ documentId: fixtureId(800) }];
      },
    ],
    [
      "segment root",
      (c: ExamBlueprintCandidate) => {
        c.structuralSourceReferences = [{ documentId: source.id, segmentId: fixtureId(1) }];
      },
    ],
    [
      "invalid target",
      (c: ExamBlueprintCandidate) => {
        c.extractionIssues[0]!.targetId = fixtureId(800);
      },
    ],
    [
      "unknown segment",
      (c: ExamBlueprintCandidate) => {
        c.extractionIssues[0]!.sourceReference = {
          documentId: source.id,
          segmentId: fixtureId(800),
        };
      },
    ],
    [
      "fabricated quote",
      (c: ExamBlueprintCandidate) => {
        c.extractionIssues[0]!.evidenceText = "No such evidence";
      },
    ],
    [
      "unattributed quote",
      (c: ExamBlueprintCandidate) => {
        delete c.extractionIssues[0]!.sourceReference;
      },
    ],
    [
      "oversized output",
      (c: ExamBlueprintCandidate) => {
        c.title = "界".repeat(100_000);
      },
    ],
  ] as const)("rejects %s", async (_label, mutate) => {
    const candidate = await extract(refs);
    candidate.extractionIssues.push({
      code: "OTHER_EXTRACTION_ISSUE",
      severity: "warning",
      message: "Review",
      sourceReference: { documentId: source.id, segmentId: fixtureId(3) },
      evidenceText: "Q1",
    });
    mutate(candidate);
    await expect(
      createExamBlueprintExtraction(reader, { extractBlueprintCandidate: async () => candidate })(
        refs,
      ),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });
  it("honors cancellation at entry and during an adapter call and sanitizes unexpected failures", async () => {
    const controller = new AbortController();
    const adapter = vi.fn(async (_input, options) => {
      expect(options.signal).toBe(controller.signal);
      controller.abort();
      return extract(refs);
    });
    const run = createExamBlueprintExtraction(reader, { extractBlueprintCandidate: adapter });
    await expect(run(refs, { signal: controller.signal })).rejects.toMatchObject({
      code: "CANCELLED",
    });
    await expect(run(refs, { signal: controller.signal })).rejects.toMatchObject({
      code: "CANCELLED",
    });
    expect(adapter).toHaveBeenCalledTimes(1);
    await expect(
      createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate() {
          throw new Error("sensitive path");
        },
      })(refs),
    ).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      message: "Examination blueprint extraction failed.",
    });
  });
  it("ingests a synthetic DOCX and extracts from SQLite without dispatch or writes", async () => {
    const db = new DatabaseSync(":memory:");
    const fetch = vi.fn(() => {
      throw new Error("unexpected dispatch");
    });
    vi.stubGlobal("fetch", fetch);
    try {
      migrate(db);
      const repositories = createRepositories(db, () => false);
      const doc = extractNativeDocxDocument({
        fileName: "exam.docx",
        content: buildSimpleDocx(compulsory),
      });
      repositories.sources.save(doc);
      db.exec("PRAGMA query_only = ON");
      const result = await createExamBlueprintExtraction(repositories.sources)([
        { documentId: doc.id },
      ]);
      expect(summarize(result).tree).toEqual([[500, 500, 1000, 1000]]);
      expect(fetch).not.toHaveBeenCalled();
      for (const table of ["assessments", "exam_blueprints", "ai_usage_attempts"]) {
        expect(db.prepare("SELECT COUNT(*) AS n FROM " + table).get()?.n).toBe(0);
      }
    } finally {
      vi.unstubAllGlobals();
      db.close();
    }
  });
});
