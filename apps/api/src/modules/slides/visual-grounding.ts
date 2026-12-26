import type { SlideDiagram, SlideTable, SourceTable } from "@paperforge/shared";
import type { Passages } from "./compatible-request.js";
import type { Evidence } from "./slide-evidence.js";
import { linksSupported } from "./diagram-grounding.js";
import { unmarkedHeaderRow } from "./chart-axes.js";
import {
  plainMath,
  probabilitiesFor,
  readProbabilities,
  sameEvent,
  type StatedProbability,
} from "./probability.js";
import { knownUnit, normalize, phrase, words } from "./source-text.js";

export function containsFormula(text: string, latex: string) {
  // Keep line boundaries and prose spacing. Ignore spaces around maths
  // operators, but never use a prefix of a longer equation.
  const compact = (s: string) => s.replace(/[ \t]*([^\p{L}\p{N}\s.,:;!?$])[ \t]*/gu, "$1").trim();
  const formula = compact(latex);
  if (!formula) return false;
  for (const line of text.split(/\r?\n/u)) {
    const source = compact(line);
    for (let i = source.indexOf(formula); i >= 0; i = source.indexOf(formula, i + 1)) {
      const before = source.slice(0, i),
        after = source.slice(i + formula.length);
      if (/(?:\\\[|\\\(|\$)$/u.test(before) && /^(?:\\\]|\\\)|\$)/u.test(after)) return true;
      if (/\\[a-z]+\s*$/iu.test(before)) continue;
      if (!/(?:^|[\s:;,.!?])$/u.test(before) || !/^(?:$|[\s:;,.?])/u.test(after)) continue;
      if (
        /(?:\d[.,]|(?:^|\s)(?:\p{L}|\d+)\s+)$/u.test(before) ||
        /^(?:[.,]\d|\s+(?:\p{L}|\d+)(?![\p{L}\p{N}]))/u.test(after)
      )
        continue;
      return true;
    }
  }
  return false;
}

function diagramSupported(visual: SlideDiagram, text: string, items: string[]) {
  const labels = visual.labels.map(phrase);
  if (labels.includes("  ")) return false;
  if (visual.structure === "hierarchy") {
    const groups = items.map(phrase);
    return visual.links.every(({ from, to }) =>
      groups.some((item) => item.includes(labels[from]!) && item.includes(labels[to]!)),
    );
  }
  // Compare all complete accounts at the strongest available level. A
  // heading or an example elsewhere must not reorder an explicit chain.
  function order(item: string, reverse = false) {
    const source = phrase(item);
    const positions = labels.map((label) => source.indexOf(label));
    if (positions.includes(-1)) return undefined;
    if (new Set(positions).size !== labels.length) return false;
    const backwards = visual.links.filter(({ from, to }) =>
      reverse ? positions[from]! < positions[to]! : positions[from]! > positions[to]!,
    ).length;
    return backwards === (visual.structure === "cycle" ? 1 : 0);
  }
  const explicit: boolean[] = [];
  const sentences: boolean[] = [];
  const listMarker = /(?:^|\s)(?:[-*•]|\d+[.)]|step\s+\d+[:.)]?)\s+/gimu;
  // A period after a list item ends the sentence, not the list.
  const statements = text
    .replace(/[.!?](?=\s*\n[ \t]*(?:[-*•]|\d+[.)]|step\s+\d+[:.)]?)\s)/giu, "")
    .split(/[;。！？]|(?<!\d)[.!?](?=\s|$)|\n\s*\n|\n(?=[ \t]*(?:step\s+)?1[.)]\s)/iu);
  for (const statement of statements) {
    const steps = statement.split(listMarker);
    if (steps.length > 2) {
      const result = order(steps.slice(1).join(" "));
      if (result !== undefined) explicit.push(result);
    }
    for (const line of statement.split("\n")) {
      const forward = /(?:→|⇒|⟶|[-=]>)/u.test(line);
      const backward = /(?:←|⇐|⟵|<[-=])/u.test(line);
      if (forward || backward) {
        const chain = line.slice(line.lastIndexOf(":") + 1);
        const result = order(chain, backward);
        if (result !== undefined) explicit.push(result && !(forward && backward));
        continue;
      }
      const result = order(line);
      if (result !== undefined) sentences.push(result);
    }
  }
  if (explicit.length) return explicit.every(Boolean);
  if (sentences.length) return sentences.every(Boolean);
  return order(text) === true;
}

