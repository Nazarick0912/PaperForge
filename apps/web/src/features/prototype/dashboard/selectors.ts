import { outstanding, issueSearch } from "../store";
import type { Doc, Source } from "../types";
import { docTitle, editor, count } from "../documents";
export { docTitle, editor, elapsed, size, studio } from "../documents";
function summary(items: ReturnType<typeof outstanding>) {
  if (items.length > 1 && items.every((item) => item.field === "explanation"))
    return count(items.length, "question") + " have no explanation";
  return items[0]?.text;
}
export function issue(doc: Doc) {
  return summary(outstanding(doc));
}
export function needsAttention(docs: Doc[], sources: Source[]) {
  const items: { title: string; note: string; to: string; courseCode: string }[] = [];
  // For a shared deadline, empty drafts come before mark discrepancies and missing feedback.
  function severity(doc: Doc) {
    if (doc.kind === "slides" || (doc.kind === "quiz" && !doc.questions.length)) return 0;
    return doc.kind === "exam" ? 1 : 2;
  }
  const ordered = [...docs].sort(
    (a, b) => (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999") || severity(a) - severity(b),
  );
  for (const doc of ordered) {
    const problems = outstanding(doc);
    const note = summary(problems);
    if (!note || !problems[0]) continue;
    const to = editor(doc) + "?" + issueSearch(doc, problems[0]);
    items.push({ title: docTitle(doc), note, to, courseCode: doc.courseCode });
  }
  for (const source of sources) {
    if (source.status === "check")
      items.push({
        title: source.title,
        courseCode: source.courseCode,
        note:
          source.statusNote?.replace("Check the table before using it.", "Check its table.") ||
          "Check the extracted text",
        to: "/prototype/sources?open=" + encodeURIComponent(source.id) + "&review=1",
      });
  }
  return items;
}

export function dueDate(dueOn: string) {
  return (
    "Due " +
    new Date(dueOn + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })
  );
}
