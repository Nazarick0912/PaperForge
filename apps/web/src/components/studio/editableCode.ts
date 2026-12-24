import { inlineSegments, type InlinePiece } from "@paperforge/shared";

type Leaf = Text | HTMLElement;
const wrappers = ".ed-code,.ed-code-mark,.ed-code-open";

function leaves(root: Node): Leaf[] {
  return Array.from(root.childNodes).flatMap((child) =>
    child instanceof Text || (child instanceof HTMLElement && child.matches("[data-latex],br"))
      ? [child]
      : leaves(child),
  );
}
const length = (leaf: Leaf) => (leaf instanceof Text ? leaf.length : 1);
const segmentsIn = (root: Node) =>
  inlineSegments(leaves(root), (leaf) => (leaf instanceof Text ? leaf.data : undefined));
const inside = ({ run }: InlinePiece<Leaf>, wrapper: string) =>
  run.parentElement?.closest(wrapper) ?? null;

/** Chrome copies the look of deleted text, such as a hidden backtick, to the text typed over it. */
const copiedStyles = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>("font,span[style]")).filter(
    (el) => !el.closest("[data-latex]") && !el.style.fontWeight && !el.style.fontStyle,
  );

function isDecorated(root: HTMLElement, segments: ReturnType<typeof segmentsIn>) {
  return (
    !copiedStyles(root).length &&
    root.querySelectorAll(".ed-code").length === segments.filter(({ code }) => code).length &&
    segments.every(({ code, pieces }) => {
      const wrapper = code ? inside(pieces[0]!, ".ed-code") : null;
      return pieces.every(
        (piece) =>
          inside(piece, ".ed-code") === wrapper &&
          !!inside(piece, ".ed-code-mark") === piece.marker &&
          (!code || (wrapper && piece.run instanceof Text && piece.run.data === piece.text)),
      );
    })
  );
}

function offsetOf(root: HTMLElement, node: Node, offset: number) {
  const before = new Range();
  before.setStart(root, 0);
  before.setEnd(node, offset);
  return leaves(before.cloneContents()).reduce((total, leaf) => total + length(leaf), 0);
}
function pointAt(root: HTMLElement, offset: number): [Node, number] {
  for (const leaf of leaves(root)) {
    if (leaf instanceof Text && offset <= leaf.length) return [leaf, offset];
    if (!offset) return [leaf.parentNode!, Array.from(leaf.parentNode!.childNodes).indexOf(leaf)];
    offset -= length(leaf);
  }
  return [root, root.childNodes.length];
}

/**
 * Shows the text between paired backticks as code in an editable field. The backticks stay in the
 * text, so reading the field back, copying and deleting all work on what the author typed.
 */
export function decorateCode(root: HTMLElement) {
  if (isDecorated(root, segmentsIn(root))) return;
  const selection = window.getSelection();
  const { anchorNode, focusNode } = selection ?? {};
  // Setting a selection focuses the field, so leave a field alone when the author is elsewhere.
  const selected =
    root.contains(document.activeElement) &&
    anchorNode &&
    focusNode &&
    root.contains(anchorNode) &&
    root.contains(focusNode)
      ? ([
          offsetOf(root, anchorNode, selection!.anchorOffset),
          offsetOf(root, focusNode, selection!.focusOffset),
        ] as const)
      : undefined;

  for (const wrapper of [...root.querySelectorAll(wrappers), ...copiedStyles(root)])
    wrapper.replaceWith(...wrapper.childNodes);
  root.normalize();
  const rest = new Map<Leaf, Text>();
  for (const { code, pieces } of segmentsIn(root)) {
    const nodes = pieces.map(({ run, text, marker }) => {
      if (!(run instanceof Text)) return run;
      const node = rest.get(run) ?? run;
      if (node.length > text.length) rest.set(run, node.splitText(text.length));
      if (!marker) return node;
      const mark = document.createElement("span");
      mark.className = "ed-code-mark";
      node.replaceWith(mark);
      mark.append(node);
      return mark;
    });
    if (!code) continue;
    const range = new Range();
    range.setStartBefore(nodes[0]!);
    range.setEndAfter(nodes.at(-1)!);
    const wrapper = document.createElement("code");
    wrapper.className = "ed-code";
    wrapper.append(range.extractContents());
    range.insertNode(wrapper);
  }
  // Code that starts or ends inside formatted text can leave an empty wrapper beside it.
  for (const wrapper of root.querySelectorAll("strong,em,b,i,[data-literal]"))
    if (!leaves(wrapper).some(length)) wrapper.remove();

  if (selected)
    selection!.setBaseAndExtent(...pointAt(root, selected[0]), ...pointAt(root, selected[1]));
}

/** An input method can write beside a hidden backtick. Moving that text now would end the composition. */
export function showComposition(root: HTMLElement) {
  for (const mark of root.querySelectorAll(".ed-code-mark"))
    if (/[^` ]/.test(mark.textContent)) mark.className = "ed-code-open";
}
