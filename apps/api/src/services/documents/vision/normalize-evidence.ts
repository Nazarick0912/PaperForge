import { randomUUID } from "node:crypto";
import {
  MAX_SOURCE_TABLE_COLUMNS,
  MAX_SOURCE_TABLE_GRID_SLOTS,
  MAX_SOURCE_TABLE_ROWS,
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceAiExtractionProvenanceSchema,
  SourceChartObservationSchema,
  SourceDocumentSchema,
  SourceEquationLatexSchema,
  SourceEquationSchema,
  SourceFigureObservationSchema,
  SourcePdfProvenanceSchema,
  SourceSegmentEvidenceSchema,
  SourceTableSchema,
  SourceVisualAssetSchema,
  projectSourceSegmentText,
  type ExtractionStatus,
  type ExtractionWarning,
  type ExtractionWarningCode,
  type SourceAiExtractionProvenance,
  type SourceChartAxis,
  type SourceChartDataPoint,
  type SourceChartObservation,
  type SourceChartType,
  type SourceDocument,
  type SourceEquation,
  type SourceEvidenceExtractionLoss,
  type SourceEvidenceUncertainty,
  type SourceFigureComponent,
  type SourceFigureObservation,
  type SourceFigureRelationship,
  type SourceNormalizedBoundingBox,
  type SourcePdfProvenance,
  type SourceSegment,
  type SourceSegmentEvidence,
  type SourceTable,
  type SourceTableCell,
  type SourceVisualAsset,
  type UnresolvedSourceVisual,
  type UnresolvedSourceVisualReasonCode,
} from "@paperforge/shared";
import { z } from "zod";
import { ServiceError } from "../../errors.js";
import {
  VisualExtractionPayloadV2Schema,
  type ChartObservationV2,
  type ExtractedTableV2,
  type MathematicalExpressionV2,
  type VisualExtractionPayloadV2,
} from "./response-v2.js";
import type { VisionExtractionProvenance } from "./types.js";

const UuidV4Schema = z.uuidv4();
const BOX_MATCH_EPSILON = 1e-4;
const MATH_OR_SYMBOL_PATTERN = /[=<>±×÷∑∫√≤≥≠≈∞α-ωΑ-Ω^_/%]/;

export type VisualNormalizationErrorCode =
  | "MOCK_EVIDENCE_PROHIBITED"
  | "IDENTITY_MISMATCH"
  | "ASSET_MISMATCH"
  | "PROVENANCE_MISMATCH"
  | "DUPLICATE_TARGET_RESULT"
  | "INVALID_NATIVE_DOCUMENT"
  | "INVALID_OBSERVATION_PAYLOAD"
  | "CANONICAL_DOCUMENT_INVALID";

export class VisualNormalizationError extends ServiceError {
  public readonly normalizationCode: VisualNormalizationErrorCode;

  constructor(
    normalizationCode: VisualNormalizationErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super("INVALID_OUTPUT", message, options);
    this.name = "VisualNormalizationError";
    this.normalizationCode = normalizationCode;
  }
}

export interface VerifiedVisualTargetDescriptor {
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly unresolvedVisualId: string;
  readonly regionId: string;
  readonly visualAsset: SourceVisualAsset;
  readonly expectedProvenance: SourcePdfProvenance;
}

export interface UnresolvedVisualTargetDescriptor {
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly unresolvedVisualId: string;
  readonly regionId?: string;
  readonly visualAsset?: SourceVisualAsset;
  readonly expectedProvenance: SourcePdfProvenance;
}

export type HybridVisualTargetResult =
  | {
      readonly kind: "observation";
      readonly target: VerifiedVisualTargetDescriptor;
      readonly observation: VisualExtractionPayloadV2;
      readonly provenance: VisionExtractionProvenance;
      /** Educational extraction/observation warnings only (never usage/billing/accounting warnings). */
      readonly extractionWarnings?: readonly string[];
    }
  | {
      readonly kind: "unresolved";
      readonly target: UnresolvedVisualTargetDescriptor;
      readonly reasonCode: UnresolvedSourceVisualReasonCode;
      readonly explanation: string;
      readonly limitations?: readonly string[];
    };

export interface NormalizeHybridPdfDocumentInput {
  /** Native-only SourceDocument with verified visualAssets attached (from B1 validator). */
  readonly nativeDocument: SourceDocument;
  /** Ingestion job identity for strict cross-validation against visual provenance. */
  readonly jobId: string;
  /** Processed/skipped/failed visual target outcomes to merge into the canonical document. */
  readonly targetResults: readonly HybridVisualTargetResult[];
}

export interface NormalizedHybridPdfDocumentResult {
  readonly document: SourceDocument;
  readonly resolvedUnresolvedIds: readonly string[];
  readonly retainedUnresolvedIds: readonly string[];
  readonly emittedAiSegmentIds: readonly string[];
  readonly suppressedDuplicateTextCount: number;
}

function normalizeUuid(id: string): string {
  return id.toLowerCase();
}

function mintDisjointUuid(usedIds: Set<string>): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = randomUUID();
    const key = normalizeUuid(candidate);
    if (!usedIds.has(key)) {
      usedIds.add(key);
      return candidate;
    }
  }
  throw new ServiceError("INTERNAL_ERROR", "Unable to generate a disjoint UUID v4 identity.");
}

function deduplicateNonEmptyStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeForComparison(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function boxesMatchWithinEpsilon(
  a: SourceNormalizedBoundingBox,
  b: SourceNormalizedBoundingBox,
): boolean {
  return (
    Math.abs(a.x0 - b.x0) <= BOX_MATCH_EPSILON &&
    Math.abs(a.y0 - b.y0) <= BOX_MATCH_EPSILON &&
    Math.abs(a.x1 - b.x1) <= BOX_MATCH_EPSILON &&
    Math.abs(a.y1 - b.y1) <= BOX_MATCH_EPSILON
  );
}

function pdfProvenanceMatches(a: SourcePdfProvenance, b: SourcePdfProvenance): boolean {
  if (a.pageNumber !== b.pageNumber || a.granularity !== b.granularity) {
    return false;
  }
  if (a.granularity === "page") {
    return true;
  }
  if ((a.regionId ?? undefined) !== (b.regionId ?? undefined)) {
    return false;
  }
  if (!a.bounds || !b.bounds) {
    return false;
  }
  return boxesMatchWithinEpsilon(a.bounds, b.bounds);
}

function visualAssetsMatch(expected: SourceVisualAsset, actual: SourceVisualAsset): boolean {
  if (
    normalizeUuid(expected.id) !== normalizeUuid(actual.id) ||
    expected.kind !== actual.kind ||
    expected.mimeType !== actual.mimeType ||
    expected.sha256.toLowerCase() !== actual.sha256.toLowerCase() ||
    expected.byteLength !== actual.byteLength ||
    expected.widthPx !== actual.widthPx ||
    expected.heightPx !== actual.heightPx
  ) {
    return false;
  }
  if (expected.provenance.kind !== "pdf" || actual.provenance.kind !== "pdf") {
    return false;
  }
  return pdfProvenanceMatches(expected.provenance, actual.provenance);
}

function isTokenBoundedMatch(haystack: string, needle: string): boolean {
  if (needle.length === 0 || haystack.length < needle.length) {
    return false;
  }
  let searchFrom = 0;
  while (searchFrom <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx === -1) {
      return false;
    }
    const beforeChar = idx === 0 ? " " : haystack[idx - 1]!;
    const afterIndex = idx + needle.length;
    const afterChar = afterIndex >= haystack.length ? " " : haystack[afterIndex]!;
    const leftBounded = !/[A-Za-z0-9]/.test(beforeChar);
    const rightBounded = !/[A-Za-z0-9]/.test(afterChar);
    if (leftBounded && rightBounded) {
      return true;
    }
    searchFrom = idx + 1;
  }
  return false;
}

interface NativePageTextEntry {
  readonly segmentId: string;
  readonly text: string;
  readonly provenance: SourcePdfProvenance;
}

const SAME_OCCURRENCE_MIN_IOU = 0.75;
const SAME_OCCURRENCE_MIN_NATIVE_CONTAINMENT = 0.85;
const SAME_OCCURRENCE_MIN_TARGET_CONTAINMENT = 0.75;

function boxArea(box: SourceNormalizedBoundingBox): number {
  const width = Math.max(0, box.x1 - box.x0);
  const height = Math.max(0, box.y1 - box.y0);
  return width * height;
}

function boxIntersectionArea(
  a: SourceNormalizedBoundingBox,
  b: SourceNormalizedBoundingBox,
): number {
  const width = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const height = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  return width * height;
}

/**
 * Determines whether two PDF provenance records establish the same spatial source occurrence.
 *
 * Conservative occurrence boundary (OBS-P044-014):
 * - Page-level provenance on either side never establishes spatial equivalence.
 * - Disjoint bounding boxes never establish spatial equivalence.
 * - Simple partial bounding-box overlap or a broad visual region encompassing a smaller native
 *   text block does not prove equivalence because `VisualExtractionPayloadV2.newlyRecoveredText`
 *   does not carry per-line bounding boxes.
 * - Only identical region provenance (`regionId` + epsilon-matching bounds) or tightly coincident
 *   mutual region bounds (`IoU >= 0.75`, native containment >= `0.85`, target containment >= `0.75`)
 *   qualifies as sufficient spatial proof of a common occurrence.
 */
