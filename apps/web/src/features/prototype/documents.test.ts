import { expect, it } from "vitest";
import { suggestTitle } from "./documents";
import { sourceFor } from "./sources/uploads";

it.each([
  ["CSC2103 week10 graph algorithms.pdf", "Week 10 graph algorithms"],
  ["CSC2103_week10GraphAlgorithms-v2-final.pdf", "Week 10 graph algorithms"],
  ["lecture-7-DNA-repair-v2.1-final.docx", "Lecture 7 DNA repair"],
  ["chapter3_HTTP status codes.pptx", "Chapter 3 HTTP status codes"],
  ["topic5_marine_history_version 3.pdf", "Topic 5 marine history"],
  ["DNASequencing.pdf", "DNA Sequencing"],
])("suggests a readable title from %s", (filename, title) => {
  const source = sourceFor({ name: filename, size: 100 }, "", "Lecture notes");
  expect(suggestTitle("exam", source, [])).toBe(title + " test");
  expect(suggestTitle("quiz", source, [])).toBe(title + " quiz");
  expect(suggestTitle("slides", source, [])).toBe(title);
});
