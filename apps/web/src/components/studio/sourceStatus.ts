import type { Source } from "../../lib/workspace";

export function contentLabel(summary: Source["contentSummary"]) {
  return summary
    ? summary.count + " " + summary.unit + (summary.count === 1 ? "" : "s")
    : undefined;
}
export function sourceStatus(
  source: Pick<
    Source,
    | "readiness"
    | "generationEligible"
    | "status"
    | "segmentCount"
    | "warningCount"
    | "unresolvedVisualCount"
  >,
) {
  if (source.readiness)
    return source.readiness.state === "ready"
      ? "Ready"
      : source.readiness.state === "needs-check"
        ? "Needs check"
        : "No usable content";
  if (source.status === "unusable" || !source.segmentCount) return "No usable content";
  if (source.generationEligible === false) return "No selectable text";
  if (source.status === "partial" || source.warningCount || source.unresolvedVisualCount)
    return "Needs check";
  return "Ready";
}
