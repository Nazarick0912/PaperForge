import { randomUUID } from "node:crypto";
import {
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceChartObservationSchema,
  SourceDocumentSchema,
  projectSourceSegmentText,
  type ExtractionWarning,
  type ExtractionWarningCode,
  type SourceAuxiliaryContent,
  type SourceChartDataPoint,
  type SourceChartObservation,
  type SourceChartType,
  type SourceDocument,
  type SourceEvidenceExtractionLoss,
  type SourceNormalizedBoundingBox,
  type SourcePptxProvenance,
  type SourceSegment,
  type SourceSegmentEvidence,
  type UnresolvedSourceVisual,
  type UnresolvedSourceVisualReasonCode,
} from "@paperforge/shared";
import type { Element as XmlElement } from "@xmldom/xmldom";
import {
  resolveNativeOfficeLimits,
  type NativeOfficeExtractionLimitOverrides,
  type NativeOfficeExtractionLimits,
} from "./limits.js";
import {
  OoxmlSecurityError,
  buildPartRelsPath,
  discoverOoxmlMainDocument,
  getAttrByLocalName,
  getDirectChildElements,
  getElementsByLocalName,
  getPackageEntry,
  inspectEmbeddedImageBytes,
  openBoundedOoxmlPackage,
  parseOoxmlRelationships,
  parseSafeXml,
  type BoundedOoxmlPackage,
} from "./ooxml-security.js";
import {
  mapOfficeTableToSourceTable,
  type RawOfficeTableCell,
  type RawOfficeTableRow,
} from "./table-mapper.js";

export interface NativePptxExtractInput {
  readonly fileName: string;
  readonly content: Uint8Array;
}

export interface NativePptxExtractOptions {
  readonly limits?: NativeOfficeExtractionLimitOverrides;
  readonly signal?: AbortSignal;
}

type PptxCoordTransform =
  | {
      readonly kind: "affine";
      readonly scaleX: number;
      readonly scaleY: number;
      readonly offsetX: number;
      readonly offsetY: number;
    }
  | {
      readonly kind: "unsupported";
      readonly reason: string;
    };

const IDENTITY_PPTX_TRANSFORM: PptxCoordTransform = {
  kind: "affine",
  scaleX: 1,
  scaleY: 1,
  offsetX: 0,
  offsetY: 0,
};

const NOTES_EXCLUDED_PLACEHOLDERS = new Set(["sldnum", "hdr", "ftr", "dt", "sldimg"]);

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(4))));
}

function getXfrmElement(containerEl: XmlElement): XmlElement | undefined {
  const spPr =
    getDirectChildElements(containerEl, "spPr")[0] ??
    getDirectChildElements(containerEl, "grpSpPr")[0];
  return (
    getDirectChildElements(spPr ?? null, "xfrm")[0] ??
    getDirectChildElements(containerEl, "xfrm")[0]
  );
}

function detectUnsupportedXfrmFlags(xfrm: XmlElement): string | null {
  const rawRot = getAttrByLocalName(xfrm, "rot");
  const rot = rawRot !== null ? Number(rawRot) : 0;
  const flipH = getAttrByLocalName(xfrm, "flipH");
  const flipV = getAttrByLocalName(xfrm, "flipV");
  const isRotated = Number.isFinite(rot) && Math.abs(rot % (360 * 60_000)) > 0;
  const isFlipH = flipH === "1" || flipH?.toLowerCase() === "true";
  const isFlipV = flipV === "1" || flipV?.toLowerCase() === "true";
  if (!isRotated && !isFlipH && !isFlipV) {
    return null;
  }
  const flags: string[] = [];
  if (isRotated) flags.push(`rot=${rot}`);
  if (isFlipH) flags.push("flipH=1");
  if (isFlipV) flags.push("flipV=1");
  return flags.join(", ");
}

/**
 * Composes an ECMA-376 `<p:grpSp>` child-space transform (`off`/`ext` + `chOff`/`chExt`) onto its
 * parent transform. Rotated, flipped, or degenerate (`chExt <= 0`) groups return an unsupported
 * sentinel so callers conservatively omit `bounds` and fall back to structural-element provenance.
 */
function composeGroupTransform(
  grpNode: XmlElement,
  parentTransform: PptxCoordTransform,
  onFallbackNote: (message: string) => void,
  slideNumber: number,
  groupName: string,
): PptxCoordTransform {
  if (parentTransform.kind === "unsupported") {
    return parentTransform;
  }
  const xfrm = getXfrmElement(grpNode);
  if (!xfrm) {
    return parentTransform;
  }
  const unsupportedFlags = detectUnsupportedXfrmFlags(xfrm);
  if (unsupportedFlags) {
    const reason = `Slide ${slideNumber} grouped shape "${groupName}" uses non-axis-aligned transform (${unsupportedFlags}); child coordinates were omitted in favor of shape-level provenance.`;
    onFallbackNote(reason);
    return { kind: "unsupported", reason };
  }
  const off = getDirectChildElements(xfrm, "off")[0];
  const ext = getDirectChildElements(xfrm, "ext")[0];
  if (!off || !ext) {
    return parentTransform;
  }
  const gx = Number(getAttrByLocalName(off, "x"));
  const gy = Number(getAttrByLocalName(off, "y"));
  const gcx = Number(getAttrByLocalName(ext, "cx"));
  const gcy = Number(getAttrByLocalName(ext, "cy"));
  if (![gx, gy, gcx, gcy].every(Number.isFinite) || gcx <= 0 || gcy <= 0) {
    const reason = `Slide ${slideNumber} grouped shape "${groupName}" has invalid group extents; child coordinates were omitted.`;
    onFallbackNote(reason);
    return { kind: "unsupported", reason };
  }

  const chOff = getDirectChildElements(xfrm, "chOff")[0];
  const chExt = getDirectChildElements(xfrm, "chExt")[0];
  if (!chOff && !chExt) {
    return parentTransform;
  }
  if (!chOff || !chExt) {
    const reason = `Slide ${slideNumber} grouped shape "${groupName}" declares partial child-space transform; child coordinates were omitted.`;
    onFallbackNote(reason);
    return { kind: "unsupported", reason };
  }
  const chx = Number(getAttrByLocalName(chOff, "x"));
  const chy = Number(getAttrByLocalName(chOff, "y"));
  const chcx = Number(getAttrByLocalName(chExt, "cx"));
  const chcy = Number(getAttrByLocalName(chExt, "cy"));
  if (![chx, chy, chcx, chcy].every(Number.isFinite) || chcx <= 0 || chcy <= 0) {
    const reason = `Slide ${slideNumber} grouped shape "${groupName}" has non-positive child extents; child coordinates were omitted.`;
    onFallbackNote(reason);
    return { kind: "unsupported", reason };
  }

  const localScaleX = gcx / chcx;
  const localScaleY = gcy / chcy;
  const localOffsetX = gx - chx * localScaleX;
  const localOffsetY = gy - chy * localScaleY;

  return {
    kind: "affine",
    scaleX: parentTransform.scaleX * localScaleX,
    scaleY: parentTransform.scaleY * localScaleY,
    offsetX: parentTransform.offsetX + parentTransform.scaleX * localOffsetX,
    offsetY: parentTransform.offsetY + parentTransform.scaleY * localOffsetY,
  };
}

