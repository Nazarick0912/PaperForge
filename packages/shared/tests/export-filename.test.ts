import { expect, it } from "vitest";
import { exportFilename } from "../src/index.js";

it("uses safe attachment names for each format and falls back for non-Latin decks", () => {
  expect(exportFilename("Week 1 / A", "questionPaper")).toBe(
    "paperforge-Week-1-A-questionPaper.pdf",
  );
  expect(exportFilename("Week 1 / A", "markingScheme")).toBe(
    "paperforge-Week-1-A-markingScheme.pdf",
  );
  expect(exportFilename("Week 1 / A", "moodle")).toBe("paperforge-Week-1-A-moodle.xml");
  expect(exportFilename("Café #1", "pptx")).toBe("PaperForge-Cafe-1.pptx");
  expect(exportFilename("数学", "pptx")).toBe("PaperForge-Slides.pptx");
  expect(exportFilename("x".repeat(100), "pptx")).toBe("PaperForge-" + "x".repeat(80) + ".pptx");
});
