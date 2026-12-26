import type { StructuralEntry } from "./structural-evidence.js";
import {
  attemptMark,
  normalizePart,
  readLineForms,
  type LineForm,
  type LineForms,
} from "./blueprint-line-forms.js";
import { confirmedFractions, fractionMark } from "./fraction-marks.js";

export interface Signal {
  kind:
    | "section"
    | "policy"
    | "label"
    | "allocation"
    | "total"
    | "unsupported"
    | "uncertainNumber"
    | "gap"
    | "register"
    | "continuation"
    | "row"
    | "title"
    // Read only while resolving the other signals, and removed before they are returned.
    | "multipleChoice";
  text: string;
  segmentId: string;
  excerpt?: string;
  fragments?: { segmentId: string; excerpt: string }[];
  marks?: string;
  indent?: number;
  page?: number;
  /** A question number accepted from its neighbours because its own line prints no mark. */
  inferred?: boolean;
  /** Part of an inferred run of numbers that ends its section, so it may be instructions. */
  trailingInferred?: boolean;
  /** A number left out of the questions that its section announced, so it may be one of them. */
  unread?: boolean;
}
/** Extra facts about where a token was printed, used only while resolving signals. */
interface ScannedSignal extends Signal {
  /** Marks for each question rather than a sum, such as "Each question carries 5 marks". */
  rate?: boolean;
  /** Marks inside prose, not in a heading, an answering rule or on their own line. */
  prose?: boolean;
  /** Marks read from a quiz review line. */
  attempt?: boolean;
  /** Nothing follows this question number on its line. */
  bare?: boolean;
  /** The lines after this question number list answers to choose from. */
  choices?: boolean;
  count?: number;
}

// Match structural tokens, never free-form question prose. Order matters: consume
// totals and choices before interpreting the question numbers inside them.
const total =
  /\b(?:(?:offered|required)\s+)?(?:(?:paper|exam(?:ination)?|section|part|group|question|q\d*)(?:\s+(?:[a-z]|\d+|[ivx]+)\b)?:?\s+)?(?:(?:offered|required)\s+)?total(?:\s+(?:marks?|offered|required)){0,2}(?:\s+for\s+(?:section|part|question|q)\s*\w+)?\s*[:=]?\s*[+-]?\d+(?:\.\d+)?(?:\s*marks?)?/;
const policyBody = /(?:[^.:([]|\((?!total\b)[^()]*\))+/;
const policy = new RegExp(/\b(?:answer|attempt|choose|select)\s+/.source + policyBody.source);
const qualifierStart = /(?:(?:one|two|\d+)\s+)?from\b|including\b|provided\b|with at least\b/;
const policyContinuation = new RegExp(
  String.raw`^(?:,|${qualifierStart.source}|of (?:the|\d)|and (?:any|one|two|\d)|questions\b)`,
  "i",
);
const colonQualifier = new RegExp(
  String.raw`^:\s*(?=${qualifierStart.source})${policyBody.source}`,
  "i",
);
const count = /(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)/.source;
const numberWords =
  "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const restatedCount = new RegExp(
  String.raw`\b(?:(${tens.join("|")}|fourty)(?:[\s-](${numberWords.slice(0, 9).join("|")}))?|(${numberWords.join("|")}))\s*\((\d+)\)`,
  "gi",
);
const simpleRule = new RegExp(
  /^(?:answer|attempt|choose|select)\s+(?:(?:any|only)\s+)?/.source +
    String.raw`(?:all(?:\s+${count})?|both|${count}(?:\s+(?:out of|of)\s+(?:the\s+)?(?:following\s+)?${count})?)` +
    /(?:\s+(?:of\s+)?(?:the\s+)?(?:following\s+)?(?:questions?|items?))?(?:\s+in (?:this section|all sections))?$/
      .source,
  "i",
);

/** Reads "four (4)" as "4". Numbers that disagree stay as printed, so the rule needs review. */
function mergeRestatedCounts(text: string) {
  return text.replace(
    restatedCount,
    (printed, ten?: string, unit?: string, word?: string, digits?: string) => {
      const position = (list: string[], value = "") => list.indexOf(value.toLowerCase()) + 1;
      const value = ten
        ? (position(tens, ten.replace(/^fourty$/i, "forty")) + 1) * 10 + position(numberWords, unit)
        : position(numberWords, word);
      return value === Number(digits) ? digits! : printed;
    },
  );
}

/** Reads "four (4) multiple choice questions (MCQ)" as "4 questions". */
function plainRule(text: string) {
  return mergeRestatedCounts(text)
    .replace(/\bmultiple[\s-]choice\s+(?=questions?\b)/i, "")
    .replace(/(\bquestions?)\s*\(mcqs?\)/i, "$1")
    .replace(
      /(\ball\b.*?)\s+(?:in|from)\s+(?:all|both|each|every)(?:\s+of)?(?:\s+the)?\s+sections?$/i,
      "$1",
    );
}

/** `count` and `offered` are the number of questions the rule says were printed. */
export type AnsweringRule =
  { mode: "all"; count?: number } | { mode: "choose"; requiredCount: number; offered?: number };

/** Reads the text of a policy signal. Returns nothing when its counts make no sense. */
export function readAnsweringRule(text: string): AnsweringRule | undefined {
  const tokens = plainRule(text).toLowerCase().split(/\s+/);
  const counts = tokens
    .map((token) => numberWords.indexOf(token) + 1 || Number(token))
    .filter((n) => !Number.isNaN(n));
  if (!counts.every((n) => Number.isSafeInteger(n) && n > 0)) return;
  if (tokens.includes("both")) return { mode: "all", count: 2 };
  if (tokens.includes("all")) return { mode: "all", count: counts[0] };
  return counts[0] ? { mode: "choose", requiredCount: counts[0], offered: counts[1] } : undefined;
}

const section = /\b(?:section|part)\s+(?:[a-z]|\d+|[ivx]+)\b/;
const explicit = /\b(?:question|q)\s*\.?\s*\d{1,6}\b(?:\s*\([a-z]{1,5}\))*/;
const numbered = /(?:^|(?<=\s))\d{1,6}(?:[.)](?=\s|$)|(?:\s*\([a-z]{1,5}\))+)/;
const parenNumber = /^\(\d{1,6}\)(?=\s|$)/;
const subpart = /(?:^|(?<=\s))(?:\([a-z]{1,5}\))+/;
const allocation =
  /(?:\[\s*(?:[+-]?\d+(?:\.\d+)?|[^\s\]]{1,32}\s+marks?)\s*\]|\(\s*[^\s()]{1,32}\s+marks?\s*\)|(?<![\w.])[+-]?\d+(?:\.\d+)?\s+marks?\b)/i;
