import type { SlideChart } from "@paperforge/shared";
import { readMatrix, readTextMatrix, type Matrix } from "./chart-axes.js";
import type { Passages } from "./compatible-request.js";
import {
  plainMath,
  probabilitiesFor,
  protectBars,
  readEvent,
  readProbabilities,
  sameEvent,
} from "./probability.js";
import type { Evidence } from "./slide-evidence.js";
import { isApproximateItem } from "./slide-precision.js";
import { aside, knownUnit, normalize, words } from "./source-text.js";

type Item = { data: Partial<Evidence["data"]> };
/** One value the source states, with the unit and precision written beside it. */
type Reading = {
  value: number;
  text: string;
  unit?: string;
  /** The word straight after the value, which may be a spelled-out unit. */
  next?: string;
  approximate: boolean;
  /** A limit such as "<2" or "6 or more", which states no exact value. */
  bound?: boolean;
  /** A probability without a percent sign, so no unit can be written beside it. */
  pure?: boolean;
};
type Series = SlideChart["series"][number];

const number = "[-+−]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?";
const numberPattern = new RegExp(
  `(?<![\\p{L}\\d.,])(?:(?<mark>[≈~∼])\\s*)?(?<number>${number})(?![\\d]|[.,]\\d)(?:[ \\t]?(?<unit>%|°[CF]|[\\p{L}µ]+(?:/[\\p{L}µ]+[²³]?)?[²³]?))?`,
  "gu",
);
const hedge =
  /\b(?:about|around|approximately|approx\.?|roughly|nearly|almost|estimated(?: at)?)\s*$/iu;

const limitBefore =
  /(?:(?<![-=–—])[<>]=?|[≤≥≦≧±]|\\[lg]eq?|\b(?:(?:less|more|fewer|greater|higher|lower|larger|smaller) than|at (?:least|most)|up to|over|under|above|below|(?:minimum|maximum) of))\s*[≈~∼]?\s*$/iu;
