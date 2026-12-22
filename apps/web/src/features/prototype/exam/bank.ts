import { leaves } from "./tree";
import { questionMarks } from "../store";
import { cites, matches } from "../data/intent";
import { rowKey, examBank, generalTemplates, type QuestionTemplate } from "../data";
import type { Difficulty, ExamQuestion, Source } from "../types";
import { claims } from "./claims";
import { combine, distance, fits } from "./marks";

type Item = QuestionTemplate<ExamQuestion>;
type Candidate = { q: Item; source: Source; section: Source["sections"][number] };
export function pool(source: Source): Candidate[] {
  if (source.subject === "general") {
    const sections = source.sections.filter((s) => s.heading !== "Instructions");
    if (!sections.length) return [];
    // Each task has its own purpose, even when two tasks cite the same section.
    return generalTemplates(sections[0]!.heading, source.title).exam.map((q, i) => {
      const section = sections[i % sections.length]!;
      return { q, source, section };
    });
  }
  return [...examBank(source.subject), ...claims(source.subject)].flatMap((q) => {
    const section = source.sections.find((s) => cites(s, q, q.citations[0]));
    return section ? [{ q, section, source }] : [];
  });
}

// Different numbers and different wording can still assess the same work.
// Group those cases explicitly, including the written quiz prompts.
const related = [
  ["a1", "a9"],
  ["a7", "a8"],
  ["a4", "claim-aq9"],
  ["a5", "claim-aq8"],
  ["b5", "b10"],
  ["b6", "b11"],
  ["b7", "b12"],
  ["b8", "claim-bq9"],
  ["membrane-pore", "claim-bq7"],
  ["m6", "m10"],
  ["m4", "m12"],
  ["m5", "m11"],
];
function family(id: string) {
  return related.find((row) => row.includes(id))?.[0] ?? id;
}
export function families(origin?: string) {
  return origin?.split("+").map((key) => family(rowKey(key)!)) ?? [];
}
function normalize(value: string) {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
function points(q: ExamQuestion) {
  return leaves(q)
    .flatMap((p) => p.marking.map((m) => normalize(m.text)))
    .filter((t) => t !== "true" && t !== "false");
}
function similar(a: string, b: string) {
  const left = new Set(a.split(" ")),
    right = new Set(b.split(" "));
  return [...left].filter((t) => right.has(t)).length >= 0.8 * Math.max(left.size, right.size);
}
export function overlaps(a: ExamQuestion, b: ExamQuestion) {
  if (a.origin && b.origin)
    return families(a.origin).some((key) => families(b.origin).includes(key));
  if (normalize(a.stem) === normalize(b.stem)) return true;
  const x = points(a),
    y = points(b);
  const shared = x.filter(
    (t) => y.includes(t) || (a.topic === b.topic && y.some((u) => similar(t, u))),
  ).length;
  if (shared >= 2 && shared >= Math.min(x.length, y.length) / 2) return true;
  return a.topic === b.topic && similar(normalize(a.stem), normalize(b.stem));
}
export function shortForm(q: Item, alternate = false): ExamQuestion {
  const first = q.parts[0]!;
  return {
    ...q.variants.easier,
    origin: q.id + (alternate ? "-g" : "-s"),
    stem: (alternate ? q.variants.reworded.stem : q.stem) + " " + first.stem,
  };
}
function versions(q: Item) {
  return q.parts.length ? [q, shortForm(q), q.variants.harder] : [q];
}
function cite({ source, section }: Candidate, v: ExamQuestion): ExamQuestion {
  return {
    ...v,
    citations: [{ sourceId: source.id, page: section.page, snippet: section.excerpt }],
  };
}
function available(candidates: Candidate[], used: ExamQuestion[]) {
  return candidates.filter(
    ({ q }) => !used.some((u) => overlaps(q, u) || (q.figureId && q.figureId === u.figureId)),
  );
}

type Slot = { marks: number; level: Difficulty; parts?: number };
type Choice = { item: ExamQuestion; ids: string[]; score: number };
function choose(
  candidates: Candidate[],
  source: Source,
  slot: Slot,
  topics: Set<string>,
  hint: string,
  hasClaim: boolean,
) {
  const { marks, level } = slot;
  const options: Choice[] = [];
  const shapePenalty = (v: ExamQuestion) =>
    slot.parts === undefined
      ? 0
      : Number(!!slot.parts !== !!v.parts.length) * 100 +
        Math.abs(slot.parts - v.parts.length) * 30;
  const words = hint.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  for (const c of candidates) {
    const q = c.q;
    const score =
      Number(c.source === source) * 20 -
      Number(hasClaim && q.origin?.startsWith("claim-")) * 6 +
      Number(!topics.has(q.topic)) * 3 +
      Number(words.some((w) => (q.topic + " " + q.stem).toLowerCase().includes(w))) * 30;
    for (const v of versions(q)) {
      if (!fits(v, marks)) continue;
      const preference =
        Number(v.difficulty === level) * (level === "Hard" ? 7 : 2) +
        Number(v === q) +
        Number(!v.parts.length && marks <= 6) * 3;
      options.push({
        item: cite(c, v),
        ids: [family(q.id)],
        score: score + preference - distance(v, marks) - shapePenalty(v),
      });
    }
    // Two independent cases share the question number. Only the first may need a figure.
    if (marks < 16 || marks > 36 || !q.parts.length) continue;
    for (const second of candidates) {
      if (
        second.source.subject !== source.subject ||
        c.source.subject !== source.subject ||
        second.q.figureId ||
        !second.q.parts.length ||
        family(q.id) === family(second.q.id) ||
        overlaps(q, second.q)
      )
        continue;
      const pair = combine(cite(c, q), cite(second, second.q));
      if (!fits(pair, marks)) continue;
      const affinity =
        Number(c.source === second.source) * 3 + Number(q.topic === second.q.topic) * 2;
      options.push({
        item: pair,
        ids: [family(q.id), family(second.q.id)],
        score: score + affinity - distance(pair, marks) - 4 - shapePenalty(pair),
      });
    }
  }
  return options.sort((a, b) => b.score - a.score)[0];
}

export function planQuestions(
  sources: Source[],
  slots: Slot[],
  used: ExamQuestion[] = [],
  hint = "",
) {
  if (!sources.length) return;
  let candidates = available(sources.flatMap(pool), used);
  if (slots.length > new Set(candidates.map((c) => family(c.q.id))).size) return;
  const topics = new Set(used.map((q) => q.topic));
  const result: ExamQuestion[] = [];
  // Reserve extended problems before drawing short questions from the same pool.
  const order = slots
    .map((slot, index) => ({ slot, index }))
    .sort((a, b) => b.slot.marks - a.slot.marks);
  for (const { slot, index } of order) {
    const best = choose(
      candidates,
      sources[index % sources.length]!,
      slot,
      topics,
      hint,
      result.some((q) => q.origin?.startsWith("claim-")),
    );
    if (!best) return;
    result[index] = best.item;
    topics.add(best.item.topic);
    candidates = candidates.filter(
      ({ q }) =>
        !best.ids.includes(family(q.id)) && (!q.figureId || q.figureId !== best.item.figureId),
    );
  }
  return result;
}

export function replacement(
  original: ExamQuestion,
  sources: Source[],
  used: ExamQuestion[],
  previous: ReadonlySet<string>,
  topic = "",
  anotherTopic = false,
) {
  const marks = questionMarks(original);
  const subject = sources.find((s) => s.id === original.citations[0]?.sourceId)?.subject;
  const scope = subject && !topic ? sources.filter((s) => s.subject === subject) : sources;
  const blocked = new Set([...previous].flatMap(families));
  const candidates = available(scope.flatMap(pool), [
    original,
    ...used.filter((u) => u.id !== original.id),
  ]);
  const options = candidates.flatMap((c) => {
    const row = c.q;
    if (blocked.has(family(row.id)) || (anotherTopic && row.topic === original.topic)) return [];
    return versions(row).flatMap((v, i) => {
      if (!!original.parts.length !== !!v.parts.length) return [];
      const compact = !original.origin && !original.parts.length && marks > 0 && marks < 3;
      if (!fits(v, marks) && !(compact && v.marks <= 4)) return [];
      const task = [v.stem, ...v.parts.map((p) => p.stem)].join(" ");
      if (!matches(topic, c.section.heading, v.topic, task)) return [];
      return [
        {
          item: cite(c, v),
          score:
            Number(i !== 0) * 100 +
            Number(v.topic !== original.topic) * 20 +
            Math.abs(v.parts.length - original.parts.length) * 5 +
            distance(v, marks),
        },
      ];
    });
  });
  return options.sort((a, b) => a.score - b.score)[0]?.item;
}
