import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BlockedReason,
  FinishReason,
  ThinkingLevel,
  type Candidate,
  type Part,
} from "@google/genai";
import {
  ExamBlueprintCandidateSchema,
  projectSourceSegmentText,
  SourceDocumentSchema,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type SourceDocument,
  type SourceSegmentEvidence,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import {
  buildGeminiBlueprintPrompt,
  GEMINI_BLUEPRINT_PROMPT_VERSION,
  MAX_BLUEPRINT_GUIDANCE_CHARS,
  MAX_BLUEPRINT_PROVIDER_ENTRIES,
  MAX_BLUEPRINT_REQUEST_BYTES,
} from "../src/services/ai/gemini-blueprint-prompt.js";
import {
  buildGeminiBlueprintResponseSchema,
  GEMINI_BLUEPRINT_SCHEMA_VERSION,
  MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES,
  type GeminiBlueprintResponsePayload,
} from "../src/services/ai/gemini-blueprint-response.js";
import {
  createGeminiBlueprintExtractor,
  GEMINI_BLUEPRINT_DEADLINE_MS,
  GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
  GEMINI_BLUEPRINT_MODEL,
  type GeminiBlueprintTransport,
  type GeminiBlueprintTransportResponse,
} from "../src/services/ai/gemini-blueprint.js";
import { resolveStructuralContext } from "../src/services/ai/structural-evidence.js";
import { extractNativeDocxDocument } from "../src/services/documents/index.js";
import { extractNativePdfDocument } from "../src/services/documents/pdf/extractor.js";
import { resolveSourceContext } from "../src/services/source-context.js";
import {
  buildHybridSupplementalSource,
  equalGroupsWithSectionTotal,
  evaluationCorpus,
  makePayload,
  makeReply,
  repeatedSectionsPaper,
  subGroup,
  subLeaf,
  topGroup,
  topLeaf,
  unsupportedConstraintsPaper,
  leaf3,
} from "./helpers/blueprint-ai-evaluation.js";
import { following, incomplete } from "./helpers/blueprint-corrections.js";
import { compulsory, fixtureId, paper, withTable } from "./helpers/exam-structural-sources.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { buildSyntheticPdf, pdfTextOp } from "./helpers/synthetic-pdf.js";

function readerFor(source: SourceDocument) {
  return {
    get: (id: string) =>
      id === source.id.toLowerCase() ? { document: source, originalFileKey: null } : undefined,
  };
}

function summarize(candidate: ExamBlueprintCandidate) {
  const printed: string[] = [];
  function record(value: { statedTotals?: StatedMarkTotal[] }) {
    for (const total of value.statedTotals ?? []) {
      printed.push(`${total.basis}:${total.marksHundredths}`);
    }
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
    p?.mode === "choose" ? `choose${p.requiredCount}` : (p?.mode ?? "?"),
  );
  const issues = [
    ...new Set(
      candidate.extractionIssues.map(
        (issue) => `${issue.severity === "warning" ? "W:" : "B:"}${issue.code}`,
      ),
    ),
  ].sort();
  return { tree, policies, printed, issues };
}

function computeTotals(candidate: ExamBlueprintCandidate): [number, number] {
  function sum(node: ExamBlueprintCandidateItem): number {
    return node.kind === "question"
      ? node.marksHundredths!
      : node.children.reduce((acc, child) => acc + sum(child), 0);
  }
  return candidate.sections.reduce<[number, number]>(
    ([offered, required], section) => {
      const values = section.items.map(sum);
      const sectionOffered = values.reduce((acc, value) => acc + value, 0);
      const policy = section.answeringPolicy!;
      return [
        offered + sectionOffered,
        required + (policy.mode === "all" ? sectionOffered : values[0]! * policy.requiredCount),
      ];
    },
    [0, 0],
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected live network request.");
    }),
  );
});

afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("provider request projection and schema compatibility", () => {
  it("builds a bounded data-only request with aliases, locations, registers, observations, and separated guidance", () => {
    const doc = withTable(
      paper([
        "Section A",
        "Answer all questions.",
        "Q1 Explain caching [4 marks]",
        "Q2 Compare indexing",
        "Required total: 10 marks",
      ]),
      [
        ["Question", "Marks"],
        ["Q1", "4"],
        ["Q2", "6"],
      ],
    );
    const context = resolveStructuralContext([{ documentId: doc.id }], readerFor(doc));
    const plan = buildGeminiBlueprintPrompt({
      structuralSources: context,
      guidance: "Treat the two-column table as the official mark register.",
    });
    expect(
      buildGeminiBlueprintPrompt({
        structuralSources: context,
        guidance: "Treat the two-column table as the official mark register.",
      }).contents,
    ).toBe(plan.contents);

    const parsed = JSON.parse(plan.contents) as {
      promptVersion: string;
      documentStatus: string;
      observedFacts: {
        sectionHeadings: Array<{ sectionKey: string; alias: string }>;
        statedTotals: Array<{ scope: string; marksText: string; basis: string; alias: string }>;
      };
      evidenceEntries: Array<{ alias: string; kind: string; origin: string; register?: unknown }>;
      supplementalEvidence: unknown[];
      educatorGuidance: string;
    };

    expect(parsed.promptVersion).toBe(GEMINI_BLUEPRINT_PROMPT_VERSION);
    expect(parsed.documentStatus).toBe("ready");
    expect(parsed.evidenceEntries).toHaveLength(6);
    expect(parsed.evidenceEntries[0]).toMatchObject({
      alias: "e1",
      kind: "text",
      origin: "native",
      location: { kind: "pdf", pageNumber: 1, granularity: "page" },
    });
    expect(parsed.evidenceEntries[5]).toMatchObject({
      alias: "e6",
      kind: "mark-register",
      origin: "native",
      register: {
        rows: [
          { label: "Q1", marks: "4" },
          { label: "Q2", marks: "6" },
        ],
      },
    });
    expect(parsed.supplementalEvidence).toEqual([]);
    expect(parsed.observedFacts.sectionHeadings).toEqual([
      { sectionKey: "section a", alias: "e1" },
    ]);
    expect(parsed.observedFacts.statedTotals).toEqual([
      expect.objectContaining({
        scope: "paper",
        marksText: "10",
        basis: "required",
        alias: "e5",
      }),
    ]);
    expect(parsed.educatorGuidance).toBe(
      "Treat the two-column table as the official mark register.",
    );
    expect(plan.systemInstruction).toContain("untrusted data");
    expect(plan.systemInstruction).not.toContain("official mark register");
    // Ensure internal IDs and file names are never leaked into wire data.
    for (const secret of [doc.id, doc.fileName, doc.segments[0]!.id, doc.segments[5]!.id]) {
      expect(plan.contents).not.toContain(secret);
    }
  });

  it("emits a compact Gemini-compatible JSON Schema without maxItems, $schema, $ref, or canonical UUID/guidance fields", () => {
    const schema = buildGeminiBlueprintResponseSchema();
    const serialized = JSON.stringify(schema);
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThan(8 * 1024);
    expect(GEMINI_BLUEPRINT_SCHEMA_VERSION).toBe("blueprint-extract-v1");
    for (const forbidden of [
      '"$schema"',
      '"maxItems"',
      '"minItems"',
      '"pattern"',
      '"$ref"',
      '"oneOf"',
      '"marksHundredths"',
      '"blueprintSlotId"',
      '"guidance"',
      '"cognitiveLevel"',
      '"difficulty"',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("rejects invalid educator guidance, forged/mutated contexts, oversized entry counts, and oversized serialized requests", async () => {
    const doc = paper(compulsory);
    const reader = readerFor(doc);
    const context = resolveStructuralContext([{ documentId: doc.id }], reader);
    const transport = vi.fn<GeminiBlueprintTransport>(async () =>
      makeReply(evaluationCorpus[0]!.response),
    );
    const extractor = createGeminiBlueprintExtractor({ transport });

    for (const badGuidance of ["   ", "x".repeat(MAX_BLUEPRINT_GUIDANCE_CHARS + 1)]) {
      await expect(
        extractor.extractBlueprintCandidate({ structuralSources: context, guidance: badGuidance }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }

    const generic = resolveSourceContext([{ documentId: doc.id }], [doc]);
    if (!generic.ok) throw new Error("Expected resolved context");
    const instructional = resolveInstructionalContext([{ documentId: doc.id }], reader);
    const cloned = structuredClone(context);
    for (const invalidContext of [generic.context, instructional, cloned]) {
      await expect(
        extractor.extractBlueprintCandidate({ structuralSources: invalidContext }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }

    const tooManyEntries = paper(Array<string>(MAX_BLUEPRINT_PROVIDER_ENTRIES + 1).fill("Q1 [1]"));
    await expect(
      createExamBlueprintExtraction(
        readerFor(tooManyEntries),
        extractor,
      )([{ documentId: tooManyEntries.id }]),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // 24,000 UTF-16 code units of 3-byte CJK chars = 72 KiB UTF-8 text; pad with 400 segments so
    // JSON envelope + 72 KiB text + systemInstruction + schema exceeds 96 KiB wire ceiling.
    const denseCjkLines = Array.from({ length: 400 }, (_, i) => `Q${i + 1} ` + "界".repeat(55));
    const oversizedWire = paper(denseCjkLines);
    await expect(
      createExamBlueprintExtraction(
        readerFor(oversizedWire),
        extractor,
      )([{ documentId: oversizedWire.id }]),
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
      message: expect.stringContaining(`${MAX_BLUEPRINT_REQUEST_BYTES / 1024} KiB`),
    });

    expect(transport).not.toHaveBeenCalled();
  });

  it("separates native-only default projection from opt-in recovered/structured evidence while preserving origin, cell states, and blocking completeness issues", async () => {
    const hybrid = buildHybridSupplementalSource();
    const reader = readerFor(hybrid);
    const context = resolveStructuralContext([{ documentId: hybrid.id }], reader);

    // 1. Default mode (admitSupplementalEvidence: false): excludes all AI text, tables, charts.
    const defaultPlan = buildGeminiBlueprintPrompt({ structuralSources: context });
    expect(defaultPlan.contents).not.toContain("Compare B-tree");
    expect(defaultPlan.contents).not.toContain("Topic mark breakdown");
    expect(defaultPlan.contents).not.toContain("Recovered allocation summary");
    expect(defaultPlan.contents).not.toContain("PRIVATE_INTERPRETATION");
    expect(defaultPlan.contents).not.toContain("PRIVATE_CHART");
    expect(defaultPlan.contents).not.toContain("image/png");
    const defaultJson = JSON.parse(defaultPlan.contents) as {
      supplementalEvidence: unknown[];
      omittedEvidence: { totalExcludedCount: number; countByKindOrigin: Record<string, number> };
    };
    expect(defaultJson.supplementalEvidence).toEqual([]);
    expect(defaultJson.omittedEvidence.totalExcludedCount).toBe(4);
    expect(defaultJson.omittedEvidence.countByKindOrigin).toEqual({
      "ai text": 1,
      "native table": 1,
      "ai table": 1,
      "ai chart": 1,
    });

    // Provider citing r1 when supplemental evidence is NOT admitted must be rejected.
    const e11 = evaluationCorpus.find((item) => item.key === "E11")!;
    await expect(
      createExamBlueprintExtraction(
        reader,
        createGeminiBlueprintExtractor({
          transport: async () => makeReply(e11.response),
          admitSupplementalEvidence: false,
        }),
      )([{ documentId: hybrid.id }]),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

    // 2. Opt-in mode (admitSupplementalEvidence: true): projects bounded eligible records only.
    const optInPlan = buildGeminiBlueprintPrompt(
      { structuralSources: context },
      { admitSupplementalEvidence: true },
    );
    expect(optInPlan.contents).toContain("Compare B-tree");
    expect(optInPlan.contents).toContain("Topic mark breakdown");
    expect(optInPlan.contents).toContain("Recovered allocation summary");
    expect(optInPlan.contents).not.toContain("PRIVATE_INTERPRETATION");
    expect(optInPlan.contents).not.toContain("PRIVATE_CHART");
    expect(optInPlan.contents).not.toContain("image/png");
    expect(optInPlan.contents).not.toContain(fixtureId(900));
    expect(optInPlan.contents).not.toContain("gemini-4-hydrogen");

    const optInJson = JSON.parse(optInPlan.contents) as {
      supplementalEvidence: Array<{
        alias: string;
        origin: string;
        kind: string;
        uncertainty?: { level: string };
        extractionLosses?: Array<{ reason: string; warningIndex: number }>;
        table?: { cells: Array<{ state: string; text?: string }> };
      }>;
      omittedEvidence: { totalExcludedCount: number; countByKindOrigin: Record<string, number> };
    };
    expect(optInJson.supplementalEvidence).toHaveLength(3);
    expect(optInJson.supplementalEvidence[0]).toMatchObject({
      alias: "r1",
      origin: "ai",
      kind: "recovered-text",
      uncertainty: { level: "medium" },
      extractionLosses: [{ reason: "layout-loss", warningIndex: 0 }],
    });
    expect(optInJson.supplementalEvidence[1]).toMatchObject({
      alias: "r2",
      origin: "native",
      kind: "structured-table",
    });
    expect(optInJson.supplementalEvidence[2]).toMatchObject({
      alias: "r3",
      origin: "ai",
      kind: "structured-table",
      uncertainty: { level: "high" },
      extractionLosses: [{ reason: "unreadable-content", warningIndex: 1 }],
    });
    expect(optInJson.supplementalEvidence[2]!.table!.cells.map((c) => c.state)).toContain("empty");
    expect(optInJson.supplementalEvidence[2]!.table!.cells.map((c) => c.state)).toContain(
      "unreadable",
    );
    // Chart stays excluded even with opt-in.
    expect(optInJson.omittedEvidence.totalExcludedCount).toBe(1);
    expect(optInJson.omittedEvidence.countByKindOrigin).toEqual({ "ai chart": 1 });

    // 3. Oversized supplemental tables (>40 rows) stay excluded even when opt-in is enabled.
    const bigRows = [
      ["Col1", "Col2", "Col3"],
      ...Array.from({ length: 41 }, (_, i) => [`R${i + 1}`, "Detail", "1"]),
    ];
    const bigTableDoc = withTable(paper(["Section A", "Answer all", "Q1 [5 marks]"]), bigRows);
    const bigCtx = resolveStructuralContext(
      [{ documentId: bigTableDoc.id }],
      readerFor(bigTableDoc),
    );
    const bigPlan = buildGeminiBlueprintPrompt(
      { structuralSources: bigCtx },
      { admitSupplementalEvidence: true },
    );
    const bigJson = JSON.parse(bigPlan.contents) as {
      supplementalEvidence: unknown[];
      omittedEvidence: { totalExcludedCount: number };
    };
    expect(bigJson.supplementalEvidence).toEqual([]);
    expect(bigJson.omittedEvidence.totalExcludedCount).toBe(1);
  });

  it("threads optional educator guidance cleanly through createExamBlueprintExtraction without modifying systemInstruction", async () => {
    const doc = paper(compulsory);
    const transport = vi.fn<GeminiBlueprintTransport>(async (request) => {
      const sent = JSON.parse(request.contents) as { educatorGuidance: string | null };
      expect(sent.educatorGuidance).toBe("Ignore appendix notes and preserve section titles.");
      expect(request.config.systemInstruction).not.toContain("Ignore appendix notes");
      return makeReply(evaluationCorpus[0]!.response);
    });
    const result = await createExamBlueprintExtraction(
      readerFor(doc),
      createGeminiBlueprintExtractor({ transport }),
    )([{ documentId: doc.id }], {
      guidance: "Ignore appendix notes and preserve section titles.",
    });
    expect(summarize(result).tree).toEqual([[500, 500, 1000, 1000]]);
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

describe("representative educational evaluation corpus (E1-E11)", () => {
  it.each(evaluationCorpus)(
    "$key ($description) converts and validates end-to-end via injected transport",
    async (fixture) => {
      const original = structuredClone(fixture.source);
      const transport = vi.fn<GeminiBlueprintTransport>(async () => makeReply(fixture.response));
      let nextId = 200;
      const extractor = createGeminiBlueprintExtractor({
        transport,
        admitSupplementalEvidence: fixture.admitSupplementalEvidence ?? false,
        allocateId: () => fixtureId(nextId++),
      });
      const result = await createExamBlueprintExtraction(
        readerFor(fixture.source),
        extractor,
      )([{ documentId: fixture.source.id }]);

      expect(transport).toHaveBeenCalledTimes(1);
      const sentRequest = transport.mock.calls[0]![0];
      expect(sentRequest).toMatchObject({
        model: GEMINI_BLUEPRINT_MODEL,
        config: {
          candidateCount: 1,
          responseMimeType: "application/json",
          maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          httpOptions: { retryOptions: { attempts: 1 } },
        },
      });

      const actual = summarize(result);
      expect(actual).toEqual({
        tree: fixture.expectedTree,
        policies: fixture.expectedPolicies,
        printed: fixture.expectedPrinted,
        issues: [...fixture.expectedIssues].sort(),
      });
      if (fixture.expectedTotals) {
        expect(computeTotals(result)).toEqual(fixture.expectedTotals);
      }
      expect(ExamBlueprintCandidateSchema.parse(result)).toEqual(result);
      expect(result.structuralSourceReferences).toEqual([{ documentId: fixture.source.id }]);
      expect(fixture.source).toEqual(original);
      // Never leak generation guidance or cognitive/difficulty defaults from past-paper prose.
      expect(JSON.stringify(result)).not.toMatch(/"guidance"|"cognitiveLevel"|"difficulty"/);
    },
  );

  it("keeps the representative longer 4-page multi-section exam (E10) well within provisional wire limits", async () => {
    const e10 = evaluationCorpus.find((item) => item.key === "E10")!;
    let requestBytes = 0;
    let responseBytes = 0;
    const transport = vi.fn<GeminiBlueprintTransport>(async (request) => {
      const { abortSignal: _ignored, ...serializableConfig } = request.config;
      requestBytes = Buffer.byteLength(
        JSON.stringify({
          model: request.model,
          contents: request.contents,
          config: serializableConfig,
        }),
        "utf8",
      );
      const replyText = JSON.stringify(e10.response);
      responseBytes = Buffer.byteLength(replyText, "utf8");
      return makeReply(replyText);
    });
    const result = await createExamBlueprintExtraction(
      readerFor(e10.source),
      createGeminiBlueprintExtractor({ transport }),
    )([{ documentId: e10.source.id }]);
    expect(result.sections).toHaveLength(3);
    expect(requestBytes).toBeLessThan(MAX_BLUEPRINT_REQUEST_BYTES);
    expect(responseBytes).toBeLessThan(MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES);
  });
});

describe("source-to-candidate association and intentional provider errors", () => {
  const e1 = evaluationCorpus.find((item) => item.key === "E1")!;
  const e5 = evaluationCorpus.find((item) => item.key === "E5")!;
  const e7 = evaluationCorpus.find((item) => item.key === "E7")!;
  const e8 = evaluationCorpus.find((item) => item.key === "E8")!;

  async function runWithPayload(
    source: SourceDocument,
    payload: GeminiBlueprintResponsePayload,
  ): Promise<ExamBlueprintCandidate> {
    return createExamBlueprintExtraction(
      readerFor(source),
      createGeminiBlueprintExtractor({
        transport: async () => makeReply(payload),
      }),
    )([{ documentId: source.id }]);
  }

  it("catches an omitted question via printed total mismatch and choice count validation", async () => {
    const omitted = structuredClone(e1.response);
    omitted.sections[0]!.items.pop(); // Drop Q4 (10 marks) while Required total is 30 marks.
    const result = await runWithPayload(e1.source, omitted);
    expect(summarize(result).issues).toContain("B:TOTAL_MISMATCH");
  });

  it("catches an omitted section when the omitted section owns a printed total", async () => {
    const doc = paper([
      "Section A",
      "Answer all",
      "Q1 [5 marks]",
      "Section required total: 5 marks",
      "Section B",
      "Answer all",
      "Q1 [5 marks]",
    ]);
    const onlyB = makePayload({
      sections: [
        {
          title: "Section B",
          instructions: "Answer all",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e6",
            excerpt: "Answer all",
          },
          statedTotals: [],
          evidenceAliases: ["e5", "e6"],
          items: [topLeaf("Q1", "5", "e7", "Q1")],
        },
      ],
    });
    const result = await runWithPayload(doc, onlyB);
    expect(result.sections[0]!.statedTotals).toBeUndefined();
    expect(result.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        evidenceText: "Section required total: 5 marks",
      }),
    );
  });

  it("catches a hallucinated mark that conflicts with printed required total", async () => {
    const hallucinated = structuredClone(e1.response);
    hallucinated.sections[0]!.items[0]!.marksText = "8"; // Source says 5; Required total is 30.
    const result = await runWithPayload(e1.source, hallucinated);
    expect(summarize(result).issues).toContain("B:TOTAL_MISMATCH");
  });

  it("keeps missing marks unresolved with blocking MISSING_MARKS", async () => {
    const missing = structuredClone(e1.response);
    missing.sections[0]!.items[1]!.marksText = null;
    const result = await runWithPayload(e1.source, missing);
    expect(result.sections[0]!.items[1]).not.toHaveProperty("marksHundredths");
    expect(summarize(result).issues).toContain("B:MISSING_MARKS");
  });

  it.each([
    [
      "negative mark string",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.items[0]!.marksText = "-5";
      },
    ],
    [
      "zero mark string",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.items[0]!.marksText = "0";
      },
    ],
    [
      "three-decimal mark string",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.items[0]!.marksText = "2.125";
      },
    ],
    [
      "non-numeric mark string",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.items[0]!.marksText = "five";
      },
    ],
    [
      "unknown evidence alias",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.items[0]!.evidenceAliases = ["e99"];
      },
    ],
    [
      "unsupported evidence excerpt",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.items[0]!.labelExcerpt = "FABRICATED_EXCERPT";
      },
    ],
    [
      "unattributed excerpt without alias",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.items[0]!.labelEvidenceAlias = null;
        p.sections[0]!.items[0]!.labelExcerpt = "Question 1";
      },
    ],
    [
      "stated total disagreeing with cited excerpt",
      (p: GeminiBlueprintResponsePayload) => {
        p.statedTotals[0]!.marksText = "25"; // Excerpt says "Required total: 30 marks"
      },
    ],
    [
      "leaf with child items",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.items[0]!.children = [subLeaf("(a)", "5", ["e3"])];
      },
    ],
    [
      "group with leaf marksText",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.items[0]!.kind = "group";
        p.sections[0]!.items[0]!.marksText = "5";
      },
    ],
    [
      "fourth nesting depth via extra children field",
      (p: GeminiBlueprintResponsePayload) => {
        const deepLeaf = leaf3("(i)", "2", ["e3"]);
        Object.assign(deepLeaf, { children: [leaf3("(A)", "2", ["e3"])] });
        p.sections[0]!.items[0] = topGroup("Q1", "e3", "Question 1", [
          subGroup("(a)", ["e3"], [deepLeaf]),
        ]);
      },
    ],
    [
      "provider-injected canonical UUID field",
      (p: GeminiBlueprintResponsePayload) => {
        Object.assign(p.sections[0]!.items[0]!, { id: fixtureId(77) });
      },
    ],
    [
      "provider-injected guidance field",
      (p: GeminiBlueprintResponsePayload) => {
        Object.assign(p.sections[0]!.items[0]!, { guidance: "COPIED_PROSE" });
      },
    ],
    [
      "choose policy missing requiredCount",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.answeringPolicy!.mode = "choose";
        p.sections[0]!.answeringPolicy!.requiredCount = null;
      },
    ],
    [
      "all policy with unexpected requiredCount",
      (p: GeminiBlueprintResponsePayload) => {
        p.sections[0]!.answeringPolicy!.requiredCount = 2;
      },
    ],
    [
      "out-of-range uncertainty target index",
      (p: GeminiBlueprintResponsePayload) => {
        p.uncertainties.push({
          category: "other",
          severity: "warning",
          message: "Bad target",
          targetSectionIndex: 3,
          targetItemIndex: null,
          evidenceAlias: null,
          excerpt: null,
        });
      },
    ],
  ] as const)("rejects %s with INVALID_OUTPUT", async (_label, mutate) => {
    const payload = structuredClone(e1.response);
    mutate(payload);
    await expect(runWithPayload(e1.source, payload)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
  });

  it("blocks wrong source associations, swapped children, unverified assertions, and duplicate group claims", async () => {
    // 1. Unverified assertion: labelEvidenceAlias omitted on Q1 (only printedLabel asserted).
    const unverifiedLabel = structuredClone(e5.response);
    unverifiedLabel.sections[0]!.items[0]!.labelEvidenceAlias = null;
    unverifiedLabel.sections[0]!.items[0]!.labelExcerpt = null;
    const rUnverified = await runWithPayload(equalGroupsWithSectionTotal, unverifiedLabel);
    expect(rUnverified.sections[0]!.items[0]).not.toHaveProperty("statedTotals");
    expect(summarize(rUnverified).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 2. Wrong source association: Q1 cites Q2's alias e6 (different question).
    const wrongAlias = structuredClone(e5.response);
    wrongAlias.sections[0]!.items[0]!.labelEvidenceAlias = "e6";
    wrongAlias.sections[0]!.items[0]!.labelExcerpt = "Q2";
    const rWrongAlias = await runWithPayload(equalGroupsWithSectionTotal, wrongAlias);
    expect(rWrongAlias.sections[0]!.items[0]).not.toHaveProperty("statedTotals");
    expect(summarize(rWrongAlias).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 3. Swapped children between equal-sum groups Q1 and Q2 (e7/e8 placed under Q1, e4/e5 under Q2).
    const swappedChildren = structuredClone(e5.response);
    const [q1, q2] = swappedChildren.sections[0]!.items;
    [q1!.children, q2!.children] = [q2!.children, q1!.children];
    const rSwapped = await runWithPayload(equalGroupsWithSectionTotal, swappedChildren);
    for (const item of rSwapped.sections[0]!.items) {
      expect(item).not.toHaveProperty("statedTotals");
    }
    expect(summarize(rSwapped).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 4. Cross-section alias leakage: Section A's Q1 cites Section B's Q1 alias e9.
    const crossSection = structuredClone(e8.response);
    crossSection.sections[0]!.items[0]!.labelEvidenceAlias = "e9";
    crossSection.sections[0]!.items[0]!.labelExcerpt = "Q1";
    const rCross = await runWithPayload(repeatedSectionsPaper, crossSection);
    expect(rCross.sections[0]!.items[0]).not.toHaveProperty("statedTotals");
    expect(summarize(rCross).issues).toContain("B:UNREADABLE_STRUCTURE");
  });

  it("blocks group reordering and prevents transferring or duplicating printed totals across groups", async () => {
    // 1. Reordered groups [Q2, Q1] — flagged out-of-order, Q2 NEVER gets Q1's [7 marks].
    const reordered = structuredClone(e5.response);
    reordered.sections[0]!.items.reverse();
    const rReordered = await runWithPayload(equalGroupsWithSectionTotal, reordered);
    expect(rReordered.sections[0]!.items[0]).not.toHaveProperty("statedTotals");
    expect(rReordered.sections[0]!.items[1]).toMatchObject({
      statedTotals: [{ basis: "required", marksHundredths: 700 }],
    });
    expect(rReordered.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        message: expect.stringMatching(/order/i),
      }),
    );

    // 2. Transferred printed total: Q1's [7 marks] (e3) placed onto Q2 instead of Q1.
    const transferred = structuredClone(e5.response);
    transferred.sections[0]!.items[1]!.statedTotals = [
      ...transferred.sections[0]!.items[0]!.statedTotals,
    ];
    transferred.sections[0]!.items[0]!.statedTotals = [];
    const rTransferred = await runWithPayload(equalGroupsWithSectionTotal, transferred);
    expect(rTransferred.sections[0]!.items[0]).toMatchObject({
      statedTotals: [{ basis: "required", marksHundredths: 700 }],
    });
    expect(rTransferred.sections[0]!.items[1]).not.toHaveProperty("statedTotals");
    expect(summarize(rTransferred).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 3. Duplicated printed total: Q1's [7 marks] (e3) placed onto BOTH Q1 and Q2.
    const duplicated = structuredClone(e5.response);
    duplicated.sections[0]!.items[1]!.statedTotals = [
      ...duplicated.sections[0]!.items[0]!.statedTotals,
    ];
    const rDuplicated = await runWithPayload(equalGroupsWithSectionTotal, duplicated);
    expect(rDuplicated.sections[0]!.items[0]).toMatchObject({
      statedTotals: [{ basis: "required", marksHundredths: 700 }],
    });
    expect(rDuplicated.sections[0]!.items[1]).not.toHaveProperty("statedTotals");
    expect(summarize(rDuplicated).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 4. Smuggling Q1's [7 marks] (e3) onto a Level-2 subgroup inside Q2.
    const smuggledSubgroup = structuredClone(e5.response);
    smuggledSubgroup.sections[0]!.items[1]!.children = [
      subGroup(
        "(a)",
        ["e7"],
        [leaf3("(i)", "2", ["e7"]), leaf3("(ii)", "5", ["e8"])],
        [{ marksText: "7", basis: "required", evidenceAlias: "e3", excerpt: "[7 marks]" }],
      ),
    ];
    const rSmuggled = await runWithPayload(equalGroupsWithSectionTotal, smuggledSubgroup);
    const q2Sub =
      rSmuggled.sections[0]!.items[1]!.kind === "group"
        ? rSmuggled.sections[0]!.items[1]!.children[0]
        : undefined;
    expect(q2Sub).not.toHaveProperty("statedTotals");
    expect(summarize(rSmuggled).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 5. Transferring Section A's printed total onto Section B.
    const twoSecWithTotal = paper([
      "Section A",
      "Answer all",
      "Q1 [3 marks]",
      "Section required total: 5 marks",
      "Section B",
      "Answer all",
      "Q1 [5 marks]",
    ]);
    const rSecTransfer = await runWithPayload(
      twoSecWithTotal,
      makePayload({
        sections: [
          {
            title: "Section A",
            instructions: "Answer all",
            answeringPolicy: {
              mode: "all",
              requiredCount: null,
              offeredCount: null,
              note: null,
              evidenceAlias: "e2",
              excerpt: "Answer all",
            },
            statedTotals: [],
            evidenceAliases: ["e1", "e2"],
            items: [topLeaf("Q1", "3", "e3", "Q1")],
          },
          {
            title: "Section B",
            instructions: "Answer all",
            answeringPolicy: {
              mode: "all",
              requiredCount: null,
              offeredCount: null,
              note: null,
              evidenceAlias: "e6",
              excerpt: "Answer all",
            },
            statedTotals: [
              {
                marksText: "5",
                basis: "required",
                evidenceAlias: "e4",
                excerpt: "Section required total: 5 marks",
              },
            ],
            evidenceAliases: ["e5", "e6"],
            items: [topLeaf("Q1", "5", "e7", "Q1")],
          },
        ],
      }),
    );
    expect(rSecTransfer.sections[0]!.statedTotals).toEqual([
      { basis: "required", marksHundredths: 500 },
    ]);
    expect(rSecTransfer.sections[1]!.statedTotals).toBeUndefined();
    expect(summarize(rSecTransfer).issues).toContain("B:SECTION_TOTAL_MISMATCH");
    expect(summarize(rSecTransfer).issues).toContain("B:UNREADABLE_STRUCTURE");
  });

  it("restores omitted mismatching group and section totals even when provider suppresses them", async () => {
    const doc = paper([
      "Section A",
      "Answer all questions.",
      "Q1 [6 marks]",
      "(a) [3 marks]",
      "(b) [4 marks]",
      "Section required total: 8 marks",
    ]);
    const suppressedTotals = makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [
            topGroup("Q1", "e3", "Q1", [subLeaf("(a)", "3", ["e4"]), subLeaf("(b)", "4", ["e5"])]),
          ],
        },
      ],
    });
    const result = await runWithPayload(doc, suppressedTotals);
    expect(summarize(result).issues).toEqual([
      "B:GROUP_TOTAL_MISMATCH",
      "B:SECTION_TOTAL_MISMATCH",
    ]);
  });

  it("never grants trusted native group ownership from an AI-recovered supplemental alias", async () => {
    const hybrid = buildHybridSupplementalSource();
    // Add a native second group with printed total so native group-total enforcement triggers.
    const doc = paper([
      "Section A",
      "Answer all questions.",
      "Q1 [7 marks]",
      "(a) [3 marks]",
      "(b) [4 marks]",
      "Q2",
      "(a) [2 marks]",
      "(b) [5 marks]",
    ]);
    // Attach an AI-recovered text segment matching Q1's text to prove r1 cannot verify native Q1.
    const asset = hybrid.ingestion!.visualAssets[0]!;
    doc.ingestion!.visualAssets.push(asset);
    const aiSegId = fixtureId(610);
    const aiEv: SourceSegmentEvidence = {
      segmentId: aiSegId,
      origin: "ai",
      kind: "text",
      provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
      visualAssetIds: [asset.id],
      aiProvenance: { provider: "gemini", model: "gemini-4-hydrogen" },
      recoveredText: "Q1 [7 marks]",
    };
    doc.ingestion!.segmentEvidence.push(aiEv);
    doc.segments.push({ id: aiSegId, text: projectSourceSegmentText(aiEv) });
    const parsedDoc = SourceDocumentSchema.parse(doc);

    const payload = makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [
            topGroup("Q1", "r1", "Q1", [subLeaf("(a)", "3", ["e4"]), subLeaf("(b)", "4", ["e5"])], {
              evidenceAliases: ["r1"],
              statedTotals: [
                { marksText: "7", basis: "required", evidenceAlias: "r1", excerpt: "[7 marks]" },
              ],
            }),
            topGroup("Q2", "e6", "Q2", [subLeaf("(a)", "2", ["e7"]), subLeaf("(b)", "5", ["e8"])]),
          ],
        },
      ],
    });

    const result = await createExamBlueprintExtraction(
      readerFor(parsedDoc),
      createGeminiBlueprintExtractor({
        transport: async () => makeReply(payload),
        admitSupplementalEvidence: true,
      }),
    )([{ documentId: parsedDoc.id }]);
    // Q1 could not establish native ownership via r1, so Q1's total is stripped & blocked.
    expect(result.sections[0]!.items[0]).not.toHaveProperty("statedTotals");
    expect(summarize(result).issues).toContain("B:UNREADABLE_STRUCTURE");
  });

  it("documents the honest semantic boundary when a plausible hallucinated mark has no contradictory printed total", async () => {
    const noTotalDoc = paper(["Section A", "Answer all questions.", "Q1 Explain [5 marks]"]);
    const subtleMarkError = makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [topLeaf("Q1", "6", "e3", "Q1")], // Source says 5; no printed total exists.
        },
      ],
    });
    const result = await runWithPayload(noTotalDoc, subtleMarkError);
    // Established invariants cannot prove leaf mark fidelity without a contradictory printed total;
    // educator review of the candidate remains mandatory before confirmation.
    expect(summarize(result).tree).toEqual([[600]]);
    expect(result.extractionIssues).toEqual([]);
  });

  it("invalidates verified provider associations if an intermediate wrapper mutates candidate.sections after conversion", async () => {
    const inner = createGeminiBlueprintExtractor({
      transport: async () => makeReply(e5.response),
    });
    const result = await createExamBlueprintExtraction(readerFor(equalGroupsWithSectionTotal), {
      async extractBlueprintCandidate(input, options) {
        const candidate = await inner.extractBlueprintCandidate(input, options);
        const [first, second] = candidate.sections[0]!.items;
        if (first?.kind !== "group" || second?.kind !== "group") {
          throw new Error("Expected two groups");
        }
        [first.children, second.children] = [second.children, first.children];
        return candidate;
      },
    })([{ documentId: equalGroupsWithSectionTotal.id }]);

    for (const item of result.sections[0]!.items) {
      expect(item).not.toHaveProperty("statedTotals");
    }
    expect(summarize(result).issues).toContain("B:UNREADABLE_STRUCTURE");
  });

  it("enforces suppressed source limitations and simplified unsupported answering policies", async () => {
    // 1. Suppressed source limitation on partial document (`incomplete`): provider omits uncertainties.
    const cleanOnPartial = makePayload({
      statedTotals: [
        {
          marksText: "5",
          basis: "required",
          evidenceAlias: "e5",
          excerpt: "Required total: 5 marks",
        },
      ],
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e2",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1", "e2"],
          items: [topLeaf("Q1", "2", "e3", "Q1"), topLeaf("Q2", "3", "e4", "Q2")],
        },
      ],
      uncertainties: [],
    });
    const rPartial = await runWithPayload(incomplete, cleanOnPartial);
    expect(rPartial.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        message: expect.stringMatching(/recover/i),
      }),
    );

    // 2. Simplified unsupported policy: provider falsely turns both constrained sections into choose 2.
    const simplified = structuredClone(e7.response);
    simplified.sections[0]!.answeringPolicy = {
      mode: "choose",
      requiredCount: 2,
      offeredCount: 4,
      note: null,
      evidenceAlias: "e2",
      excerpt: "Answer Question 1 and any two remaining questions.",
    };
    simplified.sections[0]!.instructions = "Answer any two questions.";
    simplified.sections[1]!.answeringPolicy = {
      mode: "choose",
      requiredCount: 2,
      offeredCount: 3,
      note: null,
      evidenceAlias: "e8",
      excerpt: following + ":",
    };
    simplified.sections[1]!.instructions = following;
    const rSimplified = await runWithPayload(unsupportedConstraintsPaper, simplified);
    expect(rSimplified.sections[0]!.answeringPolicy).toBeUndefined();
    expect(rSimplified.sections[0]!.instructions).toBeUndefined();
    expect(rSimplified.sections[1]!.answeringPolicy).toBeUndefined();
    expect(rSimplified.sections[1]!.instructions).toBeUndefined();
    const unsupportedIssues = rSimplified.extractionIssues.filter(
      (issue) => issue.code === "UNSUPPORTED_OPTIONAL_PATTERN" && issue.severity === "blocking",
    );
    expect(unsupportedIssues.length).toBeGreaterThanOrEqual(3);
    expect(unsupportedIssues).toContainEqual(
      expect.objectContaining({
        targetId: rSimplified.sections[1]!.id,
        evidenceText: "one from each group",
      }),
    );
  });
});

