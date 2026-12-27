import type { SlideDiagram } from "@paperforge/shared";
import {
  mentions,
  readings,
  sourceGrids,
  textGrids,
  unitName,
  unitOf,
  type Mention,
} from "./chart-grounding.js";
import type { Evidence } from "./slide-evidence.js";
import { aside, negative, normalize, phrase, words } from "./source-text.js";

type Item = { data: Partial<Evidence["data"]> };
type Link = SlideDiagram["links"][number];

const holds = (text: string, value: string) => phrase(text).includes(phrase(value));
const statementsOf = (text: string) => text.split(/\n|[;。！？]|[.!?](?=\s|$)/u);

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthName =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const quarters = ["first", "second", "third", "fourth"];
const year = "(?<year>[12]\\d{3})(?!\\d|[.,]\\d)";
const day = "(?<day>\\d{1,2})(?:st|nd|rd|th)?";
const anyYear = `(?:(?<early>\\d{1,4})\\s*(?<era>bce?|ce|ad)\\b|${year})`;
/** Fullest forms first, so "June 2001" is never read as the bare year 2001. */
const datePatterns = [
  "(?<year>[12]\\d{3})-(?<month>0[1-9]|1[0-2])(?:-(?<day>\\d{2}))?(?![\\d-])",
  `q(?<quarter>[1-4])[\\s,/-]*(?:of\\s+)?${year}`,
  "(?<year>[12]\\d{3})[\\s/-]*q(?<quarter>[1-4])\\b",
  `(?<quarter>${quarters.join("|")})\\s+quarter\\s+(?:of\\s+)?${year}`,
  `${day}\\s+(?:of\\s+)?(?<month>${monthName})\\b\\.?,?\\s+(?:of\\s+)?${anyYear}`,
  `(?<month>${monthName})\\b\\.?,?\\s+(?:${day},?\\s+)?(?:of\\s+)?${anyYear}`,
  anyYear,
].map((pattern) => new RegExp("(?<![\\p{L}\\d.,-])" + pattern, "giu"));

type EventDate = { start: number; end: number; years: number } & Partial<
  Record<"month" | "quarter" | "day", number>
>;

function dates(text: string) {
  const found: EventDate[] = [];
  for (const pattern of datePatterns)
    for (const match of text.matchAll(pattern)) {
      const start = match.index,
        end = start + match[0].length;
      if (found.some((d) => start < d.end && d.start < end)) continue;
      const { year, early, era, month, quarter, day } = match.groups!;
      found.push({
        start,
        end,
        years: Number(year ?? early) * (/^b/iu.test(era ?? "") ? -1 : 1),
        month: month && (Number(month) || months.indexOf(month.slice(0, 3).toLowerCase()) + 1) || undefined, // prettier-ignore
        quarter: quarter && (Number(quarter) || quarters.indexOf(quarter.toLowerCase()) + 1) || undefined, // prettier-ignore
        day: day ? Number(day) : undefined,
      });
    }
  return found.sort((a, b) => a.start - b.start);
}

/** Whether the source gives everything the label says about its date, not only the year. */
function sameDate(label: EventDate, source: EventDate) {
  return (
    label.years === source.years &&
    (["month", "quarter", "day"] as const).every(
      (part) => label[part] === undefined || label[part] === source[part],
    )
  );
}

/** The dates one statement gives an event. The narrowest clause that names both decides. */
function eventDates(statement: string, name: RegExp | undefined) {
  if (!name)
    return dates(statement).map((date) => ({
      ...date,
      position: date.start,
      mentionEnd: date.end,
    }));
  const nearest = (text: string, offset: number) => {
    const names = [...text.matchAll(name)];
    if (!names.length) return;
    const all = dates(text);
    if (!all.length) return;
    return names.flatMap(({ 0: mention, index: start }) => {
      const end = start + mention.length;
      const far = (d: EventDate) => Math.max(0, d.start - end, start - d.end);
      const best = Math.min(...all.map(far));
      const closest = all.filter((d) => far(d) === best);
      // Two dates at the same distance leave it open which one is meant.
      return closest.length === 1
        ? [{ ...closest[0]!, position: offset + start, mentionEnd: offset + end }]
        : [];
    });
  };
  const dated: NonNullable<ReturnType<typeof nearest>>[] = [];
  let offset = 0;
  const breaks = /,?\s+(?:and|while|whereas|but|then)\s+|,(?!\s*\d{4}\b(?!\s*:))\s+|$/giu;
  for (const { 0: separator, index } of statement.matchAll(breaks)) {
    const events = nearest(statement.slice(offset, index), offset);
    if (events) dated.push(events);
    offset = index + separator.length;
  }
  return dated.length ? dated.flat() : (nearest(statement, 0) ?? []);
}

const eventVerb =
  /\b(?:\p{L}+ed|began|begins?|came|comes?|took|takes?|met|ran|went|held|had|has|became|left|rose|fell|broke|is|are|was|were|ends?|follows?|following|starts?|happens?|occurs?)\b/u;

