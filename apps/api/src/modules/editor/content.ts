import {
  inlineSegments,
  type InlineNode,
  type PortableContent,
  type QuizFillInBlankPrompt,
} from "@paperforge/shared";
export function escapeText(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
type Run = InlineNode | { type: "blank"; html: (code: boolean) => string };
export function contentRenderer(
  math: (latex: string, display: boolean) => string,
  openCode: (length: number) => string,
  codeBlock: (text: string) => string,
) {
  function format(run: Run, text: string, code: boolean) {
    if (run.type === "inlineMath") return math(run.latex, false);
    if (run.type === "blank") return run.html(code);
    let html = escapeText(text).replace(/\r\n?|\n/g, "<br>");
    if (run.marks?.includes("bold")) html = "<strong>" + html + "</strong>";
    if (run.marks?.includes("italic")) html = "<em>" + html + "</em>";
    return html;
  }
  function inline(runs: Run[]) {
    // The blank counts as text, so code can continue on both sides of it.
    const text = (run: Run) =>
      run.type === "text" ? run.text : run.type === "blank" ? "____" : undefined;
    return inlineSegments(runs, text)
      .map(({ code, pieces }) => {
        const shown = pieces.filter((piece) => !piece.marker);
        const html = shown.map(({ run, text }) => format(run, text, code)).join("");
        if (!code) return html;
        return openCode(shown.reduce((n, { text }) => n + text.length, 0)) + html + "</code>";
      })
      .join("");
  }
  function sentence({ before, after }: QuizFillInBlankPrompt, html: (code: boolean) => string) {
    return "<p>" + inline([...before, { type: "blank", html }, ...after]) + "</p>";
  }
  function render(content?: PortableContent) {
    return (
      content?.blocks
        .map((b) => {
          if (b.type === "codeBlock") return codeBlock(b.text);
          if (b.type === "blockMath") return math(b.latex, true);
          if (b.type === "paragraph") return "<p>" + inline(b.inlines) + "</p>";
          const tag = b.type === "orderedList" ? "ol" : "ul";
          return (
            "<" +
            tag +
            ">" +
            b.items.map((i) => "<li>" + inline(i.inlines) + "</li>").join("") +
            "</" +
            tag +
            ">"
          );
        })
        .join("") ?? ""
    );
  }
  return { render, sentence };
}
