import type { SlideContent, TextInlineNode, TextMark } from "@paperforge/shared";
import { richTextToSlideContent, slideContentToRichText } from "../../lib/workspace";

type List = { type: "orderedList" | "unorderedList"; joinsBefore?: boolean; joinsAfter?: boolean };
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
  const before = rows.slice(0, a.index),
    after = rows.slice(b.index + 1);
  const left = before.at(-1)?.list,
    right = after[0]?.list;
  const head = first.list,
    tail = last.list;
  if (head?.joinsBefore && left?.type === head.type) {
    for (const row of middle) if (row.list === head) row.list = left;
  }
  if (tail?.joinsAfter && right?.type === tail.type) {
    for (let i = 0; i < after.length && after[i]?.list === right; i++)
      after[i] = { ...after[i]!, list: last.list };
  }
  first.list ??= a.row.list;
  first.inlines = compact([...slice(a.row, 0, a.at), ...first.inlines]);
  last.inlines = compact([...last.inlines, ...slice(b.row, b.at)]);
  return [...before, ...middle, ...after];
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
  for (const mark of marks?.slice().reverse() ?? []) {
    const tag = document.createElement(mark === "bold" ? "strong" : "em");
    tag.appendChild(node);
    node = tag;
  }
  return node;
}

function clipboardText(rows: Row[]) {
  let number = 0;
  return rows
    .map((row, index) => {
      if (!row.list) return text(row);
      if (row.list !== rows[index - 1]?.list) number = 0;
      const prefix = row.list.type === "orderedList" ? ++number + ". " : "• ";
      return prefix + text(row);
    })
    .join("\n");
}

export function copyRows(
  data: Pick<DataTransfer, "setData">,
  rows: Row[],
  { start, end }: Selection,
) {
  const a = locate(rows, start),
    b = locate(rows, end);
  const html = document.createElement("div");
  html.dataset.slideFragment = "";
  const selected: Row[] = [];
  let previous: List | undefined;
  for (let i = a.index; i <= b.index; i++) {
    const row = rows[i]!;
    const from = i === a.index ? a.at : 0,
      to = i === b.index ? b.at : text(row).length;
    const runs = slice(row, from, to);
    const list =
      a.index !== b.index || (from === 0 && to === text(row).length) ? row.list : undefined;
    const item = document.createElement(list ? "li" : "p");
    item.append(...runs.map(markedText));
    if (list) {
      if (list !== previous)
        html.append(document.createElement(list.type === "orderedList" ? "ol" : "ul"));
      const group = html.lastElementChild!;
      if (i === a.index && rows[i - 1]?.list === list) group.setAttribute("data-joins-before", "");
      if (i === b.index && rows[i + 1]?.list === list) group.setAttribute("data-joins-after", "");
      group.append(item);
    } else html.append(item);
    selected.push({ list, inlines: runs });
    previous = list;
  }
  data.setData("text/plain", clipboardText(selected));
  data.setData("text/html", html.outerHTML);
}

export function pasteRows(data: Pick<DataTransfer, "getData">, rich: boolean): Row[] {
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
    // Even an empty last item carries the selected break before it.
    if (node.matches("li,p") && node.closest("[data-slide-fragment]"))
      result.push((current = { inlines: [], list }));
    if (node.matches("ul,ol"))
      list = {
        type: node.matches("ol") ? "orderedList" : "unorderedList",
        joinsBefore: node.hasAttribute("data-joins-before"),
        joinsAfter: node.hasAttribute("data-joins-after"),
      };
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
  if (
    plain &&
    plain !== clipboardText(result) &&
    words(plain) !== words(result.map(text).join("\n"))
  )
    return plainRows(plain, rich);
  return rich ? result : [plainRow(result.map(text).join("\n"))];
}
