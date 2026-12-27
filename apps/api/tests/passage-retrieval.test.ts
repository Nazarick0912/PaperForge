import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  projectSourceSegmentText,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { afterEach, expect, it, vi } from "vitest";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { runAsOwner } from "../src/infrastructure/database/ownership.js";
import { buildQuizAiPrompt } from "../src/modules/quiz/quiz-ai-prompt.js";
import { createQuizAiGeneration } from "../src/modules/quiz/quiz-ai-generation.js";
import {
  createSlideGeneration,
  outlineEvidence,
  passageSlice,
} from "../src/services/ai/slide-generation.js";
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

let fixture: { root: string; db: ReturnType<typeof openLocalPersistence> } | undefined;
function persistence() {
  if (!fixture) {
    const root = mkdtempSync(join(tmpdir(), "paperforge-packing-"));
    fixture = { root, db: openLocalPersistence(root) };
  }
  return fixture.db;
}
afterEach(() => {
  if (!fixture) return;
  fixture.db.close();
  rmSync(fixture.root, { recursive: true, force: true });
  fixture = undefined;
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
  persistence().repositories.sources.save(document);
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
  const scope = resolveInstructionalContext(
    whole(large, small),
    persistence().repositories.sources,
  );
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
    resolveInstructionalContext(whole(...docs), persistence().repositories.sources),
    { budget: 1500 },
  );
  expect(evidencePassages(packed).map((p) => p.text.length)).toEqual([750, 750]);
  expect(packed.sources.every((s) => s.selectionScope === "segments")).toBe(true);
});
it("shares the pilot wire budget across multilingual sources and preserves reauthorization", () => {
  const docs = Array.from({ length: 8 }, () => save([["植物".repeat(735)]]));
  const packed = preparePilotEvidence(
    resolveInstructionalContext(whole(...docs), persistence().repositories.sources),
  );
  const passages = evidencePassages(packed);
  expect(passages.map((p) => p.source)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(passages.every((p) => p.text.length > 0 && p.text.length < 1470)).toBe(true);
  expect(evidencePassages(preparePilotEvidence(packed))).toEqual(passages);
});
it("uses owner-scoped BM25 hits without discarding all unmatched sections", () => {
  const owner = testAuth(persistence().repositories).user.id;
  const doc = runAsOwner(owner, () =>
    save(pages.map((p, i) => (i === 2 ? [...p, "calibration"] : p))),
  );
  const refs = whole(doc);
  expect(() =>
    runAsOwner(randomUUID(), () =>
      resolveInstructionalContext(refs, persistence().repositories.sources),
    ),
  ).toThrow(/resolved/);
  runAsOwner(owner, () => {
    const context = resolveInstructionalContext(refs, persistence().repositories.sources);
    expect(
      evidencePassages(prepareEvidence(context, { query: "calibration", budget: 1100 })).map(
        (p) => p.location?.from,
      ),
    ).toEqual([1, 3]);
    const chosen = prepareEvidence(context, {
      budget: 530,
      plans: [{ sourceReferences: [{ documentId: doc.id, segmentId: doc.segments.at(-1)!.id }] }],
    });
    expect(evidencePassages(chosen)[0]?.location?.from).toBe(9);
  });
});
it("clips evidence to exact selected lines including split chunks", () => {
  const doc = save([["Hidden title", "selected ".repeat(240), "secret neighbour"]]);
  const refs = [{ documentId: doc.id, segmentId: doc.segments[1]!.id }];
  const sources = resolveInstructionalContext(refs, persistence().repositories.sources);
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
  const all = resolveInstructionalContext(whole(doc), persistence().repositories.sources);
  expect(all.hasPartialSources).toBe(true);
  expect(() => requireGapConfirmation(all, false)).toThrow(/needs checking.*page 2/);
  const clear = resolveInstructionalContext(
    [{ documentId: doc.id, segmentId: doc.segments[0]!.id }],
    persistence().repositories.sources,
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
      instructionalSources: resolveInstructionalContext(refs, persistence().repositories.sources),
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

it("builds a reordered deck from surviving slides alone despite stale aggregates", async () => {
  const doc = save([["First lesson"], ["Removed lesson"], ["Third lesson"]]);
  const scope = resolveInstructionalContext(whole(doc), persistence().repositories.sources);
  const service = createSlideGeneration();
  const outline = await service.generateSlideOutline({
    config: { title: "Lesson", sourceReferences: whole(doc), targetSlideCount: 3 },
    instructionalSources: scope,
  });
  const slides = outline.sections[0]!.slides;
  slides.splice(1, 1);
  slides.reverse();
  const packed = prepareEvidence(scope, outlineEvidence(outline));
  const deck = await service.generateSlideDeck({
    outline,
    instructionalSources: packed,
    theme: "deep-navy",
  });
  const kept = slides.flatMap((s) => s.sourceReferences);
  expect(deck.sourceReferences).toEqual(kept);
  expect(deck.sections[0]!.sourceReferences).toEqual(kept);
  expect(evidencePassages(packed).flatMap((p) => p.references)).toHaveLength(2);
});

it("searches the approved selection for each added slide beside a cited one", async () => {
  const doc = save(
    Array.from({ length: 15 }, (_, i) => [
      "Chapter " +
        (i + 1) +
        " explains " +
        (i === 8 ? "osmosis" : i === 14 ? "osmosis osmosis osmosis" : "diffusion") +
        ".",
    ]),
  );
  const refs = doc.segments.slice(0, 14).map((s) => ({ documentId: doc.id, segmentId: s.id }));
  const scope = resolveInstructionalContext(refs, persistence().repositories.sources);
  const cited = refs.slice(0, 1);
  const slides = [
    { id: randomUUID(), title: "Basics", sourceReferences: cited },
    { id: randomUUID(), title: "Chapter 14", sourceReferences: [] },
    { id: randomUUID(), title: "Application", summary: "Explain osmosis", sourceReferences: [] },
  ];
  const outline = {
    id: randomUUID(),
    title: "Lesson",
    sourceReferences: cited,
    sections: [{ id: randomUUID(), title: "Overview", sourceReferences: cited, slides }],
  };
  const deck = await createSlideGeneration().generateSlideDeck({
    outline,
    instructionalSources: scope,
    theme: "deep-navy",
  });
  expect(deck.sections[0]!.slides.map((s) => s.sourceReferences)).toEqual([
    cited,
    [refs[13]],
    [refs[8]],
  ]);
  expect(slides[1]!.sourceReferences).toEqual([]);
});

it("shares a small window across cited lines even when one passage has 24", () => {
  const doc = save([
    Array.from({ length: 24 }, (_, i) => "Line " + i + " detail"),
    ...Array.from({ length: 35 }, (_, i) => ["Topic " + i + " information ".repeat(8)]),
  ]);
  const scope = resolveInstructionalContext(whole(doc), persistence().repositories.sources);
  const all = evidencePassages(prepareEvidence(scope));
  expect(all).toHaveLength(36);
  const packed = evidencePassages(
    prepareEvidence(scope, {
      budget: 1500,
      plans: all.map((p) => ({ sourceReferences: p.references, passageSlices: [passageSlice(p)] })),
    }),
  );
  expect(packed.map((p) => p.references)).toEqual(all.map((p) => p.references));
  expect(packed.reduce((sum, p) => sum + p.text.length, 0)).toBeLessThanOrEqual(1500);
});

it.each([true, false])(
  "keeps each slide grounded when not all cited lines fit (legacy %s)",
  async (legacy) => {
    const doc = save(
      Array.from({ length: 96 }, (_, i) =>
        Array.from({ length: 24 }, (_, j) => "Lesson " + i + " detail " + j),
      ),
    );
    const scope = resolveInstructionalContext(whole(doc), persistence().repositories.sources);
    const all = evidencePassages(prepareEvidence(scope));
    const slides = Array.from({ length: 12 }, (_, i) => {
      const cited = all.slice(i * 4, i * 4 + 4);
      return {
        id: randomUUID(),
        title: "Plan " + i,
        sourceReferences: cited.flatMap((p) => p.references),
        passageSlices: legacy ? undefined : cited.map(passageSlice),
      };
    });
    const refs = slides.flatMap((s) => s.sourceReferences);
    const outline = {
      id: randomUUID(),
      title: "Lesson",
      sourceReferences: refs,
      sections: [{ id: randomUUID(), title: "Intro", slides, sourceReferences: refs }],
    };
    const packed = prepareEvidence(scope, { ...outlineEvidence(outline), budget: 1500 });
    const deck = await createSlideGeneration().generateSlideDeck({
      outline,
      instructionalSources: packed,
      theme: "deep-navy",
    });
    for (const [i, slide] of deck.sections[0]!.slides.entries()) {
      expect(slide.sourceReferences.length).toBeGreaterThan(0);
      expect(slides[i]!.sourceReferences).toEqual(expect.arrayContaining(slide.sourceReferences));
    }
    expect(evidencePassages(packed).reduce((sum, p) => sum + p.text.length, 0)).toBeLessThanOrEqual(
      1500,
    );
  },
);

it("ranks partial passages only on selected text, including real selected hits", () => {
  const partial = save([["Entropy ".repeat(80), "Huffman codes"]]);
  const other = save([["Entropy and probability"]]);
  const scope = resolveInstructionalContext(
    [{ documentId: partial.id, segmentId: partial.segments[1]!.id }, ...whole(other)],
    persistence().repositories.sources,
  );
  const targets = (query: string) =>
    evidencePassages(prepareEvidence(scope, { query })).map((p) => p.source);
  expect(targets("entropy")).toEqual([2]);
  expect(targets("Huffman")).toEqual([1]);
});

it.each(["and the of in with", "dan yang di dengan untuk"])(
  "ignores function words in topic focus (%s)",
  (words) => {
    const docs = [save([[words]]), save([["Huffman"]])];
    const scope = resolveInstructionalContext(whole(...docs), persistence().repositories.sources);
    const targets = (query: string) =>
      evidencePassages(prepareEvidence(scope, { query })).map((p) => p.source);
    expect(targets(words + " entropy")).toEqual([1, 2]);
    expect(targets(words + " Huffman")).toEqual([2]);
  },
);

it("reuses just the clipped outline passage with the same text and citations", () => {
  const docs = ["a", "b"].map((c) => save([[c.repeat(600), "next ".repeat(100), "omitted"]]));
  const scope = resolveInstructionalContext(whole(...docs), persistence().repositories.sources);
  const [first] = evidencePassages(prepareEvidence(scope, { budget: 1500 }));
  expect(first!.references).toHaveLength(2);
  const deck = evidencePassages(
    prepareEvidence(scope, { budget: 1500, plans: [{ sourceReferences: first!.references }] }),
  );
  expect(deck[0]).toEqual(first);
});
it("pins one chunk per long citation and shares a smaller budget", () => {
  const docs = ["a", "b"].map((c) => save([[c.repeat(95936)]]));
  const scope = resolveInstructionalContext(whole(...docs), persistence().repositories.sources);
  const required = docs.map((d) => ({ documentId: d.id, segmentId: d.segments[0]!.id }));
  const deck = evidencePassages(
    prepareEvidence(scope, { budget: 1500, plans: [{ sourceReferences: required }] }),
  );
  expect(deck.map((p) => p.text.length)).toEqual([750, 750]);
});
it("targets strong BM25 matches and shares equally for ties and misses", () => {
  const docs = ["entropy coding", "unrelated subject", "entropy coding"].map((t) =>
    save(Array.from({ length: 6 }, (_, i) => [t + " " + i + " diffusion ".repeat(90)])),
  );
  const scope = resolveInstructionalContext(whole(...docs), persistence().repositories.sources);
  for (const topicFocus of ["entropy", "diffusion", "absent", undefined]) {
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

it("combines sources in about one quiz question in five, hardest first", () => {
  const docs = [1, 2, 3].map((n) => save([["Chapter " + n + " explains one idea."]]));
  const combined = (selected: SourceDocument[], questionCounts: Record<string, number>) => {
    const refs = whole(...selected);
    const plan = buildQuizAiPrompt(
      {
        config: { title: "Revision", sourceReferences: refs, questionCounts },
        instructionalSources: resolveInstructionalContext(refs, persistence().repositories.sources),
      },
      limits,
    );
    return [...plan.slots.values()]
      .filter((slot) => slot.combinesSources)
      .map(({ slot, kind, difficulty }) => [slot, kind, difficulty]);
  };
  const mix = { mcq: 4, trueFalse: 2, fillInBlank: 2, shortAnswer: 2 };
  expect(combined(docs, mix)).toEqual([
    ["q3", "mcq", "hard"],
    ["q9", "shortAnswer", "hard"],
  ]);
  expect(combined(docs, { mcq: 3 })).toEqual([["q3", "mcq", "hard"]]);
  expect(combined(docs.slice(1), { trueFalse: 1 })).toHaveLength(1);
  expect(combined(docs.slice(0, 1), mix)).toEqual([]);
});

it("keeps each cited line represented if a restored deck has a smaller budget", () => {
  const docs = ["a", "b"].map((c) => save([[c.repeat(800), "last line " + c]]));
  const scope = resolveInstructionalContext(whole(...docs), persistence().repositories.sources);
  const outline = evidencePassages(prepareEvidence(scope, { budget: 2000 }));
  const deck = evidencePassages(
    prepareEvidence(scope, {
      budget: 1500,
      plans: outline.map((p) => ({
        sourceReferences: p.references,
        passageSlices: [passageSlice(p)],
      })),
    }),
  );
  expect(deck.map((p) => p.references)).toEqual(outline.map((p) => p.references));
  expect(deck.map((p) => p.text.length)).toEqual([750, 750]);
});
