import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as realDelay } from "node:timers/promises";
import {
  ApiErrorResponseSchema,
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintDraftDetailResponseSchema,
  ExamBlueprintExtractionCapabilitiesResponseSchema,
  ExamBlueprintExtractionResponseSchema,
  GenerateExamAssessmentResponseSchema,
  SourceDocumentSchema,
  type SourceDocument,
} from "@paperforge/shared";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  createLiveBlueprintExtractionController,
  loadOperatorBlueprintAuthorizationsFromFile,
  unicodeCompatibilityCaseFold,
  unicodeDefaultFullCaseFold,
  type CreateLiveBlueprintExtractionControllerOptions,
} from "../src/modules/exam/live-blueprint-extraction.js";
import {
  createSingleUseHydrogenBlueprintPilotAuthorization,
  GEMINI_4_HYDROGEN_MODEL_ID,
  GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
  GEMINI_BLUEPRINT_PROMPT_VERSION,
  GEMINI_BLUEPRINT_SCHEMA_VERSION,
} from "../src/services/index.js";
import {
  evaluationCorpus,
  irregularInterpretablePaper,
} from "./helpers/blueprint-ai-evaluation.js";
import { examples, paper } from "./helpers/exam-structural-sources.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";
import { createLoopbackGeminiSuite, type TestStore } from "./helpers/loopback-gemini-suite.js";

const SYNTHETIC_API_KEY = "AIzaSySyntheticPf063cLoopbackOnlyKey0001";
const FIXED_NOW = new Date("2026-12-21T09:00:00.000Z");

const HOST = "127.0.0.1:3000";
const e9Expected = evaluationCorpus.find((f) => f.key === "E9")!;

const {
  createWorkspaceRoot,
  openLocalPersistence,
  openTrackedDatabaseSync,
  closeTrackedDatabaseSync,
  startLoopbackGeminiServer,
  pendingReleases,
  pendingIdleWaiters,
} = createLoopbackGeminiSuite({ rootPrefix: "paperforge-pf063c-api-" });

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

function saveSource(local: TestStore, template: SourceDocument): SourceDocument {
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

function startE9LoopbackServer() {
  return startLoopbackGeminiServer(() => makeWireSuccessResponse(e9Expected.response));
}

function issueAuthorization(
  local: TestStore,
  document: SourceDocument,
  purpose: string,
  overrides: { readonly guidance?: string; readonly maxReservedMicroMyr?: number } = {},
) {
  return createSingleUseHydrogenBlueprintPilotAuthorization({
    purpose,
    syntheticStructuralMaterialConfirmed: true,
    structuralReferences: [{ documentId: document.id }],
    sources: local.repositories.sources,
    admitSupplementalEvidence: false,
    ...overrides,
  });
}

function makeController(
  local: TestStore,
  loopback: { readonly baseUrl: string },
  options: Omit<CreateLiveBlueprintExtractionControllerOptions, "usageLedger" | "sources">,
) {
  return createLiveBlueprintExtractionController({
    usageLedger: local.usageLedger,
    sources: local.repositories.sources,
    testEndpointBaseUrl: loopback.baseUrl,
    now: () => FIXED_NOW,
    ...options,
  });
}

type TestApp = ReturnType<typeof createApp>;
type ExamDependencies = NonNullable<NonNullable<Parameters<typeof createApp>[1]>["exam"]>;

function makeApp(
  env: ReturnType<typeof buildLiveEnv>,
  local: TestStore,
  liveBlueprintExtraction: ReturnType<typeof makeController>,
  examOverrides: Partial<ExamDependencies> = {},
) {
  return createApp(env, {
    auth: testAuth(local.repositories),
    exam: {
      sources: local.repositories.sources,
      blueprintLifecycle: local.repositories.examBlueprintLifecycle,
      liveBlueprintExtraction,
      ...examOverrides,
    },
  });
}

function postExam(
  app: TestApp,
  route: string,
  intent: string,
  body: Record<string, unknown>,
  init: RequestInit = {},
) {
  return app.request(`/api/v1/exams/${route}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: `http://${HOST}`,
      "content-type": "application/json",
      [EXAM_INTENT_HEADER]: intent,
    },
    body: JSON.stringify(body),
    ...init,
  });
}

function extractLive(
  app: TestApp,
  document: SourceDocument,
  extraBody: Record<string, unknown> = {},
  init?: RequestInit,
) {
  return postExam(
    app,
    "blueprint-candidates/extract",
    EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
    {
      documentId: document.id,
      mode: "live-gemini",
      externalProviderAcknowledged: true,
      ...extraBody,
    },
    init,
  );
}

