import type { SourceNormalizedBoundingBox } from "@paperforge/shared";
import type * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { ServiceError } from "../../errors.js";
import type { NativePdfExtractionLimits } from "../limits.js";
import {
  isFiniteMatrix6,
  isStrictNormalizedBox,
  normalizeRectDetailed,
  unionBBox,
} from "./geometry.js";
import type { Matrix6, NativePdfTextBlock } from "./types.js";

export interface RunningTextBudget {
  totalCharacters: number;
  totalBlocks: number;
}

export interface PageTextAssemblyResult {
  readonly fullText: string;
  readonly blocks: readonly NativePdfTextBlock[];
  readonly readingOrderUncertain: boolean;
  readonly readingOrderReason?: string;
  readonly hasProvenanceLossBlocks: boolean;
  readonly hasCorruptedTextBlocks: boolean;
  readonly totalCorruptedChars: number;
}

interface PositionedSpan {
  readonly str: string;
  readonly hasEOL: boolean;
  readonly bounds?: SourceNormalizedBoundingBox;
  readonly dx0?: number;
  readonly dy0?: number;
  readonly dx1?: number;
  readonly dy1?: number;
  readonly fontSizePt: number;
  readonly hasProvenanceLoss: boolean;
}

type TextContent = Awaited<ReturnType<pdfjsLib.PDFPageProxy["getTextContent"]>>;
type TextItem = Extract<TextContent["items"][number], { str: string }>;

function isTextItem(item: TextContent["items"][number]): item is TextItem {
  return "str" in item && typeof item.str === "string";
}

function countCorruptedChars(text: string): number {
  let count = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code === 0xfffd ||
      (code >= 0xe000 && code <= 0xf8ff) ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
    ) {
      count += 1;
    }
  }
  return count;
}

function normalizeTextForSegment(raw: string): string {
  // Strip outer CR/LF line terminators while preserving internal meaningful spaces and Unicode.
  return raw.replace(/^[\r\n]+|[\r\n]+$/g, "");
}

const PRINTED_MARK =
  /^(?:[[(]\s*(?:total\s*:?\s*)?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?\s*(?:marks?|markah|m)?\s*[\])]|(?:total\s*:?\s*)?\d+(?:\.\d+)?\s*(?:marks?|markah))$/i;

type TextBlock = Pick<NativePdfTextBlock, "text" | "bounds">;
type LocatedBlock = TextBlock & { readonly bounds: SourceNormalizedBoundingBox };

function sharedHeight(a: LocatedBlock, b: LocatedBlock): number {
  return Math.min(a.bounds.y1, b.bounds.y1) - Math.max(a.bounds.y0, b.bounds.y0);
}

function onSameLine(a: LocatedBlock, b: LocatedBlock): boolean {
  const height = Math.min(a.bounds.y1 - a.bounds.y0, b.bounds.y1 - b.bounds.y0);
  return sharedHeight(a, b) >= height / 2;
}

/**
 * A mark that ends its own line reads in order, however wide the gap before it. When any mark sits
 * between two lines, none are trusted, because it could belong to either.
 */
function marksEndingTheirLine(blocks: readonly LocatedBlock[]): ReadonlySet<LocatedBlock> {
  const marks = new Set<LocatedBlock>();
  for (const [i, block] of blocks.entries()) {
    const previous = blocks[i - 1];
    if (
      previous === undefined ||
      !PRINTED_MARK.test(block.text.trim()) ||
      !onSameLine(previous, block) ||
      previous.bounds.x1 > block.bounds.x0 ||
      blocks.some((other) => other.bounds.x0 >= block.bounds.x1 && onSameLine(other, block))
    )
      continue;
    const betweenLines = blocks.some(
      (other) =>
        other !== block &&
        !onSameLine(other, previous) &&
        sharedHeight(other, block) >= sharedHeight(previous, block) / 2,
    );
    if (betweenLines) return new Set();
    marks.add(block);
  }
  return marks;
}

