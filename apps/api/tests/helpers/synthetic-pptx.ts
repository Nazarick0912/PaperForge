import { strToU8, zipSync } from "fflate";

export function buildPptxArchive(entries: Record<string, string | Uint8Array>): Uint8Array {
  const zipped: Record<string, Uint8Array> = {};
  for (const [name, value] of Object.entries(entries)) {
    zipped[name] = typeof value === "string" ? strToU8(value) : value;
  }
  return zipSync(zipped, { level: 0 });
}

function buildPngHeaderBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  out.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(out.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return out;
}

function buildEmfHeaderBytes(): Uint8Array {
  const out = new Uint8Array(44);
  const view = new DataView(out.buffer);
  view.setUint32(0, 1, true);
  out.set([0x20, 0x45, 0x4d, 0x46], 40);
  return out;
}

const PPTX_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="emf" ContentType="image/x-emf"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
</Types>`;

const PPTX_ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildSimplePptx(
  options: {
    readonly reordered?: boolean;
    readonly includeTable?: boolean;
    readonly includeBlankSlide?: boolean;
    readonly includeSpeakerNotes?: boolean;
  } = {},
): Uint8Array {
  const reordered = options.reordered === true;
  const sldIds: string[] = [];
  const presRels: string[] = [];
  const files: Record<string, string | Uint8Array> = {
    "[Content_Types].xml": PPTX_CONTENT_TYPES,
    "_rels/.rels": PPTX_ROOT_RELS,
  };

  // Logical Slide 1 -> slide2.xml when reordered, slide1.xml otherwise
  const firstPart = reordered ? "slides/slide2.xml" : "slides/slide1.xml";
  const secondPart = reordered ? "slides/slide1.xml" : "slides/slide2.xml";

  sldIds.push(`<p:sldId id="256" r:id="rIdS1"/>`);
  presRels.push(
    `<Relationship Id="rIdS1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="${firstPart}"/>`,
  );

  const tableXml = options.includeTable
    ? `<p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="5" name="Benchmark Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="500000" y="2500000"/><a:ext cx="8000000" cy="2000000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tblPr firstRow="1"/>
            <a:tr h="370840">
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Algorithm</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Time (ms)</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
            <a:tr h="370840">
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Merge Sort</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>1.40</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>`
    : "";

  files[`ppt/${firstPart}`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="500000" y="300000"/><a:ext cx="9000000" cy="800000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Logical Slide One</a:t></a:r></a:p></p:txBody>
    </p:sp>
    ${tableXml}
  </p:spTree></p:cSld>
</p:sld>`;

  if (options.includeSpeakerNotes) {
    const firstBase = firstPart.split("/").pop()!;
    files[`ppt/slides/_rels/${firstBase}.rels`] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdNote1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>`;
    files["ppt/notesSlides/notesSlide1.xml"] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Notes Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Private speaker note for Slide One only.</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`;
  }

  sldIds.push(`<p:sldId id="257" r:id="rIdS2"/>`);
  presRels.push(
    `<Relationship Id="rIdS2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="${secondPart}"/>`,
  );
  files[`ppt/${secondPart}`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title 2"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="500000" y="300000"/><a:ext cx="9000000" cy="800000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Logical Slide Two</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

  if (options.includeBlankSlide) {
    sldIds.push(`<p:sldId id="258" r:id="rIdS3"/>`);
    presRels.push(
      `<Relationship Id="rIdS3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>`,
    );
    files["ppt/slides/slide3.xml"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sld>`;
  }

  files["ppt/presentation.xml"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>${sldIds.join("")}</p:sldIdLst>
  <p:sldSz cx="10000000" cy="5000000"/>
</p:presentation>`;
  files["ppt/_rels/presentation.xml.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join("")}</Relationships>`;

  return buildPptxArchive(files);
}

export function buildRichEducationalPptx(chartXml?: string): Uint8Array {
  // Presentation order intentionally puts slide3.xml as Slide 2 and slide2.xml as Slide 3
  const presentationXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rIdS1"/>
    <p:sldId id="257" r:id="rIdS3"/>
    <p:sldId id="258" r:id="rIdS2"/>
    <p:sldId id="259" r:id="rIdS4"/>
    <p:sldId id="260" r:id="rIdS5"/>
    <p:sldId id="261" r:id="rIdS6"/>
  </p:sldIdLst>
  <p:sldSz cx="10000000" cy="10000000"/>
</p:presentation>`;

  const presRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdMaster" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rIdS1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rIdS2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rIdS3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
  <Relationship Id="rIdS4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide4.xml"/>
  <Relationship Id="rIdS5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide5.xml"/>
  <Relationship Id="rIdS6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide6.xml"/>
</Relationships>`;

  const masterXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Click to edit Master title style</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sldMaster>`;

  const layoutXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Layout Template Footer Placeholder</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sldLayout>`;

  // Slide 1: Title, numbered + bulleted lists, repeated statement, speaker notes
  const slide1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="500000" y="500000"/><a:ext cx="9000000" cy="1000000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>PaperForge Synthetic Presentation</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="500000" y="2000000"/><a:ext cx="9000000" cy="4000000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/>
        <a:p><a:pPr lvl="0"><a:buAutoNum type="arabicPeriod" startAt="1"/></a:pPr><a:r><a:t>Measure baseline voltage.</a:t></a:r></a:p>
        <a:p><a:pPr lvl="0"><a:buAutoNum type="arabicPeriod" startAt="1"/></a:pPr><a:r><a:t>Record drift with SI units.</a:t></a:r></a:p>
        <a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:t>Verify calibration tolerance.</a:t></a:r></a:p>
      </p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="4" name="Reminder Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="500000" y="7000000"/><a:ext cx="8000000" cy="1000000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Show all working clearly.</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

  const slide1Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdN1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>`;

  const notes1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Speaker note for Slide 1: Emphasize SI units before advancing.</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="SlideNum"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`;

  // Logical Slide 2 (stored in slide3.xml!): merged DrawingML table (gridSpan+hMerge & rowSpan+vMerge) + PNG diagram + decorative PNG + notes
  const slide3Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:adec="http://schemas.microsoft.com/office/drawing/2017/decorative">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Slide 2 Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="500000" y="500000"/><a:ext cx="9000000" cy="1000000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Slide 2 (Reordered slide3.xml): Diagram and Table</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:pic>
      <p:nvPicPr><p:cNvPr id="4" name="Force Diagram"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rIdDiag"/></p:blipFill>
      <p:spPr><a:xfrm><a:off x="500000" y="2000000"/><a:ext cx="4000000" cy="4000000"/></a:xfrm></p:spPr>
    </p:pic>
    <p:pic>
      <p:nvPicPr><p:cNvPr id="5" name="Decorative Divider"><a:extLst><a:ext uri="{C183D7F6-B498-43B3-948B-1728B52AA6E4}"><adec:decorative val="1"/></a:ext></a:extLst></p:cNvPr><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rIdDeco"/></p:blipFill>
      <p:spPr><a:xfrm><a:off x="500000" y="1600000"/><a:ext cx="9000000" cy="50000"/></a:xfrm></p:spPr>
    </p:pic>
    <p:graphicFrame>
      <p:nvGraphicFramePr><p:cNvPr id="6" name="Calibration Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="5000000" y="2000000"/><a:ext cx="4500000" cy="4000000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
        <a:tbl>
          <a:tblPr firstRow="1"/>
          <a:tr h="370840">
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Group</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:t>Conditions (°C / kPa)</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc hMerge="1"><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Yield (%)</a:t></a:r></a:p></a:txBody></a:tc>
          </a:tr>
          <a:tr h="370840">
            <a:tc rowSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:t>Phase A</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>20.0</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>+4.50</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>84.2</a:t></a:r></a:p></a:txBody></a:tc>
          </a:tr>
          <a:tr h="370840">
            <a:tc vMerge="1"><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>-5.0</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>NA</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc>
          </a:tr>
        </a:tbl>
      </a:graphicData></a:graphic>
    </p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>`;

  const slide3Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdDiag" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/diagram.png"/>
  <Relationship Id="rIdDeco" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/deco.png"/>
  <Relationship Id="rIdN3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide3.xml"/>
</Relationships>`;

  const notes3Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Speaker note for Slide 2: Compare Phase A against baseline.</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`;

  // Logical Slide 3 (stored in slide2.xml!): 2-level nested axis-aligned group + rotated group fallback + native XML bar chart
  const slide2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Slide 3 Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="500000" y="500000"/><a:ext cx="9000000" cy="1000000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Slide 3 (Reordered slide2.xml): Groups and Chart</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:grpSp>
      <p:nvGrpSpPr><p:cNvPr id="20" name="Outer Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm>
          <a:off x="1000000" y="1000000"/><a:ext cx="4000000" cy="4000000"/>
          <a:chOff x="0" y="0"/><a:chExt cx="2000000" cy="2000000"/>
        </a:xfrm>
      </p:grpSpPr>
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="21" name="Inner Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr>
          <a:xfrm>
            <a:off x="500000" y="500000"/><a:ext cx="1000000" cy="1000000"/>
            <a:chOff x="0" y="0"/><a:chExt cx="1000000" cy="1000000"/>
          </a:xfrm>
        </p:grpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="22" name="Sensor Unit"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="250000" y="250000"/><a:ext cx="500000" cy="500000"/></a:xfrm></p:spPr>
          <p:txBody><a:bodyPr/><a:p><a:r><a:t>Sensor Unit</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </p:grpSp>
    </p:grpSp>
    <p:grpSp>
      <p:nvGrpSpPr><p:cNvPr id="30" name="Rotated Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm rot="5400000">
          <a:off x="6000000" y="2000000"/><a:ext cx="2000000" cy="2000000"/>
          <a:chOff x="0" y="0"/><a:chExt cx="2000000" cy="2000000"/>
        </a:xfrm>
      </p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="31" name="Rotated Child"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="100000" y="100000"/><a:ext cx="800000" cy="400000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>Data Logger</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:grpSp>
    <p:graphicFrame>
      <p:nvGraphicFramePr><p:cNvPr id="40" name="Yield Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="1000000" y="6000000"/><a:ext cx="7000000" cy="3000000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
        <c:chart r:id="rIdChart1"/>
      </a:graphicData></a:graphic>
    </p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>`;

  const slide2Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
</Relationships>`;

  const chart1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:p><a:r><a:t>Experimental Yield by Condition</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:ser>
          <c:tx><c:v>Yield</c:v></c:tx>
          <c:cat><c:strRef><c:strCache>
            <c:pt idx="0"><c:v>Baseline A</c:v></c:pt>
            <c:pt idx="1"><c:v>Catalyst C</c:v></c:pt>
          </c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache>
            <c:pt idx="0"><c:v>84.2</c:v></c:pt>
            <c:pt idx="1"><c:v>96.4</c:v></c:pt>
          </c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`;

  // Slide 4: Connectors + repeated text + repeated embedded PNG (must NOT be suppressed!)
  const slide4Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="10" name="Step 1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="500000" y="2000000"/><a:ext cx="2500000" cy="1000000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Show all working clearly.</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:cxnSp>
      <p:nvCxnSpPr><p:cNvPr id="11" name="Arrow 1"/><p:cNvCxnSpPr><a:stCxn id="10" idx="1"/><a:endCxn id="12" idx="3"/></p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr>
      <p:spPr><a:xfrm><a:off x="3000000" y="2500000"/><a:ext cx="1000000" cy="100000"/></a:xfrm></p:spPr>
    </p:cxnSp>
    <p:pic>
      <p:nvPicPr><p:cNvPr id="15" name="Repeated Corner Emblem"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rIdDiag2"/></p:blipFill>
      <p:spPr><a:xfrm><a:off x="8800000" y="200000"/><a:ext cx="900000" cy="900000"/></a:xfrm></p:spPr>
    </p:pic>
  </p:spTree></p:cSld>
</p:sld>`;

  const slide4Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdDiag2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/diagram.png"/>
</Relationships>`;

  // Slide 5: Blank slide
  const slide5Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sld>`;

  // Slide 6: SmartArt + OLE + EMF
  const slide6Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Slide 6 Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="500000" y="500000"/><a:ext cx="9000000" cy="1000000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Slide 6: Unsupported Visuals</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:graphicFrame>
      <p:nvGraphicFramePr><p:cNvPr id="60" name="Process SmartArt"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="500000" y="2000000"/><a:ext cx="4000000" cy="2000000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds r:dm="rIdSm1"/></a:graphicData></a:graphic>
    </p:graphicFrame>
    <p:graphicFrame>
      <p:nvGraphicFramePr><p:cNvPr id="61" name="Equation OLE"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="5000000" y="2000000"/><a:ext cx="3000000" cy="1500000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj progId="Equation.3"/></a:graphicData></a:graphic>
    </p:graphicFrame>
    <p:pic>
      <p:nvPicPr><p:cNvPr id="62" name="Vector Metafile"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rIdEmf"/></p:blipFill>
      <p:spPr><a:xfrm><a:off x="500000" y="5000000"/><a:ext cx="3000000" cy="2000000"/></a:xfrm></p:spPr>
    </p:pic>
  </p:spTree></p:cSld>
</p:sld>`;

  const slide6Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdEmf" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/vector.emf"/>
</Relationships>`;

  return buildPptxArchive({
    "[Content_Types].xml": PPTX_CONTENT_TYPES,
    "_rels/.rels": PPTX_ROOT_RELS,
    "ppt/presentation.xml": presentationXml,
    "ppt/_rels/presentation.xml.rels": presRelsXml,
    "ppt/slideMasters/slideMaster1.xml": masterXml,
    "ppt/slideLayouts/slideLayout1.xml": layoutXml,
    "ppt/slides/slide1.xml": slide1Xml,
    "ppt/slides/_rels/slide1.xml.rels": slide1Rels,
    "ppt/notesSlides/notesSlide1.xml": notes1Xml,
    "ppt/slides/slide2.xml": slide2Xml,
    "ppt/slides/_rels/slide2.xml.rels": slide2Rels,
    "ppt/charts/chart1.xml": chartXml ?? chart1Xml,
    "ppt/slides/slide3.xml": slide3Xml,
    "ppt/slides/_rels/slide3.xml.rels": slide3Rels,
    "ppt/notesSlides/notesSlide3.xml": notes3Xml,
    "ppt/slides/slide4.xml": slide4Xml,
    "ppt/slides/_rels/slide4.xml.rels": slide4Rels,
    "ppt/slides/slide5.xml": slide5Xml,
    "ppt/slides/slide6.xml": slide6Xml,
    "ppt/slides/_rels/slide6.xml.rels": slide6Rels,
    "ppt/media/diagram.png": buildPngHeaderBytes(480, 320),
    "ppt/media/deco.png": buildPngHeaderBytes(120, 4),
    "ppt/media/vector.emf": buildEmfHeaderBytes(),
  });
}

export function buildManySlidesPptx(slideCount: number): Uint8Array {
  const sldIds: string[] = [];
  const presRels: string[] = [];
  const files: Record<string, string | Uint8Array> = {
    "[Content_Types].xml": PPTX_CONTENT_TYPES,
    "_rels/.rels": PPTX_ROOT_RELS,
  };

  for (let i = 1; i <= slideCount; i += 1) {
    sldIds.push(`<p:sldId id="${255 + i}" r:id="rIdS${i}"/>`);
    presRels.push(
      `<Relationship Id="rIdS${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`,
    );
    files[`ppt/slides/slide${i}.xml`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${escapeXml(`Slide ${i}`)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`;
  }

  files["ppt/presentation.xml"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>${sldIds.join("")}</p:sldIdLst>
</p:presentation>`;
  files["ppt/_rels/presentation.xml.rels"] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join("")}</Relationships>`;

  return buildPptxArchive(files);
}
