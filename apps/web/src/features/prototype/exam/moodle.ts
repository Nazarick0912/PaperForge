import { questionMarks } from "../store";
import type { ExamPaper, FigureId } from "../types";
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
export function moodleXML(doc: ExamPaper, figures: Partial<Record<FigureId, string>> = {}) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<quiz>",
    ...doc.sections
      .flatMap((s) => s.questions.map((q) => ({ q, s })))
      .map(({ q, s }, i) => {
        const part = (j: number) => "(" + String.fromCharCode(97 + j) + ") ";
        const image = q.figureId && figures[q.figureId];
        const img = image
          ? '<img src="@@PLUGINFILE@@/figure.svg" alt="Question diagram" width="360">'
          : "";
        const file = image
          ? '<file name="figure.svg" path="/" encoding="base64">' + image + "</file>"
          : "";
        const instructions = [
          ...(i === 0 ? doc.instructions : []),
          ...(s.questions[0] === q ? [s.instructions] : []),
        ];
        const prompt =
          instructions
            .filter(Boolean)
            .map((value) => "<p>" + rich(value) + "</p>")
            .join("") +
          "<p>" +
          rich(q.stem) +
          "</p>" +
          img +
          q.parts.map((p, j) => "<p>" + part(j) + rich(p.stem) + " [" + p.marks + "]</p>").join("");
        const guide = (q.parts.length ? q.parts : [q])
          .map((p, j) =>
            p.marking
              .map(
                (m) =>
                  "<p>" + (q.parts.length ? part(j) : "") + rich(m.text) + " [" + m.marks + "]</p>",
              )
              .join(""),
          )
          .join("");
        return [
          '<question type="essay">',
          "<name><text>" +
            escape(doc.title + " / " + s.title + " / Question " + (i + 1)) +
            "</text></name>",
          '<questiontext format="html"><text>' +
            escape(prompt) +
            "</text>" +
            file +
            "</questiontext>",
          "<defaultgrade>" + questionMarks(q) + "</defaultgrade>",
          "<responseformat>editor</responseformat><responserequired>1</responserequired>",
          "<responsefieldlines>15</responsefieldlines><attachments>0</attachments>",
          '<graderinfo format="html"><text>' + escape(guide) + "</text></graderinfo>",
          "</question>",
        ].join("\n");
      }),
    "</quiz>",
  ].join("\n");
}