/**
 * `isSettled` reports pairs whose order other evidence confirms. It never weakens the doubt itself:
 * a doubtful page stays uncertain until every doubtful pair on it is settled.
 */
export function detectMaterialReadingOrderUncertainty<Block extends TextBlock>(
  blocks: readonly Block[],
  isSettled: (a: Block, b: Block) => boolean = () => false,
): {
  readonly uncertain: boolean;
  readonly reason?: string;
} {
  const located = blocks.filter(
    (block): block is Block & LocatedBlock => block.bounds !== undefined,
  );
  if (located.length < 2) {
    return { uncertain: false };
  }

  let backwardVerticalJumps = 0;
  for (let i = 1; i < located.length; i += 1) {
    const prev = located[i - 1]!;
    const curr = located[i]!;
    // Significant upward vertical jump (> 8% of displayed page height) in PDF.js item order
    // indicates multi-column flow, floating sidebars, or non-monotonic PDF stream order.
    if (curr.bounds.y0 < prev.bounds.y0 - 0.08 && !isSettled(prev, curr)) {
      backwardVerticalJumps += 1;
    }
  }

  if (backwardVerticalJumps >= 1) {
    return {
      uncertain: true,
      reason: `PDF text stream exhibits ${backwardVerticalJumps} non-monotonic vertical jump(s) indicating multi-column or out-of-order layout.`,
    };
  }

  // Detect side-by-side non-overlapping horizontal columns overlapping vertically across multiple rows
  const lineEndMarks = marksEndingTheirLine(located);
  const columnar = located.filter((block) => !lineEndMarks.has(block));
  let multiColumnPairLines = 0;
  let hasUnsettledPair = false;
  for (let i = 0; i < columnar.length; i += 1) {
    const a = columnar[i]!;
    let isParallel = false;
    for (let j = i + 1; j < columnar.length; j += 1) {
      const b = columnar[j]!;
      const yOverlap = Math.min(a.bounds.y1, b.bounds.y1) - Math.max(a.bounds.y0, b.bounds.y0);
      if (yOverlap <= 0) {
        continue;
      }
      const horizGap = Math.max(b.bounds.x0 - a.bounds.x1, a.bounds.x0 - b.bounds.x1);
      if (horizGap >= 0.08) {
        isParallel = true;
        hasUnsettledPair ||= !isSettled(a, b);
        if (hasUnsettledPair) break;
      }
    }
    if (isParallel) multiColumnPairLines += 1;
  }

  if (multiColumnPairLines >= 3 && hasUnsettledPair) {
    return {
      uncertain: true,
      reason: `Detected ${multiColumnPairLines} horizontally separated parallel text rows; multi-column or tabular reading order may be uncertain.`,
    };
  }

  return { uncertain: false };
}

/**
 * Extracts readable native text blocks in PDF.js item order using displayed viewport geometry.
 *
 * Production hardening over the laboratory prototype:
 * - Preserves meaningful whitespace and avoids inserting spaces between kerning/ligature runs.
 * - Honors whitespace-only and empty `hasEOL` items from PDF.js so explicit line breaks are kept.
 * - Distinguishes genuinely off-CropBox text from degenerate/unavailable geometry, retaining
 *   readable text at page-level provenance rather than discarding it or fabricating coordinates.
 * - Enforces DEC-002 character and block limits incrementally during assembly.
 */
