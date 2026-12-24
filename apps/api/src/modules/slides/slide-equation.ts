import { DOMParser } from "@xmldom/xmldom";
import katex from "katex";
import { slidePresentation, type SlideMaths } from "@paperforge/shared";

export class UnsupportedEquationError extends Error {}
export function equationTree({ block }: SlideMaths) {
  try {
    return slidePresentation.readEquation(block.latex, katex.renderToString, (xml) =>
      new DOMParser()
        .parseFromString(xml, "application/xml")
        .getElementsByTagName("semantics")
        .item(0),
    );
  } catch (error) {
    throw new UnsupportedEquationError(
      error instanceof Error ? error.message : "Check the formula.",
    );
  }
}

export function slideEquation(visual: SlideMaths, size = 28, color = "152346") {
  function convert({ tag, text, parts }: ReturnType<typeof equationTree>): string {
    if (text) {
      const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const style =
        tag === "mtext" || (tag === "mi" && text.length > 1) ? "<m:rPr><m:nor/></m:rPr>" : "";
      return `<m:r>${style}<a:rPr sz="${size * 100}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><m:t xml:space="preserve">${escaped}</m:t></m:r>`;
    }
    const nodes = parts.map(convert);
    const [base, second, third] = nodes;
    switch (tag) {
      case "mrow":
        return nodes.join("");
      case "mfrac":
        return `<m:f><m:num>${base}</m:num><m:den>${second}</m:den></m:f>`;
      case "msqrt":
        return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${nodes.join("")}</m:e></m:rad>`;
      case "mroot":
        return `<m:rad><m:deg>${second}</m:deg><m:e>${base}</m:e></m:rad>`;
      case "msup":
        return `<m:sSup><m:e>${base}</m:e><m:sup>${second}</m:sup></m:sSup>`;
      case "msub":
        return `<m:sSub><m:e>${base}</m:e><m:sub>${second}</m:sub></m:sSub>`;
      case "msubsup":
        return `<m:sSubSup><m:e>${base}</m:e><m:sub>${second}</m:sub><m:sup>${third}</m:sup></m:sSubSup>`;
      default:
        throw new UnsupportedEquationError("Unsupported formula.");
    }
  }
  return `<a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMathPara><m:oMath>${convert(equationTree(visual))}</m:oMath></m:oMathPara></a14:m>`;
}
