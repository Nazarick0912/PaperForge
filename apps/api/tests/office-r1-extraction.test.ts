import { DatabaseSync } from "node:sqlite";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { projectSourceSegmentText, type SourceDocument } from "@paperforge/shared";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  extractNativeDocxDocument,
  extractNativePptxDocument,
  openBoundedOoxmlPackage,
} from "../src/services/documents/index.js";
import { resolveSourceContext } from "../src/services/source-context.js";
import { buildSourceUnderstanding } from "../src/services/documents/understanding/builder.js";
import {
  buildDocxArchive,
  buildPngHeaderBytes,
  buildSimpleDocx,
} from "./helpers/synthetic-docx.js";
import {
  buildPptxArchive,
  buildRichEducationalPptx,
  buildSimplePptx,
} from "./helpers/synthetic-pptx.js";

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const PPTX_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELS_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CONTENT_TYPES_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const PARTS = {
  presentation: "ppt/presentation.xml",
  presentationRels: "ppt/_rels/presentation.xml.rels",
  firstSlide: "ppt/slides/slide2.xml",
  firstSlideRels: "ppt/slides/_rels/slide2.xml.rels",
  notes: "ppt/notesSlides/notesSlide1.xml",
  chart: "ppt/charts/chart1.xml",
};

function rewritePart(
  files: Record<string, string | Uint8Array>,
  path: string,
  transform: (xml: string) => string,
): void {
  const original = files[path]!;
  files[path] = transform(typeof original === "string" ? original : strFromU8(original));
}

function wordFixture(
  body: string,
  extraParts: Record<string, string | Uint8Array> = {},
): SourceDocument {
  const parts = unzipSync(buildSimpleDocx([]));
  const content = buildDocxArchive({
    ...parts,
    "word/document.xml": `<w:document xmlns:w="${WORD_NS}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
      xmlns:r="${REL_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
      xmlns:adec="http://schemas.microsoft.com/office/drawing/2017/decorative">
      <w:body>${body}</w:body></w:document>`,
    ...extraParts,
  });
  return extractNativeDocxDocument({ fileName: "evidence.docx", content });
}

function select(document: SourceDocument, ids: readonly string[]) {
  const result = resolveSourceContext(
    ids.map((segmentId) => ({ documentId: document.id, segmentId })),
    [document],
  );
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.context.sources[0]!;
}

function chartFixture(seriesXml: string): SourceDocument {
  const files: Record<string, string | Uint8Array> = unzipSync(buildRichEducationalPptx());
  rewritePart(files, PARTS.chart, (xml) => xml.replace(/<c:ser>[\s\S]*?<\/c:ser>/, seriesXml));
  return extractNativePptxDocument({ fileName: "chart.pptx", content: buildPptxArchive(files) });
}

it("accepts an image-only title placeholder on a cover and keeps an unknown picture as a gap", () => {
  function read(type: string) {
    const files: Record<string, string | Uint8Array> = unzipSync(buildRichEducationalPptx());
    files["ppt/slides/_rels/slide1.xml.rels"] = files["ppt/slides/_rels/slide3.xml.rels"]!;
    rewritePart(files, "ppt/slides/slide1.xml", (xml) =>
      xml
        .replace(
          /<p:spTree>[\s\S]*?<\/p:spTree>/,
          '<p:spTree><p:pic><p:nvPicPr><p:cNvPr id="4" name="Picture"/><p:cNvPicPr/><p:nvPr><p:ph type="' +
            type +
            '"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rIdDiag"/></p:blipFill></p:pic></p:spTree>',
        )
        .replace("<p:sld ", '<p:sld xmlns:r="' + REL_NS + '" '),
    );
    const doc = extractNativePptxDocument({
      fileName: "Slides.pptx",
      content: buildPptxArchive(files),
    });
    return buildSourceUnderstanding(doc).readiness.reasons.filter((r) =>
      r.location?.numbers.includes(1),
    );
  }
  expect(read("ctrTitle")).toEqual([]);
  expect(read("pic")).toMatchObject([{ code: "unread", severity: "gap" }]);
});

