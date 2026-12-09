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
      readonly limitations: readonly string[];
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
}

function buildFallbackText(rows: readonly RawOfficeTableRow[]): string | undefined {
  const lines: string[] = [];
  for (const row of rows) {
    const parts = row.cells.map((cell) => cell.text.trim()).filter((text) => text.length > 0);
    if (parts.length > 0) {
      lines.push(parts.join(" | "));
    }
  }
  const joined = lines.join("\n").trim();
  return joined.length > 0 ? joined : undefined;
}

/**
 * Maps a raw native OOXML table (DOCX `<w:tbl>` or PPTX `<a:tbl>`) into a strictly validated
 * canonical `SourceTable` with 1-based `(row, column)` anchors, complete non-overlapping grid
 * coverage, preserved exact cell strings, and explicit blank vs. present semantics.
 *
 * Handles:
 * - Horizontal spans (`gridSpan`) and vertical merges (`vMerge` restart/continue or `rowSpan`).
 * - DOCX `gridBefore` / `gridAfter` offsets and ragged row widths (padded with explicit `"empty"`
 *   cells plus an explicit `"layout-loss"` note).
 * - Conflicting continuation cells containing non-empty text (recorded as `"layout-loss"` rather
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
    return {
      kind: "unrepresentable",
      reason: "layout-loss",
      warningCode: "LAYOUT_UNCERTAIN",
      explanation: `Native table has ${rowCount} rows, exceeding the structured table limit of ${MAX_SOURCE_TABLE_ROWS} rows; recovered as plain text.`,
      fallbackText: buildFallbackText(raw.rows),
    };
  }

  const placedByRow: PlacedRawCell[][] = [];
  const rowWidths: number[] = [];
  let maxCols = 0;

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
      });
      colCursor += colSpan;
    }

    const totalRowCols = colCursor + gridAfter;
    rowWidths.push(totalRowCols);
    if (totalRowCols > maxCols) {
      maxCols = totalRowCols;
    }
    placedByRow.push(rowPlaced);
  }

  if (maxCols === 0) {
    return { kind: "empty" };
  }

  if (maxCols > MAX_SOURCE_TABLE_COLUMNS) {
    return {
      kind: "unrepresentable",
      reason: "layout-loss",
      warningCode: "LAYOUT_UNCERTAIN",
      explanation: `Native table has ${maxCols} columns, exceeding the structured table limit of ${MAX_SOURCE_TABLE_COLUMNS} columns; recovered as plain text.`,
      fallbackText: buildFallbackText(raw.rows),
    };
  }

  const totalSlots = rowCount * maxCols;
  if (totalSlots > MAX_SOURCE_TABLE_GRID_SLOTS) {
    return {
      kind: "unrepresentable",
      reason: "layout-loss",
      warningCode: "LAYOUT_UNCERTAIN",
      explanation: `Native table grid (${rowCount}x${maxCols} = ${totalSlots} slots) exceeds the structured table limit of ${MAX_SOURCE_TABLE_GRID_SLOTS} slots; recovered as plain text.`,
      fallbackText: buildFallbackText(raw.rows),
    };
  }

  const limitations: string[] = [];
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
            if (cont.text.trim().length > 0) {
              strayContinuationTexts.push(
                `row ${r2 + 1}, col ${cell.col + 1}: ${cont.text.trim()}`,
              );
            }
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
  const occupied = new Uint8Array(totalSlots);
  const cells: SourceTableCell[] = [];
  let hasReadableTextCell = false;
  let hasOverlapConflict = false;

  for (let r = 0; r < rowCount; r += 1) {
    for (const cell of placedByRow[r]!) {
      if (cell.horizontalContinue) {
        if (cell.text.trim().length > 0) {
          strayContinuationTexts.push(`row ${r + 1}, col ${cell.col + 1}: ${cell.text.trim()}`);
        }
        continue;
      }

      if (cell.verticalMerge === "continue") {
        // Check if this slot is already covered by a valid vMerge="restart" cell above.
        const slotIdx = r * maxCols + cell.col;
        if (occupied[slotIdx] === 1) {
          continue;
        }
        // Orphaned vMerge="continue" with no restart above: emit as an ordinary cell and record layout loss.
        extractionLosses.push({
          reason: "layout-loss",
          warningCode: "LAYOUT_UNCERTAIN",
          explanation: `Orphaned vertical-merge continuation cell at row ${r + 1}, column ${cell.col + 1} was normalized as a standalone cell.`,
        });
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
          occupied[rr * maxCols + cc] = 1;
        }
      }

      const isText = cell.text.trim().length > 0;
      if (isText) {
        hasReadableTextCell = true;
      }

      cells.push({
        row: r + 1,
        column: cell.col + 1,
        rowSpan,
        columnSpan: colSpan,
        role: isRowHeader(r) ? "header" : "data",
        content: isText ? { state: "text", text: cell.text } : { state: "empty" },
      });
    }

    if (hasOverlapConflict) {
      break;
    }
  }

  if (hasOverlapConflict) {
    return {
      kind: "unrepresentable",
      reason: "layout-loss",
      warningCode: "LAYOUT_UNCERTAIN",
      explanation:
        "Native table contains overlapping merged cell spans that cannot be represented as a clean rectangular grid; recovered as plain text.",
      fallbackText: buildFallbackText(raw.rows),
    };
  }

  if (strayContinuationTexts.length > 0) {
    extractionLosses.push({
      reason: "layout-loss",
      warningCode: "LAYOUT_UNCERTAIN",
      explanation: `Non-empty text inside merged continuation cells could not be placed separately without overlapping spans (${strayContinuationTexts.slice(0, 3).join("; ")}).`,
    });
  }

  // Explicitly fill any remaining uncovered grid slots (e.g. ragged rows or gridBefore/gridAfter) as `"empty"`.
  let paddedRaggedCells = 0;
  for (let r = 0; r < rowCount; r += 1) {
    for (let c = 0; c < maxCols; c += 1) {
      if (occupied[r * maxCols + c] === 0) {
        occupied[r * maxCols + c] = 1;
        cells.push({
          row: r + 1,
          column: c + 1,
          rowSpan: 1,
          columnSpan: 1,
          role: isRowHeader(r) ? "header" : "data",
          content: { state: "empty" },
        });
        paddedRaggedCells += 1;
      }
    }
  }

  const hasRaggedWidths = rowWidths.some((width) => width !== maxCols);
  if (paddedRaggedCells > 0 && hasRaggedWidths) {
    limitations.push(
      `Ragged table row widths were padded with ${paddedRaggedCells} explicit empty cell(s) to form a ${rowCount}x${maxCols} grid.`,
    );
    extractionLosses.push({
      reason: "layout-loss",
      warningCode: "LAYOUT_UNCERTAIN",
      explanation: `Native table had inconsistent row column counts; padded ${paddedRaggedCells} missing grid coordinate(s) as explicit empty cells.`,
    });
  }

  if (!hasReadableTextCell) {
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
    return {
      kind: "unrepresentable",
      reason: "layout-loss",
      warningCode: "LAYOUT_UNCERTAIN",
      explanation: `Native table structure failed canonical table validation (${parsed.error.issues[0]?.message ?? "invalid grid"}); recovered as plain text.`,
      fallbackText: buildFallbackText(raw.rows),
    };
  }

  return {
    kind: "table",
    table: parsed.data,
    limitations,
    extractionLosses,
  };
}
