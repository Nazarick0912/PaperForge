import { randomUUID } from "node:crypto";
import { NO_READING_NEEDED_PREFIX } from "../source-markers.js";
import type { CollectOfficeImage } from "./visual-staging.js";
import {
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceChartObservationSchema,
  SourceDocumentSchema,
  SourcePptxProvenanceSchema,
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
  OFFICE_RELATIONSHIPS_NAMESPACE,
  PRESENTATION_NAMESPACE,
  buildPartRelsPath,
  discoverOoxmlMainDocument,
  getAttrByLocalName,
  getDirectChildElements,
  getElementsByLocalName,
  getOoxmlContentType,
  getPackageEntry,
  hasXmlSpacePreserve,
  inspectEmbeddedImageBytes,
  isOfficeImageDecorative,
  isOfficeRelationshipType,
  isOoxmlElement,
  openBoundedOoxmlPackage,
  parseOoxmlRelationships,
  parseSafeXml,
  type BoundedOoxmlPackage,
  type OoxmlRelationship,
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
  readonly collectImage?: CollectOfficeImage;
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
const DRAWING_NAMESPACE = "http://schemas.openxmlformats.org/drawingml/2006/main";
const CHART_NAMESPACE = "http://schemas.openxmlformats.org/drawingml/2006/chart";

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

function readDrawingTableCell(cell: XmlElement): Pick<RawOfficeTableCell, "text" | "unreadable"> {
  const bodies = getDirectChildElements(cell, "txBody").filter(
    (body) => body.namespaceURI === DRAWING_NAMESPACE,
  );
  let unreadable =
    bodies.length > 1 ||
    getDirectChildElements(cell).some(
      (el) =>
        el.namespaceURI !== DRAWING_NAMESPACE ||
        !["txBody", "tcPr", "extLst"].includes(el.localName ?? ""),
    );
  const paragraphs: string[] = [];
  for (const block of getDirectChildElements(bodies[0] ?? null)) {
    if (block.namespaceURI !== DRAWING_NAMESPACE) {
      unreadable = true;
      continue;
    }
    if (block.localName !== "p") {
      unreadable ||= !["bodyPr", "lstStyle"].includes(block.localName ?? "");
      continue;
    }
    const runs: string[] = [];
    let preserveSpace = false;
    for (const run of getDirectChildElements(block)) {
      if (run.namespaceURI !== DRAWING_NAMESPACE) {
        unreadable = true;
      } else if (run.localName === "r" || run.localName === "fld") {
        const texts = getDirectChildElements(run, "t").filter(
          (el) => el.namespaceURI === DRAWING_NAMESPACE,
        );
        unreadable ||=
          texts.length > 1 ||
          getDirectChildElements(run).some(
            (el) =>
              el.namespaceURI !== DRAWING_NAMESPACE ||
              !["rPr", "pPr", "t"].includes(el.localName ?? ""),
          );
        if (texts[0]) {
          runs.push(texts[0].textContent ?? "");
          preserveSpace ||= hasXmlSpacePreserve(texts[0]);
        }
      } else if (run.localName === "br" || run.localName === "tab") {
        runs.push(run.localName === "br" ? "\n" : "\t");
      } else {
        unreadable ||= !["pPr", "endParaRPr"].includes(run.localName ?? "");
      }
    }
    const text = runs.join("");
    paragraphs.push(preserveSpace || text.trim() ? text : "");
  }
  return {
    text: paragraphs.some((line) => line.length > 0) ? paragraphs.join("\n") : "",
    unreadable,
  };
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
      const content = readDrawingTableCell(tc);

      if (isHMerge && coveredByGridSpan > 0) {
        coveredByGridSpan -= 1;
        if (content.text.length > 0 || content.unreadable) {
          mergeWarnings.push(
            `Content inside horizontally merged continuation cell at row ${r + 1}, col ${c + 1} could not be placed separately.`,
          );
        }
        continue;
      }

      if (colSpan > 1) {
        coveredByGridSpan = colSpan - 1;
      }

      cells.push({
        colSpan,
        explicitRowSpan: rowSpan,
        verticalMerge: isVMerge ? "continue" : "none",
        horizontalContinue: isHMerge && !isVMerge,
        ...content,
      });
    }

    rows.push({
      isExplicitHeader: explicitFirstRowHeader && r === 0,
      cells,
    });
  }

  return { rows, mergeWarnings };
}