const measurement = /(?<![\p{L}\d])[-+−]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?/gu;
function unitAfter(text: string, end: number) {
  return /^[ \t]*([%\p{L}°µ/²³]+)/u.exec(text.slice(end))?.[1];
}
const unitSuffix = /(?:\s*(?:\(|\[)|\s+(?:in\s+|\/\s*))([%\p{L}°µ/²³]+)[\])]?\s*$/u;
function headerUnit(header: string) {
  const suffix = unitSuffix.exec(header)?.[1];
  if (suffix) return suffix;
  const last = header.trim().split(/\s+/u).at(-1)!;
  return knownUnit.test(last) ? last : undefined;
}
function columnName(header: string) {
  const unit = headerUnit(header);
  if (!unit) return phrase(header);
  const stripped = header.replace(unitSuffix, "");
  return phrase(stripped === header ? header.trim().slice(0, -unit.length) : stripped);
}

function matchesValue(source: string, cell: string, header: string, sourceUnit?: string) {
  return [...cell.matchAll(measurement)].every((number) => {
    const inline = unitAfter(cell, number.index + number[0].length);
    const inherited = headerUnit(header);
    if (inline && inherited && inline !== inherited) return false;
    const unit = inline ?? inherited;
    return [...source.matchAll(measurement)].some((value) => {
      if (value[0] !== number[0]) return false;
      const original = unitAfter(source, value.index + value[0].length) ?? sourceUnit;
      if (sourceUnit && original !== sourceUnit) return false;
      if (unit) return unit === original;
      return !original || !knownUnit.test(original);
    });
  });
}

// Keep character offsets so two labels in one sentence cannot share a
// measurement. Distances start at the edge of the label or complete value.
function matchedLine(line: string, labels: string[], label: string, cell: string, header: string) {
  const text = line.normalize("NFKC");
  const lower = text.toLowerCase();
  const mentions = labels.flatMap((name) => {
    const found: { name: string; start: number; end: number }[] = [];
    if (!name) return found;
    for (
      let start = lower.indexOf(name);
      start >= 0;
      start = lower.indexOf(name, start + name.length)
    ) {
      const end = start + name.length;
      if (!/[\p{L}\p{N}]/u.test(lower[start - 1] ?? "") && !/[\p{L}\p{N}]/u.test(lower[end] ?? ""))
        found.push({ name, start, end });
    }
    return found;
  });
  if (!mentions.some((m) => m.name === label)) return false;
  const values = [...text.matchAll(measurement)];
  if (values.length > 1 && mentions.length < 2) return false;
  return values.some((value) => {
    const start = value.index;
    const tail = text.slice(start + value[0].length);
    const suffix = /^[ \t]*([%\p{L}°µ/²³]+)/u.exec(tail);
    const end =
      start +
      value[0].length +
      (suffix && !labels.includes(normalize(suffix[1]!)) ? suffix[0].length : 0);
    if (!matchesValue(text.slice(start, end), cell, header)) return false;
    const [sign = ""] = /(?<![-=–—])(?:[<>]=?|[≤≥≦≧±])\s*$/u.exec(text.slice(0, start)) ?? [];
    if (limitOf(sign) !== limitOf(cell)) return false;
    const distances = mentions.map((m) => ({
      name: m.name,
      distance: Math.max(0, start - m.end, m.start - end),
    }));
    distances.sort((a, b) => a.distance - b.distance);
    const nearest = distances[0]!;
    return (
      nearest.name === label &&
      !distances.some((d) => d.distance === nearest.distance && d.name !== label)
    );
  });
}

/** The sign that makes a value a limit. "<2" and "2" are different facts. */
function limitOf(text: string) {
  const [sign] = /[<>]=?|[≤≥≦≧±]/u.exec(text) ?? [];
  return sign?.replace(/<=|≦/u, "≤").replace(/>=|≧/u, "≥");
}

