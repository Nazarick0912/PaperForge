import { expect, it } from "vitest";
import { SourceDocumentSchema, summarizeExtraction } from "../src/index.js";

const page = (pageNumber: number) => ({ kind: "pdf-page", pageNumber });
const segmentId = crypto.randomUUID();

it("counts each location once across categories, even with duplicates and warning-only pages", () => {
  const repeated = { code: "OMITTED_VISUAL_CONTENT", message: "Skipped image", locator: page(7) };
  const source = SourceDocumentSchema.parse({
    id: crypto.randomUUID(),
    fileName: "lesson.pdf",
    format: "pdf",
    status: "partial",
    segments: [
      { id: segmentId, text: "Learner’s guide — état-of-the-art 42.\nΔύο", locator: page(1) },
    ],
    warnings: [
      repeated,
      repeated,
      { ...repeated, locator: page(3) },
      { code: "LAYOUT_UNCERTAIN", message: "Column order", locator: page(7) },
      { code: "UNREADABLE_CONTENT", message: "Unreadable table cell", locator: page(7) },
      { code: "UNREADABLE_CONTENT", message: "Unrecognized characters" },
    ],
  });
  const original = structuredClone(source);
  expect(summarizeExtraction(source)).toEqual({
    processed: 3,
    words: 5,
    affected: 2,
    groups: [
      { category: "visual", locations: [3, 7], unlocated: false },
      { category: "order", locations: [7], unlocated: false },
      { category: "table", locations: [7], unlocated: false },
      { category: "text", locations: [], unlocated: true },
    ],
  });
  expect(source).toEqual(original);
});

it("resolves missing warning locations through linked evidence and unresolved visuals", () => {
  const provenance = { kind: "pdf", pageNumber: 4, granularity: "page" };
  const source = SourceDocumentSchema.parse({
    id: crypto.randomUUID(),
    fileName: "lesson.pdf",
    format: "pdf",
    status: "partial",
    segments: [{ id: segmentId, text: "Only once" }],
    warnings: [
      { code: "OMITTED_VISUAL_CONTENT", message: "Image skipped" },
      { code: "LAYOUT_UNCERTAIN", message: "Multiple columns" },
    ],
    ingestion: {
      version: 1,
      visualAssets: [],
      auxiliaryContent: [],
      segmentEvidence: [
        {
          segmentId,
          kind: "text",
          origin: "native",
          provenance,
          extractionLosses: [
            { warningIndex: 1, reason: "layout-loss", explanation: "Column order" },
          ],
        },
      ],
      unresolvedVisuals: [4, 4, 9].map((pageNumber) => ({
        id: crypto.randomUUID(),
        warningIndex: 0,
        provenance: { ...provenance, pageNumber },
        reasonCode: "VISUAL_PROCESSING_DISABLED",
        explanation: "Skipped",
      })),
    },
  });
  expect(summarizeExtraction(source)).toEqual({
    processed: 2,
    words: 2,
    affected: 2,
    groups: [
      { category: "order", locations: [4], unlocated: false },
      { category: "visual", locations: [4, 9], unlocated: false },
    ],
  });
});

it("keeps successful and unusable sources distinct without inventing locations", () => {
  const source = { id: crypto.randomUUID(), fileName: "slides.pptx", format: "pptx" };
  expect(
    summarizeExtraction(
      SourceDocumentSchema.parse({
        ...source,
        status: "ready",
        warnings: [],
        segments: [
          { id: segmentId, text: "Hello", locator: { kind: "pptx-slide", slideNumber: 3 } },
        ],
      }),
    ),
  ).toEqual({ processed: 1, words: 1, affected: 0, groups: [] });
  expect(
    summarizeExtraction(
      SourceDocumentSchema.parse({
        ...source,
        status: "unusable",
        segments: [],
        warnings: [{ code: "NO_USABLE_TEXT", message: "Scan" }],
      }),
    ),
  ).toEqual({
    processed: 0,
    words: 0,
    affected: 0,
    groups: [{ category: "text", locations: [], unlocated: true }],
  });
});
