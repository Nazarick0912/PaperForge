import { expect, it } from "vitest";
import { quizBank, seedSources, seedDocs, sectionsForUpload } from "../data";
import { defaults, estimate, generate, pool, rewrite } from "./generation";
import { asType, kinds, issue, fresh } from "./questions";
import { moodle } from "./moodle";
import { score, correct } from "./scoring";

const doc = seedDocs.filter((d) => d.kind === "quiz").find((d) => d.id === "search")!;
const sources = seedSources.filter((s) => doc.sourceIds.includes(s.id));
const questions = doc.questions;
const mcq = questions.find((q) => q.type === "mcq")!;
const blank = questions.find((q) => q.type === "fillBlank")!;
const essay = questions.find((q) => q.type === "shortAnswer")!;
const tf = questions.find((q) => q.type === "trueFalse")!;
it.each([mcq, tf, blank, essay])(
  "preserves $type answers across type changes without restoring an old prompt",
  (q) => {
    let changed = q;
    for (const type of kinds) changed = asType(changed, type);
    const restored = asType({ ...changed, prompt: "Edited" }, q.type);
    expect(restored).toMatchObject({ ...q, prompt: "Edited" });
    expect(restored.otherAnswers).toHaveLength(3);
  },
);
it.each(seedSources)("uses only medium questions when requested for $title", (s) => {
  const items = generate(pool([s], s.topics, "Medium"), defaults);
  expect(items.length).toBeGreaterThan(0);
  expect(items.every((q) => q.difficulty === "Medium")).toBe(true);
});
it.each(seedSources)("creates a complete default quiz from $title", (s) => {
  const items = generate(pool([s], s.topics, "Hard"), defaults).map(fresh);
  for (const type of kinds)
    expect(items.filter((q) => q.type === type)).toHaveLength(defaults[type]);
  expect(new Set(items.map((q) => q.prompt)).size).toBe(10);
  for (const item of items) {
    expect(issue(item)).toBeUndefined();
    expect(item.difficulty).toBe("Hard");
    expect(item.citation?.sourceId).toBe(s.id);
    expect(item.citation?.snippet).toBe(
      s.sections.find((x) => x.page === item.citation?.page)?.excerpt,
    );
  }
});
it("uses the uploaded source and only selected topics", () => {
  const upload = {
    ...sources[0]!,
    id: "upload",
    subject: "general" as const,
    ...sectionsForUpload("general", "Ethics"),
  };
  const items = generate(pool([upload], ["Evidence"], "Mixed"), defaults);
  expect(items.length).toBeGreaterThan(0);
  expect(items.every((q) => q.topic === "Evidence" && q.citation?.sourceId === "upload")).toBe(
    true,
  );
  expect(new Set(items.map((q) => q.prompt)).size).toBe(items.length);
});
it("combines sources, excludes topics and derives time from counts", () => {
  const topics = sources.flatMap((s) => s.topics.slice(0, 3));
  const items = generate(pool(sources, topics, "Easy"), defaults);
  expect(new Set(items.map((q) => q.citation?.sourceId))).toEqual(new Set(doc.sourceIds));
  expect(items.every((q) => topics.includes(q.topic))).toBe(true);
  expect(estimate({ ...defaults, shortAnswer: 0 })).toBe(estimate(defaults) - 6);
});
it.each(["harder", "easier", "different", "reworded"] as const)(
  "rewrites %s without mutating the question",
  (mode) => {
    const prior = structuredClone(mcq);
    const next = rewrite(mcq, mode, sources, questions, "");
    expect(next.prompt).not.toBe(prior.prompt);
    expect(next.marks).toBe(prior.marks);
    expect(issue(next)).toBeUndefined();
    expect(mcq).toEqual(prior);
  },
);
it("excludes every previously proposed family when replacing a membrane transport question", () => {
  const quiz = seedDocs.find((doc) => doc.kind === "quiz" && doc.id === "transport");
  if (quiz?.kind !== "quiz") throw new Error("Expected the membrane transport quiz");
  const source = seedSources.find((source) => source.id === "membrane")!;
  const original = quiz.questions[0]!;
  const bank = quizBank(source.subject).filter(
    (row) => row.type === original.type && row.citation?.sourceId === source.id,
  );
  const other = quiz.questions.slice(1);
  const previous = new Set([original.origin!]);
  let current = original;
  for (const topic of ["Fluid mosaic", "Facilitated diffusion", "Osmosis"]) {
    current = rewrite(current, "different", [source], [current, ...other], "", previous);
    expect(current).toMatchObject({
      id: original.id,
      type: original.type,
      topic,
      marks: original.marks,
      citation: { sourceId: source.id },
    });
    expect(bank.map((row) => row.prompt)).toContain(current.prompt);
    expect(other.map((item) => item.prompt)).not.toContain(current.prompt);
    expect(previous.has(current.origin!)).toBe(false);
    expect(issue(current)).toBeUndefined();
    previous.add(current.origin!);
  }
  expect(rewrite(current, "different", [source], [current, ...other], "", previous)).toBe(current);
});
it("requires checks and explicit self-marking, then weights each question", () => {
  expect(correct(essay, { value: essay.modelAnswer, checked: true })).toBeUndefined();
  expect(correct(tf, { value: String(tf.answer), checked: false })).toBeUndefined();
  const attempts = {
    [tf.id]: { value: String(!tf.answer), checked: true },
    [blank.id]: { value: "  " + blank.answers[0]!.toUpperCase() + " ", checked: true },
    [mcq.id]: { value: mcq.correctChoiceId, checked: true },
    [essay.id]: { value: "My answer", checked: true, self: true },
  };
  expect(score(questions, attempts)).toEqual({
    checked: 4,
    earned: blank.marks + mcq.marks + essay.marks,
  });
  attempts[essay.id]!.self = false;
  expect(score(questions, attempts)).toEqual({ checked: 4, earned: blank.marks + mcq.marks });
});
it("exports literal currency and rich maths as displayed in each Moodle field", () => {
  const value = "Cost \\$5 and $x$ or $$y$$";
  const xml = moodle({
    ...doc,
    questions: [
      {
        ...mcq,
        prompt: value,
        explanation: value,
        choices: mcq.choices.map((c) => ({ ...c, text: value })),
      },
      { ...essay, modelAnswer: value },
    ],
  });
  const tree = new DOMParser().parseFromString(xml, "application/xml");
  for (const selector of ["questiontext", "answer", "generalfeedback", "graderinfo"])
    expect(tree.querySelector(selector + " text")?.textContent).toContain(
      "Cost $5 and \\(x\\) or \\[y\\]",
    );
});
it("parses Moodle XML, retaining escaped fields, grade weights and correct answers", () => {
  const special = 'A < B & "quoted" ]]> & <tag/>';
  const xml = moodle({
    ...doc,
    title: special,
    questions: [
      { ...mcq, prompt: special },
      tf,
      { ...blank, answers: [special, "other"] },
      { ...essay, modelAnswer: special },
    ],
  });
  const tree = new DOMParser().parseFromString(xml, "application/xml");
  expect(tree.querySelector("parsererror")).toBeNull();
  const rows = [...tree.querySelectorAll("quiz > question")];
  expect(rows.map((q) => q.getAttribute("type"))).toEqual([
    "multichoice",
    "truefalse",
    "shortanswer",
    "essay",
  ]);
  expect(rows[0]!.querySelector("questiontext text")?.textContent).toBe(special);
  expect(rows[0]!.querySelector('answer[fraction="100"] text')?.textContent).toBe(
    mcq.choices.find((c) => c.id === mcq.correctChoiceId)?.text,
  );
  expect(rows[1]!.querySelector('answer[fraction="100"] text')?.textContent).toBe(
    String(tf.answer),
  );
  expect(rows[2]!.querySelectorAll('answer[fraction="100"]')).toHaveLength(2);
  expect(rows[2]!.querySelector("usecase")?.textContent).toBe("0");
  expect(rows[3]!.querySelector("graderinfo text")?.textContent).toContain(special);
  expect(rows[3]!.querySelector("defaultgrade")?.textContent).toBe(String(essay.marks));
});

it("never overwrites a revised prompt, answer or marks with a ready rewording", () => {
  const other = mcq.choices.find((c) => c.id !== mcq.correctChoiceId)!;
  for (const edited of [
    { ...mcq, prompt: "Lecturer prompt" },
    { ...mcq, correctChoiceId: other.id },
    { ...mcq, choices: mcq.choices.map((c) => ({ ...c, text: "Revised " + c.text })) },
    { ...mcq, marks: 3 },
    { ...mcq, explanation: "A correction" },
  ]) {
    for (const hint of ["", "shorter"])
      expect(rewrite(edited, "reworded", sources, questions, hint)).toBe(edited);
    for (const action of ["different", "harder", "easier"] as const)
      expect(rewrite(edited, action, sources, questions, "")).not.toBe(edited);
    expect(rewrite(edited, "reworded", sources, questions, "worth 7 marks")).toEqual({
      ...edited,
      marks: 7,
    });
  }
  const duplicated = fresh(mcq);
  expect(rewrite(duplicated, "reworded", sources, [duplicated], "")).not.toBe(duplicated);
});
