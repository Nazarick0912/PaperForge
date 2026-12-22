import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FinishReason, GoogleGenAI } from "@google/genai";
import {
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  AssessmentListSchema,
  AssessmentPreviewSchema,
  AssessmentResponseSchema,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintCandidateSchema,
  ExamGenerationCapabilitiesResponseSchema,
  GenerateExamAssessmentResponseSchema,
  GeneratedExamAssessmentDetailResponseSchema,
  GeneratedExamAssessmentListResponseSchema,
  SourceDocumentSchema,
  checkExamBlueprintConformity,
  type ExamAssessment,
  type ExamBlueprint,
  type ExamBlueprintCandidate,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence as openRawLocalPersistence } from "../src/infrastructure/database/index.js";
import {
  createLiveExamGenerationController,
  loadOperatorExamAuthorizationsFromFile,
} from "../src/modules/exam/live-exam-generation.js";
import {
  BlueprintExtractionExpenditureGuard,
  GEMINI_4_HYDROGEN_MODEL_ID,
  GEMINI_4_HYDROGEN_PRICING_VERSION,
  GEMINI_EXAM_MAX_OUTPUT_TOKENS,
  GEMINI_EXAM_PROMPT_VERSION,
  GEMINI_EXAM_SCHEMA_VERSION,
  VisionExecutionCoordinator,
  createSingleUseHydrogenExamPilotAuthorization,
  type LiveEducationalExamAuthorization,
} from "../src/services/index.js";

const HOST = "127.0.0.1:3000";
const ORIGIN = `http://${HOST}`;
const SYNTHETIC_API_KEY = "AIzaSySyntheticPf064c2LoopbackOnlyKey001";
const FIXED_NOW = new Date("2026-12-22T09:00:00.000Z");

const tempRoots: string[] = [];
const openServers = new Set<http.Server>();
const openStores = new Set<ReturnType<typeof openRawLocalPersistence>>();
const pendingReleases: (() => void)[] = [];
const pendingIdleWaiters: (() => Promise<void>)[] = [];

function createWorkspaceRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-pf064c2-api-"));
  tempRoots.push(root);
  return root;
}

function openLocalPersistence(
  root: string,
  dataDir = ".data/test-live-exam",
): ReturnType<typeof openRawLocalPersistence> {
  const store = openRawLocalPersistence(root, dataDir);
  openStores.add(store);
  let closed = false;
  const originalClose = store.close.bind(store);
  return {
    ...store,
    close() {
      if (closed) return;
      closed = true;
      openStores.delete(store);
      originalClose();
    },
  };
}

async function closeHttpServer(server: http.Server): Promise<void> {
  if (!openServers.has(server)) return;
  openServers.delete(server);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

afterEach(async () => {
  while (pendingReleases.length > 0) {
    const release = pendingReleases.pop()!;
    try {
      release();
    } catch {
      // Ignore already-settled release callbacks.
    }
  }
  while (pendingIdleWaiters.length > 0) {
    const waitIdle = pendingIdleWaiters.pop()!;
    await Promise.race([
      waitIdle().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
    ]);
  }
  for (const server of [...openServers]) {
    await closeHttpServer(server);
  }
  for (const store of [...openStores]) {
    openStores.delete(store);
    try {
      store.close();
    } catch {
      // Ignore already-closed store handles.
    }
  }
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

interface CapturedLoopbackRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: Record<string, unknown>;
}

async function startLoopbackGeminiServer(
  handler: (
    req: CapturedLoopbackRequest,
    attemptNumber: number,
  ) =>
    | Promise<{ readonly status: number; readonly body: unknown }>
    | { readonly status: number; readonly body: unknown },
): Promise<{
  readonly baseUrl: string;
  readonly captured: CapturedLoopbackRequest[];
  readonly waitForRequest: (count?: number, timeoutMs?: number) => Promise<void>;
  readonly close: () => Promise<void>;
}> {
  const captured: CapturedLoopbackRequest[] = [];
  const arrivalWaiters: { readonly targetCount: number; readonly resolve: () => void }[] = [];
  const notifyArrival = () => {
    for (let i = arrivalWaiters.length - 1; i >= 0; i -= 1) {
      if (captured.length >= arrivalWaiters[i]!.targetCount) {
        const waiter = arrivalWaiters.splice(i, 1)[0]!;
        waiter.resolve();
      }
    }
  };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const parsedBody = rawBody.length > 0 ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
      const entry: CapturedLoopbackRequest = {
        method: req.method ?? "GET",
        url: req.url ?? "",
        headers: req.headers,
        body: parsedBody,
      };
      captured.push(entry);
      notifyArrival();
      Promise.resolve(handler(entry, captured.length))
        .then((reply) => {
          if (res.writableEnded || res.destroyed) return;
          res.statusCode = reply.status;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(reply.body));
        })
        .catch(() => {
          if (res.writableEnded || res.destroyed) return;
          res.statusCode = 500;
          res.end(JSON.stringify({ error: { message: "loopback failure" } }));
        });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  openServers.add(server);
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    captured,
    waitForRequest(count = 1, timeoutMs = 5_000) {
      if (captured.length >= count) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = arrivalWaiters.findIndex((w) => w.resolve === onArrive);
          if (idx >= 0) arrivalWaiters.splice(idx, 1);
          reject(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for loopback request #${count} (observed ${captured.length}).`,
            ),
          );
        }, timeoutMs);
        const onArrive = () => {
          clearTimeout(timer);
          resolve();
        };
        arrivalWaiters.push({ targetCount: count, resolve: onArrive });
      });
    },
    close: () => closeHttpServer(server),
  };
}

function makeLiveEnv(overrides: Record<string, string | undefined> = {}) {
  return parseEnv({
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: "3000",
    DATA_DIR: ".data/test-live-exam",
    AI_PROVIDER: "gemini",
    PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
    PAPERFORGE_EXAM_GEMINI_MODEL: GEMINI_4_HYDROGEN_MODEL_ID,
    GEMINI_API_KEY: SYNTHETIC_API_KEY,
    PAPERFORGE_AI_USD_TO_MYR: "4.50",
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
    PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
    ...overrides,
  });
}

