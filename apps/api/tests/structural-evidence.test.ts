import { describe, expect, it } from "vitest";
import {
  projectSourceSegmentText,
  SourceDocumentSchema,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { resolveSourceContext } from "../src/services/source-context.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import {
  prepareNativeTextContext,
  resolveInstructionalContext,
} from "../src/services/ai/evidence.js";
import {
  resolveStructuralContext,
  prepareStructuralEvidence,
  MAX_STRUCTURAL_BYTES,
} from "../src/services/ai/structural-evidence.js";
import { paper, fixtureId, examples, withTable } from "./helpers/exam-structural-sources.js";

function setup(source: SourceDocument) {
  const refs = [{ documentId: source.id.toUpperCase() }];
  const reader = {
    get: (id: string) =>
      id === source.id ? { document: source, originalFileKey: null } : undefined,
  };
  const resolve = () => resolveStructuralContext(refs, reader);
  return { reader, refs, resolve, prepare: () => prepareStructuralEvidence(resolve()) };
}

describe("structural source authority", () => {
  it("requires one persisted whole usable snapshot", async () => {
    const { reader, refs } = setup(paper(["Section A"]));
    const run = createExamBlueprintExtraction(reader);
    for (const selection of [
      [],
      [...refs, ...refs],
      [...refs, { documentId: fixtureId(88) }],
      [{ documentId: "bad" }],
      [{ ...refs[0]!, segmentId: fixtureId(1) }],
    ]) {
      await expect(run(selection)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    await expect(run([{ documentId: fixtureId(42) }])).rejects.toMatchObject({
      code: "SOURCE_UNUSABLE",
    });
    const scan = setup(createServiceFixtures().sources.unusableScan);
    expect(scan.prepare).toThrow(expect.objectContaining({ code: "SOURCE_UNUSABLE" }));
    await expect(
      createExamBlueprintExtraction({
        get: () => {
          throw new Error("private");
        },
      })(refs),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  });

  it("rejects constructed, copied, mutated and cross-purpose contexts", () => {
    const doc = paper(["Header", "Q1 [10]"]);
    const { reader, refs, resolve } = setup(doc);
    const generic = resolveSourceContext(refs, [doc]);
    if (!generic.ok) throw new Error("Invalid fixture");
    const issued = resolve();
    expect(() => prepareNativeTextContext(issued)).toThrow();
    const instructional = resolveInstructionalContext(refs, reader);
    const prepared = prepareStructuralEvidence(issued);
    prepared.entries[0]!.segment.text = "changed";
    expect(prepareStructuralEvidence(issued).entries[0]!.segment.text).toBe("Header");
    issued.sources[0]!.selectedSegments[0]!.text = "mutated";
    for (const ctx of [
      generic.context,
      instructional,
      prepareNativeTextContext(instructional),
      structuredClone(resolve()),
      issued,
    ]) {
      expect(() => prepareStructuralEvidence(ctx)).toThrow(
        expect.objectContaining({ code: "INVALID_INPUT" }),
      );
    }
    expect(doc.segments[0]!.text).toBe("Header");
  });

  it("preserves canonical order, warnings, loss links and location without optional interpretation", () => {
    const doc = paper(["Section A", "Answer all", "Q1 [1]"]);
    doc.status = "partial";
    doc.warnings.push({ code: "PROVENANCE_UNAVAILABLE", message: "Region bounds unavailable." });
    const ev = doc.ingestion!.segmentEvidence[0]!;
    ev.extractionLosses = [
      { reason: "provenance-loss", explanation: "Region bounds unavailable.", warningIndex: 0 },
    ];
    ev.uncertainty = { level: "low", notes: ["Page only"] };
    const { resolve } = setup(doc);
    const context = resolve();
    expect(context.hasPartialSources).toBe(true);
    expect(context.sources[0]!.warnings).toEqual(doc.warnings);
    const { entries, issues } = prepareStructuralEvidence(context);
    expect(entries.map((e) => e.segment)).toEqual(doc.segments);
    expect(entries[0]!.evidence).toEqual(ev);
    expect(issues.every((i) => i.severity === "warning")).toBe(true);
  });

  it("inventories recovered text, table and chart without exposing observations", async () => {
    const doc = withTable(paper(["Section A", "Answer all", "Q1 [5]"]), [
      ["Question", "Marks"],
      ["Q2", "6"],
      ["SULIT", "(5/20)"],
    ]);
    const provenance = { kind: "pdf", pageNumber: 1, granularity: "page" } as const;
    const assetId = fixtureId(800);
    doc.ingestion!.visualAssets.push({
      id: assetId,
      kind: "rendered-page",
      provenance,
      mimeType: "image/png",
      byteLength: 40,
      sha256: "a".repeat(64),
      widthPx: 3,
      heightPx: 3,
    });
    const common = {
      origin: "ai" as const,
      provenance,
      visualAssetIds: [assetId],
      aiProvenance: { provider: "gemini", model: "gemini-2.5-flash" },
    };
    const table = doc.ingestion!.segmentEvidence.pop()!;
    doc.segments.pop();
    if (table.kind !== "table") throw new Error("Missing test table");
    const recovered: SourceSegmentEvidence[] = [
      {
        ...common,
        segmentId: fixtureId(501),
        kind: "text",
        recoveredText: "Q99 [40 marks]",
        interpretation: { summary: "private observation" },
      },
      { ...common, segmentId: fixtureId(502), kind: "table", table: table.table },
      {
        ...common,
        segmentId: fixtureId(503),
        kind: "chart",
        chart: {
          chartType: "bar",
          categories: ["Q99"],
          observedValues: [
            { category: "Q99", precision: "approximate", estimate: "5", basis: "estimated" },
          ],
        },
      },
    ];
    for (const ev of recovered) {
      doc.ingestion!.segmentEvidence.push(ev);
      doc.segments.push({ id: ev.segmentId, text: projectSourceSegmentText(ev) });
    }
    const { resolve, reader, refs } = setup(SourceDocumentSchema.parse(doc));
    const context = resolve();
    expect(context.sources[0]!.selectedSegments).toHaveLength(3);
    expect(JSON.stringify(context)).not.toMatch(/Q99|private observation|rendered-page/);
    const candidate = await createExamBlueprintExtraction(reader)(refs);
    expect(candidate.sections[0]!.items).toHaveLength(1);
    expect(candidate.presentationProfile?.confidentialityLabel).toBeNull();
    for (const kind of ["text", "table", "chart"])
      expect(candidate.extractionIssues.some((i) => i.message.includes("ai " + kind))).toBe(true);
    candidate.extractionIssues.push({
      code: "OTHER_EXTRACTION_ISSUE",
      severity: "warning",
      message: "omitted",
      sourceReference: { documentId: doc.id, segmentId: fixtureId(501) },
      evidenceText: "Q99",
    });
    await expect(
      createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate() {
          return candidate;
        },
      })(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("checks authority again if an adapter changes the context", async () => {
    const { reader, refs } = setup(paper(["Q1 [2]"]));
    const valid = await createExamBlueprintExtraction(reader)(refs);
    const run = createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input) {
        input.structuralSources.sources[0]!.selectedSegments[0]!.text = "changed";
        return valid;
      },
    });
    await expect(run(refs)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("structural preparation budgets", () => {
  it("counts UTF-16 units, including row and header text, without charging the compatibility projection twice", () => {
    const register = [
      ["Question", "Marks"],
      ["1", "5"],
    ];
    const doc = withTable(paper(["😀".repeat(11992) + "x"]), register);
    expect(setup(doc).prepare().textUnits).toBe(24000);
    doc.segments[0]!.text += "x";
    expect(setup(doc).prepare).toThrow(expect.objectContaining({ code: "SOURCE_UNUSABLE" }));
    expect(setup(paper(["x".repeat(24001)], true)).prepare).toThrow();
  });
  it("enforces the independent canonical entry ceiling", () => {
    const source = paper(Array<string>(10000).fill("x"), true);
    expect(setup(source).prepare().entryCount).toBe(10000);
    source.segments.push({ id: fixtureId(10001), text: "x" });
    expect(setup(source).prepare).toThrow(expect.objectContaining({ code: "SOURCE_UNUSABLE" }));
  });
  it("bounds warning metadata even with short text", () => {
    const doc = paper(["Q1"]);
    doc.status = "partial";
    doc.warnings.push({ code: "OTHER_LIMITATION", message: "x".repeat(MAX_STRUCTURAL_BYTES) });
    expect(setup(doc).prepare).toThrow(expect.objectContaining({ code: "SOURCE_UNUSABLE" }));
  });
  it("keeps the 32-segment and 24,000-unit instructional boundaries independent", () => {
    const example = examples.find((e) => e.key === "S11")!;
    expect(setup(example.source).prepare().entryCount).toBe(44);
    for (const source of [example.source, paper(["x".repeat(24001)])]) {
      const { refs, reader } = setup(source);
      expect(() => prepareNativeTextContext(resolveInstructionalContext(refs, reader))).toThrow(
        expect.objectContaining({ code: "SOURCE_UNUSABLE" }),
      );
    }
    const { refs, reader } = setup(paper(Array<string>(32).fill("x".repeat(750))));
    expect(
      prepareNativeTextContext(resolveInstructionalContext(refs, reader)).sources[0]!
        .selectedSegments,
    ).toHaveLength(32);
  });
});
