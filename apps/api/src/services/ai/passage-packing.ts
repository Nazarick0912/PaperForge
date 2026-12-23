import type { SlideOutlineSlide, SourceDocument, SourceReference } from "@paperforge/shared";
import { buildSourceUnderstanding, type Passage } from "../documents/understanding/builder.js";
import { units } from "../documents/understanding/readiness.js";
import type { ResolvedSourceEntry } from "../source-context.js";

type Part = ReturnType<typeof buildSourceUnderstanding>["parts"][number][number];

export interface EvidencePassage {
  ordinal: number;
  source: number;
  sectionIndex: number;
  section: string;
  location?: Passage["location"];
  origin: Passage["origin"];
  text: string;
  references: SourceReference[];
}

export interface Candidate extends EvidencePassage {
  parts: Part[];
}

export function describePassage({ source, section, location, origin, text }: EvidencePassage) {
  return {
    source,
    section,
    location,
    ...(origin === "native" ? {} : { reading: origin === "ai" ? "AI-read" : "partly AI-read" }),
    text,
  };
}

// The index ranks ordinals. Only the immutable document supplies text and citation IDs.
export function scopedPassages(
  document: SourceDocument,
  entry: ResolvedSourceEntry,
  source: number,
) {
  const built = buildSourceUnderstanding(document);
  const selected = new Set(entry.selectedSegments.map((s) => s.id));
  const titles = built.overview.sections.map((section, i) =>
    section.segmentIds.every((id) => selected.has(id)) ? section.title : "Section " + (i + 1),
  );
  const candidates: Candidate[] = [];
  for (const [ordinal, passage] of built.passages.entries()) {
    const parts = built.parts[ordinal]!.filter((p) => selected.has(p.id));
    if (!parts.length) continue;
    const places = parts.flatMap((p) => (p.at === undefined ? [] : [p.at]));
    candidates.push({
      source,
      ordinal,
      parts,
      sectionIndex: passage.sectionIndex,
      section: titles[passage.sectionIndex]!,
      origin: parts.every((p) => p.origin === parts[0]!.origin) ? parts[0]!.origin : "mixed",
      ...(places.length
        ? {
            location: {
              unit: units[document.format],
              from: Math.min(...places),
              to: Math.max(...places),
            },
          }
        : {}),
      text: parts.map((p) => p.text).join("\n"),
      references: parts.map((p) => ({ documentId: document.id, segmentId: p.id })),
    });
  }
  const gaps: string[] = [];
  if (built.readiness.state === "needs-check") {
    const positions = new Set(candidates.flatMap((c) => c.parts.map((p) => p.at)));
    for (const reason of built.readiness.reasons) {
      if (reason.severity !== "gap") continue;
      if (!reason.location) {
        gaps.push(reason.message);
        continue;
      }
      const { unit, numbers } = reason.location;
      const relevant = numbers.filter(
        (n) => entry.selectionScope === "document" || positions.has(n),
      );
      if (relevant.length)
        gaps.push(unit + (relevant.length > 1 ? "s " : " ") + relevant.join(", "));
    }
  }
  return { candidates, gaps };
}

// Visit both ends and then bisect the remaining ranges so short budgets span the course.
function spread<T>(values: T[]): T[] {
  if (values.length < 3) return values;
  const result = [values[0]!, values[values.length - 1]!];
  const ranges: [number, number][] = [[1, values.length - 2]];
  for (const [start, end] of ranges) {
    const mid = Math.floor((start + end) / 2);
    result.push(values[mid]!);
    if (start < mid) ranges.push([start, mid - 1]);
    if (end > mid) ranges.push([mid + 1, end]);
  }
  return result;
}

function groupBy<T>(items: T[], key: (item: T) => number) {
  const groups = new Map<number, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k) ?? [];
    group.push(item);
    groups.set(k, group);
  }
  return groups;
}

function sectionOrder(candidates: Candidate[], scores: Map<number, number>) {
  const sections = groupBy(candidates, (p) => p.sectionIndex);
  const order = spread([...sections.values()]);
  const compare = (a: Candidate, b: Candidate) =>
    (scores.get(a.ordinal) ?? 0) - (scores.get(b.ordinal) ?? 0);
  const rounds: Candidate[][] = [];
  for (const group of order) {
    spread(group)
      .sort(compare)
      .forEach((p, i) => (rounds[i] ??= []).push(p));
  }
  return rounds.flatMap((round) => round.sort(compare));
}

export interface Coverage {
  documentId: string;
  selected: number;
  covered: number;
}

