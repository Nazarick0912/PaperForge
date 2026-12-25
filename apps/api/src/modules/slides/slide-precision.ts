import type { Evidence } from "./slide-evidence.js";

// Keep number spellings as strings. Never turn 1.20 into 1.2 or use table
// coordinates, warning indexes, chart axes or extraction notes as measurements.
const numberPattern = /(?<![\p{L}\d])[-+−]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?(?:\s*%)?/gu;

type Cited = { data: Partial<Evidence["data"]> }[];

interface Reading {
  unit: string;
  /** The first word of the unit or, without one, the word written after the number. */
  label?: string;
  approximate: boolean;
}

function firstWord(text: string) {
  return /^\s*([%\p{L}°µ/²³]+)/u.exec(text)?.[1]?.toLowerCase();
}

/**
 * Whether every number in this item needs ≈. Values marked as estimates inside
 * a chart, figure or equation are handled separately.
 */
export function isApproximateItem({
  text,
  table,
  equation,
  origin,
  uncertain,
  losses = [],
}: Partial<Evidence["data"]>) {
  // Native readers copy characters from the file. Their uncertainty is about reading order.
  if ((uncertain && origin !== "native") || (text && origin === "ai")) return true;
  if (equation) return Boolean(equation.isApproximate || losses.length);
  // Unreadable cells carry their own state, so that loss says nothing about the readable ones.
  // Without such a cell it could concern any value here. Limitations describe a whole image
  // or page, and the other losses change position or leave content out.
  const cellsExplainLoss = table?.cells.some(({ content }) => content.state === "unreadable");
  return losses.some(
    (reason) => reason === "other" || (reason === "unreadable-content" && !cellsExplainLoss),
  );
}

function readingsOf(cited: Cited) {
  const values = new Map<string, Reading[]>();
  function record(text: string, approximate: boolean, unit = "", labelled = true) {
    for (const match of text.matchAll(numberPattern)) {
      const value = match[0].replace(/\s+%$/u, "%");
      const label =
        firstWord(unit) ??
        (labelled ? firstWord(text.slice(match.index + match[0].length)) : undefined);
      const readings = values.get(value) ?? [];
      readings.push({ unit, label, approximate });
      values.set(value, readings);
    }
  }

  function measurement(text: string, approximate: boolean, inheritedUnit?: string) {
    // Units can be part of a value, in a table header or on a chart axis.
    // Apply the same rule to exact readings and visual estimates.
    const inline = /^[-+−]?\d+(?:[.,]\d+)*\s*([%\p{L}°µ/²³]+)$/u.exec(text.trim())?.[1];
    const unit = inline ?? inheritedUnit?.trim();
    if (unit === "%") {
      record(text.trimEnd().endsWith("%") ? text : text.trimEnd() + "%", approximate);
    } else record(text, approximate, unit);
  }

  for (const { data } of cited) {
    const approximate = isApproximateItem(data);
    // AI-read prose often repeats a table cell, so the word after its number is not a unit.
    if (data.text) record(data.text, approximate, "", !approximate);
    if (data.table) {
      const headerUnits = new Map<number, string>();
      for (const cell of data.table.cells) {
        if (cell.role !== "header" || cell.content.state !== "text") continue;
        const unit = /\(([%\p{L}°µ/²³]+)\)\s*$/u.exec(cell.content.text)?.[1];
        if (unit && cell.columnSpan === 1) headerUnits.set(cell.column, unit);
      }
      for (const { content, role, column } of data.table.cells) {
        if (content.state !== "text" || role === "header") continue;
        measurement(content.text, approximate, headerUnits.get(column));
      }
    }
    if (data.chart) {
      for (const point of data.chart.observedValues) {
        if (point.precision === "approximate")
          measurement(point.estimate, true, data.chart.yAxis?.unit);
        else measurement(point.valueText, approximate, point.unit ?? data.chart.yAxis?.unit);
      }
    }
    if (data.figure) {
      for (const component of data.figure.components) {
        if (component.approximateValue) record(component.approximateValue, true);
      }
    }
    if (data.equation) {
      record(data.equation.displayText ?? "", approximate);
      record(data.equation.latex?.source ?? "", approximate);
    }
  }
  return values;
}

/** Numbers that these passages only give as estimates or uncertain readings. */
export function approximateNumbers(cited: Cited) {
  return [...readingsOf(cited)].flatMap(([value, readings]) =>
    readings.every((reading) => reading.approximate) ? [value] : [],
  );
}

export function measurementSupport(cited: Cited, requireMatch = false) {
  if (
    !requireMatch &&
    !cited.some(
      ({ data }) =>
        data.chart ||
        data.table ||
        data.uncertain ||
        data.losses ||
        data.limitations ||
        data.origin === "ai" ||
        data.partial ||
        data.equation?.isApproximate ||
        data.figure,
    )
  )
    return () => true;

  const values = readingsOf(cited);
  return (line: string) => {
    for (const match of line.matchAll(numberPattern)) {
      const after = line.slice(match.index + match[0].length).trimStart();
      const readings = values
        .get(match[0].replace(/\s+%$/u, "%"))
        ?.filter(
          ({ unit }) =>
            !unit || (after.startsWith(unit) && !/^[\p{L}²³/]/u.test(after.slice(unit.length))),
        );
      if (!readings?.length) return false;
      if (line.slice(0, match.index).trimEnd().endsWith("≈")) continue;
      // An exact reading wins over an estimate of the same value. An estimate in
      // the unit written here still needs ≈ when the exact reading has another unit or none.
      const label = firstWord(after);
      const sameUnit = readings.filter((reading) => label && reading.label === label);
      if ((sameUnit.length ? sameUnit : readings).every((reading) => reading.approximate))
        return false;
    }
    return true;
  };
}
