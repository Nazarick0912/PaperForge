import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ApiErrorResponseSchema,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  createWorkingDraftFromCandidate,
  type ExamAssessment,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence, runAsOwner } from "../src/infrastructure/database/index.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { testAuth } from "./helpers/auth.js";

const host = "127.0.0.1:3000";
const PLANS = "X-PaperForge-Unconfirmed-Plans";
const env = parseEnv({ NODE_ENV: "production", PAPERFORGE_VISION_MODE: "native-only" });
let root: string;
let local: ReturnType<typeof openLocalPersistence>;
let db: DatabaseSync;
let auth: ReturnType<typeof testAuth>;
let past: SourceDocument;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-source-deletion-"));
  local = openLocalPersistence(root);
  db = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"), { timeout: 5000 });
  auth = testAuth(local.repositories);
  past = createServiceFixtures().sources.partialPastPaper;
  upload(past);
});
afterEach(() => {
  db.close();
  local.close();
  rmSync(root, { recursive: true, force: true });
});

function upload(document: SourceDocument, owner = auth.user.id) {
  runAsOwner(owner, () => local.persistSourceImport(document, Buffer.from("pdf"), () => {}));
}

function addPlan(title: string, { source = past, owner = auth.user.id } = {}) {
  const id = randomUUID();
  const originalCandidate = {
    ...createServiceFixtures().exam.candidate,
    id,
    structuralSourceReferences: [{ documentId: source.id }],
  };
  return runAsOwner(owner, () =>
    local.repositories.examBlueprintLifecycle.createDraft({
      id,
      sourceDocumentId: source.id,
      extractionMode: "offline",
      originalCandidate,
      workingDraft: { ...createWorkingDraftFromCandidate(originalCandidate), title },
      reviewDecisions: [],
      nowIso: new Date().toISOString(),
    }),
  );
}
type Plan = ReturnType<typeof addPlan>;

function renamePlan(plan: Plan, title: string) {
  return auth.asOwner(() =>
    local.repositories.examBlueprintLifecycle.updateDraft({
      draftId: plan.id,
      expectedRevision: plan.revision,
      workingDraft: { ...plan.workingDraft, title },
      reviewDecisions: [],
      nowIso: new Date().toISOString(),
    }),
  );
}

function confirmPlan(plan: Plan) {
  const blueprint = {
    ...createServiceFixtures().exam.blueprint,
    id: randomUUID(),
    structuralSourceReferences: [{ documentId: plan.sourceDocumentId }],
  };
  auth.asOwner(() =>
    local.repositories.examBlueprintLifecycle.confirmDraftAtomically({
      draftId: plan.id,
      expectedRevision: plan.revision,
      buildConfirmation: () => ({
        blueprint,
        reviewDecisionsSnapshot: [],
        confirmedAt: new Date().toISOString(),
      }),
    }),
  );
  return blueprint.id;
}

function addQuiz(title: string, source = past, owner = auth.user.id) {
  const quiz = createServiceFixtures().quiz.assessment;
  const saved = { ...quiz, id: randomUUID(), title, sourceReferences: [{ documentId: source.id }] };
  runAsOwner(owner, () => local.repositories.assessments.create(saved));
  return saved;
}

function exam(title: string, patch: Partial<ExamAssessment>): ExamAssessment {
  return { ...createServiceFixtures().exam.assessment, id: randomUUID(), title, ...patch };
}

function addUsage() {
  const attemptId = randomUUID();
  const reserved = local.usageLedger.reserveAttempt({
    attemptId,
    jobId: randomUUID(),
    prospectiveSourceId: past.id,
    regionId: "p1",
    visualAssetId: randomUUID(),
    ownerProcessId: String(process.pid),
    requestedModel: "gemini-4-hydrogen",
    promptVersion: "exp07-prompt-v2",
    responseSchemaVersion: "exp07-response-v2",
    accountingMonth: "2026-12",
    pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
    usdToMyrRate: 5,
    reservedMicroMyr: 100_000,
    createdAt: "2026-12-06T12:07:00.000Z",
    limits: {
      effectiveMonthlyCapMicroMyr: 2_500_000,
      perDocumentCapMicroMyr: 1_000_000,
      maxAttemptsPerDocument: 5,
    },
  });
  expect(reserved.ok).toBe(true);
  return attemptId;
}

