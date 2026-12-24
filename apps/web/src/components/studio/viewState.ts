function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const text = (value: unknown): value is string => typeof value === "string";
const lines = (value: unknown) => Array.isArray(value) && value.every(text);

export function validView(name: string, value: unknown, initial: unknown) {
  switch (name) {
    case "scroll":
      return record(value) && Number.isFinite(value.top) && Number.isFinite(value.left);
    case "scope":
      return record(value) && Object.values(value).every(lines);
    case "ids":
    case "excluded":
      return lines(value);
    case "name":
    case "course":
    case "marks":
    case "shortAnswerMarks":
      return text(value);
    case "firstDraft":
    case "firstIssue":
      return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
    case "filters":
      return (
        record(value) &&
        text(value.query) &&
        text(value.course) &&
        text(value.kind) &&
        ["all", "exam", "quiz", "slides"].includes(value.kind)
      );
    case "presenting":
      return (
        record(value) &&
        (value.slide === null || text(value.slide)) &&
        typeof value.notes === "boolean"
      );
    default:
      return (
        ["boolean", "number", "string"].includes(typeof initial) && typeof value === typeof initial
      );
  }
}
