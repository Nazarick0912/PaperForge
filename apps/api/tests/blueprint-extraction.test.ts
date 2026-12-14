import { DatabaseSync } from "node:sqlite";
import {
  ExamBlueprintCandidateSchema,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type SourceDocument,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { describe, expect, it, vi } from "vitest";
import { createRepositories } from "../src/infrastructure/database/repositories.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { createOfflineBlueprintExtractor } from "../src/services/ai/offline-blueprint-extractor.js";
import {
  resolveStructuralContext,
  prepareStructuralEvidence,
} from "../src/services/ai/structural-evidence.js";
import { extractNativeDocxDocument } from "../src/services/documents/index.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { examples, paper, fixtureId, compulsory } from "./helpers/exam-structural-sources.js";

function setup(source: SourceDocument) {
  const reader = { get: () => ({ document: source, originalFileKey: null }) };
  const refs = [{ documentId: source.id }];
  return { reader, refs, extract: createExamBlueprintExtraction(reader) };
}
async function extractText(...lines: string[]) {
  const { extract, refs } = setup(paper(lines));
  return extract(refs);
}
function summarize(candidate: ExamBlueprintCandidate) {
  const printed: string[] = [];
  function record(value: { statedTotals?: StatedMarkTotal[] }) {
    for (const t of value.statedTotals ?? []) printed.push(t.basis + ":" + t.marksHundredths);
  }
  record(candidate);
  function item(node: ExamBlueprintCandidateItem): unknown {
    if (node.kind === "question") return node.marksHundredths ?? null;
    record(node);
    return node.children.map(item);
  }
  const tree = candidate.sections.map((section) => {
    record(section);
    return section.items.map(item);
  });
  const policies = candidate.sections.map(({ answeringPolicy: p }) =>
    p?.mode === "choose" ? "choose" + p.requiredCount : (p?.mode ?? "?"),
  );
  const issues = [
    ...new Set(
      candidate.extractionIssues.map((i) => (i.severity === "warning" ? "W:" : "B:") + i.code),
    ),
  ].sort();
  return { tree, policies, printed, issues };
}

describe("offline structural interpretation", () => {
  it.each(examples)(
    "$key matches independently specified structure and uncertainty",
    async (example) => {
      const { reader, refs, extract } = setup(example.source);
      const original = structuredClone(example.source);
      const result = await extract(refs);
      const actual = summarize(result);
      expect(actual).toEqual({
        tree: example.tree,
        policies: example.policies,
        printed: example.printed,
        issues: [...example.issues].sort(),
      });
      expect(result.structuralSourceReferences).toEqual(refs);
      expect(ExamBlueprintCandidateSchema.parse(result)).toEqual(result);
      expect(example.source).toEqual(original);
      if (example.totals) {
        function sum(node: ExamBlueprintCandidateItem): number {
          return node.kind === "question"
            ? node.marksHundredths!
            : node.children.reduce((s, n) => s + sum(n), 0);
        }
        const totals = result.sections.reduce(
          ([offered, required], section) => {
            const values = section.items.map(sum);
            const all = values.reduce((s, n) => s + n, 0);
            const p = section.answeringPolicy!;
            return [
              offered! + all,
              required! + (p.mode === "all" ? all : values[0]! * p.requiredCount),
            ];
          },
          [0, 0],
        );
        expect(totals).toEqual(example.totals);
      }
      const evidence = prepareStructuralEvidence(resolveStructuralContext(refs, reader));
      if (process.env.PF_REPORT_FIXTURES === "1")
        console.log(example.key, evidence.entryCount, evidence.textUnits, JSON.stringify(actual));
    },
  );

  it("preserves named sections and does not infer a missing title or policy", async () => {
    const multiple = await setup(examples[2]!.source).extract([{ documentId: fixtureId(0) }]);
    expect(multiple.sections.map((s) => s.title)).toEqual([
      "Part I — Fundamentals",
      "Part II — Design",
    ]);
    const implicit = await extractText("Q1 State [2 marks]");
    expect(implicit.title).toBeUndefined();
    expect(implicit.sections[0]?.title).toBeUndefined();
    expect(implicit.sections[0]?.answeringPolicy).toBeUndefined();
    expect(summarize(implicit).issues).toContain("B:UNREADABLE_STRUCTURE");
  });
  it.each([
    ["(a) [2 marks]", "UNREADABLE_STRUCTURE"],
    ["Q1 [2] Q1 [3]", "UNREADABLE_STRUCTURE"],
    ["Q1(a)(i)(A) [2]", "DEPTH_LIMIT_EXCEEDED"],
    ["Q1 [3] Q3 [4]", "UNREADABLE_STRUCTURE"],
    ["Q1 [5 marks] (a) [1] (b) [2]", "GROUP_TOTAL_MISMATCH"],
    ["Q1 [3]\nSection total: 5 marks", "SECTION_TOTAL_MISMATCH"],
    ["Q1 [3]\nRequired total: 3 marks\nRequired total: 5 marks", "TOTAL_MISMATCH"],
    ["Q1 [0.001 marks]", "INVALID_MARKS"],
    ["Q1 [2 marks] [3 marks]", "UNREADABLE_STRUCTURE"],
    ["1. Compare [4 marks]\n2. Explain without printed marks", "UNREADABLE_STRUCTURE"],
  ])("reports ambiguity in %s", async (text, code) => {
    const result = await extractText("Section A", "Answer all", text);
    expect(summarize(result).issues).toContain("B:" + code);
  });
  it("distinguishes an unknown basis from a conflicting required total", async () => {
    const result = await extractText(
      "Section B",
      "Choose 1 of 2",
      "Q1 [10] Q2 [10]",
      "Total: 20 marks",
    );
    expect(summarize(result).issues).toEqual(["W:OTHER_EXTRACTION_ISSUE"]);
  });
  it("does not turn a numbered checklist into questions", async () => {
    const result = await extractText("1. Bring a calculator", "2. Write your name");
    expect(result.sections).toEqual([]);
    expect(summarize(result).issues).toContain("B:UNREADABLE_STRUCTURE");
  });
  it("does not reopen examination sections inside the marking scheme", async () => {
    const result = await extractText(
      "Part I",
      "Answer all",
      "Q1 [8 marks]",
      "Marking scheme",
      "Section A",
      "Q7 [3 marks]",
    );
    expect(summarize(result).tree).toEqual([[800]]);
  });
  it("joins adjacent mark fragments but never crosses a missing page", async () => {
    const adjacent = await extractText(
      "Section A",
      "Answer all",
      "1. Describe",
      "[5 marks]",
      "2. State",
      "[3 marks]",
    );
    expect(summarize(adjacent).tree).toEqual([[500, 300]]);
    const doc = paper(["Q1 Explain", "[5 marks]"], true);
    doc.segments[1]!.locator = { kind: "pdf-page", pageNumber: 3 };
    const { refs, extract } = setup(doc);
    const result = await extract(refs);
    expect(summarize(result).tree).toEqual([[null]]);
    expect(summarize(result).issues).toContain("B:MISSING_MARKS");
  });
  it("preserves combined labels and explicitly printed group totals", async () => {
    const result = await extractText(
      "Section A",
      "Answer all",
      "1(a)(i) [2]",
      "1(a)(ii) [3]",
      "1(b) [4]",
      "Group total: 8 marks",
    );
    expect(summarize(result).tree).toEqual([[[[200, 300], 400]]]);
    expect(summarize(result).printed).toEqual(["unknown:800"]);
    expect(summarize(result).issues).toContain("B:GROUP_TOTAL_MISMATCH");
  });
  it("does not treat subpart choice as a section-wide policy", async () => {
    const result = await extractText(
      "Section A",
      "Q1",
      "Answer any 2 subquestions",
      "(a) [2]",
      "OR",
      "(b) [2]",
    );
    expect(summarize(result).policies).toEqual(["?"]);
    expect(summarize(result).issues).toContain("B:UNSUPPORTED_OPTIONAL_PATTERN");
  });
  it("keeps matching labels and excerpts on targeted issues without copying guidance", async () => {
    const result = await extractText(
      "Section A",
      "Answer all",
      "Q1 Define secrets",
      "Q2 Evaluate [3]",
    );
    const issue = result.extractionIssues.find((i) => i.code === "MISSING_MARKS");
    expect(issue).toMatchObject({
      evidenceText: "Q1",
      targetId: result.sections[0]!.items[0]!.id,
      sourceReference: { documentId: fixtureId(0), segmentId: fixtureId(3) },
    });
    expect(JSON.stringify(result)).not.toMatch(/secrets|guidance|difficulty|cognitiveLevel/);
  });
  it("assigns fresh identities with deterministic allocation available to tests", async () => {
    const { reader, refs, extract } = setup(paper(compulsory));
    const run = () => {
      let id = 100;
      return createExamBlueprintExtraction(
        reader,
        createOfflineBlueprintExtractor(() => fixtureId(id++)),
      )(refs);
    };
    expect(await run()).toEqual(await run());
    expect((await extract(refs)).id).not.toEqual((await extract(refs)).id);
    await expect(
      createExamBlueprintExtraction(
        reader,
        createOfflineBlueprintExtractor(() => fixtureId(12)),
      )(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });
});

describe("independent workflow boundary", () => {
  const source = paper(["Section A", "Answer all", "Q1 [2]"]);
  const { reader, refs, extract } = setup(source);
  it.each([
    [
      "empty structural selection",
      (c: ExamBlueprintCandidate) => {
        c.structuralSourceReferences = [];
      },
    ],
    [
      "wrong paper",
      (c: ExamBlueprintCandidate) => {
        c.structuralSourceReferences = [{ documentId: fixtureId(800) }];
      },
    ],
    [
      "segment root",
      (c: ExamBlueprintCandidate) => {
        c.structuralSourceReferences = [{ documentId: source.id, segmentId: fixtureId(1) }];
      },
    ],
    [
      "invalid target",
      (c: ExamBlueprintCandidate) => {
        c.extractionIssues[0]!.targetId = fixtureId(800);
      },
    ],
    [
      "unknown segment",
      (c: ExamBlueprintCandidate) => {
        c.extractionIssues[0]!.sourceReference = {
          documentId: source.id,
          segmentId: fixtureId(800),
        };
      },
    ],
    [
      "fabricated quote",
      (c: ExamBlueprintCandidate) => {
        c.extractionIssues[0]!.evidenceText = "No such evidence";
      },
    ],
    [
      "unattributed quote",
      (c: ExamBlueprintCandidate) => {
        delete c.extractionIssues[0]!.sourceReference;
      },
    ],
    [
      "oversized output",
      (c: ExamBlueprintCandidate) => {
        c.title = "界".repeat(100_000);
      },
    ],
  ] as const)("rejects %s", async (_label, mutate) => {
    const candidate = await extract(refs);
    candidate.extractionIssues.push({
      code: "OTHER_EXTRACTION_ISSUE",
      severity: "warning",
      message: "Review",
      sourceReference: { documentId: source.id, segmentId: fixtureId(3) },
      evidenceText: "Q1",
    });
    mutate(candidate);
    await expect(
      createExamBlueprintExtraction(reader, { extractBlueprintCandidate: async () => candidate })(
        refs,
      ),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });
  it("honors cancellation at entry and during an adapter call and sanitizes unexpected failures", async () => {
    const controller = new AbortController();
    const adapter = vi.fn(async (_input, options) => {
      expect(options.signal).toBe(controller.signal);
      controller.abort();
      return extract(refs);
    });
    const run = createExamBlueprintExtraction(reader, { extractBlueprintCandidate: adapter });
    await expect(run(refs, { signal: controller.signal })).rejects.toMatchObject({
      code: "CANCELLED",
    });
    await expect(run(refs, { signal: controller.signal })).rejects.toMatchObject({
      code: "CANCELLED",
    });
    expect(adapter).toHaveBeenCalledTimes(1);
    await expect(
      createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate() {
          throw new Error("sensitive path");
        },
      })(refs),
    ).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      message: "Examination blueprint extraction failed.",
    });
  });
  it("ingests a synthetic DOCX and extracts from SQLite without dispatch or writes", async () => {
    const db = new DatabaseSync(":memory:");
    const fetch = vi.fn(() => {
      throw new Error("unexpected dispatch");
    });
    vi.stubGlobal("fetch", fetch);
    try {
      migrate(db);
      const repositories = createRepositories(db, () => false);
      const doc = extractNativeDocxDocument({
        fileName: "exam.docx",
        content: buildSimpleDocx(compulsory),
      });
      repositories.sources.save(doc);
      db.exec("PRAGMA query_only = ON");
      const result = await createExamBlueprintExtraction(repositories.sources)([
        { documentId: doc.id },
      ]);
      expect(summarize(result).tree).toEqual([[500, 500, 1000, 1000]]);
      expect(fetch).not.toHaveBeenCalled();
      for (const table of ["assessments", "exam_blueprints", "ai_usage_attempts"]) {
        expect(db.prepare("SELECT COUNT(*) AS n FROM " + table).get()?.n).toBe(0);
      }
    } finally {
      vi.unstubAllGlobals();
      db.close();
    }
  });
});
