import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, afterEach, vi } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import {
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  AssessmentSeedSchema,
  AssessmentResponseSchema,
  AssessmentPreviewSchema,
  MoodlePreflightSchema,
  ApiErrorResponseSchema,
  AssessmentListSchema,
  DEFAULT_PRESENTATION_PROFILE,
  type PortableContent,
} from "@paperforge/shared";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { createRepositories } from "../src/infrastructure/database/repositories.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { sampleExam, sampleQuiz } from "../src/modules/editor/samples.js";
import { moodleWarnings, moodleXml } from "../src/modules/editor/moodle.js";
import { printHtml, renderPdf } from "../src/modules/editor/pdf.js";
import { inspectAssessmentMath } from "../src/modules/editor/math.js";
import { testAuth } from "./helpers/auth.js";

const databases: DatabaseSync[] = [];
afterEach(() => {
  databases.splice(0).forEach((db) => db.close());
});
function setup(production = false) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  const repositories = createRepositories(db, () => false);
  const repository = repositories.assessments;
  const pdf = vi.fn(async (_html: string) => Buffer.from("%PDF-test"));
  const auth = testAuth(repositories);
  const app = createApp(parseEnv({ NODE_ENV: production ? "production" : "test" }), {
    auth,
    assessments: { repository, privateDir: ".data", pdf },
    exam: {
      sources: repositories.sources,
      blueprintLifecycle: repositories.examBlueprintLifecycle,
    },
  });
  const request = (
    path = "",
    method = "GET",
    body?: unknown,
    host = "127.0.0.1:3000",
    headers: Record<string, string> = {},
  ) =>
    app.request("http://" + host + "/api/v1/assessments" + path, {
      method,
      headers: {
        host,
        "content-type": "application/json",
        [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  return { app, repository, pdf, request, auth };
}
it("mounts the editor beside the exam routes and applies the shared local-only and JSON guards", async () => {
  const { app, request } = setup();
  const host = "127.0.0.1:3000";
  const headers = { host, "content-type": "application/json" };
  const blueprints = await app.request("/api/v1/exams/blueprints", { headers });
  expect(blueprints.status).toBe(200);
  expect(await blueprints.json()).toEqual({ blueprints: [] });

  const seed = () => app.request("/api/v1/assessments/dev/seed", { method: "POST", headers });
  expect((await seed()).status).toBe(403);
  expect(
    (await request("/dev/seed", "POST", {}, host, { origin: "http://external.test" })).status,
  ).toBe(403);
  expect(
    (await request("/dev/seed", "POST", {}, host, { "content-type": "application/json; broken" }))
      .status,
  ).toBe(400);
  const valid = await request("/dev/seed", "POST", {}, host, {
    origin: "http://" + host,
    "content-type": "Application/JSON; charset=UTF-8",
  });
  expect(valid.status).toBe(201);
  expect(valid.headers.get("cache-control")).toBe("no-store");
});
it("lists validated payloads deterministically and deletes with NOCASE keys", () => {
  const { repository: r } = setup();
  const exam = sampleExam(),
    quiz = sampleQuiz();
  r.create(quiz);
  r.create(exam);
  expect(r.list().map((a) => a.id)).toEqual([quiz.id, exam.id].sort());
  expect(() => r.save({ ...exam, id: quiz.id })).toThrow(/kind/);
  expect(r.delete(exam.id.toUpperCase())).toBe(true);
  expect(r.delete(exam.id)).toBe(false);
  expect(r.list()).toEqual([quiz]);
});
it("seeds, lists, reads, updates and deletes real SQLite drafts", async () => {
  const { request } = setup();
  const { examId, quizId } = AssessmentSeedSchema.parse(
    await (await request("/dev/seed", "POST", {})).json(),
  );
  const list = AssessmentListSchema.parse(await (await request()).json());
  expect(list).toHaveLength(2);
  expect(list.find((v) => v.id === examId)).toMatchObject({ questionCount: 4, totalMarks: 10 });
  expect(list.find((v) => v.id === quizId)).toMatchObject({ questionCount: 4, totalMarks: 4 });
  const path = "/" + examId;
  const edited = {
    ...AssessmentResponseSchema.parse(await (await request(path)).json()),
    title: "Edited",
  };
  expect((await request(path, "PUT", edited)).status).toBe(200);
  expect(await (await request(path)).json()).toEqual(edited);
  expect((await request(path, "DELETE")).status).toBe(204);
  for (const method of ["GET", "DELETE"]) {
    const response = await request(path, method);
    expect(response.status).toBe(404);
    ApiErrorResponseSchema.parse(await response.json());
  }
});
it("rejects invalid IDs, mismatches, invalid bodies, kind changes and external hosts", async () => {
  const { request, repository, auth } = setup();
  const exam = sampleExam();
  auth.asOwner(() => repository.create(exam));
  expect((await request("/bad")).status).toBe(400);
  expect((await request("", "GET", undefined, "external.test")).status).toBe(403);
  for (const body of [{}, sampleExam(), { ...exam, sections: [] }]) {
    expect((await request("/" + exam.id, "PUT", body)).status).toBe(400);
  }
  expect((await request("/" + exam.id, "PUT", { ...sampleQuiz(), id: exam.id })).status).toBe(409);
  expect(auth.asOwner(() => repository.get(exam.id))).toEqual(exam);
});
it("hides the sample route in production", async () => {
  expect((await setup(true).request("/dev/seed", "POST", {})).status).toBe(404);
});
it("exports escaped, self-contained A4 papers and separated keys", () => {
  const exam = sampleExam();
  exam.title = "<script>bad</script>";
  const paper = printHtml(exam, "questionPaper");
  for (const part of [
    "210mm 297mm",
    "Section A",
    "(i)",
    "katex-html",
    "data:font/woff2",
    "&lt;script&gt;",
    "Answer 1 of 2",
  ])
    expect(paper.includes(part)).toBe(true);
  expect(paper.includes("Model answer")).toBe(false);
  expect(printHtml(exam, "markingScheme").includes("Use the correct gradient")).toBe(true);
  const quiz = sampleQuiz();
  quiz.questions[0]!.explanation = { blocks: [{ type: "blockMath", latex: "\\bad{<script>" }] };
  expect(printHtml(quiz, "markingScheme").includes("Invalid LaTeX")).toBe(true);
  const quizPaper = printHtml(quiz, "questionPaper");
  expect(quizPaper).toContain("Invalid LaTeX in Q1, explanation");
  expect(quizPaper).not.toContain("&lt;script&gt;");
});

it("keeps rich criteria in separate scored rows and guidance and notes in separate blocks", () => {
  const exam = sampleExam();
  const [group] = exam.sections[0]!.items;
  if (group?.kind !== "group") throw new Error("Expected a question group");
  const [leaf, subgroup] = group.children;
  if (
    leaf?.kind !== "question" ||
    leaf.marking.mode !== "descriptive" ||
    subgroup?.kind !== "group"
  )
    throw new Error("Expected a descriptive question and subgroup");
  const rubric = subgroup.children[1]!;
  if (rubric.marking.mode !== "criteria") throw new Error("Expected a scored rubric");

  const paragraph = (text: string) => ({
    type: "paragraph" as const,
    inlines: [{ type: "text" as const, text }],
  });
  leaf.marking.modelAnswer = { blocks: [paragraph("Worked answer.")] };
  leaf.marking.guidance = { blocks: [paragraph("Award partial credit.")] };
  rubric.marking.criteria[0]!.description = {
    blocks: [
      paragraph("State the point."),
      paragraph("Explain the substitution."),
      { type: "unorderedList", items: [{ inlines: paragraph("Show both coordinates.").inlines }] },
      { type: "blockMath", latex: "y=4x-1" },
    ],
  };
  rubric.marking.notes = { blocks: [paragraph("Accept equivalent equations.")] };

  const html = printHtml(exam, "markingScheme");
  expect(html).toContain('<b class="question-number">(a)</b><p>Differentiate the function.</p>');
  expect(html).toContain("<p>Worked answer.</p><p>Award partial credit.</p></aside>");
  expect(html).toMatch(
    /<div class="criterion"><div><p>State the point\.<\/p><p>Explain the substitution\.<\/p><ul><li>Show both coordinates\.<\/li><\/ul><span class="katex-display">.*?<\/div><b class="marks">\[1\]<\/b><\/div>/,
  );
  expect(html).toContain(
    '<div class="criterion"><div><p>Use the correct gradient in the line equation.</p></div><b class="marks">[1]</b></div><p>Accept equivalent equations.</p></aside>',
  );
});

it("prints a section label once and appends an actual section title", () => {
  const exam = sampleExam();
  exam.sections[0]!.title = "  sEcTiOn   a ";
  exam.sections[1]!.title = "Graph theory";
  for (const view of ["questionPaper", "markingScheme"] as const) {
    const headings = [...printHtml(exam, view).matchAll(/<h2>(.*?)<\/h2>/g)].map(
      ([, title]) => title,
    );
    expect(headings).toEqual(["Section A", "Section B · Graph theory"]);
  }
});

it.each([
  ["Section A: Foundations", "Section A: Foundations"],
  ["SECTION A – Foundations", "Section A – Foundations"],
  ["Section A Foundations", "Section A Foundations"],
  ["Section Analysis", "Section A · Section Analysis"],
  ["Section B: Foundations", "Section A · Section B: Foundations"],
])("prints the heading of a section named %s", (title, heading) => {
  const exam = sampleExam();
  exam.sections[0]!.title = title;
  expect(printHtml(exam, "questionPaper")).toContain(`<h2>${heading}</h2>`);
});

it.each(["Section A: Foundations", "Section A / Bahagian A: Foundations"])(
  "prints both languages once in the heading of a bilingual section named %s",
  (title) => {
    const exam = sampleExam();
    exam.sections[0]!.title = title;
    exam.presentationProfile = {
      ...DEFAULT_PRESENTATION_PROFILE,
      languageMode: "bilingual-en-ms",
    };
    expect(printHtml(exam, "questionPaper")).toContain(
      '<h2>Section A / <i lang="ms">Bahagian A</i>: Foundations</h2>',
    );
  },
);

const brokenMath = { type: "inlineMath", latex: "\\unknownCommand{" } as const;
const invalidContent: PortableContent = {
  blocks: [
    { type: "paragraph", inlines: [{ type: "inlineMath", latex: "x^2" }, brokenMath] },
    { type: "blockMath", latex: "\\def\\loop{\\loop}\\loop" },
    { type: "orderedList", items: [{ inlines: [brokenMath] }] },
    { type: "unorderedList", items: [{ inlines: [brokenMath] }] },
  ],
};

it("checks inline and display math independently and diagnoses trusted-only commands", () => {
  const quiz = sampleQuiz();
  const question = quiz.questions[1]!;
  if (question.kind !== "trueFalse") throw new Error("Expected true/false question");
  const latex = "\\begin{align}a&=b\\end{align}";
  question.prompt = {
    blocks: [
      { type: "blockMath", latex },
      {
        type: "paragraph",
        inlines: [
          { type: "inlineMath", latex },
          { type: "inlineMath", latex: "\\href{https://example.invalid/}{x}" },
          {
            type: "inlineMath",
            latex: "\\html@mathml{\\href{https://example.invalid/}{x}}{y}",
          },
          { type: "inlineMath", latex: "\\textcolor{#cc0000}{x}" },
          {
            type: "inlineMath",
            latex:
              '\\verb|<mstyle mathcolor="paperforge-unsupported-command"> style="color:paperforge-unsupported-command;"|',
          },
        ],
      },
    ],
  };
  expect(inspectAssessmentMath(quiz).warnings).toEqual([
    { questionId: question.id, message: "Invalid LaTeX in Q2, prompt, block 2, inline math 1." },
    { questionId: question.id, message: "Invalid LaTeX in Q2, prompt, block 2, inline math 2." },
    { questionId: question.id, message: "Invalid LaTeX in Q2, prompt, block 2, inline math 3." },
  ]);
  const html = printHtml(quiz, "questionPaper");
  expect(html).toContain('class="katex-display"');
  expect(html).toContain('class="error">Invalid LaTeX — \\href{https://example.invalid/}{x}');
  expect(html).not.toContain('href="https://example.invalid/"');
});

it("inspects math in every exam content field, with section and nested question labels", () => {
  const exam = sampleExam();
  const section = exam.sections[0]!;
  const group = section.items[0]!;
  if (group.kind !== "group") throw new Error("Expected top-level group");
  const [leaf, subgroup] = group.children;
  if (leaf?.kind !== "question" || subgroup?.kind !== "group")
    throw new Error("Expected the descriptive question and subgroup");
  const rubric = subgroup.children[1]!;
  if (leaf.marking.mode !== "descriptive" || rubric.marking.mode !== "criteria")
    throw new Error("Expected both marking modes");

  section.instructions = group.prompt = subgroup.prompt = leaf.prompt = invalidContent;
  leaf.marking.modelAnswer = leaf.marking.guidance = invalidContent;
  rubric.marking.modelAnswer =
    rubric.marking.criteria[1]!.description =
    rubric.marking.notes =
      invalidContent;

  const fields = [
    "Section A, instructions",
    "Section A, question 1, prompt",
    "Section A, question 1(a), prompt",
    "Section A, question 1(a), model answer",
    "Section A, question 1(a), marking guidance",
    "Section A, question 1(b), prompt",
    "Section A, question 1(b)(ii), model answer",
    "Section A, question 1(b)(ii), criterion 2",
    "Section A, question 1(b)(ii), notes",
  ];
  expect(inspectAssessmentMath(exam).warnings.map(({ message }) => message)).toEqual(
    fields.flatMap((field) =>
      [
        "block 1, inline math 2",
        "block 2",
        "block 3, list item 1, inline math 1",
        "block 4, list item 1, inline math 1",
      ].map((position) => `Invalid LaTeX in ${field}, ${position}.`),
    ),
  );
});

it.each([
  ["preview", 16 * 1024 * 1024],
  ["export/pdf", 16 * 1024],
  ["export/moodle-xml", 16 * 1024],
] as const)("bounds the JSON body for %s before validation", async (route, limit) => {
  const { request } = setup();
  const path = "/" + sampleQuiz().id + "/" + route;
  expect((await request(path, "POST", "x".repeat(limit - 2))).status).toBe(400);
  expect((await request(path, "POST", "x".repeat(limit - 1))).status).toBe(413);
});

it("previews and saves a hidden invalid answer, blocks both PDFs, then exports after repair", async () => {
  const { request, pdf } = setup();
  const exam = sampleExam();
  const leaf = exam.sections[1]!.items[0]!;
  if (leaf.kind !== "question") throw new Error("Expected leaf question");
  const original = leaf.marking.modelAnswer;
  leaf.marking.modelAnswer = invalidContent;
  const path = "/" + exam.id;
  expect((await request(path, "PUT", exam)).status).toBe(200);
  expect(await (await request(path)).json()).toEqual(exam);

  const preview = await request(path + "/preview", "POST", {
    assessment: exam,
    view: "questionPaper",
  });
  expect(preview.status).toBe(200);
  const { html } = AssessmentPreviewSchema.parse(await preview.json());
  expect(html).toContain('role="alert"');
  expect(html).toContain("Invalid LaTeX in Section B, question 1, model answer");
  expect(html).not.toContain("unknownCommand");

  for (const view of ["questionPaper", "markingScheme"]) {
    const result = await request(path + "/export/pdf", "POST", { view });
    expect(result.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await result.json()).error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Invalid LaTeX in Section B, question 1, model answer, block 1, inline math 2.",
    });
  }
  expect(pdf).not.toHaveBeenCalled();

  leaf.marking.modelAnswer = original;
  expect((await request(path, "PUT", exam)).status).toBe(200);
  expect((await request(path + "/export/pdf", "POST", { view: "questionPaper" })).status).toBe(200);
  expect(pdf).toHaveBeenCalledOnce();
});

it("blocks invalid quiz math in every field before Moodle XML even after warning acceptance", async () => {
  const { request, pdf } = setup();
  const quiz = sampleQuiz();
  const original = structuredClone(quiz);
  const [mcq, truth, blank, short] = quiz.questions;
  if (
    mcq?.kind !== "mcq" ||
    truth?.kind !== "trueFalse" ||
    blank?.kind !== "fillInBlank" ||
    short?.kind !== "shortAnswer"
  )
    throw new Error("Expected all four question types");
  const badBlock: PortableContent = {
    blocks: [
      {
        type: "blockMath",
        latex: "\\def\\link{\\href{https://example.invalid/}{x}}\\link",
      },
    ],
  };
  mcq.prompt = mcq.options[1]!.content = truth.prompt = blank.context = short.prompt = badBlock;
  blank.blankSentence.before = blank.blankSentence.after = [brokenMath];
  short.answer = { mode: "modelAnswer", modelAnswer: badBlock, guidance: badBlock };
  quiz.questions.forEach((q) => (q.explanation = badBlock));

  const base = "/" + quiz.id;
  const path = base + "/export/moodle-xml";
  expect((await request(base, "PUT", quiz)).status).toBe(200);
  const preflight = await request(path + "/preflight");
  expect(preflight.status).toBe(200);
  const { warnings } = MoodlePreflightSchema.parse(await preflight.json());
  expect(warnings.filter((warning) => warning.blocking)).toEqual(
    (
      [
        [mcq, "Q1, prompt, block 1"],
        [mcq, "Q1, option B, block 1"],
        [mcq, "Q1, explanation, block 1"],
        [truth, "Q2, prompt, block 1"],
        [truth, "Q2, explanation, block 1"],
        [blank, "Q3, context, block 1"],
        [blank, "Q3, before blank, inline math 1"],
        [blank, "Q3, after blank, inline math 1"],
        [blank, "Q3, explanation, block 1"],
        [short, "Q4, prompt, block 1"],
        [short, "Q4, model answer, block 1"],
        [short, "Q4, guidance, block 1"],
        [short, "Q4, explanation, block 1"],
      ] as const
    ).map(([q, location]) => ({
      questionId: q.id,
      message: `Invalid LaTeX in ${location}.`,
      blocking: true,
    })),
  );
  for (const [route, body] of [
    [path, { acceptWarnings: true }],
    [base + "/export/pdf", { view: "questionPaper" }],
  ] as const) {
    const result = await request(route, "POST", body);
    expect(result.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await result.json()).error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Invalid LaTeX in Q1, prompt, block 1.",
    });
  }
  expect(pdf).not.toHaveBeenCalled();

  expect((await request(base, "PUT", original)).status).toBe(200);
  expect((await request(path, "POST", { acceptWarnings: true })).status).toBe(200);
});
it("previews unsaved changes without persisting and isolates browser failures", async () => {
  const { request, pdf, repository, auth } = setup();
  const quiz = sampleQuiz();
  quiz.title = 'Bad"\r\n/filename';
  auth.asOwner(() => repository.save(quiz));
  const path = "/" + quiz.id;
  const preview = await request(path + "/preview", "POST", {
    assessment: { ...quiz, title: "Unsaved" },
    view: "markingScheme",
  });
  expect(AssessmentPreviewSchema.parse(await preview.json()).html.includes("Unsaved")).toBe(true);
  expect(auth.asOwner(() => repository.get(quiz.id))).toEqual(quiz);
  expect((await request(path + "/export/pdf", "POST", { view: "invalid" })).status).toBe(400);
  expect(pdf).not.toHaveBeenCalled();
  const download = () => request(path + "/export/pdf", "POST", { view: "questionPaper" });
  const res = await download();
  expect(res.headers.get("content-type")).toBe("application/pdf");
  expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="[\w-]+\.pdf"$/);
  expect(await res.text()).toBe("%PDF-test");
  pdf.mockRejectedValueOnce(new Error("private path"));
  const failure = await download();
  expect(failure.status).toBe(503);
  expect(ApiErrorResponseSchema.parse(await failure.json()).error.message).toContain(
    "PDF_BROWSER_PATH",
  );
});
it("places true/false choices below the prompt in the preview and PDF input", async () => {
  const { request, pdf, repository, auth } = setup();
  const quiz = sampleQuiz();
  auth.asOwner(() => repository.create(quiz));
  const path = "/" + quiz.id;
  const view = "questionPaper";
  const preview = await request(path + "/preview", "POST", { assessment: quiz, view });
  expect(preview.status).toBe(200);
  const { html } = AssessmentPreviewSchema.parse(await preview.json());
  const question = html.match(
    /<p>Every square of a real number is positive\.<\/p>.*?(?=<\/section>)/,
  );
  expect(question?.[0]).toContain("</div><p>True / False</p>");

  const download = await request(path + "/export/pdf", "POST", { view });
  expect(download.status).toBe(200);
  expect(pdf).toHaveBeenCalledExactlyOnceWith(html, ".data", undefined);
});

