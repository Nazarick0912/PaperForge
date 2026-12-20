import type { SourceReference } from "@paperforge/shared";
import {
  resolveInstructionalContext,
  type InstructionalSourceReader,
} from "../../services/ai/evidence.js";
import { ServiceError } from "../../services/errors.js";

// Leave room for instructions and output. Count encoded bytes locally, including
// metadata and JSON escaping, without a separate provider token-count request.
export const batchBytes = 240_000;

export function slideEvidence(
  references: SourceReference[],
  sources: InstructionalSourceReader,
  acceptPartial: boolean,
) {
  let context;
  try {
    context = resolveInstructionalContext(references, sources);
  } catch (error) {
    if (error instanceof ServiceError && error.code === "SOURCE_UNUSABLE")
      throw new ServiceError(
        "SOURCE_UNUSABLE",
        "Extraction is unavailable. Reopen the source library and select a readable document or upload it again.",
      );
    throw error;
  }
  if (context.hasPartialSources && !acceptPartial) {
    throw new ServiceError(
      "SOURCE_UNUSABLE",
      "Extraction is partial. Review the warnings and confirm use of available evidence, or upload a clearer source.",
    );
  }
  return context.sources.flatMap(({ document, selectedSegments, structuredContext }, index) => {
    const sourceTitle = document.fileName.replace(/\.[^.]+$/, "").trim();
    const metadata = new Map(
      structuredContext?.segmentEvidence.map((item) => [item.segmentId.toLowerCase(), item]),
    );
    return selectedSegments.map(({ id, locator, text }, position) => {
      const item = metadata.get(id.toLowerCase());
      const provenance = item?.provenance;
      const location =
        locator?.kind === "pdf-page"
          ? "page " + locator.pageNumber
          : locator?.kind === "pptx-slide"
            ? "slide " + locator.slideNumber
            : locator?.kind === "docx-paragraph"
              ? "paragraph " + locator.paragraphNumber
              : provenance?.kind === "pdf"
                ? "page " + provenance.pageNumber
                : provenance?.kind === "pptx"
                  ? "slide " + provenance.slideNumber
                  : provenance?.kind === "docx" && provenance.paragraphNumber
                    ? "paragraph " + provenance.paragraphNumber
                    : undefined;
      const section =
        provenance?.kind === "docx" || provenance?.kind === "pptx" ? provenance.section : undefined;
      return {
        sourceTitle,
        reference: { documentId: document.id, segmentId: id },
        citation: [
          "Source: " + document.fileName,
          location ?? section,
          document.status === "partial" ? "partial extraction" : undefined,
        ]
          .filter(Boolean)
          .join(", "),
        boundary:
          position === 0 ||
          /^(?:#{1,6}\s|(?:chapter|section|unit|module|lesson|part)\s+\S|\d+(?:\.\d+)+\s)/iu.test(
            text.trimStart(),
          ),
        data: {
          doc: index + 1,
          location,
          section: section === "body" || section === "slide" ? undefined : section,
          kind: item?.kind === "text" ? undefined : item?.kind,
          origin: item?.origin,
          partial: document.status === "partial" || undefined,
          uncertain: item?.uncertainty,
          limitations: item?.limitations,
          losses: item?.extractionLosses?.map((loss) => loss.reason),
          // Send the selected observation once. Its canonical text is a lossy
          // serialization for our purposes, not a second independent source.
          table: item?.kind === "table" ? item.table : undefined,
          chart: item?.kind === "chart" ? item.chart : undefined,
          figure: item?.kind === "figure" ? item.figure : undefined,
          equation: item?.kind === "equation" ? item.equation : undefined,
          text: !item ? text : item.kind === "text" ? (item.recoveredText ?? text) : undefined,
        },
      };
    });
  });
}

export type Evidence = ReturnType<typeof slideEvidence>[number];

function splitLongSegment(entry: Evidence): Evidence[] {
  const { text } = entry.data;
  if (Buffer.byteLength(JSON.stringify(entry.data)) + 32 <= batchBytes) return [entry];
  if (!text || text.length < 3)
    throw new ServiceError(
      "SOURCE_UNUSABLE",
      "A structured observation or its metadata exceeds the generation limit. Select a smaller source.",
    );
  let cut = Math.floor(text.length / 2);
  const paragraph = text.lastIndexOf("\n", cut);
  if (paragraph > cut / 2) cut = paragraph + 1;
  if (/[\uDC00-\uDFFF]/u.test(text.charAt(cut))) cut++;
  return [text.slice(0, cut), text.slice(cut)].flatMap((part) =>
    splitLongSegment({ ...entry, data: { ...entry.data, text: part } }),
  );
}

export function evidenceBatches(entries: Evidence[]) {
  const parts = entries.flatMap(splitLongSegment);
  const batches: Evidence[][] = [];
  for (let start = 0; start < parts.length;) {
    let bytes = 0,
      heading = start,
      page = start,
      end = start;
    for (; end < parts.length; end++) {
      const current = parts[end]!;
      const size = Buffer.byteLength(JSON.stringify(current.data)) + 32;
      if (bytes + size > batchBytes) break;
      if (bytes >= batchBytes / 2) {
        if (current.boundary) heading = end;
        if (current.data.location !== parts[end - 1]?.data.location) page = end;
      }
      bytes += size;
    }
    if (end < parts.length)
      end = Math.max(start + 1, heading > start ? heading : page > start ? page : end);
    batches.push(parts.slice(start, end));
    start = end;
  }
  if (!batches.length || batches.length > 24)
    throw new ServiceError(
      "SOURCE_UNUSABLE",
      "Choose readable material covering 1–24 batches. Split very large documents into smaller lessons.",
    );
  return batches;
}
