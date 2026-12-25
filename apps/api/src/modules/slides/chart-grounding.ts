import type { SlideChart } from "@paperforge/shared";
import type { Passages } from "./compatible-request.js";
import type { Evidence } from "./slide-evidence.js";
import { isApproximateItem } from "./slide-precision.js";
import { knownUnit, normalize, words } from "./source-text.js";

type Item = { data: Partial<Evidence["data"]> };
/** One value the source states, with the unit and precision written beside it. */
type Reading = { value: number; text: string; unit?: string; approximate: boolean };
type Series = SlideChart["series"][number];

const number = "[-+−]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?";
const numberPattern = new RegExp(
  `(?<![\\p{L}\\d.,])(?:(?<mark>[≈~∼])\\s*)?(?<number>${number})(?![\\d]|[.,]\\d)(?:[ \\t]?(?<unit>%|°[CF]|[\\p{L}µ]+(?:/[\\p{L}µ]+[²³]?)?[²³]?))?`,
  "gu",
);
const hedge =
  /\b(?:about|around|approximately|approx\.?|roughly|nearly|almost|estimated(?: at)?)\s*$/iu;

function toNumber(text: string) {
  return Number(text.replaceAll(",", "").replace("−", "-").replace(/^\+/u, ""));
}

/** Units a chart must repeat. Words such as "days" or "plants" only say what is counted. */
function isUnit(text: string) {
  return (
    knownUnit.test(text) ||
    /[/%°]/u.test(text) ||
    /^(?:min|h|hrs?|t|ha|mol|V|N|kWh|[kMG]Hz|dB|[kMG]bps)$/u.test(text)
  );
}

function unitOf(text: string | undefined) {
  if (!text) return;
  const suffix = /(?:\(|\[|\bin\s+|\/\s+)([%\p{L}°µ/²³]+)[\])]?\s*$/u.exec(text)?.[1];
  const last = text.trim().split(/\s+/u).at(-1)!;
  // "Group B" ends in a name, not in bytes.
  return suffix ?? (isUnit(last) && !/^\p{Lu}$/u.test(last) ? last : undefined);
}

