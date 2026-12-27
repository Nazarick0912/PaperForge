import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AssessmentPresentationProfileSchema,
  DEFAULT_PRESENTATION_PROFILE,
  ExamAssessmentSchema,
  calculateExamAssessmentMarks,
  checkExamBlueprintConformity,
  type ExamAssessment,
  type ExamBlueprint,
  type ExamLeafQuestion,
  type ExamQuestionItem,
  type PortableContent,
  type SourceReference,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createRepositories } from "../src/infrastructure/database/repositories.js";
import { createExamDraftGenerator } from "../src/modules/exam/generate-exam-draft.js";
import { prepareEvidence, resolveInstructionalContext } from "../src/services/ai/evidence.js";
import { createMockExamGeneration } from "../src/services/ai/mock-exam.js";
import { ServiceError } from "../src/services/errors.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { persistEnrichedSource } from "./helpers/enriched-instructional-source.js";

function idFor(number: number): string {
  return `05100000-0000-4000-8000-${number.toString(16).padStart(12, "0")}`;
}

function fixedMock() {
  let id = 1_000;
  return createMockExamGeneration(() => idFor(id++));
}

function itemLeaves(item: ExamQuestionItem): ExamLeafQuestion[] {
  return item.kind === "question" ? [item] : item.children.flatMap(itemLeaves);
}

function examLeaves(exam: ExamAssessment): ExamLeafQuestion[] {
  return exam.sections.flatMap((section) => section.items.flatMap(itemLeaves));
}

function text(content: PortableContent): string {
  return content.blocks
    .flatMap((block) => (block.type === "paragraph" ? block.inlines : []))
    .map((inline) => (inline.type === "text" ? inline.text : ""))
    .join("\n");
}

function demoBlueprint(): ExamBlueprint {
  const { blueprint } = createServiceFixtures().exam;
  const section = blueprint.sections[0]!;
  const [first, second] = section.items;
  if (first?.kind !== "question" || second?.kind !== "question") {
    throw new Error("Expected two leaf slots in the service fixture.");
  }
  return {
    ...blueprint,
    sections: [
      {
        ...section,
        items: [
          {
            id: idFor(1),
            kind: "group",
            children: [
              { ...first, marksHundredths: 400 },
              {
                id: idFor(2),
                kind: "group",
                children: [
                  { ...second, marksHundredths: 600, guidance: "Explain queue ordering." },
                ],
              },
            ],
          },
        ],
      },
      {
        id: idFor(3),
        title: "Section B: Answer one question",
        answeringPolicy: { mode: "choose", requiredCount: 1 },
        items: [
          { ...first, id: idFor(4), marksHundredths: 1_000 },
          {
            ...second,
            id: idFor(5),
            marksHundredths: 1_000,
            guidance: "Describe a queue operation.",
          },
        ],
      },
    ],
  };
}

const fixtures = createServiceFixtures();
const instructional = fixtures.sources.instructional;
const firstReference = { documentId: instructional.id, segmentId: instructional.segments[0]!.id };
const secondReference = { documentId: instructional.id, segmentId: instructional.segments[1]!.id };
let root: string;
let local: ReturnType<typeof openLocalPersistence>;

function expectDatabaseCounts(assessments: number): void {
  const db = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"), { readOnly: true });
  try {
    expect(db.prepare("SELECT COUNT(*) AS count FROM assessments").get()?.count).toBe(assessments);
    expect(db.prepare("SELECT COUNT(*) AS count FROM ai_usage_attempts").get()?.count).toBe(0);
  } finally {
    db.close();
  }
}

function useLocalPersistence(): void {
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-exam-generation-"));
    local = openLocalPersistence(root);
    const { sources } = local.repositories;
    sources.save(instructional);
    sources.save(fixtures.sources.partialPastPaper);
    sources.save(fixtures.sources.unusableScan);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    local.close();
    rmSync(root, { recursive: true, force: true });
  });
}

function readerFor(...documents: SourceDocument[]) {
  const snapshots = new Map(documents.map((document) => [document.id.toLowerCase(), document]));
  return {
    get(id: string) {
      const document = snapshots.get(id.toLowerCase());
      return document ? { document, originalFileKey: null } : undefined;
    },
  };
}

