import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  calculateExamAssessmentMarks,
  letters,
  sectionStarts,
  type Assessment,
  type ExamQuestionItem,
  type PdfExportRequest,
  type QuizQuestion,
} from "@paperforge/shared";
import { z } from "zod";
import { isSensitiveCredentialEnvKey } from "../../config/env.js";
import { contentRenderer, escapeText } from "./content.js";
import { inspectAssessmentMath } from "./math.js";

import { printProfile, statesAnswerRule, type PrintProfile } from "./print-profile.js";
import { pageStyle, printStyle } from "./print-style.js";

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

function row(label: string, prompt: string, marks: string) {
  return `<div class="row"><div><b class="question-number">${label}</b>${prompt}</div>${marks}</div>`;
}

function quizItem(
  q: QuizQuestion,
  i: number,
  profile: PrintProfile,
  { render, sentence }: ReturnType<typeof contentRenderer>,
) {
  const prompt =
    q.kind === "fillInBlank"
      ? render(q.context) + sentence(q.blankSentence, (code) => (code ? "________" : " ________ "))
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
      choices = "<p>" + profile.label("trueFalse") + "</p>";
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
  const answer = profile.answers
    ? "<aside><b>Answer</b> " + key + render(q.explanation) + "</aside>"
    : "";
  const space = q.kind === "shortAnswer" ? profile.space(q.marksHundredths) : "";
  return `<section><div class="stem">${row(profile.number(i), prompt, profile.marks(q.marksHundredths))}${choices}</div>${answer}${space}</section>`;
}

// Code longer than a printed line. An unbreakable box could also be cut at the end of a page.
const longCode = 72;

// Keep a tag (including its attributes) or a word together when it fits.
function printCodeBlock(text: string) {
  const lines = text.split("\n").map((line) => {
    const tokens = line.match(/<[^<>\n\t]*>|[^\s<]+|<|\s+/g) ?? [];
    const html = tokens
      .map((token) => {
        const escaped = escapeText(token);
        return !token.trim() ? escaped : "<span>" + escaped + "</span>";
      })
      .join("");
    return "<code>" + html + "</code>";
  });
  return '<pre class="listing">' + lines.join("\n") + "</pre>";
}

