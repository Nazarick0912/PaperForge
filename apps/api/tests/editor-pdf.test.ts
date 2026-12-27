import {
  AssessmentPresentationProfileSchema,
  DEFAULT_PRESENTATION_PROFILE,
  type PortableContent,
} from "@paperforge/shared";
import { expect, it } from "vitest";
import { inspectAssessmentMath } from "../src/modules/editor/math.js";
import { printHtml } from "../src/modules/editor/pdf.js";
import { cssString } from "../src/modules/editor/print-style.js";
import { sampleExam, sampleQuiz } from "../src/modules/editor/samples.js";

const profile = AssessmentPresentationProfileSchema.parse;
const body = (html: string) => html.split("<body>")[1]!;
const views = ["questionPaper", "markingScheme"] as const;
const paragraph = (text: string): PortableContent => ({
  blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
});

it("escapes code without interpreting equations or backticks in either print view", () => {
  const exam = sampleExam();
  const leaf = exam.sections[0]!.items[1]!;
  if (leaf.kind !== "question") throw new Error("Expected a leaf");
  const code = { type: "codeBlock" as const, text: "<script>\n\t`$\\bad$`\n</script>" };
  exam.sections[0]!.instructions = { blocks: [code] };
  leaf.prompt = { blocks: [code] };
  leaf.marking.modelAnswer = { blocks: [{ ...code, text: "<answer>\n& ]]>" }] };
  expect(inspectAssessmentMath(exam).warnings).toEqual([]);
  for (const view of views) {
    const html = body(printHtml(exam, view));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("`$\\bad$`");
    expect(html.includes("&lt;answer&gt;")).toBe(view === "markingScheme");
  }
});

it("omits educator labels from exam and quiz print and PDF markup", () => {
  const exam = sampleExam();
  const quiz = sampleQuiz();
  const examQuestion = exam.sections[0]?.items[1];
  if (examQuestion?.kind !== "question") throw new Error("Missing sample exam question");
  for (const [assessment, questions] of [
    [exam, [examQuestion]],
    [quiz, quiz.questions],
  ] as const) {
    const paper = printHtml(assessment, "questionPaper");
    const scheme = printHtml(assessment, "markingScheme");
    for (const question of questions) {
      question.difficulty = "hard";
      question.cognitiveLevel = "evaluate";
    }
    expect(printHtml(assessment, "questionPaper")).toBe(paper);
    expect(printHtml(assessment, "markingScheme")).toBe(scheme);
  }
});

it("uses the standard header, group totals and Q labels by default", () => {
  const exam = sampleExam();
  const paper = printHtml(exam, "questionPaper");
  expect(
    printHtml({ ...exam, presentationProfile: DEFAULT_PRESENTATION_PROFILE }, "questionPaper"),
  ).toBe(paper);
  expect(body(paper)).toContain("QUESTION PAPER · Total marks");
  expect(body(paper)).toContain("[10]");
  expect(body(paper)).toContain("[6]");
  expect(body(paper)).not.toContain("sheet cover");
  expect(body(paper)).not.toContain("Model answer");
  expect(body(printHtml(sampleQuiz(), "questionPaper"))).toContain(">Q1</b>");
});

it("pairs bilingual instructions independently and substitutes only measured page counts", () => {
  const exam = sampleExam();
  exam.presentationProfile = profile({
    paperStyle: "formal-examination",
    includeCoverPage: true,
    languageMode: "bilingual-en-ms",
    confidentialityLabel: "SULIT",
    numberingStyle: "academic-nested",
    markNotation: "fraction-total",
    headerMeta: {
      institution: "Example College",
      courseCode: "MA1",
      courseTitle: "Analysis",
      durationLabel: "3 hours",
      secondaryDurationLabel: "3 jam",
      instructions: ["Primary only"],
      secondaryInstructions: ["Pertama", "Kedua"],
    },
    runningChrome: {
      showCoverPageCount: true,
      pageNumberStyle: "dashed",
      showContinuationMarker: true,
    },
  });
  const preview = body(printHtml(exam, "questionPaper"));
  expect(preview).toContain("Page count is added when you export");
  expect(preview).not.toContain("consists of");
  expect(preview).toContain("screen running");
  const paper = body(printHtml(exam, "questionPaper", undefined, 25));
  for (const part of [
    "MA1 – Analysis",
    "Duration : 3 hours",
    "(Masa : 3 jam)",
    "TWENTY-FIVE (25)",
    "DUA PULUH LIMA (25)",
    "[Pertama]",
    "[Kedua]",
    "KERTAS SOALAN",
    "Jumlah markah",
    "Bahagian A",
    "Jawab semua soalan.",
    "Jawab 1 daripada 2 soalan.",
    ">1.</b>",
    ">(a)</b>",
    ">(i)</b>",
    "(2/10)",
  ])
    expect(paper).toContain(part);
  for (const part of ["Page count is added", "(6/10)", "Apply the power rule"])
    expect(paper).not.toContain(part);
  const scheme = body(printHtml(exam, "markingScheme", undefined, 12));
  expect(scheme).toContain("SKEMA PEMARKAHAN");
  expect(scheme).toContain("Apply the power rule");
  for (const part of ["Primary only", "[Pertama]", "Please ensure", "Sila pastikan"])
    expect(scheme).not.toContain(part);
});

