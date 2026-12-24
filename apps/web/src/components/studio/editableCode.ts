import { inlineSegments } from "@paperforge/shared";

type Leaf = Text | HTMLElement;
function leaves(root: Node): Leaf[] {
  return Array.from(root.childNodes).flatMap((child) =>
    child instanceof Text || (child instanceof HTMLElement && child.matches("[data-latex],br"))
      ? [child]
      : leaves(child),
  );
}
const segmentsIn = (root: Node) =>
  inlineSegments(leaves(root), (leaf) => (leaf instanceof Text ? leaf.data : undefined));
// A long run may be wider than a narrow answer field. Allow it to wrap.
export function styleCode(wrapper: HTMLElement, paired: boolean) {
  wrapper.classList.toggle("ed-code", paired);
  wrapper.classList.toggle("ed-code-long", paired && wrapper.textContent.length > 24);
}

/** Browser Undo keeps references to the original DOM. Never move or split its nodes on input.
 * If an edit changes the pairs, show the affected markers as plain text until the field blurs. */
export function updateCode(root: HTMLElement) {
  const codes = new Set<Element>();
  let refresh = false;
  for (const { code, pieces } of segmentsIn(root)) {
    if (!code) continue;
    const wrapper = pieces[0]!.run.parentElement?.closest("code");
    if (
      wrapper &&
      wrapper.textContent === pieces.map((piece) => piece.text).join("") &&
      pieces.every(
        ({ run, marker }) =>
          wrapper.contains(run) && !!run.parentElement?.closest(".ed-code-mark") === marker,
      )
    )
      codes.add(wrapper);
    else refresh = true;
  }
  for (const wrapper of root.querySelectorAll("code")) styleCode(wrapper, codes.has(wrapper));
  return refresh;
}

export function overlapsCode(root: HTMLElement, node: Text, from: number, to: number) {
  let offset = 0;
  for (const { code, pieces } of segmentsIn(root)) {
    for (const piece of pieces) {
      if (piece.run !== node) continue;
      const end = offset + piece.text.length;
      if (code && from < end && to > offset) return true;
      // The closing backtick may not have been typed yet.
      if (!code && offset < from && from <= end && node.data[from - 1] === "`") return true;
      offset = end;
    }
  }
  return false;
}
