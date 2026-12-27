import { createCipheriv, createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

export interface PdfRgbImageSpec {
  readonly name: string; // e.g. "Im1"
  readonly width: number;
  readonly height: number;
  /** Raw RGB bytes (length === width * height * 3) */
  readonly rgbData: Uint8Array;
  /** Soft mask bytes (length === width * height), 0 for clear and 255 for opaque */
  readonly alphaData?: Uint8Array;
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

export function pdfAngledTextOp(
  text: string,
  x: number,
  y: number,
  fontSize: number,
  angleDegrees: number,
  fontKey: "F1" | "F2" = "F1",
): string {
  const rad = (angleDegrees * Math.PI) / 180;
  const cos = Number(Math.cos(rad).toFixed(4));
  const sin = Number(Math.sin(rad).toFixed(4));
  const negSin = Number((-Math.sin(rad)).toFixed(4));
  return `BT /${fontKey} ${fontSize} Tf ${cos} ${sin} ${negSin} ${cos} ${x} ${y} Tm (${escapePdfLiteralString(text)}) Tj ET`;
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

// Compact deterministic 5x7 uppercase ASCII bitmap font for rendering real horizontal raster
// glyphs inside synthetic laboratory-station cards (OS/font-independent across Windows & Linux).
const BITMAP_FONT_5X7: Readonly<Record<string, readonly string[]>> = {
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
};

/**
 * Generates an embedded RGB raster laboratory-station card containing crisp horizontal bitmap
 * glyphs for both a title banner and a lower horizontal instruction line.
 */
export function makeLabeledCardRgbImage(params: {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly title: string;
  readonly bodyLine: string;
}): PdfRgbImageSpec {
  const { name, width, height, title, bodyLine } = params;
  const data = new Uint8Array(width * height * 3);

  const setPixel = (x: number, y: number, r: number, g: number, b: number): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) {
      return;
    }
    const idx = (y * width + x) * 3;
    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
  };

  // Fill card background, dark border, header banner, and lower horizontal instruction strip.
  const headerTop = Math.round(height * 0.06);
  const headerBottom = Math.round(height * 0.25);
  const bodyStripTop = Math.round(height * 0.66);
  const bodyStripBottom = Math.round(height * 0.88);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x < 4 || y < 4 || x >= width - 4 || y >= height - 4;
      if (isBorder) {
        setPixel(x, y, 30, 41, 59);
      } else if (y >= headerTop && y <= headerBottom && x >= 10 && x < width - 10) {
        setPixel(x, y, 219, 234, 254);
      } else if (y >= bodyStripTop && y <= bodyStripBottom && x >= 10 && x < width - 10) {
        setPixel(x, y, 254, 249, 195);
      } else {
        setPixel(x, y, 250, 252, 255);
      }
    }
  }

  const drawText = (
    text: string,
    startX: number,
    startY: number,
    scale: number,
    rgb: readonly [number, number, number],
  ): void => {
    const upper = text.toUpperCase();
    let cursorX = startX;
    for (const ch of upper) {
      const glyph = BITMAP_FONT_5X7[ch] ?? BITMAP_FONT_5X7[" "]!;
      for (let gy = 0; gy < 7; gy += 1) {
        const row = glyph[gy]!;
        for (let gx = 0; gx < 5; gx += 1) {
          if (row[gx] === "1") {
            for (let sy = 0; sy < scale; sy += 1) {
              for (let sx = 0; sx < scale; sx += 1) {
                setPixel(
                  cursorX + gx * scale + sx,
                  startY + gy * scale + sy,
                  rgb[0],
                  rgb[1],
                  rgb[2],
                );
              }
            }
          }
        }
      }
      cursorX += 6 * scale;
      if (cursorX + 5 * scale >= width - 10) {
        break;
      }
    }
  };

  drawText(
    title,
    18,
    headerTop + Math.max(4, Math.floor((headerBottom - headerTop - 14) / 2)),
    2,
    [15, 23, 42],
  );
  const bodyScale = width >= 360 ? 2 : 1;
  drawText(
    bodyLine,
    18,
    bodyStripTop + Math.max(4, Math.floor((bodyStripBottom - bodyStripTop - 7 * bodyScale) / 2)),
    bodyScale,
    [15, 23, 42],
  );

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
      const addImage = (samples: Uint8Array, attributes: string) => {
        const compressed = deflateSync(samples);
        const imgHeader = Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ${attributes} /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
          "latin1",
        );
        const imgFooter = Buffer.from("\nendstream", "latin1");
        return addObject(Buffer.concat([imgHeader, compressed, imgFooter]));
      };
      const softMask = img.alphaData
        ? ` /SMask ${addImage(img.alphaData, "/ColorSpace /DeviceGray")} 0 R`
        : "";
      const imgObjId = addImage(img.rgbData, `/ColorSpace /DeviceRGB${softMask}`);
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

/**
 * Deterministic PDF 1.7 ExtensionLevel 3 AES-256 (`V=5, R=5`, `AESV3` + `PDF17` SHA-256)
 * encrypted PDF builder using only Node's built-in `node:crypto`.
 *
 * When `userPassword` is `""` (empty) and `ownerPassword` is non-empty, PDF.js opens and
 * decrypts the document silently without prompting for a password while exposing
 * `EncryptFilterName: "Standard"` and non-null `getPermissions()` — reproducing `OBS-P043-002`.
 */
