import { expect, it } from "vitest";
import {
  SOURCE_LIST_PAGE_SIZE,
  SourceListSchema,
  SourceReadinessSchema,
  SourceRetrievalSchema,
} from "../src/index.js";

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

it("distinguishes gaps from notes and keeps the overview out of the list", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const segmentId = "22222222-2222-4222-8222-222222222222";
  const source = {
    id,
    fileName: "lesson.pdf",
    format: "pdf",
    status: "ready",
    warnings: [],
    segments: [{ id: segmentId, text: "Snow forms." }],
  };
  const location = { unit: "page", numbers: [2] };
  const reason = {
    code: "unread",
    message: "Page 2 could not be read.",
    severity: "gap",
    location,
  };
  const readiness = { state: "needs-check", reasons: [reason] };
  const contentSummary = { unit: "page", count: 2 };
  const section = {
    title: "Snow",
    segmentIds: [segmentId],
    keyConcepts: ["Ice"],
    characterCount: 11,
    location: { unit: "page", from: 1, to: 1 },
  };
  const overview = { origin: "structural", summary: "Snow", topics: ["Ice"], sections: [section] };
  const result = { source, readiness, contentSummary, overview };
  expect(SourceRetrievalSchema.parse(result)).toEqual(result);
  expect(
    SourceRetrievalSchema.safeParse({
      ...result,
      overview: {
        ...overview,
        sections: [{ ...section, location: { unit: "page", from: 2, to: 1 } }],
      },
    }).success,
  ).toBe(false);
  expect(SourceReadinessSchema.safeParse({ ...readiness, state: "ready" }).success).toBe(false);
  expect(
    SourceReadinessSchema.safeParse({ ...readiness, reasons: [{ ...reason, severity: "note" }] })
      .success,
  ).toBe(false);
  expect(
    SourceReadinessSchema.safeParse({
      ...readiness,
      reasons: [{ ...reason, location: { ...location, numbers: [0] } }],
    }).success,
  ).toBe(false);
  const row = {
    id,
    format: "pdf",
    status: "ready",
    segmentCount: 1,
    warningCount: 0,
    unresolvedVisualCount: 0,
    retainedVisualCount: 0,
    readiness,
    contentSummary,
  };
  expect(SourceListSchema.parse({ sources: [row] }).sources[0]).toEqual(row);
  expect(SourceListSchema.safeParse({ sources: [{ ...row, overview }] }).success).toBe(false);
});
