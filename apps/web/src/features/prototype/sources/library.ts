import type { Source } from "../types";

export const formats = ["pdf", "docx", "pptx"] as const;
export const kinds: Source["kind"][] = [
  "Lecture notes",
  "Past paper",
  "Lab manual",
  "Textbook chapter",
  "Reading",
];
export function units(source: Source) {
  if (source.status === "processing") return "…";
  return source.unitCount + " " + (source.format === "pptx" ? "slides" : "pages");
}
export const defaults = { query: "", course: "", format: "", sort: "newest" };
export function filterSources(sources: Source[], filters: typeof defaults) {
  const { query, course, format, sort } = filters;
  const text = query.trim().toLowerCase();
  return sources
    .filter((source) => {
      if (course && (source.courseCode || "Unassigned") !== course) return false;
      if (format && source.format !== format) return false;
      return (
        !text ||
        [
          source.title,
          source.filename,
          source.courseCode,
          ...source.topics,
          ...source.sections.flatMap((s) => [s.heading, s.excerpt]),
        ].some((s) => s.toLowerCase().includes(text))
      );
    })
    .sort((a, b) =>
      sort === "title"
        ? a.title.localeCompare(b.title)
        : sort === "oldest"
          ? a.addedAt.localeCompare(b.addedAt)
          : b.addedAt.localeCompare(a.addedAt),
    );
}
