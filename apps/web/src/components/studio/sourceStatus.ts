import type { SourceReadiness, SourceDocument } from "@paperforge/shared";
import type { Source } from "../../lib/workspace";
import { locationLabel } from "./scope";

export function contentLabel(summary: Source["contentSummary"]) {
  return summary
    ? summary.count + " " + summary.unit + (summary.count === 1 ? "" : "s")
    : undefined;
}

export function readinessLabel(readiness?: SourceReadiness) {
  switch (readiness?.state) {
    case "ready":
      return "Ready";
    case "needs-check":
      return "Needs check";
    case "unusable":
      return "No usable content";
    default:
      return "Status unavailable";
  }
}

export function readinessReason(
  { code, message, location }: SourceReadiness["reasons"][number],
  maxRanges = Infinity,
) {
  if (!location) return message;
  const { unit, numbers } = location;
  const positions = [...new Set(numbers)].sort((a, b) => a - b);
  const formatted = locationLabel(unit.charAt(0).toUpperCase() + unit.slice(1), positions);
  const separator = formatted.indexOf(" ");
  const label = formatted.slice(0, separator);
  const ranges = formatted.slice(separator + 1).split(", ");
  const shown = ranges.slice(0, maxRanges);
  const lastShown = Number(shown.at(-1)?.split(" to ").at(-1));
  const remaining = positions.length - positions.indexOf(lastShown) - 1;
  const where =
    label +
    " " +
    (remaining
      ? shown.join(", ") + " and " + remaining + " more"
      : new Intl.ListFormat("en").format(shown));
  return code === "unread" ? where + " could not be read." : message + " " + where + ".";
}

export function skippedImages(source: SourceDocument) {
  return (
    source.ingestion?.unresolvedVisuals.some(
      (visual) =>
        visual.reasonCode === "VISUAL_PROCESSING_DISABLED" ||
        visual.reasonCode === "EXTERNAL_PROCESSING_UNAUTHORIZED",
    ) === true
  );
}

export function readinessHint(readiness?: SourceReadiness, suggestImages = false) {
  if (!readiness || readiness.state === "ready") return;
  if (readiness.state === "unusable") {
    const gap = readiness.reasons.find((reason) => reason.severity === "gap");
    if (suggestImages && gap?.code !== "invalid") {
      if (gap?.code === "unread" && gap.location?.unit === "page")
        return "These pages are images. Upload again with image reading on.";
      return "No readable text was found. Upload again with image reading on.";
    }
    const reason = gap ? readinessReason(gap, 3) : "No readable teaching material was found.";
    return reason + " Check the original or upload a clearer copy.";
  }
  const [reason, ...others] = readiness.reasons.filter(({ severity }) => severity === "gap");
  if (!reason) return;
  return (
    readinessReason(reason, 3) +
    (others.length ? ` ${others.length} more ${others.length === 1 ? "issue" : "issues"}.` : "")
  );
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
  if (source.readiness) return readinessLabel(source.readiness);
  if (source.status === "unusable" || !source.segmentCount) return "No usable content";
  if (source.generationEligible === false) return "No selectable text";
  if (source.status === "partial" || source.warningCount || source.unresolvedVisualCount)
    return "Needs check";
  return "Ready";
}
