import { SourceDocumentSchema, slidePresentation, type SourceDocument } from "@paperforge/shared";
import { describe, expect, it } from "vitest";
import { draftOutline, expandOutline } from "./draft-outline";

function makeDraft(source: SourceDocument, topicFocus?: string) {
  return draftOutline(
    {
      title: "Lecture review",
      sourceReferences: [{ documentId: source.id }],
      topicFocus,
    },
    [source],
    true,
  );
}

type Cell = readonly [text: string, x: number, y: number, width: number, height?: number];

function pdfSource(cells: readonly Cell[]): SourceDocument {
  const pageNumber = 3;
  const segments = cells.map(([text]) => ({
    id: crypto.randomUUID(),
    text,
    locator: { kind: "pdf-page", pageNumber: pageNumber },
  }));
  return SourceDocumentSchema.parse({
    id: crypto.randomUUID(),
    fileName: "Synthetic instruction.pdf",
    format: "pdf",
    status: "ready",
    segments,
    warnings: [],
    ingestion: {
      version: 1,
      visualAssets: [],
      auxiliaryContent: [],
      unresolvedVisuals: [],
      segmentEvidence: cells.map(([, x, y, width, height = 0.04], index) => ({
        segmentId: segments[index]?.id,
        kind: "text",
        origin: "native",
        provenance: {
          kind: "pdf",
          granularity: "region",
          pageNumber,
          regionId: `instruction-${index}`,
          bounds: { x0: x, y0: y, x1: x + width, y1: y + height },
        },
      })),
    },
  });
}

