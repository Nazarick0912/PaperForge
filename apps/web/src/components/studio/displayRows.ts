import { listPrefix } from "../../lib/workspace/rich-text";

// A display equation saves as its own block, so its row can hold nothing else. The
// chip looks like a separate line either way. The line breaks must be in the text.

const displays = (root: ParentNode) =>
  root.querySelectorAll<HTMLElement>('[data-latex][data-display="true"]');

const isDisplay = (node?: Node | null): node is HTMLElement =>
  node instanceof HTMLElement && node.dataset.display === "true";

export function displaysIn(node: Node) {
  if (isDisplay(node)) return [node];
  return node instanceof DocumentFragment ? Array.from(displays(node)) : [];
}

/** Drops line breaks copied along with an equation at either end. It gets its own anyway. */
export function trimBreaks(node: Node) {
  const [first, last] = [node.firstChild, node.lastChild];
  for (const [edge, chip] of [
    [first, first?.nextSibling],
    [last, last?.previousSibling],
  ])
    if (edge instanceof Text && /^\n+$/.test(edge.data) && isDisplay(chip)) edge.remove();
}

function neighbour(chip: Node, back: boolean) {
  let near = back ? chip.previousSibling : chip.nextSibling;
  while (near instanceof Text && !near.length)
    near = back ? near.previousSibling : near.nextSibling;
  return near;
}

/** The text node that ends (or starts) with the line break beside an equation.
 * A line break inside bold or italic text belongs to that text and does not end the row. */
function lineBreak(chip: Node, back: boolean) {
  const near = neighbour(chip, back);
  if (near instanceof Text && (back ? near.data.endsWith("\n") : near.data.startsWith("\n")))
    return near;
}

function occupied(chip: Node, back: boolean) {
  const near = neighbour(chip, back);
  return !!near && !(near instanceof HTMLBRElement) && !lineBreak(chip, back);
}

/** Adds the missing line breaks around an equation and returns them. */
function separate(chip: HTMLElement) {
  const added: Text[] = [];
  for (const back of [true, false]) {
    if (!occupied(chip, back)) continue;
    const line = document.createTextNode("\n");
    if (back) chip.before(line);
    else chip.after(line);
    added.push(line);
  }
  return added;
}

export function separateRows(root: HTMLElement) {
  return Array.from(displays(root)).flatMap(separate);
}

function lift(root: HTMLElement, chip: HTMLElement) {
  for (
    let wrapper = chip.parentElement;
    wrapper && wrapper !== root;
    wrapper = chip.parentElement
  ) {
    const tail = new Range();
    tail.selectNodeContents(wrapper);
    tail.setStartAfter(chip);
    const after = wrapper.cloneNode(false) as HTMLElement;
    after.append(tail.extractContents());
    wrapper.after(chip, after);
    for (const half of [wrapper, after])
      if (!half.textContent && !half.querySelector("[data-latex],br")) half.remove();
      // Unlike bold text, inline code is plain text whose line breaks end rows. The field
      // shows any remaining backtick pairs as code again when it loses focus.
      else if (half.matches("code,.ed-code-mark")) half.replaceWith(...half.childNodes);
  }
}

const endsRow = (near: Node | null) => !near || near instanceof HTMLBRElement || isDisplay(near);

/** The rest of the row on one side of a node, if it is blank or only a list marker.
 * Blank bold and italic text counts, since it cannot be saved as a paragraph either. */
function blankRest(from: Node, back: boolean) {
  const clear: (() => void)[] = [];
  let marker = "";
  for (let near = neighbour(from, back); near && !endsRow(near); near = neighbour(near, back)) {
    const node = near;
    if (node instanceof Text) {
      const at = back ? node.data.lastIndexOf("\n") : node.data.indexOf("\n");
      const start = back ? at + 1 : 0;
      const text = node.data.slice(start, back || at < 0 ? undefined : at);
      if (back && (at >= 0 || endsRow(neighbour(node, back))))
        marker = listPrefix.exec(text)?.[0] ?? "";
      if (text.slice(marker.length).trim()) return;
      clear.push(() => node.deleteData(start, text.length));
      if (at >= 0) break;
    } else {
      if (!(node instanceof HTMLElement) || node.textContent.trim()) return;
      if (node.matches("[data-latex]") || node.querySelector("[data-latex],br")) return;
      clear.push(() => node.remove());
    }
  }
  return { marker, clear };
}

/** Takes a line break beside an equation out of formatted text, where it would not end the row. */
function takeBreak(chip: HTMLElement, back: boolean) {
  const near = neighbour(chip, back);
  if (!(near instanceof HTMLElement) || near.matches("[data-latex],br")) return;
  const walker = document.createTreeWalker(near, NodeFilter.SHOW_TEXT);
  const text = back ? walker.lastChild() : walker.firstChild();
  if (!(text instanceof Text)) return;
  if (back ? text.data.endsWith("\n") : text.data.startsWith("\n"))
    text.deleteData(back ? text.length - 1 : 0, 1);
}