function structuredRows(visual: SlideTable, table: SourceTable) {
  const labels = unmarkedHeaderRow(table);
  const isHeading = (c: SourceTable["cells"][number]) => c.role === "header" || c.row === labels;
  const headings = table.cells.filter((c) => isHeading(c) && c.columnSpan === 1);
  const columns = visual.header.map((header, i) => {
    if (!header.trim() && i === 0) return { index: 1, name: "" };
    const matches = headings.filter(
      (c) => c.content.state === "text" && columnName(c.content.text) === columnName(header),
    );
    const match = matches[0];
    if (matches.length !== 1 || match?.content.state !== "text") return;
    return { index: match.column, name: match.content.text };
  });
  // A merged cell applies to each covered row. Check the entire comparison
  // against one source row, even if several rows share the same label.
  if (columns.some((c) => !c) || new Set(columns.map((c) => c?.index)).size !== columns.length)
    return false;
  const rows = new Map<number, Map<number, string>>();
  for (const cell of table.cells) {
    if (isHeading(cell) || cell.columnSpan !== 1 || cell.content.state === "unreadable") continue;
    for (let r = cell.row; r < cell.row + cell.rowSpan; r++) {
      const row = rows.get(r) ?? new Map<number, string>();
      row.set(cell.column, cell.content.state === "empty" ? "" : cell.content.text);
      rows.set(r, row);
    }
  }
  return visual.rows.every(
    (row) =>
      row.some((cell) => cell.trim()) &&
      [...rows.values()].some((source) =>
        row.every((cell, i) => {
          const column = columns[i]!;
          const value = source.get(column.index);
          if (!cell.trim()) return value === "";
          if (!value) return false;
          if (i === 0 || !/\d/u.test(cell)) return normalize(value) === normalize(cell);
          return (
            limitOf(value) === limitOf(cell) &&
            matchesValue(value, cell, visual.header[i]!, headerUnit(column.name))
          );
        }),
      ),
  );
}

/** Whether formulas such as P(beta | alpha) = 0.01 state this cell. Undefined if none concerns it. */
function statedCell(visual: SlideTable, row: string[], i: number, stated: StatedProbability[]) {
  if (!i) return;
  const found = probabilitiesFor(stated, row[0]!, visual.header[i]!);
  const events = found.filter(({ outcome, given }) =>
    // A column with the previous word has to agree with the condition.
    row.every(
      (cell, c) =>
        !c ||
        /\d/u.test(cell) ||
        !stated.some((s) => s.given && sameEvent(s.given, cell)) ||
        [outcome, given].some((event) => event && sameEvent(event, cell)),
    ),
  );
  if (!found.length) return;
  return (
    events.length === found.length &&
    found.every(({ value }) => matchesValue(value, row[i]!, visual.header[i]!))
  );
}

function rowsSupported(
  visual: SlideTable,
  lines: string[],
  evidence: Evidence[],
  stated: StatedProbability[],
) {
  const tables = evidence.flatMap(({ data }) => (data.table ? [data.table] : []));
  if (tables.some((table) => structuredRows(visual, table))) return true;
  if (tables.length)
    return visual.rows.every((row) =>
      row.every((_, i) => !i || statedCell(visual, row, i, stated)),
    );
  const labels = [...new Set(visual.rows.map((row) => normalize(row[0]!)))];
  return visual.rows.every((row) =>
    row.every(
      (cell, i) =>
        !/\d/u.test(cell) ||
        (statedCell(visual, row, i, stated) ??
          lines.some((line) =>
            matchedLine(line, labels, normalize(row[0]!), cell, visual.header[i]!),
          )),
    ),
  );
}

export function relationshipsSupported(
  visual: SlideTable | SlideDiagram,
  cited: Passages,
  evidence: Evidence[],
  approved: string[],
) {
  // The model may list its citations in any order.
  const text = [...cited]
    .sort((a, b) => a.source - b.source || a.ordinal - b.ordinal)
    .map((p) => p.text)
    .join("\n");
  const vocabulary = new Set([...words(text), ...words(plainMath(text))]);
  const phrases = visual.kind === "table" ? visual.rows.flat() : visual.labels;
  if (phrases.some((value) => words(value).some((word) => !vocabulary.has(word)))) return false;
  const lines = text.split(/\n|[;。！？]|[.!?,](?=\s|$)/u);
  if (visual.kind === "diagram") {
    const lists = text.match(/(?:^[ \t]*(?:[-*•]|\d+[.)])\s+[^\n]+(?:\n|$))+/gmu) ?? [];
    const structured = evidence.flatMap(({ data }) =>
      data.figure ? [data.figure.visibleLabels.join(" ")] : [],
    );
    const linked = visual.links.flatMap(({ label }) => label ?? []);
    if (linked.some((value) => words(value).some((word) => !vocabulary.has(word)))) return false;
    const ordered = () => diagramSupported(visual, text, [...lines, ...lists, ...structured]);
    if (!linksSupported(visual, text, evidence, ordered)) return false;
    return visual.labels.every((label) => matchesValue(text, label, ""));
  }
  // The nearest label in P(beta | alpha) = 0.01 is alpha, but the value belongs to beta.
  const { stated, rest } = readProbabilities(text);
  const own = stated.length ? ["probability", "probabilities", "conditional"] : [];
  for (const word of [...own, ...approved.flatMap(words)]) vocabulary.add(word);
  if (visual.header.some((value) => words(value).some((word) => !vocabulary.has(word))))
    return false;
  return rowsSupported(
    visual,
    rest
      .split(/\n|[;。！？]|[.!?,](?=\s|$)/u)
      .flatMap((line) => line.split(/\s+(?:and|while|whereas|but|versus)\s+/iu)),
    evidence,
    stated,
  );
}