function extractNormalizedXfrm(
  containerEl: XmlElement,
  slideW: number | null,
  slideH: number | null,
  parentTransform: PptxCoordTransform,
): SourceNormalizedBoundingBox | null {
  if (!slideW || !slideH || slideW <= 0 || slideH <= 0) {
    return null;
  }
  if (parentTransform.kind === "unsupported") {
    return null;
  }
  const xfrm = getXfrmElement(containerEl);
  if (!xfrm) {
    return null;
  }
  if (detectUnsupportedXfrmFlags(xfrm) !== null) {
    return null;
  }
  const off = getDirectChildElements(xfrm, "off")[0];
  const ext = getDirectChildElements(xfrm, "ext")[0];
  if (!off || !ext) {
    return null;
  }
  const x = Number(getAttrByLocalName(off, "x"));
  const y = Number(getAttrByLocalName(off, "y"));
  const cx = Number(getAttrByLocalName(ext, "cx"));
  const cy = Number(getAttrByLocalName(ext, "cy"));
  if (![x, y, cx, cy].every(Number.isFinite) || cx <= 0 || cy <= 0) {
    return null;
  }

  const slideX = x * parentTransform.scaleX + parentTransform.offsetX;
  const slideY = y * parentTransform.scaleY + parentTransform.offsetY;
  const slideCx = cx * parentTransform.scaleX;
  const slideCy = cy * parentTransform.scaleY;
  if (![slideX, slideY, slideCx, slideCy].every(Number.isFinite) || slideCx <= 0 || slideCy <= 0) {
    return null;
  }

  const x0 = clamp01(slideX / slideW);
  const y0 = clamp01(slideY / slideH);
  const x1 = clamp01((slideX + slideCx) / slideW);
  const y1 = clamp01((slideY + slideCy) / slideH);
  if (!(x0 < x1) || !(y0 < y1)) {
    return null;
  }
  return { x0, y0, x1, y1 };
}

function formatAutoNumMarker(autoNumType: string, count: number): string {
  const lower = autoNumType.toLowerCase();
  if (lower.startsWith("alphalc")) {
    const code = ((count - 1) % 26) + 97;
    return `${String.fromCharCode(code)}.`;
  }
  if (lower.startsWith("alphauc")) {
    const code = ((count - 1) % 26) + 65;
    return `${String.fromCharCode(code)}.`;
  }
  return `${count}.`;
}

/**
 * Extracts text paragraphs and DrawingML list markers (`<a:buAutoNum>`, `<a:buChar>`) from a
 * `<p:txBody>` / `<a:txBody>` container.
 */
function extractDrawingText(
  txBodyEl: XmlElement | undefined,
  options: { readonly collapseSpaces?: boolean; readonly includeListMarkers?: boolean } = {},
): string {
  if (!txBodyEl) {
    return "";
  }
  const collapseSpaces = options.collapseSpaces !== false;
  const includeListMarkers = options.includeListMarkers !== false;
  const lines: string[] = [];
  const autoCounters = new Map<string, number>();

  for (const p of getDirectChildElements(txBodyEl, "p")) {
    const pieces: string[] = [];
    for (const child of getDirectChildElements(p)) {
      const ln = child.localName || child.nodeName.split(":").pop();
      if (ln === "r" || ln === "fld") {
        const tEl = getDirectChildElements(child, "t")[0];
        if (tEl && tEl.textContent) {
          pieces.push(tEl.textContent);
        }
      } else if (ln === "br") {
        pieces.push("\n");
      } else if (ln === "tab") {
        pieces.push("\t");
      }
    }

    const raw = pieces.join("");
    const line = collapseSpaces ? raw.replace(/[ \t]+/g, " ").trim() : raw.trim();
    if (line.length === 0) {
      continue;
    }

    if (includeListMarkers) {
      const pPr = getDirectChildElements(p, "pPr")[0];
      const hasBuNone = getDirectChildElements(pPr ?? null, "buNone").length > 0;
      if (!hasBuNone && pPr) {
        const lvl = getAttrByLocalName(pPr, "lvl") ?? "0";
        const buAutoNum = getDirectChildElements(pPr, "buAutoNum")[0];
        const buChar = getDirectChildElements(pPr, "buChar")[0];

        if (buAutoNum) {
          const autoType = getAttrByLocalName(buAutoNum, "type") ?? "arabicPeriod";
          const startAtRaw = Number(getAttrByLocalName(buAutoNum, "startAt") ?? "1");
          const startAt = Number.isInteger(startAtRaw) && startAtRaw > 0 ? startAtRaw : 1;
          const key = `${lvl}:${autoType}`;
          const nextCount = autoCounters.has(key) ? autoCounters.get(key)! + 1 : startAt;
          autoCounters.set(key, nextCount);
          const marker = formatAutoNumMarker(autoType, nextCount);
          lines.push(line.startsWith(marker) ? line : `${marker} ${line}`);
          continue;
        }
        if (buChar) {
          const charVal = (getAttrByLocalName(buChar, "char") ?? "•").trim();
          const marker = charVal.length === 1 && /[-*•◦▪‣]/.test(charVal) ? charVal : "•";
          lines.push(line.startsWith(marker) ? line : `${marker} ${line}`);
          continue;
        }
      }
    }

    lines.push(line);
  }

  return lines.join("\n").trim();
}

