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
  MoodlePreflightSchema,
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  SourceDocumentSchema,
  calculateQuizAssessmentMarks,
  type QuizAssessment,
  type SourceDocument,
} from "@paperforge/shared";
import { DOMParser } from "@xmldom/xmldom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  SourceDocumentInUseError,
  openLocalPersistence,
} from "../src/infrastructure/database/index.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

const HOST = "127.0.0.1:3000";
const ORIGIN = `http://${HOST}`;

function makeEnv(nodeEnv: "test" | "production" = "test") {
  return parseEnv({
    NODE_ENV: nodeEnv,
    HOST: "127.0.0.1",
    PORT: "3000",
    DATA_DIR: ".data/test-quiz-editor-integration",
  });
}

function makeInstructionalSource(
  id: string,
  fileName: string,
  segments: readonly string[],
): SourceDocument {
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

describe("Module 2 + Module 3 quiz-to-editor integration (INT-005 / INT-006 / INT-007)", () => {
  let root: string;
  const openStores: Array<ReturnType<typeof openLocalPersistence>> = [];

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-m2-m3-int-"));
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
    const pdf = vi.fn(async (_html: string) => Buffer.from("%PDF-1.7-quiz-integration"));
    const app = createApp(env, {
      auth: testAuth(store.repositories),
      exam: {
        sources: store.repositories.sources,
        blueprintLifecycle: store.repositories.examBlueprintLifecycle,
        assessments: store.repositories.assessments,
      },
      quiz: {
        sources: store.repositories.sources,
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

  function quizPost(app: ReturnType<typeof createApp>, body: unknown, signal?: AbortSignal) {
    return app.request(
      new Request(`${ORIGIN}/api/v1/quizzes/generate`, {
        method: "POST",
        headers: {
          Host: HOST,
          Origin: ORIGIN,
          "Content-Type": "application/json",
          "X-PaperForge-Intent": "quiz-generation",
        },
        body: JSON.stringify(body),
        signal,
      }),
    );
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

  it("generates all four quiz question types with fractional marks, persists durably, edits/reorders/reloads across restart, protects referenced sources, and exports Moodle XML & both PDFs", async () => {
    expect(CURRENT_DATABASE_SCHEMA_VERSION).toBe(15);
    const { store, app, pdf } = openWorkspace();

    const sourceId = randomUUID();
    const source = makeInstructionalSource(sourceId, "lecture-06-algorithms.pdf", [
      "Binary search divides a sorted array in half at every step and runs in logarithmic time.",
      "Dijkstra shortest path algorithm expands the closest unvisited vertex using a priority queue.",
    ]);
    asTestOwner(store, () => store.repositories.sources.save(source));

    const ref0 = { documentId: source.id, segmentId: source.segments[0]!.id };
    const ref1 = { documentId: source.id, segmentId: source.segments[1]!.id };

    const config = QuizGenerationConfigSchema.parse({
      title: "Algorithms Formative Quiz",
      sourceReferences: [ref0, ref1],
      questionCounts: {
        mcq: 1,
        trueFalse: 1,
        fillInBlank: 1,
        shortAnswer: 2,
      },
      cognitiveLevels: ["remember", "understand", "apply"],
      targetDifficulty: "medium",
      defaultMarksHundredths: 125,
    });

    // 1. Generate deterministic source-based quiz through Module 2 HTTP endpoint
    const genRes = await quizPost(app, config);
    expect(genRes.status).toBe(200);
    const generated = QuizAssessmentSchema.parse(await genRes.json());

    expect(generated.questions.map((q) => q.kind)).toEqual([
      "mcq",
      "trueFalse",
      "fillInBlank",
      "shortAnswer",
      "shortAnswer",
    ]);
    expect(generated.questions[3]).toMatchObject({ answer: { mode: "exact" } });
    expect(generated.questions[4]).toMatchObject({ answer: { mode: "modelAnswer" } });
    expect(calculateQuizAssessmentMarks(generated)).toMatchObject({
      questionCount: 5,
      totalMarksHundredths: 625,
    });

    // 2. Durable persistence in shared SQLite assessments repository & Module 3 editor API
    expect(
      asTestOwner(store, () => store.repositories.assessments.get(generated.id)),
    ).toStrictEqual(generated);

    const listRes = await editorRequest(app, "");
    expect(listRes.status).toBe(200);
    const list = AssessmentListSchema.parse(await listRes.json());
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: generated.id,
      kind: "quiz",
      title: generated.title,
      questionCount: 5,
      totalMarks: 6.25,
    });

    const fetchedRes = await editorRequest(app, `/${generated.id}`);
    expect(fetchedRes.status).toBe(200);
    const fetched = AssessmentResponseSchema.parse(await fetchedRes.json());
    expect(fetched).toStrictEqual(generated);

    // 3. Source dependency protection prevents deleting the referenced instructional source
    expect(() => asTestOwner(store, () => store.repositories.sources.delete(sourceId))).toThrow(
      SourceDocumentInUseError,
    );

    // 4. Edit content, answers, explanations, and reorder questions preserving IDs & citations
    if (fetched.kind !== "quiz") throw new Error("Expected quiz assessment");
    const [qMcq, qTf, qBlank, qShortExact, qShortModel] = fetched.questions;
    if (
      qMcq?.kind !== "mcq" ||
      qTf?.kind !== "trueFalse" ||
      qBlank?.kind !== "fillInBlank" ||
      qShortExact?.kind !== "shortAnswer" ||
      qShortModel?.kind !== "shortAnswer"
    ) {
      throw new Error("Expected all four question types");
    }

    const editedMcq = {
      ...qMcq,
      explanation: {
        blocks: [
          {
            type: "paragraph" as const,
            inlines: [{ type: "text" as const, text: "Edited MCQ explanation preserved." }],
          },
        ],
      },
    };
    const editedQuiz: QuizAssessment = {
      ...fetched,
      title: "Algorithms Formative Quiz (Edited)",
      // Swap qMcq and qTf while preserving all question UUIDs, fractional marks, and citations
      questions: [qTf, editedMcq, qBlank, qShortExact, qShortModel],
    };

    const putRes = await editorRequest(app, `/${generated.id}`, "PUT", editedQuiz);
    expect(putRes.status).toBe(200);
    expect(AssessmentResponseSchema.parse(await putRes.json())).toStrictEqual(editedQuiz);

    // 5. Restart persistence (close and reopen SQLite)
    store.close();
    openStores.pop();
    const reopened = openWorkspace();

    const reloadedRes = await editorRequest(reopened.app, `/${generated.id}`);
    expect(reloadedRes.status).toBe(200);
    const reloaded = AssessmentResponseSchema.parse(await reloadedRes.json());
    expect(reloaded).toStrictEqual(editedQuiz);
    if (reloaded.kind !== "quiz") throw new Error("Expected quiz");
    expect(reloaded.questions.map((q) => q.id)).toEqual([
      qTf.id,
      qMcq.id,
      qBlank.id,
      qShortExact.id,
      qShortModel.id,
    ]);
    expect(reloaded.sourceReferences).toStrictEqual(generated.sourceReferences);
    expect(reloaded.questions.every((q) => q.marksHundredths === 125)).toBe(true);

    // Referenced source remains protected after edit and restart
    expect(() =>
      asTestOwner(reopened.store, () => reopened.store.repositories.sources.delete(sourceId)),
    ).toThrow(SourceDocumentInUseError);

    // 6. Moodle XML preflight & export on the actual Module 2-generated quiz
    const preflightRes = await editorRequest(
      reopened.app,
      `/${generated.id}/export/moodle-xml/preflight`,
    );
    expect(preflightRes.status).toBe(200);
    const preflight = MoodlePreflightSchema.parse(await preflightRes.json());
    expect(preflight.warnings.some((w) => w.blocking)).toBe(false);

    const xmlRes = await editorRequest(reopened.app, `/${generated.id}/export/moodle-xml`, "POST", {
      acceptWarnings: true,
    });
    expect(xmlRes.status).toBe(200);
    expect(xmlRes.headers.get("content-type")).toContain("application/xml");
    const xml = await xmlRes.text();
    const xmlDoc = new DOMParser({
      onError() {
        throw new Error("Malformed Moodle XML");
      },
    }).parseFromString(xml, "application/xml");
    const questionTypes = Array.from(xmlDoc.getElementsByTagName("question")).map((el) =>
      el.getAttribute("type"),
    );
    expect(questionTypes).toEqual([
      "truefalse",
      "multichoice",
      "shortanswer",
      "shortanswer",
      "essay",
    ]);
    expect(xml).toContain("Edited MCQ explanation preserved.");

    // 7. A4 preview & PDF export (both Question Paper and Marking Scheme)
    for (const view of ["questionPaper", "markingScheme"] as const) {
      const previewRes = await editorRequest(reopened.app, `/${generated.id}/preview`, "POST", {
        assessment: reloaded,
        view,
      });
      expect(previewRes.status).toBe(200);
      const { html } = AssessmentPreviewSchema.parse(await previewRes.json());
      expect(html).toContain("Algorithms Formative Quiz (Edited)");

      const pdfRes = await editorRequest(reopened.app, `/${generated.id}/export/pdf`, "POST", {
        view,
      });
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    }
    expect(reopened.pdf).toHaveBeenCalledTimes(2);
    expect(pdf).not.toHaveBeenCalled();

    // 8. Deliberate second generation produces a fresh assessment ID without overwriting the first
    const secondGenRes = await quizPost(reopened.app, config);
    expect(secondGenRes.status).toBe(200);
    const secondQuiz = QuizAssessmentSchema.parse(await secondGenRes.json());
    expect(secondQuiz.id).not.toBe(generated.id);
    expect(reopened.store.repositories.assessments.list()).toHaveLength(2);
    expect(
      asTestOwner(reopened.store, () => reopened.store.repositories.assessments.get(generated.id)),
    ).toStrictEqual(editedQuiz);

    // 9. Ordinary quiz deletion remains permitted (no exam provenance restrictions imposed on quizzes)
    expect((await editorRequest(reopened.app, `/${generated.id}`, "DELETE")).status).toBe(204);
    expect((await editorRequest(reopened.app, `/${secondQuiz.id}`, "DELETE")).status).toBe(204);
    expect(reopened.store.repositories.assessments.list()).toHaveLength(0);
    // Once all referencing quizzes are removed, the source is no longer in use
    expect(
      asTestOwner(reopened.store, () => reopened.store.repositories.sources.delete(sourceId)),
    ).toBe(true);

    // 10. Zero unauthorized AI expenditure and Module 1 exam routes remain mounted
    const currentMonth = new Date().toISOString().slice(0, 7);
    expect(reopened.store.usageLedger.listForMonth(currentMonth)).toHaveLength(0);
    const examBlueprintsRes = await reopened.app.request(`${ORIGIN}/api/v1/exams/blueprints`, {
      headers: { Host: HOST },
    });
    expect(examBlueprintsRes.status).toBe(200);
  });

  it("leaves zero persisted quizzes on invalid source, pre-persistence cancellation, or persistence failure", async () => {
    const { store, app } = openWorkspace("production");
    const sourceId = randomUUID();
    asTestOwner(store, () =>
      store.repositories.sources.save(
        makeInstructionalSource(sourceId, "lecture-networks.pdf", [
          "TCP congestion control adjusts the congestion window using slow start and congestion avoidance.",
        ]),
      ),
    );

    // 1. Missing source -> 422, nothing persisted
    const missingSourceRes = await quizPost(app, {
      title: "Invalid source test",
      sourceReferences: [{ documentId: randomUUID() }],
      questionCounts: { mcq: 1 },
    });
    expect(missingSourceRes.status).toBe(422);
    expect(store.repositories.assessments.list()).toHaveLength(0);

    // 2. Cancelled before persistence -> 408, nothing persisted
    const cancelledRes = await quizPost(
      app,
      {
        title: "Cancelled quiz",
        sourceReferences: [{ documentId: sourceId }],
        questionCounts: { mcq: 1 },
      },
      AbortSignal.abort(),
    );
    expect(cancelledRes.status).toBe(408);
    expect(store.repositories.assessments.list()).toHaveLength(0);

    // 3. Persistence failure -> 500 with explicit safe message, nothing persisted
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failingApp = createApp(makeEnv("production"), {
      auth: testAuth(store.repositories),
      quiz: {
        sources: store.repositories.sources,
        assessments: {
          create() {
            throw new Error("Simulated SQLITE_FULL failure");
          },
        },
      },
      assessments: {
        repository: store.repositories.assessments,
        privateDir: path.resolve(root, ".data/test-quiz-editor-integration"),
      },
    });
    const failedRes = await quizPost(failingApp, {
      title: "Persistence failure quiz",
      sourceReferences: [{ documentId: sourceId }],
      questionCounts: { mcq: 1 },
    });
    expect(failedRes.status).toBe(500);
    expect(ApiErrorResponseSchema.parse(await failedRes.json()).error).toEqual({
      code: "INTERNAL_ERROR",
      message: "The generated quiz could not be saved.",
    });
    expect(store.repositories.assessments.list()).toHaveLength(0);

    // 4. Production /dev/seed remains disabled
    expect((await editorRequest(failingApp, "/dev/seed", "POST", {})).status).toBe(404);
  });
});