function generateCorruptedDraft(
  repositories: Parameters<typeof createExamDraftGenerator>[0],
  rich: SourceDocument,
  corrupt: (draft: ExamAssessment) => void,
) {
  const mock = fixedMock();
  return createExamDraftGenerator(repositories, {
    async generateExam(input, options) {
      const draft = await mock.generateExam(input, options);
      corrupt(draft);
      return draft;
    },
  })({
    blueprint: demoBlueprint(),
    instructionalReferences: [
      firstReference,
      { documentId: rich.id, segmentId: rich.segments[0]!.id },
    ],
  });
}

describe("exam draft validation without SQLite", () => {
  it.each([
    ["invalid blueprint", { title: "" }, [firstReference], "INVALID_INPUT"],
    ["empty selection", {}, [], "INVALID_INPUT"],
    ["duplicate selection", {}, [firstReference, firstReference], "INVALID_INPUT"],
    ["missing document", {}, [{ documentId: idFor(99) }], "SOURCE_UNUSABLE"],
    ["missing segment", {}, [{ ...firstReference, segmentId: idFor(99) }], "SOURCE_UNUSABLE"],
    ["unusable scan", {}, [{ documentId: fixtures.sources.unusableScan.id }], "SOURCE_UNUSABLE"],
    [
      "structural source",
      {},
      [{ documentId: fixtures.sources.partialPastPaper.id.toUpperCase() }],
      "SOURCE_UNUSABLE",
    ],
  ] satisfies [string, Partial<ExamBlueprint>, SourceReference[], string][])(
    "rejects %s before generation",
    async (_label, changes, instructionalReferences, code) => {
      const sources = readerFor(
        instructional,
        fixtures.sources.partialPastPaper,
        fixtures.sources.unusableScan,
      );
      const create = vi.fn();
      const generateExam = vi.fn(fixedMock().generateExam);
      const generate = createExamDraftGenerator(
        { sources, assessments: { create } },
        { generateExam },
      );
      await expect(
        generate({ blueprint: { ...demoBlueprint(), ...changes }, instructionalReferences }),
      ).rejects.toMatchObject({ name: "ServiceError", code });
      expect(generateExam).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "blueprint association",
      (draft) => {
        draft.blueprintId = idFor(700);
      },
    ],
    [
      "invalid choose policy",
      (draft) => {
        draft.sections[1]!.answeringPolicy = { mode: "choose", requiredCount: 2 };
      },
    ],
    [
      "missing paired guidance",
      (draft) => {
        Reflect.deleteProperty(examLeaves(draft)[0]!, "marking");
      },
    ],
    [
      "criterion allocation that disagrees with its leaf",
      (draft) => {
        const marking = examLeaves(draft)[1]!.marking;
        if (marking.mode !== "criteria") throw new Error("Expected criteria marking.");
        marking.criteria[0]!.marksHundredths -= 1;
      },
    ],
    [
      "unknown document",
      (draft) => {
        draft.sourceReferences = [{ documentId: idFor(700) }];
      },
    ],
    [
      "structural source citation",
      (draft) => {
        draft.sourceReferences = demoBlueprint().structuralSourceReferences;
      },
    ],
    [
      "document-wide citation from segment scope",
      (draft) => {
        draft.sourceReferences = [{ documentId: instructional.id }];
      },
    ],
    [
      "invalid subgroup reference",
      (draft) => {
        const item = draft.sections[0]!.items[0]!;
        if (item.kind !== "group" || item.children[1]?.kind !== "group")
          throw new Error("Expected subgroup.");
        item.children[1].sourceReferences = [secondReference];
      },
    ],
    [
      "missing leaf citation",
      (draft) => {
        examLeaves(draft)[1]!.sourceReferences = [];
      },
    ],
    [
      "excessive output size",
      (draft) => {
        draft.title = "x".repeat(512 * 1024);
      },
    ],
  ] satisfies [string, (draft: ExamAssessment) => void][])(
    "rejects %s without saving",
    async (_label, corrupt) => {
      const rich = persistEnrichedSource({ persistPdfImportWithVisualAssets: () => [] });
      const sources = readerFor(instructional, rich);
      const create = vi.fn();
      await expect(
        generateCorruptedDraft({ sources, assessments: { create } }, rich, corrupt),
      ).rejects.toMatchObject({ name: "ServiceError", code: "INVALID_OUTPUT" });
      expect(create).not.toHaveBeenCalled();
    },
  );
});

