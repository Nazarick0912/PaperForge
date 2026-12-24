import { letters, questionLabel, sectionStarts } from "@paperforge/shared";
import type { ExamDoc, ExamNode } from "../../lib/workspace/types";

/** `index` is the place in the section. `n` is the number printed on the paper. */
export function numbered(doc: ExamDoc) {
  const starts = sectionStarts(doc);
  return doc.sections.map((section, i) => ({
    section,
    label: letters(i),
    questions: section.items.map((q, index) => ({ q, index, n: starts[i]! + index + 1 })),
  }));
}
export type Branch = {
  node: ExamNode;
  path: number[];
  label: string;
  fullLabel: string;
  name: string;
  children: Branch[];
};
export function tree(q: ExamNode, n = 1): Branch {
  function build(node: ExamNode, path: number[], parent = ""): Branch {
    const label = questionLabel(path.at(-1) ?? n - 1, path.length);
    const fullLabel = parent + label;
    return {
      node,
      path,
      label,
      fullLabel,
      name: "Question " + fullLabel,
      children:
        node.kind === "group"
          ? node.children.map((child, i) => build(child, [...path, i], fullLabel))
          : [],
    };
  }
  return build(q, []);
}
export function walk(root: Branch): Branch[] {
  return [root, ...root.children.flatMap(walk)];
}