function provesCommonPdfOccurrence(
  nativeProvenance: SourcePdfProvenance,
  targetProvenance: SourcePdfProvenance,
): boolean {
  if (
    nativeProvenance.pageNumber !== targetProvenance.pageNumber ||
    nativeProvenance.granularity !== "region" ||
    targetProvenance.granularity !== "region" ||
    nativeProvenance.bounds === undefined ||
    targetProvenance.bounds === undefined
  ) {
    return false;
  }

  const nativeBounds = nativeProvenance.bounds;
  const targetBounds = targetProvenance.bounds;

  if (
    nativeProvenance.regionId !== undefined &&
    targetProvenance.regionId !== undefined &&
    nativeProvenance.regionId === targetProvenance.regionId &&
    boxesMatchWithinEpsilon(nativeBounds, targetBounds)
  ) {
    return true;
  }

  const nativeArea = boxArea(nativeBounds);
  const targetArea = boxArea(targetBounds);
  if (nativeArea <= 0 || targetArea <= 0) {
    return false;
  }

  const intersectionArea = boxIntersectionArea(nativeBounds, targetBounds);
  if (intersectionArea <= 0) {
    return false;
  }

  const unionArea = nativeArea + targetArea - intersectionArea;
  if (unionArea <= 0) {
    return false;
  }

  const iou = intersectionArea / unionArea;
  const nativeContainment = intersectionArea / nativeArea;
  const targetContainment = intersectionArea / targetArea;

  return (
    iou >= SAME_OCCURRENCE_MIN_IOU &&
    nativeContainment >= SAME_OCCURRENCE_MIN_NATIVE_CONTAINMENT &&
    targetContainment >= SAME_OCCURRENCE_MIN_TARGET_CONTAINMENT
  );
}

/**
 * Context-aware conservative duplicate detector for `newlyRecoveredText` against same-page native
 * text (OBS-P044-014).
 *
 * - Same-page text equality alone is never sufficient; only native segments whose PDF region
 *   provenance proves the same spatial occurrence as `targetProvenance` are eligible.
 * - Disjoint regions, page-level provenance, and simple/ambiguous bounding-box overlaps always
 *   retain the recovered visual text.
 * - Never performs fuzzy or cross-page deduplication.
 * - Preserves short labels, mathematical symbols, distinct numerical values, units, and text with
 *   any case/digit/word difference from native content.
 * - Only suppresses a short text item if an entire coincident native text block or standalone line
 *   matches identically after whitespace normalization (and not for diagram/flowchart labels).
 * - Only suppresses longer prose (>= 24 chars and >= 4 words, free of math symbols) if it appears
 *   verbatim as a token-bounded substring of a spatially proven same-occurrence native text block.
 */
function isProvenSameOccurrenceNativeDuplicate(
  candidate: string,
  targetProvenance: SourcePdfProvenance,
  samePageNativeEntries: readonly NativePageTextEntry[],
  isDiagramOrFlowchart: boolean,
): boolean {
  const normCandidate = normalizeForComparison(candidate);
  if (normCandidate.length === 0 || samePageNativeEntries.length === 0) {
    return false;
  }
  if (targetProvenance.granularity !== "region" || targetProvenance.bounds === undefined) {
    return false;
  }

  const words = normCandidate.split(" ");
  const isShortOrSymbolic =
    normCandidate.length < 24 || words.length < 4 || MATH_OR_SYMBOL_PATTERN.test(normCandidate);

  for (const entry of samePageNativeEntries) {
    if (!provesCommonPdfOccurrence(entry.provenance, targetProvenance)) {
      continue;
    }

    const normBlock = normalizeForComparison(entry.text);
    if (normBlock === normCandidate) {
      return !isDiagramOrFlowchart || !isShortOrSymbolic;
    }

    if (isShortOrSymbolic) {
      if (!isDiagramOrFlowchart) {
        const lines = entry.text.split(/\r?\n/);
        for (const line of lines) {
          if (normalizeForComparison(line) === normCandidate) {
            return true;
          }
        }
      }
      continue;
    }

    if (isTokenBoundedMatch(normBlock, normCandidate)) {
      return true;
    }
  }

  return false;
}

function normalizeChartType(rawChartType: string): {
  readonly chartType: SourceChartType;
  readonly limitation?: string;
} {
  const trimmed = rawChartType.trim();
  const lowered = trimmed.toLowerCase().replace(/\s+/g, " ");
  switch (lowered) {
    case "bar":
    case "bar chart":
    case "bar graph":
    case "grouped bar":
    case "grouped bar chart":
    case "stacked bar":
    case "stacked bar chart":
    case "column":
    case "column chart":
      return lowered === "bar"
        ? { chartType: "bar" }
        : {
            chartType: "bar",
            limitation: `Provider chart type "${trimmed}" was normalized to canonical chart type "bar".`,
          };
    case "line":
    case "line chart":
    case "line graph":
      return { chartType: "line" };
    case "scatter":
    case "scatter plot":
    case "scatter chart":
      return { chartType: "scatter" };
    case "pie":
    case "pie chart":
      return { chartType: "pie" };
    case "area":
    case "area chart":
      return { chartType: "area" };
    case "histogram":
      return { chartType: "histogram" };
    case "box":
    case "box plot":
    case "boxplot":
    case "box-and-whisker":
      return { chartType: "box" };
    case "other":
      return { chartType: "other" };
    default:
      return {
        chartType: "other",
        limitation: `Provider chart type "${trimmed}" is not in the canonical chartType enum; recorded as "other".`,
      };
  }
}

interface PendingWarningRef {
  readonly kind: "existing" | "new";
  readonly existingIndex?: number;
  readonly warning?: ExtractionWarning;
}

interface PendingExtractionLoss {
  readonly reason: SourceEvidenceExtractionLoss["reason"];
  readonly explanation: string;
  readonly warningRef: PendingWarningRef;
}

interface PendingAiSegment {
  readonly pageNumber: number;
  readonly kind: SourceSegmentEvidence["kind"];
  readonly buildEvidence: (
    segmentId: string,
    resolveWarningIndex: (ref: PendingWarningRef) => number,
  ) => SourceSegmentEvidence;
}

interface NormalizedTableResult {
  readonly table?: SourceTable;
  readonly hasUnreadableCells: boolean;
  readonly unreadableCoords: readonly string[];
  readonly hasMissingCells: boolean;
  readonly missingCoords: readonly string[];
  readonly limitations: readonly string[];
  readonly structuredEchoStrings: readonly string[];
}

function normalizeExtractedTable(rawTable: ExtractedTableV2): NormalizedTableResult {
  const limitations: string[] = [];
  const structuredEchoStrings: string[] = [];

  const hasHeaders = rawTable.headers.length > 0;
  const maxRowWidth = rawTable.rows.reduce((max, row) => Math.max(max, row.length), 0);
  const columnCount = Math.max(rawTable.headers.length, maxRowWidth);
  const rowCount = (hasHeaders ? 1 : 0) + rawTable.rows.length;

  if (columnCount === 0 || rowCount === 0) {
    return {
      hasUnreadableCells: false,
      unreadableCoords: [],
      hasMissingCells: true,
      missingCoords: [],
      limitations: [
        "Provider returned an empty table without columns or rows; omitted from canonical table evidence.",
      ],
      structuredEchoStrings,
    };
  }

  if (
    rowCount > MAX_SOURCE_TABLE_ROWS ||
    columnCount > MAX_SOURCE_TABLE_COLUMNS ||
    rowCount * columnCount > MAX_SOURCE_TABLE_GRID_SLOTS
  ) {
    return {
      hasUnreadableCells: false,
      unreadableCoords: [],
      hasMissingCells: false,
      missingCoords: [],
      limitations: [
        `Table dimensions (${rowCount}x${columnCount}) exceed canonical SourceTable contract limits (${MAX_SOURCE_TABLE_ROWS} rows, ${MAX_SOURCE_TABLE_COLUMNS} columns, ${MAX_SOURCE_TABLE_GRID_SLOTS} grid slots).`,
      ],
      structuredEchoStrings,
    };
  }

  const cells: SourceTableCell[] = [];
  const unreadableCoords: string[] = [];
  const missingCoords: string[] = [];
  let readableTextCells = 0;

  if (hasHeaders) {
    const headerTokens: string[] = [];
    for (let colIndex = 0; colIndex < columnCount; colIndex += 1) {
      const column = colIndex + 1;
      if (colIndex < rawTable.headers.length) {
        const rawHeader = rawTable.headers[colIndex]!;
        if (rawHeader.trim().length > 0) {
          readableTextCells += 1;
          headerTokens.push(normalizeForComparison(rawHeader));
          cells.push({
            row: 1,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "header",
            content: { state: "text", text: rawHeader },
          });
        } else {
          cells.push({
            row: 1,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "header",
            content: { state: "empty" },
          });
        }
      } else {
        missingCoords.push(`r1c${column}`);
        cells.push({
          row: 1,
          column,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "empty" },
        });
      }
    }
    if (headerTokens.length >= 2) {
      structuredEchoStrings.push(headerTokens.join(" "));
    }
  }

  const dataRowOffset = hasHeaders ? 2 : 1;
  for (let rowIndex = 0; rowIndex < rawTable.rows.length; rowIndex += 1) {
    const row = rawTable.rows[rowIndex]!;
    const canonicalRow = dataRowOffset + rowIndex;
    const rowTextTokens: string[] = [];

    for (let colIndex = 0; colIndex < columnCount; colIndex += 1) {
      const column = colIndex + 1;
      const coord = `r${canonicalRow}c${column}`;

      if (colIndex >= row.length) {
        missingCoords.push(coord);
        cells.push({
          row: canonicalRow,
          column,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "empty" },
        });
        continue;
      }

      const rawCell = row[colIndex]!;
      switch (rawCell.status) {
        case "present":
          if (rawCell.displayText.trim().length > 0) {
            readableTextCells += 1;
            rowTextTokens.push(normalizeForComparison(rawCell.displayText));
            cells.push({
              row: canonicalRow,
              column,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: rawCell.displayText },
            });
          } else {
            missingCoords.push(coord);
            limitations.push(
              `Cell ${coord} was marked "present" with blank displayText; treated as missing rather than intentionally blank.`,
            );
            cells.push({
              row: canonicalRow,
              column,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "empty" },
            });
          }
          break;
        case "blank":
          cells.push({
            row: canonicalRow,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "empty" },
          });
          break;
        case "missing":
          missingCoords.push(coord);
          cells.push({
            row: canonicalRow,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "empty" },
          });
          break;
        case "unreadable":
          unreadableCoords.push(coord);
          cells.push({
            row: canonicalRow,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "unreadable" },
          });
          break;
      }
    }

    if (rowTextTokens.length >= 2) {
      structuredEchoStrings.push(rowTextTokens.join(" "));
    }
  }

  if (missingCoords.length > 0) {
    limitations.push(
      `Missing table cell(s) at ${missingCoords.join(", ")} are represented as empty grid slots because the canonical table cell schema does not define a separate "missing" state; do not treat these cells as intentionally blank.`,
    );
  }
  if (unreadableCoords.length > 0) {
    limitations.push(
      `Unreadable table cell(s) detected at ${unreadableCoords.join(", ")}; visual recovery could not verify their content.`,
    );
  }

  if (readableTextCells === 0) {
    limitations.push(
      "Table contained no readable text cells and could not be emitted as canonical SourceTable evidence.",
    );
    return {
      hasUnreadableCells: unreadableCoords.length > 0,
      unreadableCoords,
      hasMissingCells: missingCoords.length > 0,
      missingCoords,
      limitations,
      structuredEchoStrings: [],
    };
  }

  const caption =
    rawTable.caption !== null && rawTable.caption.trim().length > 0 ? rawTable.caption : undefined;
  if (caption !== undefined) {
    structuredEchoStrings.push(normalizeForComparison(caption));
  }

  const candidate: SourceTable = {
    rowCount,
    columnCount,
    cells,
    ...(caption !== undefined ? { caption } : {}),
  };

  const parsed = SourceTableSchema.safeParse(candidate);
  if (!parsed.success) {
    limitations.push(
      "Table observation failed canonical SourceTable validation and was omitted rather than coerced.",
    );
    return {
      hasUnreadableCells: unreadableCoords.length > 0,
      unreadableCoords,
      hasMissingCells: missingCoords.length > 0,
      missingCoords,
      limitations,
      structuredEchoStrings: [],
    };
  }

  return {
    table: parsed.data,
    hasUnreadableCells: unreadableCoords.length > 0,
    unreadableCoords,
    hasMissingCells: missingCoords.length > 0,
    missingCoords,
    limitations,
    structuredEchoStrings,
  };
}

