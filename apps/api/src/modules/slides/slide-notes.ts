import type { SlideVisual } from "@paperforge/shared";
import { readings } from "./chart-grounding.js";
import { normalize } from "./source-text.js";

type Kind = SlideVisual["kind"];

const nouns: Record<Kind, string> = {
  chart: "(?<!flow[ -]?)charts?|graphs?|plots?|histograms?",
  table: "tables?(?! of contents)",
  diagram: "diagrams?|flow[ -]?charts?|timelines?",
  figure: "figures?|images?|pictures?|photos?|illustrations?|screenshots?",
  maths: "formulas?|formulae|equations?",
  code: "code|snippets?|listings?",
};
/** Parts that only exist while the visual does. */
const parts: Partial<Record<Kind, string>> = {
  chart: "bars?|curves?|axis|axes|[xy]-axis|trend ?lines?|legend|data points?",
  table: "rows?|columns?|cells?",
  diagram: "arrows?|nodes?|boxes|branches",
};
const replacements: Record<Kind, string | undefined> = {
  chart: "chart",
  table: "table",
  diagram: "diagram",
  figure: "figure",
  maths: undefined,
  code: undefined,
};
/** What a chart or diagram does and a table does not, and the other way round. */
const shapes: Partial<Record<Kind, RegExp>> = {
  chart:
    /\b(?:plot(?:s|ted|ting)|bars?|curves?|lines?|ax[ie]s|slop\w+|steep\w*|tall\w*|short\w*|height|peaks?|legend|scale)\b/iu,
  table: /\b(?:rows?|columns?|cells?)\b/iu,
  diagram: /\b(?:arrows?|nodes?|box(?:es)?|branch\w*|path|follow)\b/iu,
  figure: /\b(?:left|right|top|bottom|colou?rs?|shad\w+)\b/iu,
};

const determiner = "(?:the|this|that|these|those|our|your|each|every)";
const styles =
  "(?:bar|line|column|curve|comparison|summary|data|results?|process|cycle|hierarchy|network|following|above|accompanying|small|simple|completed?|whole|final|same|first|second)";
const direct =
  "\\b(?:look(?:ing)? at|point(?:ing)? (?:to|at|out)|refer(?:ring)? to|see|read(?:ing)?|show|walk(?:ing)? through|go(?:ing)? through|highlight|trace|study|use|using|return to|pause (?:on|at))\\b";
const shows =
  "(?:shows?|displays?|plots?|illustrates?|compares?|presents?|lists?|depicts?|summari[sz]es)";
const placed =
  "(?:above|below|here|shown|displayed|on (?:the |this )?(?:slide|screen|left|right)|beside|opposite)";
const shownHere =
  /\b(?:as (?:shown|plotted|charted|pictured|tabulated|drawn|illustrated)|(?:shown|plotted|listed|displayed|pictured) (?:above|below|here|on (?:the |this )?(?:slide|screen)))\b/iu;
const readAloud =
  /\b(?:read|say|quote|call|recite)\b.*\b(?:aloud|out|values?|numbers?|decimals?|digits|probabilities|percentages)\b|\b(?:exact|these|those|plotted|shown|displayed|listed) (?:\p{L}+ )?(?:values|numbers|decimals|digits|probabilities|percentages)\b/iu;
const source = /^\s*source:/iu;
/** The class can find a visual that the notes locate in the source. */
const located = /\b(?:pages?|slides?|p\.|pp\.)\s*\d+/iu;
const dangling =
  /^(?:it|its|they|their|these|those|this|that|here|there|notice|note|both|each one)\b/iu;

const word = (text: string) => `(?<![\\p{L}\\p{N}-])(?:${text})(?![\\p{L}\\p{N}-])`;

