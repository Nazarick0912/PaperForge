// @vitest-environment node

import { expect, it } from "vitest";
import {
  examBank,
  findBankItem,
  quizBank,
  rowKey,
  seedDocs,
  seedSources,
  slideBank,
} from "./index";
import { claims } from "../exam/claims";
import { generateExam, preset, rewrite, rewrites } from "../exam/generation";
import { families } from "../exam/bank";
import { questionMarks } from "../store";
import { compatible, generate, pool, defaults, rewrite as revise } from "../quiz/generation";
import { issue } from "../quiz/questions";
import type { ExamQuestion, QuizQuestion } from "../types";

const subjects = [
  "algorithms",
  "linear-algebra",
  "cell-biology",
  "microeconomics",
  "general",
] as const;
const graphs = seedSources.find((s) => s.id === "graphs")!;
function text(q: ExamQuestion) {
  return [q.stem, ...q.parts.map((p) => p.stem)].join(" ");
}
function checkMarks(q: ExamQuestion, total: number) {
  expect(questionMarks(q)).toBe(total);
  for (const p of q.parts.length ? q.parts : [q]) {
    expect(
      p.marking.reduce((n, m) => n + m.marks, 0),
      q.origin,
    ).toBe(p.marks);
    expect(p.marking.every((m) => m.marks > 0 && m.text.trim())).toBe(true);
  }
}

it.each(subjects)(
  "keeps every %s family identifiable after editing and gives it distinct tasks",
  (subject) => {
    for (const row of [...examBank(subject), ...claims(subject)]) {
      const versions = [row, ...Object.values(row.variants)];
      expect(new Set(versions.map(text)).size, row.id).toBe(4);
      expect(new Set(versions.map((q) => q.stem)).size, row.id).toBe(4);
      for (const q of versions) {
        expect(findBankItem({ ...q, id: "copied", stem: "Edited" }), row.id).toBe(row);
        for (const part of [q, ...q.parts]) {
          expect(part.stem, part.id).not.toContain("\n");
          expect(part.stem, part.id).toMatch(/[.?]”?$/);
        }
        checkMarks(q, questionMarks(q));
        expect(text(q)).not.toMatch(
          /begin with the information given|justify each step|give a concise response|show your reasoning/i,
        );
      }
      expect(questionMarks(row.variants.harder)).toBeGreaterThan(questionMarks(row));
      expect(questionMarks(row.variants.easier)).toBeLessThan(questionMarks(row));
    }
    for (const row of quizBank(subject)) {
      const versions = [row, ...Object.values(row.variants)];
      expect(new Set(versions.map((q) => q.prompt)).size, row.id).toBe(4);
      for (const q of versions) {
        expect(findBankItem({ ...q, id: "copy", prompt: "Edited" })).toBe(row);
        expect(issue(q)).toBeUndefined();
        if (q.type === "fillBlank") {
          expect(q.answers[0]).toMatch(/[a-z]/i);
          expect(q.prompt.toLowerCase().split(/\W+/)).not.toContain(q.answers[0]!.toLowerCase());
        }
      }
    }
    for (const row of slideBank(subject))
      for (const slide of [row, ...Object.values(row.variants)])
        expect(findBankItem({ ...slide, id: "copy", title: "Retitled" })).toBe(row);
  },
);

function variety(questions: ExamQuestion[]) {
  const figures = questions.flatMap((q) => (q.figureId ? [q.figureId] : []));
  expect(new Set(figures).size).toBe(figures.length);
}
it.each(seedSources)(
  "produces a varied paper and offers four distinct actions for every default $id question",
  (source) => {
    const paper = generateExam({
      title: "Examination",
      courseCode: source.courseCode,
      durationMinutes: 120,
      targetMarks: 60,
      balance: "Balanced",
      rows: preset("default"),
      sources: [source],
    });
    const questions = paper.sections.flatMap((s) => s.questions);
    variety(questions);
    for (const q of questions) {
      const outcomes = rewrites.map((mode) => rewrite(q, mode, "", [source], questions));
      expect(new Set([q, ...outcomes].map(text)).size, q.origin).toBe(5);
      for (const item of outcomes) {
        expect(item.id).toBe(q.id);
        checkMarks(item, questionMarks(q));
      }
      const different = rewrite(
        { ...q, stem: "My own wording" },
        "Different question",
        "",
        [source],
        questions,
      );
      const occupied = new Set(questions.flatMap((item) => families(item.origin)));
      for (const alternative of [
        different,
        rewrite(q, "Different question", "", [source], questions, new Set([different.origin!])),
      ]) {
        expect(alternative.origin).toBeTruthy();
        expect(!!alternative.parts.length).toBe(!!q.parts.length);
        expect(alternative.citations[0]?.sourceId).toBe(source.id);
        checkMarks(alternative, questionMarks(q));
        variety([...questions, alternative]);
        for (const key of families(alternative.origin)) {
          expect(occupied.has(key), key).toBe(false);
          occupied.add(key);
        }
      }
    }
  },
);

