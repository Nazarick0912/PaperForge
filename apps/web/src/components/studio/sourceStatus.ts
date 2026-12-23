import type { Source } from "../../lib/workspace";

export function sourceStatus(
  source: Pick<
    Source,
    "generationEligible" | "status" | "segmentCount" | "warningCount" | "unresolvedVisualCount"
  >,
) {
  if (source.status === "unusable" || !source.segmentCount) return "No usable content";
  if (source.generationEligible === false) return "No selectable text";
  if (source.status === "partial" || source.warningCount || source.unresolvedVisualCount)
    return "Needs check";
  return "Ready";
}
