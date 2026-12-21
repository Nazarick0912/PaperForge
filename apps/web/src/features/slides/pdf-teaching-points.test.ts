import { SourceDocumentSchema, type SourceDocument } from "@paperforge/shared";
import { describe, expect, it } from "vitest";
import { draftOutline, expandOutline } from "./draft-outline";

type Line = readonly [text: string, x: number, y: number, width: number];

function syntheticPdf(lines: readonly Line[]): SourceDocument {
  const locator = { kind: "pdf-page", pageNumber: 7 } as const;
  const segments = lines.map(([text]) => ({ id: crypto.randomUUID(), text, locator }));
  return SourceDocumentSchema.parse({
    id: crypto.randomUUID(),
    fileName: "Synthetic lesson.pdf",
    format: "pdf",
    status: "ready",
    segments,
    warnings: [],
    ingestion: {
      version: 1,
      visualAssets: [],
      auxiliaryContent: [],
      unresolvedVisuals: [],
      segmentEvidence: lines.map(([, x, y, width], index) => ({
        segmentId: segments[index]?.id,
        kind: "text",
        origin: "native",
        provenance: {
          kind: "pdf",
          pageNumber: 7,
          granularity: "region",
          regionId: `lesson-${index}`,
          bounds: { x0: x, y0: y, x1: x + width, y1: y + 0.04 },
        },
      })),
    },
  });
}

describe("PDF teaching points", () => {
  it("joins indented wraps before applying the bullet limit and keeps separate items", () => {
    const source = syntheticPdf([
      ["Gathering observations", 0.05, 0.07, 0.46],
      ["• Record the changing temperature", 0.05, 0.2, 0.39],
      ["with the same sensor.", 0.078, 0.246, 0.22],
      ["• Write the reading in", 0.05, 0.32, 0.25],
      ["the observation log.", 0.078, 0.366, 0.22],
      ["• Compare today’s first reading.", 0.05, 0.44, 0.37],
      ["Use the previous reading as a baseline.", 0.078, 0.486, 0.4],
      ["• Share results with your partner.", 0.078, 0.532, 0.37],
      ["separate note outside the list", 0.078, 0.65, 0.32],
    ]);
    const outline = draftOutline(
      { title: "Observations", sourceReferences: [{ documentId: source.id }] },
      [source],
    );
    const planned = outline.sections[1]?.slides[0];
    expect(planned?.summary?.split("\n")).toEqual([
      "Record the changing temperature with the same sensor.",
      "Write the reading in the observation log.",
      "Compare today’s first reading. Use the previous reading as a baseline.",
      "Share results with your partner.",
    ]);
    const slide = expandOutline(outline, "academic-clean", [source]).sections[1]?.slides[0];
    expect(slide?.speakerNotes).toBe("Source: Synthetic lesson.pdf, page 7");
    expect(slide?.sourceReferences).toEqual(planned?.sourceReferences);
  });

  it("keeps complete comparison rows in source order and cites only displayed cells", () => {
    const rows = [
      ["Setup", "Use a pencil", "Open a template"],
      ["Storage", "Keep a notebook", "Save a file"],
      ["Sharing", "Pass around a copy", "Share a link"],
      ["Equipment", "Bring extra paper", "Charge a tablet"],
      ["Backups", "Photocopy the page", "Use version history"],
    ] as const;
    const source = syntheticPdf([
      ["Paper vs Digital", 0.05, 0.07, 0.42],
      ["Digital", 0.59, 0.16, 0.1],
      ["Paper", 0.3, 0.16, 0.09],
      ...rows.flatMap(([label, left, right], index): Line[] => {
        const y = 0.26 + index * 0.11;
        return [
          [right, 0.59, y, 0.22],
          [label, 0.05, y, 0.15],
          [left, 0.3, y, 0.22],
        ];
      }),
    ]);
    const config = { title: "Working methods", sourceReferences: [{ documentId: source.id }] };
    const outline = draftOutline({ ...config, topicFocus: "version history" }, [source]);
    const planned = outline.sections[1]?.slides[0];
    const selectedRows = [...rows.slice(0, 3), rows[4]];
    expect(planned?.summary?.split("\n")).toEqual(
      selectedRows.map(([label, left, right]) => `${label} — Paper → ${left} · Digital → ${right}`),
    );
    const texts = new Map(source.segments.map(({ id, text }) => [id, text]));
    expect(planned?.sourceReferences.map(({ segmentId }) => texts.get(segmentId ?? ""))).toEqual([
      "Paper vs Digital",
      "Paper",
      "Digital",
      ...selectedRows.flat(),
    ]);
    const slide = expandOutline(outline, "academic-clean", [source]).sections[1]?.slides[0];
    expect(slide?.layout).toBe("titleAndContent");
    expect(slide?.speakerNotes).toBe("Source: Synthetic lesson.pdf, page 7");

    const selected = source.segments.filter(({ text }) => text !== "Save a file");
    const limited = draftOutline(
      {
        ...config,
        sourceReferences: selected.map(({ id }) => ({ documentId: source.id, segmentId: id })),
      },
      [source],
    );
    const limitedSlide = limited.sections[1]?.slides[0];
    expect(limitedSlide?.summary).not.toContain("Storage");
    expect(limitedSlide?.summary).toContain(
      "Backups — Paper → Photocopy the page · Digital → Use version history",
    );
  });
});
