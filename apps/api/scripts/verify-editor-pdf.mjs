import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  ApiErrorResponseSchema,
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  AssessmentPreviewSchema,
  AssessmentPresentationProfileSchema,
  newExamProfile,
} from "@paperforge/shared";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createApp } from "../dist/app.js";
import { parseEnv } from "../dist/config/env.js";
import { migrate } from "../dist/infrastructure/database/migrations.js";
import { runAsOwner } from "../dist/infrastructure/database/ownership.js";
import { createRepositories } from "../dist/infrastructure/database/repositories.js";
import { browserPath, printHtml, renderPdf } from "../dist/modules/editor/pdf.js";
import { sampleExam, sampleQuiz } from "../dist/modules/editor/samples.js";
import { createAuthService, seedAccounts } from "../dist/services/auth.js";
import { signInVerifier, verifierAdminEnv } from "./verifier-auth.mjs";

const text = (value, marks) => ({ type: "text", text: value, ...(marks && { marks }) });
const paragraph = (...inlines) => ({ type: "paragraph", inlines });
const content = (...blocks) => ({ blocks });

function multipageExam() {
  const exam = sampleExam();
  exam.title = "Applied Mathematics Examination";
  const [section] = exam.sections;
  const [group, template] = section.items;
  const [descriptive, subgroup] = group.children;
  const [deepQuestion, rubric] = subgroup.children;
  group.children = [subgroup, descriptive];
  group.prompt = content(paragraph(text("Reservoir flow study", ["bold"])));
  subgroup.prompt = content(paragraph(text("Inlet measurements", ["italic"])));
  deepQuestion.prompt = content(
    paragraph(
      text("Calculate the inflow using "),
      { type: "inlineMath", latex: "\\text{FlowRate}=\\frac{4\\sqrt{x^2+12^2}}{5}" },
      text(" for x = 16."),
    ),
    {
      type: "blockMath",
      latex:
        "\\text{WaterBalance}=\\int_{0}^{T}\\left(q_{\\mathrm{in}}(t)-q_{\\mathrm{out}}(t)\\right)\\,dt",
    },
    { type: "unorderedList", items: [{ inlines: [text("Round to two decimal places.")] }] },
  );
  deepQuestion.marking.modelAnswer = content(
    paragraph(text("The inflow is sixteen units."), {
      type: "inlineMath",
      latex: Array(90).fill("z").join("+"),
    }),
  );
  deepQuestion.marking.guidance = content(paragraph(text("Award credit for consistent units.")));
  rubric.marking.criteria[0].description = content(
    paragraph(text("Use the measured inlet value.")),
  );
  rubric.marking.notes = content(paragraph(text("Accept an equivalent linear model.")));

  for (let i = 1; i <= 45; i++) {
    section.items.push({
      ...template,
      id: randomUUID(),
      prompt: content(
        paragraph(text(`Monitoring station ${i}`)),
        paragraph(text("Use the same time interval for both observations at this location.")),
        paragraph(text("Record the difference between the morning and evening measurements.")),
        paragraph(text("Explain how this change affects the daily estimate for the reservoir.")),
        paragraph(
          text("Compare your result with the previous estimate and identify one source of error."),
        ),
        paragraph(text("State the assumptions and show each step of your calculation.")),
      ),
    });
  }
  exam.presentationProfile = AssessmentPresentationProfileSchema.parse({
    paperStyle: "formal-examination",
    includeCoverPage: true,
    languageMode: "bilingual-en-ms",
    confidentialityLabel: "SULIT",
    markNotation: "fraction-total",
    numberingStyle: "academic-nested",
    runningChrome: {
      pageNumberStyle: "dashed",
      showContinuationMarker: true,
      showCoverPageCount: true,
    },
    headerMeta: {
      institution: "North Valley University",
      facultyOrSchool: "School of Mathematical Sciences",
      academicSession: "Academic Session 2026/2027",
      courseCode: "MAT 302",
      courseTitle: "Calculus and Modelling",
      durationLabel: "3 hours",
      secondaryDurationLabel: "3 jam",
      runningCode: "MAT 302 / A",
      instructions: [
        "Answer all questions in Section A and one question in Section B.",
        "Show your working and state any assumptions you make.",
      ],
      secondaryInstructions: [
        "Jawab semua soalan dalam Bahagian A dan satu soalan dalam Bahagian B.",
        "Tunjukkan jalan kerja anda dan nyatakan sebarang andaian yang dibuat.",
      ],
    },
  });
  return exam;
}

