import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { FinishReason, GoogleGenAI } from "@google/genai";
import { serve } from "@hono/node-server";
import {
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamGenerationCapabilitiesResponseSchema,
  GenerateExamAssessmentResponseSchema,
  GeneratedExamAssessmentListResponseSchema,
  checkExamBlueprintConformity,
} from "@paperforge/shared";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { chromium } from "playwright-core";
import { createApp } from "../dist/app.js";
import { parseEnv } from "../dist/config/env.js";
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  openLocalPersistence,
} from "../dist/infrastructure/database/index.js";
import { runAsOwner } from "../dist/infrastructure/database/ownership.js";
import { createIngestionRuntime } from "../dist/ingestion-runtime.js";
import { sessionCookie } from "../dist/middleware/auth.js";
import { createLiveBlueprintExtractionController } from "../dist/modules/exam/live-blueprint-extraction.js";
import { createLiveExamGenerationController } from "../dist/modules/exam/live-exam-generation.js";
import { browserPath } from "../dist/modules/editor/pdf.js";
import { createAuthService, seedAccounts } from "../dist/services/auth.js";
import {
  GEMINI_4_HYDROGEN_MODEL_ID,
  VisionExecutionCoordinator,
  createSingleUseHydrogenBlueprintPilotAuthorization,
  createSingleUseHydrogenExamPilotAuthorization,
} from "../dist/services/index.js";
import { buildSyntheticPdf, pdfTextOp } from "../tests/helpers/synthetic-pdf.ts";
import { verifierAdminEnv } from "./verifier-auth.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(scriptDir, "..");
const repoRoot = realpathSync(path.resolve(apiRoot, "../.."));
const webDistDir = path.join(repoRoot, "apps/web/dist");

for (const required of [
  path.join(apiRoot, "dist/app.js"),
  path.join(apiRoot, "dist/ingestion-runtime.js"),
  path.join(apiRoot, "dist/modules/exam/live-exam-generation.js"),
  path.join(apiRoot, "dist/modules/exam/live-blueprint-extraction.js"),
  path.join(apiRoot, "dist/infrastructure/database/index.js"),
  path.join(webDistDir, "index.html"),
]) {
  if (!existsSync(required)) {
    throw new Error(`Compiled artifact missing (${required}). Run "pnpm build" first.`);
  }
}

const HOST = "127.0.0.1";
const SYNTHETIC_API_KEY = "AIzaSySyntheticPf064c4CompiledE2eKey0001";
const FIXED_NOW = new Date("2026-12-22T09:30:00.000Z");

async function freePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, HOST, resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function makeWireEnvelope(payload, usageOverrides = {}) {
  return {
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
      promptTokenCount: 1_500,
      cachedContentTokenCount: 0,
      candidatesTokenCount: 500,
      thoughtsTokenCount: 200,
      totalTokenCount: 2_200,
      promptTokensDetails: [{ modality: "TEXT", tokenCount: 1_500 }],
      candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 500 }],
      ...usageOverrides,
    },
  };
}

function makeTwoLeafExamPayload(tag) {
  return {
    leaves: [
      {
        slot: "q1",
        question: `Explain how round-robin CPU scheduling allocates quanta (${tag}).`,
        modelAnswer:
          "Round-robin cycles through the ready queue giving each process a fixed time quantum.",
        markingGuidance: "Award 7.5 marks for explaining time quantum cycling and preemption.",
        criteria: [
          { description: "Explains fixed time quantum allocation", marksHundredths: 450 },
          { description: "Explains cyclic ready-queue preemption", marksHundredths: 300 },
        ],
        citations: ["e1"],
      },
      {
        slot: "q2",
        question: `Compare demand paging with Belady's anomaly in virtual memory (${tag}).`,
        modelAnswer:
          "Demand paging loads pages on page fault; Belady's anomaly shows FIFO can incur more faults with more frames.",
        markingGuidance: "Award 12.5 marks for contrasting demand paging and FIFO anomaly.",
        criteria: [],
        citations: ["e1"],
      },
    ],
  };
}

function makeBlueprintWirePayload(promptText) {
  const jsonStart = promptText.indexOf("{");
  const jsonEnd = promptText.lastIndexOf("}");
  const parsedPrompt =
    jsonStart >= 0 && jsonEnd > jsonStart
      ? JSON.parse(promptText.slice(jsonStart, jsonEnd + 1))
      : {};
  const entries = Array.isArray(parsedPrompt.evidenceEntries) ? parsedPrompt.evidenceEntries : [];
  const findAlias = (needle) =>
    entries.find((e) => typeof e.text === "string" && e.text.includes(needle))?.alias ?? "e1";
  const secAlias = findAlias("SECTION A");
  const ansAlias = findAlias("Answer all questions");
  const q1Alias = findAlias("Q1.");
  const q2Alias = findAlias("Q2.");
  const allAliases = [...new Set([secAlias, ansAlias, q1Alias, q2Alias])];
  return {
    title: "Gemini Extracted Systems Examination",
    sections: [
      {
        title: "SECTION A",
        instructions: "Answer all questions.",
        answeringPolicy: {
          mode: "all",
          requiredCount: null,
          offeredCount: null,
          note: null,
          evidenceAlias: ansAlias,
          excerpt: "Answer all questions",
        },
        statedTotals: [],
        evidenceAliases: allAliases,
        items: [
          {
            kind: "question",
            printedLabel: "Q1",
            marksText: "7.5",
            statedTotals: [],
            evidenceAliases: [q1Alias],
            labelEvidenceAlias: q1Alias,
            labelExcerpt: "Q1",
            children: [],
          },
          {
            kind: "question",
            printedLabel: "Q2",
            marksText: "12.5",
            statedTotals: [],
            evidenceAliases: [q2Alias],
            labelEvidenceAlias: q2Alias,
            labelExcerpt: "Q2",
            children: [],
          },
        ],
      },
    ],
    statedTotals: [],
    uncertainties: [],
  };
}

async function readPdfTextAndVerifyA4(pdfBuffer, label) {
  assert.equal(pdfBuffer.toString("ascii", 0, 5), "%PDF-", `${label}: missing %PDF- header`);
  const task = getDocument({ data: new Uint8Array(pdfBuffer), useSystemFonts: true });
  try {
    const pdf = await task.promise;
    assert.ok(pdf.numPages >= 1, `${label}: expected >= 1 page`);
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i += 1) {
      const page = await pdf.getPage(i);
      const [, , width, height] = page.view;
      assert.ok(
        Math.abs(width - 595) < 1 && Math.abs(height - 842) < 1,
        `${label} page ${i} not A4 (${width}x${height})`,
      );
      const text = (await page.getTextContent()).items.map((item) => item.str).join(" ");
      pages.push(text);
    }
    return {
      numPages: pdf.numPages,
      bytes: pdfBuffer.length,
      text: pages.join(" ").replace(/\s+/g, " "),
    };
  } finally {
    await task.destroy();
  }
}

