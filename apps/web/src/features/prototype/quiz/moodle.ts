import { parseRichText } from "../ui/RichText";
import type { Quiz, QuizQuestion } from "../types";
function escape(value: string) {
  return Array.from(value, (ch) => {
    const code = ch.codePointAt(0)!;
    if (
      (code < 32 && ![9, 10, 13].includes(code)) ||
      (code >= 0xd800 && code <= 0xdfff) ||
      code === 0xfffe ||
      code === 0xffff
    )
      return "";
    return ch;
  })
    .join("")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
const text = (s: string) => "<text>" + escape(s) + "</text>";
function rich(value: string) {
  return parseRichText(value)
    .map(({ text, display }) =>
      display === undefined ? text : display ? "\\[" + text + "\\]" : "\\(" + text + "\\)",
    )
    .join("");
}
const field = (name: string, s: string) =>
  "<" + name + ' format="plain_text">' + text(s) + "</" + name + ">";
const answer = (value: string, correct: boolean) =>
  '<answer fraction="' + (correct ? 100 : 0) + '" format="plain_text">' + text(value) + "</answer>";
function answers(q: QuizQuestion) {
  switch (q.type) {
    case "mcq":
      return (
        "<single>true</single><shuffleanswers>false</shuffleanswers><answernumbering>ABCD</answernumbering>" +
        q.choices.map((c) => answer(rich(c.text), c.id === q.correctChoiceId)).join("")
      );
    case "trueFalse":
      return answer("true", q.answer) + answer("false", !q.answer);
    case "fillBlank":
      return (
        "<usecase>0</usecase>" +
        q.answers.map((a) => answer(a.replaceAll("*", "\\*"), true)).join("")
      );
    case "shortAnswer":
      return (
        "<responseformat>editor</responseformat><responserequired>1</responserequired><responsefieldlines>5</responsefieldlines>" +
        field("graderinfo", [rich(q.modelAnswer), q.keywords.join(", ")].filter(Boolean).join("\n"))
      );
  }
}
export function moodle(doc: Quiz) {
  const types = {
    mcq: "multichoice",
    trueFalse: "truefalse",
    fillBlank: "shortanswer",
    shortAnswer: "essay",
  };
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<quiz>\n' +
    doc.questions
      .map((q, i) =>
        [
          '<question type="' + types[q.type] + '">',
          "<name>" + text(doc.title + " " + (i + 1)) + "</name>",
          field("questiontext", rich(q.prompt)),
          field("generalfeedback", rich(q.explanation)),
          "<defaultgrade>" + q.marks + "</defaultgrade>",
          answers(q),
          "</question>",
        ].join("\n"),
      )
      .join("\n") +
    "\n</quiz>"
  );
}