function inspectPage(items, width, height, i, pageCount, label, view) {
  const name = label + " " + view + " page " + i;
  const header = [],
    footer = [],
    tokens = [];
  for (const { str, transform, width: w, height: h } of items) {
    const [, , , , x, y] = transform;
    assert.ok(
      x >= -1 && x + w <= width + 1 && y >= 0 && y + h <= height + 1,
      name + " out of bounds: " + str,
    );
    if (y > height - 49) header.push(str);
    if (y < 53) footer.push(str);
    if (/^(?:\[\d+\]|\(\d+ marks?\)|\(\d+\/100\))$/.test(str)) {
      const criterion =
        view === "markingScheme" &&
        label !== "objective" &&
        ["[1]", "(1 mark)", "(1/100)"].includes(str);
      const right = width - ((criterion ? 21 : 18) * 72) / 25.4;
      assert.ok(Math.abs(x + w - right) < 2, name + " misaligned mark: " + str + " at " + (x + w));
      tokens.push(str);
    }
  }
  const formal = label === "formal";
  const number = formal ? "- " + i + " -" : String(i);
  const code = formal ? "MAT 302 / A" : label === "mixed" ? "CAL 101" : null;
  assert.deepEqual(
    header,
    i === 1 ? [] : [formal ? "SULIT" : null, number, code].filter(Boolean),
    name + " running header",
  );
  const marker = formal && i > 1 && i < pageCount ? "..." + (i + 1) + "/-" : null;
  assert.deepEqual(
    footer.sort(),
    i === 1
      ? []
      : [view === "markingScheme" ? "Marking scheme" : null, marker, formal ? "SULIT" : null]
          .filter(Boolean)
          .sort(),
    name + " footer",
  );
  assert.ok(items.length > header.length + footer.length, name + " has no body text");
  return tokens.length;
}

// Sample a continuous span across the right side, clear of the number column.
async function horizontalRules(page) {
  const viewport = page.getViewport({ scale: 2 });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext("2d");
  await page.render({ canvasContext: ctx, viewport }).promise;
  const { data } = ctx.getImageData(400, 0, 640, canvas.height);
  const rules = [];
  let inRule = false;
  for (let y = 0; y < canvas.height; y++) {
    let solid = true;
    for (let x = 0; x < 640; x++)
      if (data[4 * (640 * y + x)] > 245) {
        solid = false;
        break;
      }
    if (solid && !inRule) rules.push(y / 2);
    inRule = solid;
  }
  return rules;
}

async function verifyLongQuiz(privateDir) {
  const quiz = sampleQuiz();
  quiz.presentationProfile = AssessmentPresentationProfileSchema.parse({ writeInSpace: "ruled" });
  const longPrompt = content(
    ...Array.from({ length: 80 }, (_, i) => paragraph(text("Observation " + (i + 1)))),
  );
  quiz.questions = Array.from({ length: 100 }, (_, i) =>
    i === 99
      ? { ...quiz.questions[3], id: randomUUID(), prompt: longPrompt, marksHundredths: 1000 }
      : { ...quiz.questions[1], id: randomUUID() },
  );
  const bytes = await renderPdf(printHtml(quiz, "questionPaper"), privateDir);
  const task = getDocument({ data: new Uint8Array(bytes) });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const items = (await page.getTextContent()).items.filter(
        (t) => t.str.trim() && t.transform[5] < 790,
      );
      assert.ok(items.length, "Blank quiz page " + i);
      pages.push(items.map((t) => t.str).join(" "));
    }
    const text = pages.join(" ");
    assert.match(text, /\bQ100\b/);
    assert.equal(text.match(/Observation \d+/g)?.length, 80);
    assert.match(pages.at(-1), /Observation 80/);
    assert.equal((await horizontalRules(await pdf.getPage(pdf.numPages))).length, 12);
    console.log("Q100, oversized stem and 12 ruled lines verified");
  } finally {
    await task.destroy();
  }
}

