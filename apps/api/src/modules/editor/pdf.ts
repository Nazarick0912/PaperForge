import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assessmentMarks,
  calculateExamAssessmentMarks,
  formatMarkUnits,
  letters,
  questionLabel,
  type Assessment,
  type ExamQuestionItem,
  type PdfExportRequest,
  type QuizQuestion,
} from "@paperforge/shared";
import { z } from "zod";
import { isSensitiveCredentialEnvKey } from "../../config/env.js";
import { contentRenderer, escapeText } from "./content.js";
import { inspectAssessmentMath } from "./math.js";

let css: string | undefined;
function mathCss() {
  if (css) return css;
  const dir = path.dirname(fileURLToPath(import.meta.resolve("katex")));
  css = readFileSync(path.join(dir, "katex.min.css"), "utf8").replace(
    /src:url\((fonts\/[\w-]+\.woff2)\)[^}]+/g,
    (_, file: string) =>
      "src:url(data:font/woff2;base64," +
      readFileSync(path.join(dir, file)).toString("base64") +
      ') format("woff2")',
  );
  return css;
}

function marks(units: number) {
  return '<b class="marks">[' + formatMarkUnits(units) + "]</b>";
}
function quizItem(
  q: QuizQuestion,
  i: number,
  answers: boolean,
  { inline, render }: ReturnType<typeof contentRenderer>,
) {
  const prompt =
    q.kind === "fillInBlank"
      ? render(q.context) +
        "<p>" +
        inline(q.blankSentence.before) +
        " ________ " +
        inline(q.blankSentence.after) +
        "</p>"
      : render(q.prompt);
  let choices = "",
    key = "";
  switch (q.kind) {
    case "mcq":
      choices =
        '<ol type="A">' +
        q.options.map((o) => "<li>" + render(o.content) + "</li>").join("") +
        "</ol>";
      key = letters(
        q.options.findIndex((o) => o.id.toLowerCase() === q.correctOptionId.toLowerCase()),
      );
      break;
    case "trueFalse":
      choices = "<p>True / False</p>";
      key = q.correctAnswer ? "True" : "False";
      break;
    case "shortAnswer":
    case "fillInBlank": {
      const a = q.kind === "fillInBlank" ? q : q.answer;
      key =
        "acceptedAnswers" in a
          ? a.acceptedAnswers
              .map((answer) => '<span class="literal-answer">' + escapeText(answer) + "</span>")
              .join(" or ") +
            " (" +
            (a.matchingPolicy.caseSensitive ? "case sensitive" : "ignore case") +
            ", " +
            (a.matchingPolicy.trimWhitespace ? "trim whitespace" : "preserve whitespace") +
            ")"
          : render(a.modelAnswer) + render(a.guidance);
      break;
    }
  }
  return (
    "<section>" +
    marks(q.marksHundredths) +
    '<b class="question-number">Q' +
    (i + 1) +
    "</b>" +
    prompt +
    choices +
    (answers ? "<aside><b>Answer</b> " + key + render(q.explanation) + "</aside>" : "") +
    "</section>"
  );
}

