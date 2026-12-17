import { z } from "zod";
import type { SourceDocument } from "./schemas/source-document.js";
import type {
  SourceDetailedProvenance,
  SourceSegmentEvidence,
} from "./schemas/source-ingestion.js";
import type { ExtractionWarning, SourceLocator } from "./schemas/source-primitives.js";

function position(location?: SourceLocator | SourceDetailedProvenance) {
  if (!location) return undefined;
  if ("pageNumber" in location) return location.pageNumber;
  if ("slideNumber" in location) return location.slideNumber;
  return location.paragraphNumber;
}

const CategorySchema = z.enum(["table", "visual", "text", "order", "location", "other"]);
type Category = z.infer<typeof CategorySchema>;

export const ExtractionSummarySchema = z.strictObject({
  processed: z.int().nonnegative(),
  words: z.int().nonnegative(),
  affected: z.int().nonnegative(),
  groups: z
    .array(
      z.strictObject({
        category: CategorySchema,
        locations: z.array(z.int().positive()),
        unlocated: z.boolean(),
      }),
    )
    .max(CategorySchema.options.length),
});

function category({ code, message }: ExtractionWarning): Category {
  if (code === "NO_USABLE_TEXT") return "text";
  if (code === "PROVENANCE_UNAVAILABLE") return "location";
  if (/\btables?\b/i.test(message)) return "table";
  if (code === "LAYOUT_UNCERTAIN") return "order";
  if (
    code === "OMITTED_VISUAL_CONTENT" ||
    /\b(images?|diagrams?|charts?|figures?)\b/i.test(message)
  )
    return "visual";
  if (code === "UNREADABLE_CONTENT") return "text";
  return "other";
}

// Keep the indexed warning array intact. Several loss records or images may point to
// the same warning, and several warnings may describe the same problem on one page.
export function summarizeExtraction(
  source: SourceDocument,
): z.infer<typeof ExtractionSummarySchema> {
  const processed = new Set<number>();
  const affected = new Set<number>();
  const groups = new Map<Category, { locations: Set<number>; unlocated: boolean }>();
  const linked = new Set<number>();

  function record(index: number, location?: number, kind?: SourceSegmentEvidence["kind"]) {
    const warning = source.warnings[index];
    if (!warning) return;
    const key = kind === "table" ? "table" : category(warning);
    const group = groups.get(key) ?? { locations: new Set<number>(), unlocated: false };
    groups.set(key, group);
    const number = location ?? position(warning.locator);
    if (number === undefined) group.unlocated = true;
    else {
      group.locations.add(number);
      affected.add(number);
      processed.add(number);
    }
    linked.add(index);
  }

  let words = 0;
  const segments = new Map<string, number>();
  for (const segment of source.segments) {
    // Only count canonical text once. A structured segment can also have a
    // separate presentation in the evidence, and private notes are excluded.
    words +=
      segment.text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu)
        ?.length ?? 0;
    const location = position(segment.locator);
    if (location !== undefined) {
      processed.add(location);
      segments.set(segment.id.toLowerCase(), location);
    }
  }
  for (const evidence of source.ingestion?.segmentEvidence ?? []) {
    const location =
      position(evidence.provenance) ?? segments.get(evidence.segmentId.toLowerCase());
    if (location !== undefined) processed.add(location);
    for (const loss of evidence.extractionLosses ?? [])
      record(loss.warningIndex, location, evidence.kind);
  }
  for (const asset of source.ingestion?.visualAssets ?? []) {
    const location = position(asset.provenance);
    if (location !== undefined) processed.add(location);
  }
  for (const visual of source.ingestion?.unresolvedVisuals ?? []) {
    record(visual.warningIndex, position(visual.provenance));
  }
  source.warnings.forEach((warning, index) => {
    if (!linked.has(index)) record(index, position(warning.locator));
  });
  return {
    processed: processed.size,
    words,
    affected: affected.size,
    groups: Array.from(groups, ([category, group]) => ({
      category,
      locations: [...group.locations].sort((a, b) => a - b),
      unlocated: group.unlocated,
    })),
  };
}