// PDF.js adds spaces where it finds gaps between runs.
const spaceless = (runs) => runs.join("").replace(/\s+/g, "");

// The default export of a paper that has a course code and prompts with inline code.
async function verifyHandOut(exportPdf) {
  const exam = sampleExam();
  exam.title = "Introduction to Web Pages";
  exam.presentationProfile = newExamProfile();
  const [first, second] = exam.sections;
  const template = first.items[1];
  const question = (prompt) => ({ ...template, id: randomUUID(), prompt });
  // Each tag moves one character at a time across the end of a line. Browsers can break both.
  const tags = ["</button>", "<br />"];
  const positions = 90;
  first.items = tags.flatMap((tag) =>
    Array.from({ length: positions }, (_, i) =>
      question(content(paragraph(text("x".repeat(i + 1) + " `" + tag + "`")))),
    ),
  );
  const count = first.items.length;
  second.items = [
    question(content(paragraph(text('Say "why" `<a title="it\'s">` isn\'t closed.')))),
    question(content(paragraph(text("Name "), text("`<b>", ["bold"]), text("`. One ` stays.")))),
  ];
  const quiz = sampleQuiz();
  quiz.title = "HTML quick check";
  quiz.questions[2].blankSentence = {
    before: [text("Complete `<a ")],
    after: [text('="help.html">`')],
  };
  quiz.questions[3].prompt = content(paragraph(text("Explain `</button>`.")));

  for (const draft of [exam, quiz])
    for (const view of ["questionPaper", "markingScheme"]) {
      const name = "hand-out " + draft.kind + " " + view;
      const task = getDocument({ data: await exportPdf(draft, view), useSystemFonts: true });
      try {
        const pdf = await task.promise;
        const pages = [];
        const code = [];
        for (let i = 1; i <= pdf.numPages; i++) {
          const { items, styles } = await (await pdf.getPage(i)).getTextContent();
          pages.push(items.map((t) => t.str).join(" "));
          for (const { str, fontName, hasEOL } of items)
            if (styles[fontName].fontFamily === "monospace") code.push(str, hasEOL ? "\n" : "");
        }
        const all = pages.join(" ").replace(/\s+/g, " ");
        assert.match(pages[0], /WEB 101/, name + " has no course code");
        for (const page of pages.slice(1)) assert.match(page, /WEB 101/, name + " running code");
        if (draft === quiz) {
          assert.doesNotMatch(all, /`/, name + " shows backticks");
          assert.equal(spaceless(code), '<a________="help.html"></button>', name);
        } else {
          for (const tag of tags)
            assert.equal(code.join("").split(tag).length - 1, positions, name + " splits " + tag);
          assert.match(spaceless(code), /<br\/><atitle="it's"><b>$/, name);
          assert.ok(all.includes('<a title="it\'s">'), name + " loses the space in a tag");
          assert.equal(all.match(/`/g)?.length, 1, name + " must keep only the unmatched backtick");
          assert.ok(all.includes('Say "why"') && all.includes("isn't closed"), name + " quotes");
          // Section B continues after the last question in Section A.
          assert.match(all, new RegExp(`Section B.* ${count + 1} Say .* ${count + 2} Name`), name);
        }
      } finally {
        await task.destroy();
      }
      console.log(name, "course code, inline code and numbering verified");
    }
}

