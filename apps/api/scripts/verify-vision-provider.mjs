import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCanvas } from "@napi-rs/canvas";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(scriptDir, "..");
const repoRoot = realpathSync(path.resolve(apiRoot, "../.."));

const distServicesIndex = path.join(apiRoot, "dist/services/index.js");
const distDatabaseIndex = path.join(apiRoot, "dist/infrastructure/database/index.js");

for (const requiredFile of [distServicesIndex, distDatabaseIndex]) {
  if (!existsSync(requiredFile)) {
    throw new Error(
      `Compiled artifact missing (${requiredFile}). Run "pnpm build" before "pnpm verify:vision-provider".`,
    );
  }
}

const {
  GEMINI_4_HYDROGEN_MODEL_ID,
  GeminiVisualExtractionService,
  PRODUCTION_SYSTEM_INSTRUCTION_V2,
  VISION_PROMPT_VERSION_V2,
  VISION_RESPONSE_SCHEMA_VERSION_V2,
  VisionExpenditureGuard,
  VisionProviderFailureDiagnosticSchema,
  buildResponseJsonSchemaV2,
  verifyVisualExtractionInput,
} = await import(pathToFileURL(distServicesIndex).href);
const { CURRENT_DATABASE_SCHEMA_VERSION, openLocalPersistence } = await import(
  pathToFileURL(distDatabaseIndex).href
);

const dataParent = path.join(repoRoot, ".data");
mkdirSync(dataParent, { recursive: true });
assert.equal(
  realpathSync(dataParent),
  dataParent,
  "Expected physical .data directory under the repository root",
);
const dataRoot = mkdtempSync(path.join(dataParent, "verify-vision-provider-"));
const relativeDataDir = `.data/${path.basename(dataRoot)}`;

function makeSyntheticVerifiedPng(width = 120, height = 80) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#1d4ed8";
  ctx.fillRect(10, 10, 44, 60);
  ctx.fillStyle = "#15803d";
  ctx.fillRect(66, 10, 44, 60);
  const buf = canvas.toBuffer("image/png");
  const pngBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const sha256 = createHash("sha256").update(pngBytes).digest("hex");
  return {
    pngBytes,
    widthPx: width,
    heightPx: height,
    byteLength: pngBytes.byteLength,
    sha256,
  };
}

function makeVerifiedInput(png, jobId, prospectiveSourceId, attemptId, overrides = {}) {
  return {
    attemptId,
    jobId,
    prospectiveSourceId,
    unresolvedVisualId: randomUUID(),
    regionId: "p1-r1-table-diagram",
    visualAssetId: randomUUID(),
    visualKind: "table",
    provenance: {
      kind: "pdf",
      pageNumber: 1,
      granularity: "region",
      regionId: "p1-r1-table-diagram",
      bounds: { x0: 0.08, y0: 0.18, x1: 0.9, y1: 0.62 },
    },
    pngBytes: png.pngBytes,
    mimeType: "image/png",
    widthPx: png.widthPx,
    heightPx: png.heightPx,
    byteLength: png.byteLength,
    sha256: png.sha256,
    approach: "crop-only",
    nearbyCaption: "Table 1. Synthetic verification measurements.",
    liveInferenceAuthorization: {
      authorized: true,
      purpose: "compiled-offline-vision-provider-verification",
    },
    ...overrides,
  };
}

const VALID_V2_PAYLOAD = {
  regionId: "p1-r1-table-diagram",
  contentClassification: "table",
  newlyRecoveredText: ["Table 1. Synthetic verification measurements."],
  handwrittenText: [],
  mathematicalExpressions: [],
  tables: [
    {
      caption: "Table 1. Synthetic verification measurements.",
      headers: ["Trial", "Reading", "Zero", "Note"],
      rows: [
        [
          { displayText: "T1", status: "present" },
          { displayText: "20.0", status: "present" },
          { displayText: "0", status: "present" },
          { displayText: "NA", status: "present" },
        ],
        [
          { displayText: "T2", status: "present" },
          { displayText: "-12.5", status: "present" },
          { displayText: "", status: "blank" },
          { displayText: "", status: "missing" },
        ],
      ],
    },
  ],
  observableComponents: [],
  observableRelationships: [],
  optionalInterpretation: null,
  unreadableOrUncertain: [],
  extractionLimitations: [],
  chartObservations: [],
};

