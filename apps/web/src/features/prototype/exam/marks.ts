import { answerLines } from "../data";
import { questionMarks } from "../store";
import type { ExamPart, ExamQuestion } from "../types";

export const uid = () => crypto.randomUUID();

const verdict = (text: string) => /^(True|False)\.$/.test(text);

function bounds(p: ExamPart) {
  const fixed = Number(verdict(p.marking[0]?.text ?? ""));
  const count = p.marking.length;
  return {
    min: Math.max(count, Math.ceil(p.marks * 0.6)),
    max: Math.min(fixed + 3 * (count - fixed), Math.floor(p.marks * 1.5)),
  };
}
function leaves(q: ExamQuestion) {
  return q.parts.length ? q.parts : [q];
}
function range(q: ExamQuestion) {
  return leaves(q).reduce(
    ({ min, max }, p) => {
      const b = bounds(p);
      return { min: min + b.min, max: max + b.max };
    },
    { min: 0, max: 0 },
  );
}
export function fits(q: ExamQuestion, marks: number) {
  const { min, max } = range(q);
  return min <= marks && marks <= max;
}
// Add each remaining mark where it gives the closest proportional allocation.
function distribute(weights: { marks: number; min: number; max: number }[], total: number) {
  const result = weights.map((w) => w.min);
  let left = total - result.reduce((s, n) => s + n, 0);
  while (left-- > 0) {
    let best = -1;
    let score = Infinity;
    weights.forEach(({ marks, max }, i) => {
      const ratio = (result[i]! + 0.5) / marks;
      if (result[i]! < max && ratio <= score) {
        best = i;
        score = ratio;
      }
    });
    if (best === -1) throw RangeError("Too many marks for the available work.");
    result[best]!++;
  }
  return result;
}
function scalePart(p: ExamPart, marks: number): ExamPart {
  const values = distribute(
    p.marking.map((m) => ({ marks: m.marks, min: 1, max: verdict(m.text) ? 1 : 3 })),
    marks,
  );
  return {
    id: uid(),
    stem: p.stem,
    marks,
    answerLines: answerLines(marks),
    marking: p.marking.map((m, i) => ({ id: uid(), text: m.text, marks: values[i]! })),
  };
}
export function scaleQuestion(q: ExamQuestion, total: number): ExamQuestion {
  if (!fits(q, total)) throw RangeError("Choose a task closer to the planned marks.");
  const { difficulty, topic, figureId, citations } = q;
  const base = {
    origin: q.origin,
    difficulty,
    topic,
    figureId,
    citations: structuredClone(citations),
  };
  if (!q.parts.length) return { ...base, ...scalePart(q, total), parts: [] };
  const marks = distribute(
    q.parts.map((p) => ({ marks: p.marks, ...bounds(p) })),
    total,
  );
  return {
    ...base,
    id: uid(),
    stem: q.stem,
    marking: [],
    answerLines: 0,
    marks: 0,
    parts: q.parts.map((p, i) => scalePart(p, marks[i]!)),
  };
}
export function combine(first: ExamQuestion, second: ExamQuestion): ExamQuestion {
  const parts = leaves(second).map(({ id, marks, answerLines, marking, stem }, i) => ({
    id,
    marks,
    answerLines,
    marking,
    stem: !i && second.parts.length ? second.stem + " " + stem : stem,
  }));
  return {
    ...first,
    origin: [first.origin, second.origin].filter(Boolean).join("+") || undefined,
    parts: [...leaves(first), ...parts],
    difficulty: "Hard",
    citations: [
      ...first.citations,
      ...second.citations.filter(
        (c) => !first.citations.some((a) => a.sourceId === c.sourceId && a.page === c.page),
      ),
    ],
  };
}
export const distance = (q: ExamQuestion, marks: number) => Math.abs(questionMarks(q) - marks);

// A rewrite has a fixed budget, unlike a new slot. Keep every part and group
// related marking criteria when a small allocation cannot pay for each separately.
export function rebalance(q: ExamQuestion, total: number): ExamQuestion | undefined {
  const parts = leaves(q);
  if (total < parts.length) return;
  const divide = (items: { marks: number }[], n: number) =>
    distribute(
      items.map((p) => ({ marks: Math.max(1, p.marks), min: 1, max: n })),
      n,
    );
  const counts = divide(parts, total);
  const revised = parts.map((part, i): ExamPart => {
    const marks = counts[i]!;
    const points = part.marking.slice(0, marks).map((p) => ({ ...p }));
    for (const extra of part.marking.slice(marks))
      points[points.length - 1]!.text += " " + extra.text;
    const fixed = points.length > 1 && verdict(points[0]?.text ?? "");
    const amounts = !points.length
      ? []
      : fixed
        ? [1, ...divide(points.slice(1), marks - 1)]
        : divide(points, marks);
    return {
      id: uid(),
      stem: part.stem,
      marks,
      answerLines: answerLines(marks),
      marking: points.map((p, j) => ({ id: uid(), text: p.text, marks: amounts[j]! })),
    };
  });
  const { origin, id, topic, citations, difficulty, figureId, stem } = q;
  const base = { origin, topic, citations: structuredClone(citations), difficulty, figureId };
  return q.parts.length
    ? { ...base, id, stem, marks: 0, marking: [], answerLines: 0, parts: revised }
    : { ...base, ...revised[0]!, id, parts: [] };
}
