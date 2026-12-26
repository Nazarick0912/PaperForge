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
  createWorkingDraftFromCandidate,
  projectSourceSegmentText,
  SourceDocumentSchema,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type SourceDocument,
  type SourceSegmentEvidence,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { evaluatePersistedDraftConfirmation } from "../src/modules/exam/blueprint-lifecycle.js";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { MAX_BLUEPRINT_CANDIDATE_BYTES } from "../src/services/ai/blueprint-validation.js";
import * as blueprintAssociations from "../src/services/ai/blueprint-associations.js";
import {
  buildGeminiBlueprintPrompt,
  GEMINI_BLUEPRINT_PROMPT_VERSION,
  MAX_BLUEPRINT_GUIDANCE_CHARS,
  MAX_BLUEPRINT_PROVIDER_ENTRIES,
  MAX_BLUEPRINT_REQUEST_BYTES,
  readAuthoritativeBlueprintPlan,
} from "../src/services/ai/gemini-blueprint-prompt.js";
import {
  buildGeminiBlueprintResponseSchema,
  GEMINI_BLUEPRINT_SCHEMA_VERSION,
  MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES,
  type GeminiBlueprintResponsePayload,
} from "../src/services/ai/gemini-blueprint-response.js";
import {
  beginBlueprintExtractionOperation,
  createCompatibleBlueprintExtractor,
  createGeminiBlueprintExtractor,
  endBlueprintExtractionOperation,
  GEMINI_BLUEPRINT_DEADLINE_MS,
  GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
  GEMINI_BLUEPRINT_MODEL,
  resolveVerifiedExtractionTrust,
  type GeminiBlueprintTransport,
  type GeminiBlueprintTransportResponse,
} from "../src/services/ai/gemini-blueprint.js";
import {
  MAX_STRUCTURAL_TEXT,
  MAX_SUPPLEMENTAL_STRUCTURAL_ENTRIES,
  MAX_WIDE_SUPPLEMENTAL_STRUCTURAL_ENTRIES,
  prepareSupplementalStructuralEvidence,
  resolveStructuralContext,
} from "../src/services/ai/structural-evidence.js";
import { compatibleRequestBytes } from "../src/services/ai/openai-compatible-client.js";
import type { StructuredModelRequest } from "../src/services/ai/structured-model.js";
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
import {
  compulsory,
  fixtureId,
  paper,
  withAiText,
  withTable,
} from "./helpers/exam-structural-sources.js";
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

  it.each([
    { requiredCount: 4, offeredCount: null, issues: [] },
    { requiredCount: 4, offeredCount: 4, issues: [] },
    { requiredCount: 3, offeredCount: null, issues: ["B:INVALID_CHOICE_RULE"] },
    { requiredCount: 4, offeredCount: 5, issues: ["B:INVALID_CHOICE_RULE"] },
    { requiredCount: 5, offeredCount: 5, issues: ["B:INVALID_CHOICE_RULE"] },
  ])(
    "reads 'Answer all four (4) questions' as compulsory with counts $requiredCount and $offeredCount",
    async ({ requiredCount, offeredCount, issues }) => {
      const rule = "Answer all four (4) questions.";
      const source = paper(
        compulsory.map((line) => (line === "Answer all questions." ? rule : line)),
      );
      const payload = structuredClone(e1.response);
      const section = payload.sections[0]!;
      section.instructions = rule;
      Object.assign(section.answeringPolicy!, { requiredCount, offeredCount, excerpt: rule });

      const candidate = await runWithPayload(source, payload);

      expect(candidate.sections[0]).toMatchObject({
        answeringPolicy: { mode: "all" },
        instructions: rule,
      });
      expect(candidate.sections[0]!.answeringPolicy).not.toHaveProperty("requiredCount");
      expect(summarize(candidate).issues).toEqual(issues);
      if (issues.length)
        expect(candidate.extractionIssues).toEqual([
          expect.objectContaining({ targetId: candidate.sections[0]!.id, evidenceText: rule }),
        ]);
    },
  );

  it("keeps an unsupported answering rule for review when the answer also gives a count", async () => {
    const payload = structuredClone(e7.response);
    payload.sections[0]!.answeringPolicy!.requiredCount = 3;
    const candidate = await runWithPayload(unsupportedConstraintsPaper, payload);
    expect(candidate.sections[0]).not.toHaveProperty("answeringPolicy");
    expect(summarize(candidate).issues).toContain("B:UNSUPPORTED_OPTIONAL_PATTERN");
  });

  it("keeps the Gemini pilot strict about unsupported excerpts, with one request", async () => {
    const payload = structuredClone(e1.response);
    payload.sections[0]!.items[0]!.labelExcerpt = "Question 9";
    const transport = vi.fn<GeminiBlueprintTransport>(async () => makeReply(payload));
    await expect(
      createGeminiBlueprintExtractor({ transport }).extractBlueprintCandidate({
        structuralSources: resolveStructuralContext(
          [{ documentId: e1.source.id }],
          readerFor(e1.source),
        ),
      }),
    ).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
      message: "Provider supplied an evidence excerpt unsupported by the cited entry.",
    });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(transport.mock.calls[0]![0])).not.toContain("offeredCount 4");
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
        message: expect.stringMatching(/read in full/i),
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