function noLeak(questions: QuizQuestion[]) {
  for (const [i, q] of questions.entries()) {
    expect(q.origin).toBeTruthy();
    expect(q.prompt).not.toContain(q.citation!.snippet);
    for (const other of questions.slice(i + 1)) {
      expect(compatible(q, other), q.id + " + " + other.id).toBe(true);
      for (const [a, b] of [
        [q, other],
        [other, q],
      ] as const)
        if (a.type === "fillBlank") {
          const visible = [
            b.prompt,
            ...(b.type === "mcq" ? b.choices.map((c) => c.text) : []),
          ].join(" ");
          expect(visible.toLowerCase()).not.toMatch(
            new RegExp("\\b" + a.answers[0]!.toLowerCase() + "\\b"),
          );
        }
    }
  }
}
it.each(seedSources)("does not supply competing answer cues in $id quizzes", (source) => {
  for (const level of ["Easy", "Mixed", "Medium", "Hard"] as const)
    for (const topics of [source.topics, ...source.topics.map((t) => [t])]) {
      const items = generate(pool([source], topics, level), defaults);
      noLeak(items);
      if (topics[0] === "Prim’s algorithm") expect(items.length).toBe(3);
    }
});
it("checks the seeded examination figures, answer keys and edits", () => {
  for (const doc of seedDocs) {
    const sources = seedSources.filter((s) => doc.sourceIds.includes(s.id));
    if (doc.kind === "exam") {
      const questions = doc.sections.flatMap((s) => s.questions);
      if (!sources.length) {
        for (const q of questions)
          for (const mode of rewrites) expect(rewrite(q, mode, "", sources, questions)).toBe(q);
        continue;
      }
      variety(questions);
      for (const q of questions) {
        const outcomes = rewrites.map((mode) => rewrite(q, mode, "", sources, questions));
        expect(new Set([q, ...outcomes].map(text)).size, q.id).toBe(5);
        for (const next of outcomes) checkMarks(next, questionMarks(q));
      }
    }
    if (doc.kind === "quiz") {
      noLeak(doc.questions);
      for (const q of doc.questions) {
        const next = revise(
          { ...q, prompt: "Lecturer edit" },
          "different",
          sources,
          doc.questions,
          "",
        );
        expect(
          doc.questions.map((item) => rowKey(item.origin)),
          q.id,
        ).not.toContain(rowKey(next.origin));
        for (const mode of ["harder", "easier", "reworded"] as const) {
          const item = revise(q, mode, sources, doc.questions, "");
          expect(item.prompt, q.id).not.toBe(q.prompt);
          expect(item.marks).toBe(q.marks);
          expect(issue(item)).toBeUndefined();
        }
      }
    }
  }
});

it("interprets a request, updates the key and keeps the lecturer’s words off the paper", () => {
  const q = examBank("algorithms")[0]!;
  const quiz = quizBank("algorithms")[0]!;
  const previous = new Set<string>();
  const ask = (hint: string) => rewrite(q, "Reword more clearly", hint, [graphs], [q], previous);
  const part = ask("Add a part about cycles");
  expect(part.parts).toHaveLength(q.parts.length + 1);
  for (const instruction of [
    "Shorten this on medieval architecture",
    "Remove the last part about ceramics",
  ]) {
    expect(rewrite(part, "Reword more clearly", instruction, [graphs], [part])).toBe(part);
  }
  expect(part.parts.at(-1)?.stem).toMatch(/cycle/i);
  expect(part.parts.at(-1)?.marking.length).toBeGreaterThan(0);
  expect(ask("Remove a part").parts.length).toBeLessThan(q.parts.length);
  expect(ask("Change topic to Prim’s algorithm").topic).toBe("Prim’s algorithm");
  expect(ask("Change the numbers").figureId).not.toBe(q.figureId);
  expect(text(ask("Make it shorter")).length).toBeLessThan(text(q).length);
  expect(ask("Add a part about bipartite graphs")).toBe(q);
  expect(revise(quiz, "reworded", [graphs], [quiz], "Try bipartite graphs")).toBe(quiz);
  for (const hint of [
    "Make it harder",
    "Make it easier",
    "Add a part about cycles",
    "Change the numbers",
    "Make it shorter",
    "Reword this",
    "Show your working",
    "Give an example",
    "Change topic to Prim’s algorithm",
  ]) {
    const next = ask(hint);
    checkMarks(next, questionMarks(q));
    expect(text(next), hint).not.toBe(text(q));
    expect(text(next)).not.toContain(hint);
    const item = revise(quiz, "reworded", [graphs], [quiz], hint);
    expect(item.prompt, hint).not.toBe(quiz.prompt);
    expect(item.prompt).not.toContain(hint);
    expect(issue(item)).toBeUndefined();
  }
});
it("grounds hand-written tasks and declines unrelated requests", () => {
  const q = {
    ...examBank("algorithms")[0]!,
    origin: undefined,
    id: "hand",
    stem: "Compare graph representation methods.",
  };
  const next = rewrite(q, "Make it harder", "", [graphs], [q]);
  expect(next.parts.at(-1)?.stem).toContain("adjacency");
  checkMarks(next, questionMarks(q));
  expect(rewrite(q, "Make it easier", "", [graphs], [q]).parts.length).toBeLessThan(q.parts.length);
  expect(rewrite(q, "Different question", "", [graphs], [q]).origin).toBeTruthy();
  expect(rewrite(q, "Make it harder", "", [], [q])).toBe(q);
});