export interface PackOptions {
  budget?: number;
  query?: string;
  focus?: boolean;
  required?: readonly SourceReference[];
  slices?: SlideOutlineSlide["passageSlices"];
  maxWireBytes?: number;
  onCoverage?: (coverage: Coverage[]) => void;
}

function prefix(original: Candidate, limit: number): Candidate | undefined {
  if (original.text.length <= limit) return original;
  const parts: Part[] = [];
  let remaining = limit;
  for (const part of original.parts) {
    if (remaining <= 0) break;
    const text = part.text.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, "");
    if (text) parts.push({ ...part, text });
    remaining -= text.length + 1;
  }
  if (!parts.length) return;
  return withParts(original, parts);
}

function withParts(original: Candidate, parts: Part[]): Candidate {
  const places = parts.flatMap((p) => (p.at === undefined ? [] : [p.at]));
  return {
    ...original,
    parts,
    location:
      original.location && places.length
        ? { ...original.location, from: Math.min(...places), to: Math.max(...places) }
        : undefined,
    origin: parts.every((p) => p.origin === parts[0]!.origin) ? parts[0]!.origin : "mixed",
    references: parts.map((part) => ({
      documentId: original.references[0]!.documentId,
      segmentId: part.id,
    })),
    text: parts.map((p) => p.text).join("\n"),
  };
}

// A smaller window on reopen must leave room for the later cited lines, too.
function fitCitation(passage: Candidate, budget: number) {
  if (passage.text.length <= budget) return passage;
  const parts = passage.parts.map((p) => ({ ...p }));
  let remaining = budget - (parts.length - 1);
  for (const [i, part] of [...parts].sort((a, b) => a.text.length - b.text.length).entries()) {
    const share = Math.floor(remaining / (parts.length - i));
    if (share <= 0) return prefix(passage, budget);
    part.text = part.text.slice(0, share).replace(/[\uD800-\uDBFF]$/, "");
    if (!part.text) return prefix(passage, budget);
    remaining -= part.text.length;
  }
  return withParts(passage, parts);
}