it("passes Chromium an environment without model credentials and preserves PATH", async () => {
  const { chromium } = await import("playwright-core");
  const stoppedAtLaunch = new Error("Stop before starting Chromium");
  const launch = vi
    .spyOn(chromium, "launchPersistentContext")
    .mockRejectedValueOnce(stoppedAtLaunch);
  const privateDir = mkdtempSync(path.join(tmpdir(), "pf-editor-launch-"));
  try {
    vi.stubEnv("PDF_BROWSER_PATH", process.execPath);
    vi.stubEnv("AI_API_KEY", "synthetic-key");
    vi.stubEnv("AI_BASE_URL", "http://127.0.0.1:19876/v1");
    vi.stubEnv("AI_MODEL", "synthetic-model");
    vi.stubEnv("GEMINI_API_KEY", "synthetic-gemini-key");
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "synthetic-credentials.json");
    vi.stubEnv("PATH", "synthetic-path");

    await expect(renderPdf("<p>Example</p>", privateDir)).rejects.toBe(stoppedAtLaunch);
    expect(launch).toHaveBeenCalledTimes(1);
    const env = launch.mock.calls[0]?.[1]?.env;
    const entries = Object.entries(env ?? {});
    expect(entries.find(([key]) => key.toUpperCase() === "PATH")?.[1]).toBe("synthetic-path");
    expect(
      entries.filter(([key]) =>
        /^AI_|^GEMINI_API_KEY$|^GOOGLE_APPLICATION_CREDENTIALS$/i.test(key),
      ),
    ).toEqual([]);
  } finally {
    launch.mockRestore();
    vi.unstubAllEnvs();
    rmdirSync(privateDir);
  }
});

