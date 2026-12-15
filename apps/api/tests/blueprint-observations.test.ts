import { type ExamBlueprintCandidate, type SourceDocument } from "@paperforge/shared";
import { expect, it } from "vitest";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { MAX_BLUEPRINT_CANDIDATE_BYTES } from "../src/services/ai/blueprint-validation.js";
import { paper, fixtureId } from "./helpers/exam-structural-sources.js";
import { incomplete } from "./helpers/blueprint-corrections.js";

async function inject(doc: SourceDocument, change: (c: ExamBlueprintCandidate) => void) {
  const reader = { get: () => ({ document: doc, originalFileKey: null }) };
  const refs = [{ documentId: doc.id }];
  const result = await createExamBlueprintExtraction(reader)(refs);
  change(result);
  return createExamBlueprintExtraction(reader, { extractBlueprintCandidate: async () => result })(
    refs,
  );
}
const head = ["Section A", "Answer all"];
const gap = paper([...head, "Q1 [2]", "Q3 [3]", "Required total: 5 marks"]);
for (const doc of [gap, incomplete]) {
  it.each(["delete", "replace", "downgrade"])(
    "restores " + (doc === gap ? "numbering gap" : "source loss") + " after %s",
    async (action) => {
      const result = await inject(doc, (c) => {
        if (action === "delete") c.extractionIssues = [];
        else if (action === "replace")
          c.extractionIssues = [
            { severity: "warning", code: "OTHER_EXTRACTION_ISSUE", message: "Review" },
          ];
        else for (const i of c.extractionIssues) i.severity = "warning";
      });
      const blocks = result.extractionIssues.filter((i) => i.severity === "blocking");
      expect(blocks).toHaveLength(1);
      expect(blocks[0]).toMatchObject({
        code: "UNREADABLE_STRUCTURE",
        sourceReference: {
          documentId: doc.id,
          ...(doc === gap ? { segmentId: fixtureId(4) } : {}),
        },
      });
      expect(blocks[0]?.message).toMatch(doc === gap ? /number/i : /recover/i);
    },
  );
}
it("retains a structural loss linked to admitted evidence", async () => {
  const doc = structuredClone(incomplete);
  doc.ingestion!.segmentEvidence[2]!.extractionLosses = [
    { reason: "omitted-content", explanation: "Question label omitted.", warningIndex: 0 },
  ];
  const result = await inject(doc, (c) => (c.extractionIssues = []));
  expect(result.extractionIssues).toContainEqual(
    expect.objectContaining({
      severity: "blocking",
      sourceReference: { documentId: doc.id, segmentId: fixtureId(3) },
    }),
  );
});
it("preserves a decorative omission as a warning", async () => {
  const doc = structuredClone(incomplete);
  doc.warnings = [{ code: "OMITTED_VISUAL_CONTENT", message: "Decorative diagram omitted." }];
  doc.ingestion!.segmentEvidence[2]!.extractionLosses = [
    { reason: "omitted-content", explanation: "Decorative diagram omitted.", warningIndex: 0 },
  ];
  const result = await inject(doc, (c) => (c.extractionIssues = []));
  expect(result.extractionIssues.map((i) => i.severity)).toEqual(["warning", "warning"]);
});
const five = paper(["Question 1 [2 marks]", "Question 2 [3 marks]", "Required total: 5 marks"]);
it("rejects context tampering during dispatch even with a previously valid result", async () => {
  const reader = { get: () => ({ document: five, originalFileKey: null }) };
  const refs = [{ documentId: five.id }];
  const candidate = await createExamBlueprintExtraction(reader)(refs);
  await expect(
    createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate({ structuralSources }) {
        structuralSources.sources[0]!.selectedSegments[2]!.text = "Required total: 7.20 marks";
        return candidate;
      },
    })(refs),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(five.segments[2]?.text).toBe("Required total: 5 marks");
});
it.each(["Q1 [6 marks]\n(a) [3] (b) [4]", "Q1(a) [3] Q1(b) [4]\nRequired total for Q1: 6 marks"])(
  "restores a suppressed group total from %s",
  async (text) => {
    const result = await inject(paper([...head, text]), (c) => {
      const group = c.sections[0]!.items[0]!;
      if (group.kind === "group") delete group.statedTotals;
      c.extractionIssues = [];
    });
    expect(result.extractionIssues.map((i) => i.code)).toEqual(["GROUP_TOTAL_MISMATCH"]);
    expect(result.sections[0]?.items[0]).toMatchObject({
      statedTotals: [{ basis: "required", marksHundredths: 600 }],
    });
  },
);
it("preserves the five-mark constraint without inventing a compulsory rule", async () => {
  const result = await inject(five, (c) => {
    const item = c.sections[0]!.items[0]!;
    if (item.kind === "question") item.marksHundredths = 420;
    delete c.statedTotals;
    c.extractionIssues = [];
  });
  expect(result.statedTotals).toEqual([{ marksHundredths: 500, basis: "required" }]);
  expect(result.sections[0]?.answeringPolicy).toBeUndefined();
  expect(result.extractionIssues).toContainEqual(
    expect.objectContaining({ severity: "blocking", code: "UNREADABLE_STRUCTURE" }),
  );
});
it.each(["omit", "alter", "basis"])(
  "enforces a five mark total against an injected 7.20 after %s",
  async (action) => {
    const result = await inject(five, (c) => {
      c.sections[0]!.answeringPolicy = { mode: "all" };
      const item = c.sections[0]!.items[0]!;
      if (item.kind === "question") item.marksHundredths = 420;
      if (action === "omit") delete c.statedTotals;
      else if (action === "basis") c.statedTotals![0]!.basis = "unknown";
      else c.statedTotals![0]!.marksHundredths = 720;
      c.extractionIssues = [];
    });
    expect(result.statedTotals).toContainEqual({ marksHundredths: 500, basis: "required" });
    expect(result.extractionIssues).toContainEqual(
      expect.objectContaining({
        severity: "blocking",
        code: "TOTAL_MISMATCH",
        targetId: result.id,
      }),
    );
  },
);
it.each(["omit", "move", "reverse"])(
  "preserves the correct section association after %s",
  async (action) => {
    const doc = paper([
      ...head,
      "Q1 [3]",
      "Section required total: 5 marks",
      "Section B",
      "Answer all",
      "Q1 [5]",
    ]);
    const result = await inject(doc, (c) => {
      if (action === "move") c.sections[1]!.statedTotals = c.sections[0]!.statedTotals;
      delete c.sections[0]!.statedTotals;
      if (action === "reverse") c.sections.reverse();
      c.extractionIssues = [];
    });
    const section = result.sections.find((s) => s.title === "Section A")!;
    expect(section.statedTotals).toEqual([{ basis: "required", marksHundredths: 500 }]);
    expect(result.sections.find((s) => s.title === "Section B")!.statedTotals).toBeUndefined();
    expect(result.extractionIssues).toContainEqual(
      expect.objectContaining({ code: "SECTION_TOTAL_MISMATCH", targetId: section.id }),
    );
  },
);
it("does not guess an owner when an adapter drops the named section", async () => {
  const result = await inject(
    paper([
      ...head,
      "Q1 [5]",
      "Section required total: 5 marks",
      "Section B",
      "Answer all",
      "Q1 [5]",
    ]),
    (c) => {
      c.sections.shift();
      c.extractionIssues = [];
    },
  );
  expect(result.sections[0]!.statedTotals).toBeUndefined();
  expect(result.extractionIssues).toContainEqual(
    expect.objectContaining({
      severity: "blocking",
      evidenceText: "Section required total: 5 marks",
    }),
  );
});
it("preserves conflicting totals without calculating a missing mark by subtraction", async () => {
  const result = await inject(
    paper([...head, "Q1 [2] Q2 State", "Required total: 5", "Required total: 6"]),
    (c) => {
      delete c.statedTotals;
      c.extractionIssues = [];
    },
  );
  expect(result.statedTotals?.map((t) => t.marksHundredths)).toEqual([500, 600]);
  expect(result.extractionIssues.map((i) => i.code)).toEqual(
    expect.arrayContaining(["MISSING_MARKS", "TOTAL_MISMATCH"]),
  );
  expect(result.sections[0]?.items[1]).not.toHaveProperty("marksHundredths");
});
it("retains unknown basis and avoids manufacturing a mismatch", async () => {
  const result = await inject(
    paper(["Section A", "Choose 1 of 2", "Q1 [5] Q2 [5]", "Paper total: 10 marks"]),
    (c) => {
      delete c.statedTotals;
      c.extractionIssues = [];
    },
  );
  expect(result.statedTotals).toEqual([{ basis: "unknown", marksHundredths: 1000 }]);
  expect(result.extractionIssues.map((i) => i.severity)).toEqual(["warning"]);
});
it("enforces the final byte limit after restoring observations", async () => {
  await expect(
    inject(gap, (c) => {
      c.extractionIssues = [];
      c.title = "x";
      c.title += "x".repeat(
        MAX_BLUEPRINT_CANDIDATE_BYTES - Buffer.byteLength(JSON.stringify(c)) - 1,
      );
    }),
  ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
});
