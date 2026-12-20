import { type ExamBlueprintCandidate, type SourceDocument } from "@paperforge/shared";
import { expect, it } from "vitest";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { MAX_BLUEPRINT_CANDIDATE_BYTES } from "../src/services/ai/blueprint-validation.js";
import { createOfflineBlueprintExtractor } from "../src/services/ai/offline-blueprint-extractor.js";
import { paper, fixtureId } from "./helpers/exam-structural-sources.js";
import { following, incomplete, pages } from "./helpers/blueprint-corrections.js";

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
const children = ["Q1(a) [3 marks]", "Q1(b) [4 marks]"];
const parent = ["Q1 [6 marks]", ...children];
it.each([
  ["combined", paper([...head, ...parent])],
  [
    "continued before the allocation",
    pages(
      [...head, "Q1 Explain the trace."],
      ["Section A", "Question 1 (continued)", "[6 marks]", ...children],
    ),
  ],
  [
    "continued after the allocation",
    pages([...head, "Q1 [6 marks]"], ["Section A", "Question 1 (continued)", ...children]),
  ],
] as const)("enforces omitted parent marks with %s children", async (_name, doc) => {
  const result = await inject(doc, (c) => {
    const group = c.sections[0]!.items[0]!;
    if (group.kind === "group") delete group.statedTotals;
    c.extractionIssues = [];
  });
  const group = result.sections[0]!.items[0]!;
  expect(group).toMatchObject({
    kind: "group",
    statedTotals: [{ basis: "required", marksHundredths: 600 }],
  });
  expect(result.extractionIssues).toContainEqual(
    expect.objectContaining({
      severity: "blocking",
      code: "GROUP_TOTAL_MISMATCH",
      targetId: group.id,
    }),
  );
});
it("replaces an altered combined parent total with its source value", async () => {
  const result = await inject(paper([...head, ...parent]), (c) => {
    const group = c.sections[0]!.items[0]!;
    if (group.kind === "group") group.statedTotals = [{ basis: "required", marksHundredths: 700 }];
    c.extractionIssues = [];
  });
  expect(result.sections[0]?.items[0]).toMatchObject({
    statedTotals: [{ basis: "required", marksHundredths: 600 }],
  });
  expect(result.extractionIssues.map((i) => i.code)).toContain("GROUP_TOTAL_MISMATCH");
});
it("restores a matching single group total without counting it twice", async () => {
  const result = await inject(
    paper([...head, "Q1 [7 marks]", ...children, "Required total: 7 marks"]),
    (c) => {
      const group = c.sections[0]!.items[0]!;
      if (group.kind === "group") delete group.statedTotals;
    },
  );
  expect(result.sections[0]?.items[0]).toMatchObject({
    statedTotals: [{ basis: "required", marksHundredths: 700 }],
  });
  expect(result.extractionIssues).toEqual([]);
});
const equalGroups = paper([
  ...head,
  "Q1 [7 marks]",
  "(a) [3 marks]",
  "(b) [4 marks]",
  "Q2",
  "(a) [2 marks]",
  "(b) [5 marks]",
]);
it("keeps the deterministic binding even for equal group sums", async () => {
  const result = await createExamBlueprintExtraction({
    get: () => ({ document: equalGroups, originalFileKey: null }),
  })([{ documentId: equalGroups.id }]);
  expect(result.extractionIssues).toEqual([]);
  expect(result.sections[0]?.items[0]).toMatchObject({
    statedTotals: [{ basis: "required", marksHundredths: 700 }],
    children: [{ marksHundredths: 300 }, { marksHundredths: 400 }],
  });
  expect(result.sections[0]?.items[1]).not.toHaveProperty("statedTotals");
});
it("invalidates the private association if an adapter changes the offline tree in the same call", async () => {
  const offline = createOfflineBlueprintExtractor();
  const result = await createExamBlueprintExtraction(
    { get: () => ({ document: equalGroups, originalFileKey: null }) },
    {
      async extractBlueprintCandidate(input, options) {
        const candidate = await offline.extractBlueprintCandidate(input, options);
        const [first, second] = candidate.sections[0]!.items;
        if (first?.kind !== "group" || second?.kind !== "group")
          throw new Error("Expected two groups");
        [first.children, second.children] = [second.children, first.children];
        return candidate;
      },
    },
  )([{ documentId: equalGroups.id }]);
  expect(result.extractionIssues).toContainEqual(
    expect.objectContaining({
      code: "UNREADABLE_STRUCTURE",
      severity: "blocking",
      targetId: result.sections[0]!.id,
    }),
  );
  for (const item of result.sections[0]!.items) expect(item).not.toHaveProperty("statedTotals");
});
it.each(["reorder", "transfer", "duplicate", "remove", "exchange children"])(
  "blocks an unverifiable equal-sum group association after %s",
  async (action) => {
    const result = await inject(equalGroups, (c) => {
      const items = c.sections[0]!.items;
      const [first, second] = items;
      if (first?.kind !== "group" || second?.kind !== "group")
        throw new Error("Expected two groups");
      if (action === "reorder") items.reverse();
      if (action === "remove") items.shift();
      if (action === "transfer" || action === "duplicate") second.statedTotals = first.statedTotals;
      if (action === "transfer") delete first.statedTotals;
      if (action === "exchange children")
        [first.children, second.children] = [second.children, first.children];
      c.extractionIssues = [];
    });
    expect(result.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: result.sections[0]!.id,
        evidenceText: "[7 marks]",
      }),
    );
    for (const item of result.sections[0]!.items) expect(item).not.toHaveProperty("statedTotals");
  },
);