function recoverExtraction(app: TestApp, document: SourceDocument, requestId: string) {
  return postExam(app, "blueprint-candidates/recover", EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE, {
    documentId: document.id,
    requestId,
  });
}

function saveStagedDraft(
  app: TestApp,
  document: SourceDocument,
  stagedCandidateId: string | undefined,
  extraBody: Record<string, unknown> = {},
) {
  return postExam(app, "blueprint-drafts", EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE, {
    documentId: document.id,
    mode: "live-gemini",
    stagedCandidateId,
    ...extraBody,
  });
}

function confirmDraft(app: TestApp, draft: { readonly id: string; readonly revision: number }) {
  return postExam(
    app,
    `blueprint-drafts/${draft.id}/confirm`,
    EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
    { expectedRevision: draft.revision },
  );
}

function requestCapabilities(app: TestApp, document: SourceDocument) {
  return app.request(`/api/v1/exams/blueprint-extraction/capabilities?documentId=${document.id}`, {
    headers: { host: HOST },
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
      const doc = saveSource(local, examples.find((e) => e.key === "S4")!.source);

      // Capabilities report disabled by default, with or without a chosen document
      for (const query of ["", `?documentId=${doc.id}`]) {
        const capRes = await app.request(
          `/api/v1/exams/blueprint-extraction/capabilities${query}`,
          { headers: { host: HOST } },
        );
        expect(capRes.status).toBe(200);
        const cap = ExamBlueprintExtractionCapabilitiesResponseSchema.parse(await capRes.json());
        expect(cap.defaultMode).toBe("offline");
        expect(cap.aiAssistEnabled).toBe(false);
        expect(cap.aiAssistAvailable).toBe(false);
        expect(cap.unavailableCode).toBe("disabled");
      }

      // Default extraction omits mode -> deterministic offline
      const offlineRes = await postExam(
        app,
        "blueprint-candidates/extract",
        EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        { documentId: doc.id },
      );
      expect(offlineRes.status).toBe(200);
      const offlineBody = ExamBlueprintExtractionResponseSchema.parse(await offlineRes.json());
      expect(offlineBody.mode).toBe("offline");
      expect(offlineBody.candidate.sections).toHaveLength(2);

      // Explicit live-gemini request refuses fail-closed with 503 (never falls back to offline)
      const aiRes = await extractLive(app, doc);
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

      const authForE9 = issueAuthorization(local, e9Doc, "PF-06.3C test synthetic E9 only");
      const controller = makeController(local, loopback, { env, authorizations: [authForE9] });
      const app = makeApp(env, local, controller, { assessments: local.repositories.assessments });

      // 1. Browser attempting to smuggle operator attestation / model / budget fields -> 400 strict schema rejection
      const forgedRes = await extractLive(app, unauthorizedDoc, {
        syntheticStructuralMaterialConfirmed: true,
        modelId: "gemini-4-hydrogen",
        maxOutputTokens: 8192,
      });
      expect(forgedRes.status).toBe(400);

      // 2. Missing disclosure acknowledgment -> 400
      const noAckRes = await postExam(
        app,
        "blueprint-candidates/extract",
        EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        { documentId: e9Doc.id, mode: "live-gemini" },
      );
      expect(noAckRes.status).toBe(400);

      // 3. Unauthorized document -> 403
      const unauthRes = await extractLive(app, unauthorizedDoc);
      expect(unauthRes.status).toBe(403);

      // 4. Guidance mismatch against bound authorization -> 403
      const guidanceMismatchRes = await extractLive(app, e9Doc, {
        guidance: "Unexpected custom guidance",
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
      const loopback = await startE9LoopbackServer();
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
      const authForE9 = issueAuthorization(local, e9Doc, "PF-06.3C loopback synthetic E9 test");
      writeFileSync(authFile, JSON.stringify({ authorizations: [authForE9] }), "utf8");

      const controller = makeController(local, loopback, {
        env,
        listAuthorizations: () => loadOperatorBlueprintAuthorizationsFromFile(authFile),
      });
      const app = makeApp(env, local, controller, { assessments: local.repositories.assessments });

      // Capabilities report available for authorized E9 without leaking authorizationId or API key
      const capBeforeRes = await requestCapabilities(app, e9Doc);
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
      const extractRes = await extractLive(app, e9Doc);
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
      const capAfterRes = await requestCapabilities(app, e9Doc);
      const capAfter = ExamBlueprintExtractionCapabilitiesResponseSchema.parse(
        await capAfterRes.json(),
      );
      expect(capAfter.aiAssistAvailable).toBe(false);
      expect(capAfter.unavailableCode).toBe("authorization-already-consumed");

      const secondExtractRes = await extractLive(app, e9Doc);
      expect(secondExtractRes.status).toBe(403);
      expect(loopback.captured).toHaveLength(1);

      // 2. Explicit educator action: save staged AI candidate as working draft with live-gemini provenance
      const saveDraftRes = await saveStagedDraft(app, e9Doc, extracted.stagedCandidateId, {
        title: "SYN202 Practice",
      });
      expect(saveDraftRes.status).toBe(201);
      const draftDetail = ExamBlueprintDraftDetailResponseSchema.parse(await saveDraftRes.json());
      expect(draftDetail.draft.workingDraft.title).toBe("SYN202 Practice");
      expect(draftDetail.draft.extractionMode).toBe("live-gemini");
      expect(draftDetail.eligibility.eligible).toBe(true);
      expect(loopback.captured).toHaveLength(1); // saving staged draft NEVER re-calls Gemini

      // 3. Explicit confirmation persists immutable snapshot, and mock exam generation remains unaffected
      const confirmRes = await confirmDraft(app, draftDetail.draft);
      expect(confirmRes.status).toBe(201);
      const confirmedBody = (await confirmRes.json()) as {
        confirmation: { blueprintId: string };
      };

      const genRes = await postExam(app, "generate", EXAM_GENERATION_INTENT_VALUE, {
        blueprintId: confirmedBody.confirmation.blueprintId,
        instructionalReferences: [{ documentId: lectureDoc.id }],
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
      const authForS7 = issueAuthorization(local, s7Doc, "PF-06.3C S7 ambiguity blocking test");
      const controller = makeController(local, loopback, { env, authorizations: [authForS7] });
      const app = makeApp(env, local, controller);

      const extractRes = await extractLive(app, s7Doc);
      expect(extractRes.status).toBe(200);
      const extracted = ExamBlueprintExtractionResponseSchema.parse(await extractRes.json());
      expect(extracted.candidate.extractionIssues.some((i) => i.severity === "blocking")).toBe(
        true,
      );

      const draftRes = await saveStagedDraft(app, s7Doc, extracted.stagedCandidateId);
      expect(draftRes.status).toBe(201);
      const draftDetail = ExamBlueprintDraftDetailResponseSchema.parse(await draftRes.json());
      expect(draftDetail.draft.extractionMode).toBe("live-gemini");
      expect(draftDetail.eligibility.eligible).toBe(false);
      expect(draftDetail.eligibility.mandatoryBlockingCount).toBeGreaterThanOrEqual(3);

      const confirmRes = await confirmDraft(app, draftDetail.draft);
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
      const auth1 = issueAuthorization(local, e9Doc, "PF-06.3C truncation test");
      const ctrl1 = makeController(local, truncatedServer, { env, authorizations: [auth1] });
      const app1 = makeApp(env, local, ctrl1);

      const truncRes = await extractLive(app1, e9Doc);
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
        return makeWireSuccessResponse(e9Expected.response);
      });
      const auth2 = issueAuthorization(local, e9Doc, "PF-06.3C timeout test");
      const ctrl2 = makeController(local, slowServer, {
        env,
        authorizations: [auth2],
        maxRequestDeadlineMs: 1_500,
        postAbortSettleGraceMs: 150,
      });
      pendingIdleWaiters.push(() => ctrl2.whenIdle());
      const app2 = makeApp(env, local, ctrl2);
      const arrivalWatchdog = new AbortController();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const timeoutPromise = extractLive(app2, e9Doc);
        // Explicitly wait for the loopback request to arrive so the durable transport is active.
        const watchdog = realDelay(5_000, undefined, { signal: arrivalWatchdog.signal }).then(
          () => {
            throw new Error("The loopback request did not arrive and time out as expected.");
          },
        );
        await Promise.race([slowServer.waitForRequest(), watchdog]);

        // While slow transport is still active, competing request is blocked (409) with zero extra provider calls
        const capBusy = ctrl2.getCapabilities(e9Doc.id);
        expect(capBusy.aiAssistAvailable).toBe(false);
        expect(capBusy.unavailableCode).toBe("active-operation");

        const authCompeting = issueAuthorization(local, e9Doc, "PF-06.3C competing op test");
        const ctrlCompeting = makeController(local, slowServer, {
          env,
          authorizations: [authCompeting],
        });
        const competingRes = await extractLive(makeApp(env, local, ctrlCompeting), e9Doc);
        expect(competingRes.status).toBe(409);
        expect(slowServer.captured).toHaveLength(1);

        await vi.advanceTimersByTimeAsync(1_500);
        await vi.advanceTimersByTimeAsync(150);
        const timeoutRes = await Promise.race([timeoutPromise, watchdog]);
        expect(timeoutRes.status).toBe(408);
        expect(slowServer.captured).toHaveLength(1);
      } finally {
        arrivalWatchdog.abort();
        vi.useRealTimers();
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
        const authDrift = issueAuthorization(driftLocal, driftBaseDoc, "PF-06.3C drift test");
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
        const ctrlDrift = makeController(driftLocal, driftServer, {
          env,
          authorizations: [authDrift],
        });
        expect(ctrlDrift.getCapabilities(driftBaseDoc.id).unavailableCode).toBe(
          "source-evidence-changed",
        );
        const driftRes = await extractLive(makeApp(env, driftLocal, ctrlDrift), driftBaseDoc);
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
      const auth3 = issueAuthorization(local, e9Doc, "PF-06.3C low budget test");
      const unusedServer = await startLoopbackGeminiServer(() => makeWireSuccessResponse({}));
      const ctrl3 = makeController(local, unusedServer, {
        env: lowBudgetEnv,
        authorizations: [auth3],
      });
      expect(ctrl3.getCapabilities(e9Doc.id).unavailableCode).toBe("insufficient-budget");
      const budgetRes = await extractLive(makeApp(lowBudgetEnv, local, ctrl3), e9Doc);
      expect(budgetRes.status).toBe(503);
      expect(unusedServer.captured).toHaveLength(0);
    } finally {
      local.close();
    }
  }, 20_000);

  it("PF063C-01: preserves staged candidate across SQLite insert failure, prevents concurrent duplicate saves, and replays committed draft without redispatching Gemini", async () => {
    const root = createWorkspaceRoot();
    const local = openLocalPersistence(root);
    try {
      const loopback = await startE9LoopbackServer();
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);
      const otherDoc = saveSource(
        local,
        paper(["Other Exam", "Section A", "Answer all questions.", "Q1 Explain [10 marks]"]),
      );
      const auth = issueAuthorization(local, e9Doc, "PF063C-01 staged recovery test");
      const controller = makeController(local, loopback, { env, authorizations: [auth] });
      const app = makeApp(env, local, controller);

      // 1. Successfully extract and stage a Gemini candidate
      const extractRes = await extractLive(app, e9Doc);
      expect(extractRes.status).toBe(200);
      const extracted = ExamBlueprintExtractionResponseSchema.parse(await extractRes.json());
      const stagedCandidateId = extracted.stagedCandidateId!;
      expect(loopback.captured).toHaveLength(1);

      // 2. Source substitution with stagedCandidateId is refused without destroying the staged entry
      const wrongSourceRes = await saveStagedDraft(app, otherDoc, stagedCandidateId);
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

      const failedSaveRes = await saveStagedDraft(app, e9Doc, stagedCandidateId);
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
        saveStagedDraft(app, e9Doc, stagedCandidateId),
        saveStagedDraft(app, e9Doc, stagedCandidateId),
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
      const replaySaveRes = await saveStagedDraft(app, e9Doc, stagedCandidateId);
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
      const auth = issueAuthorization(local, e9Doc, "PF063C-02 response loss recovery test");
      const controller = makeController(local, loopback, {
        env,
        authorizations: [auth],
        now: () => new Date(currentNowMs),
      });
      const app = makeApp(env, local, controller);

      const logicalRequestId = randomUUID();

      // 1. Start extraction and verify concurrent identical requestId is rejected (409) with single provider dispatch
      const firstRequestPromise = extractLive(app, e9Doc, { requestId: logicalRequestId });
      // Wait explicitly until provider receives call #1 (event-driven, zero timing race)
      await loopback.waitForRequest(1, 5_000);
      expect(loopback.captured).toHaveLength(1);

      const concurrentRes = await extractLive(app, e9Doc, { requestId: logicalRequestId });
      expect(concurrentRes.status).toBe(409);
      expect(loopback.captured).toHaveLength(1);

      // Release provider -> simulate client dropping the 200 response body
      releaseProvider();
      const droppedRes = await firstRequestPromise;
      expect(droppedRes.status).toBe(200);
      const original = ExamBlueprintExtractionResponseSchema.parse(await droppedRes.json());
      expect(loopback.captured).toHaveLength(1);

      // Capabilities never leak stagedCandidateId or requestId
      const capAfterText = await (await requestCapabilities(app, e9Doc)).text();
      expect(capAfterText).not.toContain(logicalRequestId);
      expect(capAfterText).not.toContain(original.stagedCandidateId!);

      // 2. Replaying exact same logical requestId recovers exact original candidate & stagedCandidateId with zero new Gemini dispatches
      const recoveredRes = await extractLive(app, e9Doc, { requestId: logicalRequestId });
      expect(recoveredRes.status).toBe(200);
      const recovered = ExamBlueprintExtractionResponseSchema.parse(await recoveredRes.json());
      expect(recovered.candidate.presentationProfile?.markNotation).toBe("parentheses-marks");
      expect(recovered.candidate).toEqual(original.candidate);
      expect(recovered.stagedCandidateId).toBe(original.stagedCandidateId);
      expect(recovered.recovered).toBe(true);
      expect(loopback.captured).toHaveLength(1);

      // 3. Reusing logical requestId with different source or different guidance is refused (409)
      const wrongSourceReplay = await extractLive(app, otherDoc, {
        requestId: logicalRequestId,
      });
      expect(wrongSourceReplay.status).toBe(409);

      const wrongGuidanceReplay = await extractLive(app, e9Doc, {
        guidance: "Different guidance",
        requestId: logicalRequestId,
      });
      expect(wrongGuidanceReplay.status).toBe(409);

      // 4. Different fresh requestId cannot bypass consumed authorization (403, zero calls)
      const freshIdRes = await extractLive(app, e9Doc, { requestId: randomUUID() });
      expect(freshIdRes.status).toBe(403);
      expect(loopback.captured).toHaveLength(1);

      // 5. Recovered stagedCandidateId saves as a draft cleanly without calling Gemini
      const saveRecoveredRes = await saveStagedDraft(app, e9Doc, recovered.stagedCandidateId);
      expect(saveRecoveredRes.status).toBe(201);
      expect(loopback.captured).toHaveLength(1);

      // 6. Expiry after TTL (>30 min) returns truthful refusal with zero provider dispatches
      currentNowMs += 31 * 60 * 1000;
      const expiredReplayRes = await extractLive(app, e9Doc, { requestId: logicalRequestId });
      expect([403, 404]).toContain(expiredReplayRes.status);
      expect(loopback.captured).toHaveLength(1);

      // 7. Simulated process restart (fresh controller over same SQLite DB) returns truthful refusal without redispatching Gemini
      holdProvider = false;
      const restartedController = makeController(local, loopback, { env, authorizations: [auth] });
      const restartedApp = makeApp(env, local, restartedController);
      const restartReplayRes = await extractLive(restartedApp, e9Doc, {
        requestId: logicalRequestId,
      });
      expect(restartReplayRes.status).toBe(403);
      expect(loopback.captured).toHaveLength(1);

      // 8. Failed extraction (invalid JSON 422) is NEVER registered as a recoverable result
      const failRoot = createWorkspaceRoot();
      const failLocal = openLocalPersistence(failRoot);
      try {
        const failDoc = saveSource(failLocal, irregularInterpretablePaper);
        const failAuth = issueAuthorization(
          failLocal,
          failDoc,
          "PF063C-02 failed non-recovery control",
        );
        const failLoopback = await startLoopbackGeminiServer(() =>
          makeWireSuccessResponse('{"title":"Truncated', "MAX_TOKENS"),
        );
        const failCtrl = makeController(failLocal, failLoopback, {
          env,
          authorizations: [failAuth],
        });
        const failApp = makeApp(env, failLocal, failCtrl, { blueprintLifecycle: undefined });
        const failedReqId = randomUUID();
        const firstFail = await extractLive(failApp, failDoc, { requestId: failedReqId });
        expect(firstFail.status).toBe(422);
        const replayAfterFail = await extractLive(failApp, failDoc, { requestId: failedReqId });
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
      const loopback = await startE9LoopbackServer();
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);

      // 1. Unavailable authorization (insufficient reservation ceiling) must NOT leak private guidance
      const lowCapAuth = issueAuthorization(local, e9Doc, "PF063C-03 low ceiling privacy test", {
        guidance: PRIVATE_MARKER,
        maxReservedMicroMyr: 1_000_000, // below 7,216,128 conservative reservation
      });
      const lowCapCtrl = makeController(local, loopback, { env, authorizations: [lowCapAuth] });
      const lowCapApp = makeApp(env, local, lowCapCtrl, { blueprintLifecycle: undefined });
      const lowCapRes = await requestCapabilities(lowCapApp, e9Doc);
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
      const validAuth = issueAuthorization(local, e9Doc, "PF063C-03 available privacy test", {
        guidance: PRIVATE_MARKER,
      });
      const ctrl = makeController(local, loopback, { env, authorizations: [validAuth] });
      const app = makeApp(env, local, ctrl, { blueprintLifecycle: undefined });

      const availCapRes = await requestCapabilities(app, e9Doc);
      expect(availCapRes.status).toBe(200);
      const availCapText = await availCapRes.text();
      expect(availCapText).not.toContain(PRIVATE_MARKER);
      expect(availCapText).not.toContain("fixedGuidance");
      const availCapParsed = ExamBlueprintExtractionCapabilitiesResponseSchema.parse(
        JSON.parse(availCapText),
      );
      expect(availCapParsed.aiAssistAvailable).toBe(true);
      expect(availCapParsed.documentAuthorization?.guidanceMode).toBe("fixed");

      // 3. Browser attempting to supply or override guidance is refused (403) without leaking private guidance or calling SDK
      const overrideRes = await extractLive(app, e9Doc, { guidance: "Browser override attempt" });
      expect(overrideRes.status).toBe(403);
      const overrideText = await overrideRes.text();
      expect(overrideText).not.toContain(PRIVATE_MARKER);
      expect(loopback.captured).toHaveLength(0);

      // 4. Browser omitting guidance invokes server-controlled extraction with exact private operator guidance in SDK wire payload!
      const okRes = await extractLive(app, e9Doc);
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
      const loopback = await startE9LoopbackServer();
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);
      const auth = issueAuthorization(local, e9Doc, "PF063C-01 R2 post-commit detail fault test");
      const controller = makeController(local, loopback, { env, authorizations: [auth] });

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

      const app = makeApp(env, local, controller, { blueprintLifecycle: wrappedLifecycle });

      const extractRes = await extractLive(app, e9Doc);
      expect(extractRes.status).toBe(200);
      const extracted = ExamBlueprintExtractionResponseSchema.parse(await extractRes.json());
      const stagedCandidateId = extracted.stagedCandidateId!;
      expect(loopback.captured).toHaveLength(1);

      // 1. Draft commits to SQLite, then post-commit detail construction throws -> HTTP 500
      failConfirmationRead = true;
      const postCommitFailRes = await saveStagedDraft(app, e9Doc, stagedCandidateId);
      expect(postCommitFailRes.status).toBe(500);
      // Confirm SQLite draft genuinely committed despite 500
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(1);

      // 2. A temporary replay read failure must NOT erase the committed mapping
      const replayReadFailRes = await saveStagedDraft(app, e9Doc, stagedCandidateId);
      expect(replayReadFailRes.status).toBe(500);
      expect(local.repositories.examBlueprintLifecycle.listDrafts(10)).toHaveLength(1);

      // 3. Restore retrieval -> exact retry returns HTTP 200 with existing committed draft (no duplicate insert!)
      failConfirmationRead = false;
      const replaySuccessRes = await saveStagedDraft(app, e9Doc, stagedCandidateId);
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
      const loopback = await startE9LoopbackServer();
      let currentNowMs = FIXED_NOW.getTime();
      const env = buildLiveEnv();
      const e9Doc = saveSource(local, irregularInterpretablePaper);

      const auth1 = issueAuthorization(local, e9Doc, "PF063C-02 R2 fresh unused auth control");
      const auth2 = issueAuthorization(
        local,
        e9Doc,
        "PF063C-02 R2 second fresh auth for restart/expiry check",
      );

      const controller = makeController(local, loopback, {
        env,
        authorizations: [auth1, auth2],
        now: () => new Date(currentNowMs),
      });
      const app = makeApp(env, local, controller);

      // A. Original browser request never reached server -> recover MUST return 404 with ZERO SDK calls, ZERO reservations, ZERO auth consumption
      const neverReachedId = randomUUID();
      const recoverNeverReached = await recoverExtraction(app, e9Doc, neverReachedId);
      expect(recoverNeverReached.status).toBe(404);
      expect(loopback.captured).toHaveLength(0);
      expect(local.usageLedger.getMonthlySummary("2026-12").activeAttemptCount).toBe(0);

      // B. Original request aborted before dispatch -> recover returns 404 with ZERO SDK calls
      const abortedId = randomUUID();
      const preAborted = new AbortController();
      preAborted.abort();
      const preAbortRes = await Promise.resolve(
        extractLive(app, e9Doc, { requestId: abortedId }, { signal: preAborted.signal }),
      ).catch(() => undefined);
      expect(preAbortRes === undefined || preAbortRes.status === 408).toBe(true);
      const recoverAfterPreAbort = await recoverExtraction(app, e9Doc, abortedId);
      expect(recoverAfterPreAbort.status).toBe(404);
      expect(loopback.captured).toHaveLength(0);
      expect(local.usageLedger.getMonthlySummary("2026-12").activeAttemptCount).toBe(0);

      // Positive control: deliberate explicit extraction via /extract dispatches ONCE under auth1
      const completedId = randomUUID();
      const extractRes = await extractLive(app, e9Doc, { requestId: completedId });
      expect(extractRes.status).toBe(200);
      const original = ExamBlueprintExtractionResponseSchema.parse(await extractRes.json());
      expect(loopback.captured).toHaveLength(1);

      // Positive recovery control: /recover returns exact completed result with zero extra dispatches
      const recoverExisting = await recoverExtraction(app, e9Doc, completedId);
      expect(recoverExisting.status).toBe(200);
      const recovered = ExamBlueprintExtractionResponseSchema.parse(await recoverExisting.json());
      expect(recovered.candidate).toEqual(original.candidate);
      expect(recovered.stagedCandidateId).toBe(original.stagedCandidateId);
      expect(recovered.provenance).toEqual(original.provenance);
      expect(recovered.recovered).toBe(true);
      expect(loopback.captured).toHaveLength(1);

      // C. Expired recovery record -> /recover returns 404 EVEN THOUGH auth2 is still unused!
      currentNowMs += 31 * 60 * 1000;
      const recoverExpired = await recoverExtraction(app, e9Doc, completedId);
      expect(recoverExpired.status).toBe(404);
      expect(loopback.captured).toHaveLength(1);
      expect(local.usageLedger.listForAuthorization(auth2.authorizationId)).toHaveLength(0);

      // D. Restarted controller with fresh unused auth2 -> /recover returns 404 with ZERO dispatch!
      const restartedController = makeController(local, loopback, { env, authorizations: [auth2] });
      const restartedApp = makeApp(env, local, restartedController);
      const recoverAfterRestart = await recoverExtraction(restartedApp, e9Doc, completedId);
      expect(recoverAfterRestart.status).toBe(404);
      expect(loopback.captured).toHaveLength(1);
      expect(local.usageLedger.listForAuthorization(auth2.authorizationId)).toHaveLength(0);

      // Separate positive control: explicit NEW extraction with fresh requestId under auth2 dispatches once!
      const newExtractRes = await extractLive(restartedApp, e9Doc, { requestId: randomUUID() });
      expect(newExtractRes.status).toBe(200);
      expect(loopback.captured).toHaveLength(2);

      // E. Evicted recovery record -> /recover returns 404 with ZERO dispatch even when a fresh valid authorization exists!
      const evictRoot = createWorkspaceRoot();
      const evictLocal = openLocalPersistence(evictRoot);
      try {
        const evictDoc = saveSource(evictLocal, irregularInterpretablePaper);
        const evictAuthA = issueAuthorization(evictLocal, evictDoc, "PF063C-02 R2 eviction A");
        const evictAuthB = issueAuthorization(evictLocal, evictDoc, "PF063C-02 R2 eviction B");
        const evictAuthUnused = issueAuthorization(
          evictLocal,
          evictDoc,
          "PF063C-02 R2 eviction unused fresh auth",
        );
        const evictLoopback = await startE9LoopbackServer();
        const evictCtrl = makeController(evictLocal, evictLoopback, {
          env,
          authorizations: [evictAuthA, evictAuthB, evictAuthUnused],
          maxStagedCandidatesForTest: 1,
        });
        const evictApp = makeApp(env, evictLocal, evictCtrl);
        const reqA = randomUUID();
        const reqB = randomUUID();
        const resA = await extractLive(evictApp, evictDoc, { requestId: reqA });
        expect(resA.status).toBe(200);
        const resB = await extractLive(evictApp, evictDoc, { requestId: reqB });
        expect(resB.status).toBe(200);
        expect(evictLoopback.captured).toHaveLength(2);

        // reqA was evicted by bounded capacity 1 -> /recover returns 404 with ZERO new dispatch!
        const recoverEvicted = await recoverExtraction(evictApp, evictDoc, reqA);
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
        const auth = issueAuthorization(local, e9Doc, `PF063C-03 R2 echo test: ${testCase.label}`, {
          guidance: PRIVATE_MARKER,
        });
        const controller = makeController(local, loopback, { env, authorizations: [auth] });
        const app = makeApp(env, local, controller);
        const reqId = randomUUID();
        const res = await extractLive(app, e9Doc, { requestId: reqId });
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
        const recoverRes = await recoverExtraction(app, e9Doc, reqId);
        expect(recoverRes.status, testCase.label).toBe(404);
        expect(loopback.captured, testCase.label).toHaveLength(1);
        await loopback.close();
      } finally {
        local.close();
      }
    }
  }, 20_000);

  it("PF063C-03 (R3): rejects Unicode case-equivalent private guidance echoes (German sharp S, Greek sigma, compatibility forms, separators, JSON escapes) while allowing non-contaminated output", async () => {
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

    const local = openLocalPersistence(createWorkspaceRoot());
    let wirePayload: unknown;
    const loopback = await startLoopbackGeminiServer(() => makeWireSuccessResponse(wirePayload));
    const env = buildLiveEnv();
    const capturedLogs: string[] = [];
    const errSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      capturedLogs.push(args.map(String).join(" "));
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      capturedLogs.push(args.map(String).join(" "));
    });
    try {
      for (const testCase of rejectedCases) {
        capturedLogs.length = 0;
        const requestStart = loopback.captured.length;
        const e9Doc = saveSource(local, irregularInterpretablePaper);
        wirePayload = testCase.buildRawJson(structuredClone(e9Expected.response));
        const auth = issueAuthorization(
          local,
          e9Doc,
          `PF063C-03 R3 Unicode echo test: ${testCase.label}`,
          { guidance: testCase.guidance },
        );
        const controller = makeController(local, loopback, { env, authorizations: [auth] });
        const app = makeApp(env, local, controller);
        const reqId = randomUUID();
        const res = await extractLive(app, e9Doc, { requestId: reqId });

        expect(res.status, testCase.label).toBe(422);
        const bodyText = await res.text();
        const combinedLogs = capturedLogs.join("\n");
        for (const forbidden of testCase.forbiddenLeaks) {
          expect(bodyText, `${testCase.label} response leak`).not.toContain(forbidden);
          expect(combinedLogs, `${testCase.label} log leak`).not.toContain(forbidden);
        }
        // Exactly one SDK dispatch carrying the exact unaltered operator guidance
        expect(loopback.captured.slice(requestStart), testCase.label).toHaveLength(1);
        expect(JSON.stringify(loopback.captured[requestStart]!.body), testCase.label).toContain(
          testCase.guidance,
        );

        // Measured usage settles cleanly with zero retries
        const attempts = local.usageLedger.listForAuthorization(auth.authorizationId);
        expect(attempts, testCase.label).toHaveLength(1);
        expect(attempts[0]?.accountingState, testCase.label).toBe("measured");
        expect(attempts[0]?.transportState, testCase.label).toBe("completed");

        // Recovery returns 404 with zero redispatch
        const recoverRes = await recoverExtraction(app, e9Doc, reqId);
        expect(recoverRes.status, testCase.label).toBe(404);
        expect(loopback.captured.slice(requestStart), testCase.label).toHaveLength(1);
        await controller.whenIdle();
      }
      errSpy.mockRestore();
      warnSpy.mockRestore();

      // Positive control: non-contaminated output succeeds with the same private guidance.
      const requestStart = loopback.captured.length;
      const cleanDoc = saveSource(local, irregularInterpretablePaper);
      wirePayload = e9Expected.response;
      const guidance = "Prüfhinweis Straße 508819";
      const auth = issueAuthorization(
        local,
        cleanDoc,
        "PF063C-03 R3 non-contaminated positive control",
        { guidance },
      );
      const controller = makeController(local, loopback, { env, authorizations: [auth] });
      const app = makeApp(env, local, controller);
      const okRes = await extractLive(app, cleanDoc, { requestId: randomUUID() });
      expect(okRes.status).toBe(200);
      const okText = await okRes.text();
      expect(okText).not.toContain(guidance);
      expect(okText).not.toContain("PRÜFHINWEIS STRASSE 508819");
      expect(loopback.captured.slice(requestStart)).toHaveLength(1);
      expect(JSON.stringify(loopback.captured[requestStart]!.body)).toContain(guidance);
      const attempts = local.usageLedger.listForAuthorization(auth.authorizationId);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.accountingState).toBe("measured");
      expect(attempts[0]?.transportState).toBe("completed");
      await controller.whenIdle();
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
      await loopback.close();
      local.close();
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
        const auth = issueAuthorization(local, e9Doc, `PF063C-03 R4 D146 test: ${testCase.label}`, {
          guidance: testCase.guidance,
        });
        const controller = makeController(local, loopback, { env, authorizations: [auth] });
        const app = makeApp(env, local, controller);
        const reqId = randomUUID();
        const res = await extractLive(app, e9Doc, { requestId: reqId });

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

        const recoverRes = await recoverExtraction(app, e9Doc, reqId);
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
      const loopback = await startE9LoopbackServer();
      const env = buildLiveEnv();
      const guidance = "Greek D146 marker \u1FB3\u0308 508819";
      const auth = issueAuthorization(
        cleanLocal,
        cleanDoc,
        "PF063C-03 R4 non-contaminated positive control",
        { guidance },
      );
      const controller = makeController(cleanLocal, loopback, { env, authorizations: [auth] });
      const app = makeApp(env, cleanLocal, controller);
      const okRes = await extractLive(app, cleanDoc, { requestId: randomUUID() });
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
