import {
  MAX_SOURCE_TABLE_COLUMNS,
  MAX_SOURCE_TABLE_GRID_SLOTS,
  MAX_SOURCE_TABLE_ROWS,
  SourceTableSchema,
  type ExtractionWarningCode,
  type SourceEvidenceExtractionLossReason,
  type SourceTable,
  type SourceTableCell,
} from "@paperforge/shared";
import { TABLE_CONTENT_OMITTED } from "../source-markers.js";

export interface RawOfficeTableCell {
  /** Number of columns spanned by this cell (`>= 1`). */
  readonly colSpan: number;
  /** Number of rows spanned by this cell (`>= 1`, if explicitly declared such as PPTX `rowSpan`). */
  readonly explicitRowSpan?: number;
  /** Vertical merge semantics (`"none"` | `"restart"` | `"continue"`). */
  readonly verticalMerge: "none" | "restart" | "continue";
  /** Horizontal merge continuation flag (used by PPTX `hMerge="1"`). */
  readonly horizontalContinue?: boolean;
  /** Exact extracted cell text (empty string if blank). */
  readonly text: string;
  /** The source cell contained content the canonical cell cannot faithfully represent. */
  readonly unreadable?: boolean;
  /** The source cell also contained an embedded visual (drawing/picture/object) not read as text. */
  readonly hasOmittedVisual?: boolean;
}

export interface RawOfficeTableRow {
  /** Whether the document explicitly marked this row as a header row (e.g. DOCX `w:tblHeader`). */
  readonly isExplicitHeader: boolean;
  /** Leading omitted grid columns (`w:gridBefore`), defaulting to 0. */
  readonly gridBefore?: number;
  /** Trailing omitted grid columns (`w:gridAfter`), defaulting to 0. */
  readonly gridAfter?: number;
  readonly cells: readonly RawOfficeTableCell[];
}

export interface RawOfficeTable {
  readonly rows: readonly RawOfficeTableRow[];
  readonly caption?: string;
  readonly gridColumnCount?: number;
}

export interface OfficeTableLossNote {
  readonly reason: SourceEvidenceExtractionLossReason;
  readonly warningCode: ExtractionWarningCode;
  readonly explanation: string;
}

export type MappedOfficeTableResult =
  | {
      readonly kind: "table";
      readonly table: SourceTable;
      readonly extractionLosses: readonly OfficeTableLossNote[];
    }
  | {
      readonly kind: "empty";
    }
  | {
      readonly kind: "unrepresentable";
      readonly reason: SourceEvidenceExtractionLossReason;
      readonly warningCode: ExtractionWarningCode;
      readonly explanation: string;
      /** Recoverable row-ordered text lines when a table exceeds structural bounds or fails merge geometry. */
      readonly fallbackText?: string;
    };

interface PlacedRawCell {
  readonly row: number; // 0-based
  readonly col: number; // 0-based
  readonly colSpan: number;
  readonly explicitRowSpan?: number;
  readonly verticalMerge: "none" | "restart" | "continue";
  readonly horizontalContinue: boolean;
  readonly text: string;
  readonly unreadable?: boolean;
  readonly hasOmittedVisual?: boolean;
}

function buildFallbackText(rows: readonly RawOfficeTableRow[]): string | undefined {
  const lines: string[] = [];
  for (const row of rows) {
    const parts = row.cells.map((cell) => cell.text).filter((text) => text.trim().length > 0);
    if (parts.length > 0) {
      lines.push(parts.join(" | "));
    }
  }
  const joined = lines.join("\n");
  return joined.length > 0 ? joined : undefined;
}

function tableFallback(
  rows: readonly RawOfficeTableRow[],
  explanation: string,
): Extract<MappedOfficeTableResult, { kind: "unrepresentable" }> {
  const fallbackText = buildFallbackText(rows);
  const hasUnreadableCells = rows.some((row) => row.cells.some((cell) => cell.unreadable));
  return {
    kind: "unrepresentable",
    reason: "layout-loss",
    warningCode: "LAYOUT_UNCERTAIN",
    explanation: hasUnreadableCells ? `${explanation} ${TABLE_CONTENT_OMITTED}` : explanation,
    fallbackText,
  };
}

/**
 * Maps a raw native OOXML table (DOCX `<w:tbl>` or PPTX `<a:tbl>`) into a strictly validated
 * canonical `SourceTable` with 1-based `(row, column)` anchors, complete non-overlapping grid
 * coverage, preserved exact cell strings, and explicit blank vs. present semantics.
 *
 * Handles:
 * - Horizontal spans (`gridSpan`) and vertical merges (`vMerge` restart/continue or `rowSpan`).
 * - DOCX `gridBefore` / `gridAfter` offsets and ragged rows, falling back to text if slots are absent.
 * - Conflicting continuation cells containing non-empty text (recorded as `"omitted-content"` rather
 *   than silently dropped or creating invalid overlapping spans).
 * - Tables exceeding `SourceTableSchema` bounds (`500` rows, `100` cols, `10,000` slots) or
 *   containing zero readable text cells.
 */
