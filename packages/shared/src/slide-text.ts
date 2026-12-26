import type { TextInlineNode } from "./schemas/portable-content.js";
import { characters, fontWidths } from "./slide-font-widths.js";

export type SlideFont = keyof typeof fontWidths;
type Glyph = { text: string; marks: TextInlineNode["marks"]; width: number; breakAfter: boolean };
export type WrappedLine = { inlines: TextInlineNode[]; typedBreak?: boolean };

const order = Array.from(characters);
const table = (widths: readonly number[]) =>
  new Map(order.flatMap((character, i) => (widths[i] ? [[character, widths[i] / 2048]] : [])));
const faces = new Map(
  Object.entries(fontWidths).map(([font, { regular, bold, italic, boldItalic }]) => [
    font,
    [table(regular), table(bold), table(italic), table(boldItalic)],
  ]),
);

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const fullWidth = /^[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFF60]/u;
const opening = /^[（「『【〈《〔［｛]/u;
const closing = /^[）」』】〉》〕］｝、。，．！？：；]/u;

const emoji = /[\uFE0F\u20E3]|\p{Emoji_Presentation}|\p{Extended_Pictographic}.*\u200D/u;

function glyphWidth(text: string, widths: Map<string, number>) {
  // PowerPoint draws a whole emoji grapheme with the fallback font, even when it starts with a digit.
  if (emoji.test(text)) return 1.375;
  const known = widths.get(text) ?? widths.get(text.normalize("NFD").charAt(0));
  // Without a measured glyph PowerPoint borrows another font, so assume a wide one.
  return known ?? (fullWidth.test(text) ? 1 : 1.15);
}

/** Splits text into measured glyphs once, so the same text can be wrapped at several sizes. */
export function measureText(inlines: TextInlineNode[], font: SlideFont, bold = false): Glyph[] {
  const glyphs = inlines.flatMap(({ text, marks }): Glyph[] => {
    const plain = text.replace(/\r\n?/g, "\n").replaceAll("\t", "    ");
    const heavy = bold || marks?.includes("bold");
    const face = faces.get(font)![Number(!!heavy) + (marks?.includes("italic") ? 2 : 0)]!;
    const parts = /^[\n -~]*$/.test(plain)
      ? plain
      : Array.from(segmenter.segment(plain), ({ segment }) => segment);
    return Array.from(parts, (part) => ({
      text: part,
      marks,
      width: glyphWidth(part, face),
      breakAfter: false,
    }));
  });
  // PowerPoint breaks after spaces, after dashes, and around full-width characters.
  for (const [i, glyph] of glyphs.entries()) {
    const next = glyphs[i + 1]?.text ?? "";
    glyph.breakAfter =
      /^[ \-–—]$/u.test(glyph.text) ||
      ((fullWidth.test(glyph.text) || fullWidth.test(next)) &&
        !opening.test(glyph.text) &&
        !closing.test(next));
  }
  return glyphs;
}

function joinGlyphs(glyphs: Glyph[]) {
  const inlines: TextInlineNode[] = [];
  for (const { text, marks } of glyphs) {
    const last = inlines.at(-1);
    if (last && last.marks === marks) last.text += text;
    else inlines.push({ type: "text", text, marks });
  }
  return inlines;
}

export function wrapText(glyphs: Glyph[], pointSize: number, width: number): WrappedLine[] {
  // PowerPoint sets some text up to 0.3% wider than the font's own widths.
  const limit = (0.997 * width) / pointSize;
  const lines: WrappedLine[] = [];
  let start = 0;
  let breakAt = 0;
  let used = 0;
  let cursor = 0;
  function endLine(end: number, next: number, typedBreak?: boolean) {
    lines.push({ inlines: joinGlyphs(glyphs.slice(start, end)), typedBreak });
    start = breakAt = cursor = next;
    used = 0;
  }
  while (cursor < glyphs.length) {
    const glyph = glyphs[cursor]!;
    if (glyph.text === "\n") endLine(cursor, cursor + 1, true);
    // Spaces at the end of a line hang past the edge instead of wrapping.
    else if (glyph.text !== " " && used + glyph.width > limit && cursor > start) {
      const end = breakAt > start ? breakAt : cursor;
      endLine(end, end);
    } else {
      used += glyph.width;
      cursor += 1;
      if (glyph.breakAfter) breakAt = cursor;
    }
  }
  endLine(cursor, cursor);
  return lines;
}

/** Undoes wrapping. Only line breaks the author typed remain, as newlines. */
export function unwrapText(lines: WrappedLine[]): TextInlineNode[] {
  const inlines: TextInlineNode[] = [];
  for (const [i, line] of lines.entries()) {
    const typed = line.typedBreak && i < lines.length - 1;
    for (const node of typed ? [...line.inlines, newline] : line.inlines) {
      const last = inlines.at(-1);
      if (last && (last.marks === node.marks || node === newline)) last.text += node.text;
      else inlines.push({ ...node });
    }
  }
  return inlines;
}
const newline: TextInlineNode = { type: "text", text: "\n" };

/** One line of plain text per wrapped line. */
export function textLines(
  text: string,
  width: number,
  size: number,
  font: SlideFont,
  bold = false,
) {
  return wrapText(measureText([{ type: "text", text }], font, bold), size, width).map((line) =>
    line.inlines
      .map((inline) => inline.text)
      .join("")
      .trimEnd(),
  );
}

export function textWidth(text: string, size: number, font: SlideFont, bold = false) {
  return measureText([{ type: "text", text }], font, bold).reduce(
    (sum, glyph) => sum + glyph.width * size,
    0,
  );
}

/** Wraps a label only between words. A word that is too wide for its space has no result. */
export function wrapWords(
  text: string,
  width: number,
  size: number,
  font: SlideFont,
  bold = false,
) {
  const widest = Math.max(
    ...text.split(/(?<=[-–—])|\s+/u).map((word) => textWidth(word, size, font, bold)),
  );
  return widest > 0.99 * width ? undefined : textLines(text, width, size, font, bold);
}
