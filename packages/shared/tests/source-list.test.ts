import { SOURCE_LIST_PAGE_SIZE, SourceListSchema } from "@paperforge/shared";
import { expect, it } from "vitest";

it("accepts a bounded summary with an optional cursor and rejects non-summary data", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const source = {
    id,
    fileName: "lesson.pptx",
    format: "pptx",
    status: "partial",
    segmentCount: 4,
    warningCount: 1,
    retainedVisualCount: 2,
    unresolvedVisualCount: 1,
  };
  const page = { sources: [source], nextCursor: id };
  expect(SourceListSchema.parse(page)).toEqual(page);
  for (const invalid of [
    { ...page, nextCursor: "invalid" },
    { ...page, sources: Array.from({ length: SOURCE_LIST_PAGE_SIZE + 1 }, () => source) },
    { sources: [{ ...source, storageKey: "private.pdf" }] },
    { sources: [{ ...source, fileName: "private/lesson.pptx" }] },
    { sources: [{ ...source, segmentCount: -1 }] },
  ]) {
    expect(SourceListSchema.safeParse(invalid).success).toBe(false);
  }
});
