import { HANDWRITING_OVERLAP, HANDWRITING_REMOVED } from "../source-markers.js";
import type { VisualExtractionPayloadV2 } from "./response-v2.js";

function key(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

// A one-word label such as "Margin:". Numbered questions and lettered choices are print.
const LABEL = /^\s*\p{L}{2,}\s*[:：]/u;

// Removes lines made up of handwriting. A printed line that only mentions a note stays.
export function handwritingFilter(handwrittenText: readonly string[]) {
  const written = handwrittenText.flatMap((s) => s.split(/\r?\n/)).filter(key);
  const notes = written.map(key);
  const joined = notes.join("");
  const phrases = new Set(notes);
  const sentences = new Set(
    written.filter((line) => line.split(/\s+/).filter(key).length > 1).map(key),
  );
  if (!notes.every((note) => /^\d{1,4}$/.test(note))) phrases.add(joined);
  if (sentences.size) sentences.add(joined);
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
        // One word after a label can be a printed term. A labelled sentence is a copied note.
        const label = sentences.has(phrase) ? LABEL.exec(lines[first]!)?.[0] : undefined;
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