/** "And recovery began" has its own subject, unlike "and began" or "and will be held". */
function hasSubject(clause: string) {
  const verb = eventVerb.exec(clause);
  if (!verb) return false;
  const opening = clause.slice(0, verb.index);
  const baseVerb = /^(?:begin|come|take|end|follow|start|happen|occur|proceed|succeed|need)$/u;
  // "Will left" and "May ended" name a subject. "Will start" shares one.
  if (/^\s*(?:will|may)\s*$/u.test(opening) && !baseVerb.test(verb[0])) return true;
  const subject = opening
    .replace(/\b\p{L}+n['’]t\b|['’](?:ll|d|ve|re|s)\b/gu, "")
    .replace(/\b(?:then|also|later|soon|now|still|instead|only|\p{L}+ly)\b/gu, "")
    .replace(
      /\b(?:will|would|can|could|may|might|must|shall|should|ought|to|be|been|being|have|having|do|does|did|not|never|cannot)\b/gu,
      "",
    )
    .trim();
  return /\p{L}/u.test(subject) && !/^(?:it|this|that|they|these|both|which)$/u.test(subject);
}

/** Undefined when the source does not date every event, so their written order has to decide. */
function datedOrder({ labels, links }: SlideDiagram, source: string): boolean | undefined {
  // The full stop of "Jan. 2001" does not end a sentence.
  const text = source
    .normalize("NFKC")
    .toLowerCase()
    .replace(new RegExp(`\\b(${monthName})\\.(?=\\s+\\d)`, "gu"), "$1");
  const statements = statementsOf(text);
  const events = labels.map((label) => {
    const own = dates(label)[0];
    const name = phrase(
      own ? label.slice(0, own.start) + " " + label.slice(own.end) : label,
    ).trim();
    const wordPart = "\\p{L}\\p{M}\\p{N}";
    const mentions = name
      ? new RegExp(
          `(?<![${wordPart}])${name.replaceAll(" ", `[^${wordPart}]+`)}(?![${wordPart}])`,
          "gu",
        )
      : undefined;
    for (const [line, statement] of statements.entries()) {
      const match = eventDates(statement, mentions).find((d) => !own || sameDate(own, d));
      if (match) return { ...match, line };
    }
    return undefined;
  });
  if (events.some((event) => !event))
    return events.some((_, i) => dates(labels[i]!).length) ? false : undefined;
  return links.every(({ from, to }) => {
    const a = events[from]!,
      b = events[to]!;
    if (a.years !== b.years) return a.years < b.years;
    const quarterOf = (d: EventDate) => d.quarter ?? (d.month && Math.ceil(d.month / 3));
    for (const [x, y] of [
      [quarterOf(a), quarterOf(b)],
      [a.month, b.month],
      [a.day, b.day],
    ])
      if (x !== undefined && y !== undefined && x !== y) return x < y;
      else if (x === undefined || y === undefined) break;
    if (a.line !== b.line) return a.line < b.line;
    const mentionOrder = a.position <= b.position;
    if (!sameDate(a, b) || !sameDate(b, a)) return mentionOrder;
    const [first, second] = mentionOrder ? [a, b] : [b, a];
    const statement = statements[a.line]!;
    const between = statement.slice(first.mentionEnd, second.position);
    const before =
      between.includes(",") &&
      /(?:^|,)\s*before\s+(?:(?:the|an?)\s+)?$/u.test(statement.slice(0, first.position));
    if (before) return !mentionOrder;
    const after =
      /\b(?:after|follows?|followed|following|preceded\s+by)\s+(?:(?:the|an?)\s+)?$/u.test(between);
    if (!after) return mentionOrder;
    const [opening = "", ...rest] = between.split(/\b(?:and|but|while|whereas)\b/u);
    if (eventVerb.test(opening) && rest.some(hasSubject)) return mentionOrder;
    return !mentionOrder;
  });
}

/** Finds which of two headings a statement or the lines above it talk about. */
function belongsTo(lines: string[], heads: [string, string], item: string, side: 0 | 1) {
  return lines.some((line, i) => {
    const at = mentions(line, [item])[0];
    if (!at)
      return (
        holds(line, item) &&
        holds(line, heads[side]) &&
        !holds(line, heads[1 - side]!) &&
        !negative.test(line)
      );
    const named = mentions(line, heads).filter(
      (m) => !aside.test(line.slice(0, m.start)) && (m.end <= at.start || m.start >= at.end),
    );
    if (named.length) {
      const before = named.filter((m) => m.end <= at.start).at(-1);
      const head = before ?? named[0]!;
      // "UDP does not use a handshake" gives UDP nothing.
      const between = line.slice(Math.min(head.end, at.end), Math.max(head.start, at.start));
      return head.index === side && !negative.test(between);
    }
    // "BFS uses a queue. It finds shortest paths." The last line that names one side decides.
    for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
      const above = new Set(
        mentions(lines[j]!, heads)
          .filter((m) => !aside.test(lines[j]!.slice(0, m.start)))
          .map((m) => m.index),
      );
      if (above.size) return above.size === 1 && above.has(side);
    }
    return false;
  });
}