function makeDisabledEnv() {
  return parseEnv({
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: "3000",
    DATA_DIR: ".data/test-live-exam",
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

function makeThreeLeafLeavesPayload() {
  return {
    leaves: [
      {
        slot: "q1",
        question: "Explain how round-robin scheduling allocates CPU time across ready processes.",
        modelAnswer:
          "Round-robin assigns each process a fixed time quantum in cyclic FIFO order and preempts running tasks when their quantum expires.",
        markingGuidance:
          "Award 4.5 marks for explaining fixed time quantum cycling and 3 marks for describing preemption.",
        criteria: [
          {
            description: "Explains fixed time quantum and cyclic ready queue",
            marksHundredths: 450,
          },
          { description: "Describes preemption and return to queue tail", marksHundredths: 300 },
        ],
        citations: ["e1"],
      },
      {
        slot: "q2",
        question: "State how Shortest Remaining Time First (SRTF) differs from non-preemptive SJF.",
        modelAnswer:
          "SRTF preempts the running process whenever a newly arriving process has a strictly shorter remaining CPU burst.",
        markingGuidance: "Award full credit for accurate preemption criterion.",
        criteria: [],
        citations: ["e2"],
      },
      {
        slot: "q3",
        question: "Describe one scheduling trade-off when selecting an overly small time quantum.",
        modelAnswer:
          "An overly small time quantum increases context-switch overhead and reduces effective CPU utilization.",
        markingGuidance: "Award full credit for identifying context-switch overhead.",
        criteria: [],
        citations: ["e1"],
      },
    ],
  };
}

function makeValidWireResponse(
  payload: unknown = makeThreeLeafLeavesPayload(),
  overrides: Record<string, unknown> = {},
) {
  return {
    status: 200,
    body: {
      modelVersion: "gemini-4-hydrogen-2026-12",
      candidates: [
        {
          index: 0,
          finishReason: FinishReason.STOP,
          content: {
            role: "model",
            parts: [
              { thought: true, text: "SYNTHETIC_INTERNAL_REASONING" },
              { text: typeof payload === "string" ? payload : JSON.stringify(payload) },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 1_600,
        cachedContentTokenCount: 0,
        candidatesTokenCount: 600,
        thoughtsTokenCount: 200,
        totalTokenCount: 2_400,
        promptTokensDetails: [{ modality: "TEXT", tokenCount: 1_600 }],
        candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 600 }],
      },
      ...overrides,
    },
  };
}

function generateRequest(body: Record<string, unknown>, signal?: AbortSignal): Request {
  return new Request(`${ORIGIN}/api/v1/exams/generate`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
      [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
    },
    body: JSON.stringify(body),
    ...(signal !== undefined ? { signal } : {}),
  });
}

function recoverRequest(body: Record<string, unknown>): Request {
  return new Request(`${ORIGIN}/api/v1/exams/generate/recover`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
      [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
    },
    body: JSON.stringify(body),
  });
}

function capabilitiesRequest(query = ""): Request {
  return new Request(`${ORIGIN}/api/v1/exams/generation/capabilities${query}`, {
    method: "GET",
    headers: {
      host: HOST,
    },
  });
}

async function seedConfirmedWorkspace(store: ReturnType<typeof openRawLocalPersistence>) {
  const pastPaperId = randomUUID();
  const lecture1Id = randomUUID();
  const lecture2Id = randomUUID();
  const unusableId = randomUUID();

  const pastPaper = makeSource(pastPaperId, "past-exam-2025.pdf", [
    "SECTION A — Answer all questions. Q1 (7.5 marks). Q2 (12.5 marks: part (a) 5 marks, part (b) 7.5 marks).",
  ]);
  const lecture1 = makeSource(lecture1Id, "week-03-scheduling.pdf", [
    "Round-robin CPU scheduling assigns a fixed time quantum to each process in a circular ready queue.",
    "Shortest Remaining Time First (SRTF) is the preemptive variant of Shortest Job First scheduling.",
  ]);
  const lecture2 = makeSource(lecture2Id, "week-05-virtual-memory.pdf", [
    "Demand paging loads memory pages into physical frames only when a page fault occurs during execution.",
    "Belady's anomaly demonstrates that FIFO page replacement can suffer more page faults with more frames.",
  ]);
  const unusable = makeSource(unusableId, "blank-scan.pdf", [], "unusable");

  store.repositories.sources.save(pastPaper);
  store.repositories.sources.save(lecture1);
  store.repositories.sources.save(lecture2);
  store.repositories.sources.save(unusable);

  const draftId = randomUUID();
  const unconfirmedDraftId = randomUUID();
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
    extractionIssues: [],
    sections: [
      {
        id: secAId,
        title: "Section A: CPU Scheduling",
        instructions: "Answer all questions in this section.",
        answeringPolicy: { mode: "all" },
        items: [
          {
            id: q1Id,
            kind: "question",
            marksHundredths: 750,
            cognitiveLevel: "understand",
            difficulty: "easy",
            guidance: "Focus on round-robin scheduling.",
          },
          {
            id: q2GroupId,
            kind: "group",
            guidance: "Analyze preemptive CPU scheduling trade-offs.",
            children: [
              {
                id: q2aId,
                kind: "question",
                marksHundredths: 500,
                cognitiveLevel: "analyze",
                difficulty: "medium",
              },
              {
                id: q2bId,
                kind: "question",
                marksHundredths: 750,
                cognitiveLevel: "evaluate",
                difficulty: "hard",
              },
            ],
          },
        ],
      },
    ],
  });

  const makeWorkingDraft = (id: string, title: string) => ({
    id,
    title,
    targetDifficulty: "medium" as const,
    structuralSourceReferences: [{ documentId: pastPaperId }],
    sections: [
      {
        id: secAId,
        title: "Section A: CPU Scheduling",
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
            guidance: "Focus on round-robin scheduling.",
          },
          {
            id: q2GroupId,
            kind: "group" as const,
            guidance: "Analyze preemptive CPU scheduling trade-offs.",
            children: [
              {
                id: q2aId,
                kind: "question" as const,
                rawMarks: "5",
                cognitiveLevel: "analyze" as const,
                difficulty: "medium" as const,
                guidance: "",
              },
              {
                id: q2bId,
                kind: "question" as const,
                rawMarks: "7.5",
                cognitiveLevel: "evaluate" as const,
                difficulty: "hard" as const,
                guidance: "",
              },
            ],
          },
        ],
      },
    ],
  });

  store.repositories.examBlueprintLifecycle.createDraft({
    id: draftId,
    sourceDocumentId: pastPaperId,
    extractionMode: "offline",
    originalCandidate: candidate,
    workingDraft: makeWorkingDraft(draftId, "Operating Systems Final Examination"),
    reviewDecisions: [],
    nowIso: FIXED_NOW.toISOString(),
  });
  store.repositories.examBlueprintLifecycle.createDraft({
    id: unconfirmedDraftId,
    sourceDocumentId: pastPaperId,
    extractionMode: "offline",
    originalCandidate: {
      ...candidate,
      id: unconfirmedDraftId,
      title: "Unconfirmed Draft Blueprint",
    },
    workingDraft: makeWorkingDraft(unconfirmedDraftId, "Unconfirmed Draft Blueprint"),
    reviewDecisions: [],
    nowIso: FIXED_NOW.toISOString(),
  });

  // Confirm the primary draft via the lifecycle HTTP route to verify full lifecycle integration.
  const bootstrapApp = createApp(makeDisabledEnv(), {
    exam: {
      sources: store.repositories.sources,
      blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      assessments: store.repositories.assessments,
    },
  });

  const confirmRes = await bootstrapApp.request(
    new Request(`${ORIGIN}/api/v1/exams/blueprint-drafts/${draftId}/confirm`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: ORIGIN,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
      },
      body: JSON.stringify({ expectedRevision: 1 }),
    }),
  );
  expect(confirmRes.status).toBe(201);
  const confirmBody = (await confirmRes.json()) as {
    readonly confirmation: { readonly blueprintId: string };
  };

  const confirmed = store.repositories.examBlueprintLifecycle.getConfirmation(
    confirmBody.confirmation.blueprintId,
  )!;
  expect(confirmed).toBeDefined();

  return {
    pastPaper,
    lecture1,
    lecture2,
    unusable,
    confirmed,
    unconfirmedDraftId,
  };
}