describe("OBS-45-12 native indexed chart observations", () => {
  it("joins per-series indexes, keeps zero, omits missing values, and projects the cache basis", () => {
    const doc = chartFixture(`
      <c:ser><c:tx><c:v>Yield</c:v></c:tx>
        <c:cat><c:strRef><c:strCache><c:ptCount val="3"/>
          <c:pt idx="2"><c:v>Catalyst C</c:v></c:pt>
          <c:pt idx="0"><c:v>Baseline A</c:v></c:pt>
          <c:pt idx="1"><c:v>Blank B</c:v></c:pt>
        </c:strCache></c:strRef></c:cat>
        <c:val><c:numRef><c:numCache><c:ptCount val="3"/>
          <c:pt idx="2"><c:v>96.4</c:v></c:pt>
          <c:pt idx="0"><c:v>0</c:v></c:pt>
        </c:numCache></c:numRef></c:val>
      </c:ser>
      <c:ser><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>Control</c:v></c:pt></c:strCache></c:strRef></c:tx>
        <c:cat><c:strLit><c:pt idx="0"><c:v>Catalyst C</c:v></c:pt><c:pt idx="1"><c:v>Baseline A</c:v></c:pt></c:strLit></c:cat>
        <c:val><c:numLit><c:pt idx="1"><c:v>11.0</c:v></c:pt><c:pt idx="0"><c:v>22.5</c:v></c:pt></c:numLit></c:val>
      </c:ser>`);
    const chart = doc.ingestion!.segmentEvidence.find((item) => item.kind === "chart")!;
    expect(chart.origin).toBe("native");
    expect(chart.chart.observedValues).toEqual([
      { precision: "exact", category: "Baseline A", series: "Yield", valueText: "0" },
      { precision: "exact", category: "Catalyst C", series: "Yield", valueText: "96.4" },
      { precision: "exact", category: "Catalyst C", series: "Control", valueText: "22.5" },
      { precision: "exact", category: "Baseline A", series: "Control", valueText: "11.0" },
    ]);
    expect(chart.chart.categories).toEqual(["Baseline A", "Blank B", "Catalyst C"]);
    const loss = chart.extractionLosses![0]!;
    expect(doc.warnings[loss.warningIndex]).toMatchObject({
      code: "UNREADABLE_CONTENT",
      message: loss.explanation,
    });
    const selected = select(doc, [chart.segmentId]);
    expect(selected.structuredContext?.segmentEvidence).toEqual([chart]);
    expect(selected.selectedSegments[0]?.text).toContain(
      'category="Catalyst C" series="Yield" value="96.4"',
    );
    expect(selected.selectedSegments[0]?.text).toContain(
      "not verified against the embedded workbook",
    );
  });

  it.each([
    '<c:strLit><c:pt idx="0"><c:v>First</c:v></c:pt><c:pt idx="0"><c:v>Ambiguous</c:v></c:pt></c:strLit>',
    '<c:multiLvlStrRef><c:multiLvlStrCache><c:lvl><c:pt idx="0"><c:v>Hierarchical label</c:v></c:pt></c:lvl></c:multiLvlStrCache></c:multiLvlStrRef>',
  ])("reports unusable category caches without emitting factual values", (categoryXml) => {
    const doc = chartFixture(`<c:ser><c:cat>${categoryXml}</c:cat>
      <c:val><c:numLit><c:pt idx="0"><c:v>42</c:v></c:pt></c:numLit></c:val></c:ser>`);
    const chart = doc.ingestion!.segmentEvidence.find((item) => item.kind === "chart")!;
    expect(chart.chart.observedValues).toEqual([]);
    const loss = chart.extractionLosses![0]!;
    expect(select(doc, [chart.segmentId]).warnings[loss.warningIndex]?.message).toMatch(
      /unsupported, missing, or ambiguous indexed cache/,
    );
  });
});

describe("OBS-45-13 Office table source cell fidelity", () => {
  it("keeps Word empty, unreadable, and literal text cells distinct in selected evidence", () => {
    const doc = wordFixture(`<w:tbl><w:tr>
      <w:tc><w:p/></w:tc>
      <w:tc><w:altChunk r:id="external"/><w:p/></w:tc>
      <w:tc><w:p><w:r><w:t xml:space="preserve">  001.00  </w:t></w:r></w:p></w:tc>
    </w:tr></w:tbl>`);
    const table = doc.ingestion!.segmentEvidence.find((item) => item.kind === "table")!;
    expect(table.table.cells.map((cell) => cell.content)).toEqual([
      { state: "empty" },
      { state: "unreadable" },
      { state: "text", text: "  001.00  " },
    ]);
    expect(doc.status).toBe("partial");
    const loss = table.extractionLosses![0]!;
    expect(doc.warnings[loss.warningIndex]?.code).toBe("UNREADABLE_CONTENT");
    const selected = select(doc, [table.segmentId]);
    expect(selected.structuredContext?.segmentEvidence).toEqual([table]);
    expect(selected.selectedSegments[0]?.text).toContain("<UNREADABLE>");
    expect(selected.selectedSegments[0]?.text).toContain('"  001.00  "');
  });

  it("uses warned text fallback for Word gridBefore and gridAfter omissions", () => {
    const doc =
      wordFixture(`<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>
      <w:tr><w:trPr><w:gridBefore w:val="1"/><w:gridAfter w:val="1"/></w:trPr>
        <w:tc><w:p><w:r><w:t xml:space="preserve">  Remaining text  </w:t></w:r></w:p></w:tc>
        <w:tc><w:altChunk r:id="external"/><w:p/></w:tc>
      </w:tr>
    </w:tbl>`);
    const evidence = doc.ingestion!.segmentEvidence[0]!;
    expect(evidence.kind).toBe("text");
    const selected = select(doc, [evidence.segmentId]);
    expect(selected.selectedSegments[0]?.text).toBe("  Remaining text  ");
    expect(evidence.extractionLosses?.[0]).toMatchObject({ reason: "layout-loss" });
    expect(selected.warnings[0]).toMatchObject({
      code: "LAYOUT_UNCERTAIN",
      message: expect.stringContaining("absent grid slots"),
    });
    expect(selected.warnings[0]?.message).toContain("Unsupported table cell content");
    expect(buildSourceUnderstanding(doc).readiness).toMatchObject({
      state: "needs-check",
      reasons: [{ code: "tables", message: "1 table could not be fully read." }],
    });
  });

  it("keeps DrawingML preserved spaces and distinguishes blank and unsupported cell bodies", () => {
    const files: Record<string, string | Uint8Array> = unzipSync(
      buildSimplePptx({ reordered: true, includeTable: true }),
    );
    rewritePart(files, PARTS.firstSlide, (xml) =>
      xml
        .replace("<a:t>1.40</a:t>", '<a:t xml:space="preserve">  1.40  </a:t>')
        .replace("<a:r><a:t>Merge Sort</a:t></a:r>", "<a:endParaRPr/>")
        .replace("<a:r><a:t>Time (ms)</a:t></a:r>", "<a:unknown/>"),
    );
    const doc = extractNativePptxDocument({
      fileName: "table.pptx",
      content: buildPptxArchive(files),
    });
    const evidence = doc.ingestion!.segmentEvidence.find((item) => item.kind === "table")!;
    expect(evidence.table.cells.map((cell) => cell.content)).toEqual([
      { state: "text", text: "Algorithm" },
      { state: "unreadable" },
      { state: "empty" },
      { state: "text", text: "  1.40  " },
    ]);
    expect(doc.warnings[evidence.extractionLosses![0]!.warningIndex]?.code).toBe(
      "UNREADABLE_CONTENT",
    );
  });

  it("falls back when Word has a merge continuation without a source anchor", () => {
    const doc = wordFixture(`<w:tbl><w:tr>
      <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
      <w:tc><w:p><w:r><w:t>Recoverable source value</w:t></w:r></w:p></w:tc>
    </w:tr></w:tbl>`);
    expect(doc.segments[0]?.text).toBe("Recoverable source value");
    expect(doc.ingestion?.segmentEvidence[0]).toMatchObject({
      kind: "text",
      extractionLosses: [{ reason: "layout-loss", warningIndex: 0 }],
    });
    expect(doc.warnings[0]?.message).toContain("orphaned vertical-merge continuation");
  });
});