type Row = { nodes: Node[]; marker?: string; lineBreak?: { text: Text; at: number } };

function readRows(root: HTMLElement) {
  const rows: Row[] = [{ nodes: [] }];
  for (const node of root.childNodes) {
    if (!(node instanceof Text)) {
      const row = rows.at(-1)!;
      row.nodes.push(node);
      if (node.textContent || (node instanceof HTMLElement && node.matches("[data-latex]")))
        row.marker ??= "";
      continue;
    }
    let at = 0;
    for (const [index, line] of node.data.split("\n").entries()) {
      if (index) rows.push({ nodes: [], lineBreak: { text: node, at: at - 1 } });
      const row = rows.at(-1)!;
      row.nodes.push(node);
      if (line) row.marker ??= listPrefix.exec(line)?.[0] ?? "";
      at += line.length + 1;
    }
  }
  return rows;
}

/** Removes empty rows around what was placed, from `first` to `last`. An empty row can only be
 * saved between two lists of the same kind, and splitting a list item can end that. */
function closeGaps(root: HTMLElement, first: Node, last: Node) {
  const rows = readRows(root);
  const from = rows.findIndex((row) => row.nodes.includes(first)) - 2;
  let to = rows.length - 1;
  while (to > 0 && !rows[to]!.nodes.includes(last)) to--;
  for (let i = Math.min(to + 2, rows.length - 1); i >= Math.max(from, 0); i--) {
    if (rows.length === 1 || rows[i]!.marker !== undefined) continue;
    const before = rows[i - 1]?.marker;
    if (before && before === rows[i + 1]?.marker) continue;
    // Remove the later of the two line breaks, so that earlier positions stay correct.
    const next = rows[i + 1];
    const gap = (next ?? rows[i])!.lineBreak!;
    gap.text.deleteData(gap.at, 1);
    if (next) next.lineBreak = rows[i]!.lineBreak;
    rows.splice(i, 1);
  }
}

/** Puts a list marker back at the start of the row that holds `node`. */
function restoreMarker(node: Node, marker: string) {
  for (let near: Node = node; ;) {
    if (near instanceof Text) {
      const start = near.data.lastIndexOf("\n") + 1;
      if (start) {
        if (!listPrefix.test(near.data.slice(start))) near.insertData(start, marker);
        return;
      }
    }
    const before = neighbour(near, true);
    if (isDisplay(near)) near.after(marker);
    else if (!endsRow(before)) {
      near = before!;
      continue;
    } else if (!(near instanceof Text && listPrefix.test(near.data)))
      near.parentNode!.insertBefore(document.createTextNode(marker), near);
    return;
  }
}

/** Gives newly placed display equations rows of their own. `first` and `last` are the ends
 * of what was placed with them. Returns the caret position after it. */
export function isolate(root: HTMLElement, chips: HTMLElement[], first: Node, last: Node) {
  for (const chip of chips) lift(root, chip);
  const caret = new Range();
  caret.setStartAfter(last);
  caret.collapse(true);
  let marker = "";
  for (const [index, chip] of chips.entries()) {
    const before = blankRest(chip, true);
    for (const clear of [...(before?.clear ?? []), ...(blankRest(chip, false)?.clear ?? [])])
      clear();
    if (!index) marker = before?.marker ?? "";
  }
  // Clearing a blank row can remove the end of what was placed. The equation is then the end.
  function outermost(node: Node, fallback: HTMLElement) {
    let at = node;
    while (at.parentNode && at.parentNode !== root) at = at.parentNode;
    return at.parentNode ? at : fallback;
  }
  const end = outermost(last, chips.at(-1)!);
  for (const chip of chips) {
    takeBreak(chip, true);
    takeBreak(chip, false);
  }
  // The marker belongs to the text after the caret. Keep that text in its list. It may be
  // in the same bold or italic run as the last text placed.
  const run = caret.cloneRange();
  run.setEndAfter(end);
  if (marker && (run.toString().trim() || !blankRest(end, false))) restoreMarker(end, marker);
  for (const chip of chips) separate(chip);
  closeGaps(root, outermost(first, chips[0]!), end);
  return caret;
}

/** Closes the row of an equation that is about to be removed. */
export function closeRow(chip: HTMLElement) {
  if (chip.dataset.display !== "true" || occupied(chip, true) || occupied(chip, false)) return;
  const before = lineBreak(chip, true);
  if (before) before.deleteData(before.length - 1, 1);
  else lineBreak(chip, false)?.deleteData(0, 1);
}