it("serializes all four kinds, answers, math and metacharacters as well-formed XML", () => {
  const quiz = sampleQuiz();
  const mcq = quiz.questions[0]!;
  if (mcq.kind !== "mcq") throw Error();
  mcq.correctOptionId = mcq.correctOptionId.toUpperCase();
  mcq.options[0]!.content = {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "<& ]]>" }] }],
  };
  const xml = moodleXml(quiz);
  const doc = new DOMParser({
    onError() {
      throw Error();
    },
  }).parseFromString(xml, "application/xml");
  const questions = Array.from(doc.getElementsByTagName("question"));
  expect(questions.map((q) => q.getAttribute("type"))).toEqual([
    "multichoice",
    "truefalse",
    "cloze",
    "shortanswer",
  ]);
  expect(questions[0]!.getElementsByTagName("answer")[0]!.getAttribute("fraction")).toBe("100");
  for (const part of [
    "\\(2x+1=9\\)",
    "\\[x+0=x\\]",
    "{1:SHORTANSWER:=zero~=0}",
    "<usecase>1",
    "&amp;lt;&amp;amp;",
    "Zero squared",
  ])
    expect(xml).toContain(part);
});
it("handles literal wildcards, case-sensitive Cloze, fractional fallback and blocked policies", () => {
  const quiz = sampleQuiz();
  const blank = quiz.questions[2]!;
  if (blank.kind !== "fillInBlank") throw Error();
  blank.matchingPolicy.caseSensitive = true;
  expect(moodleXml(quiz)).toContain("SHORTANSWER_C");
  blank.marksHundredths = 125;
  blank.acceptedAnswers = ["a*b#c"];
  expect(moodleWarnings(quiz).some((w) => w.message.includes("visible blank"))).toBe(true);
  expect(moodleXml(quiz)).toContain("a\\*b#c");
  blank.matchingPolicy.trimWhitespace = false;
  expect(() => moodleXml(quiz)).toThrow();
  blank.matchingPolicy.trimWhitespace = true;
  blank.acceptedAnswers = ["bad\u0000answer"];
  expect(() => moodleXml(quiz)).toThrow();
});
it("discloses Unicode and whitespace differences for case-sensitive Cloze and exact answers", async () => {
  const { request, repository, auth } = setup();
  const quiz = sampleQuiz();
  const [, , blank, short] = quiz.questions;
  if (
    blank?.kind !== "fillInBlank" ||
    short?.kind !== "shortAnswer" ||
    short.answer.mode !== "exact"
  )
    throw new Error("Expected both literal answer formats");
  blank.matchingPolicy.caseSensitive = true;
  short.answer.acceptedAnswers = ["e\u0301"];
  auth.asOwner(() => repository.create(quiz));

  const path = "/" + quiz.id + "/export/moodle-xml";
  const { warnings } = MoodlePreflightSchema.parse(
    await (await request(path + "/preflight")).json(),
  );
  for (const question of [blank, short]) {
    expect(warnings.filter((w) => w.questionId === question.id)).toEqual([
      expect.objectContaining({
        blocking: false,
        message: expect.stringMatching(/Unicode.*nonbreaking spaces/),
      }),
    ]);
  }
  const response = await request(path, "POST", { acceptWarnings: true });
  expect(response.status).toBe(200);
  const xml = await response.text();
  expect(xml).toContain("SHORTANSWER_C");
  expect(xml).toContain("<text>e\u0301</text>");
  expect(auth.asOwner(() => repository.get(quiz.id))).toEqual(quiz);
});
it("keeps escaped literal answers and matching policies in the marking scheme only", () => {
  const quiz = sampleQuiz();
  const [, , blank, short] = quiz.questions;
  if (
    blank?.kind !== "fillInBlank" ||
    short?.kind !== "shortAnswer" ||
    short.answer.mode !== "exact"
  )
    throw new Error("Expected both literal answer formats");
  blank.acceptedAnswers = ["  fill  <blank>  "];
  short.answer.acceptedAnswers = ["  exact  & literal  "];
  short.answer.matchingPolicy.trimWhitespace = false;
  const scheme = printHtml(quiz, "markingScheme");
  const paper = printHtml(quiz, "questionPaper");
  for (const text of ["  fill  &lt;blank&gt;  ", "  exact  &amp; literal  "]) {
    expect(scheme).toContain(">" + text + "</span>");
    expect(paper).not.toContain(text.trim());
  }
  expect(scheme).toContain("ignore case, trim whitespace");
  expect(scheme).toContain("case sensitive, preserve whitespace");
});
it("retains manually graded short answers as disclosed essays", () => {
  const quiz = sampleQuiz(),
    q = quiz.questions[3]!;
  if (q.kind !== "shortAnswer") throw Error();
  q.answer = { mode: "modelAnswer", modelAnswer: q.explanation, guidance: q.prompt };
  expect(moodleWarnings(quiz).some((w) => w.message.includes("essay"))).toBe(true);
  expect(moodleXml(quiz)).toContain("<graderinfo");
});
it("requires a quiz and explicit warning review before downloading XML", async () => {
  const { request, repository, auth } = setup();
  const exam = sampleExam(),
    quiz = sampleQuiz();
  auth.asOwner(() => repository.create(exam));
  auth.asOwner(() => repository.create(quiz));
  const path = "/" + quiz.id + "/export/moodle-xml";
  expect((await request("/" + exam.id + "/export/moodle-xml", "POST", {})).status).toBe(400);
  expect(
    MoodlePreflightSchema.parse(await (await request(path + "/preflight")).json()).warnings.length,
  ).toBeGreaterThan(0);
  expect((await request(path, "POST", {})).status).toBe(400);
  const result = await request(path, "POST", { acceptWarnings: true });
  expect(result.headers.get("content-type")).toContain("application/xml");
  expect(result.headers.get("content-disposition")).toContain("moodle.xml");
  expect(await result.text()).toBe(moodleXml(quiz));
});

it("uses the saved course code for exports and the unsaved one for previews", async () => {
  const { request, pdf } = setup();
  for (const paper of [sampleExam(), sampleQuiz()]) {
    const path = "/" + paper.id;
    expect((await request(path + "?courseCode=WEB%20101", "PUT", paper)).status).toBe(200);
    for (const view of ["questionPaper", "markingScheme"]) {
      expect((await request(path + "/export/pdf", "POST", { view })).status).toBe(200);
      expect(pdf.mock.lastCall?.[0]).toContain('<div class="course">WEB 101</div>');
      const preview = await request(path + "/preview", "POST", {
        assessment: paper,
        view,
        courseCode: "WEB 202",
      });
      const { html } = AssessmentPreviewSchema.parse(await preview.json());
      expect(html).toContain('<div class="course">WEB 202</div>');
      expect(html).not.toContain("WEB 101");
    }
    expect(await (await request(path)).json()).toEqual(paper);
  }
});