const CACHED_CHART_TYPES = new Map<string, SourceChartType>([
  ["barChart", "bar"],
  ["bar3DChart", "bar"],
  ["lineChart", "line"],
  ["line3DChart", "line"],
  ["pieChart", "pie"],
  ["pie3DChart", "pie"],
  ["doughnutChart", "pie"],
  ["areaChart", "area"],
  ["area3DChart", "area"],
]);
const NATIVE_CHART_CACHE_LIMITATION =
  "Values are native PowerPoint chart cache observations. They were not verified against the embedded workbook.";

function chartChildren(parent: XmlElement | null, name?: string): XmlElement[] {
  return getDirectChildElements(parent, name).filter((el) => el.namespaceURI === CHART_NAMESPACE);
}

interface IndexedChartCache {
  readonly points: ReadonlyMap<number, string>;
  readonly incomplete: boolean;
}

function readIndexedChartCache(
  parent: XmlElement | null,
  allowedKinds: ReadonlySet<string>,
): IndexedChartCache | undefined {
  const [source, extra] = chartChildren(parent);
  if (!source || extra || !allowedKinds.has(source.localName ?? "")) {
    return undefined;
  }
  const type = source.localName?.slice(0, 3);
  const caches = source.localName?.endsWith("Ref")
    ? chartChildren(source, type + "Cache")
    : [source];
  if (caches.length !== 1) {
    return undefined;
  }

  const cache = caches[0]!;
  const counts = chartChildren(cache, "ptCount");
  const countAttr = counts[0]?.getAttribute("val");
  const count = countAttr && /^\d+$/.test(countAttr) ? Number(countAttr) : undefined;
  if (counts.length > 1 || (counts.length === 1 && !Number.isSafeInteger(count))) {
    return undefined;
  }

  const points = new Map<number, string>();
  const indexes = new Set<number>();
  for (const point of chartChildren(cache, "pt")) {
    const [value, extraValue] = chartChildren(point, "v");
    const idx = point.getAttribute("idx");
    const index = idx && /^\d+$/.test(idx) ? Number(idx) : NaN;
    if (
      !Number.isSafeInteger(index) ||
      (count !== undefined && index >= count) ||
      indexes.has(index) ||
      !value ||
      extraValue
    ) {
      return undefined;
    }
    indexes.add(index);
    const text = value.textContent?.trim();
    if (text) {
      points.set(index, text);
    }
  }

  let lastIndex = -1;
  for (const index of indexes) lastIndex = Math.max(lastIndex, index);
  return { points, incomplete: points.size !== (count ?? lastIndex + 1) };
}

function readChartSeriesName(series: XmlElement): string | undefined {
  const [tx, extraTx] = chartChildren(series, "tx");
  if (!tx || extraTx) return undefined;
  const [source, extraSource] = chartChildren(tx);
  if (extraSource) return undefined;
  if (source?.localName === "v") return source.textContent?.trim() || undefined;
  const cache = readIndexedChartCache(tx, new Set(["strRef"]));
  return cache?.points.size === 1 && !cache.incomplete ? cache.points.get(0) : undefined;
}

