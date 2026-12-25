import type { SlideDiagram } from "@paperforge/shared";
import { mentions, readings, sourceGrids, textGrids, type Mention } from "./chart-grounding.js";
import type { Evidence } from "./slide-evidence.js";
import { normalize, phrase, words } from "./source-text.js";

type Item = { data: Partial<Evidence["data"]> };
type Link = SlideDiagram["links"][number];

const holds = (text: string, value: string) => phrase(text).includes(phrase(value));
const statementsOf = (text: string) => text.split(/\n|[;。！？]|[.!?](?=\s|$)/u);

const months = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const datePattern = new RegExp(
  `(?<![\\p{L}\\d.,-])(?:(?<month>${months})[a-z]*\\.?\\s+(?:\\d{1,2}(?:st|nd|rd|th)?,?\\s+)?)?(?:(?<early>\\d{1,4})\\s*(?<era>bce?|ce|ad)|(?<year>[12]\\d{3}))(?![\\d])(?![.,]\\d)`,
  "giu",
);
function dates(text: string) {
  return [...text.matchAll(datePattern)].map((match) => {
    const { month, early, era, year } = match.groups!;
    const years = Number(year ?? early) * (/^b/iu.test(era ?? "") ? -1 : 1);
    const at = month ? months.split("|").indexOf(month.slice(0, 3).toLowerCase()) : undefined;
    return { start: match.index, end: match.index + match[0].length, years, month: at };
  });
}

/** Undefined when the source does not date every event, so their written order has to decide. */
function datedOrder({ labels, links }: SlideDiagram, text: string): boolean | undefined {
  const clauses = statementsOf(text).flatMap((statement) =>
    statement.split(/,?\s+(?:and|while|whereas|but|then)\s+|;\s*/iu),
  );
  const events = labels.map((label) => {
    const own = dates(label)[0];
    const name = own
      ? (label.slice(0, own.start) + " " + label.slice(own.end)).replace(/^[\s:–—-]+/u, "").trim()
      : label;
    const found = [...clauses, ...statementsOf(text)].flatMap((clause) => {
      if (name && !holds(clause, name)) return [];
      const all = dates(clause);
      if (!name) return all;
      if (all.length < 2) return all;
      // Several dates share this statement. The event takes the nearest one.
      const at = clause.toLowerCase().indexOf(words(name)[0] ?? "");
      const far = (d: (typeof all)[number]) =>
        Math.min(Math.abs(d.start - at), Math.abs(d.end - at));
      return [all.reduce((best, d) => (far(d) < far(best) ? d : best))];
    });
    if (own) {
      const match = found.find((d) => d.years === own.years);
      return match
        ? { ...own, month: own.month ?? match.month, stated: true }
        : { ...own, stated: false };
    }
    return found[0] && { ...found[0], stated: true };
  });
  if (events.some((event) => event && !event.stated)) return false;
  if (events.some((event) => !event))
    return events.some((_, i) => dates(labels[i]!).length) ? false : undefined;
  return links.every(({ from, to }) => {
    const a = events[from]!,
      b = events[to]!;
    if (a.years !== b.years) return a.years < b.years;
    if (a.month !== undefined && b.month !== undefined) return a.month <= b.month;
    return text.toLowerCase().indexOf(labels[from]!.toLowerCase()) <= text.toLowerCase().indexOf(labels[to]!.toLowerCase()); // prettier-ignore
  });
}

const aside =
  /\b(?:unlike|compared (?:with|to)|in contrast (?:with|to)|as opposed to|than|instead of|rather than|versus|vs\.?)\s+(?:the\s+|an?\s+)?$/iu;