function comparisonSupported({ labels, links }: SlideDiagram, text: string, evidence: Item[]) {
  const half = Math.ceil(labels.length / 2);
  const heads: [string, string] = [labels[0]!, labels[half]!];
  const pairs = links.map(
    ({ from, to }) => (from < half ? [from, to] : [to, from]) as [number, number],
  );
  const grids = [...sourceGrids(evidence), ...textGrids(text)];
  // Both sides of every pair sit in one row, and each side keeps to its own column.
  const inGrid = grids.some((grid) => {
    const all = [grid.header, ...grid.rows];
    return grid.header.some((_, left) =>
      grid.header.some(
        (_, right) =>
          left !== right &&
          pairs.every(([l, r]) =>
            all.some(
              (cells) =>
                normalize(cells[left]!) === normalize(labels[l]!) &&
                normalize(cells[right]!) === normalize(labels[r]!),
            ),
          ),
      ),
    );
  });
  if (inGrid) return true;
  const lines = statementsOf(text)
    .flatMap((statement) => statement.split(/,?\s+(?:while|whereas|but)\s+/iu))
    .filter((line) => line.trim());
  const headed = labels.every(
    (label, i) => i === 0 || i === half || belongsTo(lines, heads, label, i < half ? 0 : 1),
  );
  /** Whether one statement says something about both, and does not deny it. */
  function together(line: string, l: number, r: number) {
    const [a, b] = [mentions(line, [labels[l]!])[0], mentions(line, [labels[r]!])[0]];
    if (!a || !b) return holds(line, labels[l]!) && holds(line, labels[r]!) && !negative.test(line);
    return !negative.test(line.slice(Math.min(a.end, b.end), Math.max(a.start, b.start)));
  }
  if (headed && labels.length > 2)
    return (
      heads.every((name) => holds(text, name)) &&
      // Two headings or two properties face each other. A heading linked to a property claims that
      // it has that property, so one statement has to say so.
      pairs.every(([l, r]) => {
        if ((l === 0) === (r === half)) return true;
        const other = l === 0 ? heads[1] : heads[0];
        return lines.some((line) => together(line, l, r) && !holds(line, other));
      })
    );
  // Without headings each pair needs a statement of its own, such as "TCP is reliable".
  return pairs.every(([l, r]) =>
    lines.some(
      (line) =>
        together(line, l, r) &&
        labels.every((label, i) => i === l || i === r || !holds(line, label)),
    ),
  );
}

// Verbs and nouns that state a link between two things. Naming two things together does not.
const relation =
  /[→⇒⟶↔⇄←⇐]|[-–—=]+>|<[-–—=]+|(?<=\s|^)[-–—]+(?=\s|$)|\b(?:connect|link|join|edge|path|road|route|rout|cable|adjacen|neighbo|send|sent|forward|pass|flow|call|quer|request|ask|return|respon|repl(?:y|ies)|depend|use|using|feed|fed|read|write|store|publish|subscrib|import|inherit|extend|lead|led|cause|trigger|start|produc|convert|eat|prey|consum|transfer|transmit|deliver|talk|communicat|access|reach|point|refer|map|influenc|affect|regulat|activat|inhibit|bind|absorb|releas|emit|suppl|provid|control|drive|cost|distance|leads?\s+to|goes|go|travel|run|from|between)\w*\b/iu;
const reversed = /\b(?:by|from)\s+(?:the\s+|an?\s+)?$/iu;
/** Says that its subject does something, so a noun in front of it starts a new statement. */
const verb =
  "(?:connect|link|join|send|sent|forward|pass|flow|call|quer|request|ask|return|respon|repl(?:y|ies)|depend|use|using|feed|fed|read|write|store|publish|subscrib|import|inherit|extend|lead|led|cause|trigger|start|produc|convert|eat|prey|consum|transfer|transmit|deliver|talk|communicat|access|reach|point|refer|map|influenc|affect|regulat|activat|inhibit|bind|absorb|releas|emit|suppl|provid|control|drive|goe?s?\\b|travel|run|is\\b|are\\b|was\\b|were\\b|has\\b|have\\b)\\p{L}*";