describe("checking model answers against the paper", () => {
  const e1 = evaluationCorpus.find((item) => item.key === "E1")!;
  const requests: StructuredModelRequest[] = [];
  let log: MockInstance<typeof console.warn>;

  beforeEach(() => {
    requests.length = 0;
    log = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());

  function extractWith(
    kind: string,
    source: SourceDocument,
    payload: GeminiBlueprintResponsePayload,
  ) {
    const extractor =
      kind === "gemini"
        ? createGeminiBlueprintExtractor({
            transport: async () => makeReply(payload),
            admitSupplementalEvidence: true,
          })
        : createCompatibleBlueprintExtractor({
            provider: "openai-compatible",
            modelId: "synthetic",
            generate: async (request) => {
              requests.push(request);
              return { text: JSON.stringify(payload) };
            },
          });
    return createExamBlueprintExtraction(readerFor(source), extractor)(
      [{ documentId: source.id }],
      kind === "gemini" ? undefined : { allowSupplementalEvidence: true },
    );
  }

  /** E1 with another printed rule, which the answer quotes exactly. */
  function ruled(rule: string, policy: object) {
    const payload = structuredClone(e1.response);
    const section = payload.sections[0]!;
    section.instructions = rule;
    Object.assign(section.answeringPolicy!, { excerpt: rule }, policy);
    return {
      source: paper(compulsory.map((line) => (line === "Answer all questions." ? rule : line))),
      payload,
    };
  }

  describe.each(["gemini", "openai-compatible"])("from the %s extractor", (kind) => {
    it.each([
      "absent",
      "alternate wording",
      "specific value",
      "unreadable",
      "other doubt",
      "warning",
      "already marked",
      "printed evidence",
      "wrong label",
    ] as const)("classifies a reported missing mark conservatively (%s)", async (scenario) => {
      const payload = structuredClone(e1.response);
      payload.statedTotals = [];
      payload.sections[0]!.items = [
        topLeaf("Q1", scenario === "already marked" ? "5" : null, "e3", "Q1"),
      ];
      const report = {
        category: "missing-marks",
        severity: "blocking",
        targetSectionIndex: 0,
        targetItemIndex: 0,
        evidenceAlias: "e3",
        excerpt: "Q1",
        message:
          scenario === "alternate wording"
            ? "Q1 has no printed mark"
            : scenario === "specific value"
              ? "Q1 mark looks like 5"
              : scenario === "wrong label"
                ? "No mark is printed for Q2"
                : scenario === "unreadable"
                  ? "No mark is printed for Q1 or it may be unreadable."
                  : "No mark is printed for Q1",
      } as const;
      payload.uncertainties = [report];
      if (scenario === "other doubt" || scenario === "warning")
        payload.uncertainties.push({
          ...report,
          category: scenario === "warning" ? "source-limitation" : "ambiguous-association",
          severity: scenario === "warning" ? "warning" : "blocking",
          message: "The allocation is uncertain.",
        });
      const source = paper([
        "Section A",
        "Answer all questions.",
        scenario === "already marked" || scenario === "printed evidence"
          ? "Q1 Discuss [5 marks]"
          : "Q1 Discuss",
      ]);
      const candidate = await extractWith(kind, source, payload);
      const issue = candidate.extractionIssues.find((i) => i.code === "MISSING_MARKS");
      expect(issue?.targetId).toBe(candidate.sections[0]!.items[0]!.id);
      const absent = scenario === "absent" || scenario === "alternate wording";
      expect(issue?.resolution).toBe(absent ? "enter-mark" : undefined);
      const workingDraft = createWorkingDraftFromCandidate(candidate);
      workingDraft.title = "Geometry";
      const question = workingDraft.sections[0]!.items[0]!;
      if (question.kind !== "question") throw new Error("Expected a question");
      question.rawMarks = "5";
      const now = "2026-01-01T00:00:00.000Z";
      const { eligibility } = evaluatePersistedDraftConfirmation(
        {
          id: candidate.id,
          sourceDocumentId: source.id,
          sourceFileName: source.fileName,
          extractionMode: kind === "gemini" ? "live-gemini" : "openai-compatible",
          originalCandidate: candidate,
          workingDraft,
          reviewDecisions: [],
          revision: 1,
          createdAt: now,
          updatedAt: now,
        },
        source,
        [],
      );
      expect(eligibility.structuralValid).toBe(true);
      expect(eligibility.eligible).toBe(absent);
    });
    const absentMark = "No mark is printed for Question 2.";
    it.each<[string, string, string, string, boolean]>([
      // printed line, printed label, quoted excerpt, message, cleared by entering the mark
      ["2. Describe a cold front.", "2.", "2.", absentMark, true],
      ["2. Describe a cold front.", "2.", "2. Describe a cold front.", absentMark, true],
      ["2) Describe a cold front.", "2)", "2) Describe a cold front.", absentMark, true],
      ["2 Describe a cold front.", "2", "2", absentMark, true],
      ["2 Describe a cold front.", "2", "2 Describe a cold front.", absentMark, true],
      ["Question 2 Describe a cold front.", "Question 2", "Question 2", absentMark, true],
      ["2. What is a cold front?", "2.", "2.", absentMark, true],
      ["2) What is a cold front?", "2)", "2) What is a cold front?", absentMark, true],
      ["Question 2 What is a cold front?", "Question 2", "Question 2", absentMark, true],
      ["2. Explain. Marks: 4", "2.", "2.", absentMark, false],
      ["2. Explain. [4?]", "2.", "2. Explain.", absentMark, false],
      ["2. Explain. Marks: \u0664", "2.", "2.", absentMark, false],
      ["2. Explain. (\uff14)", "2.", "2.", absentMark, false],
      ["2. Explain. [?]", "2.", "2.", absentMark, false],
      ["2. Explain. [four?]", "2.", "2.", absentMark, false],
      ["2. Explain. Marks:", "2.", "2.", absentMark, false],
      ["2\nmarks", "2", "2\nmarks", absentMark, false],
      ["2 points", "2", "2 points", absentMark, false],
      ["Marks:\n2", "2", "2", absentMark, false],
      ["2", "2", "2", absentMark, false],
      ["2. Name 3 clouds.", "2.", "2. Name 3 clouds.", absentMark, false],
      ["2. Name 2 clouds.", "2.", "2.", absentMark, false],
      ["2. Describe a cold front. Worth 2.", "2.", "2.", absentMark, false],
      ["2 Describe a cold front.\n2 points", "2", "2 points", absentMark, false],
      ["2 marks", "2", "2 marks", absentMark, false],
      ["2 or 3", "2", "2 or 3", absentMark, false],
      ["2 possible", "2", "2 possible", absentMark, false],
      ["2? Describe a cold front.", "2", "2", absentMark, false],
      ["2.5 Describe a cold front.", "2.", "2.", absentMark, false],
      ["2. Describe a cold front. [2]", "2.", "[2]", absentMark, false],
      ["2. Describe a cold front. (2)", "2.", "2)", absentMark, false],
      ["2. Describe a cold front.", "2.", "2.", "Question 2 has 2 marks.", false],
      ["2. Describe a cold front.", "2.", "2.", "Question 2 is worth 2.", false],
      ["2. Describe a cold front.", "2.", "2.", "Question 2 has 2?", false],
      ["2. Describe a cold front.", "2.", "2.", "Question 2 has [2].", false],
      ["2. Describe a cold front.", "2.", "2.", "Question 2 has (2).", false],
      ["2. Describe a cold front.", "2.", "2.", "Question 2 has 2.5.", false],
      ["2. Describe a cold front.", "2.", "2.", "No mark is printed for Question 3.", false],
    ])(
      "reads %j labelled %j and quoted as %j: %s",
      async (line, label, excerpt, message, clears) => {
        const payload = structuredClone(e1.response);
        payload.statedTotals = [];
        payload.sections[0]!.items = [
          topLeaf("1.", "6", "e3", "1."),
          topLeaf(label, null, "e4", label),
        ];
        payload.uncertainties = [
          {
            category: "missing-marks",
            severity: "blocking",
            targetSectionIndex: 0,
            targetItemIndex: 1,
            evidenceAlias: "e4",
            excerpt,
            message,
          },
        ];
        const candidate = await extractWith(
          kind,
          paper(["Section A", "Answer all questions.", "1. Explain a sea breeze. [6 marks]", line]),
          payload,
        );
        const reports = candidate.extractionIssues.filter(({ code }) => code === "MISSING_MARKS");
        expect(reports.map(({ targetId }) => targetId)).toEqual([
          candidate.sections[0]!.items[1]!.id,
        ]);
        expect(reports[0]!.resolution).toBe(clears ? "enter-mark" : undefined);
      },
    );

    it.each([
      ["another line than the label", "2", "2", "e4", "2 Describe a cold front.", "2"],
      ["part of the label", "12.", "1", "e3", "12. Compare. [1?]", "End"],
    ])(
      "keeps a note when the quoted number is %s",
      async (_name, label, excerpt, evidenceAlias, question, after) => {
        const payload = structuredClone(e1.response);
        payload.statedTotals = [];
        payload.sections[0]!.items = [topLeaf(label, null, "e3", label)];
        payload.uncertainties = [
          {
            category: "missing-marks",
            severity: "blocking",
            targetSectionIndex: 0,
            targetItemIndex: 0,
            evidenceAlias,
            excerpt,
            message: "No mark is printed for this question.",
          },
        ];
        const source = paper(["Section A", "Answer all questions.", question, after]);
        const candidate = await extractWith(kind, source, payload);
        const report = candidate.extractionIssues.find(({ code }) => code === "MISSING_MARKS");
        expect(report).toBeDefined();
        expect(report?.resolution).toBeUndefined();
      },
    );

    it.each(["one", "several", "doubt", "withheld", "excerpt"] as const)(
      "reviews a group report about Q1(b) with %s",
      async (scenario) => {
        const payload = structuredClone(e1.response);
        payload.statedTotals = [];
        const several = scenario === "several";
        payload.sections[0]!.items = [
          topGroup("Q1", "e3", "Q1", [
            subLeaf("(a)", several ? null : "2", ["e4"]),
            subLeaf("(b)", null, ["e5"]),
          ]),
        ];
        const report = {
          category: "missing-marks",
          severity: "blocking",
          targetSectionIndex: 0,
          targetItemIndex: 0,
          evidenceAlias: "e5",
          excerpt: scenario === "excerpt" ? "(b) [3 marks]" : "(b)",
          message: "No mark is printed for Q1(b)",
        } as const;
        payload.uncertainties = [report];
        if (scenario === "doubt")
          payload.uncertainties.push({
            ...report,
            category: "ambiguous-association",
            message: "Check which part this belongs to.",
          });
        if (scenario === "withheld")
          payload.uncertainties = [{ ...report, message: "Q1(b) mark is unclear." }];
        const source = paper([
          "Section A",
          "Answer all questions.",
          "Q1 Compare",
          several ? "(a) Explain" : "(a) Explain [2 marks]",
          scenario === "excerpt" ? "(b) [3 marks]" : "(b) Describe",
        ]);
        const candidate = await extractWith(kind, source, payload);
        const workingDraft = createWorkingDraftFromCandidate(candidate);
        workingDraft.title = "Geometry";
        const group = workingDraft.sections[0]!.items[0]!;
        if (group.kind !== "group") throw new Error("Expected group");
        const [a, b] = group.children;
        if (a?.kind !== "question" || b?.kind !== "question")
          throw new Error("Expected two leaves");
        const now = "2026-01-01T00:00:00.000Z";
        const evaluate = () =>
          evaluatePersistedDraftConfirmation(
            {
              id: candidate.id,
              sourceDocumentId: source.id,
              sourceFileName: source.fileName,
              extractionMode: kind === "gemini" ? "live-gemini" : "openai-compatible",
              originalCandidate: candidate,
              workingDraft,
              reviewDecisions: [],
              revision: 1,
              createdAt: now,
              updatedAt: now,
            },
            source,
            [],
          ).eligibility;
        const groupReport = candidate.extractionIssues.find(
          (i) => i.targetId === group.id && i.code === "MISSING_MARKS",
        );
        expect(groupReport).toBeDefined();
        expect(evaluate().resolvedBlockingCount).toBe(0);
        b.rawMarks = "3";
        if (several) {
          expect(evaluate().resolvedBlockingCount).toBe(0);
          a.rawMarks = "2";
        }
        const absent = scenario === "one" || several;
        expect(evaluate().structuralValid).toBe(true);
        expect(evaluate().eligible).toBe(absent);
        expect(groupReport?.resolution).toBe(absent ? "enter-mark" : undefined);
        if (absent) {
          b.rawMarks = "";
          expect(evaluate().resolvedBlockingCount).toBe(0);
          expect(evaluate().eligible).toBe(false);
        }
      },
    );
    const allFive = "Answer all five (5) questions.";
    const anyTwo = "Answer any two (2) questions.";
    const chooseTwo = { mode: "choose", requiredCount: 2 };
    it.each<[string, object, string]>([
      [allFive, { offeredCount: 4 }, "all"],
      [allFive, {}, "all"],
      [anyTwo, {}, "?"],
      ["Answer any two questions.", {}, "?"],
      ["Answer all four (4) questions.", chooseTwo, "?"],
      [anyTwo, { mode: "choose", requiredCount: 3 }, "?"],
      [
        "Answer any two (2) of the following five (5) questions.",
        { ...chooseTwo, offeredCount: 4 },
        "choose2",
      ],
      [anyTwo, { evidenceAlias: null, excerpt: null }, "?"],
      [allFive, { excerpt: "Answer all" }, "all"],
      ["Read this page (answer any two (2) questions).", {}, "?"],
    ])("blocks a contradiction of %s with %j", async (rule, policy, expected) => {
      const { source, payload } = ruled(rule, policy);
      const candidate = await extractWith(kind, source, payload);
      expect(summarize(candidate)).toMatchObject({
        policies: [expected],
        issues: expect.arrayContaining(["B:INVALID_CHOICE_RULE"]),
      });
      expect(candidate.extractionIssues[0]).toMatchObject({
        targetId: candidate.sections[0]!.id,
        sourceReference: { segmentId: fixtureId(2) },
      });
      if (expected === "?") expect(candidate.sections[0]).not.toHaveProperty("instructions");
    });

    it.each<[string, object, string[]]>([
      ["Answer any two (2) questions.", { mode: "choose", requiredCount: 2 }, ["choose2"]],
      ["Answer four (4) questions.", {}, ["all"]],
      ["Answer both questions in this section.", { excerpt: "in this section" }, ["all"]],
    ])("accepts an answer that follows %s", async (rule, policy, policies) => {
      const { source, payload } = ruled(rule, policy);
      if (/both/.test(rule)) payload.sections[0]!.items.splice(0, 2);
      const { issues, ...read } = summarize(await extractWith(kind, source, payload));
      expect(read.policies).toEqual(policies);
      expect(issues).not.toContain("B:INVALID_CHOICE_RULE");
    });

    it("reports a missing question as well as a contradicted rule", async () => {
      const { source, payload } = ruled(allFive, chooseTwo);
      const candidate = await extractWith(kind, source, payload);
      expect(candidate.extractionIssues.map((issue) => issue.message)).toEqual([
        "Set the answering rule again. The one read for this section is not the printed one.",
        "Printed question count differs from the recovered section.",
      ]);
    });

    it("blocks a contradicted rule that only the AI-read text prints", async () => {
      const { source, payload } = ruled("Instructions.", { evidenceAlias: "r1", excerpt: anyTwo });
      const candidate = await extractWith(kind, withAiText(source, [anyTwo]), payload);
      expect(summarize(candidate)).toMatchObject({
        policies: ["?"],
        issues: expect.arrayContaining(["B:INVALID_CHOICE_RULE"]),
      });
    });

    it("reviews a rule printed inside a question", async () => {
      const source = paper([
        "Section A",
        "Answer all questions.",
        "Q1 Discuss the case.",
        "Answer any two (2) questions.",
        "(a) Explain [5]",
        "(b) Compare [5]",
        "(c) Evaluate [5]",
        "Q2 Describe [10]",
      ]);
      const payload = structuredClone(e1.response);
      payload.statedTotals = [];
      payload.sections[0]!.items = [
        topGroup("Q1", "e3", "Q1", [
          subLeaf("(a)", "5", ["e5"]),
          subLeaf("(b)", "5", ["e6"]),
          subLeaf("(c)", "5", ["e7"]),
        ]),
        topLeaf("Q2", "10", "e8", "Q2"),
      ];
      const candidate = await extractWith(kind, source, payload);
      expect(summarize(candidate)).toMatchObject({
        policies: ["?"],
        issues: ["B:UNSUPPORTED_OPTIONAL_PATTERN"],
      });
      expect(candidate.extractionIssues[0]).toMatchObject({
        targetId: candidate.sections[0]!.id,
        sourceReference: { segmentId: fixtureId(4) },
      });
    });

    it("blocks a nested choice after a sentence in the same entry", async () => {
      const source = paper([
        "Section A",
        "Answer all questions.",
        "Q1 Discuss. Answer any two (2) questions.",
        "(a) Explain [5]",
        "(b) Compare [5]",
        "(c) Evaluate [5]",
        "Q2 Describe [10]",
      ]);
      const payload = structuredClone(e1.response);
      payload.statedTotals = [];
      payload.sections[0]!.items = [
        topGroup(
          "Q1",
          "e3",
          "Q1",
          ["(a)", "(b)", "(c)"].map((label, i) => subLeaf(label, "5", ["e" + (4 + i)])),
        ),
        topLeaf("Q2", "10", "e7", "Q2"),
      ];
      expect(summarize(await extractWith(kind, source, payload)).issues).toContain(
        "B:UNSUPPORTED_OPTIONAL_PATTERN",
      );
    });

    it("checks a rule quoted for every section against the whole paper", async () => {
      const rule = "Answer all four (4) questions.";
      const source = paper([
        rule,
        "Section A",
        "Q1 [5]",
        "Q2 [5]",
        "Section B",
        "Q3 [5]",
        "Q4 [5]",
      ]);
      const payload = structuredClone(e1.response);
      payload.statedTotals = [];
      const [section] = payload.sections;
      Object.assign(section!.answeringPolicy!, {
        offeredCount: 4,
        evidenceAlias: "e1",
        excerpt: rule,
      });
      payload.sections = [2, 5].map((heading, i) => ({
        ...structuredClone(section!),
        title: `Section ${"AB"[i]}`,
        evidenceAliases: [`e${heading}`],
        items: [1, 2].map((n) => topLeaf(`Q${i * 2 + n}`, "5", `e${heading + n}`, `Q${i * 2 + n}`)),
      }));
      payload.sections[1]!.answeringPolicy!.excerpt = rule.slice(0, -1);
      const whole = summarize(await extractWith(kind, source, payload));
      expect(whole).toMatchObject({ policies: ["all", "all"], issues: [] });
      payload.sections[1]!.items.pop();
      const short = summarize(await extractWith(kind, source, payload));
      expect(short.issues).toEqual(["B:INVALID_CHOICE_RULE"]);
    });

    it("shows plain notes and logs only the technical words", async () => {
      const technical = "Provider schema invalid: alias e3, requiredCount.";
      const plain = "Question 2 (gl_Position, GL_LINES) is hard to read on page 1.";
      const { source, payload } = ruled("Answer all questions.", {
        mode: "unsupported",
        note: technical + " Private wording",
      });
      payload.uncertainties = [technical, plain, "GEMINI: r12, field mode. E12834."].map(
        (message, targetItemIndex) => ({
          category: "missing-marks",
          severity: "warning",
          message,
          targetSectionIndex: 0,
          targetItemIndex,
          evidenceAlias: null,
          excerpt: null,
        }),
      );
      const candidate = await extractWith(kind, source, payload);
      expect(JSON.stringify(candidate)).not.toMatch(/provider|schema|alias|requiredCount|\be3\b/i);
      const messages = candidate.extractionIssues.map((issue) => issue.message);
      expect(messages).toContain("Review an unsupported optional answering arrangement.");
      expect(messages).toContain("Check the marks here. Some could not be read from the paper.");
      expect(messages).toContain(plain);
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/E12834|r12/);
      const terms = ["Provider", "schema", "alias", "e3", "requiredCount"];
      expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
        expect.objectContaining({
          event: "blueprint-extraction",
          outcome: "reworded",
          problems: [
            { field: "sections.0.answeringPolicy.note", code: "technical-wording", terms },
            { field: "uncertainties.0.message", code: "technical-wording", terms },
            {
              field: "uncertainties.2.message",
              code: "technical-wording",
              terms: ["GEMINI", "field"],
            },
          ],
        }),
      ]);
    });
  });

  async function compatiblePaper(lines: string[], items: ReturnType<typeof topLeaf>[]) {
    const payload = structuredClone(e1.response);
    payload.statedTotals = [];
    payload.sections[0]!.items = items;
    return extractWith(
      "openai-compatible",
      paper(["Section A", "Answer all questions.", ...lines]),
      payload,
    );
  }

  it.each(["5M", "(5 markah)", "/5", "[5]", "[5m]"])(
    "recognizes the allocation %s after a long stem",
    async (mark) => {
      const candidate = await compatiblePaper(
        ["Q1 Discuss", "More information.", "Further information.", mark],
        [topLeaf("Q1", "5", "e3", "Q1")],
      );
      expect(summarize(candidate)).toMatchObject({ tree: [[500]], issues: [] });
    },
  );

  it.each(["Each question carries 5 marks", "(4 x 5 marks)", "5 marks each"])(
    "applies %s to the section",
    async (rule) => {
      const labels = ["Q1", "Q2", "Q3", "Q4"];
      const candidate = await compatiblePaper(
        [rule, ...labels.map((label) => label + " Explain")],
        labels.map((label, i) => topLeaf(label, "5", "e" + (i + 4), label)),
      );
      expect(summarize(candidate)).toMatchObject({ tree: [[500, 500, 500, 500]], issues: [] });
    },
  );

  it("retains a mark from elsewhere for review but withholds a contradiction", async () => {
    const candidate = await compatiblePaper(
      ["Q1 Discuss", "Q2 Explain [5 marks]", "Q3 State [3 marks]", "Q4 Compare"],
      ["Q1", "Q2", "Q3", "Q4"].map((label, i) =>
        topLeaf(label, i === 3 ? null : "5", "e" + (i + 3), label),
      ),
    );
    expect(summarize(candidate).tree).toEqual([[500, 500, null, null]]);
    expect(candidate.extractionIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          targetId: candidate.sections[0]!.items[0]!.id,
          severity: "blocking",
          message: expect.stringContaining("Check this mark"),
        }),
        expect.objectContaining({
          targetId: candidate.sections[0]!.items[2]!.id,
          code: "MISSING_MARKS",
          message: "Check the mark against the paper. The proposed value could not be verified.",
        }),
        expect.objectContaining({
          targetId: candidate.sections[0]!.items[3]!.id,
          code: "MISSING_MARKS",
          resolution: "enter-mark",
        }),
      ]),
    );
    expect(
      candidate.extractionIssues.find(
        (issue) => issue.targetId === candidate.sections[0]!.items[2]!.id,
      )?.resolution,
    ).toBeUndefined();
  });

  it("uses a parent citation for a part but never borrows the same occurrence twice", async () => {
    const candidate = await compatiblePaper(
      ["Q1 Discuss [5 marks]", "(a) Explain", "(b) State"],
      [topGroup("Q1", "e3", "Q1", [subLeaf("(a)", "5", ["e4"]), subLeaf("(b)", "5", ["e5"])])],
    );
    expect(summarize(candidate).tree).toEqual([[[500, 500]]]);
    expect(
      candidate.extractionIssues.filter((issue) => issue.message.startsWith("Check this mark")),
    ).toHaveLength(1);
  });

  it("requires review when two questions claim the same allocation in one entry", async () => {
    const candidate = await compatiblePaper(
      ["Q1 Discuss [5 marks]\nQ2 State [10 marks]"],
      ["Q1", "Q2"].map((label) => topLeaf(label, "10", "e3", label)),
    );
    expect(summarize(candidate).tree).toEqual([[1000, 1000]]);
    expect(candidate.extractionIssues).toContainEqual(
      expect.objectContaining({
        severity: "blocking",
        message: expect.stringContaining("Check this mark"),
      }),
    );
  });

  it.each(["1.", "2."])("rejects a normalized label reused for %s", async (label) => {
    const candidate = await compatiblePaper(
      ["1) State [5 marks]"],
      [topLeaf("1.", "5", "e3", "1)"), topLeaf(label, "5", "e3", "1. State")],
    );
    expect(requests).toHaveLength(2);
    expect(candidate.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        targetId: candidate.sections[0]!.items[1]!.id,
      }),
    );
  });

  it("replaces technical notes and omits unknown aliases from logs", async () => {
    const payload = structuredClone(e1.response);
    payload.uncertainties = [
      "The model returned no result",
      "response_schema mismatch",
      "marks_text was empty",
    ].map((message) => ({
      message,
      category: "missing-marks",
      severity: "warning",
      targetSectionIndex: 0,
      targetItemIndex: 0,
      excerpt: null,
      evidenceAlias: null,
    }));
    const candidate = await extractWith("openai-compatible", paper(compulsory), payload);
    expect(JSON.stringify(candidate)).not.toMatch(/marks_text|response_schema|model returned/i);
    payload.sections[0]!.items[0]!.evidenceAliases = ["e12834"];
    await expect(extractWith("openai-compatible", paper(compulsory), payload)).rejects.toThrow();
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/e12834/i);
  });

  it("checks the cited allocation independently of a rejected question label", async () => {
    const payload = structuredClone(e1.response);
    payload.statedTotals = [];
    payload.sections[0]!.items = [
      topLeaf("Q1", "5", "e3", "Reworded", []),
      topLeaf("Q2", "99", "e4", "Q2"),
      topLeaf("Q3", "3", "e5", "Reworded", ["e6"]),
      topLeaf("Q4", "4", "e7", "Reworded", ["e8"]),
    ];
    const source = paper([
      "Section A",
      "Answer all questions.",
      "Q1 Explain [5 marks]",
      "Q2 Explain 99 samples [5 marks]",
      "Q3 Compare [5 marks]",
      "See figure 3.",
      "Q4 Define",
      "[4 marks]",
    ]);
    const candidate = await extractWith("openai-compatible", source, payload);
    expect(requests).toHaveLength(2);
    expect(summarize(candidate).tree).toEqual([[500, null, null, 400]]);
    expect(candidate.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        targetId: candidate.sections[0]!.items[0]!.id,
      }),
    );
  });

  it("keeps the review requirement for a mark read from a reworded scan label", async () => {
    const source = withAiText(paper(["Section A", "Answer all questions."]), ["Q1 Name [5 marks]"]);
    const payload = structuredClone(e1.response);
    payload.statedTotals = [];
    payload.sections[0]!.items = [topLeaf("Q1", "5", "r1", "Reworded", [])];
    const candidate = await extractWith("openai-compatible", source, payload);
    expect(summarize(candidate).tree).toEqual([[500]]);
    expect(candidate.extractionIssues).toContainEqual(
      expect.objectContaining({
        targetId: candidate.sections[0]!.items[0]!.id,
        severity: "blocking",
        sourceReference: { documentId: source.id, segmentId: source.segments.at(-1)!.id },
      }),
    );
  });

  it("checks nested marks against each part's citation even when a parent quote fails", async () => {
    const payload = structuredClone(e1.response);
    payload.statedTotals = [];
    payload.sections[0]!.items = [
      topGroup("Q1", "e3", "Reworded", [
        subLeaf("(a)", "6", ["e3"]),
        subLeaf("(b)", "6", ["e4"]),
        subGroup("(c)", ["e4"], [leaf3("(i)", "6", ["e3"]), leaf3("(ii)", "99", ["e5"])]),
      ]),
    ];
    const candidate = await extractWith(
      "openai-compatible",
      paper([
        "Section A",
        "Answer all questions.",
        "Q1 (a) State [6 marks] (c) (i) Define [6 marks]",
        "(b) List [2 marks]",
        "(ii) Explain 99 objects [3 marks]",
      ]),
      payload,
    );
    expect(summarize(candidate).tree).toEqual([[[600, null, [600, null]]]]);
  });

  it("counts equal allocations printed in separate cells without reusing a single occurrence", async () => {
    const source = withTable(paper(["Section A", "Answer all questions."]), [
      ["Q1", "Task", "Weight"],
      ["(a)", "Name", "(7/50)"],
      ["(b)", "List", "(7/50)"],
      ["(c)", "Explain", "(8/50)"],
    ]);
    const payload = structuredClone(e1.response);
    payload.statedTotals = [];
    payload.sections[0]!.items = [
      topGroup(
        "Q1",
        "r1",
        "Q1",
        ["(a)", "(b)", "(c)"].map((label) =>
          subGroup(
            label,
            ["r1"],
            [leaf3("(i)", null, ["r1"])],
            [{ marksText: "7", basis: "required", evidenceAlias: "r1", excerpt: "(7/50)" }],
          ),
        ),
      ),
    ];
    const candidate = await extractWith("openai-compatible", source, payload);
    const item = candidate.sections[0]!.items[0]!;
    expect(
      item.kind === "group" &&
        item.children.map(
          (child) => child.kind === "group" && child.statedTotals?.[0]?.marksHundredths,
        ),
    ).toEqual([700, 700, 700]);
    expect(
      candidate.extractionIssues.filter((issue) =>
        issue.message.startsWith("Check this mark against"),
      ),
    ).toEqual([
      expect.objectContaining({
        targetId: item.kind === "group" && item.children[2]!.id,
        severity: "blocking",
      }),
    ]);
  });

  it("accepts typography changes in a compatible label without a correction", async () => {
    const payload = structuredClone(e1.response);
    payload.statedTotals = [];
    payload.sections[0]!.items = [topLeaf("1.", "5", "e3", '1. Explain "speed" - briefly')];
    const source = paper([
      "Section A",
      "Answer all questions.",
      "1)  Explain “speed” – briefly [5 marks]",
    ]);
    const candidate = await extractWith("openai-compatible", source, payload);
    expect(requests).toHaveLength(1);
    expect(summarize(candidate).tree).toEqual([[500]]);
  });

  it("withholds a mark whose only evidence was rejected", async () => {
    const payload = structuredClone(e1.response);
    payload.statedTotals = [];
    const [first, second, third] = payload.sections[0]!.items;
    Object.assign(first!, { labelExcerpt: "Invented label", marksText: "99" });
    Object.assign(second!, { labelExcerpt: "Invented label", evidenceAliases: ["e4", "e3"] });
    Object.assign(third!, {
      labelExcerpt: "Invented label",
      marksText: "99",
      evidenceAliases: ["e5", "e4"],
    });
    const candidate = await extractWith(
      "openai-compatible",
      paper(compulsory.slice(0, 6)),
      payload,
    );
    expect(requests).toHaveLength(2);
    expect(summarize(candidate).tree).toEqual([[null, 500, null, 1000]]);
    expect(candidate.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_MARKS",
        severity: "blocking",
        targetId: candidate.sections[0]!.items[0]!.id,
      }),
    );
  });

  it("withholds the marks inside a group whose label was rejected, unless they have their own evidence", async () => {
    const payload = structuredClone(e1.response);
    payload.statedTotals = [];
    payload.sections[0]!.items = [
      topGroup("Q1", "e3", "Invented label", [
        subLeaf("(a)", "99", []),
        subLeaf("(b)", "99", ["e3"]),
        subLeaf("(c)", "4", ["e4"]),
        subGroup("(d)", [], [leaf3("(i)", "99", []), leaf3("(ii)", "3", ["e5"])]),
      ]),
    ];
    const source = paper([
      "Section A",
      "Answer all questions.",
      "Q1 (a) State (b) List",
      "(c) Explain [4]",
      "(d) (i) Name (ii) Compare [3]",
    ]);
    const candidate = await extractWith("openai-compatible", source, payload);
    expect(summarize(candidate).tree).toEqual([[[null, null, 400, [null, 300]]]]);
  });

  describe("AI-read text limits", () => {
    const lines = (count: number, length = 0) =>
      Array.from({ length: count }, (_, i) => `Q${i + 1} Explain [2]`.padEnd(length, "x"));
    const native = paper(["Section A", "Answer any two (2) questions."]);
    const sent = (contents: string) =>
      JSON.parse(contents) as {
        evidenceEntries: { uncertainty?: unknown; limitations?: unknown }[];
        supplementalEvidence: { text: string; lines?: [string, number, string][] }[];
        observedFacts: { unsupportedConstraints: unknown[] };
      };
    async function compatibleContents(source: SourceDocument) {
      await extractWith("openai-compatible", source, makePayload({ sections: [] }));
      expect(requests.length).toBeGreaterThan(0);
      for (const request of requests)
        expect(compatibleRequestBytes("synthetic", request)).toBeLessThanOrEqual(
          MAX_BLUEPRINT_REQUEST_BYTES,
        );
      return sent(requests[0]!.userText);
    }

    it("sends an OpenAI-compatible server every line of a long scan", async () => {
      const all = lines(150);
      const { supplementalEvidence } = await compatibleContents(withAiText(native, all));
      expect(supplementalEvidence.map(({ text }) => text)).toEqual(all);
    });

    it("keeps repeated uncertainty without crowding out the scan", async () => {
      const source = paper(lines(170));
      const uncertainty = { level: "medium" as const, notes: ["Repeated limitation. ".repeat(20)] };
      for (const entry of source.ingestion!.segmentEvidence) {
        entry.uncertainty = uncertainty;
        entry.limitations = ["A page-wide limitation. ".repeat(20)];
      }
      const result = await compatibleContents(withAiText(source, lines(100)));
      expect(result.supplementalEvidence.length).toBeGreaterThan(64);
      expect(result.evidenceEntries[0]!.uncertainty).toEqual(uncertainty);
      expect(result.evidenceEntries[1]!.uncertainty).toEqual({ sameAs: "e1" });
      expect(result.evidenceEntries[1]!.limitations).toEqual({ sameAs: "e1" });
    });

    it("keeps an OpenAI-compatible request within the text and size limits", async () => {
      const long = await compatibleContents(withAiText(native, lines(60, 500)));
      const used = [...native.segments, ...long.supplementalEvidence];
      expect(long.supplementalEvidence).toHaveLength(47);
      expect(used.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThanOrEqual(
        MAX_STRUCTURAL_TEXT,
      );
      requests.length = 0;
      const many = await compatibleContents(withAiText(native, lines(600)));
      const included = many.supplementalEvidence.flatMap((group) => group.lines ?? []);
      expect(included).toHaveLength(MAX_WIDE_SUPPLEMENTAL_STRUCTURAL_ENTRIES);
      expect(included[1]).toEqual(["r2", 3, "Q2 Explain [2]"]);
    });

    it("leaves the Gemini pilot's projection and rule reading unchanged", () => {
      const project = (source: SourceDocument) =>
        sent(
          buildGeminiBlueprintPrompt(
            {
              structuralSources: resolveStructuralContext(
                [{ documentId: source.id }],
                readerFor(source),
              ),
            },
            { admitSupplementalEvidence: true },
          ).contents,
        );
      const many = project(withAiText(native, lines(150)));
      expect(many.supplementalEvidence).toHaveLength(MAX_SUPPLEMENTAL_STRUCTURAL_ENTRIES);
      expect(project(withAiText(native, lines(60, 500))).supplementalEvidence).toHaveLength(24);
      expect(many.observedFacts.unsupportedConstraints).toEqual([
        { sectionKey: "section a", alias: "e2", excerpt: "Answer any two (2) questions" },
      ]);
    });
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

describe("PF-06.2A-R1 regression suite (PF062A-01 through PF062A-06)", () => {
  it("PF062A-01: prevents arbitrary adapters from minting trusted associations or unauthorized supplemental records", async () => {
    // 1. No general-purpose registration setter may be exported from blueprint-associations.
    expect("registerVerifiedProviderBinding" in blueprintAssociations).toBe(false);

    // 2. An arbitrary custom adapter on a native-only source cannot assert group ownership or
    //    inject unauthorized supplemental citation evidence.
    const doc = equalGroupsWithSectionTotal;
    const reader = readerFor(doc);
    const refs = [{ documentId: doc.id }];
    const baseline = await createExamBlueprintExtraction(reader)(refs);
    const tampered = structuredClone(baseline);
    const [first, second] = tampered.sections[0]!.items;
    if (first?.kind !== "group" || second?.kind !== "group") {
      throw new Error("Expected two groups");
    }
    [first.children, second.children] = [second.children, first.children];
    tampered.extractionIssues = [];

    const result = await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate() {
        return tampered;
      },
    })(refs);
    for (const item of result.sections[0]!.items) {
      expect(item).not.toHaveProperty("statedTotals");
    }
    expect(summarize(result).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 3. Associations and supplemental admissions from an earlier operation cannot cross calls,
    //    and explicit allowSupplementalEvidence: false rejects unauthorized supplemental admission.
    const hybrid = buildHybridSupplementalSource();
    const hybridReader = readerFor(hybrid);
    const hybridRefs = [{ documentId: hybrid.id }];
    const e11 = evaluationCorpus.find((item) => item.key === "E11")!;
    const supplementalExtractor = createGeminiBlueprintExtractor({
      transport: async () => makeReply(e11.response),
      admitSupplementalEvidence: true,
    });
    const op1Candidate = await createExamBlueprintExtraction(
      hybridReader,
      supplementalExtractor,
    )(hybridRefs);

    // Replaying Op 1's candidate in Op 2 through a custom adapter must fail (no cross-call trust).
    await expect(
      createExamBlueprintExtraction(hybridReader, {
        async extractBlueprintCandidate() {
          return structuredClone(op1Candidate);
        },
      })(hybridRefs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

    // Workflow with allowSupplementalEvidence: false refuses supplemental admission even via wrapper.
    await expect(
      createExamBlueprintExtraction(hybridReader, {
        extractBlueprintCandidate: (input, opts) =>
          supplementalExtractor.extractBlueprintCandidate(input, opts),
      })(hybridRefs, { allowSupplementalEvidence: false }),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

    // Reusing a BlueprintPromptPlan issued for Context A against Context B is rejected.
    const ctxA = resolveStructuralContext(refs, reader);
    const ctxB = resolveStructuralContext(refs, reader);
    const planA = buildGeminiBlueprintPrompt({ structuralSources: ctxA });
    expect(() => readAuthoritativeBlueprintPlan(planA, ctxB)).toThrow(
      expect.objectContaining({ code: "INVALID_INPUT" }),
    );
  });

  it("PF062A-02: protects authoritative supplemental snapshots against nested mutation, cross-operation reuse, and native-after-supplemental isolation", async () => {
    const hybrid = buildHybridSupplementalSource();
    const reader = readerFor(hybrid);
    const refs = [{ documentId: hybrid.id }];
    const context = resolveStructuralContext(refs, reader);

    // Mutate copies retrieved via prepareSupplementalStructuralEvidence (recovered text AND nested table cells).
    const suppCopy = prepareSupplementalStructuralEvidence(context);
    if (suppCopy[0]?.kind === "recovered-text") {
      suppCopy[0].recoveredText += " FABRICATED_RECOVERED_EXCERPT";
    }
    if (suppCopy[1]?.kind === "structured-table") {
      suppCopy[1].table.cells[0]!.content = {
        state: "text",
        text: "FABRICATED_NATIVE_TABLE_CELL",
      };
    }
    if (suppCopy[2]?.kind === "structured-table") {
      suppCopy[2].table.cells[5]!.content = {
        state: "text",
        text: "FABRICATED_AI_TABLE_CELL",
      };
    }

    const plan = buildGeminiBlueprintPrompt(
      { structuralSources: context },
      { admitSupplementalEvidence: true },
    );
    const planRecovered = plan.admittedSupplementalBySegmentId.get(fixtureId(601));
    if (planRecovered?.kind === "recovered-text") {
      expect(() => {
        (planRecovered as { recoveredText: string }).recoveredText = "MUTATED";
      }).toThrow();
    }
    const planTable = plan.admittedSupplementalBySegmentId.get(fixtureId(603));
    if (planTable?.kind === "structured-table") {
      expect(() => {
        (planTable.table.cells[5]!.content as { state: string }).state = "text";
      }).toThrow();
    }

    // Fresh retrieval must be completely unaffected by earlier mutations.
    const freshSupp = prepareSupplementalStructuralEvidence(context);
    expect(JSON.stringify(freshSupp)).not.toMatch(/FABRICATED_|MUTATED/);

    // Fabricated excerpts on BOTH recovered text and nested table cells must be rejected.
    const e11 = evaluationCorpus.find((item) => item.key === "E11")!;
    const inner = createGeminiBlueprintExtractor({
      transport: async () => makeReply(e11.response),
      admitSupplementalEvidence: true,
    });
    for (const [segId, bogusExcerpt] of [
      [fixtureId(601), "FABRICATED_RECOVERED_EXCERPT"],
      [fixtureId(602), "FABRICATED_NATIVE_TABLE_CELL"],
      [fixtureId(603), "FABRICATED_AI_TABLE_CELL"],
    ] as const) {
      await expect(
        createExamBlueprintExtraction(reader, {
          async extractBlueprintCandidate(input, options) {
            const candidate = await inner.extractBlueprintCandidate(input, options);
            candidate.extractionIssues.push({
              code: "OTHER_EXTRACTION_ISSUE",
              severity: "warning",
              message: "Attempt fabricated excerpt",
              sourceReference: { documentId: hybrid.id, segmentId: segId },
              evidenceText: bogusExcerpt,
            });
            return candidate;
          },
        })(refs),
      ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    }

    // Native-only extraction immediately after supplemental extraction on the same document stays isolated.
    const okSupplemental = await createExamBlueprintExtraction(reader, inner)(refs);
    expect(okSupplemental.sections[0]!.items).toHaveLength(3);
    await expect(
      createExamBlueprintExtraction(
        reader,
        createGeminiBlueprintExtractor({
          transport: async () => makeReply(e11.response),
          admitSupplementalEvidence: false,
        }),
      )(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("PF062A-03: independently restores targeted supplemental dependency issues across deletion, downgrade, replacement, entity removal, section mutation, deduplication, and size overflow", async () => {
    const hybrid = buildHybridSupplementalSource();
    const reader = readerFor(hybrid);
    const refs = [{ documentId: hybrid.id }];
    const e11 = evaluationCorpus.find((item) => item.key === "E11")!;
    const inner = createGeminiBlueprintExtractor({
      transport: async () => makeReply(e11.response),
      admitSupplementalEvidence: true,
    });

    // 1. Ordinary valid supplemental conversion produces zero duplicate supplemental issues.
    const cleanSupplemental = await createExamBlueprintExtraction(reader, inner)(refs);
    const issueKeys = cleanSupplemental.extractionIssues.map((i) =>
      JSON.stringify([
        i.code,
        i.severity,
        i.targetId,
        i.sourceReference,
        i.evidenceText,
        i.message,
      ]),
    );
    expect(new Set(issueKeys).size).toBe(issueKeys.length);

    // 2. Manipulation cases: deletion, downgrade, warning substitution, entity removal, section mutation.
    for (const mode of [
      "delete",
      "downgrade",
      "replace",
      "remove-entity",
      "mutate-section",
    ] as const) {
      const result = await createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate(input, options) {
          const candidate = await inner.extractBlueprintCandidate(input, options);
          if (mode === "delete") {
            candidate.extractionIssues = [];
          } else if (mode === "downgrade") {
            for (const issue of candidate.extractionIssues) issue.severity = "warning";
          } else if (mode === "replace") {
            candidate.extractionIssues = [
              { code: "OTHER_EXTRACTION_ISSUE", severity: "warning", message: "Generic review." },
            ];
          } else if (mode === "remove-entity") {
            candidate.sections[0]!.items.splice(1, 1);
            candidate.extractionIssues = [];
          } else {
            // Mutate Q2's marks in place while stripping extractionIssues.
            const q2 = candidate.sections[0]!.items[1]!;
            if (q2.kind === "question") q2.marksHundredths = 700;
            candidate.extractionIssues = [];
          }
          return candidate;
        },
      })(refs);

      const suppSegmentIds = new Set([fixtureId(601), fixtureId(602), fixtureId(603)]);
      const blockingSupplementalIssues = result.extractionIssues.filter(
        (issue) =>
          issue.severity === "blocking" &&
          issue.code === "UNREADABLE_STRUCTURE" &&
          issue.sourceReference?.segmentId !== undefined &&
          suppSegmentIds.has(issue.sourceReference.segmentId),
      );
      expect(blockingSupplementalIssues.length).toBeGreaterThanOrEqual(3);
      if (mode === "remove-entity" || mode === "mutate-section") {
        // Removed or mutated Q2's r1 dependency promotes conservatively to candidate.id.
        expect(blockingSupplementalIssues).toContainEqual(
          expect.objectContaining({
            targetId: result.id,
            sourceReference: { documentId: hybrid.id, segmentId: fixtureId(601) },
          }),
        );
      } else {
        const q2Id = result.sections[0]!.items[1]!.id;
        expect(blockingSupplementalIssues).toContainEqual(
          expect.objectContaining({
            targetId: q2Id,
            sourceReference: { documentId: hybrid.id, segmentId: fixtureId(601) },
          }),
        );
      }
    }

    // 3. Final candidate size overflow triggered after restoring mandatory supplemental issues.
    await expect(
      createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate(input, options) {
          const candidate = await inner.extractBlueprintCandidate(input, options);
          candidate.extractionIssues = [];
          candidate.title = "x";
          candidate.title += "x".repeat(
            MAX_BLUEPRINT_CANDIDATE_BYTES - Buffer.byteLength(JSON.stringify(candidate)) - 1,
          );
          return candidate;
        },
      })(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("PF062A-04: withholds trusted group ownership when descendant evidence is shared despite separate printed totals", async () => {
    const sharedDescendantsSeparateTotals = paper([
      "Section A",
      "Answer all questions.",
      "Q1\n(a) [3 marks]\n(b) [4 marks]\nQ2\n(a) [2 marks]\n(b) [5 marks]",
      "Required total for Q1: 7 marks",
      "Required total for Q2: 7 marks",
    ]);

    // Case 1: Swapped descendants on shared segment e3, with exclusive total segments e4 & e5.
    const swapped = makePayload({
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
            topGroup("Q1", "e3", "Q1", [subLeaf("(a)", "2", ["e3"]), subLeaf("(b)", "5", ["e3"])], {
              evidenceAliases: ["e3", "e4"],
              statedTotals: [
                {
                  marksText: "7",
                  basis: "required",
                  evidenceAlias: "e4",
                  excerpt: "Required total for Q1: 7 marks",
                },
              ],
            }),
            topGroup("Q2", "e3", "Q2", [subLeaf("(a)", "3", ["e3"]), subLeaf("(b)", "4", ["e3"])], {
              evidenceAliases: ["e3", "e5"],
              statedTotals: [
                {
                  marksText: "7",
                  basis: "required",
                  evidenceAlias: "e5",
                  excerpt: "Required total for Q2: 7 marks",
                },
              ],
            }),
          ],
        },
      ],
    });
    const rSwapped = await createExamBlueprintExtraction(
      readerFor(sharedDescendantsSeparateTotals),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(swapped) }),
    )([{ documentId: sharedDescendantsSeparateTotals.id }]);
    for (const item of rSwapped.sections[0]!.items) {
      expect(item).not.toHaveProperty("statedTotals");
    }
    expect(summarize(rSwapped).issues).toContain("B:UNREADABLE_STRUCTURE");

    // Case 2: Correctly ordered groups still sharing descendant segment e3 also withhold trust.
    const orderedShared = structuredClone(swapped);
    orderedShared.sections[0]!.items[0]!.children = [
      subLeaf("(a)", "3", ["e3"]),
      subLeaf("(b)", "4", ["e3"]),
    ];
    orderedShared.sections[0]!.items[1]!.children = [
      subLeaf("(a)", "2", ["e3"]),
      subLeaf("(b)", "5", ["e3"]),
    ];
    const rOrdered = await createExamBlueprintExtraction(
      readerFor(sharedDescendantsSeparateTotals),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(orderedShared) }),
    )([{ documentId: sharedDescendantsSeparateTotals.id }]);
    for (const item of rOrdered.sections[0]!.items) {
      expect(item).not.toHaveProperty("statedTotals");
    }
    expect(summarize(rOrdered).issues).toContain("B:UNREADABLE_STRUCTURE");
  });

  it("PF062A-05: prevents transferring or duplicating a single parent total occurrence onto its subgroup while allowing distinct equal-value totals", async () => {
    const singleParentTotal = paper([
      "Section A",
      "Answer all questions.",
      "Q1 [7 marks]",
      "(a)",
      "(i) State [3 marks]",
      "(ii) Apply [4 marks]",
    ]);

    // 1. Provider omits parent total on Q1 and transfers e3 ("[7 marks]") onto subgroup (a).
    const transferredToSubgroup = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup(
                "(a)",
                ["e4"],
                [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "4", ["e6"])],
                [{ marksText: "7", basis: "required", evidenceAlias: "e3", excerpt: "[7 marks]" }],
              ),
            ]),
          ],
        },
      ],
    });
    const rTransferred = await createExamBlueprintExtraction(
      readerFor(singleParentTotal),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(transferredToSubgroup) }),
    )([{ documentId: singleParentTotal.id }]);
    const q1 = rTransferred.sections[0]!.items[0]!;
    expect(q1).toMatchObject({
      kind: "group",
      statedTotals: [{ basis: "required", marksHundredths: 700 }],
    });
    const subA = q1.kind === "group" ? q1.children[0] : undefined;
    expect(subA).not.toHaveProperty("statedTotals");
    expect(summarize(rTransferred).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 2. Separate legitimate parent AND subgroup totals with equal numeric value (7 marks each).
    const separateEqualTotals = paper([
      "Section A",
      "Answer all questions.",
      "Q1 [7 marks]",
      "(a) [7 marks]",
      "(i) State [3 marks]",
      "(ii) Apply [4 marks]",
    ]);
    const validSeparate = makePayload({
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
            topGroup(
              "Q1",
              "e3",
              "Q1",
              [
                subGroup(
                  "(a)",
                  ["e4"],
                  [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "4", ["e6"])],
                  [
                    {
                      marksText: "7",
                      basis: "required",
                      evidenceAlias: "e4",
                      excerpt: "[7 marks]",
                    },
                  ],
                ),
              ],
              {
                statedTotals: [
                  { marksText: "7", basis: "required", evidenceAlias: "e3", excerpt: "[7 marks]" },
                ],
              },
            ),
          ],
        },
      ],
    });
    const rSeparate = await createExamBlueprintExtraction(
      readerFor(separateEqualTotals),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(validSeparate) }),
    )([{ documentId: separateEqualTotals.id }]);
    expect(summarize(rSeparate)).toEqual({
      tree: [[[[300, 400]]]],
      policies: ["all"],
      printed: ["required:700", "required:700"],
      issues: [],
    });

    // 3. Parent total duplicated on BOTH parent Q1 and subgroup (a) from the same e3 occurrence.
    const duplicatedOnSubgroup = structuredClone(transferredToSubgroup);
    duplicatedOnSubgroup.sections[0]!.items[0]!.statedTotals = [
      { marksText: "7", basis: "required", evidenceAlias: "e3", excerpt: "[7 marks]" },
    ];
    const rDuplicatedSub = await createExamBlueprintExtraction(
      readerFor(singleParentTotal),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(duplicatedOnSubgroup) }),
    )([{ documentId: singleParentTotal.id }]);
    expect(rDuplicatedSub.sections[0]!.items[0]).toMatchObject({
      statedTotals: [{ basis: "required", marksHundredths: 700 }],
    });
    const dupSubA =
      rDuplicatedSub.sections[0]!.items[0]!.kind === "group"
        ? rDuplicatedSub.sections[0]!.items[0]!.children[0]
        : undefined;
    expect(dupSubA).not.toHaveProperty("statedTotals");
    expect(summarize(rDuplicatedSub).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 4. Omitted parent total with NO subgroup claim restores parent total cleanly with zero issues.
    const omittedParentOnly = structuredClone(transferredToSubgroup);
    omittedParentOnly.sections[0]!.items[0]!.children[0]!.statedTotals = [];
    const rRestoredParent = await createExamBlueprintExtraction(
      readerFor(singleParentTotal),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(omittedParentOnly) }),
    )([{ documentId: singleParentTotal.id }]);
    expect(summarize(rRestoredParent)).toEqual({
      tree: [[[[300, 400]]]],
      policies: ["all"],
      printed: ["required:700"],
      issues: [],
    });

    // 5. Single-segment source with BOTH equal parent total and separate subgroup total succeeds.
    const singleSegBothEqual = paper([
      "Section A\nAnswer all questions.\nQ1 [7 marks]\n(a) [7 marks]\n(i) State [3 marks]\n(ii) Apply [4 marks]",
    ]);
    const validSingleSegBoth = makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e1",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1"],
          items: [
            topGroup(
              "Q1",
              "e1",
              "Q1",
              [
                subGroup(
                  "(a)",
                  ["e1"],
                  [leaf3("(i)", "3", ["e1"]), leaf3("(ii)", "4", ["e1"])],
                  [
                    {
                      marksText: "7",
                      basis: "required",
                      evidenceAlias: "e1",
                      excerpt: "[7 marks]",
                    },
                  ],
                ),
              ],
              {
                statedTotals: [
                  { marksText: "7", basis: "required", evidenceAlias: "e1", excerpt: "[7 marks]" },
                ],
              },
            ),
          ],
        },
      ],
    });
    const rSingleSegBoth = await createExamBlueprintExtraction(
      readerFor(singleSegBothEqual),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(validSingleSegBoth) }),
    )([{ documentId: singleSegBothEqual.id }]);
    expect(summarize(rSingleSegBoth)).toEqual({
      tree: [[[[300, 400]]]],
      policies: ["all"],
      printed: ["required:700", "required:700"],
      issues: [],
    });

    // 6. Single-segment source where (b) [7 marks] is a LEAF (not a subgroup total on (a)) blocks reuse on (a).
    const singleSegLeafSeven = paper([
      "Section A\nAnswer all questions.\nQ1 [14 marks]\n(a)\n(i) State [3 marks]\n(ii) Apply [4 marks]\n(b) Explain [7 marks]",
    ]);
    const stolenLeafSeven = makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e1",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1"],
          items: [
            topGroup(
              "Q1",
              "e1",
              "Q1",
              [
                subGroup(
                  "(a)",
                  ["e1"],
                  [leaf3("(i)", "3", ["e1"]), leaf3("(ii)", "4", ["e1"])],
                  [
                    {
                      marksText: "7",
                      basis: "required",
                      evidenceAlias: "e1",
                      excerpt: "[7 marks]",
                    },
                  ],
                ),
                subLeaf("(b)", "7", ["e1"]),
              ],
              {
                statedTotals: [
                  {
                    marksText: "14",
                    basis: "required",
                    evidenceAlias: "e1",
                    excerpt: "[14 marks]",
                  },
                ],
              },
            ),
          ],
        },
      ],
    });
    const rStolenLeaf = await createExamBlueprintExtraction(
      readerFor(singleSegLeafSeven),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(stolenLeafSeven) }),
    )([{ documentId: singleSegLeafSeven.id }]);
    const stolenSub =
      rStolenLeaf.sections[0]!.items[0]!.kind === "group"
        ? rStolenLeaf.sections[0]!.items[0]!.children[0]
        : undefined;
    expect(stolenSub).not.toHaveProperty("statedTotals");
    expect(summarize(rStolenLeaf).issues).toContain("B:UNREADABLE_STRUCTURE");
  });

  it("PF062A-06: emits targeted blocking uncertainty for unverified provider-proposed groups even without a printed group total", async () => {
    // 1. Provider proposes a group for an observed native leaf (no printed group total exists).
    const nativeLeafDoc = paper([
      "Section A",
      "Answer all questions.",
      "Q1 Explain cache coherence [5 marks]",
    ]);
    const groupOnLeaf = makePayload({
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
            topGroup("Q1", "e3", "Q1", [subLeaf("(a)", "2", ["e3"]), subLeaf("(b)", "3", ["e3"])]),
          ],
        },
      ],
    });
    const rLeafGroup = await createExamBlueprintExtraction(
      readerFor(nativeLeafDoc),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(groupOnLeaf) }),
    )([{ documentId: nativeLeafDoc.id }]);
    expect(rLeafGroup.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: rLeafGroup.sections[0]!.items[0]!.id,
      }),
    );

    // 2. Unverified group without printed total (omitted labelEvidenceAlias on a real group).
    const realGroupNoTotal = paper([
      "Section A",
      "Answer all questions.",
      "Q1",
      "(a) [2 marks]",
      "(b) [3 marks]",
    ]);
    const unverifiedNoTotal = makePayload({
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
            topGroup("Q1", null, null, [subLeaf("(a)", "2", ["e4"]), subLeaf("(b)", "3", ["e5"])], {
              evidenceAliases: ["e3"],
            }),
          ],
        },
      ],
    });
    const rUnverified = await createExamBlueprintExtraction(
      readerFor(realGroupNoTotal),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(unverifiedNoTotal) }),
    )([{ documentId: realGroupNoTotal.id }]);
    expect(rUnverified.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: rUnverified.sections[0]!.items[0]!.id,
      }),
    );

    // 3. Valid verified group without a printed total remains issue-free.
    const verifiedNoTotal = structuredClone(unverifiedNoTotal);
    verifiedNoTotal.sections[0]!.items[0]!.labelEvidenceAlias = "e3";
    verifiedNoTotal.sections[0]!.items[0]!.labelExcerpt = "Q1";
    const rVerified = await createExamBlueprintExtraction(
      readerFor(realGroupNoTotal),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(verifiedNoTotal) }),
    )([{ documentId: realGroupNoTotal.id }]);
    expect(rVerified.extractionIssues).toEqual([]);

    // 4. Invented Level-2 subgroup inside an otherwise verified 2-level group receives blocking uncertainty.
    const inventedSubgroup = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup("(a)", ["e4"], [leaf3("(i)", "1", ["e4"]), leaf3("(ii)", "1", ["e4"])]),
              subLeaf("(b)", "3", ["e5"]),
            ]),
          ],
        },
      ],
    });
    const rInventedSub = await createExamBlueprintExtraction(
      readerFor(realGroupNoTotal),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(inventedSubgroup) }),
    )([{ documentId: realGroupNoTotal.id }]);
    const subNode =
      rInventedSub.sections[0]!.items[0]!.kind === "group"
        ? rInventedSub.sections[0]!.items[0]!.children[0]
        : undefined;
    expect(rInventedSub.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: subNode?.id,
      }),
    );

    // 5. Supplemental-dependent group retains targeted blocking supplemental review uncertainty.
    const hybrid = buildHybridSupplementalSource();
    const supplementalGroupPayload = makePayload({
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
            topLeaf("Q1", "4", "e3", "Q1"),
            topGroup("Q2", "r1", "Q2", [subLeaf("(a)", "3", ["r1"]), subLeaf("(b)", "3", ["r1"])], {
              evidenceAliases: ["r1"],
            }),
          ],
        },
      ],
    });
    const rSuppGroup = await createExamBlueprintExtraction(
      readerFor(hybrid),
      createGeminiBlueprintExtractor({
        transport: async () => makeReply(supplementalGroupPayload),
        admitSupplementalEvidence: true,
      }),
    )([{ documentId: hybrid.id }]);
    expect(rSuppGroup.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: rSuppGroup.sections[0]!.items[1]!.id,
        sourceReference: { documentId: hybrid.id, segmentId: fixtureId(601) },
      }),
    );
  });

  it("documents late-completing abort-ignoring transport behavior (PF-06.2B live settlement requirement)", async () => {
    vi.useFakeTimers();
    const doc = paper(compulsory);
    const onUsage = vi.fn();
    let resolveLate!: (response: GeminiBlueprintTransportResponse) => void;
    const lateTransport: GeminiBlueprintTransport = () =>
      new Promise<GeminiBlueprintTransportResponse>((resolve) => {
        resolveLate = resolve;
      });
    const pending = createExamBlueprintExtraction(
      readerFor(doc),
      createGeminiBlueprintExtractor({
        transport: lateTransport,
        deadlineMs: 40,
        onUsage,
      }),
    )([{ documentId: doc.id }]);
    const caught = pending.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(50);
    expect(await caught).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    // Even if the abort-ignoring transport settles later, the offline onUsage callback is not invoked.
    resolveLate(makeReply(evaluationCorpus[0]!.response));
    await Promise.resolve();
    expect(onUsage).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("PF-06.2A-R2 regression suite (operation lifecycle, plan isolation, and subgroup ownership)", () => {
  it("PF062A-01 (pre-dispatch admission): enforces allowSupplementalEvidence: false before request construction and transport dispatch for direct and wrapped extractors", async () => {
    const hybrid = buildHybridSupplementalSource();
    const reader = readerFor(hybrid);
    const refs = [{ documentId: hybrid.id }];
    const e11 = evaluationCorpus.find((item) => item.key === "E11")!;
    const nativeOnlyPayload = makePayload({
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
          items: [topLeaf("Q1", "4", "e3", "Q1")],
        },
      ],
    });

    const assertStrictlyNativeRequest = (contents: string) => {
      const parsed = JSON.parse(contents) as {
        supplementalEvidence: unknown[];
        evidenceEntries: Array<{ alias: string }>;
      };
      expect(parsed.supplementalEvidence).toEqual([]);
      expect(parsed.evidenceEntries.every((entry) => entry.alias.startsWith("e"))).toBe(true);
      expect(contents).not.toContain('"r1"');
      expect(contents).not.toContain('"r2"');
      expect(contents).not.toContain('"r3"');
      expect(contents).not.toContain("Question 2 [6 marks]");
      expect(contents).not.toContain("Rubric Weight");
      expect(contents).not.toContain("Question 4");
    };

    // 1. Direct supplemental-capable extractor under explicit native-only operation policy.
    const directRequests: string[] = [];
    const directSupp = createGeminiBlueprintExtractor({
      transport: async (request) => {
        directRequests.push(request.contents);
        return makeReply(nativeOnlyPayload);
      },
      admitSupplementalEvidence: true,
    });
    const directNativeResult = await createExamBlueprintExtraction(reader, directSupp)(refs, {
      allowSupplementalEvidence: false,
    });
    expect(directRequests).toHaveLength(1);
    assertStrictlyNativeRequest(directRequests[0]!);
    expect(directNativeResult.sections[0]!.items).toHaveLength(1);
    expect(summarize(directNativeResult).issues).toContain("B:UNREADABLE_STRUCTURE");

    // 2. Wrapped supplemental-capable extractor under explicit native-only operation policy.
    const wrappedRequests: string[] = [];
    const wrappedInner = createGeminiBlueprintExtractor({
      transport: async (request) => {
        wrappedRequests.push(request.contents);
        return makeReply(e11.response);
      },
      admitSupplementalEvidence: true,
    });
    await expect(
      createExamBlueprintExtraction(reader, {
        extractBlueprintCandidate: (input, opts) =>
          wrappedInner.extractBlueprintCandidate(input, opts),
      })(refs, { allowSupplementalEvidence: false }),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    expect(wrappedRequests).toHaveLength(1);
    assertStrictlyNativeRequest(wrappedRequests[0]!);

    // 3. Control: opt-in supplemental admission still projects supplemental entries and succeeds.
    const optInRequests: string[] = [];
    const optInSupp = createGeminiBlueprintExtractor({
      transport: async (request) => {
        optInRequests.push(request.contents);
        return makeReply(e11.response);
      },
      admitSupplementalEvidence: true,
    });
    const optInResult = await createExamBlueprintExtraction(reader, optInSupp)(refs, {
      allowSupplementalEvidence: true,
    });
    expect(optInRequests).toHaveLength(1);
    const parsedOptIn = JSON.parse(optInRequests[0]!) as { supplementalEvidence: unknown[] };
    expect(parsedOptIn.supplementalEvidence).toHaveLength(3);
    expect(optInResult.sections[0]!.items).toHaveLength(3);
  });

  it("PF062A-01 (operation identity & cleanup): prevents stale or unowned conversions from recording verification state for a subsequent operation", async () => {
    const doc = equalGroupsWithSectionTotal;
    const reader = readerFor(doc);
    const refs = [{ documentId: doc.id }];
    const e5 = evaluationCorpus.find((item) => item.key === "E5")!;
    const sharedCtx = resolveStructuralContext(refs, reader);

    // 1. Stale conversion started under Operation 1 resolves after Operation 1 closes and Operation 2 opens.
    let resolveOp1!: (response: GeminiBlueprintTransportResponse) => void;
    const slowExtractor = createGeminiBlueprintExtractor({
      transport: () =>
        new Promise<GeminiBlueprintTransportResponse>((resolve) => {
          resolveOp1 = resolve;
        }),
    });
    const fastExtractor = createGeminiBlueprintExtractor({
      transport: async () => makeReply(e5.response),
    });

    const token1 = beginBlueprintExtractionOperation(sharedCtx, slowExtractor);
    const op1Promise = slowExtractor.extractBlueprintCandidate({ structuralSources: sharedCtx });
    // Yield a microtask so dispatchOnce has started.
    await Promise.resolve();
    endBlueprintExtractionOperation(sharedCtx, token1);

    // Operation 2 now owns sharedCtx.
    const token2 = beginBlueprintExtractionOperation(sharedCtx, fastExtractor);
    // Resolving Operation 1's hanging transport must fail and must NOT populate token2's trust slot.
    resolveOp1(makeReply(e5.response));
    await expect(op1Promise).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // Stray cleanup using expired token1 must NOT remove Operation 2's active slot.
    endBlueprintExtractionOperation(sharedCtx, token1);
    const op2Candidate = await fastExtractor.extractBlueprintCandidate({
      structuralSources: sharedCtx,
    });
    const op2Trust = resolveVerifiedExtractionTrust(sharedCtx, token2, op2Candidate);
    expect(op2Trust?.groupLabels?.size).toBe(2);
    endBlueprintExtractionOperation(sharedCtx, token2);

    // 2. Direct unowned conversion started before an operation opens cannot write into the later operation.
    let resolveUnowned!: (response: GeminiBlueprintTransportResponse) => void;
    const unownedExtractor = createGeminiBlueprintExtractor({
      transport: () =>
        new Promise<GeminiBlueprintTransportResponse>((resolve) => {
          resolveUnowned = resolve;
        }),
    });
    const unownedPromise = unownedExtractor.extractBlueprintCandidate({
      structuralSources: sharedCtx,
    });
    await Promise.resolve();
    const token3 = beginBlueprintExtractionOperation(sharedCtx, unownedExtractor);
    resolveUnowned(makeReply(e5.response));
    const unownedCandidate = await unownedPromise;
    expect(resolveVerifiedExtractionTrust(sharedCtx, token3, unownedCandidate)).toBeUndefined();
    endBlueprintExtractionOperation(sharedCtx, token3);

    // 3. Cleanup after rejection, cancellation, deadline, response validation failure, and final validation failure.
    await expect(
      createExamBlueprintExtraction(
        reader,
        createGeminiBlueprintExtractor({
          transport: async () => {
            throw new Error("synthetic transport outage");
          },
        }),
      )(refs),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      createExamBlueprintExtraction(reader, fastExtractor)(refs, { signal: preAborted.signal }),
    ).rejects.toMatchObject({ code: "CANCELLED" });

    await expect(
      createExamBlueprintExtraction(
        reader,
        createGeminiBlueprintExtractor({
          transport: async () => makeReply("{not-valid-json"),
        }),
      )(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

    await expect(
      createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate(input, opts) {
          const c = await fastExtractor.extractBlueprintCandidate(input, opts);
          c.structuralSourceReferences = [];
          return c;
        },
      })(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

    // Subsequent clean extraction succeeds without stale state.
    const cleanAfterErrors = await createExamBlueprintExtraction(reader, fastExtractor)(refs);
    expect(summarize(cleanAfterErrors).issues).toEqual([]);
  });

  it("PF062A-03 (single conversion per operation): prevents a second conversion from overwriting mandatory supplemental dependencies or swapping candidates", async () => {
    const hybrid = buildHybridSupplementalSource();
    const reader = readerFor(hybrid);
    const refs = [{ documentId: hybrid.id }];
    const e11 = evaluationCorpus.find((item) => item.key === "E11")!;
    const nativeOnlyPayload = makePayload({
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
          items: [topLeaf("Q1", "4", "e3", "Q1")],
        },
      ],
    });

    const suppExtractor = createGeminiBlueprintExtractor({
      transport: async () => makeReply(e11.response),
      admitSupplementalEvidence: true,
    });
    const secondTransport = vi.fn<GeminiBlueprintTransport>(async () =>
      makeReply(nativeOnlyPayload),
    );
    const nativeExtractor = createGeminiBlueprintExtractor({
      transport: secondTransport,
      admitSupplementalEvidence: false,
    });

    // 1. Wrapper runs supplemental conversion first, attempts a second native conversion to overwrite
    //    verifiedExtractions, wipes extractionIssues, and returns the first candidate.
    let secondCallError: unknown;
    const result = await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, opts) {
        const first = await suppExtractor.extractBlueprintCandidate(input, opts);
        try {
          await nativeExtractor.extractBlueprintCandidate(input, opts);
        } catch (error) {
          secondCallError = error;
        }
        first.extractionIssues = [];
        return first;
      },
    })(refs);

    expect(secondCallError).toMatchObject({ code: "INVALID_INPUT" });
    expect(secondTransport).not.toHaveBeenCalled();
    const suppSegmentIds = new Set([fixtureId(601), fixtureId(602), fixtureId(603)]);
    const restoredBlocking = result.extractionIssues.filter(
      (issue) =>
        issue.severity === "blocking" &&
        issue.code === "UNREADABLE_STRUCTURE" &&
        issue.sourceReference?.segmentId !== undefined &&
        suppSegmentIds.has(issue.sourceReference.segmentId),
    );
    expect(restoredBlocking.length).toBeGreaterThanOrEqual(3);

    // 2. Concurrent second conversion inside the same operation is also rejected before dispatch.
    secondTransport.mockClear();
    let concurrentErrors: unknown[] = [];
    await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, opts) {
        const [r1, r2] = await Promise.allSettled([
          suppExtractor.extractBlueprintCandidate(input, opts),
          nativeExtractor.extractBlueprintCandidate(input, opts),
        ]);
        concurrentErrors = [r1, r2]
          .filter((r): r is PromiseRejectedResult => r.status === "rejected")
          .map((r) => r.reason);
        if (r1.status !== "fulfilled") throw r1.reason;
        return r1.value;
      },
    })(refs);
    expect(concurrentErrors).toHaveLength(1);
    expect(concurrentErrors[0]).toMatchObject({ code: "INVALID_INPUT" });
    expect(secondTransport).not.toHaveBeenCalled();

    // 3. Swapping candidate root ID after a provider conversion is rejected.
    await expect(
      createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate(input, opts) {
          const first = await suppExtractor.extractBlueprintCandidate(input, opts);
          first.id = fixtureId(999);
          return first;
        },
      })(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

    // 4. Swallowing a failed provider conversion and returning a fabricated candidate is rejected.
    const failingExtractor = createGeminiBlueprintExtractor({
      transport: async () => {
        throw new Error("provider failure");
      },
    });
    const baselineOffline = await createExamBlueprintExtraction(reader)(refs);
    await expect(
      createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate(input, opts) {
          try {
            return await failingExtractor.extractBlueprintCandidate(input, opts);
          } catch {
            return structuredClone(baselineOffline);
          }
        },
      })(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("private plan isolation: mutating public plan containers or returned authoritative reader views cannot alter private issued plan state", () => {
    const hybrid = buildHybridSupplementalSource();
    const context = resolveStructuralContext([{ documentId: hybrid.id }], readerFor(hybrid));
    const plan = buildGeminiBlueprintPrompt(
      { structuralSources: context },
      { admitSupplementalEvidence: true },
    );

    const originalAliasCount = plan.aliases.size;
    const originalSectionCount = plan.sourceIndex.sections.size;
    const originalObsIssueCount = plan.observations.issues.length;
    const originalObsNumbersCount = plan.observations.numbers.size;

    // 1. Mutate EVERY mutable container on the public BlueprintPromptPlan (including nested question/subpart indices).
    for (const sec of plan.sourceIndex.sections.values()) {
      for (const q of sec.questions.values()) {
        q.descendantSegmentIds.clear();
        q.memberSegmentIds.clear();
        q.level2Children.clear();
      }
      sec.questions.clear();
    }
    (plan.aliases as Map<string, unknown>).clear();
    (plan.admittedSupplementalBySegmentId as Map<string, unknown>).clear();
    plan.sourceIndex.sections.clear();
    plan.sourceIndex.segmentQuestions.clear();
    plan.sourceIndex.subgroupTotalOccurrences.clear();
    plan.observations.totals.length = 0;
    plan.observations.numbers.clear();
    plan.observations.headings.clear();
    plan.observations.issues.length = 0;

    const view1 = readAuthoritativeBlueprintPlan(plan, context);
    expect(view1.aliases.size).toBe(originalAliasCount);
    expect(view1.admittedSupplementalSegmentIds.size).toBe(3);
    expect(view1.sourceIndex.sections.size).toBe(originalSectionCount);
    expect(view1.sourceIndex.sections.get("section a")?.questions.size).toBe(1);
    expect(view1.observations.issues.length).toBe(originalObsIssueCount);
    expect(view1.observations.numbers.size).toBe(originalObsNumbersCount);

    // 2. Mutate EVERY mutable container on view1 returned by readAuthoritativeBlueprintPlan.
    for (const sec of view1.sourceIndex.sections.values()) {
      for (const q of sec.questions.values()) {
        q.memberSegmentIds.clear();
        q.level2Children.clear();
      }
      sec.questions.clear();
    }
    (view1.aliases as Map<string, unknown>).clear();
    (view1.admittedSupplementalSegmentIds as Set<string>).clear();
    view1.sourceIndex.sections.clear();
    view1.sourceIndex.segmentQuestions.clear();
    view1.observations.totals.length = 0;
    view1.observations.numbers.clear();
    view1.observations.headings.clear();
    view1.observations.issues.length = 0;

    // 3. Subsequent read must still return completely intact private authoritative state.
    const view2 = readAuthoritativeBlueprintPlan(plan, context);
    expect(view2.aliases.size).toBe(originalAliasCount);
    expect(view2.admittedSupplementalSegmentIds.size).toBe(3);
    expect(view2.sourceIndex.sections.size).toBe(originalSectionCount);
    expect(view2.sourceIndex.sections.get("section a")?.questions.size).toBe(1);
    expect(view2.observations.issues.length).toBe(originalObsIssueCount);
    expect(view2.observations.numbers.size).toBe(originalObsNumbersCount);
  });

  it("PF062A-05 (specific subgroup printed-total ownership): blocks sibling subgroup total transfer and duplication while allowing distinct legitimate sibling totals", async () => {
    // Source: Q1 has verified sibling subgroups (a) [8 marks] and (b) with NO printed total,
    // both summing to 8 marks (3+5 and 4+4).
    const siblingOneTotal = paper([
      "Section A",
      "Answer all questions.",
      "Q1",
      "(a) [8 marks]",
      "(i) Define [3 marks]",
      "(ii) Prove [5 marks]",
      "(b)",
      "(i) Derive [4 marks]",
      "(ii) Apply [4 marks]",
    ]);

    // 1. Transfer (a)'s [8 marks] (e4) onto sibling subgroup (b) while omitting it from (a).
    const transferredToSibling = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup("(a)", ["e4"], [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "5", ["e6"])]),
              subGroup(
                "(b)",
                ["e7"],
                [leaf3("(i)", "4", ["e8"]), leaf3("(ii)", "4", ["e9"])],
                [{ marksText: "8", basis: "required", evidenceAlias: "e4", excerpt: "[8 marks]" }],
              ),
            ]),
          ],
        },
      ],
    });
    const rTransferred = await createExamBlueprintExtraction(
      readerFor(siblingOneTotal),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(transferredToSibling) }),
    )([{ documentId: siblingOneTotal.id }]);
    const tQ1 = rTransferred.sections[0]!.items[0]!;
    if (tQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(tQ1.children[1]).not.toHaveProperty("statedTotals");
    expect(rTransferred.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: tQ1.children[1]!.id,
      }),
    );

    // 2. Duplicate (a)'s [8 marks] (e4) onto BOTH (a) and sibling (b).
    const duplicatedToSibling = structuredClone(transferredToSibling);
    duplicatedToSibling.sections[0]!.items[0]!.children[0]!.statedTotals = [
      { marksText: "8", basis: "required", evidenceAlias: "e4", excerpt: "[8 marks]" },
    ];
    const rDuplicated = await createExamBlueprintExtraction(
      readerFor(siblingOneTotal),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(duplicatedToSibling) }),
    )([{ documentId: siblingOneTotal.id }]);
    const dQ1 = rDuplicated.sections[0]!.items[0]!;
    if (dQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(dQ1.children[0]).toMatchObject({
      statedTotals: [{ basis: "required", marksHundredths: 800 }],
    });
    expect(dQ1.children[1]).not.toHaveProperty("statedTotals");
    expect(rDuplicated.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: dQ1.children[1]!.id,
      }),
    );

    // 3. Shared header segment where (a) [8 marks] + its children + (b) header share e4, while (b)'s
    //    children are on e5/e6; claiming e4 "[8 marks]" on (b) must still be stripped and blocked.
    const sharedHeaderSibling = paper([
      "Section A",
      "Answer all questions.",
      "Q1",
      "(a) [8 marks]\n(i) Define [3 marks]\n(ii) Prove [5 marks]\n(b)",
      "(i) Derive [4 marks]",
      "(ii) Apply [4 marks]",
    ]);
    const stolenSharedHeader = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup("(a)", ["e4"], [leaf3("(i)", "3", ["e4"]), leaf3("(ii)", "5", ["e4"])]),
              subGroup(
                "(b)",
                ["e4"],
                [leaf3("(i)", "4", ["e5"]), leaf3("(ii)", "4", ["e6"])],
                [{ marksText: "8", basis: "required", evidenceAlias: "e4", excerpt: "[8 marks]" }],
              ),
            ]),
          ],
        },
      ],
    });
    const rSharedHeader = await createExamBlueprintExtraction(
      readerFor(sharedHeaderSibling),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(stolenSharedHeader) }),
    )([{ documentId: sharedHeaderSibling.id }]);
    const shQ1 = rSharedHeader.sections[0]!.items[0]!;
    if (shQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(shQ1.children[1]).not.toHaveProperty("statedTotals");
    expect(rSharedHeader.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: shQ1.children[1]!.id,
      }),
    );

    // 4. Valid control: distinct equal-valued sibling subgroup totals (a) [8 marks] and (b) [8 marks],
    //    plus omitted parent total Q1 [16 marks] restored cleanly.
    const bothEqualSiblingsWithParent = paper([
      "Section A",
      "Answer all questions.",
      "Q1 [16 marks]",
      "(a) [8 marks]",
      "(i) Define [3 marks]",
      "(ii) Prove [5 marks]",
      "(b) [8 marks]",
      "(i) Derive [4 marks]",
      "(ii) Apply [4 marks]",
    ]);
    const validBothEqual = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup(
                "(a)",
                ["e4"],
                [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "5", ["e6"])],
                [{ marksText: "8", basis: "required", evidenceAlias: "e4", excerpt: "[8 marks]" }],
              ),
              subGroup(
                "(b)",
                ["e7"],
                [leaf3("(i)", "4", ["e8"]), leaf3("(ii)", "4", ["e9"])],
                [{ marksText: "8", basis: "required", evidenceAlias: "e7", excerpt: "[8 marks]" }],
              ),
            ]),
          ],
        },
      ],
    });
    const rBothEqual = await createExamBlueprintExtraction(
      readerFor(bothEqualSiblingsWithParent),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(validBothEqual) }),
    )([{ documentId: bothEqualSiblingsWithParent.id }]);
    expect(summarize(rBothEqual)).toEqual({
      tree: [
        [
          [
            [300, 500],
            [400, 400],
          ],
        ],
      ],
      policies: ["all"],
      printed: ["required:1600", "required:800", "required:800"],
      issues: [],
    });

    // 5. Valid control: distinct different-valued sibling totals (a) [8 marks] and (b) [9 marks].
    const differentSiblings = paper([
      "Section A",
      "Answer all questions.",
      "Q1",
      "(a) [8 marks]",
      "(i) Define [3 marks]",
      "(ii) Prove [5 marks]",
      "(b) [9 marks]",
      "(i) Derive [4 marks]",
      "(ii) Apply [5 marks]",
    ]);
    const validDifferent = structuredClone(validBothEqual);
    validDifferent.sections[0]!.items[0]!.children[1]!.children[1]!.marksText = "5";
    validDifferent.sections[0]!.items[0]!.children[1]!.statedTotals = [
      { marksText: "9", basis: "required", evidenceAlias: "e7", excerpt: "[9 marks]" },
    ];
    const rDifferent = await createExamBlueprintExtraction(
      readerFor(differentSiblings),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(validDifferent) }),
    )([{ documentId: differentSiblings.id }]);
    expect(summarize(rDifferent)).toEqual({
      tree: [
        [
          [
            [300, 500],
            [400, 500],
          ],
        ],
      ],
      policies: ["all"],
      printed: ["required:800", "required:900"],
      issues: [],
    });

    // 6. Monolithic single-segment sibling subgroups conservatively withhold unverified subgroup totals.
    const monolithicSiblings = paper([
      "Section A\nAnswer all questions.\nQ1\n(a) [8 marks]\n(i) Define [3 marks]\n(ii) Prove [5 marks]\n(b)\n(i) Derive [4 marks]\n(ii) Apply [4 marks]",
    ]);
    const monolithicTransferred = makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e1",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1"],
          items: [
            topGroup("Q1", "e1", "Q1", [
              subGroup("(a)", ["e1"], [leaf3("(i)", "3", ["e1"]), leaf3("(ii)", "5", ["e1"])]),
              subGroup(
                "(b)",
                ["e1"],
                [leaf3("(i)", "4", ["e1"]), leaf3("(ii)", "4", ["e1"])],
                [{ marksText: "8", basis: "required", evidenceAlias: "e1", excerpt: "[8 marks]" }],
              ),
            ]),
          ],
        },
      ],
    });
    const rMonolithic = await createExamBlueprintExtraction(
      readerFor(monolithicSiblings),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(monolithicTransferred) }),
    )([{ documentId: monolithicSiblings.id }]);
    const monoQ1 = rMonolithic.sections[0]!.items[0]!;
    if (monoQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(monoQ1.children[1]).not.toHaveProperty("statedTotals");
    expect(rMonolithic.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: monoQ1.children[1]!.id,
      }),
    );
  });

  it("PF062A-06 (specific Level-2 subgroup structural verification): blocks invented subgroups on sibling Level-2 leaves in mixed hierarchies while preserving valid mixed and nested structures", async () => {
    // Mixed Level-2 source: Q1 has genuine subgroup (a) with (i)/(ii) AND genuine Level-2 leaf (b) [6 marks].
    const mixedHierarchy = paper([
      "Section A",
      "Answer all questions.",
      "Q1",
      "(a)",
      "(i) Define [3 marks]",
      "(ii) Prove [5 marks]",
      "(b) Explain memory hierarchy [6 marks]",
    ]);

    // 1. Provider invents a subgroup on genuine Level-2 leaf (b) while (a) is a genuine subgroup.
    const inventedSiblingSubgroup = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup("(a)", ["e4"], [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "5", ["e6"])]),
              subGroup("(b)", ["e7"], [leaf3("(i)", "2", ["e7"]), leaf3("(ii)", "4", ["e7"])]),
            ]),
          ],
        },
      ],
    });
    const rInventedSibling = await createExamBlueprintExtraction(
      readerFor(mixedHierarchy),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(inventedSiblingSubgroup) }),
    )([{ documentId: mixedHierarchy.id }]);
    const mQ1 = rInventedSibling.sections[0]!.items[0]!;
    if (mQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(rInventedSibling.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: mQ1.children[1]!.id,
      }),
    );
    // Genuine subgroup (a) must NOT receive an erroneous blocking issue.
    expect(
      rInventedSibling.extractionIssues.filter((i) => i.targetId === mQ1.children[0]!.id),
    ).toEqual([]);

    // 2. Single-segment mixed hierarchy where provider invents a subgroup on Level-2 leaf (b).
    const singleSegMixed = paper([
      "Section A\nAnswer all questions.\nQ1\n(a)\n(i) Define [3 marks]\n(ii) Prove [5 marks]\n(b) Explain [6 marks]",
    ]);
    const singleSegInvented = makePayload({
      sections: [
        {
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: {
            mode: "all",
            requiredCount: null,
            offeredCount: null,
            note: null,
            evidenceAlias: "e1",
            excerpt: "Answer all questions.",
          },
          statedTotals: [],
          evidenceAliases: ["e1"],
          items: [
            topGroup("Q1", "e1", "Q1", [
              subGroup("(a)", ["e1"], [leaf3("(i)", "3", ["e1"]), leaf3("(ii)", "5", ["e1"])]),
              subGroup("(b)", ["e1"], [leaf3("(i)", "2", ["e1"]), leaf3("(ii)", "4", ["e1"])]),
            ]),
          ],
        },
      ],
    });
    const rSingleSegInvented = await createExamBlueprintExtraction(
      readerFor(singleSegMixed),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(singleSegInvented) }),
    )([{ documentId: singleSegMixed.id }]);
    const smQ1 = rSingleSegInvented.sections[0]!.items[0]!;
    if (smQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(rSingleSegInvented.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: smQ1.children[1]!.id,
      }),
    );

    // 3. Subgroup with missing printedLabel or insufficient/foreign child evidence receives blocking review.
    const unlabeledSubgroup = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup(null, ["e4"], [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "5", ["e6"])]),
              subLeaf("(b)", "6", ["e7"]),
            ]),
          ],
        },
      ],
    });
    const rUnlabeled = await createExamBlueprintExtraction(
      readerFor(mixedHierarchy),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(unlabeledSubgroup) }),
    )([{ documentId: mixedHierarchy.id }]);
    const uQ1 = rUnlabeled.sections[0]!.items[0]!;
    if (uQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(rUnlabeled.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: uQ1.children[0]!.id,
      }),
    );

    // 4. Valid control: genuine mixed leaf/group hierarchy (multi-segment) returns issue-free.
    const validMixed = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup("(a)", ["e4"], [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "5", ["e6"])]),
              subLeaf("(b)", "6", ["e7"]),
            ]),
          ],
        },
      ],
    });
    const rValidMixed = await createExamBlueprintExtraction(
      readerFor(mixedHierarchy),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(validMixed) }),
    )([{ documentId: mixedHierarchy.id }]);
    expect(summarize(rValidMixed)).toEqual({
      tree: [[[[300, 500], 600]]],
      policies: ["all"],
      printed: [],
      issues: [],
    });

    // 5. Valid control: two genuine sibling subgroups without printed totals return issue-free.
    const twoSubgroupsNoTotals = paper([
      "Section A",
      "Answer all questions.",
      "Q1",
      "(a)",
      "(i) Define [3 marks]",
      "(ii) Prove [5 marks]",
      "(b)",
      "(i) Derive [4 marks]",
      "(ii) Apply [4 marks]",
    ]);
    const validTwoNoTotals = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup("(a)", ["e4"], [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "5", ["e6"])]),
              subGroup("(b)", ["e7"], [leaf3("(i)", "4", ["e8"]), leaf3("(ii)", "4", ["e9"])]),
            ]),
          ],
        },
      ],
    });
    const rValidTwo = await createExamBlueprintExtraction(
      readerFor(twoSubgroupsNoTotals),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(validTwoNoTotals) }),
    )([{ documentId: twoSubgroupsNoTotals.id }]);
    expect(summarize(rValidTwo)).toEqual({
      tree: [
        [
          [
            [300, 500],
            [400, 400],
          ],
        ],
      ],
      policies: ["all"],
      printed: [],
      issues: [],
    });

    // 6. Foreign child evidence (swapping (a)'s and (b)'s child segments) blocks both subgroups.
    const swappedSiblingChildren = structuredClone(validTwoNoTotals);
    swappedSiblingChildren.sections[0]!.items[0]!.children[0]!.children = [
      leaf3("(i)", "4", ["e8"]),
      leaf3("(ii)", "4", ["e9"]),
    ];
    swappedSiblingChildren.sections[0]!.items[0]!.children[1]!.children = [
      leaf3("(i)", "3", ["e5"]),
      leaf3("(ii)", "5", ["e6"]),
    ];
    const rSwappedChildren = await createExamBlueprintExtraction(
      readerFor(twoSubgroupsNoTotals),
      createGeminiBlueprintExtractor({ transport: async () => makeReply(swappedSiblingChildren) }),
    )([{ documentId: twoSubgroupsNoTotals.id }]);
    const scQ1 = rSwappedChildren.sections[0]!.items[0]!;
    if (scQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(rSwappedChildren.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: scQ1.children[0]!.id,
      }),
    );
    expect(rSwappedChildren.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: scQ1.children[1]!.id,
      }),
    );

    // 7. Supplemental-dependent subgroup preserves mandatory blocking supplemental review.
    const hybrid = buildHybridSupplementalSource();
    const suppSubgroupPayload = makePayload({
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
            topLeaf("Q1", "4", "e3", "Q1"),
            topGroup("Q2", "r1", "Q2", [
              subGroup("(a)", ["r1"], [leaf3("(i)", "3", ["r1"]), leaf3("(ii)", "3", ["r1"])]),
            ]),
          ],
        },
      ],
    });
    const rSuppSubgroup = await createExamBlueprintExtraction(
      readerFor(hybrid),
      createGeminiBlueprintExtractor({
        transport: async () => makeReply(suppSubgroupPayload),
        admitSupplementalEvidence: true,
      }),
    )([{ documentId: hybrid.id }]);
    const suppQ2 = rSuppSubgroup.sections[0]!.items[1]!;
    if (suppQ2.kind !== "group") throw new Error("Expected Q2 group");
    expect(rSuppSubgroup.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: suppQ2.children[0]!.id,
        sourceReference: { documentId: hybrid.id, segmentId: fixtureId(601) },
      }),
    );
  });
});