async function verifyCodeBlocks(exportPdf) {
  const exam = sampleExam();
  const [section] = exam.sections;
  const question = section.items[1];
  exam.sections = [section];
  section.items = [question];
  const block = (text) => ({ type: "codeBlock", text });
  const tag = '<input name="email" required>';
  const rows = Array.from(
    { length: 115 },
    (_, i) => "line" + String(i).padStart(3, "0") + " " + "x".repeat(i % 70) + " " + tag,
  );
  question.prompt = content(
    block("start\n\tindent\n\nend\n<a\tb>\n <a\tb>"),
    block(rows.join("\n")),
    block("Z".repeat(850) + " lastToken"),
  );
  question.marking.modelAnswer = content(block('AnswerStart\n\t<x a="&">\n\n</x> ]]>\nAnswerEnd'));
  question.marking.guidance = content(block("AwardCredit\n\treturn 'ok';"));
  for (const view of ["questionPaper", "markingScheme"]) {
    const task = getDocument({ data: await exportPdf(exam, view), useSystemFonts: true });
    try {
      const pdf = await task.promise;
      const pages = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n);
        const items = (await page.getTextContent()).items.filter((i) => i.str?.trim());
        for (const i of items) {
          assert.ok(i.transform[4] + i.width <= 548, "Code crossed the right margin on page " + n);
        }
        const start = items.find((i) => i.str === "start");
        if (start) {
          const indent = items.find((i) => i.str.trim() === "indent");
          const end = items.find((i) => i.str.trim() === "end");
          assert.ok(indent && end, "Short code block split across pages");
          const column = start.width / start.str.length;
          // PDF.js can group the attribute with the tag, so measure its right edge.
          const attributes = items.filter((i) => i.str.endsWith("b>"));
          assert.equal(attributes.length, 2);
          for (const attribute of attributes) {
            const right = attribute.transform[4] + attribute.width;
            assert.ok(Math.abs(right - start.transform[4] - 6 * column) < 1, "Tab inside a tag");
          }
          assert.ok(
            Math.abs(indent.transform[4] - start.transform[4] - 4 * column) < 1,
            "Four-column tab",
          );
          assert.ok(
            indent.transform[5] - end.transform[5] >
              1.8 * (start.transform[5] - indent.transform[5]),
            "Blank line",
          );
        }
        const lines = new Map();
        for (const i of items) {
          const y = Math.round(i.transform[5]);
          lines.set(y, (lines.get(y) ?? "") + i.str);
        }
        const text = [...lines.values()].join("\n");
        const count = text.match(/line\d{3}/g)?.length ?? 0;
        assert.notEqual(count, 1, "Isolated code line on page " + n);
        pages.push(text);
      }
      assert.ok(pages.some((page) => /start[\s\S]*indent[\s\S]*end/.test(page)));
      const all = pages.join("\n");
      assert.equal(all.match(/line\d{3}/g)?.length, rows.length);
      assert.equal(all.match(/<input *name="email" *required>/g)?.length, rows.length);
      assert.ok(spaceless(pages).includes("Z".repeat(850) + "lastToken"));
      assert.equal(all.includes("AwardCredit"), view === "markingScheme");
      if (view === "markingScheme") {
        assert.ok(
          pages.some((page) => spaceless([page]).includes('AnswerStart<xa="&"></x>]]>AnswerEnd')),
        );
        assert.ok(all.includes("'ok'"));
      }
      console.log(view, "verified multiline code across", pdf.numPages, "pages");
    } finally {
      await task.destroy();
    }
  }
}

