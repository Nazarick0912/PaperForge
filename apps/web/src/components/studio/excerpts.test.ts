import { expect, it } from "vitest";
import type { SourceDocument } from "@paperforge/shared";
import { chooseExcerpts, nativeExcerpts } from "./excerpts";

function material(documentId: string, lengths: number[]) {
  return {
    documentId,
    items: lengths.map((n, i) => ({
      id: "p" + i,
      text: "x".repeat(n),
      location: "Paragraph " + i,
      group: "Notes",
    })),
  };
}

it("balances the segment budget, redistributes spare slots and preserves document order", () => {
  const a = material("a", Array(300).fill(10));
  const b = material("b", Array(200).fill(10));
  const c = material("c", [20, 30]);
  const result = chooseExcerpts([a, b, c], {});
  expect(result.documents.map((d) => d.selected.size)).toEqual([15, 15, 2]);
  expect(result.references).toEqual([
    ...["a", "b"].flatMap((documentId) =>
      a.items.slice(0, 15).map((item) => ({ documentId, segmentId: item.id })),
    ),
    { documentId: "c" },
  ]);
});
it("reserves room for a source whose shortest excerpt exceeds an equal share", () => {
  const result = chooseExcerpts([material("a", Array(30).fill(1000)), material("b", [15000])], {});
  expect(result.documents.map((d) => d.selected.size)).toEqual([9, 1]);
  expect(result.characters).toBe(24000);
  expect(result.problem).toBe("");
});
it("counts untrimmed UTF-16 and skips oversized text without slicing", () => {
  const doc = material("a", [24001, 23996, 1, 1]);
  doc.items[2]!.text = " 😀 ";
  const result = chooseExcerpts([doc], {});
  expect(result.characters).toBe(24000);
  expect([...result.documents[0]!.selected]).toEqual(["p1", "p2"]);
  expect(chooseExcerpts([material("a", [24001])], {}).problem).toBeTruthy();
});
it("keeps only nonempty native text and groups paragraphs under headings", () => {
  const segments = ["Section 1 - Scheduling", "   ", "AI text", "CPU time"].map((text, i) => ({
    id: crypto.randomUUID(),
    text,
    locator: { kind: "docx-paragraph" as const, paragraphNumber: i + 1 },
  }));
  const source: SourceDocument = {
    id: crypto.randomUUID(),
    fileName: "test.docx",
    format: "docx",
    status: "ready",
    warnings: [],
    segments,
    ingestion: {
      version: 1,
      visualAssets: [],
      auxiliaryContent: [],
      unresolvedVisuals: [],
      segmentEvidence: segments.map(({ id }, i) => ({
        segmentId: id.toUpperCase(),
        kind: "text",
        origin: i === 2 ? "ai" : "native",
        provenance: {
          kind: "docx",
          granularity: "structural-element",
          section: "body",
          elementId: "p" + i,
          paragraphNumber: i + 1,
          structuralOrder: i + 1,
          sourcePart: "word/document.xml",
        },
      })),
    },
  };
  expect(nativeExcerpts(source).map(({ location, group }) => [location, group])).toEqual([
    ["Paragraph 1", segments[0]!.text],
    ["Paragraph 4", segments[0]!.text],
  ]);
});
