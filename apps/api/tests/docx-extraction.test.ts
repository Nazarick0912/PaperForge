import { SourceDocumentSchema } from "@paperforge/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OoxmlSecurityError,
  extractNativeDocxDocument,
  mapOfficeTableToSourceTable,
  openBoundedOoxmlPackage,
  parseSafeXml,
} from "../src/services/documents/index.js";
import {
  buildDocxArchive,
  buildDuplicatePathZip,
  buildEncryptedFlagZip,
  buildPngHeaderBytes,
  buildRichEducationalDocx,
  buildSimpleDocx,
} from "./helpers/synthetic-docx.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PF-04.5-B native DOCX fidelity, provenance, auxiliary isolation, and unresolved visuals", () => {
  it("extracts a clean DOCX with paragraphs and a table as status ready with exact structural provenance", () => {
    const bytes = buildSimpleDocx(
      ["Introduction to Thermal Calibration", "Use Table 1 below to check sensor drift."],
      { includeSampleTable: true },
    );

    const doc = extractNativeDocxDocument({ fileName: "clean.docx", content: bytes });
    expect(SourceDocumentSchema.parse(doc)).toEqual(doc);
    expect(doc.format).toBe("docx");
    expect(doc.status).toBe("ready");
    expect(doc.warnings).toEqual([]);
    expect(doc.ingestion?.visualAssets).toEqual([]);
    expect(doc.ingestion?.unresolvedVisuals).toEqual([]);

    expect(doc.segments).toHaveLength(3);
    expect(doc.segments[0]!.text).toBe("Introduction to Thermal Calibration");
    expect(doc.segments[0]!.locator).toEqual({ kind: "docx-paragraph", paragraphNumber: 1 });
    expect(doc.segments[1]!.text).toBe("Use Table 1 below to check sensor drift.");
    expect(doc.segments[1]!.locator).toEqual({ kind: "docx-paragraph", paragraphNumber: 2 });

    // Table segment has NO fabricated paragraph locator; provenance uses docx:body/tbl[1]
    expect(doc.segments[2]!.locator).toBeUndefined();
    const tableEvidence = doc.ingestion!.segmentEvidence[2]!;
    expect(tableEvidence.kind).toBe("table");
    expect(tableEvidence.origin).toBe("native");
    expect(tableEvidence.provenance).toMatchObject({
      kind: "docx",
      granularity: "structural-element",
      section: "body",
      elementId: "docx:body/tbl[1]",
      structuralOrder: 3,
      sourcePart: "word/document.xml",
    });
    expect("paragraphNumber" in tableEvidence.provenance).toBe(false);

    if (tableEvidence.kind !== "table") throw new Error("Expected table evidence");
    expect(tableEvidence.table.rowCount).toBe(3);
    expect(tableEvidence.table.columnCount).toBe(3);
    const cellMap = new Map(
      tableEvidence.table.cells.map((c) => [`r${c.row}c${c.column}`, c.content] as const),
    );
    expect(cellMap.get("r2c2")).toEqual({ state: "text", text: "20.0" });
    expect(cellMap.get("r2c3")).toEqual({ state: "text", text: "+4.50" });
    expect(cellMap.get("r3c2")).toEqual({ state: "text", text: "-5.0" });
    expect(cellMap.get("r3c3")).toEqual({ state: "empty" });
  });

  it("recovers rich DOCX body ordering, headings, lists, repeated paragraphs, tracked changes, merged tables, OMML equations, auxiliary parts, and unresolved visuals", () => {
    const bytes = buildRichEducationalDocx();
    const doc = extractNativeDocxDocument({ fileName: "rich-exam.docx", content: bytes });

    expect(SourceDocumentSchema.parse(doc)).toEqual(doc);
    expect(doc.status).toBe("partial");
    expect(doc.ingestion?.visualAssets).toEqual([]);

    const evidence = doc.ingestion!.segmentEvidence;
    expect(evidence).toHaveLength(doc.segments.length);

    // 1. Body ordering, headings, lists, repeated paragraphs, tracked-change exclusion/inclusion
    const textSegments = doc.segments.filter((_, idx) => evidence[idx]!.kind === "text");
    expect(textSegments.map((s) => s.text)).toEqual([
      "PaperForge Synthetic Word Assessment",
      "1. Core Mechanics Concepts",
      "Analyze the forces acting on a 5 kg block on a 25-degree incline.",
      "Show all steps clearly with SI units.",
      "1. Identify all force vectors.",
      "2. Resolve gravitational force mg into components.",
      "• Mass m = 5.0 kg",
      "2. Calibration Readings",
      "Show all steps clearly with SI units.",
    ]);
    // Deleted (`10 kg`) and moved-from (`OBSOLETE`) tracked changes excluded; repeated instruction kept twice
    const combinedBodyText = textSegments.map((s) => s.text).join("\n");
    expect(combinedBodyText).not.toContain("10 kg");
    expect(combinedBodyText).not.toContain("OBSOLETE");
    expect(
      textSegments.filter((s) => s.text === "Show all steps clearly with SI units."),
    ).toHaveLength(2);

    // 2. Merged table with vertical vMerge rowSpan=2, horizontal gridSpan=2, exact numbers, NA, empty cell
    const tableIdx = evidence.findIndex((e) => e.kind === "table");
    expect(tableIdx).toBeGreaterThan(0);
    const tableEv = evidence[tableIdx]!;
    if (tableEv.kind !== "table") throw new Error("Expected table");
    expect(tableEv.table.rowCount).toBe(4);
    expect(tableEv.table.columnCount).toBe(4);
    const phase1 = tableEv.table.cells.find((c) => c.row === 2 && c.column === 1)!;
    expect(phase1).toMatchObject({
      rowSpan: 2,
      columnSpan: 1,
      role: "data",
      content: { state: "text", text: "Phase I" },
    });
    const ambient = tableEv.table.cells.find((c) => c.row === 2 && c.column === 2)!;
    expect(ambient).toMatchObject({
      rowSpan: 1,
      columnSpan: 2,
      content: { state: "text", text: "Controlled Ambient (20.0 °C / 100.0 Ω)" },
    });
    const literalNa = tableEv.table.cells.find((c) => c.row === 3 && c.column === 3)!;
    expect(literalNa.content).toEqual({ state: "text", text: "NA" });
    const blankCell = tableEv.table.cells.find((c) => c.row === 3 && c.column === 4)!;
    expect(blankCell.content).toEqual({ state: "empty" });
    const trailingZero = tableEv.table.cells.find((c) => c.row === 4 && c.column === 3)!;
    expect(trailingZero.content).toEqual({ state: "text", text: "98.40" });

    // 3. Exact OMML equation vs complex approximate OMML equation
    const eqEvidences = evidence.filter((e) => e.kind === "equation");
    expect(eqEvidences).toHaveLength(2);

    const exactEq = eqEvidences[0]!;
    if (exactEq.kind !== "equation") throw new Error("Expected equation");
    expect(exactEq.equation.isApproximate).toBeUndefined();
    expect(exactEq.equation.latex?.derivation).toBe("normalized");
    expect(exactEq.equation.latex?.source).toContain("\\frac");
    expect(exactEq.equation.latex?.source).toContain("\\sqrt");
    expect(exactEq.equation.nativeRepresentation?.format).toBe("omml");
    expect(exactEq.extractionLosses).toBeUndefined();

    const complexEq = eqEvidences[1]!;
    if (complexEq.kind !== "equation") throw new Error("Expected equation");
    expect(complexEq.equation.isApproximate).toBe(true);
    expect(complexEq.equation.latex).toBeUndefined();
    expect(complexEq.equation.nativeRepresentation?.format).toBe("omml");
    expect(complexEq.extractionLosses?.[0]?.reason).toBe("layout-loss");

    // 4. Auxiliary parts strictly separated from canonical body segments (with footnote/endnote separators excluded)
    const aux = doc.ingestion!.auxiliaryContent;
    expect(aux.some((a) => a.kind === "header" && a.text.includes("PHY-201"))).toBe(true);
    expect(aux.some((a) => a.kind === "footer" && a.text.includes("Practice Footer"))).toBe(true);
    expect(aux.some((a) => a.kind === "footnote" && a.text.includes("g = 9.81"))).toBe(true);
    expect(aux.some((a) => a.kind === "footnote" && a.text === "---")).toBe(false);
    expect(aux.some((a) => a.kind === "endnote" && a.text.includes("lab calibration"))).toBe(true);
    expect(aux.some((a) => a.kind === "endnote" && a.text === "___")).toBe(false);
    expect(
      aux.some((a) => a.kind === "comment" && a.text.includes("Check significant figures")),
    ).toBe(true);
    expect(
      aux.some(
        (a) =>
          a.kind === "other" &&
          a.provenance.kind === "docx" &&
          a.provenance.section === "textbox" &&
          a.text.includes("Callout inside floating text box"),
      ),
    ).toBe(true);
    expect(combinedBodyText).not.toContain("PHY-201");
    expect(combinedBodyText).not.toContain("Practice Footer");
    expect(combinedBodyText).not.toContain("Callout inside floating text box");

    // 5. Meaningful unresolved visuals recorded without visualAssetIds; decorative 8x8 icon skipped
    const unresolved = doc.ingestion!.unresolvedVisuals;
    expect(unresolved.every((u) => u.visualAssetIds === undefined)).toBe(true);
    expect(unresolved.some((u) => u.reasonCode === "VISUAL_PROCESSING_DISABLED")).toBe(true);
    expect(unresolved.some((u) => u.reasonCode === "UNSUPPORTED_MEDIA_FORMAT")).toBe(true);
    expect(
      unresolved.some(
        (u) =>
          u.reasonCode === "UNSUPPORTED_VISUAL_STRUCTURE" && u.explanation.includes("SmartArt"),
      ),
    ).toBe(true);
    expect(
      unresolved.some(
        (u) =>
          u.reasonCode === "UNSUPPORTED_VISUAL_STRUCTURE" && u.explanation.includes("OLE object"),
      ),
    ).toBe(true);
    expect(
      unresolved.some(
        (u) =>
          u.reasonCode === "UNSUPPORTED_VISUAL_STRUCTURE" && u.explanation.includes("text box"),
      ),
    ).toBe(true);
    expect(unresolved.some((u) => u.explanation.includes("spacer.png"))).toBe(false);
  });

  it("discovers non-default main document part through _rels/.rels officeDocument relationship", () => {
    const customDocx = buildDocxArchive({
      "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
        <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
          <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
          <Default Extension="xml" ContentType="application/xml"/>
          <Override PartName="/word/custom-main.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
        </Types>`,
      "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rMain" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/custom-main.xml"/>
        </Relationships>`,
      "word/custom-main.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body><w:p><w:r><w:t>Loaded via OPC relationship discovery.</w:t></w:r></w:p></w:body>
        </w:document>`,
    });

    const doc = extractNativeDocxDocument({ fileName: "custom-part.docx", content: customDocx });
    expect(doc.status).toBe("ready");
    expect(doc.segments[0]!.text).toBe("Loaded via OPC relationship discovery.");
    const prov = doc.ingestion!.segmentEvidence[0]!.provenance;
    expect(prov.kind === "docx" && prov.sourcePart).toBe("word/custom-main.xml");
  });

  it("handles empty DOCX as unusable with NO_USABLE_TEXT warning", () => {
    const emptyDocx = buildSimpleDocx([]);
    const doc = extractNativeDocxDocument({ fileName: "empty.docx", content: emptyDocx });
    expect(doc.status).toBe("unusable");
    expect(doc.segments).toEqual([]);
    expect(doc.warnings.some((w) => w.code === "NO_USABLE_TEXT")).toBe(true);
  });

  it("pads ragged tables with explicit empty cells + layout-loss and falls back cleanly on oversized tables", () => {
    const ragged = mapOfficeTableToSourceTable({
      rows: [
        {
          isExplicitHeader: true,
          cells: [
            { colSpan: 1, verticalMerge: "none", text: "A" },
            { colSpan: 1, verticalMerge: "none", text: "B" },
            { colSpan: 1, verticalMerge: "none", text: "C" },
          ],
        },
        {
          isExplicitHeader: false,
          cells: [{ colSpan: 1, verticalMerge: "none", text: "1.0" }],
        },
      ],
    });
    expect(ragged.kind).toBe("table");
    if (ragged.kind !== "table") throw new Error("Expected table");
    expect(ragged.table.rowCount).toBe(2);
    expect(ragged.table.columnCount).toBe(3);
    expect(ragged.table.cells).toHaveLength(6);
    expect(ragged.extractionLosses[0]?.reason).toBe("layout-loss");

    const hugeRows = Array.from({ length: 505 }, (_, i) => ({
      isExplicitHeader: i === 0,
      cells: [{ colSpan: 1, verticalMerge: "none" as const, text: `Row ${i + 1}` }],
    }));
    const oversized = mapOfficeTableToSourceTable({ rows: hugeRows });
    expect(oversized.kind).toBe("unrepresentable");
    if (oversized.kind === "unrepresentable") {
      expect(oversized.reason).toBe("layout-loss");
      expect(oversized.fallbackText).toContain("Row 1");
    }
  });
});

describe("PF-04.5-B OOXML package validation, security controls, and resource limits", () => {
  it("enforces actual inflated per-entry and total byte caps, entry count cap, and file size cap", () => {
    const compressible = buildDocxArchive(
      {
        "[Content_Types].xml": "<Types/>",
        "_rels/.rels": "<Relationships/>",
        "word/document.xml": "A".repeat(120_000),
      },
      9,
    );
    expect(compressible.byteLength).toBeLessThan(2_000);

    expect(() =>
      openBoundedOoxmlPackage(compressible, "bomb.docx", { maxEntryDecompressedBytes: 32_768 }),
    ).toThrowError(OoxmlSecurityError);

    try {
      openBoundedOoxmlPackage(compressible, "bomb.docx", { maxEntryDecompressedBytes: 32_768 });
    } catch (err) {
      expect((err as OoxmlSecurityError).code).toBe("ZIP_ENTRY_DECOMPRESSED_LIMIT_EXCEEDED");
    }

    const twoEntryArchive = buildDocxArchive(
      {
        "[Content_Types].xml": "<Types/>",
        "_rels/.rels": "<Relationships/>",
        "word/part1.xml": "A".repeat(30_000),
        "word/part2.xml": "B".repeat(30_000),
      },
      9,
    );
    try {
      openBoundedOoxmlPackage(twoEntryArchive, "total-bomb.docx", {
        maxEntryDecompressedBytes: 40_000,
        maxTotalDecompressedBytes: 50_000,
      });
      expect.unreachable("Expected ZIP_TOTAL_DECOMPRESSED_LIMIT_EXCEEDED");
    } catch (err) {
      expect(err).toBeInstanceOf(OoxmlSecurityError);
      expect((err as OoxmlSecurityError).code).toBe("ZIP_TOTAL_DECOMPRESSED_LIMIT_EXCEEDED");
    }

    try {
      openBoundedOoxmlPackage(buildSimpleDocx(["ok"]), "many.docx", { maxZipEntries: 2 });
    } catch (err) {
      expect((err as OoxmlSecurityError).code).toBe("ZIP_ENTRY_LIMIT_EXCEEDED");
    }

    try {
      openBoundedOoxmlPackage(buildSimpleDocx(["ok"]), "big.docx", { maxInputFileBytes: 100 });
    } catch (err) {
      expect((err as OoxmlSecurityError).code).toBe("FILE_TOO_LARGE");
    }
  });

  it("rejects traversal paths, duplicate case-insensitive entries, encrypted ZIPs, OLE2 containers, DTD/XXE, malformed XML, and PPTX-as-DOCX", () => {
    const traversal = buildDocxArchive({ "../evil.xml": "<x/>" });
    expect(() => openBoundedOoxmlPackage(traversal, "t.docx")).toThrowError(/traversal/i);

    const dup = buildDuplicatePathZip("word/document.xml");
    expect(() => openBoundedOoxmlPackage(dup, "dup.docx")).toThrowError(/Duplicate ZIP entry/i);

    const encZip = buildEncryptedFlagZip();
    expect(() => openBoundedOoxmlPackage(encZip, "enc.docx")).toThrowError(/Encrypted ZIP/i);

    const oleEncrypted = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.from("EncryptedPackage\0EncryptionInfo"),
    ]);
    expect(() => openBoundedOoxmlPackage(oleEncrypted, "pw.docx")).toThrowError(/encrypted/i);

    const oleLegacy = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.from("WordDocument"),
    ]);
    expect(() => openBoundedOoxmlPackage(oleLegacy, "old.docx")).toThrowError(/Legacy binary/i);

    expect(() =>
      parseSafeXml(
        Buffer.from(
          '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document>&xxe;</w:document>',
        ),
        "word/document.xml",
      ),
    ).toThrowError(/DTD or XML entity/i);

    const malformedDocx = buildDocxArchive({
      "[Content_Types].xml":
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      "_rels/.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      "word/document.xml": "<w:document><w:body><w:p></w:body>",
    });
    expect(() =>
      extractNativeDocxDocument({ fileName: "bad.docx", content: malformedDocx }),
    ).toThrowError(/Malformed XML/i);

    const pptxAsDocx = buildDocxArchive({
      "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`,
      "_rels/.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
      "ppt/presentation.xml": `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
    });
    expect(() =>
      extractNativeDocxDocument({ fileName: "disguised.docx", content: pptxAsDocx }),
    ).toThrowError(/PowerPoint presentation/i);
  });

  it("enforces maxXmlBytes across .rels, styles.xml, and numbering.xml", () => {
    const bigStyles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${" ".repeat(2_000)}</w:styles>`;
    const docx = buildDocxArchive({
      "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
      "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
      "word/styles.xml": bigStyles,
      "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hi</w:t></w:r></w:p></w:body></w:document>`,
    });

    expect(() =>
      extractNativeDocxDocument(
        { fileName: "big-styles.docx", content: docx },
        { limits: { maxXmlBytes: 1_000 } },
      ),
    ).toThrowError(/exceeds maxXmlBytes/i);
  });

  it("blocks external relationships with zero network fetches, skips macros safely, enforces 16 MP image limit, and enforces char/block limits including auxiliary content", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new Error("FORBIDDEN_NETWORK_CALL");
    });

    const extAndMacroAndHugeImg = buildDocxArchive({
      "[Content_Types].xml": `<?xml version="1.0"?>
        <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
          <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
          <Default Extension="xml" ContentType="application/xml"/>
          <Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>
          <Override PartName="/word/document.xml" ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/>
        </Types>`,
      "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://malicious.example.invalid/pixel.png" TargetMode="External"/>
        <Relationship Id="rHuge" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/huge.png"/>
      </Relationships>`,
      "word/vbaProject.bin": new Uint8Array([0x00, 0x01, 0x02, 0x03]),
      "word/media/huge.png": buildPngHeaderBytes(6000, 6000),
      "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <w:body>
          <w:p>
            <w:r><w:t>Safe native instruction preserved.</w:t></w:r>
            <w:r><w:drawing><a:blip r:link="rExt"/></w:drawing></w:r>
            <w:r><w:drawing><a:blip r:embed="rHuge"/></w:drawing></w:r>
          </w:p>
        </w:body>
      </w:document>`,
    });

    const doc = extractNativeDocxDocument({
      fileName: "defensive.docx",
      content: extAndMacroAndHugeImg,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(doc.status).toBe("partial");
    expect(doc.segments[0]!.text).toBe("Safe native instruction preserved.");
    expect(doc.warnings.some((w) => /macro-enabled or active content/i.test(w.message))).toBe(true);
    expect(
      doc.ingestion!.unresolvedVisuals.some(
        (u) => u.reasonCode === "PROCESSING_LIMIT_EXCEEDED" && u.explanation.includes("16 MP"),
      ),
    ).toBe(true);
    expect(
      doc.ingestion!.unresolvedVisuals.some((u) => u.explanation.includes("never fetched")),
    ).toBe(true);

    // Character limit enforced across body + auxiliary without silent truncation
    expect(() =>
      extractNativeDocxDocument(
        { fileName: "char-limit.docx", content: buildSimpleDocx(["A".repeat(300)]) },
        { limits: { maxExtractedCharacters: 100 } },
      ),
    ).toThrowError(/character limit/i);

    // Block limit enforced without silent truncation
    expect(() =>
      extractNativeDocxDocument(
        { fileName: "block-limit.docx", content: buildSimpleDocx(["p1", "p2", "p3", "p4"]) },
        { limits: { maxExtractedBlocks: 3 } },
      ),
    ).toThrowError(/block limit/i);
  });
});