describe("nested and incomplete Word tables", () => {
  const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const tc = (body: string) => `<w:tc>${body}</w:tc>`;
  const tr = (...cells: string[]) => `<w:tr>${cells.map(tc).join("")}</w:tr>`;
  const tbl = (...rows: string[]) => `<w:tbl>${rows.join("")}</w:tbl>`;
  const lostCell = '<w:altChunk r:id="external"/><w:p/>';
  const outline = (doc: SourceDocument) =>
    doc.ingestion!.segmentEvidence.map((item, index) => [
      item.provenance.kind === "docx" && item.provenance.elementId,
      item.kind === "table"
        ? item.table.cells.map(({ content }) => (content.state === "text" ? content.text : ""))
        : doc.segments[index]!.text,
    ]);

  const symbol = '<w:p><w:r><w:t>Above</w:t><w:sym w:char="F0B3"/><w:t>50</w:t></w:r></w:p>';
  it.each([
    ["block", lostCell],
    ["symbol", symbol],
  ])("flags an unsupported %s in a flattened table", (_name, content) => {
    const doc = wordFixture(tbl(tr(content + tbl(tr(p("Kept"))))));
    expect(buildSourceUnderstanding(doc).readiness).toMatchObject({
      state: "needs-check",
      reasons: [{ code: "tables" }],
    });
    expect(doc.segments.map((s) => s.text).join(" ")).not.toContain("Above50");
  });
  it.each([lostCell, symbol])("flags omitted body content in %s", (content) => {
    const doc = wordFixture(p("Keep this instruction") + content);
    expect(buildSourceUnderstanding(doc).readiness).toMatchObject({
      state: "needs-check",
      reasons: [{ code: "loss" }],
    });
    expect(doc.segments.map((s) => s.text).join(" ")).not.toContain("Above50");
  });

  it("excludes deleted rows, cells, paragraphs and nested tables from current Word text", () => {
    const deletedRow =
      "<w:tr><w:trPr><w:del/></w:trPr>" +
      tc(p("Withdrawn row") + tbl(tr(p("Withdrawn inner")))) +
      "</w:tr>";
    const deletedCell =
      "<w:tcPr><w:cellDel/></w:tcPr>" + p("Withdrawn cell") + tbl(tr(p("Withdrawn nested")));
    const current = p("Still current") + "<w:del>" + p("Withdrawn paragraph") + "</w:del>";
    const doc = wordFixture(
      tbl(deletedRow, tr(deletedCell, current)) +
        tbl(tr(current + tbl(tr(p("Inside"))), deletedCell)),
    );
    expect(outline(doc)).toEqual([
      ["docx:body/tbl[1]", ["Still current"]],
      ["docx:body/tbl[2]/tr[1]/tc[1]/p[1]", "Still current"],
      ["docx:body/tbl[2]/tr[1]/tc[1]/tbl[1]", ["Inside"]],
    ]);
    expect(doc.status).toBe("ready");
  });

  it.each(["false", "0", "off"])("respects disabled table header %s", (value) => {
    const doc = wordFixture(
      tbl(
        '<w:tr><w:trPr><w:tblHeader w:val="' +
          value +
          '"/></w:trPr>' +
          tc(p("Before") + tbl(tr(p("Inner"))) + p("After")) +
          tc(p("Second")) +
          "</w:tr>",
      ),
    );
    expect(outline(doc).map((item) => item[1])).toEqual(["Before", ["Inner"], "After", "Second"]);
  });

  it("reports deeply nested block and inline wrappers without overflowing", () => {
    const wrap = (content: string) =>
      "<w:customXml>".repeat(3500) + content + "</w:customXml>".repeat(3500);
    const doc = wordFixture(
      p("Safe") +
        tbl(tr(wrap(p("Hidden")), p("Inside"))) +
        "<w:p>" +
        wrap("<w:r><w:t>Hidden</w:t></w:r>") +
        "</w:p>",
    );
    expect(buildSourceUnderstanding(doc).readiness.state).toBe("needs-check");
    expect(doc.warnings.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(doc.segments)).not.toContain("Hidden");
  });

  it("reports a nonempty merged continuation even when the rest of the table is readable", () => {
    const doc = wordFixture(
      tbl(
        tr('<w:tcPr><w:vMerge w:val="restart"/></w:tcPr>' + p("Top")),
        tr("<w:tcPr><w:vMerge/></w:tcPr>" + p("More text")),
      ),
    );
    expect(buildSourceUnderstanding(doc).readiness).toMatchObject({
      state: "needs-check",
      reasons: [{ code: "tables" }],
    });
  });

  it("recognises the old fallback warning while treating ambiguous whitespace as a note", () => {
    const fallback = wordFixture(tbl(tr(p("One"), lostCell), tr(p("Two"))));
    const old =
      "Native table has absent grid slots that cannot be represented in a rectangular table. Unsupported cell content or significant whitespace alone was also omitted.";
    fallback.warnings[0]!.message = old;
    fallback.ingestion!.segmentEvidence[0]!.extractionLosses![0]!.explanation = old;

    const saved = wordFixture(tbl(tr(p("One"), lostCell)));
    const ambiguous =
      "1 native table cell(s) contain unsupported content or significant whitespace alone; marked unreadable.";
    saved.warnings[0]!.message = ambiguous;
    saved.ingestion!.segmentEvidence[0]!.extractionLosses![0]!.explanation = ambiguous;
    saved.segments[0]!.text = projectSourceSegmentText(saved.ingestion!.segmentEvidence[0]!);
    using db = new DatabaseSync(":memory:");
    migrate(db);
    const insert = db.prepare("INSERT INTO source_documents(id,payload) VALUES(?,?)");
    for (const doc of [fallback, saved]) insert.run(doc.id, JSON.stringify(doc));
    migrate(db);
    db.exec(
      `UPDATE source_understanding SET builder_version=7, listing=json_set(listing,'$.readiness',json('{"state":"ready","reasons":[]}'))`,
    );
    migrate(db);
    const read = db.prepare("SELECT listing FROM source_understanding WHERE source_id=?");
    const readiness = (id: string) => JSON.parse(String(read.get(id)?.listing)).readiness;
    expect(readiness(fallback.id)).toMatchObject({
      state: "needs-check",
      reasons: [{ code: "tables" }],
    });
    expect(readiness(saved.id)).toMatchObject({
      state: "ready",
      reasons: [{ code: "legacyCells", severity: "note" }],
    });
  });

  it("flattens a layout table and keeps the data table inside it", () => {
    const data = tbl(tr(p("Process"), p("Burst")), tr(p("P1"), p("8")));
    const doc = wordFixture(
      p("Answer all questions") +
        tbl(
          tr(p("1"), p("Study the table.") + data + p("Find the average wait."), p("(5 marks)")),
          tr(p("2"), p("Define a deadlock."), p("(2 marks)")),
        ) +
        p("End of paper"),
    );
    expect(outline(doc)).toEqual([
      ["docx:body/p[1]", "Answer all questions"],
      ["docx:body/tbl[1]/tr[1]/tc[1]/p[1]", "1"],
      ["docx:body/tbl[1]/tr[1]/tc[2]/p[1]", "Study the table."],
      ["docx:body/tbl[1]/tr[1]/tc[2]/tbl[1]", ["Process", "Burst", "P1", "8"]],
      ["docx:body/tbl[1]/tr[1]/tc[2]/p[2]", "Find the average wait."],
      ["docx:body/tbl[1]/tr[1]/tc[3]/p[1]", "(5 marks)"],
      ["docx:body/tbl[1]/tr[2]/tc[1]/p[1]", "2"],
      ["docx:body/tbl[1]/tr[2]/tc[2]/p[1]", "Define a deadlock."],
      ["docx:body/tbl[1]/tr[2]/tc[3]/p[1]", "(2 marks)"],
      ["docx:body/p[2]", "End of paper"],
    ]);
    // Only top-level body paragraphs are numbered.
    expect(doc.segments.map(({ locator }) => locator).filter(Boolean)).toEqual([
      { kind: "docx-paragraph", paragraphNumber: 1 },
      { kind: "docx-paragraph", paragraphNumber: 2 },
    ]);
    expect(doc.status).toBe("ready");
    expect(buildSourceUnderstanding(doc).readiness).toEqual({ state: "ready", reasons: [] });
  });

  it("keeps an outer table with a marked header row and reads its inner table after it", () => {
    const header = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${tc(p("Topic"))}${tc(p("Detail"))}</w:tr>`;
    const doc = wordFixture(tbl(header, tr(p("Heaps"), p("See below") + tbl(tr(p("Max heap"))))));
    expect(outline(doc)).toEqual([
      ["docx:body/tbl[1]", ["Topic", "Detail", "Heaps", "See below"]],
      ["docx:body/tbl[1]/tr[2]/tc[2]/tbl[1]", ["Max heap"]],
    ]);
    expect(doc.status).toBe("ready");
  });

  it("reads rows, cells and paragraphs inside content controls", () => {
    const control = (body: string) => `<w:sdt><w:sdtContent>${body}</w:sdtContent></w:sdt>`;
    const doc = wordFixture(
      tbl(
        control(tr(control(p("Unit")), p("Hours"))),
        `<w:tr>${control(tc(p("Loops")))}${tc(p("3"))}</w:tr>`,
      ),
    );
    expect(outline(doc)).toEqual([["docx:body/tbl[1]", ["Unit", "Hours", "Loops", "3"]]]);
    expect(doc.status).toBe("ready");
  });

  it("stops at five levels and reports the table it skipped", () => {
    let nested = tbl(tr(p("Level 6")));
    for (let level = 5; level > 0; level -= 1) nested = tbl(tr(p("Level " + level) + nested));
    const doc = wordFixture(nested);
    expect(doc.segments.map(({ text }) => text)).toEqual(
      [1, 2, 3, 4, 5].map((level) => "Level " + level),
    );
    expect(doc.warnings).toHaveLength(1);
    expect(doc.warnings[0]?.message).toContain("nested too deeply");
    expect(buildSourceUnderstanding(doc).readiness).toMatchObject({
      state: "needs-check",
      reasons: [{ code: "tables", severity: "gap", message: "1 table could not be fully read." }],
    });
  });

  it("counts each table with lost content once", () => {
    const doc = wordFixture(
      p("Answer all questions") +
        tbl(tr(p("Kept"), lostCell), tr(lostCell, p("Also kept"))) +
        tbl(tr(p("Second"), lostCell)),
    );
    expect(buildSourceUnderstanding(doc).readiness).toEqual({
      state: "needs-check",
      reasons: [{ code: "tables", severity: "gap", message: "2 tables could not be fully read." }],
    });
  });

  it.each([
    ["blank", tbl(tr("<w:p/>", "<w:p/>"))],
    ["ragged", tbl(tr(p("One"), p("Two")), tr(p("Three")))],
    [
      "spaces only in a cell",
      tbl(tr(p("One"), '<w:p><w:r><w:t xml:space="preserve">  </w:t></w:r></w:p>')),
    ],
    [
      "page break, bookmark and footnote markers",
      tbl(
        tr(
          '<w:bookmarkStart w:id="1" w:name="q"/><w:p><w:r><w:lastRenderedPageBreak/><w:t>7</w:t><w:footnoteReference w:id="2"/></w:r></w:p><w:bookmarkEnd w:id="1"/>',
          p("Total"),
        ),
      ),
    ],
  ])("keeps a document ready when nothing is lost: %s", (_name, table) => {
    const doc = wordFixture(p("Answer all questions") + table);
    expect(buildSourceUnderstanding(doc).readiness).toEqual({ state: "ready", reasons: [] });
  });
});

describe("OBS-45-14 and OBS-45-17 Office image evidence", () => {
  it("keeps unmarked small and large visuals, preserves alternate text, and reports unknown dimensions", () => {
    const images = [
      {
        id: "small",
        description: "The red dot indicates the active sensor",
        bytes: buildPngHeaderBytes(8, 8),
      },
      { id: "large", description: "Calibration arrangement", bytes: buildPngHeaderBytes(200, 100) },
      { id: "ornament", description: "", bytes: buildPngHeaderBytes(8, 8) },
      {
        id: "unknown",
        description: "Check the position of the probe",
        bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      },
    ];
    const imageParagraphs = images
      .map(
        ({ id, description }, index) =>
          `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="${index + 1}" name="${id}" descr="${description}"/>
        ${id === "ornament" ? '<adec:decorative val="1"/>' : ""}
        <a:blip r:embed="${id}"/></wp:inline></w:drawing></w:r></w:p>`,
      )
      .join("");
    const parts: Record<string, string | Uint8Array> = {};
    const rels: string[] = [];
    for (const { id, bytes } of images) {
      const part = `media/${id}.${id === "unknown" ? "jpg" : "png"}`;
      parts[`word/${part}`] = bytes;
      rels.push(`<Relationship Id="${id}" Type="${REL_NS}/image" Target="${part}"/>`);
    }
    parts["word/_rels/document.xml.rels"] =
      `<Relationships xmlns="${PACKAGE_RELS_NS}">${rels.join("")}</Relationships>`;
    const doc = wordFixture(
      `<w:p><w:r><w:t>Instructions</w:t></w:r></w:p>${imageParagraphs}`,
      parts,
    );
    const visuals = doc.ingestion!.unresolvedVisuals;
    expect(visuals.map((item) => item.reasonCode)).toEqual([
      "VISUAL_PROCESSING_DISABLED",
      "VISUAL_PROCESSING_DISABLED",
      "UNSUPPORTED_MEDIA_FORMAT",
    ]);
    expect(visuals.map((item) => item.provenance)).toMatchObject([
      { paragraphNumber: 2, sourcePart: "word/document.xml", relationshipId: "small" },
      { paragraphNumber: 3, sourcePart: "word/document.xml", relationshipId: "large" },
      { paragraphNumber: 5, sourcePart: "word/document.xml", relationshipId: "unknown" },
    ]);
    expect(visuals.map((item) => item.explanation)).toEqual([
      expect.stringContaining("The red dot indicates the active sensor"),
      expect.stringContaining("Calibration arrangement"),
      expect.stringContaining("Check the position of the probe"),
    ]);
    expect(visuals[2]?.limitations).toEqual([expect.stringContaining("unverifiable dimensions")]);
    expect(doc.warnings[visuals[2]!.warningIndex]?.code).toBe("OMITTED_VISUAL_CONTENT");
    expect(doc.ingestion?.visualAssets).toEqual([]);
  });
});

describe("OBS-45-18 Word visual revision visibility", () => {
  const drawings = [
    { id: "current", alternateText: "Use the active sensor." },
    { id: "deleted", alternateText: "Set the load to 900 N." },
    { id: "movedFrom", alternateText: "Use the retired position." },
    { id: "inserted", alternateText: "Use the replacement sensor." },
    { id: "movedTo", alternateText: "Use the new position." },
    { id: "ornament", alternateText: "Decorative divider." },
  ];
  const media: Record<string, string | Uint8Array> = {
    "word/_rels/document.xml.rels": `<Relationships xmlns="${PACKAGE_RELS_NS}">${drawings
      .map(({ id }) => `<Relationship Id="${id}" Type="${REL_NS}/image" Target="media/${id}.png"/>`)
      .join("")}</Relationships>`,
  };
  for (const { id } of drawings) media[`word/media/${id}.png`] = buildPngHeaderBytes(8, 8);

  function drawing(id: string): string {
    const index = drawings.findIndex((entry) => entry.id === id);
    return `<w:r><w:drawing><wp:inline>
      <wp:docPr id="${index + 1}" name="${id}" descr="${drawings[index]!.alternateText}"/>
      ${id === "ornament" ? '<adec:decorative val="1"/>' : ""}
      <a:blip r:embed="${id}"/>
    </wp:inline></w:drawing></w:r>`;
  }

  it("retains current, inserted, and moved-to drawings while excluding withdrawn alternate text from selected warnings", () => {
    const doc = wordFixture(
      `
      <w:p><w:r><w:t>Calibration instructions</w:t></w:r></w:p>
      <w:p>${drawing("current")}
        <w:del w:id="1">${drawing("deleted")}</w:del>
        <w:moveFrom w:id="2">${drawing("movedFrom")}</w:moveFrom>
      </w:p>
      <w:p><w:ins w:id="3">${drawing("inserted")}</w:ins></w:p>
      <w:p><w:moveTo w:id="4">${drawing("movedTo")}</w:moveTo>${drawing("ornament")}</w:p>
    `,
      media,
    );

    expect(doc.status).toBe("partial");
    expect(doc.ingestion?.visualAssets).toEqual([]);
    const visuals = doc.ingestion!.unresolvedVisuals;
    expect(visuals).toMatchObject([
      {
        reasonCode: "VISUAL_PROCESSING_DISABLED",
        provenance: { paragraphNumber: 2, relationshipId: "current" },
      },
      {
        reasonCode: "VISUAL_PROCESSING_DISABLED",
        provenance: { paragraphNumber: 3, relationshipId: "inserted" },
      },
      {
        reasonCode: "VISUAL_PROCESSING_DISABLED",
        provenance: { paragraphNumber: 4, relationshipId: "movedTo" },
      },
    ]);
    const selected = select(doc, [doc.segments[0]!.id]);
    expect(selected.selectedSegments.map(({ text }) => text)).toEqual(["Calibration instructions"]);
    expect(selected.warnings).toEqual(
      ["Use the active sensor.", "Use the replacement sensor.", "Use the new position."].map(
        (alternateText) =>
          expect.objectContaining({
            code: "OMITTED_VISUAL_CONTENT",
            message: expect.stringContaining(alternateText),
          }),
      ),
    );
    expect(visuals.map(({ warningIndex }) => warningIndex)).toEqual([0, 1, 2]);
  });

  it("keeps a source ready when its only drawings belong to withdrawn revisions", () => {
    const doc = wordFixture(
      `<w:p><w:r><w:t>Read the calibration instructions.</w:t></w:r>
      <w:del w:id="1">${drawing("deleted")}</w:del>
      <w:moveFrom w:id="2">${drawing("movedFrom")}</w:moveFrom>
    </w:p>`,
      media,
    );
    expect(doc.status).toBe("ready");
    expect(doc.ingestion?.unresolvedVisuals).toEqual([]);
    expect(select(doc, [doc.segments[0]!.id]).warnings).toEqual([]);
  });
});

it("marks only the first text span in each Word heading", () => {
  const heading = '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>';
  const doc = wordFixture(`
    <w:p>${heading}<w:r><w:t>Overview</w:t></w:r></w:p>
    <w:p>${heading}<w:r><w:t>Limit</w:t></w:r><m:oMath><m:r><m:t>5</m:t></m:r></m:oMath><w:r><w:t>volts</w:t></w:r></w:p>
    <w:p><w:r><w:t>Ordinary paragraph</w:t></w:r></w:p>`);
  expect(doc.ingestion?.segmentEvidence.map((item) => item.provenance)).toMatchObject([
    { elementId: "docx:body/p[1]/heading" },
    { elementId: "docx:body/p[2]/text[1]/heading" },
    { elementId: "docx:body/p[2]/math[1]" },
    { elementId: "docx:body/p[2]/text[2]" },
    { elementId: "docx:body/p[3]" },
  ]);
});

describe("OBS-45-15 ordered Word equations", () => {
  it("keeps inline and standalone OMML in body order and segment-selected SourceContext", () => {
    const math = (value: number) => `<m:oMath><m:r><m:t>${value}</m:t></m:r></m:oMath>`;
    const doc = wordFixture(`
      <w:p><w:r><w:t xml:space="preserve">The safe limit is </w:t></w:r>${math(5)}
        <w:del>${math(999)}</w:del><w:ins><w:r><w:t xml:space="preserve"> volts, at </w:t></w:r></w:ins>
        <w:moveTo>${math(2)}</w:moveTo><w:r><w:t xml:space="preserve"> amps.</w:t></w:r>
      </w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Reference value</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:p><m:oMathPara>${math(7)}</m:oMathPara></w:p>
      <w:p><w:r><w:t>After the equation.</w:t></w:r></w:p>`);
    const evidence = doc.ingestion!.segmentEvidence;
    expect(doc.status).toBe("ready");
    expect(evidence.map((item) => item.kind)).toEqual([
      "text",
      "equation",
      "text",
      "equation",
      "text",
      "table",
      "equation",
      "text",
    ]);
    expect(
      evidence.filter((item) => item.kind === "equation").map((item) => item.equation.displayText),
    ).toEqual(["5", "2", "7"]);
    expect(evidence.map((item) => item.provenance)).toMatchObject([
      { paragraphNumber: 1, structuralOrder: 1 },
      { paragraphNumber: 1, structuralOrder: 2 },
      { paragraphNumber: 1, structuralOrder: 3 },
      { paragraphNumber: 1, structuralOrder: 4 },
      { paragraphNumber: 1, structuralOrder: 5 },
      { structuralOrder: 6 },
      { paragraphNumber: 2, structuralOrder: 7 },
      { paragraphNumber: 3, structuralOrder: 8 },
    ]);
    const inline = evidence.slice(0, 5);
    const selected = select(doc, inline.map((item) => item.segmentId).reverse());
    expect(selected.selectedSegments.map((item) => item.text)).toEqual([
      "The safe limit is ",
      expect.stringContaining('display: "5"'),
      " volts, at ",
      expect.stringContaining('display: "2"'),
      " amps.",
    ]);
    expect(selected.structuredContext?.segmentEvidence).toEqual(inline);
  });

  it("reports omitted math inside unsupported markup at the actual paragraph", () => {
    const doc = wordFixture(`<w:p><w:r><w:t>Before</w:t></w:r></w:p>
      <w:p><w:r><w:t>Instruction</w:t></w:r>
      <extension xmlns="urn:sample:unrelated"><m:oMath><m:r><m:t>5</m:t></m:r></m:oMath></extension></w:p>`);
    expect(doc.status).toBe("partial");
    expect(doc.segments.map((item) => item.text)).toEqual(["Before", "Instruction"]);
    expect(doc.warnings).toEqual([
      expect.objectContaining({
        code: "LAYOUT_UNCERTAIN",
        message: expect.stringContaining("reading order could not be established"),
        locator: { kind: "docx-paragraph", paragraphNumber: 2 },
      }),
    ]);
  });
});

describe("OBS-45-16 typed Office parts", () => {
  it.each([
    ["Word", buildSimpleDocx(["Word body"]), "word/document.xml", WORD_NS],
    ["PowerPoint", buildSimplePptx(), PARTS.presentation, PPTX_NS],
  ] as const)(
    "rejects a %s main root in a foreign namespace",
    (format, archive, part, namespace) => {
      const files: Record<string, string | Uint8Array> = unzipSync(archive);
      rewritePart(files, part, (xml) => xml.replace(namespace, "urn:sample:unrelated"));
      const extract = format === "Word" ? extractNativeDocxDocument : extractNativePptxDocument;
      expect(() =>
        extract({
          fileName: format === "Word" ? "wrong.docx" : "wrong.pptx",
          content: buildDocxArchive(files),
        }),
      ).toThrowError(expect.objectContaining({ code: "UNSUPPORTED_FILE_TYPE" }));
    },
  );

  it.each(["relationship type", "root", "shape tree", "content type", "absent"] as const)(
    "skips a slide with invalid %s while preserving the next slide's original position",
    (defect) => {
      const files: Record<string, string | Uint8Array> = unzipSync(
        buildSimplePptx({ reordered: true }),
      );
      if (defect === "relationship type") {
        rewritePart(files, PARTS.presentationRels, (xml) =>
          xml.replace(`${REL_NS}/slide"`, 'urn:sample:relationships/slide"'),
        );
      } else if (defect === "root") {
        rewritePart(files, PARTS.firstSlide, (xml) => xml.replaceAll("p:sld", "p:sldLayout"));
      } else if (defect === "shape tree") {
        rewritePart(files, PARTS.firstSlide, (xml) => xml.replaceAll("p:cSld", "p:other"));
      } else if (defect === "content type") {
        rewritePart(files, "[Content_Types].xml", (xml) =>
          xml.replace(
            "</Types>",
            `<Override PartName="/${PARTS.firstSlide}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/></Types>`,
          ),
        );
      } else {
        delete files[PARTS.firstSlide];
      }
      const doc = extractNativePptxDocument({
        fileName: "typed.pptx",
        content: buildPptxArchive(files),
      });
      expect(doc.status).toBe("partial");
      expect(doc.warnings).toEqual([
        expect.objectContaining({
          code: "UNREADABLE_CONTENT",
          locator: { kind: "pptx-slide", slideNumber: 1 },
        }),
      ]);
      expect(doc.segments).toEqual([
        expect.objectContaining({
          text: "Logical Slide Two",
          locator: { kind: "pptx-slide", slideNumber: 2 },
        }),
      ]);
      expect(doc.ingestion?.segmentEvidence[0]?.provenance).toMatchObject({
        slideNumber: 2,
        sourcePart: "ppt/slides/slide1.xml",
      });
    },
  );

  it.each(["relationship type", "root", "absent"] as const)(
    "omits notes with invalid %s and keeps both instructional slides",
    (defect) => {
      const files: Record<string, string | Uint8Array> = unzipSync(
        buildSimplePptx({ reordered: true, includeSpeakerNotes: true }),
      );
      if (defect === "relationship type") {
        rewritePart(files, PARTS.firstSlideRels, (xml) =>
          xml.replace(`${REL_NS}/notesSlide`, `${REL_NS}/notesSlideLayout`),
        );
      } else if (defect === "root") {
        rewritePart(files, PARTS.notes, (xml) => xml.replaceAll("p:notes", "p:sld"));
      } else {
        delete files[PARTS.notes];
      }
      const doc = extractNativePptxDocument({
        fileName: "notes.pptx",
        content: buildPptxArchive(files),
      });
      expect(doc.ingestion?.auxiliaryContent).toEqual([]);
      expect(doc.warnings).toEqual([
        expect.objectContaining({
          code: "UNREADABLE_CONTENT",
          message: expect.stringContaining("Notes for slide 1"),
          locator: { kind: "pptx-slide", slideNumber: 1 },
        }),
      ]);
      expect(doc.segments.map((part) => part.text)).toEqual([
        "Logical Slide One",
        "Logical Slide Two",
      ]);
    },
  );
});

