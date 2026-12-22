// @vitest-environment node

import { expect, it } from "vitest";
import {
  availableSlides,
  draftOutline,
  findBankItem,
  seedDocs,
  seedSources,
  slideBank,
  sectionsForUpload,
} from "./index";
import { points } from "../slides/deck";
import type { Slide, Source } from "../types";

const upload: Source = {
  ...seedSources[0]!,
  ...sectionsForUpload("general", "Field observations"),
  id: "upload",
  title: "Field observations",
  subject: "general",
  kind: "Reading",
};

function checkLesson(lesson: Slide[]) {
  expect(lesson.filter((slide) => slide.layout === "callout").length).toBeLessThanOrEqual(2);
  expect(
    lesson.some((slide, i) => slide.layout === "callout" && lesson[i + 1]?.layout === "callout"),
  ).toBe(false);
  const figures = lesson.flatMap((s) => (s.layout === "diagram" ? [s.figureId] : []));
  for (const list of [
    figures,
    lesson.map((s) => s.origin),
    lesson.map((s) => s.title),
    lesson.map((s) => s.notes),
  ]) {
    expect(new Set(list).size).toBe(list.length);
  }
  for (const slide of lesson) {
    expect(slide.origin).toBeTruthy();
    expect(JSON.stringify(slide)).not.toMatch(
      /ask the class to explain|in their own words|explain this to a classmate|which of these ideas have you met|give pairs a minute to compare answers|where would this apply outside the classroom/i,
    );
    expect(slide).not.toHaveProperty("expectedAnswer");
    expect(findBankItem(slide).discussion).toMatch(/\?$/);
  }
}
it.each([...seedSources, upload])("caps $id at distinct authored teaching material", (source) => {
  const max = availableSlides([source]);
  expect(max).toBeGreaterThanOrEqual(source.subject === "general" ? 4 : 6);
  const lesson = draftOutline([source], 8, "Lecture");
  expect(lesson).toHaveLength(Math.min(8, max));
  expect(lesson[0]?.layout).toBe("title");
  checkLesson(lesson);
  for (const style of ["Lecture", "With examples", "Concise"] as const) {
    const all = draftOutline([source, { ...source, id: "another" }], max + 2, style);
    expect(all).toHaveLength(max);
    checkLesson(all);
  }
});
it("keeps every student question and teaching answer on its bank row", () => {
  for (const subject of new Set([...seedSources, upload].map((s) => s.subject))) {
    const rows = slideBank(subject);
    expect(new Set(rows.map((row) => row.discussion)).size).toBe(rows.length);
    for (const row of rows) {
      expect(row.discussion, row.id).toMatch(/^.+\?$/);
      expect(row.expectedAnswer?.trim(), row.id).toBeTruthy();
    }
  }
});
it("keeps the prepared decks and combined lectures free of repeated slides and figures", () => {
  for (const doc of seedDocs) if (doc.kind === "slides") checkLesson(doc.slides);
  checkLesson(draftOutline(seedSources, 100, "Lecture"));
  expect(availableSlides([])).toBe(0);
});

function quantities(line: string) {
  return line.match(/\$[^$]+\$|[+−-]?\d+(?:\.\d+)?%?/g) ?? [];
}
it("retains each point, number and equation in concise lessons and seed decks", () => {
  const rows = [...new Set([...seedSources, upload].map((s) => s.subject))].flatMap(slideBank);
  const seeded = seedDocs.flatMap((doc) => (doc.kind === "slides" ? doc.slides : []));
  for (const slide of [...rows, ...seeded]) {
    const row = findBankItem(slide);
    const original = points(slide);
    expect(row.short, row.id).toHaveLength(original.length);
    expect(points(row.variants.shortened), row.id).toEqual(row.short);
    expect(points(row.variants.simplified), row.id).toHaveLength(original.length);
    expect(points(row.variants.withExample).join(" "), row.id).toContain(original.join(" "));
    original.forEach((line, i) => {
      const short = row.short![i]!;
      expect(short.trim(), row.id).not.toBe("");
      expect(short.length, row.id).toBeLessThanOrEqual(line.length);
      expect(short.split(/\s+/).length, row.id).toBeLessThanOrEqual(line.split(/\s+/).length);
      expect(quantities(short), row.id).toEqual(quantities(line));
    });
  }
});
it("spaces callouts even when combining two different lessons", () => {
  for (const [i, source] of seedSources.entries())
    for (const other of seedSources.slice(i + 1))
      for (const style of ["Lecture", "With examples", "Concise"] as const) {
        const lesson = draftOutline([source, other], 8, style);
        const positions = lesson.flatMap((s, j) => (s.layout === "callout" ? [j] : []));
        expect(positions.length).toBeLessThanOrEqual(2);
        expect(positions[1]).not.toBe((positions[0] ?? -1) + 1);
      }
});
