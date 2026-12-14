import type { StructuralEntry } from "./structural-evidence.js";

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
    | "row"
    | "title";
  text: string;
  segmentId: string;
  excerpt?: string;
  marks?: string;
}

// Match structural tokens, never free-form question prose. Order matters: consume
// totals and choices before interpreting the question numbers inside them.
const total =
  /\b(?:(?:paper|exam(?:ination)?|section|group|question|offered|required)\s+)?total(?:\s+(?:marks?|offered|required)){0,2}(?:\s+for\s+(?:section|part|question|q)\s*\w+)?\s*[:=]?\s*[+-]?\d+(?:\.\d+)?(?:\s*marks?)?/;
const policy =
  /\b(?:answer|attempt|choose)\s+(?:(?:any|only)\s+)?(?:all|both|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b(?:\s+(?:of|out of|the|following|questions?|items?|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b)*/;
const section = /\b(?:section|part)\s+(?:[a-z]|\d+|[ivx]+)\b/;
const explicit = /\b(?:question|q)\s*\.?\s*\d{1,6}\b(?:\s*\([a-z]{1,5}\))*/;
const numbered = /(?:^|(?<=\s))\d{1,6}(?:[.)](?=\s|$)|(?:\s*\([a-z]{1,5}\))+)/;
const subpart = /(?:^|(?<=\s))(?:\([a-z]{1,5}\))+/;
const allocation =
  /(?:\[\s*(?:[+-]?\d+(?:\.\d+)?|[^\s\]]{1,32}\s+marks?)\s*\]|\(\s*[^\s()]{1,32}\s+marks?\s*\)|(?<![\w.])[+-]?\d+(?:\.\d+)?\s+marks?\b)/i;
const unsupported =
  /\b(?:either|or(?=\s*(?:(?:question|q)\s*\d|\(|$))|answer\s+(?:some|any|one or more)|choose\s+any)\b/;
const patterns = { total, policy, unsupported, section, explicit, numbered, subpart, allocation };
const tokens = new RegExp(
  Object.entries(patterns)
    .map(([name, pattern]) => "(?<" + name + ">" + pattern.source + ")")
    .join("|"),
  "gi",
);

function* scan(text: string, entry: StructuralEntry): Generator<Signal> {
  const segmentId = entry.segment.id;
  if (/^(?:exam(?:ination)?|paper)\s+title\s*:/i.test(text)) {
    const title = text.slice(text.indexOf(":") + 1).trim();
    if (title) yield { kind: "title", text: title, segmentId };
    return;
  }
  for (const match of text.matchAll(tokens)) {
    const token = match[0].trim();
    const prefix = text.slice(0, match.index).trimEnd();
    const suffix = text.slice(match.index + match[0].length);
    const event = {
      text: token,
      segmentId,
      excerpt: entry.segment.text.includes(token) ? token : undefined,
    };
    const group = match.groups!;
    if (group.total) yield { ...event, kind: "total" };
    else if (group.policy)
      yield {
        ...event,
        kind: /^\s+(?:sub-?questions?|parts?|from each|from (?:section|part))\b/i.test(suffix)
          ? "unsupported"
          : "policy",
      };
    else if (group.unsupported) yield { ...event, kind: "unsupported" };
    else if (group.section) {
      if (prefix && !/[.?!—:\])]$/.test(prefix)) continue;
      const name = suffix.match(
        /^\s*[:—–-]\s*(?!answer\b|attempt\b|choose\b|q(?:uestion)?\s*\d)([a-z][^()[\].:]{0,80}?)(?=\s+(?:answer|attempt|choose|q(?:uestion)?\s*\d)\b|[.:([]|$)/i,
      );
      yield { ...event, kind: "section", text: token + (name ? " — " + name[1]!.trim() : "") };
    } else if (group.allocation) {
      if (/\b(?:award|awards|worth a maximum of)$/i.test(prefix)) continue;
      yield { ...event, kind: "allocation" };
    } else {
      if (group.explicit && /\b(?:see|from|refer to|in|for|to|of|and)$/i.test(prefix)) continue;
      if (
        group.numbered &&
        !token.includes("(") &&
        !allocation.test(suffix.split(/\s+(?:q(?:uestion)?\s*\d|\d+[.)]\s)/i, 1)[0]!)
      ) {
        if (!prefix) yield { ...event, kind: "uncertainNumber" };
        continue;
      }
      if (group.subpart && /\b(?:see|part|using|from|in|and)$/i.test(prefix)) continue;
      yield { ...event, kind: "label" };
    }
  }
}

// Join only broken structural tokens. A missing evidence entry breaks adjacency.
export function* readSignals(entries: StructuralEntry[]): Generator<Signal> {
  let prior = -1;
  let pending: { text: string; entry: StructuralEntry } | undefined;
  let marking = false;
  for (const entry of entries) {
    const gap = entry.breakBefore || entry.position !== prior + 1;
    if (gap || entry.rows) {
      if (pending) yield* scan(pending.text, pending.entry);
      pending = undefined;
      if (gap) yield { kind: "gap", text: "", segmentId: entry.segment.id };
    }
    prior = entry.position;
    if (entry.rows) {
      if (!marking)
        for (const row of entry.rows)
          yield {
            kind: "row",
            text: row.label.trim(),
            marks: row.marks.trim(),
            segmentId: entry.segment.id,
            excerpt: row.label,
          };
      continue;
    }
    for (const raw of entry.segment.text.split(/\r?\n/)) {
      let text = raw.trim();
      if (!text) continue;
      if (pending) {
        if (/^\d+[.)](?:\s|$)/.test(pending.text) && text.search(allocation) !== 0) {
          yield* scan(pending.text, pending.entry);
        } else text = pending.text + " " + text;
        pending = undefined;
      }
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
      if (
        (/^\d+[.)](?:\s|$)/.test(text) && !allocation.test(text)) ||
        /(?:\b(?:question|q|section|part|answer(?: any)?|choose|total(?: marks)?)\s*:?|[[(]\s*\d+(?:\.\d+)?)$/i.test(
          text,
        )
      ) {
        pending = { text, entry };
        continue;
      }
      yield* scan(text, entry);
    }
  }
  if (pending) yield* scan(pending.text, pending.entry);
}
