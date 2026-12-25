import type { SourceNormalizedBoundingBox } from "@paperforge/shared";
import type { NativePdfExtractionLimits } from "../limits.js";
import { hasMaterialTextLoss } from "../visual-triage.js";
import {
  bboxArea,
  bboxesCloseOrOverlap,
  bboxHeight,
  bboxOverlapRatioOfFirst,
  bboxWidth,
  expandBBox,
  horizontalOverlapFraction,
  unionBBox,
} from "./geometry.js";
import type {
  EmbeddedImageCandidate,
  NativePdfTextBlock,
  PageVisualDetectionOutput,
  PageVisualInputs,
  PageVisualRouting,
  ProposedVisualRegion,
  RawVectorPrimitive,
  TableCandidate,
  VectorDrawingCandidate,
  VisualRegionKind,
} from "./types.js";

const CAPTION_REGEX =
  /^\s*(fig(ure)?|table|tbl|diagram|chart|graph|exhibit|plate|scheme|map|image|photo|illustration)\s*[\dA-Za-z.:-]/i;

const MATH_SYMBOL_REGEX = /[∫∑∏√±×÷≤≥≠≈≡∞∂∇α-ωΑ-Ω→←↔⇒⇔∈∉⊂⊃∪∩∀∃°∠⊥∥]/g;

function quantizePositionOnly(box: SourceNormalizedBoundingBox, kind: "img" | "vec"): string {
  const q = (v: number) => Math.round(v * 50); // 2% grid quantization
  return `${kind}:${q(box.x0)},${q(box.y0)},${q(box.x1)},${q(box.y1)}`;
}

function quantizeContentSignature(
  box: SourceNormalizedBoundingBox,
  kind: "img" | "vec",
  contentHash: string,
): string {
  return `${quantizePositionOnly(box, kind)}#${contentHash}`;
}

export function isNearEdgeMargin(box: SourceNormalizedBoundingBox): boolean {
  return box.y1 <= 0.14 || box.y0 >= 0.86 || box.x1 <= 0.12 || box.x0 >= 0.88;
}

/**
 * Positive geometric gate for cross-page running header/footer ornament or badge suppression.
 * Interior diagrams, side-margin figures, and larger top/bottom banners are excluded.
 */
export function isHeaderOrFooterBadgeSlot(box: SourceNormalizedBoundingBox): boolean {
  const inHeaderOrFooterBand = box.y1 <= 0.12 || box.y0 >= 0.88;
  return (
    inHeaderOrFooterBand &&
    bboxArea(box) <= 0.035 &&
    bboxWidth(box) <= 0.25 &&
    bboxHeight(box) <= 0.09
  );
}

export function isSmallOrEdgeCandidate(box: SourceNormalizedBoundingBox): boolean {
  return bboxArea(box) <= 0.08 || isNearEdgeMargin(box);
}

type LocatedTextBlock = NativePdfTextBlock & { readonly bounds: SourceNormalizedBoundingBox };

function findNearbyFigureCaption(
  box: SourceNormalizedBoundingBox,
  locatedText: readonly LocatedTextBlock[],
): string | undefined {
  for (const tb of locatedText) {
    const textTrim = tb.text.trim();
    if (!textTrim || textTrim.length > 200 || !CAPTION_REGEX.test(textTrim)) {
      continue;
    }
    const hOverlap = horizontalOverlapFraction(tb.bounds, box);
    const distBelow = tb.bounds.y0 - box.y1;
    const distAbove = box.y0 - tb.bounds.y1;
    const verticallyAdjacent =
      hOverlap >= 0.2 &&
      ((distBelow >= -0.01 && distBelow <= 0.055) || (distAbove >= -0.01 && distAbove <= 0.05));
    const besideOrOverlapping = bboxesCloseOrOverlap(tb.bounds, box, 0.12, 0.045);
    if (verticallyAdjacent || besideOrOverlapping) {
      return textTrim;
    }
  }
  return undefined;
}

function isThinRule(box: SourceNormalizedBoundingBox): boolean {
  const w = bboxWidth(box);
  const h = bboxHeight(box);
  return (h <= 0.005 && w >= 0.03) || (w <= 0.005 && h >= 0.03);
}

function isHorizontalRule(box: SourceNormalizedBoundingBox): boolean {
  return bboxHeight(box) <= 0.007 && bboxWidth(box) >= 0.04;
}

function isVerticalRule(box: SourceNormalizedBoundingBox): boolean {
  return bboxWidth(box) <= 0.007 && bboxHeight(box) >= 0.025;
}

function countDistinctLevels(values: readonly number[], tolerance: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  let count = 1;
  let last = sorted[0]!;
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]! - last > tolerance) {
      count += 1;
      last = sorted[i]!;
    }
  }
  return count;
}

function analyzeTextQuality(
  text: string,
  blocks: readonly NativePdfTextBlock[],
): {
  readonly nonWsChars: number;
  readonly corruptedCharCount: number;
  readonly corruptedRatio: number;
  readonly mathSymbolCount: number;
  readonly fragmentedShortBlocks: number;
} {
  const nonWs = text.replace(/\s+/g, "");
  const nonWsChars = nonWs.length;
  let corruptedCharCount = 0;
  for (const block of blocks) {
    corruptedCharCount += block.corruptedCharCount;
  }
  const mathMatches = text.match(MATH_SYMBOL_REGEX);
  const mathSymbolCount = mathMatches ? mathMatches.length : 0;
  const fragmentedShortBlocks = blocks.filter((b) => b.text.trim().length <= 2).length;
  return {
    nonWsChars,
    corruptedCharCount,
    corruptedRatio: nonWsChars > 0 ? corruptedCharCount / nonWsChars : 0,
    mathSymbolCount,
    fragmentedShortBlocks,
  };
}

/**
 * Spatial clustering of per-page vector primitives into vector drawing and grid-table candidates.
 *
 * Runs per-page while the single-page analysis canvas is available so small/margin vector
 * candidates can receive a visual+structural content hash before the page canvas is released.
 * Grid-like structures are recorded solely as visual table candidates — no structured table cells
 * or diagram interpretations are invented.
 */
