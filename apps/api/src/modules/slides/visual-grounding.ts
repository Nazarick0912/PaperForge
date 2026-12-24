import type { SlideDiagram, SlideTable } from "@paperforge/shared";
import type { Passages } from "./compatible-request.js";
import type { Evidence } from "./slide-evidence.js";

export function containsFormula(text: string, latex: string) {
  const compact = (s: string) => s.replace(/\s*([^\p{L}\p{N}\s])\s*/gu, "$1").trim();
  const source = compact(text),
    formula = compact(latex);
  if (!formula) return false;
  for (let i = source.indexOf(formula); i >= 0; i = source.indexOf(formula, i + 1)) {
    const before = source.slice(0, i),
      after = source.slice(i + formula.length);
    if (!/[\p{L}\p{N}_\\]$|\d[.,]$/u.test(before) && !/^[\p{L}\p{N}_^]|^[.,]\d/u.test(after))
      return true;
  }
  return false;
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
const words = (s: string) => normalize(s).match(/[\p{L}\p{M}]+/gu) ?? [];
const phrase = (s: string) =>
  " " +
  normalize(s)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim() +
  " ";
function diagramSupported(visual: SlideDiagram, text: string, items: string[]) {
  const labels = visual.labels.map(phrase);
  if (labels.includes("  ")) return false;
  if (visual.structure === "hierarchy") {
    const groups = items.map(phrase);
    return visual.links.every(({ from, to }) =>
      groups.some((item) => item.includes(labels[from]!) && item.includes(labels[to]!)),
    );
  }
  const source = phrase(text);
  const positions = labels.map((label) => source.indexOf(label));
  if (positions.includes(-1) || new Set(positions).size !== labels.length) return false;
  // A directed path always advances. A ring has exactly one edge back to
  // the first mention regardless of how its vertices were numbered.
  return (
    visual.links.filter(({ from, to }) => positions[from]! > positions[to]!).length ===
    (visual.structure === "cycle" ? 1 : 0)
  );
}

const measurement = /(?<![\p{L}\d])[-+−]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?/gu;
function unitAfter(text: string, end: number) {
  return /^[ \t]*([%\p{L}°µ/²³]+)/u.exec(text.slice(end))?.[1];
}
const headerUnit = (header: string) => /\(([%\p{L}°µ/²³]+)\)\s*$/u.exec(header)?.[1];

function matchesValue(source: string, cell: string, header: string, sourceUnit?: string) {
  return [...cell.matchAll(measurement)].every((number) => {
    const inline = unitAfter(cell, number.index + number[0].length);
    const inherited = headerUnit(header);
    if (inline && inherited && inline !== inherited) return false;
    const unit = inline ?? inherited;
    return [...source.matchAll(measurement)].some((value) => {
      if (value[0] !== number[0]) return false;
      const original = unitAfter(source, value.index + value[0].length) ?? sourceUnit;
      if (unit) return unit === original;
      return (
        !original ||
        !/^(?:%|[kμµcmn]?g|[kcmn]?m|[mµ]?s|[mk]?L|°[CF]|Hz|[KMGT]?B|[kM]?W|[kM]?Pa|[kM]?J|[km]?m\/[hs])$/u.test(
          original,
        )
      );
    });
  });
}

function rowsSupported(visual: SlideTable, lines: string[], evidence: Evidence[]) {
  const tables = evidence.flatMap(({ data }) => (data.table ? [data.table] : []));
  return visual.rows.every((row) =>
    row.every((cell, i) => {
      if (!/\d/u.test(cell)) return true;
      const label = phrase(row[0]!);
      if (label === "  ") return false;
      const header = visual.header[i]!;
      if (tables.length)
        return tables.some((table) =>
          table.cells.some((value) => {
            if (value.role === "header" || value.content.state !== "text") return false;
            const heading = table.cells.find(
              (c) => c.role === "header" && c.column === value.column,
            );
            const name = heading?.content.state === "text" ? heading.content.text : "";
            return (
              matchesValue(value.content.text, cell, header, headerUnit(name)) &&
              table.cells.some(
                (c) =>
                  c.row <= value.row &&
                  c.row + c.rowSpan > value.row &&
                  c.content.state === "text" &&
                  phrase(c.content.text) === label,
              )
            );
          }),
        );
      return lines.some((line) => phrase(line).includes(label) && matchesValue(line, cell, header));
    }),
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
  const vocabulary = new Set(words(text));
  const phrases = visual.kind === "table" ? visual.rows.flat() : visual.labels;
  if (phrases.some((value) => words(value).some((word) => !vocabulary.has(word)))) return false;
  const lines = text.split(/\n|[;。！？]|[.!?,](?=\s|$)/u);
  if (visual.kind === "diagram") {
    const lists = text.match(/(?:^[ \t]*(?:[-*•]|\d+[.)])\s+[^\n]+(?:\n|$))+/gmu) ?? [];
    const structured = evidence.flatMap(({ data }) =>
      data.figure ? [data.figure.visibleLabels.join(" ")] : [],
    );
    if (!diagramSupported(visual, text, [...lines, ...lists, ...structured])) return false;
    return visual.labels.every((label) => matchesValue(text, label, ""));
  }
  for (const word of approved.flatMap(words)) vocabulary.add(word);
  if (visual.header.some((value) => words(value).some((word) => !vocabulary.has(word))))
    return false;
  return rowsSupported(visual, lines, evidence);
}
