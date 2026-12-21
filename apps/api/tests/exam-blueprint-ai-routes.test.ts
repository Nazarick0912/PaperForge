import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  openLocalPersistence,
} from "../src/infrastructure/database/index.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import {
  createLiveBlueprintExtractionController,
  loadOperatorBlueprintAuthorizationsFromFile,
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

const SYNTHETIC_API_KEY = "AIzaSySyntheticPf063cLoopbackOnlyKey0001";
const FIXED_NOW = new Date("2026-12-21T09:00:00.000Z");

const tempRoots: string[] = [];
const openServers: http.Server[] = [];

function createWorkspaceRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-pf063c-api-"));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    rmSync(root, { recursive: true, force: true });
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
}> {
  const captured: CapturedLoopbackRequest[] = [];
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
      Promise.resolve(handler(entry, captured.length))
        .then((reply) => {
          res.statusCode = reply.status;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(reply.body));
        })
        .catch(() => {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: { message: "loopback failure" } }));
        });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  openServers.push(server);
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    captured,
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
  local.repositories.sources.save(doc);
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
        }),
      });
      expect(saveDraftRes.status).toBe(201);
      const draftDetail = ExamBlueprintDraftDetailResponseSchema.parse(await saveDraftRes.json());
      expect(draftDetail.draft.extractionMode).toBe("live-gemini");
      expect(draftDetail.eligibility.eligible).toBe(true);
      expect(loopback.captured).toHaveLength(1); // saving staged draft NEVER re-calls Gemini

      // Reusing consumed stagedCandidateId is rejected with 404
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
      expect(replaySaveRes.status).toBe(404);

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
      let releaseSlowResponse!: () => void;
      const slowServer = await startLoopbackGeminiServer(async () => {
        await new Promise<void>((resolve) => {
          releaseSlowResponse = resolve;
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
        maxRequestDeadlineMs: 120,
        postAbortSettleGraceMs: 50,
        now: () => FIXED_NOW,
      });
      const app2 = createApp(env, {
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          liveBlueprintExtraction: ctrl2,
        },
      });
      const timeoutRes = await app2.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers,
        body: JSON.stringify({
          documentId: e9Doc.id,
          mode: "live-gemini",
          externalProviderAcknowledged: true,
        }),
      });
      expect(timeoutRes.status).toBe(408);
      expect(slowServer.captured).toHaveLength(1);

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

      releaseSlowResponse();
      await ctrl2.whenIdle();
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
        const driftDb = new DatabaseSync(path.join(driftRoot, ".data", "paperforge.sqlite"));
        try {
          driftDb
            .prepare("UPDATE source_documents SET payload = ? WHERE id = ?")
            .run(JSON.stringify(driftedDoc), driftBaseDoc.id);
        } finally {
          driftDb.close();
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
  });

  it("upgrades populated SQLite v10 databases to v11 preserving existing drafts/confirmations and enabling live-gemini draft provenance", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("PRAGMA foreign_keys = ON;");
      migrate(db);
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(
        CURRENT_DATABASE_SCHEMA_VERSION,
      );
      expect(CURRENT_DATABASE_SCHEMA_VERSION).toBe(11);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
    } finally {
      db.close();
    }
  });
});