it("omits absent fields and uses test wording and singular forms", () => {
  const quiz = sampleQuiz();
  quiz.presentationProfile = profile({
    paperStyle: "objective-test",
    languageMode: "bilingual-en-ms",
    includeCoverPage: true,
    headerMeta: { courseTitle: "Algebra" },
    runningChrome: { showCoverPageCount: true },
  });
  const html = body(printHtml(quiz, "questionPaper", undefined, 1));
  expect(html).toContain("test paper consists of <b>ONE (1)</b> page of");
  expect(html).toContain("kertas ujian ini mengandungi <b>SATU (1)</b>");
  expect(html).toContain("Benar / Palsu");
  for (const part of [" – ", "Duration", "Masa", "Instructions", "undefined", "null"])
    expect(html).not.toContain(part);
});

it("reserves space only for written responses and keeps exact marks", () => {
  const quiz = sampleQuiz();
  quiz.questions[0]!.marksHundredths = 125;
  quiz.presentationProfile = profile({
    paperStyle: "mixed-test",
    writeInSpace: "ruled",
    markNotation: "parentheses-marks",
    languageMode: "bilingual-en-ms",
    headerMeta: {
      instructions: ["Read carefully", "Check your work"],
      secondaryInstructions: ["Baca"],
    },
  });
  const html = body(printHtml(quiz, "questionPaper"));
  expect(html).toContain("(1 mark)");
  expect(html).toContain("(1.25 marks)");
  expect(html).toContain("4.25");
  expect(html).toContain("No. matrik");
  expect(html).toContain("Check your work");
  expect(html.match(/class="space ruled"/g)).toHaveLength(1);
  expect(html).not.toMatch(/screen running|sheet cover|case sensitive|Zero squared/);
  const scheme = body(printHtml(quiz, "markingScheme"));
  expect(scheme).not.toMatch(/space ruled|No. matrik|Read carefully/);
  expect(scheme).toContain("Zero squared");
  const exam = sampleExam();
  exam.presentationProfile = profile({ writeInSpace: "compact" });
  expect(body(printHtml(exam, "questionPaper")).match(/class="space compact"/g)).toHaveLength(6);
});

it.each([
  ["Answer in complete sentences.", true],
  ["Jawab semua soalan.", true],
  ["Answer 10 questions.", true],
  ["Answer 1.5 questions.", true],
  ["Answer any one question.", false],
  ["Jawab mana-mana satu soalan.", false],
  ["Answer 1 of 2 questions.", false],
  ["Answer 1 of 3 questions.", true],
  ["Answer any one question out of three.", true],
  ["Jawab satu soalan daripada tiga.", true],
  ["Answer any one out of three questions.", true],
  ["Answer one of the two questions.", false],
  ["Jawab satu daripada tiga soalan.", true],
  ["Jawab 1 daripada 2 soalan.", false],
] as const)("checks the actual choice rule in %s", (text, printRule) => {
  const exam = sampleExam();
  exam.sections[1]!.instructions = {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
  };
  const html = body(printHtml(exam, "questionPaper"));
  expect(html.includes("</h2>Answer 1 of 2 questions.")).toBe(printRule);
  expect(html).toContain(text);
});

it.each(["Answer all questions.", "Jawab semua soalan."])(
  "does not duplicate a supplied rule beginning with %s",
  (text) => {
    const exam = sampleExam();
    exam.sections[0]!.instructions = {
      blocks: [{ type: "paragraph", inlines: [{ type: "text", text, marks: ["bold"] }] }],
    };
    const paper = body(printHtml(exam, "questionPaper"));
    expect(paper).toContain(text);
    expect(paper).not.toContain("</h2>Answer all questions.");
  },
);

it("escapes raw style content separately from HTML and preserves the document CSP", () => {
  const attack = '</style><script>alert("x")</script>\\';
  expect(cssString('"\\\r\n<')).toBe('"\\22 \\5c \\d \\a \\3c "');
  const exam = sampleExam();
  exam.presentationProfile = profile({
    confidentialityLabel: attack,
    headerMeta: { runningCode: attack, instructions: [attack] },
  });
  const html = printHtml(exam, "questionPaper");
  expect(html.match(/<\/style>/g)).toHaveLength(1);
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;/style&gt;");
  expect(html).toContain("\\3c /style\\3e ");
  expect(html).toContain(
    "default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; font-src data:",
  );
});