export function buildAes256EncryptedPdf(params: {
  readonly text: string;
  readonly userPassword?: string;
  readonly ownerPassword?: string;
}): Uint8Array {
  const userPwd = Buffer.from(params.userPassword ?? "", "utf8").subarray(0, 127);
  const ownerPwd = Buffer.from(params.ownerPassword ?? "owner-secret-password", "utf8").subarray(
    0,
    127,
  );

  // Deterministic fixed key and salts so tests remain 100% reproducible.
  const fileEncryptionKey = Buffer.from(
    "102132435465768798a9bacbdcedfe0f1f2e3d4c5b6a79887766554433221100",
    "hex",
  );
  const userValidationSalt = Buffer.from("a1a2a3a4a5a6a7a8", "hex");
  const userKeySalt = Buffer.from("b1b2b3b4b5b6b7b8", "hex");
  const ownerValidationSalt = Buffer.from("c1c2c3c4c5c6c7c8", "hex");
  const ownerKeySalt = Buffer.from("d1d2d3d4d5d6d7d8", "hex");
  const streamIv = Buffer.from("0102030405060708090a0b0c0d0e0f10", "hex");

  const sha256 = (parts: readonly Buffer[]): Buffer => {
    const hash = createHash("sha256");
    for (const p of parts) {
      hash.update(p);
    }
    return hash.digest();
  };

  const aes256CbcNoPad = (key: Buffer, plaintext32: Buffer): Buffer => {
    const cipher = createCipheriv("aes-256-cbc", key, Buffer.alloc(16, 0));
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(plaintext32), cipher.final()]);
  };

  // R=5 (`PDF17` single SHA-256) user & owner records (`U`, `UE`, `O`, `OE`, `Perms`)
  const userHash = sha256([userPwd, userValidationSalt]);
  const uBytes = Buffer.concat([userHash, userValidationSalt, userKeySalt]); // 48 bytes
  const ueKey = sha256([userPwd, userKeySalt]);
  const ueBytes = aes256CbcNoPad(ueKey, fileEncryptionKey); // 32 bytes

  const ownerHash = sha256([ownerPwd, ownerValidationSalt, uBytes]);
  const oBytes = Buffer.concat([ownerHash, ownerValidationSalt, ownerKeySalt]); // 48 bytes
  const oeKey = sha256([ownerPwd, ownerKeySalt, uBytes]);
  const oeBytes = aes256CbcNoPad(oeKey, fileEncryptionKey); // 32 bytes

  const permissionsInt = -4; // 0xfffffffc
  const permsPlain = Buffer.alloc(16, 0);
  permsPlain.writeUInt32LE(permissionsInt >>> 0, 0);
  permsPlain.fill(0xff, 4, 8);
  permsPlain[8] = 0x54; // 'T' (EncryptMetadata = true)
  permsPlain[9] = 0x61; // 'a'
  permsPlain[10] = 0x64; // 'd'
  permsPlain[11] = 0x62; // 'b'
  const permsCipher = createCipheriv("aes-256-ecb", fileEncryptionKey, null);
  permsCipher.setAutoPadding(false);
  const permsBytes = Buffer.concat([permsCipher.update(permsPlain), permsCipher.final()]);

  // Encrypt the page content stream with AES-256-CBC (16-byte IV prefix + PKCS#7 ciphertext).
  const plainStream = Buffer.from(pdfTextOp(params.text, 72, 720, 12, "F1"), "latin1");
  const streamCipher = createCipheriv("aes-256-cbc", fileEncryptionKey, streamIv);
  const encryptedStream = Buffer.concat([
    streamIv,
    streamCipher.update(plainStream),
    streamCipher.final(),
  ]);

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

  addObject("<< /Type /Catalog /Pages 2 0 R >>"); // 1
  addObject("<< /Type /Pages /Kids [4 0 R] /Count 1 >>"); // 2
  addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"); // 3
  addObject(
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
  ); // 4
  addObject(
    Buffer.concat([
      Buffer.from(`<< /Length ${encryptedStream.byteLength} >>\nstream\n`, "latin1"),
      encryptedStream,
      Buffer.from("\nendstream", "latin1"),
    ]),
  ); // 5

  const encryptId = addObject(
    `<< /Filter /Standard /V 5 /R 5 /Length 256 /CF << /StdCF << /Type /CryptFilter /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF /P ${permissionsInt} /EncryptMetadata true /O <${oBytes.toString("hex")}> /U <${uBytes.toString("hex")}> /OE <${oeBytes.toString("hex")}> /UE <${ueBytes.toString("hex")}> /Perms <${permsBytes.toString("hex")}> >>`,
  ); // 6

  const header = Buffer.from("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n", "latin1");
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
    `<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt ${encryptId} 0 R /ID [<00112233445566778899AABBCCDDEEFF> <00112233445566778899AABBCCDDEEFF>] >>`,
    "startxref",
    String(xrefStart),
    "%%EOF\n",
  ].join("\n");

  chunks.push(Buffer.from(trailer, "latin1"));
  const combined = Buffer.concat(chunks);
  return new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength);
}
