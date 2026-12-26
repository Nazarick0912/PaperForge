import type {
  InlineNode,
  PortableContent,
  QuizFillInBlankPrompt,
  SlideContent,
  TextMark,
} from "@paperforge/shared";

export type Part = {
  text: string;
  code?: boolean;
  literal?: boolean;
  display?: boolean;
  bold?: boolean;
  italic?: boolean;
};

// A length-prefixed text run is literal, even if it starts with a list marker
// or contains a newline. The editor only needs the visible Part.
type Token = { part: Part; run?: string; start?: number };

function tokens(value: string): Token[] {
  const parts: Token[] = [];
  let plain = "";
  function flush() {
    if (plain) parts.push({ part: { text: plain } });
    plain = "";
  }
  for (let i = 0; i < value.length;) {
    if (value[i] === "\\") {
      const run = /^\\(bi|ib|[idtbjlc])(\d+):/.exec(value.slice(i));
      if (run) {
        const start = i + run[0].length;
        const end = start + Number(run[2]);
        if (end <= value.length) {
          flush();
          const text = value.slice(start, end);
          const part: Part = { text };
          switch (run[1]) {
            case "c":
              part.code = true;
              break;
            case "l":
              part.literal = true;
              break;
            case "i":
              part.display = false;
              break;
            case "d":
              part.display = true;
              break;
            case "b":
              part.bold = true;
              break;
            case "j":
              part.italic = true;
              break;
            case "bi":
              part.bold = true;
              part.italic = true;
              break;
            case "ib":
              part.italic = true;
              part.bold = true;
              break;
          }
          parts.push({ part, run: run[1], start: i });
          i = end;
          continue;
        }
      }
    }
    if (value.startsWith("\\$", i) || value.startsWith("\\\\", i)) {
      plain += value[i + 1];
      i += 2;
      continue;
    }
    if (value[i] !== "$") {
      plain += value[i++];
      continue;
    }
    const delimiter = value.startsWith("$$", i) ? "$$" : "$";
    let end = i + delimiter.length;
    while (end < value.length && !value.startsWith(delimiter, end))
      end += value.startsWith("\\$", end) ? 2 : 1;
    if (end >= value.length || end === i + delimiter.length) {
      plain += delimiter;
      i += delimiter.length;
      continue;
    }
    flush();
    parts.push({
      part: { text: value.slice(i + delimiter.length, end), display: delimiter.length === 2 },
    });
    i = end + delimiter.length;
  }
  flush();
  return parts;
}

export function parseRichText(value: string): Part[] {
  return tokens(value).map(({ part }) => part);
}
function run(kind: string, text: string) {
  return "\\" + kind + text.length + ":" + text;
}
export function encode({ text, display, bold, italic, literal, code }: Part) {
  if (code) return run("c", text);
  if (display === undefined) {
    if (bold || italic) return run(bold ? (italic ? "bi" : "b") : "j", text);
    if (literal && text.includes("_")) return run("l", text);
    return text.replace(/[\\$]/g, "\\$&");
  }
  if (!text || text.includes("$") || text.endsWith("\\")) return run(display ? "d" : "i", text);
  const delimiter = display ? "$$" : "$";
  return delimiter + text + delimiter;
}
export function serialiseRichText(parts: readonly Part[]) {
  return parts
    .map((part, i) =>
      part.display === undefined &&
      !part.code &&
      !part.literal &&
      !part.bold &&
      !part.italic &&
      (!part.text || (i > 0 && !parts[i - 1]?.code && parts[i - 1]?.display === undefined))
        ? run("t", part.text)
        : encode(part),
    )
    .join("");
}

// Keep prose in its original encoded form while a neighbouring code block is edited.
export function codeSections(value: string) {
  if (!value.includes("\\c")) return [{ text: value }];
  const sections: Part[] = [];
  let from = 0;
  for (const { part, start } of tokens(value)) {
    if (!part.code || start === undefined) continue;
    const end = start + encode(part).length;
    if ((start && value[start - 1] !== "\n") || (end < value.length && value[end] !== "\n"))
      continue;
    // Keep a prose field on both sides so deleting text never remounts a drop target.
    sections.push({ text: start > from ? value.slice(from, start - 1) : "" });
    sections.push(part);
    from = end + 1;
  }
  sections.push({ text: value.slice(from) });
  return sections;
}

export const listPrefix = /^(?:- |1\. )/;
function renderInlines(nodes: InlineNode[], blank = false) {
  return nodes
    .map((node, i) => {
      if (node.type === "inlineMath") return encode({ text: node.latex, display: false });
      const { text, marks } = node;
      // Reserve a literal run for underscores in existing text. The only
      // unprotected ____ is the blank, even next to another underscore.
      if (blank && !marks && text.includes("_")) return run("l", text);
      if (marks?.length === 2) return run(marks[0] === "italic" ? "ib" : "bi", text);
      if (marks)
        return encode({ text, bold: marks.includes("bold"), italic: marks.includes("italic") });
      if (nodes[i - 1]?.type === "text" || text.includes("\n") || listPrefix.test(text))
        return run("t", text);
      return encode({ text });
    })
    .join("");
}

