import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  ApiErrorResponseSchema,
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  AssessmentPreviewSchema,
} from "@paperforge/shared";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createApp } from "../dist/app.js";
import { parseEnv } from "../dist/config/env.js";
import { migrate } from "../dist/infrastructure/database/migrations.js";
import { runAsOwner } from "../dist/infrastructure/database/ownership.js";
import { createRepositories } from "../dist/infrastructure/database/repositories.js";
import { openPrivateStorage } from "../dist/infrastructure/storage/index.js";
import { resolveRepoRoot } from "../dist/middleware/frontend.js";
import { browserPath, renderPdf } from "../dist/modules/editor/pdf.js";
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
  deepQuestion.marking.modelAnswer = content(paragraph(text("The inflow is sixteen units.")));
  deepQuestion.marking.guidance = content(paragraph(text("Award credit for consistent units.")));
  rubric.marking.criteria[0].description = content(
    paragraph(text("Use the measured inlet value.")),
  );
  rubric.marking.notes = content(paragraph(text("Accept an equivalent linear model.")));

  for (let i = 1; i <= 12; i++) {
    section.items.push({
      ...template,
      id: randomUUID(),
      prompt: content(
        paragraph(text(`Monitoring station ${i}`)),
        paragraph(text("Record the difference between the morning and evening measurements.")),
        paragraph(text("Explain how this change affects the daily estimate for the reservoir.")),
        paragraph(text("State the assumptions and show each step of your calculation.")),
      ),
    });
  }
  return exam;
}

const db = new DatabaseSync(":memory:");
try {
  migrate(db);
  const repositories = createRepositories(db, () => false);
  const repository = repositories.assessments;
  const privateDir = dirname(openPrivateStorage(resolveRepoRoot()).databasePath);
  const env = parseEnv({ NODE_ENV: "test", ...verifierAdminEnv });
  const ownerId = await seedAccounts(env, repositories);
  const app = createApp(env, {
    assessments: {
      repository,
      privateDir,
      async pdf(html, directory) {
        try {
          return await renderPdf(html, directory);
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
  const cases = [
    {
      draft: exam,
      label: "sampleExam",
      paper: ["Section A", "Differentiate the function", "Answer 1 of 2 questions"],
      scheme: ["Model answer", "Apply the power rule", "Use the correct gradient"],
      minPages: 1,
    },
    {
      draft: quiz,
      label: "sampleQuiz",
      paper: ["Solve", "Every square of a real number is positive", "The additive identity"],
      scheme: ["Zero squared is zero", "zero or 0"],
      minPages: 1,
    },
    {
      draft: multipage,
      label: "multipageExam",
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
        "Monitoring station 12",
      ],
      scheme: [
        "Model answer",
        "The inflow is sixteen units",
        "Award credit for consistent units",
        "Use the measured inlet value",
        "Accept an equivalent linear model",
      ],
      minPages: 2,
    },
  ];

  console.log("PDF browser:", browserPath());
  for (const { draft, label, paper, scheme, minPages } of cases) {
    runAsOwner(ownerId, () => repository.create(draft));
    for (const view of ["questionPaper", "markingScheme"]) {
      const response = await request(draft.id, "/export/pdf", { view });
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
        const pages = [];
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const [, , width, height] = page.view;
          assert.ok(
            Math.abs(width - 595) < 1 && Math.abs(height - 842) < 1,
            `${name} page ${i} measures ${width} by ${height} pt`,
          );
          const pageText = (await page.getTextContent()).items.map((item) => item.str).join(" ");
          assert.ok(pageText.trim(), `${name} page ${i} has no text`);
          pages.push(pageText);
        }
        const extracted = pages.join(" ").replace(/\s+/g, " ");
        for (const phrase of [draft.title, ...paper])
          assert.ok(extracted.includes(phrase), `${name} is missing ${phrase}`);
        for (const phrase of scheme)
          assert.equal(extracted.includes(phrase), view === "markingScheme", `${name}: ${phrase}`);
        if (draft === multipage)
          assert.match(
            extracted,
            /\b1 Reservoir flow study .*\(a\) Inlet measurements .*\(i\) Calculate the inflow/,
            `${name} has incorrect nesting in the extracted text`,
          );
        assert.doesNotMatch(extracted, /Invalid LaTeX|katex-error|\bundefined\b/);
        console.log(name, "%PDF-", bytes.length, "bytes", pdf.numPages, "A4 pages");
      } finally {
        await task.destroy();
      }
    }
  }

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
  db.close();
}