const privateDir = mkdtempSync(join(tmpdir(), "paperforge-editor-pdf-"));
const db = new DatabaseSync(":memory:");
// A failed Playwright launch can reject before its process has closed the
// profile. Observe only browser children using this verifier's private tree.
const spawning = channel("tracing:child_process.spawn:start");
const browsers = new Set();
function trackBrowser({ process: child }) {
  if (!child.spawnargs.some((arg) => arg.startsWith("--user-data-dir=" + privateDir + sep))) return;
  const closed = new Promise((resolve) => child.once("close", resolve));
  browsers.add(closed);
  void closed.then(() => browsers.delete(closed));
}
spawning.subscribe(trackBrowser);
try {
  migrate(db);
  const repositories = createRepositories(db, () => false);
  const repository = repositories.assessments;
  const env = parseEnv({ NODE_ENV: "test", ...verifierAdminEnv });
  const ownerId = await seedAccounts(env, repositories);
  const app = createApp(env, {
    assessments: {
      repository,
      privateDir,
      async pdf(html, directory, withCount) {
        try {
          return await renderPdf(html, directory, withCount);
        } catch (error) {
          const summary =
            error instanceof Error
              ? `${error.name}: ${error.message}`
              : "NonError: PDF render rejected";
          console.error(
            `PDF render error: ${stripVTControlCharacters(summary)
              .split(/[\r\n\u2028\u2029]/, 1)[0]
              .slice(0, 300)}`,
          );
          throw error;
        }
      },
    },
    auth: createAuthService(repositories),
  });
  const host = env.HOST + ":" + env.PORT;
  const signedRequest = await signInVerifier(app.request.bind(app), `http://${host}`);
  const request = (id, route, body, method = "POST") =>
    signedRequest(`http://${host}/api/v1/assessments/${id}${route}`, {
      method,
      headers: {
        Host: host,
        Origin: `http://${host}`,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
      },
      body: JSON.stringify(body),
    });

  const exam = sampleExam();
  const quiz = sampleQuiz();
  const multipage = multipageExam();
  const mixed = sampleExam();
  mixed.title = "Calculus Skills Test";
  mixed.presentationProfile = AssessmentPresentationProfileSchema.parse({
    paperStyle: "mixed-test",
    writeInSpace: "ruled",
    markNotation: "parentheses-marks",
    runningChrome: { showContinuationMarker: true },
    headerMeta: {
      courseCode: "CAL 101",
      durationLabel: "45 minutes",
      instructions: ["Write your answers in the spaces provided."],
    },
  });
  quiz.presentationProfile = AssessmentPresentationProfileSchema.parse({
    paperStyle: "objective-test",
    writeInSpace: "compact",
    languageMode: "bilingual-en-ms",
    headerMeta: { courseTitle: "Elementary Algebra", durationLabel: "15 minutes" },
  });
  const cases = [
    {
      draft: exam,
      label: "standard",
      marks: 8,
      paper: ["Section A", "Differentiate the function", "Answer 1 of 2 questions"],
      scheme: ["Model answer", "Apply the power rule", "Use the correct gradient"],
      minPages: 1,
    },
    {
      draft: mixed,
      label: "mixed",
      marks: 8,
      minPages: 2,
      paper: ["Differentiate the function", "CAL 101"],
      scheme: ["Apply the power rule", "Use the correct gradient"],
    },
    {
      draft: quiz,
      label: "objective",
      marks: 4,
      paper: ["Solve", "Every square of a real number is positive", "The additive identity"],
      scheme: ["Zero squared is zero", "zero or 0"],
      minPages: 1,
    },
    {
      draft: multipage,
      label: "formal",
      marks: 51,
      paper: [
        "Section A",
        "Section B",
        "Answer 1 of 2 questions",
        "(a)",
        "(i)",
        "Calculate the inflow",
        "FlowRate",
        "WaterBalance",
        "Round to two decimal places",
        "Monitoring station 45",
      ],
      scheme: [
        "Model answer",
        "The inflow is sixteen units",
        "Award credit for consistent units",
        "Use the measured inlet value",
        "Accept an equivalent linear model",
      ],
      minPages: 10,
    },
  ];

  console.log("PDF browser:", browserPath());
  for (const { draft, label, paper, scheme, minPages, marks } of cases) {
    runAsOwner(ownerId, () => repository.create(draft));
    for (const view of ["questionPaper", "markingScheme"]) {
      const start = performance.now();
      const response = await request(draft.id, "/export/pdf", { view });
      const elapsed = Math.round(performance.now() - start);
      const name = `${label} ${view}`;
      if (response.status !== 200)
        assert.fail(`${name} returned ${response.status}: ${await response.text()}`);
      assert.equal(response.headers.get("content-type"), "application/pdf");
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.toString("ascii", 0, 5), "%PDF-");
      const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
      try {
        const pdf = await task.promise;
        assert.ok(pdf.numPages >= minPages, `${name} must have at least ${minPages} A4 pages`);
        if (draft === mixed) assert.equal(pdf.numPages, 2, name);
        let markCount = 0;
        const pages = [];
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const [, , width, height] = page.view;
          assert.ok(
            Math.abs(width - 595) < 1 && Math.abs(height - 842) < 1,
            `${name} page ${i} measures ${width} by ${height} pt`,
          );
          const items = (await page.getTextContent()).items.filter((t) => t.str.trim());
          markCount += inspectPage(items, width, height, i, pdf.numPages, label, view);
          const pageText = items.map((t) => t.str).join(" ");
          assert.ok(pageText.trim(), `${name} page ${i} has no text`);
          if (draft === mixed && view === "questionPaper") {
            const rules = await horizontalRules(page);
            if (i === 1) assert.ok(rules[0] > 57 && rules[0] < 62, "Missing or clipped top rule");
            const stems = items.filter((t) => t.str === "(2 marks)");
            const start = i === 1 ? height - stems[0].transform[5] : 0;
            assert.equal(
              rules.filter((y) => y > start).length,
              4 * stems.length,
              "Detached ruled lines on page " + i,
            );
          }
          pages.push(pageText);
        }
        const extracted = pages.join(" ").replace(/\s+/g, " ");
        const criteria = view === "markingScheme" && draft !== quiz ? 2 : 0;
        const summary = draft === exam ? 1 : 0;
        assert.equal(markCount, marks + criteria + summary, name + " missing or split marks");
        assert.doesNotMatch(extracted, /Page count is added when you export/);
        if (view === "questionPaper") {
          assert.doesNotMatch(
            extracted,
            /Model answer|Award one mark|Include the integration constant|ignore case/,
          );
          if (draft === mixed || draft === quiz) assert.match(pages[0], /Name.*Student ID/);
        }
        if (draft === multipage) {
          const cover = pages[0].replace(/\s+/g, " ");
          assert.doesNotMatch(cover, /Reservoir flow study/);
          if (view === "questionPaper") {
            assert.equal(
              Number(cover.match(/consists of [A-Z -]+ \((\d+)\) pages/)?.[1]),
              pdf.numPages,
            );
            assert.equal(
              Number(cover.match(/mengandungi [A-Z ]+ \((\d+)\) muka surat/)?.[1]),
              pdf.numPages,
            );
          } else {
            assert.doesNotMatch(cover, /Please ensure|Sila pastikan|Instructions/);
            assert.equal(extracted.match(/z/g)?.length, 90, "Clipped inline model answer");
          }
        }
        for (const phrase of [draft.title, ...paper])
          assert.ok(extracted.includes(phrase), `${name} is missing ${phrase}`);
        for (const phrase of scheme)
          assert.equal(extracted.includes(phrase), view === "markingScheme", `${name}: ${phrase}`);
        if (draft === multipage)
          assert.match(
            extracted,
            /\b1\. Reservoir flow study .*\(a\) Inlet measurements .*\(i\) Calculate the inflow/,
            `${name} has incorrect nesting in the extracted text`,
          );
        assert.doesNotMatch(extracted, /Invalid LaTeX|katex-error|\bundefined\b/);
        console.log(name, "%PDF-", bytes.length, "bytes", pdf.numPages, "A4 pages", elapsed, "ms");
      } finally {
        await task.destroy();
      }
    }
  }

  await verifyLongQuiz(privateDir);
  const exportPdf = async (draft, view) => {
    runAsOwner(
      ownerId,
      () => repository.get(draft.id) ?? repository.create(draft, { courseCode: "WEB 101" }),
    );
    const response = await request(draft.id, "/export/pdf", { view });
    if (response.status !== 200) assert.fail(await response.text());
    return new Uint8Array(await response.arrayBuffer());
  };
  await verifyCodeBlocks(exportPdf);
  await verifyHandOut(exportPdf);
  const invalid = structuredClone(quiz);
  invalid.questions[0].explanation = {
    blocks: [{ type: "blockMath", latex: "\\invalidVerifierCommand{" }],
  };
  const save = await request(invalid.id, "", invalid, "PUT");
  assert.equal(save.status, 200);
  const rejected = await request(invalid.id, "/export/pdf", { view: "questionPaper" });
  assert.equal(rejected.status, 400);
  const { error } = ApiErrorResponseSchema.parse(await rejected.json());
  assert.equal(error.code, "VALIDATION_ERROR");
  assert.match(error.message, /Invalid LaTeX in Q1, explanation/);
  const preview = await request(invalid.id, "/preview", {
    assessment: invalid,
    view: "questionPaper",
  });
  assert.equal(preview.status, 200);
  const { html } = AssessmentPreviewSchema.parse(await preview.json());
  assert.match(html, /role="alert".*Invalid LaTeX in Q1, explanation/s);
  console.log("Invalid hidden LaTeX: PDF 400 VALIDATION_ERROR, preview 200 with location warning");
} finally {
  spawning.unsubscribe(trackBrowser);
  db.close();
  if (browsers.size) {
    let timer;
    try {
      await Promise.race([
        Promise.all(browsers),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("PDF browser failed to close")), 15_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  rmSync(privateDir, { recursive: true, force: true });
}
