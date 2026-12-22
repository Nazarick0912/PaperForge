import { objectivePool, rewriteObjective } from "./objectives";
import { defaults, type CoverDetails } from "./defaults";
import { translate } from "./words";
import { tree, walk, leaves } from "./tree";
import { authoredExam, isEdited } from "../store/authored";
import { newNetwork } from "../data/numbers";
import { rowKey } from "../data";
import { matches, words, type Mode } from "../data/intent";
import { request } from "../ui/instructions";
import { exercise } from "../data/tasks";
import { planQuestions, pool, replacement, shortForm } from "./bank";
import { rebalance, scaleQuestion, uid } from "./marks";
export { scaleQuestion, uid } from "./marks";
import { questionMarks } from "../store";
import type { ExamPaper, ExamPart, ExamQuestion, Source, Difficulty } from "../types";

export type PlanRow = {
  kind: "structured" | "objective";
  title: string;
  count: number;
  each: number;
  extra: number;
};
export type Balance = "Balanced" | "More easy" | "More hard";
export function preset(name: string, past?: Source): PlanRow[] {
  const rows =
    name === "Problem solving"
      ? [[5, 12]]
      : name === "Match past paper"
        ? [
            [past ? 4 : 3, 10],
            [past ? 4 : 2, 15],
          ]
        : [
            [4, 5],
            [4, 10],
          ];
  return rows.map(([count, each], i) => ({
    kind: "structured",
    title: "Section " + String.fromCharCode(65 + i),
    count: count!,
    each: each!,
    extra: 0,
  }));
}
export const rowTotal = (s: PlanRow) => s.count * s.each + s.extra;
export const sumPlan = (rows: PlanRow[]) => rows.reduce((n, r) => n + rowTotal(r), 0);
export const questionCount = (rows: PlanRow[]) => rows.reduce((n, r) => n + r.count, 0);
export function mismatch(actual: number, target: number) {
  const n = Math.abs(target - actual);
  return n ? n + (n === 1 ? " mark" : " marks") + (actual < target ? " short" : " over") : "";
}

// Give every part at least one mark and apportion the remainder by weight.
function allocation(weights: number[], total: number) {
  const sum = weights.reduce((a, b) => a + b, 0);
  const quotas = weights.map(
    (w) => (total - weights.length) * (sum ? w / sum : 1 / weights.length),
  );
  const counts = quotas.map((q) => 1 + Math.floor(q));
  const remainder = total - counts.reduce((a, b) => a + b, 0);
  quotas
    .map((q, i) => ({ i, f: q % 1 }))
    .sort((a, b) => b.f - a.f)
    .slice(0, remainder)
    .forEach(({ i }) => {
      counts[i]!++;
    });
  return counts;
}

export function evenOut(rows: PlanRow[], target: number) {
  // Prefer one mark value per row, staying near the lecturer's original
  // proportions. Keep the least distorted plan for each reachable subtotal.
  if (rows.some((r) => r.count < 1) || target < questionCount(rows)) return rows;
  const total = sumPlan(rows);
  let plans = new Map([[0, { cost: 0, items: [] as PlanRow[] }]]);
  for (const r of rows) {
    const next = new Map<number, { cost: number; items: PlanRow[] }>();
    const ideal = (target * rowTotal(r)) / total;
    for (const [sum, plan] of plans) {
      for (let value = r.count; sum + value <= target; value += r.count) {
        const cost = plan.cost + (value - ideal) ** 2;
        const previous = next.get(sum + value);
        if (!previous || cost < previous.cost)
          next.set(sum + value, {
            cost,
            items: [...plan.items, { ...r, each: value / r.count, extra: 0 }],
          });
      }
    }
    plans = next;
  }
  const exact = plans.get(target);
  if (exact) return exact.items;
  // When section sizes don't divide the target, show explicit exceptions.
  const amounts = allocation(rows.map(rowTotal), target - questionCount(rows) + rows.length);
  return rows.map((r, i) => {
    const marks = amounts[i]! + r.count - 1;
    return { ...r, each: Math.floor(marks / r.count), extra: marks % r.count };
  });
}

