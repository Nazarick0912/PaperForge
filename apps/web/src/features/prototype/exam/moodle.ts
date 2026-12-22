import { hasCorrectAnswer, numbered, tree, scored, solutionCell, type Branch } from "./tree";
import { questionMarks } from "../store";
import type { ExamPaper, FigureId, PaperTable } from "../types";
import { parseRichText } from "../ui";

function escape(value: string) {
  return Array.from(value)
    .filter((c) => {
      const v = c.codePointAt(0)!;
      return (
        [9, 10, 13].includes(v) ||
        (v >= 32 && v <= 0xd7ff) ||
        (v >= 0xe000 && v <= 0xfffd) ||
        v >= 0x10000
      );
    })
    .join("")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
function rich(value: string) {
  return parseRichText(value)
    .map(({ text, display }) => {
      const plain = escape(text);
      return display === undefined
        ? plain.replaceAll("\n", "<br>")
        : display
          ? "\\[" + plain + "\\]"
          : "\\(" + plain + "\\)";
    })
    .join("");
}
function table(t: PaperTable, scheme: boolean) {
  const row = (cells: string[], tag: string) =>
    "<tr>" +
    cells
      .map(
        (v, c) =>
          "<" +
          tag +
          ">" +
          (tag === "td" && !scheme && solutionCell(t, c) ? "" : rich(v)) +
          "</" +
          tag +
          ">",
      )
      .join("") +
    "</tr>";
  return (
    '<table border="1"><caption>' +
    rich(t.caption) +
    "</caption>" +
    row(t.columns, "th") +
    t.rows.map((r) => row(r, "td")).join("") +
    "</table>"
  );
}
function body(branch: Branch, scheme: boolean, image = ""): string {
  const { node, path, children, label } = branch;
  const prefix = path.length ? (scheme ? branch.fullLabel : label) + " " : "";
  const tables = node.tables ?? [];
  const marks = path.length && scored(branch) ? " [" + node.marks + "]" : "";
  if (scheme)
    return (
      node.marking.map((m) => "<p>" + prefix + rich(m.text) + " [" + m.marks + "]</p>").join("") +
      children.map((c) => body(c, true)).join("") +
      tables
        .filter((t) => t.kind === "answer")
        .map((t) => table(t, true))
        .join("")
    );
  return (
    "<p>" +
    prefix +
    rich(node.stem) +
    (!children.length ? marks : "") +
    "</p>" +
    image +
    tables
      .filter((t) => t.kind === "given")
      .map((t) => table(t, false))
      .join("") +
    children.map((c) => body(c, false)).join("") +
    tables
      .filter((t) => t.kind === "answer")
      .map((t) => table(t, false))
      .join("") +
    (children.length && marks ? "<p>" + marks + "</p>" : "")
  );
}
export function moodleBlock(doc: ExamPaper) {
  return doc.sections.some((s) =>
    s.questions.some((q) => q.objective && !hasCorrectAnswer(q.objective)),
  )
    ? "Choose one correct answer for each multiple-choice question before exporting to Moodle."
    : undefined;
}
export function moodleXML(doc: ExamPaper, figures: Partial<Record<FigureId, string>> = {}) {
  const reason = moodleBlock(doc);
  if (reason) throw new Error(reason);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<quiz>",
    ...numbered(doc)
      .flatMap(({ section: s, questions }) => questions.map(({ q, n }) => ({ q, n, s })))
      .map(({ q, n, s }, i) => {
        const image = q.figureId && figures[q.figureId];
        const img = image
          ? '<img src="@@PLUGINFILE@@/figure.svg" alt="Question diagram" width="360">'
          : "";
        const file = image
          ? '<file name="figure.svg" path="/" encoding="base64">' + image + "</file>"
          : "";
        const instructions = [
          ...(i === 0
            ? doc.instructions.flatMap((line) =>
                doc.format.bilingual ? [line.text, line.malay] : [line.text],
              )
            : []),
          ...(s.questions[0] === q ? [s.instructions] : []),
        ];
        const prompt =
          instructions
            .filter(Boolean)
            .map((value) => "<p>" + rich(value) + "</p>")
            .join("") +
          (q.group ? "<b>" + rich(q.group) + "</b>" : "") +
          (q.scenario ?? [])
            .map((b) => "<p>" + (b.kind === "bullet" ? "• " : "") + rich(b.text) + "</p>")
            .join("") +
          body(tree(q, n), false, img);
        const guide = body(tree(q, n), true);
        const obj = q.objective;
        return [
          obj ? '<question type="multichoice">' : '<question type="essay">',
          "<name><text>" +
            escape(doc.title + " / " + s.title + " / Question " + n) +
            "</text></name>",
          '<questiontext format="html"><text>' +
            escape(prompt) +
            "</text>" +
            file +
            "</questiontext>",
          "<defaultgrade>" + questionMarks(q) + "</defaultgrade>",
          ...(obj
            ? [
                "<single>true</single><answernumbering>abc</answernumbering>",
                ...obj.choices.map(
                  (c) =>
                    '<answer format="html" fraction="' +
                    (c.id === obj.correctId ? 100 : 0) +
                    '"><text>' +
                    escape(rich(c.text)) +
                    "</text></answer>",
                ),
              ]
            : [
                "<responseformat>editor</responseformat><responserequired>1</responserequired>",
                "<responsefieldlines>15</responsefieldlines><attachments>0</attachments>",
                '<graderinfo format="html"><text>' + escape(guide) + "</text></graderinfo>",
              ]),
          "</question>",
        ].join("\n");
      }),
    "</quiz>",
  ].join("\n");
}