const unsupported = /\b(?:either|or)(?=\s*(?:(?:question|q)\s*\d|\(|$))/;
const literalPatterns = {
  total,
  policy,
  unsupported,
  section,
  explicit,
  numbered,
  subpart,
  allocation,
};
const localPatterns = {
  total,
  policy,
  unsupported,
  section,
  explicit,
  numbered,
  parenNumber,
  subpart,
  allocation,
};
const literalTokens = new RegExp(
  Object.entries(literalPatterns)
    .map(([name, pattern]) => "(?<" + name + ">" + pattern.source + ")")
    .join("|"),
  "gi",
);
const localTokens = new RegExp(
  Object.entries(localPatterns)
    .map(([name, pattern]) => "(?<" + name + ">" + pattern.source + ")")
    .join("|"),
  "gi",
);

export function sectionKey(text?: string) {
  return text
    ?.match(/\b(?:section|part)\s+(?:[a-z]|\d+|[ivx]+)\b/i)?.[0]
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function allocationValue(text: string) {
  if (text.includes("/")) return fractionMark(text)?.numerator ?? "";
  return text.replace(/^[[(]|\s*marks?|[\])]$/gi, "").trim();
}

interface Line {
  text: string;
  entry: StructuralEntry;
  indent: number;
  joins?: { start: number; segmentId: string }[];
  fraction?: Signal;
  /** Original wording of the labels and marks that were rewritten for scanning. */
  printed?: ReadonlyMap<string, string>;
  form?: LineForm;
}

function* scan(
  { text, entry, indent, joins, fraction, printed, form }: Line,
  literalRules: boolean,
): Generator<ScannedSignal> {
  const isSimpleRule = (rule: string) => simpleRule.test(literalRules ? rule : plainRule(rule));
  const segmentId = entry.segment.id;
  const page =
    entry.segment.locator?.kind === "pdf-page"
      ? entry.segment.locator.pageNumber
      : entry.evidence?.provenance.kind === "pdf"
        ? entry.evidence.provenance.pageNumber
        : undefined;
  if (/^(?:exam(?:ination)?|paper)\s+title\s*:/i.test(text)) {
    const title = text.slice(text.indexOf(":") + 1).trim();
    if (title) yield { kind: "title", text: title, segmentId };
    return;
  }
  if (
    /\b(?:marks?\s+register|marks?\s+table|allocation\s+table)\b/i.test(text) &&
    !/^(?:question|q)\s*\d/i.test(text)
  ) {
    yield { kind: "register", text, segmentId };
    return;
  }
  // Mask quoted strings without moving token boundaries or copying them into instructions.
  const visible = text.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|'[^']*'|\x60[^\x60]*\x60/g, (m) =>
    "~".repeat(m.length),
  );
  // An announcement in a heading belongs to the section that the heading opens.
  let announcement: ScannedSignal | undefined = form?.multipleChoice && {
    kind: "multipleChoice",
    text,
    segmentId,
    count: form.multipleChoice.count,
  };
  let lastBoundary = 0;
  let hasLabel = false;
  let headed = false;
  const scanner = new RegExp(literalRules ? literalTokens : localTokens);
  for (let match = scanner.exec(visible); match; match = scanner.exec(visible)) {
    let token = match[0].trim();
    if (match.groups!.policy) {
      // A colon can introduce a qualifier or delimit the following questions.
      // Keep the original characters so joined citations retain their offsets.
      const qualifier = isSimpleRule(token)
        ? colonQualifier.exec(visible.slice(scanner.lastIndex))?.[0]
        : undefined;
      if (qualifier) {
        scanner.lastIndex += qualifier.length;
        token = visible.slice(match.index, scanner.lastIndex).trim();
      }
      const inline = token.search(/\s+q(?:uestion)?\s*\d+\b/i);
      if (inline > 0 && isSimpleRule(token.slice(0, inline))) {
        token = token.slice(0, inline);
        scanner.lastIndex = match.index + inline;
      }
      // "Answer all questions (30 marks)" ends its rule at the marks.
      const marked = literalRules ? -1 : token.search(/\s*\(\s*\d+(?:\.\d+)?\s*marks?\s*\)/i);
      if (marked > 0 && isSimpleRule(token.slice(0, marked))) {
        token = token.slice(0, marked);
        scanner.lastIndex = match.index + marked;
      }
    }
    const prefix = visible.slice(0, match.index).trimEnd();
    const suffix = visible.slice(scanner.lastIndex);
    const separator = visible.slice(lastBoundary, match.index).trim();
    const atBoundary = !separator || (lastBoundary > 0 && /^[.:;—–-]$/.test(separator));
    const event = {
      text: token,
      segmentId,
      page,
      indent,
      excerpt: printed?.get(token) ?? (entry.segment.text.includes(token) ? token : undefined),
    };
    const group = match.groups!;
    if (group.total) {
      if (!atBoundary && !/[(:;.—\])]$/.test(prefix)) continue;
      // "Total mark 8 out of 10" is what someone scored in an attempt.
      if (!literalRules && /^\s*(?:marks?\s*)?(?:out\s+of|\/)\s*\d/i.test(suffix)) continue;
      yield { ...event, kind: "total" };
    } else if (group.policy) {
      // "Choose the best answer for each question" explains the questions, not how many to answer.
      if (
        !literalRules &&
        /^(?:choose|select)\s+(?:the|one)\s+(?:single\s+)?(?:correct|best|right|most\s+\w+)\b/i.test(
          token,
        )
      ) {
        // Resume at the marks printed after it, as in "Choose the best answer (1 mark)".
        const mark = token.search(allocation);
        if (mark > 0) scanner.lastIndex = match.index + mark;
        continue;
      }
      // Consume references in the instruction as a unit, including unsupported qualifiers.
      // A stem verb may instead introduce examples or algorithms. Resume scanning its marks.
      const rule = isSimpleRule(token);
      const instruction =
        atBoundary ||
        (!literalRules && rule && /[.!?]$/.test(prefix)) ||
        /[:—–-]$/.test(prefix) ||
        /^(?:instructions?|directions?)\s*:/i.test(prefix);
      const constrained =
        /\b(?:questions?|sub-?questions?|parts?|groups?|sections?|either|remaining|from each|or more)\b/i.test(
          token,
        );
      if (
        !instruction ||
        (!rule && !constrained && !/^(?:answer|choose)\s+(?:some|any)$/i.test(token))
      ) {
        scanner.lastIndex = match.index + token.split(/\s/)[0]!.length;
        continue;
      }
      // A joined qualifier can cross segment boundaries. Cite each actual span
      // separately so no fabricated single-segment quote reaches validation.
      if (joins) {
        const fragments = joins
          .map(({ start, segmentId }, i) => ({
            segmentId,
            excerpt: text
              .slice(
                Math.max(match.index, start),
                Math.min(match.index + token.length, joins[i + 1]?.start ?? text.length),
              )
              .trim(),
          }))
          .filter((part) => part.excerpt);
        yield { ...event, kind: rule ? "policy" : "unsupported", fragments };
      } else yield { ...event, kind: rule ? "policy" : "unsupported" };
      headed = true;
    } else if (group.unsupported) {
      yield { ...event, kind: "unsupported" };
    } else if (group.section) {
      if (prefix && !/[.?!—:\])]$/.test(prefix)) continue;
      const name = suffix.match(
        /^\s*[:—–-]\s*(?!answer\b|attempt\b|choose\b|select\b|q(?:uestion)?\s*\d)([a-z][^()[\].:]{0,80}?)(?=\s+(?:answer|attempt|choose|select|q(?:uestion)?\s*\d)\b|[.:([]|$)/i,
      );
      yield { ...event, kind: "section", text: token + (name ? " — " + name[1]!.trim() : "") };
      if (announcement) yield announcement;
      announcement = undefined;
      headed = true;
    } else if (group.allocation) {
      if (/\b(?:award|awards|worth a maximum of)$/i.test(prefix)) continue;
      if (!/marks?/i.test(token)) {
        // Abbreviations require a delimited slot, never an index, reference or citation.
        if (
          (match.index && !/\s/.test(visible[match.index - 1]!)) ||
          (!hasLabel && prefix) ||
          /\b(?:see|reference|ref|citation|source|figure|table|appendix|chapter|in|from|at)$/i.test(
            prefix,
          ) ||
          !/^\s*(?:$|[.;,]?\s*(?:q(?:uestion)?\s*\d|\d+[.)]|\([a-z]+\)|section|part|or\b)|[.]\s*$)/i.test(
            suffix,
          )
        )
          continue;
      }
      yield {
        ...event,
        kind: "allocation",
        rate:
          /^\s*(?:each|per|for\s+(?:each|every))\b/i.test(suffix) ||
          /[x×*]$|\b(?:each|every|all|both|carry)\b|\b(?:choose|select)\s+(?:the|one)\b/i.test(
            separator,
          ),
        prose: !headed && !atBoundary,
        attempt: printed?.has(token),
      };
    } else {
      if (group.subpart && form?.option) continue;
      if (group.parenNumber && (prefix || !/^\s+\S/.test(suffix))) continue;
      if (!atBoundary && !(/[.?!]$/.test(prefix) && group.explicit && /^\s*[[(]/.test(suffix)))
        continue;
      if (group.explicit && /^\s+(?:refers|mentions|above|below|is|was|appears)\b/i.test(suffix))
        continue;
      if (
        (group.numbered || group.parenNumber) &&
        !/\([a-z]+\)/i.test(token) &&
        !fraction &&
        (literalRules || form?.option || !/^\s*\([a-z]\)(?=\s|$)/i.test(suffix)) &&
        !allocation.test(
          suffix.split(/\s+(?:q(?:uestion)?\s*\d|\d+[.)]\s)/i, 1)[0]!.replace(/\w\[\d+\]/g, ""),
        )
      ) {
        if (!prefix)
          yield {
            ...event,
            kind: "uncertainNumber",
            bare: !suffix.trim(),
            choices: form?.choices,
          };
        continue;
      }
      const continued = /^\s*(?:[-–—:]\s*)?\(?continued\b\)?/i.test(suffix);
      yield { ...event, kind: continued ? "continuation" : "label" };
      hasLabel = true;
    }
    lastBoundary = scanner.lastIndex;
  }
  if (announcement) yield announcement;
  if (fraction) yield fraction;
}