/** Whether a sentence relies on a visual of this kind being on the slide. */
function refersTo(sentence: string, kind: Kind, context: string, planned: boolean) {
  for (const match of sentence.matchAll(new RegExp(word(nouns[kind]), "giu"))) {
    const noun = match[0].toLowerCase();
    const before = sentence.slice(0, match.index);
    const after = sentence.slice(match.index + match[0].length);
    const topic = (phrase: string) => new RegExp(word(phrase), "iu").test(context);
    const modifier = /([\p{L}-]+)\s+$/u.exec(before)?.[1]?.toLowerCase();
    const next = /^\s+([\p{L}-]+)/u.exec(after)?.[1]?.toLowerCase();
    const plain =
      !modifier ||
      new RegExp(`^(?:${determiner}|${styles}|an?|to|at|see|of|in|on)$`, "u").test(modifier);
    // A lesson on hash tables or graph traversal can name its subject.
    if (!plain && topic(`${modifier} ${noun}`)) continue;
    if (next && !new RegExp(`^${shows}$`, "u").test(next) && topic(`${noun} ${next}`)) continue;
    const presents = new RegExp(`^\\s+(?:\\p{L}+ly\\s+)?${shows}\\b`, "iu").test(after);
    const sited = new RegExp(`^\\s+${placed}\\b`, "iu").test(after);
    const definite = new RegExp(
      `\\b${determiner}\\s+(?:${planned ? "[\\p{L}-]+" : styles}\\s+){0,2}$`,
      "iu",
    ).test(before);
    const directed = new RegExp(
      `${direct}\\s+(?:${determiner}\\s+)?(?:${styles}\\s+){0,2}$`,
      "iu",
    ).test(before);
    if (sited || directed || (presents && (definite || !before.trim()))) return true;
    if (topic(noun)) continue;
    if (definite || (planned && presents)) return true;
  }
  const part = parts[kind];
  return (
    planned &&
    !!part &&
    [
      ...sentence.matchAll(
        new RegExp(`\\b${determiner}\\s+(?:[\\p{L}-]+\\s+)?(${part})\\b`, "giu"),
      ),
    ].some(([, name]) => !new RegExp(word(name!), "iu").test(context))
  );
}

/** Removes an aside such as "As the chart shows," and keeps the statement around it. */
function withoutAside(sentence: string, kinds: Kind[]) {
  const visual = `${determiner}\\s+(?:${styles}\\s+){0,2}(?:${kinds.map((kind) => nouns[kind]).join("|")})`;
  const kept = sentence
    .replace(new RegExp(`\\s*\\((?:see|as shown in|shown in)\\s+${visual}\\)`, "iu"), "")
    .replace(
      new RegExp(
        `^as\\s+(?:${visual}\\s+${shows}|(?:shown|seen|plotted|listed)\\s+(?:in|on|by)\\s+${visual}),\\s*`,
        "iu",
      ),
      "",
    )
    .replace(
      new RegExp(
        `,?\\s+as\\s+(?:${visual}\\s+${shows}|(?:shown|seen|plotted|listed)\\s+(?:in|on|by)\\s+${visual})(?=[.!?]?$)`,
        "iu",
      ),
      "",
    );
  return kept === sentence ? sentence : kept.charAt(0).toUpperCase() + kept.slice(1);
}

/** Every label and value a visual puts on the slide. */
export function visualText(visual: SlideVisual | undefined): string {
  switch (visual?.kind) {
    case "table":
      return [...visual.header, ...visual.rows.flat()].join("\n");
    case "chart":
      return [
        ...visual.categories,
        ...visual.series.flatMap(({ name, values }) => [name, ...values.map(String)]),
      ].join("\n");
    case "diagram":
      return [...visual.labels, ...visual.links.flatMap(({ label }) => label ?? [])].join("\n");
    case "maths":
      return visual.block.latex;
    case "code":
      return visual.block.text;
    default:
      return "";
  }
}