describe("offline examination draft generation", () => {
  useLocalPersistence();

  it.each([false, true])(
    "uses only the plan's presentation (transient %s)",
    async (transientPlan) => {
      const mock = fixedMock();
      const generate = createExamDraftGenerator(local.repositories, {
        async generateExam(input, options) {
          const draft = await mock.generateExam(input, options);
          draft.presentationProfile = AssessmentPresentationProfileSchema.parse({
            confidentialityLabel: "Injected",
          });
          return draft;
        },
      });
      const blueprint = demoBlueprint();
      const input = { blueprint, transientPlan, instructionalReferences: [firstReference] };
      expect((await generate(input)).presentationProfile).toEqual({
        ...DEFAULT_PRESENTATION_PROFILE,
        continuousNumbering: true,
      });
      blueprint.presentationProfile = AssessmentPresentationProfileSchema.parse({
        continuousNumbering: transientPlan,
        headerMeta: { institution: "Pine University" },
      });
      const exam = await generate(input);
      expect(exam.presentationProfile).toEqual(blueprint.presentationProfile);
      expect(exam.presentationProfile?.headerMeta).not.toBe(
        blueprint.presentationProfile.headerMeta,
      );
      expect(exam.blueprintId).toBe(transientPlan ? undefined : blueprint.id);
    },
  );

  it("generates the nested compulsory and choose-one demo and reads it back after SQLite reopens", async () => {
    vi.stubEnv("GEMINI_API_KEY", undefined);
    const fetch = vi.fn(() => {
      throw new Error("Unexpected external request.");
    });
    vi.stubGlobal("fetch", fetch);
    const blueprint = demoBlueprint();
    const generate = createExamDraftGenerator(local.repositories);
    const exam = await generate({ blueprint, instructionalReferences: [firstReference] });

    expect(ExamAssessmentSchema.parse(exam)).toEqual(exam);
    expect(checkExamBlueprintConformity(exam, blueprint)).toEqual({ conforms: true, issues: [] });
    expect(exam.title).toBe("[Deterministic mock] Synthetic Data Structures Midterm Blueprint");
    expect(exam.blueprintId).toBe(blueprint.id);
    expect(exam.sections.map((section) => section.answeringPolicy)).toEqual([
      { mode: "all" },
      { mode: "choose", requiredCount: 1 },
    ]);
    expect(exam.sections[0]!.items[0]).toMatchObject({
      kind: "group",
      blueprintSlotId: idFor(1),
      children: [{ kind: "question" }, { kind: "group", children: [{ kind: "question" }] }],
    });
    const leaves = examLeaves(exam);
    expect(leaves.map((leaf) => leaf.marksHundredths)).toEqual([400, 600, 1000, 1000]);
    expect(calculateExamAssessmentMarks(exam)).toMatchObject({
      offeredMarksHundredths: 3000,
      requiredMarksHundredths: 2000,
    });
    expect(exam.sourceReferences).toEqual([firstReference]);
    for (const leaf of leaves) {
      expect(leaf.sourceReferences).toEqual([firstReference]);
      expect(text(leaf.marking.modelAnswer)).toBe(instructional.segments[0]!.text);
    }
    expect(leaves[0]!.prompt.blocks.map((block) => text({ blocks: [block] }))).toEqual([
      expect.stringContaining("Synthetic Lecture Note — Stacks and Queues: A stack enforces"),
      expect.stringContaining("Compare stack LIFO and queue FIFO ordering and core operations."),
    ]);
    const [first, second] = leaves;
    expect(first).toMatchObject({ cognitiveLevel: "understand", difficulty: "easy" });
    expect(second).toMatchObject({ cognitiveLevel: "apply", difficulty: "medium" });
    if (first?.marking.mode !== "descriptive" || second?.marking.mode !== "criteria") {
      throw new Error("Expected both supported marking modes.");
    }
    expect(text(first.marking.guidance)).toContain("Award up to 4 marks");
    expect(second.marking.criteria.map((criterion) => criterion.marksHundredths)).toEqual([600]);

    local.close();
    local = openLocalPersistence(root);
    expect(local.repositories.assessments.get(exam.id)).toStrictEqual(exam);
    expect(local.repositories.sources.get(instructional.id)?.document).toEqual(instructional);
    expectDatabaseCounts(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("responds to a changed selection and blueprint, and creates a fresh draft each time", async () => {
    const blueprint = demoBlueprint();
    const generate = createExamDraftGenerator(local.repositories);
    const first = await generate({ blueprint, instructionalReferences: [firstReference] });
    const otherSource = await generate({ blueprint, instructionalReferences: [secondReference] });
    const revisedBlueprint = structuredClone(blueprint);
    revisedBlueprint.sections[0]!.items = [
      { id: idFor(6), kind: "question", marksHundredths: 275, cognitiveLevel: "remember" },
    ];
    const otherBlueprint = await generate({
      blueprint: revisedBlueprint,
      instructionalReferences: [firstReference],
    });

    expect(text(examLeaves(otherSource)[0]!.marking.modelAnswer)).toBe(
      instructional.segments[1]!.text,
    );
    expect(text(examLeaves(otherSource)[0]!.prompt)).not.toBe(text(examLeaves(first)[0]!.prompt));
    expect(examLeaves(otherSource)[0]!.sourceReferences).toEqual([secondReference]);
    expect(examLeaves(otherBlueprint).map((leaf) => leaf.marksHundredths)).toEqual([
      275, 1000, 1000,
    ]);
    expect(checkExamBlueprintConformity(otherBlueprint, revisedBlueprint).conforms).toBe(true);
    expect(new Set([first.id, otherSource.id, otherBlueprint.id]).size).toBe(3);
    expect(local.repositories.assessments.get(first.id)).toEqual(first);
    expectDatabaseCounts(3);
  });

  it("produces identical content and associations with controlled IDs and leaves caller inputs intact", async () => {
    const input = {
      blueprint: demoBlueprint(),
      instructionalSources: resolveInstructionalContext(
        [firstReference],
        local.repositories.sources,
      ),
    };
    const original = structuredClone(input);
    expect(await fixedMock().generateExam(input)).toEqual(await fixedMock().generateExam(input));
    expect(input).toStrictEqual(original);

    const request = { blueprint: input.blueprint, instructionalReferences: [firstReference] };
    const originalRequest = structuredClone(request);
    await createExamDraftGenerator(local.repositories)(request);
    expect(request).toStrictEqual(originalRequest);
  });

  it("admits compact observations and retains the document scope for complete evidence", async () => {
    const source = persistEnrichedSource(local);
    const selection = [{ documentId: source.id }];
    const resolved = resolveInstructionalContext(selection, local.repositories.sources);
    const original = structuredClone(resolved);
    const projected = prepareEvidence(resolved);
    expect(projected.sources).toEqual([
      {
        document: resolved.sources[0]!.document,
        selectionScope: "document",
        selectedSegments: [
          source.segments[0],
          { ...source.segments[1], text: "Q1\nQ1 ≈ 73" },
          { ...source.segments[2], text: "Q1 was exactly 73." },
        ],
        warnings: [],
      },
    ]);
    expect(projected.requestedReferences).toEqual(selection);
    expect(resolved).toStrictEqual(original);
    expect(projected.hasPartialSources).toBe(false);

    const mock = fixedMock();
    const generator = { generateExam: vi.fn(mock.generateExam) };
    const exam = await createExamDraftGenerator(
      local.repositories,
      generator,
    )({
      blueprint: demoBlueprint(),
      instructionalReferences: selection,
    });
    expect(generator.generateExam.mock.calls[0]?.[0].instructionalSources).toEqual(projected);
    expect(text(examLeaves(exam)[0]!.marking.modelAnswer)).toBe(
      projected.sources[0]!.selectedSegments.map((s) => s.text).join("\n"),
    );
    expect(local.repositories.sources.get(source.id)?.document).toEqual(source);
  });

  it.each(["text length", "segment count"])(
    "packs a selection beyond the former %s limit",
    async (limit) => {
      const segments =
        limit === "text length"
          ? [{ id: idFor(301), text: "a".repeat(24_000 + 1) }]
          : Array.from({ length: 32 + 1 }, (_, i) => ({
              id: idFor(301 + i),
              text: "Native text.",
            }));
      const source = { ...instructional, id: idFor(300), segments };
      local.repositories.sources.save(source);
      const generator = { generateExam: vi.fn(fixedMock().generateExam) };
      const generate = createExamDraftGenerator(local.repositories, generator);
      await expect(
        generate({
          blueprint: demoBlueprint(),
          instructionalReferences: [{ documentId: source.id }],
        }),
      ).resolves.toMatchObject({ kind: "exam" });
      expect(generator.generateExam).toHaveBeenCalledOnce();
      expectDatabaseCounts(1);
    },
  );
});

describe("authoritative exam draft validation and persistence boundary", () => {
  useLocalPersistence();

  it.each([
    [
      "canonical schema violation",
      (draft) => {
        draft.title = "";
      },
    ],
    [
      "positive but nonconforming marks",
      (draft) => {
        examLeaves(draft)[0]!.marksHundredths = 425;
      },
    ],
    [
      "unselected segment",
      (draft) => {
        draft.sourceReferences = [secondReference];
      },
    ],
    [
      "unselected AI evidence",
      (draft) => {
        draft.sourceReferences = [{ documentId: idFor(200), segmentId: idFor(203) }];
      },
    ],
  ] satisfies [string, (draft: ExamAssessment) => void][])(
    "rejects %s without saving",
    async (_label, corrupt) => {
      const rich = persistEnrichedSource(local);
      await expect(generateCorruptedDraft(local.repositories, rich, corrupt)).rejects.toMatchObject(
        { name: "ServiceError", code: "INVALID_OUTPUT" },
      );
      expectDatabaseCounts(0);
    },
  );

  it("accepts authorized case-insensitive citations and will not overwrite an existing draft ID", async () => {
    const generate = createExamDraftGenerator(local.repositories, {
      async generateExam(input, options) {
        const draft = await fixedMock().generateExam(input, options);
        examLeaves(draft)[0]!.sourceReferences = [
          {
            documentId: firstReference.documentId.toUpperCase(),
            segmentId: firstReference.segmentId.toUpperCase(),
          },
        ];
        return draft;
      },
    });
    const request = { blueprint: demoBlueprint(), instructionalReferences: [firstReference] };
    const first = await generate(request);
    await expect(generate(request)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    expect(local.repositories.assessments.get(first.id)).toEqual(first);
    expectDatabaseCounts(1);
  });

  it("preserves a competing draft committed through a second SQLite connection", async () => {
    const competitor = openLocalPersistence(root);
    let winner: ExamAssessment | undefined;
    try {
      const assessments = local.repositories.assessments;
      const generate = createExamDraftGenerator(
        {
          ...local.repositories,
          assessments: {
            create(draft) {
              const competingDraft = ExamAssessmentSchema.parse({
                ...draft,
                id: draft.id.toUpperCase(),
                title: "Competing valid examination",
              });
              expect(competitor.repositories.assessments.get(draft.id)).toBeUndefined();
              // Commit the other writer between the workflow's validation and its insert.
              competitor.repositories.assessments.create(competingDraft);
              winner = competingDraft;
              assessments.create(draft);
            },
          },
        },
        fixedMock(),
      );
      const [first] = await Promise.allSettled([
        generate({ blueprint: demoBlueprint(), instructionalReferences: [firstReference] }),
      ]);
      if (winner === undefined) {
        throw new Error("The competing draft did not commit.");
      }
      expect({
        first: first.status,
        storedTitle: competitor.repositories.assessments.get(winner.id)?.title,
      }).toEqual({ first: "rejected", storedTitle: winner.title });
      expect(first).toMatchObject({ reason: { name: "ServiceError", code: "INVALID_OUTPUT" } });
      expect(local.repositories.assessments.get(winner.id)).toEqual(winner);
    } finally {
      competitor.close();
    }

    local.close();
    local = openLocalPersistence(root);
    expect(local.repositories.assessments.get(winner.id)).toStrictEqual(winner);
    expectDatabaseCounts(1);
  });

  it("honors an already aborted call before loading or generating", async () => {
    const get = vi.fn(local.repositories.sources.get);
    const generateExam = vi.fn(fixedMock().generateExam);
    const generate = createExamDraftGenerator(
      { ...local.repositories, sources: { get } },
      { generateExam },
    );
    await expect(
      generate(
        { blueprint: demoBlueprint(), instructionalReferences: [firstReference] },
        { signal: AbortSignal.abort() },
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(get).not.toHaveBeenCalled();
    expect(generateExam).not.toHaveBeenCalled();
    expectDatabaseCounts(0);
  });

  it("honors cancellation after validation and before creation", async () => {
    const controller = new AbortController();
    const mock = fixedMock();
    const generate = createExamDraftGenerator(local.repositories, {
      async generateExam(input, options) {
        const draft = await mock.generateExam(input, options);
        const title = draft.title;
        // Cancel while the workflow reads the provider result for canonical validation.
        return Object.defineProperty(draft, "title", {
          get() {
            controller.abort();
            return title;
          },
        });
      },
    });
    await expect(
      generate(
        { blueprint: demoBlueprint(), instructionalReferences: [firstReference] },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expectDatabaseCounts(0);
  });

  it("converts a generator abort to cancellation and passes the caller signal through", async () => {
    const controller = new AbortController();
    const generate = createExamDraftGenerator(local.repositories, {
      async generateExam(_input, options) {
        expect(options?.signal).toBe(controller.signal);
        controller.abort();
        controller.signal.throwIfAborted();
        throw new Error("Expected an aborted signal.");
      },
    });
    await expect(
      generate(
        { blueprint: demoBlueprint(), instructionalReferences: [firstReference] },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expectDatabaseCounts(0);
  });

  it("returns the saved draft if cancellation follows the committed insert", async () => {
    const controller = new AbortController();
    const assessments = local.repositories.assessments;
    const generate = createExamDraftGenerator({
      ...local.repositories,
      assessments: {
        create(draft) {
          assessments.create(draft);
          controller.abort();
        },
      },
    });
    const draft = await generate(
      { blueprint: demoBlueprint(), instructionalReferences: [firstReference] },
      { signal: controller.signal },
    );
    expect(assessments.get(draft.id)).toEqual(draft);
    expectDatabaseCounts(1);
  });

  it("reports a real SQLite write failure as an internal error", async () => {
    const readOnly = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"), {
      readOnly: true,
    });
    try {
      const { assessments } = createRepositories(readOnly, () => false);
      const generate = createExamDraftGenerator({ ...local.repositories, assessments });
      const failure: unknown = await generate({
        blueprint: demoBlueprint(),
        instructionalReferences: [firstReference],
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ServiceError);
      expect(failure).toMatchObject({
        code: "INTERNAL_ERROR",
        message: "The examination draft could not be generated or saved.",
        cause: { errcode: 8 }, // SQLITE_READONLY
      });
      expect(JSON.stringify(failure)).not.toContain("cause");
      expectDatabaseCounts(0);
    } finally {
      readOnly.close();
    }
  });

  it("converts unexpected generation failures to a safe service error without saving", async () => {
    const cause = new Error("private failure detail");
    const generate = createExamDraftGenerator(local.repositories, {
      async generateExam() {
        throw cause;
      },
    });
    const failure: unknown = await generate({
      blueprint: demoBlueprint(),
      instructionalReferences: [firstReference],
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ServiceError);
    expect(failure).toMatchObject({
      code: "INTERNAL_ERROR",
      message: "The examination draft could not be generated or saved.",
      cause,
    });
    expectDatabaseCounts(0);
  });
});
