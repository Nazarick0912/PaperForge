// @vitest-environment node

import { describe, it, expect } from "vitest";
import { questionMarks } from "../store/marks";
import katex from "katex";
import { figureTitles } from "../figures";
import type { Citation, ExamQuestion, QuizQuestion, Slide, SubjectId } from "../types";
import {
  seedSources,
  seedDocs,
  examBank,
  quizBank,
  slideBank,
  findBankItem,
  generalTemplates,
  sectionsForUpload,
  recogniseSubject,
} from "./index";

const subjects = ["algorithms", "linear-algebra", "cell-biology", "microeconomics"] as const;
const all = [...subjects, "general"] as const;
const banks = all.map((subject) => ({
  exam: examBank(subject),
  quiz: quizBank(subject),
  slides: slideBank(subject),
}));
function visit(value: unknown, check: (entry: unknown) => void) {
  check(value);
  if (value && typeof value === "object")
    for (const child of Object.values(value)) visit(child, check);
}
function assertUniqueIds(value: unknown) {
  const ids = new Set<string>();
  visit(value, (entry) => {
    if (entry && typeof entry === "object" && "id" in entry) {
      const id = String(entry.id);
      expect(id).toBeTruthy();
      expect(ids.has(id), id).toBe(false);
      ids.add(id);
    }
  });
}
function marks(q: ExamQuestion) {
  let total = 0;
  for (const part of q.parts.length ? q.parts : [q]) {
    expect(part.marks).toBeGreaterThan(0);
    expect(
      part.marking.reduce((sum, m) => sum + m.marks, 0),
      part.stem,
    ).toBe(part.marks);
    expect(part.marking.every((m) => m.text.trim() && m.marks > 0)).toBe(true);
    total += part.marks;
  }
  if (q.parts.length) {
    expect(q.marks).toBe(0);
    expect(q.marking).toEqual([]);
  }
  return total;
}
function checkQuiz(q: QuizQuestion) {
  expect(q.marks).toBeGreaterThan(0);
  switch (q.type) {
    case "mcq":
      expect(q.choices).toHaveLength(4);
      expect(new Set(q.choices.map((c) => c.text.trim().toLowerCase())).size).toBe(4);
      expect(q.choices.filter((c) => c.id === q.correctChoiceId)).toHaveLength(1);
      break;
    case "fillBlank":
      expect(q.answers.length).toBeGreaterThan(0);
      expect(q.prompt.match(/____/g) ?? [], q.prompt).toHaveLength(q.answers.length);
      expect(q.answers.every((a) => a.trim())).toBe(true);
      break;
    case "trueFalse":
      expect(typeof q.answer).toBe("boolean");
      break;
    case "shortAnswer":
      expect(q.modelAnswer.trim()).toBeTruthy();
      expect(q.keywords.length).toBeGreaterThan(0);
  }
}
function resolve(
  item: ExamQuestion | QuizQuestion | Slide,
  subject?: SubjectId,
  sourceIds?: string[],
) {
  const refs = "citations" in item ? item.citations : [item.citation];
  expect(refs.length).toBeGreaterThan(0);
  for (const ref of refs) {
    expect(ref).toBeDefined();
    const { sourceId, snippet, page } = ref as Citation;
    const source = seedSources.find((s) => s.id === sourceId);
    expect(source).toBeDefined();
    if (subject) expect(source?.subject).toBe(subject);
    if (sourceIds) expect(sourceIds).toContain(sourceId);
    expect(snippet.trim()).toBeTruthy();
    expect(source?.sections.find((s) => s.page === page)?.excerpt).toContain(snippet);
  }
}
describe("Academic banks", () => {
  it("keeps identities unique within the library and across template versions", () => {
    assertUniqueIds([seedSources, seedDocs]);
    assertUniqueIds(banks);
  });
  it.each(subjects)("provides complete, cited %s questions and refinements", (subject) => {
    const exams = examBank(subject),
      quizzes = quizBank(subject),
      slides = slideBank(subject);
    expect(exams.length).toBeGreaterThanOrEqual(12);
    const seeded = new Set(
      seedDocs.flatMap((doc) =>
        doc.kind === "exam" ? doc.sections.flatMap((s) => s.questions.map((q) => q.id)) : [],
      ),
    );
    for (const replacement of exams.slice(8, 12)) {
      expect(seeded.has(replacement.id)).toBe(false);
      expect(replacement.parts.length).toBeGreaterThanOrEqual(2);
      expect(replacement.parts.length).toBeLessThanOrEqual(3);
      expect([10, 11, 12]).toContain(marks(replacement));
      expect(Object.keys(replacement.variants).sort()).toEqual(["easier", "harder", "reworded"]);
    }
    expect(slides.length).toBeGreaterThanOrEqual(10);
    for (const type of ["mcq", "trueFalse", "fillBlank", "shortAnswer"]) {
      expect(quizzes.filter((q) => q.type === type).length).toBeGreaterThanOrEqual(
        type === "mcq" ? 6 : 4,
      );
    }
    for (const q of exams) {
      expect(findBankItem(q)).toBe(q);
      for (const item of [q, ...Object.values(q.variants)]) {
        resolve(item, subject);
        marks(item);
        expect(findBankItem(item)).toBe(q);
      }
    }
    for (const q of quizzes) {
      expect(new Set([q, ...Object.values(q.variants)].map((item) => item.prompt)).size).toBe(4);
      for (const item of [q, ...Object.values(q.variants)]) {
        expect(item.type).toBe(q.type);
        expect(item.explanation.trim()).toBeTruthy();
        resolve(item, subject);
        checkQuiz(item);
        expect(findBankItem(item)).toBe(q);
      }
    }
    for (const slide of slides) {
      for (const item of [slide, ...Object.values(slide.variants)]) {
        resolve(item, subject);
        expect(item.notes).toBeTruthy();
        expect(findBankItem(item)).toBe(slide);
      }
    }
  });
  it.each(all)("keeps %s slide refinements readable and complete", (subject) => {
    function body(s: Slide) {
      function lines(points: string[], min: number, max: number) {
        expect(points.length, s.title).toBeGreaterThanOrEqual(min);
        expect(points.length, s.title).toBeLessThanOrEqual(max);
        for (const point of points)
          expect(point.split(/\s+/).length, point).toBeLessThanOrEqual(14);
        return points.join(" ");
      }
      switch (s.layout) {
        case "title":
          return s.subtitle;
        case "callout":
          return s.statement + " " + s.support;
        case "bullets":
          return lines(s.bullets, 3, 5);
        case "diagram":
          return lines(s.points, 2, 4);
        case "two-column":
          return lines(s.left, 2, 4) + " " + lines(s.right, 2, 4);
      }
    }
    for (const s of slideBank(subject)) {
      const { shortened, withExample, simplified } = s.variants;
      expect(body(shortened).length, s.title).toBeLessThan(body(s).length);
      expect(body(withExample), s.title).toContain(body(s));
      expect(body(withExample).length, s.title).toBeGreaterThan(body(s).length);
      expect(body(simplified), s.title).not.toBe(body(s));
      expect(s.notes, s.title).toMatch(/[.?] .+[.?]$/);
    }
  });
  it("keeps the source figures and the new exam cases labelled", () => {
    expect(seedSources).toHaveLength(9);
    expect(seedSources.filter((s) => s.status === "check")).toHaveLength(1);
    const figures = new Set();
    for (const s of seedSources) {
      expect(s.sections.length).toBeGreaterThanOrEqual(4);
      expect(s.sections.length).toBeLessThanOrEqual(6);
      expect(s.visuals.length).toBeGreaterThanOrEqual(1);
      expect(s.visuals.length).toBeLessThanOrEqual(3);
      for (const item of [...s.sections, ...s.visuals])
        expect(item.page > 0 && item.page <= s.unitCount).toBe(true);
      for (const visual of s.visuals) {
        if (visual.kind === "figure") figures.add(visual.figureId);
        else expect(visual.rows.every((r) => r.length === visual.columns.length)).toBe(true);
      }
    }
    expect(figures.size).toBe(11);
    for (const subject of subjects)
      for (const q of examBank(subject)) if (q.figureId) figures.add(q.figureId);
    expect(figures).toEqual(new Set(Object.keys(figureTitles)));
  });
  it("seeds eleven usable documents with a single 12-mark shortfall", () => {
    expect(seedDocs).toHaveLength(11);
    const decks = seedDocs.filter((d) => d.kind === "slides");
    expect(decks).toHaveLength(3);
    expect(new Set(decks.map((d) => d.themeId)).size).toBe(3);
    expect(decks.find((d) => d.courseCode === "ECO 1101")?.status).toBe("draft");
    const totals: Record<string, number> = {};
    const short: number[] = [];
    for (const doc of seedDocs) {
      expect(doc.sourceIds.every((id) => seedSources.some((s) => s.id === id))).toBe(true);
      const check = (item: ExamQuestion | QuizQuestion | Slide) => {
        resolve(item, undefined, doc.sourceIds);
        expect(item).not.toHaveProperty("variants");
      };
      switch (doc.kind) {
        case "exam": {
          const total = doc.sections
            .flatMap((s) => s.questions)
            .reduce((sum, q) => {
              if (!doc.sourceIds.length) {
                expect(q.citations).toEqual([]);
                return sum + questionMarks(q);
              }
              check(q);
              return sum + marks(q);
            }, 0);
          totals[doc.id] = total;
          expect(total).toBeLessThanOrEqual(doc.targetMarks);
          if (total < doc.targetMarks) {
            short.push(doc.targetMarks - total);
            expect(doc.status).toBe("draft");
          }
          break;
        }
        case "quiz": {
          expect(doc.title).toMatch(/^Week \d+ quiz: /);
          const total = doc.questions.reduce((sum, q) => sum + q.marks, 0);
          expect(total).toBeGreaterThanOrEqual(10);
          expect(total).toBeLessThanOrEqual(20);
          for (const q of doc.questions) {
            check(q);
            checkQuiz(q);
            if (doc.status === "ready") expect(q.explanation).toBeTruthy();
          }
          break;
        }
        case "slides":
          expect(doc.title).toMatch(/^Week \d+ lecture: /);
          expect(doc.slides[0]?.layout).toBe("title");
          doc.slides.forEach(check);
      }
    }
    expect(totals).toEqual({
      "os-final": 100,
      "forensics-test": 40,
      final: 88,
      midterm: 50,
      practical: 40,
    });
    expect(short).toEqual([12]);
  });
  it("uses valid KaTeX and educator-facing wording throughout", () => {
    const strings = new Set<string>();
    visit(
      [banks, seedSources, seedDocs, figureTitles, sectionsForUpload("general", "Ethics")],
      (entry) => {
        if (typeof entry === "string") strings.add(entry);
      },
    );
    const banned =
      /\b(?:prototype|mock|demo|sample data|simulated|offline|deterministic|module [1-4]|foundation|CAT304|rubric attribution|UUID|schema|JSON|backend|provider|Gemini|Claude|ChatGPT|OpenAI|back to dashboard)\b|—|--|!/i;
    for (const text of strings) {
      expect(text).not.toMatch(banned);
      const rest = text.replace(/\$\$([^$]+)\$\$|\$([^$]+)\$/g, (_, block, inline) => {
        katex.renderToString(block ?? inline, { throwOnError: true, displayMode: !!block });
        return "";
      });
      expect(rest, text).not.toContain("$");
    }
  });
  it("recognises courses and keeps uploaded source content separate", () => {
    for (const s of seedSources) {
      expect(recogniseSubject("week-1.pdf", s.courseCode)).toBe(s.subject);
      const upload = sectionsForUpload(s.subject, s.title);
      expect(upload.sections).not.toBe(s.sections);
      expect(upload.visuals).not.toBe(s.visuals);
    }
    expect(recogniseSubject("enzyme_kinetics.pdf")).toBe("cell-biology");
    expect(recogniseSubject("Philosophy.pdf")).toBe("general");
    expect(recogniseSubject("Photography and geography.pdf")).toBe("general");
    expect(recogniseSubject("CSC2103_week08_graphs.pdf")).toBe("algorithms");
    expect(recogniseSubject("Supply-and-demand.pptx")).toBe("microeconomics");
    expect(recogniseSubject("eigenvalues.pdf")).toBe("linear-algebra");
    const general = generalTemplates("Ethics", "The good life");
    expect(JSON.stringify(general)).toContain("Ethics");
    for (const row of general.exam) for (const q of [row, ...Object.values(row.variants)]) marks(q);
    for (const row of general.quiz)
      for (const q of [row, ...Object.values(row.variants)]) checkQuiz(q);
  });
  it("leaves hand-written text without a bank row", () => {
    const item: QuizQuestion = {
      id: "own",
      type: "fillBlank",
      topic: "History",
      prompt: "The year was ____.",
      answers: ["1945"],
      marks: 1,
      explanation: "",
      difficulty: "Easy",
    };
    expect(findBankItem(item)).toBeUndefined();
  });
});