function verifySchemaVersion(databasePath) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const version = database.prepare("PRAGMA user_version").get().user_version;
    assert.equal(version, CURRENT_DATABASE_SCHEMA_VERSION, "Expected current SQLite schema");
    return version;
  } finally {
    database.close();
  }
}

const tempRoot = mkdtempSync(path.join(tmpdir(), "paperforge-verify-live-exam-e2e-"));
const dataDir = ".data/verify-live-exam-e2e";
const databasePath = path.join(tempRoot, dataDir, "paperforge.sqlite");
let persistence;
let loopbackServer;
let appServer;
let browser;
let liveExamController;
let liveBlueprintController;
let ingestionRuntimeRef;
let failure;

try {
  // 1. Start synthetic Gemini SDK loopback server (127.0.0.1 only, zero real Gemini requests)
  const loopbackRequests = [];
  let nextExamResponseKind = "valid-offline-bp";
  let releaseLateResponse = null;

  loopbackServer = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const parsedBody = rawBody.length > 0 ? JSON.parse(rawBody) : {};
      const entry = { method: req.method ?? "", url: req.url ?? "", body: parsedBody };
      loopbackRequests.push(entry);

      const schemaProps = parsedBody?.generationConfig?.responseJsonSchema?.properties ?? {};
      const isBlueprintPrompt = "sections" in schemaProps && !("leaves" in schemaProps);

      if (isBlueprintPrompt) {
        const promptText =
          parsedBody?.contents?.[0]?.parts?.find((p) => typeof p.text === "string")?.text ?? "";
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(makeWireEnvelope(makeBlueprintWirePayload(promptText))));
        return;
      }

      if (nextExamResponseKind === "invalid-json") {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(makeWireEnvelope("NOT_JSON {{{")));
        return;
      }

      if (nextExamResponseKind === "late-hung") {
        const gate = new Promise((resolve) => {
          releaseLateResponse = resolve;
        });
        void gate.then(() => {
          if (res.writableEnded || res.destroyed) return;
          res.statusCode = 200;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(makeWireEnvelope(makeTwoLeafExamPayload("late-settled"))));
        });
        return;
      }

      const tag = nextExamResponseKind;
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(makeWireEnvelope(makeTwoLeafExamPayload(tag))));
    });
  });

  await new Promise((resolve, reject) => {
    loopbackServer.once("error", reject);
    loopbackServer.listen(0, HOST, () => resolve());
  });
  const loopbackBaseUrl = `http://${HOST}:${loopbackServer.address().port}`;

  // 2. Open disposable SQLite persistence under os.tmpdir()
  persistence = openLocalPersistence(tempRoot, dataDir);
  verifySchemaVersion(databasePath);
  const port = await freePort();
  const origin = `http://${HOST}:${port}`;
  const env = parseEnv({
    NODE_ENV: "production",
    HOST,
    PORT: String(port),
    DATA_DIR: dataDir,
    AI_PROVIDER: "gemini",
    PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
    PAPERFORGE_EXAM_GEMINI_MODEL: GEMINI_4_HYDROGEN_MODEL_ID,
    PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "true",
    PAPERFORGE_BLUEPRINT_GEMINI_MODEL: GEMINI_4_HYDROGEN_MODEL_ID,
    GEMINI_API_KEY: SYNTHETIC_API_KEY,
    PAPERFORGE_AI_USD_TO_MYR: "4.50",
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "30000000",
    PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
    PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR: "8000000",
    ...verifierAdminEnv,
  });
  const ownerId = await seedAccounts(env, persistence.repositories);
  assert.ok(ownerId, "Expected a disposable verifier account");
  const asVerifier = (fn) => runAsOwner(ownerId, fn);
  const auth = createAuthService(persistence.repositories);

  const sharedCoordinator = new VisionExecutionCoordinator();
  const examAuthorizations = [];
  const blueprintAuthorizations = [];

  liveBlueprintController = createLiveBlueprintExtractionController({
    env,
    usageLedger: persistence.usageLedger,
    sources: persistence.repositories.sources,
    listAuthorizations: () => blueprintAuthorizations,
    testEndpointBaseUrl: loopbackBaseUrl,
    coordinator: sharedCoordinator,
    now: () => FIXED_NOW,
  });

  liveExamController = createLiveExamGenerationController({
    env,
    usageLedger: persistence.usageLedger,
    sources: persistence.repositories.sources,
    blueprintLifecycle: persistence.repositories.examBlueprintLifecycle,
    assessments: persistence.repositories.assessments,
    listAuthorizations: () => examAuthorizations,
    testEndpointBaseUrl: loopbackBaseUrl,
    coordinator: sharedCoordinator,
    now: () => FIXED_NOW,
  });

  const ingestionRuntime = createIngestionRuntime({
    local: persistence,
    env,
  });
  ingestionRuntimeRef = ingestionRuntime;

  const app = createApp(env, {
    auth,
    accounts: persistence.repositories,
    frontendDistDir: webDistDir,
    ingestion: ingestionRuntime.routeDependencies,
    exam: {
      sources: persistence.repositories.sources,
      blueprintLifecycle: persistence.repositories.examBlueprintLifecycle,
      assessments: persistence.repositories.assessments,
      liveBlueprintExtraction: liveBlueprintController,
      liveExamGeneration: liveExamController,
    },
    assessments: {
      repository: persistence.repositories.assessments,
      privateDir: path.resolve(tempRoot, dataDir),
    },
  });

  let pdfResponseBytes;
  appServer = serve({
    fetch: async (request) => {
      const response = await app.fetch(request);
      // Chromium can omit the body of attachment responses from Playwright's network events.
      if (
        request.method === "POST" &&
        new URL(request.url).pathname.endsWith("/export/pdf") &&
        response.ok
      ) {
        pdfResponseBytes = Buffer.from(await response.clone().arrayBuffer());
      }
      return response;
    },
    hostname: HOST,
    port,
  });
  await new Promise((resolve) => appServer.once("listening", resolve));
  assert.equal((await fetch(`${origin}/api/v1/sources`)).status, 401);

  // Build synthetic past-paper PDF and instructional notes PDF on disk in tempRoot
  const pastPaperPdfPath = path.join(tempRoot, "synthetic-os-past-paper-2025.pdf");
  const notesPdfPath = path.join(tempRoot, "synthetic-os-lecture-notes.pdf");
  const pastPaperBytes = buildSyntheticPdf([
    {
      operations: [
        pdfTextOp("OPERATING SYSTEMS FINAL EXAMINATION", 72, 770, 14),
        pdfTextOp("SECTION A", 72, 740, 14),
        pdfTextOp("Answer all questions.", 72, 715, 12),
        pdfTextOp("Q1. Explain CPU scheduling policies. (7.5 marks)", 72, 680, 12),
        pdfTextOp("Q2. Analyze virtual memory page replacement. (12.5 marks)", 72, 650, 12),
      ],
    },
  ]);
  const notesBytes = buildSyntheticPdf([
    {
      operations: [
        pdfTextOp(
          "Round-robin CPU scheduling assigns a fixed time quantum in a circular ready queue.",
          72,
          720,
          12,
        ),
        pdfTextOp(
          "Demand paging loads pages on fault and Belady's anomaly occurs under FIFO replacement.",
          72,
          690,
          12,
        ),
      ],
    },
  ]);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(pastPaperPdfPath, pastPaperBytes);
  writeFileSync(notesPdfPath, notesBytes);

  // 3. Launch real headless Chrome against the compiled integrated PaperForge app
  browser = await chromium.launch({
    executablePath: browserPath(),
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const context = await browser.newContext({ acceptDownloads: true });
  const login = await context.request.post(`${origin}/api/v1/auth/login`, {
    headers: { origin },
    data: {
      email: verifierAdminEnv.PAPERFORGE_ADMIN_EMAIL,
      password: verifierAdminEnv.PAPERFORGE_ADMIN_PASSWORD,
    },
  });
  assert.equal(login.status(), 200, "The compiled verifier must sign in");
  const session = (await context.cookies(origin)).find((cookie) => cookie.name === sessionCookie);
  assert.ok(session?.value, "Login must issue a session cookie");
  const sessionHeaders = { host: `${HOST}:${port}`, cookie: `${sessionCookie}=${session.value}` };
  const page = await context.newPage();
  const browserErrors = [];
  const apiErrorResponses = [];
  page.on("pageerror", (err) => browserErrors.push(err.message));
  page.on("response", async (res) => {
    if (res.url().includes("/api/") && res.status() >= 400) {
      apiErrorResponses.push({
        url: res.url(),
        status: res.status(),
        body: await res.text().catch(() => ""),
      });
    }
  });

  // Import the past paper and instructional notes through the Sources workspace.
  const uploadPdfViaUi = async (filePath, expectedName) => {
    await page.goto(`${origin}/sources`);
    await page.getByRole("button", { name: "Upload document", exact: true }).click();
    const uploadDialog = page.getByRole("dialog", { name: "Upload documents" });
    await uploadDialog.getByLabel("Documents").setInputFiles(filePath);
    await uploadDialog.getByRole("button", { name: "Upload", exact: true }).click();
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const res = await fetch(`${origin}/api/v1/sources`, {
        headers: sessionHeaders,
      });
      assert.equal(res.status, 200, "Authenticated source polling must succeed");
      const body = await res.json();
      if (body.sources.some((source) => source.fileName === expectedName)) {
        return;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Timed out waiting for uploaded source ${expectedName} to persist.`);
  };
  await uploadPdfViaUi(pastPaperPdfPath, "synthetic-os-past-paper-2025.pdf");
  await uploadPdfViaUi(notesPdfPath, "synthetic-os-lecture-notes.pdf");

  const sourcesListRes = await fetch(`${origin}/api/v1/sources`, {
    headers: sessionHeaders,
  });
  assert.equal(sourcesListRes.status, 200);
  const persistedSources = (await sourcesListRes.json()).sources;
  const pastPaperDoc = persistedSources.find(
    (s) => s.fileName === "synthetic-os-past-paper-2025.pdf",
  );
  const notesDoc = persistedSources.find((s) => s.fileName === "synthetic-os-lecture-notes.pdf");
  assert.ok(pastPaperDoc, "Past paper PDF must be persisted in SQLite");
  assert.ok(
    notesDoc,
    `Instructional notes PDF must be persisted in SQLite (got: ${JSON.stringify(persistedSources)})`,
  );

  const composerUrl = `${origin}/exams/new?source=${notesDoc.id}`;
  await page.goto(composerUrl);
  await page.getByLabel("Past paper for structure (optional)").selectOption(pastPaperDoc.id);
  await page.getByLabel("Title", { exact: true }).fill("Operating Systems Final Examination");
  await page.getByRole("button", { name: "Extract structure" }).click();
  const offlineDialog = page.getByRole("dialog", { name: "Use offline extraction?" });
  await offlineDialog.getByRole("button", { name: "Extract offline" }).click();
  await page.getByRole("heading", { name: "Review exam plan" }).waitFor();
  await page.getByRole("button", { name: "Confirm plan" }).click();
  await page.getByRole("heading", { name: "Confirmed plan" }).waitFor();

  const confirmedList = asVerifier(() =>
    persistence.repositories.examBlueprintLifecycle.listConfirmations(),
  );
  assert.equal(confirmedList.length, 1, "Expected 1 confirmed offline-extracted blueprint");
  const offlineConfirmed = persistence.repositories.examBlueprintLifecycle.getConfirmation(
    confirmedList[0].blueprintId,
  );
  assert.ok(offlineConfirmed, "Confirmed blueprint snapshot must exist");

  const generateBtn = page.getByRole("button", { name: "Generate 2 questions", exact: true });
  const consentDialog = page.getByRole("dialog", { name: "Use AI assistance?" });
  const openConfirmedPlan = async () => {
    await page.goto(composerUrl);
    await page.getByLabel("Resume a saved plan").selectOption(offlineConfirmed.draftId);
    await page.getByRole("heading", { name: "Confirmed plan" }).waitFor();
  };
  const nextGenerationResponse = () =>
    page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().endsWith("/api/v1/exams/generate"),
      { timeout: 20_000 },
    );

  const unauthorizedCaps = await fetch(
    `${origin}/api/v1/exams/generation/capabilities?blueprintId=${offlineConfirmed.blueprintId}&ref=${notesDoc.id}`,
    { headers: sessionHeaders },
  );
  assert.equal(unauthorizedCaps.status, 200);
  assert.equal(
    ExamGenerationCapabilitiesResponseSchema.parse(await unauthorizedCaps.json()).unavailableCode,
    "authorization-unavailable",
  );
  const [mockResponse] = await Promise.all([nextGenerationResponse(), generateBtn.click()]);
  assert.equal(mockResponse.status(), 201);
  const mock = GenerateExamAssessmentResponseSchema.parse(await mockResponse.json());
  await page.waitForURL(`${origin}/exams/${mock.assessment.id}`);
  assert.equal(loopbackRequests.length, 0, "Mock generation must dispatch 0 Gemini requests");
  const mockExams = asVerifier(() =>
    persistence.repositories.assessments.listExamsWithProvenance(),
  );
  assert.equal(mockExams.length, 1);
  assert.equal(mockExams[0].provenance?.generationMode, "mock");

  // Issue server-side single-use synthetic authorization for this confirmed blueprint + notes
  const offlineBpAuth = createSingleUseHydrogenExamPilotAuthorization({
    purpose: "pf-06.4c.4-compiled-e2e-offline-bp",
    syntheticInstructionalMaterialConfirmed: true,
    blueprint: offlineConfirmed.blueprint,
    instructionalReferences: [{ documentId: notesDoc.id }],
    sources: persistence.repositories.sources,
  });
  examAuthorizations.push(offlineBpAuth);

  // Step 7 & 8: Generate validated canonical examination through guarded SDK loopback path
  await openConfirmedPlan();
  await generateBtn.click();
  await consentDialog.getByText(/This may incur charges/).waitFor();
  assert.equal(loopbackRequests.length, 0, "Live generation must wait for consent");
  nextExamResponseKind = "offline-bp-live";
  const [liveGenResponse] = await Promise.all([
    nextGenerationResponse(),
    consentDialog.getByRole("button", { name: "Allow and continue" }).click(),
  ]);
  if (liveGenResponse.status() !== 201) {
    throw new Error(
      `Live generate returned HTTP ${liveGenResponse.status()}: ${await liveGenResponse.text()} (blueprint leaves: ${JSON.stringify(offlineConfirmed.blueprint.sections)})`,
    );
  }
  const liveGenerated = GenerateExamAssessmentResponseSchema.parse(await liveGenResponse.json());
  await page.waitForURL(`${origin}/exams/${liveGenerated.assessment.id}`);

  assert.equal(loopbackRequests.length, 1, "Expected exactly 1 loopback Gemini request");
  assert.ok(
    loopbackRequests[0].url.includes(
      `/v1beta/models/${GEMINI_4_HYDROGEN_MODEL_ID}:generateContent`,
    ),
  );

  // Step 9: Verify atomic SQLite assessment, live provenance, and measured accounting
  const liveRecord = asVerifier(() =>
    persistence.repositories.assessments.getExamWithProvenance(liveGenerated.assessment.id),
  );
  assert.ok(liveRecord, "Live Gemini assessment & provenance must be atomically persisted");
  assert.equal(liveRecord.provenance?.generationMode, "live-gemini");
  assert.equal(liveRecord.assessment.blueprintId, offlineConfirmed.blueprintId);
  assert.ok(
    liveRecord.assessment.sourceReferences.some(
      (reference) => reference.documentId === notesDoc.id,
    ),
    "The generated exam must cite the selected instructional source",
  );
  assert.deepEqual(
    checkExamBlueprintConformity(liveRecord.assessment, offlineConfirmed.blueprint),
    { conforms: true, issues: [] },
  );
  const liveAttemptRows = persistence.usageLedger.listForAuthorization(
    offlineBpAuth.authorizationId,
  );
  assert.equal(liveAttemptRows.length, 1);
  assert.equal(liveAttemptRows[0].accountingState, "measured");
  assert.equal(liveAttemptRows[0].transportState, "completed");
  assert.ok(liveAttemptRows[0].measuredMicroMyr > 0);

  // Step 10, 11, 12: Edit, save and reload the generated exam in Exam Studio.
  const titleInput = page.getByLabel("Document title");
  await titleInput.waitFor({ timeout: 15_000 });
  const editedTitle = "Operating Systems Live Final — Educator Verified Edit";
  await titleInput.fill(editedTitle);

  const firstPromptInput = page.getByRole("textbox", { name: "Question 1", exact: true });
  await firstPromptInput.waitFor();
  assert.match(await firstPromptInput.innerText(), /Explain how round-robin CPU scheduling/i);
  await page.getByRole("checkbox", { name: "Marking scheme" }).check();
  await page.getByText(/Award 7\.5 marks for explaining time quantum cycling/i).waitFor();
  const editedPrompt = "Explain round-robin CPU scheduling quanta and context-switch trade-offs.";
  await firstPromptInput.fill(editedPrompt);

  await page.getByRole("button", { name: /^Save$/i }).click();
  await page.getByText(/^Saved$/i).waitFor({ timeout: 15_000 });

  // Reload browser and confirm persisted edits survived reload with immutable live-gemini provenance
  await page.reload({ waitUntil: "networkidle" });
  await titleInput.waitFor({ timeout: 15_000 });
  assert.equal(await titleInput.inputValue(), editedTitle);
  assert.equal(await firstPromptInput.innerText(), editedPrompt);
  const reloadedProv = persistence.repositories.assessments.getExamWithProvenance(
    liveRecord.assessment.id,
  );
  assert.equal(reloadedProv?.provenance?.generationMode, "live-gemini");
  assert.equal(loopbackRequests.length, 1, "Module 3 edit/save/reload must send 0 Gemini calls");

  // Step 13 & 14: Export Question Paper and Marking Scheme PDFs from Exam Studio,
  // explicitly distinguishing and verifying BOTH:
  //   (a) HTTP export response (200, application/pdf, valid A4 PDF bytes & text)
  //   (b) Actual browser download completion (zero cancellation, byte-for-byte match)
  async function verifyPdfExportAndDownload(format, label) {
    pdfResponseBytes = undefined;
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Export", exact: true });
    await dialog.getByRole("radio", { name: format }).check();
    const [exportResponse, download] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === "POST" &&
          res.url().endsWith(`/api/v1/assessments/${liveRecord.assessment.id}/export/pdf`),
        { timeout: 20_000 },
      ),
      page.waitForEvent("download", { timeout: 20_000 }),
      dialog.getByRole("button", { name: "Download", exact: true }).click(),
    ]);

    assert.equal(
      exportResponse.status(),
      200,
      `${label}: expected HTTP 200 from PDF export endpoint, got ${exportResponse.status()}`,
    );
    const contentType = exportResponse.headers()["content-type"] ?? "";
    assert.ok(
      contentType.toLowerCase().includes("application/pdf"),
      `${label}: expected application/pdf response content-type, got "${contentType}"`,
    );
    const httpPdfBytes = pdfResponseBytes;
    assert.ok(httpPdfBytes, `${label}: expected captured HTTP PDF bytes`);
    const httpPdfResult = await readPdfTextAndVerifyA4(httpPdfBytes, `${label} (HTTP response)`);

    const downloadFailure = await download.failure();
    assert.equal(
      downloadFailure,
      null,
      `${label}: HTTP PDF export succeeded (${httpPdfBytes.byteLength} bytes, valid A4 PDF), but browser download did not complete: ${downloadFailure}`,
    );
    const downloadPath = await download.path();
    assert.ok(
      downloadPath,
      `${label}: HTTP PDF export succeeded (${httpPdfBytes.byteLength} bytes, valid A4 PDF), but browser download produced no local file path`,
    );
    const downloadedBytes = readFileSync(downloadPath);
    assert.equal(
      Buffer.compare(downloadedBytes, httpPdfBytes),
      0,
      `${label}: downloaded PDF bytes (${downloadedBytes.byteLength}) did not match HTTP export response (${httpPdfBytes.byteLength})`,
    );
    const downloadPdfResult = await readPdfTextAndVerifyA4(
      downloadedBytes,
      `${label} (browser download)`,
    );

    return {
      httpExport: {
        status: exportResponse.status(),
        contentType,
        bytes: httpPdfResult.bytes,
        pages: httpPdfResult.numPages,
      },
      browserDownload: {
        completed: true,
        suggestedFilename: download.suggestedFilename(),
        bytes: downloadPdfResult.bytes,
        pages: downloadPdfResult.numPages,
        matchesHttpBytes: true,
      },
      text: downloadPdfResult.text,
    };
  }

  const qpResult = await verifyPdfExportAndDownload(
    "Question paper PDF",
    "Live Exam Question Paper",
  );
  assert.ok(qpResult.text.includes(editedTitle), "QP PDF must contain edited title");
  assert.ok(qpResult.text.includes(editedPrompt), "QP PDF must contain edited question prompt");
  assert.ok(qpResult.text.includes("20"), "QP PDF must show 20 total marks");
  assert.equal(
    qpResult.text.includes("Award 7.5 marks for explaining time quantum cycling"),
    false,
    "QP PDF must NOT leak marking guidance",
  );

  const msResult = await verifyPdfExportAndDownload(
    "Marking scheme PDF",
    "Live Exam Marking Scheme",
  );
  assert.ok(msResult.text.includes(editedTitle), "MS PDF must contain edited title");
  assert.ok(msResult.text.includes(editedPrompt), "MS PDF must contain edited question prompt");
  assert.ok(
    msResult.text.includes("Round-robin cycles through the ready queue"),
    "MS PDF must contain model answer",
  );
  assert.ok(
    msResult.text.includes("Award 7.5 marks for explaining time quantum cycling"),
    "MS PDF must contain marking guidance",
  );
  assert.equal(loopbackRequests.length, 1, "Module 3 PDF exports must send 0 Gemini calls");

  // Part A-2: Exercise Gemini-extracted confirmed blueprint -> live Gemini exam generation
  const bpAuth = createSingleUseHydrogenBlueprintPilotAuthorization({
    purpose: "pf-06.4c.4-compiled-e2e-gemini-bp",
    syntheticStructuralMaterialConfirmed: true,
    structuralReferences: [{ documentId: pastPaperDoc.id }],
    sources: persistence.repositories.sources,
    admitSupplementalEvidence: false,
  });
  blueprintAuthorizations.push(bpAuth);

  const headersBlueprint = {
    ...sessionHeaders,
    origin,
    "content-type": "application/json",
    [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  };
  const headersLifecycle = {
    ...sessionHeaders,
    origin,
    "content-type": "application/json",
    [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  };
  const headersGen = {
    ...sessionHeaders,
    origin,
    "content-type": "application/json",
    [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
  };

  const bpExtractRes = await fetch(`${origin}/api/v1/exams/blueprint-candidates/extract`, {
    method: "POST",
    headers: headersBlueprint,
    body: JSON.stringify({
      documentId: pastPaperDoc.id,
      mode: "live-gemini",
      externalProviderAcknowledged: true,
      requestId: randomUUID(),
    }),
  });
  if (bpExtractRes.status !== 200) {
    assert.fail(
      `Gemini blueprint extract failed (${bpExtractRes.status}): ${await bpExtractRes.text()}`,
    );
  }
  const bpExtractBody = await bpExtractRes.json();
  assert.equal(bpExtractBody.mode, "live-gemini");
  assert.ok(bpExtractBody.stagedCandidateId);
  assert.equal(loopbackRequests.length, 2);

  const createGeminiDraftRes = await fetch(`${origin}/api/v1/exams/blueprint-drafts`, {
    method: "POST",
    headers: headersLifecycle,
    body: JSON.stringify({
      documentId: pastPaperDoc.id,
      mode: "live-gemini",
      stagedCandidateId: bpExtractBody.stagedCandidateId,
      title: "Gemini Extracted Systems Examination",
    }),
  });
  assert.equal(createGeminiDraftRes.status, 201);
  const geminiDraftBody = await createGeminiDraftRes.json();
  assert.equal(geminiDraftBody.draft.extractionMode, "live-gemini");

  const confirmGeminiDraftRes = await fetch(
    `${origin}/api/v1/exams/blueprint-drafts/${geminiDraftBody.draft.id}/confirm`,
    {
      method: "POST",
      headers: headersLifecycle,
      body: JSON.stringify({ expectedRevision: geminiDraftBody.draft.revision }),
    },
  );
  assert.equal(confirmGeminiDraftRes.status, 201);
  const geminiConfirmed = (await confirmGeminiDraftRes.json()).confirmation;

  const geminiBpExamAuth = createSingleUseHydrogenExamPilotAuthorization({
    purpose: "pf-06.4c.4-compiled-e2e-gemini-bp-exam",
    syntheticInstructionalMaterialConfirmed: true,
    blueprint: geminiConfirmed.blueprint,
    instructionalReferences: [{ documentId: notesDoc.id }],
    sources: persistence.repositories.sources,
  });
  examAuthorizations.push(geminiBpExamAuth);

  nextExamResponseKind = "gemini-bp-live";
  const geminiBpExamRes = await fetch(`${origin}/api/v1/exams/generate`, {
    method: "POST",
    headers: headersGen,
    body: JSON.stringify({
      blueprintId: geminiConfirmed.blueprintId,
      instructionalReferences: [{ documentId: notesDoc.id }],
      mode: "live-gemini",
      externalProviderAcknowledged: true,
      requestId: randomUUID(),
    }),
  });
  assert.equal(geminiBpExamRes.status, 201);
  const geminiBpExamBody = GenerateExamAssessmentResponseSchema.parse(await geminiBpExamRes.json());
  assert.equal(geminiBpExamBody.summary.generationProvenance, "live-gemini");
  assert.equal(loopbackRequests.length, 3);

  // Part B: Integrated Failure, Recovery & 3-Way Provenance Verification (Section 4)
  // B1. Invalid provider output in real browser -> preserves selection, 0 assessments added, auth consumed
  const invalidOutputAuth = createSingleUseHydrogenExamPilotAuthorization({
    purpose: "pf-06.4c.4-compiled-e2e-invalid-output",
    syntheticInstructionalMaterialConfirmed: true,
    blueprint: offlineConfirmed.blueprint,
    instructionalReferences: [{ documentId: notesDoc.id }],
    sources: persistence.repositories.sources,
  });
  examAuthorizations.push(invalidOutputAuth);

  await openConfirmedPlan();
  await generateBtn.click();
  await consentDialog.getByText(/This may incur charges/).waitFor();

  const examCountBeforeInvalid = persistence.repositories.assessments.listExams().length;
  nextExamResponseKind = "invalid-json";
  const [invalidResponse] = await Promise.all([
    nextGenerationResponse(),
    consentDialog.getByRole("button", { name: "Allow and continue" }).click(),
  ]);
  assert.equal(invalidResponse.status(), 422);
  await page
    .getByText(/Gemini returned an invalid or non-conformant examination response/i)
    .waitFor({ timeout: 15_000 });
  await page
    .getByRole("button", {
      name: `Remove ${notesDoc.title || notesDoc.fileName}`,
      includeHidden: true,
    })
    .waitFor({ state: "attached" });
  assert.equal(
    persistence.repositories.assessments.listExams().length,
    examCountBeforeInvalid,
    "Invalid output must persist 0 assessments",
  );
  assert.equal(loopbackRequests.length, 4);

  // B2. Persist a legacy unprovenanced exam directly and verify 3-way provenance in real browser
  const legacyId = randomUUID();
  const legacyExam = {
    ...mockExams[0].assessment,
    id: legacyId,
    title: "[Deterministic mock] Legacy Unprovenanced Examination",
    sourceReferences: [],
    sections: mockExams[0].assessment.sections.map((section) => ({
      ...section,
      blueprintSectionId: undefined,
      items: section.items.map((item) => ({
        ...item,
        blueprintSlotId: undefined,
        sourceReferences: [],
      })),
    })),
  };
  delete legacyExam.blueprintId;
  asVerifier(() => persistence.repositories.assessments.save(legacyExam));

  const directoryResponse = await fetch(`${origin}/api/v1/exams/assessments`, {
    headers: sessionHeaders,
  });
  assert.equal(directoryResponse.status, 200);
  const { assessments } = GeneratedExamAssessmentListResponseSchema.parse(
    await directoryResponse.json(),
  );
  const expectedProvenance = [
    [mock.assessment.id, "mock"],
    [liveGenerated.assessment.id, "live-gemini"],
    [geminiBpExamBody.assessment.id, "live-gemini"],
    [legacyId, "unknown"],
  ];
  assert.equal(assessments.length, expectedProvenance.length);
  for (const [id, provenance] of expectedProvenance) {
    const assessment = assessments.find((item) => item.assessmentId === id);
    assert.equal(assessment?.generationProvenance, provenance, `Exam ${id} provenance`);
  }
  await page.goto(`${origin}/exams`);
  for (const assessment of assessments) {
    await page
      .getByRole("link", { name: assessment.title, exact: true })
      .and(page.locator(`[href="/exams/${assessment.assessmentId}"]`))
      .waitFor();
  }

  // B3. Disabled, unauthorized, insufficient-budget, lost-response + transient read failure recovery,
  //     missing recovery (404), and cancellation/late settlement against compiled controller
  const disabledApp = createApp(parseEnv({ NODE_ENV: "production", HOST, PORT: String(port) }), {
    auth,
    exam: {
      sources: persistence.repositories.sources,
      blueprintLifecycle: persistence.repositories.examBlueprintLifecycle,
      assessments: persistence.repositories.assessments,
    },
  });
  const disabledCap = ExamGenerationCapabilitiesResponseSchema.parse(
    await (
      await disabledApp.request(
        `/api/v1/exams/generation/capabilities?blueprintId=${offlineConfirmed.blueprintId}&ref=${notesDoc.id}`,
        { headers: sessionHeaders },
      )
    ).json(),
  );
  assert.equal(disabledCap.unavailableCode, "disabled");
  const disabledGenRes = await disabledApp.request("/api/v1/exams/generate", {
    method: "POST",
    headers: headersGen,
    body: JSON.stringify({
      blueprintId: offlineConfirmed.blueprintId,
      instructionalReferences: [{ documentId: notesDoc.id }],
      mode: "live-gemini",
      externalProviderAcknowledged: true,
      requestId: randomUUID(),
    }),
  });
  assert.equal(disabledGenRes.status, 503);

  // Insufficient budget controller
  const lowBudgetEnv = parseEnv({
    NODE_ENV: "production",
    HOST,
    PORT: String(port),
    AI_PROVIDER: "gemini",
    PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
    GEMINI_API_KEY: SYNTHETIC_API_KEY,
    PAPERFORGE_AI_USD_TO_MYR: "4.50",
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "5000000",
    PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "5000000",
  });
  const lowBudgetCtrl = createLiveExamGenerationController({
    env: lowBudgetEnv,
    usageLedger: persistence.usageLedger,
    sources: persistence.repositories.sources,
    blueprintLifecycle: persistence.repositories.examBlueprintLifecycle,
    assessments: persistence.repositories.assessments,
    authorizations: [],
    testEndpointBaseUrl: loopbackBaseUrl,
    coordinator: new VisionExecutionCoordinator(),
    now: () => FIXED_NOW,
  });
  assert.equal(
    lowBudgetCtrl.getCapabilities({
      blueprintId: offlineConfirmed.blueprintId,
      instructionalReferences: [{ documentId: notesDoc.id }],
    }).unavailableCode,
    "insufficient-budget",
  );

  // Missing recovery record -> 404, 0 loopback calls
  const missingRecRes = await fetch(`${origin}/api/v1/exams/generate/recover`, {
    method: "POST",
    headers: headersGen,
    body: JSON.stringify({
      blueprintId: offlineConfirmed.blueprintId,
      instructionalReferences: [{ documentId: notesDoc.id }],
      requestId: randomUUID(),
    }),
  });
  assert.equal(missingRecRes.status, 404);
  assert.equal(loopbackRequests.length, 4);

  // Lost response after commit + post-commit transient retrieval failure + successful recovery (0 duplicates, 0 redispatch)
  const recoveryAuth = createSingleUseHydrogenExamPilotAuthorization({
    purpose: "pf-06.4c.4-compiled-e2e-recovery",
    syntheticInstructionalMaterialConfirmed: true,
    blueprint: offlineConfirmed.blueprint,
    instructionalReferences: [{ documentId: notesDoc.id }],
    sources: persistence.repositories.sources,
  });
  let postCommitAbort = null;
  let failOneRecoveryRead = false;
  const wrappedAssessments = {
    ...persistence.repositories.assessments,
    createGeneratedExam: (input) => {
      const out = persistence.repositories.assessments.createGeneratedExam(input);
      postCommitAbort?.abort();
      return out;
    },
    getExamWithProvenance: (id) => {
      if (failOneRecoveryRead) {
        failOneRecoveryRead = false;
        throw new Error("simulated post-commit SQLite read error");
      }
      return persistence.repositories.assessments.getExamWithProvenance(id);
    },
  };
  const recoveryCtrl = createLiveExamGenerationController({
    env,
    usageLedger: persistence.usageLedger,
    sources: persistence.repositories.sources,
    blueprintLifecycle: persistence.repositories.examBlueprintLifecycle,
    assessments: wrappedAssessments,
    authorizations: [recoveryAuth],
    testEndpointBaseUrl: loopbackBaseUrl,
    coordinator: sharedCoordinator,
    now: () => FIXED_NOW,
  });

  const recReqId = randomUUID();
  postCommitAbort = new AbortController();
  nextExamResponseKind = "recovery-live";
  const countBeforeRec = persistence.repositories.assessments.listExams().length;
  await assert.rejects(
    asVerifier(() =>
      recoveryCtrl.generateWithGemini({
        blueprintId: offlineConfirmed.blueprintId,
        instructionalReferences: [{ documentId: notesDoc.id }],
        requestId: recReqId,
        signal: postCommitAbort.signal,
      }),
    ),
    (err) => err?.status === 408,
  );
  assert.equal(loopbackRequests.length, 5);
  assert.equal(persistence.repositories.assessments.listExams().length, countBeforeRec + 1);

  failOneRecoveryRead = true;
  assert.throws(
    () =>
      asVerifier(() =>
        recoveryCtrl.recoverCommittedGeneration({
          blueprintId: offlineConfirmed.blueprintId,
          instructionalReferences: [{ documentId: notesDoc.id }],
          requestId: recReqId,
        }),
      ),
    (err) => err?.status === 500,
  );
  const recovered = asVerifier(() =>
    recoveryCtrl.recoverCommittedGeneration({
      blueprintId: offlineConfirmed.blueprintId,
      instructionalReferences: [{ documentId: notesDoc.id }],
      requestId: recReqId,
    }),
  );
  assert.equal(recovered.deduplicated, true);
  assert.equal(recovered.summary.generationProvenance, "live-gemini");
  assert.equal(loopbackRequests.length, 5, "Recovery must send 0 additional Gemini calls");
  assert.equal(
    persistence.repositories.assessments.listExams().length,
    countBeforeRec + 1,
    "Recovery must create 0 duplicate assessments",
  );

  // Cancellation / timeout past abort grace + late settlement via whenIdle()
  const lateAuth = createSingleUseHydrogenExamPilotAuthorization({
    purpose: "pf-06.4c.4-compiled-e2e-late-settlement",
    syntheticInstructionalMaterialConfirmed: true,
    blueprint: offlineConfirmed.blueprint,
    instructionalReferences: [{ documentId: notesDoc.id }],
    sources: persistence.repositories.sources,
  });
  const lateCtrl = createLiveExamGenerationController({
    env,
    usageLedger: persistence.usageLedger,
    sources: persistence.repositories.sources,
    blueprintLifecycle: persistence.repositories.examBlueprintLifecycle,
    assessments: persistence.repositories.assessments,
    authorizations: [lateAuth],
    maxRequestDeadlineMs: 30,
    postAbortSettleGraceMs: 25,
    transportOverrideForTest: async ({ request }) => {
      const client = new GoogleGenAI({
        vertexai: false,
        apiKey: SYNTHETIC_API_KEY,
        apiVersion: "v1beta",
        httpOptions: { baseUrl: loopbackBaseUrl, retryOptions: { attempts: 1 } },
      });
      const { abortSignal: _ignored, httpOptions: _ignoredHttp, ...rest } = request.config;
      return client.models.generateContent({
        model: request.model,
        contents: request.contents,
        config: { ...rest, httpOptions: { retryOptions: { attempts: 1 } } },
      });
    },
    coordinator: sharedCoordinator,
    now: () => FIXED_NOW,
  });

  const countBeforeLate = persistence.repositories.assessments.listExams().length;
  nextExamResponseKind = "late-hung";
  await assert.rejects(
    asVerifier(() =>
      lateCtrl.generateWithGemini({
        blueprintId: offlineConfirmed.blueprintId,
        instructionalReferences: [{ documentId: notesDoc.id }],
        requestId: randomUUID(),
      }),
    ),
    (err) => err?.status === 408 || err?.status === 503,
  );
  assert.equal(loopbackRequests.length, 6);
  assert.equal(persistence.repositories.assessments.listExams().length, countBeforeLate);
  const activeLate = persistence.usageLedger.listForAuthorization(lateAuth.authorizationId)[0];
  assert.equal(activeLate.transportState, "active");

  releaseLateResponse?.();
  await lateCtrl.whenIdle();
  const settledLate = persistence.usageLedger.get(activeLate.attemptId);
  assert.equal(settledLate.accountingState, "measured");
  assert.equal(settledLate.transportState, "completed");
  assert.equal(persistence.repositories.assessments.listExams().length, countBeforeLate);

  // Compiled integrated failed-settlement retention & server-side retryPendingSettlement() recovery
  const retrySettlementAuth = createSingleUseHydrogenExamPilotAuthorization({
    purpose: "pf-06.4c.4-compiled-e2e-settlement-retry",
    syntheticInstructionalMaterialConfirmed: true,
    blueprint: offlineConfirmed.blueprint,
    instructionalReferences: [{ documentId: notesDoc.id }],
    sources: persistence.repositories.sources,
  });
  const settlementRetryCtrl = createLiveExamGenerationController({
    env,
    usageLedger: persistence.usageLedger,
    sources: persistence.repositories.sources,
    blueprintLifecycle: persistence.repositories.examBlueprintLifecycle,
    assessments: persistence.repositories.assessments,
    authorizations: [retrySettlementAuth],
    testEndpointBaseUrl: loopbackBaseUrl,
    coordinator: sharedCoordinator,
    now: () => FIXED_NOW,
  });
  const countBeforeSettlementFault = persistence.repositories.assessments.listExams().length;
  const faultDb = new DatabaseSync(databasePath);
  faultDb.exec(`
    CREATE TRIGGER e2e_block_final_measured_settlement
    BEFORE UPDATE ON ai_usage_attempts
    WHEN NEW.accounting_state = 'measured'
    BEGIN
      SELECT RAISE(ABORT, 'e2e-simulated-final-settlement-failure');
    END;
  `);
  nextExamResponseKind = "offline-bp-live";
  await assert.rejects(
    asVerifier(() =>
      settlementRetryCtrl.generateWithGemini({
        blueprintId: offlineConfirmed.blueprintId,
        instructionalReferences: [{ documentId: notesDoc.id }],
        requestId: randomUUID(),
      }),
    ),
    (err) => err?.status === 503,
  );
  assert.equal(loopbackRequests.length, 7);
  assert.equal(persistence.repositories.assessments.listExams().length, countBeforeSettlementFault);
  const stuckAttempt = persistence.usageLedger.listForAuthorization(
    retrySettlementAuth.authorizationId,
  )[0];
  assert.equal(stuckAttempt.accountingState, "reserved");
  assert.equal(stuckAttempt.transportState, "active");
  const pendingSummaries = settlementRetryCtrl.listPendingSettlements();
  assert.equal(pendingSummaries.length, 1);
  assert.equal(pendingSummaries[0].attemptId, stuckAttempt.attemptId);
  assert.equal(pendingSummaries[0].persistedToSqlite, false);

  // Retry while fault remains -> still fails cleanly and retains exact payload
  const failedRetry = settlementRetryCtrl.retryPendingSettlement(stuckAttempt.attemptId);
  assert.equal(failedRetry.ok, false);
  assert.equal(settlementRetryCtrl.listPendingSettlements().length, 1);

  // Remove trigger -> server-side recovery succeeds with exact measured tokens & micro-MYR, 0 extra SDK calls
  faultDb.exec("DROP TRIGGER e2e_block_final_measured_settlement;");
  faultDb.close();
  const recoveredSettlement = settlementRetryCtrl.retryPendingSettlement(stuckAttempt.attemptId);
  assert.equal(recoveredSettlement.ok, true);
  assert.equal(recoveredSettlement.record.accountingState, "measured");
  assert.equal(recoveredSettlement.record.transportState, "completed");
  assert.equal(recoveredSettlement.record.measuredMicroMyr, pendingSummaries[0].measuredMicroMyr);
  assert.equal(settlementRetryCtrl.listPendingSettlements().length, 0);
  const idempotentSettlement = settlementRetryCtrl.retryPendingSettlement(stuckAttempt.attemptId);
  assert.equal(idempotentSettlement.ok, true);
  assert.equal(idempotentSettlement.record.measuredMicroMyr, pendingSummaries[0].measuredMicroMyr);
  assert.equal(loopbackRequests.length, 7, "Settlement recovery must send 0 extra Gemini calls");
  assert.equal(
    persistence.repositories.assessments.listExams().length,
    countBeforeSettlementFault,
    "Settlement recovery must create 0 assessments",
  );

  await ingestionRuntime.jobs.shutdown();
  ingestionRuntimeRef = undefined;
  await liveExamController.whenIdle();
  await liveBlueprintController.whenIdle();
  await new Promise((resolve) => appServer.close(() => resolve()));
  appServer = undefined;
  persistence.close();
  persistence = undefined;
  persistence = openLocalPersistence(tempRoot, dataDir);
  const userVersion = verifySchemaVersion(databasePath);
  assert.equal(
    createAuthService(persistence.repositories).authenticate(session.value)?.id,
    ownerId,
  );
  assert.deepEqual(
    asVerifier(() =>
      persistence.repositories.assessments.getExamWithProvenance(liveRecord.assessment.id),
    ),
    reloadedProv,
    "Edited assessment and its provenance must survive reopening persistence",
  );
  assert.deepEqual(
    browserErrors,
    [],
    `Unexpected browser pageerror(s): ${browserErrors.join("; ")}`,
  );

  const monthlySummary = persistence.usageLedger.getMonthlySummary("2026-12");
  const report = {
    status: "PASS",
    syntheticOfflineOnly: true,
    sqliteSchemaVersion: userVersion,
    browserExecutable: browserPath(),
    totalLoopbackSdkRequests: loopbackRequests.length,
    loopbackBreakdown: {
      offlineBlueprintLiveExam: 1,
      geminiBlueprintExtraction: 1,
      geminiBlueprintLiveExam: 1,
      invalidOutputRefusal: 1,
      lostResponseRecoveryOrigin: 1,
      lateSettlementTimeout: 1,
      failedSettlementRetryRecovery: 1,
      module3EditSaveReloadAndPdfExports: 0,
      mockGeneration: 0,
      missingRecoveryLookups: 0,
    },
    exportedPdfs: {
      questionPaper: {
        httpExport: qpResult.httpExport,
        browserDownload: qpResult.browserDownload,
      },
      markingScheme: {
        httpExport: msResult.httpExport,
        browserDownload: msResult.browserDownload,
      },
    },
    settlementRetryRecovery: {
      attemptId: stuckAttempt.attemptId,
      measuredMicroMyr: recoveredSettlement.record.measuredMicroMyr,
      totalTokenCount: recoveredSettlement.record.totalTokenCount,
      idempotentRetryVerified: idempotentSettlement.ok,
      extraSdkRequests: 0,
      extraAssessments: 0,
    },
    persistedAccounting: monthlySummary,
    browserPageErrors: browserErrors.length,
  };
  console.log(JSON.stringify(report, null, 2));
  console.log(
    "PASS verify-live-exam-e2e: authenticated Exam Studio, SQLite restart, PDF exports, loopback generation and recovery, and accounting verified.",
  );
} catch (error) {
  failure = { error };
} finally {
  try {
    try {
      await ingestionRuntimeRef?.jobs.shutdown().catch(() => undefined);
      await liveExamController?.whenIdle().catch(() => undefined);
      await liveBlueprintController?.whenIdle().catch(() => undefined);
      if (browser) {
        await browser.close().catch(() => undefined);
      }
      if (appServer) {
        await new Promise((resolve) => appServer.close(() => resolve()));
      }
      if (loopbackServer) {
        loopbackServer.closeAllConnections?.();
        await new Promise((resolve) => loopbackServer.close(() => resolve()));
      }
      persistence?.close();
    } finally {
      rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  } catch (error) {
    if (failure) {
      console.error("Verifier cleanup failed:", error);
    } else {
      failure = { error };
    }
  }
}

if (failure) throw failure.error;
