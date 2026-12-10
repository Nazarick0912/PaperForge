import { createInflate } from "node:zlib";
import type { BoundedPngValidationResult } from "../pdf/png-validation.js";

type VerifiedPng = Extract<BoundedPngValidationResult, { ok: true }>;

const adam7Passes = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;
const samplesByColorType = [1, 0, 3, 1, 2, 0, 4] as const;

/** Run inside the Office worker after verifying these exact bytes and bounding IHDR dimensions. */
export async function hasCompleteOfficePngPixelData(
  bytes: Buffer,
  png: VerifiedPng,
): Promise<boolean> {
  // A native image loader can report a bitmap even when the compressed raster is unreadable.
  const sampleBits = bytes[24]! * samplesByColorType[bytes[25]!]!;
  const layout = bytes[28] === 1 ? adam7Passes : [[0, 0, 1, 1] as const];
  const passes = layout.flatMap(([x, y, dx, dy]) => {
    const columns = Math.ceil((png.widthPx - x) / dx);
    const rows = Math.ceil((png.heightPx - y) / dy);
    return columns > 0 && rows > 0
      ? [{ rows, rowBytes: 1 + Math.ceil((columns * sampleBits) / 8) }]
      : [];
  });
  const expectedLength = passes.reduce((total, pass) => total + pass.rows * pass.rowBytes, 0);

  const idat: Buffer[] = [];
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    if (bytes.toString("ascii", offset + 4, offset + 8) === "IDAT") {
      idat.push(bytes.subarray(offset + 8, offset + 8 + length));
    }
    offset += length + 12;
  }
  const compressed = Buffer.concat(idat);
  const inflater = createInflate();
  let offset = 0;
  let nextFilter = 0;
  let passIndex = 0;
  let rowsLeft = passes[0]!.rows;
  try {
    inflater.end(compressed);
    for await (const chunk of inflater as AsyncIterable<Buffer>) {
      const end = offset + chunk.length;
      if (end > expectedLength) return false;
      while (nextFilter < end) {
        if (chunk[nextFilter - offset]! > 4) return false;
        nextFilter += passes[passIndex]!.rowBytes;
        if (--rowsLeft === 0) rowsLeft = passes[++passIndex]?.rows ?? 0;
      }
      offset = end;
    }
    return offset === expectedLength && inflater.bytesWritten === compressed.length;
  } catch {
    return false;
  }
}
