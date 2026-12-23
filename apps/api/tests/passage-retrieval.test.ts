import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  projectSourceSegmentText,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { runAsOwner } from "../src/infrastructure/database/ownership.js";
import { buildQuizAiPrompt } from "../src/modules/quiz/quiz-ai-prompt.js";
import { createQuizAiGeneration } from "../src/modules/quiz/quiz-ai-generation.js";
import {
  admittedReferenceValidator,
  evidencePassages,
  prepareEvidence,
  preparePilotEvidence,
  requireGapConfirmation,
  resolveInstructionalContext,
} from "../src/services/ai/evidence.js";
import { persistEnrichedSource } from "./helpers/enriched-instructional-source.js";
import { testAuth } from "./helpers/auth.js";
import { withTable } from "./helpers/exam-structural-sources.js";

let root: string;
let db: ReturnType<typeof openLocalPersistence>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "paperforge-packing-"));
  db = openLocalPersistence(root);
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function save(pages: string[][]) {
  const document: SourceDocument = {
    id: randomUUID(),
    fileName: "Lesson.pdf",
    format: "pdf",
    status: "ready",
    warnings: [],
    segments: pages.flatMap((lines, i) =>
      lines.map((text) => ({
        id: randomUUID(),
        text,
        locator: { kind: "pdf-page", pageNumber: i + 1 },
      })),
    ),
  };
  db.repositories.sources.save(document);
  return document;
}
const whole = (...docs: SourceDocument[]) => docs.map((d) => ({ documentId: d.id }));
const limits = { maxQuestions: 64, maxPromptBytes: 256 * 1024 };
const pages = Array.from({ length: 9 }, (_, i) => [
  "Unit " + i,
  "Details for topic " + i + "." + " information".repeat(40),
]);

