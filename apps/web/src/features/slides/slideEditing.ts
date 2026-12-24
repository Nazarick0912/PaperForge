import type { SlideContent, TextInlineNode, TextMark } from "@paperforge/shared";
import { richTextToSlideContent, slideContentToRichText } from "../../lib/workspace";

type List = { type: "orderedList" | "unorderedList" };
export type Row = { list?: List; inlines: TextInlineNode[] };
export type Selection = { start: number; end: number };

export function text(row: Row) {
  return row.inlines.map((run) => run.text).join("");
}

function normalize(value: string) {
  return value.replace(/\r\n?/g, "\n").replaceAll("\t", "    ");
}

export function plainRow(value: string, marks?: TextMark[]): Row {
  return {
    inlines: value
      ? [{ type: "text", text: normalize(value), ...(marks?.length ? { marks } : {}) }]
      : [],
  };
}

export function rowsOf(value: string, rich: boolean): Row[] {
  if (!rich) return [plainRow(value)];
  const { blocks } = richTextToSlideContent(value);
  if (!blocks.length) return [plainRow(value)];
  return blocks.flatMap((block): Row[] => {
    const list = block.type === "paragraph" ? undefined : { type: block.type };
    return (block.type === "paragraph" ? [block] : block.items).map(({ inlines }) => ({
      list,
      inlines: inlines.map((run) => ({
        ...run,
        text: normalize(run.text),
      })),
    }));
  });
}

export function serialize(rows: Row[], rich: boolean) {
  if (!rich) return rows.map(text).join("\n");
  const blocks: SlideContent["blocks"] = [];
  let previous: List | undefined;
  for (const { list, inlines } of rows) {
    const last = blocks.at(-1);
    if (!list) blocks.push({ type: "paragraph", inlines });
    else if (list === previous && last && last.type !== "paragraph") last.items.push({ inlines });
    else blocks.push({ type: list.type, items: [{ inlines }] });
    previous = list;
  }
  return slideContentToRichText({ blocks });
}

export function locate(rows: Row[], offset: number) {
  for (const [index, row] of rows.entries()) {
    const length = text(row).length;
    if (offset <= length || index === rows.length - 1)
      return { index, row, at: Math.min(offset, length) };
    offset -= length + 1;
  }
  throw new Error("A field needs at least one row");
}

function slice(row: Row, start: number, end = Infinity) {
  let pos = 0;
  return row.inlines.flatMap((run) => {
    const value = run.text.slice(Math.max(0, start - pos), Math.max(0, end - pos));
    pos += run.text.length;
    return value ? [{ ...run, text: value }] : [];
  });
}

function compact(runs: TextInlineNode[]) {
  const result: TextInlineNode[] = [];
  for (const run of runs) {
    const prev = result.at(-1);
    if (prev && String(prev.marks) === String(run.marks)) prev.text += run.text;
    else result.push({ ...run });
  }
  return result;
}

export function marksAt(rows: Row[], offset: number) {
  const { row, at } = locate(rows, offset);
  return slice(row, Math.max(0, at - 1), at + 1)[0]?.marks ?? [];
}

export function spliceRows(rows: Row[], { start, end }: Selection, insert: Row[]) {
  const a = locate(rows, start),
    b = locate(rows, end);
  const middle = insert.map((row) => ({ ...row }));
  const first = middle[0]!,
    last = middle.at(-1)!;
  first.list ??= a.row.list;
  first.inlines = compact([...slice(a.row, 0, a.at), ...first.inlines]);
  last.inlines = compact([...last.inlines, ...slice(b.row, b.at)]);
  return [...rows.slice(0, a.index), ...middle, ...rows.slice(b.index + 1)];
}

export function formatRows(
  rows: Row[],
  { start, end }: Selection,
  command: TextMark | List["type"],
) {
  const a = locate(rows, start),
    b = locate(rows, end);
  const result = rows.slice();
  if (command === "orderedList" || command === "unorderedList") {
    const before = rows[a.index - 1]?.list;
    const list =
      a.row.list?.type === command
        ? undefined
        : before?.type === command
          ? before
          : { type: command };
    for (let i = a.index; i <= b.index; i++) result[i] = { ...rows[i]!, list };
    return result;
  }
  const selected = rows.slice(a.index, b.index + 1).map((row, i) => {
    const from = i === 0 ? a.at : 0,
      to = i === b.index - a.index ? b.at : Infinity;
    return { row, from, to, runs: slice(row, from, to) };
  });
  const add = selected.some(({ runs }) => runs.some((run) => !run.marks?.includes(command)));
  for (const [i, { row, from, to, runs }] of selected.entries()) {
    for (const run of runs) {
      const marks: TextMark[] = (run.marks ?? []).filter((m) => m !== command);
      if (add) marks.push(command);
      if (marks.length) run.marks = marks;
      else delete run.marks;
    }
    result[a.index + i] = {
      ...row,
      inlines: compact([...slice(row, 0, from), ...runs, ...slice(row, to)]),
    };
  }
  return result;
}