interface NormalizedEquationResult {
  readonly equation?: SourceEquation;
  readonly uncertainty?: SourceEvidenceUncertainty;
  readonly limitations: readonly string[];
  readonly hadValidationFailure: boolean;
  readonly structuredEchoStrings: readonly string[];
}

function normalizeEquation(rawExpr: MathematicalExpressionV2): NormalizedEquationResult {
  const limitations: string[] = [];
  const structuredEchoStrings: string[] = [];
  let hadValidationFailure = false;

  const latexCandidate = { source: rawExpr.latex, derivation: "inferred" as const };
  const validLatex = SourceEquationLatexSchema.safeParse(latexCandidate);
  if (!validLatex.success) {
    hadValidationFailure = true;
    limitations.push(
      "Inferred LaTeX expression did not satisfy canonical mathematical content validation and was omitted without speculative repair.",
    );
  }

  const validDisplay = SourceEquationSchema.safeParse({ displayText: rawExpr.displayText });
  if (!validDisplay.success) {
    hadValidationFailure = true;
    limitations.push(
      "Equation displayText did not satisfy canonical mathematical content validation and was omitted without speculative repair.",
    );
  }

  const noteText = rawExpr.notes !== null && rawExpr.notes.trim().length > 0 ? rawExpr.notes : null;
  const uncertainty: SourceEvidenceUncertainty | undefined = rawExpr.uncertain
    ? {
        level: "medium",
        notes: [
          noteText ??
            "Visual extraction provider flagged this mathematical expression as uncertain.",
        ],
      }
    : undefined;

  if (noteText !== null && !rawExpr.uncertain) {
    limitations.push(noteText);
  }

  if (!validLatex.success && !validDisplay.success) {
    return {
      uncertainty,
      limitations,
      hadValidationFailure: true,
      structuredEchoStrings,
    };
  }

  const candidate: SourceEquation = {
    ...(validDisplay.success ? { displayText: rawExpr.displayText } : {}),
    ...(validLatex.success ? { latex: validLatex.data } : {}),
    ...(rawExpr.isApproximated ? { isApproximate: true } : {}),
  };

  const parsed = SourceEquationSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      uncertainty,
      limitations: [
        ...limitations,
        "Mathematical expression failed canonical SourceEquation validation and was omitted.",
      ],
      hadValidationFailure: true,
      structuredEchoStrings,
    };
  }

  if (parsed.data.displayText !== undefined) {
    structuredEchoStrings.push(normalizeForComparison(parsed.data.displayText));
  }
  if (parsed.data.latex !== undefined) {
    structuredEchoStrings.push(normalizeForComparison(parsed.data.latex.source));
  }

  return {
    equation: parsed.data,
    uncertainty,
    limitations,
    hadValidationFailure,
    structuredEchoStrings,
  };
}

interface NormalizedFigureResult {
  readonly figure?: SourceFigureObservation;
  readonly limitations: readonly string[];
  readonly hasUnsupportedSemantics: boolean;
  readonly hasUnreadableElements: boolean;
  readonly structuredEchoStrings: readonly string[];
}

function normalizeFigure(
  observation: VisualExtractionPayloadV2,
  unreadableEntries: readonly string[],
): NormalizedFigureResult {
  const limitations: string[] = [];
  const structuredEchoStrings: string[] = [];
  let hasUnsupportedSemantics = false;

  const isFigureClassification =
    observation.contentClassification === "diagram" ||
    observation.contentClassification === "flowchart";

  if (
    observation.observableComponents.length === 0 &&
    observation.observableRelationships.length === 0
  ) {
    return {
      limitations,
      hasUnsupportedSemantics: false,
      hasUnreadableElements: false,
      structuredEchoStrings,
    };
  }

  const components: SourceFigureComponent[] = [];
  const componentIdSet = new Set<string>();
  const visibleLabels: string[] = [];

  for (const rawComp of observation.observableComponents) {
    const id = rawComp.id.trim();
    if (id.length === 0 || componentIdSet.has(id)) {
      hasUnsupportedSemantics = true;
      limitations.push(
        `Omitted figure component with invalid or duplicate id "${rawComp.id}" rather than fabricating an identifier.`,
      );
      continue;
    }

    const kind = rawComp.componentType.trim();
    let label: string;
    if (rawComp.label.trim().length > 0) {
      label = rawComp.label;
      visibleLabels.push(rawComp.label);
      if (isFigureClassification) {
        structuredEchoStrings.push(normalizeForComparison(rawComp.label));
      }
    } else if (kind.length > 0) {
      label = kind;
      limitations.push(
        `Figure component "${id}" had no visible text label; retained componentType "${kind}" as structural label.`,
      );
    } else {
      hasUnsupportedSemantics = true;
      limitations.push(`Omitted unlabeled figure component "${id}" without visible text or type.`);
      continue;
    }

    const approximateValue =
      rawComp.approximatedValue !== null && rawComp.approximatedValue.trim().length > 0
        ? rawComp.approximatedValue
        : undefined;

    componentIdSet.add(id);
    components.push({
      id,
      label,
      ...(kind.length > 0 ? { kind } : {}),
      ...(approximateValue !== undefined ? { approximateValue } : {}),
    });
  }

  const relationships: SourceFigureRelationship[] = [];
  for (const rawRel of observation.observableRelationships) {
    const fromId = rawRel.from.trim();
    const toId = rawRel.to.trim();
    if (!componentIdSet.has(fromId) || !componentIdSet.has(toId)) {
      hasUnsupportedSemantics = true;
      limitations.push(
        `Omitted figure relationship ("${rawRel.from}" -> "${rawRel.to}") because one or both endpoints do not match observed figure components.`,
      );
      continue;
    }

    let direction: SourceFigureRelationship["direction"];
    if (rawRel.direction === "directed") {
      direction = "directed";
    } else if (rawRel.direction === "undirected") {
      direction = "undirected";
    } else {
      // Canonical SourceFigureRelationshipDirectionSchema supports "directed" | "undirected" | "unknown".
      // Preserve explicit limitation rather than silently dropping directionality or inventing extra edges.
      direction = "unknown";
      hasUnsupportedSemantics = true;
      limitations.push(
        `Bidirectional relationship between "${fromId}" and "${toId}" (relationType "${rawRel.relationType}") cannot be directly represented in the canonical direction enum; preserved with direction "unknown".`,
      );
    }

    const relLabel =
      rawRel.label !== null && rawRel.label.trim().length > 0
        ? rawRel.label
        : rawRel.relationType.trim().length > 0
          ? rawRel.relationType.trim()
          : undefined;

    relationships.push({
      fromComponentId: fromId,
      toComponentId: toId,
      direction,
      ...(relLabel !== undefined ? { label: relLabel } : {}),
    });
  }

  const dedupedVisibleLabels = deduplicateNonEmptyStrings(visibleLabels);
  const candidate: SourceFigureObservation = {
    visibleLabels: dedupedVisibleLabels,
    components,
    relationships,
    ...(unreadableEntries.length > 0 ? { unreadableElements: [...unreadableEntries] } : {}),
  };

  const parsed = SourceFigureObservationSchema.safeParse(candidate);
  if (!parsed.success) {
    hasUnsupportedSemantics = true;
    limitations.push(
      "Figure observation failed canonical SourceFigureObservation validation and was omitted.",
    );
    return {
      limitations,
      hasUnsupportedSemantics,
      hasUnreadableElements: unreadableEntries.length > 0,
      structuredEchoStrings: [],
    };
  }

  return {
    figure: parsed.data,
    limitations,
    hasUnsupportedSemantics,
    hasUnreadableElements: unreadableEntries.length > 0,
    structuredEchoStrings,
  };
}