/** Finds which of two headings a statement or the lines above it talk about. */
function belongsTo(lines: string[], heads: [string, string], item: string, side: 0 | 1) {
  return lines.some((line, i) => {
    const at = mentions(line, [item])[0];
    if (!at) return holds(line, item) && holds(line, heads[side]) && !holds(line, heads[1 - side]!);
    const named = mentions(line, heads).filter(
      (m) => !aside.test(line.slice(0, m.start)) && (m.end <= at.start || m.start >= at.end),
    );
    if (named.length) {
      const before = named.filter((m) => m.end <= at.start).at(-1);
      return (before ?? named[0]!).index === side;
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
  if (headed && labels.length > 2) return heads.every((name) => holds(text, name));
  // Without headings each pair needs a statement of its own, such as "TCP is reliable".
  return pairs.every(([l, r]) =>
    lines.some(
      (line) =>
        holds(line, labels[l]!) &&
        holds(line, labels[r]!) &&
        labels.every((label, i) => i === l || i === r || !holds(line, label)),
    ),
  );
}

// Verbs and nouns that state a link between two things. Naming two things together does not.
const relation =
  /[→⇒⟶↔⇄]|[-–—=]+>|<[-–—=]+|(?<=\s|^)[-–—]+(?=\s|$)|\b(?:connect|link|join|edge|path|road|route|rout|cable|adjacen|neighbo|send|sent|forward|pass|flow|call|quer|request|ask|return|respon|repl(?:y|ies)|depend|use|using|feed|fed|read|write|store|publish|subscrib|import|inherit|extend|lead|led|cause|trigger|start|produc|convert|eat|prey|consum|transfer|transmit|deliver|talk|communicat|access|reach|point|refer|map|influenc|affect|regulat|activat|inhibit|bind|absorb|releas|emit|suppl|provid|control|drive|cost|distance|leads?\s+to|goes|go|travel|run|from|between)\w*\b/iu;
const reversed = /\b(?:by|from)\s+(?:the\s+|an?\s+)?$/iu;
const negative = /\b(?:not|never|no|without|cannot|neither|nor)\b|n['’]t\b/iu;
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
type Found = { directed: boolean; weights: string[]; wording?: string };

/** Reads one statement for a link from one label to another. */
function statedLink(text: string, labels: string[], from: number, to: number): Found[] {
  const at = nodeMentions(text, labels);
  const found: Found[] = [];
  const numbersIn = (part: string) => readings(part).map((r) => r.text);
  for (const [i, a] of at.entries())
    for (const [j, b] of at.entries()) {
      if (i >= j) continue;
      const forward = a.index === from && b.index === to;
      if (!forward && !(a.index === to && b.index === from)) continue;
      const parts: string[] = [];
      for (let k = i; k < j; k++) parts.push(text.slice(at[k]!.end, at[k + 1]!.start));
      const whole = text.slice(a.end, b.start);
      if (negative.test(whole) || negative.test(text.slice(Math.max(0, a.start - 24), a.start)))
        continue;
      const linking = parts.filter((part) => relation.test(part) || /^\s*:/u.test(part));
      const lead = text.slice(0, a.start);
      const between = /\b(?:between|connects?|connecting|joins?|joining|links?|linking)\s+(?:the\s+)?(?:\p{L}+\s+)?$/iu.test(lead); // prettier-ignore
      const listed = parts.every((part) => separator.test(part));
      let directed: boolean | undefined;
      if (
        linking.length === 1 &&
        parts.every((part) => part === linking[0] || separator.test(part))
      ) {
        const part = linking[0]!;
        const both = /[↔⇄]|<[-–—=]+>/u.test(part);
        const back = !both && (/<[-–—=]+|←/u.test(part) || reversed.test(part));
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

      // The weight belongs to this link only if no other link could claim it.
      const next = at[j + 1]?.start ?? text.length;
      const after = numbersIn(text.slice(b.end, next));
      const inside = linking[0] ? numbersIn(linking[0]) : [];
      const all = numbersIn(text).filter(
        (n) => !at.some((m) => readings(labels[m.index]!).some((r) => r.text === n)),
      );
      const others = new Set(at.map((m) => m.index)).size > 2;
      const objects = at.slice(i + 1);
      const tail = numbersIn(text.slice(objects.at(-1)!.end));
      const weights =
        inside.length === 1
          ? inside
          : others &&
              tail.length === objects.length &&
              all.length === tail.length &&
              objects.length > 1
            ? [tail[j - i - 1]!]
            : after.length === 1
              ? after
              : !others && all.length === 1
                ? all
                : [];
      const wording = others ? whole + " " + text.slice(b.end, next) : text;
      found.push({ directed, weights, wording });
    }
  return found;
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
      found.push({ directed: r.direction === "directed" && same, weights: label ? [label] : [] });
    }
  }
  for (const { header, rows } of [...sourceGrids(evidence), ...textGrids(text)]) {
    const column = header.findIndex((cell) => normalize(cell) === to);
    const back = header.findIndex((cell) => normalize(cell) === from);
    for (const cells of rows) {
      const plain = cells.map(normalize);
      const [i, j] = [plain.indexOf(from), plain.indexOf(to)];
      if (i >= 0 && j >= 0) {
        const rest = cells.filter((_, k) => k !== i && k !== j);
        found.push({ directed: i < j, weights: rest });
      }
      // Rows and columns that both name the nodes form a matrix.
      const value = plain[0] === from ? cells[column] : undefined;
      const mirrored = plain[0] === to ? cells[back] : undefined;
      if (column > 0 && value && !/^(?:0|[-–—∞]|no|x)$/iu.test(value.trim()))
        found.push({ directed: true, weights: [value] });
      if (
        back > 0 &&
        diagram.directed === false &&
        mirrored &&
        !/^(?:0|[-–—∞]|no|x)$/iu.test(mirrored.trim())
      )
        // prettier-ignore
        found.push({ directed: false, weights: [mirrored] });
    }
  }
  return found;
}

function weightMatches(found: Found, label: string) {
  const [value, ...rest] = readings(label);
  if (value && !rest.length && /^[≈~]?\s*[-+−]?[\d.,]+\s*\S*$/u.test(label.trim())) {
    return found.weights.some((weight) => {
      const all = readings(weight);
      return (
        all.length === 1 &&
        all[0]!.value === value.value &&
        (!all[0]!.approximate || value.approximate)
      );
    });
  }
  return (
    found.weights.some((weight) => normalize(weight) === normalize(label)) ||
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
      found.flatMap(({ weights }) => weights.flatMap((w) => readings(w).map((r) => r.value))),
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
