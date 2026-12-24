export interface InlinePiece<T> {
  run: T;
  text: string;
  /** Backticks that start or end inline code. Hide these when showing the text. */
  marker: boolean;
}
export interface InlineSegment<T> {
  code: boolean;
  pieces: InlinePiece<T>[];
}

function codeSpans(text: string) {
  const tokens = Array.from(text.matchAll(/`+|[\r\n]/g), ({ 0: token, index }) => ({
    index,
    length: token.startsWith("`") ? token.length : 0,
  }));
  const spans: { start: number; from: number; to: number; end: number }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i]!;
    if (!open.length) continue;
    let j = i + 1;
    while (tokens[j]?.length && tokens[j]!.length !== open.length) j++;
    const close = tokens[j];
    if (!close?.length) continue;
    let from = open.index + open.length;
    let to = close.index;
    const code = text.slice(from, to);
    // One space on each side lets code start or end with a backtick.
    if (code.startsWith(" ") && code.endsWith(" ") && code.trim()) {
      from++;
      to--;
    }
    spans.push({ start: open.index, from, to, end: close.index + close.length });
    i = j;
  }
  return spans;
}

/**
 * Finds the inline code in one line or field of text. Every studio view and export uses this rule,
 * and the saved text keeps its backticks.
 *
 * As in CommonMark, code ends at the next run of backticks as long as the one that opened it.
 * Unmatched backticks are ordinary text. Code can cross text formatting, but not a line break or
 * a run without text, such as an equation.
 */
export function inlineSegments<T>(
  runs: readonly T[],
  textOf: (run: T) => string | undefined,
): InlineSegment<T>[] {
  const spans = codeSpans(runs.map((run) => textOf(run) ?? "\n").join(""));
  const segments: InlineSegment<T>[] = [];
  let current: (typeof spans)[number] | undefined;
  function add(piece: InlinePiece<T>, span?: (typeof spans)[number]) {
    if (!segments.length || span !== current) segments.push({ code: !!span, pieces: [] });
    current = span;
    segments.at(-1)!.pieces.push(piece);
  }
  let start = 0;
  let next = 0;
  for (const run of runs) {
    const text = textOf(run);
    if (text === undefined) {
      add({ run, text: "", marker: false });
      start++;
      continue;
    }
    const end = start + text.length;
    for (let at = start; at < end;) {
      while (spans[next] && spans[next]!.end <= at) next++;
      const span = spans[next];
      const inside = span && at >= span.start ? span : undefined;
      const stops = inside ? [inside.from, inside.to, inside.end] : [span?.start ?? end];
      const stop = Math.min(
        end,
        stops.find((n) => n > at)!,
      );
      add(
        {
          run,
          text: text.slice(at - start, stop - start),
          marker: !!inside && (at < inside.from || at >= inside.to),
        },
        inside,
      );
      at = stop;
    }
    start = end;
  }
  return segments;
}