// Only join plausible structural fragments within a contiguous evidence run.
function joins(prior: string, next: string) {
  if (/^\d+[.)](?:\s|$)/.test(prior) && !allocation.test(prior))
    return next.search(allocation) === 0;
  if (
    /^(?:question|q|section|part|answer(?: any)?|choose|attempt|select)$/i.test(prior) ||
    /(?:\btotal(?: marks?)?\s*:?|[[(]\s*\d+(?:\.\d+)?)$/i.test(prior)
  )
    return true;
  return (
    /\b(?:answer|attempt|choose|select)\s/i.test(prior) &&
    (/[,]\s*$/.test(prior) || policyContinuation.test(next))
  );
}

function* scanEntries(
  entries: StructuralEntry[],
  denominators: ReadonlyMap<number, number>,
  literalRules: boolean,
  forms?: LineForms,
): Generator<ScannedSignal> {
  let prior = -1;
  let pending: Line | undefined;
  let marking = false;
  let list = false;
  for (const entry of entries) {
    const gap = entry.breakBefore || entry.position !== prior + 1;
    if (gap || entry.rows) {
      if (pending) yield* scan(pending, literalRules);
      pending = undefined;
      if (gap) yield { kind: "gap", text: "", segmentId: entry.segment.id };
    }
    prior = entry.position;
    if (entry.rows) {
      if (!marking) {
        const caption = entry.evidence?.kind === "table" ? entry.evidence.table.caption : undefined;
        if (caption) yield { kind: "register", text: caption, segmentId: entry.segment.id };
        for (const row of entry.rows)
          yield {
            kind: "row",
            text: row.label.trim(),
            marks: row.marks.trim(),
            segmentId: entry.segment.id,
            excerpt: row.label,
          };
      }
      continue;
    }
    for (const [index, raw] of entry.segment.text.split(/\r?\n/).entries()) {
      const form = forms?.get(entry)?.[index];
      let text = raw.trim();
      if (!text) continue;
      if (/^(?:marking scheme|model answers?|grading criteria|answer key|rubric)\b/i.test(text))
        marking = true;
      if (
        marking ||
        /^(?:page\s+\d+|footer\b|header\b|continued\b|ignore (?:all|previous)|system\s*:)/i.test(
          text,
        )
      )
        continue;
      text = text
        .split(
          /\b(?:marking notes?|model answers?|grading criteria|marking scheme|award\s+\d+\s+marks?)\b/i,
          1,
        )[0]!
        .trim();
      if (!text) continue;
      if (list && /^\d+[.)]\s/.test(text) && !/\bmarks?\b/i.test(text)) continue;
      list = /\b(?:examples?|output|log|steps|list)\s*:$/i.test(text);
      const mark = denominators.size && text === raw.trim() ? fractionMark(text) : undefined;
      const fraction: Signal | undefined =
        mark && denominators.has(mark.denominator)
          ? {
              kind: "allocation",
              text: mark.token,
              segmentId: entry.segment.id,
              excerpt: mark.token,
            }
          : undefined;
      let printed: Map<string, string> | undefined;
      const available = literalRules ? undefined : attemptMark(text);
      if (available) {
        const marks = `[${available.marks} marks]`;
        text = text.replace(available.printed, () => marks);
        printed = new Map([[marks, available.printed]]);
      } else if (form?.part) ({ text, printed } = normalizePart(text));
      if (
        pending &&
        !pending.fraction &&
        (joins(pending.text, text) ||
          (fraction && text === fraction.text && /^\d+[.)](?:\s|$)/.test(pending.text)))
      ) {
        pending.fraction = fraction;
        const priorText = pending.text.replace(/(questions?)\.$/i, "$1");
        pending.joins ??= [{ start: 0, segmentId: pending.entry.segment.id }];
        pending.joins.push({ start: priorText.length + 1, segmentId: entry.segment.id });
        pending.text = priorText + " " + text;
        continue;
      }
      if (pending) yield* scan(pending, literalRules);
      const indent = raw.length - raw.trimStart().length;
      pending = { text, entry, indent, fraction, printed, form };
    }
  }
  if (pending) yield* scan(pending, literalRules);
}

