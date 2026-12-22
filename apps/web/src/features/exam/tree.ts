import { letters, questionLabel } from "@paperforge/shared";
import type { ExamDoc, ExamNode } from "../../lib/workspace/types";

// The server restarts question numbers in each section of the PDF.
export function numbered(doc: ExamDoc) {
  return doc.sections.map((section, i) => ({
    section,
    label: letters(i),
    questions: section.items.map((q, index) => ({ q, n: index + 1 })),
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