/**
 * Parses a DrawingML `<a:tbl>` element into `RawOfficeTableRow[]` compatible with the shared
 * `mapOfficeTableToSourceTable()` builder.
 *
 * DrawingML merge semantics differ from WordprocessingML:
 * - PowerPoint emits an `<a:tc hMerge="1">` placeholder in the SAME `<a:tr>` for every column
 *   covered by a preceding `gridSpan > 1` origin cell. Those covered horizontal placeholders are
 *   consumed without double-advancing the column cursor, while unexpected text inside covered
 *   placeholders or orphaned `hMerge="1"` cells are explicitly surfaced as `layout-loss` warnings.
 * - Vertical merges declare `rowSpan > 1` on the origin `<a:tc>` and `vMerge="1"` on covered
 *   `<a:tc>` elements in subsequent rows, handled directly by `mapOfficeTableToSourceTable()`.
 */
function parseRawPptxTable(tblEl: XmlElement): {
  readonly rows: readonly RawOfficeTableRow[];
  readonly mergeWarnings: readonly string[];
} {
  const tblPr = getDirectChildElements(tblEl, "tblPr")[0];
  const firstRowAttr = getAttrByLocalName(tblPr ?? null, "firstRow");
  const explicitFirstRowHeader = firstRowAttr === "1" || firstRowAttr?.toLowerCase() === "true";

  const trEls = getDirectChildElements(tblEl, "tr");
  const rows: RawOfficeTableRow[] = [];
  const mergeWarnings: string[] = [];

  for (let r = 0; r < trEls.length; r += 1) {
    const tr = trEls[r]!;
    const tcEls = getDirectChildElements(tr, "tc");
    const cells: RawOfficeTableCell[] = [];
    let coveredByGridSpan = 0;

    for (let c = 0; c < tcEls.length; c += 1) {
      const tc = tcEls[c]!;
      const hMergeAttr = getAttrByLocalName(tc, "hMerge");
      const vMergeAttr = getAttrByLocalName(tc, "vMerge");
      const isHMerge = hMergeAttr === "1" || hMergeAttr?.toLowerCase() === "true";
      const isVMerge = vMergeAttr === "1" || vMergeAttr?.toLowerCase() === "true";
      const colSpan = Math.max(1, Number(getAttrByLocalName(tc, "gridSpan") ?? "1") || 1);
      const rowSpan = Math.max(1, Number(getAttrByLocalName(tc, "rowSpan") ?? "1") || 1);
      const text = extractDrawingText(getDirectChildElements(tc, "txBody")[0], {
        collapseSpaces: false,
        includeListMarkers: false,
      });

      if (isHMerge && coveredByGridSpan > 0) {
        coveredByGridSpan -= 1;
        if (text.trim().length > 0) {
          mergeWarnings.push(
            `Non-empty text inside horizontally merged continuation cell at row ${r + 1}, col ${c + 1} ("${text.trim()}") could not be placed separately.`,
          );
        }
        continue;
      }

      if (isHMerge && !isVMerge) {
        // Orphaned hMerge="1" without a preceding gridSpan on this row: keep cell explicitly and warn.
        mergeWarnings.push(
          `Orphaned horizontal-merge continuation cell at row ${r + 1}, col ${c + 1} was normalized as a standalone cell.`,
        );
      }

      if (colSpan > 1) {
        coveredByGridSpan = colSpan - 1;
      }

      cells.push({
        colSpan,
        explicitRowSpan: rowSpan,
        verticalMerge: isVMerge ? "continue" : "none",
        text,
      });
    }

    rows.push({
      isExplicitHeader: explicitFirstRowHeader && r === 0,
      cells,
    });
  }

  return { rows, mergeWarnings };
}

function mapOoxmlChartTagToSourceChartType(chartTag: string): SourceChartType {
  const lower = chartTag.toLowerCase();
  if (lower.includes("bar")) return "bar";
  if (lower.includes("line")) return "line";
  if (lower.includes("scatter")) return "scatter";
  if (lower.includes("pie") || lower.includes("doughnut")) return "pie";
  if (lower.includes("area")) return "area";
  return "other";
}

