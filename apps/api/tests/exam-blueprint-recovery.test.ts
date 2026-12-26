import {
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type SourceDocument,
} from "@paperforge/shared";
import { describe, expect, it } from "vitest";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { attemptMark } from "../src/services/ai/blueprint-line-forms.js";
import { readSignals } from "../src/services/ai/blueprint-signals.js";
import { UNUSED_SCAN, supplementalReviewIssues } from "../src/services/ai/blueprint-validation.js";
import type { GeminiBlueprintResponsePayload } from "../src/services/ai/gemini-blueprint-response.js";
import {
  createCompatibleBlueprintExtractor,
  createGeminiBlueprintExtractor,
} from "../src/services/ai/gemini-blueprint.js";
import { MAX_BLUEPRINT_REQUEST_BYTES } from "../src/services/ai/gemini-blueprint-prompt.js";
import { compatibleRequestBytes } from "../src/services/ai/openai-compatible-client.js";
import type { StructuredModelRequest } from "../src/services/ai/structured-model.js";
import {
  leaf3,
  makePayload,
  subGroup,
  subLeaf,
  topGroup,
  topLeaf,
} from "./helpers/blueprint-ai-evaluation.js";
import { fixtureId, paper, withAiText, withTable } from "./helpers/exam-structural-sources.js";

type Tree = number | null | { totals: number[]; parts: Tree[] };
function tree(item: ExamBlueprintCandidateItem): Tree {
  if (item.kind === "question") return item.marksHundredths ?? null;
  return {
    totals: (item.statedTotals ?? []).map(({ marksHundredths }) => marksHundredths),
    parts: item.children.map(tree),
  };
}
const messages = ({ extractionIssues }: ExamBlueprintCandidate) =>
  extractionIssues.map(({ message }) => message);
const reader = (source: SourceDocument) => ({
  get: () => ({ document: source, originalFileKey: null }),
});

function readOffline(lines: string[]) {
  const source = paper(lines);
  return createExamBlueprintExtraction(reader(source))([{ documentId: source.id }]);
}

const verifyScan = "Verify structure derived from AI-recovered or complex table evidence.";

function compatible(payload: GeminiBlueprintResponsePayload) {
  const requests: StructuredModelRequest[] = [];
  const extractor = createCompatibleBlueprintExtractor({
    provider: "openai-compatible",
    modelId: "synthetic",
    generate: async (request) => {
      requests.push(request);
      return { text: JSON.stringify(payload) };
    },
  });
  const extract = (source: SourceDocument) =>
    createExamBlueprintExtraction(reader(source), extractor)([{ documentId: source.id }], {
      allowSupplementalEvidence: true,
    });
  return { requests, extract };
}

const sectionA = (items: GeminiBlueprintResponsePayload["sections"][number]["items"]) => ({
  title: "Section A",
  instructions: "Answer all questions.",
  answeringPolicy: {
    mode: "all" as const,
    requiredCount: null,
    offeredCount: null,
    note: null,
    evidenceAlias: "e2",
    excerpt: "Answer all questions.",
  },
  statedTotals: [],
  evidenceAliases: ["e1", "e2"],
  items,
});

