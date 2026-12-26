import { listPrefix } from "../../lib/workspace/rich-text";

// A display equation saves as its own block, so its row can hold nothing else. The
// chip looks like a separate line either way. The line breaks must be in the text.

const displays = (root: ParentNode) =>
  root.querySelectorAll<HTMLElement>('[data-latex][data-display="true"]');

export function displaysIn(node: Node) {
  if (node instanceof HTMLElement && node.dataset.display === "true") return [node];
  return node instanceof DocumentFragment ? Array.from(displays(node)) : [];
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
  }
}

/** Removes the rest of a row if it is blank, so that no empty paragraph is left behind.
 * Returns the list marker it removed. */
function clearBlank(chip: HTMLElement, back: boolean) {
  const near = back ? chip.previousSibling : chip.nextSibling;
  if (!(near instanceof Text)) return "";
  const at = back ? near.data.lastIndexOf("\n") : near.data.indexOf("\n");
  if (at < 0 && neighbour(near, back)) return "";
  const start = back ? at + 1 : 0;
  const text = near.data.slice(start, back || at < 0 ? undefined : at);
  const marker = (back && listPrefix.exec(text)?.[0]) || "";
  if (text.slice(marker.length).trim()) return "";
  near.deleteData(start, text.length);
  return marker;
}

/** Gives a newly placed display equation a row of its own. */
export function isolate(root: HTMLElement, chip: HTMLElement) {
  lift(root, chip);
  root.normalize();
  clearBlank(chip, false);
  const marker = clearBlank(chip, true);
  // Keep the text after the caret in its list. The equation goes above that item.
  if (marker && occupied(chip, false)) chip.after(marker);
  separate(chip);
}

/** Closes the row of an equation that is about to be removed. */
export function closeRow(chip: HTMLElement) {
  if (chip.dataset.display !== "true" || occupied(chip, true) || occupied(chip, false)) return;
  const before = lineBreak(chip, true);
  if (before) before.deleteData(before.length - 1, 1);
  else lineBreak(chip, false)?.deleteData(0, 1);
}
