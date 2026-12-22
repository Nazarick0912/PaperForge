import type { ExamQuestion, QuizQuestion, Source } from "../types";
import { pool, generate, rewrite, compatible, type Rewrite } from "../data/quiz-generation";
import { fresh } from "../data/quiz-questions";
import { authoredExam } from "../store/authored";
function asQuiz(q: ExamQuestion): QuizQuestion {
  const { id, origin, difficulty, topic, marks } = q;
  return {
    id,
    origin,
    difficulty,
    topic,
    marks,
    type: "mcq",
    choices: q.objective!.choices,
    correctChoiceId: q.objective!.correctId,
    prompt: q.stem,
    explanation: q.marking.map((m) => m.text).join(" "),
    citation: q.citations[0],
  };
}
export function objective(q: QuizQuestion, marks = q.marks, group?: string): ExamQuestion {
  if (q.type !== "mcq") throw TypeError("Expected a multiple-choice question");
  const { id, origin, difficulty, topic } = q;
  return authoredExam({
    id,
    origin,
    difficulty,
    topic,
    marks,
    group,
    stem: q.prompt,
    parts: [],
    answerLines: 0,
    marking: q.explanation ? [{ id: crypto.randomUUID(), text: q.explanation, marks }] : [],
    citations: q.citation ? [q.citation] : [],
    objective: { choices: q.choices, correctId: q.correctChoiceId },
  });
}
export function objectivePool(sources: Source[], count: number, used: ExamQuestion[] = []) {
  const prior = used.filter((q) => q.objective).map(asQuiz);
  const topics = sources.flatMap((s) => s.sections.map((section) => section.heading));
  const { bank } = pool(sources, topics, "Mixed");
  return generate(
    { bank: bank.filter((q) => prior.every((p) => compatible(q, p))) },
    { mcq: count, trueFalse: 0, fillBlank: 0, shortAnswer: 0 },
    used.map((q) => q.stem),
  ).map((q) => objective(fresh(q), 1));
}
export function rewriteObjective(
  q: ExamQuestion,
  mode: Rewrite,
  sources: Source[],
  used: ExamQuestion[],
  hint: string,
  previous: ReadonlySet<string>,
) {
  if (!q.origin) return q;
  const current = asQuiz(q);
  const next = rewrite(
    current,
    mode,
    sources,
    used.filter((item) => item.objective).map(asQuiz),
    hint,
    previous,
  );
  return next === current || next.type !== "mcq" ? q : objective(next, next.marks, q.group);
}
