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
} from "@paperforge/shared";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { createRepositories } from "../src/infrastructure/database/repositories.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { sampleExam, sampleQuiz } from "../src/modules/editor/samples.js";
import { moodleWarnings, moodleXml } from "../src/modules/editor/moodle.js";
import { printHtml } from "../src/modules/editor/pdf.js";

const databases: DatabaseSync[] = [];
afterEach(() => {
  databases.splice(0).forEach((db) => db.close());
});
function setup(production = false) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  migrate(db);
  const repositories = createRepositories(db, () => false);
  const repository = repositories.assessments;
  const pdf = vi.fn(async (_html: string) => Buffer.from("%PDF-test"));
  const app = createApp(parseEnv({ NODE_ENV: production ? "production" : "test" }), {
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
  return { app, repository, pdf, request };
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
  const { request, repository } = setup();
  const exam = sampleExam();
  repository.create(exam);
  expect((await request("/bad")).status).toBe(400);
  expect((await request("", "GET", undefined, "external.test")).status).toBe(403);
  for (const body of [{}, sampleExam(), { ...exam, sections: [] }]) {
    expect((await request("/" + exam.id, "PUT", body)).status).toBe(400);
  }
  expect((await request("/" + exam.id, "PUT", { ...sampleQuiz(), id: exam.id })).status).toBe(409);
  expect(repository.get(exam.id)).toEqual(exam);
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
  expect(printHtml(quiz, "questionPaper").includes("Invalid LaTeX")).toBe(false);
});
it("previews unsaved changes without persisting and isolates browser failures", async () => {
  const { request, pdf, repository } = setup();
  const quiz = sampleQuiz();
  quiz.title = 'Bad"\r\n/filename';
  repository.save(quiz);
  const path = "/" + quiz.id;
  const preview = await request(path + "/preview", "POST", {
    assessment: { ...quiz, title: "Unsaved" },
    view: "markingScheme",
  });
  expect(AssessmentPreviewSchema.parse(await preview.json()).html.includes("Unsaved")).toBe(true);
  expect(repository.get(quiz.id)).toEqual(quiz);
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
it("retains manually graded short answers as disclosed essays", () => {
  const quiz = sampleQuiz(),
    q = quiz.questions[3]!;
  if (q.kind !== "shortAnswer") throw Error();
  q.answer = { mode: "modelAnswer", modelAnswer: q.explanation, guidance: q.prompt };
  expect(moodleWarnings(quiz).some((w) => w.message.includes("essay"))).toBe(true);
  expect(moodleXml(quiz)).toContain("<graderinfo");
});
it("requires a quiz and explicit warning review before downloading XML", async () => {
  const { request, repository } = setup();
  const exam = sampleExam(),
    quiz = sampleQuiz();
  repository.create(exam);
  repository.create(quiz);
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
