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
  plans?: Pick<SlideOutlineSlide, "sourceReferences" | "passageSlices">[];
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

// Restore only citations on surviving slides. An older outline identifies a line but
// not its chunk, so prefer the original sampling prefix when it covers that line.
function packCitations(
  candidates: Candidate[][],
  plans: NonNullable<PackOptions["plans"]>,
  budget: number,
) {
  const replay = plans.some((p) => p.sourceReferences.length && !p.passageSlices)
    ? packPassages(candidates, new Map(), budget, {}).map(
        (group) => new Map(group.map((p) => [p.ordinal, p])),
      )
    : [];
  const reserved = new Map<string, Candidate>();
  const preferred = new Set<Candidate>();
  for (const plan of plans) {
    let best: Candidate | undefined;
    for (const [i, group] of candidates.entries()) {
      const id = group[0]!.references[0]!.documentId.toLowerCase();
      const refs = new Set(
        plan.sourceReferences
          .filter((r) => r.documentId.toLowerCase() === id)
          .map((r) => r.segmentId?.toLowerCase()),
      );
      if (!refs.size) continue;
      for (const original of group) {
        const slice = plan.passageSlices?.find(
          (s) => s.documentId.toLowerCase() === id && s.ordinal === original.ordinal,
        );
        if (plan.passageSlices && !slice) continue;
        const passage = slice ? prefix(original, slice.length) : original;
        if (!passage) continue;
        const parts = passage.parts.filter((part) => {
          const key = part.id.toLowerCase();
          return refs.has(undefined) || (slice ? refs.has(key) : refs.delete(key));
        });
        if (!parts.length) continue;
        const prior = replay[i]?.get(original.ordinal);
        const cited =
          !slice &&
          prior &&
          prior.parts.every((part, j) => part.id === parts[j]?.id) &&
          prior.parts.length === parts.length
            ? prior
            : withParts(passage, parts);
        const key = [id, original.ordinal, cited.text.length, ...parts.map((p) => p.id)].join(":");
        const entry = reserved.get(key) ?? cited;
        reserved.set(key, entry);
        if (!best || entry.text.length > best.text.length) best = entry;
      }
    }
    if (best) preferred.add(best);
  }
  const ordered = [...reserved.values()].sort(
    (a, b) => a.source - b.source || a.ordinal - b.ordinal,
  );
  return fitCitations(candidates, ordered, preferred, budget);
}

function fitCitations(
  candidates: Candidate[][],
  ordered: Candidate[],
  preferred: Set<Candidate>,
  budget: number,
) {
  const kept = new Map<Candidate, Part[]>();
  const firstLength = (part: Part) => (part.text.codePointAt(0)! > 0xffff ? 2 : 1);
  // Reserve one full code point per line, starting with each slide's best passage.
  const priority = [...new Set([...preferred, ...ordered])];
  const depth = priority.reduce((max, p) => Math.max(max, p.parts.length), 0);
  for (let i = 0; i < depth && budget > 0; i++) {
    for (const passage of priority) {
      const part = passage.parts[i];
      if (!part) continue;
      const parts = kept.get(passage) ?? [];
      const cost = Number(parts.length > 0) + firstLength(part);
      if (cost > budget) continue;
      budget -= cost;
      parts.push({ ...part });
      kept.set(passage, parts);
    }
  }
  const lines = [...kept.values()].flat().sort((a, b) => a.text.length - b.text.length);
  for (const [i, line] of lines.entries()) {
    const min = firstLength(line);
    const share = min + Math.floor(budget / (lines.length - i));
    line.text = line.text.slice(0, share).replace(/[\uD800-\uDBFF]$/, "");
    budget -= line.text.length - min;
  }
  const packed = groupBy(
    ordered.filter((p) => kept.has(p)).map((p) => withParts(p, kept.get(p)!)),
    (p) => p.source,
  );
  return candidates.map((group) => packed.get(group[0]!.source) ?? []);
}

export function packPassages(
  candidates: Candidate[][],
  scores: Map<string, Map<number, number>>,
  budget: number,
  { plans = [], maxWireBytes = Infinity, onCoverage, focus = true }: PackOptions,
): Candidate[][] {
  if (plans.some((plan) => plan.sourceReferences.length))
    return packCitations(candidates, plans, budget);
  const selected = new Map<Candidate, Candidate>();
  let bytes = maxWireBytes;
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
  const queues = candidates.map((group) => {
    const id = group[0]!.references[0]!.documentId.toLowerCase();
    return { id, spent: 0, next: 0, items: sectionOrder(group, scores.get(id) ?? new Map()) };
  });
  if (focus && scores.size) {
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
    .filter((q) => q.items.length)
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

export function allocateBatchSourceTargets(
  paperTargets: readonly { readonly source: number; readonly questions: number }[],
  batchLeafCounts: readonly number[],
): { source: number; questions: number }[][] {
  const remaining = paperTargets.map((target) => ({ ...target }));
  let cursor = 0;
  return batchLeafCounts.map((leafCount) => {
    const allocated = new Map<number, number>();
    let needed = leafCount;
    let safety = 0;
    while (needed > 0 && remaining.length > 0 && safety < remaining.length * (leafCount + 1)) {
      safety += 1;
      const entry = remaining[cursor % remaining.length]!;
      cursor = (cursor + 1) % remaining.length;
      if (entry.questions <= 0) continue;
      entry.questions -= 1;
      needed -= 1;
      allocated.set(entry.source, (allocated.get(entry.source) ?? 0) + 1);
    }
    return paperTargets
      .map((target) => ({ source: target.source, questions: allocated.get(target.source) ?? 0 }))
      .filter((entry) => entry.questions > 0);
  });
}

export function missedBatchSources(
  passages: readonly EvidencePassage[],
  batchTargets: readonly { readonly source: number; readonly questions: number }[],
  leafCount: number,
  refs: readonly SourceReference[],
): number[] {
  if (batchTargets.length > leafCount) return [];
  const citedDocIds = new Set(refs.map((ref) => ref.documentId.toLowerCase()));
  return batchTargets
    .filter(({ source }) => {
      const firstPassage = passages.find((passage) => passage.source === source);
      const docId = firstPassage?.references[0]?.documentId.toLowerCase();
      return docId !== undefined && !citedDocIds.has(docId);
    })
    .map((target) => target.source);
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
