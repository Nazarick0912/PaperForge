import { negative, normalize } from "./source-text.js";

/** One probability a source states, such as P(beta | alpha) = 0.01. */
export interface StatedProbability {
  outcome: string;
  given?: string;
  /** The value as written, with ≈ in front if the source marks it as an estimate. */
  value: string;
}

/** Writes the few LaTeX commands that appear around labels and values as plain text. */
export function plainMath(text: string) {
  return (
    text
      // Only styled letters. Folding everything would turn 10² into 102.
      .replace(/[\u{1D400}-\u{1D7FF}]/gu, (letter) => letter.normalize("NFKC"))
      .replace(/\\+(?:mid|[lr]?vert)(?![a-z])/gu, "|")
      .replace(/\\+(?:left|right|[()[\]])(?![a-z])/gu, "")
      .replace(/\\+Pr(?![a-z])/gu, "P")
      .replace(/\\+approx(?![a-z])/gu, "≈")
      .replace(/\\+(?:times|cdot)(?![a-z])/gu, "×")
      .replace(/\\+(?:quad|qquad)(?![a-z])|\\+[,;:!~]/gu, " ")
      .replace(/\\+([%_#])/gu, "$1")
      // Last, so that the letters inside never run into the command before them.
      .replace(/\\+(?:text|textit|textbf|mathrm|mathit|mathbf|operatorname)\s*\{([^{}]*)\}/gu, "$1")
  );
}

const inner = "(?:[^()|∣\\n]|\\([^()|∣\\n]{0,80}\\)){1,80}?";
const symbol = "(?<![\\p{L}\\p{N}_\\\\^])(?:Prob|Pr|[Pp])[ ]?";
const formula = `${symbol}\\(\\s*(?<outcome>${inner})(?:\\s*(?:[|∣]|\\bgiven\\b)\\s*(?<given>${inner}))?\\s*\\)`;
const worded =
  "\\bprobability\\s+of\\s+(?<event>[^()|\\n.,;=]{1,40}?)\\s+given\\s+(?<condition>[^()|\\n.,;=]{1,40}?)(?=\\s+(?:is|was|equals)\\b|\\s*[=≈:])";
const formulaPattern = new RegExp(formula, "gu");
const statementPattern = new RegExp(`${formula}|${worded}`, "giu");
const wholePattern = new RegExp(`^${formula}$`, "u");

/** Keeps the bar in P(beta | alpha) from looking like the edge of a table cell. */
export function protectBars(line: string) {
  return line.replace(formulaPattern, (match) => match.replaceAll("|", "∣"));
}

function eventLabel(text: string) {
  return text
    .trim()
    .replace(/^\p{L}[\p{L}\p{N}_{}]*\s*=\s*/u, "")
    .replace(/^["'“”‘’]+|["'“”‘’]+$/gu, "")
    .trim()
    .replace(/^\(\s*([^()]*?)\s*\)$/u, "$1");
}

/** Reads a label such as "P(beta | alpha)", "beta given alpha" or just "beta". */
export function readEvent(label: string) {
  const text = plainMath(label).trim();
  const { outcome, given } = wholePattern.exec(text)?.groups ?? {};
  if (outcome)
    return { outcome: eventLabel(outcome), given: given && eventLabel(given), wrapped: true };
  const [first, second, ...rest] = text.split(/\s*[|∣]\s*|\s+given\s+/iu);
  return first && second && !rest.length
    ? { outcome: eventLabel(first), given: eventLabel(second), wrapped: false }
    : { outcome: text, given: undefined, wrapped: false };
}

export function sameEvent(a: string, b: string) {
  // One or two letters can differ only by case, as in the events A and a.
  if (a.length < 3 || b.length < 3) return a.normalize("NFKC") === b.normalize("NFKC");
  return normalize(a) === normalize(b);
}

// A comma or full stop between two digits belongs to a number.
const breaks =
  /\n|;|[,.!?](?!\d)|[。！？]|\t| {2,}|\s(?:and|while|whereas|but|so|then|hence|thus)\s/gu;
const digits = "[-+−]?\\d[\\d,]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?";
const wholeValue = new RegExp(
  `^\\s*(?<mark>[≈~∼]|(?:about|around|approximately|roughly|nearly|almost)\\s)?\\s*(?<number>${digits})(?<percent>\\s?%)?(?<tail>.*)$`,
  "iu",
);

/** Words that may follow a value without changing it. Anything else could be another factor. */
const remark =
  /^(?:$|\(\s*(?:approx\w*|about|estimat\w*|round\w*|rare|see|from|for|in|as|which|i\.e|e\.g)\b[^()]*\)|(?:for|in|from|on|at|here|as)\b)/iu;
const bound = /\b(?:bound|limit|least|most|minimum|maximum)\b/iu;
/** A product that goes on after a wide gap or on the next line. */
const goesOn =
  /^\s*(?:[×·÷^/]|\([^()\n]*[-−+*×·/^][^()\n]*\))|^[ \t]+(?:[-−–*+]\s*[\p{L}\d(]|[([{](?!\s*(?:approx|about|estimat|round|see)))/iu;
const variable =
  "(?:\\d[\\d.]*[ ]?)?(?:\\\\+\\p{L}+|(?:alpha|beta|gamma|delta|epsilon|theta|lambda|mu|sigma|rho|tau|phi|psi|omega|\\p{L}{1,2})(?![\\p{L}]))(?:_\\{?[\\p{L}\\p{N}]+\\}?|\\p{N}|['′])*";
/** A lone variable after a wide gap, as in "0.01  x". A sentence such as "a rare pair" is none. */
const factorAfter = new RegExp(
  `^[ \\t]+(?!(?:Pr|P)[ ]?\\()${variable}(?:[ ]${variable})*[ \\t]*(?:$|[\\n.,;!?)\\]}×*·+/^(−-]|[ \\t]{2}|\\b(?:and|where|when|if|for|with)\\b)`,
  "iu",
);
/** Another probability without a value of its own can only be a factor. */
const probabilityAfter =
  /^[ \t]+(?:Prob|Pr|P)[ ]?\([^()\n]*\)(?!\s*(?:[=≈≃:<>≤≥]|(?:is|was|equals)\b))/iu;

/** The one value that ends this right-hand side. Sums, products and ranges have none. */
function valueOf(tail: string): string | undefined {
  const connector = /^\s*(?:[=≈≃:]|(?:is|was|equals|of)\b)/iu.exec(tail)?.[0];
  if (!connector) return;
  const steps = tail.slice(connector.length).split(/[=≈≃]/u);
  // "P(a) = 0.1 P(b | a) = 0.01" could be two statements or one product. Only a sum or a product
  // can carry on from a number to the next equals sign.
  const separate = new RegExp(`^\\s*${digits}\\s*(?:[^\\s\\d×*·+/().,−-]|[/−-]\\s*\\p{L})`, "u");
  if (steps.slice(0, -1).some((step) => separate.test(step))) return;
  const last = wholeValue.exec(steps.at(-1)!)?.groups;
  if (!last) return;
  const after = last.tail!.replace(/^[\s"”'’$)\]]+/u, "");
  if (!remark.test(after) || bound.test(after)) return;
  // Two plain numbers in one chain disagree unless they are the same.
  const plain = steps.flatMap((step) => {
    const text = step.trim();
    return new RegExp(`^${digits}$`, "u").test(text) ? [Number(text.replace("−", "-"))] : [];
  });
  if (new Set(plain).size > 1) return;
  const estimated =
    last.mark || /[≈≃]/u.test(tail) || /\b(?:approx|estimat|round)\w*/iu.test(last.tail!);
  return (estimated ? "≈" : "") + last.number! + (last.percent ? "%" : "");
}

/** Whether the words before a formula leave it as the whole left-hand side. */
function leads(before: string, statement: string) {
  if (/(?:^|\n)\s*(?:[-–—•*]|\d+[.)])\s*$/u.test(before)) return true;
  return (
    !/[=≈≃×*·+/÷^<>≤≥≠∝∏∑|)\-−–]\s*$/u.test(before) &&
    !/\d[ ]*$/u.test(before) &&
    !/\b(?:log|ln|exp|max|min|argmax|sum|sqrt)\s*\(?\s*$/iu.test(before) &&
    !negative.test(statement)
  );
}

/** The end of the bracket that opens here, on the same line. */
function closing(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length && text[i] !== "\n"; i++) {
    if ("([{".includes(text[i]!)) depth += 1;
    else if (")]}".includes(text[i]!) && --depth === 0) return i;
  }
}

/** Blanks conditions in a notation that is not read here, so that word order cannot pair them. */
function withoutConditions(text: string) {
  let rest = text;
  for (const { index, 0: opening } of text.matchAll(
    /(?:(?<![\p{L}\p{N}])(?:Prob|Pr|[Pp])[ ]?)?[([{]/gu,
  )) {
    if (rest[index] === " " && text[index] !== " ") continue;
    const open = index + opening.length - 1;
    const line = text.indexOf("\n", open);
    const lineEnd = line < 0 ? text.length : line;
    const close = closing(text, open);
    const inside = text.slice(open, close ?? lineEnd);
    if (!/[|∣]|\bgiven\b/iu.test(inside)) continue;
    // A bracket that never closes is only a broken formula if it starts like one.
    if (close === undefined && opening.length === 1) continue;
    if (
      close !== undefined &&
      !/^\s*(?:[=≈≃:<>≤≥]|(?:is|was|equals|of)\b)/iu.test(text.slice(close + 1))
    )
      continue;
    breaks.lastIndex = close ?? lineEnd;
    const end = close === undefined ? lineEnd : (breaks.exec(text)?.index ?? text.length);
    rest = rest.slice(0, index) + " ".repeat(end - index) + rest.slice(end);
  }
  return rest;
}

/**
 * Reads the probabilities that a text states. In P(beta | alpha) = 0.01 the value belongs to beta
 * under the condition alpha, never to alpha. `rest` is the text without those formulas, so that
 * nothing else pairs their labels and numbers by position.
 */
export function readProbabilities(source: string): { stated: StatedProbability[]; rest: string } {
  const text = plainMath(source).replace(/[ \t]*(?<![<>])([=≈≃])(?!>)[ \t]*/gu, " $1 ");
  const stated: StatedProbability[] = [];
  let rest = text;
  for (const match of text.matchAll(statementPattern)) {
    const { outcome, given, event, condition } = match.groups!;
    const start = match.index;
    const after = start + match[0].length;
    breaks.lastIndex = after;
    const end = breaks.exec(text)?.index ?? text.length;
    const before = text.slice(0, start);
    const statement = before.split(breaks).at(-1)!;
    const tail = text.slice(after, end);
    const following = text.slice(end);
    const whole =
      leads(before, statement) &&
      ![goesOn, factorAfter, probabilityAfter].some((pattern) => pattern.test(following));
    const value = whole ? valueOf(tail) : undefined;
    const size = Number(value?.replace(/[≈,%]/gu, "").replace("−", "-"));
    const probable = !!value && size >= 0 && size <= (value.endsWith("%") ? 100 : 1);
    const label = given ?? condition;
    // "P(east) = 10" is some other quantity called P.
    if (!label && (value ? !probable : !/[=≈]/u.test(tail))) continue;
    rest = rest.slice(0, start) + " ".repeat(end - start) + rest.slice(end);
    if (probable)
      stated.push({
        outcome: eventLabel(outcome ?? event!),
        ...(label && { given: eventLabel(label) }),
        value,
      });
  }
  return { stated, rest: withoutConditions(rest) };
}

const probability = /^(?:p|pr|prob|probab\w*|likelihoods?|chances?)$/u;
// These measure something else, although they are written with the same formulas.
const otherMeasure =
  /\b(?:joint|odds|entropy|surprisal|perplexity|log(?:arithm)?s?\b(?!\s*scale)|log-?likelihood)/iu;
const labelWords = (text: string) => normalize(text).match(/[\p{L}\p{M}]+/gu) ?? [];

/**
 * Conditions that describe every formula, as in "P(word | previous word)". An article needs a noun
 * after it, because the A in "given A" is an event.
 */
const anyCondition =
  /^(?:(?:the|a|an|its|their|each|every|one|last)\s+)*(?:(?:previous|prior|preceding|words?|tokens?|terms?|letters?|states?|events?|items?|history|histories|context|condition)(?:\s+|$))+$/iu;
const conditionPattern =
  /(?:\b(?:given|after|condition(?:al|ed) (?:up)?on)\s+|[|∣]\s*)(.+?)\s*\)?$/iu;

/**
 * The stated probabilities that a chart point or a table cell can show. `name` is its series or
 * column, `category` its place along the axis. A label on its own means the outcome. It can only
 * mean the condition when the series names the outcome.
 */
export function probabilitiesFor(
  stated: StatedProbability[],
  category: string,
  name: string,
  { axis, captions = [] }: { axis?: string; captions?: (string | undefined)[] } = {},
) {
  if (otherMeasure.test(name) || (axis && otherMeasure.test(axis))) return [];
  const place = readEvent(category);
  const series = readEvent(name);
  const has = (event: string | undefined, label: string) => !!event && sameEvent(event, label);
  const isGiven = (label: string) => stated.some(({ given }) => has(given, label));
  const isOutcome = (label: string) => stated.some(({ outcome }) => has(outcome, label));
  const isEvent = (label: string) => isGiven(label) || isOutcome(label);
  const conditionOf = (text = "") => {
    const written = conditionPattern.exec(plainMath(text).trim())?.[1]?.trim();
    if (!written) return [];
    const label = eventLabel(written);
    if (isEvent(label)) return [label];
    if (anyCondition.test(written)) return [];
    // "Given event A" names A.
    const named = label.replace(/^(?:the\s+)?(?:word|token|term|letter|state|event)\s+/iu, "");
    return [isGiven(named) ? named : label];
  };

  // A condition that no formula has matches nothing, so its chart is refused. A title is free text
  // and only counts when it names a known event.
  const conditions = [...conditionOf(name), ...conditionOf(axis)].concat(
    captions.flatMap(conditionOf).filter(isEvent),
  );
  // 0.01 is not 0.01%.
  const percent = [name, axis ?? ""].some((text) => /%|\bper ?cent/iu.test(text));
  let found = stated.filter(
    ({ given, value }) =>
      conditions.every((label) => has(given, label)) && (!percent || value.endsWith("%")),
  );
  if (place.given)
    found = found.filter((s) => sameEvent(s.outcome, place.outcome) && has(s.given, place.given!));

  /** The outcome that the series spells out, such as "Probability of beta" or "P(beta | alpha)". */
  const plainName = plainMath(name).trim();
  const subject =
    series.given || series.wrapped
      ? series.outcome
      : /\bof\s+(.+?)(?:\s+given\b.*)?$/iu.exec(plainName)?.[1];
  if (subject && isEvent(subject)) {
    found = found.filter(({ outcome }) => sameEvent(outcome, subject));
    // Its places along the axis are the outcome itself or the conditions.
    return found.filter(
      ({ outcome, given }) =>
        place.given ||
        sameEvent(outcome, place.outcome) ||
        (!place.wrapped && has(given, place.outcome)),
    );
  }
  if (!conditions.length && isEvent(series.outcome))
    return found.filter(
      ({ outcome, given }) =>
        (sameEvent(outcome, place.outcome) && has(given, series.outcome)) ||
        (sameEvent(outcome, series.outcome) && has(given, place.outcome)),
    );
  if (place.given) return found;
  if (!conditions.length && !labelWords(name).some((word) => probability.test(word))) return [];
  found = found.filter(({ outcome }) => sameEvent(outcome, place.outcome));
  if (place.wrapped) return found.filter(({ given }) => !given);
  // P(beta) and P(beta | alpha) are different facts about one label.
  const conditional = /\bcondition|\bgiven\b|\bbigram|[|∣]/iu.test(name + " " + (axis ?? ""));
  const preferred = found.filter(({ given }) => !!given === conditional);
  return preferred.length ? preferred : found;
}