export function contentToRichText(content: PortableContent): string {
  const lines: string[] = [];
  content.blocks.forEach((block, i) => {
    if (block.type === "codeBlock") lines.push(run("c", block.text));
    else if (block.type === "blockMath") lines.push(encode({ text: block.latex, display: true }));
    else if (block.type === "paragraph") {
      const value = renderInlines(block.inlines);
      const previous = content.blocks[i - 1]?.type;
      // A blank line between like lists separates them. A paragraph emptied
      // by a cut needs an explicit text run to keep its insertion point.
      const separator =
        (previous === "orderedList" || previous === "unorderedList") &&
        content.blocks[i + 1]?.type === previous;
      lines.push(!value && separator ? run("t", "") : value);
    } else {
      if (content.blocks[i - 1]?.type === block.type) lines.push("");
      const prefix = block.type === "orderedList" ? "1. " : "- ";
      for (const item of block.items) lines.push(prefix + renderInlines(item.inlines));
    }
  });
  return lines.join("\n");
}
export function slideContentToRichText(content: SlideContent) {
  return contentToRichText(content);
}

function inline({ part: { text, display, bold, italic }, run }: Token): InlineNode {
  if (display !== undefined) return { type: "inlineMath", latex: text };
  const marks: TextMark[] = [];
  if (bold) marks.push("bold");
  if (italic) marks.push("italic");
  if (run === "ib") marks.reverse();
  return marks.length ? { type: "text", text, marks } : { type: "text", text };
}

function lines(text: string) {
  const rows: Token[][] = [[]];
  for (const token of tokens(text)) {
    if (token.run || token.part.display !== undefined) rows.at(-1)!.push(token);
    else
      token.part.text.split("\n").forEach((line, i) => {
        if (i) rows.push([]);
        if (line) rows.at(-1)!.push({ part: { text: line } });
      });
  }
  return rows;
}

export function richTextToContent(text: string, base?: PortableContent): PortableContent {
  if (base && contentToRichText(base) === text) return base;
  const blocks: PortableContent["blocks"] = [];
  let continuation = false;
  const rows = lines(text);
  for (const [index, row] of rows.entries()) {
    const first = row[0];
    if (!first) {
      // Only adjacent lists of the same kind need a separator. Other
      // empty paragraphs cannot be saved, so keep them for validation.
      const next = rows[index + 1]?.[0];
      const marker = blocks.at(-1)?.type === "orderedList" ? "1. " : "- ";
      if (
        !continuation ||
        next?.run ||
        next?.part.display !== undefined ||
        !next?.part.text.startsWith(marker)
      )
        blocks.push({ type: "paragraph", inlines: [] });
      continuation = false;
      continue;
    }
    const prefix =
      !first.run && first.part.display === undefined && listPrefix.exec(first.part.text)?.[0];
    if (prefix) {
      first.part.text = first.part.text.slice(prefix.length);
      if (!first.part.text) row.shift();
    }
    // Mixed display/inline rows must fail validation, never be silently
    // reinterpreted as inline maths.
    const code = row.find((t) => t.part.code);
    if (code) {
      blocks.push({ type: "codeBlock", text: !prefix && row.length === 1 ? code.part.text : "" });
      continuation = false;
      continue;
    }
    const display = row.find((t) => t.part.display === true);
    if (display) {
      blocks.push({
        type: "blockMath",
        latex: !prefix && row.length === 1 ? display.part.text : "",
      });
      continuation = false;
      continue;
    }
    const inlines = row.map(inline);
    if (prefix) {
      const type = prefix === "1. " ? "orderedList" : "unorderedList";
      const last = blocks.at(-1);
      if (continuation && last?.type === type) last.items.push({ inlines });
      else blocks.push({ type, items: [{ inlines }] });
    } else blocks.push({ type: "paragraph", inlines });
    continuation = !!prefix;
  }
  return { blocks };
}

export function richTextToSlideContent(text: string, base?: SlideContent): SlideContent {
  if (base && slideContentToRichText(base) === text) return base;
  const content = richTextToContent(text);
  // Preserve the invalid input in the draft. An empty candidate makes the
  // math-free slide schema reject the edit instead of dropping equations.
  if (
    content.blocks.some(
      (b) =>
        b.type === "codeBlock" ||
        b.type === "blockMath" ||
        (b.type === "paragraph" ? [b] : b.items).some((item) =>
          item.inlines.some((n) => n.type !== "text"),
        ),
    )
  )
    return { blocks: [] };
  return content as SlideContent;
}

/** The body of a content slide. A visual can stand in for the text, so only then may it be empty. */
export function richTextToSlideBody(
  text: string,
  hasVisual: boolean,
  base?: SlideContent,
): SlideContent {
  const content = richTextToSlideContent(text, base);
  // An equation also gives no blocks. Keep that body invalid so its text is never dropped.
  if (text && !content.blocks.length) return { blocks: [{ type: "paragraph", inlines: [] }] };
  const written = content.blocks.some((block) =>
    (block.type === "paragraph" ? [block] : block.items).some(({ inlines }) =>
      inlines.some((run) => run.text.trim()),
    ),
  );
  return hasVisual && !written ? { blocks: [] } : content;
}

export function blankToRichText(sentence: QuizFillInBlankPrompt): string {
  return renderInlines(sentence.before, true) + "____" + renderInlines(sentence.after, true);
}

export function richTextToBlank(
  text: string,
  base?: QuizFillInBlankPrompt,
): QuizFillInBlankPrompt | null {
  if (base && blankToRichText(base) === text) return base;
  const before: InlineNode[] = [],
    after: InlineNode[] = [];
  let target = before;
  for (const token of tokens(text)) {
    const { part, run } = token;
    if (part.code || part.display === true) return null;
    if ((run && run !== "t") || part.display === false || !part.text.includes("____")) {
      target.push(inline(token));
      continue;
    }
    const halves = part.text.split("____");
    if (target === after || halves.length !== 2) return null;
    if (halves[0]) before.push({ type: "text", text: halves[0] });
    target = after;
    if (halves[1]) after.push({ type: "text", text: halves[1] });
  }
  return target === after ? { before, after } : null;
}
