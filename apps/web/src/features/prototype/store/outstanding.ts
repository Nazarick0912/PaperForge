import { hasCorrectAnswer, numbered, walk, tree, scored, solutionCell, letter } from "../exam/tree";
import type { Workspace } from "./workspace";
import type { Doc, QuizQuestion, Slide } from "../types";
import { paperMarks } from "./marks";

export type Outstanding = { itemId?: string; field?: string; text: string };

export function quizIssues(q: QuizQuestion) {
  const result: { field: string; text: string }[] = [];
  if (!q.prompt.trim()) result.push({ field: "prompt", text: "Write a question" });
  if (q.type === "mcq") {
    const choices = q.choices.map((c) => c.text.trim().toLowerCase());
    if (choices.includes("")) result.push({ field: "choices", text: "Complete the choices" });
    else if (new Set(choices).size !== choices.length)
      result.push({ field: "choices", text: "Use different choices" });
    if (!q.choices.some((c) => c.id === q.correctChoiceId))
      result.push({ field: "correct", text: "Pick the correct answer" });
  }
  if (q.type === "fillBlank") {
    if (q.prompt.trim() && !q.prompt.includes("____"))
      result.push({ field: "prompt", text: "Use ____ for the blank" });
    if (!q.answers.some((answer) => answer.trim()))
      result.push({ field: "accepted", text: "Add an accepted answer" });
  }
  if (q.type === "shortAnswer" && !q.modelAnswer.trim())
    result.push({ field: "model", text: "Add a model answer" });
  if (!q.explanation.trim()) result.push({ field: "explanation", text: "Add an explanation" });
  return result;
}

function emptyBody(s: Slide) {
  switch (s.layout) {
    case "bullets":
      return !s.bullets.some((line) => line.trim());
    case "two-column":
      return ![...s.left, ...s.right].some((line) => line.trim());
    case "callout":
      return !s.statement.trim() && !s.support.trim();
    // A title alone is a cover. The diagram itself is content.
    case "title":
    case "diagram":
      return false;
  }
}

export function outstanding(doc: Doc, reviews?: Workspace["reviews"]): Outstanding[] {
  const items: Outstanding[] = [];
  const waiting = reviews?.[doc.id];
  if (waiting) {
    const entries =
      doc.kind === "exam"
        ? numbered(doc).flatMap((s) => s.questions.map(({ q, n }) => ({ id: q.id, n })))
        : doc.kind === "quiz"
          ? doc.questions
          : doc.slides;
    entries.forEach((entry, index) => {
      const { id } = entry;
      if (waiting[id]?.pending)
        items.push({
          itemId: id,
          field: "rewrite",
          text:
            (doc.kind === "slides" ? "Slide " : "Question ") +
            ("n" in entry ? entry.n : index + 1) +
            " has a rewrite waiting.",
        });
    });
  }
  if (doc.kind !== "slides" && !doc.title.trim())
    items.push({ text: "The " + doc.kind + " needs a title", field: "documentTitle" });
  if (doc.kind === "exam") {
    doc.instructions.forEach(({ text, malay }, i) => {
      if (doc.format.bilingual && text.trim() && !malay.trim())
        items.push({
          text: "Instruction " + (i + 1) + " needs a Malay version",
          field: "malay-" + i,
        });
    });
    const questions = numbered(doc).flatMap((s) => s.questions);
    if (!questions.length) items.push({ text: "Add the first question", field: "add" });
    for (const { q, n } of questions) {
      const name = "Question " + n;
      const issue = (field: string, text: string) => items.push({ itemId: q.id, field, text });
      q.scenario?.forEach((b, i) => {
        if (!b.text.trim()) issue("scenario-" + i, name + " has an empty scenario block");
      });
      const obj = q.objective;
      if (obj) {
        const values = obj.choices.map((c) => c.text.trim().toLowerCase());
        values.forEach((v, i) => {
          const label = name + " option " + letter(i);
          if (!v) issue("option-" + i, label + " is empty");
          else if (values.indexOf(v) !== i) issue("option-" + i, label + " repeats an option");
        });
        if (!hasCorrectAnswer(obj)) issue("marking-correct", name + " needs a correct answer");
      }
      for (const branch of walk(tree(q, n))) {
        const { node: p, name: label, path, children } = branch;
        const key = path.join("-") || "0";
        if (!children.length && !p.stem.trim())
          issue(path.length ? "part-" + key : "stem", label + " is empty");
        for (const table of p.tables ?? []) {
          const r = table.rows.findIndex((row) =>
            row.some((v, c) => solutionCell(table, c) && !v.trim()),
          );
          if (r >= 0) {
            const c = table.rows[r]!.findIndex((v, i) => solutionCell(table, i) && !v.trim());
            issue(
              "marking-cell-" + table.id + "-" + r + "-" + c,
              label + " needs a table solution",
            );
          }
        }
        if (!scored(branch)) continue;
        if (p.marks <= 0) issue("score-" + p.id, label + " needs at least 1 mark");
        if (obj && !p.marking.length) continue;
        const points = children.length ? children : [branch];
        const all = points.flatMap((b) => b.node.marking);
        const empty = points.find((b) => b.node.marking.some((m) => !m.text.trim()));
        const total = all.reduce((sum, m) => sum + m.marks, 0);
        if (empty || total !== p.marks) {
          const target = empty ?? points[0]!;
          issue(
            "marking-" +
              (target.path.join("-") || "0") +
              "-" +
              Math.max(
                0,
                target.node.marking.findIndex((m) => !m.text.trim()),
              ),
            label +
              (empty
                ? " has an empty marking point"
                : !all.length
                  ? " needs marking points"
                  : " has " + total + " of " + p.marks + " marks in the marking scheme"),
          );
        }
      }
    }
    const gap = doc.targetMarks - paperMarks(doc);
    if (gap)
      items.push({
        field: "marks",
        text:
          Math.abs(gap) +
          (Math.abs(gap) === 1 ? " mark" : " marks") +
          (gap > 0 ? " short of " : " over ") +
          doc.targetMarks,
      });
  } else if (doc.kind === "quiz") {
    if (!doc.questions.length) items.push({ text: "Add the first question", field: "add" });
    doc.questions.forEach((q, i) => {
      for (const { field, text } of quizIssues(q))
        items.push({ itemId: q.id, field, text: "Question " + (i + 1) + "\u00a0· " + text });
    });
  } else {
    if (!doc.title.trim()) items.push({ text: "The slide deck needs a title", field: "deckTitle" });
    if (!doc.slides.length) items.push({ text: "Add the first slide", field: "add" });
    doc.slides.forEach((s, i) => {
      const label = "Slide " + (i + 1);
      if (!s.title.trim())
        items.push({ itemId: s.id, field: "title", text: label + " needs a title" });
      else if (emptyBody(s)) items.push({ itemId: s.id, field: "body", text: label + " is empty" });
    });
  }
  return items;
}

export function effectiveDoc<T extends Doc>(doc: T, reviews?: Workspace["reviews"]): T {
  return doc.status === "ready" && outstanding(doc, reviews).length
    ? { ...doc, status: "draft" }
    : doc;
}

export function issueSearch(doc: Doc, item: Outstanding) {
  const params = new URLSearchParams();
  if (item.itemId) params.set(doc.kind === "slides" ? "slide" : "q", item.itemId);
  if (item.field) params.set("field", item.field);
  return params.toString();
}