const MEASURED_USAGE = {
  promptTokenCount: 1650,
  cachedContentTokenCount: 0,
  candidatesTokenCount: 320,
  thoughtsTokenCount: 180,
  totalTokenCount: 2150,
  promptTokensDetails: [
    { modality: "TEXT", tokenCount: 530 },
    { modality: "IMAGE", tokenCount: 1120 },
  ],
  candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 320 }],
};

const SYNTHETIC_API_KEY = "paperforge-offline-compiled-verify-key";

let persistence;
let reopenedPersistence;
let server;

try {
  // 1. Open isolated SQLite persistence and confirm authoritative schema version and ai_usage_attempts table.
  persistence = openLocalPersistence(repoRoot, relativeDataDir);
  let verifiedSchemaVersion = 0;
  const versionCheckDb = new DatabaseSync(path.join(dataRoot, "paperforge.sqlite"), {
    readOnly: true,
  });
  try {
    const row = versionCheckDb.prepare("PRAGMA user_version").get();
    verifiedSchemaVersion = row.user_version;
    assert.equal(
      verifiedSchemaVersion,
      CURRENT_DATABASE_SCHEMA_VERSION,
      `Expected PRAGMA user_version = ${CURRENT_DATABASE_SCHEMA_VERSION}`,
    );
    const tableRow = versionCheckDb
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?")
      .get("ai_usage_attempts");
    assert.equal(tableRow?.name, "ai_usage_attempts", "Expected ai_usage_attempts table");
    const reconciliationTableRow = versionCheckDb
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?")
      .get("ai_usage_fault_reconciliations");
    assert.equal(
      reconciliationTableRow?.name,
      "ai_usage_fault_reconciliations",
      "Expected ai_usage_fault_reconciliations table",
    );
  } finally {
    versionCheckDb.close();
  }

  // 2. Build and pre-validate synthetic PNG visual input.
  const png = makeSyntheticVerifiedPng(120, 80);
  const jobId = randomUUID();
  const prospectiveSourceId = randomUUID();
  const attempt1Id = randomUUID();
  const input1 = makeVerifiedInput(png, jobId, prospectiveSourceId, attempt1Id);
  const precheck = verifyVisualExtractionInput(input1);
  assert.equal(precheck.ok, true, "Expected synthetic verified PNG input to pass pre-validation");

  // 3. Start controlled local loopback Gemini HTTP transport (zero external traffic).
  let scenario = "valid";
  let currentAttemptId = attempt1Id;
  const capturedRequests = [];
  const reservationsObservedBeforeReply = [];

  server = http.createServer((rawReq, res) => {
    const chunks = [];
    rawReq.on("data", (chunk) => chunks.push(chunk));
    rawReq.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const bodyJson = rawBody.trim().length > 0 ? JSON.parse(rawBody) : {};
      capturedRequests.push({
        method: rawReq.method,
        url: rawReq.url,
        headers: rawReq.headers,
        bodyJson,
      });

      // Proof (Requirement 3): durable SQLite reservation MUST exist BEFORE HTTP handler responds.
      const inFlightRow = persistence.usageLedger.get(currentAttemptId);
      assert.ok(inFlightRow, `Expected SQLite reservation before dispatch for ${currentAttemptId}`);
      assert.equal(inFlightRow.accountingState, "reserved");
      assert.ok(inFlightRow.dispatchedAt, "Expected dispatched_at stamped before HTTP dispatch");
      assert.ok(inFlightRow.reservedMicroMyr > 0, "Expected positive conservative reserve");
      reservationsObservedBeforeReply.push({
        attemptId: currentAttemptId,
        accountingState: inFlightRow.accountingState,
        reservedMicroMyr: inFlightRow.reservedMicroMyr,
      });

      if (scenario === "valid") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [{ text: JSON.stringify(VALID_V2_PAYLOAD) }],
                },
                finishReason: "STOP",
              },
            ],
            modelVersion: "gemini-4-hydrogen-2026-11",
            usageMetadata: MEASURED_USAGE,
          }),
        );
        return;
      }

      if (scenario === "invalid-json-with-usage") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [{ text: "{malformed-provider-json" }],
                },
                finishReason: "STOP",
              },
            ],
            modelVersion: "gemini-4-hydrogen-2026-11",
            usageMetadata: MEASURED_USAGE,
          }),
        );
        return;
      }

      if (scenario === "http-503") {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: { code: 503, status: "UNAVAILABLE", message: "Transient provider overload" },
          }),
        );
        return;
      }

      if (scenario === "http-400-schema-hostile") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              code: 400,
              status: "INVALID_ARGUMENT",
              message: `The specified schema produces a constraint that has too many states for serving. HOSTILE_RAW_LEAK ${SYNTHETIC_API_KEY}`,
            },
          }),
        );
        return;
      }

      // scenario === "timeout"
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ candidates: [] }));
        }
      }, 5_000);
      rawReq.on("close", () => clearTimeout(timer));
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object", "Expected loopback server address");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const fixedNow = () => new Date("2026-12-06T12:00:00.000Z");
  const guard = new VisionExpenditureGuard({
    ledger: persistence.usageLedger,
    availableMonthlyBudgetMicroMyr: 10_000_000,
    now: fixedNow,
  });

  const emittedDiagnostics = [];
  const service = new GeminiVisualExtractionService({
    liveEnabled: true,
    apiKey: SYNTHETIC_API_KEY,
    modelId: GEMINI_4_HYDROGEN_MODEL_ID,
    usdToMyrRate: 5.0,
    expenditureGuard: guard,
    testEndpointBaseUrl: baseUrl,
    maxRequestDeadlineMs: 1_500,
    onProviderDiagnostic: (diag) => emittedDiagnostics.push(diag),
  });

  // Step A (Requirements 1-6): Valid visual input, strict wire request, pre-dispatch reserve, valid v2 table, measured usage.
  scenario = "valid";
  currentAttemptId = attempt1Id;
  const validOutcome = await service.extractVisual(input1);
  assert.equal(capturedRequests.length, 1, "Expected exactly 1 HTTP request for valid call");
  assert.equal(validOutcome.status, "validated-observation");
  assert.equal(validOutcome.provenance.isMockDerived, false);
  assert.equal(validOutcome.provenance.promptVersion, VISION_PROMPT_VERSION_V2);
  assert.equal(validOutcome.provenance.responseSchemaVersion, VISION_RESPONSE_SCHEMA_VERSION_V2);
  assert.deepEqual(validOutcome.observation, VALID_V2_PAYLOAD);
  assert.equal(validOutcome.accounting.recorded, true);
  assert.equal(validOutcome.accounting.accountingState, "measured");
  assert.equal(validOutcome.accounting.measuredMicroMyr, 31_125);
  assert.equal(validOutcome.accounting.effectiveMicroMyr, 31_125);

  // Verify exact outgoing wire request structure produced by @google/genai SDK.
  const firstReq = capturedRequests[0];
  assert.equal(firstReq.method, "POST");
  assert.equal(firstReq.url, `/v1beta/models/${GEMINI_4_HYDROGEN_MODEL_ID}:generateContent`);
  assert.equal(firstReq.headers["x-goog-api-key"], SYNTHETIC_API_KEY);
  assert.equal(firstReq.bodyJson.systemInstruction.parts[0].text, PRODUCTION_SYSTEM_INSTRUCTION_V2);
  assert.equal(firstReq.bodyJson.contents.length, 1);
  assert.equal(firstReq.bodyJson.contents[0].parts.length, 2);
  assert.equal(firstReq.bodyJson.contents[0].parts[1].inlineData.mimeType, "image/png");
  assert.equal(
    firstReq.bodyJson.contents[0].parts[1].inlineData.data,
    Buffer.from(png.pngBytes).toString("base64"),
  );
  assert.equal(firstReq.bodyJson.generationConfig.temperature, 0);
  assert.equal(firstReq.bodyJson.generationConfig.maxOutputTokens, 2048);
  assert.equal(firstReq.bodyJson.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(
    firstReq.bodyJson.generationConfig.responseJsonSchema,
    buildResponseJsonSchemaV2(),
  );
  assert.equal(firstReq.bodyJson.generationConfig.mediaResolution, "MEDIA_RESOLUTION_HIGH");
  assert.equal(firstReq.bodyJson.generationConfig.thinkingConfig.thinkingLevel, "LOW");
  assert.equal(firstReq.bodyJson.tools, undefined);

  // Step B (Requirement 7): Invalid structured response with STILL-accounted measured usage.
  const attempt2Id = randomUUID();
  scenario = "invalid-json-with-usage";
  currentAttemptId = attempt2Id;
  const invalidOutcome = await service.extractVisual(
    makeVerifiedInput(png, jobId, prospectiveSourceId, attempt2Id),
  );
  assert.equal(
    capturedRequests.length,
    2,
    "Expected exactly 1 HTTP request for invalid-output call",
  );
  assert.equal(invalidOutcome.status, "invalid-provider-output");
  assert.equal(invalidOutcome.accounting.recorded, true);
  assert.equal(invalidOutcome.accounting.accountingState, "measured");
  assert.equal(invalidOutcome.accounting.measuredMicroMyr, 31_125);

  // Step C (Requirements 4 & 8): Transient HTTP 503 -> zero hidden retries, retained conservative reserve.
  const attempt3Id = randomUUID();
  scenario = "http-503";
  currentAttemptId = attempt3Id;
  const failed503Outcome = await service.extractVisual(
    makeVerifiedInput(png, jobId, prospectiveSourceId, attempt3Id),
  );
  assert.equal(
    capturedRequests.length,
    3,
    "Expected exactly 1 HTTP request on 503 (zero hidden SDK retries)",
  );
  assert.equal(failed503Outcome.status, "provider-unavailable-or-auth");
  assert.equal(failed503Outcome.httpStatus, 503);
  assert.equal(failed503Outcome.providerDiagnostic?.attemptId, attempt3Id);
  assert.equal(failed503Outcome.providerDiagnostic?.failureCategory, "provider-server-error");
  assert.equal(failed503Outcome.providerDiagnostic?.providerStatus, null);
  assert.equal(failed503Outcome.providerDiagnostic?.providerStatusUnrecognized, false);
  assert.equal(failed503Outcome.providerDiagnostic?.failureSubtype, "provider-service-unavailable");
  assert.equal(failed503Outcome.accounting.recorded, true);
  assert.equal(failed503Outcome.accounting.accountingState, "unknown-potentially-chargeable");
  assert.equal(
    failed503Outcome.accounting.effectiveMicroMyr,
    failed503Outcome.accounting.reservedMicroMyr,
  );

  // Step C2 (OBS-P044-015): HTTP 400 schema-complexity rejection with hostile secret/raw payload -> safe diagnostic retained, zero leakage.
  const attempt3bId = randomUUID();
  scenario = "http-400-schema-hostile";
  currentAttemptId = attempt3bId;
  const failed400Outcome = await service.extractVisual(
    makeVerifiedInput(png, jobId, prospectiveSourceId, attempt3bId),
  );
  assert.equal(capturedRequests.length, 4, "Expected exactly 1 HTTP request on 400 (zero retries)");
  assert.equal(failed400Outcome.status, "provider-unavailable-or-auth");
  assert.equal(failed400Outcome.code, "PROVIDER_ERROR");
  assert.equal(failed400Outcome.httpStatus, 400);
  const diag400 = VisionProviderFailureDiagnosticSchema.parse(failed400Outcome.providerDiagnostic);
  assert.equal(diag400.attemptId, attempt3bId);
  assert.equal(diag400.failureCategory, "request-rejected");
  assert.equal(diag400.httpStatus, 400);
  assert.equal(diag400.providerStatus, null);
  assert.equal(diag400.providerStatusUnrecognized, false);
  assert.equal(diag400.failureSubtype, "schema-complexity-rejected");
  assert.equal(JSON.stringify(failed400Outcome).includes("HOSTILE_RAW_LEAK"), false);
  assert.equal(JSON.stringify(failed400Outcome).includes(SYNTHETIC_API_KEY), false);

  // Step D (Requirement 8): Timeout -> aborts transport, retains conservative reserve.
  const attempt4Id = randomUUID();
  scenario = "timeout";
  currentAttemptId = attempt4Id;
  const timeoutOutcome = await service.extractVisual(
    makeVerifiedInput(png, jobId, prospectiveSourceId, attempt4Id, {
      remainingIngestionDeadlineMs: 300,
    }),
  );
  assert.equal(capturedRequests.length, 5, "Expected exactly 1 HTTP request for timeout call");
  assert.equal(timeoutOutcome.status, "timeout");
  assert.equal(timeoutOutcome.providerDiagnostic?.attemptId, attempt4Id);
  assert.equal(timeoutOutcome.providerDiagnostic?.failureCategory, "timeout");
  assert.equal(emittedDiagnostics.length, 3);
  assert.equal(timeoutOutcome.accounting.recorded, true);
  assert.equal(timeoutOutcome.accounting.accountingState, "unknown-potentially-chargeable");
  assert.equal(
    timeoutOutcome.accounting.effectiveMicroMyr,
    timeoutOutcome.accounting.reservedMicroMyr,
  );

  // Step E (Requirement 9): Expenditure refusal WITHOUT issuing another HTTP request.
  const preRefusalSummary = guard.getMonthlySummary();
  const tightGuard = new VisionExpenditureGuard({
    ledger: persistence.usageLedger,
    // Set monthly ceiling equal to current spend + 1 micro-MYR so the next conservative reserve is refused.
    availableMonthlyBudgetMicroMyr: preRefusalSummary.committedMicroMyr + 1,
    now: fixedNow,
  });
  const tightService = new GeminiVisualExtractionService({
    liveEnabled: true,
    apiKey: SYNTHETIC_API_KEY,
    modelId: GEMINI_4_HYDROGEN_MODEL_ID,
    usdToMyrRate: 5.0,
    expenditureGuard: tightGuard,
    testEndpointBaseUrl: baseUrl,
  });
  const attempt5Id = randomUUID();
  const refusedOutcome = await tightService.extractVisual(
    makeVerifiedInput(png, jobId, prospectiveSourceId, attempt5Id),
  );
  assert.equal(refusedOutcome.status, "expenditure-limit-refused");
  assert.equal(refusedOutcome.reason, "MONTHLY_BUDGET_EXCEEDED");
  assert.equal(refusedOutcome.accounting.recorded, false);
  assert.equal(
    capturedRequests.length,
    5,
    "Expected ZERO additional HTTP requests after expenditure refusal",
  );
  assert.equal(
    persistence.usageLedger.get(attempt5Id),
    undefined,
    "Refused attempt must not insert a ledger row",
  );

  // Step F (Requirement 10): Simulate restart -> close SQLite, reopen fresh persistence, verify durable usage ledger.
  const expectedTotalMicroMyr = preRefusalSummary.committedMicroMyr;
  persistence.close();
  persistence = undefined;

  reopenedPersistence = openLocalPersistence(repoRoot, relativeDataDir);
  const afterRestartMonthly = reopenedPersistence.usageLedger.getMonthlySummary("2026-12");
  const afterRestartDoc = reopenedPersistence.usageLedger.getDocumentSummary(prospectiveSourceId);
  const afterRestartAttempts =
    reopenedPersistence.usageLedger.listForProspectiveSource(prospectiveSourceId);

  assert.equal(afterRestartMonthly.activeAttemptCount, 5);
  assert.equal(afterRestartMonthly.measuredCount, 2);
  assert.equal(afterRestartMonthly.unknownChargeableCount, 3);
  assert.equal(afterRestartMonthly.reservedCount, 0);
  assert.equal(afterRestartMonthly.committedMicroMyr, expectedTotalMicroMyr);
  assert.equal(afterRestartDoc.activeAttemptCount, 5);
  assert.equal(afterRestartDoc.committedMicroMyr, expectedTotalMicroMyr);
  assert.equal(afterRestartAttempts.length, 5);
  assert.equal(
    JSON.stringify(afterRestartAttempts).includes(SYNTHETIC_API_KEY),
    false,
    "Usage ledger must never persist API keys",
  );

  const summary = {
    schemaVersion: verifiedSchemaVersion,
    modelId: GEMINI_4_HYDROGEN_MODEL_ID,
    promptVersion: VISION_PROMPT_VERSION_V2,
    responseSchemaVersion: VISION_RESPONSE_SCHEMA_VERSION_V2,
    observedHttpRequests: capturedRequests.length,
    reservationsObservedBeforeHttpReply: reservationsObservedBeforeReply.length,
    validAttemptMeasuredMicroMyr: validOutcome.accounting.measuredMicroMyr,
    invalidOutputAttemptMeasuredMicroMyr: invalidOutcome.accounting.measuredMicroMyr,
    http503RetainedMicroMyr: failed503Outcome.accounting.effectiveMicroMyr,
    timeoutRetainedMicroMyr: timeoutOutcome.accounting.effectiveMicroMyr,
    refusedOutcomeReason: refusedOutcome.reason,
    postRestartSummary: afterRestartMonthly,
  };

  console.log(JSON.stringify(summary, null, 2));
  console.log(
    `PASS verify-vision-provider: schema v${verifiedSchemaVersion}, observedHttpRequests=${capturedRequests.length} (0 hidden retries, 0 calls on refusal), persistedAttempts=${afterRestartAttempts.length}, committedMicroMyr=${afterRestartMonthly.committedMicroMyr}.`,
  );
} finally {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  persistence?.close();
  reopenedPersistence?.close();
  rmSync(dataRoot, { recursive: true, force: true });
}