export function printHtml(
  a: Assessment,
  view: PdfExportRequest["view"],
  math = inspectAssessmentMath(a),
) {
  const answers = view === "markingScheme";
  const renderer = contentRenderer(math.html);
  const { render } = renderer;
  let body: string;
  if (a.kind === "quiz")
    body = a.questions.map((q, i) => quizItem(q, i, answers, renderer)).join("");
  else {
    const summary = calculateExamAssessmentMarks(a);
    const totals = new Map(summary.nodes.map((n) => [n.nodeId, n.marksHundredths]));
    function item(q: ExamQuestionItem, i: number, depth: number): string {
      const heading =
        marks(totals.get(q.id)!) +
        '<b class="question-number">' +
        questionLabel(i, depth) +
        "</b>" +
        render(q.prompt);
      if (q.kind === "group")
        return (
          '<div class="group"><header>' +
          heading +
          '</header><div class="nested">' +
          q.children.map((c, j) => item(c, j, depth + 1)).join("") +
          "</div></div>"
        );
      const m = q.marking;
      const answer = answers
        ? '<aside><b class="answer-label">Model answer</b>' +
          render(m.modelAnswer) +
          (m.mode === "descriptive"
            ? render(m.guidance)
            : m.criteria
                .map(
                  (c) =>
                    '<div class="criterion"><div>' +
                    render(c.description) +
                    "</div>" +
                    marks(c.marksHundredths) +
                    "</div>",
                )
                .join("") + render(m.notes)) +
          "</aside>"
        : "";
      return "<section>" + heading + answer + "</section>";
    }
    body = a.sections
      .map((s, i) => {
        const label = "Section " + letters(i);
        const repeatsLabel =
          s.title.replace(/\s+/g, "").toLowerCase() === label.replace(" ", "").toLowerCase();
        return (
          "<header><h2>" +
          label +
          (repeatsLabel ? "" : " · " + escapeText(s.title)) +
          "</h2>" +
          (s.answeringPolicy.mode === "all"
            ? "Answer all questions."
            : "Answer " +
              s.answeringPolicy.requiredCount +
              " of " +
              s.items.length +
              " questions.") +
          render(s.instructions) +
          "</header>" +
          s.items.map((q, j) => item(q, j, 0)).join("")
        );
      })
      .join("");
  }
  const warnings = math.warnings.length
    ? '<div class="error" role="alert"><b>Fix these expressions before exporting.</b><ul>' +
      math.warnings.map(({ message }) => "<li>" + escapeText(message) + "</li>").join("") +
      "</ul></div>"
    : "";
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; font-src data:"><style>' +
    mathCss() +
    "@page{size:210mm 297mm;margin:18mm}*{box-sizing:border-box}body{margin:0;color:#172235;font:12pt/1.45 Georgia,serif;overflow-wrap:anywhere}h1{font-size:21pt;margin:3mm 0;border-bottom:2px solid;padding-bottom:4mm}h2{font-size:15pt;margin:4mm 0 1mm}p,li{margin:1mm 0;white-space:pre-wrap}header{break-after:avoid}section,header{padding:2mm 0;break-inside:avoid}.question-number+p,.answer-label+p{display:inline;margin-left:2mm}.marks{float:right;margin-left:4mm}.nested{margin-left:7mm}aside{margin:3mm 0;padding:3mm;border-left:2px solid #718096;background:#f6f8fb}.error{color:#be123c}.katex-display{white-space:normal}" +
    ".criterion{display:flex;justify-content:space-between;align-items:baseline;break-inside:avoid}.criterion>div{min-width:0}.criterion>.marks{float:none;white-space:nowrap}" +
    ".literal-answer{white-space:break-spaces}" +
    "@media screen{html{background:#e2e8f0}body{width:min(100%,210mm);min-height:297mm;margin:0 auto;padding:18mm;background:white}@supports(zoom:calc(1px / 1px)){body{width:210mm;zoom:min(1,calc((100vw - 24px) / 210mm))}}}" +
    "</style><body><header>" +
    marks(assessmentMarks(a)) +
    (answers ? "MARKING SCHEME" : "QUESTION PAPER") +
    " · Total marks<h1>" +
    escapeText(a.title) +
    "</h1></header>" +
    warnings +
    body +
    "</body></html>"
  );
}

export function browserPath(configured = process.env.PDF_BROWSER_PATH) {
  const custom = z.string().trim().min(1).refine(path.isAbsolute).optional().parse(configured);
  const candidates = custom
    ? [custom]
    : process.platform === "win32"
      ? [
          process.env.ProgramFiles,
          process.env["ProgramFiles(x86)"],
          process.env.LOCALAPPDATA,
        ].flatMap((root) =>
          root
            ? [
                path.join(root, "Google/Chrome/Application/chrome.exe"),
                path.join(root, "Microsoft/Edge/Application/msedge.exe"),
              ]
            : [],
        )
      : [
          // Ubuntu may ship Chromium as a Snap launcher. Prefer an installed Chrome executable.
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/microsoft-edge",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/snap/bin/chromium",
        ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("No installed Chromium browser");
  return found;
}

export async function renderPdf(html: string, privateDir: string) {
  const executablePath = browserPath();
  const { chromium } = await import("playwright-core");
  const work = mkdtempSync(path.join(privateDir, "editor-"));
  try {
    const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
      executablePath,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !isSensitiveCredentialEnvKey(key)),
      ),
      artifactsDir: work,
      downloadsPath: work,
      headless: true,
      offline: true,
      javaScriptEnabled: false,
      // A cold Chrome start on Windows can exceed 15 s. Allow 45 s within the web client's 60 s export timeout.
      timeout: 45000,
    });
    try {
      const page = await context.newPage();
      await page.emulateMedia({ media: "print" });
      await page.setContent(html, { waitUntil: "load" });
      await page.evaluate("document.fonts.ready");
      return await page.pdf({ format: "A4", preferCSSPageSize: true, printBackground: true });
    } finally {
      await context.close();
    }
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 4 });
  }
}
