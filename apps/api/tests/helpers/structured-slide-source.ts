import { randomUUID } from "node:crypto";
import {
  projectSourceSegmentText,
  SourceDocumentSchema,
  type SourceSegmentEvidence,
} from "@paperforge/shared";

/** One stored equation read by the AI from a page image. */
export const equationItem = (equation: object) => ({ kind: "equation", origin: "ai", equation });
export const textItem = (recoveredText: string) => ({ kind: "text", origin: "ai", recoveredText });
/** A native table. Without `role`, no cell is marked as a header. */
export const tableItem = (
  rows: string[][],
  role: (row: number, column: number) => string = () => "data",
) => ({
  kind: "table",
  origin: "native",
  table: {
    rowCount: rows.length,
    columnCount: rows[0]!.length,
    cells: rows.flatMap((row, r) =>
      row.map((text, c) => ({
        row: r + 1,
        column: c + 1,
        rowSpan: 1,
        columnSpan: 1,
        role: role(r, c),
        content: text ? { state: "text", text } : { state: "empty" },
      })),
    ),
  },
});

/** An invented document with one segment for each piece of structured evidence. */
export function structuredSource(...items: { kind: string; origin: string }[]) {
  const provenance = { kind: "pdf", pageNumber: 1, granularity: "page" } as const;
  const assetId = randomUUID();
  const segmentEvidence = items.map(
    (item) =>
      ({
        segmentId: randomUUID(),
        provenance,
        ...(item.origin === "ai" && {
          aiProvenance: { provider: "invented", model: "invented" },
          visualAssetIds: [assetId],
        }),
        ...item,
      }) as SourceSegmentEvidence,
  );
  const document = SourceDocumentSchema.parse({
    id: randomUUID(),
    fileName: "invented.pdf",
    format: "pdf",
    status: "ready",
    warnings: [],
    segments: segmentEvidence.map((item) => ({
      id: item.segmentId,
      locator: { kind: "pdf-page", pageNumber: 1 },
      text: projectSourceSegmentText(item),
    })),
    ingestion: {
      version: 1,
      segmentEvidence,
      visualAssets: [
        {
          id: assetId,
          kind: "rendered-page",
          provenance,
          mimeType: "image/png",
          byteLength: 1,
          sha256: "0".repeat(64),
        },
      ],
      auxiliaryContent: [],
      unresolvedVisuals: [],
    },
  });
  return {
    document,
    references: document.segments.map(({ id }) => ({ documentId: document.id, segmentId: id })),
    sources: { get: () => ({ document, originalFileKey: null }) },
  };
}
