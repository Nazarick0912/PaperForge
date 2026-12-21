import {
  letters,
  questionLabel,
  type Assessment,
  type ExamAssessment,
  type ExamLeafQuestion,
  type ExamQuestionItem,
  type ExamSection,
  type PortableContent,
  type QuizQuestion,
  type QuizQuestionKind,
} from "@paperforge/shared";

export const id = () => crypto.randomUUID();
export const content = (text = ""): PortableContent => ({
  blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
});
const base = () => ({ id: id(), sourceReferences: [], marksHundredths: 100 });
export function newQuestion(): ExamLeafQuestion {
  return {
    ...base(),
    kind: "question",
    prompt: content(),
    marking: { mode: "descriptive", modelAnswer: content(), guidance: content() },
  };
}
export const newGroup = () => ({
  kind: "group" as const,
  id: id(),
  sourceReferences: [],
  children: [newQuestion()],
});
export const newSection = (): ExamSection => ({
  id: id(),
  title: "New section",
  answeringPolicy: { mode: "all" },
  items: [newQuestion()],
});
export const newExact = () => ({
  mode: "exact" as const,
  acceptedAnswers: [""],
  matchingPolicy: { caseSensitive: false, trimWhitespace: true },
});
export function newQuiz(kind: QuizQuestionKind): QuizQuestion {
  const common = { ...base(), explanation: content() };
  const prompt = content();
  switch (kind) {
    case "mcq": {
      const options = [
        { id: id(), content: content() },
        { id: id(), content: content() },
      ];
      return { ...common, kind, prompt, options, correctOptionId: options[0]!.id };
    }
    case "trueFalse":
      return { ...common, kind, prompt, correctAnswer: true };
    case "fillInBlank": {
      const { acceptedAnswers, matchingPolicy } = newExact();
      return {
        ...common,
        kind,
        blankSentence: { before: [{ type: "text", text: "" }], after: [] },
        acceptedAnswers,
        matchingPolicy,
      };
    }
    case "shortAnswer":
      return { ...common, kind, prompt, answer: newExact() };
  }
}

export function move<T>(list: T[], index: number, delta: number) {
  const next = list.slice();
  const target = index + delta;
  if (index < 0 || target < 0 || index >= list.length || target >= list.length) return list;
  next.splice(target, 0, ...next.splice(index, 1));
  return next;
}
export function replace<T>(list: T[], index: number, value: T) {
  return list.map((v, i) => (i === index ? value : v));
}
export type EditNode = ExamSection | ExamQuestionItem | QuizQuestion;
export type Row = {
  node: EditNode;
  label: string;
  level: number;
  index: number;
  count: number;
  parentId?: string;
  canIndent?: boolean;
  canOutdent?: boolean;
};

export function outline(a: Assessment) {
  const rows: Row[] = [];
  function examItems(items: ExamQuestionItem[], depth: number, parentId: string) {
    items.forEach((node, index) => {
      const previous = items[index - 1];
      const fits =
        depth === 0
          ? node.kind === "question" || node.children.every((c) => c.kind === "question")
          : depth === 1 && node.kind === "question";
      rows.push({
        node,
        index,
        parentId,
        count: items.length,
        level: depth + 1,
        label: questionLabel(index, depth),
        canIndent: fits && previous?.kind === "group",
        canOutdent: depth > 0 && items.length > 1,
      });
      if (node.kind === "group") examItems(node.children, depth + 1, node.id);
    });
  }
  if (a.kind === "exam")
    a.sections.forEach((node, index) => {
      rows.push({
        node,
        label: "Section " + letters(index),
        level: 0,
        index,
        count: a.sections.length,
      });
      examItems(node.items, 0, node.id);
    });
  else
    a.questions.forEach((node, index) =>
      rows.push({ node, label: "Q" + (index + 1), level: 0, index, count: a.questions.length }),
    );
  return rows;
}

// Work on a fresh tree. The outline constrains moves to the two supported subgroup levels.
function siblings(a: ExamAssessment, parentId: string) {
  for (const section of a.sections) {
    if (section.id === parentId) return section.items;
    for (const item of section.items) {
      if (item.kind === "question") continue;
      if (item.id === parentId) return item.children;
      for (const child of item.children)
        if (child.kind === "group" && child.id === parentId) return child.children;
    }
  }
  throw new Error("Unknown question parent");
}
type Action = "up" | "down" | "remove" | "indent" | "outdent" | EditNode;
export function edit(a: Assessment, key: string, action: Action): Assessment {
  const copy = structuredClone(a);
  const rows = outline(copy);
  const row = rows.find((r) => r.node.id === key);
  if (!row) return a;
  const { index, parentId } = row;
  const list: EditNode[] =
    copy.kind === "quiz" ? copy.questions : parentId ? siblings(copy, parentId) : copy.sections;
  if (typeof action === "object") {
    if (
      action.id !== key ||
      ("kind" in row.node ? row.node.kind : null) !== ("kind" in action ? action.kind : null)
    )
      return a;
    list[index] = action;
  } else if (action === "remove") {
    if (list.length === 1) return a;
    list.splice(index, 1);
  } else if (action === "up" || action === "down") {
    const reordered = move(list, index, action === "up" ? -1 : 1);
    list.splice(0, list.length, ...reordered);
  } else if (action === "indent" && row.canIndent && copy.kind === "exam") {
    const children: ExamQuestionItem[] = siblings(copy, list[index - 1]!.id);
    children.push(row.node as ExamQuestionItem);
    list.splice(index, 1);
  } else if (action === "outdent" && row.canOutdent && copy.kind === "exam") {
    const parent = rows.find((r) => r.node.id === parentId)!;
    const outer: ExamQuestionItem[] = siblings(copy, parent.parentId!);
    outer.splice(parent.index + 1, 0, row.node as ExamQuestionItem);
    list.splice(index, 1);
  } else return a;
  return copy;
}