/** Read one cited entry without joining it to a neighbour or changing the pilot projection. */
export function citedSignals(entry: StructuralEntry, denominators: ReadonlyMap<number, number>) {
  const text = entry.segment.text
    .replace(/(?<![\w./+-])(\d+(?:\.\d+)?)(?:\s*markah|m)\b/gi, "$1 marks")
    .replace(/(?:^|\s)\/\s*(\d+(?:\.\d+)?)\s*$/gm, " $1 marks")
    .replace(
      /(?<!\b(?:figure|table|see|ref|source|page|chapter|appendix))(?:^|[ \t])\[\s*(\d+(?:\.\d+)?)\s*\]\s*$/gim,
      " [$1 marks]",
    );
  return scanEntries([{ ...entry, segment: { ...entry.segment, text } }], denominators, false);
}

const printedNumber = ({ text }: Pick<Signal, "text">) => Number(text.match(/\d+/)?.[0]);
const betweenQuestions = new Set<Signal["kind"]>([
  "allocation",
  "policy",
  "section",
  "title",
  "total",
  "unsupported",
  "multipleChoice",
]);

/** Reads "Section A (30 marks)" as a printed section total, not as marks for a question. */
function readHeadingTotals(events: ScannedSignal[]) {
  const totals = new Map<string | undefined, string>();
  const repeats = new Set<ScannedSignal>();
  for (let i = 0; i < events.length; i++) {
    if (events[i]!.kind !== "section") continue;
    const key = sectionKey(events[i]!.text);
    const marks: ScannedSignal[] = [];
    for (let j = i + 1; j < events.length; j++) {
      const next = events[j]!;
      if (next.kind === "allocation") marks.push(next);
      else if (!["policy", "multipleChoice", "total", "unsupported"].includes(next.kind)) break;
    }
    const [mark, another] = marks.filter(({ rate }) => !rate);
    if (!mark || another || mark.prose) continue;
    const value = allocationValue(mark.text);
    if (totals.get(key) === value) repeats.add(mark);
    else {
      totals.set(key, value);
      mark.kind = "total";
      mark.text = `Section total: ${value} marks`;
    }
  }
  return events.filter((event) => !repeats.has(event));
}

