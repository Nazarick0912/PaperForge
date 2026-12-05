import { deflateSync } from "node:zlib";

export interface PdfRgbImageSpec {
  readonly name: string; // e.g. "Im1"
  readonly width: number;
  readonly height: number;
  /** Raw RGB bytes (length === width * height * 3) */
  readonly rgbData: Uint8Array;
}

export interface PdfShadingSpec {
  readonly name: string; // e.g. "Sh1"
}

export interface PdfPageSpec {
  readonly width?: number;
  readonly height?: number;
  readonly cropBox?: readonly [number, number, number, number];
  readonly rotate?: 0 | 90 | 180 | 270;
  readonly operations: readonly string[];
  readonly images?: readonly PdfRgbImageSpec[];
  readonly shadings?: readonly PdfShadingSpec[];
}

export function escapePdfLiteralString(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

export function pdfTextOp(
  text: string,
  x: number,
  y: number,
  fontSize: number,
  fontKey: "F1" | "F2" = "F1",
): string {
  return `BT /${fontKey} ${fontSize} Tf 1 0 0 1 ${x} ${y} Tm (${escapePdfLiteralString(text)}) Tj ET`;
}

export function pdfRotated90TextOp(
  text: string,
  x: number,
  y: number,
  fontSize: number,
  fontKey: "F1" | "F2" = "F1",
): string {
  // Rotate +90 deg in PDF user space so text reads upright left-to-right on a /Rotate 90 page.
  return `BT /${fontKey} ${fontSize} Tf 0 1 -1 0 ${x} ${y} Tm (${escapePdfLiteralString(text)}) Tj ET`;
}

export function pdfImageOp(
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
): string {
  return `q ${width} 0 0 ${height} ${x} ${y} cm /${name} Do Q`;
}

export function pdfRotated90ImageOp(
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
): string {
  // Places image upright on a /Rotate 90 page: occupies [x - height, x] x [y, y + width].
  return `q 0 ${width} ${-height} 0 ${x} ${y} cm /${name} Do Q`;
}

export function pdfLineOp(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  lineWidth = 1.2,
  strokeRgb: readonly [number, number, number] = [0.1, 0.1, 0.1],
): string {
  return `q ${strokeRgb[0]} ${strokeRgb[1]} ${strokeRgb[2]} RG ${lineWidth} w ${x1} ${y1} m ${x2} ${y2} l S Q`;
}

export function pdfRectOp(params: {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fillRgb?: readonly [number, number, number];
  readonly strokeRgb?: readonly [number, number, number];
  readonly lineWidth?: number;
}): string {
  const parts: string[] = ["q"];
  if (params.fillRgb) {
    parts.push(`${params.fillRgb[0]} ${params.fillRgb[1]} ${params.fillRgb[2]} rg`);
  }
  if (params.strokeRgb) {
    parts.push(`${params.strokeRgb[0]} ${params.strokeRgb[1]} ${params.strokeRgb[2]} RG`);
    parts.push(`${params.lineWidth ?? 1.2} w`);
  }
  parts.push(`${params.x} ${params.y} ${params.width} ${params.height} re`);
  if (params.fillRgb && params.strokeRgb) {
    parts.push("B");
  } else if (params.fillRgb) {
    parts.push("f");
  } else {
    parts.push("S");
  }
  parts.push("Q");
  return parts.join(" ");
}

export function makeSolidRgbImage(
  name: string,
  width: number,
  height: number,
  rgb: readonly [number, number, number],
): PdfRgbImageSpec {
  const data = new Uint8Array(width * height * 3);
  const [r, g, b] = rgb;
  for (let i = 0; i < data.length; i += 3) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
  return { name, width, height, rgbData: data };
}

export function makePatternedRgbImage(
  name: string,
  width: number,
  height: number,
  variant: "stripes-red" | "checker-green" | "diag-blue" | "border-gold" | "diagram-mixed",
): PdfRgbImageSpec {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      let r: number;
      let g: number;
      let b: number;

      if (variant === "stripes-red") {
        const band = Math.floor(y / 4) % 2 === 0;
        r = band ? 210 : 250;
        g = band ? 30 : 210;
        b = band ? 30 : 210;
      } else if (variant === "checker-green") {
        const cell = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0;
        r = cell ? 20 : 220;
        g = cell ? 160 : 245;
        b = cell ? 60 : 220;
      } else if (variant === "diag-blue") {
        const diag = (x + y) % 12 < 6;
        r = diag ? 25 : 215;
        g = diag ? 80 : 230;
        b = diag ? 220 : 250;
      } else if (variant === "border-gold") {
        const border = x < 4 || y < 4 || x >= width - 4 || y >= height - 4;
        r = border ? 212 : 30;
        g = border ? 175 : 58;
        b = border ? 55 : 95;
      } else {
        // diagram-mixed: distinct colored geometric zones
        if (x < width / 3) {
          r = 40;
          g = 110;
          b = 210;
        } else if (y < height / 2) {
          r = 220;
          g = 75;
          b = 50;
        } else {
          r = 35;
          g = 165;
          b = 95;
        }
      }

      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
    }
  }
  return { name, width, height, rgbData: data };
}

/**
 * Pure TypeScript deterministic PDF 1.4 builder with exact byte offsets and valid `xref` table.
 * Requires zero external PDF-writing packages (uses Node's built-in `node:zlib`).
 */
