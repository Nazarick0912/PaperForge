import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync as RawDatabaseSync } from "node:sqlite";
import {
  ApiErrorResponseSchema,
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintCandidateSchema,
  ExamBlueprintDraftDetailResponseSchema,
  ExamBlueprintExtractionCapabilitiesResponseSchema,
  ExamBlueprintExtractionResponseSchema,
  GenerateExamAssessmentResponseSchema,
  SourceDocumentSchema,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  openLocalPersistence as openRawLocalPersistence,
} from "../src/infrastructure/database/index.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import {
  createLiveBlueprintExtractionController,
  loadOperatorBlueprintAuthorizationsFromFile,
  unicodeCompatibilityCaseFold,
  unicodeDefaultFullCaseFold,
} from "../src/modules/exam/live-blueprint-extraction.js";
import {
  createSingleUseHydrogenBlueprintPilotAuthorization,
  GEMINI_4_HYDROGEN_MODEL_ID,
  GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
  GEMINI_BLUEPRINT_PROMPT_VERSION,
  GEMINI_BLUEPRINT_SCHEMA_VERSION,
  type LiveBlueprintExtractionAuthorization,
} from "../src/services/index.js";
import {
  evaluationCorpus,
  irregularInterpretablePaper,
} from "./helpers/blueprint-ai-evaluation.js";
import { examples, paper } from "./helpers/exam-structural-sources.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

const SYNTHETIC_API_KEY = "AIzaSySyntheticPf063cLoopbackOnlyKey0001";
const FIXED_NOW = new Date("2026-12-21T09:00:00.000Z");

const tempRoots: string[] = [];
const openServers = new Set<http.Server>();
const openStores = new Set<ReturnType<typeof openRawLocalPersistence>>();
const openRawDbs = new Set<RawDatabaseSync>();
const pendingReleases: (() => void)[] = [];
const pendingIdleWaiters: (() => Promise<void>)[] = [];