function parseNativePptxChart(
  pkg: BoundedOoxmlPackage,
  chartPartPath: string,
  maxXmlBytes: number,
): SourceChartObservation | null {
  const entry = getPackageEntry(pkg, chartPartPath);
  if (!entry) {
    return null;
  }
  const doc = parseSafeXml(entry.buffer, entry.path, maxXmlBytes);
  const root = doc.documentElement;
  if (!root) {
    return null;
  }

  const titleEl = getElementsByLocalName(root, "title")[0];
  const titleParts = titleEl
    ? getElementsByLocalName(titleEl, "t")
        .map((t) => (t.textContent ?? "").trim())
        .filter((s) => s.length > 0)
    : [];
  const title = titleParts.length > 0 ? titleParts.join(" ") : undefined;

  const plotArea = getElementsByLocalName(root, "plotArea")[0];
  let chartTag = "other";
  let chartEl: XmlElement | null = null;
  if (plotArea) {
    for (const ch of getDirectChildElements(plotArea)) {
      const ln = ch.localName || ch.nodeName.split(":").pop() || "";
      if (ln.endsWith("Chart")) {
        chartTag = ln;
        chartEl = ch;
        break;
      }
    }
  }
  if (!chartEl) {
    return null;
  }

  const seriesLabels: string[] = [];
  const categoriesSet: string[] = [];
  const seenCategories = new Set<string>();
  const observedValues: SourceChartDataPoint[] = [];

  for (const serEl of getDirectChildElements(chartEl, "ser")) {
    const txEl = getDirectChildElements(serEl, "tx")[0];
    const serName = txEl ? getElementsByLocalName(txEl, "v")[0]?.textContent?.trim() : undefined;
    const effectiveSeries =
      serName && serName.length > 0 ? serName : `Series ${seriesLabels.length + 1}`;
    seriesLabels.push(effectiveSeries);

    const catEl = getDirectChildElements(serEl, "cat")[0];
    const valEl = getDirectChildElements(serEl, "val")[0];
    const cats = catEl
      ? getElementsByLocalName(catEl, "v").map((v) => (v.textContent ?? "").trim())
      : [];
    const vals = valEl
      ? getElementsByLocalName(valEl, "v").map((v) => (v.textContent ?? "").trim())
      : [];

    for (const c of cats) {
      if (c.length > 0 && !seenCategories.has(c)) {
        seenCategories.add(c);
        categoriesSet.push(c);
      }
    }

    const pairCount = Math.min(cats.length, vals.length);
    for (let i = 0; i < pairCount; i += 1) {
      const category = cats[i]!;
      const valueText = vals[i]!;
      if (category.length === 0 || valueText.length === 0) {
        continue;
      }
      observedValues.push({
        precision: "exact",
        category,
        series: effectiveSeries,
        valueText,
      });
    }
  }

  const candidate: SourceChartObservation = {
    chartType: mapOoxmlChartTagToSourceChartType(chartTag),
    ...(title !== undefined ? { title } : {}),
    ...(categoriesSet.length > 0 ? { categories: categoriesSet } : {}),
    ...(seriesLabels.length > 0 ? { seriesLabels } : {}),
    observedValues,
  };

  const parsed = SourceChartObservationSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

function isExplicitlyDecorativePicture(picNode: XmlElement): boolean {
  for (const dec of getElementsByLocalName(picNode, "decorative")) {
    const val = getAttrByLocalName(dec, "val")?.toLowerCase();
    if (val === "1" || val === "true") {
      return true;
    }
  }
  return false;
}

function buildShapeProvenance(params: {
  readonly slideNumber: number;
  readonly slidePartPath: string;
  readonly shapeId: string;
  readonly shapeName?: string;
  readonly bounds: SourceNormalizedBoundingBox | null;
  readonly relationshipId?: string;
}): SourcePptxProvenance {
  if (params.bounds !== null) {
    return {
      kind: "pptx",
      slideNumber: params.slideNumber,
      section: "slide",
      granularity: "region",
      bounds: params.bounds,
      shapeId: params.shapeId,
      ...(params.shapeName ? { shapeName: params.shapeName } : {}),
      sourcePart: params.slidePartPath,
      ...(params.relationshipId ? { relationshipId: params.relationshipId } : {}),
    };
  }
  return {
    kind: "pptx",
    slideNumber: params.slideNumber,
    section: "slide",
    granularity: "structural-element",
    shapeId: params.shapeId,
    ...(params.shapeName ? { shapeName: params.shapeName } : {}),
    sourcePart: params.slidePartPath,
    ...(params.relationshipId ? { relationshipId: params.relationshipId } : {}),
  };
}

/**
 * Extracts a native PPTX presentation into a validated canonical `SourceDocument` with enriched
 * `ingestion` v1 metadata:
 * - Resolves slide order strictly through `<p:sldIdLst>` and `presentation.xml.rels` (never filenames).
 * - Excludes slide masters and slide layouts from ordinary instructional content.
 * - Traverses shapes in XML `<p:spTree>` order (authoring order; does not guarantee arbitrary visual
 *   reading order), recursively extracting grouped shapes with axis-aligned affine transform composition
 *   and conservative structural-element fallback for rotated/flipped/degenerate transforms.
 * - Isolates speaker notes as `auxiliaryContent` (`kind: "speaker-notes"`, excluded from `SourceContext`).
 * - Emits `unresolvedVisuals` (zero `visualAssets`) for embedded images (never suppressing purely by
 *   dimensions/repetition/position), SmartArt, OLE, unresolved charts, grouped layouts, and connectors.
 */
export function extractNativePptxDocument(
  input: NativePptxExtractInput,
  options: NativePptxExtractOptions = {},
): SourceDocument {
  const cfg: NativeOfficeExtractionLimits = resolveNativeOfficeLimits(options.limits);
  const checkCancelled = (): void => {
    if (options.signal?.aborted) {
      throw new OoxmlSecurityError("CANCELLED", "Native PPTX extraction was cancelled.");
    }
  };

  checkCancelled();
  const pkg = openBoundedOoxmlPackage(input.content, input.fileName, cfg, options.signal);

  try {
    const packageWarnings: string[] = [...pkg.warnings];
    const discovered = discoverOoxmlMainDocument(pkg, "pptx", cfg.maxXmlBytes, packageWarnings);

    const mainEntry = getPackageEntry(pkg, discovered.mainPartPath);
    if (!mainEntry) {
      throw new OoxmlSecurityError(
        "MISSING_REQUIRED_PART",
        `PPTX main presentation part "${discovered.mainPartPath}" is missing.`,
      );
    }

    const presXml = parseSafeXml(mainEntry.buffer, mainEntry.path, cfg.maxXmlBytes);
    const presRoot = presXml.documentElement;
    if (!presRoot) {
      throw new OoxmlSecurityError(
        "XML_MALFORMED",
        `PPTX presentation part "${mainEntry.path}" is missing a root element.`,
      );
    }
    const presRootLocal = presRoot.localName || presRoot.nodeName.split(":").pop();
    if (presRootLocal !== "presentation") {
      throw new OoxmlSecurityError(
        "UNSUPPORTED_FILE_TYPE",
        `Expected PresentationML <p:presentation> root in "${mainEntry.path}", found <${presRootLocal}>.`,
      );
    }

    const presRels = parseOoxmlRelationships(
      pkg,
      mainEntry.path,
      buildPartRelsPath(mainEntry.path),
      cfg.maxXmlBytes,
      packageWarnings,
    );

    const sldSzEl = getElementsByLocalName(presRoot, "sldSz")[0];
    const slideWidthEmu = sldSzEl ? Number(getAttrByLocalName(sldSzEl, "cx")) || null : null;
    const slideHeightEmu = sldSzEl ? Number(getAttrByLocalName(sldSzEl, "cy")) || null : null;

    const sldIdLstEl = getDirectChildElements(presRoot, "sldIdLst")[0];
    const sldIdEls = getDirectChildElements(sldIdLstEl ?? null, "sldId");

    if (sldIdEls.length > cfg.maxPptxSlides) {
      throw new OoxmlSecurityError(
        "EXTRACTION_LIMIT_EXCEEDED",
        `PPTX presentation has ${sldIdEls.length} slides, exceeding the ${cfg.maxPptxSlides}-slide limit.`,
      );
    }

    const warnings: ExtractionWarning[] = [];
    const segments: SourceSegment[] = [];
    const segmentEvidence: SourceSegmentEvidence[] = [];
    const auxiliaryContent: SourceAuxiliaryContent[] = [];
    const unresolvedVisuals: UnresolvedSourceVisual[] = [];

    let totalExtractedCharacters = 0;
    let totalExtractedBlocks = 0;

    const recordExtractedBudget = (textLength: number): void => {
      totalExtractedBlocks += 1;
      totalExtractedCharacters += textLength;
      if (totalExtractedBlocks > cfg.maxExtractedBlocks) {
        throw new OoxmlSecurityError(
          "EXTRACTION_LIMIT_EXCEEDED",
          `Extracted content exceeds the ${cfg.maxExtractedBlocks}-block limit.`,
        );
      }
      if (totalExtractedCharacters > cfg.maxExtractedCharacters) {
        throw new OoxmlSecurityError(
          "EXTRACTION_LIMIT_EXCEEDED",
          `Extracted content exceeds the ${cfg.maxExtractedCharacters}-character limit.`,
        );
      }
    };

    const addWarning = (
      code: ExtractionWarningCode,
      message: string,
      slideNumber?: number,
    ): number => {
      const idx = warnings.length;
      warnings.push({
        code,
        message,
        ...(slideNumber !== undefined
          ? { locator: { kind: "pptx-slide" as const, slideNumber } }
          : {}),
      });
      return idx;
    };

    for (const msg of packageWarnings) {
      addWarning("OTHER_LIMITATION", msg);
    }

    if (discovered.isMacroEnabledContentType || discovered.activeContentParts.length > 0) {
      const partList =
        discovered.activeContentParts.length > 0
          ? ` (${discovered.activeContentParts.join(", ")})`
          : "";
      addWarning(
        "OTHER_LIMITATION",
        `Macro-enabled or active content detected in PPTX package${partList}; active content was skipped and never executed.`,
      );
    }

    const addUnresolved = (params: {
      readonly reasonCode: UnresolvedSourceVisualReasonCode;
      readonly warningCode: ExtractionWarningCode;
      readonly explanation: string;
      readonly provenance: SourcePptxProvenance;
      readonly slideNumber: number;
      readonly limitations?: readonly string[];
    }): void => {
      const warningIndex = addWarning(params.warningCode, params.explanation, params.slideNumber);
      unresolvedVisuals.push({
        id: randomUUID(),
        reasonCode: params.reasonCode,
        explanation: params.explanation,
        provenance: params.provenance,
        ...(params.limitations !== undefined && params.limitations.length > 0
          ? { limitations: [...params.limitations] }
          : {}),
        warningIndex,
      });
    };

    for (let idx = 0; idx < sldIdEls.length; idx += 1) {
      checkCancelled();
      const slideNumber = idx + 1;
      const sldIdEl = sldIdEls[idx]!;
      const rId = getAttrByLocalName(sldIdEl, "id", true) ?? "";
      const rel = rId ? presRels.get(rId) : undefined;

      if (!rel || rel.targetMode === "External" || !rel.resolvedPartPath) {
        addWarning(
          "OTHER_LIMITATION",
          `Slide ${slideNumber} relationship "${rId || "(missing)"}" is missing, invalid, or external and was skipped.`,
          slideNumber,
        );
        continue;
      }

      const slideEntry = getPackageEntry(pkg, rel.resolvedPartPath);
      if (!slideEntry) {
        addWarning(
          "UNREADABLE_CONTENT",
          `Slide ${slideNumber} part "${rel.resolvedPartPath}" is missing from the PPTX package.`,
          slideNumber,
        );
        continue;
      }

      const slideXml = parseSafeXml(slideEntry.buffer, slideEntry.path, cfg.maxXmlBytes);
      const slideRoot = slideXml.documentElement;
      if (!slideRoot) {
        addWarning(
          "UNREADABLE_CONTENT",
          `Slide ${slideNumber} XML part "${slideEntry.path}" has no root element.`,
          slideNumber,
        );
        continue;
      }

      const showAttr = getAttrByLocalName(slideRoot, "show")?.toLowerCase();
      if (showAttr === "0" || showAttr === "false") {
        addWarning(
          "OTHER_LIMITATION",
          `Slide ${slideNumber} is marked hidden (show="0") in presentation XML; its authored content was extracted in presentation order.`,
          slideNumber,
        );
      }

      const slideRelWarnings: string[] = [];
      const slideRels = parseOoxmlRelationships(
        pkg,
        slideEntry.path,
        buildPartRelsPath(slideEntry.path),
        cfg.maxXmlBytes,
        slideRelWarnings,
      );
      for (const msg of slideRelWarnings) {
        addWarning("OTHER_LIMITATION", msg, slideNumber);
      }

      const spTree = getElementsByLocalName(slideRoot, "spTree")[0];
      let connectorCount = 0;
      let shapeCounter = 0;

      const inspectShapeTree = (
        container: XmlElement | undefined,
        currentTransform: PptxCoordTransform,
      ): void => {
        if (!container) {
          return;
        }
        for (const node of getDirectChildElements(container)) {
          checkCancelled();
          const ln = node.localName || node.nodeName.split(":").pop();

          if (ln === "sp") {
            shapeCounter += 1;
            const cNvPr = getElementsByLocalName(node, "cNvPr")[0];
            const shapeId = getAttrByLocalName(cNvPr ?? null, "id") ?? `sp-${shapeCounter}`;
            const shapeName = getAttrByLocalName(cNvPr ?? null, "name") ?? undefined;
            const text = extractDrawingText(getDirectChildElements(node, "txBody")[0], {
              collapseSpaces: true,
              includeListMarkers: true,
            });
            if (text.length === 0) {
              continue;
            }
            const bbox = extractNormalizedXfrm(
              node,
              slideWidthEmu,
              slideHeightEmu,
              currentTransform,
            );
            const provenance = buildShapeProvenance({
              slideNumber,
              slidePartPath: slideEntry.path,
              shapeId,
              shapeName,
              bounds: bbox,
            });

            recordExtractedBudget(text.length);
            const segId = randomUUID();
            segments.push({
              id: segId,
              text,
              locator: { kind: "pptx-slide", slideNumber },
            });
            segmentEvidence.push({
              segmentId: segId,
              kind: "text",
              origin: "native",
              provenance,
            });
            continue;
          }

          if (ln === "pic") {
            shapeCounter += 1;
            const cNvPr = getElementsByLocalName(node, "cNvPr")[0];
            const shapeId = getAttrByLocalName(cNvPr ?? null, "id") ?? `pic-${shapeCounter}`;
            const shapeName = getAttrByLocalName(cNvPr ?? null, "name") ?? `Picture ${shapeId}`;
            const bbox = extractNormalizedXfrm(
              node,
              slideWidthEmu,
              slideHeightEmu,
              currentTransform,
            );

            const blip = getElementsByLocalName(node, "blip")[0];
            const rEmbed = getAttrByLocalName(blip ?? null, "embed");
            const rLink = getAttrByLocalName(blip ?? null, "link");
            const imgRid = rEmbed || rLink;
            if (!imgRid) {
              continue;
            }

            const imgRel = slideRels.get(imgRid);
            const picProvenance = buildShapeProvenance({
              slideNumber,
              slidePartPath: slideEntry.path,
              shapeId,
              shapeName,
              bounds: bbox,
              relationshipId: imgRid,
            });

            if (!imgRel || imgRel.targetMode === "External" || rLink) {
              addUnresolved({
                reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
                warningCode: "OMITTED_VISUAL_CONTENT",
                explanation: `Slide ${slideNumber} (${shapeName}): external or linked image relationship (${imgRid}) was blocked and never fetched.`,
                provenance: picProvenance,
                slideNumber,
              });
              continue;
            }

            const mediaEntry = imgRel.resolvedPartPath
              ? getPackageEntry(pkg, imgRel.resolvedPartPath)
              : undefined;
            if (!mediaEntry) {
              addUnresolved({
                reasonCode: "UNREADABLE_SOURCE",
                warningCode: "UNREADABLE_CONTENT",
                explanation: `Slide ${slideNumber} (${shapeName}): embedded media part "${imgRel.resolvedPartPath ?? imgRel.target}" (${imgRid}) is missing from the PPTX package.`,
                provenance: picProvenance,
                slideNumber,
              });
              continue;
            }

            const inspected = inspectEmbeddedImageBytes(mediaEntry.buffer, mediaEntry.path, cfg);

            // Only skip if PowerPoint explicitly marked the picture decorative (`<adec:decorative val="1"/>`).
            if (
              !inspected.exceedsByteLimit &&
              !inspected.exceedsPixelLimit &&
              isExplicitlyDecorativePicture(node)
            ) {
              continue;
            }

            if (inspected.exceedsByteLimit || inspected.exceedsPixelLimit) {
              addUnresolved({
                reasonCode: "PROCESSING_LIMIT_EXCEEDED",
                warningCode: "OMITTED_VISUAL_CONTENT",
                explanation: `Slide ${slideNumber} (${shapeName}): embedded image "${mediaEntry.path}" exceeds PaperForge image limits (10 MiB / 16 MP) and was skipped.`,
                provenance: picProvenance,
                slideNumber,
                limitations: inspected.warnings,
              });
              continue;
            }

            if (!inspected.supportedRasterFormat) {
              addUnresolved({
                reasonCode: "UNSUPPORTED_MEDIA_FORMAT",
                warningCode: "OMITTED_VISUAL_CONTENT",
                explanation: `Slide ${slideNumber} (${shapeName}): embedded media "${mediaEntry.path}" (${inspected.mimeType}) is not a supported raster format; export this PPTX to PDF for visual recovery.`,
                provenance: picProvenance,
                slideNumber,
                limitations: inspected.warnings,
              });
              continue;
            }

            const dimSuffix =
              inspected.widthPx !== null && inspected.heightPx !== null
                ? ` (${inspected.mimeType}, ${inspected.widthPx}x${inspected.heightPx}px)`
                : ` (${inspected.mimeType})`;
            addUnresolved({
              reasonCode: "VISUAL_PROCESSING_DISABLED",
              warningCode: "OMITTED_VISUAL_CONTENT",
              explanation: `Slide ${slideNumber} (${shapeName}): embedded visual "${mediaEntry.path}"${dimSuffix} was not recovered during native-only PPTX extraction; export to PDF if visual extraction is required.`,
              provenance: picProvenance,
              slideNumber,
              limitations: inspected.warnings,
            });
            continue;
          }

          if (ln === "cxnSp") {
            connectorCount += 1;
            continue;
          }

          if (ln === "grpSp") {
            shapeCounter += 1;
            const cNvPr = getElementsByLocalName(node, "cNvPr")[0];
            const groupId = getAttrByLocalName(cNvPr ?? null, "id") ?? `grp-${shapeCounter}`;
            const groupName = getAttrByLocalName(cNvPr ?? null, "name") ?? `Group ${groupId}`;
            const groupBbox = extractNormalizedXfrm(
              node,
              slideWidthEmu,
              slideHeightEmu,
              currentTransform,
            );
            const fallbackNotes: string[] = [];
            const childTransform = composeGroupTransform(
              node,
              currentTransform,
              (note) => fallbackNotes.push(note),
              slideNumber,
              groupName,
            );

            const beforeSegCount = segments.length;
            inspectShapeTree(node, childTransform);
            const extractedChildSegments = segments.length - beforeSegCount;

            addUnresolved({
              reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
              warningCode: "OMITTED_VISUAL_CONTENT",
              explanation: `Slide ${slideNumber} grouped shape "${groupName}" (id=${groupId}): extracted ${extractedChildSegments} child text/table/chart element(s) natively, but composite visual layout requires PDF export.`,
              provenance: buildShapeProvenance({
                slideNumber,
                slidePartPath: slideEntry.path,
                shapeId: groupId,
                shapeName: groupName,
                bounds: groupBbox,
              }),
              slideNumber,
              limitations: fallbackNotes,
            });
            continue;
          }

          if (ln === "graphicFrame") {
            shapeCounter += 1;
            const cNvPr = getElementsByLocalName(node, "cNvPr")[0];
            const shapeId = getAttrByLocalName(cNvPr ?? null, "id") ?? `gf-${shapeCounter}`;
            const shapeName = getAttrByLocalName(cNvPr ?? null, "name") ?? `Graphic ${shapeId}`;
            const bbox = extractNormalizedXfrm(
              node,
              slideWidthEmu,
              slideHeightEmu,
              currentTransform,
            );

            // 1. Native table (<a:tbl>)
            const tblEl = getElementsByLocalName(node, "tbl")[0];
            if (tblEl) {
              const { rows: rawRows, mergeWarnings } = parseRawPptxTable(tblEl);
              const mapped = mapOfficeTableToSourceTable({ rows: rawRows });
              const tableProvenance = buildShapeProvenance({
                slideNumber,
                slidePartPath: slideEntry.path,
                shapeId,
                shapeName,
                bounds: bbox,
              });

              if (mapped.kind === "empty") {
                if (rawRows.length > 0) {
                  addWarning(
                    "OTHER_LIMITATION",
                    `Slide ${slideNumber} table "${shapeName}" contained no readable cell text and was skipped.`,
                    slideNumber,
                  );
                }
                continue;
              }

              if (mapped.kind === "unrepresentable") {
                const warningIndex = addWarning(
                  mapped.warningCode,
                  mapped.explanation,
                  slideNumber,
                );
                if (mapped.fallbackText !== undefined) {
                  recordExtractedBudget(mapped.fallbackText.length);
                  const segId = randomUUID();
                  segments.push({
                    id: segId,
                    text: mapped.fallbackText,
                    locator: { kind: "pptx-slide", slideNumber },
                  });
                  segmentEvidence.push({
                    segmentId: segId,
                    kind: "text",
                    origin: "native",
                    provenance: tableProvenance,
                    extractionLosses: [
                      {
                        reason: mapped.reason,
                        explanation: mapped.explanation,
                        warningIndex,
                      },
                    ],
                  });
                }
                continue;
              }

              const losses: SourceEvidenceExtractionLoss[] = [
                ...mapped.extractionLosses.map((loss) => ({
                  reason: loss.reason,
                  explanation: loss.explanation,
                  warningIndex: addWarning(loss.warningCode, loss.explanation, slideNumber),
                })),
                ...mergeWarnings.map((msg) => ({
                  reason: "layout-loss" as const,
                  explanation: msg,
                  warningIndex: addWarning("LAYOUT_UNCERTAIN", msg, slideNumber),
                })),
              ];

              const segId = randomUUID();
              const evidence: SourceSegmentEvidence = {
                segmentId: segId,
                kind: "table",
                origin: "native",
                provenance: tableProvenance,
                table: mapped.table,
                ...(mapped.limitations.length > 0 ? { limitations: [...mapped.limitations] } : {}),
                ...(losses.length > 0 ? { extractionLosses: losses } : {}),
              };
              const projected = projectSourceSegmentText(evidence);
              recordExtractedBudget(projected.length);
              segments.push({
                id: segId,
                text: projected,
                locator: { kind: "pptx-slide", slideNumber },
              });
              segmentEvidence.push(evidence);
              continue;
            }

            // 2. Native XML chart (<c:chart>)
            const chartRefEl = getElementsByLocalName(node, "chart")[0];
            if (chartRefEl) {
              const chartRid = getAttrByLocalName(chartRefEl, "id");
              const chartRel = chartRid ? slideRels.get(chartRid) : undefined;
              const chartProvenance = buildShapeProvenance({
                slideNumber,
                slidePartPath: slideEntry.path,
                shapeId,
                shapeName,
                bounds: bbox,
                ...(chartRid ? { relationshipId: chartRid } : {}),
              });

              if (
                chartRid &&
                chartRel &&
                chartRel.targetMode === "Internal" &&
                chartRel.resolvedPartPath
              ) {
                const parsedChart = parseNativePptxChart(
                  pkg,
                  chartRel.resolvedPartPath,
                  cfg.maxXmlBytes,
                );
                if (parsedChart) {
                  const segId = randomUUID();
                  const evidence: SourceSegmentEvidence = {
                    segmentId: segId,
                    kind: "chart",
                    origin: "native",
                    provenance: chartProvenance,
                    chart: parsedChart,
                  };
                  const projected = projectSourceSegmentText(evidence);
                  recordExtractedBudget(projected.length);
                  segments.push({
                    id: segId,
                    text: projected,
                    locator: { kind: "pptx-slide", slideNumber },
                  });
                  segmentEvidence.push(evidence);
                  continue;
                }
              }

              addUnresolved({
                reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
                warningCode: "OMITTED_VISUAL_CONTENT",
                explanation: `Slide ${slideNumber} (${shapeName}): native chart data could not be resolved from cached XML; export this PPTX to PDF for visual recovery.`,
                provenance: chartProvenance,
                slideNumber,
              });
              continue;
            }

            // 3. SmartArt (<dgm:relIds>)
            if (getElementsByLocalName(node, "relIds").length > 0) {
              addUnresolved({
                reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
                warningCode: "OMITTED_VISUAL_CONTENT",
                explanation: `Slide ${slideNumber} (${shapeName}): unsupported SmartArt diagram cannot be faithfully rendered natively; export this PPTX to PDF for visual recovery.`,
                provenance: buildShapeProvenance({
                  slideNumber,
                  slidePartPath: slideEntry.path,
                  shapeId,
                  shapeName,
                  bounds: bbox,
                }),
                slideNumber,
              });
              continue;
            }

            // 4. Embedded OLE object (<p:oleObj>) — never executed
            const oleObj = getElementsByLocalName(node, "oleObj")[0];
            if (oleObj) {
              const progId = getAttrByLocalName(oleObj, "progId") ?? "unknown-OLE";
              addUnresolved({
                reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
                warningCode: "OMITTED_VISUAL_CONTENT",
                explanation: `Slide ${slideNumber} (${shapeName}): unsupported embedded OLE object (progId="${progId}") was not executed; export this PPTX to PDF for visual recovery.`,
                provenance: buildShapeProvenance({
                  slideNumber,
                  slidePartPath: slideEntry.path,
                  shapeId,
                  shapeName,
                  bounds: bbox,
                }),
                slideNumber,
              });
            }
          }
        }
      };

      inspectShapeTree(spTree, IDENTITY_PPTX_TRANSFORM);

      if (connectorCount > 0) {
        addUnresolved({
          reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
          warningCode: "OMITTED_VISUAL_CONTENT",
          explanation: `Slide ${slideNumber} contains ${connectorCount} editable shape connector(s); shape texts were recovered natively, but visual diagram geometry requires PDF export.`,
          provenance: {
            kind: "pptx",
            slideNumber,
            section: "slide",
            granularity: "slide",
            sourcePart: slideEntry.path,
          },
          slideNumber,
        });
      }

      // Speaker notes strictly resolved through slide `.rels` and stored as auxiliaryContent
      for (const relItem of slideRels.values()) {
        if (
          relItem.targetMode !== "Internal" ||
          !relItem.resolvedPartPath ||
          !relItem.type.toLowerCase().includes("notesslide")
        ) {
          continue;
        }
        const notesEntry = getPackageEntry(pkg, relItem.resolvedPartPath);
        if (!notesEntry) {
          break;
        }
        const notesXml = parseSafeXml(notesEntry.buffer, notesEntry.path, cfg.maxXmlBytes);
        const notesRoot = notesXml.documentElement;
        if (!notesRoot) {
          break;
        }
        const noteSpTree = getElementsByLocalName(notesRoot, "spTree")[0];
        const noteChunks: string[] = [];
        for (const nsp of getElementsByLocalName(noteSpTree ?? null, "sp")) {
          const ph = getElementsByLocalName(nsp, "ph")[0];
          const phType = (getAttrByLocalName(ph ?? null, "type") ?? "").toLowerCase();
          if (NOTES_EXCLUDED_PLACEHOLDERS.has(phType)) {
            continue;
          }
          const txt = extractDrawingText(getDirectChildElements(nsp, "txBody")[0], {
            collapseSpaces: true,
            includeListMarkers: true,
          });
          if (txt.length > 0) {
            noteChunks.push(txt);
          }
        }
        const combinedNotes = noteChunks.join("\n").trim();
        if (combinedNotes.length > 0) {
          recordExtractedBudget(combinedNotes.length);
          auxiliaryContent.push({
            id: randomUUID(),
            kind: "speaker-notes",
            text: combinedNotes,
            origin: "native",
            provenance: {
              kind: "pptx",
              slideNumber,
              section: "speaker-notes",
              granularity: "slide",
              sourcePart: notesEntry.path,
            },
          });
        }
        break;
      }
    }

    let status: SourceDocument["status"];
    if (segments.length === 0) {
      status = "unusable";
      if (!warnings.some((w) => w.code === "NO_USABLE_TEXT")) {
        addWarning(
          "NO_USABLE_TEXT",
          "No usable slide text, tables, or charts were recovered from this PPTX presentation.",
        );
      }
    } else if (warnings.length === 0 && unresolvedVisuals.length === 0) {
      status = "ready";
    } else {
      status = "partial";
    }

    return SourceDocumentSchema.parse({
      id: randomUUID(),
      fileName: input.fileName,
      format: "pptx",
      status,
      segments,
      warnings,
      ingestion: {
        version: SOURCE_INGESTION_SCHEMA_VERSION,
        segmentEvidence,
        visualAssets: [],
        auxiliaryContent,
        unresolvedVisuals,
      },
    });
  } finally {
    pkg.entries.clear();
    pkg.lowerPathToActualPath.clear();
  }
}