describe("Lecture Summary content selection", () => {
  it("prioritizes late definitions, explanations, and evidence in PPTX prose", () => {
    const texts = [
      "Humidity",
      "Any questions?",
      "Open the windows before class.",
      "Remember to label your table.",
      "Write today's date on paper.",
      "Turn to the next worksheet.",
      "Humidity means the amount of water vapor in the air.",
      "Water condenses because cool air can hold less vapor.",
      "For example, the reading rose to 80 percent after the shower.",
    ];
    const locator = { kind: "pptx-slide", slideNumber: 4 };
    const source = SourceDocumentSchema.parse({
      id: crypto.randomUUID(),
      fileName: "Synthetic weather.pptx",
      format: "pptx",
      status: "ready",
      warnings: [],
      segments: texts.map((text) => ({ id: crypto.randomUUID(), text, locator })),
    });
    const outline = makeDraft(source);
    const planned = outline.sections[1]?.slides[0];
    expect(planned?.summary?.split("\n")).toEqual([texts[2], ...texts.slice(6)]);
    expect(planned?.sourceReferences.map(({ segmentId }) => segmentId)).toEqual(
      [0, 2, 6, 7, 8].map((index) => source.segments[index]?.id),
    );
    const deck = expandOutline(outline, "academic-clean", [source], true);
    expect(deck.sections[1]?.slides[0]?.speakerNotes).toBe(
      "Source: Synthetic weather.pptx, slide 4",
    );
    expect(makeDraft(source, "worksheet").sections[1]?.slides[0]?.summary?.split("\n")).toContain(
      texts[5],
    );
  });

  it("selects important sentences from DOCX paragraphs and keeps a dependent example with its claim", () => {
    const source = SourceDocumentSchema.parse({
      id: crypto.randomUUID(),
      fileName: "Synthetic thermostat.docx",
      format: "docx",
      status: "ready",
      warnings: [],
      segments: [
        {
          id: crypto.randomUUID(),
          locator: { kind: "docx-paragraph", paragraphNumber: 6 },
          text: "The classroom has a white wall near the entrance. Students may set up their notebooks anywhere in the room. A thermostat is a device that switches heating on or off. It switches the heat off when the room reaches its target temperature. Some classrooms open at different times. The door is next to the notice board. Staff can move the furniture before class.",
        },
      ],
    });
    const outline = makeDraft(source, "thermostat");
    const planned = outline.sections[1]?.slides[0];
    expect(planned?.summary?.split("\n")).toContain(
      "A thermostat is a device that switches heating on or off. It switches the heat off when the room reaches its target temperature.",
    );
    expect(planned?.summary).not.toContain("Staff can move the furniture");
    expect(planned?.sourceReferences).toEqual([
      { documentId: source.id, segmentId: source.segments[0]?.id },
    ]);
  });

  it("keeps the actual operation on a code page and keeps adjacent statements separate", () => {
    const operation = "answers = workers.map(calculate_score, scores)";
    const source = pdfSource([
      ["Distributing work", 0.05, 0.07, 0.5],
      ["from multiprocessing import Pool", 0.07, 0.16, 0.45],
      ["# example code only", 0.07, 0.206, 0.32],
      ["scores = [2, 8, 10]", 0.07, 0.252, 0.27],
      ["with Pool() as workers:", 0.07, 0.298, 0.26],
      [operation, 0.1, 0.344, 0.57],
      ["print(answers)", 0.1, 0.39, 0.24],
      ["• Each worker handles one calculation.", 0.07, 0.51, 0.46],
    ]);
    const outline = makeDraft(source);
    const planned = outline.sections[1]?.slides[0];
    expect(planned?.summary?.split("\n")).toEqual([
      "scores = [2, 8, 10]",
      operation,
      "print(answers)",
      "Each worker handles one calculation.",
    ]);
    expect(planned?.sourceReferences).toHaveLength(5);
  });

  it("retains setup lines when they are the whole example or match the topic focus", () => {
    const imports = pdfSource([
      ["Working with libraries", 0.05, 0.07, 0.5],
      ["import datetime", 0.07, 0.2, 0.25],
      ["from pathlib import Path", 0.07, 0.245, 0.35],
    ]);
    expect(makeDraft(imports).sections[1]?.slides[0]?.summary).toBe(
      "import datetime\nfrom pathlib import Path",
    );
    const mixed = pdfSource([
      ["Working with libraries", 0.05, 0.07, 0.5],
      ["from pathlib import Path", 0.07, 0.2, 0.35],
      ["folder = Path(value)", 0.07, 0.245, 0.29],
    ]);
    expect(makeDraft(mixed, "import").sections[1]?.slides[0]?.summary).toContain(
      "from pathlib import Path",
    );
  });

  it("rejoins ordinary PDF prose and keeps the explanations of labelled concepts together", () => {
    const source = pdfSource([
      ["Storage methods", 0.05, 0.07, 0.5],
      ["• Keep a reserve near the main", 0.05, 0.17, 0.43],
      ["supply.", 0.078, 0.216, 0.19],
      ["Primary = the regularly used supply", 0.08, 0.31, 0.43],
      ["Reserve = a backup kept for emergencies", 0.08, 0.355, 0.47],
      ["1. Rotation", 0.05, 0.49, 0.28, 0.06],
      ["Use the older supplies first.", 0.05, 0.57, 0.38],
      ["This reduces unnecessary waste.", 0.05, 0.617, 0.4],
    ]);
    const planned = makeDraft(source).sections[1]?.slides[0];
    expect(planned?.summary?.split("\n")).toEqual([
      "Keep a reserve near the main supply.",
      "Primary = the regularly used supply",
      "Reserve = a backup kept for emergencies",
      "Rotation — Use the older supplies first. This reduces unnecessary waste.",
    ]);
    expect(planned?.sourceReferences).toHaveLength(8);
  });

  it("keeps matched comparison values paired in the Lecture Summary preview", () => {
    const source = pdfSource([
      ["Walking vs Cycling", 0.05, 0.07, 0.42],
      ["Walking", 0.3, 0.16, 0.19],
      ["Cycling", 0.61, 0.16, 0.16],
      ["Equipment", 0.05, 0.25, 0.15],
      ["Shoes", 0.3, 0.25, 0.15],
      ["Bicycle", 0.61, 0.25, 0.15],
      ["Storage", 0.05, 0.38, 0.14],
      ["Small cupboard", 0.3, 0.38, 0.2],
      ["Bicycle rack", 0.61, 0.38, 0.3],
    ]);
    const outline = makeDraft(source);
    const planned = outline.sections[1]?.slides[0];
    expect(planned?.summary?.split("\n")).toEqual([
      "Equipment — Walking → Shoes · Cycling → Bicycle",
      "Storage — Walking → Small cupboard · Cycling → Bicycle rack",
    ]);
    const deck = expandOutline(outline, "academic-clean", [source], true);
    const slide = deck.sections[1]?.slides[0];
    expect(slide?.speakerNotes).toBe("Source: Synthetic instruction.pdf, page 3");
    expect(slide && slidePresentation.layout(slide, deck.theme)).toHaveLength(1);
  });
});
