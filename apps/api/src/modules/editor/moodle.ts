import {
  formatMarkUnits,
  type MoodleWarning,
  type QuizAssessment,
  type QuizFillInBlankQuestion,
  type QuizQuestion,
} from "@paperforge/shared";
import { DOMParser } from "@xmldom/xmldom";
import { contentRenderer, escapeText } from "./content.js";

const { render, sentence } = contentRenderer(
  (latex, display) =>
    display ? "\\[" + escapeText(latex) + "\\]" : "\\(" + escapeText(latex) + "\\)",
  // Moodle has no PaperForge styles. Keep a tag on one line where it fits.
  () =>
    '<code style="display:inline-block;max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere">',
  (text) =>
    '<pre style="white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4"><code>' +
    escapeText(text) +
    "</code></pre>",
);
const xmlChars = /^[\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]*$/u;
function supportedCharacters(value: unknown): boolean {
  if (typeof value === "string") return xmlChars.test(value);
  return !value || typeof value !== "object" || Object.values(value).every(supportedCharacters);
}
function useCloze(q: QuizFillInBlankQuestion) {
  return (
    q.marksHundredths % 100 === 0 &&
    q.acceptedAnswers.every((a) => /^[\p{L}\p{N} ._-]+$/u.test(a)) &&
    !/[{}]/.test(render(q.context) + sentence(q.blankSentence, () => ""))
  );
}

export function moodleWarnings(a: QuizAssessment) {
  const warnings: MoodleWarning[] = [];
  if (!supportedCharacters(a))
    warnings.push({ message: "Remove characters forbidden in XML 1.0.", blocking: true });
  if (
    a.sourceReferences.length ||
    a.questions.some((q) => q.sourceReferences.length || q.cognitiveLevel || q.difficulty)
  )
    warnings.push({
      message: "Source links, cognitive levels and difficulty stay in PaperForge.",
      blocking: false,
    });
  a.questions.forEach((q, i) => {
    function warn(message: string, blocking = false) {
      warnings.push({ questionId: q.id, message: "Q" + (i + 1) + " · " + message, blocking });
    }
    if (q.kind !== "shortAnswer" && q.kind !== "fillInBlank") return;
    const answer = q.kind === "shortAnswer" ? q.answer : q;
    if (!("acceptedAnswers" in answer)) {
      warn("Model answers export as a manually graded essay.");
      return;
    }
    if (!answer.matchingPolicy.trimWhitespace)
      warn("Moodle trims answers. Enable trimming or revise the answer before exporting.", true);
    if (answer.acceptedAnswers.some((a) => /[\\\r\n]/.test(a)))
      warn("Literal backslashes and multiline answers cannot be mapped reliably.", true);
    warn(
      "Moodle can match Unicode variants and leave some surrounding whitespace, such as nonbreaking spaces. Check grading after import.",
    );
    if (!answer.matchingPolicy.caseSensitive) warn("Check case folding after import.");
    if (q.kind === "fillInBlank" && !useCloze(q))
      warn(
        "This blank will use short answer with a visible blank to preserve marks and literal text.",
      );
  });
  return warnings;
}
function xmlText(value: string) {
  // Moodle's importer drops whitespace-only chunks between XML entities.
  return /[&<>"'][ \t\r\n]+[&<>"']/.test(value)
    ? "<![CDATA[" + value.replaceAll("]]>", "]]]]><![CDATA[>") + "]]>"
    : escapeText(value);
}
function field(tag: string, html: string) {
  return "<" + tag + ' format="html"><text>' + xmlText(html) + "</text></" + tag + ">";
}
function option(correct: boolean, text: string, format: string) {
  return (
    '<answer fraction="' +
    (correct ? 100 : 0) +
    '" format="' +
    format +
    '"><text>' +
    xmlText(text) +
    "</text></answer>"
  );
}
function question(q: QuizQuestion, i: number) {
  let type: string,
    details = "";
  let prompt = q.kind === "fillInBlank" ? render(q.context) : render(q.prompt);
  switch (q.kind) {
    case "mcq":
      type = "multichoice";
      details =
        "<single>true</single><shuffleanswers>0</shuffleanswers><answernumbering>ABCD</answernumbering>" +
        q.options
          .map((o) =>
            option(
              o.id.toLowerCase() === q.correctOptionId.toLowerCase(),
              render(o.content),
              "html",
            ),
          )
          .join("");
      break;
    case "trueFalse":
      type = "truefalse";
      details =
        option(q.correctAnswer, "true", "moodle_auto_format") +
        option(!q.correctAnswer, "false", "moodle_auto_format");
      break;
    case "fillInBlank":
    case "shortAnswer": {
      const answer = q.kind === "shortAnswer" ? q.answer : q;
      if (!("acceptedAnswers" in answer)) {
        type = "essay";
        details =
          "<responseformat>editor</responseformat><responserequired>1</responserequired><responsefieldlines>5</responsefieldlines>" +
          field("graderinfo", render(answer.modelAnswer) + render(answer.guidance));
        break;
      }
      const sensitive = answer.matchingPolicy.caseSensitive;
      const literals = answer.acceptedAnswers.map((s) => s.trim());
      let blank = "________";
      if (q.kind === "fillInBlank" && useCloze(q)) {
        type = "cloze";
        blank =
          "{" +
          formatMarkUnits(q.marksHundredths) +
          ":SHORTANSWER" +
          (sensitive ? "_C" : "") +
          ":=" +
          literals.join("~=") +
          "}";
      } else {
        type = "shortanswer";
        details =
          "<usecase>" +
          Number(sensitive) +
          "</usecase>" +
          literals.map((s) => option(true, s.replaceAll("*", "\\*"), "plain_text")).join("");
      }
      if (q.kind === "fillInBlank") prompt += sentence(q.blankSentence, () => blank);
      break;
    }
  }
  return (
    '<question type="' +
    type +
    '"><name><text>Q' +
    (i + 1) +
    "</text></name>" +
    field("questiontext", prompt) +
    field("generalfeedback", render(q.explanation)) +
    "<defaultgrade>" +
    formatMarkUnits(q.marksHundredths) +
    "</defaultgrade>" +
    details +
    "</question>"
  );
}
export function moodleXml(a: QuizAssessment) {
  if (moodleWarnings(a).some((w) => w.blocking)) throw new Error("Unsupported Moodle content");
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?><quiz>' + a.questions.map(question).join("") + "</quiz>";
  const doc = new DOMParser({
    onError() {
      throw new Error("Invalid Moodle XML");
    },
  }).parseFromString(xml, "application/xml");
  if (doc.documentElement?.tagName !== "quiz") throw new Error("Missing quiz");
  return xml;
}
