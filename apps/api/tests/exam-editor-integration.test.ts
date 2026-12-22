import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  ApiErrorResponseSchema,
  AssessmentListSchema,
  AssessmentPreviewSchema,
  AssessmentResponseSchema,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintCandidateSchema,
  ExamQuestionRewriteResponseSchema,
  GenerateExamAssessmentResponseSchema,
  GeneratedExamAssessmentDetailResponseSchema,
  MoodlePreflightSchema,
  SourceDocumentSchema,
  type ExamAssessment,
  type ExamBlueprintCandidate,
  type ExamLeafQuestion,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  AssessmentProtectedDeleteError,
  AssessmentProvenanceImmutableError,
  CURRENT_DATABASE_SCHEMA_VERSION,
  SourceDocumentInUseError,
  openLocalPersistence,
} from "../src/infrastructure/database/index.js";
import { sampleExam, sampleQuiz } from "../src/modules/editor/samples.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

const HOST = "127.0.0.1:3000";
const ORIGIN = `http://${HOST}`;

function makeEnv(nodeEnv: "test" | "production" = "test") {
  return parseEnv({
    NODE_ENV: nodeEnv,
    HOST: "127.0.0.1",
    PORT: "3000",
    DATA_DIR: ".data/test-exam-editor-integration",
  });
}

function makeSource(id: string, fileName: string, segments: readonly string[]): SourceDocument {
  return SourceDocumentSchema.parse({
    id,
    fileName,
    format: "pdf",
    status: "ready",
    segments: segments.map((text, index) => ({
      id: randomUUID(),
      text,
      locator: { kind: "pdf-page", pageNumber: index + 1 },
    })),
    warnings: [],
  });
}

function stripBlueprintAssociations(exam: ExamAssessment): ExamAssessment {
  const copy = structuredClone(exam);
  delete copy.blueprintId;
  for (const section of copy.sections) {
    delete section.blueprintSectionId;
    const stripItem = (item: ExamAssessment["sections"][number]["items"][number]): void => {
      delete item.blueprintSlotId;
      if (item.kind === "group") {
        for (const child of item.children) {
          stripItem(child);
        }
      }
    };
    for (const item of section.items) {
      stripItem(item);
    }
  }
  return copy;
}

