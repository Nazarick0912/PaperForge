import type { InlineNode, PortableContent } from "@paperforge/shared";
export function escapeText(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
export function contentRenderer(math: (latex: string, display: boolean) => string) {
  function inline(nodes: InlineNode[]) {
    return nodes
      .map((n) => {
        if (n.type === "inlineMath") return math(n.latex, false);
        let html = escapeText(n.text).replace(/\r\n?|\n/g, "<br>");
        if (n.marks?.includes("bold")) html = "<strong>" + html + "</strong>";
        if (n.marks?.includes("italic")) html = "<em>" + html + "</em>";
        return html;
      })
      .join("");
  }
  function render(content?: PortableContent) {
    return (
      content?.blocks
        .map((b) => {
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
  return { inline, render };
}