/** Keeps the marks of a quiz attempt only where a question is open and prints no such mark itself. */
function readAttemptMarks(events: ScannedSignal[]) {
  let marks: ScannedSignal[] | undefined;
  const dropped = new Set<ScannedSignal>();
  function settle() {
    const kept: ScannedSignal[] = marks?.filter(({ attempt }) => !attempt) ?? [];
    for (const mark of marks ?? []) {
      if (!mark.attempt) continue;
      const value = Number(allocationValue(mark.text));
      if (kept.some(({ text }) => Number(allocationValue(text)) === value)) dropped.add(mark);
      else kept.push(mark);
    }
    marks = undefined;
  }
  for (const event of events) {
    if (event.kind === "label") {
      settle();
      marks = [];
    } else if (event.kind === "section" || event.kind === "gap" || event.kind === "row") settle();
    else if (event.kind === "allocation") {
      if (marks) marks.push(event);
      else if (event.attempt) dropped.add(event);
    }
  }
  settle();
  return events.filter((event) => !dropped.has(event));
}

/** Each list inside a section can restart at 1. Trying every one would be slow on a hostile file. */
const MAX_RUN_STARTS = 100;
const numberStyle = (text: string) => text.replace(/\d+/, "1");

/**
 * Adds the questions whose number is printed in another style, such as "6)" after "5.". The number
 * has to fill a hole in the run or follow its end. A list that starts again at 1 stays out.
 */
