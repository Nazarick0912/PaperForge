import { HANDWRITING_OVERLAP, HANDWRITING_REMOVED } from "../source-markers.js";
import type { WorkerPlannedPageGeometry } from "../pdf/types.js";
import type { VisualExtractionPayloadV2 } from "./response-v2.js";

function key(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

const HANDWRITING_LABEL = /^\s*(?:margin(?:\s+note)?|handwritten|handwriting|annotation)\s*[:：]/iu;

// Removes lines made up of handwriting. A printed line that only mentions a note stays.
export function handwritingFilter(handwrittenText: readonly string[]) {
  const notes = handwrittenText
    .flatMap((s) => s.split(/\r?\n/))
    .map(key)
    .filter(Boolean);
  const joined = notes.join("");
  const phrases = new Set(notes);
  if (!notes.every((note) => /^\d{1,4}$/.test(note))) phrases.add(joined);
  let removed = false;
  let ambiguous = false;

  function keepLines(lines: readonly string[]) {
    const keys = lines.map(key);
    const text = keys.join("");
    const lineAt = keys.flatMap((value, line) => Array<number>(value.length).fill(line));
    let length = 0;
    const ends = keys.map((value) => (length += value.length));
    const copied = new Set<number>();
    const wrappedPrint = new Set<number>();
    for (const phrase of phrases) {
      if (!phrase || !text.includes(phrase)) continue;
      ambiguous = true;
      if (phrase.length < 5) continue;
      for (let at = text.indexOf(phrase); at >= 0; at = text.indexOf(phrase, at + 1)) {
        const first = lineAt[at]!;
        const last = lineAt[at + phrase.length - 1]!;
        let start = ends[first]! - keys[first]!.length;
        const label = HANDWRITING_LABEL.exec(lines[first]!)?.[0];
        if (label && at === start + key(label).length) start = at;
        // The match may cover part of a line. Every line it touches must be handwriting.
        const handwritten = joined.includes(text.slice(start, ends[last]));
        if (!handwritten && first === last) continue;
        for (let line = first; line <= last; line++)
          (handwritten ? copied : wrappedPrint).add(line);
      }
    }
    return keys.map((value, line) => {
      if (!value) return true;
      if (
        copied.has(line) ||
        (value.length >= 5 && joined.includes(value) && !wrappedPrint.has(line))
      ) {
        removed = true;
        return false;
      }
      if (joined.includes(value)) ambiguous = true;
      return true;
    });
  }
  return {
    keepLines,
    get limitation() {
      return removed ? HANDWRITING_REMOVED : ambiguous ? HANDWRITING_OVERLAP : undefined;
    },
  };
}

// Finds the lines that copy whole handwritten entries, even when they wrap elsewhere.
// A line that matches part of an entry, or joins several entries, may be print.
function copiedLines(lines: readonly string[], handwrittenText: readonly string[]) {
  const unlabelled = (line: string) => key(line.replace(HANDWRITING_LABEL, ""));
  const native = lines
    .map((line, index) => ({
      index,
      text: unlabelled(line),
      labelled: HANDWRITING_LABEL.test(line),
    }))
    .filter(({ text }) => text);
  const entries = handwrittenText
    .flatMap((s) => s.split(/\r?\n/))
    .map(unlabelled)
    .filter(Boolean);

  // The shortest run of lines that equals a run of entries.
  function matchEnd(line: number, entry: number) {
    let left = "";
    let right = "";
    do {
      const next = left.length <= right.length ? native[line++]?.text : entries[entry++];
      if (next === undefined) return undefined;
      if (left.length <= right.length) left += next;
      else right += next;
      if (!left.startsWith(right) && !right.startsWith(left)) return undefined;
    } while (left !== right);
    return { line, entry };
  }

  const copied = new Set<number>();
  const visited = new Set<string>();
  for (let firstLine = 0; firstLine < native.length; firstLine++) {
    for (let firstEntry = 0; firstEntry < entries.length; firstEntry++) {
      if (visited.has(firstLine + ":" + firstEntry)) continue;
      const copies: typeof native = [];
      let line = firstLine;
      let entry = firstEntry;
      for (let end = matchEnd(line, entry); end; end = matchEnd(line, entry)) {
        visited.add(line + ":" + entry);
        const run = native.slice(line, end.line);
        if (run.length > 1 || end.entry - entry === 1 || run[0]!.labelled) copies.push(...run);
        ({ line, entry } = end);
      }
      const length = copies.reduce((sum, { text }) => sum + text.length, 0);
      const shortNumbers = entries.slice(firstEntry, entry).every((s) => /^\d{1,4}$/.test(s));
      if (length >= 5 && !shortNumbers) for (const { index } of copies) copied.add(index);
    }
  }
  return copied;
}

// Returns the text of each native segment on a marked page, with "" where none survives.
export function survivingNativeText(
  segments: readonly string[],
  handwrittenText: readonly string[],
  layer: WorkerPlannedPageGeometry["textLayer"],
): readonly string[] {
  if (layer === "digital" || layer === "annotated") return segments;
  if (layer === "scan") return segments.map(() => "");
  const parts = segments.map((text) => text.split(/\r?\n/));
  const copied = copiedLines(parts.flat(), handwrittenText);
  let offset = 0;
  return parts.map((lines, i) => {
    const kept = lines.filter(() => !copied.has(offset++));
    if (kept.length === lines.length) return segments[i]!;
    return kept.join("").trim() ? kept.join("\n") : "";
  });
}

// A visual answer covers one page or crop. Other crops retain their own print.
export function excludeHandwriting(
  raw: VisualExtractionPayloadV2,
  extractionWarnings: readonly string[],
) {
  const filter = handwritingFilter(raw.handwrittenText);
  function cleanLines(values: readonly string[]) {
    const lines = values.flatMap((value) => value.split(/\r?\n/));
    const keep = filter.keepLines(lines);
    return lines.filter((_, i) => keep[i]);
  }
  function clean(value: string) {
    const lines = cleanLines([value]);
    return lines.length === value.split(/\r?\n/).length ? value : lines.join("\n");
  }
  const optional = (value: string | null) => (value && clean(value)) || null;
  const observation: VisualExtractionPayloadV2 = {
    ...raw,
    newlyRecoveredText: cleanLines(raw.newlyRecoveredText).filter(Boolean),
    tables: raw.tables.map((table) => ({
      headers: table.headers.map(clean),
      caption: optional(table.caption),
      rows: table.rows.map((row) =>
        row.map((cell) => {
          const displayText = clean(cell.displayText);
          return displayText === cell.displayText || displayText.trim()
            ? { ...cell, displayText }
            : { status: "blank", displayText: "" };
        }),
      ),
    })),
    mathematicalExpressions: raw.mathematicalExpressions
      .filter((e) => clean(e.displayText) === e.displayText && clean(e.latex) === e.latex)
      .map((e) => ({ ...e, notes: optional(e.notes) })),
    observableComponents: raw.observableComponents
      .filter((c) => clean(c.id) === c.id)
      .map((c) => ({
        ...c,
        label: clean(c.label),
        componentType: clean(c.componentType),
        approximatedValue: optional(c.approximatedValue),
      })),
    observableRelationships: raw.observableRelationships
      .filter((r) => clean(r.from) === r.from && clean(r.to) === r.to)
      .map((r) => ({
        ...r,
        label: optional(r.label),
        relationType: clean(r.relationType),
      })),
    chartObservations: raw.chartObservations.map((chart) => ({
      ...chart,
      chartType: clean(chart.chartType) || "unknown",
      title: optional(chart.title),
      axes: chart.axes.map((axis) => ({
        ...axis,
        label: optional(axis.label),
        units: optional(axis.units),
        tickLabels: cleanLines(axis.tickLabels),
      })),
      seriesLabels: cleanLines(chart.seriesLabels),
      observableTrends: cleanLines(chart.observableTrends),
      approximatedValues: cleanLines(chart.approximatedValues),
    })),
    optionalInterpretation: optional(raw.optionalInterpretation),
    extractionLimitations: cleanLines(raw.extractionLimitations),
    unreadableOrUncertain: cleanLines(raw.unreadableOrUncertain),
  };
  const warnings = cleanLines(extractionWarnings);
  return {
    observation,
    warnings,
    limitation: filter.limitation,
  };
}