export function packPassages(
  candidates: Candidate[][],
  scores: Map<string, Map<number, number>>,
  budget: number,
  { required = [], slices = [], maxWireBytes = Infinity, onCoverage, focus = true }: PackOptions,
) {
  const selected = new Map<Candidate, Candidate>();
  let bytes = maxWireBytes;
  const key = (ref: SourceReference) =>
    ref.documentId.toLowerCase() + ":" + ref.segmentId?.toLowerCase();
  const pinned = new Set(required.map(key));
  function wireCost(p: Candidate) {
    return maxWireBytes === Infinity
      ? 0
      : Buffer.byteLength(JSON.stringify(JSON.stringify(describePassage(p)))) + 32;
  }
  function take(p: Candidate, original = p) {
    const cost = wireCost(p);
    if (p.text.length > budget || cost > bytes) return false;
    selected.set(original, p);
    budget -= p.text.length;
    bytes -= cost;
    return true;
  }
  if (pinned.size) {
    const reserved = new Map<Candidate, Candidate>();
    const needed = new Set(pinned);
    // Older outlines have only segment IDs. Replay the first round to recover clipped prefixes.
    const replay = slices.length ? [] : packPassages(candidates, scores, budget, {});
    for (const [i, group] of candidates.entries()) {
      const id = group[0]!.references[0]!.documentId.toLowerCase();
      const lengths = new Map(
        slices.filter((s) => s.documentId.toLowerCase() === id).map((s) => [s.ordinal, s.length]),
      );
      const previous = new Map(replay[i]?.map((p) => [p.ordinal, p]));
      for (const original of group) {
        if (!original.references.some((ref) => pinned.has(key(ref)))) continue;
        const length = lengths.get(original.ordinal);
        if (lengths.size && length === undefined) continue;
        const passage =
          length === undefined
            ? (previous.get(original.ordinal) ?? original)
            : prefix(original, length);
        if (!passage) continue;
        const parts = passage.parts.filter((_, i) =>
          (length === undefined ? needed : pinned).has(key(passage.references[i]!)),
        );
        if (!parts.length) continue;
        const cited = withParts(passage, parts);
        reserved.set(original, cited);
        for (const ref of cited.references) needed.delete(key(ref));
      }
    }
    const ordered = [...reserved].sort((a, b) => a[1].text.length - b[1].text.length);
    for (const [i, [original, cited]] of ordered.entries()) {
      const share = Math.floor(budget / (ordered.length - i));
      const clipped = fitCitation(cited, share);
      if (clipped) take(clipped, original);
    }
  }
  const queues = candidates.map((group) => {
    const id = group[0]!.references[0]!.documentId.toLowerCase();
    const spent = group.reduce((sum, p) => sum + (selected.get(p)?.text.length ?? 0), 0);
    const remaining = pinned.size
      ? group.filter((p) => !p.references.some((ref) => pinned.has(key(ref))))
      : group;
    return { id, spent, next: 0, items: sectionOrder(remaining, scores.get(id) ?? new Map()) };
  });
  if (focus && scores.size && !required.length) {
    // FTS5 scores are negative. Keep sources with a peak at least half as strong as the best scoped hit. Ties and zero hits keep the even split.
    const peaks = queues.map((q) =>
      q.items.reduce((best, p) => Math.max(best, -(scores.get(q.id)?.get(p.ordinal) ?? 0)), 0),
    );
    const cutoff = Math.max(...peaks) / 2;
    queues.forEach((q, i) => {
      if (peaks[i]! < cutoff) q.items = [];
    });
  }
  // With a small local window even one full passage per source may not fit.
  // Share that first round before allocating any second passage.
  const first = queues
    .filter((q) => !q.spent && q.items.length)
    .sort((a, b) => a.items[0]!.text.length - b.items[0]!.text.length);
  if (
    budget > 0 &&
    (first.reduce((sum, q) => sum + q.items[0]!.text.length, 0) > budget ||
      first.reduce((sum, q) => sum + wireCost(q.items[0]!), 0) > bytes)
  ) {
    for (const [i, q] of first.entries()) {
      const limit = Math.floor(budget / (first.length - i));
      const original = q.items[q.next++]!;
      if (!limit) continue;
      const maxBytes = Math.floor(bytes / (first.length - i));
      let clipped = prefix(original, limit);
      // Account for escaping and multibyte characters in the single-dispatch pilot.
      if (clipped && wireCost(clipped) > maxBytes) {
        let lo = 0,
          hi = clipped.text.length;
        while (lo + 1 < hi) {
          const mid = Math.floor((lo + hi) / 2);
          const trial = prefix(original, mid);
          if (trial && wireCost(trial) <= maxBytes) lo = mid;
          else hi = mid;
        }
        clipped = prefix(original, lo);
      }
      if (!clipped) continue;
      if (take(clipped, original)) q.spent += clipped.text.length;
    }
  }
  // Charge the least-served source first. An exhausted source releases its share immediately.
  while (budget > 0 && bytes > 0) {
    let next: (typeof queues)[number] | undefined;
    for (const q of queues) {
      if (q.next < q.items.length && (!next || q.spent < next.spent)) next = q;
    }
    if (!next) break;
    const passage = next.items[next.next++]!;
    if (take(passage)) next.spent += passage.text.length;
  }
  const packed = candidates.map((group) => group.flatMap((p) => selected.get(p) ?? []));
  const count = (group: Candidate[]) => new Set(group.map((p) => p.sectionIndex)).size;
  onCoverage?.(
    packed.map((group, i) => ({
      documentId: queues[i]!.id,
      selected: count(candidates[i]!),
      covered: count(group),
    })),
  );
  return packed;
}

export function questionTargets(passages: EvidencePassage[], count: number) {
  const sources = [...groupBy(passages, (p) => p.source).keys()];
  return sources.map((source, index) => ({
    source,
    questions: Math.floor(count / sources.length) + Number(index < count % sources.length),
  }));
}

export function missedSources(passages: EvidencePassage[], count: number, refs: SourceReference[]) {
  const ids = new Set(refs.map((r) => r.documentId.toLowerCase()));
  const targets = questionTargets(passages, count);
  if (targets.length > count) return [];
  return targets
    .filter(
      ({ source }) =>
        !ids.has(
          passages.find((p) => p.source === source)!.references[0]!.documentId.toLowerCase(),
        ),
    )
    .map((t) => t.source);
}

export function interleavePassages(passages: EvidencePassage[]) {
  const result: EvidencePassage[][] = [];
  for (const group of groupBy(passages, (p) => p.source).values()) {
    const sections = groupBy(group, (p) => p.sectionIndex);
    const rounds: EvidencePassage[][] = [];
    for (const section of spread([...sections.values()])) {
      section.forEach((p, i) => (rounds[i] ??= []).push(p));
    }
    rounds.flat().forEach((p, i) => (result[i] ??= []).push(p));
  }
  return result.flat();
}