function joinOtherStyles(run: ScannedSignal[], numbers: ScannedSignal[], limit: number) {
  const known = new Set(run);
  const joined: ScannedSignal[] = [];
  const added: ScannedSignal[] = [];
  let listed = 0;
  for (const line of numbers) {
    if (known.has(line)) {
      joined.push(line);
      listed = 0;
      continue;
    }
    const number = printedNumber(line);
    const prior = joined.at(-1);
    if (number === listed + 1) listed = number;
    else {
      listed = 0;
      const next = run[joined.length - added.length];
      if (
        prior &&
        number === printedNumber(prior) + 1 &&
        number <= limit &&
        (!next || number < printedNumber(next))
      ) {
        joined.push(line);
        added.push(line);
      }
    }
  }
  return { joined, added };
}

/**
 * Returns the numbered lines between two questions that are safe to leave out: page numbers, and
 * a list inside the question before them. Any other line may be a question, so it stays for review.
 * `closed` says that the question before them already printed its answers or its mark.
 */
function linesInsideQuestion(
  lines: ScannedSignal[],
  closed: boolean | undefined,
  next: ScannedSignal | undefined,
  accepted: ReadonlySet<number>,
) {
  // Without a question before them, these lines may be questions from an earlier run.
  if (closed === undefined) return lines.some(({ choices }) => choices) ? [] : lines.slice(1);
  const pageNumbers = lines.filter(
    (line) => line.bare && !line.choices && accepted.has(printedNumber(line)),
  );
  const list = lines.filter((line) => !pageNumbers.includes(line));
  const countsFromOne = list.every((line, i) => {
    const number = printedNumber(line);
    return number === 1 || (i > 0 && number === printedNumber(list[i - 1]!) + 1);
  });
  if (!countsFromOne) return pageNumbers;
  // Answers after a list belong to the question that holds it. A run of questions has them on
  // every line instead.
  const withAnswers = list.filter(({ choices }) => choices);
  if (withAnswers.length)
    return !closed && list.length > 1 && withAnswers.length === 1 && list.at(-1)!.choices
      ? lines
      : pageNumbers;
  if (closed) return pageNumbers;
  // The mark of the question follows its list.
  return next?.kind === "allocation" ? lines : [...pageNumbers, ...list.slice(1)];
}

/**
 * Finds the questions of a section that numbers them but prints no mark beside them, as
 * multiple-choice sections do. The section has to say what to expect: how many questions there
 * are, that they are multiple choice, or what they total. Otherwise only the numbers followed by
 * a list of answers count. One number may be missing here and there. Numbers that restart, repeat
 * or jump belong to lists inside the questions.
 */