describe("Module 1 + Module 3 exam-to-editor integration", () => {
  let root: string;
  const openStores: Array<ReturnType<typeof openLocalPersistence>> = [];

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-m1-m3-int-"));
  });

  afterEach(() => {
    for (const store of openStores.splice(0)) {
      store.close();
    }
    rmSync(root, { recursive: true, force: true });
  });

  function openWorkspace(nodeEnv: "test" | "production" = "test") {
    const env = makeEnv(nodeEnv);
    const store = openLocalPersistence(root, env.DATA_DIR);
    openStores.push(store);
    const pdf = vi.fn(async (_html: string) => Buffer.from("%PDF-1.7-integration-test"));
    const app = createApp(env, {
      auth: testAuth(store.repositories),
      exam: {
        sources: store.repositories.sources,
        blueprintLifecycle: store.repositories.examBlueprintLifecycle,
        assessments: store.repositories.assessments,
      },
      assessments: {
        repository: store.repositories.assessments,
        privateDir: path.resolve(root, env.DATA_DIR ?? ".data"),
        pdf,
      },
    });
    return { env, store, app, pdf };
  }

  async function seedConfirmedBlueprintAndGenerate(
    store: ReturnType<typeof openLocalPersistence>,
    app: ReturnType<typeof createApp>,
  ) {
    const pastPaperId = randomUUID();
    const lectureId = randomUUID();
    const pastPaper = makeSource(pastPaperId, "past-exam-2025.pdf", [
      "SECTION A — Answer all questions. Q1 (10 marks). Q2 (10 marks).",
    ]);
    const lecture = makeSource(lectureId, "lecture-04-concurrency.pdf", [
      "Mutex locks enforce mutual exclusion on shared critical sections across concurrent threads.",
      "Deadlock requires mutual exclusion, hold and wait, no preemption, and circular wait.",
    ]);
    asTestOwner(store, () => {
      store.repositories.sources.save(pastPaper);
      store.repositories.sources.save(lecture);
    });

    const draftId = randomUUID();
    const secAId = randomUUID();
    const q1Id = randomUUID();
    const q2Id = randomUUID();

    const candidate: ExamBlueprintCandidate = ExamBlueprintCandidateSchema.parse({
      id: draftId,
      title: "Concurrency Final Examination",
      targetDifficulty: "medium",
      structuralSourceReferences: [{ documentId: pastPaperId }],
      sections: [
        {
          id: secAId,
          title: "Section A: Synchronization",
          instructions: "Answer all questions.",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: q1Id,
              kind: "question",
              marksHundredths: 1000,
              cognitiveLevel: "understand",
              difficulty: "easy",
              guidance: "Focus on mutual exclusion.",
            },
            {
              id: q2Id,
              kind: "question",
              marksHundredths: 1000,
              cognitiveLevel: "analyze",
              difficulty: "hard",
              guidance: "Analyze Coffman deadlock conditions.",
            },
          ],
        },
      ],
      extractionIssues: [],
    });

    asTestOwner(store, () =>
      store.repositories.examBlueprintLifecycle.createDraft({
        id: draftId,
        sourceDocumentId: pastPaperId,
        extractionMode: "offline",
        originalCandidate: candidate,
        workingDraft: {
          id: draftId,
          title: "Concurrency Final Examination",
          targetDifficulty: "medium",
          structuralSourceReferences: [{ documentId: pastPaperId }],
          sections: [
            {
              id: secAId,
              title: "Section A: Synchronization",
              instructions: "Answer all questions.",
              policyMode: "all",
              rawRequiredCount: "",
              items: [
                {
                  id: q1Id,
                  kind: "question",
                  rawMarks: "10",
                  cognitiveLevel: "understand",
                  difficulty: "easy",
                  guidance: "Focus on mutual exclusion.",
                },
                {
                  id: q2Id,
                  kind: "question",
                  rawMarks: "10",
                  cognitiveLevel: "analyze",
                  difficulty: "hard",
                  guidance: "Analyze Coffman deadlock conditions.",
                },
              ],
            },
          ],
        },
        reviewDecisions: [],
        nowIso: "2026-12-21T10:00:00.000Z",
      }),
    );

    const confirmRes = await app.request(
      `${ORIGIN}/api/v1/exams/blueprint-drafts/${draftId}/confirm`,
      {
        method: "POST",
        headers: {
          Host: HOST,
          Origin: ORIGIN,
          "Content-Type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
        },
        body: JSON.stringify({ expectedRevision: 1 }),
      },
    );
    expect(confirmRes.status).toBe(201);
    const { confirmation } = (await confirmRes.json()) as {
      confirmation: { blueprintId: string };
    };

    const generateRes = await app.request(`${ORIGIN}/api/v1/exams/generate`, {
      method: "POST",
      headers: {
        Host: HOST,
        Origin: ORIGIN,
        "Content-Type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
      },
      body: JSON.stringify({
        blueprintId: confirmation.blueprintId,
        instructionalReferences: [{ documentId: lectureId }],
      }),
    });
    expect(generateRes.status).toBe(201);
    const generated = GenerateExamAssessmentResponseSchema.parse(await generateRes.json());
    return {
      pastPaperId,
      lectureId,
      blueprintId: confirmation.blueprintId,
      generated,
    };
  }

  function editorRequest(
    app: ReturnType<typeof createApp>,
    subpath: string,
    method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
    body?: unknown,
  ) {
    return app.request(`${ORIGIN}/api/v1/assessments${subpath}`, {
      method,
      headers: {
        Host: HOST,
        Origin: ORIGIN,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  it("generates from notes alone, replays the plan, and saves a rewrite without blueprint links", async () => {
    const { app, store, env } = openWorkspace();
    const notes = makeSource(randomUUID(), "notes.pdf", ["A stack uses last-in, first-out order."]);
    asTestOwner(store, () => store.repositories.sources.save(notes));
    const slot = () => ({
      id: randomUUID(),
      kind: "question",
      marksHundredths: 200,
      guidance: "Use an example to illustrate the order of operations.",
    });
    const plan = {
      id: randomUUID(),
      title: "Data structures",
      structuralSourceReferences: [],
      sections: Array.from({ length: 12 }, (_, index) => ({
        id: randomUUID(),
        title: `Section ${index + 1}`,
        answeringPolicy: { mode: "all" },
        items: [
          ...Array.from({ length: index < 4 ? 8 : 7 }, slot),
          {
            id: randomUUID(),
            kind: "group",
            children: [{ id: randomUUID(), kind: "group", children: [slot()] }],
          },
        ],
      })),
    };
    const requestId = randomUUID();
    const headers = { Host: HOST, Origin: ORIGIN, "Content-Type": "application/json" };
    const generate = (structure = plan) =>
      app.request(`${ORIGIN}/api/v1/exams/generate`, {
        method: "POST",
        headers: { ...headers, [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE },
        body: JSON.stringify({
          plan: structure,
          instructionalReferences: [{ documentId: notes.id }],
          requestId,
        }),
      });
    const response = await generate();
    expect(response.status).toBe(201);
    const { assessment, summary } = GenerateExamAssessmentResponseSchema.parse(
      await response.json(),
    );
    expect(summary).toMatchObject({
      generationProvenance: "mock",
      leafCount: 100,
      sectionCount: 12,
    });
    expect(assessment).toEqual(stripBlueprintAssociations(assessment));
    expect(asTestOwner(store, () => store.repositories.assessments.get(assessment.id))).toEqual(
      assessment,
    );
    expect(await (await generate()).json()).toMatchObject({ deduplicated: true, assessment });
    expect((await generate({ ...plan, title: "Changed" })).status).toBe(409);

    const url = `${ORIGIN}/api/v1/exams/assessments/${assessment.id}`;
    const detail = await app.request(url, { headers });
    expect(await detail.json()).toMatchObject({
      assessment,
      summary: { generationProvenance: "unknown" },
    });
    const other = createApp(env, {
      auth: testAuth(),
      exam: {
        ...store.repositories,
        blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      },
    });
    expect((await other.request(url, { headers })).status).toBe(404);

    const first = assessment.sections[0]!.items[0]!;
    const preview = await app.request(`${url}/questions/${first.id}/rewrite`, {
      method: "POST",
      headers,
      body: JSON.stringify({ instruction: "Make this harder with more marking detail" }),
    });
    expect(preview.status).toBe(200);
    const { proposedQuestion } = ExamQuestionRewriteResponseSchema.parse(await preview.json());
    expect(proposedQuestion).not.toEqual(first);
    assessment.sections[0]!.items[0] = proposedQuestion;
    const saved = await editorRequest(app, "/" + assessment.id, "PUT", assessment);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual(assessment);
  });

  it("previews a rewrite without saving, then accepts just that leaf through the provenance-protected PUT", async () => {
    const { store, app } = openWorkspace();
    const { generated, pastPaperId } = await seedConfirmedBlueprintAndGenerate(store, app);
    const exam = generated.assessment;
    const leaf = exam.sections[0]!.items[1]!;
    const response = await app.request(
      `${ORIGIN}/api/v1/exams/assessments/${exam.id}/questions/${leaf.id}/rewrite`,
      {
        method: "POST",
        headers: { Host: HOST, Origin: ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({
          instruction: "Make this harder with more marking detail",
          selectedSourceIds: [pastPaperId],
        }),
      },
    );
    expect(response.status).toBe(200);
    const { originalQuestion, proposedQuestion } = ExamQuestionRewriteResponseSchema.parse(
      await response.json(),
    );
    expect(originalQuestion).toEqual(leaf);
    expect(proposedQuestion.sourceReferences).toEqual(leaf.sourceReferences);
    expect(proposedQuestion.blueprintSlotId).toBe(leaf.blueprintSlotId);
    expect(proposedQuestion).not.toEqual(leaf);
    expect(asTestOwner(store, () => store.repositories.assessments.get(exam.id))).toEqual(exam);
    exam.sections[0]!.items[1] = proposedQuestion;
    const saved = await editorRequest(app, "/" + exam.id, "PUT", exam);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual(exam);
  });

  it("generates an exam, edits and reorders it in the editor API, persists across reload, and preserves provenance, blueprint, and source protections", async () => {
    expect(CURRENT_DATABASE_SCHEMA_VERSION).toBe(15);
    const { store, app, pdf } = openWorkspace();
    const { pastPaperId, lectureId, blueprintId, generated } =
      await seedConfirmedBlueprintAndGenerate(store, app);

    const assessmentId = generated.assessment.id;
    const initialProvenance = asTestOwner(store, () =>
      store.repositories.assessments.getExamWithProvenance(assessmentId),
    );
    expect(initialProvenance?.provenance).toMatchObject({
      assessmentId,
      generationMode: "mock",
      confirmedBlueprintId: blueprintId,
    });
    const confirmedBefore = asTestOwner(store, () =>
      store.repositories.examBlueprintLifecycle.getConfirmation(blueprintId),
    );
    const blueprintBefore = asTestOwner(store, () =>
      store.repositories.blueprints.get(blueprintId),
    );
    expect(confirmedBefore).toBeDefined();
    expect(blueprintBefore).toBeDefined();

    // Retrieve persisted exam through editor API (list + detail) without duplicates
    const listRes = await editorRequest(app, "");
    expect(listRes.status).toBe(200);
    const list = AssessmentListSchema.parse(await listRes.json());
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: assessmentId,
      kind: "exam",
      title: generated.assessment.title,
      totalMarks: 20,
      questionCount: 2,
    });

    const getRes = await editorRequest(app, `/${assessmentId}`);
    expect(getRes.status).toBe(200);
    const fetched = AssessmentResponseSchema.parse(await getRes.json());
    expect(fetched).toStrictEqual(generated.assessment);
    if (fetched.kind !== "exam") throw new Error("Expected exam assessment");

    // Legitimate educator edit + reorder preserving question identities and paired marking schemes
    const [firstItem, secondItem] = fetched.sections[0]!.items;
    if (firstItem?.kind !== "question" || secondItem?.kind !== "question") {
      throw new Error("Expected two leaf questions");
    }
    const editedFirst: ExamLeafQuestion = {
      ...firstItem,
      marksHundredths: 1200,
      prompt: {
        blocks: [
          {
            type: "paragraph",
            inlines: [{ type: "text", text: "Explain mutex locks and critical sections." }],
          },
        ],
      },
      marking:
        firstItem.marking.mode === "descriptive"
          ? {
              mode: "descriptive",
              modelAnswer: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [{ type: "text", text: "Updated mutex model answer." }],
                  },
                ],
              },
              guidance: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [{ type: "text", text: "Award 12 marks for mutual exclusion proof." }],
                  },
                ],
              },
            }
          : firstItem.marking,
    };

    const editedExam: ExamAssessment = {
      ...fetched,
      title: "Concurrency Final Examination (Revised)",
      sections: [
        {
          ...fetched.sections[0]!,
          // Reorder: secondItem moves to index 0, editedFirst moves to index 1
          items: [secondItem, editedFirst],
        },
      ],
    };

    const saveRes = await editorRequest(app, `/${assessmentId}`, "PUT", editedExam);
    expect(saveRes.status).toBe(200);
    expect(AssessmentResponseSchema.parse(await saveRes.json())).toStrictEqual(editedExam);

    // Preview & PDF export succeed for both views on the edited exam
    const previewRes = await editorRequest(app, `/${assessmentId}/preview`, "POST", {
      assessment: editedExam,
      view: "markingScheme",
    });
    expect(previewRes.status).toBe(200);
    const preview = AssessmentPreviewSchema.parse(await previewRes.json());
    expect(preview.html).toContain("Concurrency Final Examination (Revised)");
    expect(preview.html).toContain("Award 12 marks for mutual exclusion proof.");

    for (const view of ["questionPaper", "markingScheme"] as const) {
      const pdfRes = await editorRequest(app, `/${assessmentId}/export/pdf`, "POST", { view });
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    }
    expect(pdf).toHaveBeenCalledTimes(2);

    // Close and reopen persistence to verify durability across restart
    store.close();
    openStores.pop();

    const reopened = openWorkspace();
    const reloadedEditorRes = await editorRequest(reopened.app, `/${assessmentId}`);
    expect(reloadedEditorRes.status).toBe(200);
    const reloadedEditor = AssessmentResponseSchema.parse(await reloadedEditorRes.json());
    expect(reloadedEditor).toStrictEqual(editedExam);

    // Verify question identities and paired marking schemes stayed intact after reordering
    if (reloadedEditor.kind !== "exam") throw new Error("Expected exam assessment");
    const [reloadedPos0, reloadedPos1] = reloadedEditor.sections[0]!.items;
    expect(reloadedPos0?.id).toBe(secondItem.id);
    expect(reloadedPos1?.id).toBe(firstItem.id);
    if (reloadedPos0?.kind === "question" && reloadedPos1?.kind === "question") {
      expect(reloadedPos0.marking).toStrictEqual(secondItem.marking);
      expect(reloadedPos1.marking).toStrictEqual(editedFirst.marking);
    }

    // Verify UUID, blueprintId, and immutable provenance are unchanged in both repo and Module 1 API
    const reloadedWithProv = asTestOwner(reopened.store, () =>
      reopened.store.repositories.assessments.getExamWithProvenance(assessmentId),
    );
    expect(reloadedWithProv?.assessment.id).toBe(assessmentId);
    expect(reloadedWithProv?.assessment.blueprintId).toBe(blueprintId);
    expect(reloadedWithProv?.provenance).toStrictEqual(initialProvenance?.provenance);

    const examDetailRes = await reopened.app.request(
      `${ORIGIN}/api/v1/exams/assessments/${assessmentId}`,
      { headers: { Host: HOST } },
    );
    expect(examDetailRes.status).toBe(200);
    const examDetail = GeneratedExamAssessmentDetailResponseSchema.parse(
      await examDetailRes.json(),
    );
    expect(examDetail.summary.isMockGenerated).toBe(true);
    expect(examDetail.summary.blueprintId).toBe(blueprintId);
    expect(examDetail.assessment.title).toBe("Concurrency Final Examination (Revised)");

    // Confirmed blueprint remains immutable and unchanged
    expect(
      asTestOwner(reopened.store, () =>
        reopened.store.repositories.examBlueprintLifecycle.getConfirmation(blueprintId),
      ),
    ).toStrictEqual(confirmedBefore);
    expect(
      asTestOwner(reopened.store, () => reopened.store.repositories.blueprints.get(blueprintId)),
    ).toStrictEqual(blueprintBefore);

    // Source dependency protections remain active for both structural and instructional sources
    expect(() =>
      asTestOwner(reopened.store, () => reopened.store.repositories.sources.delete(pastPaperId)),
    ).toThrow(SourceDocumentInUseError);
    expect(() =>
      asTestOwner(reopened.store, () => reopened.store.repositories.sources.delete(lectureId)),
    ).toThrow(SourceDocumentInUseError);

    // Zero unauthorized AI expenditure records created
    const currentMonth = new Date().toISOString().slice(0, 7);
    expect(reopened.store.usageLedger.listForMonth(currentMonth)).toHaveLength(0);
    expect(reopened.store.usageLedger.listActiveTransports()).toHaveLength(0);
    expect(reopened.store.usageLedger.listReserved()).toHaveLength(0);
  });

  it("INT-002: rejects replacing or removing blueprintId and kind changes on provenance-linked examinations at both HTTP and repository layers", async () => {
    const { store, app } = openWorkspace();
    const { blueprintId, generated } = await seedConfirmedBlueprintAndGenerate(store, app);
    const exam = generated.assessment;
    const provenanceBefore = asTestOwner(store, () =>
      store.repositories.assessments.getExamWithProvenance(exam.id),
    )?.provenance;

    // 1. Attempt to replace blueprintId via HTTP PUT
    const replacedBlueprint: ExamAssessment = {
      ...exam,
      blueprintId: randomUUID(),
    };
    const replaceRes = await editorRequest(app, `/${exam.id}`, "PUT", replacedBlueprint);
    expect(replaceRes.status).toBe(409);
    const replaceErr = ApiErrorResponseSchema.parse(await replaceRes.json());
    expect(replaceErr.error.message).toMatch(/blueprint association|provenance/i);

    // 2. Attempt to remove blueprintId (also stripping section/slot IDs so Zod passes) via HTTP PUT
    const removedBlueprint = stripBlueprintAssociations(exam);
    const removeRes = await editorRequest(app, `/${exam.id}`, "PUT", removedBlueprint);
    expect(removeRes.status).toBe(409);
    const removeErr = ApiErrorResponseSchema.parse(await removeRes.json());
    expect(removeErr.error.message).toMatch(/blueprint association|provenance/i);

    // 3. Attempt to replace kind with quiz via HTTP PUT
    const quizReplacement = { ...sampleQuiz(), id: exam.id };
    const kindRes = await editorRequest(app, `/${exam.id}`, "PUT", quizReplacement);
    expect(kindRes.status).toBe(409);

    // 4. Direct persistence boundary checks
    expect(() =>
      asTestOwner(store, () => store.repositories.assessments.save(replacedBlueprint)),
    ).toThrow(AssessmentProvenanceImmutableError);
    expect(() =>
      asTestOwner(store, () => store.repositories.assessments.save(removedBlueprint)),
    ).toThrow(AssessmentProvenanceImmutableError);
    expect(() =>
      asTestOwner(store, () => store.repositories.assessments.save(quizReplacement)),
    ).toThrow(/kind/i);

    // Persisted assessment and provenance remain completely unchanged
    const after = asTestOwner(store, () =>
      store.repositories.assessments.getExamWithProvenance(exam.id),
    );
    expect(after?.assessment).toStrictEqual(exam);
    expect(after?.assessment.blueprintId).toBe(blueprintId);
    expect(after?.provenance).toStrictEqual(provenanceBefore);
  });

  it("INT-003: rejects deleting provenance-linked examinations with 409 while permitting deletion of unprotected drafts", async () => {
    const { store, app } = openWorkspace();
    const { blueprintId, generated } = await seedConfirmedBlueprintAndGenerate(store, app);
    const generatedExamId = generated.assessment.id;
    const provenanceBefore = asTestOwner(store, () =>
      store.repositories.assessments.getExamWithProvenance(generatedExamId),
    )?.provenance;

    // Provenance-linked exam cannot be deleted (lowercase or uppercase UUID)
    const delLowerRes = await editorRequest(app, `/${generatedExamId}`, "DELETE");
    expect(delLowerRes.status).toBe(409);
    const delErr = ApiErrorResponseSchema.parse(await delLowerRes.json());
    expect(delErr.error.message).toMatch(/provenance/i);

    const delUpperRes = await editorRequest(app, `/${generatedExamId.toUpperCase()}`, "DELETE");
    expect(delUpperRes.status).toBe(409);

    expect(() =>
      asTestOwner(store, () => store.repositories.assessments.delete(generatedExamId)),
    ).toThrow(AssessmentProtectedDeleteError);

    // Provenance-linked exam, provenance record, and confirmed blueprint remain intact
    const after = asTestOwner(store, () =>
      store.repositories.assessments.getExamWithProvenance(generatedExamId),
    );
    expect(after?.assessment).toStrictEqual(generated.assessment);
    expect(after?.provenance).toStrictEqual(provenanceBefore);
    expect(
      asTestOwner(store, () =>
        store.repositories.examBlueprintLifecycle.getConfirmation(blueprintId),
      ),
    ).toBeDefined();

    // Unprotected standalone exam and quiz drafts CAN be deleted
    const unprotectedExam = sampleExam();
    const unprotectedQuiz = sampleQuiz();
    asTestOwner(store, () => store.repositories.assessments.create(unprotectedExam));
    asTestOwner(store, () => store.repositories.assessments.create(unprotectedQuiz));

    expect((await editorRequest(app, `/${unprotectedExam.id}`, "DELETE")).status).toBe(204);
    expect((await editorRequest(app, `/${unprotectedExam.id}`)).status).toBe(404);

    expect((await editorRequest(app, `/${unprotectedQuiz.id}`, "DELETE")).status).toBe(204);
    expect((await editorRequest(app, `/${unprotectedQuiz.id}`)).status).toBe(404);

    // Provenance-linked exam is still listed and intact
    const remaining = AssessmentListSchema.parse(await (await editorRequest(app, "")).json());
    expect(remaining.map((item) => item.id)).toEqual([generatedExamId]);
  });

  it("preserves quiz reading, editing, Moodle XML preflight/export, and disables sample seeding in production", async () => {
    const { store, app } = openWorkspace("production");

    // Production sample seeding remains unavailable
    const seedRes = await editorRequest(app, "/dev/seed", "POST", {});
    expect(seedRes.status).toBe(404);
    expect(store.repositories.assessments.list()).toHaveLength(0);

    // Live AI blueprint capabilities remain disabled by default
    const capRes = await app.request(`${ORIGIN}/api/v1/exams/blueprint-extraction/capabilities`, {
      headers: { Host: HOST },
    });
    expect(capRes.status).toBe(200);
    expect(await capRes.json()).toMatchObject({
      defaultMode: "offline",
      aiAssistEnabled: false,
      aiAssistAvailable: false,
    });

    // Editor reads, updates, reloads, and exports a supported quiz assessment
    const quiz = sampleQuiz();
    asTestOwner(store, () => store.repositories.assessments.create(quiz));

    const readRes = await editorRequest(app, `/${quiz.id}`);
    expect(readRes.status).toBe(200);
    expect(AssessmentResponseSchema.parse(await readRes.json())).toStrictEqual(quiz);

    const updatedQuiz = {
      ...quiz,
      title: "Algebra Formative Quiz (Updated)",
      questions: [quiz.questions[1]!, quiz.questions[0]!, ...quiz.questions.slice(2)],
    };
    const putRes = await editorRequest(app, `/${quiz.id}`, "PUT", updatedQuiz);
    expect(putRes.status).toBe(200);
    expect(
      AssessmentResponseSchema.parse(await (await editorRequest(app, `/${quiz.id}`)).json()),
    ).toStrictEqual(updatedQuiz);

    const preflightRes = await editorRequest(app, `/${quiz.id}/export/moodle-xml/preflight`);
    expect(preflightRes.status).toBe(200);
    const preflight = MoodlePreflightSchema.parse(await preflightRes.json());
    expect(preflight.warnings.some((w) => w.blocking)).toBe(false);

    const exportRes = await editorRequest(app, `/${quiz.id}/export/moodle-xml`, "POST", {
      acceptWarnings: true,
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("content-type")).toContain("application/xml");
  });

  it("INT-013: rejects stripping or replacing assessment-level and surviving question sourceReferences and preserves source deletion protection across restart", async () => {
    const { store, app } = openWorkspace();
    const { lectureId, generated } = await seedConfirmedBlueprintAndGenerate(store, app);
    const exam = generated.assessment;
    const provenanceBefore = asTestOwner(store, () =>
      store.repositories.assessments.getExamWithProvenance(exam.id),
    )?.provenance;

    // 1. Referenced instructional source is protected before any edits
    expect(() => asTestOwner(store, () => store.repositories.sources.delete(lectureId))).toThrow(
      SourceDocumentInUseError,
    );

    // 2. Reproduction: strip both assessment-level and question-level sourceReferences -> 409
    const fullyStripped: ExamAssessment = {
      ...exam,
      sourceReferences: [],
      sections: exam.sections.map((section) => ({
        ...section,
        items: section.items.map((item) => ({ ...item, sourceReferences: [] })),
      })),
    };
    const stripAllRes = await editorRequest(app, `/${exam.id}`, "PUT", fullyStripped);
    expect(stripAllRes.status).toBe(409);
    const stripAllErr = ApiErrorResponseSchema.parse(await stripAllRes.json());
    expect(stripAllErr.error.message).toMatch(/source references/i);

    // 3. Assessment-level citation removal or replacement alone -> 409
    const replacedRootRefs: ExamAssessment = {
      ...exam,
      sourceReferences: [{ documentId: randomUUID() }],
    };
    expect((await editorRequest(app, `/${exam.id}`, "PUT", replacedRootRefs)).status).toBe(409);
    expect(() =>
      asTestOwner(store, () => store.repositories.assessments.save(replacedRootRefs)),
    ).toThrow(AssessmentProvenanceImmutableError);

    // 4. Surviving question citation modification -> 409
    const mutatedQuestionRefs: ExamAssessment = structuredClone(exam);
    mutatedQuestionRefs.sections[0]!.items[0]!.sourceReferences = [{ documentId: randomUUID() }];
    const mutateQRes = await editorRequest(app, `/${exam.id}`, "PUT", mutatedQuestionRefs);
    expect(mutateQRes.status).toBe(409);
    expect(ApiErrorResponseSchema.parse(await mutateQRes.json()).error.message).toMatch(
      /surviving questions or groups/i,
    );
    expect(() =>
      asTestOwner(store, () => store.repositories.assessments.save(mutatedQuestionRefs)),
    ).toThrow(AssessmentProvenanceImmutableError);

    // 5. Rejected updates leave persisted assessment, provenance, and source protection untouched
    const unchanged = asTestOwner(store, () =>
      store.repositories.assessments.getExamWithProvenance(exam.id),
    );
    expect(unchanged?.assessment).toStrictEqual(exam);
    expect(unchanged?.provenance).toStrictEqual(provenanceBefore);
    expect(() => asTestOwner(store, () => store.repositories.sources.delete(lectureId))).toThrow(
      SourceDocumentInUseError,
    );

    // 6. Close and reopen database -> INT-013 protection remains active after restart
    store.close();
    openStores.pop();
    const reopened = openWorkspace();
    expect((await editorRequest(reopened.app, `/${exam.id}`, "PUT", fullyStripped)).status).toBe(
      409,
    );
    expect(
      (await editorRequest(reopened.app, `/${exam.id}`, "PUT", mutatedQuestionRefs)).status,
    ).toBe(409);
    expect(() =>
      asTestOwner(reopened.store, () => reopened.store.repositories.sources.delete(lectureId)),
    ).toThrow(SourceDocumentInUseError);
  });

  it("INT-013: protects nested group/child references, permits reordering/indenting/removal without losing historical source dependencies, and leaves unprotected drafts unrestricted", async () => {
    const { store, app } = openWorkspace();
    const { lectureId, blueprintId } = await seedConfirmedBlueprintAndGenerate(store, app);

    const groupOnlySourceId = randomUUID();
    const childOnlySourceId = randomUUID();
    asTestOwner(store, () =>
      store.repositories.sources.save(
        makeSource(groupOnlySourceId, "group-context-notes.pdf", [
          "Shared scenario describing distributed snapshot algorithms.",
        ]),
      ),
    );
    asTestOwner(store, () =>
      store.repositories.sources.save(
        makeSource(childOnlySourceId, "child-specific-notes.pdf", [
          "Chandy-Lamport markers flush FIFO channels during global snapshots.",
        ]),
      ),
    );

    const nestedExamId = randomUUID();
    const groupId = randomUUID();
    const child1Id = randomUUID();
    const child2Id = randomUUID();
    const topLeafId = randomUUID();
    const makeLeaf = (id: string, text: string, docId: string): ExamLeafQuestion => ({
      id,
      kind: "question",
      marksHundredths: 500,
      prompt: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }] },
      sourceReferences: [{ documentId: docId }],
      marking: {
        mode: "descriptive",
        modelAnswer: {
          blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Answer" }] }],
        },
        guidance: {
          blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Guidance" }] }],
        },
      },
    });

    const nestedExam: ExamAssessment = {
      id: nestedExamId,
      kind: "exam",
      title: "Nested Provenance Examination",
      blueprintId,
      sourceReferences: [{ documentId: lectureId }],
      sections: [
        {
          id: randomUUID(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: groupId,
              kind: "group",
              sourceReferences: [{ documentId: groupOnlySourceId }],
              prompt: {
                blocks: [
                  { type: "paragraph", inlines: [{ type: "text", text: "Scenario group" }] },
                ],
              },
              children: [
                makeLeaf(child1Id, "Child 1 question", lectureId),
                makeLeaf(child2Id, "Child 2 question", childOnlySourceId),
              ],
            },
            makeLeaf(topLeafId, "Top-level leaf question", lectureId),
          ],
        },
      ],
    };

    asTestOwner(store, () =>
      store.repositories.assessments.createGeneratedExam({
        assessment: nestedExam,
        generationMode: "mock",
        confirmedBlueprintId: blueprintId,
      }),
    );

    // Nested group citation removal -> 409
    const strippedGroup = structuredClone(nestedExam);
    strippedGroup.sections[0]!.items[0]!.sourceReferences = [];
    expect((await editorRequest(app, `/${nestedExamId}`, "PUT", strippedGroup)).status).toBe(409);

    // Nested child leaf citation modification -> 409
    const mutatedChild = structuredClone(nestedExam);
    const groupItem = mutatedChild.sections[0]!.items[0]!;
    if (groupItem.kind !== "group") throw new Error("Expected group");
    groupItem.children[1]!.sourceReferences = [];
    expect((await editorRequest(app, `/${nestedExamId}`, "PUT", mutatedChild)).status).toBe(409);

    // Reordering children + indenting topLeaf into the group -> 200 (matched by ID, not position)
    const restructured = structuredClone(nestedExam);
    const targetGroup = restructured.sections[0]!.items[0]!;
    const movedTopLeaf = restructured.sections[0]!.items[1]!;
    if (targetGroup.kind !== "group" || movedTopLeaf.kind !== "question") {
      throw new Error("Expected group and leaf");
    }
    targetGroup.children = [targetGroup.children[1]!, targetGroup.children[0]!, movedTopLeaf];
    restructured.sections[0]!.items = [targetGroup];
    const restructureRes = await editorRequest(app, `/${nestedExamId}`, "PUT", restructured);
    expect(restructureRes.status).toBe(200);
    expect(AssessmentResponseSchema.parse(await restructureRes.json())).toStrictEqual(restructured);

    // Removing child2 (the only node referencing childOnlySourceId) -> 200, AND retains dependency
    const afterRemoval = structuredClone(restructured);
    const survivingGroup = afterRemoval.sections[0]!.items[0]!;
    if (survivingGroup.kind !== "group") throw new Error("Expected group");
    survivingGroup.children = survivingGroup.children.filter((c) => c.id !== child2Id);

    const removeChildRes = await editorRequest(app, `/${nestedExamId}`, "PUT", afterRemoval);
    expect(removeChildRes.status).toBe(200);
    const persistedAfterRemoval = AssessmentResponseSchema.parse(await removeChildRes.json());
    expect(persistedAfterRemoval.sourceReferences.map((r) => r.documentId)).toContain(
      childOnlySourceId,
    );

    // All historical sources remain protected against deletion (even after restart)
    expect(() => asTestOwner(store, () => store.repositories.sources.delete(lectureId))).toThrow(
      SourceDocumentInUseError,
    );
    expect(() =>
      asTestOwner(store, () => store.repositories.sources.delete(groupOnlySourceId)),
    ).toThrow(SourceDocumentInUseError);
    expect(() =>
      asTestOwner(store, () => store.repositories.sources.delete(childOnlySourceId)),
    ).toThrow(SourceDocumentInUseError);

    store.close();
    openStores.pop();
    const reopened = openWorkspace();
    expect(() =>
      asTestOwner(reopened.store, () =>
        reopened.store.repositories.sources.delete(childOnlySourceId),
      ),
    ).toThrow(SourceDocumentInUseError);
    // Attempting to strip the retained historical dependency after restart -> 409
    const stripRetained = {
      ...persistedAfterRemoval,
      sourceReferences: [{ documentId: lectureId }],
    };
    expect(
      (await editorRequest(reopened.app, `/${nestedExamId}`, "PUT", stripRetained)).status,
    ).toBe(409);

    // Ordinary unprotected assessment can freely modify/clear its sourceReferences
    const unprotected = sampleExam();
    unprotected.sourceReferences = [{ documentId: lectureId }];
    asTestOwner(reopened.store, () => reopened.store.repositories.assessments.create(unprotected));
    const clearedUnprotected = { ...unprotected, sourceReferences: [] };
    expect(
      (await editorRequest(reopened.app, `/${unprotected.id}`, "PUT", clearedUnprotected)).status,
    ).toBe(200);
  });

  it("PF-06.4C.1: preserves full Module 3 editor compatibility and provenance/source/delete protections for live-gemini persisted examinations", async () => {
    const { store, app, pdf } = openWorkspace();
    const { pastPaperId, lectureId, blueprintId, generated } =
      await seedConfirmedBlueprintAndGenerate(store, app);

    const liveExamId = randomUUID();
    const liveExam: ExamAssessment = {
      ...structuredClone(generated.assessment),
      id: liveExamId,
      title: "Concurrency Final Examination (Live Gemini Draft)",
      blueprintId,
    };

    const createdProvenance = asTestOwner(store, () =>
      store.repositories.assessments.createGeneratedExam({
        assessment: liveExam,
        generationMode: "live-gemini",
        confirmedBlueprintId: blueprintId,
        createdAt: "2026-12-22T03:00:00.000Z",
      }),
    );
    expect(createdProvenance.generationMode).toBe("live-gemini");

    // 1. Listed and readable in Module 3 editor API
    const listRes = await editorRequest(app, "");
    expect(listRes.status).toBe(200);
    const list = AssessmentListSchema.parse(await listRes.json());
    expect(list.some((item) => item.id === liveExamId && item.kind === "exam")).toBe(true);

    const getRes = await editorRequest(app, `/${liveExamId}`);
    expect(getRes.status).toBe(200);
    expect(AssessmentResponseSchema.parse(await getRes.json())).toStrictEqual(liveExam);

    // 2. Legitimate edit + reorder + preview + PDF export succeed
    const [q1, q2] = liveExam.sections[0]!.items;
    const editedLiveExam: ExamAssessment = {
      ...liveExam,
      title: "Concurrency Final Examination (Live Gemini Edited)",
      sections: [{ ...liveExam.sections[0]!, items: [q2!, q1!] }],
    };
    const putRes = await editorRequest(app, `/${liveExamId}`, "PUT", editedLiveExam);
    expect(putRes.status).toBe(200);
    expect(AssessmentResponseSchema.parse(await putRes.json())).toStrictEqual(editedLiveExam);

    const previewRes = await editorRequest(app, `/${liveExamId}/preview`, "POST", {
      assessment: editedLiveExam,
      view: "questionPaper",
    });
    expect(previewRes.status).toBe(200);
    expect(AssessmentPreviewSchema.parse(await previewRes.json()).html).toContain(
      "Concurrency Final Examination (Live Gemini Edited)",
    );

    const pdfRes = await editorRequest(app, `/${liveExamId}/export/pdf`, "POST", {
      view: "questionPaper",
    });
    expect(pdfRes.status).toBe(200);
    expect(pdf).toHaveBeenCalledTimes(1);

    // 3. Provenance protections block blueprintId tampering, kind change, citation stripping, and delete
    expect(
      (
        await editorRequest(app, `/${liveExamId}`, "PUT", {
          ...editedLiveExam,
          blueprintId: randomUUID(),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await editorRequest(
          app,
          `/${liveExamId}`,
          "PUT",
          stripBlueprintAssociations(editedLiveExam),
        )
      ).status,
    ).toBe(409);
    expect(
      (await editorRequest(app, `/${liveExamId}`, "PUT", { ...sampleQuiz(), id: liveExamId }))
        .status,
    ).toBe(409);
    expect(
      (
        await editorRequest(app, `/${liveExamId}`, "PUT", {
          ...editedLiveExam,
          sourceReferences: [],
        })
      ).status,
    ).toBe(409);
    expect((await editorRequest(app, `/${liveExamId}`, "DELETE")).status).toBe(409);
    expect(() =>
      asTestOwner(store, () => store.repositories.assessments.delete(liveExamId)),
    ).toThrow(AssessmentProtectedDeleteError);

    // 4. Reopen persistence and confirm live-gemini provenance and source protections survive intact
    store.close();
    openStores.pop();
    const reopened = openWorkspace();

    const reloadedWithProv = asTestOwner(reopened.store, () =>
      reopened.store.repositories.assessments.getExamWithProvenance(liveExamId),
    );
    expect(reloadedWithProv?.assessment).toStrictEqual(editedLiveExam);
    expect(reloadedWithProv?.provenance).toStrictEqual(createdProvenance);

    const detailRes = await reopened.app.request(
      `${ORIGIN}/api/v1/exams/assessments/${liveExamId}`,
      { headers: { Host: HOST } },
    );
    expect(detailRes.status).toBe(200);
    const detail = GeneratedExamAssessmentDetailResponseSchema.parse(await detailRes.json());
    expect(detail.summary.isMockGenerated).toBe(false);
    expect(detail.summary.generationProvenance).toBe("live-gemini");

    expect(() =>
      asTestOwner(reopened.store, () => reopened.store.repositories.sources.delete(pastPaperId)),
    ).toThrow(SourceDocumentInUseError);
    expect(() =>
      asTestOwner(reopened.store, () => reopened.store.repositories.sources.delete(lectureId)),
    ).toThrow(SourceDocumentInUseError);
  });
});