export function assemblePageNativeText(params: {
  readonly textContent: TextContent;
  readonly viewportTransform: Matrix6;
  readonly displayedWidthPt: number;
  readonly displayedHeightPt: number;
  readonly pageNumber: number;
  readonly limits: NativePdfExtractionLimits;
  readonly budget: RunningTextBudget;
}): PageTextAssemblyResult {
  const {
    textContent,
    viewportTransform,
    displayedWidthPt,
    displayedHeightPt,
    pageNumber,
    limits,
    budget,
  } = params;

  const viewportValid =
    isFiniteMatrix6(viewportTransform) &&
    Number.isFinite(displayedWidthPt) &&
    Number.isFinite(displayedHeightPt) &&
    displayedWidthPt > 0 &&
    displayedHeightPt > 0;

  const blocks: NativePdfTextBlock[] = [];
  let hasProvenanceLossBlocks = false;
  let hasCorruptedTextBlocks = false;
  let totalCorruptedChars = 0;

  interface ActiveLine {
    text: string;
    bounds?: SourceNormalizedBoundingBox;
    dx0?: number;
    dy0?: number;
    dx1?: number;
    dy1?: number;
    fontSizePt: number;
    hasProvenanceLoss: boolean;
    pendingWhitespace: string;
  }

  let active: ActiveLine | null = null;

  const flushActive = (): void => {
    if (!active) {
      return;
    }
    const text = normalizeTextForSegment(active.text);
    const finalizedBounds =
      !active.hasProvenanceLoss && isStrictNormalizedBox(active.bounds) ? active.bounds : undefined;
    const provenanceLoss = active.hasProvenanceLoss || finalizedBounds === undefined;
    active = null;

    if (text.trim().length === 0) {
      return;
    }

    budget.totalBlocks += 1;
    if (budget.totalBlocks > limits.maxExtractedBlocks) {
      throw new ServiceError(
        "INVALID_INPUT",
        `PDF exceeds the maximum allowed extracted text block limit of ${limits.maxExtractedBlocks} blocks (exceeded on page ${pageNumber}).`,
      );
    }

    budget.totalCharacters += text.length;
    if (budget.totalCharacters > limits.maxExtractedCharacters) {
      throw new ServiceError(
        "INVALID_INPUT",
        `PDF exceeds the maximum allowed extracted character limit of ${limits.maxExtractedCharacters} characters (exceeded on page ${pageNumber}).`,
      );
    }

    const corrupted = countCorruptedChars(text);
    if (corrupted > 0) {
      hasCorruptedTextBlocks = true;
      totalCorruptedChars += corrupted;
    }
    if (provenanceLoss) {
      hasProvenanceLossBlocks = true;
    }

    blocks.push({
      id: `p${pageNumber}-txt-${blocks.length + 1}`,
      text,
      ...(finalizedBounds ? { bounds: finalizedBounds } : {}),
      hasCorruptedChars: corrupted > 0,
      corruptedCharCount: corrupted,
      hasProvenanceLoss: provenanceLoss,
    });
  };

  for (const rawItem of textContent.items) {
    if (!isTextItem(rawItem)) {
      continue;
    }

    const str = rawItem.str;
    const hasEOL = Boolean(rawItem.hasEOL);

    // Handle whitespace-only or empty EOL markers explicitly rather than dropping them.
    if (str.trim().length === 0) {
      if (active && str.length > 0 && !hasEOL) {
        active.pendingWhitespace += str;
      }
      if (hasEOL) {
        flushActive();
      }
      continue;
    }

    const span = buildPositionedSpan(
      rawItem,
      viewportTransform,
      displayedWidthPt,
      displayedHeightPt,
      viewportValid,
    );
    if (span === "outside-viewport") {
      if (hasEOL) {
        flushActive();
      }
      continue;
    }

    if (!active) {
      active = {
        text: span.str,
        bounds: span.bounds,
        dx0: span.dx0,
        dy0: span.dy0,
        dx1: span.dx1,
        dy1: span.dy1,
        fontSizePt: span.fontSizePt,
        hasProvenanceLoss: span.hasProvenanceLoss,
        pendingWhitespace: "",
      };
    } else if (
      !active.hasProvenanceLoss &&
      !span.hasProvenanceLoss &&
      active.bounds !== undefined &&
      span.bounds !== undefined &&
      active.dy0 !== undefined &&
      active.dy1 !== undefined &&
      active.dx1 !== undefined &&
      span.dy0 !== undefined &&
      span.dy1 !== undefined &&
      span.dx0 !== undefined &&
      span.dx1 !== undefined
    ) {
      const curMidY = (active.dy0 + active.dy1) / 2;
      const spanMidY = (span.dy0 + span.dy1) / 2;
      const curHeightPt = Math.max(active.dy1 - active.dy0, active.fontSizePt, 4);
      const spanHeightPt = Math.max(span.dy1 - span.dy0, span.fontSizePt, 4);
      const lineTolPt = Math.max(curHeightPt, spanHeightPt) * 0.6;
      const hGapPt = span.dx0 - active.dx1;
      const refFontPt = Math.max(Math.min(active.fontSizePt, span.fontSizePt), 4);
      const maxSameLineGapPt = Math.max(refFontPt * 2.2, 18);
      const minSameLineGapPt = -Math.max(refFontPt * 0.45, 3);

      const sameLine =
        Math.abs(curMidY - spanMidY) <= lineTolPt &&
        hGapPt >= minSameLineGapPt &&
        hGapPt <= maxSameLineGapPt;

      if (sameLine) {
        const prevEndsWithWs = /\s$/.test(active.text);
        const nextStartsWithWs = /^\s/.test(span.str);

        if (active.pendingWhitespace.length > 0 && !prevEndsWithWs && !nextStartsWithWs) {
          active.text += active.pendingWhitespace;
        } else if (
          !prevEndsWithWs &&
          !nextStartsWithWs &&
          hGapPt > Math.max(refFontPt * 0.18, 1.5)
        ) {
          active.text += " ";
        }

        active.text += span.str;
        active.pendingWhitespace = "";
        active.bounds = unionBBox(active.bounds, span.bounds);
        active.dx0 = Math.min(active.dx0 ?? span.dx0, span.dx0);
        active.dy0 = Math.min(active.dy0, span.dy0);
        active.dx1 = Math.max(active.dx1, span.dx1);
        active.dy1 = Math.max(active.dy1, span.dy1);
        active.fontSizePt = Math.max(active.fontSizePt, span.fontSizePt);
      } else {
        flushActive();
        active = {
          text: span.str,
          bounds: span.bounds,
          dx0: span.dx0,
          dy0: span.dy0,
          dx1: span.dx1,
          dy1: span.dy1,
          fontSizePt: span.fontSizePt,
          hasProvenanceLoss: false,
          pendingWhitespace: "",
        };
      }
    } else if (active.hasProvenanceLoss && span.hasProvenanceLoss) {
      // Preserve consecutive unattributed items on the same logical line until hasEOL.
      const prevEndsWithWs = /\s$/.test(active.text);
      const nextStartsWithWs = /^\s/.test(span.str);
      if (active.pendingWhitespace.length > 0 && !prevEndsWithWs && !nextStartsWithWs) {
        active.text += active.pendingWhitespace;
      }
      active.text += span.str;
      active.pendingWhitespace = "";
    } else {
      // Transition between geometrically attributed and unattributed text: keep separate blocks
      // so reliable region bounds are never diluted or fabricated.
      flushActive();
      active = {
        text: span.str,
        bounds: span.bounds,
        dx0: span.dx0,
        dy0: span.dy0,
        dx1: span.dx1,
        dy1: span.dy1,
        fontSizePt: span.fontSizePt,
        hasProvenanceLoss: span.hasProvenanceLoss,
        pendingWhitespace: "",
      };
    }

    if (hasEOL) {
      flushActive();
    }
  }

  flushActive();

  const readingOrder = detectMaterialReadingOrderUncertainty(blocks);
  const fullText = blocks.map((b) => b.text).join("\n");

  return {
    fullText,
    blocks,
    readingOrderUncertain: readingOrder.uncertain,
    ...(readingOrder.reason ? { readingOrderReason: readingOrder.reason } : {}),
    hasProvenanceLossBlocks,
    hasCorruptedTextBlocks,
    totalCorruptedChars,
  };
}

