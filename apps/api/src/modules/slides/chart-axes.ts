import type { SourceTable } from "@paperforge/shared";

/** A table whose row and column labels are known, without relying on header roles alone. */
export interface Matrix {
  columns: string[];
  rows: { label: string; cells: string[] }[];
  /** The part of a word each letter label completes, such as "pla" for the third letter of plan. */
  columnPrefixes: (string | undefined)[];
  rowPrefixes: (string | undefined)[];
}

const unreadable = "\uFFFD";
const measurement = /^(?:[≈~∼]\s*)?[-+−]?\d[\d.,]*(?:[eE][+-]?\d+)?\s*[%\p{L}°µ/²³]*$/u;
const marker = /^(?:|#|ε|ϵ|∅|λ|""|[-–—_])$/u;

const isMeasurement = (text: string) => measurement.test(text);

/** Any cell that starts like a value, including limits such as "<1 mg" and "at least 5". */
function isValue(text: string) {
  if (/^<\/?\p{L}+>$/u.test(text)) return false;
  return (
    /[<>≤≥≦≧±]/u.test(text) ||
    /^[^\p{L}\p{N}]*(?:(?:about|around|approx\w*\.?|roughly|over|under|above|below|up to|at (?:least|most)|(?:less|more|fewer|greater) than)\s+)?\d/iu.test(
      text,
    )
  );
}

/** Labels along one side. Only the empty prefix at its start may be blank. */
function isAxis(labels: string[]) {
  return (
    labels.some((label) => /[\p{L}]/u.test(label)) &&
    labels.every(
      (label, i) =>
        label !== unreadable && !isValue(label) && (label !== "" || !i || labels.length === 1),
    )
  );
}

/** The row that holds the column labels when the source marks none as a header. */
function axisRow(rows: string[][]): number | undefined {
  if (rows.length < 2 || rows[0]!.length < 2) return;
  const [first, last] = [rows[0]!, rows.at(-1)!];
  const values = (row: string[]) => row.slice(1);
  if (isAxis(values(first)) && !isValue(first[0]!)) {
    const measured = rows.slice(1).some((row) => values(row).some(isMeasurement));
    return measured ? 0 : undefined;
  }
  // A matrix can have its labels along the bottom. A closing remark in a table is not an axis.
  const body = rows.slice(0, -1);
  if (
    marker.test(last[0]!) &&
    isAxis(values(last)) &&
    body.every((row) => !isValue(row[0]!) && values(row).every((c) => !c || isMeasurement(c)))
  )
    return rows.length - 1;
}

/**
 * Letters that spell a word from an empty start, as in an edit-distance matrix. Each one stands for
 * the word up to that letter. Without the empty start the direction is unknown.
 */
function prefixes(labels: string[]): (string | undefined)[] {
  const none = labels.map(() => undefined);
  const backwards = !marker.test(labels[0] ?? "") && marker.test(labels.at(-1) ?? "x");
  const ordered = backwards ? [...labels].reverse() : labels;
  const [start, ...letters] = ordered;
  if (start === undefined || !marker.test(start) || letters.length < 2) return none;
  if (!letters.every((letter) => /^\p{L}\p{M}*$/u.test(letter))) return none;
  const spelled = [undefined, ...letters.map((_, i) => letters.slice(0, i + 1).join(""))];
  return backwards ? spelled.reverse() : spelled;
}

function cellTexts(table: SourceTable) {
  const texts = Array.from({ length: table.rowCount }, () =>
    Array.from({ length: table.columnCount }, () => ""),
  );
  const headers = texts.map((row) => row.map(() => false));
  for (const { content, role, row, rowSpan, column, columnSpan } of table.cells)
    for (let r = row - 1; r < Math.min(row - 1 + rowSpan, table.rowCount); r++)
      for (let c = column - 1; c < Math.min(column - 1 + columnSpan, table.columnCount); c++) {
        texts[r]![c] =
          content.state === "text"
            ? content.text.replace(/\s+/gu, " ").trim()
            : content.state === "empty"
              ? ""
              : unreadable;
        headers[r]![c] = role === "header";
      }
  return { texts, headers };
}

/** The one-based row of column labels in a table whose cells all have the role "data". */
export function unmarkedHeaderRow(table: SourceTable): number | undefined {
  if (table.cells.some(({ role }) => role === "header")) return;
  const row = axisRow(cellTexts(table).texts);
  return row === undefined ? undefined : row + 1;
}

function matrixOf(columns: string[], rows: string[][]): Matrix {
  return {
    columns: columns.slice(1),
    columnPrefixes: prefixes(columns.slice(1)),
    rows: rows.map(([label, ...cells]) => ({ label: label!, cells })),
    rowPrefixes: prefixes(rows.map(([label]) => label!)),
  };
}

/** Reads a table by the labels of its first column and of its first or last row. */
export function readMatrix(table: SourceTable): Matrix | undefined {
  const { texts, headers } = cellTexts(table);
  if (table.columnCount < 2) return;
  const marked = texts.flatMap((row, r) =>
    row.slice(1).some(Boolean) && row.every((text, c) => !c || !text || headers[r]![c]) ? [r] : [],
  );
  if (marked.length > 1) return;
  // A header role in the first column only marks a row label.
  const unmarked = !headers.some((row) => row.slice(1).some(Boolean));
  const labels = marked[0] ?? (unmarked ? axisRow(texts) : undefined);
  if (labels === undefined) return;
  const matrix = matrixOf(
    texts[labels]!,
    texts.filter((_, r) => r !== labels),
  );
  // An ordinary table is already read by its marked header.
  const rowLabels = headers.some((row, r) => r !== labels && row[0]);
  const spelled = [...matrix.columnPrefixes, ...matrix.rowPrefixes].some(Boolean);
  return !marked.length || rowLabels || spelled ? matrix : undefined;
}

/** The same reading for lines of text, when their labels run along the bottom. */
export function readTextMatrix(lines: string[][]): Matrix | undefined {
  const at = axisRow(lines);
  return at ? matrixOf(lines[at]!, lines.slice(0, at)) : undefined;
}
