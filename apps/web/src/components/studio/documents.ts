import type { Course } from "@paperforge/shared";
import { sourceTitle, type DocSummary as Doc, type Source } from "../../lib/workspace";
import { FileText, ClipboardList, Presentation } from "lucide-react";
export const moduleIcons = { exam: FileText, quiz: ClipboardList, slides: Presentation };
export function deletionWarning(doc: Doc) {
  return "\u201c" + docTitle(doc) + "\u201d and its unsaved changes will be permanently deleted.";
}
export const studio = { exam: "exams", quiz: "quizzes", slides: "slides" };
export function editor(doc: Doc) {
  return "/" + studio[doc.kind] + "/" + encodeURIComponent(doc.id);
}
export function docTitle(doc: Doc) {
  return doc.title.trim() || "Untitled " + (doc.kind === "slides" ? "slide deck" : doc.kind);
}
export function count(n: number, noun: string) {
  return n + " " + noun + (n === 1 ? "" : "s");
}
export function size(doc: Doc) {
  return doc.kind === "slides"
    ? [count(doc.slideCount ?? 0, "slide")]
    : [count(doc.questionCount ?? 0, "question"), count(doc.totalMarks ?? 0, "mark")];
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

function sourceTopic(source: Source) {
  const fileName = source.fileName ?? "";
  const stem = fileName.replace(/\.(pdf|docx|pptx)$/i, "");
  const oldStem = stem.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  const titleText = sourceTitle(source);
  const normalized = titleText.toLowerCase();
  const titleFromFile =
    normalized === fileName.toLowerCase() || normalized === oldStem.toLowerCase()
      ? filenameTitle(stem)
      : titleText;
  const trimmed = titleFromFile
    .replace(/^[a-z]{2,6}\s*\d{3,5}[a-z]?\b[\s:–—_-]*/i, "")
    .replace(/\s*[:–—-]?\s+lecture(?:\s+notes)?$/i, "")
    .trim();
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

const connectingWords =
  /^(?:\P{L}+|a|an|and|at|by|for|from|in|of|on|or|the|to|with|dan|di|untuk|yang|week|lecture|chapter|topic|unit|part|section|module|lesson|notes?|slides?|introduction|overview|revision)$/iu;
/** The longest run of words that every title has, without numbers or filler at either end. */
function sharedTopic(topics: string[]) {
  const [first = [], ...others] = topics.map((topic) => topic.split(/[\s:–—]+/).filter(Boolean));
  const rest = others.map((words) => " " + words.join(" ").toLowerCase() + " ");
  let best: string[] = [];
  for (let start = 0; start < first.length; start++) {
    for (let end = start + best.length + 1; end <= first.length; end++) {
      const words = first.slice(start, end);
      if (!rest.every((title) => title.includes(" " + words.join(" ").toLowerCase() + " "))) break;
      if (!connectingWords.test(words[0]!) && !connectingWords.test(words.at(-1)!)) best = words;
    }
  }
  const topic = best.join(" ");
  return topic.charAt(0).toUpperCase() + topic.slice(1);
}

// Course codes use SQLite NOCASE, which folds ASCII letters.
const courseKey = (code?: string | null) =>
  code?.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

function sharedCourse(sources: Source[], courses: Course[]) {
  const code = sources[0]?.courseCode;
  const key = courseKey(code);
  if (!code || sources.some((source) => courseKey(source.courseCode) !== key)) return "";
  return courses.find((course) => courseKey(course.code) === key)?.title ?? code;
}

export function suggestTitle(
  kind: Doc["kind"],
  sources: Source[],
  docs: Doc[],
  courses: Course[] = [],
) {
  if (!sources.length) return "";
  const topics = sources.map(sourceTopic);
  const topic =
    sources.length === 1 ? topics[0]! : sharedTopic(topics) || sharedCourse(sources, courses);
  const pastPaper = sources.every((source) => source.category === "Past paper");
  const base =
    kind === "exam"
      ? /\bfinal\b/i.test(topic) && pastPaper
        ? "Final examination"
        : /\bmid[\s-]?(?:term|semester)\b/i.test(topic) && pastPaper
          ? "Mid-semester test"
          : topic && !/\b(?:exam(?:ination)?|test)(?:\s+\d+)?$/i.test(topic)
            ? topic + " test"
            : topic || "Class test"
      : kind === "quiz"
        ? /\bquiz(?:\s+\d+)?$/i.test(topic)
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
