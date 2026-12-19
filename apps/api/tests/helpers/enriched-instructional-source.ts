import { createHash } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import {
  projectSourceSegmentText,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import type { openLocalPersistence } from "../../src/infrastructure/database/index.js";

function idFor(number: number): string {
  return `05100000-0000-4000-8000-${number.toString(16).padStart(12, "0")}`;
}

export function persistEnrichedSource(
  local: Pick<ReturnType<typeof openLocalPersistence>, "persistPdfImportWithVisualAssets">,
): SourceDocument {
  const provenance = { kind: "pdf", pageNumber: 1, granularity: "page" } as const;
  const aiProvenance = { provider: "gemini", model: "gemini-2.5-flash" };
  const assetId = idFor(206);
  const bytes = createCanvas(8, 6).encodeSync("png");
  const native = { segmentId: idFor(201), origin: "native", kind: "text", provenance } as const;
  const chart: SourceSegmentEvidence = {
    segmentId: idFor(202),
    kind: "chart",
    origin: "ai",
    provenance,
    aiProvenance,
    visualAssetIds: [assetId],
    chart: {
      chartType: "bar",
      categories: ["Q1"],
      observedValues: [
        { precision: "approximate", category: "Q1", estimate: "73", basis: "Visual estimate" },
      ],
    },
    interpretation: { summary: "Synthetic interpretation to exclude." },
  };
  const echo: SourceSegmentEvidence = {
    segmentId: idFor(203),
    kind: "text",
    origin: "ai",
    provenance,
    aiProvenance,
    visualAssetIds: [assetId],
    recoveredText: "Q1 was exactly 73.",
  };
  const document: SourceDocument = {
    id: idFor(200),
    fileName: "Synthetic enriched notes.pdf",
    format: "pdf",
    status: "partial",
    segments: [
      {
        id: native.segmentId,
        text: "Native instructional text.\n  Whitespace is preserved.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      ...[chart, echo].map((evidence) => ({
        id: evidence.segmentId,
        text: projectSourceSegmentText(evidence),
        locator: { kind: "pdf-page" as const, pageNumber: 1 },
      })),
    ],
    warnings: [
      { code: "OMITTED_VISUAL_CONTENT", message: "Unresolved equation and unsupported figure." },
    ],
    ingestion: {
      version: 1,
      segmentEvidence: [native, chart, echo],
      visualAssets: [
        {
          id: assetId,
          kind: "rendered-page",
          mimeType: "image/png",
          sha256: createHash("sha256").update(bytes).digest("hex"),
          byteLength: bytes.length,
          widthPx: 8,
          heightPx: 6,
          provenance,
        },
      ],
      auxiliaryContent: [
        {
          id: idFor(204),
          kind: "header",
          text: "Running header to exclude.",
          origin: "native",
          provenance,
        },
      ],
      unresolvedVisuals: [
        {
          id: idFor(205),
          reasonCode: "VISUAL_PROCESSING_DISABLED",
          explanation: "Equation and unsupported figure were not recovered.",
          provenance,
          warningIndex: 0,
        },
      ],
    },
  };
  local.persistPdfImportWithVisualAssets(
    { document, visualAssets: [{ assetId, bytes }] },
    Buffer.from("Synthetic test original"),
    () => {},
  );
  return document;
}
