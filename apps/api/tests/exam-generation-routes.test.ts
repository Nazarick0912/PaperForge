import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintCandidateSchema,
  ExamBlueprintDraftDetailResponseSchema,
  ExamGenerationCapabilitiesResponseSchema,
  GenerateExamAssessmentResponseSchema,
  GeneratedExamAssessmentDetailResponseSchema,
  GeneratedExamAssessmentListResponseSchema,
  SourceDocumentSchema,
  checkExamBlueprintConformity,
  type ExamBlueprintCandidate,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  SourceDocumentInUseError,
  openLocalPersistence,
} from "../src/infrastructure/database/index.js";
import { printHtml } from "../src/modules/editor/pdf.js";
import { createExamBlueprintLifecycleService } from "../src/modules/exam/blueprint-lifecycle.js";
import { createExamDraftGenerator } from "../src/modules/exam/generate-exam-draft.js";
import { createMockExamGeneration } from "../src/services/ai/mock-exam.js";
import { ServiceError } from "../src/services/errors.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";
import { paper } from "./helpers/exam-structural-sources.js";

const ORIGIN = "http://127.0.0.1:3000";

function makeTestEnv() {
  return parseEnv({
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: "3000",
    DATA_DIR: ".data/test-exam-gen",
  });
}

function makeSource(
  id: string,
  fileName: string,
  segments: readonly string[],
  status: SourceDocument["status"] = "ready",
): SourceDocument {
  return SourceDocumentSchema.parse({
    id,
    fileName,
    format: "pdf",
    status,
    segments: segments.map((text, index) => ({
      id: randomUUID(),
      text,
      locator: { kind: "pdf-page", pageNumber: index + 1 },
    })),
    warnings:
      status === "unusable"
        ? [{ code: "NO_USABLE_TEXT", message: "No readable text could be extracted." }]
        : [],
  });
}

function makeConfirmedSetup(root: string) {
  const store = openLocalPersistence(root);
  const pastPaperId = randomUUID();
  const lectureNotes1Id = randomUUID();
  const lectureNotes2Id = randomUUID();
  const unusableSourceId = randomUUID();

  const pastPaper = makeSource(pastPaperId, "past-exam-2025.pdf", [
    "SECTION A — Answer all questions. Q1 (7.5 marks). Q2 (12.5 marks: part (a) 5 marks, part (b) 7.5 marks).",
  ]);
  const lecture1 = makeSource(lectureNotes1Id, "week-03-scheduling.pdf", [
    "Round-robin CPU scheduling assigns a fixed time quantum to each process in a circular ready queue.",
    "Shortest Remaining Time First (SRTF) is the preemptive variant of Shortest Job First scheduling.",
  ]);
  const lecture2 = makeSource(lectureNotes2Id, "week-05-virtual-memory.pdf", [
    "Demand paging loads memory pages into physical frames only when a page fault occurs during execution.",
    "Belady's anomaly demonstrates that FIFO page replacement can suffer more page faults with more frames.",
  ]);
  const unusable = makeSource(unusableSourceId, "blank-scan.pdf", [], "unusable");

  asTestOwner(store, () => {
    store.repositories.sources.save(pastPaper);
    store.repositories.sources.save(lecture1);
    store.repositories.sources.save(lecture2);
    store.repositories.sources.save(unusable);
  });

  const draftId = randomUUID();
  const secAId = randomUUID();
  const q1Id = randomUUID();
  const q2GroupId = randomUUID();
  const q2aId = randomUUID();
  const q2bId = randomUUID();

  const candidate: ExamBlueprintCandidate = ExamBlueprintCandidateSchema.parse({
    id: draftId,
    title: "Operating Systems Final Examination",
    targetDifficulty: "medium",
    structuralSourceReferences: [{ documentId: pastPaperId }],
    sections: [
      {
        id: secAId,
        title: "Section A: Core Systems",
        instructions: "Answer all questions in this section.",
        answeringPolicy: { mode: "all" },
        items: [
          {
            id: q1Id,
            kind: "question",
            marksHundredths: 750,
            cognitiveLevel: "understand",
            difficulty: "easy",
            guidance: "Focus on scheduling trade-offs.",
          },
          {
            id: q2GroupId,
            kind: "group",
            guidance: "Analyze virtual memory behavior.",
            children: [
              {
                id: q2aId,
                kind: "question",
                marksHundredths: 500,
                cognitiveLevel: "remember",
                difficulty: "easy",
              },
              {
                id: q2bId,
                kind: "question",
                marksHundredths: 750,
                cognitiveLevel: "analyze",
                difficulty: "hard",
                guidance: "Evaluate replacement anomalies.",
              },
            ],
          },
        ],
      },
    ],
    extractionIssues: [],
  });

  const workingDraft = {
    id: draftId,
    title: "Operating Systems Final Examination",
    targetDifficulty: "medium" as const,
    structuralSourceReferences: [{ documentId: pastPaperId }],
    sections: [
      {
        id: secAId,
        title: "Section A: Core Systems",
        instructions: "Answer all questions in this section.",
        policyMode: "all" as const,
        rawRequiredCount: "",
        items: [
          {
            id: q1Id,
            kind: "question" as const,
            rawMarks: "7.5",
            cognitiveLevel: "understand" as const,
            difficulty: "easy" as const,
            guidance: "Focus on scheduling trade-offs.",
          },
          {
            id: q2GroupId,
            kind: "group" as const,
            guidance: "Analyze virtual memory behavior.",
            children: [
              {
                id: q2aId,
                kind: "question" as const,
                rawMarks: "5",
                cognitiveLevel: "remember" as const,
                difficulty: "easy" as const,
                guidance: "",
              },
              {
                id: q2bId,
                kind: "question" as const,
                rawMarks: "7.5",
                cognitiveLevel: "analyze" as const,
                difficulty: "hard" as const,
                guidance: "Evaluate replacement anomalies.",
              },
            ],
          },
        ],
      },
    ],
  };

  asTestOwner(store, () =>
    store.repositories.examBlueprintLifecycle.createDraft({
      id: draftId,
      sourceDocumentId: pastPaperId,
      extractionMode: "offline",
      originalCandidate: candidate,
      workingDraft,
      reviewDecisions: [],
      nowIso: "2026-12-20T03:00:00.000Z",
    }),
  );

  const env = makeTestEnv();
  const app = createApp(env, {
    auth: testAuth(store.repositories),
    exam: {
      sources: store.repositories.sources,
      blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      assessments: store.repositories.assessments,
    },
  });

  return {
    store,
    app,
    env,
    pastPaperId,
    lectureNotes1Id,
    lectureNotes2Id,
    unusableSourceId,
    draftId,
    workingDraft,
  };
}

