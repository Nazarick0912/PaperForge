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
  const starts = startsOf(notes);
  const words = notes.flatMap((note, i) =>
    /^\d{1,4}$/.test(note) ? [] : [{ start: starts[i]!, end: starts[i + 1]! }],
  );
  const phrases = new Set(notes);
  if (words.length) phrases.add(joined);
  let removed = false;
  let ambiguous = false;

  function matchesNote(value: string) {
    if (!value || !words.length) return false;
    for (let at = joined.indexOf(value); at >= 0; at = joined.indexOf(value, at + 1)) {
      if (words.some(({ start, end }) => start < at + value.length && end > at)) return true;
    }
    return false;
  }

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
        const handwritten = matchesNote(text.slice(start, ends[last]));
        if (!handwritten && first === last) continue;
        for (let line = first; line <= last; line++)
          (handwritten ? copied : wrappedPrint).add(line);
      }
    }
    return keys.map((value, line) => {
      if (!value) return true;
      if (
        copied.has(line) ||
        (value.length >= 5 && matchesNote(value) && !wrappedPrint.has(line))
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

// Where each text starts once joined, with the total length last.
function startsOf(texts: readonly string[]) {
  let at = 0;
  return [0, ...texts.map((text) => (at += text.length))];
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

  const lineText = native.map(({ text }) => text).join("");
  const entryText = entries.join("");
  const lineStarts = startsOf(native.map(({ text }) => text));
  const entryStarts = startsOf(entries);

  // A line start and an entry start can only match again at the same distance apart. Each distance
  // keeps its last pair, so the text between two pairs is compared once.
  const matches = new Map<
    number,
    { line: number; entry: number; length: number; words: boolean; copies: [number, number][] }
  >();
  // Counts the copies that open and close at each line. A line inside any open copy is handwriting.
  const opened = new Int32Array(native.length + 1);
  for (const [line, lineStart] of lineStarts.entries()) {
    for (const [entry, entryStart] of entryStarts.entries()) {
      const match = matches.get(lineStart - entryStart);
      if (
        !match ||
        lineText.slice(lineStarts[match.line], lineStart) !==
          entryText.slice(entryStarts[match.entry], entryStart)
      ) {
        const start = { line, entry, length: 0, words: false, copies: [] };
        matches.set(lineStart - entryStart, start);
        continue;
      }
      const joinsEntries = line - match.line === 1 && entry - match.entry > 1;
      if (!joinsEntries || native[match.line]!.labelled) {
        match.copies.push([match.line, line]);
        match.length += lineStart - lineStarts[match.line]!;
      }
      match.words ||= entries.slice(match.entry, entry).some((s) => !/^\d{1,4}$/.test(s));
      match.line = line;
      match.entry = entry;
      if (match.length < 5 || !match.words) continue;
      for (const [first, end] of match.copies.splice(0)) {
        opened[first]! += 1;
        opened[end]! -= 1;
      }
    }
  }
  let open = 0;
  const copied = native.filter((_, line) => (open += opened[line]!) > 0);
  return new Set(copied.map(({ index }) => index));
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
