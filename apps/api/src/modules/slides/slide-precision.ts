import { topicWords } from "../../services/documents/understanding/builder.js";
import type { Evidence } from "./slide-evidence.js";

// Keep number spellings as strings. Never turn 1.20 into 1.2 or use table
// coordinates, warning indexes, chart axes or extraction notes as measurements.
const numberPattern = /(?<![\p{L}\d])[-+−]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?(?:\s*%)?/gu;

// A range such as ≈10–20 carries one mark for both ends.
const approximationMark = /(?:[≈~∼]|\\approx)\s*(?:[-+−]?\d[\d.,]*\s*%?\s*[-–—]\s*)?$/u;

type Cited = { data: Partial<Evidence["data"]> }[];

interface Reading {
  unit: string;
  approximate: boolean;
  /** What the number counts or measures, from its unit, the next word or its headings. */
  labels: Set<string>;
  /** The same thing as the source writes it. */
  name?: string;
}

interface Heading {
  column: string;
  row: string;
}

// Ignore capitals in whole words, but never in symbols such as mW and MW or mbar and Mbar.
function foldCase(text: string) {
  return text.replace(/\p{L}+/gu, (word) =>
    /^(?:\p{L}\p{Ll}{2,}|\p{Lu}{4,})$/u.test(word) && !/^m(?:bar|mol|cal)$/iu.test(word)
      ? word.toLowerCase()
      : word,
  );
}

function label(word: string) {
  return foldCase(word).replace(/(?<=\p{Ll}{3})(?<!s)s$/u, "");
}

function nextWord(text: string) {
  return /^(?:[^\S\r\n]*|-)([%\p{L}°µ/²³]+)/u.exec(text)?.[1];
}

function headingLabels(text: string) {
  return (text.match(/[\p{L}°µ/²³]+/gu) ?? []).filter((word) => topicWords(word).length).map(label);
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

function tableHeadings(table: NonNullable<Evidence["data"]["table"]>) {
  const columns = new Map<number, string>();
  const rows = new Map<number, string>();
  const add = (names: Map<number, string>, from: number, span: number, text: string) => {
    for (let i = from; i < from + span; i++)
      names.set(i, ((names.get(i) ?? "") + " " + text).trim());
  };
  for (const { content, role, row, rowSpan, column, columnSpan } of table.cells) {
    if (content.state !== "text") continue;
    if (role === "header") add(columns, column, columnSpan, content.text);
    else add(rows, row, rowSpan, content.text);
  }
  return (row: number, column: number): Heading => ({
    column: columns.get(column) ?? "",
    row: [table.caption, rows.get(row)].filter(Boolean).join(" "),
  });
}

function readingsOf(cited: Cited) {
  const values = new Map<string, Reading[]>();
  function record(text: string, approximate: boolean, unit = "", heading?: Heading) {
    for (const match of text.matchAll(numberPattern)) {
      const value = match[0].replace(/\s+%$/u, "%");
      const next = nextWord(text.slice(match.index + match[0].length));
      const following = next && topicWords(next).length ? next : undefined;
      const word = nextWord(unit) ?? following;
      const readings = values.get(value) ?? [];
      readings.push({
        unit,
        approximate: approximate || approximationMark.test(text.slice(0, match.index)),
        labels: new Set([
          ...(word ? [label(word)] : []),
          ...headingLabels(heading ? heading.column + " " + heading.row : ""),
        ]),
        name: unit || following || heading?.column,
      });
      values.set(value, readings);
    }
  }

  function measurement(
    text: string,
    approximate: boolean,
    inheritedUnit?: string,
    heading?: Heading,
  ) {
    // Units can be part of a value, in a table header or on a chart axis.
    // Apply the same rule to exact readings and visual estimates.
    const inline = /^[-+−]?\d+(?:[.,]\d+)*\s*([%\p{L}°µ/²³]+)$/u.exec(text.trim())?.[1];
    const unit = inline ?? inheritedUnit?.trim();
    if (unit === "%") {
      record(text.trimEnd().endsWith("%") ? text : text.trimEnd() + "%", approximate, "", heading);
    } else record(text, approximate, unit, heading);
  }

  for (const { data } of cited) {
    const approximate = isApproximateItem(data);
    if (data.text) record(data.text, approximate);
    if (data.table) {
      const headerUnits = new Map<number, string>();
      const headingOf = tableHeadings(data.table);
      for (const cell of data.table.cells) {
        if (cell.role !== "header" || cell.content.state !== "text") continue;
        const unit = /\(([%\p{L}°µ/²³]+)\)\s*$/u.exec(cell.content.text)?.[1];
        if (unit && cell.columnSpan === 1) headerUnits.set(cell.column, unit);
      }
      for (const { content, role, row, column } of data.table.cells) {
        if (content.state !== "text" || role === "header") continue;
        measurement(content.text, approximate, headerUnits.get(column), headingOf(row, column));
      }
    }
    if (data.chart) {
      const { yAxis } = data.chart;
      for (const point of data.chart.observedValues) {
        const heading = {
          column: [yAxis?.label, point.series].filter(Boolean).join(" "),
          row: point.category,
        };
        if (point.precision === "approximate")
          measurement(point.estimate, true, yAxis?.unit, heading);
        else measurement(point.valueText, approximate, point.unit ?? yAxis?.unit, heading);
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

function withUnit(readings: Reading[] = [], after: string) {
  return readings.filter(
    ({ unit }) =>
      !unit ||
      (foldCase(after.slice(0, unit.length)) === foldCase(unit) &&
        !/^[\p{L}²³/]/u.test(after.slice(unit.length))),
  );
}

/**
 * Whether a number needs ≈. The readings that best match what the slide says it counts
 * decide, so an exact 3 plants cannot vouch for an uncertain 3 minutes. An exact reading
 * wins a tie.
 */
function needsMark(readings: Reading[], after: string, heading?: Heading) {
  const word = nextWord(after);
  const names = [...(word ? [label(word)] : []), ...headingLabels(heading?.column ?? "")];
  const row = headingLabels(heading?.row ?? "");
  const count = (labels: Set<string>, words: string[]) => words.filter((w) => labels.has(w)).length;
  const scores = readings.map(({ labels }) => count(labels, names) * 1000 + count(labels, row));
  const best = Math.max(...scores);
  return readings.every(({ approximate }, i) => approximate || scores[i]! < best);
}

/**
 * Numbers that need ≈, such as "12". When these passages also state the number exactly,
 * the entry names what the uncertain reading counts, such as "3 (minutes)".
 */
export function approximateNumbers(cited: Cited, text: string) {
  const present = new Set([...text.matchAll(numberPattern)].map(([n]) => n.replace(/\s*%$/u, "")));
  const result = new Set<string>();
  for (const [value, readings] of readingsOf(cited)) {
    if (!present.has(value.replace(/%$/u, ""))) continue;
    if (readings.every((reading) => reading.approximate)) result.add(value);
    else
      for (const { approximate, name } of readings)
        if (approximate && name && needsMark(readings, "", { column: name, row: "" }))
          result.add(`${value} (${name})`);
  }
  return [...result];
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
  return (line: string, heading?: Heading) => {
    for (const match of line.matchAll(numberPattern)) {
      const after = line.slice(match.index + match[0].length).trimStart();
      const readings = withUnit(values.get(match[0].replace(/\s+%$/u, "%")), after);
      if (!readings.length) return false;
      if (approximationMark.test(line.slice(0, match.index))) continue;
      if (needsMark(readings, after, heading)) return false;
    }
    return true;
  };
}