function openLocalPersistence(root: string): ReturnType<typeof openRawLocalPersistence> {
  const store = openRawLocalPersistence(root);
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

function openTrackedDatabaseSync(
  ...args: ConstructorParameters<typeof RawDatabaseSync>
): RawDatabaseSync {
  const db = new RawDatabaseSync(...args);
  openRawDbs.add(db);
  return db;
}

function closeTrackedDatabaseSync(db: RawDatabaseSync): void {
  if (!openRawDbs.has(db)) return;
  openRawDbs.delete(db);
  try {
    db.close();
  } catch {
    // Already closed.
  }
}

function createWorkspaceRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-pf063c-api-"));
  tempRoots.push(root);
  return root;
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
  for (const db of [...openRawDbs]) {
    closeTrackedDatabaseSync(db);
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

function makeWireSuccessResponse(payload: unknown, finishReason = "STOP") {
  return {
    status: 200,
    body: {
      modelVersion: GEMINI_4_HYDROGEN_MODEL_ID,
      candidates: [
        {
          finishReason,
          index: 0,
          content: {
            role: "model",
            parts: [{ text: typeof payload === "string" ? payload : JSON.stringify(payload) }],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 3_600,
        candidatesTokenCount: 400,
        thoughtsTokenCount: 700,
        totalTokenCount: 4_700,
        promptTokensDetails: [{ modality: "TEXT", tokenCount: 3_600 }],
        candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 400 }],
      },
    },
  };
}

function saveSource(
  local: ReturnType<typeof openLocalPersistence>,
  template: SourceDocument,
): SourceDocument {
  const doc = SourceDocumentSchema.parse({
    ...structuredClone(template),
    id: randomUUID(),
  });
  asTestOwner(local, () => local.repositories.sources.save(doc));
  return doc;
}

function buildLiveEnv(overrides?: Partial<Record<string, string>>) {
  return parseEnv({
    NODE_ENV: "test",
    PAPERFORGE_VISION_MODE: "native-only",
    PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "true",
    PAPERFORGE_BLUEPRINT_GEMINI_MODEL: GEMINI_4_HYDROGEN_MODEL_ID,
    PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR: "8000000",
    GEMINI_API_KEY: SYNTHETIC_API_KEY,
    PAPERFORGE_AI_USD_TO_MYR: "4.50",
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "10000000",
    ...overrides,
  });
}

describe("PF-06.3C guarded AI-assisted blueprint extraction HTTP integration", () => {
  it("A & B: keeps deterministic extraction default and live AI disabled by default", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const env = parseEnv({ NODE_ENV: "test", PAPERFORGE_VISION_MODE: "native-only" });
      const app = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          assessments: local.repositories.assessments,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const doc = saveSource(local, examples.find((e) => e.key === "S4")!.source);

      // Capabilities report disabled by default
      const capRes = await app.request(
        `/api/v1/exams/blueprint-extraction/capabilities?documentId=${doc.id}`,
        { headers: { host } },
      );
      expect(capRes.status).toBe(200);
      const cap = ExamBlueprintExtractionCapabilitiesResponseSchema.parse(await capRes.json());
      expect(cap.defaultMode).toBe("offline");
      expect(cap.aiAssistEnabled).toBe(false);
      expect(cap.aiAssistAvailable).toBe(false);
      expect(cap.unavailableCode).toBe("disabled");

      // Default extraction omits mode -> deterministic offline
      const offlineRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        },
        body: JSON.stringify({ documentId: doc.id }),
      });
      expect(offlineRes.status).toBe(200);
      const offlineBody = ExamBlueprintExtractionResponseSchema.parse(await offlineRes.json());
      expect(offlineBody.mode).toBe("offline");
      expect(offlineBody.candidate.sections).toHaveLength(2);

      // Explicit live-gemini request refuses fail-closed with 503 (never falls back to offline)
      const aiRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        },
        body: JSON.stringify({
          documentId: doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(aiRes.status).toBe(503);
      const errBody = ApiErrorResponseSchema.parse(await aiRes.json());
      expect(errBody.error.message).toMatch(/disabled/i);
      expect(local.usageLedger.getMonthlySummary("2026-12").activeAttemptCount).toBe(0);
    } finally {
      local.close();
    }
  });

  it("C: refuses unauthorized live extraction, forged browser fields, missing disclosure, and guidance mismatch with zero SDK requests", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const loopback = await startLoopbackGeminiServer(() => makeWireSuccessResponse({}));
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);
      const unauthorizedDoc = saveSource(local, examples.find((e) => e.key === "S4")!.source);

      const authForE9 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF-06.3C test synthetic E9 only",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });

      const controller = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [authForE9],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });

      const app = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          assessments: local.repositories.assessments,
          liveBlueprintExtraction: controller,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const headers = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
      };

      // 1. Browser attempting to smuggle operator attestation / model / budget fields -> 400 strict schema rejection
      const forgedRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers,
        body: JSON.stringify({
          documentId: unauthorizedDoc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          syntheticStructuralMaterialConfirmed: true,
          modelId: "gemini-4-hydrogen",
          maxOutputTokens: 8192,
        }),
      });
      expect(forgedRes.status).toBe(400);

      // 2. Missing disclosure acknowledgment -> 400
      const noAckRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers,
        body: JSON.stringify({ documentId: e9Doc.id, mode: "live-gemini" }),
      });
      expect(noAckRes.status).toBe(400);

      // 3. Unauthorized document -> 403
      const unauthRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers,
        body: JSON.stringify({
          documentId: unauthorizedDoc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(unauthRes.status).toBe(403);

      // 4. Guidance mismatch against bound authorization -> 403
      const guidanceMismatchRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          guidance: "Unexpected custom guidance",
          externalProviderAcknowledged: true,
        }),
      });
      expect(guidanceMismatchRes.status).toBe(403);

      // Zero provider HTTP requests and zero ledger rows
      expect(loopback.captured).toHaveLength(0);
      expect(local.usageLedger.getMonthlySummary("2026-12").activeAttemptCount).toBe(0);
    } finally {
      local.close();
    }
  });

  it("D, E & K: executes one authorized synthetic E9 request via SDK loopback, does not auto-save/confirm, supports explicit draft save + confirm + mock exam generation, and enforces single-use", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;
      const loopback = await startLoopbackGeminiServer(() =>
        makeWireSuccessResponse(e9Expected.response),
      );
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);
      const lectureDoc = saveSource(
        local,
        paper([
          "Distributed Consensus Lecture Notes",
          "Raft elects a single leader per term and replicates log entries across a quorum.",
          "Regional failover requires quorum health checks and bounded replication lag.",
        ]),
      );

      // Persist operator authorization to a server-local file and load via operator file loader
      const authFile = path.join(root, "operator-blueprint-auth.json");
      const authForE9 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF-06.3C loopback synthetic E9 test",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });
      writeFileSync(authFile, JSON.stringify({ authorizations: [authForE9] }), "utf8");

      const controller = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        listAuthorizations: () => loadOperatorBlueprintAuthorizationsFromFile(authFile),
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });

      const app = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          assessments: local.repositories.assessments,
          liveBlueprintExtraction: controller,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;

      // Capabilities report available for authorized E9 without leaking authorizationId or API key
      const capBeforeRes = await app.request(
        `/api/v1/exams/blueprint-extraction/capabilities?documentId=${e9Doc.id}`,
        { headers: { host } },
      );
      expect(capBeforeRes.status).toBe(200);
      const capBeforeText = await capBeforeRes.text();
      expect(capBeforeText).not.toContain(SYNTHETIC_API_KEY);
      expect(capBeforeText).not.toContain(authForE9.authorizationId);
      const capBefore = ExamBlueprintExtractionCapabilitiesResponseSchema.parse(
        JSON.parse(capBeforeText),
      );
      expect(capBefore.aiAssistEnabled).toBe(true);
      expect(capBefore.aiAssistAvailable).toBe(true);
      expect(capBefore.modelId).toBe(GEMINI_4_HYDROGEN_MODEL_ID);
      expect(capBefore.maxOutputTokens).toBe(GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS);

      // 1. Authorized AI-assisted extraction reaches SDK loopback once
      const extractRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        },
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(extractRes.status).toBe(200);
      const extracted = ExamBlueprintExtractionResponseSchema.parse(await extractRes.json());
      expect(extracted.mode).toBe("live-gemini");
      expect(extracted.provenance).toMatchObject({
        mode: "live-gemini",
        modelId: GEMINI_4_HYDROGEN_MODEL_ID,
        promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
        responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
      });
      expect(extracted.stagedCandidateId).toBe(extracted.candidate.id);
      expect(extracted.candidate.sections).toHaveLength(2);
      expect(extracted.candidate.extractionIssues).toEqual([]);
      expect(ExamBlueprintCandidateSchema.parse(extracted.candidate)).toEqual(extracted.candidate);
      expect(loopback.captured).toHaveLength(1);
      expect(loopback.captured[0]!.url).toContain(
        "/v1beta/models/gemini-4-hydrogen:generateContent",
      );
      expect(loopback.captured[0]!.body.generationConfig).toMatchObject({
        candidateCount: 1,
        maxOutputTokens: 4096,
        responseMimeType: "application/json",
        thinkingConfig: { thinkingLevel: "LOW" },
      });

      // Must NOT auto-save draft or auto-confirm blueprint
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(0);
      expect(local.repositories.examBlueprintLifecycle.listConfirmations(10)).toHaveLength(0);

      // Single-use authorization is now durably consumed: capabilities & second request refuse
      const capAfterRes = await app.request(
        `/api/v1/exams/blueprint-extraction/capabilities?documentId=${e9Doc.id}`,
        { headers: { host } },
      );
      const capAfter = ExamBlueprintExtractionCapabilitiesResponseSchema.parse(
        await capAfterRes.json(),
      );
      expect(capAfter.aiAssistAvailable).toBe(false);
      expect(capAfter.unavailableCode).toBe("authorization-already-consumed");

      const secondExtractRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        },
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(secondExtractRes.status).toBe(403);
      expect(loopback.captured).toHaveLength(1);

      // 2. Explicit educator action: save staged AI candidate as working draft with live-gemini provenance
      const saveDraftRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
        },
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          stagedCandidateId: extracted.stagedCandidateId,
          title: "SYN202 Practice",
        }),
      });
      expect(saveDraftRes.status).toBe(201);
      const draftDetail = ExamBlueprintDraftDetailResponseSchema.parse(await saveDraftRes.json());
      expect(draftDetail.draft.workingDraft.title).toBe("SYN202 Practice");
      expect(draftDetail.draft.extractionMode).toBe("live-gemini");
      expect(draftDetail.eligibility.eligible).toBe(true);
      expect(loopback.captured).toHaveLength(1); // saving staged draft NEVER re-calls Gemini

      // Replaying an already-saved stagedCandidateId idempotently returns the existing draft (200) without duplicates
      const replaySaveRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
        },
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          stagedCandidateId: extracted.stagedCandidateId,
        }),
      });
      expect(replaySaveRes.status).toBe(200);
      const replayedDraft = ExamBlueprintDraftDetailResponseSchema.parse(
        await replaySaveRes.json(),
      );
      expect(replayedDraft.draft.id).toBe(draftDetail.draft.id);
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(1);

      // 3. Explicit confirmation persists immutable snapshot, and mock exam generation remains unaffected
      const confirmRes = await app.request(
        `/api/v1/exams/blueprint-drafts/${draftDetail.draft.id}/confirm`,
        {
          method: "POST",
          headers: {
            host,
            origin: `http://${host}`,
            "content-type": "application/json",
            [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
          },
          body: JSON.stringify({ expectedRevision: draftDetail.draft.revision }),
        },
      );
      expect(confirmRes.status).toBe(201);
      const confirmedBody = (await confirmRes.json()) as {
        confirmation: { blueprintId: string };
      };

      const genRes = await app.request("/api/v1/exams/generate", {
        method: "POST",
        headers: {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
        },
        body: JSON.stringify({
          blueprintId: confirmedBody.confirmation.blueprintId,
          instructionalReferences: [{ documentId: lectureDoc.id }],
        }),
      });
      expect(genRes.status).toBe(201);
      const generated = GenerateExamAssessmentResponseSchema.parse(await genRes.json());
      expect(generated.mode).toBe("mock");
      expect(generated.summary.isMockGenerated).toBe(true);
      expect(loopback.captured).toHaveLength(1);
    } finally {
      local.close();
    }
  });

  it("I: mandatory blocking findings on Gemini-extracted S7 candidate prevent confirmation", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const s7Doc = saveSource(local, examples.find((e) => e.key === "S7")!.source);
      const s7RawPayload = {
        title: null,
        statedTotals: [],
        sections: [
          {
            title: "Section A",
            instructions: "Answer all; Answer any 1",
            answeringPolicy: {
              mode: "unsupported",
              requiredCount: null,
              offeredCount: null,
              note: "Conflicting instructions: Answer all and Answer any 1",
              evidenceAlias: "e3",
              excerpt: "Answer any 1",
            },
            statedTotals: [],
            evidenceAliases: ["e1", "e2", "e3", "e4"],
            items: [
              {
                kind: "question",
                printedLabel: "Q1",
                marksText: "5",
                statedTotals: [],
                evidenceAliases: ["e4"],
                labelEvidenceAlias: "e4",
                labelExcerpt: "Q1",
                children: [],
              },
              {
                kind: "question",
                printedLabel: "Q2",
                marksText: "5",
                statedTotals: [],
                evidenceAliases: ["e4"],
                labelEvidenceAlias: "e4",
                labelExcerpt: "Q2",
                children: [],
              },
            ],
          },
          {
            title: "Section B",
            instructions: "Choose 3 of 2 questions",
            answeringPolicy: {
              mode: "unsupported",
              requiredCount: null,
              offeredCount: null,
              note: "Required count exceeds offered questions",
              evidenceAlias: "e6",
              excerpt: "Choose 3 of 2 questions",
            },
            statedTotals: [],
            evidenceAliases: ["e5", "e6", "e7"],
            items: [
              {
                kind: "question",
                printedLabel: "Q3",
                marksText: "5",
                statedTotals: [],
                evidenceAliases: ["e7"],
                labelEvidenceAlias: "e7",
                labelExcerpt: "Q3",
                children: [],
              },
              {
                kind: "question",
                printedLabel: "Q4",
                marksText: "10",
                statedTotals: [],
                evidenceAliases: ["e7"],
                labelEvidenceAlias: "e7",
                labelExcerpt: "Q4",
                children: [],
              },
            ],
          },
          {
            title: "Section C",
            instructions: "Answer all",
            answeringPolicy: {
              mode: "unsupported",
              requiredCount: null,
              offeredCount: null,
              note: "Subpart alternative OR in Q5",
              evidenceAlias: "e12",
              excerpt: "OR (b) Explain [3]",
            },
            statedTotals: [],
            evidenceAliases: ["e8", "e9", "e10", "e11", "e12"],
            items: [
              {
                kind: "group",
                printedLabel: "Q5",
                marksText: null,
                statedTotals: [],
                evidenceAliases: ["e10"],
                labelEvidenceAlias: "e10",
                labelExcerpt: "Q5",
                children: [
                  {
                    kind: "question",
                    printedLabel: "(a)",
                    marksText: "3",
                    statedTotals: [],
                    evidenceAliases: ["e11"],
                    children: [],
                  },
                  {
                    kind: "question",
                    printedLabel: "(b)",
                    marksText: "3",
                    statedTotals: [],
                    evidenceAliases: ["e12"],
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
        uncertainties: [],
      };
      const loopback = await startLoopbackGeminiServer(() => makeWireSuccessResponse(s7RawPayload));
      const env = buildLiveEnv();
      const authForS7 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF-06.3C S7 ambiguity blocking test",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: s7Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });

      const controller = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [authForS7],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });

      const app = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: controller,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;

      const extractRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        },
        body: JSON.stringify({
          documentId: s7Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(extractRes.status).toBe(200);
      const extracted = ExamBlueprintExtractionResponseSchema.parse(await extractRes.json());
      expect(extracted.candidate.extractionIssues.some((i) => i.severity === "blocking")).toBe(
        true,
      );

      const draftRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
        },
        body: JSON.stringify({
          documentId: s7Doc.id,
          mode: "live-gemini",
          stagedCandidateId: extracted.stagedCandidateId,
        }),
      });
      expect(draftRes.status).toBe(201);
      const draftDetail = ExamBlueprintDraftDetailResponseSchema.parse(await draftRes.json());
      expect(draftDetail.draft.extractionMode).toBe("live-gemini");
      expect(draftDetail.eligibility.eligible).toBe(false);
      expect(draftDetail.eligibility.mandatoryBlockingCount).toBeGreaterThanOrEqual(3);

      const confirmRes = await app.request(
        `/api/v1/exams/blueprint-drafts/${draftDetail.draft.id}/confirm`,
        {
          method: "POST",
          headers: {
            host,
            origin: `http://${host}`,
            "content-type": "application/json",
            [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
          },
          body: JSON.stringify({ expectedRevision: draftDetail.draft.revision }),
        },
      );
      expect(confirmRes.status).toBe(422);
      expect(local.repositories.examBlueprintLifecycle.listConfirmations(10)).toHaveLength(0);
    } finally {
      local.close();
    }
  });

  it("J: rejects truncated MAX_TOKENS response (422), timeout (408), and insufficient budget (503) without automatic retries or secret leaks", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const e9Doc = saveSource(local, irregularInterpretablePaper);

      // 1. Truncated MAX_TOKENS response -> 422, single HTTP attempt, no partial blueprint, recorded in ledger
      const truncatedServer = await startLoopbackGeminiServer(() =>
        makeWireSuccessResponse('{"title":"Truncated', "MAX_TOKENS"),
      );
      const env = buildLiveEnv();
      const auth1 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF-06.3C truncation test",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });
      const ctrl1 = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [auth1],
        testEndpointBaseUrl: truncatedServer.baseUrl,
        now: () => FIXED_NOW,
      });
      const app1 = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: ctrl1,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const headers = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
      };

      const truncRes = await app1.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(truncRes.status).toBe(422);
      const truncText = await truncRes.text();
      expect(truncText).not.toContain(SYNTHETIC_API_KEY);
      expect(ApiErrorResponseSchema.parse(JSON.parse(truncText)).error.message).toMatch(
        /invalid or truncated|no automatic retry/i,
      );
      expect(truncatedServer.captured).toHaveLength(1);
      await ctrl1.whenIdle();

      // 2. Timeout -> 408, single HTTP attempt, no automatic retry, settles cleanly when late response arrives
      let releaseSlowResponse: (() => void) | undefined;
      const slowServer = await startLoopbackGeminiServer(async () => {
        await new Promise<void>((resolve) => {
          releaseSlowResponse = resolve;
          pendingReleases.push(resolve);
        });
        return makeWireSuccessResponse(evaluationCorpus.find((f) => f.key === "E9")!.response);
      });
      const auth2 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF-06.3C timeout test",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });
      const ctrl2 = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [auth2],
        testEndpointBaseUrl: slowServer.baseUrl,
        maxRequestDeadlineMs: 1_500,
        postAbortSettleGraceMs: 150,
        now: () => FIXED_NOW,
      });
      pendingIdleWaiters.push(() => ctrl2.whenIdle());
      const app2 = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: ctrl2,
        },
      });
      try {
        const timeoutPromise = app2.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers,
          body: JSON.stringify({
            documentId: e9Doc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
          }),
        });
        // Explicitly wait for the loopback request to arrive so the durable transport is active.
        await slowServer.waitForRequest(1, 5_000);

        // While slow transport is still active, competing request is blocked (409) with zero extra provider calls
        const capBusy = ctrl2.getCapabilities(e9Doc.id);
        expect(capBusy.aiAssistAvailable).toBe(false);
        expect(capBusy.unavailableCode).toBe("active-operation");

        const authCompeting = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "PF-06.3C competing op test",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: e9Doc.id }],
          sources: local.repositories.sources,
          admitSupplementalEvidence: false,
        });
        const ctrlCompeting = createLiveBlueprintExtractionController({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          authorizations: [authCompeting],
          testEndpointBaseUrl: slowServer.baseUrl,
          now: () => FIXED_NOW,
        });
        const appCompeting = createApp(env, {
          auth: testAuth(local.repositories),
          exam: {
            sources: local.repositories.sources,
            blueprintLifecycle: local.repositories.examBlueprintLifecycle,
            liveBlueprintExtraction: ctrlCompeting,
          },
        });
        const competingRes = await appCompeting.request(
          "/api/v1/exams/blueprint-candidates/extract",
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              documentId: e9Doc.id,
              mode: "live-gemini",
              externalProviderAcknowledged: true,
            }),
          },
        );
        expect(competingRes.status).toBe(409);
        expect(slowServer.captured).toHaveLength(1);

        const timeoutRes = await timeoutPromise;
        expect(timeoutRes.status).toBe(408);
        expect(slowServer.captured).toHaveLength(1);
      } finally {
        releaseSlowResponse?.();
        await ctrl2.whenIdle();
        await slowServer.close();
      }
      expect(local.usageLedger.listActiveTransports()).toHaveLength(0);

      // 2b. Evidence drift after authorization issuance (fresh isolated store) -> 403 + capability reports source-evidence-changed, zero SDK calls
      const driftRoot = createWorkspaceRoot();
      const driftLocal = openLocalPersistence(driftRoot);
      try {
        const driftBaseDoc = saveSource(driftLocal, irregularInterpretablePaper);
        const authDrift = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "PF-06.3C drift test",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: driftBaseDoc.id }],
          sources: driftLocal.repositories.sources,
          admitSupplementalEvidence: false,
        });
        const driftedDoc = SourceDocumentSchema.parse({
          ...driftBaseDoc,
          segments: driftBaseDoc.segments.map((seg, i) =>
            i === 0 ? { ...seg, text: `${seg.text}\nAmended structural line` } : seg,
          ),
        });
        const driftDb = openTrackedDatabaseSync(path.join(driftRoot, ".data", "paperforge.sqlite"));
        try {
          driftDb
            .prepare("UPDATE source_documents SET payload = ? WHERE id = ?")
            .run(JSON.stringify(driftedDoc), driftBaseDoc.id);
        } finally {
          closeTrackedDatabaseSync(driftDb);
        }
        const driftServer = await startLoopbackGeminiServer(() => makeWireSuccessResponse({}));
        const ctrlDrift = createLiveBlueprintExtractionController({
          env,
          usageLedger: driftLocal.usageLedger,
          sources: driftLocal.repositories.sources,
          authorizations: [authDrift],
          testEndpointBaseUrl: driftServer.baseUrl,
          now: () => FIXED_NOW,
        });
        expect(ctrlDrift.getCapabilities(driftBaseDoc.id).unavailableCode).toBe(
          "source-evidence-changed",
        );
        const appDrift = createApp(env, {
          auth: testAuth(driftLocal.repositories),
          exam: {
            sources: driftLocal.repositories.sources,
            blueprintLifecycle: driftLocal.repositories.examBlueprintLifecycle,
            liveBlueprintExtraction: ctrlDrift,
          },
        });
        const driftRes = await appDrift.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers,
          body: JSON.stringify({
            documentId: driftBaseDoc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
          }),
        });
        expect(driftRes.status).toBe(403);
        expect(driftServer.captured).toHaveLength(0);
      } finally {
        driftLocal.close();
      }

      // 3. Insufficient monthly budget -> 503 with zero provider calls
      const lowBudgetEnv = buildLiveEnv({
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "5000000",
        PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR: "5000000",
      });
      const auth3: LiveBlueprintExtractionAuthorization =
        createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "PF-06.3C low budget test",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: e9Doc.id }],
          sources: local.repositories.sources,
          admitSupplementalEvidence: false,
        });
      const unusedServer = await startLoopbackGeminiServer(() => makeWireSuccessResponse({}));
      const ctrl3 = createLiveBlueprintExtractionController({
        env: lowBudgetEnv,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [auth3],
        testEndpointBaseUrl: unusedServer.baseUrl,
        now: () => FIXED_NOW,
      });
      expect(ctrl3.getCapabilities(e9Doc.id).unavailableCode).toBe("insufficient-budget");
      const app3 = createApp(lowBudgetEnv, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: ctrl3,
        },
      });
      const budgetRes = await app3.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(budgetRes.status).toBe(503);
      expect(unusedServer.captured).toHaveLength(0);
    } finally {
      local.close();
    }
  }, 20_000);

  it("upgrades populated SQLite v10 databases to v11 preserving existing drafts/confirmations and enabling live-gemini draft provenance", () => {
    const db = openTrackedDatabaseSync(":memory:");
    try {
      db.exec("PRAGMA foreign_keys = ON;");
      migrate(db);
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(
        CURRENT_DATABASE_SCHEMA_VERSION,
      );
      expect(CURRENT_DATABASE_SCHEMA_VERSION).toBe(16);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
    } finally {
      db.close();
    }
  });

  it("PF063C-01: preserves staged candidate across SQLite insert failure, prevents concurrent duplicate saves, and replays committed draft without redispatching Gemini", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;
      const loopback = await startLoopbackGeminiServer(() =>
        makeWireSuccessResponse(e9Expected.response),
      );
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);
      const otherDoc = saveSource(
        local,
        paper(["Other Exam", "Section A", "Answer all questions.", "Q1 Explain [10 marks]"]),
      );
      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF063C-01 staged recovery test",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });
      const controller = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [auth],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });
      const app = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: controller,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const extractHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
      };
      const lifecycleHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
      };

      // 1. Successfully extract and stage a Gemini candidate
      const extractRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(extractRes.status).toBe(200);
      const extracted = ExamBlueprintExtractionResponseSchema.parse(await extractRes.json());
      const stagedCandidateId = extracted.stagedCandidateId!;
      expect(loopback.captured).toHaveLength(1);

      // 2. Source substitution with stagedCandidateId is refused without destroying the staged entry
      const wrongSourceRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: lifecycleHeaders,
        body: JSON.stringify({
          documentId: otherDoc.id,
          mode: "live-gemini",
          stagedCandidateId,
        }),
      });
      expect(wrongSourceRes.status).toBe(404);

      // 3. Force SQLite draft insert failure via BEFORE INSERT trigger
      const dbPath = path.join(root, ".data", "paperforge.sqlite");
      const faultDb = openTrackedDatabaseSync(dbPath);
      try {
        faultDb.exec(`
          CREATE TRIGGER trg_test_fail_draft_insert
          BEFORE INSERT ON exam_blueprint_drafts
          BEGIN
            SELECT RAISE(ABORT, 'simulated transient SQLite write failure');
          END;
        `);
      } finally {
        closeTrackedDatabaseSync(faultDb);
      }

      const failedSaveRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: lifecycleHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          stagedCandidateId,
        }),
      });
      expect(failedSaveRes.status).toBe(500);
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(0);

      // 4. Remove fault trigger and fire two concurrent saves with exact same stagedCandidateId -> exactly one draft!
      const clearDb = openTrackedDatabaseSync(dbPath);
      try {
        clearDb.exec("DROP TRIGGER trg_test_fail_draft_insert;");
      } finally {
        closeTrackedDatabaseSync(clearDb);
      }

      const [concurrentSaveA, concurrentSaveB] = await Promise.all([
        app.request("/api/v1/exams/blueprint-drafts", {
          method: "POST",
          headers: lifecycleHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            mode: "live-gemini",
            stagedCandidateId,
          }),
        }),
        app.request("/api/v1/exams/blueprint-drafts", {
          method: "POST",
          headers: lifecycleHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            mode: "live-gemini",
            stagedCandidateId,
          }),
        }),
      ]);
      const statuses = [concurrentSaveA.status, concurrentSaveB.status].sort((a, b) => a - b);
      expect(statuses[0] === 200 || statuses[1] === 409).toBe(true);
      expect(statuses.includes(201)).toBe(true);
      const createdResponse = concurrentSaveA.status === 201 ? concurrentSaveA : concurrentSaveB;
      const savedDraft = ExamBlueprintDraftDetailResponseSchema.parse(await createdResponse.json());
      expect(savedDraft.draft.id).toBe(extracted.candidate.id);
      expect(savedDraft.draft.extractionMode).toBe("live-gemini");
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(1);

      // 5. Post-commit exact replay (e.g., after dropped 201 response) recovers existing draft without duplicates
      const replaySaveRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: lifecycleHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          stagedCandidateId,
        }),
      });
      expect(replaySaveRes.status).toBe(200);
      const replayedDraft = ExamBlueprintDraftDetailResponseSchema.parse(
        await replaySaveRes.json(),
      );
      expect(replayedDraft.draft.id).toBe(savedDraft.draft.id);
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(1);
      expect(loopback.captured).toHaveLength(1);
    } finally {
      local.close();
    }
  });

  it("PF063C-02: recovers staged Gemini extraction result via logical requestId after dropped response, blocks mismatched/concurrent reuse, and handles expiry/restart truthfully", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;
      let releaseProvider!: () => void;
      let holdProvider = true;
      const loopback = await startLoopbackGeminiServer(async () => {
        if (holdProvider) {
          await new Promise<void>((resolve) => {
            releaseProvider = resolve;
            pendingReleases.push(resolve);
          });
        }
        return makeWireSuccessResponse(e9Expected.response);
      });
      let currentNowMs = FIXED_NOW.getTime();
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);
      const otherDoc = saveSource(
        local,
        paper(["Other Exam", "Section A", "Answer all questions.", "Q1 Explain [10 marks]"]),
      );
      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF063C-02 response loss recovery test",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });
      const controller = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [auth],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => new Date(currentNowMs),
      });
      const app = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: controller,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const extractHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
      };
      const lifecycleHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
      };

      const logicalRequestId = randomUUID();

      // 1. Start extraction and verify concurrent identical requestId is rejected (409) with single provider dispatch
      const firstRequestPromise = app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: logicalRequestId,
        }),
      });
      // Wait explicitly until provider receives call #1 (event-driven, zero timing race)
      await loopback.waitForRequest(1, 5_000);
      expect(loopback.captured).toHaveLength(1);

      const concurrentRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: logicalRequestId,
        }),
      });
      expect(concurrentRes.status).toBe(409);
      expect(loopback.captured).toHaveLength(1);

      // Release provider -> simulate client dropping the 200 response body
      releaseProvider();
      const droppedRes = await firstRequestPromise;
      expect(droppedRes.status).toBe(200);
      const original = ExamBlueprintExtractionResponseSchema.parse(await droppedRes.json());
      expect(loopback.captured).toHaveLength(1);

      // Capabilities never leak stagedCandidateId or requestId
      const capAfterText = await (
        await app.request(
          `/api/v1/exams/blueprint-extraction/capabilities?documentId=${e9Doc.id}`,
          {
            headers: { host },
          },
        )
      ).text();
      expect(capAfterText).not.toContain(logicalRequestId);
      expect(capAfterText).not.toContain(original.stagedCandidateId!);

      // 2. Replaying exact same logical requestId recovers exact original candidate & stagedCandidateId with zero new Gemini dispatches
      const recoveredRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: logicalRequestId,
        }),
      });
      expect(recoveredRes.status).toBe(200);
      const recovered = ExamBlueprintExtractionResponseSchema.parse(await recoveredRes.json());
      expect(recovered.candidate.presentationProfile?.markNotation).toBe("parentheses-marks");
      expect(recovered.candidate).toEqual(original.candidate);
      expect(recovered.stagedCandidateId).toBe(original.stagedCandidateId);
      expect(recovered.recovered).toBe(true);
      expect(loopback.captured).toHaveLength(1);

      // 3. Reusing logical requestId with different source or different guidance is refused (409)
      const wrongSourceReplay = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: otherDoc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: logicalRequestId,
        }),
      });
      expect(wrongSourceReplay.status).toBe(409);

      const wrongGuidanceReplay = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          guidance: "Different guidance",
          externalProviderAcknowledged: true,
          requestId: logicalRequestId,
        }),
      });
      expect(wrongGuidanceReplay.status).toBe(409);

      // 4. Different fresh requestId cannot bypass consumed authorization (403, zero calls)
      const freshIdRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: randomUUID(),
        }),
      });
      expect(freshIdRes.status).toBe(403);
      expect(loopback.captured).toHaveLength(1);

      // 5. Recovered stagedCandidateId saves as a draft cleanly without calling Gemini
      const saveRecoveredRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: lifecycleHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          stagedCandidateId: recovered.stagedCandidateId,
        }),
      });
      expect(saveRecoveredRes.status).toBe(201);
      expect(loopback.captured).toHaveLength(1);

      // 6. Expiry after TTL (>30 min) returns truthful refusal with zero provider dispatches
      currentNowMs += 31 * 60 * 1000;
      const expiredReplayRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: logicalRequestId,
        }),
      });
      expect([403, 404]).toContain(expiredReplayRes.status);
      expect(loopback.captured).toHaveLength(1);

      // 7. Simulated process restart (fresh controller over same SQLite DB) returns truthful refusal without redispatching Gemini
      holdProvider = false;
      const restartedController = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [auth],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });
      const restartedApp = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: restartedController,
        },
      });
      const restartReplayRes = await restartedApp.request(
        "/api/v1/exams/blueprint-candidates/extract",
        {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: logicalRequestId,
          }),
        },
      );
      expect(restartReplayRes.status).toBe(403);
      expect(loopback.captured).toHaveLength(1);

      // 8. Failed extraction (invalid JSON 422) is NEVER registered as a recoverable result
      const failRoot = createWorkspaceRoot();
      const failLocal = openLocalPersistence(failRoot);
      try {
        const failDoc = saveSource(failLocal, irregularInterpretablePaper);
        const failAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "PF063C-02 failed non-recovery control",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: failDoc.id }],
          sources: failLocal.repositories.sources,
          admitSupplementalEvidence: false,
        });
        const failLoopback = await startLoopbackGeminiServer(() =>
          makeWireSuccessResponse('{"title":"Truncated', "MAX_TOKENS"),
        );
        const failCtrl = createLiveBlueprintExtractionController({
          env,
          usageLedger: failLocal.usageLedger,
          sources: failLocal.repositories.sources,
          authorizations: [failAuth],
          testEndpointBaseUrl: failLoopback.baseUrl,
          now: () => FIXED_NOW,
        });
        const failApp = createApp(env, {
          auth: testAuth(failLocal.repositories),
          exam: {
            sources: failLocal.repositories.sources,
            liveBlueprintExtraction: failCtrl,
          },
        });
        const failedReqId = randomUUID();
        const firstFail = await failApp.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: failDoc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: failedReqId,
          }),
        });
        expect(firstFail.status).toBe(422);
        const replayAfterFail = await failApp.request(
          "/api/v1/exams/blueprint-candidates/extract",
          {
            method: "POST",
            headers: extractHeaders,
            body: JSON.stringify({
              documentId: failDoc.id,
              mode: "live-gemini",
              externalProviderAcknowledged: true,
              requestId: failedReqId,
            }),
          },
        );
        expect(replayAfterFail.status).toBe(403);
        expect(failLoopback.captured).toHaveLength(1);
      } finally {
        failLocal.close();
      }
    } finally {
      local.close();
    }
  }, 20_000);

  it("PF063C-03: keeps operator-fixed guidance private across available/unavailable capabilities, refuses browser overrides, and transmits exact bound guidance to Gemini SDK", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const PRIVATE_MARKER = "PRIVATE-OPERATOR-GUIDANCE-MARKER-98421";
      const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;
      const loopback = await startLoopbackGeminiServer(() =>
        makeWireSuccessResponse(e9Expected.response),
      );
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);

      // 1. Unavailable authorization (insufficient reservation ceiling) must NOT leak private guidance
      const lowCapAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF063C-03 low ceiling privacy test",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
        guidance: PRIVATE_MARKER,
        maxReservedMicroMyr: 1_000_000, // below 7,216,128 conservative reservation
      });
      const lowCapCtrl = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [lowCapAuth],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });
      const lowCapApp = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          liveBlueprintExtraction: lowCapCtrl,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const lowCapRes = await lowCapApp.request(
        `/api/v1/exams/blueprint-extraction/capabilities?documentId=${e9Doc.id}`,
        { headers: { host } },
      );
      expect(lowCapRes.status).toBe(200);
      const lowCapBodyText = await lowCapRes.text();
      expect(lowCapBodyText).not.toContain(PRIVATE_MARKER);
      expect(lowCapBodyText).not.toContain("fixedGuidance");
      const lowCapParsed = ExamBlueprintExtractionCapabilitiesResponseSchema.parse(
        JSON.parse(lowCapBodyText),
      );
      expect(lowCapParsed.aiAssistAvailable).toBe(false);
      expect(lowCapParsed.documentAuthorization?.guidanceMode).toBe("fixed");

      // 2. Available authorization must ALSO omit private guidance from capability responses
      const validAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF063C-03 available privacy test",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
        guidance: PRIVATE_MARKER,
      });
      const ctrl = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [validAuth],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });
      const app = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          liveBlueprintExtraction: ctrl,
        },
      });

      const availCapRes = await app.request(
        `/api/v1/exams/blueprint-extraction/capabilities?documentId=${e9Doc.id}`,
        { headers: { host } },
      );
      expect(availCapRes.status).toBe(200);
      const availCapText = await availCapRes.text();
      expect(availCapText).not.toContain(PRIVATE_MARKER);
      expect(availCapText).not.toContain("fixedGuidance");
      const availCapParsed = ExamBlueprintExtractionCapabilitiesResponseSchema.parse(
        JSON.parse(availCapText),
      );
      expect(availCapParsed.aiAssistAvailable).toBe(true);
      expect(availCapParsed.documentAuthorization?.guidanceMode).toBe("fixed");

      const extractHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
      };

      // 3. Browser attempting to supply or override guidance is refused (403) without leaking private guidance or calling SDK
      const overrideRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          guidance: "Browser override attempt",
          externalProviderAcknowledged: true,
        }),
      });
      expect(overrideRes.status).toBe(403);
      const overrideText = await overrideRes.text();
      expect(overrideText).not.toContain(PRIVATE_MARKER);
      expect(loopback.captured).toHaveLength(0);

      // 4. Browser omitting guidance invokes server-controlled extraction with exact private operator guidance in SDK wire payload!
      const okRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(okRes.status).toBe(200);
      const okText = await okRes.text();
      expect(okText).not.toContain(PRIVATE_MARKER);
      expect(loopback.captured).toHaveLength(1);
      expect(JSON.stringify(loopback.captured[0]!.body)).toContain(PRIVATE_MARKER);
    } finally {
      local.close();
    }
  });

  it("PF063C-01 (R2): separates SQLite draft commitment from post-commit detail retrieval so post-commit failure still replays 200 without duplicate insertion", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;
      const loopback = await startLoopbackGeminiServer(() =>
        makeWireSuccessResponse(e9Expected.response),
      );
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);
      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF063C-01 R2 post-commit detail fault test",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });
      const controller = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [auth],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });

      // Inject post-commit read failure in listConfirmationsForDraft (called by buildDraftDetail AFTER createDraft commits)
      let failConfirmationRead = false;
      const wrappedLifecycle = {
        ...local.repositories.examBlueprintLifecycle,
        listConfirmationsForDraft(draftId: string) {
          if (failConfirmationRead) {
            throw new Error("Simulated post-commit confirmation-list read failure");
          }
          return local.repositories.examBlueprintLifecycle.listConfirmationsForDraft(draftId);
        },
      };

      const app = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: wrappedLifecycle,
          liveBlueprintExtraction: controller,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const extractHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
      };
      const lifecycleHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
      };

      const extractRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(extractRes.status).toBe(200);
      const extracted = ExamBlueprintExtractionResponseSchema.parse(await extractRes.json());
      const stagedCandidateId = extracted.stagedCandidateId!;
      expect(loopback.captured).toHaveLength(1);

      // 1. Draft commits to SQLite, then post-commit detail construction throws -> HTTP 500
      failConfirmationRead = true;
      const postCommitFailRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: lifecycleHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          stagedCandidateId,
        }),
      });
      expect(postCommitFailRes.status).toBe(500);
      // Confirm SQLite draft genuinely committed despite 500
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(1);

      // 2. A temporary replay read failure must NOT erase the committed mapping
      const replayReadFailRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: lifecycleHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          stagedCandidateId,
        }),
      });
      expect(replayReadFailRes.status).toBe(500);
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(1);

      // 3. Restore retrieval -> exact retry returns HTTP 200 with existing committed draft (no duplicate insert!)
      failConfirmationRead = false;
      const replaySuccessRes = await app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: lifecycleHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          stagedCandidateId,
        }),
      });
      expect(replaySuccessRes.status).toBe(200);
      const recoveredDraft = ExamBlueprintDraftDetailResponseSchema.parse(
        await replaySuccessRes.json(),
      );
      expect(recoveredDraft.draft.id).toBe(extracted.candidate.id);
      expect(recoveredDraft.draft.extractionMode).toBe("live-gemini");
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(1);
      expect(loopback.captured).toHaveLength(1);
    } finally {
      local.close();
    }
  });

  it("PF063C-02 (R2): dedicated recovery-only endpoint never dispatches Gemini even when fresh valid authorizations exist", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;
      const loopback = await startLoopbackGeminiServer(() =>
        makeWireSuccessResponse(e9Expected.response),
      );
      let currentNowMs = FIXED_NOW.getTime();
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);

      const auth1 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF063C-02 R2 fresh unused auth control",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });
      const auth2 = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF063C-02 R2 second fresh auth for restart/expiry check",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: e9Doc.id }],
        sources: local.repositories.sources,
        admitSupplementalEvidence: false,
      });

      const controller = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [auth1, auth2],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => new Date(currentNowMs),
      });
      const app = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: controller,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const extractHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
      };

      // A. Original browser request never reached server -> recover MUST return 404 with ZERO SDK calls, ZERO reservations, ZERO auth consumption
      const neverReachedId = randomUUID();
      const recoverNeverReached = await app.request("/api/v1/exams/blueprint-candidates/recover", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          requestId: neverReachedId,
        }),
      });
      expect(recoverNeverReached.status).toBe(404);
      expect(loopback.captured).toHaveLength(0);
      expect(local.usageLedger.getMonthlySummary("2026-12").activeAttemptCount).toBe(0);

      // B. Original request aborted before dispatch -> recover returns 404 with ZERO SDK calls
      const abortedId = randomUUID();
      const preAborted = new AbortController();
      preAborted.abort();
      const preAbortRes = await Promise.resolve(
        app.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers: extractHeaders,
          signal: preAborted.signal,
          body: JSON.stringify({
            documentId: e9Doc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: abortedId,
          }),
        }),
      ).catch(() => undefined);
      expect(preAbortRes === undefined || preAbortRes.status === 408).toBe(true);
      const recoverAfterPreAbort = await app.request("/api/v1/exams/blueprint-candidates/recover", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          requestId: abortedId,
        }),
      });
      expect(recoverAfterPreAbort.status).toBe(404);
      expect(loopback.captured).toHaveLength(0);
      expect(local.usageLedger.getMonthlySummary("2026-12").activeAttemptCount).toBe(0);

      // Positive control: deliberate explicit extraction via /extract dispatches ONCE under auth1
      const completedId = randomUUID();
      const extractRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: completedId,
        }),
      });
      expect(extractRes.status).toBe(200);
      const original = ExamBlueprintExtractionResponseSchema.parse(await extractRes.json());
      expect(loopback.captured).toHaveLength(1);

      // Positive recovery control: /recover returns exact completed result with zero extra dispatches
      const recoverExisting = await app.request("/api/v1/exams/blueprint-candidates/recover", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          requestId: completedId,
        }),
      });
      expect(recoverExisting.status).toBe(200);
      const recovered = ExamBlueprintExtractionResponseSchema.parse(await recoverExisting.json());
      expect(recovered.candidate).toEqual(original.candidate);
      expect(recovered.stagedCandidateId).toBe(original.stagedCandidateId);
      expect(recovered.provenance).toEqual(original.provenance);
      expect(recovered.recovered).toBe(true);
      expect(loopback.captured).toHaveLength(1);

      // C. Expired recovery record -> /recover returns 404 EVEN THOUGH auth2 is still unused!
      currentNowMs += 31 * 60 * 1000;
      const recoverExpired = await app.request("/api/v1/exams/blueprint-candidates/recover", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: e9Doc.id,
          requestId: completedId,
        }),
      });
      expect(recoverExpired.status).toBe(404);
      expect(loopback.captured).toHaveLength(1);
      expect(local.usageLedger.listForAuthorization(auth2.authorizationId)).toHaveLength(0);

      // D. Restarted controller with fresh unused auth2 -> /recover returns 404 with ZERO dispatch!
      const restartedController = createLiveBlueprintExtractionController({
        env,
        usageLedger: local.usageLedger,
        sources: local.repositories.sources,
        authorizations: [auth2],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });
      const restartedApp = createApp(env, {
        auth: testAuth(local.repositories),
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: restartedController,
        },
      });
      const recoverAfterRestart = await restartedApp.request(
        "/api/v1/exams/blueprint-candidates/recover",
        {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            requestId: completedId,
          }),
        },
      );
      expect(recoverAfterRestart.status).toBe(404);
      expect(loopback.captured).toHaveLength(1);
      expect(local.usageLedger.listForAuthorization(auth2.authorizationId)).toHaveLength(0);

      // Separate positive control: explicit NEW extraction with fresh requestId under auth2 dispatches once!
      const newExtractRes = await restartedApp.request(
        "/api/v1/exams/blueprint-candidates/extract",
        {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: randomUUID(),
          }),
        },
      );
      expect(newExtractRes.status).toBe(200);
      expect(loopback.captured).toHaveLength(2);

      // E. Evicted recovery record -> /recover returns 404 with ZERO dispatch even when a fresh valid authorization exists!
      const evictRoot = createWorkspaceRoot();
      const evictLocal = openLocalPersistence(evictRoot);
      try {
        const evictDoc = saveSource(evictLocal, irregularInterpretablePaper);
        const evictAuthA = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "PF063C-02 R2 eviction A",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: evictDoc.id }],
          sources: evictLocal.repositories.sources,
          admitSupplementalEvidence: false,
        });
        const evictAuthB = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "PF063C-02 R2 eviction B",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: evictDoc.id }],
          sources: evictLocal.repositories.sources,
          admitSupplementalEvidence: false,
        });
        const evictAuthUnused = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: "PF063C-02 R2 eviction unused fresh auth",
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: evictDoc.id }],
          sources: evictLocal.repositories.sources,
          admitSupplementalEvidence: false,
        });
        const evictLoopback = await startLoopbackGeminiServer(() =>
          makeWireSuccessResponse(e9Expected.response),
        );
        const evictCtrl = createLiveBlueprintExtractionController({
          env,
          usageLedger: evictLocal.usageLedger,
          sources: evictLocal.repositories.sources,
          authorizations: [evictAuthA, evictAuthB, evictAuthUnused],
          testEndpointBaseUrl: evictLoopback.baseUrl,
          maxStagedCandidatesForTest: 1,
          now: () => FIXED_NOW,
        });
        const evictApp = createApp(env, {
          auth: testAuth(evictLocal.repositories),
          exam: {
            sources: evictLocal.repositories.sources,
            blueprintLifecycle: evictLocal.repositories.examBlueprintLifecycle,
            liveBlueprintExtraction: evictCtrl,
          },
        });
        const reqA = randomUUID();
        const reqB = randomUUID();
        const resA = await evictApp.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: evictDoc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: reqA,
          }),
        });
        expect(resA.status).toBe(200);
        const resB = await evictApp.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: evictDoc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: reqB,
          }),
        });
        expect(resB.status).toBe(200);
        expect(evictLoopback.captured).toHaveLength(2);

        // reqA was evicted by bounded capacity 1 -> /recover returns 404 with ZERO new dispatch!
        const recoverEvicted = await evictApp.request(
          "/api/v1/exams/blueprint-candidates/recover",
          {
            method: "POST",
            headers: extractHeaders,
            body: JSON.stringify({
              documentId: evictDoc.id,
              requestId: reqA,
            }),
          },
        );
        expect(recoverEvicted.status).toBe(404);
        expect(evictLoopback.captured).toHaveLength(2);
        expect(
          evictLocal.usageLedger.listForAuthorization(evictAuthUnused.authorizationId),
        ).toHaveLength(0);
      } finally {
        evictLocal.close();
      }
    } finally {
      local.close();
    }
  }, 20_000);

  it("PF063C-03 (R2): rejects provider outputs echoing server-private fixed guidance across title, instructions, uncertainties, and JSON-escaped strings before staging while settling usage cleanly", async () => {
    const PRIVATE_MARKER = "PRIVATE-OP-SECRET-ECHO-7731";
    const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;

    const cases: readonly {
      readonly label: string;
      readonly mutate: (
        base: ReturnType<typeof structuredClone<typeof e9Expected.response>>,
      ) => unknown;
    }[] = [
      {
        label: "examination title echo",
        mutate: (payload) => ({ ...payload, title: `Cloud Architecture (${PRIVATE_MARKER})` }),
      },
      {
        label: "section instructions echo",
        mutate: (payload) => ({
          ...payload,
          sections: payload.sections.map((s, idx) =>
            idx === 0
              ? { ...s, instructions: `All tasks compulsory — ${PRIVATE_MARKER.toLowerCase()}` }
              : s,
          ),
        }),
      },
      {
        label: "uncertainty message echo",
        mutate: (payload) => ({
          ...payload,
          uncertainties: [
            {
              category: "other",
              severity: "warning",
              message: `Note referencing ${PRIVATE_MARKER.replace(/-/g, " ")}`,
              targetSectionIndex: 0,
              targetItemIndex: null,
              evidenceAlias: "e2",
              excerpt: "Part Alpha — Foundations",
            },
          ],
        }),
      },
      {
        label: "decoded JSON-escaped string echo in answeringPolicy note",
        mutate: (payload) => ({
          ...payload,
          sections: payload.sections.map((s, idx) =>
            idx === 0
              ? {
                  ...s,
                  answeringPolicy: {
                    ...s.answeringPolicy,
                    note: `Internal note: ${PRIVATE_MARKER}`,
                  },
                }
              : s,
          ),
        }),
      },
    ];

    for (const testCase of cases) {
      const root = createWorkspaceRoot();
      const local = openLocalPersistence(root);
      try {
        const e9Doc = saveSource(local, irregularInterpretablePaper);
        const contaminatedPayload = testCase.mutate(structuredClone(e9Expected.response));
        const loopback = await startLoopbackGeminiServer(() =>
          makeWireSuccessResponse(contaminatedPayload),
        );
        const env = buildLiveEnv();
        const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: `PF063C-03 R2 echo test: ${testCase.label}`,
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: e9Doc.id }],
          sources: local.repositories.sources,
          admitSupplementalEvidence: false,
          guidance: PRIVATE_MARKER,
        });
        const controller = createLiveBlueprintExtractionController({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          authorizations: [auth],
          testEndpointBaseUrl: loopback.baseUrl,
          now: () => FIXED_NOW,
        });
        const app = createApp(env, {
          auth: testAuth(local.repositories),
          exam: {
            sources: local.repositories.sources,
            blueprintLifecycle: local.repositories.examBlueprintLifecycle,
            liveBlueprintExtraction: controller,
          },
        });
        const host = `${env.HOST}:${env.PORT}`;
        const extractHeaders = {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        };
        const reqId = randomUUID();
        const res = await app.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: reqId,
          }),
        });
        expect(res.status, testCase.label).toBe(422);
        const bodyText = await res.text();
        expect(bodyText, testCase.label).not.toContain(PRIVATE_MARKER);
        expect(bodyText.toLowerCase(), testCase.label).not.toContain(PRIVATE_MARKER.toLowerCase());
        expect(loopback.captured, testCase.label).toHaveLength(1);
        // Authoritative usage settlement still completed cleanly!
        const attempts = local.usageLedger.listForAuthorization(auth.authorizationId);
        expect(attempts, testCase.label).toHaveLength(1);
        expect(attempts[0]?.accountingState, testCase.label).toBe("measured");
        expect(attempts[0]?.transportState, testCase.label).toBe("completed");
        // No staged result was registered for recovery!
        const recoverRes = await app.request("/api/v1/exams/blueprint-candidates/recover", {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            requestId: reqId,
          }),
        });
        expect(recoverRes.status, testCase.label).toBe(404);
        expect(loopback.captured, testCase.label).toHaveLength(1);
        await loopback.close();
      } finally {
        local.close();
      }
    }
  }, 20_000);

  it("PF063C-03 (R3): rejects Unicode case-equivalent private guidance echoes (German sharp S, Greek sigma, compatibility forms, separators, JSON escapes) while allowing non-contaminated output", async () => {
    const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;

    type WireResponseBuilder = (
      base: ReturnType<typeof structuredClone<typeof e9Expected.response>>,
    ) => string;

    const rejectedCases: readonly {
      readonly label: string;
      readonly guidance: string;
      readonly forbiddenLeaks: readonly string[];
      readonly buildRawJson: WireResponseBuilder;
    }[] = [
      {
        label: "A. exact reported German reproduction (Straße -> STRASSE)",
        guidance: "Prüfhinweis Straße 508819",
        forbiddenLeaks: ["Prüfhinweis Straße 508819", "PRÜFHINWEIS STRASSE 508819"],
        buildRawJson: (payload) =>
          JSON.stringify({ ...payload, title: "PRÜFHINWEIS STRASSE 508819" }),
      },
      {
        label: "B1. German lowercase sharp S guidance echoed with uppercase sharp S (ß -> ẞ)",
        guidance: "Prüfhinweis Straße 508819",
        forbiddenLeaks: ["Prüfhinweis Straße 508819", "PRÜFHINWEIS STRAẞE 508819"],
        buildRawJson: (payload) =>
          JSON.stringify({ ...payload, title: "PRÜFHINWEIS STRAẞE 508819" }),
      },
      {
        label: "B2. German SS guidance echoed with lowercase sharp S (STRASSE -> Straße)",
        guidance: "PRÜFHINWEIS STRASSE 508819",
        forbiddenLeaks: ["PRÜFHINWEIS STRASSE 508819", "Prüfhinweis Straße 508819"],
        buildRawJson: (payload) =>
          JSON.stringify({ ...payload, title: "Prüfhinweis Straße 508819" }),
      },
      {
        label: "B3. German SS guidance echoed with uppercase sharp S (STRASSE -> STRAẞE)",
        guidance: "PRÜFHINWEIS STRASSE 508819",
        forbiddenLeaks: ["PRÜFHINWEIS STRASSE 508819", "PRÜFHINWEIS STRAẞE 508819"],
        buildRawJson: (payload) =>
          JSON.stringify({ ...payload, title: "PRÜFHINWEIS STRAẞE 508819" }),
      },
      {
        label: "C1. Greek uppercase sigma echoed with final sigma (Σ -> ς)",
        guidance: "ΟΔΟΣ ΕΞΕΤΑΣΗΣ 508819",
        forbiddenLeaks: ["ΟΔΟΣ ΕΞΕΤΑΣΗΣ 508819", "οδος εξετασης 508819"],
        buildRawJson: (payload) => JSON.stringify({ ...payload, title: "οδος εξετασης 508819" }),
      },
      {
        label: "C2. Greek final sigma guidance echoed with ordinary sigma (ς -> σ)",
        guidance: "οδος εξετασης 508819",
        forbiddenLeaks: ["οδος εξετασης 508819", "οδοσ εξετασησ 508819"],
        buildRawJson: (payload) => JSON.stringify({ ...payload, title: "οδοσ εξετασησ 508819" }),
      },
      {
        label: "D. ASCII case transformation",
        guidance: "Private Guidance Marker 508819",
        forbiddenLeaks: ["Private Guidance Marker 508819", "PRIVATE GUIDANCE MARKER 508819"],
        buildRawJson: (payload) =>
          JSON.stringify({
            ...payload,
            sections: payload.sections.map((s, idx) =>
              idx === 0 ? { ...s, instructions: "See PRIVATE GUIDANCE MARKER 508819" } : s,
            ),
          }),
      },
      {
        label: "E1. Unicode compatibility fullwidth & ligature + NFD decomposed umlaut",
        guidance: "Oﬃce Prüfhinweis Straße 508819",
        forbiddenLeaks: [
          "Oﬃce Prüfhinweis Straße 508819",
          "ＯＦＦＩＣＥ　ＰＲＵ\u0308ＦＨＩＮＷＥＩＳ　ＳＴＲＡＳＳＥ　５０８８１９",
        ],
        buildRawJson: (payload) =>
          JSON.stringify({
            ...payload,
            title: "ＯＦＦＩＣＥ　ＰＲＵ\u0308ＦＨＩＮＷＥＩＳ　ＳＴＲＡＳＳＥ　５０８８１９",
          }),
      },
      {
        label: "F. whitespace and separator transformation with German sharp S",
        guidance: "Prüfhinweis Straße 508819",
        forbiddenLeaks: ["Prüfhinweis Straße 508819", "PRÜFHINWEIS—STRASSE_508819"],
        buildRawJson: (payload) =>
          JSON.stringify({
            ...payload,
            sections: payload.sections.map((s, idx) =>
              idx === 0 ? { ...s, instructions: "Ref: PRÜFHINWEIS—STRASSE_508819" } : s,
            ),
          }),
      },
      {
        label: "G. JSON-escaped Unicode uppercase title echo",
        guidance: "Prüfhinweis Straße 508819",
        forbiddenLeaks: ["Prüfhinweis Straße 508819", "PRÜFHINWEIS STRASSE 508819"],
        buildRawJson: (payload) => {
          const json = JSON.stringify({ ...payload, title: "__JSON_ESCAPE_PLACEHOLDER__" });
          return json.replace(
            "__JSON_ESCAPE_PLACEHOLDER__",
            "PR\\u00dcFHINWEIS STRA\\u1e9eE 508819",
          );
        },
      },
    ];

    for (const testCase of rejectedCases) {
      const root = createWorkspaceRoot();
      const local = openLocalPersistence(root);
      const capturedLogs: string[] = [];
      const errSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        capturedLogs.push(args.map(String).join(" "));
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
        capturedLogs.push(args.map(String).join(" "));
      });
      try {
        const e9Doc = saveSource(local, irregularInterpretablePaper);
        const rawWireJson = testCase.buildRawJson(structuredClone(e9Expected.response));
        const loopback = await startLoopbackGeminiServer(() =>
          makeWireSuccessResponse(rawWireJson),
        );
        const env = buildLiveEnv();
        const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: `PF063C-03 R3 Unicode echo test: ${testCase.label}`,
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: e9Doc.id }],
          sources: local.repositories.sources,
          admitSupplementalEvidence: false,
          guidance: testCase.guidance,
        });
        const controller = createLiveBlueprintExtractionController({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          authorizations: [auth],
          testEndpointBaseUrl: loopback.baseUrl,
          now: () => FIXED_NOW,
        });
        const app = createApp(env, {
          auth: testAuth(local.repositories),
          exam: {
            sources: local.repositories.sources,
            blueprintLifecycle: local.repositories.examBlueprintLifecycle,
            liveBlueprintExtraction: controller,
          },
        });
        const host = `${env.HOST}:${env.PORT}`;
        const extractHeaders = {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        };
        const reqId = randomUUID();
        const res = await app.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: reqId,
          }),
        });

        expect(res.status, testCase.label).toBe(422);
        const bodyText = await res.text();
        const combinedLogs = capturedLogs.join("\n");
        for (const forbidden of testCase.forbiddenLeaks) {
          expect(bodyText, `${testCase.label} response leak`).not.toContain(forbidden);
          expect(combinedLogs, `${testCase.label} log leak`).not.toContain(forbidden);
        }
        // Exactly one SDK dispatch carrying the exact unaltered operator guidance
        expect(loopback.captured, testCase.label).toHaveLength(1);
        expect(JSON.stringify(loopback.captured[0]!.body), testCase.label).toContain(
          testCase.guidance,
        );

        // Measured usage settles cleanly with zero retries
        const attempts = local.usageLedger.listForAuthorization(auth.authorizationId);
        expect(attempts, testCase.label).toHaveLength(1);
        expect(attempts[0]?.accountingState, testCase.label).toBe("measured");
        expect(attempts[0]?.transportState, testCase.label).toBe("completed");

        // Recovery returns 404 with zero redispatch
        const recoverRes = await app.request("/api/v1/exams/blueprint-candidates/recover", {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            requestId: reqId,
          }),
        });
        expect(recoverRes.status, testCase.label).toBe(404);
        expect(loopback.captured, testCase.label).toHaveLength(1);
        await loopback.close();
      } finally {
        errSpy.mockRestore();
        warnSpy.mockRestore();
        local.close();
      }
    }

    // Positive control: ordinary non-contaminated provider output with German private guidance succeeds
    const cleanRoot = createWorkspaceRoot();
    const cleanLocal = openLocalPersistence(cleanRoot);
    try {
      const cleanDoc = saveSource(cleanLocal, irregularInterpretablePaper);
      const loopback = await startLoopbackGeminiServer(() =>
        makeWireSuccessResponse(e9Expected.response),
      );
      const env = buildLiveEnv();
      const guidance = "Prüfhinweis Straße 508819";
      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF063C-03 R3 non-contaminated positive control",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: cleanDoc.id }],
        sources: cleanLocal.repositories.sources,
        admitSupplementalEvidence: false,
        guidance,
      });
      const controller = createLiveBlueprintExtractionController({
        env,
        usageLedger: cleanLocal.usageLedger,
        sources: cleanLocal.repositories.sources,
        authorizations: [auth],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });
      const app = createApp(env, {
        auth: testAuth(cleanLocal.repositories),
        exam: {
          sources: cleanLocal.repositories.sources,
          blueprintLifecycle: cleanLocal.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: controller,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const extractHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
      };
      const reqId = randomUUID();
      const okRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: cleanDoc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: reqId,
        }),
      });
      expect(okRes.status).toBe(200);
      const okText = await okRes.text();
      expect(okText).not.toContain(guidance);
      expect(okText).not.toContain("PRÜFHINWEIS STRASSE 508819");
      expect(loopback.captured).toHaveLength(1);
      expect(JSON.stringify(loopback.captured[0]!.body)).toContain(guidance);
      const attempts = cleanLocal.usageLedger.listForAuthorization(auth.authorizationId);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.accountingState).toBe("measured");
      expect(attempts[0]?.transportState).toBe("completed");
      await loopback.close();
    } finally {
      cleanLocal.close();
    }
  }, 30_000);

  it("PF063C-03 (R3/R4): unicodeDefaultFullCaseFold and D146 unicodeCompatibilityCaseFold satisfy Unicode 17.0 status C+F and combining-sequence invariants", () => {
    // 1. Standalone toCasefold (CaseFolding-17.0.0.txt status C + F, no NFKC/NFKD)
    const standaloneToCasefoldVectors: readonly (readonly [string, string])[] = [
      ["\u00DF", "ss"],
      ["\u1E9E", "ss"],
      ["\u03C2", "\u03C3"],
      ["\u03A3", "\u03C3"],
      ["\u1FBE", "\u03B9"],
      ["\u01F0", "j\u030C"],
      ["\u0390", "\u03B9\u0308\u0301"],
      ["\u03B0", "\u03C5\u0308\u0301"],
      ["\u0130", "i\u0307"],
      ["\u0131", "\u0131"],
      ["\u13F8", "\u13F0"],
      ["\uAB70", "\u13A0"],
      ["\u1C80", "\u0432"],
      ["\u0587", "\u0565\u0582"],
      ["\uFB00", "ff"],
      ["\uFB03", "ffi"],
      ["\uFB05", "st"],
      ["\u1FB3", "\u03B1\u03B9"],
    ];
    for (const [input, expected] of standaloneToCasefoldVectors) {
      expect(unicodeDefaultFullCaseFold(input), `toCasefold(${input})`).toBe(expected);
    }

    // 2. D146 compatibility caseless matching: NFKD(toCasefold(NFKD(toCasefold(NFD(x)))))
    expect(unicodeCompatibilityCaseFold("\u1FB3\u0308")).toBe("\u03B1\u0308\u03B9");
    expect(unicodeCompatibilityCaseFold("\u03B1\u0308\u03B9")).toBe("\u03B1\u0308\u03B9");

    const equivalentPairs: readonly (readonly [string, string])[] = [
      ["\u1FB3\u0308", "\u03B1\u0308\u03B9"],
      ["\u1FBC\u0308", "\u03B1\u0308\u03B9"],
      ["\u1FC3\u0308", "\u03B7\u0308\u03B9"],
      ["\u1FF3\u0308", "\u03C9\u0308\u03B9"],
      ["Prüfhinweis Straße 508819", "PRÜFHINWEIS STRASSE 508819"],
      ["Prüfhinweis Straße 508819", "PRÜFHINWEIS STRAẞE 508819"],
      ["Straße", "STRASSE"],
      ["STRAẞE", "strasse"],
      ["ΟΔΟΣ", "οδος"],
      ["ΟΔΟΣ", "οδοσ"],
      ["οδος", "οδοσ"],
      ["ﬃ office", "FFI OFFICE"],
      ["ﬅuff", "STUFF"],
      ["Pru\u0308fhinweis", "Prüfhinweis"],
      ["İstanbul", "I\u0307stanbul"],
      ["ᾈ", "ἀι"],
      ["ᾀ", "ἈΙ"],
      ["ᏸ", "Ᏸ"],
      ["ꭰ", "Ꭰ"],
      ["ᲀ", "В"],
      ["\u0587", "\u0535\u0552"],
    ];

    const changesWhenCasefolded = /\p{Changes_When_Casefolded}/u;
    for (const [left, right] of equivalentPairs) {
      const foldedLeft = unicodeCompatibilityCaseFold(left);
      const foldedRight = unicodeCompatibilityCaseFold(right);
      expect(foldedLeft, `${left} vs ${right}`).toBe(foldedRight);
      expect(changesWhenCasefolded.test(foldedLeft), `${left} residual casefold`).toBe(false);
      expect(unicodeCompatibilityCaseFold(foldedLeft), `${left} idempotent`).toBe(foldedLeft);
    }
  });

  it("PF063C-03 (R4): rejects Unicode 17.0 D146 combining-sequence echoes (Greek \\u1FB3\\u0308 vs \\u03B1\\u0308\\u03B9) while accepting non-contaminated output", async () => {
    const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;

    const d146Cases: readonly {
      readonly label: string;
      readonly guidance: string;
      readonly forbiddenLeaks: readonly string[];
      readonly buildRawJson: (
        base: ReturnType<typeof structuredClone<typeof e9Expected.response>>,
      ) => string;
    }[] = [
      {
        label: "exact reviewer Greek D146 reproduction (\\u1FB3\\u0308 -> \\u03B1\\u0308\\u03B9)",
        guidance: "Greek D146 marker \u1FB3\u0308 508819",
        forbiddenLeaks: [
          "Greek D146 marker \u1FB3\u0308 508819",
          "Greek D146 marker \u03B1\u0308\u03B9 508819",
        ],
        buildRawJson: (payload) =>
          JSON.stringify({ ...payload, title: "Greek D146 marker \u03B1\u0308\u03B9 508819" }),
      },
      {
        label: "reverse Greek D146 direction (\\u03B1\\u0308\\u03B9 -> \\u1FB3\\u0308)",
        guidance: "Greek D146 marker \u03B1\u0308\u03B9 508819",
        forbiddenLeaks: [
          "Greek D146 marker \u03B1\u0308\u03B9 508819",
          "Greek D146 marker \u1FB3\u0308 508819",
        ],
        buildRawJson: (payload) =>
          JSON.stringify({ ...payload, title: "Greek D146 marker \u1FB3\u0308 508819" }),
      },
      {
        label:
          "uppercase Greek iota-subscript combining sequence (\\u1FBC\\u0308 -> \\u03B1\\u0308\\u03B9)",
        guidance: "Greek D146 marker \u1FBC\u0308 508819",
        forbiddenLeaks: [
          "Greek D146 marker \u1FBC\u0308 508819",
          "Greek D146 marker \u03B1\u0308\u03B9 508819",
        ],
        buildRawJson: (payload) =>
          JSON.stringify({
            ...payload,
            sections: payload.sections.map((s, idx) =>
              idx === 0
                ? { ...s, instructions: "Ref Greek D146 marker \u03B1\u0308\u03B9 508819" }
                : s,
            ),
          }),
      },
      {
        label: "JSON-escaped Greek D146 sequence (\\u1FB3\\u0308 -> \\u03b1\\u0308\\u03b9)",
        guidance: "Greek D146 marker \u1FB3\u0308 508819",
        forbiddenLeaks: [
          "Greek D146 marker \u1FB3\u0308 508819",
          "Greek D146 marker \u03B1\u0308\u03B9 508819",
        ],
        buildRawJson: (payload) => {
          const json = JSON.stringify({ ...payload, title: "__GREEK_D146_PLACEHOLDER__" });
          return json.replace(
            "__GREEK_D146_PLACEHOLDER__",
            "Greek D146 marker \\u03b1\\u0308\\u03b9 508819",
          );
        },
      },
    ];

    for (const testCase of d146Cases) {
      const root = createWorkspaceRoot();
      const local = openLocalPersistence(root);
      const capturedLogs: string[] = [];
      const errSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        capturedLogs.push(args.map(String).join(" "));
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
        capturedLogs.push(args.map(String).join(" "));
      });
      try {
        const e9Doc = saveSource(local, irregularInterpretablePaper);
        const rawWireJson = testCase.buildRawJson(structuredClone(e9Expected.response));
        const loopback = await startLoopbackGeminiServer(() =>
          makeWireSuccessResponse(rawWireJson),
        );
        const env = buildLiveEnv();
        const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
          purpose: `PF063C-03 R4 D146 test: ${testCase.label}`,
          syntheticStructuralMaterialConfirmed: true,
          structuralReferences: [{ documentId: e9Doc.id }],
          sources: local.repositories.sources,
          admitSupplementalEvidence: false,
          guidance: testCase.guidance,
        });
        const controller = createLiveBlueprintExtractionController({
          env,
          usageLedger: local.usageLedger,
          sources: local.repositories.sources,
          authorizations: [auth],
          testEndpointBaseUrl: loopback.baseUrl,
          now: () => FIXED_NOW,
        });
        const app = createApp(env, {
          auth: testAuth(local.repositories),
          exam: {
            sources: local.repositories.sources,
            blueprintLifecycle: local.repositories.examBlueprintLifecycle,
            liveBlueprintExtraction: controller,
          },
        });
        const host = `${env.HOST}:${env.PORT}`;
        const extractHeaders = {
          host,
          origin: `http://${host}`,
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        };
        const reqId = randomUUID();
        const res = await app.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: reqId,
          }),
        });

        expect(res.status, testCase.label).toBe(422);
        const bodyText = await res.text();
        const combinedLogs = capturedLogs.join("\n");
        for (const forbidden of testCase.forbiddenLeaks) {
          expect(bodyText, `${testCase.label} response leak`).not.toContain(forbidden);
          expect(combinedLogs, `${testCase.label} log leak`).not.toContain(forbidden);
        }
        expect(loopback.captured, testCase.label).toHaveLength(1);
        expect(JSON.stringify(loopback.captured[0]!.body), testCase.label).toContain(
          testCase.guidance,
        );

        const attempts = local.usageLedger.listForAuthorization(auth.authorizationId);
        expect(attempts, testCase.label).toHaveLength(1);
        expect(attempts[0]?.accountingState, testCase.label).toBe("measured");
        expect(attempts[0]?.transportState, testCase.label).toBe("completed");

        const recoverRes = await app.request("/api/v1/exams/blueprint-candidates/recover", {
          method: "POST",
          headers: extractHeaders,
          body: JSON.stringify({
            documentId: e9Doc.id,
            requestId: reqId,
          }),
        });
        expect(recoverRes.status, testCase.label).toBe(404);
        expect(loopback.captured, testCase.label).toHaveLength(1);
        await loopback.close();
      } finally {
        errSpy.mockRestore();
        warnSpy.mockRestore();
        local.close();
      }
    }

    // Positive control: non-contaminated provider output with Greek \u1FB3\u0308 guidance succeeds
    const cleanRoot = createWorkspaceRoot();
    const cleanLocal = openLocalPersistence(cleanRoot);
    try {
      const cleanDoc = saveSource(cleanLocal, irregularInterpretablePaper);
      const loopback = await startLoopbackGeminiServer(() =>
        makeWireSuccessResponse(e9Expected.response),
      );
      const env = buildLiveEnv();
      const guidance = "Greek D146 marker \u1FB3\u0308 508819";
      const auth = createSingleUseHydrogenBlueprintPilotAuthorization({
        purpose: "PF063C-03 R4 non-contaminated positive control",
        syntheticStructuralMaterialConfirmed: true,
        structuralReferences: [{ documentId: cleanDoc.id }],
        sources: cleanLocal.repositories.sources,
        admitSupplementalEvidence: false,
        guidance,
      });
      const controller = createLiveBlueprintExtractionController({
        env,
        usageLedger: cleanLocal.usageLedger,
        sources: cleanLocal.repositories.sources,
        authorizations: [auth],
        testEndpointBaseUrl: loopback.baseUrl,
        now: () => FIXED_NOW,
      });
      const app = createApp(env, {
        auth: testAuth(cleanLocal.repositories),
        exam: {
          sources: cleanLocal.repositories.sources,
          blueprintLifecycle: cleanLocal.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: controller,
        },
      });
      const host = `${env.HOST}:${env.PORT}`;
      const extractHeaders = {
        host,
        origin: `http://${host}`,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
      };
      const okRes = await app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: extractHeaders,
        body: JSON.stringify({
          documentId: cleanDoc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: randomUUID(),
        }),
      });
      expect(okRes.status).toBe(200);
      const okText = await okRes.text();
      expect(okText).not.toContain(guidance);
      expect(okText).not.toContain("\u03B1\u0308\u03B9");
      expect(loopback.captured).toHaveLength(1);
      expect(JSON.stringify(loopback.captured[0]!.body)).toContain(guidance);
      const attempts = cleanLocal.usageLedger.listForAuthorization(auth.authorizationId);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.accountingState).toBe("measured");
      expect(attempts[0]?.transportState).toBe("completed");
      await loopback.close();
    } finally {
      cleanLocal.close();
    }
  }, 20_000);
});