/** The numbers a visual shows, without those that only name a row or a category. */
export function visualNumbers(visual: {
  kind?: string;
  rows?: string[][];
  series?: { values: number[] }[];
  links?: { label?: string }[];
}) {
  const written = [
    ...(visual.rows?.flatMap((row) => row.slice(1)) ?? []),
    ...(visual.links?.flatMap(({ label }) => label ?? []) ?? []),
  ];
  return [
    ...written.flatMap((text) => readings(text).map(({ value }) => value)),
    ...(visual.series?.flatMap(({ values }) => values) ?? []),
  ];
}

interface Reconciliation {
  /** The kinds the notes were written for: the planned visual, its drafts, or the replaced one. */
  written: Kind[];
  /** The visual that is on the slide now, if any. */
  visual?: SlideVisual;
  /** The visible text of the slide. */
  text: string[];
  /** Values that left with the old visual. The notes may not repeat them unless they are visible. */
  removed: number[];
  /** Also drop any other decimal that the slide does not show. */
  generated?: boolean;
}

/**
 * Brings speaker notes in line with the visual that is really on the slide. Sentences that need a
 * missing visual or its values are left out. A visual of another kind keeps the ones that are still
 * true of it. Source credits and everything else stay as written. Undefined means nothing is left.
 */
export function reconcileNotes(
  notes: string | undefined,
  { written, visual, text, removed, generated }: Reconciliation,
): string | undefined {
  if (!notes) return notes;
  const context = normalize(text.join("\n"));
  const visible = new Set(
    readings([...text, visualText(visual)].join("\n")).map(({ value }) => value),
  );
  const gone = new Set(removed.filter((value) => !visible.has(value)));
  // The writer may call a planned visual by another name. A source figure can be of any kind.
  const loose = generated || written.includes("figure");
  const kinds = new Set<Kind>([
    ...written,
    ...(loose ? (["chart", "table", "diagram"] as const) : []),
  ]);
  const absent = [...kinds].filter((kind) => kind !== visual?.kind);
  const shown = visual && replacements[visual.kind];

  function keep(original: string): string | undefined {
    if (located.test(original)) return original;
    let sentence = withoutAside(original, absent);
    const missing = absent.filter((kind) =>
      refersTo(sentence, kind, context, written.includes(kind)),
    );
    if (missing.length) {
      if (!shown) return;
      for (const kind of missing)
        sentence = sentence.replace(
          new RegExp(
            `(?:\\b(?:bar|line|column|curve|process|cycle|network)\\s+)*${word(nouns[kind])}`,
            "giu",
          ),
          (name) =>
            /^\p{Lu}/u.test(name) ? shown.charAt(0).toUpperCase() + shown.slice(1) : shown,
        );
      // "The tallest bar" has no counterpart in a table.
      if (missing.some((kind) => shapes[kind]?.test(sentence))) return;
    }
    if (!visual && shownHere.test(sentence)) return;
    if (!visible.size && readAloud.test(sentence)) return;
    const stale = readings(sentence).some(
      ({ value, text }) =>
        gone.has(value) || (generated && text.includes(".") && !visible.has(value)),
    );
    return stale ? undefined : sentence;
  }

  const lines = notes.split("\n").map((line) => {
    if (source.test(line)) return line;
    let dropped = false;
    // "e.g. the chart" is not the end of a sentence.
    const sentences = line.split(
      /(?<=[.!?。！？])(?<!\b(?:e\.g|i\.e|vs|cf|approx|fig|no|p|pp)\.)\s+/iu,
    );
    const kept = sentences.flatMap((sentence) => {
      // "It falls fastest here" says nothing once the sentence it follows is gone.
      const result = dropped && dangling.test(sentence) ? undefined : keep(sentence);
      dropped = result === undefined;
      return result ?? [];
    });
    return kept.length === sentences.length && kept.every((s, i) => s === sentences[i])
      ? line
      : kept.join(" ");
  });
  const result = lines.filter((line, i) => line.trim() || !notes.split("\n")[i]!.trim()).join("\n");
  return result.trim() ? result : undefined;
}
