import type { SourceReference } from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import type { ResolvedSourceEntry, SourceContext } from "../source-context.js";

export const MAX_GENERATION_TEXT_LENGTH = 24_000;
export const MAX_GENERATION_TEXT_SEGMENTS = 32;

/**
 * Prepare resolved context for the native-text capability. Bounds count whole segments
 * and UTF-16 code units of verbatim text. An over-limit selection is rejected in full.
 */
export function prepareNativeTextContext(context: SourceContext): SourceContext {
  const sources: ResolvedSourceEntry[] = [];
  const requestedReferences: SourceReference[] = [];
  let textLength = 0;
  let segmentCount = 0;

  for (const source of context.sources) {
    const nativeTextIds = source.structuredContext
      ? new Set(
          source.structuredContext.segmentEvidence
            .filter((evidence) => evidence.kind === "text" && evidence.origin === "native")
            .map((evidence) => evidence.segmentId.toLowerCase()),
        )
      : undefined;
    const selectedSegments = source.selectedSegments.filter(
      (segment) => nativeTextIds === undefined || nativeTextIds.has(segment.id.toLowerCase()),
    );
    if (selectedSegments.length === 0) {
      continue;
    }

    segmentCount += selectedSegments.length;
    for (const segment of selectedSegments) {
      textLength += segment.text.length;
    }
    if (segmentCount > MAX_GENERATION_TEXT_SEGMENTS || textLength > MAX_GENERATION_TEXT_LENGTH) {
      throw new ServiceError(
        "SOURCE_UNUSABLE",
        `Select at most ${MAX_GENERATION_TEXT_SEGMENTS} native text segments totaling at most ${MAX_GENERATION_TEXT_LENGTH} UTF-16 code units.`,
      );
    }

    const documentId = source.document.id;
    const coversWholeDocument =
      source.selectionScope === "document" &&
      selectedSegments.length === source.selectedSegments.length;
    if (coversWholeDocument) {
      requestedReferences.push({ documentId });
    } else {
      for (const segment of selectedSegments) {
        requestedReferences.push({ documentId, segmentId: segment.id });
      }
    }
    sources.push({
      document: { ...source.document },
      selectedSegments: structuredClone(selectedSegments),
      selectionScope: coversWholeDocument ? "document" : "segments",
      warnings: [],
    });
  }

  if (sources.length === 0) {
    throw new ServiceError("SOURCE_UNUSABLE", "Select at least one usable native text segment.");
  }

  return {
    requestedReferences,
    sources,
    hasPartialSources: sources.some((source) => source.document.status === "partial"),
  };
}