function buildPositionedSpan(
  item: TextItem,
  viewportTransform: Matrix6,
  displayedWidthPt: number,
  displayedHeightPt: number,
  viewportValid: boolean,
): PositionedSpan | "outside-viewport" {
  const rawTransform = Array.isArray(item.transform) ? (item.transform as number[]) : null;
  if (!viewportValid || !rawTransform || !isFiniteMatrix6(rawTransform)) {
    return {
      str: item.str,
      hasEOL: Boolean(item.hasEOL),
      fontSizePt: 12,
      hasProvenanceLoss: true,
    };
  }

  const [a, b, c, d, e, f] = rawTransform;
  const baselineLen = Math.hypot(a, b);
  const upLen = Math.hypot(c, d);
  const rawHeight =
    typeof item.height === "number" && Number.isFinite(item.height) ? item.height : 0;
  const fontSizePt = rawHeight > 0 ? rawHeight : upLen > 1e-6 ? upLen : baselineLen;

  if (!Number.isFinite(fontSizePt) || fontSizePt <= 1e-4) {
    return {
      str: item.str,
      hasEOL: Boolean(item.hasEOL),
      fontSizePt: 12,
      hasProvenanceLoss: true,
    };
  }

  const ux = baselineLen > 1e-6 ? a / baselineLen : 1;
  const uy = baselineLen > 1e-6 ? b / baselineLen : 0;
  const vx = upLen > 1e-6 ? c / upLen : -uy;
  const vy = upLen > 1e-6 ? d / upLen : ux;

  const rawWidth = typeof item.width === "number" && Number.isFinite(item.width) ? item.width : 0;
  const widthPt = rawWidth > 0 ? rawWidth : Math.max(fontSizePt * 0.5 * item.str.length, 1);

  const desc = 0.2 * fontSizePt;
  const asc = 0.85 * fontSizePt;
  const corners: ReadonlyArray<readonly [number, number]> = [
    [e - desc * vx, f - desc * vy],
    [e + widthPt * ux - desc * vx, f + widthPt * uy - desc * vy],
    [e + widthPt * ux + asc * vx, f + widthPt * uy + asc * vy],
    [e + asc * vx, f + asc * vy],
  ];

  let dx0 = Number.POSITIVE_INFINITY;
  let dy0 = Number.POSITIVE_INFINITY;
  let dx1 = Number.NEGATIVE_INFINITY;
  let dy1 = Number.NEGATIVE_INFINITY;

  for (const [px, py] of corners) {
    const dx = viewportTransform[0] * px + viewportTransform[2] * py + viewportTransform[4];
    const dy = viewportTransform[1] * px + viewportTransform[3] * py + viewportTransform[5];
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
      return {
        str: item.str,
        hasEOL: Boolean(item.hasEOL),
        fontSizePt,
        hasProvenanceLoss: true,
      };
    }
    if (dx < dx0) dx0 = dx;
    if (dy < dy0) dy0 = dy;
    if (dx > dx1) dx1 = dx;
    if (dy > dy1) dy1 = dy;
  }

  const outcome = normalizeRectDetailed(dx0, dy0, dx1, dy1, displayedWidthPt, displayedHeightPt);
  if (outcome.status === "outside-viewport") {
    return "outside-viewport";
  }
  if (outcome.status === "degenerate") {
    return {
      str: item.str,
      hasEOL: Boolean(item.hasEOL),
      fontSizePt,
      hasProvenanceLoss: true,
    };
  }

  return {
    str: item.str,
    hasEOL: Boolean(item.hasEOL),
    bounds: outcome.box,
    dx0,
    dy0,
    dx1,
    dy1,
    fontSizePt,
    hasProvenanceLoss: false,
  };
}
