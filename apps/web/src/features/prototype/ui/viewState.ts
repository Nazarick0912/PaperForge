import { figureTitles } from "../figures";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const text = (value: unknown): value is string => typeof value === "string";
const lines = (value: unknown) => Array.isArray(value) && value.every(text);
const figure = (value: unknown) => text(value) && Object.hasOwn(figureTitles, value);
const count = (value: unknown, max = 999) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
function diagram(value: unknown) {
  return record(value) && figure(value.figureId) && text(value.caption);
}
function headings(value: unknown) {
  return record(value) && text(value.leftHeading) && text(value.rightHeading);
}
function slide(value: unknown) {
  if (!record(value) || !text(value.id) || !value.id || !text(value.title) || !text(value.notes))
    return false;
  const { origin, citation, layoutDetails, notesFigure, diagramContentFigure } = value;
  if (origin !== undefined && !text(origin)) return false;
  if (notesFigure !== undefined && !figure(notesFigure)) return false;
  if (diagramContentFigure !== undefined && !figure(diagramContentFigure)) return false;
  if (
    citation !== undefined &&
    !(
      record(citation) &&
      text(citation.sourceId) &&
      text(citation.snippet) &&
      Number.isSafeInteger(citation.page)
    )
  )
    return false;
  if (layoutDetails !== undefined) {
    if (!record(layoutDetails)) return false;
    const { columns, diagram: chart } = layoutDetails;
    if (columns !== undefined && !(record(columns) && headings(columns) && count(columns.split)))
      return false;
    if (chart !== undefined && !diagram(chart)) return false;
  }
  switch (value.layout) {
    case "title":
      return text(value.subtitle);
    case "bullets":
      return lines(value.bullets);
    case "diagram":
      return diagram(value) && lines(value.points);
    case "two-column":
      return headings(value) && lines(value.left) && lines(value.right);
    case "callout":
      return text(value.statement) && text(value.support);
    default:
      return false;
  }
}

const choices: Record<string, string[]> = {
  zoom: ["width", "page", "100"],
  balance: ["Balanced", "More easy", "More hard"],
  examTemplate: ["Final examination", "Mixed test", "Objective test"],
  structure: ["Short answers + long questions", "Match past paper", "Problem solving", "Custom"],
  difficulty: ["Mixed", "Easy", "Medium", "Hard"],
  style: ["Lecture", "Concise", "With examples"],
  audience: [
    "First-year undergraduates",
    "Second-year undergraduates",
    "Final-year undergraduates",
    "Postgraduates",
    "General audience",
  ],
  themeId: ["chalk", "paper", "cobalt", "clay", "iris"],
};

export function validView(name: string, value: unknown, initial: unknown) {
  if (Object.hasOwn(choices, name)) return text(value) && choices[name]!.includes(value);
  if (name.startsWith("tab-"))
    return text(value) && ["contents", "visuals", "usage"].includes(value);
  switch (name) {
    case "scroll":
      return record(value) && Number.isFinite(value.top) && Number.isFinite(value.left);
    case "ids":
    case "excluded":
      return lines(value);
    case "name":
    case "course":
      return text(value);
    case "duration":
    case "editedTarget":
      return count(value);
    case "limit":
      return value === null || (count(value) && value !== 0);
    case "requestedCount":
      return count(value, 20) && value !== 0;
    case "firstDraft":
      return count(value, Number.MAX_SAFE_INTEGER);
    case "filters":
      return (
        record(value) &&
        text(value.query) &&
        text(value.kind) &&
        ["all", "exam", "quiz", "slides"].includes(value.kind)
      );
    case "customCounts":
      return (
        record(value) &&
        Object.keys(value).length === 4 &&
        ["mcq", "trueFalse", "fillBlank", "shortAnswer"].every((key) => count(value[key]))
      );
    case "examCover":
      if (!record(value)) return false;
      return Object.entries(value).every(([key, v]) => {
        if (key === "format")
          return (
            record(v) &&
            ["confidential", "bilingual", "candidateBox", "restartNumbering"].every(
              (k) => typeof v[k] === "boolean",
            ) &&
            text(v.answerSpace) &&
            ["none", "medium", "compact", "generous"].includes(v.answerSpace) &&
            text(v.markStyle) &&
            ["marks", "fraction", "brackets"].includes(v.markStyle)
          );
        return (
          [
            "institution",
            "school",
            "courseTitle",
            "courseTitleMalay",
            "assessment",
            "heading",
            "session",
            "sitting",
          ].includes(key) && text(v)
        );
      });
    case "editedRows":
      return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every(
          (row) =>
            record(row) &&
            text(row.title) &&
            (row.kind === "objective" || row.kind === "structured") &&
            count(row.count, 24) &&
            count(row.each) &&
            count(row.extra, 24),
        )
      );
    case "presenting":
      return (
        record(value) &&
        (value.slide === null || text(value.slide)) &&
        typeof value.notes === "boolean"
      );
    case "outline":
      if (initial === undefined)
        return (
          Array.isArray(value) &&
          value.length > 0 &&
          value.every(slide) &&
          new Set(value.map((item) => item.id)).size === value.length
        );
  }
  return (text(initial) || typeof initial === "boolean") && typeof value === typeof initial;
}
