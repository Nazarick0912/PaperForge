import type { Canvas } from "@napi-rs/canvas";
import type { SourceDocument, UnresolvedSourceVisual } from "@paperforge/shared";

// An isolated missing tick is common. Repeated corruption can erase whole expressions.
export function hasMaterialTextLoss(damaged: number, size: number) {
  return damaged > 0 && damaged / size >= (damaged >= 3 ? 0.01 : 0.05);
}

export function prioritizeVisuals(
  document: SourceDocument,
  backgroundPages: ReadonlySet<number> = new Set(),
): UnresolvedSourceVisual[] {
  const visuals = document.ingestion?.unresolvedVisuals ?? [];
  const lines = new Map<number, Set<string>>();
  const frequency = new Map<string, number>();
  for (const { locator, text } of document.segments) {
    if (!locator) continue;
    const number =
      locator.kind === "pdf-page"
        ? locator.pageNumber
        : locator.kind === "pptx-slide"
          ? locator.slideNumber
          : locator.paragraphNumber;
    const unique = lines.get(number) ?? new Set<string>();
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.toLowerCase().replace(/\s+/g, " ").trim();
      if (
        unique.has(line) ||
        !/\p{L}/u.test(line) ||
        /cam\s*scanner|scanned (?:by|with)\b/i.test(line)
      )
        continue;
      unique.add(line);
      frequency.set(line, (frequency.get(line) ?? 0) + 1);
    }
    lines.set(number, unique);
  }
  const readable = new Set<number>();
  for (const [number, unique] of lines) {
    for (const line of unique) {
      const count = frequency.get(line)!;
      if (count >= 2 && count > lines.size / 2) continue;
      if ((line.match(/\p{L}/gu)?.length ?? 0) >= 3) {
        readable.add(number);
        break;
      }
    }
  }
  function rank({ provenance }: UnresolvedSourceVisual) {
    const number =
      provenance.kind === "pdf"
        ? provenance.pageNumber
        : provenance.kind === "pptx"
          ? provenance.slideNumber
          : provenance.paragraphNumber;
    if (number === undefined || !readable.has(number)) return 0;
    return backgroundPages.has(number) ? 2 : 1;
  }
  return [...visuals].sort((a, b) => rank(a) - rank(b));
}

// Inspect the actual output pixels, including transparent Office PNGs on white.
// A fixed small ink floor keeps faint strokes on large scans. Read in strips so
// checking a 16 MP image never needs another full-sized RGBA buffer.
export function isBlankVisual(canvas: Canvas): boolean {
  const { width, height } = canvas;
  const context = canvas.getContext("2d");
  let ink = 0;
  let changes = 0;
  let red = 0,
    green = 0,
    blue = 0;
  const minimum = Math.min(24, Math.ceil((width * height) / 4));
  for (let y = 0; y < height; y += 32) {
    const { data } = context.getImageData(0, y, width, Math.min(32, height - y));
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3]!;
      const r = (255 - data[i]!) * alpha;
      const g = (255 - data[i + 1]!) * alpha;
      const b = (255 - data[i + 2]!) * alpha;
      if (y === 0 && i === 0) {
        red = r;
        green = g;
        blue = b;
      }
      if (Math.max(r, g, b) >= 4 * 255) ink++;
      if (Math.max(Math.abs(red - r), Math.abs(green - g), Math.abs(blue - b)) >= 4 * 255)
        changes++;
      if (ink >= minimum && changes >= minimum) return false;
    }
  }
  return true;
}
