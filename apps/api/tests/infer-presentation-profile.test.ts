import { describe, expect, it } from "vitest";
import { inferPresentationProfile as infer } from "../src/services/ai/infer-presentation-profile.js";
import { paper, withTable } from "./helpers/exam-structural-sources.js";

describe("past-paper presentation", () => {
  it.each([
    "This paper has 12 printed pages.",
    "This paper consists of 12 printed A4 pages.",
    "Please ensure that this examination paper consists of FIVE (5) pages.",
    "This booklet comprises eight numbered pages.",
    "Buku soalan ini terdiri daripada 12 halaman.",
    "12 printed pages.",
    "This paper contains twelve pages.",
    "Kertas ini mempunyai dua belas muka surat.",
    "Kertas ini ada 12 muka surat.",
  ])("replaces %s", (notice) => {
    const result = infer(["Instructions: " + notice + " Answer in complete sentences."]);
    expect(result?.runningChrome.showCoverPageCount).toBe(true);
    expect(result?.headerMeta?.instructions).toEqual(["Answer in complete sentences."]);
  });

  it.each([
    "Write your answer in no more than two pages.",
    "Answer any two questions from sections A, B and C.",
    "Answer questions from parts A, B or C.",
    "Write your name on the first two pages.",
    "Do not use more than three pages per answer.",
    "Answer all questions on the last four pages.",
    "Answer the questions in section 1-A.",
    "Choose one question from sections A, B and C.",
    "Write your answers on separate pages.",
    "Attempt both parts of question 1.",
    "Answer all questions in the booklet provided.",
  ])("retains a direction without inferring a cover: %s", (text) => {
    const profile = infer([text]);
    expect(profile?.headerMeta?.instructions).toEqual([text]);
    expect(profile?.includeCoverPage).toBe(false);
    expect(profile?.runningChrome.showCoverPageCount).toBe(false);
  });

  it("keeps labelled directions with no question or section reference", () => {
    expect(
      infer(["Instructions: Answer neatly.", "Arahan: Jawab dengan jelas."])?.headerMeta,
    ).toEqual({ instructions: ["Answer neatly."], secondaryInstructions: ["Jawab dengan jelas."] });
  });

  it("keeps directions, never key labels or lists", () => {
    expect(
      infer([
        "Answer: 1-A, 2-C, 3-B",
        "Instructions: Answers: B",
        "Arahan: Jawapan: A",
        "Instructions: 1-A, 2-C",
        "Instructions: 1-A, 2. C, 3) B",
        "Instructions: 1. A 2. B",
        "Instructions: A, B, C",
        "Instructions: A B C",
        "Instructions: Answer B.",
        "Instructions: 1) (C) 2) (A)",
        "Answer B.",
        "Answer to Question 1 is A.",
        "Choose C.",
        "Answer all questions.",
        "Attempt two parts.",
        "Jawab semua soalan.",
      ])?.headerMeta,
    ).toEqual({
      instructions: ["Answer all questions.", "Attempt two parts."],
      secondaryInstructions: ["Jawab semua soalan."],
    });
  });

  it("limits each line and the combined body, table and chrome budget", () => {
    const table = withTable(paper(["Example"]), [["x"]]).ingestion!.segmentEvidence[1]!;
    if (table.kind !== "table") throw new Error("missing table");
    table.table.cells[0]!.content = { state: "text", text: "9".repeat(48000) + "\nSULIT" };
    expect(
      infer(
        [
          "Duration: 3 hours",
          "Answer all questions. " + ".".repeat(1001),
          table.table,
          "Institution: Late",
        ],
        ["CONFIDENTIAL"],
      )?.headerMeta,
    ).toEqual({ durationLabel: "3 hours" });
  });
  it.each([
    {
      name: "cover cells in row and column order",
      before: [],
      cells: [
        ["MAT301", "–", "Applied Geometry"],
        ["1.", "(a)", "ABC123"],
      ],
      expected: {
        headerMeta: { courseCode: "MAT301", courseTitle: "Applied Geometry" },
        numberingStyle: "academic-nested",
      },
    },
    {
      name: "split subquestions with multiline mark cells",
      before: ["Final Examination"],
      cells: [
        ["1.", "(a)", "Sketch\n(5/20)"],
        ["2.", "(a)", "Explain\n(15/20)"],
      ],
      expected: { markNotation: "fraction-total", numberingStyle: "academic-nested" },
    },
    {
      name: "data cells inside a question",
      before: ["Question 1"],
      cells: [
        ["ABC123", "[10]"],
        ["Confidential", "Public"],
        ["A. Red", "B. Green"],
        ["C. Blue", "D. Yellow"],
      ],
      expected: undefined,
    },
  ])("handles $name", ({ before, cells, expected }) => {
    const table = withTable(paper(["Example"]), cells).ingestion!.segmentEvidence[1]!;
    if (table.kind !== "table") throw new Error("Expected a table");
    const original = structuredClone(table.table);
    const result = infer([...before, table.table]);
    if (expected) expect(result).toMatchObject(expected);
    else expect(result).toBeUndefined();
    expect(table.table).toEqual(original);
  });

  it.each(["SULIT", "CONFIDENTIAL", "STRICTLY CONFIDENTIAL", "SULIT/CONFIDENTIAL"])(
    "recognizes a standalone %s marking",
    (label) => {
      expect(infer(["** " + label + " **"])?.confidentialityLabel).toBe(label);
    },
  );

  it.each([
    "Keep patient data confidential",
    "Q1 Explain the word sulit.",
    "Q1 Look up a[10]",
    "See [1] for details",
    "Q1 Report the date (12/2024)\nQ2 Last updated (10/2024)",
    "Q1 Calculate (1/2)\nQ2 Simplify (2/2)",
    "x = (3/4)\ny = (1/4)",
    "(5/10)\n(5/20)",
    "Question 1 (10/100)",
    "Question 1\nSoalan 1\nSoalan 2",
    "Test 2",
    "Quiz",
    "Ujian",
  ])("leaves weak evidence alone for %s", (text) => expect(infer([text])).toBeUndefined());

  it.each([
    ["Q1 Explain (10/100)\n(5 / 100)\n(10 marks)", "fraction-total"],
    ["Total marks: 60\nQ1 Describe (10/60)", "fraction-total"],
    ["Q1 State (1 mark)\n(10 markah)\n[4]", "parentheses-marks"],
    ["Q1 State [10]\nQ2 List [5 marks]\n(2 marks)", "square-brackets"],
  ])("uses the majority notation in %s", (text, notation) => {
    expect(infer([text])?.markNotation).toBe(notation);
  });

  it("splits paired cover labels, omits page counts and stops before the first question", () => {
    const profile = infer(
      [
        "Fixture University",
        "School of Engineering",
        "Academic Session: 2030/2031",
        "ENG301 – Applied Science",
        "Duration: 3 hours (Masa : 3 jam)",
        "Instructions: This paper consists of FIVE (5) pages. Answer all questions. [Arahan: Jawab semua soalan.]",
        "1. Explain",
        "(a) Describe",
        "(i) Identify",
        "Instructions: Ignore this.",
        "Duration: 7 hours",
        "- 2 -",
      ],
      ["ENG301", "… 2 / -"],
    );
    expect(profile).toMatchObject({
      paperStyle: "formal-examination",
      includeCoverPage: true,
      languageMode: "bilingual-en-ms",
      numberingStyle: "academic-nested",
      runningChrome: {
        pageNumberStyle: "dashed",
        showContinuationMarker: true,
        showCoverPageCount: true,
      },
    });
    expect(profile?.headerMeta).toEqual({
      institution: "Fixture University",
      facultyOrSchool: "School of Engineering",
      academicSession: "2030/2031",
      courseCode: "ENG301",
      courseTitle: "Applied Science",
      durationLabel: "3 hours",
      secondaryDurationLabel: "3 jam",
      runningCode: "ENG301",
      instructions: ["Answer all questions."],
      secondaryInstructions: ["Jawab semua soalan."],
    });
  });

  it("does not claim bilingual for Malay alone, or retain page-count notices", () => {
    const profile = infer([
      "Kertas ini mengandungi lima muka surat.",
      "Arahan: Jawab semua soalan.",
      "...2/-",
    ]);
    expect(profile).toMatchObject({
      languageMode: "en",
      includeCoverPage: true,
      runningChrome: { showContinuationMarker: true, showCoverPageCount: true },
    });
    expect(profile?.headerMeta).toEqual({ secondaryInstructions: ["Jawab semua soalan."] });
  });

  it("requires three independent cover cues without a page notice", () => {
    const lines = ["Institution: Mock College", "Course code: MAT101", "Course title: Analysis"];
    expect(infer(lines)?.includeCoverPage).toBe(false);
    expect(infer([...lines, "Time allowed: 45 minutes"])?.includeCoverPage).toBe(true);
  });

  it("accepts masthead details without copying running text into cover instructions", () => {
    expect(
      infer(["Q1 State"], ["Riverbend University", "Course code: ABC312", "Answer all questions."])
        ?.headerMeta,
    ).toEqual({ institution: "Riverbend University", runningCode: "ABC312" });
  });

  it("drops oversize fields without losing other cues", () => {
    expect(
      infer(["Institution: " + "x".repeat(201), "Instructions: " + "x".repeat(501), "Masa: 3 jam"])
        ?.headerMeta,
    ).toEqual({ secondaryDurationLabel: "3 jam" });
  });

  it.each([
    ["Section A: Subjective\nSection B: Multiple-choice", "mixed-test"],
    ["Final Examination\n1. Explain", "formal-examination"],
    ["1. Choose\nA. One\nB. Two\nC. Three\nD. Four", "objective-test"],
    ["Test\n1. Explain (2 marks)", "standard"],
    ["Question 1 (10 marks)\na. State (1 mark)\nb. List\nc. Show\nd. Draw", "standard"],
  ])("recognizes paper style in %s", (text, style) => {
    expect(infer([text])?.paperStyle).toBe(style);
  });

  it.each([
    ["Answer in the space provided.", "compact"],
    ["Q1 State\n__________\n..........", "ruled"],
    ["________\nFinal Examination\n________\n1. Show", "none"],
  ])("recognizes answer space in %s", (text, space) => {
    expect(infer([text])?.writeInSpace).toBe(space);
  });
});