const repetition =
  /\b(?:cycl(?:es?|ic(?:al)?)|loop(?:s|ed|ing)?|repeat(?:s|ed|edly|ing)?|repetition|iterat\w+|recur(?:s|ring|rent)?|circular|restart(?:s|ed|ing)?|starts? over|(?:begins?|starts?) again|feeds? back|feedback (?:informs?|improves?|shapes?|guides?|returns?|goes|leads?))\b/gu;
const negation =
  /(?:\b(?:not|never|no|without|cannot|rather than|instead of)|n['’]t)(?:\s+[\p{L}-]+){0,3}\s+$/u;
const connector =
  "\\s*(?:→|⇒|⟶|[-=]+>|,?\\s*(?:and\\s+)?then\\b|(?:leads?|feeds?|goes|flows?|connects?)\\s+(?:back\\s+)?(?:in)?to\\b|(?:triggers?|starts?)\\b)\\s*(?:(?:the|an?)\\s+)?";

/**
 * Whether the source says the steps of a cycle start again. Their order alone cannot support the
 * link back to the first one. Only wording beside the steps counts, since a long passage can
 * mention an unrelated loop.
 */
export function cycleSupported({ labels, links }: SlideDiagram, source: string) {
  const text = source.normalize("NFKC").toLowerCase();
  const names = labels.map((label) => {
    const name = phrase(label).trim().split(" ").join("[^\\p{L}\\p{M}\\p{N}]+");
    return `(?<![\\p{L}\\p{M}\\p{N}])${name}(?![\\p{L}\\p{M}\\p{N}])`;
  });
  // "Draft → review → publish → draft" states every link.
  if (
    links.every(({ from, to }) => new RegExp(names[from]! + connector + names[to]!, "u").test(text))
  )
    return true;

  // The shortest stretches that name every step are the accounts of the process.
  const mentions = names
    .flatMap((name, label) =>
      [...text.matchAll(new RegExp(name, "gu"))].map(({ 0: match, index }) => ({
        label,
        start: index,
        end: index + match.length,
      })),
    )
    .sort((a, b) => a.start - b.start);
  const latest = new Map<number, number>();
  const accounts = mentions.flatMap(({ label, start, end }) => {
    latest.set(label, start);
    if (latest.size < labels.length) return [];
    const first = links.find(({ from, to }) => latest.get(from)! > latest.get(to)!)?.to ?? 0;
    return [{ start: Math.min(...latest.values()), end, first }];
  });
  const shortest = Math.min(...accounts.map(({ start, end }) => end - start));

  // Sentences and lines, without bare numbering or code such as "loop {".
  const units: { start: number; end: number }[] = [];
  let from = 0;
  for (const { index, 0: stop } of text.matchAll(/\n|[;。！？]|[.!?](?=\s|$)|$/gu)) {
    const unit = text.slice(from, index);
    if (/\p{L}/u.test(unit) && !/[{}]|\(\)/u.test(unit)) units.push({ start: from, end: index });
    from = index + stop.length;
  }
  return accounts.some(({ start, end, first }) => {
    if (end - start > shortest * 3) return false;
    const begins = units.filter((unit) => unit.end <= start).length;
    const ends = units.filter((unit) => unit.start < end).length;
    const back = new RegExp(
      `\\b(?:returns?|returning|back) to (?:the )?(?:(?:start|beginning|first|initial|top)\\b|${names[first]!})`,
      "gu",
    );
    // A heading above the steps or a closing remark can carry the wording.
    return units.slice(Math.max(0, begins - 2), ends + 2).some((unit) => {
      const sentence = text.slice(unit.start, unit.end);
      return [...sentence.matchAll(repetition), ...sentence.matchAll(back)].some(
        ({ index }) => !negation.test(sentence.slice(0, index)),
      );
    });
  });
}
