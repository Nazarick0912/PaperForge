import type { Source } from "../../lib/workspace";

export function sourceStatus(source: Source) {
  if (source.status === "unusable" || !source.segmentCount) return "No usable content";
  if (source.status === "partial" || source.warningCount || source.unresolvedVisualCount)
    return "Needs check";
  return "Ready";
}