describe("OBS-45-17 classified Office archive accounting", () => {
  it("accepts exact generic bounds and rejects a cumulative actual-byte overage", () => {
    const archive = buildDocxArchive({
      "one.bin": Buffer.alloc(620),
      "two.bin": Buffer.alloc(400),
    });
    const limits = {
      maxEntryDecompressedBytes: 620,
      maxTotalDecompressedBytes: 1020,
      maxXmlBytes: 320,
      maxImageBytes: 300,
    };
    const result = openBoundedOoxmlPackage(archive, "bounded.docx", limits);
    expect(result.totalDecompressedBytes).toBe(1020);
    expect(result.entries.get("one.bin")?.byteLength).toBe(620);
    expect(() =>
      openBoundedOoxmlPackage(archive, "bounded.docx", {
        ...limits,
        maxTotalDecompressedBytes: 1019,
      }),
    ).toThrowError(expect.objectContaining({ code: "ZIP_TOTAL_DECOMPRESSED_LIMIT_EXCEEDED" }));
    expect(() =>
      openBoundedOoxmlPackage(archive, "bounded.docx", {
        ...limits,
        maxEntryDecompressedBytes: 619,
      }),
    ).toThrowError(expect.objectContaining({ code: "ZIP_ENTRY_DECOMPRESSED_LIMIT_EXCEEDED" }));
  });

  it.each([
    ["custom/unused.XML", undefined, "XML_TOO_LARGE"],
    ["custom/unused.rels", undefined, "XML_TOO_LARGE"],
    ["custom/unused.part", "application/example+xml", "XML_TOO_LARGE"],
    ["word/media/figure.PNG", undefined, "ZIP_ENTRY_DECOMPRESSED_LIMIT_EXCEEDED"],
    ["custom/figure.part", "image/png", "ZIP_ENTRY_DECOMPRESSED_LIMIT_EXCEEDED"],
  ])(
    "enforces the narrower bound for unused part %s even when the manifest follows it",
    (part, mime, code) => {
      const manifest = `<Types xmlns="${CONTENT_TYPES_NS}">${mime ? `<Override PartName="/${part}" ContentType="${mime}"/>` : ""}</Types>`;
      const archive = buildDocxArchive({
        [part]: Buffer.alloc(621),
        "[Content_Types].xml": manifest,
      });
      expect(() =>
        openBoundedOoxmlPackage(archive, "bounded.docx", {
          maxEntryDecompressedBytes: 900,
          maxXmlBytes: 620,
          maxImageBytes: 620,
        }),
      ).toThrowError(expect.objectContaining({ code, message: expect.stringContaining(part) }));
    },
  );
});
