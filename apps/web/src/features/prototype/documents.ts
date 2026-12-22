import { paperMarks, quizMarks } from "./store";
import type { Doc, Source } from "./types";

export const studio = { exam: "exams", quiz: "quizzes", slides: "slides" };
export function editor(doc: Doc) {
  return "/prototype/" + studio[doc.kind] + "/" + encodeURIComponent(doc.id);
}
export function docTitle(doc: Doc) {
  return doc.title.trim() || "Untitled " + (doc.kind === "slides" ? "slide deck" : doc.kind);
}
export function count(n: number, noun: string) {
  return n + " " + noun + (n === 1 ? "" : "s");
}
export function size(doc: Doc) {
  if (doc.kind === "slides") return [count(doc.slides.length, "slide")];
  const questions =
    doc.kind === "quiz"
      ? doc.questions.length
      : doc.sections.reduce((n, s) => n + s.questions.length, 0);
  return [
    count(questions, "question"),
    count(doc.kind === "quiz" ? quizMarks(doc) : paperMarks(doc), "mark"),
  ];
}

export function filenameTitle(stem: string) {
  const title = stem
    .replace(/([\p{Lu}])([\p{Lu}][\p{Ll}])/gu, "$1 $2")
    .replace(
      /([\p{Ll}\d])([\p{Lu}][\p{Ll}])/gu,
      (_, before: string, after: string) => before + " " + after.toLowerCase(),
    )
    .replace(/[_–—-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+(?:v(?:ersion\s*)?\d+(?:\.\d+)*(?:\s+final)?|final\s+v\d+(?:\.\d+)*)$/i, "")
    .replace(/\b(week|lecture|chapter|topic)(\d+)\b/gi, "$1 $2");
  return title.charAt(0).toUpperCase() + title.slice(1);
}

export function suggestTitle(kind: Doc["kind"], source: Source | undefined, docs: Doc[]) {
  if (!source) return "";
  const stem = source.filename.slice(0, -source.format.length - 1);
  const oldStem = stem.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  const titleFromFile =
    source.title.toLowerCase() === oldStem.toLowerCase() ? filenameTitle(stem) : source.title;
  const trimmed = titleFromFile
    .replace(/^[a-z]{2,6}\s*\d{3,5}[a-z]?\b[\s:–—_-]*/i, "")
    .replace(/\s*[:–—-]?\s+lecture(?:\s+notes)?$/i, "")
    .trim();
  const topic = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  const base =
    kind === "exam"
      ? /\bfinal\b/i.test(topic) && source.kind === "Past paper"
        ? "Final examination"
        : /\bmid[\s-]?(?:term|semester)\b/i.test(topic) && source.kind === "Past paper"
          ? "Mid-semester test"
          : topic && !/\b(?:exam(?:ination)?|test)$/i.test(topic)
            ? topic + " test"
            : topic || "Class test"
      : kind === "quiz"
        ? /\bquiz$/i.test(topic)
          ? topic
          : topic
            ? topic + " quiz"
            : "Quiz"
        : topic || "Slide deck";
  const existing = new Set(docs.map((doc) => doc.title.trim().toLowerCase()));
  let title = base;
  for (let number = 2; existing.has(title.toLowerCase()); number++) {
    title = `${base} (${number})`;
  }
  return title;
}
export function elapsed(timestamp: string, now: number) {
  const minutes = Math.floor((now - Date.parse(timestamp)) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 1440) return count(Math.floor(minutes / 60), "hour") + " ago";
  return count(Math.floor(minutes / 1440), "day") + " ago";
}
