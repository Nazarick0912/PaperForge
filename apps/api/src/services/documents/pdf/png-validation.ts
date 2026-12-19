import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_PNG_BYTES = 8 + (4 + 4 + 13 + 4) + (4 + 4 + 0 + 4); // signature + IHDR + IEND = 45 bytes
const MAX_PNG_CHUNKS = 10_000;

const ALLOWED_BIT_DEPTHS_BY_COLOR_TYPE: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16], // Grayscale
  2: [8, 16], // Truecolor (RGB)
  3: [1, 2, 4, 8], // Indexed-color
  4: [8, 16], // Grayscale with alpha
  6: [8, 16], // Truecolor with alpha (RGBA)
};

export interface BoundedPngValidationLimits {
  readonly maxByteLength: number;
  readonly maxPixels: number;
  readonly maxDimensionPx: number;
}

export type BoundedPngValidationResult =
  | {
      readonly ok: true;
      readonly widthPx: number;
      readonly heightPx: number;
      readonly byteLength: number;
      readonly sha256: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function isAsciiChunkType(bytes: Uint8Array, offset: number): boolean {
  for (let i = 0; i < 4; i += 1) {
    const code = bytes[offset + i]!;
    const isUpper = code >= 0x41 && code <= 0x5a;
    const isLower = code >= 0x61 && code <= 0x7a;
    if (!isUpper && !isLower) {
      return false;
    }
  }
  return true;
}

/**
 * Bounded, zero-decompression PNG structural validator and SHA-256 digester.
 *
 * Verifies PNG signature, chunk framing, IEEE CRC-32 checksums, `IHDR` metadata and pixel
 * dimension limits, presence of at least one non-empty `IDAT` chunk, and clean `IEND` EOF
 * termination without performing unrestricted pixel decoding on the parent API process.
 */
export function validateBoundedPngBytes(
  bytes: Uint8Array,
  limits: BoundedPngValidationLimits,
): BoundedPngValidationResult {
  if (bytes.byteLength === 0) {
    return { ok: false, reason: "PNG file is empty (0 bytes)." };
  }
  if (bytes.byteLength > limits.maxByteLength) {
    return {
      ok: false,
      reason: `PNG file size (${bytes.byteLength} bytes) exceeds the ${limits.maxByteLength}-byte limit.`,
    };
  }
  if (bytes.byteLength < MIN_PNG_BYTES) {
    return {
      ok: false,
      reason: `PNG file (${bytes.byteLength} bytes) is shorter than minimum valid PNG length.`,
    };
  }

  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return { ok: false, reason: "Bytes do not carry a valid PNG file signature." };
    }
  }

  let offset = 8;
  let chunkIndex = 0;
  let widthPx = 0;
  let heightPx = 0;
  let sawIhdr = false;
  let sawNonEmptyIdat = false;
  let sawIend = false;

  while (offset < bytes.byteLength) {
    if (chunkIndex >= MAX_PNG_CHUNKS) {
      return { ok: false, reason: `PNG chunk count exceeded bounded limit (${MAX_PNG_CHUNKS}).` };
    }
    if (offset + 12 > bytes.byteLength) {
      return { ok: false, reason: "PNG chunk header is truncated." };
    }

    const chunkLength = readUint32BE(bytes, offset);
    if (chunkLength > 0x7fff_ffff) {
      return { ok: false, reason: `PNG chunk length (${chunkLength}) exceeds PNG 31-bit maximum.` };
    }

    const typeOffset = offset + 4;
    if (!isAsciiChunkType(bytes, typeOffset)) {
      return { ok: false, reason: "PNG chunk carries invalid non-ASCII chunk type bytes." };
    }
    const chunkType = String.fromCharCode(
      bytes[typeOffset]!,
      bytes[typeOffset + 1]!,
      bytes[typeOffset + 2]!,
      bytes[typeOffset + 3]!,
    );

    const dataOffset = offset + 8;
    const crcOffset = dataOffset + chunkLength;
    const nextOffset = crcOffset + 4;
    if (nextOffset > bytes.byteLength) {
      return { ok: false, reason: `PNG chunk "${chunkType}" extends past end of file.` };
    }

    const expectedCrc = readUint32BE(bytes, crcOffset);
    const actualCrc = crc32(bytes.subarray(typeOffset, crcOffset)) >>> 0;
    if (actualCrc !== expectedCrc) {
      return { ok: false, reason: `PNG chunk "${chunkType}" failed CRC-32 integrity check.` };
    }

    if (chunkIndex === 0) {
      if (chunkType !== "IHDR" || chunkLength !== 13) {
        return {
          ok: false,
          reason: "First PNG chunk must be a 13-byte IHDR header chunk.",
        };
      }
      widthPx = readUint32BE(bytes, dataOffset);
      heightPx = readUint32BE(bytes, dataOffset + 4);
      const bitDepth = bytes[dataOffset + 8]!;
      const colorType = bytes[dataOffset + 9]!;
      const compressionMethod = bytes[dataOffset + 10]!;
      const filterMethod = bytes[dataOffset + 11]!;
      const interlaceMethod = bytes[dataOffset + 12]!;

      if (widthPx === 0 || heightPx === 0) {
        return { ok: false, reason: "PNG IHDR declares non-positive dimensions." };
      }
      if (widthPx > limits.maxDimensionPx || heightPx > limits.maxDimensionPx) {
        return {
          ok: false,
          reason: `PNG dimensions (${widthPx}x${heightPx}) exceed maximum dimension limit (${limits.maxDimensionPx}px).`,
        };
      }
      const totalPixels = BigInt(widthPx) * BigInt(heightPx);
      if (totalPixels > BigInt(limits.maxPixels)) {
        return {
          ok: false,
          reason: `PNG pixel area (${widthPx}x${heightPx} = ${totalPixels.toString()} px) exceeds maximum pixel limit (${limits.maxPixels} px).`,
        };
      }
      const allowedDepths = ALLOWED_BIT_DEPTHS_BY_COLOR_TYPE[colorType];
      if (!allowedDepths || !allowedDepths.includes(bitDepth)) {
        return {
          ok: false,
          reason: `PNG IHDR declares unsupported colorType/bitDepth (${colorType}/${bitDepth}).`,
        };
      }
      if (
        compressionMethod !== 0 ||
        filterMethod !== 0 ||
        (interlaceMethod !== 0 && interlaceMethod !== 1)
      ) {
        return {
          ok: false,
          reason: "PNG IHDR declares unsupported compression, filter, or interlace method.",
        };
      }
      sawIhdr = true;
    } else if (chunkType === "IHDR") {
      return { ok: false, reason: "PNG contains duplicate IHDR chunks." };
    } else if (chunkType === "IDAT") {
      if (chunkLength > 0) {
        sawNonEmptyIdat = true;
      }
    } else if (chunkType === "IEND") {
      if (chunkLength !== 0) {
        return { ok: false, reason: "PNG IEND chunk must have zero length." };
      }
      if (nextOffset !== bytes.byteLength) {
        return { ok: false, reason: "PNG contains unexpected trailing bytes after IEND chunk." };
      }
      sawIend = true;
    }

    offset = nextOffset;
    chunkIndex += 1;
  }

  if (!sawIhdr || !sawNonEmptyIdat || !sawIend) {
    return {
      ok: false,
      reason: "PNG is incomplete (requires valid IHDR, non-empty IDAT, and terminating IEND).",
    };
  }

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return {
    ok: true,
    widthPx,
    heightPx,
    byteLength: bytes.byteLength,
    sha256,
  };
}