function withoutUnit(text: string) {
  const unit = unitOf(text);
  if (!unit) return normalize(text);
  const at = text.lastIndexOf(unit);
  return normalize(text.slice(0, at).replace(/(?:[([]|\bin|\/)\s*$/u, ""));
}

export function readings(text: string, approximate = false, inherited?: string) {
  return [...text.matchAll(numberPattern)].map((match) => {
    const { mark, number: digits, unit } = match.groups!;
    // "12 plants" counts plants. Only a real unit can disagree with the axis.
    const own = unit && isUnit(unit) ? unit : undefined;
    return {
      start: match.index,
      end: match.index + (mark ? match[0].indexOf(digits!) : 0) + digits!.length,
      value: toNumber(digits!),
      text: digits!,
      unit: own ?? inherited,
      approximate: approximate || !!mark || hedge.test(text.slice(0, match.index)),
    };
  });
}

/** Whether two labels name the same row, such as "1,000" and "1000" or "10 min" and "10". */
function sameLabel(a: string, b: string) {
  if (normalize(a) === normalize(b)) return true;
  const [x, y] = [a, b].map((text) => {
    const [reading, ...rest] = readings(text);
    const only = reading && !rest.length && /^[≈~∼]?\s*[-+−]?[\d.,]+\s*\S*$/u.test(text.trim());
    return only ? { ...reading, unit: unitOf(text) ?? reading.unit } : undefined;
  });
  return !!x && !!y && x.value === y.value && (!x.unit || !y.unit || x.unit === y.unit);
}

/** A table from the source, or lines of text laid out as one. */
type Grid = { header: string[]; rows: string[][]; caption: string; approximate: boolean };

export function sourceGrids(evidence: Item[]): Grid[] {
  return evidence.flatMap(({ data }) => {
    if (!data.table) return [];
    const header: string[] = [];
    const rows = new Map<number, string[]>();
    for (const { content, role, row, rowSpan, column, columnSpan } of data.table.cells) {
      const text = content.state === "text" ? content.text : "";
      for (let c = column; c < column + columnSpan; c++) {
        if (role === "header") header[c] = ((header[c] ?? "") + " " + text).trim();
        else
          for (let r = row; r < row + rowSpan; r++) {
            const cells = rows.get(r) ?? [];
            cells[c] = text;
            rows.set(r, cells);
          }
      }
    }
    const width = Math.max(header.length, ...[...rows.values()].map((cells) => cells.length));
    const full = (cells: string[]) => Array.from({ length: width }, (_, i) => cells[i] ?? "");
    return [
      {
        header: full(header),
        rows: [...rows.values()].map(full),
        caption: data.table.caption ?? "",
        approximate: isApproximateItem(data),
      },
    ];
  });
}

/** Reads runs of lines whose cells are separated by bars, tabs or wide gaps. */
export function textGrids(text: string, approximate = false): Grid[] {
  const split = (line: string) => {
    const cells = line.includes("|")
      ? line
          .trim()
          .replace(/^\||\|$/gu, "")
          .split("|")
      : line.trim().split(/\t| {2,}/u);
    return cells.map((cell) => cell.trim());
  };
  const grids: Grid[] = [];
  const lines = text.split("\n");
  let run: string[][] = [];
  lines.concat("").forEach((line, i) => {
    const cells = split(line);
    if (cells.length > 1 && (!run.length || cells.length === run[0]!.length)) {
      if (!cells.every((cell) => /^:?-+:?$/u.test(cell))) run.push(cells);
      return;
    }
    if (run.length > 1)
      grids.push({
        header: run[0]!,
        rows: run.slice(1),
        caption: lines[i - run.length - 1] ?? "",
        approximate,
      });
    run = cells.length > 1 ? [cells] : [];
  });
  return grids;
}

/** The columns that name every one of these labels. A value that equals a label names nothing. */
function labelColumns(
  grid: Grid,
  labels: string[],
  same: (cell: string, label: string) => boolean,
) {
  return grid.header.flatMap((_, column) =>
    labels.every((label) => grid.rows.some((cells) => same(cells[column]!, label))) ? [column] : [],
  );
}

function gridReadings(grid: Grid, { categories, series }: SlideChart): Reading[][][] {
  const isSeries = (text: string, name: string) =>
    !!text && (normalize(text) === normalize(name) || withoutUnit(text) === withoutUnit(name));
  const categoryColumns = labelColumns(grid, categories, sameLabel);
  const seriesColumns = labelColumns(
    grid,
    series.map(({ name }) => name),
    isSeries,
  );
  const reading = (row: string[], column: number, name = "") => {
    const unit = unitOf(grid.header[column]) ?? unitOf(name) ?? unitOf(grid.caption);
    const all = readings(row[column]!, grid.approximate, unit);
    // A cell such as "12 of 30" does not hold one value.
    return all.length === 1 ? all : [];
  };
  return series.map(({ name }) =>
    categories.map((category) =>
      grid.rows.flatMap((row) =>
        grid.header.flatMap((heading, column) => {
          const down =
            isSeries(heading, name) &&
            categoryColumns.some((c) => c !== column && sameLabel(row[c]!, category));
          if (down) return reading(row, column);
          const named = sameLabel(heading, category)
            ? seriesColumns.find((c) => c !== column && isSeries(row[c]!, name))
            : undefined;
          return named === undefined ? [] : reading(row, column, row[named]);
        }),
      ),
    ),
  );
}

function chartReadings(data: Item["data"], series: Series, category: string, only: boolean) {
  const { chart } = data;
  if (!chart) return [];
  const approximate = isApproximateItem(data);
  return chart.observedValues.flatMap((point): Reading[] => {
    if (!sameLabel(point.category, category)) return [];
    // A chart with one unnamed series is described by its axis or its title.
    const names = point.series
      ? [point.series]
      : only
        ? [chart.yAxis?.label, chart.title, ...(chart.seriesLabels ?? [])]
        : [];
    if (!names.some((name) => name && withoutUnit(name) === withoutUnit(series.name))) return [];
    const estimated = point.precision === "approximate";
    const [value, ...rest] = readings(
      estimated ? point.estimate : point.valueText,
      estimated || approximate,
      (estimated ? undefined : point.unit) ?? chart.yAxis?.unit,
    );
    return value && !rest.length ? [value] : [];
  });
}

export type Mention = { start: number; end: number; index: number };
/** Finds whole labels, longest first, so "Web server" never matches inside "Web server 1". */
export function mentions(text: string, labels: string[]): Mention[] {
  const taken: Mention[] = [];
  const order = labels.map((label, index) => ({ label, index }));
  order.sort((a, b) => b.label.length - a.label.length);
  for (const { label, index } of order) {
    const numeric = readings(label);
    if (numeric.length === 1 && /^[-+−]?[\d.,]+/u.test(label.trim())) {
      // A year or an input size may be written with other separators.
      for (const r of readings(text)) {
        const unit = numeric[0]!.unit;
        if (r.value !== numeric[0]!.value || (unit && r.unit && unit !== r.unit)) continue;
        const tail = label.trim().replace(/^[-+−]?[\d.,]+\s*/u, "");
        if (tail && !text.slice(r.end).trimStart().toLowerCase().startsWith(tail.toLowerCase()))
          continue;
        if (!taken.some((m) => r.start < m.end && m.start < r.end))
          taken.push({ start: r.start, end: r.end, index });
      }
      continue;
    }
    const pattern = label
      .trim()
      .split(/\s+/u)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
      .join("\\s+");
    const exact = label.trim().length < 3 ? "gu" : "giu";
    for (const match of text.matchAll(
      new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, exact),
    )) {
      const mention = { start: match.index, end: match.index + match[0].length, index };
      if (!taken.some((m) => mention.start < m.end && m.start < mention.end)) taken.push(mention);
    }
  }
  return taken.sort((a, b) => a.start - b.start);
}

/**
 * Pairs names with values in one statement. Only orders that leave no doubt count: one of each,
 * strict alternation, or a list of names followed by an equally long list of values.
 */
function pair<V extends { start: number }>(names: Mention[], values: V[]): [number, V][] {
  if (!names.length || names.length !== values.length) return [];
  if (new Set(names.map(({ index }) => index)).size !== names.length) return [];
  const order = [
    ...names.map(({ start }) => ({ start, kind: "n" })),
    ...values.map(({ start }) => ({ start, kind: "v" })),
  ]
    .sort((a, b) => a.start - b.start)
    .map(({ kind }) => kind)
    .join("");
  if (!/^(?:(?:nv)+|(?:vn)+|(n+)(v+)|(v+)(n+))$/u.test(order)) return [];
  return names.map(({ index }, i) => [index, values[i]!]);
}

/** Words that say what a chart measures, without its unit. */
function measureWords(chart: SlideChart, series: Series) {
  const generic = new Set(["the", "of", "per", "and", "by", "in", "for", "a", "an", "value"]);
  return [series.name, chart.yLabel ?? ""]
    .flatMap((text) => words(withoutUnit(text)))
    .filter((word) => !generic.has(word));
}

function proseReadings(chart: SlideChart, texts: { text: string; approximate: boolean }[]) {
  const { categories, series } = chart;
  const found = series.map(() => categories.map(() => [] as (Reading & { named: boolean })[]));
  const names = series.map(({ name }) => name.replace(/\s*[([][^)\]]*[)\]]\s*$/u, ""));
  const single = series.length === 1;
  const measures = series.map((entry) => measureWords(chart, entry));
  const unit = chartUnit(chart, series[0]!);

  for (const { text, approximate } of texts) {
    // The line above a list or the heading of a section says what the values below it are.
    let context = "";
    let heading = undefined as string[] | undefined;
    for (const line of text.split("\n")) {
      if (!line.trim()) {
        heading = undefined;
        continue;
      }
      const statements = line.split(/[;。！？]|[.!?](?=\s|$)|,?\s+(?:while|whereas|but)\s+/iu);
      for (const statement of statements) {
        const seriesAt = single ? [] : mentions(statement, names);
        const categoryAt = mentions(statement, categories).filter(
          (c) => !seriesAt.some((s) => c.start < s.end && s.start < c.end),
        );
        const values = readings(statement, approximate).filter(
          (r) =>
            ![...categoryAt, ...seriesAt].some((m) => r.start < m.end && m.start < r.end) &&
            // "After 10 min it reached 45 °C" holds one temperature.
            !(unit && r.unit && r.unit !== unit),
        );
        const add = (s: number, c: number, reading: Reading, named: boolean) =>
          found[s]![c]!.push({ ...reading, named });

        // A flattened table repeats the order of its header in every row.
        if (heading && categoryAt.length === 1 && categoryAt[0]!.start <= 2) {
          const all = readings(statement.slice(categoryAt[0]!.end), approximate);
          if (all.length === heading.length) {
            heading.forEach((name, i) => {
              const s = names.indexOf(name);
              if (s >= 0) add(s, categoryAt[0]!.index, all[i]!, true);
            });
            continue;
          }
        }
        if (!values.length && seriesAt.length === series.length && !single) {
          heading = seriesAt.map(({ index }) => names[index]!);
          context = statement;
          continue;
        }
        if (single) {
          const own = words(statement);
          const near = words(context);
          const inOwn = measures[0]!.some((word) => own.includes(word));
          if (inOwn || measures[0]!.some((word) => near.includes(word)))
            for (const [c, reading] of pair(categoryAt, values)) add(0, c, reading, inOwn);
        } else {
          const only = new Set(seriesAt.map(({ index }) => index));
          const inherited = only.size
            ? undefined
            : new Set(mentions(context, names).map(({ index }) => index));
          const scope = only.size === 1 ? only : inherited?.size === 1 ? inherited : undefined;
          if (scope)
            for (const [c, reading] of pair(categoryAt, values))
              add([...scope][0]!, c, reading, only.size === 1);
          else if (new Set(categoryAt.map(({ index }) => index)).size === 1)
            for (const [s, reading] of pair(seriesAt, values))
              add(s, categoryAt[0]!.index, reading, true);
        }
      }
      const listed = /^\s*(?:[-*•]|\d+[.)])\s/u.test(line);
      if (!listed && !(mentions(line, categories).length && readings(line).length > 1))
        context = line;
    }
  }
  // A statement that names the measure outranks one that only sits near it.
  return found.map((row) =>
    row.map((all) => (all.some(({ named }) => named) ? all.filter(({ named }) => named) : all)),
  );
}