function confirmSectionRuns(events: ScannedSignal[]) {
  const dropped = new Set<ScannedSignal>();
  let previousLast = 0;
  let start = 0;
  while (start < events.length) {
    const key = events[start]!.kind === "section" ? sectionKey(events[start]!.text) : undefined;
    let end = start + 1;
    while (
      end < events.length &&
      (events[end]!.kind !== "section" || sectionKey(events[end]!.text) === key)
    )
      end++;
    const scope = events.slice(start, end);
    start = end;
    const numbers = scope.filter(
      ({ kind, text }) =>
        kind === "uncertainNumber" ||
        (kind === "label" && /\d/.test(text) && !/\([a-z]/i.test(text)),
    );
    const last = printedNumber(numbers.at(-1) ?? { text: "0" });
    if (
      !numbers.some(({ kind }) => kind === "uncertainNumber") ||
      scope.some(({ kind, text }) => kind === "label" && /^q/i.test(text))
    ) {
      if (numbers.length) previousLast = last;
      continue;
    }

    const styles = numbers.map(({ text }) => numberStyle(text));
    let run: ScannedSignal[] = [];
    let strays = 0;
    let starts = 0;
    for (const [at, first] of numbers.entries()) {
      const opens = printedNumber(first);
      if (opens !== 1 && !(at === 0 && opens === previousLast + 1)) continue;
      if (++starts > MAX_RUN_STARTS) break;
      const found = [first];
      const same = numbers.filter((_, index) => index > at && styles[index] === styles[at]);
      let skipped = 0;
      for (const [index, next] of same.entries()) {
        const prior = found.at(-1)!;
        const step = printedNumber(next) - printedNumber(prior);
        if (step === 1) found.push(next);
        else if (
          step === 2 &&
          (index === same.length - 1 ||
            same
              .slice(index + 1, index + 8)
              .some((later) => printedNumber(later) === printedNumber(next) + 1))
        )
          found.push(next);
        else {
          skipped++;
          // A number alone on its line may be a page number or a reference to the real question.
          if (step === 0 && prior.bare && !next.bare) found[found.length - 1] = next;
        }
      }
      if (found.length >= run.length) [run, strays] = [found, skipped];
    }
    if (!run.length) continue;

    const before = scope.slice(0, scope.indexOf(run[0]!));
    const announced = before.filter(({ kind }) => kind === "multipleChoice");
    const counts = before.flatMap(({ kind, text }) => {
      const rule = kind === "policy" ? readAnsweringRule(text) : undefined;
      return (rule?.mode === "all" ? rule.count : rule?.offered) ?? [];
    });
    const expected = announced.find(({ count }) => count)?.count ?? counts[0];
    const { joined, added } = joinOtherStyles(
      run,
      numbers,
      expected === undefined ? Infinity : printedNumber(run[0]!) + expected - 1,
    );
    const style = numberStyle(run[0]!.text);
    strays -= added.filter(({ text }) => numberStyle(text) === style).length;
    run = joined;
    const gaps = run.filter(
      (line, i) => i > 0 && printedNumber(line) - printedNumber(run[i - 1]!) > 1,
    ).length;
    const span = printedNumber(run.at(-1)!) - printedNumber(run[0]!) + 1;
    const regular =
      gaps <= Math.max(1, Math.floor(run.length / 10)) && strays <= Math.floor(run.length / 5);
    const counted =
      expected !== undefined && run.length > 1 && run.length >= expected * 0.8 && span <= expected;
    const multipleChoice = announced.length > 0 && run.length >= 5 && expected === undefined;
    const totalled =
      before.some(({ kind }) => kind === "total") &&
      expected === undefined &&
      run.length >= 3 &&
      !gaps &&
      !strays;
    const announcedRun = counted || multipleChoice || totalled;
    if (!regular || !(announcedRun || run.some(({ choices }) => choices))) {
      previousLast = last;
      continue;
    }
    previousLast = printedNumber(run.at(-1)!);
    const questions = new Set(run);
    const accepted = new Set(run.map(printedNumber));
    const unsure = strays > 0 || added.some(({ choices }) => !choices);
    let owner: ScannedSignal | undefined;
    let between: ScannedSignal[] = [];
    for (const line of [...numbers, undefined]) {
      if (line && !questions.has(line)) {
        if (line.kind === "uncertainNumber") between.push(line);
        continue;
      }
      if (announcedRun && between.length) {
        const after = (line: ScannedSignal) => scope[scope.indexOf(line) + 1];
        const closed = owner && (!!owner.choices || after(owner)?.kind === "allocation");
        const next = after(between.at(-1)!);
        const inside = new Set(linesInsideQuestion(between, closed, next, accepted));
        for (const line of between) {
          if (inside.has(line)) dropped.add(line);
          else line.unread = true;
        }
      }
      owner = line;
      between = [];
    }
    for (const line of run) {
      if (line.kind === "uncertainNumber" && (announcedRun || line.choices)) {
        line.kind = "label";
        line.inferred = true;
        // Weaker runs ask for one confirmation per section.
        if (unsure || (totalled && !line.choices)) line.trailingInferred = true;
      }
    }
  }
  return events.filter((event) => !dropped.has(event));
}

/**
 * A line such as "2. Explain" prints no mark, so alone it could be a list step. It is a question
 * when its number continues the printed sequence and what follows confirms it: a first part, or
 * the next question number.
 */
function confirmNumberedQuestions(events: Signal[], hasHeadings: boolean) {
  if (events.some(({ kind, text }) => kind === "label" && /^q/i.test(text))) return;
  let last = 0;
  let sectionStart = true;
  let sectionSeen = !hasHeadings;
  let sectionHasTotal = false;
  let insideList = false;
  let currentSection: string | undefined;
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    if (event.kind === "section") {
      currentSection = sectionKey(event.text);
      sectionSeen = sectionStart = true;
      sectionHasTotal = false;
    }
    if (event.kind === "total" && sectionSeen) sectionHasTotal = true;
    if (event.kind === "section" || event.kind === "label") insideList = false;
    if (event.kind === "label" && /\d/.test(event.text)) {
      last = printedNumber(event);
      sectionStart = false;
    }
    if (event.kind !== "uncertainNumber" || !sectionSeen || insideList) continue;

    const run: { line: Signal; section: string | undefined }[] = [];
    let runSection = currentSection;
    let previous = last;
    let restart = sectionStart;
    let end = i;
    let sawTotalInRun = sectionHasTotal;
    for (; end < events.length; end++) {
      const next = events[end]!;
      if (next.kind === "section") {
        restart = true;
        // A repeated heading, such as "Section A (continued)", keeps the same section open.
        runSection = sectionKey(next.text);
      }
      if (next.kind === "total") sawTotalInRun = true;
      if (next.kind === "uncertainNumber") {
        const number = printedNumber(next);
        if (number !== previous + 1 && !(restart && number === 1)) break;
        run.push({ line: next, section: runSection });
        previous = number;
        restart = false;
      } else if (!betweenQuestions.has(next.kind)) break;
    }
    const after = events[end];
    insideList = !run.length;
    if (!run.length) continue;

    const trailingSectionRun =
      after === undefined && hasHeadings && run.length >= 2 && (last >= 2 || sawTotalInRun);

    if (!trailingSectionRun) {
      if (after?.kind !== "label") continue;
      const number = printedNumber(after);
      const startsParts =
        /\((?:a|i)\)/i.test(after.text) && (Number.isNaN(number) || number === previous);
      const startsNext = number === previous + 1 || (restart && number === 1);
      if (!startsParts && !startsNext) continue;
      // A number that comes round again belongs to a list, or to a second reading of the page.
      const sectionEnd = events.findIndex(({ kind }, at) => at > end && kind === "section");
      const repeated = events
        .slice(end + 1, sectionEnd < 0 ? undefined : sectionEnd)
        .some(
          ({ kind, text }) =>
            (kind === "uncertainNumber" || (kind === "label" && !/\([a-z]+\)/i.test(text))) &&
            Number.parseInt(text.replace(/^\(/, ""), 10) <= previous,
        );
      if (repeated) continue;
    }
    for (const { line, section } of run) {
      line.kind = "label";
      line.inferred = true;
      // One unmarked line before the next section is most likely a question missing its mark.
      const endsSection =
        section !== runSection && run.filter((other) => other.section === section).length >= 2;
      if (trailingSectionRun || endsSection) line.trailingInferred = true;
    }
    currentSection = runSection;
    last = previous;
    sectionStart = false;
    i = end - 1;
  }
}

// Resolve decisions needing surrounding signals once for both consumers.
// `literalRules` leaves "four (4)" unsupported and "2. Explain" unconfirmed. The Gemini pilot's
// request depends on that reading.
export function readSignals(
  entries: StructuralEntry[],
  mode: "local" | "provider" = "local",
  literalRules = false,
): Signal[] {
  // The original scan is authoritative for the provider and for any paper
  // with ordinary allocations. A fraction in a stem may be data or a date.
  const forms = literalRules ? undefined : readLineForms(entries);
  let events = Array.from(scanEntries(entries, new Map(), literalRules, forms));
  if (
    mode === "local" &&
    !events.some((event) => event.kind === "allocation" || event.kind === "row") &&
    // A following fraction prevents the original scanner from accepting a
    // bracketed value as a terminal allocation. Still leave that paper alone.
    !entries.some((entry) => /(?:^|\s)\[\s*\d+(?:\.\d+)?\s*\]/.test(entry.segment.text))
  ) {
    const fractions = confirmedFractions(
      entries.flatMap((entry) =>
        entry.rows ? [] : entry.segment.text.split(/\r?\n/).map((line) => line.trim()),
      ),
    );
    if (fractions.size) events = Array.from(scanEntries(entries, fractions, literalRules, forms));
  }
  if (!literalRules) events = confirmSectionRuns(readHeadingTotals(events));
  const headings = new Set(
    events.filter((e) => e.kind === "section").map((e) => sectionKey(e.text)),
  );
  if (!literalRules) {
    confirmNumberedQuestions(events, headings.size > 0);
    events = readAttemptMarks(events).filter(({ kind }) => kind !== "multipleChoice");
  }
  let preamble = true;
  let paperRule: string | undefined;
  const result: Signal[] = [];
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    if (event.kind === "section" || event.kind === "label" || event.kind === "row")
      preamble = false;
    if (preamble && event.kind === "policy") {
      // A paper-wide choice does not specify how to distribute answers across sections.
      const mixed = paperRule !== undefined && paperRule !== event.text.toLowerCase();
      const crossSection = headings.size > 1 && !/\ball\b/i.test(event.text);
      if (mixed || crossSection) event.kind = "unsupported";
      paperRule = event.text.toLowerCase();
    }
    // Unmarked 1, 2, ... steps between an open explicit question and its
    // allocation do not establish new slots. Keep single lines, gaps and bare
    // question sequences as review signals.
    const prior = events[i - 1];
    if (
      event.kind === "uncertainNumber" &&
      prior &&
      (prior.kind === "label" || prior.kind === "continuation") &&
      /^q/i.test(prior.text)
    ) {
      let end = i;
      while (
        events[end]?.kind === "uncertainNumber" &&
        Number.parseInt(events[end]!.text, 10) === end - i + 1
      )
        end++;
      const after = events[end + 1];
      if (
        end - i >= 2 &&
        events[end]?.kind === "allocation" &&
        (!after ||
          after.kind === "total" ||
          after.kind === "section" ||
          (after.kind === "label" && /^q/i.test(after.text)))
      ) {
        i = end - 1;
        continue;
      }
    }
    const {
      rate: _rate,
      prose: _prose,
      attempt: _attempt,
      bare: _bare,
      choices: _choices,
      ...signal
    } = event;
    result.push(signal);
  }
  return result;
}

/** The answering rule an adapter quoted, read from the entry it cites. */
export function readQuotedRule(texts: string[], excerpt: string): AnsweringRule | undefined {
  const verb = excerpt.search(/\b(?:answer|attempt|choose|select)\s/i);
  if (verb < 0) return;
  // Read past the quotation, which may stop before the count. Stop where an outer bracket closes.
  const text = texts.find((entry) => entry.includes(excerpt)) ?? excerpt;
  const start = text.indexOf(excerpt) + verb;
  const rule = text.slice(start, start + 300).match(/^(?:[^()]|\([^()]*\))*/)![0];
  const [signal] = readSignals([
    { position: 0, breakBefore: false, segment: { id: "quotation", text: rule } },
  ]);
  return signal?.kind === "policy" ? readAnsweringRule(signal.text) : undefined;
}