it("releases the small source's unused share, spreads sections and repacks without widening", () => {
  const large = save(pages),
    small = save([["Brief detail."]]);
  const scope = resolveInstructionalContext(whole(large, small), db.repositories.sources);
  const onCoverage = vi.fn();
  const packed = prepareEvidence(scope, { budget: 1600, onCoverage });
  const selected = evidencePassages(packed);
  expect(selected.map((p) => p.location?.from)).toEqual([1, 5, 9, 1]);
  expect(onCoverage).toHaveBeenCalledWith([
    { documentId: large.id, selected: 9, covered: 3 },
    { documentId: small.id, selected: 1, covered: 1 },
  ]);
  expect(evidencePassages(prepareEvidence(packed, { budget: 60_000 }))).toEqual(selected);
  expect(evidencePassages(prepareEvidence(scope, { budget: 1600 }))).toEqual(selected);
  expect(() => prepareEvidence(structuredClone(scope))).toThrow(/intact/);
  expect(() =>
    admittedReferenceValidator(packed)([
      { documentId: large.id, segmentId: large.segments[2]!.id },
    ]),
  ).toThrow(/outside/);
  Object.assign(packed.sources[0]!, { selectionScope: "document" });
  expect(() => evidencePassages(packed)).toThrow(/intact/);
});
it("shares even a window smaller than two full passages", () => {
  const docs = [save([["Water ".repeat(245)]]), save([["Earth ".repeat(245)]])];
  const packed = prepareEvidence(
    resolveInstructionalContext(whole(...docs), db.repositories.sources),
    { budget: 1500 },
  );
  expect(evidencePassages(packed).map((p) => p.text.length)).toEqual([750, 750]);
  expect(packed.sources.every((s) => s.selectionScope === "segments")).toBe(true);
});
it("shares the pilot wire budget across multilingual sources and preserves reauthorization", () => {
  const docs = Array.from({ length: 8 }, () => save([["植物".repeat(735)]]));
  const packed = preparePilotEvidence(
    resolveInstructionalContext(whole(...docs), db.repositories.sources),
  );
  const passages = evidencePassages(packed);
  expect(passages.map((p) => p.source)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(passages.every((p) => p.text.length > 0 && p.text.length < 1470)).toBe(true);
  expect(evidencePassages(preparePilotEvidence(packed))).toEqual(passages);
});
it("uses owner-scoped BM25 hits without discarding all unmatched sections", () => {
  const owner = testAuth(db.repositories).user.id;
  const doc = runAsOwner(owner, () =>
    save(pages.map((p, i) => (i === 2 ? [...p, "calibration"] : p))),
  );
  const refs = whole(doc);
  expect(() =>
    runAsOwner(randomUUID(), () => resolveInstructionalContext(refs, db.repositories.sources)),
  ).toThrow(/resolved/);
  runAsOwner(owner, () => {
    const context = resolveInstructionalContext(refs, db.repositories.sources);
    expect(
      evidencePassages(prepareEvidence(context, { query: "calibration", budget: 1100 })).map(
        (p) => p.location?.from,
      ),
    ).toEqual([1, 3]);
    const chosen = prepareEvidence(context, {
      budget: 530,
      required: [{ documentId: doc.id, segmentId: doc.segments.at(-1)!.id }],
    });
    expect(evidencePassages(chosen)[0]?.location?.from).toBe(9);
  });
});
it("clips evidence to exact selected lines including split chunks", () => {
  const doc = save([["Hidden title", "selected ".repeat(240), "secret neighbour"]]);
  const refs = [{ documentId: doc.id, segmentId: doc.segments[1]!.id }];
  const sources = resolveInstructionalContext(refs, db.repositories.sources);
  const plan = buildQuizAiPrompt(
    {
      config: { title: "Quiz", sourceReferences: refs, questionCounts: { mcq: 1 } },
      instructionalSources: sources,
    },
    limits,
  );
  expect(plan.providerPrompt.contents).not.toMatch(/Hidden title|secret neighbour/);
  expect(plan.evidence.size).toBe(2);
  expect(
    [...plan.evidence.values()].every(
      (p) => p.references.length === 1 && p.references[0]?.segmentId === refs[0]?.segmentId,
    ),
  ).toBe(true);
});
it("includes compact observations and equations but no interpretation in the prompt", () => {
  const base = persistEnrichedSource({ persistPdfImportWithVisualAssets: () => [] });
  const chart = base.ingestion!.segmentEvidence[1]!;
  if (chart.kind !== "chart" || chart.origin !== "ai") throw Error("missing fixture");
  const extra: SourceSegmentEvidence[] = [
    {
      kind: "equation",
      origin: "native",
      segmentId: randomUUID(),
      provenance: chart.provenance,
      equation: { displayText: "E = mc^2", isApproximate: false },
    },
    {
      kind: "figure",
      origin: "ai",
      segmentId: randomUUID(),
      provenance: chart.provenance,
      aiProvenance: chart.aiProvenance,
      visualAssetIds: chart.visualAssetIds,
      figure: {
        caption: "Flow of electricity",
        visibleLabels: ["Node X"],
        components: [{ id: "x", label: "Node X" }],
        relationships: [],
      },
      interpretation: { summary: "Never present this." },
    },
  ];
  for (const item of extra) {
    base.ingestion!.segmentEvidence.push(item);
    base.segments.push({ id: item.segmentId, text: projectSourceSegmentText(item) });
  }
  const doc = withTable(base, [
    ["Time", "Rate"],
    ["Noon", "36"],
  ]);
  const refs = whole(doc);
  const context = resolveInstructionalContext(refs, {
    get: () => ({ document: doc, originalFileKey: null }),
  });
  const plan = buildQuizAiPrompt(
    {
      config: { title: "Demo", sourceReferences: refs, questionCounts: { mcq: 1 } },
      instructionalSources: context,
    },
    limits,
  );
  for (const text of ["Noon | 36", "E = mc^2", "Flow of electricity", "≈ 73", "partly AI-read"])
    expect(plan.providerPrompt.contents).toContain(text);
  expect(plan.providerPrompt.contents).not.toMatch(
    /Never present|interpretation|Running header|image\/png/,
  );
  expect(plan.evidence.get("e1")?.references).toHaveLength(doc.segments.length);
});
it("asks only for gaps on selected pages", () => {
  const doc = save([["Clear page"], ["Lost ".repeat(20) + "\uFFFD\uE000\uE000"]]);
  const all = resolveInstructionalContext(whole(doc), db.repositories.sources);
  expect(all.hasPartialSources).toBe(true);
  expect(() => requireGapConfirmation(all, false)).toThrow(/page 2/);
  const clear = resolveInstructionalContext(
    [{ documentId: doc.id, segmentId: doc.segments[0]!.id }],
    db.repositories.sources,
  );
  expect(clear.hasPartialSources).toBe(false);
  expect(() => requireGapConfirmation(clear, false)).not.toThrow();
});
it.each([true, false])(
  "allows one bounded source repair and retains the valid draft if the repair fails (%s)",
  async (success) => {
    const docs = [save([["First lesson"]]), save([["Second lesson"]])];
    const refs = whole(...docs);
    const response = (repair: boolean) => ({
      questions: [1, 2].map((i) => ({
        slot: "q" + i,
        kind: "trueFalse",
        prompt: "Test " + i,
        correctAnswer: true,
        explanation: "Explanation",
        citations: ["e" + (repair ? i : 1)],
      })),
    });
    const provider = vi.fn().mockResolvedValueOnce(response(false));
    if (success) provider.mockResolvedValueOnce(response(true));
    else provider.mockRejectedValueOnce(Error("offline"));
    const quiz = await createQuizAiGeneration({ provider, limits }).generateQuiz({
      config: { title: "Test", sourceReferences: refs, questionCounts: { trueFalse: 2 } },
      instructionalSources: resolveInstructionalContext(refs, db.repositories.sources),
    });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(quiz.sourceReferences.length).toBe(success ? 2 : 1);
  },
);
it("validates the configurable evidence window", () => {
  expect(parseEnv({ AI_EVIDENCE_CHARACTERS: "4500" }).AI_EVIDENCE_CHARACTERS).toBe(4500);
  for (const v of ["abc", "1499", "200001"])
    expect(() => parseEnv({ AI_EVIDENCE_CHARACTERS: v })).toThrow();
});

it("reuses just the clipped outline passage with the same text and citations", () => {
  const docs = ["a", "b"].map((c) => save([[c.repeat(600), "next ".repeat(100), "omitted"]]));
  const scope = resolveInstructionalContext(whole(...docs), db.repositories.sources);
  const [first] = evidencePassages(prepareEvidence(scope, { budget: 1500 }));
  expect(first!.references).toHaveLength(2);
  const deck = evidencePassages(
    prepareEvidence(scope, { budget: 1500, required: first!.references }),
  );
  expect(deck[0]).toEqual(first);
});
it("pins one chunk per long citation and shares a smaller budget", () => {
  const docs = ["a", "b"].map((c) => save([[c.repeat(95936)]]));
  const scope = resolveInstructionalContext(whole(...docs), db.repositories.sources);
  const required = docs.map((d) => ({ documentId: d.id, segmentId: d.segments[0]!.id }));
  const deck = evidencePassages(prepareEvidence(scope, { budget: 1500, required }));
  expect(deck.map((p) => p.text.length)).toEqual([750, 750]);
});
it("targets strong BM25 matches and shares equally for ties and misses", () => {
  const docs = ["entropy coding", "unrelated", "entropy coding"].map((t) =>
    save(Array.from({ length: 6 }, (_, i) => [t + " " + i + " other ".repeat(90)])),
  );
  const scope = resolveInstructionalContext(whole(...docs), db.repositories.sources);
  for (const topicFocus of ["entropy", "other", "absent", undefined]) {
    const plan = buildQuizAiPrompt(
      {
        config: {
          title: "Concepts",
          sourceReferences: whole(...docs),
          questionCounts: { mcq: 6 },
          topicFocus,
        },
        instructionalSources: prepareEvidence(scope, { query: topicFocus, budget: 2800 }),
      },
      limits,
    );
    const data = JSON.parse(plan.providerPrompt.contents);
    expect(data.sourceTargets).toEqual(
      topicFocus === "entropy"
        ? [
            { source: 1, questions: 3 },
            { source: 3, questions: 3 },
          ]
        : [1, 2, 3].map((source) => ({ source, questions: 2 })),
    );
    if (topicFocus === "entropy")
      expect([...plan.evidence.values()].filter((p) => p.source === 2)).toHaveLength(0);
  }
});

it("keeps each cited line represented if a restored deck has a smaller budget", () => {
  const docs = ["a", "b"].map((c) => save([[c.repeat(800), "last line " + c]]));
  const scope = resolveInstructionalContext(whole(...docs), db.repositories.sources);
  const outline = evidencePassages(prepareEvidence(scope, { budget: 2000 }));
  const deck = evidencePassages(
    prepareEvidence(scope, {
      budget: 1500,
      required: outline.flatMap((p) => p.references),
      slices: outline.map((p) => ({
        documentId: p.references[0]!.documentId,
        ordinal: p.ordinal,
        length: p.text.length,
      })),
    }),
  );
  expect(deck.map((p) => p.references)).toEqual(outline.map((p) => p.references));
  expect(deck.map((p) => p.text.length)).toEqual([750, 750]);
});