describe("PF-06.2A-R3 regression suite (final workflow validation integrity)", () => {
  it("R3-A (transferred subgroup total): strips subgroup statedTotals moved by a wrapper even with no printed top-level Q1 total and emits a blocking source-grounded issue", async () => {
    // Two genuine sibling Level-2 subgroups under Q1, equivalent 7-mark sums, only (a) owns [7 marks].
    // Deliberately NO printed top-level Q1 total.
    const doc = paper([
      "Section A",
      "Answer all questions.",
      "Q1",
      "(a) [7 marks]",
      "(i) Define [3 marks]",
      "(ii) Prove [4 marks]",
      "(b)",
      "(i) Derive [2 marks]",
      "(ii) Apply [5 marks]",
    ]);
    const segA = doc.segments[3]!.id;
    const validPayload = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup(
                "(a)",
                ["e4"],
                [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "4", ["e6"])],
                [{ marksText: "7", basis: "required", evidenceAlias: "e4", excerpt: "[7 marks]" }],
              ),
              subGroup("(b)", ["e7"], [leaf3("(i)", "2", ["e8"]), leaf3("(ii)", "5", ["e9"])]),
            ]),
          ],
        },
      ],
    });
    const inner = createGeminiBlueprintExtractor({
      transport: async () => makeReply(validPayload),
    });
    const reader = readerFor(doc);
    const refs = [{ documentId: doc.id }];

    // Valid control: untouched pass-through wrapper keeps (a)'s printed total with zero issues.
    const control = await createExamBlueprintExtraction(reader, {
      extractBlueprintCandidate: (input, opts) => inner.extractBlueprintCandidate(input, opts),
    })(refs);
    expect(summarize(control)).toEqual({
      tree: [
        [
          [
            [300, 400],
            [200, 500],
          ],
        ],
      ],
      policies: ["all"],
      printed: ["required:700"],
      issues: [],
    });

    // 1. Wrapper moves canonical statedTotals from (a) to (b).
    const moved = await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, opts) {
        const candidate = await inner.extractBlueprintCandidate(input, opts);
        const q1 = candidate.sections[0]!.items[0]!;
        if (q1.kind !== "group") throw new Error("Expected Q1 group");
        const [subA, subB] = q1.children;
        if (subA?.kind !== "group" || subB?.kind !== "group") {
          throw new Error("Expected two Level-2 subgroups");
        }
        subB.statedTotals = subA.statedTotals;
        delete subA.statedTotals;
        return candidate;
      },
    })(refs);
    const movedQ1 = moved.sections[0]!.items[0]!;
    if (movedQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(movedQ1.children[0]).not.toHaveProperty("statedTotals");
    expect(movedQ1.children[1]).not.toHaveProperty("statedTotals");
    expect(moved.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: movedQ1.children[1]!.id,
        sourceReference: { documentId: doc.id, segmentId: segA },
        evidenceText: "[7 marks]",
      }),
    );

    // 2. Wrapper duplicates canonical statedTotals from (a) onto (b).
    const duplicated = await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, opts) {
        const candidate = await inner.extractBlueprintCandidate(input, opts);
        const q1 = candidate.sections[0]!.items[0]!;
        if (q1.kind !== "group") throw new Error("Expected Q1 group");
        const [subA, subB] = q1.children;
        if (subA?.kind !== "group" || subB?.kind !== "group") {
          throw new Error("Expected two Level-2 subgroups");
        }
        subB.statedTotals = structuredClone(subA.statedTotals);
        return candidate;
      },
    })(refs);
    const dupQ1 = duplicated.sections[0]!.items[0]!;
    if (dupQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(dupQ1.children[0]).not.toHaveProperty("statedTotals");
    expect(dupQ1.children[1]).not.toHaveProperty("statedTotals");
    expect(duplicated.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: dupQ1.children[1]!.id,
      }),
    );

    // 3. Wrapper moves (a)'s statedTotals onto top-level Q1 (which has no printed top-level total).
    const movedToParent = await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, opts) {
        const candidate = await inner.extractBlueprintCandidate(input, opts);
        const q1 = candidate.sections[0]!.items[0]!;
        if (q1.kind !== "group") throw new Error("Expected Q1 group");
        const subA = q1.children[0];
        if (subA?.kind !== "group") throw new Error("Expected subgroup (a)");
        q1.statedTotals = subA.statedTotals;
        delete subA.statedTotals;
        return candidate;
      },
    })(refs);
    const parentQ1 = movedToParent.sections[0]!.items[0]!;
    expect(parentQ1).not.toHaveProperty("statedTotals");
    expect(movedToParent.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: parentQ1.id,
        sourceReference: { documentId: doc.id, segmentId: segA },
      }),
    );
  });

  it("R3-B (suppressed local subgroup finding): restores deleted, downgraded, or replaced converter blocking findings without duplication and promotes removed targets", async () => {
    const doc = paper([
      "Section A",
      "Answer all questions.",
      "Q1",
      "(a)",
      "(i) Define [3 marks]",
      "(ii) Prove [4 marks]",
      "(b) Explain virtual memory [6 marks]",
    ]);
    const segB = doc.segments[6]!.id;
    const inventedSubgroupPayload = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup("(a)", ["e4"], [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "4", ["e6"])]),
              subGroup("(b)", ["e7"], [leaf3("(i)", "2", ["e7"]), leaf3("(ii)", "4", ["e7"])]),
            ]),
          ],
        },
      ],
    });
    const inner = createGeminiBlueprintExtractor({
      transport: async () => makeReply(inventedSubgroupPayload),
    });
    const reader = readerFor(doc);
    const refs = [{ documentId: doc.id }];

    for (const mode of ["unchanged", "delete", "downgrade", "replace"] as const) {
      const result = await createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate(input, opts) {
          const candidate = await inner.extractBlueprintCandidate(input, opts);
          const q1 = candidate.sections[0]!.items[0]!;
          if (q1.kind !== "group") throw new Error("Expected Q1 group");
          const subBId = q1.children[1]!.id;
          if (mode === "delete") {
            candidate.extractionIssues = candidate.extractionIssues.filter(
              (issue) => issue.targetId !== subBId,
            );
          } else if (mode === "downgrade") {
            for (const issue of candidate.extractionIssues) {
              if (issue.targetId === subBId) issue.severity = "warning";
            }
          } else if (mode === "replace") {
            candidate.extractionIssues = candidate.extractionIssues.map((issue) =>
              issue.targetId === subBId
                ? {
                    code: "OTHER_EXTRACTION_ISSUE",
                    severity: "warning",
                    targetId: subBId,
                    message: "Minor note.",
                  }
                : issue,
            );
          }
          return candidate;
        },
      })(refs);

      const q1 = result.sections[0]!.items[0]!;
      if (q1.kind !== "group") throw new Error("Expected Q1 group");
      const subBId = q1.children[1]!.id;
      const matchingBlocking = result.extractionIssues.filter(
        (issue) =>
          issue.targetId === subBId &&
          issue.code === "UNREADABLE_STRUCTURE" &&
          issue.severity === "blocking",
      );
      expect(matchingBlocking).toHaveLength(1);
      expect(matchingBlocking[0]!.sourceReference).toEqual({
        documentId: doc.id,
        segmentId: segB,
      });
      if (mode !== "replace") {
        expect(result.extractionIssues.filter((i) => i.targetId === subBId)).toHaveLength(1);
      }
      expect(ExamBlueprintCandidateSchema.safeParse(result).success).toBe(true);
    }

    // Wrapper removes both the blocking issue AND the targeted subgroup (b): promoted to candidate.id.
    let removedSubBId = "";
    const removedTarget = await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, opts) {
        const candidate = await inner.extractBlueprintCandidate(input, opts);
        const q1 = candidate.sections[0]!.items[0]!;
        if (q1.kind !== "group") throw new Error("Expected Q1 group");
        removedSubBId = q1.children[1]!.id;
        q1.children.splice(1, 1);
        candidate.extractionIssues = [];
        return candidate;
      },
    })(refs);
    expect(removedTarget.extractionIssues.some((i) => i.targetId === removedSubBId)).toBe(false);
    expect(removedTarget.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: removedTarget.id,
        sourceReference: { documentId: doc.id, segmentId: segB },
      }),
    );
    expect(ExamBlueprintCandidateSchema.safeParse(removedTarget).success).toBe(true);

    // Byte-limit enforcement still fires after restoring the suppressed mandatory finding.
    await expect(
      createExamBlueprintExtraction(reader, {
        async extractBlueprintCandidate(input, opts) {
          const candidate = await inner.extractBlueprintCandidate(input, opts);
          candidate.extractionIssues = [];
          candidate.title = "x";
          candidate.title += "x".repeat(
            MAX_BLUEPRINT_CANDIDATE_BYTES - Buffer.byteLength(JSON.stringify(candidate)) - 1,
          );
          return candidate;
        },
      })(refs),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("R3-C (subgroup invented after conversion): blocks post-conversion leaf-to-subgroup mutation without relying on a printed top-level total", async () => {
    const doc = paper([
      "Section A",
      "Answer all questions.",
      "Q1",
      "(a)",
      "(i) Define [3 marks]",
      "(ii) Prove [4 marks]",
      "(b) Explain virtual memory [6 marks]",
    ]);
    const segQ1 = doc.segments[2]!.id;
    const segB = doc.segments[6]!.id;
    const validPayload = makePayload({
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
            topGroup("Q1", "e3", "Q1", [
              subGroup("(a)", ["e4"], [leaf3("(i)", "3", ["e5"]), leaf3("(ii)", "4", ["e6"])]),
              subLeaf("(b)", "6", ["e7"]),
            ]),
          ],
        },
      ],
    });
    const inner = createGeminiBlueprintExtractor({
      transport: async () => makeReply(validPayload),
    });
    const reader = readerFor(doc);
    const refs = [{ documentId: doc.id }];

    // Valid control: untouched mixed hierarchy passes with zero issues.
    const control = await createExamBlueprintExtraction(reader, {
      extractBlueprintCandidate: (input, opts) => inner.extractBlueprintCandidate(input, opts),
    })(refs);
    expect(control.extractionIssues).toEqual([]);

    // 1. Wrapper mutates native leaf (b) into an unsupported subgroup reusing leaf (b)'s ID.
    const mutatedSameId = await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, opts) {
        const candidate = await inner.extractBlueprintCandidate(input, opts);
        const q1 = candidate.sections[0]!.items[0]!;
        if (q1.kind !== "group") throw new Error("Expected Q1 group");
        const leafBId = q1.children[1]!.id;
        q1.children[1] = {
          id: leafBId,
          kind: "group",
          children: [
            { id: fixtureId(981), kind: "question", marksHundredths: 200 },
            { id: fixtureId(982), kind: "question", marksHundredths: 400 },
          ],
        };
        return candidate;
      },
    })(refs);
    const mQ1 = mutatedSameId.sections[0]!.items[0]!;
    if (mQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(mutatedSameId.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: mQ1.children[1]!.id,
        sourceReference: { documentId: doc.id, segmentId: segB },
      }),
    );

    // 2. Wrapper replaces native leaf (b) with a fresh-UUID subgroup carrying an unverified total.
    const mutatedFreshId = await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, opts) {
        const candidate = await inner.extractBlueprintCandidate(input, opts);
        const q1 = candidate.sections[0]!.items[0]!;
        if (q1.kind !== "group") throw new Error("Expected Q1 group");
        q1.children[1] = {
          id: fixtureId(980),
          kind: "group",
          statedTotals: [{ basis: "required", marksHundredths: 600 }],
          children: [
            { id: fixtureId(983), kind: "question", marksHundredths: 200 },
            { id: fixtureId(984), kind: "question", marksHundredths: 400 },
          ],
        };
        return candidate;
      },
    })(refs);
    const fQ1 = mutatedFreshId.sections[0]!.items[0]!;
    if (fQ1.kind !== "group") throw new Error("Expected Q1 group");
    expect(fQ1.children[1]).not.toHaveProperty("statedTotals");
    expect(mutatedFreshId.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: fixtureId(980),
        sourceReference: { documentId: doc.id, segmentId: segQ1 },
      }),
    );

    // 3. Wrapper injects an unverified root statedTotal (no paper total observed in source).
    const injectedRootTotal = await createExamBlueprintExtraction(reader, {
      async extractBlueprintCandidate(input, opts) {
        const candidate = await inner.extractBlueprintCandidate(input, opts);
        candidate.statedTotals = [{ basis: "required", marksHundredths: 1300 }];
        return candidate;
      },
    })(refs);
    expect(injectedRootTotal).not.toHaveProperty("statedTotals");
    expect(injectedRootTotal.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: injectedRootTotal.id,
      }),
    );

    // 4. Wrapper converts a top-level native leaf into a top-level group without a printed total.
    const leafDoc = paper(["Section A", "Answer all questions.", "Q1 Explain paging [5 marks]"]);
    const leafSeg = leafDoc.segments[2]!.id;
    const leafInner = createGeminiBlueprintExtractor({
      transport: async () =>
        makeReply(
          makePayload({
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
                items: [topLeaf("Q1", "5", "e3", "Q1")],
              },
            ],
          }),
        ),
    });
    const leafToGroup = await createExamBlueprintExtraction(readerFor(leafDoc), {
      async extractBlueprintCandidate(input, opts) {
        const candidate = await leafInner.extractBlueprintCandidate(input, opts);
        const q1Id = candidate.sections[0]!.items[0]!.id;
        candidate.sections[0]!.items[0] = {
          id: q1Id,
          kind: "group",
          children: [
            { id: fixtureId(985), kind: "question", marksHundredths: 200 },
            { id: fixtureId(986), kind: "question", marksHundredths: 300 },
          ],
        };
        return candidate;
      },
    })([{ documentId: leafDoc.id }]);
    expect(leafToGroup.extractionIssues).toContainEqual(
      expect.objectContaining({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: leafToGroup.sections[0]!.items[0]!.id,
        sourceReference: { documentId: leafDoc.id, segmentId: leafSeg },
      }),
    );
  });
});