describe("large past papers", () => {
  /** Two opening lines, then questions of five lines each. */
  const longPaper = (questions: number) =>
    paper([
      "Section A",
      "Answer all questions.",
      ...Array.from({ length: questions }, (_, i) => [
        `Q${i + 1} Pick one [2]`,
        "A. red",
        "B. blue",
        "C. green",
        "D. grey",
      ]).flat(),
    ]);
  const payload = makePayload({
    sections: [
      sectionA([topLeaf("Q1", "2", "e3", "Q1"), topLeaf("Q170", "2", "e848", "Q170", ["e848"])]),
    ],
  });

  it.each([150, 170, 179])("sends every line of %i questions with its own alias", async (count) => {
    const source = longPaper(count);
    const answer = makePayload({ sections: [sectionA([topLeaf("Q1", "2", "e3", "Q1")])] });
    const { requests, extract } = compatible(answer);
    await extract(source);

    const [request] = requests;
    expect(compatibleRequestBytes("synthetic", request!)).toBeLessThanOrEqual(
      MAX_BLUEPRINT_REQUEST_BYTES,
    );
    const { evidenceEntries } = JSON.parse(request!.userText) as {
      evidenceEntries: { origin: string; lines: [string, number, string][] }[];
    };
    const lines = evidenceEntries.flatMap((group) => group.lines);
    expect(lines).toEqual(
      source.segments.map(({ text }, position) => [`e${position + 1}`, position, text]),
    );
    expect(request!.systemInstruction).toContain("[alias, position, text]");
  });

  it("keeps each citation tied to the exact segment", async () => {
    const candidate = await compatible(payload).extract(longPaper(170));
    expect(candidate.sections[0]!.items.map(tree)).toEqual([200, 200]);

    const wrong = structuredClone(payload);
    wrong.sections[0]!.items[1] = topLeaf("Q170", "2", "e843", "Q169", ["e843"]);
    const flagged = await compatible(wrong).extract(longPaper(170));
    expect(flagged.extractionIssues).toContainEqual(
      expect.objectContaining({
        targetId: flagged.sections[0]!.items[1]!.id,
        sourceReference: { documentId: fixtureId(0), segmentId: fixtureId(843) },
      }),
    );
  });

  it("leaves short papers and the Gemini pilot on the original format", async () => {
    const short = compatible(
      makePayload({ sections: [sectionA([topLeaf("Q1", "2", "e3", "Q1")])] }),
    );
    await short.extract(longPaper(4));
    expect(JSON.parse(short.requests[0]!.userText).evidenceEntries[0]).toMatchObject({
      alias: "e1",
      kind: "text",
      text: "Section A",
    });
    expect(short.requests[0]!.systemInstruction).not.toContain("[alias, position, text]");

    const source = longPaper(170);
    await expect(
      createExamBlueprintExtraction(
        reader(source),
        createGeminiBlueprintExtractor({
          transport: async () => {
            throw new Error("Unexpected request");
          },
        }),
      )([{ documentId: source.id }]),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("findings from scanned pages and tables", () => {
  it("raises one finding per target with a reference to each passage", () => {
    const [first, second, ...rest] = supplementalReviewIssues("document", [
      { targetId: "A", segmentId: "s1" },
      { targetId: "b", segmentId: "s1" },
      { targetId: "a", segmentId: "s2", evidenceText: "Q1" },
      { targetId: "a", segmentId: "S2" },
      { targetId: "a", segmentId: "s3" },
    ]);
    expect(first).toEqual({
      code: "UNREADABLE_STRUCTURE",
      severity: "blocking",
      targetId: "A",
      message: verifyScan,
      sourceReference: { documentId: "document", segmentId: "s2" },
      evidenceText: "Q1",
      additionalSourceReferences: [
        { documentId: "document", segmentId: "s1" },
        { documentId: "document", segmentId: "s3" },
      ],
    });
    expect(second).toMatchObject({ targetId: "b", sourceReference: { segmentId: "s1" } });
    expect(second).not.toHaveProperty("additionalSourceReferences");
    expect(rest).toEqual([]);
  });

  it("groups a scanned question's passages and does not call admitted text excluded", async () => {
    const source = withAiText(paper(["Section A", "Answer all questions."]), [
      "Q1 Explain the process",
      "using the notes below.",
      "[6 marks]",
      "Q2 Describe a wall. [4 marks]",
    ]);
    const candidate = await compatible(
      makePayload({
        sections: [
          sectionA([
            topLeaf("Q1", "6", "r1", "Q1", ["r1", "r2", "r3"]),
            topLeaf("Q2", "4", "r4", "Q2"),
          ]),
        ],
      }),
    ).extract(source);
    const [q1, q2] = candidate.sections[0]!.items;
    const scans = candidate.extractionIssues.filter(({ message }) => message === verifyScan);
    expect(scans.map(({ targetId }) => targetId)).toEqual([q1!.id, q2!.id]);
    const cited = [scans[0]!.sourceReference!, ...scans[0]!.additionalSourceReferences!];
    expect(cited.map(({ segmentId }) => segmentId).sort()).toEqual(
      [1000, 1001, 1002].map(fixtureId),
    );
    expect(messages(candidate).join()).not.toMatch(/Excluded/);
    expect(messages(candidate)).not.toContain(UNUSED_SCAN);
  });

  it("asks once about the scanned passages and tables that the plan leaves out", async () => {
    const source = withAiText(
      withTable(paper(["Section A", "Answer all questions.", "Q1 Explain a wall. [5 marks]"]), [
        ["Item", "Amount", "Note"],
        ["Q4", "5 marks", "x"],
      ]),
      ["Q2 Describe a roof. [5 marks]", "Q3 Describe a door. [5 marks]"],
    );
    const passage = (n: number) => ({ documentId: source.id, segmentId: fixtureId(n) });
    const unused = async (...items: ReturnType<typeof topLeaf>[]) =>
      (
        await compatible(
          makePayload({ sections: [sectionA([topLeaf("Q1", "5", "e3", "Q1"), ...items])] }),
        ).extract(source)
      ).extractionIssues.filter(({ message }) => message === UNUSED_SCAN);

    expect(await unused()).toEqual([
      {
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        message: UNUSED_SCAN,
        sourceReference: passage(500),
        additionalSourceReferences: [passage(1000), passage(1001)],
      },
    ]);
    // The table comes first in the paper, so its alias is r1.
    const [rest, ...more] = await unused(
      topLeaf("Q2", "5", "r2", "Q2"),
      topLeaf("Q3", "5", "r3", "Q3"),
    );
    expect(rest).toMatchObject({ severity: "blocking", sourceReference: passage(500) });
    expect(rest).not.toHaveProperty("additionalSourceReferences");
    expect(more).toEqual([]);
  });

  it("still reports the scanned text that a native-only reading leaves out", async () => {
    const source = withAiText(paper(["Section A", "Answer all questions.", "Q1 Explain [5]"]), [
      "Q2 Describe [5]",
    ]);
    const candidate = await createExamBlueprintExtraction(reader(source))([
      { documentId: source.id },
    ]);
    expect(messages(candidate)).toContain(
      "Excluded 1 ai text evidence entries. Review the original source.",
    );
  });
});

describe("printed totals of questions that use a table", () => {
  const rows = [
    ["Item", "Amount", "Note"],
    ["(i) Count", "2 marks", "x"],
    ["(ii) Rate", "3 marks", "y"],
  ];
  const total = (marksText: string, evidenceAlias: string, excerpt: string) => ({
    marksText,
    basis: "required" as const,
    evidenceAlias,
    excerpt,
  });
  const ownership = /owner or basis|unverified group total|leaf question|inconsistent with/;

  it("keeps the total when one part also cites a table", async () => {
    const source = withTable(
      paper([
        "Section A",
        "Answer all questions.",
        "Q1 Use the table. [7 marks]",
        "(a) Explain it. [3 marks]",
        "(b) Compare it. [4 marks]",
        "Q2 Use the notes. [5 marks]",
        "(a) State it. [2 marks]",
        "(b) Test it. [3 marks]",
      ]),
      rows,
    );
    const candidate = await compatible(
      makePayload({
        sections: [
          sectionA([
            topGroup(
              "Q1",
              "e3",
              "Q1",
              [subLeaf("(a)", "3", ["e4", "r1"]), subLeaf("(b)", "4", ["e5"])],
              { statedTotals: [total("7", "e3", "[7 marks]")] },
            ),
            topGroup("Q2", "e6", "Q2", [subLeaf("(a)", "2", ["e7"]), subLeaf("(b)", "3", ["e8"])], {
              statedTotals: [total("5", "e6", "[5 marks]")],
            }),
          ]),
        ],
      }),
    ).extract(source);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([
      { totals: [700], parts: [300, 400] },
      { totals: [500], parts: [200, 300] },
    ]);
    expect(messages(candidate).filter((message) => message !== verifyScan)).toEqual([]);
  });

  it("keeps the totals of a question and a part whose subparts appear only in the table", async () => {
    const source = withTable(
      paper([
        "Section A",
        "Answer all questions.",
        "Q1 Read the notes. [5 marks]",
        "(a) State it. [2 marks]",
        "(b) Test it. [3 marks]",
        "Q2 Use the table. [5 marks]",
        "Q3 Study the table. [9 marks]",
        "(a) Fill it in. [5 marks]",
        "(b) Check it. [4 marks]",
      ]),
      rows,
    );
    const counted = [leaf3("(i)", "2", ["r1"]), leaf3("(ii)", null, ["r1"])];
    const candidate = await compatible(
      makePayload({
        sections: [
          sectionA([
            topGroup("Q1", "e3", "Q1", [subLeaf("(a)", "2", ["e4"]), subLeaf("(b)", "3", ["e5"])], {
              statedTotals: [total("5", "e3", "[5 marks]")],
            }),
            topGroup(
              "Q2",
              "e6",
              "Q2",
              [subLeaf("(a)", null, ["r1"]), subLeaf("(b)", null, ["r1"])],
              {
                statedTotals: [total("5", "e6", "[5 marks]")],
              },
            ),
            topGroup(
              "Q3",
              "e7",
              "Q3",
              [
                subGroup("(a)", ["e8"], counted, [total("5", "e8", "[5 marks]")]),
                subLeaf("(b)", "4", ["e9"]),
              ],
              { statedTotals: [total("9", "e7", "[9 marks]")] },
            ),
          ]),
        ],
      }),
    ).extract(source);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([
      { totals: [500], parts: [200, 300] },
      // No mark was printed for these parts, so none is made up from the total.
      { totals: [500], parts: [null, null] },
      { totals: [900], parts: [{ totals: [500], parts: [200, null] }, 400] },
    ]);
    expect(messages(candidate).join()).not.toMatch(ownership);
  });

  it("still rejects a total moved from another question", async () => {
    const source = withTable(
      paper([
        "Section A",
        "Answer all questions.",
        "Q1 Read the notes. [5 marks]",
        "(a) State it. [2 marks]",
        "(b) Test it. [3 marks]",
        "Q2 Use the table.",
      ]),
      rows,
    );
    const candidate = await compatible(
      makePayload({
        sections: [
          sectionA([
            topGroup("Q1", "e3", "Q1", [subLeaf("(a)", "2", ["e4"]), subLeaf("(b)", "3", ["e5"])]),
            topGroup(
              "Q2",
              "e6",
              "Q2",
              [subLeaf("(a)", null, ["r1"]), subLeaf("(b)", null, ["r1"])],
              {
                statedTotals: [total("5", "e3", "[5 marks]")],
              },
            ),
          ]),
        ],
      }),
    ).extract(source);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([
      { totals: [500], parts: [200, 300] },
      { totals: [], parts: [null, null] },
    ]);
    expect(messages(candidate).join()).toMatch(/outside this group's verified source span/);
  });
});

describe("offline reading", () => {
  const answers = (style: (letter: string) => string) =>
    ["red", "blue", "green", "grey"].map((text, i) => `${style("abcd"[i]!)} ${text}`);
  const choices = (count: number, style: (letter: string) => string, skip?: number) =>
    Array.from({ length: count }, (_, i) => i + 1)
      .filter((n) => n !== skip)
      .flatMap((n) => [`${n}. Which colour is sample ${n}?`, ...answers(style), `${n + 90}`]);

  it.each<[string, (letter: string) => string]>([
    ["A.", (letter) => `${letter.toUpperCase()}.`],
    ["a.", (letter) => `${letter}.`],
    ["a)", (letter) => `${letter})`],
    ["(a)", (letter) => `(${letter})`],
    ["(A)", (letter) => `(${letter.toUpperCase()})`],
  ])("reads an unmarked multiple-choice section with answers printed as %s", async (_n, style) => {
    const candidate = await readOffline([
      "SECTION A: MULTIPLE CHOICE QUESTIONS (40 marks)",
      "Answer ALL forty (40) questions.",
      ...choices(40, style),
      "SECTION B: STRUCTURED QUESTIONS (10 marks)",
      "Answer all questions.",
      "41. Explain the synthetic process. [10 marks]",
    ]);
    expect(candidate.sections.map(({ items }) => items.map(tree))).toEqual([
      Array(40).fill(null),
      [1000],
    ]);
    expect(candidate.sections.map(({ statedTotals }) => statedTotals)).toEqual([
      [{ marksHundredths: 4000, basis: "unknown" }],
      [{ marksHundredths: 1000, basis: "unknown" }],
    ]);
    const required = candidate.extractionIssues.filter(({ severity }) => severity === "blocking");
    expect(new Set(required.map(({ code }) => code))).toEqual(new Set(["MISSING_MARKS"]));
  });

  it("tolerates one unread question number and reports it once", async () => {
    const candidate = await readOffline([
      "Section A",
      "This section contains 20 multiple choice questions.",
      "Answer all questions.",
      ...choices(20, (letter) => `${letter})`, 9),
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual(Array(19).fill(null));
    expect(messages(candidate).filter((message) => /numbering/.test(message))).toHaveLength(1);
  });

  it("does not turn numbered steps or a run with large holes into questions", async () => {
    const steps = await readOffline([
      "Section A",
      "Answer all questions.",
      "Q1 Put these steps in order. [5 marks]",
      "1. boil",
      "2. pour",
      "3. wait",
      "Q2 Describe a wall. [5 marks]",
    ]);
    expect(steps.sections[0]!.items.map(tree)).toEqual([500, 500]);
    const holes = await readOffline([
      "Section A",
      "Answer all 20 questions.",
      ...[1, 2, 7, 11, 19].map((n) => `${n}. Line`),
    ]);
    expect(holes.sections[0]!.items).toEqual([]);
  });

  it("asks once to confirm unmarked questions that only a section total supports", async () => {
    const candidate = await readOffline([
      "Section A (9 marks)",
      "Answer all questions.",
      "1. Define a cell.",
      "2. Define a wall.",
      "3. Define a door.",
      "Section B (10 marks)",
      "Answer all questions.",
      "4. Explain a roof. [10 marks]",
    ]);
    expect(candidate.sections.map(({ items }) => items.map(tree))).toEqual([
      [null, null, null],
      [1000],
    ]);
    expect(
      messages(candidate).filter((message) => /^Unmarked numbered/.test(message)),
    ).toHaveLength(1);
  });

  it("reads a) and i) parts but leaves the answers of a choice question alone", async () => {
    const candidate = await readOffline([
      "Section A",
      "Answer all questions.",
      "1. a) Define a cell. [2 marks]",
      "b) Explain a wall. [3 marks]",
      "2. Work through the case.",
      "a) First stage",
      "i) Name it. [1 mark]",
      "ii) Test it. [2 marks]",
      "b) Second stage [3 marks]",
      "3. Which material is lightest? [1 mark]",
      "a) cork",
      "b) steel",
      "c) stone",
      "4. The lightest material is",
      "a) cork",
      "b) steel",
      "c) stone [1 mark]",
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([
      { totals: [], parts: [200, 300] },
      { totals: [], parts: [{ totals: [], parts: [100, 200] }, 300] },
      100,
      100,
    ]);
    expect(candidate.extractionIssues).toEqual([]);
  });

  it("keeps answers listed under a part with that part", async () => {
    const candidate = await readOffline([
      "Section A",
      "Answer all questions.",
      "1. Study the wall.",
      "a) Pick its colour. [1 mark]",
      "A. red",
      "B. blue",
      "C. green",
      "b) Explain its use. [4 marks]",
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([{ totals: [], parts: [100, 400] }]);
  });

  it("recognizes questions by their listed answers when the section says nothing", async () => {
    const candidate = await readOffline([
      "Answer all questions.",
      ...choices(6, (letter) => `${letter.toUpperCase()}.`),
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual(Array(6).fill(null));
  });

  it.each<[string, string[]]>([
    [
      "a mark after the last answer",
      ["1. Pick the correct answer.", "a) red", "b) blue", "c) green", "d) grey [1 mark]"],
    ],
    [
      "a stem that names no choice",
      ["1. Colour of the wall", "a) red", "b) blue", "c) green", "[1 mark]"],
    ],
    ["two answers", ["1. The wall is red.", "a) True", "b) False [1 mark]"]],
    [
      "two answers under a marked question",
      ["1. The wall is red. [1 mark]", "a) True", "b) False"],
    ],
    [
      "answers worded as tasks",
      ["1. The first step is to", "a) define the goal", "b) compare the plans [1 mark]"],
    ],
    [
      "a mark beside the instruction",
      ["1. Choose the best answer (1 mark)", "A. red", "B. blue", "C. green"],
    ],
    [
      "a mark in the instruction",
      ["1. Select the correct answer for this question (1 mark)", "a) red", "b) blue"],
    ],
  ])("reads one question with one mark from %s", async (_name, lines) => {
    const candidate = await readOffline(["Section A", "Answer all questions.", ...lines]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([100]);
    expect(candidate.extractionIssues).toEqual([]);
  });

  it.each<[string, string[], Tree[]]>([
    [
      "marks for each part",
      ["a) Explain its use. [5 marks]", "b) Compare it with a roof. [5 marks]"],
      [500, 500],
    ],
    [
      "marks for parts named by a topic",
      ["a) Cost [5 marks]", "b) Strength [5 marks]"],
      [500, 500],
    ],
    [
      "a missing first mark",
      ["a) Explain its use.", "b) Compare it with a roof. [5 marks]"],
      [null, 500],
    ],
    [
      "a missing last mark",
      ["a) Explain its use. [5 marks]", "b) Compare it with a roof."],
      [500, null],
    ],
  ])("still reads parts from %s", async (_name, lines, parts) => {
    const candidate = await readOffline([
      "Section A",
      "Answer all questions.",
      "1. Study the wall.",
      ...lines,
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([{ totals: [], parts }]);
  });

  it.each([
    ["Answer both parts.", "Predict the change. [5 marks]", 500],
    ["Answer both parts.", "Paint change. [1 mark]", 100],
    ["Study the wall.", "Prune the plants beside it. [1 mark]", 100],
    ["Study the wall.", "State two causes of rust. [1 mark]", 100],
    ["Study the wall.", "What holds it up? [1 mark]", 100],
    ["Study the wall, which is old.", "Suggest a repair. [1 mark]", 100],
    ["What is a wall?", "Sketch one. [5 marks]", 500],
    ["Study the wall.", "Strength [5 marks]", 500],
  ])("keeps the parts of %j when only %j prints a mark", async (stem, last, marks) => {
    const candidate = await readOffline([
      "Section A",
      "Answer all questions.",
      `1. ${stem}`,
      "a) Calculate the mass.",
      `b) ${last}`,
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([{ totals: [], parts: [null, marks] }]);
    expect(candidate.extractionIssues).toContainEqual(
      expect.objectContaining({ code: "MISSING_MARKS", severity: "blocking" }),
    );
  });

  it.each([
    [["Red paint", "Blue paint"]],
    [["The wall is red.", "The wall is blue."]],
    [["Water boils at the top", "Water cools at the top"]],
    [["Painting the wall", "Cleaning the wall"]],
    [["Design first", "Test later", "Plan ahead"]],
  ])("reads %j as answers worth one mark together", async (texts) => {
    const candidate = await readOffline([
      "Section A",
      "Answer all questions.",
      "1. Consider the paint.",
      ...texts.map((text, i) => `${"abc"[i]}) ${text}`),
      "[1 mark]",
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([100]);
    expect(candidate.extractionIssues).toEqual([]);
  });

  describe("numbering that changes inside a multiple-choice section", () => {
    const question = (number: string) => [
      `${number} Which colour is it?`,
      "A. red",
      "B. blue",
      "C. green",
    ];
    const read = (...numbers: string[]) =>
      readOffline(["Section A", "Multiple choice questions", ...numbers.flatMap(question)]);
    const unread = (candidate: ExamBlueprintCandidate) =>
      candidate.extractionIssues
        .filter(({ message }) => /^Review a numbered line/.test(message))
        .map(({ evidenceText }) => evidenceText);

    it.each([
      [["1.", "2.", "3.", "4.", "5.", "6)"]],
      [["1.", "2.", "3.", "4.", "5)", "6)", "7)"]],
      [["1.", "2.", "3)", "4.", "5.", "6."]],
      [["1)", "2.", "3.", "4.", "5.", "6."]],
    ])("reads every question of %j", async (numbers) => {
      const candidate = await read(...numbers);
      expect(candidate.sections[0]!.items.map(tree)).toEqual(numbers.map(() => null));
      expect(unread(candidate)).toEqual([]);
    });

    it.each([
      [["1.", "2.", "3.", "4.", "5.", "8)"], ["8)"]],
      [
        ["1.", "2.", "3.", "4.", "5.", "1)", "2)"],
        ["1)", "2)"],
      ],
    ])("reports the numbers of %j that do not follow on", async (numbers, reported) => {
      const candidate = await read(...numbers);
      expect(candidate.sections[0]!.items).toHaveLength(5);
      expect(unread(candidate)).toEqual(reported);
    });

    const inline = (number: string, mark = "") =>
      `${number} Which is smallest? A. 3 B. 4 C. 5${mark}`;
    const marked = [1, 2, 3, 4, 5].map((n) => inline(`${n})`, " [1 mark]"));
    const early = [inline("1."), inline("2.")];
    const plain = ["1. Name the smallest.", "2. Name the largest."];
    const rule = "Answer all questions.";
    it.each<[string, string[], string[]]>([
      ["before a restart", [rule, ...early, ...marked], ["1.", "2."]],
      ["before a restart without an answering rule", [...early, ...marked], ["1.", "2."]],
      ["after a run with inline answers", [rule, ...marked, ...early], ["1.", "2."]],
      // Without answers these can be instructions, so one check covers the list.
      ["before a restart without answers", [rule, ...plain, ...marked], ["1."]],
    ])("reports the questions left out %s", async (_name, lines, reported) => {
      const candidate = await readOffline(["Section A: Multiple Choice Questions", ...lines]);
      expect(candidate.sections[0]!.items.map(tree)).toEqual(Array(5).fill(100));
      expect(unread(candidate)).toEqual(reported);
      expect(candidate.extractionIssues.some(({ severity }) => severity === "blocking")).toBe(true);
    });

    it("does not report a list that belongs to a question", async () => {
      const candidate = await readOffline([
        "Section A",
        "Multiple choice questions",
        ...["1.", "2.", "3."].flatMap(question),
        "4. Which order is right?",
        "1) boil",
        "2) pour",
        "A. 1, 2",
        "B. 2, 1",
        "C. neither",
        ...question("5."),
      ]);
      expect(candidate.sections[0]!.items).toHaveLength(5);
      expect(unread(candidate)).toEqual([]);
    });
  });

  it("applies an announcement in a heading to the questions under that heading", async () => {
    const candidate = await readOffline([
      "Section A: Multiple Choice Questions",
      ...[1, 2, 3, 4, 5].map((n) => `${n}. Which colour is it? A. red B. blue C. green`),
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual(Array(5).fill(null));
  });

  it("keeps a section total beside an instruction that prints the marks of each question", async () => {
    const candidate = await readOffline([
      "Section A (2 marks)",
      "Choose the best answer (1 mark)",
      "1. Which colour is it? [1 mark]",
      "2. Which shape is it? [1 mark]",
    ]);
    expect(candidate.sections[0]!.statedTotals).toEqual([
      { marksHundredths: 200, basis: "unknown" },
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([100, 100]);
  });

  it("cites the printed wording of a rewritten label", () => {
    const signals = readSignals([
      {
        position: 0,
        breakBefore: false,
        segment: { id: "s1", text: "1. Discuss.\na) Define it. [2 marks]\nb) Test it. [3 marks]" },
      },
    ]);
    expect(signals.filter(({ text }) => text === "(a)")).toEqual([
      expect.objectContaining({ kind: "label", excerpt: "a)" }),
    ]);
  });

  it.each([
    ["Section A (30 marks)", "Answer all questions."],
    ["Section A", "[30 marks]"],
    ["Section A: Answer all questions (30 marks)", "Read each question."],
  ])("reads the marks in the heading %s / %s as a section total", async (...opening) => {
    const candidate = await readOffline([...opening, "1. Explain a cell. [30 marks]"]);
    expect(candidate.sections[0]!.statedTotals).toEqual([
      { marksHundredths: 3000, basis: "unknown" },
    ]);
    expect(messages(candidate).join()).not.toMatch(/Allocation without/);
  });

  it("does not read the marks of each question as a section total", async () => {
    const candidate = await readOffline([
      "Section A",
      "Answer all questions. Each question carries 5 marks.",
      "1. Explain a cell. [5 marks]",
      "2. Explain a wall. [5 marks]",
    ]);
    expect(candidate.sections[0]).not.toHaveProperty("statedTotals");
  });

  it("reports a section total that disagrees with its questions", async () => {
    const candidate = await readOffline([
      "Section A (30 marks)",
      "Answer all questions.",
      "1. Explain a cell. [20 marks]",
    ]);
    expect(candidate.extractionIssues).toContainEqual(
      expect.objectContaining({ code: "SECTION_TOTAL_MISMATCH", severity: "blocking" }),
    );
  });

  it("uses the marks available in a quiz attempt, not the score or the grade", async () => {
    const candidate = await readOffline([
      "SYN101 Practice Quiz",
      "Marks 5.50/8.00",
      "Grade 68.75 out of 100.00",
      "Question 1",
      "Correct",
      "Mark 1.00 out of 1.00",
      "Flag question",
      "Which colour is it?",
      "a. red",
      "b. blue",
      "Question 2",
      "Partially correct",
      "Mark 1.50 out of 2.00",
      "Explain a wall.",
      "Question 3 Not answered Marked out of 5.00",
      "Discuss a roof.",
      "Total mark 5.50 out of 8.00",
    ]);
    expect(candidate.sections[0]!.items.map(tree)).toEqual([100, 200, 500]);
    expect(candidate).not.toHaveProperty("statedTotals");
  });

  it.each<[string, string | undefined]>([
    ["Mark 1.50 out of 2.00", "2"],
    ["Marked out of 2.50", "2.5"],
    ["Question 4 Correct Mark 1.00 out of 1.00 Flag question", "1"],
    ["Mark 0.00 out of 0.00", undefined],
    ["Total mark 8 out of 10", undefined],
    ["Grade 8.00 out of 10.00", undefined],
    ["Overall mark 8 out of 10", undefined],
    ["Attempt 1 mark 8 out of 10", undefined],
    ["Explain why a mark 3 out of 5 is low.", undefined],
  ])("reads %j as %s available marks", (line, marks) => {
    expect(attemptMark(line)?.marks).toBe(marks);
  });
});
