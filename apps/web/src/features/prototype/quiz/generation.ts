import { isEdited } from "../store/authored";
import { mediumPrompts } from "../data/quizzes";
import { newNumbers } from "../data/numbers";
import { quizBank, generalTemplates, rowKey } from "../data";
import type { QuizQuestion as Question, Difficulty, Source } from "../types";
import { request } from "../ui/instructions";
import { exercise } from "../data/tasks";
import { cites, matches, words, type Mode } from "../data/intent";
import { asType, kinds, fresh, type Kind } from "./questions";
export type Counts = Record<Kind, number>;
export const defaults: Counts = { mcq: 4, trueFalse: 2, fillBlank: 2, shortAnswer: 2 };
export function estimate(c: Counts) {
  return Math.ceil(c.mcq + c.trueFalse / 2 + c.fillBlank + c.shortAnswer * 3);
}
type Level = Difficulty | "Mixed";

function rowsFor(source: Source, section: Source["sections"][number]) {
  return source.subject === "general"
    ? generalTemplates(section.heading, source.title).quiz
    : quizBank(source.subject).filter((q) => cites(section, q, q.citation));
}

// Only use authored items. Copying a passage for a second task can give
// away an earlier answer, even if the passage is phrased as a question.
export function pool(sources: Source[], topics: string[], level: Level) {
  const bank: Question[] = [];
  for (const source of sources)
    for (const section of source.sections) {
      if (!topics.includes(section.heading)) continue;
      for (const { variants, ...base } of rowsFor(source, section)) {
        const q = level === "Hard" ? variants.harder : level === "Easy" ? variants.easier : base;
        const prompt = level === "Medium" && mediumPrompts[base.id];
        bank.push({
          ...q,
          ...(prompt ? { prompt, difficulty: "Medium" as const } : {}),
          topic: section.heading,
          citation: { sourceId: source.id, page: section.page, snippet: section.excerpt },
        });
      }
    }
  return { bank: level === "Medium" ? bank.filter((q) => q.difficulty === "Medium") : bank };
}

function visible(q: Question) {
  return [q.prompt, ...(q.type === "mcq" ? q.choices.map((c) => c.text) : [])].join(" ");
}
function answer(q: Question) {
  switch (q.type) {
    case "mcq":
      return q.choices.find((c) => c.id === q.correctChoiceId)?.text ?? "";
    case "trueFalse":
      return q.answer ? "True" : "False";
    case "fillBlank":
      return q.answers[0] ?? "";
    case "shortAnswer":
      return q.modelAnswer;
  }
}
function reveals(a: Question, b: Question) {
  const key = answer(b);
  if (b.type === "trueFalse" || !/[a-z]{3}/i.test(key)) return false;
  const normal = (s: string) =>
    " " +
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim() +
    " ";
  return normal(visible(a)).includes(normal(key));
}
// Different wording of the same fact can still act as an answer key.
const linked = [
  ["aq4", "aq11"],
  ["aq10", "aq13"],
  ["lq4", "lq13"],
  ["lq8", "lq17"],
  ["bq4", "bq13"],
  ["bq10", "bq11"],
  ["mq2", "mq18"],
  ["mq10", "mq15"],
  ["mq14", "mq16"],
];
export function compatible(a: Question, b: Question) {
  const left = rowKey(a.origin),
    right = rowKey(b.origin);
  if (
    left &&
    right &&
    (left === right || linked.some((pair) => pair.includes(left) && pair.includes(right)))
  )
    return false;
  return a.prompt !== b.prompt && !reveals(a, b) && !reveals(b, a);
}
export function generate(
  candidates: ReturnType<typeof pool>,
  counts: Counts,
  exclude: string[] = [],
) {
  const result: Question[] = [];
  const covered = new Set<string>(),
    sources = new Set<string>();
  for (const type of kinds) {
    const options = candidates.bank.filter((q) => q.type === type && !exclude.includes(q.prompt));
    for (let i = 0; i < counts[type]; i++) {
      const available = options.filter((q) => result.every((other) => compatible(q, other)));
      const q =
        available.find((item) => !sources.has(item.citation!.sourceId)) ??
        available.find((item) => !covered.has(item.topic)) ??
        available[0];
      if (!q) break;
      result.push(q);
      covered.add(q.topic);
      sources.add(q.citation!.sourceId);
    }
  }
  return result;
}

