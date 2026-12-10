/** Verifies the bounded marker structure of an 8-bit baseline or progressive JPEG. */
export function readJpegDimensions(
  bytes: Uint8Array,
): { readonly widthPx: number; readonly heightPx: number } | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;

  let dimensions: { widthPx: number; heightPx: number } | undefined;
  let sawScan = false;
  let inScan = false;
  let offset = 2;
  const uint16 = (at: number): number => bytes[at]! * 256 + bytes[at + 1]!;

  while (offset < bytes.length) {
    if (inScan) {
      offset = bytes.indexOf(0xff, offset);
      if (offset < 0) return;
    }
    if (bytes[offset++] !== 0xff) return;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (inScan && (marker === 0 || (marker !== undefined && marker >= 0xd0 && marker <= 0xd7))) {
      continue;
    }
    inScan = false;
    if (marker === 0xd9) {
      return sawScan && offset === bytes.length ? dimensions : undefined;
    }
    if (
      marker === undefined ||
      marker < 0xc0 ||
      marker === 0xd8 ||
      (marker >= 0xd0 && marker <= 0xd7)
    )
      return;

    const length = uint16(offset);
    if (!(length >= 2 && offset + length <= bytes.length)) return;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4) {
      if (
        dimensions ||
        (marker !== 0xc0 && marker !== 0xc2) ||
        length < 11 ||
        bytes[offset + 2] !== 8
      )
        return;
      const components = bytes[offset + 7]!;
      const heightPx = uint16(offset + 3);
      const widthPx = uint16(offset + 5);
      if (!widthPx || !heightPx || ![1, 3, 4].includes(components) || length !== 8 + 3 * components)
        return;
      dimensions = { widthPx, heightPx };
    }
    if (marker === 0xdc) return; // Deferred height is outside the supported preparation path.
    if (marker === 0xda) {
      if (!dimensions || length < 8) return;
      sawScan = true;
      inScan = true;
    }
    offset += length;
  }
}