const hasVerb = new RegExp("\\b" + verb, "iu");
const startsVerb = new RegExp(
  `^\\s*(?:(?:then|also|in turn|only|both|\\p{Ll}+ly)\\s+)*(?:${verb}|[→⇒⟶↔⇄←⇐]|[-–—=]+>|<[-–—=]+)`,
  "iu",
);
const preposition = "to|into|onto|from|on|by|with|through|via|over";
const kind = "[Nn]ode|[Tt]own|[Cc]ity|[Ss]tation|[Rr]outer|[Ss]erver|[Ss]ervice|[Hh]ost|[Vv]ertex|[Mm]odule|[Ll]ayer|[Ss]tate"; // prettier-ignore
/** What may stand directly in front of a label without being something else that is linked. */
const determiner = new RegExp(
  `^[\\s("'“‘]*(?:(?:the|an?|its|their|all|both|each|another)\\s+)?(?:(?!(?:${preposition}|for|near|before|after|than|because|when|if|while|whose|where|which|that|who|except|unlike|but|not|then|until|unless|without|so|thus|hence|therefore|behind|at|under)\\b)(?:\\p{Ll}[\\p{L}-]*|\\p{Lu}{2,}|${kind})\\s+){0,2}[\\s("'“‘]*$`,
  "u",
);
const isDeterminer = (text: string) => determiner.test(text.trim() ? text + " " : text);
const listBreak = /,|\b(?:and|or)\b/iu;
const arrows = /[→⇒⟶↔⇄←⇐]|<?[-–—=]+>|<[-–—=]+/gu;
const arrowDirections = [/^(?:[←⇐]|<[-–—=]+)$/u, /^(?:[→⇒⟶]|[-–—=]+>)$/u];

/** "Router 1 → 2 → Router 3" omits a node prefix. "R1 → 12 → R2" gives a weight. */
function numberedNode(side: string, ends: readonly [string, string]) {
  if (!/^\s*\p{Nd}+\s*$/u.test(side)) return false;
  const [a, b] = ends.map((end) => /(?:^|\s)(\p{Nd}+)$/u.exec(end)?.[1]);
  if (!a || !b) return false;
  if (ends.some((end) => /^\p{Nd}+$/u.test(end))) return true;
  const middle = Number(side);
  return Math.min(Number(a), Number(b)) < middle && middle < Math.max(Number(a), Number(b));
}

/**
 * Whether the words between two labels link the first straight to the second. "connects to Gamma
 * and Gamma connects to" does not, whether or not the diagram also shows Gamma.
 */