function parseNativePptxChart(
  pkg: BoundedOoxmlPackage,
  chartPartPath: string,
  maxXmlBytes: number,
): { readonly chart: SourceChartObservation; readonly losses: readonly string[] } | undefined {
  const entry = getPackageEntry(pkg, chartPartPath);
  if (!entry) return undefined;
  let root: XmlElement | null;
  try {
    root = parseSafeXml(entry.buffer, entry.path, maxXmlBytes).documentElement;
  } catch (error) {
    if (error instanceof OoxmlSecurityError && error.code === "XML_MALFORMED") return undefined;
    throw error;
  }
  if (!isOoxmlElement(root, CHART_NAMESPACE, "chartSpace")) return undefined;
  const chartRoot = chartChildren(root, "chart")[0];
  const titleEl = chartChildren(chartRoot ?? null, "title")[0];
  const title = getElementsByLocalName(titleEl ?? null, "t")
    .filter((el) => el.namespaceURI === DRAWING_NAMESPACE)
    .map((el) => (el.textContent ?? "").trim())
    .filter(Boolean)
    .join(" ");
  const plotArea = chartChildren(chartRoot ?? null, "plotArea")[0];
  const plots = chartChildren(plotArea ?? null).filter((el) => el.localName?.endsWith("Chart"));
  const plot = plots[0];
  const chartType = plot && CACHED_CHART_TYPES.get(plot.localName ?? "");
  if (!plot || plots.length !== 1 || !chartType) return undefined;

  const series = chartChildren(plot, "ser");
  const labels = series.map(readChartSeriesName);
  const labelCounts = new Map<string, number>();
  for (const label of labels) {
    if (label !== undefined) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  const categories = new Set<string>();
  const observedValues: SourceChartDataPoint[] = [];
  const losses: string[] = [];
  const categoryKinds = new Set(["strRef", "strLit", "numRef", "numLit"]);
  const valueKinds = new Set(["numRef", "numLit"]);
  for (const [index, ser] of series.entries()) {
    const label = labels[index];
    const [category, extraCategory] = chartChildren(ser, "cat");
    const [value, extraValue] = chartChildren(ser, "val");
    const cats = readIndexedChartCache(category ?? null, categoryKinds);
    const vals = readIndexedChartCache(value ?? null, valueKinds);
    if (extraCategory || extraValue || !cats || !vals) {
      losses.push(
        `Chart series ${index + 1} uses an unsupported, missing, or ambiguous indexed cache.`,
      );
      continue;
    }

    let incomplete = cats.incomplete || vals.incomplete || cats.points.size !== vals.points.size;
    const ambiguousSeries =
      series.length > 1 && (label === undefined || labelCounts.get(label) !== 1);
    for (const pointIndex of [...cats.points.keys()].sort((left, right) => left - right)) {
      const categoryLabel = cats.points.get(pointIndex)!;
      const valueText = vals.points.get(pointIndex);
      categories.add(categoryLabel);
      if (
        valueText === undefined ||
        !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(valueText)
      ) {
        incomplete = true;
      } else if (!ambiguousSeries) {
        observedValues.push({
          precision: "exact",
          category: categoryLabel,
          ...(label !== undefined ? { series: label } : {}),
          valueText,
        });
      }
    }
    if (incomplete || cats.points.size === 0) {
      losses.push(
        `Chart series ${index + 1} has missing or unusable cached category or numerical points; only matching usable indexes were recovered.`,
      );
    }
    if (ambiguousSeries) {
      losses.push(
        `Chart series ${index + 1} has no distinct cached series label; its values were omitted to avoid ambiguous attribution.`,
      );
    }
  }
  if (series.length === 0) losses.push("Chart has no usable cached series.");
  const parsed = SourceChartObservationSchema.safeParse({
    chartType,
    ...(title ? { title } : {}),
    ...(categories.size > 0 ? { categories: [...categories] } : {}),
    ...(labelCounts.size > 0 ? { seriesLabels: [...labelCounts.keys()] } : {}),
    observedValues,
  });
  return parsed.success ? { chart: parsed.data, losses } : undefined;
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

const SLIDE_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
const NOTES_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.presentationml.notesslide+xml";

function readPresentationShapePart(
  pkg: BoundedOoxmlPackage,
  relationship: OoxmlRelationship,
  kind: "slide" | "notesSlide",
  slideNumber: number,
  maxXmlBytes: number,
): { readonly path: string; readonly root: XmlElement; readonly shapeTree: XmlElement } | string {
  const label = kind === "slide" ? `Slide ${slideNumber}` : `Notes for slide ${slideNumber}`;
  if (!isOfficeRelationshipType(relationship.type, kind)) {
    return `${label} has an unsupported relationship type (${relationship.id}).`;
  }
  if (relationship.targetMode !== "Internal" || !relationship.resolvedPartPath) {
    return `${label} relationship (${relationship.id}) does not resolve to an internal part.`;
  }
  const entry = getPackageEntry(pkg, relationship.resolvedPartPath);
  if (!entry) {
    return `${label} part "${relationship.resolvedPartPath}" is missing from the PPTX package.`;
  }
  const contentType = getOoxmlContentType(pkg.contentTypes, entry.path);
  const expectedType = kind === "slide" ? SLIDE_CONTENT_TYPE : NOTES_CONTENT_TYPE;
  if (
    contentType &&
    contentType !== expectedType &&
    contentType !== "application/xml" &&
    contentType !== "text/xml"
  ) {
    return `${label} part "${entry.path}" has an unexpected content type.`;
  }

  let root: XmlElement | null;
  try {
    root = parseSafeXml(entry.buffer, entry.path, maxXmlBytes).documentElement;
  } catch (error) {
    if (error instanceof OoxmlSecurityError && error.code === "XML_MALFORMED") {
      return `${label} part "${entry.path}" contains unreadable XML.`;
    }
    throw error;
  }
  const rootName = kind === "slide" ? "sld" : "notes";
  if (!root || !isOoxmlElement(root, PRESENTATION_NAMESPACE, rootName)) {
    return `${label} part "${entry.path}" does not have a supported PresentationML <p:${rootName}> root.`;
  }
  const commonSlideData = getDirectChildElements(root, "cSld").filter(
    (el) => el.namespaceURI === PRESENTATION_NAMESPACE,
  );
  const shapeTrees = getDirectChildElements(commonSlideData[0] ?? null, "spTree").filter(
    (el) => el.namespaceURI === PRESENTATION_NAMESPACE,
  );
  if (commonSlideData.length !== 1 || shapeTrees.length !== 1) {
    return `${label} part "${entry.path}" has no unambiguous PresentationML shape tree.`;
  }
  if (
    !SourcePptxProvenanceSchema.safeParse({
      kind: "pptx",
      section: kind === "slide" ? "slide" : "speaker-notes",
      granularity: "slide",
      slideNumber,
      sourcePart: entry.path,
    }).success
  ) {
    return `${label} part "${entry.path}" conflicts with its declared part kind.`;
  }
  return { path: entry.path, root, shapeTree: shapeTrees[0]! };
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
    if (!isOoxmlElement(presRoot, PRESENTATION_NAMESPACE, "presentation")) {
      throw new OoxmlSecurityError(
        "UNSUPPORTED_FILE_TYPE",
        `Expected PresentationML <p:presentation> root in "${mainEntry.path}", found {${presRoot.namespaceURI}}<${presRootLocal}>. Unsupported PresentationML variant.`,
      );
    }

    const presRels = parseOoxmlRelationships(
      pkg,
      mainEntry.path,
      buildPartRelsPath(mainEntry.path),
      cfg.maxXmlBytes,
      packageWarnings,
    );

    const sldSzEl = getDirectChildElements(presRoot, "sldSz").find(
      (el) => el.namespaceURI === PRESENTATION_NAMESPACE,
    );
    const slideWidthEmu = sldSzEl ? Number(getAttrByLocalName(sldSzEl, "cx")) || null : null;
    const slideHeightEmu = sldSzEl ? Number(getAttrByLocalName(sldSzEl, "cy")) || null : null;

    const sldIdLstEl = getDirectChildElements(presRoot, "sldIdLst").find(
      (el) => el.namespaceURI === PRESENTATION_NAMESPACE,
    );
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
      readonly embeddedImage?: {
        readonly bytes: Buffer;
        readonly mimeType: "image/png" | "image/jpeg";
      };
    }): void => {
      const id = randomUUID();
      if (params.embeddedImage) options.collectImage?.(id, params.embeddedImage);
      const warningIndex = addWarning(params.warningCode, params.explanation, params.slideNumber);
      unresolvedVisuals.push({
        id,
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
      const rId =
        sldIdEl.namespaceURI === PRESENTATION_NAMESPACE
          ? (sldIdEl.getAttributeNS(OFFICE_RELATIONSHIPS_NAMESPACE, "id") ?? "")
          : "";
      const rel = rId ? presRels.get(rId) : undefined;

      if (!rel) {
        addWarning(
          "UNREADABLE_CONTENT",
          `Slide ${slideNumber} relationship "${rId || "(missing)"}" is missing, invalid, or external and was skipped.`,
          slideNumber,
        );
        continue;
      }

      const slidePart = readPresentationShapePart(pkg, rel, "slide", slideNumber, cfg.maxXmlBytes);
      if (typeof slidePart === "string") {
        addWarning("UNREADABLE_CONTENT", slidePart, slideNumber);
        continue;
      }

      const { path: slidePartPath, root: slideRoot, shapeTree: spTree } = slidePart;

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
        slidePartPath,
        buildPartRelsPath(slidePartPath),
        cfg.maxXmlBytes,
        slideRelWarnings,
      );
      for (const msg of slideRelWarnings) {
        addWarning("OTHER_LIMITATION", msg, slideNumber);
      }

      let connectorCount = 0;
      let shapeCounter = 0;

      const inspectShapeTree = (
        container: XmlElement,
        currentTransform: PptxCoordTransform,
      ): void => {
        for (const node of getDirectChildElements(container)) {
          checkCancelled();
          if (node.namespaceURI !== PRESENTATION_NAMESPACE) continue;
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
              slidePartPath: slidePartPath,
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

            const alternateText = options.collectImage ? cNvPr?.getAttribute("descr") : undefined;
            const withAltText = (message: string): string => {
              if (!alternateText?.trim()) return message;
              recordExtractedBudget(alternateText.length);
              return message + ' Source alternate text: "' + alternateText + '".';
            };

            const blip = getElementsByLocalName(node, "blip")[0];
            const rEmbed = options.collectImage
              ? blip?.getAttributeNS(OFFICE_RELATIONSHIPS_NAMESPACE, "embed")
              : getAttrByLocalName(blip ?? null, "embed");
            const rLink = options.collectImage
              ? blip?.getAttributeNS(OFFICE_RELATIONSHIPS_NAMESPACE, "link")
              : getAttrByLocalName(blip ?? null, "link");
            const imgRid = rEmbed || rLink;
            if (!imgRid) {
              continue;
            }

            const imgRel = slideRels.get(imgRid);
            const picProvenance = buildShapeProvenance({
              slideNumber,
              slidePartPath: slidePartPath,
              shapeId,
              shapeName,
              bounds: bbox,
              relationshipId: imgRid,
            });

            if (!imgRel || imgRel.targetMode === "External" || rLink) {
              addUnresolved({
                reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
                warningCode: "OMITTED_VISUAL_CONTENT",
                explanation: withAltText(
                  `Slide ${slideNumber} (${shapeName}): external or linked image relationship (${imgRid}) was blocked and never fetched.`,
                ),
                provenance: picProvenance,
                slideNumber,
              });
              continue;
            }

            if (options.collectImage && !isOfficeRelationshipType(imgRel.type, "image")) {
              addUnresolved({
                reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
                warningCode: "OMITTED_VISUAL_CONTENT",
                explanation: withAltText(
                  "The picture relationship is not a supported image relationship.",
                ),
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
                explanation: withAltText(
                  `Slide ${slideNumber} (${shapeName}): embedded media part "${imgRel.resolvedPartPath ?? imgRel.target}" (${imgRid}) is missing from the PPTX package.`,
                ),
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
              isOfficeImageDecorative(node)
            ) {
              continue;
            }

            if (inspected.exceedsByteLimit || inspected.exceedsPixelLimit) {
              addUnresolved({
                reasonCode: "PROCESSING_LIMIT_EXCEEDED",
                warningCode: "OMITTED_VISUAL_CONTENT",
                explanation: withAltText(
                  `Slide ${slideNumber} (${shapeName}): embedded image "${mediaEntry.path}" exceeds PaperForge image limits (10 MiB / 16 MP) and was skipped.`,
                ),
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
                explanation: withAltText(
                  `Slide ${slideNumber} (${shapeName}): embedded media "${mediaEntry.path}" (${inspected.mimeType}) has an unsupported format or unverifiable dimensions. Export this PPTX to PDF for visual recovery.`,
                ),
                provenance: picProvenance,
                slideNumber,
                limitations: inspected.warnings,
              });
              continue;
            }

            const supportedPreparation =
              inspected.mimeType === "image/png" || inspected.mimeType === "image/jpeg";
            const placeholder = getElementsByLocalName(node, "ph")[0];
            const titleOnly =
              !options.collectImage &&
              (slideNumber === 1 || slideNumber === sldIdEls.length) &&
              placeholder?.namespaceURI === PRESENTATION_NAMESPACE &&
              ["title", "ctrTitle"].includes(placeholder.getAttribute("type") ?? "");
            const dimSuffix =
              inspected.widthPx !== null && inspected.heightPx !== null
                ? ` (${inspected.mimeType}, ${inspected.widthPx}x${inspected.heightPx}px)`
                : ` (${inspected.mimeType})`;
            addUnresolved({
              reasonCode: titleOnly
                ? "OTHER_LIMITATION"
                : options.collectImage && !supportedPreparation
                  ? "UNSUPPORTED_MEDIA_FORMAT"
                  : "VISUAL_PROCESSING_DISABLED",
              warningCode: titleOnly ? "OTHER_LIMITATION" : "OMITTED_VISUAL_CONTENT",
              explanation: titleOnly
                ? NO_READING_NEEDED_PREFIX + " This picture fills a slide title placeholder."
                : withAltText(
                    options.collectImage
                      ? `Slide ${slideNumber} (${shapeName}): embedded visual "${mediaEntry.path}"${dimSuffix} remains unresolved.${supportedPreparation ? "" : " Office preparation supports embedded PNG and JPEG."}`
                      : `Slide ${slideNumber} (${shapeName}): embedded visual "${mediaEntry.path}"${dimSuffix} was not recovered during native-only PPTX extraction; export to PDF if visual extraction is required.`,
                  ),
              provenance: picProvenance,
              slideNumber,
              ...(options.collectImage && supportedPreparation
                ? { embeddedImage: { bytes: mediaEntry.buffer, mimeType: inspected.mimeType } }
                : {}),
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
                slidePartPath: slidePartPath,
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
              const grid = getDirectChildElements(tblEl, "tblGrid")[0];
              const mapped = mapOfficeTableToSourceTable({
                rows: rawRows,
                gridColumnCount: getDirectChildElements(grid ?? null, "gridCol").length,
              });
              const tableProvenance = buildShapeProvenance({
                slideNumber,
                slidePartPath: slidePartPath,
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
            const chartRefEl = getElementsByLocalName(node, "chart").find(
              (el) => el.namespaceURI === CHART_NAMESPACE,
            );
            if (chartRefEl) {
              const chartRid = chartRefEl.getAttributeNS(OFFICE_RELATIONSHIPS_NAMESPACE, "id");
              const chartRel = chartRid ? slideRels.get(chartRid) : undefined;
              const chartProvenance = buildShapeProvenance({
                slideNumber,
                slidePartPath: slidePartPath,
                shapeId,
                shapeName,
                bounds: bbox,
                ...(chartRid ? { relationshipId: chartRid } : {}),
              });

              if (
                chartRid &&
                chartRel &&
                isOfficeRelationshipType(chartRel.type, "chart") &&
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
                    chart: parsedChart.chart,
                    limitations: [NATIVE_CHART_CACHE_LIMITATION],
                    ...(parsedChart.losses.length > 0
                      ? {
                          extractionLosses: parsedChart.losses.map((explanation) => ({
                            reason: "unreadable-content" as const,
                            explanation,
                            warningIndex: addWarning(
                              "UNREADABLE_CONTENT",
                              explanation,
                              slideNumber,
                            ),
                          })),
                        }
                      : {}),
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
                explanation: `Slide ${slideNumber} (${shapeName}): native chart cache or its relationship is missing, unsupported, or unusable; export this PPTX to PDF for visual recovery.`,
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
                  slidePartPath: slidePartPath,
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
                  slidePartPath: slidePartPath,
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
            sourcePart: slidePartPath,
          },
          slideNumber,
        });
      }

      // Only a typed, internal notes relationship may contribute auxiliary content.
      const notesRelationships = [...slideRels.values()].filter((item) => {
        const partPath = item.resolvedPartPath ?? item.target;
        return (
          isOfficeRelationshipType(item.type, "notesSlide") ||
          getOoxmlContentType(pkg.contentTypes, partPath) === NOTES_CONTENT_TYPE ||
          /(?:^|\/)notesSlides\//i.test(partPath)
        );
      });
      const typedNotes = notesRelationships.filter((item) =>
        isOfficeRelationshipType(item.type, "notesSlide"),
      );
      for (const item of notesRelationships) {
        if (!isOfficeRelationshipType(item.type, "notesSlide")) {
          addWarning(
            "UNREADABLE_CONTENT",
            `Notes for slide ${slideNumber} have an unsupported relationship type (${item.id}).`,
            slideNumber,
          );
        }
      }
      if (typedNotes.length > 1) {
        addWarning(
          "UNREADABLE_CONTENT",
          `Notes for slide ${slideNumber} have ambiguous multiple notes relationships.`,
          slideNumber,
        );
      }
      if (typedNotes.length === 1) {
        const notes = readPresentationShapePart(
          pkg,
          typedNotes[0]!,
          "notesSlide",
          slideNumber,
          cfg.maxXmlBytes,
        );
        if (typeof notes === "string") {
          addWarning("UNREADABLE_CONTENT", notes, slideNumber);
          continue;
        }
        const noteChunks: string[] = [];
        for (const nsp of getElementsByLocalName(notes.shapeTree, "sp").filter(
          (el) => el.namespaceURI === PRESENTATION_NAMESPACE,
        )) {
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
              sourcePart: notes.path,
            },
          });
        }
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
