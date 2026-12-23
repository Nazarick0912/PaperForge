const groupSelector = ".ed-text-group";

export function textPieces(text: string, pattern: RegExp) {
  return text.split(pattern).map((text, index) => ({ text, grouped: index % 2 === 1 }));
}

function isTextPiece(node: ChildNode) {
  return node instanceof Text || (node instanceof HTMLElement && node.matches(groupSelector));
}

export function groupEditableText(root: HTMLElement, pattern: RegExp) {
  const selection = window.getSelection();
  let anchor = selection?.anchorNode;
  let focus = selection?.focusNode;
  let anchorOffset = selection?.anchorOffset ?? 0;
  let focusOffset = selection?.focusOffset ?? 0;
  let restore = false;
  let first = root.firstChild;
  while (first) {
    if (!isTextPiece(first)) {
      first = first.nextSibling;
      continue;
    }
    const run = [first];
    let next = first.nextSibling;
    while (next && isTextPiece(next)) {
      run.push(next);
      next = next.nextSibling;
    }
    first = next;
    const pieces = textPieces(run.map((node) => node.textContent).join(""), pattern).filter(
      ({ text }) => text,
    );
    if (!run.some((node) => node instanceof HTMLElement) && !pieces.some((p) => p.grouped))
      continue;
    if (
      pieces.length === run.length &&
      pieces.every(
        ({ text, grouped }, i) =>
          run[i]!.textContent === text && run[i] instanceof HTMLElement === grouped,
      )
    )
      continue;

    const replacement = pieces.map(({ text, grouped }) => {
      const content = document.createTextNode(text);
      const wrapper = grouped ? document.createElement("span") : undefined;
      if (wrapper) {
        wrapper.className = "ed-text-group";
        wrapper.append(content);
      }
      return { content, node: wrapper ?? content };
    });
    function move(node: Node | null | undefined, offset: number) {
      let position = 0;
      for (const piece of run) {
        if (node && piece.contains(node)) {
          const range = new Range();
          range.selectNodeContents(piece);
          range.setEnd(node, offset);
          position += range.toString().length;
          for (const { content } of replacement) {
            if (position <= content.length) return { node: content, offset: position };
            position -= content.length;
          }
        }
        position += piece.textContent?.length ?? 0;
      }
    }
    const newAnchor = move(anchor, anchorOffset);
    const newFocus = move(focus, focusOffset);
    if (newAnchor) ({ node: anchor, offset: anchorOffset } = newAnchor);
    if (newFocus) ({ node: focus, offset: focusOffset } = newFocus);
    restore ||= !!(newAnchor || newFocus);
    run[0]!.before(...replacement.map(({ node }) => node));
    for (const node of run) node.remove();
  }
  if (restore && anchor && focus)
    selection?.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
}
