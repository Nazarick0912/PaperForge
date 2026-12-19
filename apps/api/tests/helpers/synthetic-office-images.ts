import { crc32 } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

const relNamespace = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function pngWithoutReadablePixels(png: Uint8Array): Buffer<ArrayBuffer> {
  // Retain the genuine signature, IHDR and IEND around a single unreadable IDAT byte.
  const idat = Buffer.alloc(13);
  idat.writeUInt32BE(1, 0);
  idat.write("IDAT", 4);
  idat.writeUInt32BE(crc32(idat.subarray(4, 9)), 9);
  return Buffer.concat([png.subarray(0, 33), idat, png.subarray(-12)]);
}

export function addSyntheticOfficeImages(
  archive: Uint8Array,
  format: "docx" | "pptx",
  repeatedPngs = 2,
  options: { readonly damagePngPixels?: boolean } = {},
) {
  const canvas = createCanvas(8, 6);
  const context = canvas.getContext("2d");
  context.fillStyle = "#c02030";
  context.fillRect(0, 0, 8, 6);
  context.fillStyle = "#004a83";
  context.fillRect(2, 1, 3, 4);
  const png = Uint8Array.from(canvas.encodeSync("png"));
  const jpeg = Uint8Array.from(canvas.encodeSync("jpeg"));
  const files = unzipSync(archive);
  const setXml = (part: string, xml: string) => {
    files[part] = strToU8(xml);
  };
  const story = format === "docx" ? "word/document.xml" : "ppt/slides/slide1.xml";
  const rels =
    format === "docx" ? "word/_rels/document.xml.rels" : "ppt/slides/_rels/slide1.xml.rels";
  const mediaRoot = format === "docx" ? "word/media/" : "ppt/media/";
  const targetRoot = format === "docx" ? "media/" : "../media/";
  files[mediaRoot + "diagram.png"] = png;
  files[mediaRoot + "plot.jpg"] = jpeg;
  const brokenPng = options.damagePngPixels ? pngWithoutReadablePixels(png) : png.subarray(0, 33);
  files[mediaRoot + "broken.png"] = brokenPng;
  const brokenAlt = options.damagePngPixels ? "Unreadable raster pixels" : "Truncated raster";
  files[mediaRoot + "vector.svg"] = strToU8('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const targets = {
    rPng: "diagram.png",
    rJpeg: "plot.jpg",
    rBroken: "broken.png",
    rVector: "vector.svg",
  };
  setXml(
    rels,
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Object.entries(
      targets,
    )
      .map(
        ([id, name]) =>
          `<Relationship Id="${id}" Type="${relNamespace}/image" Target="${targetRoot}${name}"/>`,
      )
      .join("")}</Relationships>`,
  );
  const namespaces = `xmlns:r="${relNamespace}" xmlns:adec="http://schemas.microsoft.com/office/drawing/2017/decorative"`;
  const ornament = '<adec:decorative val="1"/>';
  if (format === "docx") {
    const draw = (id: number, rid: string, alt: string, decorative = false) =>
      `<w:r><w:drawing><wp:inline><wp:docPr id="${id}" name="Image ${id}" descr="${alt}"/>
      ${decorative ? ornament : ""}<a:blip r:embed="${rid}"/></wp:inline></w:drawing></w:r>`;
    const drawings = [
      draw(1, "rJpeg", "Calibration plot"),
      draw(2, "rBroken", brokenAlt),
      draw(3, "rVector", "Vector drawing"),
      draw(4, "rPng", "Decorative divider", true),
      `<w:del w:id="10">${draw(5, "rPng", "Withdrawn instruction")}</w:del>`,
      `<w:moveFrom w:id="11">${draw(6, "rJpeg", "Former location")}</w:moveFrom>`,
      `<w:r><w:drawing><wp:anchor><w:txbxContent>
        <w:p><w:r><w:t>Auxiliary text box instructions</w:t></w:r>${draw(7, "rJpeg", "Auxiliary image")}</w:p>
      </w:txbxContent></wp:anchor></w:drawing></w:r>`,
      ...Array.from({ length: repeatedPngs }, (_, index) =>
        draw(10 + index, "rPng", `Small instructional image ${index + 1}`),
      ),
    ];
    setXml(
      story,
      strFromU8(files[story]!)
        .replace(
          "<w:document ",
          `<w:document ${namespaces} xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" `,
        )
        .replace(
          "</w:body>",
          drawings.map((drawing) => `<w:p>${drawing}</w:p>`).join("") + "</w:body>",
        ),
    );
  } else {
    const pic = (id: number, rid: string, alt: string, decorative = false) =>
      `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Image ${id}" descr="${alt}">${decorative ? ornament : ""}</p:cNvPr></p:nvPicPr>
      <p:blipFill><a:blip r:embed="${rid}"/></p:blipFill></p:pic>`;
    const pictures = [
      pic(10, "rJpeg", "Calibration plot"),
      pic(11, "rBroken", brokenAlt),
      pic(12, "rVector", "Vector drawing"),
      pic(13, "rPng", "Decorative divider", true),
      ...Array.from({ length: repeatedPngs }, (_, index) =>
        pic(14 + index, "rPng", `Small instructional image ${index + 1}`),
      ),
    ];
    setXml(
      story,
      strFromU8(files[story]!)
        .replace("<p:sld ", `<p:sld ${namespaces} `)
        .replace("</p:spTree>", pictures.join("") + "</p:spTree>"),
    );
  }
  return { content: zipSync(files), png, jpeg, brokenPng };
}