const constrained = "Answer any two questions, one from each group";
const four = "Q1 [2] Q2 [2] Q3 [2] Q4 [2]";
it("G restores both source fragments after a colon constraint is replaced with choose two", async () => {
  const instruction = following + ":";
  const qualifier = "one from each group";
  const result = await inject(
    paper([
      "Section A",
      instruction,
      qualifier + ".",
      "Q1 Analyse [2 marks]",
      "Q2 Explain [2 marks]",
      "Q3 Evaluate [2 marks]",
    ]),
    (candidate) => {
      candidate.sections[0]!.answeringPolicy = { mode: "choose", requiredCount: 2 };
      candidate.sections[0]!.instructions = following;
      candidate.extractionIssues = [];
    },
  );
  const section = result.sections[0]!;
  expect(section.items.map((item) => item.kind === "question" && item.marksHundredths)).toEqual([
    200, 200, 200,
  ]);
  expect(section.answeringPolicy).toBeUndefined();
  expect(section.instructions).toBeUndefined();
  expect(result.extractionIssues).toEqual(
    [instruction, qualifier].map((evidenceText, index) =>
      expect.objectContaining({
        code: "UNSUPPORTED_OPTIONAL_PATTERN",
        severity: "blocking",
        targetId: section.id,
        evidenceText,
        sourceReference: { documentId: fixtureId(0), segmentId: fixtureId(index + 2) },
      }),
    ),
  );
});
it.each(["delete", "downgrade", "replace", "simplify"])(
  "enforces the group qualifier after %s",
  async (action) => {
    const result = await inject(paper(["Section A", constrained, four]), (c) => {
      if (action === "downgrade")
        for (const issue of c.extractionIssues) issue.severity = "warning";
      else if (action === "replace")
        c.extractionIssues = [
          { code: "OTHER_EXTRACTION_ISSUE", severity: "warning", message: "Review." },
        ];
      else c.extractionIssues = [];
      if (action === "simplify") {
        c.sections[0]!.answeringPolicy = { mode: "choose", requiredCount: 2 };
        c.sections[0]!.instructions = "Answer two questions.";
      }
    });
    const section = result.sections[0]!;
    expect(section.answeringPolicy).toBeUndefined();
    expect(section.instructions).toBeUndefined();
    expect(
      result.extractionIssues.filter((i) => i.code === "UNSUPPORTED_OPTIONAL_PATTERN"),
    ).toEqual([
      expect.objectContaining({
        severity: "blocking",
        targetId: section.id,
        sourceReference: { documentId: fixtureId(0), segmentId: fixtureId(2) },
        evidenceText: constrained,
      }),
    ]);
  },
);
it.each([
  ["mixed", ["Answer Question 1 and any two remaining questions.", four]],
  ["nested", ["Answer all", "Q1", "Answer either part (a) or part (b).", "(a) [2]", "(b) [2]"]],
  ["alternatives", ["Answer all", "Q1", "(a) [2]", "OR (b) [2]"]],
  ["fragmented", ["Answer any two questions,", "one from each group", four]],
] as const)("retains %s constraint evidence after policy substitution", async (name, lines) => {
  const result = await inject(paper(["Section A", ...lines]), (c) => {
    c.sections[0]!.answeringPolicy = { mode: "all" };
    c.extractionIssues = [];
  });
  const section = result.sections[0]!;
  expect(section.answeringPolicy).toBeUndefined();
  const issues = result.extractionIssues.filter((i) => i.code === "UNSUPPORTED_OPTIONAL_PATTERN");
  expect(issues).toContainEqual(
    expect.objectContaining({
      severity: "blocking",
      targetId: section.id,
      evidenceText: expect.any(String),
    }),
  );
  if (name === "fragmented")
    expect(issues).toContainEqual(
      expect.objectContaining({
        evidenceText: "one from each group",
        sourceReference: { documentId: fixtureId(0), segmentId: fixtureId(3) },
      }),
    );
});
it.each(["reverse", "remove"])(
  "retains the scope of a mandatory constraint after section %s",
  async (action) => {
    const result = await inject(
      paper(["Section A", constrained, four, "Section B", "Answer all", "Q1 [3]"]),
      (c) => {
        c.extractionIssues = [];
        c.sections[0]!.answeringPolicy = { mode: "choose", requiredCount: 2 };
        if (action === "reverse") c.sections.reverse();
        else c.sections.shift();
      },
    );
    const section = result.sections.find((s) => s.title === "Section A");
    expect(section?.answeringPolicy).toBeUndefined();
    expect(result.sections.find((s) => s.title === "Section B")!.answeringPolicy).toEqual({
      mode: "all",
    });
    expect(result.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNSUPPORTED_OPTIONAL_PATTERN",
        severity: "blocking",
        targetId: section?.id ?? result.id,
        evidenceText: constrained,
      }),
    );
  },
);
it("keeps the constraint on the paper if a returned section loses its designation", async () => {
  const result = await inject(
    paper(["Section A", constrained, four, "Section B", "Answer all", "Q1 [3]"]),
    (c) => {
      c.extractionIssues = [];
      delete c.sections[0]!.title;
      c.sections[0]!.answeringPolicy = { mode: "choose", requiredCount: 2 };
      c.sections.reverse();
    },
  );
  expect(result.sections[0]!.answeringPolicy).toEqual({ mode: "all" });
  expect(result.sections[1]!.answeringPolicy).toBeUndefined();
  expect(result.extractionIssues).toContainEqual(
    expect.objectContaining({
      code: "UNSUPPORTED_OPTIONAL_PATTERN",
      severity: "blocking",
      targetId: result.id,
      evidenceText: constrained,
    }),
  );
});
it("retains a paper-wide choice that cannot be resolved into individual section policies", async () => {
  const result = await inject(
    paper(["Answer any two questions", "Section A", "Q1 [2] Q2 [2]", "Section B", "Q3 [2] Q4 [2]"]),
    (c) => {
      c.extractionIssues = [];
      for (const section of c.sections)
        section.answeringPolicy = { mode: "choose", requiredCount: 1 };
    },
  );
  expect(result.sections.every((s) => s.answeringPolicy === undefined)).toBe(true);
  expect(result.extractionIssues).toContainEqual(
    expect.objectContaining({
      code: "UNSUPPORTED_OPTIONAL_PATTERN",
      severity: "blocking",
      targetId: result.id,
      evidenceText: "Answer any two questions",
    }),
  );
});
it("keeps a supported policy and ordinary body wording clear of mandatory constraint issues", async () => {
  const result = await inject(
    paper([
      "Section A",
      following,
      "Q1 Choose two algorithms and compare them. [3 marks]",
      "Q2 Select three examples. [3 marks]",
      "Q3 [3 marks]",
    ]),
    (c) => (c.extractionIssues = []),
  );
  expect(result.sections[0]!.answeringPolicy).toEqual({ mode: "choose", requiredCount: 2 });
  expect(result.extractionIssues).toEqual([]);
});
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
it.each([
  ["gap", gap],
  ["constraint", paper(["Section A", constrained, four])],
] as const)("enforces the final byte limit after restoring a %s", async (_name, doc) => {
  await expect(
    inject(doc, (c) => {
      c.extractionIssues = [];
      c.title = "x";
      c.title += "x".repeat(
        MAX_BLUEPRINT_CANDIDATE_BYTES - Buffer.byteLength(JSON.stringify(c)) - 1,
      );
    }),
  ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
});