async function confirmDraftViaHttp(app: ReturnType<typeof createApp>, draftId: string) {
  const res = await app.request(`/api/v1/exams/blueprint-drafts/${draftId}/confirm`, {
    method: "POST",
    headers: {
      Host: "127.0.0.1:3000",
      "Content-Type": "application/json",
      Origin: ORIGIN,
      [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
    },
    body: JSON.stringify({ expectedRevision: 1 }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    confirmation: { blueprintId: string; blueprint: unknown };
  };
  return body.confirmation;
}

function generateRequest(
  body: unknown,
  extraHeaders: Record<string, string> = {},
  signal?: AbortSignal,
) {
  return new Request(`${ORIGIN}/api/v1/exams/generate`, {
    method: "POST",
    headers: {
      Host: "127.0.0.1:3000",
      "Content-Type": "application/json",
      Origin: ORIGIN,
      [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}

describe("PF-06.4B Confirmed Blueprint & Examination Generation HTTP Integration", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-exam-gen-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it.each([
    { notation: "parentheses-marks", questions: ["Q1 Explain (5 marks)"] },
    {
      notation: "fraction-total",
      questions: [
        "1. (a) (i) Explain (10/100)",
        "(ii) Compare (20/100)",
        "(b) Describe (30/100)",
        "2. Summarize (40/100)",
      ],
    },
  ])(
    "carries offline $notation through review, confirmation and a persisted exam",
    async ({ notation, questions }) => {
      const { store, app, lectureNotes1Id } = makeConfirmedSetup(root);
      try {
        const source = paper([
          "Exam title: Logic",
          "SULIT",
          "Section A",
          "Answer all questions.",
          ...questions,
        ]);
        asTestOwner(store, () => store.repositories.sources.save(source));
        const response = await app.request("/api/v1/exams/blueprint-drafts", {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            origin: ORIGIN,
            "content-type": "application/json",
            [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
          },
          body: JSON.stringify({ documentId: source.id, mode: "offline", title: "Logic practice" }),
        });
        expect(response.status).toBe(201);
        const { draft, eligibility } = ExamBlueprintDraftDetailResponseSchema.parse(
          await response.json(),
        );
        expect(eligibility.eligible, JSON.stringify(draft.originalCandidate)).toBe(true);
        const presentationProfile = draft.originalCandidate.presentationProfile;
        expect(presentationProfile).toMatchObject({
          confidentialityLabel: "SULIT",
          markNotation: notation,
        });
        expect(draft.workingDraft.presentationProfile).toEqual(presentationProfile);
        const { blueprint, blueprintId } = await confirmDraftViaHttp(app, draft.id);
        expect(blueprint).toMatchObject({ presentationProfile });
        const generated = await app.request(
          generateRequest({
            blueprintId,
            instructionalReferences: [{ documentId: lectureNotes1Id }],
            mode: "mock",
          }),
        );
        expect(generated.status).toBe(201);
        const { assessment } = GenerateExamAssessmentResponseSchema.parse(await generated.json());
        expect(assessment.presentationProfile).toEqual({
          ...presentationProfile,
          continuousNumbering: true,
        });
        if (notation === "fraction-total")
          expect(assessment.sections[0]?.items).toMatchObject([
            {
              kind: "group",
              children: [
                { kind: "group", children: [{ marksHundredths: 1000 }, { marksHundredths: 2000 }] },
                { marksHundredths: 3000 },
              ],
            },
            { marksHundredths: 4000 },
          ]);
        expect(
          asTestOwner(store, () => store.repositories.assessments.get(assessment.id)),
        ).toMatchObject({ presentationProfile });
      } finally {
        store.close();
      }
    },
  );

  it("prints the new exam's course instead of the past paper's and leaves saved exams alone", async () => {
    const { store, app, lectureNotes1Id } = makeConfirmedSetup(root);
    const lifecycle = (path: string, method: string, body: unknown) =>
      app.request("/api/v1/exams/blueprint-drafts" + path, {
        method,
        headers: {
          host: "127.0.0.1:3000",
          origin: ORIGIN,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
        },
        body: JSON.stringify(body),
      });
    const generate = async (blueprintId: string) => {
      const response = await app.request(
        generateRequest({
          blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          mode: "mock",
        }),
      );
      expect(response.status).toBe(201);
      return GenerateExamAssessmentResponseSchema.parse(await response.json()).assessment;
    };
    const print = (assessment: Awaited<ReturnType<typeof generate>>) =>
      printHtml(assessment, "questionPaper", undefined, undefined, "SYN202");
    try {
      const source = paper([
        "Course: SYN101 Synthetic Methods",
        "Exam title: SYN101 Synthetic Methods Final",
        "SULIT",
        "Section A",
        "Answer all questions.",
        "Q1 Explain (5 marks)",
      ]);
      asTestOwner(store, () => store.repositories.sources.save(source));
      const created = await lifecycle("", "POST", {
        documentId: source.id,
        mode: "offline",
        title: "New final",
      });
      expect(created.status).toBe(201);
      const { draft } = ExamBlueprintDraftDetailResponseSchema.parse(await created.json());
      expect(draft.originalCandidate.title).toBe("SYN101 Synthetic Methods Final");
      expect(draft.workingDraft.title).toBe("New final");
      expect(draft.originalCandidate.presentationProfile?.headerMeta).toMatchObject({
        courseCode: "SYN101",
        courseTitle: "Synthetic Methods",
      });

      const fresh = await generate((await confirmDraftViaHttp(app, draft.id)).blueprintId);
      expect(fresh.presentationProfile?.confidentialityLabel).toBe("SULIT");
      expect(print(fresh)).toContain("SYN202");
      expect(print(fresh)).toContain("New final");
      expect(print(fresh)).not.toMatch(/SYN101|Synthetic Methods/);

      // A saved exam that already carries a course in its format keeps printing it.
      const saved = {
        ...fresh,
        presentationProfile: {
          ...fresh.presentationProfile!,
          headerMeta: { courseCode: "SYN303", runningCode: "SYN303/A" },
        },
      };
      asTestOwner(store, () => store.repositories.assessments.save(saved));
      const reopened = asTestOwner(store, () => store.repositories.assessments.get(saved.id));
      if (reopened?.kind !== "exam") throw new Error("Expected the saved exam");
      expect(print(reopened)).toContain("SYN303/A");
      expect(print(reopened)).not.toContain("SYN202");
    } finally {
      store.close();
    }
  });

  it("grounds mock questions only in the selected segment", async () => {
    const { store, app, draftId, lectureNotes1Id: documentId } = makeConfirmedSetup(root);
    try {
      const { blueprintId } = await confirmDraftViaHttp(app, draftId);
      const source = asTestOwner(store, () => store.repositories.sources.get(documentId))!.document;
      const instructionalReferences = [{ documentId, segmentId: source.segments[1]!.id }];
      const response = await app.request(
        generateRequest({ blueprintId, instructionalReferences, mode: "mock" }),
      );
      expect(response.status).toBe(201);
      const { assessment } = GenerateExamAssessmentResponseSchema.parse(await response.json());
      expect(assessment.sections[0]!.items).toMatchObject([
        { sourceReferences: instructionalReferences },
        {
          children: [
            { sourceReferences: instructionalReferences },
            { sourceReferences: instructionalReferences },
          ],
        },
      ]);
    } finally {
      store.close();
    }
  });
  it("includes an older confirmation beyond the first page in exam detail", async () => {
    const { store, app, draftId, workingDraft, lectureNotes1Id } = makeConfirmedSetup(root);
    try {
      const { blueprintId } = await confirmDraftViaHttp(app, draftId);
      const response = await app.request(
        generateRequest({
          blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          mode: "mock",
          requestId: randomUUID(),
        }),
      );
      const { assessment } = GenerateExamAssessmentResponseSchema.parse(await response.json());
      asTestOwner(store, () => {
        const lifecycle = store.repositories.examBlueprintLifecycle;
        const service = createExamBlueprintLifecycleService({
          lifecycle,
          sources: store.repositories.sources,
          now: () => "2099-01-01T00:00:00.000Z",
        });
        for (let revision = 1; revision <= 100; revision++) {
          lifecycle.updateDraft({
            draftId,
            expectedRevision: revision,
            workingDraft,
            reviewDecisions: [],
            nowIso: "2099-01-01T00:00:00.000Z",
          });
          service.confirmDraft({ draftId, expectedRevision: revision + 1 });
        }
        expect(service.listConfirmedBlueprints().some((b) => b.blueprintId === blueprintId)).toBe(
          false,
        );
      });
      const result = await app.request("/api/v1/exams/assessments/" + assessment.id);
      const detail = GeneratedExamAssessmentDetailResponseSchema.parse(await result.json());
      expect(detail.confirmation).toMatchObject({ blueprintId, draftRevision: 1 });
    } finally {
      store.close();
    }
  });

  it("generates an offline mock ExamAssessment from a confirmed blueprint, preserves exact structure/marks/guidance, persists across SQLite reopen, and protects referenced instructional sources", async () => {
    const { store, app, pastPaperId, lectureNotes1Id, lectureNotes2Id, draftId } =
      makeConfirmedSetup(root);
    let storeClosed = false;
    try {
      const confirmed = await confirmDraftViaHttp(app, draftId);
      const requestId = randomUUID();

      const genRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [
            { documentId: lectureNotes1Id },
            { documentId: lectureNotes2Id },
          ],
          mode: "mock",
          requestId,
        }),
      );
      expect(genRes.status).toBe(201);
      const generated = GenerateExamAssessmentResponseSchema.parse(await genRes.json());

      expect(generated.mode).toBe("mock");
      expect(generated.deduplicated).toBe(false);
      expect(generated.summary.isMockGenerated).toBe(true);
      expect(generated.assessment.title).toContain("[Deterministic mock]");
      expect(generated.assessment.blueprintId).toBe(confirmed.blueprintId);
      expect(generated.summary.offeredMarksHundredths).toBe(2000);
      expect(generated.summary.requiredMarksHundredths).toBe(2000);
      expect(generated.summary.sectionCount).toBe(1);
      expect(generated.summary.leafCount).toBe(3);
      expect(generated.summary.instructionalSourceCount).toBe(2);

      // Verify exact canonical conformity to immutable confirmed blueprint
      const storedBlueprint = asTestOwner(store, () =>
        store.repositories.blueprints.get(confirmed.blueprintId),
      )!;
      expect(checkExamBlueprintConformity(generated.assessment, storedBlueprint).conforms).toBe(
        true,
      );

      // Verify zero structural source citations in generated assessment
      const allCitedDocs = new Set([
        ...generated.assessment.sourceReferences.map((r) => r.documentId.toLowerCase()),
      ]);
      expect(allCitedDocs.has(pastPaperId.toLowerCase())).toBe(false);
      expect(allCitedDocs.has(lectureNotes1Id.toLowerCase())).toBe(true);

      // Verify listing and detail endpoints
      const listRes = await app.request(
        `/api/v1/exams/assessments?blueprintId=${confirmed.blueprintId}`,
      );
      expect(listRes.status).toBe(200);
      const listBody = GeneratedExamAssessmentListResponseSchema.parse(await listRes.json());
      expect(listBody.assessments).toHaveLength(1);
      expect(listBody.assessments[0]!.assessmentId).toBe(generated.assessment.id);

      const detailRes = await app.request(`/api/v1/exams/assessments/${generated.assessment.id}`);
      expect(detailRes.status).toBe(200);
      const detailBody = GeneratedExamAssessmentDetailResponseSchema.parse(await detailRes.json());
      expect(detailBody.assessment).toEqual(generated.assessment);
      expect(detailBody.confirmation?.blueprintId).toBe(confirmed.blueprintId);

      // Verify referenced instructional source cannot be deleted while assessment persists
      expect(() =>
        asTestOwner(store, () => store.repositories.sources.delete(lectureNotes1Id)),
      ).toThrow(SourceDocumentInUseError);

      // Reopen SQLite database and verify persistence survives restart
      store.close();
      storeClosed = true;
      const reopened = openLocalPersistence(root);
      try {
        expect(
          asTestOwner(reopened, () =>
            reopened.repositories.assessments.getExam(generated.assessment.id),
          ),
        ).toEqual(generated.assessment);
        expect(reopened.repositories.assessments.listExams(confirmed.blueprintId)).toHaveLength(1);
      } finally {
        reopened.close();
      }
    } finally {
      if (!storeClosed) {
        store.close();
      }
    }
  });

  it("enforces confirmed blueprint authority, structural source separation, invalid input rejection, and missing/unusable source errors", async () => {
    const { store, app, pastPaperId, lectureNotes1Id, unusableSourceId, draftId } =
      makeConfirmedSetup(root);
    try {
      // Missing local-only intent header -> 403
      const noIntent = await app.request(`${ORIGIN}/api/v1/exams/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify({
          blueprintId: randomUUID(),
          instructionalReferences: [{ documentId: lectureNotes1Id }],
        }),
      });
      expect(noIntent.status).toBe(403);

      // Rejects unconfirmed working draft ID -> 422
      const unconfirmedRes = await app.request(
        generateRequest({
          blueprintId: draftId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
        }),
      );
      expect(unconfirmedRes.status).toBe(422);
      expect(await unconfirmedRes.text()).toMatch(/not been confirmed/i);

      // Rejects non-existent blueprint ID -> 404
      const missingBpRes = await app.request(
        generateRequest({
          blueprintId: randomUUID(),
          instructionalReferences: [{ documentId: lectureNotes1Id }],
        }),
      );
      expect(missingBpRes.status).toBe(404);

      const confirmed = await confirmDraftViaHttp(app, draftId);

      // Rejects client attempting to supply replacement blueprint / unknown key -> 400
      const unknownKeyRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          blueprint: confirmed.blueprint,
        }),
      );
      expect(unknownKeyRes.status).toBe(400);

      // Rejects empty instructional references -> 400
      const emptyRefsRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [],
        }),
      );
      expect(emptyRefsRes.status).toBe(400);

      // Rejects unsupported live mode -> 400
      const liveModeRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          mode: "gemini",
        }),
      );
      expect(liveModeRes.status).toBe(400);

      // Rejects structural past paper as instructional source -> 422
      const structuralOverlapRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: pastPaperId }],
        }),
      );
      expect(structuralOverlapRes.status).toBe(422);
      expect(await structuralOverlapRes.text()).toMatch(/structural source/i);

      // Rejects missing instructional source -> 404
      const missingSourceRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: randomUUID() }],
        }),
      );
      expect(missingSourceRes.status).toBe(404);

      // Rejects unusable instructional source -> 422
      const unusableSourceRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: unusableSourceId }],
        }),
      );
      expect(unusableSourceRes.status).toBe(422);
      expect(await unusableSourceRes.text()).toMatch(/unusable/i);

      // Zero assessments persisted after all rejected calls
      expect(store.repositories.assessments.listExams()).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("prevents duplicate submissions via requestId idempotency and in-flight locking, preserves confirmed snapshot immutability after later draft edits, and handles failure/cancellation cleanly", async () => {
    const { store, env, lectureNotes1Id, lectureNotes2Id, draftId, workingDraft } =
      makeConfirmedSetup(root);
    try {
      let releaseSlow: (() => void) | undefined;
      let slowMode = false;
      let failNext = false;

      const baseMock = createMockExamGeneration();
      const controlledGenerator = createExamDraftGenerator(
        {
          sources: store.repositories.sources,
          assessments: store.repositories.assessments,
        },
        {
          async generateExam(input, options) {
            if (failNext) {
              failNext = false;
              throw new ServiceError("PROVIDER_UNAVAILABLE", "Simulated provider outage.");
            }
            if (slowMode) {
              await new Promise<void>((resolve, reject) => {
                releaseSlow = resolve;
                options?.signal?.addEventListener(
                  "abort",
                  () =>
                    reject(new ServiceError("CANCELLED", "Examination generation was cancelled.")),
                  { once: true },
                );
              });
            }
            return baseMock.generateExam(input, options);
          },
        },
      );

      const app = createApp(env, {
        auth: testAuth(store.repositories),
        exam: {
          sources: store.repositories.sources,
          blueprintLifecycle: store.repositories.examBlueprintLifecycle,
          assessments: store.repositories.assessments,
          generateExamDraft: controlledGenerator,
        },
      });

      const confirmed = await confirmDraftViaHttp(app, draftId);

      // 1. Failure does not persist or poison requestId; retry with same requestId succeeds
      const retryRequestId = randomUUID();
      failNext = true;
      const failedRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          requestId: retryRequestId,
        }),
      );
      expect(failedRes.status).toBe(503);
      expect(store.repositories.assessments.listExams()).toHaveLength(0);

      const retriedRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          requestId: retryRequestId,
        }),
      );
      expect(retriedRes.status).toBe(201);
      const firstGenerated = GenerateExamAssessmentResponseSchema.parse(await retriedRes.json());
      expect(store.repositories.assessments.listExams()).toHaveLength(1);

      // 2. Duplicate replay with same requestId returns 200 deduplicated without creating a 2nd assessment
      const replayRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          requestId: retryRequestId,
        }),
      );
      expect(replayRes.status).toBe(200);
      const replayed = GenerateExamAssessmentResponseSchema.parse(await replayRes.json());
      expect(replayed.deduplicated).toBe(true);
      expect(replayed.assessment.id).toBe(firstGenerated.assessment.id);
      expect(store.repositories.assessments.listExams()).toHaveLength(1);

      // Reusing requestId with different payload -> 409 Conflict
      const mismatchedReuseRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes2Id }],
          requestId: retryRequestId,
        }),
      );
      expect(mismatchedReuseRes.status).toBe(409);

      // 3. Concurrent duplicate submission while in-flight -> 409 Conflict; abort cancels without persisting
      slowMode = true;
      const abortController = new AbortController();
      const slowReqId = randomUUID();
      const pendingPromise = app.request(
        generateRequest(
          {
            blueprintId: confirmed.blueprintId,
            instructionalReferences: [{ documentId: lectureNotes2Id }],
            requestId: slowReqId,
          },
          {},
          abortController.signal,
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 25));

      const concurrentDupRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes2Id }],
        }),
      );
      expect(concurrentDupRes.status).toBe(409);

      abortController.abort();
      const abortedRes = await pendingPromise;
      expect(abortedRes.status).toBe(408);
      expect(store.repositories.assessments.listExams()).toHaveLength(1);
      slowMode = false;
      releaseSlow = undefined;
      expect(releaseSlow).toBeUndefined();

      // 4. Editing working draft after confirmation does NOT alter the confirmed snapshot or subsequent generations
      const mutatedDraft = structuredClone(workingDraft);
      mutatedDraft.title = "Mutated Working Draft Rev 2";
      const saveRes = await app.request(`/api/v1/exams/blueprint-drafts/${draftId}`, {
        method: "PUT",
        headers: {
          Host: "127.0.0.1:3000",
          "Content-Type": "application/json",
          Origin: ORIGIN,
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
        },
        body: JSON.stringify({
          expectedRevision: 1,
          workingDraft: mutatedDraft,
          reviewDecisions: [],
        }),
      });
      expect(saveRes.status).toBe(200);

      const postEditGenRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes2Id }],
        }),
      );
      expect(postEditGenRes.status).toBe(201);
      const postEditGenerated = GenerateExamAssessmentResponseSchema.parse(
        await postEditGenRes.json(),
      );
      expect(postEditGenerated.assessment.title).toBe(
        "[Deterministic mock] Operating Systems Final Examination",
      );
      expect(postEditGenerated.assessment.title).not.toContain("Mutated");
      expect(store.repositories.assessments.listExams(confirmed.blueprintId)).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  it("PF-06.4B-R1: persists authoritative mock provenance across restarts, never infers mock provenance from legacy titles, and reports exact 0 instructionalSourceCount for zero-citation legacy assessments", async () => {
    const { store, app, env, lectureNotes1Id, draftId } = makeConfirmedSetup(root);
    let storeClosed = false;
    try {
      const confirmed = await confirmDraftViaHttp(app, draftId);

      // Save a canonical manually authored legacy assessment whose title begins with
      // "[Deterministic mock]" and that has ZERO instructional source citations.
      const legacyAssessmentId = randomUUID();
      const legacyAssessment = {
        id: legacyAssessmentId,
        kind: "exam" as const,
        title: "[Deterministic mock] Manually Authored Legacy Exam",
        sourceReferences: [],
        sections: [
          {
            id: randomUUID(),
            title: "Section A",
            answeringPolicy: { mode: "all" as const },
            items: [
              {
                id: randomUUID(),
                kind: "question" as const,
                marksHundredths: 1000,
                prompt: {
                  blocks: [
                    {
                      type: "paragraph" as const,
                      inlines: [{ type: "text" as const, text: "Explain mutex locks." }],
                    },
                  ],
                },
                sourceReferences: [],
                marking: {
                  mode: "descriptive" as const,
                  modelAnswer: {
                    blocks: [
                      {
                        type: "paragraph" as const,
                        inlines: [
                          { type: "text" as const, text: "Mutex locks ensure mutual exclusion." },
                        ],
                      },
                    ],
                  },
                  guidance: {
                    blocks: [
                      {
                        type: "paragraph" as const,
                        inlines: [
                          { type: "text" as const, text: "Award 10 marks for full explanation." },
                        ],
                      },
                    ],
                  },
                },
              },
            ],
          },
        ],
      };
      asTestOwner(store, () => store.repositories.assessments.save(legacyAssessment));

      // Generate a genuinely mock-generated assessment via POST /api/v1/exams/generate.
      const genRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
        }),
      );
      expect(genRes.status).toBe(201);
      const generated = GenerateExamAssessmentResponseSchema.parse(await genRes.json());
      expect(generated.summary.isMockGenerated).toBe(true);

      // Close and reopen SQLite (simulating full server restart) and verify durable provenance!
      store.close();
      storeClosed = true;
      const reopened = openLocalPersistence(root);
      try {
        const restartedApp = createApp(env, {
          auth: testAuth(reopened.repositories),
          exam: {
            sources: reopened.repositories.sources,
            blueprintLifecycle: reopened.repositories.examBlueprintLifecycle,
            assessments: reopened.repositories.assessments,
          },
        });

        // Legacy record: NOT flagged as mock despite title prefix, and exact 0 citations!
        const legacyDetailRes = await restartedApp.request(
          `/api/v1/exams/assessments/${legacyAssessmentId}`,
        );
        expect(legacyDetailRes.status).toBe(200);
        const legacyDetail = GeneratedExamAssessmentDetailResponseSchema.parse(
          await legacyDetailRes.json(),
        );
        expect(legacyDetail.summary.isMockGenerated).toBe(false);
        expect(legacyDetail.summary.instructionalSourceCount).toBe(0);

        // Generated record: STILL flagged as mock after full server restart!
        const genDetailRes = await restartedApp.request(
          `/api/v1/exams/assessments/${generated.assessment.id}`,
        );
        expect(genDetailRes.status).toBe(200);
        const genDetail = GeneratedExamAssessmentDetailResponseSchema.parse(
          await genDetailRes.json(),
        );
        expect(genDetail.summary.isMockGenerated).toBe(true);
        expect(genDetail.summary.instructionalSourceCount).toBe(1);

        // List endpoint reflects exact provenance and citation counts for both records!
        const listRes = await restartedApp.request("/api/v1/exams/assessments");
        expect(listRes.status).toBe(200);
        const listBody = GeneratedExamAssessmentListResponseSchema.parse(await listRes.json());
        const listedLegacy = listBody.assessments.find(
          (a) => a.assessmentId === legacyAssessmentId,
        );
        const listedGen = listBody.assessments.find(
          (a) => a.assessmentId === generated.assessment.id,
        );
        expect(listedLegacy?.isMockGenerated).toBe(false);
        expect(listedLegacy?.instructionalSourceCount).toBe(0);
        expect(listedGen?.isMockGenerated).toBe(true);
        expect(listedGen?.instructionalSourceCount).toBe(1);
      } finally {
        reopened.close();
      }
    } finally {
      if (!storeClosed) {
        store.close();
      }
    }
  });

  it("PF-06.4B-R2 (PF064B-01): establishes a single authoritative completion boundary with no redundant provenance write, rolls back uncommitted failures cleanly, preserves committed identity on post-commit interruption, rejects mismatched requestId reuse, and allows deliberately new generations", async () => {
    const { store, env, lectureNotes1Id, lectureNotes2Id, draftId } = makeConfirmedSetup(root);
    try {
      let failNextAtomicCreate = false;
      let abortAfterCommit: AbortController | undefined;
      let recordProvenanceCalls = 0;

      const wrappedAssessments: typeof store.repositories.assessments = {
        ...store.repositories.assessments,
        createGeneratedExam(input) {
          if (failNextAtomicCreate) {
            failNextAtomicCreate = false;
            throw new Error("Simulated SQLite write failure before commit");
          }
          const result = store.repositories.assessments.createGeneratedExam(input);
          if (abortAfterCommit) {
            const controller = abortAfterCommit;
            abortAfterCommit = undefined;
            controller.abort();
          }
          return result;
        },
        recordExamProvenance(input) {
          recordProvenanceCalls += 1;
          throw new Error(
            `Redundant recordExamProvenance(${input.assessmentId}) should not run on authoritative atomic generation path`,
          );
        },
      };

      const app = createApp(env, {
        auth: testAuth(store.repositories),
        exam: {
          sources: store.repositories.sources,
          blueprintLifecycle: store.repositories.examBlueprintLifecycle,
          assessments: wrappedAssessments,
        },
      });

      const confirmed = await confirmDraftViaHttp(app, draftId);

      // 1. Atomic persistence failure rolls back both tables cleanly (real FK rollback check).
      const brokenAssessmentId = randomUUID();
      expect(() =>
        store.repositories.assessments.createGeneratedExam({
          assessment: {
            id: brokenAssessmentId,
            kind: "exam",
            title: "Rollback Verification Exam",
            blueprintId: confirmed.blueprintId,
            sourceReferences: [],
            sections: [
              {
                id: randomUUID(),
                title: "Section A",
                answeringPolicy: { mode: "all" },
                items: [
                  {
                    id: randomUUID(),
                    kind: "question",
                    marksHundredths: 1000,
                    prompt: {
                      blocks: [
                        {
                          type: "paragraph",
                          inlines: [{ type: "text", text: "Explain virtual memory." }],
                        },
                      ],
                    },
                    sourceReferences: [],
                    marking: {
                      mode: "descriptive",
                      modelAnswer: {
                        blocks: [
                          {
                            type: "paragraph",
                            inlines: [{ type: "text", text: "Virtual memory abstracts RAM." }],
                          },
                        ],
                      },
                      guidance: {
                        blocks: [
                          {
                            type: "paragraph",
                            inlines: [{ type: "text", text: "Award 10 marks." }],
                          },
                        ],
                      },
                    },
                  },
                ],
              },
            ],
          },
          generationMode: "mock",
          // Non-existent blueprint ID violates FK on exam_assessment_provenance -> must roll back assessments insert too.
          confirmedBlueprintId: randomUUID(),
        }),
      ).toThrow();
      expect(
        store.repositories.assessments.getExamWithProvenance(brokenAssessmentId),
      ).toBeUndefined();
      expect(store.repositories.assessments.listExams()).toHaveLength(0);

      // 2. Uncommitted failure before persistence: no assessment exists, retry with same requestId creates 1 assessment.
      const uncommittedRetryReqId = randomUUID();
      failNextAtomicCreate = true;
      const preCommitFailRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          requestId: uncommittedRetryReqId,
        }),
      );
      expect(preCommitFailRes.status).toBe(500);
      expect(store.repositories.assessments.listExams()).toHaveLength(0);

      const postFailureSuccessRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          requestId: uncommittedRetryReqId,
        }),
      );
      expect(postFailureSuccessRes.status).toBe(201);
      const firstBody = GenerateExamAssessmentResponseSchema.parse(
        await postFailureSuccessRes.json(),
      );
      expect(firstBody.deduplicated).toBe(false);
      expect(firstBody.summary.isMockGenerated).toBe(true);
      expect(recordProvenanceCalls).toBe(0);
      expect(store.repositories.assessments.listExams()).toHaveLength(1);

      // Same-ID replay returns 200 deduplicated without additional persistence.
      const replayFirstRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          requestId: uncommittedRetryReqId,
        }),
      );
      expect(replayFirstRes.status).toBe(200);
      const replayFirstBody = GenerateExamAssessmentResponseSchema.parse(
        await replayFirstRes.json(),
      );
      expect(replayFirstBody.deduplicated).toBe(true);
      expect(replayFirstBody.assessment.id).toBe(firstBody.assessment.id);
      expect(store.repositories.assessments.listExams()).toHaveLength(1);

      // 3. Successful atomic persistence followed by response interruption (abort right after commit):
      //    committed identity is retained so same-ID retry returns the existing assessment with 200.
      const interruptedReqId = randomUUID();
      const postCommitAbort = new AbortController();
      abortAfterCommit = postCommitAbort;

      const interruptedRes = await app.request(
        generateRequest(
          {
            blueprintId: confirmed.blueprintId,
            instructionalReferences: [{ documentId: lectureNotes2Id }],
            requestId: interruptedReqId,
          },
          {},
          postCommitAbort.signal,
        ),
      );
      expect(interruptedRes.status).toBe(408);
      const persistedAfterInterrupt = asTestOwner(store, () =>
        store.repositories.assessments.listExams(),
      );
      expect(persistedAfterInterrupt).toHaveLength(2);
      const committedInterrupted = persistedAfterInterrupt.find(
        (item) => item.id !== firstBody.assessment.id,
      );
      expect(committedInterrupted).toBeDefined();

      // Same-ID retry MUST resolve to the already-committed assessment with 200 and zero duplicate writes.
      const recoveredRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes2Id }],
          requestId: interruptedReqId,
        }),
      );
      expect(recoveredRes.status).toBe(200);
      const recoveredBody = GenerateExamAssessmentResponseSchema.parse(await recoveredRes.json());
      expect(recoveredBody.deduplicated).toBe(true);
      expect(recoveredBody.assessment.id).toBe(committedInterrupted?.id);
      expect(recoveredBody.summary.isMockGenerated).toBe(true);
      expect(store.repositories.assessments.listExams()).toHaveLength(2);

      // 4. Mismatched payload with the committed interrupted requestId is still rejected with 409.
      const mismatchedRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          requestId: interruptedReqId,
        }),
      );
      expect(mismatchedRes.status).toBe(409);

      // 5. Deliberately new generation with a fresh requestId creates a distinct assessment.
      const freshReqId = randomUUID();
      const freshRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes2Id }],
          requestId: freshReqId,
        }),
      );
      expect(freshRes.status).toBe(201);
      const freshBody = GenerateExamAssessmentResponseSchema.parse(await freshRes.json());
      expect(freshBody.deduplicated).toBe(false);
      expect(freshBody.assessment.id).not.toBe(committedInterrupted?.id);
      expect(freshBody.assessment.id).not.toBe(firstBody.assessment.id);
      expect(store.repositories.assessments.listExams()).toHaveLength(3);
      expect(recordProvenanceCalls).toBe(0);
    } finally {
      store.close();
    }
  });

  it("PF-06.4C.1: preserves default mock behavior, strictly validates live-gemini requests, explicitly refuses live requests without provider dispatch or mock substitution, and distinguishes mock/live/legacy provenance", async () => {
    const { store, env, lectureNotes1Id, draftId } = makeConfirmedSetup(root);
    let storeClosed = false;
    try {
      let generatorInvocations = 0;
      const baseGenerator = createExamDraftGenerator({
        sources: store.repositories.sources,
        assessments: {
          create(value) {
            if (value.kind === "exam" && value.blueprintId !== undefined) {
              store.repositories.assessments.createGeneratedExam({
                assessment: value,
                generationMode: "mock",
                confirmedBlueprintId: value.blueprintId,
              });
            } else {
              store.repositories.assessments.create(value);
            }
          },
        },
      });
      const spyGenerator: typeof baseGenerator = async (input, options) => {
        generatorInvocations += 1;
        return baseGenerator(input, options);
      };

      const app = createApp(env, {
        auth: testAuth(store.repositories),
        exam: {
          sources: store.repositories.sources,
          blueprintLifecycle: store.repositories.examBlueprintLifecycle,
          assessments: store.repositories.assessments,
          generateExamDraft: spyGenerator,
        },
      });

      const confirmed = await confirmDraftViaHttp(app, draftId);

      // 1. Live request without externalProviderAcknowledged, with false, or without requestId -> 400 VALIDATION_ERROR
      const missingAckRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          mode: "live-gemini",
          requestId: randomUUID(),
        }),
      );
      expect(missingAckRes.status).toBe(400);

      const falseAckRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          mode: "live-gemini",
          externalProviderAcknowledged: false,
          requestId: randomUUID(),
        }),
      );
      expect(falseAckRes.status).toBe(400);

      const missingRequestIdRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      );
      expect(missingRequestIdRes.status).toBe(400);

      // 2. Mock/default request supplying live-only externalProviderAcknowledged -> 400
      const mockAckRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          externalProviderAcknowledged: true,
        }),
      );
      expect(mockAckRes.status).toBe(400);

      // 3. Unauthorized client-controlled provider settings on live request -> 400
      const unauthorizedOverrideRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: randomUUID(),
          model: "gemini-4-hydrogen",
          apiKey: "AIzaSyForbidden",
        }),
      );
      expect(unauthorizedOverrideRes.status).toBe(400);

      // 3b. Capabilities endpoint reports disabled by default, and recovery refuses when disabled.
      const capsRes = await app.request(
        `/api/v1/exams/generation/capabilities?blueprintId=${confirmed.blueprintId}&ref=${lectureNotes1Id}`,
        {
          headers: {
            host: "127.0.0.1:3000",
          },
        },
      );
      expect(capsRes.status).toBe(200);
      const capsBody = ExamGenerationCapabilitiesResponseSchema.parse(await capsRes.json());
      expect(capsBody).toMatchObject({
        defaultMode: "mock",
        liveEnabled: false,
        liveAvailable: false,
        unavailableCode: "disabled",
        unavailableMessage:
          "Live Gemini examination generation is disabled on this server. Offline deterministic mock generation remains the default.",
        requiresExternalDisclosure: true,
      });

      const disabledRecoverRes = await app.request(
        new Request(`${ORIGIN}/api/v1/exams/generate/recover`, {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            "content-type": "application/json",
            origin: ORIGIN,
            [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
          },
          body: JSON.stringify({
            blueprintId: confirmed.blueprintId,
            instructionalReferences: [{ documentId: lectureNotes1Id }],
            requestId: randomUUID(),
          }),
        }),
      );
      expect(disabledRecoverRes.status).toBe(503);

      // 4. Valid live-gemini request is explicitly refused at the temporary safety boundary (503),
      //    NEVER invokes any generator/provider, NEVER silently substitutes mock, persists 0 rows,
      //    records 0 usage ledger attempts, and does NOT poison requestId for a later mock request.
      const sharedRequestId = randomUUID();
      const refusedLiveRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: sharedRequestId,
        }),
      );
      expect(refusedLiveRes.status).toBe(503);
      expect(await refusedLiveRes.text()).toMatch(/not enabled|not be silently substituted/i);
      expect(generatorInvocations).toBe(0);
      expect(store.repositories.assessments.listExams()).toHaveLength(0);
      const currentMonth = new Date().toISOString().slice(0, 7);
      expect(store.usageLedger.listForMonth(currentMonth)).toHaveLength(0);

      // 5. Default mock generation (mode omitted) still succeeds with same requestId and reports
      //    generationProvenance: "mock" and isMockGenerated: true.
      const defaultMockRes = await app.request(
        generateRequest({
          blueprintId: confirmed.blueprintId,
          instructionalReferences: [{ documentId: lectureNotes1Id }],
          requestId: sharedRequestId,
        }),
      );
      expect(defaultMockRes.status).toBe(201);
      const defaultMockBody = GenerateExamAssessmentResponseSchema.parse(
        await defaultMockRes.json(),
      );
      expect(defaultMockBody.mode).toBe("mock");
      expect(defaultMockBody.summary.isMockGenerated).toBe(true);
      expect(defaultMockBody.summary.generationProvenance).toBe("mock");
      expect(generatorInvocations).toBe(1);

      // 6. Persist a live-gemini exam directly via repository and a legacy exam with no provenance row
      //    (even with a misleading title) to verify exact 3-way provenance distinction on list + detail.
      const liveExamId = randomUUID();
      const liveExam = {
        ...defaultMockBody.assessment,
        id: liveExamId,
        title: "Operating Systems Live Gemini Draft",
        blueprintId: confirmed.blueprintId,
      };
      asTestOwner(store, () =>
        store.repositories.assessments.createGeneratedExam({
          assessment: liveExam,
          generationMode: "live-gemini",
          confirmedBlueprintId: confirmed.blueprintId,
          createdAt: "2026-12-22T02:00:00.000Z",
        }),
      );

      const legacyExamId = randomUUID();
      const legacyExam = {
        ...defaultMockBody.assessment,
        id: legacyExamId,
        title: "[Deterministic mock] Legacy Unprovenanced Examination",
        sourceReferences: [],
        sections: defaultMockBody.assessment.sections.map((section) => ({
          ...section,
          blueprintSectionId: undefined,
          items: section.items.map((item) =>
            item.kind === "question"
              ? { ...item, blueprintSlotId: undefined, sourceReferences: [] }
              : {
                  ...item,
                  blueprintSlotId: undefined,
                  sourceReferences: [],
                  children: item.children.map((child) =>
                    child.kind === "question"
                      ? { ...child, blueprintSlotId: undefined, sourceReferences: [] }
                      : {
                          ...child,
                          blueprintSlotId: undefined,
                          sourceReferences: [],
                          children: child.children.map((leaf) => ({
                            ...leaf,
                            blueprintSlotId: undefined,
                            sourceReferences: [],
                          })),
                        },
                  ),
                },
          ),
        })),
      };
      delete legacyExam.blueprintId;
      asTestOwner(store, () => store.repositories.assessments.save(legacyExam));

      // Close & reopen SQLite to prove durable provenance reporting across restart
      store.close();
      storeClosed = true;
      const reopened = openLocalPersistence(root);
      try {
        const restartedApp = createApp(env, {
          auth: testAuth(reopened.repositories),
          exam: {
            sources: reopened.repositories.sources,
            blueprintLifecycle: reopened.repositories.examBlueprintLifecycle,
            assessments: reopened.repositories.assessments,
          },
        });

        const listRes = await restartedApp.request("/api/v1/exams/assessments");
        expect(listRes.status).toBe(200);
        const listBody = GeneratedExamAssessmentListResponseSchema.parse(await listRes.json());
        const listedMock = listBody.assessments.find(
          (a) => a.assessmentId === defaultMockBody.assessment.id,
        );
        const listedLive = listBody.assessments.find((a) => a.assessmentId === liveExamId);
        const listedLegacy = listBody.assessments.find((a) => a.assessmentId === legacyExamId);

        expect(listedMock).toMatchObject({
          isMockGenerated: true,
          generationProvenance: "mock",
        });
        expect(listedLive).toMatchObject({
          isMockGenerated: false,
          generationProvenance: "live-gemini",
        });
        expect(listedLegacy).toMatchObject({
          isMockGenerated: false,
          generationProvenance: "unknown",
          instructionalSourceCount: 0,
        });

        const liveDetailRes = await restartedApp.request(`/api/v1/exams/assessments/${liveExamId}`);
        expect(liveDetailRes.status).toBe(200);
        const liveDetail = GeneratedExamAssessmentDetailResponseSchema.parse(
          await liveDetailRes.json(),
        );
        expect(liveDetail.summary.isMockGenerated).toBe(false);
        expect(liveDetail.summary.generationProvenance).toBe("live-gemini");
        expect(liveDetail.confirmation?.blueprintId).toBe(confirmed.blueprintId);

        const legacyDetailRes = await restartedApp.request(
          `/api/v1/exams/assessments/${legacyExamId}`,
        );
        expect(legacyDetailRes.status).toBe(200);
        const legacyDetail = GeneratedExamAssessmentDetailResponseSchema.parse(
          await legacyDetailRes.json(),
        );
        expect(legacyDetail.summary.isMockGenerated).toBe(false);
        expect(legacyDetail.summary.generationProvenance).toBe("unknown");
        expect(legacyDetail.confirmation).toBeUndefined();
      } finally {
        reopened.close();
      }
    } finally {
      if (!storeClosed) {
        store.close();
      }
    }
  });
});