const limitAfter =
  /^\s*(?:\+(?!\s*[\p{L}\d(])|(?:or|and) (?:more|less|fewer|above|below|over|under|higher|lower)\b|[<>≤≥≦≧±])/iu;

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

export function unitOf(text: string | undefined) {
  if (!text) return;
  const suffix =
    /(?:\(|\[|\bin\s+|\/\s+)\s*([%\p{L}°²³]+(?:\s*\/\s*[%\p{L}°²³]+)*)\s*[\])]?\s*$/u.exec(
      text,
    )?.[1];
  const last = text.trim().split(/\s+/u).at(-1)!;
  // "Group B" ends in a name, not in bytes.
  return suffix ?? (isUnit(last) && !/^\p{Lu}$/u.test(last) ? last : undefined);
}

// prettier-ignore
const spelled: Record<string, string> = {
  second: "s", sec: "s", millisecond: "ms", microsecond: "µs", nanosecond: "ns", minute: "min", min: "min", hour: "h", hr: "h", day: "d", week: "wk", month: "mo", year: "yr",
  gram: "g", kilogram: "kg", milligram: "mg", microgram: "µg", tonne: "t", pound: "lb", ounce: "oz", metre: "m", meter: "m", kilometre: "km", kilometer: "km", centimetre: "cm", centimeter: "cm",
  millimetre: "mm", millimeter: "mm", foot: "ft", feet: "ft", inch: "in", mile: "mi", litre: "L", liter: "L", millilitre: "mL", milliliter: "mL", percent: "%",
};
/** One name for each unit, so "minutes" and "min" agree and "minutes" and "hours" do not. */
export function unitName(unit: string | undefined) {
  if (!unit) return;
  const symbol = unit
    .trim()
    .replaceAll("μ", "µ")
    .replace(/\s*\/\s*/gu, "/");
  const word = symbol.toLowerCase().replace(/(?<=ch)es$|(?<=\p{L}{2})s$/u, "");
  if (Object.hasOwn(spelled, word)) return spelled[word];
  return isUnit(symbol) ? symbol : undefined;
}

/** The unit written straight after a heading, as in "Mass (kg) Time (ms)". */
function unitAfter(text: string, end: number) {
  const { bracketed, bare } =
    /^\s*(?:(?:[([]|in\s+|\/\s*)(?<bracketed>[%\p{L}°µ/²³]+)|(?<bare>[%\p{L}°µ/²³]+))/u.exec(
      text.slice(end),
    )?.groups ?? {};
  return bracketed ?? (bare && isUnit(bare) ? bare : undefined);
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
      next: unit,
      approximate: approximate || !!mark || hedge.test(text.slice(0, match.index)),
      bound:
        limitBefore.test(text.slice(0, match.index)) ||
        limitAfter.test(text.slice(match.index + match[0].length)) ||
        (!!unit && limitAfter.test(" " + text.slice(match.index + match[0].length - unit.length))),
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

/** Whether a row or heading names this category. P(beta | alpha) names its outcome beta. */
function namesCategory(cell: string, category: string) {
  if (sameLabel(cell, category)) return true;
  const [own, wanted] = [readEvent(cell), readEvent(category)];
  if (!own.wrapped || !sameEvent(own.outcome, wanted.outcome)) return false;
  if (!wanted.given) return !wanted.wrapped || !own.given;
  return !!own.given && sameEvent(own.given, wanted.given);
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

/** Runs of lines whose cells are separated by bars, tabs or wide gaps, with the line above each. */
function cellRuns(text: string) {
  const split = (source: string) => {
    const line = protectBars(source);
    const cells = line.includes("|")
      ? line
          .trim()
          .replace(/^\||\|$/gu, "")
          .split("|")
      : line.trim().split(/\t| {2,}/u);
    return cells.map((cell) => cell.trim());
  };
  const runs: { rows: string[][]; caption: string }[] = [];
  const lines = text.split("\n");
  let run: string[][] = [];
  let caption = "";
  lines.concat("").forEach((line, i) => {
    const cells = split(line);
    if (cells.length < 2 || (run.length && cells.length !== run[0]!.length)) {
      if (run.length > 1) runs.push({ rows: run, caption });
      run = [];
    }
    if (cells.length < 2 || cells.every((cell) => /^:?-+:?$/u.test(cell))) return;
    if (!run.length) caption = lines[i - 1] ?? "";
    run.push(cells);
  });
  return runs;
}

export function textGrids(text: string, approximate = false): Grid[] {
  return cellRuns(text).map(({ rows, caption }) => ({
    header: rows[0]!,
    rows: rows.slice(1),
    caption,
    approximate,
  }));
}

/** Whether the first line of a text table names its columns. "<1 mg" above "3 mg" is a value too. */
function hasHeading({ header, rows }: Grid) {
  return !header.slice(1).some((text, i) => {
    const [limit] = readings(text);
    return !!limit?.bound && rows.some((row) => readings(row[i + 1]!)[0]?.unit === limit.unit);
  });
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
  const categoryColumns = labelColumns(grid, categories, namesCategory);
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
            categoryColumns.some((c) => c !== column && namesCategory(row[c]!, category));
          if (down) return reading(row, column);
          const named = namesCategory(heading, category)
            ? seriesColumns.find((c) => c !== column && isSeries(row[c]!, name))
            : undefined;
          return named === undefined ? [] : reading(row, column, row[named]);
        }),
      ),
    ),
  );
}

/** Words that say what a matrix measures and not which row is meant. */
const measureWord =
  /^(?:the|a|an|each|every|edit(?:s|ing)?|distances?|costs?|operations?|changes?|steps?|words?|prefix(?:es)?|rows?|columns?|letters?)$/u;

type SourceMatrix = Matrix & { caption: string; approximate: boolean };

/**
 * Reads a matrix by both of its axes. A series has to name one row or column, either by its label
 * or by the part of a word that the axis spells out up to there.
 */