export function mapOfficeTableToSourceTable(raw: RawOfficeTable): MappedOfficeTableResult {
  if (raw.rows.length === 0) {
    return { kind: "empty" };
  }

  const rowCount = raw.rows.length;
  if (rowCount > MAX_SOURCE_TABLE_ROWS) {
    return tableFallback(
      raw.rows,
      `Native table has ${rowCount} rows, exceeding the structured table limit of ${MAX_SOURCE_TABLE_ROWS} rows.`,
    );
  }

  const placedByRow: PlacedRawCell[][] = [];
  let maxCols = raw.gridColumnCount ?? 0;

  for (let r = 0; r < rowCount; r += 1) {
    const row = raw.rows[r]!;
    const gridBefore = Math.max(0, row.gridBefore ?? 0);
    const gridAfter = Math.max(0, row.gridAfter ?? 0);
    let colCursor = gridBefore;
    const rowPlaced: PlacedRawCell[] = [];

    for (const cell of row.cells) {
      const colSpan = Math.max(1, Number.isInteger(cell.colSpan) ? cell.colSpan : 1);
      rowPlaced.push({
        row: r,
        col: colCursor,
        colSpan,
        explicitRowSpan: cell.explicitRowSpan,
        verticalMerge: cell.verticalMerge,
        horizontalContinue: cell.horizontalContinue === true,
        text: cell.text,
        unreadable: cell.unreadable,
        hasOmittedVisual: cell.hasOmittedVisual,
      });
      colCursor += colSpan;
    }

    const totalRowCols = colCursor + gridAfter;
    if (totalRowCols > maxCols) {
      maxCols = totalRowCols;
    }
    placedByRow.push(rowPlaced);
  }

  if (maxCols === 0) {
    return { kind: "empty" };
  }

  if (maxCols > MAX_SOURCE_TABLE_COLUMNS) {
    return tableFallback(
      raw.rows,
      `Native table has ${maxCols} columns, exceeding the structured table limit of ${MAX_SOURCE_TABLE_COLUMNS} columns.`,
    );
  }

  const totalSlots = rowCount * maxCols;
  if (totalSlots > MAX_SOURCE_TABLE_GRID_SLOTS) {
    return tableFallback(
      raw.rows,
      `Native table grid (${rowCount}x${maxCols} = ${totalSlots} slots) exceeds the structured table limit of ${MAX_SOURCE_TABLE_GRID_SLOTS} slots.`,
    );
  }

  const extractionLosses: OfficeTableLossNote[] = [];

  const hasExplicitHeaderRow = raw.rows.some((row) => row.isExplicitHeader);
  const firstRowHasText = raw.rows[0]!.cells.some((cell) => cell.text.trim().length > 0);

  const isRowHeader = (rowIndex: number): boolean => {
    if (hasExplicitHeaderRow) {
      return raw.rows[rowIndex]!.isExplicitHeader;
    }
    return rowIndex === 0 && rowCount >= 2 && firstRowHasText;
  };

  // Pre-compute rowSpan for vertical merge origins (`vMerge="restart"` or explicit `rowSpan`).
  const computedRowSpans = new Map<PlacedRawCell, number>();
  const strayContinuationTexts: string[] = [];

  for (let r = 0; r < rowCount; r += 1) {
    for (const cell of placedByRow[r]!) {
      if (cell.horizontalContinue || cell.verticalMerge === "continue") {
        continue;
      }

      let rowSpan = Math.max(
        1,
        cell.explicitRowSpan !== undefined && Number.isInteger(cell.explicitRowSpan)
          ? cell.explicitRowSpan
          : 1,
      );

      if (cell.verticalMerge === "restart") {
        let span = 1;
        for (let r2 = r + 1; r2 < rowCount; r2 += 1) {
          const cont = placedByRow[r2]!.find(
            (candidate) => candidate.col === cell.col && candidate.colSpan === cell.colSpan,
          );
          if (cont && cont.verticalMerge === "continue") {
            span += 1;
          } else {
            break;
          }
        }
        rowSpan = Math.max(rowSpan, span);
      }

      if (r + rowSpan > rowCount) {
        rowSpan = rowCount - r;
        extractionLosses.push({
          reason: "layout-loss",
          warningCode: "LAYOUT_UNCERTAIN",
          explanation: `Clamped an out-of-bounds vertical cell span starting at row ${r + 1}, column ${cell.col + 1}.`,
        });
      }

      computedRowSpans.set(cell, rowSpan);
    }
  }

  // Track grid occupancy strictly so overlapping spans or malformed merges are caught deterministically.
  const occupied = new Uint16Array(totalSlots);
  const cells: SourceTableCell[] = [];
  let hasReadableTextCell = false;
  let hasOverlapConflict = false;
  let unreadableCells = 0;
  let visualLossCells = 0;

  for (let r = 0; r < rowCount; r += 1) {
    for (const cell of placedByRow[r]!) {
      if (cell.horizontalContinue) {
        return tableFallback(
          raw.rows,
          `Native table has an orphaned horizontal-merge continuation at row ${r + 1}, column ${cell.col + 1}.`,
        );
      }

      if (cell.verticalMerge === "continue") {
        // Check if this slot is already covered by a valid vMerge="restart" cell above.
        const slotIdx = r * maxCols + cell.col;
        const anchor = occupied[slotIdx];
        if (anchor) {
          if (cell.text.trim().length > 0 || cell.unreadable) {
            strayContinuationTexts.push(`row ${r + 1}, col ${cell.col + 1}`);
          }
          if (occupied.subarray(slotIdx, slotIdx + cell.colSpan).every((slot) => slot === anchor)) {
            continue;
          }
          hasOverlapConflict = true;
          break;
        }
        return tableFallback(
          raw.rows,
          `Native table has an orphaned vertical-merge continuation at row ${r + 1}, column ${cell.col + 1}.`,
        );
      }

      const rowSpan = computedRowSpans.get(cell) ?? 1;
      const colSpan = cell.colSpan;

      let overlaps = false;
      for (let rr = r; rr < r + rowSpan; rr += 1) {
        for (let cc = cell.col; cc < cell.col + colSpan; cc += 1) {
          if (cc >= maxCols || occupied[rr * maxCols + cc] !== 0) {
            overlaps = true;
            break;
          }
        }
        if (overlaps) break;
      }

      if (overlaps) {
        hasOverlapConflict = true;
        break;
      }

      for (let rr = r; rr < r + rowSpan; rr += 1) {
        for (let cc = cell.col; cc < cell.col + colSpan; cc += 1) {
          occupied[rr * maxCols + cc] = cells.length + 1;
        }
      }

      const isText = !cell.unreadable && cell.text.trim().length > 0;
      if (cell.unreadable) {
        unreadableCells += 1;
      }
      if (isText) {
        hasReadableTextCell = true;
        if (cell.hasOmittedVisual) {
          visualLossCells += 1;
        }
      }

      cells.push({
        row: r + 1,
        column: cell.col + 1,
        rowSpan,
        columnSpan: colSpan,
        role: isRowHeader(r) ? "header" : "data",
        content: cell.unreadable
          ? { state: "unreadable" }
          : isText
            ? { state: "text", text: cell.text }
            : { state: "empty" },
      });
    }

    if (hasOverlapConflict) {
      break;
    }
  }

  if (hasOverlapConflict) {
    return tableFallback(raw.rows, "Native table has overlapping merged cell spans.");
  }

  if (strayContinuationTexts.length > 0) {
    extractionLosses.push({
      reason: "omitted-content",
      warningCode: "OMITTED_VISUAL_CONTENT",
      explanation: `Content inside merged continuation cells could not be placed separately without overlapping spans (${strayContinuationTexts.slice(0, 3).join("; ")}).`,
    });
  }

  if (occupied.includes(0)) {
    return tableFallback(
      raw.rows,
      "Native table has absent grid slots that cannot be represented in a rectangular table.",
    );
  }

  if (unreadableCells > 0) {
    extractionLosses.push({
      reason: "unreadable-content",
      warningCode: "UNREADABLE_CONTENT",
      explanation: `${unreadableCells} native table cell(s) contain unsupported content; marked unreadable.`,
    });
  }

  if (visualLossCells > 0) {
    extractionLosses.push({
      reason: "omitted-content",
      warningCode: "OMITTED_VISUAL_CONTENT",
      explanation: `${visualLossCells} native table cell(s) contained embedded visuals that were not read.`,
    });
  }

  if (!hasReadableTextCell && extractionLosses.length === 0) {
    return { kind: "empty" };
  }

  const candidate: SourceTable = {
    rowCount,
    columnCount: maxCols,
    cells,
    ...(raw.caption !== undefined && raw.caption.trim().length > 0
      ? { caption: raw.caption.trim() }
      : {}),
  };

  const parsed = SourceTableSchema.safeParse(candidate);
  if (!parsed.success) {
    return tableFallback(
      raw.rows,
      `Native table structure failed canonical table validation (${parsed.error.issues[0]?.message ?? "invalid grid"}).`,
    );
  }

  return {
    kind: "table",
    table: parsed.data,
    extractionLosses,
  };
}