export function clusterPageVectorPrimitives(params: {
  readonly pageNumber: number;
  readonly primitives: readonly RawVectorPrimitive[];
  readonly textBlocks: readonly NativePdfTextBlock[];
  readonly computeVisualHash?: (bbox: SourceNormalizedBoundingBox) => string | undefined;
}): {
  readonly vectorCandidates: VectorDrawingCandidate[];
  readonly tableCandidates: TableCandidate[];
} {
  const { pageNumber, primitives, textBlocks, computeVisualHash } = params;
  const locatedText = textBlocks.filter(
    (tb): tb is NativePdfTextBlock & { readonly bounds: SourceNormalizedBoundingBox } =>
      tb.bounds !== undefined,
  );

  // Filter out pure full-page background white fills and microscopic invisible specks.
  const filtered = primitives.filter((p) => {
    const area = bboxArea(p.bbox);
    const w = bboxWidth(p.bbox);
    const h = bboxHeight(p.bbox);
    if (p.isWhiteOrNearWhiteFillOnly && !p.hasStroke && area > 0.6) {
      return false;
    }
    if (w < 0.002 && h < 0.002) {
      return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    return { vectorCandidates: [], tableCandidates: [] };
  }

  const n = filtered.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    let cur = i;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]!]!;
      cur = parent[cur]!;
    }
    return cur;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent[ra] = rb;
    }
  };

  const isPageBorderFrame = (p: RawVectorPrimitive): boolean => {
    const w = bboxWidth(p.bbox);
    const h = bboxHeight(p.bbox);
    return w > 0.85 && h > 0.85 && p.hasStroke && !p.hasFill;
  };

  const gapX = 0.02;
  const gapY = 0.018;
  for (let i = 0; i < n; i += 1) {
    const pi = filtered[i]!;
    if (isPageBorderFrame(pi)) {
      continue;
    }
    for (let j = i + 1; j < n; j += 1) {
      const pj = filtered[j]!;
      if (isPageBorderFrame(pj)) {
        continue;
      }
      if (bboxesCloseOrOverlap(pi.bbox, pj.bbox, gapX, gapY)) {
        unite(i, j);
      }
    }
  }

  // Merge booktabs-style horizontal rules stacked vertically with shared horizontal span.
  for (let i = 0; i < n; i += 1) {
    const pi = filtered[i]!;
    if (!isHorizontalRule(pi.bbox) || bboxWidth(pi.bbox) < 0.25) {
      continue;
    }
    for (let j = i + 1; j < n; j += 1) {
      const pj = filtered[j]!;
      if (!isHorizontalRule(pj.bbox) || bboxWidth(pj.bbox) < 0.25) {
        continue;
      }
      const hOverlap = horizontalOverlapFraction(pi.bbox, pj.bbox);
      const yDist = Math.abs((pi.bbox.y0 + pi.bbox.y1) / 2 - (pj.bbox.y0 + pj.bbox.y1) / 2);
      if (hOverlap >= 0.8 && yDist <= 0.14) {
        unite(i, j);
      }
    }
  }

  const groups = new Map<number, RawVectorPrimitive[]>();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    const group = groups.get(root);
    if (group) {
      group.push(filtered[i]!);
    } else {
      groups.set(root, [filtered[i]!]);
    }
  }

  const vectorCandidates: VectorDrawingCandidate[] = [];
  const tableCandidates: TableCandidate[] = [];
  let vIdx = 0;
  let tIdx = 0;

  for (const prims of groups.values()) {
    let bbox = prims[0]!.bbox;
    let hasStroke = false;
    let hasFill = false;
    let hasCurves = false;
    let whiteFillOnlyCount = 0;
    const hLinesY: number[] = [];
    const vLinesX: number[] = [];
    let rectLikeCount = 0;

    for (const p of prims) {
      bbox = unionBBox(bbox, p.bbox);
      if (p.hasStroke) hasStroke = true;
      if (p.hasFill) hasFill = true;
      if (p.hasCurves) hasCurves = true;
      if (p.isWhiteOrNearWhiteFillOnly && !p.hasStroke) {
        whiteFillOnlyCount += 1;
      }
      if (isHorizontalRule(p.bbox)) {
        hLinesY.push((p.bbox.y0 + p.bbox.y1) / 2);
      } else if (isVerticalRule(p.bbox)) {
        vLinesX.push((p.bbox.x0 + p.bbox.x1) / 2);
      } else if (!p.hasCurves && bboxWidth(p.bbox) >= 0.03 && bboxHeight(p.bbox) >= 0.012) {
        rectLikeCount += 1;
        hLinesY.push(p.bbox.y0, p.bbox.y1);
        vLinesX.push(p.bbox.x0, p.bbox.x1);
      }
    }

    if (whiteFillOnlyCount === prims.length) {
      continue;
    }

    const w = bboxWidth(bbox);
    const h = bboxHeight(bbox);
    const area = bboxArea(bbox);
    const notes: string[] = [];

    if (prims.length <= 2 && w > 0.85 && h > 0.85 && hasStroke && !hasFill) {
      continue;
    }

    const isSingleThinRule = prims.length <= 2 && isThinRule(bbox);
    let isFractionBar = false;
    if (isSingleThinRule && h <= 0.007 && w >= 0.015 && w <= 0.4) {
      const numerators = locatedText.filter(
        (tb) =>
          tb.text.trim().length <= 35 &&
          bboxWidth(tb.bounds) <= Math.max(w * 1.45, 0.12) &&
          tb.bounds.y1 <= bbox.y0 + 0.006 &&
          bbox.y0 - tb.bounds.y1 <= 0.025 &&
          horizontalOverlapFraction(tb.bounds, bbox) >= 0.35,
      );
      const denominators = locatedText.filter(
        (tb) =>
          tb.text.trim().length <= 35 &&
          bboxWidth(tb.bounds) <= Math.max(w * 1.45, 0.12) &&
          tb.bounds.y0 >= bbox.y1 - 0.004 &&
          tb.bounds.y0 - bbox.y1 <= 0.025 &&
          horizontalOverlapFraction(tb.bounds, bbox) >= 0.35,
      );
      if (numerators.length > 0 && denominators.length > 0) {
        const hasUnderlineOverlap = numerators.some(
          (tb) =>
            tb.bounds.y1 > bbox.y0 + 0.001 &&
            Math.abs(bboxWidth(tb.bounds) - w) < 0.03 &&
            tb.text.trim().split(/\s+/).length >= 2,
        );
        if (!hasUnderlineOverlap) {
          isFractionBar = true;
          notes.push("fraction-bar-with-stacked-text");
        }
      }
    }

    if (isSingleThinRule && !isFractionBar) {
      continue;
    }

    // Inline math accent check (e.g., overbar on X-bar, vector hat)
    if (prims.length <= 2 && w <= 0.032 && h <= 0.012 && !isFractionBar) {
      const adjacentMathLine = locatedText.find((tb) => {
        const horizClose = tb.bounds.x0 - 0.015 <= bbox.x1 && tb.bounds.x1 + 0.015 >= bbox.x0;
        const aboveOrInside =
          (tb.bounds.y0 >= bbox.y0 - 0.012 && tb.bounds.y0 - bbox.y1 <= 0.016) ||
          bboxOverlapRatioOfFirst(bbox, tb.bounds) >= 0.2;
        return horizClose && aboveOrInside;
      });
      if (adjacentMathLine) {
        notes.push("inline-math-accent-expanded-to-line");
      }
    }

    const distinctH = countDistinctLevels(hLinesY, 0.008);
    const distinctV = countDistinctLevels(vLinesX, 0.008);
    const overlappingText = locatedText.filter(
      (tb) => bboxOverlapRatioOfFirst(tb.bounds, bbox) >= 0.3,
    );

    if (
      distinctH >= 3 &&
      distinctV === 0 &&
      w >= 0.45 &&
      !hasCurves &&
      !hasFill &&
      overlappingText.length <= 1 &&
      findNearbyFigureCaption(bbox, locatedText) === undefined
    ) {
      notes.push("blank-answer-lines-candidate");
      vIdx += 1;
      vectorCandidates.push({
        id: `p${pageNumber}-vec-${vIdx}`,
        bbox,
        primitiveCount: prims.length,
        hasStroke,
        hasFill,
        hasCurves,
        isGridLike: false,
        isDecorativeCandidate: true,
        notes,
      });
      continue;
    }

    let isGridLike = false;
    if (distinctH >= 3 && distinctV >= 3 && overlappingText.length >= 4 && w >= 0.2 && h >= 0.06) {
      const textXLevels = countDistinctLevels(
        overlappingText.map((t) => t.bounds.x0),
        0.04,
      );
      const textYLevels = countDistinctLevels(
        overlappingText.map((t) => (t.bounds.y0 + t.bounds.y1) / 2),
        0.015,
      );
      if (textXLevels >= 2 && textYLevels >= 2) {
        isGridLike = true;
        notes.push(
          `ruled-grid(hLevels=${distinctH},vLevels=${distinctV},textCols=${textXLevels},textRows=${textYLevels})`,
        );
      }
    } else if (
      distinctH >= 3 &&
      w >= 0.3 &&
      h >= 0.06 &&
      overlappingText.length >= 6 &&
      !hasCurves
    ) {
      const textXLevels = countDistinctLevels(
        overlappingText.map((t) => t.bounds.x0),
        0.04,
      );
      const textYLevels = countDistinctLevels(
        overlappingText.map((t) => (t.bounds.y0 + t.bounds.y1) / 2),
        0.015,
      );
      if (textXLevels >= 2 && textYLevels >= 3) {
        isGridLike = true;
        notes.push(
          `horizontal-ruled-table(hLevels=${distinctH},textCols=${textXLevels},textRows=${textYLevels})`,
        );
      }
    }

    const isSingleShadedBox =
      prims.length <= 2 &&
      rectLikeCount <= 2 &&
      !hasCurves &&
      !isGridLike &&
      overlappingText.length >= 2 &&
      area >= 0.02;
    // Only a band running off both page edges is safe to call a background. A smaller filled box
    // can be a labelled figure.
    const isPageWideBand = isSingleShadedBox && hasFill && !hasStroke && w >= 0.98 && h <= 0.25;
    if (isPageWideBand) {
      notes.push("page-wide-band-behind-text");
    } else if (isSingleShadedBox) {
      notes.push("shaded-text-box-or-callout");
    }

    if (isFractionBar) {
      let eqBBox = bbox;
      for (const tb of locatedText) {
        if (bboxesCloseOrOverlap(tb.bounds, bbox, 0.03, 0.025)) {
          eqBBox = unionBBox(eqBBox, tb.bounds);
        }
      }
      bbox = eqBBox;
    }

    // Compute reliable visual+structural content hash for small/margin vectors so cross-page
    // decoration suppression NEVER suppresses on position alone (Preflight Correction 1).
    let contentHash: string | undefined;
    if (!isGridLike && isSmallOrEdgeCandidate(bbox) && computeVisualHash) {
      const visualHash = computeVisualHash(bbox);
      if (visualHash) {
        const structuralTag = `${prims.length}:${hasStroke ? 1 : 0}${hasFill ? 1 : 0}${hasCurves ? 1 : 0}`;
        contentHash = `${visualHash}-${structuralTag}`;
      }
    }

    vIdx += 1;
    vectorCandidates.push({
      id: `p${pageNumber}-vec-${vIdx}`,
      bbox,
      primitiveCount: prims.length,
      hasStroke,
      hasFill,
      hasCurves,
      isGridLike,
      ...(contentHash ? { contentHash } : {}),
      isDecorativeCandidate: isPageWideBand,
      notes,
    });

    if (isGridLike) {
      tIdx += 1;
      tableCandidates.push({
        id: `p${pageNumber}-tbl-${tIdx}`,
        bbox,
        rowCount: Math.max(1, distinctH - 1),
        ...(distinctV >= 2 ? { colCount: distinctV - 1 } : {}),
        confidenceNote: notes.join("; "),
      });
    }
  }

  return { vectorCandidates, tableCandidates };
}