function issueAuth(
  store: ReturnType<typeof openRawLocalPersistence>,
  blueprint: ExamBlueprint,
  instructionalReferences: readonly SourceReference[],
  overrides: Partial<Parameters<typeof createSingleUseHydrogenExamPilotAuthorization>[0]> = {},
): LiveEducationalExamAuthorization {
  return createSingleUseHydrogenExamPilotAuthorization({
    purpose: "pf-06.4c.2-synthetic-loopback-test",
    syntheticInstructionalMaterialConfirmed: true,
    blueprint,
    instructionalReferences,
    sources: store.repositories.sources,
    ...overrides,
  });
}

describe("PF-06.4C.2 — Guarded Live Gemini Examination Generation HTTP Integration", () => {
  it("loads server-side operator authorization files in single, array, and wrapped formats, ignores malformed entries fail-closed, and rejects oversized files", () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    const pastPaper = makeSource(randomUUID(), "past.pdf", ["SECTION A Q1 10 marks"]);
    const notes = makeSource(randomUUID(), "notes.pdf", ["Synthetic scheduling note."]);
    store.repositories.sources.save(pastPaper);
    store.repositories.sources.save(notes);

    const bp: ExamBlueprint = {
      id: randomUUID(),
      title: "Synthetic File Loader Test",
      structuralSourceReferences: [{ documentId: pastPaper.id }],
      sections: [
        {
          id: randomUUID(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [{ id: randomUUID(), kind: "question", marksHundredths: 1000 }],
        },
      ],
    };
    const auth1 = issueAuth(store, bp, [{ documentId: notes.id }]);
    const auth2 = issueAuth(store, bp, [{ documentId: notes.id }]);

    const singlePath = path.join(root, "single.json");
    writeFileSync(singlePath, JSON.stringify(auth1), "utf8");
    expect(loadOperatorExamAuthorizationsFromFile(singlePath)).toHaveLength(1);

    const arrayPath = path.join(root, "array.json");
    writeFileSync(
      arrayPath,
      JSON.stringify([
        auth1,
        { malformed: true },
        auth2,
        { ...auth1, syntheticInstructionalMaterialConfirmed: false },
      ]),
      "utf8",
    );
    expect(loadOperatorExamAuthorizationsFromFile(arrayPath)).toHaveLength(2);

    const wrappedPath = path.join(root, "wrapped.json");
    writeFileSync(
      wrappedPath,
      JSON.stringify({ authorizations: [auth1, "invalid", null] }),
      "utf8",
    );
    expect(loadOperatorExamAuthorizationsFromFile(wrappedPath)).toHaveLength(1);

    const oversizedPath = path.join(root, "oversized.json");
    writeFileSync(oversizedPath, "x".repeat(256 * 1024 + 1), "utf8");
    expect(() => loadOperatorExamAuthorizationsFromFile(oversizedPath)).toThrow(/exceeds/i);
  });

  it("reports truthful generation capabilities across disabled, query validation, selection errors, authorization states, budget, active operations, and faults without leaking secrets or authorization material", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    const { pastPaper, lecture1, lecture2, unusable, confirmed, unconfirmedDraftId } =
      await seedConfirmedWorkspace(store);

    const coordinator = new VisionExecutionCoordinator();
    let authorizations: readonly LiveEducationalExamAuthorization[] = [];
    const env = makeLiveEnv();
    const controller = createLiveExamGenerationController({
      env,
      usageLedger: store.usageLedger,
      sources: store.repositories.sources,
      blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      assessments: store.repositories.assessments,
      listAuthorizations: () => authorizations,
      coordinator,
      now: () => FIXED_NOW,
    });
    const app = createApp(env, {
      exam: {
        sources: store.repositories.sources,
        blueprintLifecycle: store.repositories.examBlueprintLifecycle,
        assessments: store.repositories.assessments,
        liveExamGeneration: controller,
      },
    });

    // 1. Invalid query combinations -> 400
    expect((await app.request(capabilitiesRequest("?blueprintId=not-a-uuid"))).status).toBe(400);
    expect((await app.request(capabilitiesRequest(`?ref=${lecture1.id}`))).status).toBe(400);
    expect(
      (await app.request(capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=bad-ref`)))
        .status,
    ).toBe(400);

    // 2. Enabled server with no registered authorizations -> authorization-unavailable
    const noAuthCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (await app.request(capabilitiesRequest())).json(),
    );
    expect(noAuthCaps).toMatchObject({
      defaultMode: "mock",
      liveEnabled: true,
      liveAvailable: false,
      unavailableCode: "authorization-unavailable",
      modelId: GEMINI_4_HYDROGEN_MODEL_ID,
      maxOutputTokens: GEMINI_EXAM_MAX_OUTPUT_TOKENS,
      requiresExternalDisclosure: true,
    });

    // 3. Blueprint/selection error states
    const missingBpCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (await app.request(capabilitiesRequest(`?blueprintId=${randomUUID()}`))).json(),
    );
    expect(missingBpCaps.unavailableCode).toBe("blueprint-not-found");

    const unconfirmedBpCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (await app.request(capabilitiesRequest(`?blueprintId=${unconfirmedDraftId}`))).json(),
    );
    expect(unconfirmedBpCaps.unavailableCode).toBe("blueprint-not-confirmed");

    const noSelectionCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (
        await app.request(capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}`))
      ).json(),
    );
    expect(noSelectionCaps.unavailableCode).toBe("selection-required");

    const overlapCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (
        await app.request(
          capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=${pastPaper.id}`),
        )
      ).json(),
    );
    expect(overlapCaps.unavailableCode).toBe("structural-source-overlap");

    const missingSrcCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (
        await app.request(
          capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=${randomUUID()}`),
        )
      ).json(),
    );
    expect(missingSrcCaps.unavailableCode).toBe("source-not-found");

    const unusableSrcCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (
        await app.request(
          capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=${unusable.id}`),
        )
      ).json(),
    );
    expect(unusableSrcCaps.unavailableCode).toBe("source-unusable");

    // 4. Register exact selection authorization -> authorized & zero secret/private material leaked
    const authorizedRefs: readonly SourceReference[] = [{ documentId: lecture1.id }];
    const auth = issueAuth(store, confirmed.blueprint, authorizedRefs);
    authorizations = [auth];

    const authorizedRes = await app.request(
      capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=${lecture1.id}`),
    );
    expect(authorizedRes.status).toBe(200);
    const rawAuthorizedText = await authorizedRes.text();
    expect(rawAuthorizedText).not.toContain(SYNTHETIC_API_KEY);
    expect(rawAuthorizedText).not.toContain(auth.authorizationId);
    expect(rawAuthorizedText).not.toContain(auth.runId);
    expect(rawAuthorizedText).not.toContain(auth.purpose);
    expect(rawAuthorizedText).not.toContain(auth.blueprintFingerprintSha256);
    expect(rawAuthorizedText).not.toContain(auth.admittedEvidenceFingerprintSha256);
    expect(rawAuthorizedText).not.toContain(auth.requestMaterialFingerprintSha256);

    const authorizedCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      JSON.parse(rawAuthorizedText),
    );
    expect(authorizedCaps).toMatchObject({
      defaultMode: "mock",
      liveEnabled: true,
      liveAvailable: true,
      modelId: GEMINI_4_HYDROGEN_MODEL_ID,
      selectionAuthorization: { authorized: true },
    });

    // Different instructional selection (segment-level or different doc) -> authorization-unavailable
    const segmentMismatchCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (
        await app.request(
          capabilitiesRequest(
            `?blueprintId=${confirmed.blueprintId}&ref=${lecture1.id}:${lecture1.segments[0]!.id}`,
          ),
        )
      ).json(),
    );
    expect(segmentMismatchCaps.unavailableCode).toBe("authorization-unavailable");

    const docMismatchCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (
        await app.request(
          capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=${lecture2.id}`),
        )
      ).json(),
    );
    expect(docMismatchCaps.unavailableCode).toBe("authorization-unavailable");

    // 5. Active cross-operation transport -> active-operation
    const bpGuard = new BlueprintExtractionExpenditureGuard({
      ledger: store.usageLedger,
      availableMonthlyBudgetMicroMyr: 25_000_000,
      perRunCapMicroMyr: 8_000_000,
      coordinator: new VisionExecutionCoordinator(),
      now: () => FIXED_NOW,
    });
    const bpAttemptId = randomUUID();
    expect(
      bpGuard.reserveBeforeDispatch({
        attemptId: bpAttemptId,
        runId: randomUUID(),
        authorizationId: randomUUID(),
        authorizationBindingSha256: "e".repeat(64),
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: "bp-v1",
        responseSchemaVersion: "bp-v1",
        pricingVersion: GEMINI_4_HYDROGEN_PRICING_VERSION,
        usdToMyrRate: 4.5,
        reservedMicroMyr: 500_000,
      }).ok,
    ).toBe(true);
    expect(bpGuard.claimDispatch(bpAttemptId, { trackTransport: true }).ok).toBe(true);

    const activeOpCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (
        await app.request(
          capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=${lecture1.id}`),
        )
      ).json(),
    );
    expect(activeOpCaps.unavailableCode).toBe("active-operation");

    expect(
      bpGuard.settleAttemptAndCompleteTransport({
        attemptId: bpAttemptId,
        accountingState: "measured",
        returnedModelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
        inputTokenCount: 100,
        cachedInputTokenCount: 0,
        outputTokenCount: 50,
        thinkingTokenCount: 0,
        totalTokenCount: 150,
        modalityDetails: null,
        measuredMicroMyr: 2_000,
        outcomeCategory: "provider-response-received",
      }).ok,
    ).toBe(true);

    // 6. Persisted instructional evidence mutation -> source-evidence-changed
    const mutatedLecture1 = {
      ...lecture1,
      segments: lecture1.segments.map((seg, i) =>
        i === 0 ? { ...seg, text: `${seg.text} [UPDATED]` } : seg,
      ),
    };
    const dbPath = path.join(root, ".data", "test-live-exam", "paperforge.sqlite");
    const tamperDb = new DatabaseSync(dbPath);
    try {
      tamperDb
        .prepare("UPDATE source_documents SET payload = ? WHERE id = ?")
        .run(JSON.stringify(mutatedLecture1), lecture1.id);
      const staleCaps = ExamGenerationCapabilitiesResponseSchema.parse(
        await (
          await app.request(
            capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=${lecture1.id}`),
          )
        ).json(),
      );
      expect(staleCaps.unavailableCode).toBe("source-evidence-changed");
      tamperDb
        .prepare("UPDATE source_documents SET payload = ? WHERE id = ?")
        .run(JSON.stringify(lecture1), lecture1.id);
    } finally {
      tamperDb.close();
    }

    // 7. Accounting faulted -> accounting-faulted
    coordinator.latchAccountingFault("simulated accounting fault");
    const faultedCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (
        await app.request(
          capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=${lecture1.id}`),
        )
      ).json(),
    );
    expect(faultedCaps.unavailableCode).toBe("accounting-faulted");

    // 8. Insufficient budget controller -> insufficient-budget
    const lowBudgetEnv = makeLiveEnv({
      PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "5000000",
      PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "5000000",
    });
    const lowBudgetController = createLiveExamGenerationController({
      env: lowBudgetEnv,
      usageLedger: store.usageLedger,
      sources: store.repositories.sources,
      blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      assessments: store.repositories.assessments,
      authorizations: [auth],
      coordinator: new VisionExecutionCoordinator(),
      now: () => FIXED_NOW,
    });
    expect(
      lowBudgetController.getCapabilities({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
      }).unavailableCode,
    ).toBe("insufficient-budget");
  });

  it("preserves default mock generation compatibility, enforces exact live authorization, executes loopback Gemini generation with atomic live provenance and accurate accounting, and refuses reused authorization", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    const { lecture1, lecture2, confirmed } = await seedConfirmedWorkspace(store);
    const loopback = await startLoopbackGeminiServer(() => makeValidWireResponse());

    const authorizedRefs: readonly SourceReference[] = [{ documentId: lecture1.id }];
    const auth = issueAuth(store, confirmed.blueprint, authorizedRefs);
    const env = makeLiveEnv();
    const controller = createLiveExamGenerationController({
      env,
      usageLedger: store.usageLedger,
      sources: store.repositories.sources,
      blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      assessments: store.repositories.assessments,
      authorizations: [auth],
      testEndpointBaseUrl: loopback.baseUrl,
      coordinator: new VisionExecutionCoordinator(),
      now: () => FIXED_NOW,
    });
    pendingIdleWaiters.push(() => controller.whenIdle());

    const app = createApp(env, {
      exam: {
        sources: store.repositories.sources,
        blueprintLifecycle: store.repositories.examBlueprintLifecycle,
        assessments: store.repositories.assessments,
        liveExamGeneration: controller,
      },
    });

    // 1. Default mock generation (mode omitted) still works without touching loopback or ledger
    const mockRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
      }),
    );
    expect(mockRes.status).toBe(201);
    const mockBody = GenerateExamAssessmentResponseSchema.parse(await mockRes.json());
    expect(mockBody.mode).toBe("mock");
    expect(mockBody.summary.isMockGenerated).toBe(true);
    expect(mockBody.summary.generationProvenance).toBe("mock");
    expect(loopback.captured).toHaveLength(0);
    expect(store.usageLedger.listForMonth("2026-12")).toHaveLength(0);

    // 2. Unauthorized instructional selection (extra doc or segment-level) -> 403, 0 loopback calls
    const wrongDocRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: [{ documentId: lecture2.id }],
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: randomUUID(),
      }),
    );
    expect(wrongDocRes.status).toBe(403);

    const wrongSegmentRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: [{ documentId: lecture1.id, segmentId: lecture1.segments[0]!.id }],
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: randomUUID(),
      }),
    );
    expect(wrongSegmentRes.status).toBe(403);
    expect(loopback.captured).toHaveLength(0);

    // 3. Explicit authorized live-gemini generation -> 201, exact loopback v1beta request,
    //    validated canonical ExamAssessment, atomic live-gemini provenance, measured accounting
    const liveRequestId = randomUUID();
    const liveRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: liveRequestId,
      }),
    );
    expect(liveRes.status).toBe(201);
    expect(loopback.captured).toHaveLength(1);
    expect(loopback.captured[0]!.method).toBe("POST");
    expect(loopback.captured[0]!.url).toContain(
      `/v1beta/models/${GEMINI_4_HYDROGEN_MODEL_ID}:generateContent`,
    );

    const liveBody = GenerateExamAssessmentResponseSchema.parse(await liveRes.json());
    expect(liveBody.mode).toBe("live-gemini");
    expect(liveBody.deduplicated).toBe(false);
    expect(liveBody.summary.isMockGenerated).toBe(false);
    expect(liveBody.summary.generationProvenance).toBe("live-gemini");
    expect(liveBody.assessment.blueprintId).toBe(confirmed.blueprintId);
    expect(checkExamBlueprintConformity(liveBody.assessment, confirmed.blueprint)).toEqual({
      conforms: true,
      issues: [],
    });
    expect(liveBody.execution).toMatchObject({
      mode: "live-gemini",
      modelId: GEMINI_4_HYDROGEN_MODEL_ID,
      promptVersion: GEMINI_EXAM_PROMPT_VERSION,
      responseSchemaVersion: GEMINI_EXAM_SCHEMA_VERSION,
    });
    expect(liveBody.execution?.attemptId).toBeDefined();
    expect(liveBody.execution?.measuredMicroMyr).toBeGreaterThan(0);

    // Verify SQLite usage ledger recorded exact measured expenditure
    const ledgerAttempts = store.usageLedger.listForAuthorization(auth.authorizationId);
    expect(ledgerAttempts).toHaveLength(1);
    expect(ledgerAttempts[0]!.accountingState).toBe("measured");
    expect(ledgerAttempts[0]!.transportState).toBe("completed");
    expect(ledgerAttempts[0]!.measuredMicroMyr).toBe(liveBody.execution?.measuredMicroMyr);

    // 4. Single-use authorization is now consumed: capabilities and fresh requestId refuse with 403
    const consumedCaps = ExamGenerationCapabilitiesResponseSchema.parse(
      await (
        await app.request(
          capabilitiesRequest(`?blueprintId=${confirmed.blueprintId}&ref=${lecture1.id}`),
        )
      ).json(),
    );
    expect(consumedCaps.liveAvailable).toBe(false);
    expect(consumedCaps.unavailableCode).toBe("authorization-already-consumed");

    const reuseAuthRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: randomUUID(),
      }),
    );
    expect(reuseAuthRes.status).toBe(403);
    expect(loopback.captured).toHaveLength(1);

    // 5. Persist a legacy exam without provenance and reopen SQLite to verify truthful 3-way provenance
    const legacyId = randomUUID();
    const legacyExam: ExamAssessment = {
      ...mockBody.assessment,
      id: legacyId,
      title: "[Deterministic mock] Legacy Unprovenanced Paper",
      sourceReferences: [],
      sections: mockBody.assessment.sections.map((section) => ({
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
    store.repositories.assessments.save(legacyExam);

    store.close();
    const reopened = openLocalPersistence(root);
    const restartedApp = createApp(makeDisabledEnv(), {
      exam: {
        sources: reopened.repositories.sources,
        blueprintLifecycle: reopened.repositories.examBlueprintLifecycle,
        assessments: reopened.repositories.assessments,
      },
    });
    const listBody = GeneratedExamAssessmentListResponseSchema.parse(
      await (await restartedApp.request("/api/v1/exams/assessments")).json(),
    );
    expect(
      listBody.assessments.find((a) => a.assessmentId === mockBody.assessment.id),
    ).toMatchObject({ isMockGenerated: true, generationProvenance: "mock" });
    expect(
      listBody.assessments.find((a) => a.assessmentId === liveBody.assessment.id),
    ).toMatchObject({ isMockGenerated: false, generationProvenance: "live-gemini" });
    expect(listBody.assessments.find((a) => a.assessmentId === legacyId)).toMatchObject({
      isMockGenerated: false,
      generationProvenance: "unknown",
    });
  });

  it("rejects invalid provider output without persisting an assessment, settles measured usage, consumes authorization, and leaves no recovery record", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    const { lecture1, confirmed } = await seedConfirmedWorkspace(store);
    const loopback = await startLoopbackGeminiServer(() =>
      makeValidWireResponse("NOT VALID JSON {{{"),
    );

    const authorizedRefs: readonly SourceReference[] = [{ documentId: lecture1.id }];
    const auth = issueAuth(store, confirmed.blueprint, authorizedRefs);
    const env = makeLiveEnv();
    const controller = createLiveExamGenerationController({
      env,
      usageLedger: store.usageLedger,
      sources: store.repositories.sources,
      blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      assessments: store.repositories.assessments,
      authorizations: [auth],
      testEndpointBaseUrl: loopback.baseUrl,
      coordinator: new VisionExecutionCoordinator(),
      now: () => FIXED_NOW,
    });
    pendingIdleWaiters.push(() => controller.whenIdle());

    const app = createApp(env, {
      exam: {
        sources: store.repositories.sources,
        blueprintLifecycle: store.repositories.examBlueprintLifecycle,
        assessments: store.repositories.assessments,
        liveExamGeneration: controller,
      },
    });

    const reqId = randomUUID();
    const invalidRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: reqId,
      }),
    );
    expect(invalidRes.status).toBe(422);
    expect(loopback.captured).toHaveLength(1);
    expect(store.repositories.assessments.listExams()).toHaveLength(0);

    // Measured usage settled and single-use authorization durably consumed
    const attempts = store.usageLedger.listForAuthorization(auth.authorizationId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.accountingState).toBe("measured");
    expect(attempts[0]!.transportState).toBe("completed");

    // Recovery must report 404 and NEVER redispatch
    const recoverRes = await app.request(
      recoverRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        requestId: reqId,
      }),
    );
    expect(recoverRes.status).toBe(404);
    expect(loopback.captured).toHaveLength(1);
  });

  it("handles pre-dispatch cancellation, timeout, and post-abort late settlement cleanly without persisting an assessment", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    const { lecture1, confirmed } = await seedConfirmedWorkspace(store);

    let releaseLate!: () => void;
    const lateGate = new Promise<void>((resolve) => {
      releaseLate = resolve;
    });
    pendingReleases.push(() => releaseLate());

    const loopback = await startLoopbackGeminiServer(async () => {
      await lateGate;
      return makeValidWireResponse();
    });

    const authorizedRefs: readonly SourceReference[] = [{ documentId: lecture1.id }];
    const auth = issueAuth(store, confirmed.blueprint, authorizedRefs);
    const env = makeLiveEnv();
    const controller = createLiveExamGenerationController({
      env,
      usageLedger: store.usageLedger,
      sources: store.repositories.sources,
      blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      assessments: store.repositories.assessments,
      authorizations: [auth],
      maxRequestDeadlineMs: 30,
      postAbortSettleGraceMs: 25,
      transportOverrideForTest: async ({ request }) => {
        const client = new GoogleGenAI({
          vertexai: false,
          apiKey: SYNTHETIC_API_KEY,
          apiVersion: "v1beta",
          httpOptions: { baseUrl: loopback.baseUrl, retryOptions: { attempts: 1 } },
        });
        const { abortSignal: _ignored, httpOptions: _ignoredHttp, ...restConfig } = request.config;
        return client.models.generateContent({
          model: request.model,
          contents: request.contents,
          config: { ...restConfig, httpOptions: { retryOptions: { attempts: 1 } } },
        });
      },
      coordinator: new VisionExecutionCoordinator(),
      now: () => FIXED_NOW,
    });
    pendingIdleWaiters.push(() => controller.whenIdle());

    const app = createApp(env, {
      exam: {
        sources: store.repositories.sources,
        blueprintLifecycle: store.repositories.examBlueprintLifecycle,
        assessments: store.repositories.assessments,
        liveExamGeneration: controller,
      },
    });

    // 1. Pre-dispatch cancellation -> 408, 0 loopback calls, authorization still unused
    const preAborted = new AbortController();
    preAborted.abort();
    const preAbortRes = await app.request(
      generateRequest(
        {
          blueprintId: confirmed.blueprintId,
          instructionalReferences: authorizedRefs,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: randomUUID(),
        },
        preAborted.signal,
      ),
    );
    expect(preAbortRes.status).toBe(408);
    expect(loopback.captured).toHaveLength(0);
    expect(store.usageLedger.listForAuthorization(auth.authorizationId)).toHaveLength(0);

    // 2. Timeout exceeding abort grace -> 408/503, 0 assessments, active transport held until late response settles
    const timeoutRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: randomUUID(),
      }),
    );
    expect([408, 503]).toContain(timeoutRes.status);
    expect(loopback.captured).toHaveLength(1);
    expect(store.repositories.assessments.listExams()).toHaveLength(0);

    const unsettledAttempt = store.usageLedger.listForAuthorization(auth.authorizationId)[0]!;
    expect(unsettledAttempt.transportState).toBe("active");

    // Release late loopback response and wait for graceful shutdown `whenIdle()`
    releaseLate();
    await controller.whenIdle();

    const settledAttempt = store.usageLedger.get(unsettledAttempt.attemptId)!;
    expect(settledAttempt.accountingState).toBe("measured");
    expect(settledAttempt.measuredMicroMyr).toBeGreaterThan(0);
    expect(settledAttempt.transportState).toBe("completed");
    expect(store.repositories.assessments.listExams()).toHaveLength(0);
  });

  it("recovers exact committed live results across lost responses and temporary SQLite read failures without redispatch, refuses mismatched requestId reuse, and never dispatches on unknown recovery IDs", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    const { lecture1, lecture2, confirmed } = await seedConfirmedWorkspace(store);
    const loopback = await startLoopbackGeminiServer(() => makeValidWireResponse());

    const authorizedRefs: readonly SourceReference[] = [{ documentId: lecture1.id }];
    const auth = issueAuth(store, confirmed.blueprint, authorizedRefs);
    const env = makeLiveEnv();

    let abortAfterCommitController: AbortController | null = null;
    let failNextRecoveryRead = false;

    const wrappedAssessments = {
      ...store.repositories.assessments,
      createGeneratedExam: (
        input: Parameters<typeof store.repositories.assessments.createGeneratedExam>[0],
      ) => {
        const result = store.repositories.assessments.createGeneratedExam(input);
        // Simulate client disconnect / lost HTTP response immediately AFTER SQLite commit!
        abortAfterCommitController?.abort();
        return result;
      },
      getExamWithProvenance: (id: string) => {
        if (failNextRecoveryRead) {
          failNextRecoveryRead = false;
          throw new Error("simulated transient SQLite read error");
        }
        return store.repositories.assessments.getExamWithProvenance(id);
      },
    };

    const controller = createLiveExamGenerationController({
      env,
      usageLedger: store.usageLedger,
      sources: store.repositories.sources,
      blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      assessments: wrappedAssessments,
      authorizations: [auth],
      testEndpointBaseUrl: loopback.baseUrl,
      coordinator: new VisionExecutionCoordinator(),
      now: () => FIXED_NOW,
    });
    pendingIdleWaiters.push(() => controller.whenIdle());

    const app = createApp(env, {
      exam: {
        sources: store.repositories.sources,
        blueprintLifecycle: store.repositories.examBlueprintLifecycle,
        assessments: store.repositories.assessments,
        liveExamGeneration: controller,
      },
    });

    // 1. Recovery for an unknown requestId returns 404 and NEVER dispatches or consumes auth
    const missingRecoverRes = await app.request(
      recoverRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        requestId: randomUUID(),
      }),
    );
    expect(missingRecoverRes.status).toBe(404);
    expect(loopback.captured).toHaveLength(0);
    expect(store.usageLedger.listForAuthorization(auth.authorizationId)).toHaveLength(0);

    // 2. Live generation commits to SQLite, then client connection drops (408)
    const logicalRequestId = randomUUID();
    abortAfterCommitController = new AbortController();
    const lostResponseRes = await app.request(
      generateRequest(
        {
          blueprintId: confirmed.blueprintId,
          instructionalReferences: authorizedRefs,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: logicalRequestId,
        },
        abortAfterCommitController.signal,
      ),
    );
    expect(lostResponseRes.status).toBe(408);
    expect(loopback.captured).toHaveLength(1);
    const persistedExams = store.repositories.assessments.listExams();
    expect(persistedExams).toHaveLength(1);
    const committedId = persistedExams[0]!.id;

    // 3. Mismatched blueprint or instructional selection on same requestId -> 409 on both routes
    const mismatchedRecoverRes = await app.request(
      recoverRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: [{ documentId: lecture2.id }],
        requestId: logicalRequestId,
      }),
    );
    expect(mismatchedRecoverRes.status).toBe(409);

    const mismatchedReplayRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: [{ documentId: lecture2.id }],
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: logicalRequestId,
      }),
    );
    expect(mismatchedReplayRes.status).toBe(409);

    // 4. Temporary SQLite read failure during recovery -> 500 WITHOUT losing recovery record
    failNextRecoveryRead = true;
    const transientFailureRes = await app.request(
      recoverRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        requestId: logicalRequestId,
      }),
    );
    expect(transientFailureRes.status).toBe(500);
    expect(loopback.captured).toHaveLength(1);

    // 5. Subsequent recovery succeeds with 200, deduplicated: true, exact committed assessment, 0 redispatch
    const recoveredRes = await app.request(
      recoverRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        requestId: logicalRequestId,
      }),
    );
    expect(recoveredRes.status).toBe(200);
    const recoveredBody = GenerateExamAssessmentResponseSchema.parse(await recoveredRes.json());
    expect(recoveredBody.mode).toBe("live-gemini");
    expect(recoveredBody.deduplicated).toBe(true);
    expect(recoveredBody.assessment.id).toBe(committedId);
    expect(recoveredBody.summary.generationProvenance).toBe("live-gemini");
    expect(recoveredBody.summary.isMockGenerated).toBe(false);
    expect(recoveredBody.execution?.modelId).toBe(GEMINI_4_HYDROGEN_MODEL_ID);
    expect(loopback.captured).toHaveLength(1);

    // 6. Idempotent POST /generate replay with same requestId also returns 200 with 0 redispatch
    //    even though the single-use authorization is already consumed!
    const idempotentReplayRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: logicalRequestId,
      }),
    );
    expect(idempotentReplayRes.status).toBe(200);
    const replayBody = GenerateExamAssessmentResponseSchema.parse(await idempotentReplayRes.json());
    expect(replayBody.deduplicated).toBe(true);
    expect(replayBody.assessment.id).toBe(committedId);
    expect(loopback.captured).toHaveLength(1);
    expect(store.repositories.assessments.listExams()).toHaveLength(1);
  });

  it("maintains full cross-module Assessment Editor (Module 3) compatibility and immutable live provenance protections", async () => {
    const root = createWorkspaceRoot();
    const store = openLocalPersistence(root);
    const { lecture1, confirmed } = await seedConfirmedWorkspace(store);
    const loopback = await startLoopbackGeminiServer(() => makeValidWireResponse());

    const authorizedRefs: readonly SourceReference[] = [{ documentId: lecture1.id }];
    const auth = issueAuth(store, confirmed.blueprint, authorizedRefs);
    const env = makeLiveEnv();
    const pdf = vi.fn(async (_html: string) => Buffer.from("%PDF-1.7-live-exam-export"));
    const controller = createLiveExamGenerationController({
      env,
      usageLedger: store.usageLedger,
      sources: store.repositories.sources,
      blueprintLifecycle: store.repositories.examBlueprintLifecycle,
      assessments: store.repositories.assessments,
      authorizations: [auth],
      testEndpointBaseUrl: loopback.baseUrl,
      coordinator: new VisionExecutionCoordinator(),
      now: () => FIXED_NOW,
    });
    pendingIdleWaiters.push(() => controller.whenIdle());

    const app = createApp(env, {
      exam: {
        sources: store.repositories.sources,
        blueprintLifecycle: store.repositories.examBlueprintLifecycle,
        assessments: store.repositories.assessments,
        liveExamGeneration: controller,
      },
      assessments: {
        repository: store.repositories.assessments,
        privateDir: path.resolve(root, env.DATA_DIR ?? ".data"),
        pdf,
      },
    });

    // Generate live Gemini exam
    const liveRes = await app.request(
      generateRequest({
        blueprintId: confirmed.blueprintId,
        instructionalReferences: authorizedRefs,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: randomUUID(),
      }),
    );
    expect(liveRes.status).toBe(201);
    const generated = GenerateExamAssessmentResponseSchema.parse(await liveRes.json());
    const examId = generated.assessment.id;

    // 1. Module 3 list & read
    const listRes = await app.request("/api/v1/assessments", { headers: { host: HOST } });
    expect(listRes.status).toBe(200);
    const listed = AssessmentListSchema.parse(await listRes.json());
    expect(listed.some((item) => item.id === examId && item.kind === "exam")).toBe(true);

    const getRes = await app.request(`/api/v1/assessments/${examId}`, { headers: { host: HOST } });
    expect(getRes.status).toBe(200);
    const loaded = AssessmentResponseSchema.parse(await getRes.json());
    expect(loaded.kind).toBe("exam");

    // 2. Module 3 educator edit + save preserves immutable live-gemini provenance
    const edited: ExamAssessment = structuredClone(generated.assessment);
    edited.title = "Operating Systems Final Examination — Educator Refined";
    const putRes = await app.request(
      new Request(`${ORIGIN}/api/v1/assessments/${examId}`, {
        method: "PUT",
        headers: {
          host: HOST,
          origin: ORIGIN,
          "content-type": "application/json",
          [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
        },
        body: JSON.stringify(edited),
      }),
    );
    expect(putRes.status).toBe(200);

    // 3. Module 3 preview & PDF export
    const previewRes = await app.request(
      new Request(`${ORIGIN}/api/v1/assessments/${examId}/preview`, {
        method: "POST",
        headers: {
          host: HOST,
          origin: ORIGIN,
          "content-type": "application/json",
          [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
        },
        body: JSON.stringify({ assessment: edited, view: "questionPaper" }),
      }),
    );
    expect(previewRes.status).toBe(200);
    const preview = AssessmentPreviewSchema.parse(await previewRes.json());
    expect(preview.html).toContain("Educator Refined");

    const pdfRes = await app.request(
      new Request(`${ORIGIN}/api/v1/assessments/${examId}/export/pdf`, {
        method: "POST",
        headers: {
          host: HOST,
          origin: ORIGIN,
          "content-type": "application/json",
          [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
        },
        body: JSON.stringify({ view: "questionPaper" }),
      }),
    );
    expect(pdfRes.status).toBe(200);
    expect(pdf).toHaveBeenCalledTimes(1);

    // 4. Tampering with blueprintId or sourceReferences and deleting live exam are refused (409)
    const tamperedBlueprint = structuredClone(edited);
    tamperedBlueprint.blueprintId = randomUUID();
    const tamperBpRes = await app.request(
      new Request(`${ORIGIN}/api/v1/assessments/${examId}`, {
        method: "PUT",
        headers: {
          host: HOST,
          origin: ORIGIN,
          "content-type": "application/json",
          [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
        },
        body: JSON.stringify(tamperedBlueprint),
      }),
    );
    expect(tamperBpRes.status).toBe(409);

    const tamperedRefs = structuredClone(edited);
    tamperedRefs.sourceReferences = [];
    const tamperRefsRes = await app.request(
      new Request(`${ORIGIN}/api/v1/assessments/${examId}`, {
        method: "PUT",
        headers: {
          host: HOST,
          origin: ORIGIN,
          "content-type": "application/json",
          [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
        },
        body: JSON.stringify(tamperedRefs),
      }),
    );
    expect(tamperRefsRes.status).toBe(409);

    const deleteRes = await app.request(
      new Request(`${ORIGIN}/api/v1/assessments/${examId}`, {
        method: "DELETE",
        headers: {
          host: HOST,
          origin: ORIGIN,
          [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
        },
      }),
    );
    expect(deleteRes.status).toBe(409);

    // 5. Reopen SQLite and confirm immutable live-gemini provenance survived editor save
    store.close();
    const reopened = openLocalPersistence(root);
    const restartedApp = createApp(makeDisabledEnv(), {
      exam: {
        sources: reopened.repositories.sources,
        blueprintLifecycle: reopened.repositories.examBlueprintLifecycle,
        assessments: reopened.repositories.assessments,
      },
    });
    const detailRes = await restartedApp.request(`/api/v1/exams/assessments/${examId}`);
    expect(detailRes.status).toBe(200);
    const detail = GeneratedExamAssessmentDetailResponseSchema.parse(await detailRes.json());
    expect(detail.summary.title).toBe("Operating Systems Final Examination — Educator Refined");
    expect(detail.summary.isMockGenerated).toBe(false);
    expect(detail.summary.generationProvenance).toBe("live-gemini");
    expect(detail.confirmation?.blueprintId).toBe(confirmed.blueprintId);
  });
});
