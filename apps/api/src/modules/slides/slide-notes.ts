import type { SlideVisual } from "@paperforge/shared";
import { mentions, readings } from "./chart-grounding.js";
import { normalize } from "./source-text.js";

type Kind = SlideVisual["kind"];

const nouns: Record<Kind, string> = {
  chart: "(?<!flow[ -]?)(?:(?:bar|line|column|area)-)?charts?|graphs?|plots?|histograms?",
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
/** The parts of one type of chart that another type does not draw. */
const typeParts = { bar: "bars?", line: "lines?|curves?|slopes?|trend ?lines?" };
const typeOf = (chartType: string) => (chartType === "bar" ? "bar" : "line");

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
const quantity = "values?|numbers?|decimals?|digits|probabilities|percentages";
/** Asks for the values themselves, as in "Read the exact decimals aloud". */
const readAloud = [
  `\\b(?:read|say|quote|call|recite)\\b.*\\b(${quantity})\\b.*\\b(?:aloud|out)\\b`,
  `\\b(?:read|quote|call|recite)\\b(?: (?:out|aloud))? (?:the|each|every|all|its|their|exact)\\b(?: \\p{L}+){0,2} (${quantity})\\b`,
  `\\b(?:exact|these|those|plotted|shown|displayed|listed) (?:\\p{L}+ )?(${quantity})\\b`,
].map((pattern) => new RegExp(pattern, "iu"));
const source = /^\s*source:/iu;
/** The class can find a visual that the notes locate in the source. */
const located = /\b(?:pages?|slides?|p\.|pp\.)\s*\d+/iu;
/** What a chart or a table does, and what can be seen in it. */
const moves =
  "falls?|fell|drops?|dropped|declines?|decreases?|shrinks?|rises?|rose|climbs?|increases?|grows?|grew|(?:goes|go|went) (?:up|down)|peaks?|jumps?|levels? off|flattens?|doubles?|halves|shows?|displays?|compares?|plots?|lists?|reach(?:es)?|starts?|ends?";
const seen =
  "bars?|curves?|lines?|ax[ei]s|rows?|columns?|cells?|arrows?|nodes?|boxes|values?|numbers?|decimals?|digits|drops?|falls?|rises?|peaks?|gaps?|jumps?|slopes?|trends?|patterns?|shapes?|heights?|colou?rs?";
const adverb = "(?:\\p{L}+ly|also|then|even|only|still|never|always|now)";
/**
 * A sentence that says nothing once the sentence before it is gone, as in "It falls most here".
 * "This exercise is optional" and "Note that both teams answer" stand on their own.
 */
const dangling = [
  `^(?:it|they|this|that|these|those|both|here|there|each(?: one)?)(?: ${adverb})* (?:${moves})\\b`,
  `^(?:it|they|this|that|these|those) (?:is|are|was|were) (?:${adverb} )?(?:why|where|how|because|(?:the )?(?:tall|short|high|low|larg|small|steep|great)(?:er|est)|[≈~]?\\d)`,
  `^(?:this|that) (?:means|explains|suggests|proves|confirms|happens)\\b`,
  `^(?:its|their|this|that|these|those|both)(?: [\\p{L}-]+)? (?:${seen})\\b`,
  `^(?:notice|note|see|here|there)\\b(?: that| is| are)? (?:how|where|the|its|their|this|that|these|those)\\b(?: [\\p{L}-]+){0,2} (?:${seen}|${moves})\\b`,
].map((pattern) => new RegExp(pattern, "iu"));

const word = (text: string) => `(?<![\\p{L}\\p{N}-])(?:${text})(?![\\p{L}\\p{N}-])`;

/** Links, addresses, paths, code and names such as chart_id, chartId and chart(). */
const literal = new RegExp(
  [
    "`[^`]+`",
    '\\p{L}[\\p{L}\\p{N}+.-]*://[^\\s<>"]*[^\\s<>"\'.,;:!?)\\]]',
    "[^\\s@<>()]+@[^\\s@<>()]+\\.\\p{L}+",
    '(?<![\\p{L}\\p{N}])(?:[\\p{L}\\p{N}_-]+\\.)+\\p{Ll}{2,}(?:[/?#:](?:[^\\s<>"]*[^\\s<>"\'.,;:!?)\\]])?)?',
    "(?<![\\p{L}\\p{N}])[\\p{L}\\p{N}_.~-]*/(?:[\\p{L}\\p{N}_.~-]+/)+[\\p{L}\\p{N}_~-]*",
    "(?<=^|[\\s(\"'])/[\\p{L}\\p{N}_~-]+",
    "[\\p{L}\\p{N}-]*_[\\p{L}\\p{N}_-]*",
    "(?<![\\p{L}\\p{N}])\\p{L}*\\p{Ll}\\p{Lu}[\\p{L}\\p{N}]*",
    "[\\p{L}\\p{N}]+\\(\\)",
    "(?<=^|\\s)(?:--?|[#@$])\\p{L}[\\p{L}\\p{N}-]*",
  ].join("|"),
  "gu",
);

/** Swaps every literal for one private character, so that no rule can read or change it. */
function withoutLiterals(text: string) {
  const kept: string[] = [];
  const plain = text.replace(literal, (found) =>
    kept.length < 0x1000 ? String.fromCharCode(0xe000 + kept.push(found) - 1) : found,
  );
  const restore = (value: string) =>
    value.replace(/[\uE000-\uEFFF]/gu, (mark) => kept[mark.charCodeAt(0) - 0xe000] ?? mark);
  return { plain, restore };
}

const ordinal =
  "first|second|third|fourth|fifth|sixth|last|final|next|previous|other|remaining|left(?:most|-hand)?|right(?:most|-hand)?|top(?:most)?|bottom|middle|central|upper|lower";
const extreme =
  "(?:tall|short|high|low|larg|small|bigg|long|great|steep|rar|likeli|few|weak|strong)est|maximum|minimum";
const colour = "red|orange|yellow|green|blue|purple|grey|gray|black|dark(?:er)?|light(?:er)?";
const modifiers = `(?:(?:${ordinal}|${extreme}|${colour}|two|three|four|and|or|to|the),? )*`;

/** Rows, lines and bars that are not on the slide, such as rows of students or lines of a handout. */
const elsewhere = new RegExp(
  [
    "\\b(?:rais\\p{L}+|sets?|setting) the bar\\b",
    "\\bthe bottom line\\b",
    `\\b(?:ask|invite|tell|get|want|call on) (?:(?:everyone|anyone|students|people|someone) in )?(?:both |all |each |every )?${modifiers}(?:rows?|columns?) to\\b`,
    `\\b${modifiers}(?:[\\p{L}-]+ )?(?:rows?|columns?|lines?|values?|numbers?|boxes|box) (?:of|in|on|from) (?:the|this|that|your|their|our|an?|each|every) (?:[\\p{L}-]+ )?(?:hand-?outs?|worksheets?|sheets?|readings?|(?:text|work|note)?books?|notes|papers?|poems?|texts?|articles?|proofs?|programs?|scripts?|rooms?|class(?:room)?|hall|theatre|seats|students|labs?|exercises?|chapters?|paragraphs?|passages?|exams?|quiz|(?:white|black)?board|homework|assignments?|problems?|questions?|solutions?|definitions?)\\b`,
  ].join("|"),
  "giu",
);

/** Whether a sentence points at a part of a visual, such as "the first and second bars". */
function pointsAt(sentence: string, part: string, context: string) {
  // "The bar chart" is the whole visual.
  const name = `(?:${part})\\b(?![ -](?:charts?|graphs?|plots?)\\b)`;
  const known = (name: string) => new RegExp(word(name), "iu").test(context);
  const literally = sentence.replace(elsewhere, "");
  return [
    `\\b${determiner} ${modifiers}(?:[\\p{L}-]+ )?(${name})`,
    `(?:${direct}|\\b(?:follow|compare|notice|count|find|start (?:at|with))\\b) (?:both |all )?${modifiers}(?:[\\p{L}-]+ )?(${name})`,
    `^(?:both |all )?${modifiers}(${name}) (?:${moves}|${shows})\\b`,
  ].some((pattern) =>
    [...literally.matchAll(new RegExp(pattern, "giu"))].some(([, name]) => !known(name!)),
  );
}

interface Span {
  start: number;
  end: number;
}

/** Where a sentence relies on a visual of this kind being on the slide. */
function visualNouns(sentence: string, kind: Kind, context: string, planned: boolean): Span[] {
  return [...sentence.matchAll(new RegExp(word(nouns[kind]), "giu"))].flatMap((match) => {
    const noun = match[0].toLowerCase();
    const span = { start: match.index, end: match.index + match[0].length };
    const before = sentence.slice(0, span.start);
    const after = sentence.slice(span.end);
    const topic = (phrase: string) => new RegExp(word(phrase), "iu").test(context);
    const modifier = /([\p{L}-]+)\s+$/u.exec(before)?.[1]?.toLowerCase();
    const next = /^\s+([\p{L}-]+)/u.exec(after)?.[1]?.toLowerCase();
    // "Draw your own chart" asks for another one.
    if (modifier === "own") return [];
    const plain =
      !modifier ||
      new RegExp(`^(?:${determiner}|${styles}|an?|to|at|see|of|in|on)$`, "u").test(modifier);
    // A lesson on hash tables or graph traversal can name its subject.
    if (!plain && topic(`${modifier} ${noun}`)) return [];
    if (next && !new RegExp(`^${shows}$`, "u").test(next) && topic(`${noun} ${next}`)) return [];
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
    if (sited || directed || (presents && (definite || !before.trim()))) return [span];
    if (topic(noun)) return [];
    return definite || (planned && presents) ? [span] : [];
  });
}

/** Puts another name in place of these nouns, with the same number and capitals. */
function renamed(sentence: string, spans: Span[], name: string) {
  let text = sentence;
  for (const { start, end } of [...spans].sort((a, b) => b.start - a.start)) {
    const style =
      /(?:(?<![\p{L}\p{N}-])(?:bar|line|column|curve|process|cycle|network|flow)\s+)+$/iu.exec(
        text.slice(0, start),
      );
    const from = style?.index ?? start;
    const old = text.slice(from, end);
    let next = /(?:s|formulae)$/iu.test(old) ? `${name}s` : name;
    if (/^\p{Lu}/u.test(old)) next = next.charAt(0).toUpperCase() + next.slice(1);
    if (old.length > 1 && old === old.toUpperCase()) next = next.toUpperCase();
    text = text.slice(0, from).replace(/\b(a)n(\s+)$/iu, "$1$2") + next + text.slice(end);
  }
  return text;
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

/** A visual as it was drafted or saved. A draft can lack any part. */
interface Described {
  kind?: string;
  chartType?: string;
  yLabel?: string;
  categories?: string[];
  series?: { name: string; values: number[] }[];
  header?: string[];
  rows?: string[][];
  labels?: string[];
}
interface Fact {
  place: string;
  measure: string;
  /** Every way to write the value. 2% is also 0.02. */
  amounts: number[];
}

const percentSign = /%|\bper ?cent/iu;
const amountsOf = (value: number, percent: boolean) =>
  percent ? [Number((value / 100).toPrecision(12)), value] : [value];

/** The numbers in a text, each with every way to write it. */
function numbersIn(text: string) {
  return readings(text).map((reading) => {
    const percent = /^\s*(?:%|per ?cent\b)/iu.test(text.slice(reading.end));
    return { ...reading, percent, amounts: amountsOf(reading.value, percent) };
  });
}

/** Every value of a chart or table with its category or row, place by place. */
function facts(visual: Described | undefined): Fact[] {
  const { categories = [], series, header, rows, yLabel = "" } = visual ?? {};
  if (series)
    return categories.flatMap((place, c) =>
      series.flatMap(({ name, values }) =>
        values[c] === undefined
          ? []
          : [
              {
                place,
                measure: name,
                amounts: amountsOf(values[c], percentSign.test(`${name} ${yLabel}`)),
              },
            ],
      ),
    );
  return (rows ?? []).flatMap((row) =>
    row.slice(1).flatMap((cell, i) => {
      const measure = header?.[i + 1] ?? "";
      return numbersIn(cell)
        .slice(0, 1)
        .map(({ value, percent }) => ({
          place: row[0]!,
          measure,
          amounts: amountsOf(value, percent || percentSign.test(measure)),
        }));
    }),
  );
}

const overlap = (a: number[], b: number[]) => a.some((value) => b.includes(value));

/** One series can carry its unit in a table and not in a chart, as in "Share (%)". */
function sameMeasure(a: string, b: string) {
  const [x, y] = [normalize(a), normalize(b)];
  return !x || !y || x === y || x.startsWith(`${y} (`) || y.startsWith(`${x} (`);
}

/** Whether both visuals give the same values to the same places in the same order. */
const sameValues = (a: Fact[], b: Fact[]) =>
  a.length === b.length &&
  a.every(
    ({ place, amounts }, i) =>
      overlap(amounts, b[i]!.amounts) && normalize(place) === normalize(b[i]!.place),
  );

const measuresOf = (all: Fact[]) =>
  [...new Set(all.map(({ measure }) => measure))].filter((label) => label.trim());

/**
 * Which place and series a statement gives each of its values to, or nothing if it does not say.
 * `single` means that neither visual has a second series, so the series need not be named.
 */
function pairings(text: string, known: Fact[], single: boolean): Fact[] | undefined {
  const places = [...new Set(known.map(({ place }) => place))].filter((label) => label.trim());
  const measures = measuresOf(known);
  const placed = mentions(text, places);
  const measured = mentions(text, measures);
  const taken = [...placed, ...measured];
  const values = numbersIn(text).filter(
    (r) => !taken.some((m) => r.start < m.end && m.start < r.end),
  );
  const named = (found: { index: number }[], labels: string[]) => {
    const all = [...new Set(found.map(({ index }) => labels[index]!))];
    return all.length === values.length
      ? all
      : all.length === 1
        ? values.map(() => all[0]!)
        : undefined;
  };
  const at = named(placed, places);
  const of = named(measured, measures) ?? (single ? values.map(() => "") : undefined);
  if (!at || !of) return;
  return values.map(({ amounts }, i) => ({ place: at[i]!, measure: of[i]!, amounts }));
}

/** A place in one of these kinds of visual, such as "the second bar" or "the top row". */
function cueFor(kinds: Kind[], chartType: string | undefined) {
  const own = kinds.flatMap((kind) => {
    if (kind === "table") return ["rows?|columns?|cells?|values?|numbers?"];
    if (kind === "diagram") return ["boxes|box|nodes?|arrows?"];
    if (kind !== "chart") return [];
    const lines = chartType === "bar" ? [] : [typeParts.line];
    return ["bars?|data points?|values?|numbers?", ...lines];
  });
  return own.length
    ? new RegExp(
        `\\b(?:${ordinal}|${extreme}|peak)\\b,? (?:of )?${modifiers}(?:[\\p{L}-]+ )?(?:${own.join("|")})\\b`,
        "iu",
      )
    : undefined;
}
/** "The first is 0.02" is a place too, but only beside a value or a comparison. */
const bareCue = new RegExp(`\\bthe (?:${ordinal}|${extreme}) (?:one )?(?:is|was|has)\\b`, "iu");
const comparison = new RegExp(
  `\\b(?:${extreme}|most|least|more|less|fewer|than|exceeds?|outranks?|(?:tall|short|high|low|larg|small|bigg|long|great|steep|rar|likeli|weak|strong)er|twice|half|double[sd]?|triple[sd]?|times|equal(?:s|ly)?|same)\\b`,
  "iu",
);
const heads =
  "(?:go(?:es|ing)?|went|gone|heads?|head(?:ed|ing)|trend(?:s|ed|ing)?|slop(?:es?|ed|ing)|mov(?:es?|ed|ing)|com(?:es?|ing)|came)(?: \\p{L}+ly)?";
const falling = new RegExp(
  `\\b(?:falls?|fell|falling|drops?|dropp(?:ed|ing)|declin(?:es?|ed|ing)|decreas(?:es?|ed|ing)|shrinks?|${heads} (?:down(?:wards?)?|lower)|downward)\\b`,
  "iu",
);
const rising = new RegExp(
  `\\b(?:ris(?:es?|ing)|rose|climbs?|climb(?:ed|ing)|increas(?:es?|ed|ing)|grows?|grew|growing|${heads} (?:up(?:wards?)?|higher)|upward)\\b`,
  "iu",
);

/** Whether the values of every series only go this way from one place to the next. */
function goes(all: Fact[], way: 1 | -1) {
  return [...new Set(all.map(({ measure }) => measure))].every((measure) => {
    const values = all.filter((fact) => fact.measure === measure).map((fact) => fact.amounts[0]!);
    return values.every((value, i) => !i || (value - values[i - 1]!) * way >= 0);
  });
}

interface Reconciliation {
  /** The kinds the notes were written for: the planned visual or the replaced one. */
  written: Kind[];
  /** The visual that the notes describe: the first draft or the replaced one. */
  before?: Described;
  /** The visual that is on the slide now, if any. */
  visual?: SlideVisual;
  /** The visible text of the slide. */
  text: string[];
  /** Values that left with the old visual. The notes may not repeat them unless they are visible. */
  removed: number[];
  /** The visual before this one failed its check, so nothing the notes say about it is certain. */
  rejected?: boolean;
}

/**
 * Brings speaker notes in line with the visual that is really on the slide. Sentences that need a
 * missing visual or its values are left out. So are values, places and trends that the new visual
 * does not bear out. A visual of another kind keeps the sentences that are still true of it. Source
 * credits and everything else stay as written. Undefined means nothing is left.
 */
export function reconcileNotes(
  notes: string | undefined,
  { written, before, visual, text, removed, rejected }: Reconciliation,
): string | undefined {
  if (!notes) return notes;
  const context = normalize(text.join("\n"));
  const old = facts(before);
  const now = facts(visual);
  const visibleReadings = numbersIn([...text, visualText(visual)].join("\n"));
  const visible = new Set([...visibleReadings, ...now].flatMap(({ amounts }) => amounts));
  // The first amount is the plain one. "2 events" does not show 2%.
  const isVisible = (amounts: number[]) => visible.has(amounts[0]!);
  const gone = new Set(
    [...removed, ...old.flatMap(({ amounts }) => amounts)].filter((value) => !visible.has(value)),
  );
  const switched = visual?.kind !== undefined && !written.includes(visual.kind);
  const generated = rejected && (!visual || switched);
  // The writer may call a planned visual by another name. A source figure can be of any kind.
  const loose = generated || written.includes("figure");
  const kinds = new Set<Kind>([
    ...written,
    ...(loose ? (["chart", "table", "diagram"] as const) : []),
  ]);
  const absent = [...kinds].filter((kind) => kind !== visual?.kind);
  const shown = visual && replacements[visual.kind];

  const labels = visual?.kind === "diagram" ? visual.labels : undefined;
  const [oldNames, newNames] = [measuresOf(old), measuresOf(now)];
  const lostNames = oldNames.filter((name) => !newNames.some((other) => sameMeasure(name, other)));
  // Two series that trade names move their values, even if every list of values stays in place.
  const traded = old.some(
    ({ measure }, i) =>
      !!now[i] &&
      !sameMeasure(measure, now[i].measure) &&
      oldNames.some((name) => sameMeasure(name, now[i]!.measure)),
  );
  const changed =
    (!!visual && !before && !!rejected) ||
    !sameValues(old, now) ||
    traded ||
    (!!labels && !!before?.labels && labels.join("\n") !== before.labels.join("\n"));
  // Values that were checked before stay true, as long as the slide still shows them.
  const trusted = now.length || rejected ? now : old.filter(({ amounts }) => isVisible(amounts));
  const either = [...old, ...now];
  const single = oldNames.length < 2 && newNames.length < 2;
  const plotted = new Set(either.flatMap(({ amounts }) => amounts));
  const stated = text.flatMap((line) => pairings(line, either, single) ?? []);
  const holds = (claim: Fact) =>
    [...trusted, ...stated].some(
      (fact) =>
        overlap(fact.amounts, claim.amounts) &&
        fact.place === claim.place &&
        sameMeasure(fact.measure, claim.measure),
    );
  const cue = cueFor(written, before?.chartType);
  const places = [...new Set(either.map(({ place }) => place))].filter((label) => label.trim());
  const type = visual?.kind === "chart" ? typeOf(visual.chartType) : undefined;
  const retyped =
    visual?.kind === "chart" && written.includes("chart") && before?.chartType !== visual.chartType;

  /** Whether a sentence describes values, places or a trend that the new visual does not have. */
  function outdated(sentence: string) {
    // A new name for a series leaves its values and places as they were.
    const renamedOnly = !changed && now.length > 0 && mentions(sentence, lostNames).length > 0;
    if (!changed && !renamedOnly) return false;
    const about = mentions(sentence, places).length > 0;
    const literally = sentence.replace(elsewhere, "");
    const numbers = numbersIn(sentence).filter(({ amounts }) =>
      amounts.some((value) => plotted.has(value)),
    );
    const pointed =
      !!cue?.test(literally) ||
      (bareCue.test(literally) && (numbers.length > 0 || comparison.test(literally)));
    const values = numbers.filter(
      ({ percent, text, next }) =>
        // "Give them 2 minutes" is not about a bar of 2.
        percent || text.includes(".") || about || pointed || !next,
    );
    if (values.length) {
      const claims = pairings(sentence, either, single);
      if (claims ? !claims.every(holds) : about || pointed || now.length) return true;
    }
    if (pointed || (about && comparison.test(sentence))) return true;
    if (renamedOnly) return false;
    const visualTrend =
      about ||
      dangling.some((pattern) => pattern.test(sentence)) ||
      [...kinds, ...(visual ? [visual.kind] : [])].some(
        (kind) =>
          visualNouns(sentence, kind, context, true).length ||
          (parts[kind] && pointsAt(sentence, parts[kind], context)),
      );
    if (!visualTrend || !old.length || !now.length) return false;
    return (falling.test(sentence) && !goes(now, -1)) || (rising.test(sentence) && !goes(now, 1));
  }

  /** Whether the slide still shows the values that a sentence asks the lecturer to read out. */
  function readable(sentence: string) {
    const kind = readAloud.map((pattern) => pattern.exec(sentence)?.[1]).find(Boolean);
    if (!kind) return true;
    const decimal = visibleReadings.some((r) => r.text.includes("."));
    const percent = visibleReadings.some((r) => r.percent) || now.some((f) => f.amounts.length > 1);
    if (/^decimal/iu.test(kind)) return decimal;
    if (/^percent/iu.test(kind)) return percent;
    if (/^prob/iu.test(kind)) return decimal || percent;
    // A stray number in the text does not stand in for the values of a missing visual.
    return (
      visible.size > 0 && (!!now.length || !removed.length || removed.some((v) => visible.has(v)))
    );
  }

  function keep(original: string): string | undefined {
    if (located.test(original)) return original;
    let sentence = withoutAside(original, absent);
    if (visual?.kind === "chart" && type && retyped) {
      const other = typeOf(type === "bar" ? "line" : "bar");
      if (
        typeOf(before?.chartType ?? other) !== type &&
        pointsAt(sentence, typeParts[other], context)
      )
        return;
      const named = visualNouns(sentence, "chart", context, true).filter(({ start, end }) => {
        const style = /([\p{L}]+)[ -]+$/u.exec(sentence.slice(0, start))?.[1];
        const own = /^(\p{L}+)-/u.exec(sentence.slice(start, end))?.[1];
        return (
          /^histogram/iu.test(sentence.slice(start, end)) ||
          /^(?:bar|line|column|curve)$/iu.test(own ?? style ?? "")
        );
      });
      sentence = renamed(
        sentence,
        named,
        visual.chartType === "curve" ? "chart" : `${visual.chartType} chart`,
      );
    }
    const missing = absent.map((kind) => {
      const planned = written.includes(kind);
      const part = parts[kind];
      return {
        kind,
        spans: visualNouns(sentence, kind, context, planned),
        pointed: planned && !!part && pointsAt(sentence, part, context),
      };
    });
    const used = missing.filter(({ spans, pointed }) => spans.length || pointed);
    if (used.length) {
      if (!shown || used.some(({ pointed }) => pointed)) return;
      sentence = renamed(
        sentence,
        used.flatMap(({ spans }) => spans),
        shown,
      );
      // "The tallest bar" has no counterpart in a table.
      if (used.some(({ kind }) => shapes[kind]?.test(sentence))) return;
    }
    if (!visual && shownHere.test(sentence)) return;
    if (!readable(sentence) || outdated(sentence)) return;
    const stale = numbersIn(sentence).some(
      ({ amounts, percent, text, next }) =>
        !isVisible(amounts) &&
        ((amounts.some((value) => gone.has(value)) && (percent || text.includes(".") || !next)) ||
          (generated && text.includes("."))),
    );
    return stale ? undefined : sentence;
  }

  const lines = notes.split("\n").map((line) => {
    if (source.test(line)) return line;
    const { plain, restore } = withoutLiterals(line);
    let dropped = false;
    // "e.g. the chart" is not the end of a sentence.
    const sentences = plain.split(
      /(?<=[.!?。！？])(?<!\b(?:e\.g|i\.e|vs|cf|approx|fig|no|p|pp)\.)\s+/iu,
    );
    const kept = sentences.flatMap((sentence) => {
      const orphan = dropped && dangling.some((pattern) => pattern.test(sentence));
      const result = orphan ? undefined : keep(sentence);
      dropped = result === undefined;
      return result ?? [];
    });
    return kept.length === sentences.length && kept.every((s, i) => s === sentences[i])
      ? line
      : restore(kept.join(" "));
  });
  const result = lines.filter((line, i) => line.trim() || !notes.split("\n")[i]!.trim()).join("\n");
  return result.trim() ? result : undefined;
}
