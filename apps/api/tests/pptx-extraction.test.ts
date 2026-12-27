import { SourceDocumentSchema } from "@paperforge/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OoxmlSecurityError, extractNativePptxDocument } from "../src/services/documents/index.js";
import {
  buildDocxArchive,
  buildPngHeaderBytes,
  buildSimpleDocx,
} from "./helpers/synthetic-docx.js";
import {
  buildManySlidesPptx,
  buildRichEducationalPptx,
  buildSimplePptx,
} from "./helpers/synthetic-pptx.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PF-04.5-C native PPTX fidelity, slide order, tables, speaker notes, and unsupported visuals", () => {
  it("keeps slide text when an optional chart is malformed and enforces XML policy", () => {
    const extract = (xml: string) =>
      extractNativePptxDocument(
        { fileName: "chart.pptx", content: buildRichEducationalPptx(xml) },
        { limits: { maxXmlBytes: 32_768 } },
      );
    const doc = extract("<chart>");
    expect(doc.segments.some((s) => s.text === "Sensor Unit")).toBe(true);
    expect(doc.ingestion?.unresolvedVisuals).toContainEqual(
      expect.objectContaining({
        reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
        provenance: expect.objectContaining({ relationshipId: "rIdChart1" }),
      }),
    );
    expect(() => extract("<!DOCTYPE chart><chart/>")).toThrow(/Forbidden DTD/);
    expect(() => extract("<chart>" + "x".repeat(32_768) + "</chart>")).toThrow(/maxXmlBytes/);
  });

  it("extracts a clean reordered PPTX with a blank slide as ready, honoring presentation order over filenames", () => {
    const bytes = buildSimplePptx({
      reordered: true,
      includeTable: true,
      includeBlankSlide: true,
      includeSpeakerNotes: true,
    });

    const doc = extractNativePptxDocument({ fileName: "clean-deck.pptx", content: bytes });
    expect(SourceDocumentSchema.parse(doc)).toEqual(doc);
    expect(doc.format).toBe("pptx");
    expect(doc.status).toBe("ready");
    expect(doc.warnings).toEqual([]);
    expect(doc.ingestion?.visualAssets).toEqual([]);
    expect(doc.ingestion?.unresolvedVisuals).toEqual([]);

    // Slide 1 comes from slide2.xml; Slide 2 comes from slide1.xml; Slide 3 is blank (no fabricated text)
    expect(doc.segments).toHaveLength(3);
    expect(doc.segments[0]!.text).toBe("Logical Slide One");
    expect(doc.segments[0]!.locator).toEqual({ kind: "pptx-slide", slideNumber: 1 });
    const ev0 = doc.ingestion!.segmentEvidence[0]!;
    expect(ev0.provenance.kind === "pptx" && ev0.provenance.sourcePart).toBe(
      "ppt/slides/slide2.xml",
    );

    const ev1 = doc.ingestion!.segmentEvidence[1]!;
    expect(ev1.kind).toBe("table");
    expect(doc.segments[1]!.locator).toEqual({ kind: "pptx-slide", slideNumber: 1 });

    expect(doc.segments[2]!.text).toBe("Logical Slide Two");
    expect(doc.segments[2]!.locator).toEqual({ kind: "pptx-slide", slideNumber: 2 });
    const ev2 = doc.ingestion!.segmentEvidence[2]!;
    expect(ev2.provenance.kind === "pptx" && ev2.provenance.sourcePart).toBe(
      "ppt/slides/slide1.xml",
    );

    // Speaker notes isolated in auxiliaryContent and placeholder slide number ("1") excluded
    const notes = doc.ingestion!.auxiliaryContent;
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      kind: "speaker-notes",
      text: "Private speaker note for Slide One only.",
      origin: "native",
      provenance: {
        kind: "pptx",
        slideNumber: 1,
        section: "speaker-notes",
        granularity: "slide",
        sourcePart: "ppt/notesSlides/notesSlide1.xml",
      },
    });
    expect(doc.segments.map((s) => s.text).join("\n")).not.toContain("Private speaker note");
  });

  it("recovers rich PPTX reordered slides, lists, repeated text, nested/rotated groups, DrawingML merged tables, charts, speaker notes, master exclusion, and unresolved visuals", () => {
    const bytes = buildRichEducationalPptx();
    const doc = extractNativePptxDocument({ fileName: "rich-lecture.pptx", content: bytes });

    expect(SourceDocumentSchema.parse(doc)).toEqual(doc);
    expect(doc.status).toBe("partial");
    expect(doc.ingestion?.visualAssets).toEqual([]);

    const evidence = doc.ingestion!.segmentEvidence;
    const allBodyText = doc.segments.map((s) => s.text).join("\n");

    // 1. Zero master or layout boilerplate leakage
    expect(allBodyText).not.toContain("Click to edit Master title style");
    expect(allBodyText).not.toContain("Layout Template Footer Placeholder");

    // 2. Slide 1 lists & repeated text preserved across slides
    expect(doc.segments[0]!.text).toBe("PaperForge Synthetic Presentation");
    expect(doc.segments[1]!.text).toContain("1. Measure baseline voltage.");
    expect(doc.segments[1]!.text).toContain("2. Record drift with SI units.");
    expect(doc.segments[1]!.text).toContain("• Verify calibration tolerance.");
    expect(doc.segments.filter((s) => s.text === "Show all working clearly.")).toHaveLength(2);

    // 3. Reordered Slide 2 (slide3.xml): DrawingML merged table with gridSpan+hMerge AND rowSpan+vMerge
    const tableIdx = evidence.findIndex((e) => e.kind === "table");
    expect(tableIdx).toBeGreaterThan(-1);
    const tableEv = evidence[tableIdx]!;
    expect(doc.segments[tableIdx]!.locator).toEqual({ kind: "pptx-slide", slideNumber: 2 });
    expect(tableEv.provenance.kind === "pptx" && tableEv.provenance.sourcePart).toBe(
      "ppt/slides/slide3.xml",
    );
    if (tableEv.kind !== "table") throw new Error("Expected table evidence");
    expect(tableEv.table.rowCount).toBe(3);
    expect(tableEv.table.columnCount).toBe(4);
    expect(tableEv.table.cells.find((c) => c.row === 1 && c.column === 2)).toMatchObject({
      rowSpan: 1,
      columnSpan: 2,
      role: "header",
      content: { state: "text", text: "Conditions (°C / kPa)" },
    });
    expect(tableEv.table.cells.find((c) => c.row === 2 && c.column === 1)).toMatchObject({
      rowSpan: 2,
      columnSpan: 1,
      role: "data",
      content: { state: "text", text: "Phase A" },
    });
    expect(tableEv.table.cells.find((c) => c.row === 2 && c.column === 2)?.content).toEqual({
      state: "text",
      text: "20.0",
    });
    expect(tableEv.table.cells.find((c) => c.row === 2 && c.column === 3)?.content).toEqual({
      state: "text",
      text: "+4.50",
    });
    expect(tableEv.table.cells.find((c) => c.row === 3 && c.column === 2)?.content).toEqual({
      state: "text",
      text: "-5.0",
    });
    expect(tableEv.table.cells.find((c) => c.row === 3 && c.column === 3)?.content).toEqual({
      state: "text",
      text: "NA",
    });
    expect(tableEv.table.cells.find((c) => c.row === 3 && c.column === 4)?.content).toEqual({
      state: "empty",
    });

    // 4. Reordered Slide 3 (slide2.xml): 2-level nested axis-aligned group affine bounds vs rotated group fallback
    const sensorIdx = doc.segments.findIndex((s) => s.text === "Sensor Unit");
    expect(sensorIdx).toBeGreaterThan(-1);
    expect(doc.segments[sensorIdx]!.locator).toEqual({ kind: "pptx-slide", slideNumber: 3 });
    const sensorProv = evidence[sensorIdx]!.provenance;
    expect(sensorProv).toMatchObject({
      kind: "pptx",
      slideNumber: 3,
      section: "slide",
      granularity: "region",
      shapeId: "22",
      shapeName: "Sensor Unit",
      sourcePart: "ppt/slides/slide2.xml",
      bounds: { x0: 0.25, y0: 0.25, x1: 0.35, y1: 0.35 },
    });

    const loggerIdx = doc.segments.findIndex((s) => s.text === "Data Logger");
    expect(loggerIdx).toBeGreaterThan(-1);
    const loggerProv = evidence[loggerIdx]!.provenance;
    expect(loggerProv).toMatchObject({
      kind: "pptx",
      slideNumber: 3,
      section: "slide",
      granularity: "structural-element",
      shapeId: "31",
      shapeName: "Rotated Child",
    });
    expect("bounds" in loggerProv).toBe(false);

    // 5. Native XML chart on Slide 3
    const chartEv = evidence.find((e) => e.kind === "chart");
    expect(chartEv).toBeDefined();
    if (chartEv?.kind === "chart") {
      expect(chartEv.origin).toBe("native");
      expect(chartEv.chart.chartType).toBe("bar");
      expect(chartEv.chart.title).toBe("Experimental Yield by Condition");
      expect(chartEv.chart.observedValues).toEqual([
        { precision: "exact", category: "Baseline A", series: "Yield", valueText: "84.2" },
        { precision: "exact", category: "Catalyst C", series: "Yield", valueText: "96.4" },
      ]);
    }

    // 6. Speaker notes isolated on Slides 1 & 2 (slide3.xml -> Slide 2)
    const aux = doc.ingestion!.auxiliaryContent;
    expect(aux).toHaveLength(2);
    expect(aux[0]!.provenance.kind === "pptx" && aux[0]!.provenance.slideNumber).toBe(1);
    expect(aux[0]!.text).toContain("Emphasize SI units");
    expect(aux[1]!.provenance.kind === "pptx" && aux[1]!.provenance.slideNumber).toBe(2);
    expect(aux[1]!.text).toContain("Compare Phase A");
    expect(allBodyText).not.toContain("Emphasize SI units");
    expect(allBodyText).not.toContain("Compare Phase A");

    // 7. Unresolved visuals: both Slide 2 diagram AND Slide 4 repeated corner image preserved (no aggressive repetition suppression!), decorative skipped, SmartArt/OLE/EMF/connectors flagged
    const unresolved = doc.ingestion!.unresolvedVisuals;
    expect(unresolved.every((u) => u.visualAssetIds === undefined)).toBe(true);
    expect(unresolved.filter((u) => u.reasonCode === "VISUAL_PROCESSING_DISABLED")).toHaveLength(2);
    expect(unresolved.some((u) => u.explanation.includes("deco.png"))).toBe(false);
    expect(unresolved.some((u) => u.reasonCode === "UNSUPPORTED_MEDIA_FORMAT")).toBe(true);
    expect(unresolved.some((u) => u.explanation.includes("SmartArt"))).toBe(true);
    expect(unresolved.some((u) => u.explanation.includes("OLE object"))).toBe(true);
    expect(unresolved.some((u) => u.explanation.includes("editable shape connector"))).toBe(true);
  });

  it("discovers non-default main presentation part through _rels/.rels and reports hidden slides explicitly", () => {
    const customPptx = buildDocxArchive({
      "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
        <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
          <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
          <Default Extension="xml" ContentType="application/xml"/>
          <Override PartName="/ppt/custom-pres.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
        </Types>`,
      "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rPres" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/custom-pres.xml"/>
        </Relationships>`,
      "ppt/custom-pres.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <p:sldIdLst><p:sldId id="256" r:id="rS1"/></p:sldIdLst>
        </p:presentation>`,
      "ppt/_rels/custom-pres.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rS1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/hidden.xml"/>
        </Relationships>`,
      "ppt/slides/hidden.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <p:sld show="0" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Hidden Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Hidden slide content</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
        </p:sld>`,
    });

    const doc = extractNativePptxDocument({ fileName: "custom.pptx", content: customPptx });
    expect(doc.status).toBe("partial");
    expect(doc.segments[0]!.text).toBe("Hidden slide content");
    expect(doc.warnings.some((w) => /marked hidden/i.test(w.message))).toBe(true);
  });

  it("enforces the 150-slide limit, rejects DOCX-as-PPTX, blocks external links with zero fetch, skips macros, and enforces image/XML/char/block limits", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new Error("FORBIDDEN_NETWORK_CALL");
    });

    // 1. > 150 slides rejected
    const tooManySlides = buildManySlidesPptx(151);
    expect(() =>
      extractNativePptxDocument({ fileName: "huge-deck.pptx", content: tooManySlides }),
    ).toThrowError(OoxmlSecurityError);
    expect(() =>
      extractNativePptxDocument({ fileName: "huge-deck.pptx", content: tooManySlides }),
    ).toThrowError(/150-slide limit/i);

    // 2. DOCX disguised as PPTX rejected
    const docxDisguised = buildSimpleDocx(["Actually a Word document"]);
    expect(() =>
      extractNativePptxDocument({ fileName: "fake.pptx", content: docxDisguised }),
    ).toThrowError(/Word document rather than a PPTX/i);

    // 3. External relationship + 36 MP image + macro part
    const defensivePptx = buildDocxArchive({
      "[Content_Types].xml": `<?xml version="1.0"?>
        <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
          <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
          <Default Extension="xml" ContentType="application/xml"/>
          <Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>
          <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml"/>
        </Types>`,
      "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
      "ppt/presentation.xml": `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rS1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rS1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/vbaProject.bin": new Uint8Array([1, 2, 3, 4]),
      "ppt/media/huge.png": buildPngHeaderBytes(6000, 6000),
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://malicious.example.invalid/pic.png" TargetMode="External"/>
        <Relationship Id="rHuge" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/huge.png"/>
      </Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Safe slide text.</a:t></a:r></a:p></p:txBody></p:sp>
          <p:pic><p:nvPicPr><p:cNvPr id="3" name="ExtPic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:link="rExt"/></p:blipFill><p:spPr/></p:pic>
          <p:pic><p:nvPicPr><p:cNvPr id="4" name="HugePic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rHuge"/></p:blipFill><p:spPr/></p:pic>
        </p:spTree></p:cSld>
      </p:sld>`,
    });

    const doc = extractNativePptxDocument({ fileName: "defensive.pptx", content: defensivePptx });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(doc.status).toBe("partial");
    expect(doc.segments[0]!.text).toBe("Safe slide text.");
    expect(doc.warnings.some((w) => /macro-enabled or active content/i.test(w.message))).toBe(true);
    expect(
      doc.ingestion!.unresolvedVisuals.some((u) => u.reasonCode === "PROCESSING_LIMIT_EXCEEDED"),
    ).toBe(true);
    expect(
      doc.ingestion!.unresolvedVisuals.some((u) => u.explanation.includes("never fetched")),
    ).toBe(true);

    // 4. Character & block limits cover slide text + speaker notes without silent truncation
    const withNotes = buildSimplePptx({ includeSpeakerNotes: true });
    expect(() =>
      extractNativePptxDocument(
        { fileName: "char-cap.pptx", content: withNotes },
        { limits: { maxExtractedCharacters: 40 } },
      ),
    ).toThrowError(/character limit/i);

    expect(() =>
      extractNativePptxDocument(
        { fileName: "block-cap.pptx", content: withNotes },
        { limits: { maxExtractedBlocks: 2 } },
      ),
    ).toThrowError(/block limit/i);
  });
});