interface NormalizedChartResult {
  readonly chart?: SourceChartObservation;
  readonly uncertainty?: SourceEvidenceUncertainty;
  readonly limitations: readonly string[];
  readonly hasUnsupportedSemantics: boolean;
  readonly structuredEchoStrings: readonly string[];
}

function normalizeChart(rawChart: ChartObservationV2): NormalizedChartResult {
  const limitations: string[] = [];
  const structuredEchoStrings: string[] = [];
  let hasUnsupportedSemantics = false;

  const { chartType, limitation: chartTypeLimitation } = normalizeChartType(rawChart.chartType);
  if (chartTypeLimitation !== undefined) {
    limitations.push(chartTypeLimitation);
  }

  const title =
    rawChart.title !== null && rawChart.title.trim().length > 0 ? rawChart.title : undefined;
  if (title !== undefined) {
    structuredEchoStrings.push(normalizeForComparison(title));
  }

  let xAxis: SourceChartAxis | undefined;
  let yAxis: SourceChartAxis | undefined;

  for (const axis of rawChart.axes) {
    const label = axis.label !== null && axis.label.trim().length > 0 ? axis.label : undefined;
    const unit = axis.units !== null && axis.units.trim().length > 0 ? axis.units : undefined;
    const ticks = deduplicateNonEmptyStrings(axis.tickLabels);
    const canonicalAxis: SourceChartAxis = {
      ...(label !== undefined ? { label } : {}),
      ...(unit !== undefined ? { unit } : {}),
      ...(ticks.length > 0 ? { ticks } : {}),
      scaleAvailable: ticks.length > 0,
    };

    if (axis.axisRole === "x" && xAxis === undefined) {
      xAxis = canonicalAxis;
    } else if (axis.axisRole === "y" && yAxis === undefined) {
      yAxis = canonicalAxis;
    } else {
      hasUnsupportedSemantics = true;
      const parts = [
        `role=${axis.axisRole}`,
        ...(label !== undefined ? [`label="${label}"`] : []),
        ...(unit !== undefined ? [`units="${unit}"`] : []),
        ...(ticks.length > 0 ? [`ticks=[${ticks.join(", ")}]`] : []),
      ];
      limitations.push(
        `Additional chart axis (${parts.join(", ")}) cannot be mapped directly into xAxis/yAxis without altering axis semantics; retained as limitation.`,
      );
    }
  }

  const seriesLabels = deduplicateNonEmptyStrings(rawChart.seriesLabels);
  const trends = deduplicateNonEmptyStrings(rawChart.observableTrends);
  const observedValues: SourceChartDataPoint[] = [];

  const basisText = yAxis?.scaleAvailable
    ? "Visual estimation from plotted chart axis scale"
    : "Visual estimation from plotted chart without verified axis scale";

  for (const rawApprox of rawChart.approximatedValues) {
    const trimmed = rawApprox.trim();
    if (trimmed.length === 0) {
      continue;
    }

    // Never convert approximated values into precision: "exact".
    // Only structure into SourceChartDataPoint (precision: "approximate") when there is no
    // multi-series ambiguity and the entry explicitly separates category and estimate.
    const pairMatch = /^([^:=]{1,120}?)\s*[:=]\s*(.+)$/.exec(trimmed);
    if (seriesLabels.length <= 1 && pairMatch !== null) {
      const category = pairMatch[1]!.trim();
      const estimate = pairMatch[2]!.trim();
      if (category.length > 0 && estimate.length > 0) {
        observedValues.push({
          precision: "approximate",
          category,
          ...(seriesLabels.length === 1 ? { series: seriesLabels[0]! } : {}),
          estimate,
          basis: basisText,
        });
        continue;
      }
    }

    hasUnsupportedSemantics = true;
    limitations.push(
      `Approximate chart observation retained as limitation to avoid inventing category, series, or estimation-basis bindings: ${trimmed}`,
    );
  }

  const uncertainty: SourceEvidenceUncertainty | undefined = rawChart.uncertain
    ? {
        level: "medium",
        notes: ["Visual extraction provider flagged this chart observation as uncertain."],
      }
    : undefined;

  const candidate: SourceChartObservation = {
    chartType,
    ...(title !== undefined ? { title } : {}),
    ...(xAxis !== undefined ? { xAxis } : {}),
    ...(yAxis !== undefined ? { yAxis } : {}),
    ...(seriesLabels.length > 0 ? { seriesLabels } : {}),
    observedValues,
    ...(trends.length > 0 ? { trends } : {}),
  };

  const parsed = SourceChartObservationSchema.safeParse(candidate);
  if (!parsed.success) {
    hasUnsupportedSemantics = true;
    limitations.push(
      "Chart observation lacked sufficient canonical observable fields and was omitted rather than fabricated.",
    );
    return {
      uncertainty,
      limitations,
      hasUnsupportedSemantics,
      structuredEchoStrings: [],
    };
  }

  return {
    chart: parsed.data,
    uncertainty,
    limitations,
    hasUnsupportedSemantics,
    structuredEchoStrings,
  };
}

