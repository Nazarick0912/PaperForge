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
import { createIngestionRuntime } from "../dist/ingestion-runtime.js";
import { createLiveBlueprintExtractionController } from "../dist/modules/exam/live-blueprint-extraction.js";
import { createLiveExamGenerationController } from "../dist/modules/exam/live-exam-generation.js";
import { browserPath } from "../dist/modules/editor/pdf.js";
import {
  GEMINI_4_HYDROGEN_MODEL_ID,
  VisionExecutionCoordinator,
  createSingleUseHydrogenBlueprintPilotAuthorization,
  createSingleUseHydrogenExamPilotAuthorization,
} from "../dist/services/index.js";
import { buildSyntheticPdf, pdfTextOp } from "../tests/helpers/synthetic-pdf.ts";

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

const tempRoot = mkdtempSync(path.join(tmpdir(), "paperforge-verify-live-exam-e2e-"));
const dataDir = ".data/verify-live-exam-e2e";
let persistence;
let loopbackServer;
let appServer;
let browser;
let liveExamController;
let liveBlueprintController;
let ingestionRuntimeRef;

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

  // 2. Open disposable SQLite v14 persistence under os.tmpdir() (zero repo .data/ mutations)
  persistence = openLocalPersistence(tempRoot, dataDir);
  assert.equal(CURRENT_DATABASE_SCHEMA_VERSION, 14, "Expected SQLite schema version 14");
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
  });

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

  appServer = serve({ fetch: app.fetch, hostname: HOST, port });
  await new Promise((resolve) => appServer.once("listening", resolve));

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

  // Step 1 & 4: Import synthetic past paper PDF and synthetic instructional PDF via /ingestion UI
  const uploadPdfViaUi = async (filePath, expectedName) => {
    await page.goto(`${origin}/ingestion`, { waitUntil: "networkidle" });
    await page.getByLabel(/Document file/i).setInputFiles(filePath);
    const submitBtn = page.getByRole("button", { name: "Upload and extract" });
    await submitBtn.waitFor({ state: "visible", timeout: 15_000 });
    await submitBtn.click();
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const res = await fetch(`${origin}/api/v1/sources`, {
        headers: { host: `${HOST}:${port}` },
      });
      if (res.ok) {
        const body = await res.json();
        if (Array.isArray(body.sources) && body.sources.some((s) => s.fileName === expectedName)) {
          return;
        }
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Timed out waiting for uploaded source ${expectedName} to persist.`);
  };
  await uploadPdfViaUi(pastPaperPdfPath, "synthetic-os-past-paper-2025.pdf");
  await uploadPdfViaUi(notesPdfPath, "synthetic-os-lecture-notes.pdf");

  const sourcesListRes = await fetch(`${origin}/api/v1/sources`, {
    headers: { host: `${HOST}:${port}` },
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

  // Step 2 & 3: Navigate to /exam, run offline blueprint extraction, review, save if needed, and confirm blueprint
  await page.goto(`${origin}/exam`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /select synthetic-os-past-paper-2025\.pdf/i }).click();
  await page.getByRole("button", { name: /create saved draft \(offline\)/i }).click();
  const confirmBtn = page.getByRole("button", { name: /confirm blueprint \(rev \d+\)/i });
  await confirmBtn.waitFor({ timeout: 20_000 });
  if (await confirmBtn.isDisabled()) {
    const titleField = page.locator("#blueprint-title");
    if ((await titleField.inputValue()).trim().length === 0) {
      await titleField.fill("Operating Systems Final Examination");
    }
    const markResolvedButtons = page.getByRole("button", { name: /mark resolved/i });
    const count = await markResolvedButtons.count();
    for (let i = 0; i < count; i += 1) {
      await markResolvedButtons.first().click();
    }
    const workspaceBar = page.getByRole("region", { name: "Active blueprint workspace bar" });
    await workspaceBar.getByRole("button", { name: /save draft/i }).click();
    await page.getByText(/Saved · Rev 2/i).waitFor({ timeout: 15_000 });
  }
  await confirmBtn.click();
  await page
    .getByText(/Confirmed examination blueprint — immutable persisted snapshot/i)
    .waitFor({ timeout: 20_000 });

  const confirmedList = persistence.repositories.examBlueprintLifecycle.listConfirmations();
  assert.equal(confirmedList.length, 1, "Expected 1 confirmed offline-extracted blueprint");
  const offlineConfirmed = persistence.repositories.examBlueprintLifecycle.getConfirmation(
    confirmedList[0].blueprintId,
  );
  assert.ok(offlineConfirmed, "Confirmed blueprint snapshot must exist");

  // Step 5: Verify default offline mock generation in real browser (0 Gemini requests)
  const notesCheckbox = page.getByLabel(
    "Select instructional source synthetic-os-lecture-notes.pdf",
  );
  await notesCheckbox.waitFor({ timeout: 15_000 });
  await notesCheckbox.check();
  await page.getByRole("button", { name: /generate examination draft \(offline mock\)/i }).click();
  await page.getByText(/Deterministic offline mock output/i).waitFor({ timeout: 20_000 });
  assert.equal(loopbackRequests.length, 0, "Mock generation must dispatch 0 Gemini requests");
  const mockExams = persistence.repositories.assessments.listExamsWithProvenance();
  assert.equal(mockExams.length, 1);
  assert.equal(mockExams[0].provenance?.generationMode, "mock");

  // Step 6: Return to confirmed blueprint, verify unauthorized refusal first, then authorize and verify disclosure
  await page.getByRole("button", { name: /inspect confirmed blueprint/i }).click();
  await notesCheckbox.waitFor({ timeout: 15_000 });
  await notesCheckbox.check();
  await page
    .getByText(/does not have a server-side synthetic authorization/i)
    .waitFor({ timeout: 10_000 });

  // Issue server-side single-use synthetic authorization for this confirmed blueprint + notes
  const offlineBpAuth = createSingleUseHydrogenExamPilotAuthorization({
    purpose: "pf-06.4c.4-compiled-e2e-offline-bp",
    syntheticInstructionalMaterialConfirmed: true,
    blueprint: offlineConfirmed.blueprint,
    instructionalReferences: [{ documentId: notesDoc.id }],
    sources: persistence.repositories.sources,
  });
  examAuthorizations.push(offlineBpAuth);

  await page.getByRole("button", { name: /check status/i }).click();
  await page.getByText(/External provider & expenditure disclosure/i).waitFor({ timeout: 10_000 });
  const generateLiveBtn = page.getByRole("button", { name: /generate with gemini ai/i });
  assert.equal(
    await generateLiveBtn.isDisabled(),
    true,
    "Live trigger must require acknowledgment",
  );

  const ackCheckbox = page.getByRole("checkbox", {
    name: /i understand that authorized instructional evidence/i,
  });
  await ackCheckbox.check();
  assert.equal(
    await generateLiveBtn.isEnabled(),
    true,
    "Live trigger enables after acknowledgment",
  );

  // Step 7 & 8: Generate validated canonical examination through guarded SDK loopback path
  nextExamResponseKind = "offline-bp-live";
  const [liveGenResponse] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith("/api/v1/exams/generate"), {
      timeout: 20_000,
    }),
    generateLiveBtn.click(),
  ]);
  if (liveGenResponse.status() !== 201) {
    throw new Error(
      `Live generate returned HTTP ${liveGenResponse.status()}: ${await liveGenResponse.text()} (blueprint leaves: ${JSON.stringify(offlineConfirmed.blueprint.sections)})`,
    );
  }
  await page
    .getByText(/Live Gemini examination draft — persisted canonical assessment/i)
    .waitFor({ timeout: 20_000 });
  await page.getByText("Live Gemini AI output").waitFor({ timeout: 10_000 });
  await page.getByText(/Explain how round-robin CPU scheduling/i).waitFor({ timeout: 10_000 });
  await page.getByText(/Award 7\.5 marks for explaining time quantum cycling/i).waitFor({
    timeout: 10_000,
  });
  await page
    .getByText(/synthetic-os-lecture-notes\.pdf/i)
    .first()
    .waitFor({ timeout: 10_000 });

  assert.equal(loopbackRequests.length, 1, "Expected exactly 1 loopback Gemini request");
  assert.ok(
    loopbackRequests[0].url.includes(
      `/v1beta/models/${GEMINI_4_HYDROGEN_MODEL_ID}:generateContent`,
    ),
  );

  // Step 9: Verify atomic SQLite v14 assessment, live provenance, and measured accounting
  const allExamsAfterLive = persistence.repositories.assessments.listExamsWithProvenance();
  const liveRecord = allExamsAfterLive.find(
    (entry) => entry.provenance?.generationMode === "live-gemini",
  );
  assert.ok(liveRecord, "Live Gemini assessment & provenance must be atomically persisted");
  assert.equal(liveRecord.assessment.blueprintId, offlineConfirmed.blueprintId);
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

  // Step 10, 11, 12: Open same persisted assessment in Module 3 Editor, edit, save, reload
  await page.getByRole("link", { name: /open in assessment editor \(module 3\)/i }).click();
  await page.waitForURL(new RegExp(`/editor/${liveRecord.assessment.id}`), { timeout: 15_000 });

  const titleInput = page.getByLabel("Assessment title");
  await titleInput.waitFor({ timeout: 15_000 });
  const editedTitle = "Operating Systems Live Final — Educator Verified Edit";
  await titleInput.fill(editedTitle);

  const firstPromptInput = page.getByLabel("Prompt text 1").first();
  const editedPrompt = "Explain round-robin CPU scheduling quanta and context-switch trade-offs.";
  await firstPromptInput.fill(editedPrompt);

  await page.getByRole("button", { name: /^Save$/i }).click();
  await page.getByText(/^Saved$/i).waitFor({ timeout: 15_000 });

  // Reload browser and confirm persisted edits survived reload with immutable live-gemini provenance
  await page.reload({ waitUntil: "networkidle" });
  await page.getByLabel("Assessment title").waitFor({ timeout: 15_000 });
  assert.equal(await page.getByLabel("Assessment title").inputValue(), editedTitle);
  assert.equal(await page.getByLabel("Prompt text 1").first().inputValue(), editedPrompt);
  const reloadedProv = persistence.repositories.assessments.getExamWithProvenance(
    liveRecord.assessment.id,
  );
  assert.equal(reloadedProv?.provenance?.generationMode, "live-gemini");
  assert.equal(loopbackRequests.length, 1, "Module 3 edit/save/reload must send 0 Gemini calls");

  // Step 13 & 14: Export actual Question Paper and Marking Scheme PDFs from Module 3 UI,
  // explicitly distinguishing and verifying BOTH:
  //   (a) HTTP export response (200, application/pdf, valid A4 PDF bytes & text)
  //   (b) Actual browser download completion (zero cancellation, byte-for-byte match)
  async function verifyPdfExportAndDownload(buttonName, label) {
    const [exportResponse, download] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === "POST" &&
          res.url().endsWith(`/api/v1/assessments/${liveRecord.assessment.id}/export/pdf`),
        { timeout: 20_000 },
      ),
      page.waitForEvent("download", { timeout: 20_000 }),
      page.getByRole("button", { name: buttonName }).click(),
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
    const httpPdfBytes = await exportResponse.body();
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
    "PDF Question Paper",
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
    "PDF Marking Scheme",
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
    host: `${HOST}:${port}`,
    origin,
    "content-type": "application/json",
    [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  };
  const headersLifecycle = {
    host: `${HOST}:${port}`,
    origin,
    "content-type": "application/json",
    [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  };
  const headersGen = {
    host: `${HOST}:${port}`,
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

  await page.goto(`${origin}/exam?blueprint=${offlineConfirmed.blueprintId}`, {
    waitUntil: "networkidle",
  });
  await notesCheckbox.waitFor({ timeout: 15_000 });
  await notesCheckbox.check();
  await page.getByText(/External provider & expenditure disclosure/i).waitFor({ timeout: 10_000 });
  await page
    .getByRole("checkbox", { name: /i understand that authorized instructional evidence/i })
    .check();

  const examCountBeforeInvalid = persistence.repositories.assessments.listExams().length;
  nextExamResponseKind = "invalid-json";
  await page.getByRole("button", { name: /generate with gemini ai/i }).click();
  await page
    .getByText(/Gemini returned an invalid or non-conformant examination response/i)
    .waitFor({ timeout: 15_000 });
  assert.equal(await notesCheckbox.isChecked(), true, "Selection must be preserved on 422 failure");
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
  persistence.repositories.assessments.save(legacyExam);

  await page.goto(`${origin}/exam`, { waitUntil: "networkidle" });
  const directoryRegion = page.getByRole("region", { name: "Saved examination assessments" });
  await directoryRegion.waitFor({ timeout: 15_000 });
  assert.equal(await directoryRegion.getByText("Offline mock").count(), 1);
  assert.equal(await directoryRegion.getByText("Live Gemini").count(), 2);
  assert.equal(
    await directoryRegion.getByRole("button", { name: "Inspect assessment" }).count(),
    1,
    "Legacy unprovenanced exam must use neutral 'Inspect assessment'",
  );

  // B3. Disabled, unauthorized, insufficient-budget, lost-response + transient read failure recovery,
  //     missing recovery (404), and cancellation/late settlement against compiled controller
  const disabledApp = createApp(parseEnv({ NODE_ENV: "production", HOST, PORT: String(port) }), {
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
        { headers: { host: `${HOST}:${port}` } },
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
    recoveryCtrl.generateWithGemini({
      blueprintId: offlineConfirmed.blueprintId,
      instructionalReferences: [{ documentId: notesDoc.id }],
      requestId: recReqId,
      signal: postCommitAbort.signal,
    }),
    (err) => err?.status === 408,
  );
  assert.equal(loopbackRequests.length, 5);
  assert.equal(persistence.repositories.assessments.listExams().length, countBeforeRec + 1);

  failOneRecoveryRead = true;
  assert.throws(
    () =>
      recoveryCtrl.recoverCommittedGeneration({
        blueprintId: offlineConfirmed.blueprintId,
        instructionalReferences: [{ documentId: notesDoc.id }],
        requestId: recReqId,
      }),
    (err) => err?.status === 500,
  );
  const recovered = recoveryCtrl.recoverCommittedGeneration({
    blueprintId: offlineConfirmed.blueprintId,
    instructionalReferences: [{ documentId: notesDoc.id }],
    requestId: recReqId,
  });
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
    lateCtrl.generateWithGemini({
      blueprintId: offlineConfirmed.blueprintId,
      instructionalReferences: [{ documentId: notesDoc.id }],
      requestId: randomUUID(),
    }),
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
  const faultDb = new DatabaseSync(path.join(tempRoot, dataDir, "paperforge.sqlite"));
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
    settlementRetryCtrl.generateWithGemini({
      blueprintId: offlineConfirmed.blueprintId,
      instructionalReferences: [{ documentId: notesDoc.id }],
      requestId: randomUUID(),
    }),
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

  // Confirm SQLite v14 user_version and zero browser runtime page errors
  const rawDb = new DatabaseSync(path.join(tempRoot, dataDir, "paperforge.sqlite"), {
    readOnly: true,
  });
  const userVersion = rawDb.prepare("PRAGMA user_version").get().user_version;
  rawDb.close();
  assert.equal(userVersion, 14);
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
    "PASS verify-live-exam-e2e: compiled browser-to-editor live exam generation, SQLite v14 provenance, PDF exports, failure/recovery, and accounting verified.",
  );
} finally {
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
  if (persistence) {
    persistence.close();
  }
  rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