function linksDirectly(part: string, lead: string, ends: readonly [string, string]): boolean {
  if (/^\s*:/u.test(part)) {
    const list = part.replace(/^\s*:/u, "");
    // "A: B(4), C(2)" lists what A is linked to.
    return hasVerb.test(list)
      ? linksDirectly(list, "", ends)
      : isDeterminer(list.split(listBreak).at(-1)!) || !/\p{L}/u.test(list);
  }
  const marks = part.match(arrows);
  if (marks) {
    const sides = part.split(arrows);
    const [before, after] = [sides[0]!, sides.at(-1)!];
    const middle = sides.slice(1, -1);
    const numberedChain = middle.some(
      (side, i) =>
        numberedNode(side, ends) &&
        arrowDirections.some(
          (direction) => direction.test(marks[i]!) && direction.test(marks[i + 1]!),
        ),
    );
    return (
      !numberedChain &&
      middle.every((side) => !/\p{L}/u.test(side)) &&
      !listBreak.test(before + after) &&
      // A label can sit on the line itself, as in "A --invoices--> B".
      (!/\p{L}/u.test(before) || isDeterminer(before) || /^\s*[-–—=([]/u.test(before)) &&
      (!/\p{L}/u.test(after) || isDeterminer(after))
    );
  }
  const dashed = /\s[-–—]+\s(.*)\s[-–—]+\s/su.exec(part)?.[1];
  if (dashed && /\p{L}/u.test(dashed) && !/^\s*[\d.,]+\s*\p{L}{1,3}\s*$/u.test(dashed))
    return false;

  const clauses = part.split(listBreak);
  const relative = /^\s*(?:which|that|who)\s+/iu;
  if (clauses.length > 1 && !clauses[0]!.trim()) {
    // "Gamma feeds Alpha and connects to Beta" is about Gamma. "Alpha, which connects to" is not.
    const opening = clauses[1]!;
    if (!startsVerb.test(opening.replace(relative, ""))) return false;
    if (!relative.test(opening) && hasVerb.test(lead)) return false;
    clauses.splice(0, 2, opening.replace(relative, ""));
  }
  // A later verb keeps the subject only if it follows "and" at once.
  if (clauses.slice(1).some((clause) => hasVerb.test(clause) && !startsVerb.test(clause)))
    return false;
  const last = clauses.at(-1)!;
  if (!relation.test(last))
    return isDeterminer(last.replace(new RegExp(`^\\s*(?:${preposition})\\b`, "iu"), ""));
  // "connects Gamma to Beta" links those two, unlike "sends requests to Beta".
  const object = /\b(?:connect|link|join)(?:s|ed|ing)?\s+(.*?)\s*\b(?:to|with)\b/iu.exec(last)?.[1];
  if (object && !/^(?:directly|also|only|both|back|up|\p{Ll}+ly|(?:by|with|via|through|over|at)\s.*)$/u.test(object)) return false; // prettier-ignore
  const target =
    /\b(?:to|into|onto)\b(.*)$/isu.exec(last)?.[1] ??
    new RegExp(`\\b(?:${preposition})\\b(.*)$`, "isu").exec(last)?.[1];
  return target === undefined
    ? !/\b(?:for|near|before|after|than|because|when|if|while|whose|where|except|unlike)\b/iu.test(
        last,
      )
    : isDeterminer(target);
}

/** Where the words about one label of a list stop. "and has weight 4" still belongs to it. */
const nextClause =
  /\s*\b(?:and|or)\b(?!\s+(?:(?:has|have|with|its|costs?|weighs?|the\s+(?:weight|cost|distance|length))\b|[-+−≈~]?\d))|,(?!\s*(?:with|at|an?\s+(?:weight|cost)|weight|cost|distance|which\s+(?:has|costs?)|[-+−≈~]?\d))/iu;
/** The words of a list between two labels, with nothing else named among them. */
const separator =
  /^(?:\s|[,()/]|\b(?:and|or|the|an?|both|also|to|with|weights?|costs?|of|at|is|has|length|distance|via|units?|respectively|km|ms|m|s)\b|[-+−]?\d[\d.,]*%?)*$/iu;

/** Skips the article in "A weighted edge", which is not a vertex called A. */
function nodeMentions(text: string, labels: string[]): Mention[] {
  return mentions(text, labels).filter(({ start, end, index }) => {
    if (labels[index]!.trim() !== "A" || start === end) return true;
    const next = /^\s+(\p{Ll}[\p{L}-]*)/u.exec(text.slice(end))?.[1];
    return !next || /^(?:is|has|and|or|to|with|at|then|via|in|on|costs?)$/u.test(next) || relation.test(next); // prettier-ignore
  });
}

/** A link the source states, the values given for it and the words around it. */
type Weight = { text: string; unit?: string };
type Found = { directed: boolean; weights: Weight[]; wording?: string };

const unitToken = "[%\\p{L}°²³]+(?:\\s*/\\s*[%\\p{L}°²³]+)*";
const weightSuffix = new RegExp(
  `^\\s*(?:\\(\\s*(?<parenthesized>${unitToken})\\s*\\)|\\[\\s*(?<bracketed>${unitToken})\\s*\\]|(?<bare>${unitToken})(?![\\p{L}\\p{M}\\p{N}%°/²³]))`,
  "u",
);
const contextUnitSuffix = new RegExp(
  `(?:\\(|\\[|\\bin\\s+|/\\s+)\\s*(${unitToken})\\s*[)\\]]?\\s*$`,
  "u",
);

function weightUnitName(unit: string | undefined) {
  const name = unitName(unit?.replaceAll("μ", "µ").replace(/\s*\/\s*/gu, "/"));
  return typeof name === "string" ? name : undefined;
}

function weightUnit(suffix: string, whole = false) {
  const match = weightSuffix.exec(suffix);
  if (!match || (whole && !/^[.!?;。！？；]*$/u.test(suffix.slice(match[0].length).trim()))) return;
  const { parenthesized, bracketed, bare } = match.groups!;
  return weightUnitName(parenthesized ?? bracketed ?? bare);
}

function contextUnit(text: string) {
  return weightUnitName(contextUnitSuffix.exec(text)?.[1] ?? unitOf(text));
}

function readingUnit(text: string, { start, end }: { start: number; end: number }) {
  return weightUnit(text.slice(end)) ?? contextUnit(text.slice(0, start));
}

function writtenWeight(text: string, inherited?: string): Weight {
  const [value] = readings(text);
  return { text, unit: (value && readingUnit(text, value)) ?? inherited };
}

const indirect = /(?<!\bnot\s)\bindirect(?:ly)?\b/iu;
/** Stands before the label that a link passes through, as in "to Beta via Gamma". */
const passes = /\b(?:via|through)\s+(?:(?:the|an?)\s+)?(?:\p{L}+\s+)?$/iu;
/** Starts a new target after such a label, as in "via Gamma and to Delta". */
const newTarget = /(?:,|\b(?:and|or)\b)\s+(?!(?:and|or|then|the|an?)\b)\p{L}/iu;

/** Reads one statement for a link from one label to another. */
function statedLink(text: string, labels: string[], from: number, to: number): Found[] {
  const at = nodeMentions(text, labels);
  const found: Found[] = [];
  const ends = [labels[from]!.trim(), labels[to]!.trim()] as const;
  const numbersIn = (part: string) =>
    readings(part).map((r): Weight => ({
      text: r.next ? r.text + " " + r.next : r.text,
      unit: readingUnit(part, r),
    }));
  for (const [i, a] of at.entries())
    for (const [j, b] of at.entries()) {
      if (i >= j) continue;
      const forward = a.index === from && b.index === to;
      if (!forward && !(a.index === to && b.index === from)) continue;
      const parts: string[] = [];
      for (let k = i; k < j; k++) parts.push(text.slice(at[k]!.end, at[k + 1]!.start));
      const whole = text.slice(a.end, b.start);
      const lead = text.slice(0, a.start);
      if (
        negative.test(whole) ||
        negative.test(lead.slice(-24)) ||
        noLink.test(lead.split(/\band\b/iu).at(-1)!)
      )
        continue;
      const linking = parts.filter((part) => relation.test(part) || /^\s*:/u.test(part));
      const between = /\b(?:between|connects?|connecting|joins?|joining|links?|linking)\s+(?:the\s+)?(?:(?!(?:to|with|from|by)\s)\p{L}+\s+)?$/iu.test(lead); // prettier-ignore
      const listed = parts.every((part) => separator.test(part));
      // In "Alpha connects to Gamma and Beta connects to Delta" Beta starts its own statement.
      if (listBreak.test(parts.join(" ")) && startsVerb.test(text.slice(b.end)) && !between)
        continue;
      let directed: boolean | undefined;
      if (
        linking.length === 1 &&
        parts.every((part) => part === linking[0] || separator.test(part))
      ) {
        const part = linking[0]!;
        if (!linksDirectly(part, lead, ends)) continue;
        // "Alpha and Gamma connect to" has two subjects, unless an earlier verb already took them.
        if (part !== parts[0] && hasVerb.test(lead)) continue;
        const both = /[↔⇄]|<[-–—=]+>/u.test(part);
        const back = !both && (/<[-–—=]+|[←⇐]/u.test(part) || reversed.test(part));
        // "from A to B" has the word before the first label.
        const plain = /^\s*[-–—]+\s*$/u.test(part);
        if (both || plain) directed = false;
        else if (back !== forward) directed = true;
        else continue;
      } else if (
        listed &&
        /\bfrom\s+(?:the\s+)?(?:\p{L}+\s+)?$/iu.test(lead) &&
        /\bto\b/iu.test(whole)
      ) {
        if (!forward) continue;
        directed = true;
      } else if (listed && between && at.length - i <= 2 + (parts.length - 1)) {
        directed = /\bto\b/iu.test(whole) && forward;
      } else continue;

      // The weight belongs to this link only if no other link could claim it, so read just the
      // words that lead to this label and the ones that follow it.
      const next = at[j + 1]?.start ?? text.length;
      const following = text.slice(b.end, next).split(nextClause)[0]!;
      const clauses = (linking[0] ?? "").split(listBreak);
      const own = clauses.at(-1)!;
      // "forwards requests to orders and billing" shares what stands before its first "to".
      const shared =
        clauses.length > 1 || linking[0] !== parts.at(-1)
          ? (/^.*?(?=\b(?:to|into|onto)\b)/isu.exec(clauses[0]!)?.[0] ?? "")
          : "";
      const opening = lead
        .slice(at[i - 1]?.end ?? 0)
        .split(/\b(?:and|or)\b/iu)
        .at(-1)!;
      const through = parts
        .slice(0, -1)
        .map((part) => passes.test(part))
        .lastIndexOf(true);
      if (
        [opening, whole, following].some((words) => indirect.test(words)) ||
        (through >= 0 && !parts.slice(through + 1).some((part) => newTarget.test(part))) ||
        (at[j + 1] && passes.test(following))
      )
        continue;
      const before =
        opening.includes(",") && hasVerb.test(opening.slice(0, opening.lastIndexOf(",")))
          ? opening.slice(opening.lastIndexOf(",") + 1)
          : opening;
      const inside = numbersIn(linking[0] === parts.at(-1) ? own : "");
      const after = numbersIn(following);
      const all = readings(text).filter(
        (n) => !at.some((m) => readings(labels[m.index]!).some((r) => r.text === n.text)),
      );
      const others = new Set(at.map((m) => m.index)).size > 2;
      const objects = at.slice(i + 1);
      const tail = numbersIn(text.slice(objects.at(-1)!.end));
      const listedWeights =
        others &&
        tail.length === objects.length &&
        all.length === tail.length &&
        objects.length > 1;
      const [weights = []] = [
        inside,
        listedWeights ? [tail[j - i - 1]!] : [],
        after,
        numbersIn(shared),
        others ? [] : numbersIn(before),
      ].filter(({ length }) => length === 1);
      const wording = [others ? "" : before, shared, own, following].join(" ");
      found.push({ directed, weights, wording });
    }
  return found;
}

const linkNoun = "link|connection|edge|path|road|route|cable|line|arrow|step|transition|dependency";
/** "There is no direct road between" and "never go from" deny what follows. */
const noLink = new RegExp(
  `\\bno\\s+(?:[\\p{L}-]+\\s+){0,3}?(?:${linkNoun})s?\\b[^,;]*$|(?:\\b(?:not|never|cannot|without)|n['’]t)\\s+(?:[\\p{L}-]+\\s+){0,2}?(?:connect|link|join|go|goes|lead|flow|send|call|pass|move|run)\\p{L}*\\b[^,;]*$`,
  "iu",
);

const deniedVerb = new RegExp(
  `(?:${negative.source})\\s+(?:[\\p{L}-]+\\s+){0,2}?(?!(?:is|are|was|were|has|have)\\b)(?:${verb}|(?:preced|follow|com(?:e|es|ing)\\b|becom|happen|occur|result|turn|mov|proceed|includ|contain|consist|belong)\\p{L}*)`,
  "iu",
);
const deniedState = new RegExp(
  `\\b(?:is|are|was|were)(?:\\s+(?:not|never)\\b|n['’]t\\b)|\\bno\\s+(?:[\\p{L}-]+\\s+){0,3}?(?:${linkNoun})s?\\b`,
  "iu",
);

/** Whether these words, which stand between two labels, say that the first does not lead on. */
function deniesBetween(between: string) {
  const clauses = between.split(/,|\b(?:and|or|but)\b/iu);
  const last = clauses.at(-1)!;
  // "connects to Gamma but not to Beta"
  if (/^\s*(?:not|nor)\b/iu.test(last) && relation.test(between)) return true;
  const at = clauses.reduce(
    (found, clause, i) => (hasVerb.test(clause) || deniedVerb.test(clause) ? i : found),
    -1,
  );
  const clause = clauses[at];
  if (clause === undefined) return false;
  const match = deniedVerb.exec(clause) ?? deniedState.exec(clause);
  if (!match) return false;
  // "does not connect to Gamma or Beta" denies the whole list.
  if (at < clauses.length - 1) return isDeterminer(last);
  const rest = clause.slice(match.index + match[0].length);
  const target = /\b(?:to|into|onto)\b(.*)$/isu.exec(rest)?.[1];
  return isDeterminer(
    target ?? rest.replace(new RegExp(`^\\s*(?:${preposition}|after|in)\\b`, "iu"), ""),
  );
}

/** Whether the source says in so many words that this link does not exist. */
function deniesLink({ labels, directed }: SlideDiagram, { from, to }: Link, statements: string[]) {
  return statements.some((text) => {
    const at = nodeMentions(text, labels);
    return at.some((a, i) =>
      at.some((b, j) => {
        if (i >= j) return false;
        const forward = a.index === from && b.index === to;
        if (!forward && !(a.index === to && b.index === from)) return false;
        const lead = text.slice(at[i - 1]?.end ?? 0, a.start);
        const rest = text.slice(b.end, at[j + 1]?.start);
        const parts: string[] = [];
        for (let k = i; k < j; k++) parts.push(text.slice(at[k]!.end, at[k + 1]!.start));
        // The comma stands for a label in between, which makes this a list.
        const between = parts.join(" , ");
        const joined = /^\s*(?:directly\s+)?(?:and|or|to|into|with)\s+(?:the\s+)?$/iu.test(between);
        const linkBefore = new RegExp(`\\b(?:${linkNoun})\\b`, "iu").test(lead);
        const missingAfter =
          joined &&
          // "Alpha and Beta are not connected"
          (new RegExp(
            `^[\\s\\p{L}]{0,20}(?:${negative.source})\\s+(?:\\p{L}+\\s+){0,2}?(?:connect|link|join|adjacen|neighbo|relat)`,
            "iu",
          ).test(rest) ||
            // "The link from Alpha to Beta does not exist"
            (linkBefore &&
              /^\s*(?:(?:does|do|did)\s*(?:not|n['’]t)\s+exist|(?:is|are|was|were)\s+(?:not|missing|absent|unavailable))\b/iu.test(rest))); // prettier-ignore
        if (!missingAfter && !(joined && noLink.test(lead)) && !deniesBetween(between))
          return false;
        const either = directed === false || /^\s*(?:and|or|with)\b/iu.test(between);
        const back = /\b(?:by|from|after|follow(?:s|ed|ing)?)\s+(?:the\s+|an?\s+)?$/iu.test(
          between,
        );
        return either || back !== forward;
      }),
    );
  });
}

/** Links drawn in a source figure, listed in an edge table or filled in an adjacency matrix. */
function structuredLinks(diagram: SlideDiagram, link: Link, text: string, evidence: Item[]) {
  const from = normalize(diagram.labels[link.from]!);
  const to = normalize(diagram.labels[link.to]!);
  const found: Found[] = [];
  for (const { data } of evidence) {
    const names = new Map(data.figure?.components.map((c) => [c.id, normalize(c.label)]));
    for (const r of data.figure?.relationships ?? []) {
      const ends = [names.get(r.fromComponentId), names.get(r.toComponentId)];
      const same = ends[0] === from && ends[1] === to;
      if (!same && !(ends[0] === to && ends[1] === from)) continue;
      if (r.direction === "directed" && !same && diagram.directed !== false) continue;
      const label = r.label && (r.isApproximate ? "≈" + r.label.replace(/^[≈~]\s*/u, "") : r.label);
      found.push({
        directed: r.direction === "directed" && same,
        weights: label ? [writtenWeight(label)] : [],
      });
    }
  }
  for (const { header, rows, caption } of [...sourceGrids(evidence), ...textGrids(text)]) {
    const captionUnit = contextUnit(caption);
    const units = header.map(
      (heading) => weightUnit(heading, true) ?? contextUnit(heading) ?? captionUnit,
    );
    const column = header.findIndex((cell) => normalize(cell) === to);
    const back = header.findIndex((cell) => normalize(cell) === from);
    for (const cells of rows) {
      const plain = cells.map(normalize);
      const [i, j] = [plain.indexOf(from), plain.indexOf(to)];
      if (i >= 0 && j >= 0) {
        const rest = cells.flatMap((cell, k) =>
          k === i || k === j ? [] : [writtenWeight(cell, units[k])],
        );
        found.push({ directed: i < j, weights: rest });
      }
      // Rows and columns that both name the nodes form a matrix.
      const value = plain[0] === from ? cells[column] : undefined;
      const mirrored = plain[0] === to ? cells[back] : undefined;
      if (column > 0 && value && !/^(?:0|[-–—∞]|no|x)$/iu.test(value.trim()))
        found.push({ directed: true, weights: [writtenWeight(value, captionUnit)] });
      if (
        back > 0 &&
        diagram.directed === false &&
        mirrored &&
        !/^(?:0|[-–—∞]|no|x)$/iu.test(mirrored.trim())
      )
        // prettier-ignore
        found.push({ directed: false, weights: [writtenWeight(mirrored, captionUnit)] });
    }
  }
  return found;
}

function weightMatches(found: Found, label: string) {
  const text = label.trim();
  const [value, ...rest] = readings(text);
  const unit = value && weightUnit(text.slice(value.end), true);
  if (value?.start === 0 && !rest.length && (unit || /^[≈~]?\s*[-+−]?[\d.,]+\s*\S*$/u.test(text))) {
    return found.weights.some(({ text, unit: sourceUnit }) => {
      const [source, ...others] = readings(text);
      if (!source || others.length || source.value !== value.value) return false;
      return (
        (!unit || !sourceUnit || unit === sourceUnit) && (!source.approximate || value.approximate)
      );
    });
  }
  return (
    found.weights.some(({ text }) => normalize(text) === normalize(label)) ||
    (!!found.wording && holds(found.wording, label))
  );
}

function networkSupported(diagram: SlideDiagram, text: string, evidence: Item[]) {
  const statements = statementsOf(text).flatMap((s) => s.split(/,?\s+(?:while|whereas|but)\s+/iu));
  return diagram.links.every((link) => {
    const found = [
      ...structuredLinks(diagram, link, text, evidence),
      ...statements.flatMap((s) => statedLink(s, diagram.labels, link.from, link.to)),
    ].filter(({ directed }) => diagram.directed === false || directed);
    if (!found.length) return false;
    if (!link.label) return true;
    if (!found.some((f) => weightMatches(f, link.label!))) return false;
    // Two different weights for one link mean the source is talking about two things.
    const numeric = readings(link.label);
    if (numeric.length !== 1) return true;
    const stated = new Set(
      found.flatMap(({ weights }) =>
        weights.flatMap(({ text }) => readings(text).map((r) => r.value)),
      ),
    );
    return stated.size === 1;
  });
}

/** A label on any other link has to be written beside both of the things it joins. */
function linkLabelsSupported({ labels, links }: SlideDiagram, text: string) {
  const statements = statementsOf(text).filter((line) => line.trim());
  return links.every(({ from, to, label }) => {
    if (!label) return true;
    return statements.some((_, i) =>
      [1, 2, 3].some((size) => {
        const window = statements.slice(i, i + size).join("\n");
        return [labels[from]!, labels[to]!, label].every((part) => holds(window, part));
      }),
    );
  });
}

/** Checks the links of a diagram. `ordered` applies the checks for a written sequence. */
export function linksSupported(
  diagram: SlideDiagram,
  text: string,
  evidence: Item[],
  ordered: () => boolean,
) {
  if (diagram.structure !== "comparison") {
    // An order of words cannot support a link that the source rules out.
    const statements = statementsOf(text).flatMap((s) => s.split(/,?\s+(?:while|whereas)\s+/iu));
    if (diagram.links.some((link) => deniesLink(diagram, link, statements))) return false;
  }
  switch (diagram.structure) {
    case "network":
      return networkSupported(diagram, text, evidence);
    case "timeline":
      return (datedOrder(diagram, text) ?? ordered()) && linkLabelsSupported(diagram, text);
    case "comparison": {
      // The label of a comparison names what is compared, which can be a heading elsewhere.
      const known = new Set(words(text));
      return (
        comparisonSupported(diagram, text, evidence) &&
        diagram.links.every(({ label }) => !label || words(label).every((word) => known.has(word)))
      );
    }
    default:
      return ordered() && linkLabelsSupported(diagram, text);
  }
}
