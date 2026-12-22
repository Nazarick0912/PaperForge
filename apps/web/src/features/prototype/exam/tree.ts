import type { ExamPaper, ExamPart, ExamQuestion, PaperTable } from "../types";

export function numbered(doc: ExamPaper) {
  let n = 0;
  return doc.sections.map((section) => {
    if (doc.format.restartNumbering) n = 0;
    return { section, questions: section.questions.map((q) => ({ q, n: ++n })) };
  });
}
export const letter = (i: number) => String.fromCharCode(97 + i);
function roman(n: number): string {
  for (const [value, symbol] of [
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ] as const)
    if (n >= value) return symbol + roman(n - value);
  return "";
}
export interface Branch {
  node: ExamPart;
  path: number[];
  label: string;
  fullLabel: string;
  name: string;
  shared: boolean;
  children: Branch[];
}
export function tree(q: ExamQuestion, n = 1): Branch {
  function build(node: ExamPart, path: number[], parentLabel = "", shared = false): Branch {
    const index = path.at(-1);
    const label =
      index === undefined
        ? n + "."
        : "(" + (path.length === 1 ? letter(index) : roman(index + 1)) + ")";
    const fullLabel = parentLabel + (path.length ? label : "");
    const children = path.length ? node.subparts : q.parts;
    return {
      node,
      path,
      label,
      fullLabel,
      name: "Question " + n + (fullLabel ? " " + fullLabel : ""),
      shared,
      children:
        children?.map((p, i) => build(p, [...path, i], fullLabel, !!node.sharedMarks)) ?? [],
    };
  }
  return build(q, []);
}
export function walk(root: Branch): Branch[] {
  return [root, ...root.children.flatMap(walk)];
}
export function leaves(q: ExamQuestion) {
  return walk(tree(q))
    .filter((p) => !p.children.length)
    .map((p) => p.node);
}
export function scored(branch: Branch) {
  return !branch.shared && (!branch.children.length || branch.node.sharedMarks);
}
export function hasCorrectAnswer(obj: NonNullable<ExamQuestion["objective"]>) {
  const correct = obj.choices.filter((c) => c.id === obj.correctId);
  return !!obj.correctId && correct.length === 1 && !!correct[0]!.text.trim();
}
export function printsLabels(table: PaperTable) {
  return table.labels && (table.columnIds?.[0] ?? "0") === (table.labelColumnId ?? "0");
}
export const solutionCell = (table: PaperTable, c: number) =>
  table.kind === "answer" && (c !== 0 || !printsLabels(table));
export const pointSum = (p: ExamPart) => p.marking.reduce((sum, m) => sum + m.marks, 0);

export function toggleShared(p: ExamPart) {
  const children = p.subparts ?? [];
  if (!children.length || (p.sharedMarks && p.marks < children.length)) return false;
  if (!p.sharedMarks) {
    p.marks = children.reduce((sum, c) => sum + c.marks, 0);
    children.forEach((c) => {
      c.marks = 0;
    });
  } else {
    const weights = children.map(pointSum);
    const total = weights.reduce((n, w) => n + w, 0);
    let left = p.marks,
      remaining = total;
    children.forEach((c, i) => {
      const weight = weights[i]!;
      const count = children.length - i;
      const share = Math.round(remaining ? (left * weight) / remaining : left / count);
      c.marks = Math.max(1, Math.min(share, left - (count - 1)));
      left -= c.marks;
      remaining -= weight;
    });
    p.marks = 0;
  }
  p.sharedMarks = !p.sharedMarks;
  return true;
}

export function addChild(p: ExamPart, children: ExamPart[]) {
  if (!children.length) {
    children.push({
      id: crypto.randomUUID(),
      stem: p.stem,
      marking: p.marking,
      marks: p.marks,
      answerLines: p.answerLines,
    });
    Object.assign(p, { stem: "", marks: 0, marking: [], answerLines: 0 });
  }
  children.push({
    id: crypto.randomUUID(),
    stem: "",
    marks: p.sharedMarks ? 0 : 2,
    marking: [],
    answerLines: 3,
  });
}
