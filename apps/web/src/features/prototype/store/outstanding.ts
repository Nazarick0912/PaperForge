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
        ? doc.sections.flatMap((s) => s.questions)
        : doc.kind === "quiz"
          ? doc.questions
          : doc.slides;
    entries.forEach(({ id }, index) => {
      if (waiting[id]?.pending)
        items.push({
          itemId: id,
          field: "rewrite",
          text:
            (doc.kind === "slides" ? "Slide " : "Question ") +
            (index + 1) +
            " has a rewrite waiting.",
        });
    });
  }
  if (doc.kind !== "slides" && !doc.title.trim())
    items.push({ text: "The " + doc.kind + " needs a title", field: "documentTitle" });
  if (doc.kind === "exam") {
    const questions = doc.sections.flatMap((s) => s.questions);
    if (!questions.length) items.push({ text: "Add the first question", field: "add" });
    questions.forEach((q, index) => {
      const name = "Question " + (index + 1);
      if (!q.stem.trim()) items.push({ itemId: q.id, field: "stem", text: name + " is empty" });
      (q.parts.length ? q.parts : [q]).forEach((part, i) => {
        const label = name + (q.parts.length ? " (" + String.fromCharCode(97 + i) + ")" : "");
        if (q.parts.length && !part.stem.trim())
          items.push({ itemId: q.id, field: "part-" + i, text: label + " is empty" });
        const total = part.marking.reduce((sum, p) => sum + p.marks, 0);
        const empty = part.marking.findIndex((p) => !p.text.trim());
        if (empty >= 0 || total !== part.marks)
          items.push({
            itemId: q.id,
            field: "marking-" + i + "-" + Math.max(empty, 0),
            text:
              label +
              (empty >= 0
                ? " has an empty marking point"
                : !part.marking.length
                  ? " needs marking points"
                  : " has " + total + " of " + part.marks + " marks in the marking scheme"),
          });
      });
    });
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
