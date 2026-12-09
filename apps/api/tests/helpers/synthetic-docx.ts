import { strToU8, zipSync } from "fflate";

const DEFAULT_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="emf" ContentType="image/x-emf"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const DEFAULT_ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

export function buildPngHeaderBytes(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(33, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return new Uint8Array(buf);
}

export function buildEmfHeaderBytes(): Uint8Array {
  const buf = Buffer.alloc(48, 0);
  buf.writeUInt32LE(1, 0);
  buf.writeUInt32LE(0x464d4520, 40);
  return new Uint8Array(buf);
}

export function buildDocxArchive(
  files: Record<string, string | Uint8Array>,
  level: 0 | 1 | 6 | 9 = 6,
): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [entryPath, value] of Object.entries(files)) {
    entries[entryPath] = typeof value === "string" ? strToU8(value) : value;
  }
  return zipSync(entries, { level });
}

export function buildSimpleDocx(
  paragraphs: readonly string[],
  options: { readonly includeSampleTable?: boolean } = {},
): Uint8Array {
  const pXml = paragraphs
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`)
    .join("");
  const tblXml = options.includeSampleTable
    ? `<w:tbl>
        <w:tr><w:trPr><w:tblHeader/></w:trPr>
          <w:tc><w:p><w:r><w:t>Trial</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Temp (°C)</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Drift (mV)</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>T1</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>20.0</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>+4.50</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>T2</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>-5.0</w:t></w:r></w:p></w:tc>
          <w:tc><w:p/></w:tc>
        </w:tr>
      </w:tbl>`
    : "";
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${pXml}${tblXml}</w:body>
</w:document>`;

  return buildDocxArchive({
    "[Content_Types].xml": DEFAULT_CONTENT_TYPES,
    "_rels/.rels": DEFAULT_ROOT_RELS,
    "word/document.xml": docXml,
  });
}

