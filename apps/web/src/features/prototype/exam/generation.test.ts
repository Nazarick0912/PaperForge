// @vitest-environment node

import { it, expect } from "vitest";
import { examBank, seedSources, sectionsForUpload } from "../data";
import { suggestedPlan } from "./templates";
import { templates, defaults, type Template } from "./defaults";
import { outstanding, paperMarks, questionMarks } from "../store";
import {
  suggestForSection,
  rewrite,
  evenOut,
  generateExam,
  planExam,
  preset,
  sumPlan,
  type PlanRow,
} from "./generation";
import { overlaps } from "./bank";
import type { Source } from "../types";

const past = seedSources.find((s) => s.kind === "Past paper")!;
const upload: Source = {
  ...past,
  ...sectionsForUpload("general", "Media ethics"),
  title: "Media ethics",
  id: "unknown",
  kind: "Reading",
  subject: "general",
};
const all = [...seedSources, upload];
const presets = ["Short answers + long questions", "Problem solving", "Match past paper"];
function verify(
  sources: Source[],
  rows: PlanRow[],
  balance: "Balanced" | "More easy" | "More hard" = "Balanced",
) {
  const planned = planExam(sources, rows, balance);
  expect(planned, sources.map((s) => s.title).join(", ") + ": " + sumPlan(rows)).toBeDefined();
  const doc = generateExam({
    sources,
    rows,
    balance,
    title: "Final examination",
    courseCode: sources[0]!.courseCode,
    targetMarks: sumPlan(rows),
    durationMinutes: 120,
    past,
  });
  expect(paperMarks(doc)).toBe(sumPlan(rows));
  const questions = doc.sections.flatMap((s) => s.questions);
  expect(questions.map(questionMarks)).toEqual(
    rows.flatMap((r) => Array.from({ length: r.count }, (_, i) => r.each + Number(i < r.extra))),
  );
  for (const [i, q] of questions.entries()) {
    const ratio = questionMarks(q) / questionMarks(planned![i]!);
    expect(ratio).toBeGreaterThanOrEqual(0.6);
    expect(ratio).toBeLessThanOrEqual(1.5);
    expect(q).not.toHaveProperty("variants");
    for (const c of q.citations) {
      const src = sources.find((s) => s.id === c.sourceId)!;
      const section = src.sections.find((s) => s.page === c.page && s.excerpt === c.snippet);
      expect(section).toBeDefined();
      if (src.subject === "general") expect(q.stem).toContain(src.title);
    }
    for (const earlier of questions.slice(0, i))
      expect(overlaps(earlier, q), earlier.stem + " / " + q.stem).toBe(false);
    const original = planned![i]!;
    for (const [j, p] of (q.parts.length ? q.parts : [q]).entries()) {
      const natural = original.parts[j] ?? original;
      expect(p.marks / natural.marks).toBeGreaterThanOrEqual(0.6);
      expect(p.marks / natural.marks).toBeLessThanOrEqual(1.5);
      expect(p.answerLines).toBe(Math.max(3, Math.round(1.2 * p.marks)));
      expect(p.marking.every((m) => m.marks >= 1 && m.marks <= 3)).toBe(true);
      expect(p.marking.reduce((sum, m) => sum + m.marks, 0)).toBe(p.marks);
      if (p.stem.startsWith("Assess this claim")) {
        expect(p.marking[0]!.marks).toBe(1);
        expect(p.marking).toHaveLength(3);
      }
    }
  }
  return doc;
}
it.each(all)("plans non-repeating papers for $id", (source) => {
  for (const name of presets)
    for (const balance of ["Balanced", "More easy", "More hard"] as const)
      verify([source], preset(name, past), balance);
});
it.each(all)("includes challenging tasks in a harder paper from $id", (source) => {
  const rows = preset("Short answers + long questions");
  const hard = planExam([source], rows, "More hard")!;
  expect(hard.some((q) => q.difficulty === "Hard")).toBe(true);
});
it("uses real multi-part cases for extended tasks", () => {
  for (const pair of [
    ["graphs", "trees"],
    ["eigen", "maps"],
    ["membrane", "lab"],
    ["elasticity", "market"],
  ]) {
    verify(
      all.filter((s) => pair.includes(s.id)),
      evenOut(preset("Short answers + long questions"), 100),
    );
    const doc = verify(
      all.filter((s) => pair.includes(s.id)),
      [{ kind: "structured", title: "Problems", count: 5, each: 20, extra: 0 }],
    );
    for (const q of doc.sections[0]!.questions) expect(q.parts.length).toBeGreaterThanOrEqual(3);
  }
});
it("stops before spending a source twice or inflating a single question", () => {
  for (const row of [
    { count: 200, each: 5 },
    { count: 1, each: 100 },
  ])
    expect(
      planExam([upload], [{ kind: "structured", title: "A", extra: 0, ...row }], "Balanced"),
    ).toBeUndefined();
});
it("recognises an easier variant and lightly rephrased criteria even with a different stem", () => {
  const item = examBank("algorithms")[0]!;
  const variant = structuredClone(item.variants.easier);
  variant.stem = "List the neighbours of vertex C with weights.";
  variant.marking.forEach((m) => {
    m.text = "Correctly " + m.text;
  });
  expect(overlaps(item, variant)).toBe(true);
});
it("awards one mark for a verdict and separates each step of its justification", () => {
  const doc = verify([seedSources[0]!], preset("Short answers + long questions"));
  const claim = doc.sections[0]!.questions.find((q) => q.stem.startsWith("Assess this claim"));
  expect(claim?.marking.map((p) => p.marks)).toEqual([1, 2, 2]);
});