it("prints the document's course code on every paper unless the author replaced or cleared it", () => {
  const header = '<div class="course">';
  for (const paper of [sampleExam(), sampleQuiz()])
    for (const view of views) {
      const print = (settings: object = {}, code: string | null = "WEB <101>") => {
        const printed = { ...paper, presentationProfile: profile(settings) };
        return printHtml(printed, view, undefined, undefined, code);
      };
      const standard = print();
      expect(printHtml(paper, view, undefined, undefined, "WEB <101>")).toBe(standard);
      expect(body(standard)).toContain('<header class="standard">');
      expect(body(standard)).toContain(header + "WEB &lt;101&gt;</div>");
      expect(standard).toContain('@top-right {content:"WEB \\3c 101\\3e "');
      expect(body(print(undefined, null))).not.toContain(header);
      for (const paperStyle of [
        "standard",
        "formal-examination",
        "mixed-test",
        "objective-test",
      ] as const) {
        const inherited = paperStyle === "standard" ? standard : print({ paperStyle });
        expect(body(inherited)).toContain(header + "WEB &lt;101&gt;</div>");
        const cleared = print({ paperStyle, headerMeta: { courseCode: null } });
        expect(cleared).not.toMatch(/WEB (?:&lt;|<|\\3c)/);
        if (paperStyle === "standard") expect(body(cleared)).toContain('<header class="standard">');
        const own = body(print({ paperStyle, headerMeta: { courseCode: "WEB 102" } }));
        expect(own).toContain(header + "WEB 102</div>");
      }
    }
});

it("continues question numbers across sections only when the paper asks for it", () => {
  const exam = sampleExam();
  const numbers = (paper: typeof exam) =>
    views.map((view) =>
      Array.from(
        body(printHtml(paper, view)).matchAll(/class="question-number">(\d+\.?)</g),
        ([, number]) => number,
      ),
    );
  const restarts = ["1", "2", "1", "2"];
  expect(numbers(exam)).toEqual([restarts, restarts]);
  exam.presentationProfile = profile({ continuousNumbering: false });
  expect(numbers(exam)).toEqual([restarts, restarts]);
  exam.presentationProfile = profile({ continuousNumbering: true });
  expect(numbers(exam)).toEqual([
    ["1", "2", "3", "4"],
    ["1", "2", "3", "4"],
  ]);
  exam.presentationProfile.numberingStyle = "academic-nested";
  expect(numbers(exam)[0]).toEqual(["1.", "2.", "3.", "4."]);

  const last = exam.sections[1]!.items[1]!;
  last.prompt = { blocks: [{ type: "blockMath", latex: "\\unknownCommand" }] };
  expect(inspectAssessmentMath(exam).warnings).toEqual([
    { questionId: last.id, message: "Invalid LaTeX in Section B, question 4, prompt, block 1." },
  ]);
});

it("prints text between paired backticks as escaped code in both views", () => {
  const quiz = sampleQuiz();
  const [choice, , blank, short] = quiz.questions;
  if (choice?.kind !== "mcq" || blank?.kind !== "fillInBlank" || short?.kind !== "shortAnswer")
    throw new Error("Missing sample questions");
  const tag = "&lt;/button&gt;";
  choice.prompt = paragraph("Does `</button>` or ` close it?");
  choice.options[0]!.content = paragraph("`<script>alert('x')</script>`");
  blank.blankSentence = {
    before: [{ type: "text", text: "Complete `<a " }],
    after: [{ type: "text", text: '="help.html">`.' }],
  };
  short.answer = {
    mode: "modelAnswer",
    modelAnswer: paragraph("Use `" + "x".repeat(100) + "`."),
  };
  short.explanation = {
    blocks: [
      {
        type: "unorderedList",
        items: [
          {
            inlines: [
              { type: "text", text: "`a " },
              { type: "text", text: "b", marks: ["bold"] },
              { type: "text", text: "` and `c" },
              { type: "inlineMath", latex: "x" },
              { type: "text", text: "`" },
            ],
          },
        ],
      },
    ],
  };
  const before = structuredClone(quiz);
  const paper = body(printHtml(quiz, "questionPaper"));
  expect(paper).toContain(`Does <code>${tag}</code> or \` close it?`);
  expect(paper).toContain("<code>&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;</code>");
  expect(paper).toContain("Complete <code>&lt;a ________=&quot;help.html&quot;&gt;</code>.");
  const scheme = body(printHtml(quiz, "markingScheme"));
  expect(scheme).toContain(`Does <code>${tag}</code> or \` close it?`);
  expect(scheme).toContain(`Use <code class="flow">${"x".repeat(100)}</code>.`);
  expect(scheme).toContain("<li><code>a <strong>b</strong></code> and `c<span");
  expect(quiz).toEqual(before);
});
