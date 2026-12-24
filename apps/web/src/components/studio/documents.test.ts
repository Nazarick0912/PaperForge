import { expect, it } from "vitest";
import type { Course } from "@paperforge/shared";
import type { Source } from "../../lib/workspace";
import { suggestTitle } from "./documents";

const source = (fileName: string, courseCode: string | null = null): Source => ({
  id: crypto.randomUUID(),
  fileName,
  format: "pdf",
  status: "ready",
  segmentCount: 1,
  warningCount: 0,
  retainedVisualCount: 0,
  unresolvedVisualCount: 0,
  courseCode,
});
const time = "2026-12-01T00:00:00Z";
const course: Course = {
  id: crypto.randomUUID(),
  code: "BIO101",
  title: "Introductory biology",
  description: "",
  createdAt: time,
  updatedAt: time,
};
const title = (...sources: Source[]) => suggestTitle("exam", sources, [], [course]);

it("names one source as before", () => {
  expect(title(source("06 Syntax 482.pdf", "BIO101"))).toBe("06 Syntax 482 test");
});

it("uses the topic that several sources share", () => {
  expect(title(source("05 Syntax 482.pdf"), source("06 Syntax 482.pdf"))).toBe("Syntax test");
  expect(
    title(
      source("Week 1 Cell division notes.pdf"),
      source("Week 2 The stages of cell division.pdf"),
    ),
  ).toBe("Cell division test");
});

it("uses the shared course when the topics differ", () => {
  expect(title(source("Week 1 Cells.pdf", "BIO101"), source("Week 2 Plants.pdf", "BIO101"))).toBe(
    "Introductory biology test",
  );
});

it("uses the shared course title for course codes with different letter case", () => {
  const selected = [source("Cells.pdf", "bio101"), source("Plants.pdf", "BIO101")];
  expect(suggestTitle("exam", selected, [], [course])).toBe("Introductory biology test");
  expect(suggestTitle("quiz", selected, [], [course])).toBe("Introductory biology quiz");
  expect(suggestTitle("slides", selected, [], [course])).toBe("Introductory biology");
});

it("keeps course codes distinct when only the case of a non-ASCII letter differs", () => {
  expect(title(source("Cells.pdf", "Ä101"), source("Plants.pdf", "ä101"))).toBe("Class test");
});

it("does not name several unrelated sources after the first one", () => {
  expect(title(source("Cells.pdf", "BIO101"), source("Verbs.pdf", "ENG261"))).toBe("Class test");
  expect(title(source("Introduction to cells.pdf"), source("Introduction to verbs.pdf"))).toBe(
    "Class test",
  );
});