export function plainRows(plain: string, rich: boolean) {
  if (!rich) return [plainRow(plain)];
  let list: List | undefined;
  return plain.split("\n").map((line) => {
    const prefix =
      /^(?:[•-] |1\. )/.exec(line)?.[0] ??
      (list?.type === "orderedList" ? /^\d+\. /.exec(line)?.[0] : undefined);
    const type = prefix && (/\d/.test(prefix) ? "orderedList" : "unorderedList");
    if (!type) list = undefined;
    else if (list?.type !== type) list = { type };
    return { ...plainRow(line.slice(prefix?.length ?? 0)), list };
  });
}

export function markedText({ text, marks }: TextInlineNode) {
  let node: Node = document.createTextNode(text);
  for (const mark of marks ?? []) {
    const tag = document.createElement(mark === "bold" ? "strong" : "em");
    tag.appendChild(node);
    node = tag;
  }
  return node;
}

export function copyRows(data: DataTransfer, rows: Row[], { start, end }: Selection) {
  const a = locate(rows, start),
    b = locate(rows, end);
  const html = document.createElement("div");
  const plain: string[] = [];
  let previous: List | undefined;
  for (let i = a.index; i <= b.index; i++) {
    const row = rows[i]!;
    const from = i === a.index ? a.at : 0,
      to = i === b.index ? b.at : text(row).length;
    const runs = slice(row, from, to);
    const list =
      from === 0 && (a.index !== b.index || to === text(row).length) ? row.list : undefined;
    const item = document.createElement(list ? "li" : "p");
    item.append(...runs.map(markedText));
    let prefix = "";
    if (list) {
      if (list !== previous)
        html.append(document.createElement(list.type === "orderedList" ? "ol" : "ul"));
      const group = html.lastElementChild!;
      group.append(item);
      prefix = list.type === "orderedList" ? group.childElementCount + ". " : "• ";
    } else html.append(item);
    plain.push(prefix + runs.map((run) => run.text).join(""));
    previous = list;
  }
  data.setData("text/plain", plain.join("\n"));
  data.setData("text/html", html.innerHTML);
}

export function pasteRows(data: DataTransfer, rich: boolean): Row[] {
  const plain = normalize(data.getData("text/plain"));
  const html = data.getData("text/html");
  if (!html || html === plain || (!rich && plain)) return plainRows(plain, rich);
  const template = document.createElement("template");
  template.innerHTML = html;
  const result: Row[] = [];
  let current: Row | undefined;
  function visit(node: Node, marks: TextMark[], list?: List) {
    if (node instanceof Text) {
      if (!current && !node.data.trim()) return;
      if (!current) result.push((current = { inlines: [], list }));
      current.inlines.push(...plainRow(node.data, marks).inlines);
    }
    if (!(node instanceof Element) || node.matches("script,style,template,head")) return;
    const block = node.matches("li,p,div,h1,h2,h3,h4,h5,h6,br,tr,td,section,blockquote");
    if (block) current = undefined;
    if (node.matches("ul,ol"))
      list = { type: node.matches("ol") ? "orderedList" : "unorderedList" };
    const style = (node as HTMLElement).style;
    if (
      node.matches("strong,b") ||
      style?.fontWeight === "bold" ||
      Number(style?.fontWeight) >= 600
    )
      marks = [...new Set<TextMark>([...marks, "bold"])];
    if (node.matches("em,i") || style?.fontStyle === "italic")
      marks = [...new Set<TextMark>([...marks, "italic"])];
    for (const child of node.childNodes) visit(child, marks, list);
    if (block) current = undefined;
  }
  for (const node of template.content.childNodes) visit(node, []);
  const words = (s: string) => s.replace(/^\s*(?:[•-]|\d+\.)\s+/gm, "").replace(/\s/g, "");
  if (plain && words(plain) !== words(result.map(text).join("\n"))) return plainRows(plain, rich);
  return rich ? result : [plainRow(result.map(text).join("\n"))];
}