export function buildSyntheticPdf(
  pages: readonly PdfPageSpec[],
  options: { readonly encrypted?: boolean } = {},
): Uint8Array {
  const objects: Buffer[] = [];
  const addObject = (body: string | Buffer): number => {
    const id = objects.length + 1;
    const content = typeof body === "string" ? Buffer.from(body, "latin1") : body;
    objects.push(
      Buffer.concat([
        Buffer.from(`${id} 0 obj\n`, "latin1"),
        content,
        Buffer.from("\nendobj\n", "latin1"),
      ]),
    );
    return id;
  };

  // Reserve slots 1 (Catalog), 2 (Pages), 3 (Helvetica), 4 (Helvetica-Bold)
  const catalogId = 1;
  const pagesId = 2;
  const fontRegularId = 3;
  const fontBoldId = 4;
  objects.push(Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0));

  objects[fontRegularId - 1] = Buffer.from(
    `${fontRegularId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`,
    "latin1",
  );
  objects[fontBoldId - 1] = Buffer.from(
    `${fontBoldId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n`,
    "latin1",
  );

  const pageIds: number[] = [];

  for (const page of pages) {
    const width = page.width ?? 612;
    const height = page.height ?? 792;

    const xObjectEntries: string[] = [];
    for (const img of page.images ?? []) {
      const compressed = deflateSync(img.rgbData);
      const imgHeader = Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
        "latin1",
      );
      const imgFooter = Buffer.from("\nendstream", "latin1");
      const imgObjId = addObject(Buffer.concat([imgHeader, compressed, imgFooter]));
      xObjectEntries.push(`/${img.name} ${imgObjId} 0 R`);
    }

    const shadingEntries: string[] = [];
    for (const sh of page.shadings ?? []) {
      const fnId = addObject(
        "<< /FunctionType 2 /Domain [0 1] /C0 [0.95 0.96 0.99] /C1 [0.25 0.45 0.85] /N 1 >>",
      );
      const shId = addObject(
        `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [72 120 540 680] /Function ${fnId} 0 R /Extend [true true] >>`,
      );
      shadingEntries.push(`/${sh.name} ${shId} 0 R`);
    }

    const streamBody = page.operations.join("\n");
    const streamBuf = Buffer.from(streamBody, "latin1");
    const contentId = addObject(
      Buffer.concat([
        Buffer.from(`<< /Length ${streamBuf.byteLength} >>\nstream\n`, "latin1"),
        streamBuf,
        Buffer.from("\nendstream", "latin1"),
      ]),
    );

    const resourceParts = [`/Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >>`];
    if (xObjectEntries.length > 0) {
      resourceParts.push(`/XObject << ${xObjectEntries.join(" ")} >>`);
    }
    if (shadingEntries.length > 0) {
      resourceParts.push(`/Shading << ${shadingEntries.join(" ")} >>`);
    }

    const pageDictParts = [
      `/Type /Page`,
      `/Parent ${pagesId} 0 R`,
      `/MediaBox [0 0 ${width} ${height}]`,
      ...(page.cropBox ? [`/CropBox [${page.cropBox.join(" ")}]`] : []),
      ...(page.rotate ? [`/Rotate ${page.rotate}`] : []),
      `/Resources << ${resourceParts.join(" ")} >>`,
      `/Contents ${contentId} 0 R`,
    ];

    const pageId = addObject(`<< ${pageDictParts.join(" ")} >>`);
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = Buffer.from(
    `${catalogId} 0 obj\n<< /Type /Catalog /Pages ${pagesId} 0 R >>\nendobj\n`,
    "latin1",
  );
  objects[pagesId - 1] = Buffer.from(
    `${pagesId} 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>\nendobj\n`,
    "latin1",
  );

  let encryptRef = "";
  if (options.encrypted) {
    // Standard Security Handler Rev 2 dictionary — triggers PDF.js PasswordException cleanly.
    const encryptId = addObject(
      "<< /Filter /Standard /V 1 /R 2 /O <0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF> /U <FEDCBA9876543210FEDCBA9876543210FEDCBA9876543210FEDCBA9876543210> /P -44 >>",
    );
    encryptRef = ` /Encrypt ${encryptId} 0 R`;
  }

  const header = Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1");
  const chunks: Buffer[] = [header];
  const offsets: number[] = [0];
  let cursor = header.byteLength;

  for (const objBuf of objects) {
    offsets.push(cursor);
    chunks.push(objBuf);
    cursor += objBuf.byteLength;
  }

  const xrefStart = cursor;
  const xrefLines = [`xref`, `0 ${objects.length + 1}`, `0000000000 65535 f `];
  for (let i = 1; i <= objects.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `);
  }

  const trailer = [
    ...xrefLines,
    "trailer",
    `<< /Size ${objects.length + 1} /Root ${catalogId} 0 R${encryptRef} /ID [<00112233445566778899AABBCCDDEEFF> <00112233445566778899AABBCCDDEEFF>] >>`,
    "startxref",
    String(xrefStart),
    "%%EOF\n",
  ].join("\n");

  chunks.push(Buffer.from(trailer, "latin1"));
  const combined = Buffer.concat(chunks);
  return new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength);
}
