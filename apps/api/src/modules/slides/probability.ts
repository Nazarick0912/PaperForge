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
      .replace(/\\+(?:text|textit|textbf|mathrm|mathit|mathbf|operatorname)\s*\{([^{}]*)\}/gu, "$1")
      .replace(/\\+(?:mid|vert)(?![a-z])/giu, "|")
      .replace(/\\+(?:left|right|[()[\]])(?![a-z])/gu, "")
      .replace(/\\+Pr(?![a-z])/gu, "P")
      .replace(/\\+approx(?![a-z])/gu, "≈")
      .replace(/\\+(?:times|cdot)(?![a-z])/gu, "×")
      .replace(/\\+(?:quad|qquad)(?![a-z])|\\+[,;:!~]/gu, " ")
      .replace(/\\+([%_#])/gu, "$1")
  );
}

const inner = "[^()|∣\\n]{1,80}?";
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
    .trim();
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

const breaks =
  /\n|;|[,.!?](?=\s|$)|[。！？]|\t| {2,}|\s(?:and|while|whereas|but|so|then|hence|thus)\s/gu;
const digits = "[-+−]?\\d[\\d,]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?";
const wholeValue = new RegExp(
  `^\\s*(?<mark>[≈~∼]|(?:about|around|approximately|roughly|nearly|almost)\\s)?\\s*(?<number>${digits})(?<percent>\\s?%)?(?<tail>.*)$`,
  "iu",
);

/** The one value that ends this right-hand side. Sums, products and ranges have none. */
function valueOf(tail: string): string | undefined {
  const connector = /^\s*(?:[=≈≃:]|(?:is|was|equals|of)\b)/iu.exec(tail)?.[0];
  if (!connector) return;
  const steps = tail.slice(connector.length).split(/[=≈≃]/u);
  // "P(a) = 0.1 P(b | a) = 0.01" could be two statements or one product.
  if (steps.some((step) => /\d\s*(?:Prob|Pr|[Pp])\s?\(/u.test(step))) return;
  const last = wholeValue.exec(steps.at(-1)!)?.groups;
  if (!last || !/^\s*(?:$|["”'’$)\](]|(?:for|in|from|on|at|here|as)\b)/iu.test(last.tail!)) return;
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

/**
 * Reads the probabilities that a text states. In P(beta | alpha) = 0.01 the value belongs to beta
 * under the condition alpha, never to alpha. `rest` is the text without those formulas, so that
 * nothing else pairs their labels and numbers by position.
 */
export function readProbabilities(source: string): { stated: StatedProbability[]; rest: string } {
  const text = plainMath(source).replace(/[ \t]*([=≈≃])[ \t]*/gu, " $1 ");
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
    const value = leads(before, statement) ? valueOf(tail) : undefined;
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
  return { stated, rest };
}

const probability = /^(?:p|pr|prob|probab\w*|likelihoods?|chances?)$/u;
// These measure something else, although they are written with the same formulas.
const otherMeasure =
  /\b(?:joint|odds|entropy|surprisal|perplexity|log(?:arithm)?s?\b(?!\s*scale)|log-?likelihood)/iu;
const labelWords = (text: string) => normalize(text).match(/[\p{L}\p{M}]+/gu) ?? [];

/**
 * The stated probabilities that a chart point or a table cell can show. `name` is its series or
 * column, `category` its place along the axis. A label on its own means the outcome. It can only
 * mean the condition when the series names the outcome.
 */
export function probabilitiesFor(
  stated: StatedProbability[],
  category: string,
  name: string,
  axis?: string,
) {
  if (otherMeasure.test(name) || (axis && otherMeasure.test(axis))) return [];
  const place = readEvent(category);
  const series = readEvent(name);
  const has = (event: string | undefined, label: string) => !!event && sameEvent(event, label);
  const isGiven = (label: string) => stated.some(({ given }) => has(given, label));
  const isOutcome = (label: string) => stated.some(({ outcome }) => has(outcome, label));

  /** The condition that a series or an axis spells out, such as "Probability given alpha". */
  const conditions = [name, axis ?? ""].flatMap((text) => {
    const label = /(?:\b(?:given|after)\s+|[|∣]\s*)(.+?)\s*\)?$/iu.exec(plainMath(text))?.[1];
    return label && isGiven(eventLabel(label)) ? [eventLabel(label)] : [];
  });
  // 0.01 is not 0.01%.
  const percent = [name, axis ?? ""].some((text) => /%|\bper ?cent/iu.test(text));
  let found = stated.filter(
    ({ given, value }) =>
      conditions.every((label) => has(given, label)) && (!percent || value.endsWith("%")),
  );
  if (place.given)
    return found.filter((s) => sameEvent(s.outcome, place.outcome) && has(s.given, place.given!));

  const bare = !conditions.length && (isGiven(series.outcome) || isOutcome(series.outcome));
  if (bare)
    return found.filter(
      ({ outcome, given }) =>
        (sameEvent(outcome, place.outcome) && has(given, series.outcome)) ||
        (sameEvent(outcome, series.outcome) && has(given, place.outcome)),
    );
  if (!conditions.length && !labelWords(name).some((word) => probability.test(word))) return [];
  found = found.filter(({ outcome }) => sameEvent(outcome, place.outcome));
  if (place.wrapped) return found.filter(({ given }) => !given);
  // P(beta) and P(beta | alpha) are different facts about one label.
  const conditional = /\bcondition|\bgiven\b|\bbigram|[|∣]/iu.test(name + " " + (axis ?? ""));
  const preferred = found.filter(({ given }) => !!given === conditional);
  return preferred.length ? preferred : found;
}