function makeApp(sources = local.repositories.sources) {
  return createApp(env, {
    auth,
    ingestion: {
      readSource: (id) => local.repositories.sources.get(id)?.document,
      deleteUploadedSource: local.deleteUploadedSource,
      jobs: {
        processing: false,
        admit: () => ({ kind: "busy" }),
        get: () => undefined,
        cancel: () => undefined,
      },
    },
    exam: { sources, blueprintLifecycle: local.repositories.examBlueprintLifecycle },
  });
}

async function remove(confirmation?: string, app = makeApp()) {
  const response = await app.request(`/api/v1/sources/${past.id}`, {
    method: "DELETE",
    headers: {
      host,
      origin: `http://${host}`,
      [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
      ...(confirmation ? { [PLANS]: confirmation } : {}),
    },
  });
  const body = await response.text();
  return {
    status: response.status,
    confirmation: response.headers.get(PLANS) ?? undefined,
    message: body ? ApiErrorResponseSchema.parse(JSON.parse(body)).error.message : "",
  };
}

const plan = (id: string) => local.repositories.examBlueprintLifecycle.getDraft(id);
const source = (id = past.id) => local.repositories.sources.get(id);

it("warns about unconfirmed plans, then deletes them with the source and its file", async () => {
  const second = addPlan("Resit plan");
  const first = addPlan("Final exam plan");
  const file = source()!.originalFileKey!;

  const warned = await remove();
  expect(warned.status).toBe(409);
  expect(warned.message).toContain("2 unconfirmed exam plans");
  expect(warned.message).toContain("“Final exam plan”");
  expect(warned.message).toContain("“Resit plan”");
  expect((await remove()).status).toBe(409);
  expect(plan(first.id)).toEqual(first);

  expect((await remove(warned.confirmation)).status).toBe(204);
  expect(source()).toBeUndefined();
  expect(plan(first.id)).toBeUndefined();
  expect(plan(second.id)).toBeUndefined();
  expect(local.sourceFiles.exists(file)).toBe(false);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("uses the file name for an untitled plan and counts plans beyond the first three", async () => {
  for (let n = 0; n < 5; n++) addPlan(n ? `Plan ${n}` : "");
  const { message } = await remove();
  expect(message).toContain("5 unconfirmed exam plans");
  expect(message).toContain("and 2 more");
  expect(message.match(/“/g)).toHaveLength(3);
  db.prepare(
    "DELETE FROM exam_blueprint_drafts WHERE json_extract(working_draft_payload,'$.title')<>''",
  ).run();
  expect((await remove()).message).toContain(`“${past.fileName}”`);
});

it("asks again when a plan is added or edited after the warning", async () => {
  const first = addPlan("Final exam plan");
  const warned = await remove();
  const added = addPlan("Late plan");
  const afterAdding = await remove(warned.confirmation);
  expect(afterAdding.status).toBe(409);
  expect(afterAdding.message).toMatch(/changed since the last warning.*Late plan/);
  renamePlan(first, "Renamed plan");
  const afterEditing = await remove(afterAdding.confirmation);
  expect(afterEditing.status).toBe(409);
  expect(afterEditing.message).toContain("“Renamed plan”");
  expect(plan(first.id)).toBeDefined();
  expect(plan(added.id)).toBeDefined();
  expect((await remove(afterEditing.confirmation)).status).toBe(204);
});

it("blocks when a plan is confirmed after the warning, and names it", async () => {
  const draft = addPlan("Final exam plan");
  const unconfirmed = addPlan("Resit plan");
  const warned = await remove();
  confirmPlan(draft);
  const blocked = await remove(warned.confirmation);
  expect(blocked).toMatchObject({ status: 409, confirmation: undefined });
  expect(blocked.message).toContain("the confirmed exam plan “Final exam plan”");
  expect(blocked.message).not.toContain("Resit plan");
  expect(blocked.message).not.toContain("Delete it first");
  expect(plan(unconfirmed.id)).toBeDefined();
  expect(source()).toBeDefined();
});

it("names the exam made from a confirmed plan even when the exam cites other sources", async () => {
  const confirmedBlueprintId = confirmPlan(addPlan("Final exam plan"));
  auth.asOwner(() =>
    local.repositories.assessments.createGeneratedExam({
      assessment: exam("Algorithms final", { blueprintId: confirmedBlueprintId }),
      generationMode: "mock",
      confirmedBlueprintId,
    }),
  );
  const { status, message } = await remove();
  expect(status).toBe(409);
  expect(message).toContain(
    "the exam “Algorithms final” and the confirmed exam plan “Final exam plan”",
  );
  expect(message).toContain("can't be deleted");
});

it("names the saved exam, quiz and presentation that use a source, then counts the rest", async () => {
  const references = { sourceReferences: [{ documentId: past.id }] };
  const quiz = addQuiz("Week 3 quiz");
  const one = await remove();
  expect(one.message).toBe(
    "This document is used by the quiz “Week 3 quiz”. Delete it first, then try again.",
  );
  auth.asOwner(() => {
    local.repositories.assessments.create(exam("Midterm", references));
    upload(createServiceFixtures().sources.instructional);
    const deck = createServiceFixtures().slides.deck;
    local.repositories.slideDecks.save({ ...deck, title: "Lecture 3", ...references });
  });
  const three = await remove();
  expect(three.status).toBe(409);
  expect(three.message).toContain(
    "the exam “Midterm”, the quiz “Week 3 quiz” and the presentation “Lecture 3”. Delete them first",
  );
  addQuiz("Week 4 quiz");
  addQuiz("Week 5 quiz");
  expect((await remove()).message).toContain("and 2 more. Delete them first");
  expect(auth.asOwner(() => local.repositories.assessments.get(quiz.id))).toEqual(quiz);
});

it("keeps a source with AI usage records, its plans and the records", async () => {
  const draft = addPlan("Final exam plan");
  const warned = await remove();
  const attempt = addUsage();
  const before = local.usageLedger.get(attempt);
  for (const confirmation of [undefined, warned.confirmation]) {
    expect(await remove(confirmation)).toEqual({
      status: 409,
      confirmation: undefined,
      message: "This document is linked to an AI usage record and must be kept for accounting.",
    });
  }
  addQuiz("Week 3 quiz");
  expect((await remove()).message).toMatch(/“Week 3 quiz”.*must be kept for accounting/);
  expect(local.usageLedger.get(attempt)).toEqual(before);
  expect(plan(draft.id)).toEqual(draft);
  expect(source()).toBeDefined();
});

it("leaves another account's copy, plans and saved work alone and never names them", async () => {
  const other = local.repositories.users.create({
    email: "other@example.test",
    role: "educator",
    displayName: "Other",
    passwordHash: "unused",
  }).id;
  const otherPaper = {
    ...past,
    id: randomUUID(),
    segments: past.segments.map((segment) => ({ ...segment, id: randomUUID() })),
  };
  upload(otherPaper, other);
  const otherPlan = addPlan("Private plan", { source: otherPaper, owner: other });
  const otherQuiz = addQuiz("Private quiz", past, other);
  addPlan("Final exam plan");

  const warned = await remove();
  expect(warned.message).not.toContain("Private");
  expect((await remove(warned.confirmation)).status).toBe(204);
  expect(source(otherPaper.id)?.document).toEqual(otherPaper);
  expect(plan(otherPlan.id)).toEqual(otherPlan);
  expect(local.repositories.assessments.get(otherQuiz.id)).toEqual(otherQuiz);

  past = otherPaper;
  expect(await remove()).toMatchObject({ status: 404, confirmation: undefined });
  expect(plan(otherPlan.id)).toEqual(otherPlan);
});

it("gives the same general reason for another account's link and for a record with no page", async () => {
  const { id } = local.repositories.users.create({
    email: "other@example.test",
    role: "educator",
    displayName: "Other",
    passwordHash: "unused",
  });
  const draft = addPlan("Private plan");
  db.exec("DROP TRIGGER trg_exam_blueprint_drafts_immutable_owner");
  db.prepare("UPDATE exam_blueprint_drafts SET owner_user_id=? WHERE id=?").run(id, draft.id);
  const foreign = await remove();
  expect(foreign).toMatchObject({ status: 409, confirmation: undefined });
  expect(foreign.message).not.toContain("Private plan");
  expect(plan(draft.id)).toEqual(draft);

  db.prepare("DELETE FROM exam_blueprint_drafts WHERE id=?").run(draft.id);
  auth.asOwner(() =>
    local.repositories.blueprints.save({
      ...createServiceFixtures().exam.blueprint,
      structuralSourceReferences: [{ documentId: past.id }],
    }),
  );
  expect(await remove()).toEqual(foreign);
});

it("keeps a plan extracted from another paper that also cites the source", async () => {
  const otherPaper = createServiceFixtures().sources.instructional;
  upload(otherPaper);
  const draft = addPlan("Other paper plan", { source: otherPaper });
  db.prepare(
    "UPDATE exam_blueprint_drafts SET revision=2, working_draft_payload=json_set(working_draft_payload,'$.structuralSourceReferences[0].documentId',?) WHERE id=?",
  ).run(past.id.toUpperCase(), draft.id);
  expect(await remove()).toMatchObject({ status: 409, confirmation: undefined });
  expect(plan(draft.id)).toBeDefined();
  expect(source()).toBeDefined();
});

it("restores the plans when removing the source fails", async () => {
  const draft = addPlan("Final exam plan");
  const { confirmation } = await remove();
  const file = source()!.originalFileKey!;
  db.exec(
    "CREATE TRIGGER stop_delete BEFORE DELETE ON source_documents BEGIN SELECT RAISE(ABORT, 'stopped'); END",
  );
  expect((await remove(confirmation)).status).toBe(500);
  expect(plan(draft.id)).toEqual(draft);
  expect(source()).toBeDefined();
  expect(local.sourceFiles.exists(file)).toBe(true);
});

const extractHeaders = {
  host,
  origin: `http://${host}`,
  "content-type": "application/json",
  [INGESTION_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
};

it("refuses deletion while a structure is being extracted", async () => {
  const app = makeApp();
  let started!: () => void;
  const reading = new Promise<void>((resolve) => (started = resolve));
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const extraction = app.request(
    new Request(`http://${host}/api/v1/exams/blueprint-drafts`, {
      method: "POST",
      headers: extractHeaders,
      body: new ReadableStream<Uint8Array>(
        { start: (controller) => void (body = controller), pull: () => started() },
        { highWaterMark: 0 },
      ),
      duplex: "half",
    } as RequestInit),
  );
  await reading;
  expect(await remove(undefined, app)).toMatchObject({
    status: 409,
    message: expect.stringContaining("Wait for it to finish"),
  });
  body.enqueue(new TextEncoder().encode(JSON.stringify({ documentId: past.id })));
  body.close();
  expect((await extraction).status).toBe(201);
  expect((await remove(undefined, app)).confirmation).toBeDefined();
});

it("reports a missing source and saves no plan when another process deletes it mid-extraction", async () => {
  const other = openLocalPersistence(root);
  const sources = {
    ...local.repositories.sources,
    get(id: string) {
      const found = local.repositories.sources.get(id);
      queueMicrotask(() => other.deleteUploadedSource(id));
      return found;
    },
  };
  try {
    const response = await makeApp(sources).request("/api/v1/exams/blueprint-drafts", {
      method: "POST",
      headers: extractHeaders,
      body: JSON.stringify({ documentId: past.id }),
    });
    expect(response.status).toBe(404);
    expect(db.prepare("SELECT count(*) AS n FROM exam_blueprint_drafts").get()).toEqual({ n: 0 });
    expect(source()).toBeUndefined();
  } finally {
    other.close();
  }
});