it("suggests the usual marks and number of parts, ignoring an outlier", () => {
  const source = seedSources.find((s) => s.id === "graphs")!;
  const doc = verify([source], preset("Short answers + long questions"));
  const [a, b] = doc.sections;
  for (const [section, other] of [
    [a!, b!],
    [b!, a!],
  ] as const) {
    const used = [other.questions[0]!, ...section.questions.slice(0, 3)];
    const next = suggestForSection([source], used, used)!;
    expect(questionMarks(next)).toBe(questionMarks(section.questions[0]!));
    expect(!!next.parts.length).toBe(!!section.questions[0]!.parts.length);
    expect(used.some((q) => overlaps(next, q))).toBe(false);
  }
});
it("protects changes to exam parts, givens, marking criteria and allocations", () => {
  const graph = seedSources.find((s) => s.id === "graphs")!;
  const original = examBank("algorithms")[0]!;
  for (const field of ["stem", "part", "marking", "allocation", "figure"]) {
    const q = structuredClone(original);
    if (field === "stem") q.stem = "Revised costs";
    if (field === "part") q.parts[0]!.stem = "Calculate another cost.";
    if (field === "marking") q.parts[0]!.marking[0]!.text = "Adjusted method";
    if (field === "allocation") q.parts[0]!.marks++;
    if (field === "figure") q.figureId = "repair-costs";
    const ask = (hint: string) => rewrite(q, "Reword more clearly", hint, [graph], [q]);
    expect(ask("")).toBe(q);
    expect(ask("shorter")).toBe(q);
    expect(ask("show working").parts[0]!.stem).toContain(q.parts[0]!.stem);
    const added = ask("Add a part about cycles");
    expect(added.parts.slice(0, -1)).toEqual(q.parts);
    expect(added.parts).toHaveLength(q.parts.length + 1);
  }
});

for (const template of Object.keys(templates) as Template[]) {
  it("generates " + template + " for every source without repetition", () => {
    for (const source of all.filter((s) => s.kind !== "Past paper")) {
      const sources = [source],
        rows = suggestedPlan(sources, "Balanced", template);
      const cover = defaults(template, source.courseCode);
      const doc = generateExam({
        sources,
        rows,
        cover,
        balance: "Balanced",
        title: template,
        courseCode: source.courseCode,
        durationMinutes: cover.durationMinutes,
        targetMarks: sumPlan(rows),
      });
      const questions = doc.sections.flatMap((s) => s.questions);
      expect(outstanding(doc), source.id).toEqual([]);
      expect(new Set(questions.map((q) => q.stem)).size, source.id).toBe(questions.length);
      expect(questions.some((q) => q.objective)).toBe(template !== "Final examination");
      expect(questions.some((q) => !q.objective)).toBe(template !== "Objective test");
      if (template === "Final examination") expect(paperMarks(doc), source.id).toBe(100);
    }
  });
}