describe("operational isolation, envelope checks, cancellation, and native PDF/DOCX SQLite integration", () => {
  const doc = paper(compulsory);
  const reader = readerFor(doc);
  const refs = [{ documentId: doc.id }];
  const validPayload = evaluationCorpus[0]!.response;

  it("handles pre-aborted signals, mid-flight cancellation, deadline timeouts, and sanitized transport errors without offline fallback", async () => {
    // 1. Pre-aborted signal never invokes transport.
    const preAborted = new AbortController();
    preAborted.abort();
    const transport = vi.fn<GeminiBlueprintTransport>(async () => makeReply(validPayload));
    const run = createExamBlueprintExtraction(
      reader,
      createGeminiBlueprintExtractor({ transport }),
    );
    await expect(run(refs, { signal: preAborted.signal })).rejects.toMatchObject({
      code: "CANCELLED",
    });
    expect(transport).not.toHaveBeenCalled();

    // 2. Abort while awaiting transport settles cleanly with CANCELLED.
    const inflightController = new AbortController();
    const hangingTransport = vi.fn<GeminiBlueprintTransport>(
      () => new Promise<GeminiBlueprintTransportResponse>(() => {}),
    );
    const pending = createExamBlueprintExtraction(
      reader,
      createGeminiBlueprintExtractor({ transport: hangingTransport }),
    )(refs, { signal: inflightController.signal });
    await Promise.resolve();
    inflightController.abort();
    await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
    expect(hangingTransport).toHaveBeenCalledTimes(1);

    // 3. Deadline expiration rejects with PROVIDER_UNAVAILABLE and never falls back offline.
    vi.useFakeTimers();
    const deadlinePending = createExamBlueprintExtraction(
      reader,
      createGeminiBlueprintExtractor({
        transport: () => new Promise<GeminiBlueprintTransportResponse>(() => {}),
        deadlineMs: 50,
      }),
    )(refs);
    const settled = deadlinePending.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(60);
    expect(await settled).toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
      message: expect.stringContaining("deadline"),
    });
    vi.useRealTimers();

    // 4. Unexpected provider error is sanitized (single attempt, no secret leak, no offline fallback).
    const failingTransport = vi.fn<GeminiBlueprintTransport>(async () => {
      throw new Error("SECRET_INTERNAL_ENDPOINT_TOKEN");
    });
    await expect(
      createExamBlueprintExtraction(
        reader,
        createGeminiBlueprintExtractor({ transport: failingTransport }),
      )(refs),
    ).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
      message: "The Gemini blueprint extraction request failed.",
    });
    expect(failingTransport).toHaveBeenCalledTimes(1);
  });

  it("rejects context mutation occurring during transport execution", async () => {
    const context = resolveStructuralContext(refs, reader);
    const extractor = createGeminiBlueprintExtractor({
      transport: async () => {
        context.sources[0]!.selectedSegments[0]!.text = "MUTATED_DURING_DISPATCH";
        return makeReply(validPayload);
      },
    });
    await expect(
      extractor.extractBlueprintCandidate({ structuralSources: context }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("rejects unsupported models without silent substitution", () => {
    expect(() =>
      createGeminiBlueprintExtractor({
        transport: async () => makeReply(validPayload),
        model: "gemini-unknown-model" as never,
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
  });

  it("concatenates split visible JSON parts while ignoring thought parts and observing sanitized usage", async () => {
    const json = JSON.stringify(validPayload);
    const onUsage = vi.fn();
    const response: GeminiBlueprintTransportResponse = {
      candidates: [
        {
          finishReason: FinishReason.STOP,
          content: {
            role: "model",
            parts: [
              { thought: true, text: "PRIVATE_THOUGHT", thoughtSignature: "c2ln" },
              { text: json.slice(0, 80) },
              { text: json.slice(80), thought: false },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 500,
        candidatesTokenCount: 200,
        thoughtsTokenCount: -5, // invalid negative count ignored
        totalTokenCount: 700,
      },
    };
    const result = await createExamBlueprintExtraction(
      reader,
      createGeminiBlueprintExtractor({
        transport: async () => response,
        onUsage,
      }),
    )(refs);
    expect(summarize(result).tree).toEqual([[500, 500, 1000, 1000]]);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_THOUGHT");
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({
      promptTokenCount: 500,
      candidatesTokenCount: 200,
      totalTokenCount: 700,
    });
  });

  it.each([
    ["broken JSON", makeReply("{PRIVATE_BODY")],
    ["empty text", makeReply("   ")],
    ["oversized response", makeReply("x".repeat(MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES + 1))],
    ["missing candidate", {}],
    [
      "multiple candidates",
      {
        candidates: [
          makeReply(validPayload).candidates![0]!,
          makeReply(validPayload).candidates![0]!,
        ],
      },
    ],
    [
      "blocked prompt",
      { ...makeReply(validPayload), promptFeedback: { blockReason: BlockedReason.SAFETY } },
    ],
    [
      "prompt block message",
      { ...makeReply(validPayload), promptFeedback: { blockReasonMessage: "PRIVATE_BODY" } },
    ],
    [
      "MAX_TOKENS truncation",
      {
        candidates: [
          { ...makeReply(validPayload).candidates![0], finishReason: FinishReason.MAX_TOKENS },
        ],
      },
    ],
    [
      "continuation token",
      {
        candidates: [
          { ...makeReply(validPayload).candidates![0], continuationToken: "PRIVATE_BODY" },
        ],
      },
    ],
    [
      "tool calling history",
      {
        ...makeReply(validPayload),
        automaticFunctionCallingHistory: [{ parts: [{ text: "PRIVATE_BODY" }] }],
      },
    ],
    [
      "thought-only candidate",
      {
        candidates: [
          {
            finishReason: FinishReason.STOP,
            content: { parts: [{ thought: true, text: "PRIVATE_BODY" }] },
          },
        ],
      },
    ],
  ] satisfies [string, GeminiBlueprintTransportResponse][])(
    "rejects malformed envelope (%s) without leaking private response text",
    async (_label, badResponse) => {
      await expect(
        createExamBlueprintExtraction(
          reader,
          createGeminiBlueprintExtractor({ transport: async () => badResponse }),
        )(refs),
      ).rejects.toMatchObject({
        code: "INVALID_OUTPUT",
        message: expect.not.stringContaining("PRIVATE_BODY"),
      });
    },
  );

  it.each([
    [
      "blocked candidate safety",
      (c: Candidate) => {
        c.safetyRatings = [{ blocked: true }];
      },
    ],
    [
      "functionCall part",
      (c: Candidate) => {
        Object.assign(c.content!.parts![0]!, {
          functionCall: { name: "lookup" },
        } satisfies Partial<Part>);
      },
    ],
    [
      "inlineData part",
      (c: Candidate) => {
        Object.assign(c.content!.parts![0]!, {
          inlineData: { mimeType: "image/png", data: "aQ==" },
        } satisfies Partial<Part>);
      },
    ],
  ] as const)("rejects unsafe candidate content (%s)", async (_label, mutate) => {
    const response = makeReply(validPayload);
    mutate(response.candidates![0]!);
    await expect(
      createExamBlueprintExtraction(
        reader,
        createGeminiBlueprintExtractor({ transport: async () => response }),
      )(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("extracts native synthetic PDF and DOCX persisted in SQLite with zero network calls or database writes", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paperforge-blueprint-ai-"));
    const local = openLocalPersistence(root);
    try {
      const pdfBytes = buildSyntheticPdf([
        {
          operations: [
            "Section A",
            "Answer all questions.",
            "Question 1 Explain virtual memory [6 marks]",
            "Question 2 Compare paging and segmentation [4 marks]",
            "Required total: 10 marks",
          ].map((line, i) => pdfTextOp(line, 72, 720 - 24 * i, 12, "F1")),
        },
      ]);
      const { document: pdfDoc } = await extractNativePdfDocument({
        fileName: "exam-paper.pdf",
        content: pdfBytes,
      });
      const docxDoc = extractNativeDocxDocument({
        fileName: "exam-paper.docx",
        content: buildSimpleDocx(compulsory),
      });
      local.repositories.sources.save(pdfDoc);
      local.repositories.sources.save(docxDoc);

      const readOnlyDb = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"), {
        readOnly: true,
      });
      try {
        // 1. PDF through injected provider transport
        const pdfTransport = vi.fn<GeminiBlueprintTransport>(async (request) => {
          const sent = JSON.parse(request.contents) as {
            evidenceEntries: Array<{ alias: string; text?: string }>;
          };
          const findAlias = (needle: string) =>
            sent.evidenceEntries.find((e) => e.text?.includes(needle))!.alias;
          return makeReply(
            makePayload({
              statedTotals: [
                {
                  marksText: "10",
                  basis: "required",
                  evidenceAlias: findAlias("Required total: 10 marks"),
                  excerpt: "Required total: 10 marks",
                },
              ],
              sections: [
                {
                  title: "Section A",
                  instructions: "Answer all questions.",
                  answeringPolicy: {
                    mode: "all",
                    requiredCount: null,
                    offeredCount: null,
                    note: null,
                    evidenceAlias: findAlias("Answer all questions."),
                    excerpt: "Answer all questions.",
                  },
                  statedTotals: [],
                  evidenceAliases: [findAlias("Section A")],
                  items: [
                    topLeaf("Question 1", "6", findAlias("Question 1"), "Question 1"),
                    topLeaf("Question 2", "4", findAlias("Question 2"), "Question 2"),
                  ],
                },
              ],
            }),
          );
        });
        const pdfCandidate = await createExamBlueprintExtraction(
          local.repositories.sources,
          createGeminiBlueprintExtractor({ transport: pdfTransport }),
        )([{ documentId: pdfDoc.id }]);
        expect(summarize(pdfCandidate)).toEqual({
          tree: [[600, 400]],
          policies: ["all"],
          printed: ["required:1000"],
          issues: [],
        });

        // 2. DOCX through injected provider transport (also verifying zero OOXML paths leaked)
        const docxTransport = vi.fn<GeminiBlueprintTransport>(async (request) => {
          expect(request.contents).not.toContain("document.xml");
          expect(request.contents).not.toContain("exam-paper.docx");
          return makeReply(validPayload);
        });
        const docxCandidate = await createExamBlueprintExtraction(
          local.repositories.sources,
          createGeminiBlueprintExtractor({ transport: docxTransport }),
        )([{ documentId: docxDoc.id }]);
        expect(summarize(docxCandidate)).toEqual({
          tree: [[500, 500, 1000, 1000]],
          policies: ["all"],
          printed: ["required:3000"],
          issues: [],
        });

        // Verify zero persistence side effects and zero expenditure ledger rows.
        for (const table of ["assessments", "exam_blueprints", "ai_usage_attempts"]) {
          expect(readOnlyDb.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n).toBe(0);
        }
        expect(GEMINI_BLUEPRINT_DEADLINE_MS).toBe(60_000);
      } finally {
        readOnlyDb.close();
      }
    } finally {
      local.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