export function printHtml(
  a: Assessment,
  view: PdfExportRequest["view"],
  math = inspectAssessmentMath(a),
  count?: number,
  courseCode?: string | null,
) {
  const profile = printProfile(a, view, courseCode);
  const { p, answers, marks, number, pair, label } = profile;
  const renderer = contentRenderer(
    math.html,
    (length) => (length > longCode ? '<code class="flow">' : "<code>"),
    printCodeBlock,
  );
  const { render } = renderer;
  let body: string;
  if (a.kind === "quiz")
    body = a.questions.map((q, i) => quizItem(q, i, profile, renderer)).join("");
  else {
    const summary = calculateExamAssessmentMarks(a);
    const totals = new Map(summary.nodes.map((n) => [n.nodeId, n.marksHundredths]));
    function item(q: ExamQuestionItem, i: number, depth: number): string {
      const heading = row(
        number(i, depth),
        render(q.prompt),
        q.kind === "group" && profile.academic ? "" : marks(totals.get(q.id)!),
      );
      if (q.kind === "group")
        return (
          '<div class="group"><div class="stem intro">' +
          heading +
          '</div><div class="nested">' +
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
      return (
        '<section><div class="stem">' +
        heading +
        "</div>" +
        answer +
        profile.space(q.marksHundredths) +
        "</section>"
      );
    }
    const starts = sectionStarts(a);
    body = a.sections
      .map((s, i) => {
        const en = "Section " + letters(i),
          ms = "Bahagian " + letters(i);
        const title = s.title.trim();
        const ownLabel = `(?:Section|Bahagian)\\s*${letters(i)}`;
        const repeated = new RegExp(
          `^${ownLabel}(?:\\s*/\\s*${ownLabel})?(?![\\p{L}\\p{N}])`,
          "iu",
        ).exec(title);
        const name = repeated ? title.slice(repeated[0].length) : " · " + title;
        const first = s.instructions?.blocks[0];
        const inlines =
          first?.type === "paragraph"
            ? first.inlines
            : first && "items" in first
              ? first.items[0]?.inlines
              : undefined;
        const opening =
          inlines?.map((node) => (node.type === "text" ? node.text : " ")).join("") ?? "";
        const policy = s.answeringPolicy;
        const rule = statesAnswerRule(
          opening,
          s.items.length,
          policy.mode === "choose" ? policy.requiredCount : undefined,
        )
          ? ""
          : policy.mode === "all"
            ? label("all")
            : pair(
                `Answer ${policy.requiredCount} of ${s.items.length} questions.`,
                `Jawab ${policy.requiredCount} daripada ${s.items.length} soalan.`,
              );
        return (
          "<header><h2>" +
          pair(en, ms) +
          escapeText(name) +
          "</h2>" +
          rule +
          render(s.instructions) +
          "</header>" +
          s.items.map((q, j) => item(q, starts[i]! + j, 0)).join("")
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
    printStyle +
    pageStyle(profile, count) +
    "</style><body>" +
    (p.includeCoverPage
      ? '<article class="sheet cover">' + profile.masthead(count) + "</article>"
      : "") +
    '<main class="sheet">' +
    (p.includeCoverPage ? profile.simulatedHeader() : profile.masthead()) +
    warnings +
    body +
    "</main>" +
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

async function countPages(bytes: Buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes) });
  try {
    return (await task.promise).numPages;
  } finally {
    await task.destroy();
  }
}

export async function renderPdf(
  html: string,
  privateDir: string,
  withCount?: (count: number) => string,
) {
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
      // Measure math at the actual printable width, outside the script-free document.
      await page.setViewportSize({ width: Math.floor((174 * 96) / 25.4), height: 960 });
      let expected: number | undefined;
      for (let pass = 0; pass < 3; pass++) {
        await page.setContent(html, { waitUntil: "load" });
        await page.evaluate("document.fonts.ready");
        // Chromium can insert blank pages and misplace end-aligned marks when a
        // single grid row exceeds the printable height. Let those rows flow as blocks.
        await page.evaluate(`{
          const formulas = Array.from(document.querySelectorAll(".katex"), math => {
            // Inline wrappers (including the first model-answer paragraph) have no clientWidth.
            let block = math.parentElement;
            while (getComputedStyle(block).display === "inline") block = block.parentElement;
            const style = getComputedStyle(block);
            const width = block.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            const scale = Math.min((width - 2) / math.scrollWidth,
                                   window.innerHeight / math.scrollHeight);
            return {math, scale};
          });
          for (const {math, scale} of formulas) if (scale < 1) math.style.zoom = String(scale);
          // An oversized token needs the line's hanging indent and may span pages.
          const wrapped = Array.from(document.querySelectorAll(".listing span"))
            .filter(token => token.offsetHeight > Math.ceil(parseFloat(getComputedStyle(token).lineHeight)));
          for (const token of wrapped) token.style.display = "inline";
          const long = Array.from(document.querySelectorAll(".stem,.criterion,aside,section:has(>.space)"))
            .filter(node => node.offsetHeight > window.innerHeight);
          for (const node of long) {
            node.classList.add("long");
            if (!node.matches("section")) continue;
            // A whole question cannot fit. Keep the final prompt block (when
            // small enough), marks and lines in one unfragmented continuation.
            const stem = node.querySelector(".stem");
            const marks = stem.querySelector(".marks");
            const space = node.querySelector(".space");
            const last = stem.querySelector(".row > div").lastElementChild;
            const tail = document.createElement("div");
            tail.className = "response";
            stem.classList.add("long");
            // Leave room for the stem padding and the response margin.
            if (last && !last.matches(".question-number") &&
                last.offsetHeight + space.offsetHeight + marks.offsetHeight < window.innerHeight - 32) {
              tail.append(last);
            } else {
              tail.append(stem.querySelector(".question-number").cloneNode(true));
            }
            tail.append(marks,space);
            stem.append(tail);
          }
        }`);
        const bytes = await page.pdf({
          format: "A4",
          preferCSSPageSize: true,
          printBackground: true,
        });
        if (!withCount) return bytes;
        const actual = await countPages(bytes);
        if (actual === expected) return bytes;
        expected = actual;
        if (pass < 2) html = withCount(actual);
      }
      throw new Error("PDF page count did not stabilize");
    } finally {
      await context.close();
    }
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 4 });
  }
}