export function buildRichEducationalDocx(): Uint8Array {
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
</w:styles>`;

  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="2">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="20"><w:abstractNumId w:val="2"/></w:num>
</w:numbering>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
  <Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rIdFtr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
  <Relationship Id="rIdFn" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
  <Relationship Id="rIdEn" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/>
  <Relationship Id="rIdCmt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/diagram.png"/>
  <Relationship Id="rIdDeco" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/spacer.png"/>
  <Relationship Id="rIdEmf" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/figure.emf"/>
</Relationships>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:adec="http://schemas.microsoft.com/office/drawing/2017/decorative"
  xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"
  xmlns:o="urn:schemas-microsoft-com:office:office">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>PaperForge Synthetic Word Assessment</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>1. Core Mechanics Concepts</w:t></w:r></w:p>
    <w:p>
      <w:r><w:t>Analyze the forces acting on a </w:t></w:r>
      <w:del w:id="1"><w:r><w:delText>10 kg</w:delText></w:r></w:del>
      <w:ins w:id="2"><w:r><w:t>5 kg</w:t></w:r></w:ins>
      <w:moveFrom w:id="3"><w:r><w:t> OBSOLETE</w:t></w:r></w:moveFrom>
      <w:moveTo w:id="4"><w:r><w:t> block on a 25-degree incline.</w:t></w:r></w:moveTo>
    </w:p>
    <w:p><w:r><w:t>Show all steps clearly with SI units.</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr><w:r><w:t>Identify all force vectors.</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr><w:r><w:t>Resolve gravitational force mg into components.</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="20"/></w:numPr></w:pPr><w:r><w:t>Mass m = 5.0 kg</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>2. Calibration Readings</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>Phase</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Temp (°C)</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Resistance (Ω)</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Status</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Phase I</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Controlled Ambient (20.0 °C / 100.0 Ω)</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>OK</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
        <w:tc><w:p><w:r><w:t>-5.0</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>NA</w:t></w:r></w:p></w:tc>
        <w:tc><w:p/></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Phase II</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>0</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>98.40</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>+0.05</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p>
      <m:oMath>
        <m:r><m:t>x = </m:t></m:r>
        <m:f>
          <m:num>
            <m:r><m:t>-b ± </m:t></m:r>
            <m:rad><m:e><m:sSup><m:e><m:r><m:t>b</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup><m:r><m:t> - 4ac</m:t></m:r></m:e></m:rad>
          </m:num>
          <m:den><m:r><m:t>2a</m:t></m:r></m:den>
        </m:f>
      </m:oMath>
    </w:p>
    <w:p>
      <m:oMath>
        <m:nary><m:sub><m:r><m:t>0</m:t></m:r></m:sub><m:sup><m:r><m:t>∞</m:t></m:r></m:sup><m:e><m:r><m:t>f(x) dx</m:t></m:r></m:e></m:nary>
      </m:oMath>
    </w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline><a:blip r:embed="rIdImg1"/></wp:inline>
        </w:drawing>
      </w:r>
      <w:r>
        <w:drawing>
          <wp:inline><adec:decorative val="1"/><a:blip r:embed="rIdDeco"/></wp:inline>
        </w:drawing>
      </w:r>
      <w:r>
        <w:drawing>
          <wp:inline><a:blip r:embed="rIdEmf"/></wp:inline>
        </w:drawing>
      </w:r>
      <w:r>
        <w:drawing>
          <wp:anchor><w:txbxContent><w:p><w:r><w:t>Callout inside floating text box.</w:t></w:r></w:p></w:txbxContent></wp:anchor>
        </w:drawing>
      </w:r>
      <w:r>
        <w:drawing>
          <wp:inline><dgm:relIds r:dm="rIdSmart1"/></wp:inline>
        </w:drawing>
      </w:r>
      <w:r>
        <w:object><o:OLEObject ProgID="Equation.3"/></w:object>
      </w:r>
    </w:p>
    <w:p><w:r><w:t>Show all steps clearly with SI units.</w:t></w:r></w:p>
  </w:body>
</w:document>`;

  const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>PHY-201 Synthetic Header</w:t></w:r></w:p>
</w:hdr>`;

  const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>Practice Footer — Internal Only</w:t></w:r></w:p>
</w:ftr>`;

  const footnotesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnote w:type="separator" w:id="0"><w:p><w:r><w:t>---</w:t></w:r></w:p></w:footnote>
  <w:footnote w:id="1"><w:p><w:r><w:t>Footnote 1: Assume g = 9.81 m/s^2.</w:t></w:r></w:p></w:footnote>
</w:footnotes>`;

  const endnotesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:endnote w:type="continuationSeparator" w:id="-1"><w:p><w:r><w:t>___</w:t></w:r></w:p></w:endnote>
  <w:endnote w:id="1"><w:p><w:r><w:t>Endnote 1: Adapted from lab calibration sheet.</w:t></w:r></w:p></w:endnote>
</w:endnotes>`;

  const commentsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="1" w:author="Reviewer"><w:p><w:r><w:t>Check significant figures.</w:t></w:r></w:p></w:comment>
</w:comments>`;

  return buildDocxArchive({
    "[Content_Types].xml": DEFAULT_CONTENT_TYPES,
    "_rels/.rels": DEFAULT_ROOT_RELS,
    "word/_rels/document.xml.rels": docRelsXml,
    "word/styles.xml": stylesXml,
    "word/numbering.xml": numberingXml,
    "word/document.xml": documentXml,
    "word/header1.xml": headerXml,
    "word/footer1.xml": footerXml,
    "word/footnotes.xml": footnotesXml,
    "word/endnotes.xml": endnotesXml,
    "word/comments.xml": commentsXml,
    "word/media/diagram.png": buildPngHeaderBytes(480, 320),
    "word/media/spacer.png": buildPngHeaderBytes(8, 8),
    "word/media/figure.emf": buildEmfHeaderBytes(),
  });
}

export function buildDuplicatePathZip(entryPath: string): Uint8Array {
  const makeLocalEntry = (name: string, data: Buffer): Buffer => {
    const nameBuf = Buffer.from(name, "utf8");
    const hdr = Buffer.alloc(30);
    hdr.writeUInt32LE(0x04034b50, 0);
    hdr.writeUInt16LE(20, 4);
    hdr.writeUInt16LE(0, 6);
    hdr.writeUInt16LE(0, 8);
    hdr.writeUInt32LE(0, 14);
    hdr.writeUInt32LE(data.length, 18);
    hdr.writeUInt32LE(data.length, 22);
    hdr.writeUInt16LE(nameBuf.length, 26);
    hdr.writeUInt16LE(0, 28);
    return Buffer.concat([hdr, nameBuf, data]);
  };
  const e1 = makeLocalEntry(entryPath, Buffer.from("<a/>", "utf8"));
  const e2 = makeLocalEntry(entryPath.toUpperCase(), Buffer.from("<b/>", "utf8"));
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  return new Uint8Array(Buffer.concat([e1, e2, eocd]));
}

export function buildEncryptedFlagZip(): Uint8Array {
  const valid = Buffer.from(buildSimpleDocx(["Encrypted entry test"]));
  // Set general-purpose bit flag bit 0 (traditional ZIP encryption) in the opening local header
  valid[6] = (valid[6] ?? 0) | 0x01;
  return new Uint8Array(valid);
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