function matrixReadings(matrix: SourceMatrix, chart: SlideChart): Reading[][][] {
  const { columns, columnPrefixes, rows, rowPrefixes, caption, approximate } = matrix;
  const rowLabels = rows.map(({ label }) => label);
  function places(labels: string[], spelled: (string | undefined)[], label: string) {
    return labels.flatMap((own, i) =>
      (own && namesCategory(own, label)) ||
      (spelled[i] && normalize(spelled[i]) === normalize(label))
        ? [i]
        : [],
    );
  }
  /** Where a series such as "Distance from plan" lies on an axis that spells plan. */
  function seriesPlaces(
    series: Series,
    labels: string[],
    spelled: (string | undefined)[],
    other: (string | undefined)[],
  ) {
    const direct = labels.flatMap((own, i) =>
      own &&
      (normalize(own) === normalize(series.name) || withoutUnit(own) === withoutUnit(series.name))
        ? [i]
        : [],
    );
    if (direct.length) return direct;
    const whole = spelled.flatMap((word, i) =>
      word && normalize(word) === normalize(series.name) ? [i] : [],
    );
    if (whole.length) return whole;
    const words = spelled.map((word) => (word && word.length > 1 ? word : undefined));
    // Only the series itself can say what it plots. A title may name another row.
    const text = series.name;
    const onAxis = new Set(
      [...spelled, ...other].flatMap((word) => (word ? [normalize(word)] : [])),
    );
    const strangers = [
      ...text.matchAll(/\b(?:from|to|of|for|between|and|with|against)\s+([\p{L}\p{M}]+)/giu),
    ]
      .map(([, word]) => normalize(word!))
      .filter((word) => !onAxis.has(word) && !measureWord.test(word));
    if (strangers.length) return [];
    const named = [
      ...new Set(
        mentions(
          text,
          words.flatMap((word) => word ?? []),
        ).map(({ start, end }) => normalize(text.slice(start, end))),
      ),
    ];
    // "From plan to plant" names one word on each axis, although plan also begins plant.
    const across = other.reduce((a, b) => ((b?.length ?? 0) > (a?.length ?? 0) ? b : a), undefined);
    const left =
      named.length > 1 ? named.filter((word) => !across || word !== normalize(across)) : named;
    if (left.length !== 1) return [];
    return words.flatMap((word, i) => (word && normalize(word) === left[0] ? [i] : []));
  }
  const at = (row: number, column: number) => {
    // The letters of a word are not units, although "m" could be one.
    const headings = [
      columnPrefixes[column] ? undefined : columns[column],
      rowPrefixes[row] ? undefined : rowLabels[row],
    ];
    const unit = [...headings, caption].map(unitOf).find(Boolean);
    const all = readings(rows[row]!.cells[column] ?? "", approximate, unit);
    return all.length === 1 ? all : [];
  };
  return chart.series.map((series) => {
    const across = seriesPlaces(series, rowLabels, rowPrefixes, columnPrefixes);
    const down = seriesPlaces(series, columns, columnPrefixes, rowPrefixes);
    const along = chart.categories.map((category) => {
      const columnsAt = places(columns, columnPrefixes, category);
      return across.flatMap((r) => columnsAt.flatMap((c) => at(r, c)));
    });
    const downwards = chart.categories.map((category) => {
      const rowsAt = places(rowLabels, rowPrefixes, category);
      return down.flatMap((c) => rowsAt.flatMap((r) => at(r, c)));
    });
    // One axis has to hold every category. If both do, their values must agree.
    const complete = [along, downwards].filter((points) => points.every((all) => all.length));
    return chart.categories.map((_, i) => complete.flatMap((points) => points[i]!));
  });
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
    const numeric = readings(label.trim());
    if (numeric.length === 1 && /^[-+−]?[\d.,]+/u.test(label.trim())) {
      // A year or an input size may be written with other separators.
      const tail = label.trim().slice(numeric[0]!.end).trimStart();
      for (const r of readings(text)) {
        const unit = numeric[0]!.unit;
        if (r.value !== numeric[0]!.value || (unit && r.unit && unit !== r.unit)) continue;
        let end = r.end;
        if (tail) {
          const rest = text.slice(end).trimStart();
          if (rest.slice(0, tail.length).toLowerCase() !== tail.toLowerCase()) continue;
          end = text.length - rest.length + tail.length;
        }
        if (/^[\p{L}\p{N}]/u.test(text.slice(end))) continue;
        if (!taken.some((m) => r.start < m.end && m.start < end))
          taken.push({ start: r.start, end, index });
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

const generic =
  "a an the of per and or by in for at on from to about around approximately roughly nearly almost estimated over under with was were is are be been had has it they them this that these those there which then after before when during each only just respectively respective value values total reached rose fell grew stood totalled averaged measured recorded gave yielded produced took item items".split(" "); // prettier-ignore
const nounThenVerb =
  /(?:\band|\bor|,)\s+(?:the\s+|an?\s+)?(?!(?:was|were|is|are|in|at|for|on|it|they|then|by|of|to|from|reached|rose|grew|fell|had|has)\b)[\p{L}-]+(?<!ing)(?:\s+[\p{L}-]+)?\s*(?:\b(?:was|were|is|are|rose|fell|reached|grew|stood|totalled|had|has|took|cost)\b|[:≈~]?\s*[-+−]?\d|$)/iu;

/** Whether a statement gives its values to this name and not to something else it mentions. */
function ownsValues(
  statement: string,
  name: string,
  values: { start: number; end: number }[],
  categories: Mention[],
) {
  if (!values.length) return false;
  let plain = statement;
  for (const { start, end } of categories)
    plain = plain.slice(0, start) + " ".repeat(end - start) + plain.slice(end);
  const at = mentions(plain, [name]).filter((m) => !aside.test(plain.slice(0, m.start)));
  if (!at.length) return false;
  const before = at.filter((m) => m.end <= values[0]!.start).at(-1);
  if (before) return !nounThenVerb.test(plain.slice(before.end, values[0]!.start) + "0");
  const [after] = at;
  const value = values.filter((v) => v.end <= after!.start).at(-1);
  // "120 students" names its value. "10 and 20, and costs rose" does not.
  return !!value && !/,|\band\b|\bor\b/iu.test(plain.slice(value.end, after!.start));
}

/** Whether these words can go on about `name`, although they leave out some or all of it. */
function continues(
  chart: SlideChart,
  name: string,
  statement: string,
  earlier: string,
  categories: Mention[],
) {
  const terms = words(withoutUnit(name)).filter((word) => !generic.includes(word));
  const known = new Set(words(earlier));
  let rest = statement;
  for (const { start, end } of categories) {
    const unit = /^\s*\S+?(?=[\s:,.)]|$)/u.exec(statement.slice(end))?.[0] ?? "";
    const stop = end + (isUnit(unit.trim()) ? unit.length : 0);
    rest = rest.slice(0, start) + " ".repeat(stop - start) + rest.slice(stop);
  }
  const own = words(rest);
  if (terms.some((word) => !own.includes(word) && !known.has(word))) return false;
  if (terms.every((word) => own.includes(word)) || terms.some((word) => own.includes(word))) {
    // "Retail revenue" is another thing than wholesale revenue. "The yield" can be the crop yield.
    const head = terms.at(-1)!;
    const at = [...rest.toLowerCase().matchAll(new RegExp(`(?<![\\p{L}])${head}(?!\\p{L})`, "gu"))];
    return (
      at.length > 0 &&
      at.every(({ index }) => {
        const word = /([\p{L}-]+)\s+$/u.exec(rest.slice(0, index).toLowerCase())?.[1];
        return !word || terms.includes(word) || generic.includes(word);
      })
    );
  }
  // Without the name, only the axis, counted things and plain connecting words may be left.
  const allowed = new Set([
    ...generic,
    ...words([chart.xLabel, chart.yLabel, ...chart.series.map((s) => s.name)].join(" ")),
  ]);
  return words(rest.replace(/(?<=\d)\s*[%°\p{L}µ/²³]+/gu, " ")).every((word) => allowed.has(word));
}

const unavailable =
  /\b(?:unavailable|unknown|missing|none|n\/a|no\s+(?:data|figures?|values?|records?|results?)|(?:not|never)\s+(?:yet\s+|currently\s+|publicly\s+)?(?:available|reported|recorded|measured|known|given|stated|collected|published|provided|disclosed))\b/giu;

/** The series that the source says it has no values for. */
function unavailableSeries(statements: string[], names: string[], categories: string[]) {
  const found = new Set<number>();
  for (const statement of statements)
    for (const match of statement.matchAll(unavailable)) {
      const end = match.index + match[0].length;
      const tail = statement.slice(end);
      const limits = /^\s*(?:for|in|at|on|before|after|until|since|during)\b/iu.test(tail);
      for (const { start, end: stop, index } of mentions(statement, names)) {
        const between =
          stop <= match.index ? statement.slice(stop, match.index) : statement.slice(end, start);
        const direct =
          stop <= match.index
            ? /^[\s,:()|–—-]*(?:(?:figures?|data|values?|which|that|is|are|was|were|has|have|been|be|currently|still|also|remains?|remained|for|the|it|there)\b[\s,:]*)*$/iu
            : /^\s*(?:(?:is|are|was|were|exists?|available|known|reported|given)\s+)*(?:for|on|about|of)?\s*(?:the\s+)?$/iu;
        if (!direct.test(between)) continue;
        // "Unavailable for 2024" says nothing about the years that are plotted.
        const rest = stop <= match.index ? tail : statement.slice(stop);
        const scoped = limits || (start > end && /^\s*(?:for|in|at|before|after)\b/iu.test(rest));
        if (scoped && readings(rest).length && !mentions(rest, categories).length) continue;
        found.add(index);
      }
    }
  return found;
}

function proseReadings(chart: SlideChart, texts: { text: string; approximate: boolean }[]) {
  const { categories, series } = chart;
  const found = series.map(() => categories.map(() => [] as (Reading & { named: boolean })[]));
  const names = series.map(({ name }) => name.replace(/\s*[([][^)\]]*[)\]]\s*$/u, ""));
  const single = series.length === 1;
  const measures = series.map((entry) => measureWords(chart, entry));
  const units = series.map((entry) => chartUnit(chart, entry));
  const otherUnit = (unit: string | undefined) =>
    !!unit && units.every((own) => own && !sameUnit(own, unit));
  const split = (line: string) =>
    line.split(/[;。！？]|[.!?](?=\s|$)|,?\s+(?:while|whereas|but)\s+/iu);
  const refused = unavailableSeries(
    texts.flatMap(({ text }) => text.split("\n").flatMap(split)),
    names,
    categories,
  );

  for (const { text: source, approximate } of texts) {
    // A formula says which label owns its value. Word order would give it to the nearest one.
    const { stated, rest: text } = readProbabilities(source);
    series.forEach(({ name }, s) => {
      if (refused.has(s)) return;
      categories.forEach((category, c) => {
        for (const { value } of probabilitiesFor(stated, category, name, {
          axis: chart.yLabel,
          captions: [chart.title, chart.xLabel],
        }))
          for (const reading of readings(value, approximate))
            found[s]![c]!.push({ ...reading, named: true, pure: !reading.unit });
      });
    });
    // The line above a list or the heading of a section says what the values below it are.
    let context = "";
    let heading = undefined as { name: string; unit?: string }[] | undefined;
    for (const line of text.split("\n")) {
      if (!line.trim()) {
        heading = undefined;
        continue;
      }
      // What this line has said so far. "The yield" goes on from "Crop yield rose".
      let earlier = "";
      // The last statement without values of its own introduces the ones after it.
      let lead = context;
      for (const statement of split(line)) {
        const prior = earlier;
        earlier += " " + statement;
        const seriesAt = single ? [] : mentions(statement, names);
        const categoryAt = mentions(statement, categories).filter(
          (c) => !seriesAt.some((s) => c.start < s.end && s.start < c.end),
        );
        const values = readings(statement, approximate).filter(
          (r) =>
            ![...categoryAt, ...seriesAt].some((m) => r.start < m.end && m.start < r.end) &&
            // "After 10 min it reached 45 °C" holds one temperature.
            !otherUnit(r.unit),
        );
        if (!values.length && /\p{L}/u.test(statement)) lead = statement;
        const add = (s: number, c: number, reading: Reading, named: boolean) => {
          if (!refused.has(s)) found[s]![c]!.push({ ...reading, named });
        };
        /** The unit that the words above write beside this series. */
        const inherit = (s: number, reading: Reading, above: string) => {
          const [at] = mentions(above, [names[s]!]);
          return { ...reading, unit: reading.unit ?? (at && unitAfter(above, at.end)) };
        };

        // A flattened table repeats the order of its header in every row.
        if (heading && categoryAt.length === 1 && categoryAt[0]!.start <= 2) {
          const all = readings(statement.slice(categoryAt[0]!.end), approximate);
          if (all.length === heading.length) {
            heading.forEach(({ name, unit }, i) => {
              const s = names.indexOf(name);
              const reading = { ...all[i]!, unit: all[i]!.unit ?? unit };
              if (s >= 0) add(s, categoryAt[0]!.index, reading, true);
            });
            continue;
          }
        }
        if (!values.length && seriesAt.length === series.length && !single) {
          heading = seriesAt.map(({ index, end }) => ({
            name: names[index]!,
            unit: unitAfter(statement, end),
          }));
          context = statement;
          continue;
        }
        if (single) {
          const own = words(statement);
          const near = words(lead);
          const inOwn = measures[0]!.some((word) => own.includes(word));
          if (!inOwn && !measures[0]!.some((word) => near.includes(word))) continue;
          const name = names[0]!;
          if (
            mentions(statement, [name]).length
              ? !ownsValues(statement, name, values, categoryAt)
              : !continues(chart, name, statement, inOwn ? context + " " + prior : lead, categoryAt)
          )
            continue;
          for (const [c, reading] of pair(categoryAt, values))
            add(0, c, inOwn ? reading : inherit(0, reading, lead), inOwn);
        } else {
          const only = new Set(seriesAt.map(({ index }) => index));
          const inherited = only.size
            ? undefined
            : new Set(mentions(context, names).map(({ index }) => index));
          const scope = only.size === 1 ? only : inherited?.size === 1 ? inherited : undefined;
          if (scope) {
            const [s] = [...scope] as [number];
            if (
              only.size
                ? !ownsValues(statement, names[s]!, values, categoryAt)
                : !continues(chart, names[s]!, statement, context, categoryAt)
            )
              continue;
            for (const [c, reading] of pair(categoryAt, values))
              add(s, c, only.size ? reading : inherit(s, reading, context), only.size === 1);
          } else if (new Set(categoryAt.map(({ index }) => index)).size === 1)
            for (const [s, reading] of pair(seriesAt, values)) {
              const { end } = seriesAt.find(({ index }) => index === s)!;
              const gap = statement.slice(end, Math.max(end, reading.start));
              // "Costs fell and sales were 10" is not a value for costs.
              if (mentions(gap, names).length || !nounThenVerb.test(gap + "0"))
                add(s, categoryAt[0]!.index, reading, true);
            }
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

/** An equation as lines of text. Both spellings count, so two that disagree support nothing. */
function equationText(equation: Item["data"]["equation"]) {
  const lines = [equation?.displayText, equation?.latex?.source].flatMap((text) =>
    text ? [plainMath(text).trim()] : [],
  );
  return [...new Set(lines)].join("\n");
}

function sameUnit(a: string, b: string) {
  return a === b || (!!unitName(a) && unitName(a) === unitName(b));
}

function chartUnit(chart: SlideChart, series: Series) {
  return unitOf(chart.yLabel) ?? unitOf(series.name) ?? unitOf(chart.title);
}

/** "Dose 5 mg" names a series by its size, which is not what the axis measures. */
function measuredUnit({ name }: Series) {
  return /\d\s*\S+$/u.test(name) ? undefined : unitOf(name);
}

/** Whether the labels write a unit beside a probability, which has none. */
function wrongForProbability(chart: SlideChart, series: Series, reading: Reading) {
  if (!reading.pure && (reading.unit || !/\bprobabilit/iu.test(series.name))) return false;
  const labels = [series.name, chart.yLabel ?? ""];
  return (
    [...labels, chart.title ?? ""].some((text) => unitName(unitOf(text))) ||
    // "Probability (doses)" is no better. "P(word)" and "(given alpha)" are no units.
    labels.some((text) =>
      /\s[([](?!(?:log|given|after|condition\p{L}*)\b)\p{L}[^)\]]*[)\]]\s*$/iu.test(text),
    )
  );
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
  /** The columns of a table can have units of their own. A chart has one axis for all of them. */
  separateUnits = false,
): ChartCheck {
  const { categories, series: plotted } = chart;
  // Without a value there is nothing the source could support.
  if (
    !plotted.length ||
    !categories.length ||
    plotted.some(({ values }) => values.length !== categories.length)
  )
    return { problem: "relationships" };
  if (!separateUnits) {
    const used = [unitOf(chart.yLabel), ...chart.series.map(measuredUnit)].flatMap(
      (unit) => unitName(unit) ?? [],
    );
    if (new Set(used).size > 1) return { problem: "numbers" };
  }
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
  const matrices: SourceMatrix[] = items.flatMap(({ data }) => {
    const approximate = isApproximateItem(data);
    const matrix = data.table && readMatrix(data.table);
    return [
      ...(matrix ? [{ ...matrix, caption: data.table!.caption ?? "", approximate }] : []),
      ...cellRuns(data.text ?? "").flatMap(({ rows, caption }) => {
        const own = readTextMatrix(rows);
        return own ? [{ ...own, caption, approximate }] : [];
      }),
    ];
  });
  const formulas = readProbabilities(text).stated;
  const known = new Set([
    ...words(text),
    ...words(plainMath(text)),
    ...matrices.flatMap((m) =>
      [...m.columnPrefixes, ...m.rowPrefixes].flatMap((w) => words(w ?? "")),
    ),
    // P( ) is how the source writes the word.
    ...(formulas.length ? ["probability", "probabilities"] : []),
    ...(formulas.some(({ given }) => given) ? ["conditional", "given"] : []),
  ]);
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

  let wrongUnit = false;
  function complete(all: Reading[][][]): ChartCheck | undefined {
    const chosen = chart.series.map((series, s) => {
      const unit = chartUnit(chart, series);
      return series.values.map((value, c) => {
        const candidates = all[s]![c]!;
        // Two different values for one point mean the source is talking about two things.
        if (!candidates.length || candidates.some((r) => r.value !== value || r.bound)) return;
        const fitting = candidates.filter((r) => {
          if (wrongForProbability(chart, series, r)) return false;
          if (!r.unit) return !unit || known.has(unit.toLowerCase()) || text.includes(unit);
          if (unit && unitName(unit) && unitName(r.unit)) return sameUnit(r.unit, unit);
          return !isUnit(r.unit);
        });
        if (!fitting.length) wrongUnit = true;
        return fitting.find((r) => !r.approximate || series.approximate);
      });
    });
    if (!chosen.every((row): row is Reading[] => row.every(Boolean))) return;
    // The names can leave out units that the source writes, as in "Wait (hours)" and "Travel (minutes)".
    const units = chosen.map((row, s) => {
      const series = chart.series[s]!;
      const own = measuredUnit(series);
      // The heading "Dose 5 mg" hands its size down to the values below it.
      const sized = !own && !!unitOf(series.name);
      return [
        unitOf(chart.yLabel) ?? own ?? unitOf(chart.title),
        ...row.map((r) => unitName(r.next) ?? (sized ? undefined : r.unit)),
      ].flatMap((unit) => unitName(unit) ?? []);
    });
    if ((separateUnits ? units : [units.flat()]).some((all) => new Set(all).size > 1)) {
      wrongUnit = true;
      return;
    }
    return { readings: chosen };
  }

  const each = (read: (series: Series, category: string) => Reading[]) =>
    chart.series.map((series) => chart.categories.map((category) => read(series, category)));
  // A heading and its list can be separate segments, so read neighbours together.
  const prose: { text: string; approximate: boolean }[] = [];
  for (const { data } of items) {
    const text = data.text ?? equationText(data.equation);
    if (!text) continue;
    const approximate = isApproximateItem(data);
    const last = prose.at(-1);
    if (last?.approximate === approximate) last.text += "\n" + text;
    else prose.push({ text, approximate });
  }
  const grids = [
    ...sourceGrids(items),
    ...prose.flatMap((item) => textGrids(item.text, item.approximate)).filter(hasHeading),
  ];
  // One table, one chart or the running text has to support the whole chart.
  for (const grid of grids) {
    const result = complete(gridReadings(grid, chart));
    if (result) return result;
  }
  for (const matrix of matrices) {
    const result = complete(matrixReadings(matrix, chart));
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
  // A table or a chart holds one of these values in another unit. Its text repeats the value without
  // the heading, so it cannot settle the matter.
  if (wrongUnit) return { problem: "numbers" };
  return complete(proseReadings(chart, prose)) ?? { problem: "numbers" };
}