export function copyQuestion(q: ExamQuestion) {
  const copy = structuredClone(q);
  for (const { node } of walk(tree(copy))) {
    node.id = uid();
    for (const item of [...node.marking, ...(node.tables ?? [])]) item.id = uid();
  }
  for (const b of copy.scenario ?? []) b.id = uid();
  if (copy.objective)
    for (const c of copy.objective.choices) {
      const id = uid();
      if (copy.objective.correctId === c.id) copy.objective.correctId = id;
      c.id = id;
    }
  return copy;
}

export function suggest(
  sources: Source[],
  used: ExamQuestion[],
  marks: number,
  hint = "",
  parts?: number,
) {
  const next = planQuestions(sources, [{ marks, level: "Medium", parts }], used, hint)?.[0];
  return next && authoredExam(scaleQuestion(next, marks));
}

export function suggestForSection(
  sources: Source[],
  used: ExamQuestion[],
  section: ExamQuestion[],
) {
  function usual(values: number[]) {
    const counts = new Map<number, number>();
    for (const n of values) counts.set(n, (counts.get(n) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  }
  const marks = usual(section.map(questionMarks)) ?? 5;
  const parts = usual(section.filter((q) => questionMarks(q) === marks).map((q) => q.parts.length));
  return suggest(sources, used, marks, "", parts);
}

export const rewrites = [
  "Different question",
  "Make it harder",
  "Make it easier",
  "Reword more clearly",
] as const;
export type Rewrite = (typeof rewrites)[number];
export const modes: Record<Rewrite, Mode> = {
  "Different question": "different",
  "Make it harder": "harder",
  "Make it easier": "easier",
  "Reword more clearly": "reworded",
};

const workingPrompts = {
  adjacency: "Pair each neighbour with its link weight, then show how you counted the degree.",
  trace: "Record the main steps in order and show how they lead to your result.",
  counting: "Show what you counted and how you combined the counts to reach your answer.",
  argument: "Give the evidence for your claim and show how it supports your conclusion.",
  calculation: "Show the intermediate values or expressions you used to reach your result.",
  explanation: "Explain how the relevant facts or evidence lead to your answer.",
};

function workingInstruction(stem: string) {
  if (/adjacency list/i.test(stem) && /degree/i.test(stem)) return workingPrompts.adjacency;
  if (
    /(?:^|[.!?]\s+)trace\b|\b(settlement order|selected edges in order|insertion path|preceding choices)\b|\b(run|apply) [^.]*algorithm|state of [^.]*algorithm/i.test(
      stem,
    )
  )
    return workingPrompts.trace;
  if (/\b(count|how many|number of (?:comparisons|links|edges|ways)|lower bound)\b/i.test(stem))
    return workingPrompts.counting;
  if (
    /\b(prove|justify|counterexample|use a cut|every minimum spanning tree)\b|\btest [^.]*\b(linearity|diagonali[sz]ation)\b/i.test(
      stem,
    )
  )
    return workingPrompts.argument;
  if (
    /\b(calculat\w*|recalculat\w*|comput\w*|deriv\w*|solv\w*|estimate|determin\w*|evaluat\w*|percentages?|equilibrium|measure\w*|eigen\w*|matri(?:x|ces)|distance[s]?|basis|height|break-even|quantity traded|characterise (?:all )?inputs)\b|\b(find|predict|infer) [^.]*\b(price|rate)\b|\bhow much\b/i.test(
      stem,
    )
  )
    return workingPrompts.calculation;
  return workingPrompts.explanation;
}

export function rewrite(
  q: ExamQuestion,
  mode: Rewrite,
  hint: string,
  sources: Source[],
  used: ExamQuestion[],
  previous: ReadonlySet<string> = new Set(),
): ExamQuestion {
  if (
    (!q.origin && !sources.length) ||
    q.scenario?.length ||
    walk(tree(q)).some(({ node }) => node.tables?.length || node.subparts?.length)
  )
    return q;
  if (q.objective) return rewriteObjective(q, modes[mode], sources, used, hint, previous);
  const change = request(modes[mode], hint);
  const wording = change.intent === "reworded" || change.intent === "shorter";
  if ((wording || change.intent === "numbers") && isEdited(q)) return q;
  const proposal = propose(q, change, sources, used, previous);
  const next = proposal !== q && q.group !== undefined ? { ...proposal, group: q.group } : proposal;
  if (next === q || change.intent === "marks") return next;
  const sameTask =
    q.stem === next.stem &&
    q.figureId === next.figureId &&
    q.parts.length === next.parts.length &&
    q.parts.every((p, i) => p.stem === next.parts[i]?.stem);
  if (sameTask) return q;
  if (["working", "add", "example", "remove"].includes(change.intent)) return next;
  return authoredExam(next);
}

function propose(
  q: ExamQuestion,
  { intent, topic, marks: requested }: ReturnType<typeof request>,
  sources: Source[],
  used: ExamQuestion[],
  previous: ReadonlySet<string>,
): ExamQuestion {
  const marks = questionMarks(q);
  if (intent === "marks")
    return requested && requested !== marks ? (rebalance(q, requested) ?? q) : q;
  const context = [q.topic, q.stem, ...q.parts.map((p) => p.stem)].join(" ");
  const selected = sources
    .flatMap(pool)
    .find(
      (c) =>
        c.q.id === rowKey(q.origin) &&
        (!q.citations.length || q.citations[0]?.sourceId === c.source.id),
    );
  const row = selected?.q;
  // A changed network must keep its own instructions and computed marking points.
  if (
    row &&
    q.figureId !== row.figureId &&
    q.origin !== "a1-n" &&
    ["harder", "easier", "shorter", "reworded", "numbers"].includes(intent)
  )
    return q;
  const variant = (next: ExamQuestion) =>
    rebalance({ ...next, id: q.id, citations: q.citations }, marks) ?? q;
  const shorter = () => {
    if (q.parts.length < 2) return q;
    const parts = q.parts.slice(0, -1);
    const origin = q.origin?.replace(/\+task:[^+]+$/, "");
    const first = parts[0]!;
    return variant(
      parts.length === 1
        ? { ...q, ...first, origin, stem: q.stem + " " + first.stem, parts: [] }
        : { ...q, origin, parts },
    );
  };
  const short = q.origin?.endsWith("-s") || q.origin?.endsWith("-g");
  const alternate = q.origin?.endsWith("-r") || q.origin?.endsWith("-g");
  const source = sources.find((s) => s.id === q.citations[0]?.sourceId);
  const scope = source && !topic ? [source] : sources;
  if (intent === "remove") return matches(topic, q.parts.at(-1)?.stem ?? "") ? shorter() : q;
  if (intent === "topic" && !topic) {
    const other = replacement(q, sources, used, previous, "", true);
    return other ? (rebalance({ ...other, id: q.id }, marks) ?? q) : q;
  }
  if (intent === "shorter") {
    if (!matches(topic, context)) return q;
    if (q.parts.length >= 2) return shorter();
    if (row) {
      const choices = row.parts.length
        ? [shortForm(row), shortForm(row, true)]
        : [row, row.variants.reworded];
      const best = choices.sort((a, b) => a.stem.length - b.stem.length)[0]!;
      if (best.stem.length < q.stem.length) return variant(best);
    }
    return q;
  }
  if (intent === "working") {
    if (!matches(topic, context)) return q;
    const part = leaves(q).find((p) => p.stem.trim() && p.marking.length);
    if (!part) return q;
    if (Object.values(workingPrompts).some((prompt) => part.stem.endsWith(prompt))) return q;
    const method = workingInstruction(part.stem);
    const revised = copyQuestion(q);
    const target = revised.parts[q.parts.indexOf(part)] ?? revised;
    target.stem += " " + method;
    target.marking[0]!.text += " Award this point for the method shown in the working.";
    return { ...revised, id: q.id };
  }
  if (intent === "numbers" && row?.id === "a1" && q.parts.length && !topic)
    return newNetwork(q, used) ?? q;
  if (
    intent === "different" ||
    intent === "topic" ||
    (topic &&
      !matches(topic, context) &&
      (intent === "harder" || intent === "easier" || intent === "reworded"))
  ) {
    const next = replacement(q, sources, used, previous, topic);
    if (!next) return q;
    const scaled = rebalance({ ...next, id: q.id }, marks);
    if (!scaled) return q;
    if (intent === "harder" || intent === "easier" || intent === "reworded") {
      const action = rewrites.find((name) => modes[name] === intent)!;
      const candidate = authoredExam(scaled);
      const revised = rewrite(candidate, action, "", sources, used, previous);
      return revised === candidate ? q : revised;
    }
    return scaled;
  }
  if (
    intent === "add" ||
    intent === "example" ||
    (intent === "harder" && (!row || q.origin?.endsWith("-h")))
  ) {
    if (q.parts.length >= 26) return q;
    const task = exercise(scope, topic, context, intent === "example");
    if (
      !task ||
      q.origin?.split("+").includes(task.origin) ||
      (!topic &&
        !row &&
        !q.origin &&
        !words(task.topic + " " + task.stem).some(
          (w) => w.length > 3 && words(context).includes(w),
        ))
    )
      return q;
    const part: ExamPart = {
      id: uid(),
      stem: task.stem,
      marks: 4,
      answerLines: 5,
      marking: [task.method, task.answer].map((text) => ({ id: uid(), marks: 2, text })),
    };
    const first: ExamPart = {
      id: uid(),
      stem: q.stem,
      marks: q.marks,
      marking: q.marking,
      answerLines: q.answerLines,
    };
    const citations = q.citations.some(
      (c) => c.sourceId === task.citation.sourceId && c.page === task.citation.page,
    )
      ? q.citations
      : [...q.citations, task.citation];
    const extended: ExamQuestion = {
      ...q,
      citations,
      origin: [q.origin, task.origin].filter(Boolean).join("+"),
      difficulty: intent === "harder" ? "Hard" : q.difficulty,
      stem: q.parts.length ? q.stem : q.topic || task.topic,
      parts: [...(q.parts.length ? q.parts : [first]), part],
      marks: 0,
      marking: [],
      answerLines: 0,
    };
    if (intent !== "harder" && isEdited(q)) return extended;
    return rebalance(extended, marks) ?? q;
  }
  if (!row) {
    if (intent !== "easier") return q;
    if (q.parts.length >= 2) return shorter();
    const section = exercise(scope, topic, context);
    if (
      !section ||
      !words(section.topic).some((w) => words(context).includes(w)) ||
      q.stem.includes(section.citation.snippet)
    )
      return q;
    return {
      ...q,
      difficulty: "Easy",
      stem: section.citation.snippet + "\n" + q.stem,
      citations: [section.citation],
    };
  }
  if (intent === "reworded") {
    if (q.origin === "a1-n")
      return {
        ...q,
        stem: "Use the undirected rail network shown. Each edge label gives the fare.",
      };
    if (short) return variant(shortForm(row, !alternate));
    const intro = alternate ? row.stem : row.variants.reworded.stem;
    if (q.parts.length)
      return { ...q, stem: intro, origin: alternate ? row.id : row.variants.reworded.origin };
    if (row.parts.length) return { ...q, stem: intro + " " + row.parts[0]!.stem };
    return variant(alternate ? row : row.variants.reworded);
  }
  if (intent === "harder" && q.origin === "a1-n") {
    const extension = row.variants.harder.parts[2]!;
    if (q.parts.length !== 2) return q;
    return variant({ ...q, difficulty: "Hard", parts: [...q.parts, extension] });
  }
  if (intent === "harder") {
    const hard = row.variants.harder;
    return variant(
      short || q.origin?.endsWith("-e")
        ? { ...row, difficulty: "Hard" }
        : { ...hard, stem: hard.stem.replace(/^[^\n]+\n/, "") },
    );
  }
  if (intent === "easier") {
    if (q.origin === "a1-n") {
      const cue = " Follow the lines out of C one at a time, then count both ends of each link.";
      return q.stem.endsWith(cue) ? q : { ...q, stem: q.stem + cue };
    }
    if (q.origin?.endsWith("-e")) return q;
    if (q.origin?.endsWith("-h")) return variant({ ...row, difficulty: "Easy" });
    const easy = row.variants.easier;
    if (marks > 6 && q.parts.length && row.parts.length) {
      const stem = easy.stem.slice(0, -row.parts[0]!.stem.length).trim();
      return { ...q, stem, difficulty: "Easy", origin: easy.origin };
    }
    return variant(easy);
  }
  return q;
}

interface Settings {
  cover?: CoverDetails;
  title: string;
  courseCode: string;
  durationMinutes: number;
  targetMarks: number;
  balance: Balance;
  rows: PlanRow[];
  sources: Source[];
  past?: Source;
}
export function planExam(sources: Source[], rows: PlanRow[], balance: Balance) {
  const levels: Record<Balance, Difficulty[]> = {
    Balanced: ["Easy", "Medium", "Medium", "Hard"],
    "More easy": ["Easy", "Easy", "Medium", "Easy"],
    "More hard": ["Medium", "Hard", "Hard", "Hard"],
  };
  const slots = rows.flatMap((r) =>
    Array.from({ length: r.count }, (_, i) => ({
      marks: r.each + Number(i < r.extra),
      kind: r.kind,
    })),
  );
  const structured = slots.filter((slot) => slot.kind === "structured");
  const written = structured.length
    ? planQuestions(
        sources,
        structured.map(({ marks }, i) => ({ marks, level: levels[balance][i % 4]! })),
      )
    : [];
  if (!written) return;
  const count = slots.length - structured.length;
  const choices = count ? objectivePool(sources, count, written) : [];
  if (choices.length !== count) return;
  let a = 0,
    b = 0;
  return slots.map((slot) => (slot.kind === "structured" ? written[a++]! : choices[b++]!));
}
export function generateExam({
  cover,
  title,
  courseCode,
  durationMinutes,
  targetMarks,
  balance,
  rows,
  sources,
  past,
}: Settings): ExamPaper {
  const details = cover ?? defaults("Final examination", courseCode);
  const now = new Date().toISOString();
  const questions = planExam(sources, rows, balance);
  if (!questions) throw RangeError("There is not enough distinct material for this plan.");
  const instructions = ["Answer ALL questions."];
  if (rows.some((r) => r.kind === "structured"))
    instructions.push(
      sources.every((s) => s.subject === "general")
        ? "Refer to the assigned reading and use specific examples."
        : "Show your working and state any assumptions you make.",
    );
  let index = 0;
  return {
    id: uid(),
    kind: "exam",
    title: title.trim(),
    ...details,
    courseCode,
    durationMinutes,
    targetMarks,
    status: "draft",
    createdAt: now,
    updatedAt: now,
    sourceIds: [...new Set([...sources, ...(past ? [past] : [])].map((s) => s.id))],
    instructions: instructions.map((text) => ({
      text,
      malay: details.format.bilingual ? translate(text) : "",
    })),
    sections: rows.map((r) => ({
      id: uid(),
      title: r.title.trim(),
      kind: r.kind,
      instructions:
        r.kind === "objective"
          ? "Choose the best answer for each question."
          : r.each < 10
            ? "Give concise answers."
            : "Justify your answers with clear reasoning.",
      questions: Array.from({ length: r.count }, (_, i) => {
        const marks = r.each + Number(i < r.extra);
        const q = questions[index++]!;
        if (q.objective)
          return authoredExam({ ...q, marks, marking: q.marking.map((m) => ({ ...m, marks })) });
        return authoredExam(scaleQuestion(q, marks));
      }),
    })),
  };
}