function chartUnit(chart: SlideChart, series: Series) {
  return unitOf(chart.yLabel) ?? unitOf(series.name) ?? unitOf(chart.title);
}

export type ChartCheck =
  | { problem: "numbers" | "relationships"; readings?: undefined }
  /** The source's own spelling of every value, by series and then category. */
  | { problem?: undefined; readings: Reading[][] };

/**
 * Checks that the source gives every plotted value for exactly that category and series. Nothing
 * may be read off a trend, rounded, or moved to another label.
 */
export function checkChart(
  chart: SlideChart,
  cited: Passages,
  evidence: Item[],
  approved: string[],
): ChartCheck {
  const items: Item[] = evidence.length
    ? evidence
    : cited.map((p) => ({
        data: { text: p.text, origin: p.origin === "native" ? "native" : "ai" },
      }));
  const observed = items.flatMap(({ data }) =>
    data.chart
      ? [
          data.chart.title,
          data.chart.xAxis?.label,
          data.chart.xAxis?.unit,
          data.chart.yAxis?.label,
          data.chart.yAxis?.unit,
          ...(data.chart.categories ?? []),
          ...(data.chart.seriesLabels ?? []),
          ...data.chart.observedValues.flatMap((p) => [p.category, p.series]),
        ]
      : [],
  );
  const text = [...cited.map((p) => p.text), ...observed].join("\n");
  const known = new Set(words(text));
  const missing = (value: string, vocabulary: Set<string>) =>
    words(value).some((word) => !vocabulary.has(word));
  if ([...chart.categories, ...chart.series.map(({ name }) => name)].some((v) => missing(v, known)))
    return { problem: "relationships" };
  const outline = new Set([...known, ...approved.flatMap(words)]);
  if ([chart.title, chart.xLabel, chart.yLabel].some((v) => v && missing(v, outline)))
    return { problem: "relationships" };
  // A repeated category could not be told apart from the first one.
  if (new Set(chart.categories.map(normalize)).size !== chart.categories.length)
    return { problem: "relationships" };
  const stated = new Set(readings(text).map(({ value }) => value));
  const written = [chart.title, chart.xLabel, chart.yLabel, ...chart.categories];
  if (written.some((v) => v && readings(v).some(({ value }) => !stated.has(value))))
    return { problem: "numbers" };

  function complete(all: Reading[][][]): ChartCheck | undefined {
    const chosen = chart.series.map((series, s) => {
      const unit = chartUnit(chart, series);
      return series.values.map((value, c) => {
        const candidates = all[s]![c]!;
        // Two different values for one point mean the source is talking about two things.
        if (!candidates.length || candidates.some((r) => r.value !== value)) return;
        return (
          candidates.find((r) => {
            if (!r.approximate || series.approximate) {
              if (r.unit) return r.unit === unit || !isUnit(r.unit);
              return !unit || known.has(unit.toLowerCase()) || text.includes(unit);
            }
            return false;
          }) ?? undefined
        );
      });
    });
    if (chosen.every((row): row is Reading[] => row.every(Boolean))) return { readings: chosen };
  }

  const each = (read: (series: Series, category: string) => Reading[]) =>
    chart.series.map((series) => chart.categories.map((category) => read(series, category)));
  // A heading and its list can be separate segments, so read neighbours together.
  const prose: { text: string; approximate: boolean }[] = [];
  for (const { data } of items) {
    if (!data.text) continue;
    const approximate = isApproximateItem(data);
    const last = prose.at(-1);
    if (last?.approximate === approximate) last.text += "\n" + data.text;
    else prose.push({ text: data.text, approximate });
  }
  const grids = [
    ...sourceGrids(items),
    ...prose.flatMap((item) => textGrids(item.text, item.approximate)),
  ];
  // One table, one chart or the running text has to support the whole chart.
  for (const grid of grids) {
    const result = complete(gridReadings(grid, chart));
    if (result) return result;
  }
  for (const { data } of items) {
    if (!data.chart) continue;
    const only = chart.series.length === 1;
    const result = complete(
      each((series, category) => chartReadings(data, series, category, only)),
    );
    if (result) return result;
  }
  return complete(proseReadings(chart, prose)) ?? { problem: "numbers" };
}