function validateTargetAgreement(
  result: HybridVisualTargetResult,
  jobId: string,
  nativeDocument: SourceDocument,
  unresolvedById: ReadonlyMap<string, UnresolvedSourceVisual>,
  assetById: ReadonlyMap<string, SourceVisualAsset>,
): {
  readonly unresolved: UnresolvedSourceVisual;
  readonly asset?: SourceVisualAsset;
  readonly aiProvenance?: SourceAiExtractionProvenance;
} {
  const { target } = result;
  if (!UuidV4Schema.safeParse(target.jobId).success) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      "Visual target jobId must be a valid UUID v4.",
    );
  }
  if (normalizeUuid(target.jobId) !== normalizeUuid(jobId)) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Visual target jobId "${target.jobId}" disagrees with ingestion jobId "${jobId}".`,
    );
  }
  if (
    !UuidV4Schema.safeParse(target.prospectiveSourceId).success ||
    normalizeUuid(target.prospectiveSourceId) !== normalizeUuid(nativeDocument.id)
  ) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Visual target prospectiveSourceId "${target.prospectiveSourceId}" disagrees with native SourceDocument id "${nativeDocument.id}".`,
    );
  }

  const unresolved = unresolvedById.get(normalizeUuid(target.unresolvedVisualId));
  if (!unresolved) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Visual target unresolvedVisualId "${target.unresolvedVisualId}" does not exist in native SourceDocument.`,
    );
  }
  if (unresolved.provenance.kind !== "pdf") {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      `Unresolved visual "${unresolved.id}" does not carry PDF provenance.`,
    );
  }

  let canonicalAsset: SourceVisualAsset | undefined;
  if (target.visualAsset !== undefined) {
    const parsedTargetAsset = SourceVisualAssetSchema.safeParse(target.visualAsset);
    if (!parsedTargetAsset.success) {
      throw new VisualNormalizationError(
        "ASSET_MISMATCH",
        "Visual target descriptor failed SourceVisualAssetSchema validation.",
        { cause: parsedTargetAsset.error },
      );
    }
    canonicalAsset = assetById.get(normalizeUuid(parsedTargetAsset.data.id));
    if (!canonicalAsset || !visualAssetsMatch(canonicalAsset, parsedTargetAsset.data)) {
      throw new VisualNormalizationError(
        "ASSET_MISMATCH",
        `Visual asset "${parsedTargetAsset.data.id}" is missing from native SourceDocument or disagrees on hash, dimensions, byteLength, or provenance.`,
      );
    }
    if (canonicalAsset.mimeType !== "image/png") {
      throw new VisualNormalizationError(
        "ASSET_MISMATCH",
        `Visual asset "${canonicalAsset.id}" has unsupported mimeType "${canonicalAsset.mimeType}".`,
      );
    }
    if (
      unresolved.visualAssetIds !== undefined &&
      !unresolved.visualAssetIds.some(
        (id) => normalizeUuid(id) === normalizeUuid(canonicalAsset!.id),
      )
    ) {
      throw new VisualNormalizationError(
        "ASSET_MISMATCH",
        `Visual asset "${canonicalAsset.id}" is not associated with unresolved visual "${unresolved.id}".`,
      );
    }
  }

  const parsedExpectedProv = SourcePdfProvenanceSchema.safeParse(target.expectedProvenance);
  if (!parsedExpectedProv.success) {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      "Visual target expectedProvenance failed SourcePdfProvenanceSchema validation.",
      { cause: parsedExpectedProv.error },
    );
  }
  if (!pdfProvenanceMatches(unresolved.provenance, parsedExpectedProv.data)) {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      `Visual target provenance disagrees with native unresolved visual "${unresolved.id}".`,
    );
  }
  if (
    parsedExpectedProv.data.granularity === "region" &&
    parsedExpectedProv.data.regionId !== undefined &&
    target.regionId !== undefined &&
    parsedExpectedProv.data.regionId !== target.regionId
  ) {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      `Visual target regionId "${target.regionId}" disagrees with provenance regionId "${parsedExpectedProv.data.regionId}".`,
    );
  }

  if (result.kind === "unresolved") {
    return { unresolved, ...(canonicalAsset !== undefined ? { asset: canonicalAsset } : {}) };
  }

  if (canonicalAsset === undefined) {
    throw new VisualNormalizationError(
      "ASSET_MISMATCH",
      "AI-derived visual observation requires a verified SourceVisualAsset descriptor.",
    );
  }

  // Strict trust checks for AI-derived observation evidence (Sections 5.8 & 5.9).
  const { provenance, observation } = result;
  if (provenance.providerKind === "development-mock" || provenance.isMockDerived) {
    throw new VisualNormalizationError(
      "MOCK_EVIDENCE_PROHIBITED",
      "Development mock visual extraction output cannot be normalized into genuine canonical AI source evidence.",
    );
  }

  const parsedObservation = VisualExtractionPayloadV2Schema.safeParse(observation);
  if (!parsedObservation.success) {
    throw new VisualNormalizationError(
      "INVALID_OBSERVATION_PAYLOAD",
      "Visual extraction observation failed strict VisualExtractionPayloadV2Schema validation.",
      { cause: parsedObservation.error },
    );
  }

  if (normalizeUuid(provenance.jobId) !== normalizeUuid(target.jobId)) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Observation provenance jobId "${provenance.jobId}" disagrees with target jobId "${target.jobId}".`,
    );
  }
  if (normalizeUuid(provenance.prospectiveSourceId) !== normalizeUuid(target.prospectiveSourceId)) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Observation provenance prospectiveSourceId "${provenance.prospectiveSourceId}" disagrees with target prospectiveSourceId "${target.prospectiveSourceId}".`,
    );
  }
  if (normalizeUuid(provenance.unresolvedVisualId) !== normalizeUuid(target.unresolvedVisualId)) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Observation provenance unresolvedVisualId "${provenance.unresolvedVisualId}" disagrees with target unresolvedVisualId "${target.unresolvedVisualId}".`,
    );
  }
  if (provenance.regionId !== target.regionId || observation.regionId !== target.regionId) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Observation regionId ("${observation.regionId}" / "${provenance.regionId}") disagrees with authoritative target regionId "${target.regionId}".`,
    );
  }
  if (normalizeUuid(provenance.visualAssetId) !== normalizeUuid(canonicalAsset.id)) {
    throw new VisualNormalizationError(
      "ASSET_MISMATCH",
      `Observation provenance visualAssetId "${provenance.visualAssetId}" disagrees with verified asset "${canonicalAsset.id}".`,
    );
  }
  if (
    provenance.imageSha256.toLowerCase() !== canonicalAsset.sha256.toLowerCase() ||
    provenance.imageWidthPx !== canonicalAsset.widthPx ||
    provenance.imageHeightPx !== canonicalAsset.heightPx ||
    provenance.imageByteLength !== canonicalAsset.byteLength
  ) {
    throw new VisualNormalizationError(
      "ASSET_MISMATCH",
      `Observation image integrity metadata (${provenance.imageWidthPx}x${provenance.imageHeightPx}, ${provenance.imageByteLength}B) disagrees with verified visual asset "${canonicalAsset.id}".`,
    );
  }
  if (!pdfProvenanceMatches(provenance.sourceProvenance, parsedExpectedProv.data)) {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      `Observation sourceProvenance disagrees with expected target provenance for "${target.unresolvedVisualId}".`,
    );
  }

  // Never fabricate returned model metadata: use actual returnedModelVersion when present,
  // otherwise use actual requestedModel.
  const attributedModel =
    provenance.returnedModelVersion !== null && provenance.returnedModelVersion.trim().length > 0
      ? provenance.returnedModelVersion.trim()
      : provenance.requestedModel.trim();

  const parsedAiProvenance = SourceAiExtractionProvenanceSchema.safeParse({
    provider: provenance.providerName,
    model: attributedModel,
    ...(provenance.promptVersion.trim().length > 0
      ? { promptVersion: provenance.promptVersion }
      : {}),
    ...(provenance.responseSchemaVersion.trim().length > 0
      ? { responseSchemaVersion: provenance.responseSchemaVersion }
      : {}),
  });
  if (!parsedAiProvenance.success) {
    throw new VisualNormalizationError(
      "MOCK_EVIDENCE_PROHIBITED",
      "AI extraction provenance failed canonical SourceAiExtractionProvenanceSchema validation (mock or invalid provider/model attribution is prohibited).",
      { cause: parsedAiProvenance.error },
    );
  }

  return {
    unresolved,
    asset: canonicalAsset,
    aiProvenance: parsedAiProvenance.data,
  };
}

function warningCodeForUnresolvedReason(
  reasonCode: UnresolvedSourceVisualReasonCode,
): ExtractionWarningCode {
  if (reasonCode === "UNREADABLE_SOURCE") {
    return "UNREADABLE_CONTENT";
  }
  if (reasonCode === "OTHER_LIMITATION") {
    return "OTHER_LIMITATION";
  }
  return "OMITTED_VISUAL_CONTENT";
}

function getSegmentPageNumber(
  segment: SourceSegment,
  evidence: SourceSegmentEvidence,
): number | undefined {
  if (segment.locator?.kind === "pdf-page") {
    return segment.locator.pageNumber;
  }
  if (evidence.provenance.kind === "pdf") {
    return evidence.provenance.pageNumber;
  }
  return undefined;
}

/**
 * Deterministically normalizes validated hybrid visual extraction outputs into a canonical
 * PF-04.2 `SourceDocument` without mutating native segments, fabricating provenance/model
 * metadata, or permitting development-mock evidence into canonical AI attribution.
 */
export function normalizeHybridPdfDocument(
  input: NormalizeHybridPdfDocumentInput,
): NormalizedHybridPdfDocumentResult {
  const parsedNative = SourceDocumentSchema.safeParse(input.nativeDocument);
  if (!parsedNative.success) {
    throw new VisualNormalizationError(
      "INVALID_NATIVE_DOCUMENT",
      "Native SourceDocument failed canonical SourceDocumentSchema validation before hybrid normalization.",
      { cause: parsedNative.error },
    );
  }
  const nativeDocument = parsedNative.data;
  if (nativeDocument.format !== "pdf" || nativeDocument.ingestion === undefined) {
    throw new VisualNormalizationError(
      "INVALID_NATIVE_DOCUMENT",
      'Hybrid PDF normalization requires a format="pdf" SourceDocument with canonical ingestion metadata.',
    );
  }
  if (!UuidV4Schema.safeParse(input.jobId).success) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      "Hybrid normalization jobId must be a valid UUID v4.",
    );
  }

  const nativeIngestion = nativeDocument.ingestion;
  const unresolvedById = new Map<string, UnresolvedSourceVisual>();
  for (const unresolved of nativeIngestion.unresolvedVisuals) {
    unresolvedById.set(normalizeUuid(unresolved.id), unresolved);
  }
  const assetById = new Map<string, SourceVisualAsset>();
  for (const asset of nativeIngestion.visualAssets) {
    assetById.set(normalizeUuid(asset.id), asset);
  }

  // Preserve native segment identity and PDF provenance per page for occurrence-aware deduplication
  // (OBS-P044-014); same-page text equality without spatial equivalence never justifies suppression.
  const nativeEntriesByPage = new Map<number, NativePageTextEntry[]>();
  for (let i = 0; i < nativeDocument.segments.length; i += 1) {
    const seg = nativeDocument.segments[i]!;
    const ev = nativeIngestion.segmentEvidence[i]!;
    const pageNumber = getSegmentPageNumber(seg, ev);
    if (
      pageNumber !== undefined &&
      ev.origin === "native" &&
      ev.kind === "text" &&
      ev.provenance.kind === "pdf"
    ) {
      const entry: NativePageTextEntry = {
        segmentId: seg.id,
        text: seg.text,
        provenance: ev.provenance,
      };
      const list = nativeEntriesByPage.get(pageNumber);
      if (list) {
        list.push(entry);
      } else {
        nativeEntriesByPage.set(pageNumber, [entry]);
      }
    }
  }

  // Track all existing entity UUIDs so newly minted AI segment IDs remain strictly disjoint.
  const usedIds = new Set<string>([normalizeUuid(nativeDocument.id)]);
  for (const seg of nativeDocument.segments) {
    usedIds.add(normalizeUuid(seg.id));
  }
  for (const asset of nativeIngestion.visualAssets) {
    usedIds.add(normalizeUuid(asset.id));
  }
  for (const aux of nativeIngestion.auxiliaryContent) {
    usedIds.add(normalizeUuid(aux.id));
  }
  for (const unresolved of nativeIngestion.unresolvedVisuals) {
    usedIds.add(normalizeUuid(unresolved.id));
  }

  // Validate all target results upfront and ensure no duplicate entries per unresolved visual.
  const resultByUnresolvedKey = new Map<
    string,
    {
      readonly result: HybridVisualTargetResult;
      readonly unresolved: UnresolvedSourceVisual;
      readonly asset?: SourceVisualAsset;
      readonly aiProvenance?: SourceAiExtractionProvenance;
    }
  >();

  for (const result of input.targetResults) {
    const key = normalizeUuid(result.target.unresolvedVisualId);
    if (resultByUnresolvedKey.has(key)) {
      throw new VisualNormalizationError(
        "DUPLICATE_TARGET_RESULT",
        `Duplicate hybrid target result received for unresolvedVisualId "${result.target.unresolvedVisualId}".`,
      );
    }
    const validated = validateTargetAgreement(
      result,
      input.jobId,
      nativeDocument,
      unresolvedById,
      assetById,
    );
    resultByUnresolvedKey.set(key, {
      result,
      unresolved: validated.unresolved,
      asset: validated.asset,
      aiProvenance: validated.aiProvenance,
    });
  }

  // Identify which native warnings were originally referenced by native unresolvedVisuals vs native segment evidence.
  const nativeEvidenceReferencedWarnings = new Set<number>();
  for (const ev of nativeIngestion.segmentEvidence) {
    for (const loss of ev.extractionLosses ?? []) {
      nativeEvidenceReferencedWarnings.add(loss.warningIndex);
    }
  }
  const nativeUnresolvedReferencedWarnings = new Set<number>();
  for (const unresolved of nativeIngestion.unresolvedVisuals) {
    nativeUnresolvedReferencedWarnings.add(unresolved.warningIndex);
  }

  const newWarnings: ExtractionWarning[] = [];
  const addNewWarning = (warning: ExtractionWarning): PendingWarningRef => {
    const entry = warning;
    newWarnings.push(entry);
    return { kind: "new", warning: entry };
  };

  const pendingAiSegmentsByPage = new Map<number, PendingAiSegment[]>();
  const addPendingAiSegment = (seg: PendingAiSegment): void => {
    const list = pendingAiSegmentsByPage.get(seg.pageNumber);
    if (list) {
      list.push(seg);
    } else {
      pendingAiSegmentsByPage.set(seg.pageNumber, [seg]);
    }
  };

  const pendingUnresolved: Array<{
    readonly unresolved: Omit<UnresolvedSourceVisual, "warningIndex">;
    readonly warningRef: PendingWarningRef;
  }> = [];
  const retainedExistingWarningIndices = new Set<number>();
  const resolvedUnresolvedIds: string[] = [];
  const retainedUnresolvedIds: string[] = [];
  let suppressedDuplicateTextCount = 0;

  // Process native unresolved visuals in their exact deterministic canonical order.
  for (const nativeUnresolved of nativeIngestion.unresolvedVisuals) {
    const key = normalizeUuid(nativeUnresolved.id);
    const entry = resultByUnresolvedKey.get(key);

    if (!entry) {
      retainedExistingWarningIndices.add(nativeUnresolved.warningIndex);
      pendingUnresolved.push({
        unresolved: {
          id: nativeUnresolved.id,
          reasonCode: nativeUnresolved.reasonCode,
          explanation: nativeUnresolved.explanation,
          provenance: nativeUnresolved.provenance,
          ...(nativeUnresolved.visualAssetIds !== undefined
            ? { visualAssetIds: nativeUnresolved.visualAssetIds }
            : {}),
          ...(nativeUnresolved.limitations !== undefined
            ? { limitations: nativeUnresolved.limitations }
            : {}),
        },
        warningRef: { kind: "existing", existingIndex: nativeUnresolved.warningIndex },
      });
      retainedUnresolvedIds.push(nativeUnresolved.id);
      continue;
    }

    const pageNumber = getUnresolvedPdfPage(entry.unresolved);
    const pageLocator = { kind: "pdf-page" as const, pageNumber };

    if (entry.result.kind === "unresolved") {
      const warningCode = warningCodeForUnresolvedReason(entry.result.reasonCode);
      const mergedLimitations = deduplicateNonEmptyStrings([
        ...(nativeUnresolved.limitations ?? []),
        ...(entry.result.limitations ?? []),
      ]);
      const warningRef = addNewWarning({
        code: warningCode,
        message: `Page ${pageNumber}: ${entry.result.explanation}`,
        locator: pageLocator,
      });
      const retainedAssetIds =
        nativeUnresolved.visualAssetIds ?? (entry.asset ? [entry.asset.id] : undefined);
      pendingUnresolved.push({
        unresolved: {
          id: nativeUnresolved.id,
          reasonCode: entry.result.reasonCode,
          explanation: entry.result.explanation,
          provenance: nativeUnresolved.provenance,
          ...(retainedAssetIds !== undefined && retainedAssetIds.length > 0
            ? { visualAssetIds: retainedAssetIds }
            : {}),
          ...(mergedLimitations.length > 0 ? { limitations: mergedLimitations } : {}),
        },
        warningRef,
      });
      retainedUnresolvedIds.push(nativeUnresolved.id);
      continue;
    }

    // Validated non-mock AI observation for this target.
    const { observation, extractionWarnings } = entry.result;
    const aiProvenance = entry.aiProvenance!;
    const targetProvenance = entry.result.target.expectedProvenance;
    const visualAssetIds: [string] = [entry.asset!.id];

    const providerLimitations = deduplicateNonEmptyStrings([
      ...observation.extractionLimitations,
      ...(extractionWarnings ?? []),
    ]);
    const providerUnreadable = deduplicateNonEmptyStrings(observation.unreadableOrUncertain);
    const interpretation =
      observation.optionalInterpretation !== null &&
      observation.optionalInterpretation.trim().length > 0
        ? { summary: observation.optionalInterpretation.trim() }
        : undefined;

    let interpretationAttached = false;
    const claimInterpretation = () => {
      if (interpretation === undefined || interpretationAttached) {
        return undefined;
      }
      interpretationAttached = true;
      return interpretation;
    };

    const targetPendingSegments: PendingAiSegment[] = [];
    const targetLimitations: string[] = [...providerLimitations];
    const structuredEchoSet = new Set<string>();
    let targetHasUnreadable = providerUnreadable.length > 0;
    let targetHasMissing = false;
    let targetHasUnsupportedOrInvalid = false;

    let sharedUnreadableWarningRef: PendingWarningRef | undefined;
    const ensureUnreadableWarningRef = (message: string): PendingWarningRef => {
      if (sharedUnreadableWarningRef === undefined) {
        sharedUnreadableWarningRef = addNewWarning({
          code: "UNREADABLE_CONTENT",
          message,
          locator: pageLocator,
        });
      }
      return sharedUnreadableWarningRef;
    };

    let sharedOmittedWarningRef: PendingWarningRef | undefined;
    const ensureOmittedWarningRef = (message: string): PendingWarningRef => {
      if (sharedOmittedWarningRef === undefined) {
        sharedOmittedWarningRef = addNewWarning({
          code: "OMITTED_VISUAL_CONTENT",
          message,
          locator: pageLocator,
        });
      }
      return sharedOmittedWarningRef;
    };

    // 1. Tables
    const regionClassificationUncertainty: SourceEvidenceUncertainty | undefined =
      observation.contentClassification === "uncertain"
        ? {
            level: "medium",
            notes: [
              "Visual extraction provider classified this region as uncertain; inspect visual evidence carefully.",
            ],
          }
        : undefined;

    for (const rawTable of observation.tables) {
      const normalizedTable = normalizeExtractedTable(rawTable);
      if (normalizedTable.hasUnreadableCells) {
        targetHasUnreadable = true;
      }
      if (normalizedTable.hasMissingCells) {
        targetHasMissing = true;
      }
      if (!normalizedTable.table) {
        targetHasUnsupportedOrInvalid = true;
        targetLimitations.push(...normalizedTable.limitations);
        continue;
      }
      for (const echo of normalizedTable.structuredEchoStrings) {
        structuredEchoSet.add(echo);
      }

      const tableLosses: PendingExtractionLoss[] = [];
      if (normalizedTable.hasUnreadableCells) {
        const ref = ensureUnreadableWarningRef(
          `Page ${pageNumber}: Visually recovered table contains unreadable cell(s) at ${normalizedTable.unreadableCoords.join(", ")}.`,
        );
        tableLosses.push({
          reason: "unreadable-content",
          explanation: `Table cell(s) ${normalizedTable.unreadableCoords.join(", ")} could not be read reliably from the visual asset.`,
          warningRef: ref,
        });
      }
      if (normalizedTable.hasMissingCells) {
        const ref = ensureOmittedWarningRef(
          `Page ${pageNumber}: Visually recovered table reported missing cell(s) at ${normalizedTable.missingCoords.join(", ")}.`,
        );
        tableLosses.push({
          reason: "omitted-content",
          explanation: `Table cell(s) ${normalizedTable.missingCoords.join(", ")} were reported as missing rather than intentionally blank.`,
          warningRef: ref,
        });
      }

      const tableLimitations = deduplicateNonEmptyStrings([
        ...normalizedTable.limitations,
        ...providerLimitations,
      ]);
      const tableInterpretation = claimInterpretation();
      const tableData = normalizedTable.table;

      targetPendingSegments.push({
        pageNumber,
        kind: "table",
        buildEvidence: (segmentId, resolveWarningIndex) => ({
          segmentId,
          kind: "table",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(regionClassificationUncertainty !== undefined
            ? { uncertainty: regionClassificationUncertainty }
            : {}),
          ...(tableLimitations.length > 0 ? { limitations: tableLimitations } : {}),
          ...(tableLosses.length > 0
            ? {
                extractionLosses: tableLosses.map((loss) => ({
                  reason: loss.reason,
                  explanation: loss.explanation,
                  warningIndex: resolveWarningIndex(loss.warningRef),
                })),
              }
            : {}),
          ...(tableInterpretation !== undefined ? { interpretation: tableInterpretation } : {}),
          table: tableData,
        }),
      });
    }

    // 2. Mathematical expressions
    for (const rawExpr of observation.mathematicalExpressions) {
      const normalizedEq = normalizeEquation(rawExpr);
      if (normalizedEq.hadValidationFailure) {
        targetHasUnsupportedOrInvalid = true;
        targetLimitations.push(...normalizedEq.limitations);
      }
      if (!normalizedEq.equation) {
        continue;
      }
      for (const echo of normalizedEq.structuredEchoStrings) {
        structuredEchoSet.add(echo);
      }

      const eqLimitations = deduplicateNonEmptyStrings([
        ...normalizedEq.limitations,
        ...providerLimitations,
      ]);
      const eqInterpretation = claimInterpretation();
      const eqData = normalizedEq.equation;
      const eqUncertainty = normalizedEq.uncertainty ?? regionClassificationUncertainty;

      targetPendingSegments.push({
        pageNumber,
        kind: "equation",
        buildEvidence: (segmentId) => ({
          segmentId,
          kind: "equation",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(eqUncertainty !== undefined ? { uncertainty: eqUncertainty } : {}),
          ...(eqLimitations.length > 0 ? { limitations: eqLimitations } : {}),
          ...(eqInterpretation !== undefined ? { interpretation: eqInterpretation } : {}),
          equation: eqData,
        }),
      });
    }

    // 3. Figures and diagrams
    const normalizedFigure = normalizeFigure(observation, providerUnreadable);
    if (normalizedFigure.hasUnsupportedSemantics) {
      targetHasUnsupportedOrInvalid = true;
      targetLimitations.push(...normalizedFigure.limitations);
    }
    if (normalizedFigure.figure) {
      for (const echo of normalizedFigure.structuredEchoStrings) {
        structuredEchoSet.add(echo);
      }
      const figureLosses: PendingExtractionLoss[] = [];
      if (normalizedFigure.hasUnreadableElements) {
        const ref = ensureUnreadableWarningRef(
          `Page ${pageNumber}: Visually recovered figure contains unreadable or uncertain visual elements.`,
        );
        figureLosses.push({
          reason: "unreadable-content",
          explanation: `Unreadable or uncertain visual elements reported in figure: ${providerUnreadable.join("; ")}`,
          warningRef: ref,
        });
      }
      const figLimitations = deduplicateNonEmptyStrings([
        ...normalizedFigure.limitations,
        ...providerLimitations,
      ]);
      const figInterpretation = claimInterpretation();
      const figData = normalizedFigure.figure;

      targetPendingSegments.push({
        pageNumber,
        kind: "figure",
        buildEvidence: (segmentId, resolveWarningIndex) => ({
          segmentId,
          kind: "figure",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(regionClassificationUncertainty !== undefined
            ? { uncertainty: regionClassificationUncertainty }
            : {}),
          ...(figLimitations.length > 0 ? { limitations: figLimitations } : {}),
          ...(figureLosses.length > 0
            ? {
                extractionLosses: figureLosses.map((loss) => ({
                  reason: loss.reason,
                  explanation: loss.explanation,
                  warningIndex: resolveWarningIndex(loss.warningRef),
                })),
              }
            : {}),
          ...(figInterpretation !== undefined ? { interpretation: figInterpretation } : {}),
          figure: figData,
        }),
      });
    }

    // 4. Charts
    for (const rawChart of observation.chartObservations) {
      const normalizedChart = normalizeChart(rawChart);
      if (normalizedChart.hasUnsupportedSemantics) {
        targetHasUnsupportedOrInvalid = true;
        targetLimitations.push(...normalizedChart.limitations);
      }
      if (!normalizedChart.chart) {
        continue;
      }
      for (const echo of normalizedChart.structuredEchoStrings) {
        structuredEchoSet.add(echo);
      }

      const chartLimitations = deduplicateNonEmptyStrings([
        ...normalizedChart.limitations,
        ...providerLimitations,
      ]);
      const chartInterpretation = claimInterpretation();
      const chartData = normalizedChart.chart;
      const chartUncertainty = normalizedChart.uncertainty ?? regionClassificationUncertainty;

      targetPendingSegments.push({
        pageNumber,
        kind: "chart",
        buildEvidence: (segmentId) => ({
          segmentId,
          kind: "chart",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(chartUncertainty !== undefined ? { uncertainty: chartUncertainty } : {}),
          ...(chartLimitations.length > 0 ? { limitations: chartLimitations } : {}),
          ...(chartInterpretation !== undefined ? { interpretation: chartInterpretation } : {}),
          chart: chartData,
        }),
      });
    }

    // 5. Newly recovered text with occurrence-aware conservative & intra-target deduplication (OBS-P044-014)
    const samePageNativeEntries = nativeEntriesByPage.get(pageNumber) ?? [];
    const isDiagramOrFlowchart =
      observation.contentClassification === "diagram" ||
      observation.contentClassification === "flowchart";
    const seenRecoveredNorms = new Set<string>();
    const keptRecoveredTexts: string[] = [];

    for (const rawLine of observation.newlyRecoveredText) {
      if (rawLine.trim().length === 0) {
        continue;
      }
      const norm = normalizeForComparison(rawLine);
      if (seenRecoveredNorms.has(norm) || structuredEchoSet.has(norm)) {
        suppressedDuplicateTextCount += 1;
        continue;
      }
      if (
        isProvenSameOccurrenceNativeDuplicate(
          rawLine,
          targetProvenance,
          samePageNativeEntries,
          isDiagramOrFlowchart,
        )
      ) {
        suppressedDuplicateTextCount += 1;
        continue;
      }
      seenRecoveredNorms.add(norm);
      keptRecoveredTexts.push(rawLine);
    }

    for (let idx = 0; idx < keptRecoveredTexts.length; idx += 1) {
      const recoveredText = keptRecoveredTexts[idx]!;
      const textLosses: PendingExtractionLoss[] = [];
      // If provider reported unreadable entries and no figure captured them yet, attach the loss
      // to the first recovered text segment when no structured segment captured them.
      if (
        idx === 0 &&
        providerUnreadable.length > 0 &&
        !normalizedFigure.figure &&
        targetPendingSegments.length === 0
      ) {
        const ref = ensureUnreadableWarningRef(
          `Page ${pageNumber}: Visual recovery reported unreadable or uncertain content.`,
        );
        textLosses.push({
          reason: "unreadable-content",
          explanation: `Unreadable or uncertain visual elements reported: ${providerUnreadable.join("; ")}`,
          warningRef: ref,
        });
      }

      const textUncertainty: SourceEvidenceUncertainty | undefined =
        observation.contentClassification === "uncertain"
          ? {
              level: "medium",
              notes: [
                "Visual extraction provider classified this region as uncertain; inspect visual evidence carefully.",
              ],
            }
          : undefined;
      const textLimitations = deduplicateNonEmptyStrings(providerLimitations);
      const textInterpretation = claimInterpretation();

      targetPendingSegments.push({
        pageNumber,
        kind: "text",
        buildEvidence: (segmentId, resolveWarningIndex) => ({
          segmentId,
          kind: "text",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(textUncertainty !== undefined ? { uncertainty: textUncertainty } : {}),
          ...(textLimitations.length > 0 ? { limitations: textLimitations } : {}),
          ...(textLosses.length > 0
            ? {
                extractionLosses: textLosses.map((loss) => ({
                  reason: loss.reason,
                  explanation: loss.explanation,
                  warningIndex: resolveWarningIndex(loss.warningRef),
                })),
              }
            : {}),
          ...(textInterpretation !== undefined ? { interpretation: textInterpretation } : {}),
          recoveredText,
        }),
      });
    }

    // If provider reported unreadableOrUncertain and structured segments exist (without a figure
    // already carrying the unreadable loss), attach an unreadable-content loss to the primary
    // structured segment so segment-level and document-level accounting stay aligned.
    if (
      providerUnreadable.length > 0 &&
      !normalizedFigure.figure &&
      targetPendingSegments.length > 0 &&
      targetPendingSegments[0]!.kind !== "text"
    ) {
      const firstSeg = targetPendingSegments[0]!;
      const ref = ensureUnreadableWarningRef(
        `Page ${pageNumber}: Visual recovery reported unreadable or uncertain visual elements.`,
      );
      targetPendingSegments[0] = {
        ...firstSeg,
        buildEvidence: (segmentId, resolveWarningIndex) => {
          const base = firstSeg.buildEvidence(segmentId, resolveWarningIndex);
          const existingLosses = base.extractionLosses ?? [];
          if (existingLosses.some((loss) => loss.reason === "unreadable-content")) {
            return base;
          }
          return {
            ...base,
            extractionLosses: [
              ...existingLosses,
              {
                reason: "unreadable-content",
                explanation: `Unreadable or uncertain visual elements reported: ${providerUnreadable.join("; ")}`,
                warningIndex: resolveWarningIndex(ref),
              },
            ],
          };
        },
      };
    }

    for (const seg of targetPendingSegments) {
      addPendingAiSegment(seg);
    }

    const dedupedTargetLimitations = deduplicateNonEmptyStrings([
      ...targetLimitations,
      ...providerUnreadable.map((item) => `Unreadable or uncertain: ${item}`),
    ]);

    const resolvedCleanly =
      targetPendingSegments.length > 0 &&
      !targetHasUnreadable &&
      !targetHasMissing &&
      !targetHasUnsupportedOrInvalid &&
      providerLimitations.length === 0;

    if (resolvedCleanly) {
      resolvedUnresolvedIds.push(nativeUnresolved.id);
    } else {
      let reasonCode: UnresolvedSourceVisualReasonCode;
      let explanation: string;
      let warningRef: PendingWarningRef;

      if (targetHasUnreadable) {
        reasonCode = "UNREADABLE_SOURCE";
        explanation = `Visual recovery on page ${pageNumber} retained unresolved unreadable or uncertain content.`;
        warningRef = ensureUnreadableWarningRef(`Page ${pageNumber}: ${explanation}`);
      } else if (targetHasMissing) {
        reasonCode = "OTHER_LIMITATION";
        explanation = `Visual recovery on page ${pageNumber} reported missing visual table content.`;
        warningRef = ensureOmittedWarningRef(`Page ${pageNumber}: ${explanation}`);
      } else if (targetHasUnsupportedOrInvalid) {
        reasonCode = "UNSUPPORTED_VISUAL_STRUCTURE";
        explanation = `Visual recovery on page ${pageNumber} encountered structure or math expressions that could not be represented completely in canonical contracts.`;
        warningRef = ensureOmittedWarningRef(`Page ${pageNumber}: ${explanation}`);
      } else if (targetPendingSegments.length === 0) {
        reasonCode = "OTHER_LIMITATION";
        explanation = `Visual recovery on page ${pageNumber} produced no additional canonical evidence beyond existing native content.`;
        warningRef = addNewWarning({
          code: "OTHER_LIMITATION",
          message: `Page ${pageNumber}: ${explanation}`,
          locator: pageLocator,
        });
      } else {
        reasonCode = "OTHER_LIMITATION";
        explanation = `Visual recovery on page ${pageNumber} reported extraction limitations requiring educator inspection.`;
        warningRef = addNewWarning({
          code: "OTHER_LIMITATION",
          message: `Page ${pageNumber}: ${explanation}`,
          locator: pageLocator,
        });
      }

      pendingUnresolved.push({
        unresolved: {
          id: nativeUnresolved.id,
          reasonCode,
          explanation,
          provenance: nativeUnresolved.provenance,
          visualAssetIds,
          ...(dedupedTargetLimitations.length > 0 ? { limitations: dedupedTargetLimitations } : {}),
        },
        warningRef,
      });
      retainedUnresolvedIds.push(nativeUnresolved.id);
    }
  }

  // Assemble deterministic final warnings and build exact oldIndex/newRef -> finalIndex mappings.
  const finalWarnings: ExtractionWarning[] = [];
  const existingWarningIndexMap = new Map<number, number>();
  const newWarningIndexMap = new Map<ExtractionWarning, number>();

  const totalFinalSegmentsExpected =
    nativeDocument.segments.length +
    [...pendingAiSegmentsByPage.values()].reduce((sum, list) => sum + list.length, 0);

  for (let oldIdx = 0; oldIdx < nativeDocument.warnings.length; oldIdx += 1) {
    const warning = nativeDocument.warnings[oldIdx]!;
    if (warning.code === "NO_USABLE_TEXT" && totalFinalSegmentsExpected > 0) {
      continue;
    }

    const usedByNativeEvidence = nativeEvidenceReferencedWarnings.has(oldIdx);
    const usedByRetainedUnresolved = retainedExistingWarningIndices.has(oldIdx);
    const wasExclusivelyNativeUnresolved =
      nativeUnresolvedReferencedWarnings.has(oldIdx) && !usedByNativeEvidence;

    if (wasExclusivelyNativeUnresolved && !usedByRetainedUnresolved) {
      continue;
    }

    existingWarningIndexMap.set(oldIdx, finalWarnings.length);
    finalWarnings.push(warning);
  }

  for (const warning of newWarnings) {
    if (!newWarningIndexMap.has(warning)) {
      newWarningIndexMap.set(warning, finalWarnings.length);
      finalWarnings.push(warning);
    }
  }

  const resolveWarningIndex = (ref: PendingWarningRef): number => {
    if (ref.kind === "existing") {
      const mapped = existingWarningIndexMap.get(ref.existingIndex!);
      if (mapped === undefined) {
        throw new VisualNormalizationError(
          "CANONICAL_DOCUMENT_INVALID",
          `Failed to remap existing warningIndex ${String(ref.existingIndex)}.`,
        );
      }
      return mapped;
    }
    const mapped = newWarningIndexMap.get(ref.warning!);
    if (mapped === undefined) {
      throw new VisualNormalizationError(
        "CANONICAL_DOCUMENT_INVALID",
        "Failed to resolve newly created warning index during normalization.",
      );
    }
    return mapped;
  };

  // Remap native segment evidence warning indices verbatim without altering native segment text or order.
  const remappedNativePairs: Array<{
    readonly pageNumber: number | undefined;
    readonly segment: SourceSegment;
    readonly evidence: SourceSegmentEvidence;
  }> = [];

  for (let i = 0; i < nativeDocument.segments.length; i += 1) {
    const seg = nativeDocument.segments[i]!;
    const ev = nativeIngestion.segmentEvidence[i]!;
    const remappedEvidence: SourceSegmentEvidence =
      ev.extractionLosses !== undefined
        ? {
            ...ev,
            extractionLosses: ev.extractionLosses.map((loss) => ({
              ...loss,
              warningIndex: resolveWarningIndex({
                kind: "existing",
                existingIndex: loss.warningIndex,
              }),
            })),
          }
        : ev;

    remappedNativePairs.push({
      pageNumber: getSegmentPageNumber(seg, ev),
      segment: seg,
      evidence: remappedEvidence,
    });
  }

  // Deterministic ordering: preserve exact native segment order per page, placing each page's
  // AI-derived segments immediately after that page's native segments (and in ascending page order
  // for pages with zero native text, such as scanned pages).
  const finalSegments: SourceSegment[] = [];
  const finalSegmentEvidence: SourceSegmentEvidence[] = [];
  const emittedAiSegmentIds: string[] = [];
  const emittedPages = new Set<number>();

  const flushAiSegmentsForPage = (pageNumber: number): void => {
    if (emittedPages.has(pageNumber)) {
      return;
    }
    emittedPages.add(pageNumber);
    const pendingForPage = pendingAiSegmentsByPage.get(pageNumber);
    if (!pendingForPage || pendingForPage.length === 0) {
      return;
    }
    for (const pending of pendingForPage) {
      const segmentId = mintDisjointUuid(usedIds);
      const rawEvidence = pending.buildEvidence(segmentId, resolveWarningIndex);
      const validatedEvidence = SourceSegmentEvidenceSchema.parse(rawEvidence);
      const projectedText = projectSourceSegmentText(validatedEvidence);
      finalSegments.push({
        id: segmentId,
        text: projectedText,
        locator: { kind: "pdf-page", pageNumber },
      });
      finalSegmentEvidence.push(validatedEvidence);
      emittedAiSegmentIds.push(segmentId);
    }
  };

  const pendingAiPagesSorted = [...pendingAiSegmentsByPage.keys()].sort((a, b) => a - b);
  let nextPendingAiPageIdx = 0;

  for (let i = 0; i < remappedNativePairs.length; i += 1) {
    const current = remappedNativePairs[i]!;
    const currentPage = current.pageNumber;

    // Emit any AI-only scanned pages that precede this native page.
    if (currentPage !== undefined) {
      while (
        nextPendingAiPageIdx < pendingAiPagesSorted.length &&
        pendingAiPagesSorted[nextPendingAiPageIdx]! < currentPage
      ) {
        flushAiSegmentsForPage(pendingAiPagesSorted[nextPendingAiPageIdx]!);
        nextPendingAiPageIdx += 1;
      }
    }

    finalSegments.push(current.segment);
    finalSegmentEvidence.push(current.evidence);

    const nextPage = remappedNativePairs[i + 1]?.pageNumber;
    if (currentPage !== undefined && nextPage !== currentPage) {
      flushAiSegmentsForPage(currentPage);
    }
  }

  while (nextPendingAiPageIdx < pendingAiPagesSorted.length) {
    flushAiSegmentsForPage(pendingAiPagesSorted[nextPendingAiPageIdx]!);
    nextPendingAiPageIdx += 1;
  }

  const finalUnresolvedVisuals: UnresolvedSourceVisual[] = pendingUnresolved.map((item) => ({
    ...item.unresolved,
    warningIndex: resolveWarningIndex(item.warningRef),
  }));

  const hasAnyExtractionLoss = finalSegmentEvidence.some(
    (ev) => (ev.extractionLosses?.length ?? 0) > 0,
  );

  let finalStatus: ExtractionStatus;
  if (finalSegments.length === 0) {
    if (!finalWarnings.some((w) => w.code === "NO_USABLE_TEXT")) {
      finalWarnings.push({
        code: "NO_USABLE_TEXT",
        message:
          finalUnresolvedVisuals.length > 0
            ? `No usable text or visual evidence was recovered; ${finalUnresolvedVisuals.length} visual target(s) remain unresolved.`
            : "Processed PDF contains no usable text or visual evidence.",
      });
    }
    finalStatus = "unusable";
  } else if (
    finalWarnings.length > 0 ||
    finalUnresolvedVisuals.length > 0 ||
    hasAnyExtractionLoss
  ) {
    finalStatus = "partial";
  } else {
    finalStatus = "ready";
  }

  const candidateDocument: SourceDocument = {
    id: nativeDocument.id,
    fileName: nativeDocument.fileName,
    format: "pdf",
    status: finalStatus,
    segments: finalSegments,
    warnings: finalWarnings,
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence: finalSegmentEvidence,
      visualAssets: nativeIngestion.visualAssets,
      auxiliaryContent: nativeIngestion.auxiliaryContent,
      unresolvedVisuals: finalUnresolvedVisuals,
    },
  };

  const validated = SourceDocumentSchema.safeParse(candidateDocument);
  if (!validated.success) {
    const issueSummary = validated.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new VisualNormalizationError(
      "CANONICAL_DOCUMENT_INVALID",
      `Normalized hybrid SourceDocument failed canonical validation: ${issueSummary}`,
      { cause: validated.error },
    );
  }

  return {
    document: validated.data,
    resolvedUnresolvedIds,
    retainedUnresolvedIds,
    emittedAiSegmentIds,
    suppressedDuplicateTextCount,
  };
}

function getUnresolvedPdfPage(unresolved: UnresolvedSourceVisual): number {
  if (unresolved.provenance.kind !== "pdf") {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      `Expected PDF provenance on unresolved visual "${unresolved.id}".`,
    );
  }
  return unresolved.provenance.pageNumber;
}