export type Rewrite = Mode;
export function rewrite(
  q: Question,
  mode: Rewrite,
  sources: Source[],
  questions: Question[],
  instruction: string,
  previous: ReadonlySet<string> = new Set(),
): Question {
  const { intent, topic, marks: requested } = request(mode, instruction);
  const wording = intent === "reworded" || intent === "shorter";
  if ((wording || intent === "numbers") && isEdited(q)) return q;
  if (intent === "marks")
    return requested && requested <= 999 && requested !== q.marks ? { ...q, marks: requested } : q;
  const others = questions.filter((other) => other.id !== q.id);
  const safe = (item: Question) => others.every((other) => compatible(other, item));
  const key = rowKey(q.origin);
  const source = sources.find((s) => s.id === q.citation?.sourceId);
  const scope = topic || !source ? sources : sources.filter((s) => s.subject === source.subject);
  const rows = scope.flatMap((s) =>
    s.sections.flatMap((section) =>
      rowsFor(s, section)
        .filter((item) => item.type === q.type)
        .map(({ variants, ...base }) => {
          const citation = { sourceId: s.id, page: section.page, snippet: section.excerpt };
          return { base, variants, citation, heading: section.heading };
        }),
    ),
  );
  const own = rows.find((r) => r.base.id === key && (!source || r.citation.sourceId === source.id));
  const context = q.topic + " " + q.prompt;
  if (intent === "numbers") {
    const changed = !topic && own && newNumbers(q);
    return changed && safe(changed) ? changed : q;
  }
  if (
    intent === "remove" &&
    q.type === "shortAnswer" &&
    q.prompt.startsWith("(a) ") &&
    q.prompt.includes("\n(b) ") &&
    q.modelAnswer.startsWith("(a) ") &&
    matches(topic, q.prompt.split("\n(b) ")[1] ?? "")
  ) {
    const prompt = q.prompt.slice(4).split("\n(b) ")[0]!;
    const modelAnswer = q.modelAnswer.slice(4).split("\n(b) ")[0]!;
    return { ...q, prompt, modelAnswer, explanation: modelAnswer, keywords: [] };
  }
  if (intent === "working") {
    if (
      !matches(topic, context) ||
      !q.explanation ||
      !answer(q) ||
      q.type === "trueFalse" ||
      !/[0-9]/.test(q.prompt + q.explanation)
    )
      return q;
    const prompt =
      q.prompt +
      " Include the calculation that leads to your answer." +
      (q.type === "mcq"
        ? "\n" + q.choices.map((c, i) => String.fromCharCode(65 + i) + ". " + c.text).join("\n")
        : "");
    if (q.prompt.includes("Include the calculation")) return q;
    const next: Question = {
      id: q.id,
      origin: q.origin,
      topic: q.topic,
      marks: q.marks,
      difficulty: q.difficulty,
      citation: q.citation,
      explanation: q.explanation,
      type: "shortAnswer",
      prompt,
      modelAnswer: q.type === "shortAnswer" ? q.modelAnswer : q.explanation + " " + answer(q),
      keywords: q.type === "shortAnswer" ? q.keywords : [answer(q)],
      otherAnswers: asType(q, "shortAnswer").otherAnswers,
    };
    return next;
  }
  if (intent === "add" || intent === "example") {
    const task = exercise(
      source && !topic ? [source] : scope,
      topic,
      context,
      intent === "example",
    );
    if (
      !task ||
      (!topic && !own && !words(task.topic).some((t) => words(context).includes(t))) ||
      !answer(q) ||
      q.prompt.includes(task.stem)
    )
      return q;
    const initial =
      q.type === "mcq"
        ? q.prompt +
          "\n" +
          q.choices.map((c, i) => String.fromCharCode(65 + i) + ". " + c.text).join("\n")
        : q.type === "trueFalse"
          ? "True or false? " + q.prompt
          : q.prompt;
    const next: Question = {
      id: q.id,
      origin: q.origin,
      type: "shortAnswer",
      topic: q.topic,
      marks: q.marks,
      difficulty: q.difficulty,
      citation: q.citation ?? task.citation,
      prompt: "(a) " + initial + "\n(b) " + task.stem,
      explanation: [q.explanation, task.method, task.answer].join(" "),
      modelAnswer: "(a) " + answer(q) + "\n(b) " + task.method + " " + task.answer,
      keywords: [...(q.type === "shortAnswer" ? q.keywords : []), task.topic],
      otherAnswers: asType(q, "shortAnswer").otherAnswers,
    };
    return safe(next) ? next : q;
  }
  const specified = topic && !matches(topic, q.topic, q.prompt, own?.heading ?? "");
  const otherTopic = intent === "topic" || specified;
  const normal = intent === "harder" || intent === "easier" || intent === "reworded";
  const replace = intent === "different" || otherTopic;
  if (wording && !own) return q;
  if (!replace && !normal && intent !== "shorter") return q;
  const blocked = new Set([
    key,
    ...[...previous].map(rowKey),
    ...others.map((item) => rowKey(item.origin)),
  ]);
  const ranked = rows.flatMap(({ base, variants, citation, heading }) => {
    if (
      !replace &&
      own &&
      (base.id !== own.base.id ||
        citation.sourceId !== own.citation.sourceId ||
        citation.page !== own.citation.page)
    )
      return [];
    if (intent === "topic" && !topic && heading === q.topic) return [];
    if ((replace || !own) && blocked.has(base.id)) return [];
    if (!replace && !own && !words(heading).some((t) => words(context).includes(t))) return [];
    if (!matches(topic, base.topic, heading, visible(base))) return [];
    let chosen: Question = normal ? variants[intent] : base;
    if (intent === "shorter") {
      chosen = [base, variants.reworded].sort((a, b) => a.prompt.length - b.prompt.length)[0]!;
      if (chosen.prompt.length >= q.prompt.length) return [];
    }
    if (intent === "reworded" && q.origin === chosen.origin) chosen = base;
    const item = { ...chosen, topic: heading, citation };
    if (item.prompt === q.prompt || !safe(item)) return [];
    const score =
      Number(heading === q.topic) * 10 +
      Number(citation.sourceId === q.citation?.sourceId) * 3 +
      Number(item.difficulty === q.difficulty);
    return [{ item, score }];
  });
  const next = ranked.sort((a, b) => b.score - a.score)[0]?.item;
  if (!next) return q;
  if (wording && !replace) {
    // Harder variants may use a different worked solution from the base prompt.
    const answer =
      q.type === "shortAnswer" && next.type === "shortAnswer"
        ? { modelAnswer: next.modelAnswer, keywords: next.keywords }
        : {};
    return {
      ...q,
      ...answer,
      origin: next.origin,
      prompt: next.prompt,
      explanation: q.explanation ? next.explanation : "",
      difficulty: next.difficulty,
    };
  }
  return { ...fresh(structuredClone(next)), id: q.id, marks: q.marks };
}