/**
 * Document-level visual classification across lightweight per-page metadata (zero live canvases).
 *
 * Implements all four PF-04.3-A required preflight corrections:
 * 1. Repeated decoration suppression requires reliable contentHash agreement (never position alone).
 * 2. Unsupported visual operators, oversized removed images, and incomplete visual inspection are
 *    checked BEFORE blank-page classification so pages with uninspected visuals are never blank.
 * 3. Uncertain visuals (including distinct images at repeated margin slots and callouts) are
 *    conservatively retained for later hybrid recovery rather than silently dropped.
 * 4. Grid-like regions are detected strictly as candidate visual regions (never inventing tables).
 */
export function detectDocumentVisualRegions(
  pagesInput: readonly PageVisualInputs[],
  limits: NativePdfExtractionLimits,
  combineRegions = false,
): PageVisualDetectionOutput[] {
  const totalPages = pagesInput.length;

  const perPageData = pagesInput.map((input) => {
    const locatedText: LocatedTextBlock[] = input.nativeTextBlocks.filter(
      (tb): tb is LocatedTextBlock => tb.bounds !== undefined,
    );
    const images: EmbeddedImageCandidate[] = input.embeddedImages.map((img) => ({
      ...img,
      isFullPageCandidate:
        bboxArea(img.bbox) >= 0.72 || (bboxWidth(img.bbox) >= 0.85 && bboxHeight(img.bbox) >= 0.82),
      notes: [...img.notes],
    }));
    const vectorCandidates: VectorDrawingCandidate[] = input.vectorCandidates.map((vec) => ({
      ...vec,
      notes: [...vec.notes],
    }));
    const tableCandidates: TableCandidate[] = input.tableCandidates.map((tbl) => ({ ...tbl }));

    return {
      input,
      locatedText,
      images,
      vectorCandidates,
      tableCandidates,
    };
  });

  const isEligibleHeaderFooterImageDecoration = (
    img: EmbeddedImageCandidate,
    locatedText: readonly LocatedTextBlock[],
  ): boolean => {
    if (img.isFullPageCandidate || !isHeaderOrFooterBadgeSlot(img.bbox)) {
      return false;
    }
    return findNearbyFigureCaption(img.bbox, locatedText) === undefined;
  };

  const isEligibleHeaderFooterVectorDecoration = (
    vec: VectorDrawingCandidate,
    locatedText: readonly LocatedTextBlock[],
  ): boolean => {
    if (
      vec.isGridLike ||
      vec.isDecorativeCandidate ||
      !isHeaderOrFooterBadgeSlot(vec.bbox) ||
      vec.primitiveCount > 5 ||
      vec.notes.includes("fraction-bar-with-stacked-text") ||
      vec.notes.includes("inline-math-accent-expanded-to-line") ||
      vec.notes.includes("shaded-text-box-or-callout")
    ) {
      return false;
    }
    if (findNearbyFigureCaption(vec.bbox, locatedText) !== undefined) {
      return false;
    }
    const nearbyOrOverlappingLabels = locatedText.filter((tb) => {
      const t = tb.text.trim();
      return t.length > 0 && bboxesCloseOrOverlap(tb.bounds, vec.bbox, 0.02, 0.012);
    });
    return nearbyOrOverlappingLabels.length < 2;
  };

  // Cross-page repeated decoration detection (>= 3 pages) requiring positive header/footer badge
  // evidence, zero caption association, slot consistency, AND verified contentHash agreement.
  if (totalPages >= 3) {
    const contentPageCounts = new Map<string, Set<number>>();
    const posOnlyPageCounts = new Map<string, Set<number>>();
    const slotDistinctHashes = new Map<string, Set<string>>();
    const slotUnhashedPages = new Map<string, Set<number>>();
    const marginPosPageCounts = new Map<string, Set<number>>();

    const register = (map: Map<string, Set<number>>, key: string, pageNum: number): void => {
      let pages = map.get(key);
      if (!pages) {
        pages = new Set<number>();
        map.set(key, pages);
      }
      pages.add(pageNum);
    };

    const registerHash = (posKey: string, hash: string): void => {
      let hashes = slotDistinctHashes.get(posKey);
      if (!hashes) {
        hashes = new Set<string>();
        slotDistinctHashes.set(posKey, hashes);
      }
      hashes.add(hash);
    };

    for (const page of perPageData) {
      for (const img of page.images) {
        if (!img.isFullPageCandidate && isNearEdgeMargin(img.bbox)) {
          register(
            marginPosPageCounts,
            quantizePositionOnly(img.bbox, "img"),
            page.input.pageNumber,
          );
        }
        if (isEligibleHeaderFooterImageDecoration(img, page.locatedText)) {
          const posKey = quantizePositionOnly(img.bbox, "img");
          register(posOnlyPageCounts, posKey, page.input.pageNumber);
          if (img.contentHash) {
            registerHash(posKey, img.contentHash);
            register(
              contentPageCounts,
              quantizeContentSignature(img.bbox, "img", img.contentHash),
              page.input.pageNumber,
            );
          } else {
            register(slotUnhashedPages, posKey, page.input.pageNumber);
          }
        }
      }
      for (const vec of page.vectorCandidates) {
        if (!vec.isGridLike && !vec.isDecorativeCandidate && isNearEdgeMargin(vec.bbox)) {
          register(
            marginPosPageCounts,
            quantizePositionOnly(vec.bbox, "vec"),
            page.input.pageNumber,
          );
        }
        if (isEligibleHeaderFooterVectorDecoration(vec, page.locatedText)) {
          const posKey = quantizePositionOnly(vec.bbox, "vec");
          register(posOnlyPageCounts, posKey, page.input.pageNumber);
          if (vec.contentHash) {
            registerHash(posKey, vec.contentHash);
            register(
              contentPageCounts,
              quantizeContentSignature(vec.bbox, "vec", vec.contentHash),
              page.input.pageNumber,
            );
          } else {
            register(slotUnhashedPages, posKey, page.input.pageNumber);
          }
        }
      }
    }

    const repeatThreshold = Math.max(3, Math.ceil(totalPages * 0.45));

    for (const page of perPageData) {
      for (const img of page.images) {
        if (img.isFullPageCandidate) {
          continue;
        }
        const posKey = quantizePositionOnly(img.bbox, "img");
        const eligibleBadge = isEligibleHeaderFooterImageDecoration(img, page.locatedText);

        if (eligibleBadge) {
          const posHits = posOnlyPageCounts.get(posKey)?.size ?? 0;
          const distinctHashes = slotDistinctHashes.get(posKey)?.size ?? 0;
          const unhashedHits = slotUnhashedPages.get(posKey)?.size ?? 0;

          if (img.contentHash) {
            const contentKey = quantizeContentSignature(img.bbox, "img", img.contentHash);
            const contentHits = contentPageCounts.get(contentKey)?.size ?? 0;
            if (contentHits >= repeatThreshold && distinctHashes === 1 && unhashedHits === 0) {
              img.isDecorativeCandidate = true;
              img.notes.push(
                `repeated-header-footer-badge-across-${contentHits}-of-${totalPages}-pages(hash=${img.contentHash.slice(0, 8)})`,
              );
            } else if (posHits >= repeatThreshold) {
              img.isDecorativeCandidate = false;
              img.notes.push(
                `distinct-image-at-repeated-slot(posHits=${posHits},contentHits=${contentHits},hash=${img.contentHash.slice(0, 8)}); retained-conservatively-as-uncertain`,
              );
            }
          } else if (posHits >= repeatThreshold) {
            img.isDecorativeCandidate = false;
            img.notes.push(
              `unverified-image-at-repeated-slot(posHits=${posHits},no-content-hash); retained-conservatively-as-uncertain`,
            );
          }
        } else if (
          isNearEdgeMargin(img.bbox) &&
          (marginPosPageCounts.get(posKey)?.size ?? 0) >= 3 &&
          findNearbyFigureCaption(img.bbox, page.locatedText) === undefined
        ) {
          img.isDecorativeCandidate = false;
          img.notes.push(
            `uncertain-repeated-margin-visual-retained(posHits=${marginPosPageCounts.get(posKey)?.size ?? 0})`,
          );
        }
      }

      for (const vec of page.vectorCandidates) {
        if (vec.isGridLike || vec.isDecorativeCandidate) {
          continue;
        }
        const posKey = quantizePositionOnly(vec.bbox, "vec");
        const eligibleBadge = isEligibleHeaderFooterVectorDecoration(vec, page.locatedText);

        if (eligibleBadge) {
          const posHits = posOnlyPageCounts.get(posKey)?.size ?? 0;
          const distinctHashes = slotDistinctHashes.get(posKey)?.size ?? 0;
          const unhashedHits = slotUnhashedPages.get(posKey)?.size ?? 0;

          if (vec.contentHash) {
            const contentKey = quantizeContentSignature(vec.bbox, "vec", vec.contentHash);
            const contentHits = contentPageCounts.get(contentKey)?.size ?? 0;
            if (contentHits >= repeatThreshold && distinctHashes === 1 && unhashedHits === 0) {
              vec.isDecorativeCandidate = true;
              vec.notes.push(
                `repeated-header-footer-vector-badge-across-${contentHits}-of-${totalPages}-pages`,
              );
            } else if (posHits >= repeatThreshold) {
              vec.isDecorativeCandidate = false;
              vec.notes.push(
                `distinct-vector-at-repeated-slot(posHits=${posHits},contentHits=${contentHits}); retained-conservatively`,
              );
            }
          } else if (posHits >= repeatThreshold) {
            vec.isDecorativeCandidate = false;
            vec.notes.push(
              `unverified-vector-at-repeated-slot(posHits=${posHits},no-content-hash); retained-conservatively`,
            );
          }
        } else if (
          isNearEdgeMargin(vec.bbox) &&
          (marginPosPageCounts.get(posKey)?.size ?? 0) >= 3 &&
          findNearbyFigureCaption(vec.bbox, page.locatedText) === undefined
        ) {
          vec.isDecorativeCandidate = false;
          vec.notes.push(
            `uncertain-repeated-margin-vector-retained(posHits=${marginPosPageCounts.get(posKey)?.size ?? 0})`,
          );
        }
      }
    }
  }

  return perPageData.map((page): PageVisualDetectionOutput => {
    const pageNum = page.input.pageNumber;
    const textQuality = analyzeTextQuality(
      page.input.extractedNativeText,
      page.input.nativeTextBlocks,
    );
    const locatedText = page.locatedText;
    const routingReasons: string[] = [];
    const limitations: string[] = [...page.input.visualInspectionLimitations];
    if (page.input.renderClampedNote) {
      limitations.push(page.input.renderClampedNote);
    }

    const unsupportedOps = page.input.unsupportedVisualOperators;
    const hasOversizedRemovedImages = page.input.oversizedImageRemovedCount > 0;
    const hasUninspectedOrUnsupportedVisuals =
      unsupportedOps.length > 0 ||
      hasOversizedRemovedImages ||
      page.input.visualInspectionIncomplete;

    let totalRasterArea = 0;
    let rasterUnion: SourceNormalizedBoundingBox | null = null;
    for (const img of page.images) {
      if (img.isDecorativeCandidate) {
        continue;
      }
      totalRasterArea += bboxArea(img.bbox);
      rasterUnion = rasterUnion ? unionBBox(rasterUnion, img.bbox) : img.bbox;
    }
    const hasFullPageImage =
      page.images.some((i) => i.isFullPageCandidate && !i.isDecorativeCandidate) ||
      (totalRasterArea >= 0.72 && rasterUnion !== null && bboxArea(rasterUnion) >= 0.72);

    const nonDecorativeImages = page.images.filter((i) => !i.isDecorativeCandidate);
    const nonDecorativeVectors = page.vectorCandidates.filter((v) => !v.isDecorativeCandidate);

    // Preflight Correction 2: NEVER classify as blank before verifying zero unsupported,
    // oversized-removed, or uninspected visual content exists on the page.
    if (
      !hasUninspectedOrUnsupportedVisuals &&
      textQuality.nonWsChars === 0 &&
      nonDecorativeImages.length === 0 &&
      nonDecorativeVectors.length === 0 &&
      page.tableCandidates.length === 0 &&
      page.input.hasVisibleInk === false
    ) {
      routingReasons.push(
        "Zero native text, zero visual candidates, zero unsupported operators, and blank rendered analysis canvas.",
      );
      return {
        pageNumber: pageNum,
        embeddedImageCandidates: page.images,
        vectorDrawingCandidates: page.vectorCandidates,
        tableCandidates: page.tableCandidates,
        proposedVisualRegions: [],
        pageRouting: "blank-page",
        routingReasons,
        limitations,
        escalationCause: "none",
      };
    }

    // Immediate page-level escalation when resource limits or unsupported visual operators
    // prevented safe localized visual inspection (always preserving native text).
    if (hasOversizedRemovedImages || page.input.visualInspectionIncomplete) {
      const pageRouting: PageVisualRouting =
        textQuality.nonWsChars > 0 ? "native-plus-full-page" : "full-page-vision";
      const detailParts: string[] = [];
      if (hasOversizedRemovedImages) {
        detailParts.push(
          `${page.input.oversizedImageRemovedCount} embedded image(s) exceeded the ${limits.maxImageOrRenderPixels.toLocaleString("en-US")}-pixel safety limit and could not be decoded`,
        );
      }
      if (page.input.visualInspectionIncomplete) {
        detailParts.push(
          "visual inspection reached bounded per-page resource limits; native text was preserved",
        );
      }
      const summary = detailParts.join("; ");
      routingReasons.push(`Escalated page ${pageNum} to ${pageRouting}: ${summary}.`);
      const region: ProposedVisualRegion = {
        id: `p${String(pageNum).padStart(2, "0")}-r01-fullpage`,
        kind: "full-page",
        bbox: { x0: 0, y0: 0, x1: 1, y1: 1 },
        includedForVision: true,
        isDecorative: false,
        reasons: [summary],
        sourceCandidateIds: [
          ...nonDecorativeImages.map((i) => i.id),
          ...nonDecorativeVectors.map((v) => v.id),
        ],
      };
      return {
        pageNumber: pageNum,
        embeddedImageCandidates: page.images,
        vectorDrawingCandidates: page.vectorCandidates,
        tableCandidates: page.tableCandidates,
        proposedVisualRegions: [region],
        pageRouting,
        routingReasons,
        limitations,
        escalationCause: "processing-limit",
      };
    }

    if (unsupportedOps.length > 0) {
      const opSummary = unsupportedOps.map((o) => `${o.opName}(x${o.count})`).join(", ");
      const pageRouting: PageVisualRouting =
        textQuality.nonWsChars > 0 ? "native-plus-full-page" : "full-page-vision";
      const reason = `Page contains visual PDF operator(s) not geometrically localized by the native detector: ${opSummary}.`;
      routingReasons.push(`Escalated page ${pageNum} to ${pageRouting}: ${reason}`);
      limitations.push(reason);
      const region: ProposedVisualRegion = {
        id: `p${String(pageNum).padStart(2, "0")}-r01-fullpage`,
        kind: "full-page",
        bbox: { x0: 0, y0: 0, x1: 1, y1: 1 },
        includedForVision: true,
        isDecorative: false,
        reasons: [reason],
        sourceCandidateIds: [
          ...nonDecorativeImages.map((i) => i.id),
          ...nonDecorativeVectors.map((v) => v.id),
        ],
      };
      return {
        pageNumber: pageNum,
        embeddedImageCandidates: page.images,
        vectorDrawingCandidates: page.vectorCandidates,
        tableCandidates: page.tableCandidates,
        proposedVisualRegions: [region],
        pageRouting,
        routingReasons,
        limitations,
        escalationCause: "unsupported-visual",
      };
    }

    // Scanned / full-page raster page (with zero or small native text overlay)
    if (hasFullPageImage && textQuality.nonWsChars < 50) {
      for (const img of nonDecorativeImages) {
        if (img.lowResolutionWarning) {
          limitations.push(`${img.id}: ${img.lowResolutionWarning}`);
        }
      }
      const hasShortNativeOverlay = textQuality.nonWsChars > 0;
      const pageRouting: PageVisualRouting = hasShortNativeOverlay
        ? "native-plus-full-page"
        : "full-page-vision";
      routingReasons.push(
        hasShortNativeOverlay
          ? `Full-page raster coverage (totalRasterArea=${totalRasterArea.toFixed(2)}) with short native text overlay (${textQuality.nonWsChars} non-whitespace chars).`
          : `Full-page raster coverage (totalRasterArea=${totalRasterArea.toFixed(2)}) with zero recoverable native text.`,
      );
      const region: ProposedVisualRegion = {
        id: `p${String(pageNum).padStart(2, "0")}-r01-fullpage`,
        kind: "full-page",
        bbox: { x0: 0, y0: 0, x1: 1, y1: 1 },
        includedForVision: true,
        isDecorative: false,
        reasons: [
          hasShortNativeOverlay
            ? "Full-page raster scan accompanied by a short native text overlay."
            : "Full-page raster scan or image-only page has no recoverable native text layer.",
        ],
        sourceCandidateIds: nonDecorativeImages.map((i) => i.id),
      };
      return {
        pageNumber: pageNum,
        embeddedImageCandidates: page.images,
        vectorDrawingCandidates: page.vectorCandidates,
        tableCandidates: page.tableCandidates,
        proposedVisualRegions: [region],
        pageRouting,
        hasFullPageRaster: hasFullPageImage,
        routingReasons,
        limitations,
        escalationCause: "visual-processing-disabled",
      };
    }

    // Visible non-text ink ONLY when zero usable native text exists (OBS-P043-006: rendered native
    // text glyphs themselves produce non-white pixels on compact pages and must never trigger a
    // full-page visual fallback without independent visual evidence).
    if (textQuality.nonWsChars === 0 && page.input.hasVisibleInk) {
      routingReasons.push(
        "Zero native text extracted while visible rendered ink was detected on the page.",
      );
      const region: ProposedVisualRegion = {
        id: `p${String(pageNum).padStart(2, "0")}-r01-fullpage`,
        kind: "full-page",
        bbox: { x0: 0, y0: 0, x1: 1, y1: 1 },
        includedForVision: true,
        isDecorative: false,
        reasons: ["Visible non-text visual content without a native text layer."],
        sourceCandidateIds: [
          ...nonDecorativeImages.map((i) => i.id),
          ...nonDecorativeVectors.map((v) => v.id),
        ],
      };
      return {
        pageNumber: pageNum,
        embeddedImageCandidates: page.images,
        vectorDrawingCandidates: page.vectorCandidates,
        tableCandidates: page.tableCandidates,
        proposedVisualRegions: [region],
        pageRouting: "full-page-vision",
        routingReasons,
        limitations,
        escalationCause: "visual-processing-disabled",
      };
    }

    interface Seed {
      bbox: SourceNormalizedBoundingBox;
      originalBbox?: SourceNormalizedBoundingBox;
      expansionNotes: string[];
      kind: VisualRegionKind;
      ids: string[];
      reasons: string[];
      isDecorative: boolean;
    }

    const seeds: Seed[] = [];

    for (const img of page.images) {
      if (img.lowResolutionWarning) {
        limitations.push(`${img.id}: ${img.lowResolutionWarning}`);
      }
      if (img.isDecorativeCandidate) {
        seeds.push({
          bbox: img.bbox,
          expansionNotes: [],
          kind: "decorative",
          ids: [img.id],
          reasons: img.notes.length > 0 ? img.notes : ["Repeated decorative image candidate"],
          isDecorative: true,
        });
      } else {
        const isRetainedUncertain = img.notes.some(
          (n) =>
            n.includes("distinct-image-at-repeated-slot") ||
            n.includes("unverified-image-at-repeated-slot") ||
            n.includes("uncertain-repeated-margin-visual-retained"),
        );
        seeds.push({
          bbox: img.bbox,
          expansionNotes: [],
          kind: img.isFullPageCandidate
            ? "full-page"
            : isRetainedUncertain
              ? "uncertain"
              : "embedded-image",
          ids: [img.id],
          reasons: [
            `Embedded raster image (${img.pixelWidth ?? "?"}x${img.pixelHeight ?? "?"} px, normArea=${bboxArea(img.bbox).toFixed(3)})`,
            ...img.notes,
          ],
          isDecorative: false,
        });
      }
    }

    for (const tbl of page.tableCandidates) {
      seeds.push({
        bbox: tbl.bbox,
        expansionNotes: [],
        kind: "table",
        ids: [tbl.id],
        reasons: [
          `Grid-like table region candidate${tbl.confidenceNote ? ` (${tbl.confidenceNote})` : ""}`,
        ],
        isDecorative: false,
      });
    }

    for (const vec of page.vectorCandidates) {
      if (
        vec.isGridLike &&
        page.tableCandidates.some((t) => bboxOverlapRatioOfFirst(vec.bbox, t.bbox) >= 0.7)
      ) {
        continue;
      }
      if (vec.isDecorativeCandidate) {
        seeds.push({
          bbox: vec.bbox,
          expansionNotes: [],
          kind: "decorative",
          ids: [vec.id],
          reasons: vec.notes.length > 0 ? vec.notes : ["Decorative vector candidate"],
          isDecorative: true,
        });
        continue;
      }

      const isCalloutOnly = vec.notes.includes("shaded-text-box-or-callout");
      const isUncertainMarginVec = vec.notes.some(
        (n) =>
          n.includes("distinct-vector-at-repeated-slot") ||
          n.includes("unverified-vector-at-repeated-slot") ||
          n.includes("uncertain-repeated-margin-vector-retained"),
      );
      const isFraction = vec.notes.includes("fraction-bar-with-stacked-text");
      const isInlineAccent = vec.notes.includes("inline-math-accent-expanded-to-line");

      if (isInlineAccent) {
        let ctxBBox = vec.bbox;
        for (const tb of locatedText) {
          const horizClose =
            tb.bounds.x0 - 0.015 <= vec.bbox.x1 && tb.bounds.x1 + 0.015 >= vec.bbox.x0;
          const aboveOrInside =
            (tb.bounds.y0 >= vec.bbox.y0 - 0.012 && tb.bounds.y0 - vec.bbox.y1 <= 0.016) ||
            bboxOverlapRatioOfFirst(vec.bbox, tb.bounds) >= 0.2;
          if (horizClose && aboveOrInside) {
            ctxBBox = unionBBox(ctxBBox, tb.bounds);
          }
        }
        seeds.push({
          bbox: ctxBBox,
          originalBbox: vec.bbox,
          expansionNotes: ["Expanded inline vector math accent to enclosing text line context."],
          kind: "equation-candidate",
          ids: [vec.id],
          reasons: ["Inline vector math accent adjacent to native text."],
          isDecorative: false,
        });
        continue;
      }

      seeds.push({
        bbox: vec.bbox,
        expansionNotes: [],
        kind: isFraction
          ? "equation-candidate"
          : isCalloutOnly || isUncertainMarginVec
            ? "uncertain"
            : "vector-graphic",
        ids: [vec.id],
        reasons: [
          isFraction
            ? "Vector fraction bar with stacked numerator/denominator text"
            : isCalloutOnly
              ? `Single shaded or bordered box containing text (${vec.primitiveCount} primitives); retained conservatively as uncertain`
              : isUncertainMarginVec
                ? `Repeated margin vector visual (${vec.primitiveCount} primitives) lacking positive decoration proof; retained conservatively as uncertain`
                : `Clustered vector graphic (${vec.primitiveCount} primitives, curves=${vec.hasCurves})`,
          ...vec.notes,
        ],
        isDecorative: false,
      });
    }

    const activeSeeds = seeds.filter((s) => !s.isDecorative);
    const decoSeeds = seeds.filter((s) => s.isDecorative);

    // Merge overlapping / closely adjacent non-decorative seeds
    const mergedActive: Seed[] = [];
    const used = new Array<boolean>(activeSeeds.length).fill(false);

    for (let i = 0; i < activeSeeds.length; i += 1) {
      if (used[i]) {
        continue;
      }
      used[i] = true;
      const cur: Seed = {
        ...activeSeeds[i]!,
        ids: [...activeSeeds[i]!.ids],
        reasons: [...activeSeeds[i]!.reasons],
        expansionNotes: [...activeSeeds[i]!.expansionNotes],
      };
      let changed = true;
      while (changed) {
        changed = false;
        for (let j = 0; j < activeSeeds.length; j += 1) {
          if (used[j]) {
            continue;
          }
          const other = activeSeeds[j]!;
          if (bboxesCloseOrOverlap(cur.bbox, other.bbox, 0.015, 0.015)) {
            used[j] = true;
            cur.bbox = unionBBox(cur.bbox, other.bbox);
            if (!cur.originalBbox && other.originalBbox) {
              cur.originalBbox = other.originalBbox;
            } else if (cur.originalBbox && other.originalBbox) {
              cur.originalBbox = unionBBox(cur.originalBbox, other.originalBbox);
            }
            cur.expansionNotes.push(...other.expansionNotes);
            cur.ids.push(...other.ids);
            cur.reasons.push(...other.reasons);
            if (cur.kind !== other.kind) {
              if (cur.kind === "table" || other.kind === "table") {
                cur.kind = "table";
              } else if (cur.kind === "equation-candidate" || other.kind === "equation-candidate") {
                cur.kind = "equation-candidate";
              } else if (cur.kind === "uncertain") {
                cur.kind = other.kind;
              } else if (other.kind !== "uncertain") {
                cur.kind = "mixed-visual";
              }
            }
            changed = true;
          }
        }
      }
      mergedActive.push(cur);
    }

    const proposedRegions: ProposedVisualRegion[] = [];
    let rCounter = 0;

    // Enforce bounded proposed region count per page
    const exceededRegionBudget = mergedActive.length > limits.maxProposedVisualRegionsPerPage;
    const boundedActive = exceededRegionBudget
      ? mergedActive.slice(0, limits.maxProposedVisualRegionsPerPage)
      : mergedActive;

    for (const seed of boundedActive) {
      let regionBBox = seed.bbox;
      let nearbyCaption: string | undefined;

      const includesVector =
        seed.kind === "vector-graphic" || seed.kind === "mixed-visual" || seed.kind === "table";
      for (const tb of locatedText) {
        const textTrim = tb.text.trim();
        if (!textTrim) {
          continue;
        }
        const overlap = bboxOverlapRatioOfFirst(tb.bounds, seed.bbox);
        if (overlap >= 0.25 && textTrim.length <= 80) {
          regionBBox = unionBBox(regionBBox, tb.bounds);
        } else if (
          includesVector &&
          textTrim.length <= 55 &&
          (overlap >= 0.04 ||
            (combineRegions && bboxesCloseOrOverlap(tb.bounds, seed.bbox, 0.08, 0.08)))
        ) {
          // Labels at the ends of leader lines often sit just outside the detected graphic.
          regionBBox = unionBBox(regionBBox, tb.bounds);
        } else if (
          textTrim.length <= 8 &&
          bboxesCloseOrOverlap(tb.bounds, seed.bbox, 0.025, 0.012)
        ) {
          regionBBox = unionBBox(regionBBox, tb.bounds);
        }
      }

      for (const tb of locatedText) {
        const textTrim = tb.text.trim();
        if (!textTrim || textTrim.length > 200 || !CAPTION_REGEX.test(textTrim)) {
          continue;
        }
        const hOverlap = horizontalOverlapFraction(tb.bounds, regionBBox);
        const distBelow = tb.bounds.y0 - regionBBox.y1;
        const distAbove = regionBBox.y0 - tb.bounds.y1;
        const verticallyAdjacent =
          hOverlap >= 0.2 &&
          ((distBelow >= -0.01 && distBelow <= 0.055) || (distAbove >= -0.01 && distAbove <= 0.05));
        const besideOrOverlapping = bboxesCloseOrOverlap(tb.bounds, regionBBox, 0.12, 0.045);
        if (verticallyAdjacent || besideOrOverlapping) {
          regionBBox = unionBBox(regionBBox, tb.bounds);
          nearbyCaption = textTrim;
          seed.reasons.push(`Attached nearby caption: "${textTrim.slice(0, 60)}"`);
          break;
        }
      }

      const detectedBbox = seed.originalBbox ?? seed.bbox;
      regionBBox = expandBBox(regionBBox, 0.01, 0.008);
      const bboxExpanded =
        Math.abs(regionBBox.x0 - detectedBbox.x0) > 1e-6 ||
        Math.abs(regionBBox.y0 - detectedBbox.y0) > 1e-6 ||
        Math.abs(regionBBox.x1 - detectedBbox.x1) > 1e-6 ||
        Math.abs(regionBBox.y1 - detectedBbox.y1) > 1e-6;

      rCounter += 1;
      proposedRegions.push({
        id: `p${String(pageNum).padStart(2, "0")}-r${String(rCounter).padStart(2, "0")}-${seed.kind}`,
        kind: seed.kind,
        bbox: regionBBox,
        ...(bboxExpanded ? { originalBbox: detectedBbox } : {}),
        ...(seed.expansionNotes.length > 0 ? { expansionNotes: seed.expansionNotes } : {}),
        includedForVision: true,
        isDecorative: false,
        reasons: seed.reasons,
        sourceCandidateIds: seed.ids,
        ...(nearbyCaption ? { nearbyCaption } : {}),
      });
    }

    for (const deco of decoSeeds) {
      rCounter += 1;
      proposedRegions.push({
        id: `p${String(pageNum).padStart(2, "0")}-r${String(rCounter).padStart(2, "0")}-decorative`,
        kind: "decorative",
        bbox: deco.bbox,
        includedForVision: false,
        isDecorative: true,
        reasons: deco.reasons,
        sourceCandidateIds: deco.ids,
      });
    }

    const activeRegions = proposedRegions.filter((r) => r.includedForVision);
    const totalActiveRegionArea = activeRegions.reduce((acc, r) => acc + bboxArea(r.bbox), 0);

    const severeTextCorruption =
      textQuality.corruptedCharCount >= 8 ||
      textQuality.corruptedRatio >= 0.03 ||
      (combineRegions &&
        hasMaterialTextLoss(textQuality.corruptedCharCount, textQuality.nonWsChars));
    const heavyFragmentedMath =
      textQuality.mathSymbolCount >= 12 && textQuality.fragmentedShortBlocks >= 25;

    let pageRouting: PageVisualRouting;
    let escalationCause: PageVisualDetectionOutput["escalationCause"];

    if (exceededRegionBudget) {
      pageRouting = "native-plus-full-page";
      escalationCause = "processing-limit";
      const note = `Visual candidate count (${mergedActive.length}) exceeded the per-page region limit (${limits.maxProposedVisualRegionsPerPage}); escalated to page-level unresolved visual.`;
      routingReasons.push(note);
      limitations.push(note);
    } else if (severeTextCorruption) {
      pageRouting = "native-plus-full-page";
      escalationCause = "unreadable-text";
      routingReasons.push(
        `Detected corrupted/PUA glyphs in native text (${textQuality.corruptedCharCount} chars, ${(textQuality.corruptedRatio * 100).toFixed(1)}%).`,
      );
      limitations.push(
        "Native text contains replacement or Private Use Area characters indicating missing or broken font Unicode mappings.",
      );
    } else if (page.input.invisibleText) {
      pageRouting = "native-plus-full-page";
      escalationCause = "visual-processing-disabled";
      routingReasons.push("Invisible PDF text needs a visual reading of the page.");
    } else if (hasFullPageImage) {
      pageRouting = "native-plus-full-page";
      escalationCause = "visual-processing-disabled";
      routingReasons.push(
        `Page combines native text (${textQuality.nonWsChars} chars) with full-page raster image coverage.`,
      );
    } else if (totalActiveRegionArea >= 0.68 || (combineRegions && activeRegions.length > 1)) {
      pageRouting = "native-plus-full-page";
      escalationCause = "visual-processing-disabled";
      routingReasons.push(
        `Visual regions cover ${(totalActiveRegionArea * 100).toFixed(1)}% of page across ${activeRegions.length} region(s); reporting page-level unresolved visual.`,
      );
    } else if (heavyFragmentedMath && activeRegions.length === 0) {
      pageRouting = "native-plus-full-page";
      escalationCause = "visual-processing-disabled";
      routingReasons.push(
        `High density of mathematical symbols (${textQuality.mathSymbolCount}) with fragmented short text runs (${textQuality.fragmentedShortBlocks} short blocks).`,
      );
      limitations.push(
        "Native text extraction flattens 2D mathematical layout (fractions, limits, matrices, exponents).",
      );
    } else if (activeRegions.length > 0) {
      pageRouting = "native-plus-regions";
      escalationCause = "visual-processing-disabled";
      const kinds = [...new Set(activeRegions.map((r) => r.kind))].join(", ");
      routingReasons.push(
        `Native text (${textQuality.nonWsChars} chars) alongside ${activeRegions.length} meaningful visual region(s) [${kinds}].`,
      );
    } else if (
      textQuality.nonWsChars === 0 &&
      nonDecorativeImages.length === 0 &&
      nonDecorativeVectors.length === 0
    ) {
      pageRouting = "full-page-vision";
      escalationCause = "visual-processing-disabled";
      routingReasons.push(
        "Zero native text extracted while faint non-white visual pixels were detected on the page.",
      );
    } else {
      pageRouting = "native-only";
      escalationCause = "none";
      routingReasons.push(
        `Clean native text (${textQuality.nonWsChars} chars) with zero unresolved visual regions${decoSeeds.length > 0 ? ` (${decoSeeds.length} confirmed repeated decorative element(s) suppressed)` : ""}.`,
      );
    }

    return {
      pageNumber: pageNum,
      embeddedImageCandidates: page.images,
      vectorDrawingCandidates: page.vectorCandidates,
      tableCandidates: page.tableCandidates,
      proposedVisualRegions: proposedRegions,
      pageRouting,
      hasFullPageRaster: hasFullPageImage,
      routingReasons,
      limitations,
      escalationCause,
    };
  });
}