it("handles an unmarked hand-written item, including a one-mark replacement", () => {
  const q: ExamQuestion = {
    id: "written",
    stem: "How does Prim’s algorithm select an edge?",
    topic: "Prim’s algorithm",
    parts: [],
    marking: [],
    marks: 1,
    answerLines: 2,
    citations: [],
    difficulty: "Easy",
  };
  const other = rewrite(q, "Different question", "", [graphs], [q]);
  expect(other.origin).toBeTruthy();
  checkMarks(other, 1);
  expect(rewrite(q, "Make it harder", "", [graphs], [q])).toBe(q);
  const authored = { ...q, marks: 5 };
  const harder = rewrite(authored, "Make it harder", "", [graphs], [authored]);
  expect(harder.parts[0]?.stem).toBe(q.stem);
  expect(harder.parts[1]?.stem).toContain("Prim");
  expect(questionMarks(harder)).toBe(5);
});
it("keeps a changed network and key together through a following rewrite", () => {
  const paper = seedDocs.find((doc) => doc.kind === "exam" && doc.id === "final")!;
  if (paper.kind !== "exam") throw Error("Expected an exam");
  const all = paper.sections.flatMap((s) => s.questions);
  const q = all[0]!;
  const next = rewrite(q, "Reword more clearly", "Change the numbers", [graphs], all);
  expect(next.figureId).toBe("repair-costs");
  for (const mode of ["Reword more clearly", "Make it easier"] as const) {
    const revised = rewrite(next, mode, "", [graphs], all);
    expect(text(revised)).not.toBe(text(next));
    expect(rewrite(revised, mode, "", [graphs], all)).toBe(revised);
  }
  const subsequent = rewrite(next, "Make it harder", "", [graphs], all);
  expect(subsequent.figureId).toBe(next.figureId);
  expect(subsequent.parts[1]?.marking[1]?.text).toContain("14 entries");
  checkMarks(subsequent, 10);
});
it("applies named headings, leaves unknown topics alone and removes an added part", () => {
  const q = examBank("algorithms")[0]!;
  const part = rewrite(q, "Reword more clearly", "Add a part on shortest paths", [graphs], [q]);
  expect(part.parts.at(-1)?.stem).toContain("tentative distance");
  const trimmed = rewrite(part, "Reword more clearly", "Remove a part", [graphs], [part]);
  expect(trimmed.origin).toBe(q.origin);
  expect(text(trimmed)).toBe(text(q));
  checkMarks(trimmed, questionMarks(q));
  expect(
    rewrite(q, "Reword more clearly", "Change topic to shortest paths", [graphs], [q]).topic,
  ).toBe("Shortest paths");
  const item = quizBank("algorithms")[0]!;
  const extended = revise(item, "reworded", [graphs], [item], "Add a part on cycles");
  expect(
    revise(extended, "reworded", [graphs], [extended], "Remove the last part about ceramics"),
  ).toBe(extended);
  expect(revise(item, "reworded", [graphs], [item], "set to 9999 marks")).toBe(item);
  const removed = revise(extended, "reworded", [graphs], [extended], "Remove a part");
  expect(removed.prompt).not.toContain("(b)");
  expect(removed.prompt).toContain(item.prompt);
  expect(removed.marks).toBe(item.marks);
});
