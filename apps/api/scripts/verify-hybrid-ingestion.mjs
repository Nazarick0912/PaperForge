import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  IngestionCapabilitiesResponseSchema,
  IngestionJobSchema,
  SourceRetrievalSchema,
} from "@paperforge/shared";
import { CURRENT_DATABASE_SCHEMA_VERSION } from "../dist/infrastructure/database/index.js";
import {
  VISION_PROVIDER_DIAGNOSTIC_LOG_PREFIX,
  VisionProviderFailureDiagnosticSchema,
  resolveSourceContext,
} from "../dist/services/index.js";
import {
  buildSyntheticPdf,
  makeLabeledCardRgbImage,
  makePatternedRgbImage,
  pdfAngledTextOp,
  pdfImageOp,
  pdfTextOp,
} from "../tests/helpers/synthetic-pdf.ts";

import { buildSimpleDocx } from "../tests/helpers/synthetic-docx.ts";
import { addSyntheticOfficeImages } from "../tests/helpers/synthetic-office-images.ts";
import { buildSimplePptx } from "../tests/helpers/synthetic-pptx.ts";
import { signInVerifier, verifierAdminEnv } from "./verifier-auth.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(scriptDir, "..");
const repoRoot = realpathSync(path.resolve(apiRoot, "../.."));

for (const required of [
  path.join(apiRoot, "dist/app.js"),
  path.join(apiRoot, "dist/ingestion-runtime.js"),
  path.join(apiRoot, "dist/services/index.js"),
  path.join(apiRoot, "dist/infrastructure/database/index.js"),
  path.join(repoRoot, "apps/web/dist/index.html"),
]) {
  if (!existsSync(required)) {
    throw new Error(
      `Compiled artifact missing (${required}). Run "pnpm build" before "pnpm verify:hybrid-ingestion".`,
    );
  }
}

const dataParent = path.join(repoRoot, ".data");
mkdirSync(dataParent, { recursive: true });
assert.equal(realpathSync(dataParent), dataParent, "Expected physical .data under the repository");
const dataRoot = mkdtempSync(path.join(dataParent, "verify-hybrid-ingestion-"));
const relativeDataDir = ".data/" + path.basename(dataRoot);
const childScript = path.join(scriptDir, "verify-hybrid-ingestion-child.mjs");
const host = "127.0.0.1";
const syntheticApiKey = "paperforge-offline-compiled-hybrid-verify-key";

async function freePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, host, resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function extractRegionId(bodyJson) {
  const text = bodyJson?.contents?.[0]?.parts?.find((p) => typeof p.text === "string")?.text ?? "";
  const match = /- regionId:\s*([^\r\n]+)/.exec(text);
  return match?.[1]?.trim() ?? "unknown-region";
}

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

function makeDeterministicTablePayload(regionId) {
  return {
    regionId,
    contentClassification: "table",
    newlyRecoveredText: ["Table 1. Synthetic Hybrid Measurements"],
    handwrittenText: [],
    mathematicalExpressions: [],
    tables: [
      {
        caption: "Table 1. Synthetic Hybrid Measurements",
        headers: ["Trial", "Reading", "Zero", "Status"],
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
            { displayText: "OK", status: "present" },
          ],
        ],
      },
    ],
    observableComponents: [],
    observableRelationships: [],
    optionalInterpretation:
      "Synthetic interpretation kept strictly separate from canonical generation text.",
    unreadableOrUncertain: [],
    extractionLimitations: [],
    chartObservations: [],
  };
}

const SHARED_STATION_INSTRUCTION =
  "Measure the voltage across resistor R1 before closing switch S2 at each station.";
const SHARED_OVERLAP_INSTRUCTION = "Measure voltage across resistor R1 before closing switch S2.";

function computeOverlapMetrics(nativeBox, targetBox) {
  const nArea = Math.max(0, nativeBox.x1 - nativeBox.x0) * Math.max(0, nativeBox.y1 - nativeBox.y0);
  const tArea = Math.max(0, targetBox.x1 - targetBox.x0) * Math.max(0, targetBox.y1 - targetBox.y0);
  const iw = Math.max(
    0,
    Math.min(nativeBox.x1, targetBox.x1) - Math.max(nativeBox.x0, targetBox.x0),
  );
  const ih = Math.max(
    0,
    Math.min(nativeBox.y1, targetBox.y1) - Math.max(nativeBox.y0, targetBox.y0),
  );
  const inter = iw * ih;
  const union = nArea + tArea - inter;
  const iou = union > 0 ? inter / union : 0;
  const nativeContainment = nArea > 0 ? inter / nArea : 0;
  const targetContainment = tArea > 0 ? inter / tArea : 0;
  return {
    iou: Number(iou.toFixed(4)),
    nativeContainment: Number(nativeContainment.toFixed(4)),
    targetContainment: Number(targetContainment.toFixed(4)),
    r1WouldHaveSuppressed: iou >= 0.75 && nativeContainment >= 0.85 && targetContainment >= 0.75,
  };
}

const capturedSdkRequests = [];
let loopbackMode = "valid";
let partialCallCounter = 0;
let officeCallCount = 0;

const loopbackServer = http.createServer((rawReq, res) => {
  const chunks = [];
  rawReq.on("data", (chunk) => chunks.push(chunk));
  rawReq.on("end", () => {
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const bodyJson = rawBody.trim().length > 0 ? JSON.parse(rawBody) : {};
    capturedSdkRequests.push({
      method: rawReq.method,
      url: rawReq.url,
      rawBody,
      bodyJson,
    });
    let regionId = extractRegionId(bodyJson);
    if (loopbackMode.startsWith("office-")) {
      const ledger = new DatabaseSync(path.join(dataRoot, "paperforge.sqlite"), { readOnly: true });
      try {
        capturedSdkRequests.at(-1).reservationCount = ledger
          .prepare(
            "SELECT COUNT(*) AS count FROM ai_usage_attempts WHERE accounting_state = 'reserved' AND finalized_source_id IS NULL",
          )
          .get().count;
      } finally {
        ledger.close();
      }
      if (++officeCallCount === 2 && loopbackMode === "office-wrong-target") {
        regionId += "-wrong";
      }
    }

    if (loopbackMode === "missing-usage") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ text: JSON.stringify(makeDeterministicTablePayload(regionId)) }],
              },
              finishReason: "STOP",
            },
          ],
          modelVersion: "gemini-4-hydrogen-2026-11",
        }),
      );
      return;
    }

    if (loopbackMode === "overlap-near-identical" || loopbackMode === "overlap-high") {
      const cardTitle =
        loopbackMode === "overlap-near-identical"
          ? "Station C Card (Near-Identical Overlap)"
          : "Station D Card (High Overlap)";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  {
                    text: JSON.stringify({
                      regionId,
                      contentClassification: "mixed-visual",
                      newlyRecoveredText: [cardTitle, SHARED_OVERLAP_INSTRUCTION],
                      handwrittenText: [],
                      mathematicalExpressions: [],
                      tables: [],
                      observableComponents: [],
                      observableRelationships: [],
                      optionalInterpretation: null,
                      unreadableOrUncertain: [],
                      extractionLimitations: [],
                      chartObservations: [],
                    }),
                  },
                ],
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

    if (loopbackMode === "station-card") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  {
                    text: JSON.stringify({
                      regionId,
                      contentClassification: "mixed-visual",
                      newlyRecoveredText: ["Station A Card", SHARED_STATION_INSTRUCTION],
                      handwrittenText: [],
                      mathematicalExpressions: [],
                      tables: [],
                      observableComponents: [],
                      observableRelationships: [],
                      optionalInterpretation: null,
                      unreadableOrUncertain: [],
                      extractionLimitations: [],
                      chartObservations: [],
                    }),
                  },
                ],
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

    if (loopbackMode === "http-400-schema-hostile") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            code: 400,
            status: "INVALID_ARGUMENT",
            message: `The specified schema produces a constraint that has too many states for serving. HOSTILE_HYBRID_LEAK ${syntheticApiKey}`,
          },
        }),
      );
      return;
    }

    if (loopbackMode === "partial-second-invalid") {
      partialCallCounter += 1;
      if (partialCallCounter === 2) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: { role: "model", parts: [{ text: "{malformed-provider-json" }] },
                finishReason: "STOP",
              },
            ],
            modelVersion: "gemini-4-hydrogen-2026-11",
            usageMetadata: MEASURED_USAGE,
          }),
        );
        return;
      }
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ text: JSON.stringify(makeDeterministicTablePayload(regionId)) }],
            },
            finishReason: "STOP",
          },
        ],
        modelVersion: "gemini-4-hydrogen-2026-11",
        usageMetadata: MEASURED_USAGE,
      }),
    );
  });
});

let child;
let childExit;
let origin;
let signedFetch;
let loopbackBaseUrl;
let capturedChildStderr = "";

async function startCompiledApp() {
  const port = await freePort();
  const token = randomUUID();
  child = fork(childScript, [], {
    cwd: repoRoot,
    env: {
      ...process.env,
      ...verifierAdminEnv,
      HOST: host,
      PORT: String(port),
      DATA_DIR: relativeDataDir,
      PAPERFORGE_VISION_MODE: "live",
      PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
      GEMINI_API_KEY: syntheticApiKey,
      PAPERFORGE_VISION_USD_TO_MYR: "4.5",
      PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "30000000",
    },
    stdio: ["ignore", "inherit", "pipe", "ipc"],
  });
  child.stderr?.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    capturedChildStderr += text;
    process.stderr.write(text);
  });
  childExit = new Promise((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  child.send({
    type: "verify:start",
    token,
    testVisionEndpointBaseUrl: loopbackBaseUrl,
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Compiled hybrid server readiness timed out.")),
      10_000,
    );
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Compiled hybrid server exited before readiness."));
    });
    child.on("message", (msg) => {
      if (msg?.type === "verify:ready" && msg.token === token) {
        clearTimeout(timer);
        resolve();
      }
    });
  });

  origin = `http://${host}:${port}`;
  assert.equal((await fetch(`${origin}/ingestion`)).status, 200);
  signedFetch = await signInVerifier(fetch, origin);
}

async function stopCompiledApp() {
  child.send({ type: "verify:shutdown" });
  assert.deepEqual(await childExit, { code: 0, signal: null });
  child = undefined;
}

async function pollToCompletion(jobId) {
  const states = [];
  const deadline = performance.now() + 20_000;
  while (performance.now() < deadline) {
    const res = await signedFetch(`${origin}/api/v1/ingestion-jobs/${jobId}`);
    assert.equal(res.status, 200);
    const job = IngestionJobSchema.parse(await res.json());
    if (states[states.length - 1] !== job.status) {
      states.push(job.status);
    }
    if (job.status === "completed") {
      return { job, states };
    }
    assert.ok(job.status !== "failed" && job.status !== "cancelled", JSON.stringify(job));
    await delay(25);
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

const diagram1 = makePatternedRgbImage("Im1", 160, 100, "diagram-mixed");
const diagram2 = makePatternedRgbImage("Im2", 160, 100, "diagram-mixed");

const primaryPdf = buildSyntheticPdf([
  {
    operations: [
      pdfTextOp(
        "Native textbook paragraph preserved verbatim during hybrid ingestion.",
        72,
        702,
        16,
      ),
      pdfImageOp("Im1", 100, 350, 350, 230),
    ],
    images: [diagram1],
  },
]);

const overlappingCardImg = makeLabeledCardRgbImage({
  name: "Im1",
  width: 440,
  height: 220,
  title: "STATION C CARD",
  bodyLine: "MEASURE VOLTAGE R1 S2",
});

const overlappingNearIdenticalPdf = buildSyntheticPdf([
  {
    operations: [
      pdfImageOp("Im1", 110, 260, 360, 200),
      pdfAngledTextOp(SHARED_OVERLAP_INSTRUCTION, 114, 262, 14.6, 28.9),
    ],
    images: [overlappingCardImg],
  },
]);

const overlappingHighPdf = buildSyntheticPdf([
  {
    operations: [
      pdfImageOp("Im1", 110, 260, 360, 200),
      pdfAngledTextOp(SHARED_OVERLAP_INSTRUCTION, 124, 268, 13.4, 28.6),
    ],
    images: [overlappingCardImg],
  },
]);

const stationCardPdf = buildSyntheticPdf([
  {
    operations: [
      pdfTextOp(SHARED_STATION_INSTRUCTION, 64, 710, 14),
      pdfImageOp("Im1", 100, 220, 360, 220),
    ],
    images: [diagram1],
  },
]);

const partialTwoVisualPdf = buildSyntheticPdf([
  {
    operations: [
      pdfTextOp("Page one native text before valid table.", 72, 702, 16),
      pdfImageOp("Im1", 100, 350, 350, 230),
    ],
    images: [diagram1],
  },
  {
    operations: [
      pdfTextOp("Page two native text before malformed visual.", 72, 702, 16),
      pdfImageOp("Im2", 100, 350, 350, 230),
    ],
    images: [diagram2],
  },
]);

try {
  await new Promise((resolve) => loopbackServer.listen(0, host, resolve));
  const loopbackAddr = loopbackServer.address();
  loopbackBaseUrl = `http://${host}:${loopbackAddr.port}`;

  await startCompiledApp();

  // Check safe capabilities endpoint.
  const capRes = await signedFetch(`${origin}/api/v1/sources/ingestion-capabilities`);
  assert.equal(capRes.status, 200);
  const caps = IngestionCapabilitiesResponseSchema.parse(await capRes.json());
  assert.equal(caps.defaultMode, "native-only");
  assert.equal(caps.hybridAvailable, true);

  // 1. Authorization refusal case: hybrid requested without explicit external consent -> 403, 0 SDK calls.
  const refusalForm = new FormData();
  refusalForm.append("file", new Blob([primaryPdf], { type: "application/pdf" }), "unauth.pdf");
  const refusalRes = await signedFetch(`${origin}/api/v1/sources/upload`, {
    method: "POST",
    headers: {
      [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
      Origin: origin,
      [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
    },
    body: refusalForm,
  });
  assert.equal(refusalRes.status, 403, "Expected 403 when external visual consent is missing");
  assert.equal(
    capturedSdkRequests.length,
    0,
    "Expected zero SDK requests on authorization refusal",
  );

  // 2. Primary hybrid demonstration (Steps 1-11).
  const primaryForm = new FormData();
  primaryForm.append(
    "file",
    new Blob([primaryPdf], { type: "application/pdf" }),
    "hybrid-demo.pdf",
  );
  const uploadRes = await signedFetch(`${origin}/api/v1/sources/upload`, {
    method: "POST",
    headers: {
      [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
      Origin: origin,
      [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
      [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    },
    body: primaryForm,
  });
  assert.equal(uploadRes.status, 202, await uploadRes.clone().text());
  const admitted = IngestionJobSchema.parse(await uploadRes.json());
  assert.equal(admitted.mode, "hybrid");

  const { job: primaryJob, states: primaryStates } = await pollToCompletion(admitted.jobId);
  assert.equal(
    capturedSdkRequests.length,
    1,
    "Expected exactly 1 loopback SDK request for primary PDF",
  );
  assert.ok(
    !capturedSdkRequests[0].rawBody.includes("hybrid-demo.pdf"),
    "Uploaded filename must not leak into vision prompt",
  );
  assert.ok(
    !capturedSdkRequests[0].rawBody.includes(syntheticApiKey),
    "Synthetic API key must not appear in request body",
  );
  assert.equal(
    capturedSdkRequests[0].bodyJson?.generationConfig?.mediaResolution,
    "MEDIA_RESOLUTION_HIGH",
  );
  assert.equal(capturedSdkRequests[0].bodyJson?.generationConfig?.temperature, 0);

  const primaryRetrieved = SourceRetrievalSchema.parse(
    await (await signedFetch(`${origin}/api/v1/sources/${primaryJob.sourceId}`)).json(),
  );
  assert.equal(primaryRetrieved.source.status, "ready");
  assert.equal(primaryRetrieved.source.segments.length, 2);
  assert.match(
    primaryRetrieved.source.segments[0].text,
    /Native textbook paragraph preserved verbatim during hybrid ingestion\./,
  );
  const aiEvidence = primaryRetrieved.source.ingestion.segmentEvidence[1];
  assert.equal(aiEvidence.origin, "ai");
  assert.equal(aiEvidence.kind, "table");
  assert.equal(aiEvidence.aiProvenance.provider, "@google/genai");
  assert.equal(aiEvidence.aiProvenance.model, "gemini-4-hydrogen-2026-11");
  const cellValues = aiEvidence.table.cells
    .filter((c) => c.content.state === "text")
    .map((c) => c.content.text);
  for (const exact of ["20.0", "0", "NA", "-12.5"]) {
    assert.ok(cellValues.includes(exact), `Expected exact table display string "${exact}"`);
  }
  assert.ok(primaryRetrieved.accountingSummary, "Expected safe accounting summary");
  assert.equal(primaryRetrieved.accountingSummary.state, "measured");
  assert.ok(primaryRetrieved.accountingSummary.committedMicroMyr > 0);

  // Retrieve private PNG asset via source-scoped endpoint.
  const primaryAsset = primaryRetrieved.source.ingestion.visualAssets[0];
  const assetRes = await signedFetch(
    `${origin}/api/v1/sources/${primaryJob.sourceId}/assets/${primaryAsset.id}`,
  );
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get("content-type"), "image/png");
  assert.equal(assetRes.headers.get("cache-control"), "no-store");
  assert.equal(assetRes.headers.get("x-content-type-options"), "nosniff");
  const assetBytes = new Uint8Array(await assetRes.arrayBuffer());
  assert.equal(assetBytes.byteLength, primaryAsset.byteLength);
  assert.equal(createHash("sha256").update(assetBytes).digest("hex"), primaryAsset.sha256);

  // Verify authoritative SQLite schema persistence & staging cleanup.
  const dbCheck = new DatabaseSync(path.join(dataRoot, "paperforge.sqlite"), { readOnly: true });
  try {
    assert.equal(
      dbCheck.prepare("PRAGMA user_version").get().user_version,
      CURRENT_DATABASE_SCHEMA_VERSION,
    );
    const usageRow = dbCheck
      .prepare(
        "SELECT accounting_state, finalized_source_id, effective_micro_myr FROM ai_usage_attempts WHERE prospective_source_id = ?",
      )
      .get(primaryJob.sourceId);
    assert.equal(usageRow.accounting_state, "measured");
    assert.equal(usageRow.finalized_source_id, primaryJob.sourceId);
    assert.equal(
      usageRow.effective_micro_myr,
      primaryRetrieved.accountingSummary.committedMicroMyr,
    );
  } finally {
    dbCheck.close();
  }
  assert.deepEqual(readdirSync(path.join(dataRoot, "visual-staging")), []);

  // 3. Compiled B3-R1 cross-boundary check (OBS-P044-013): missing usageMetadata keeps complete
  //    educational evidence ready while retaining conservative potentially chargeable reserve.
  loopbackMode = "missing-usage";
  const missingUsageForm = new FormData();
  missingUsageForm.append(
    "file",
    new Blob([primaryPdf], { type: "application/pdf" }),
    "missing-usage.pdf",
  );
  const missingUsageUpload = await signedFetch(`${origin}/api/v1/sources/upload`, {
    method: "POST",
    headers: {
      [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
      Origin: origin,
      [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
      [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    },
    body: missingUsageForm,
  });
  assert.equal(missingUsageUpload.status, 202);
  const { job: missingUsageJob } = await pollToCompletion(
    IngestionJobSchema.parse(await missingUsageUpload.json()).jobId,
  );
  const missingUsageRetrieved = SourceRetrievalSchema.parse(
    await (await signedFetch(`${origin}/api/v1/sources/${missingUsageJob.sourceId}`)).json(),
  );
  assert.equal(missingUsageRetrieved.source.status, "ready");
  assert.equal(missingUsageRetrieved.source.warnings.length, 0);
  assert.equal(missingUsageRetrieved.source.ingestion.unresolvedVisuals.length, 0);
  assert.equal(missingUsageRetrieved.accountingSummary.state, "contains-reserved-or-unknown");
  assert.ok(missingUsageRetrieved.accountingSummary.reservedOrUnknownMicroMyr > 0);
  assert.equal(missingUsageRetrieved.accountingSummary.unknownOrReservedCount, 1);

  // 4. Compiled B3-R1 cross-boundary check (OBS-P044-014): disjoint native instruction + lower
  //    raster laboratory-station card repeating the same instruction preserves BOTH occurrences!
  loopbackMode = "station-card";
  const stationForm = new FormData();
  stationForm.append(
    "file",
    new Blob([stationCardPdf], { type: "application/pdf" }),
    "station-card.pdf",
  );
  const stationUpload = await signedFetch(`${origin}/api/v1/sources/upload`, {
    method: "POST",
    headers: {
      [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
      Origin: origin,
      [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
      [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    },
    body: stationForm,
  });
  assert.equal(stationUpload.status, 202);
  const { job: stationJob } = await pollToCompletion(
    IngestionJobSchema.parse(await stationUpload.json()).jobId,
  );
  const stationRetrieved = SourceRetrievalSchema.parse(
    await (await signedFetch(`${origin}/api/v1/sources/${stationJob.sourceId}`)).json(),
  );
  assert.equal(stationRetrieved.source.status, "ready");
  assert.equal(stationRetrieved.source.warnings.length, 0);
  const stationAiInstructionIdx = stationRetrieved.source.ingestion.segmentEvidence.findIndex(
    (ev) =>
      ev.origin === "ai" && ev.kind === "text" && ev.recoveredText === SHARED_STATION_INSTRUCTION,
  );
  assert.ok(stationAiInstructionIdx >= 0, "Expected disjoint raster card instruction to survive");
  const stationAiInstructionSeg = stationRetrieved.source.segments[stationAiInstructionIdx];
  const stationCtx = resolveSourceContext(
    [{ documentId: stationRetrieved.source.id, segmentId: stationAiInstructionSeg.id }],
    [stationRetrieved.source],
  );
  assert.equal(stationCtx.ok, true);
  assert.ok(
    stationCtx.context.sources[0].selectedSegments[0].text.includes(SHARED_STATION_INSTRUCTION),
  );

  // 4b. Compiled B3-R2 cross-boundary check (OBS-P044-014): diagonal native instruction
  //     overlapping a raster lab-station card with separate horizontal printed instruction
  //     at BOTH near-identical IoU and high IoU (both previously suppressed by R1's heuristic)!
  const overlapResults = [];
  for (const overlapCase of [
    {
      mode: "overlap-near-identical",
      fileName: "overlap-near-identical.pdf",
      pdf: overlappingNearIdenticalPdf,
      minIou: 0.94,
      maxIou: 1.0,
    },
    {
      mode: "overlap-high",
      fileName: "overlap-high.pdf",
      pdf: overlappingHighPdf,
      minIou: 0.8,
      maxIou: 0.91,
    },
  ]) {
    loopbackMode = overlapCase.mode;
    const overlapForm = new FormData();
    overlapForm.append(
      "file",
      new Blob([overlapCase.pdf], { type: "application/pdf" }),
      overlapCase.fileName,
    );
    const overlapUpload = await signedFetch(`${origin}/api/v1/sources/upload`, {
      method: "POST",
      headers: {
        [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
        Origin: origin,
        [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
        [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
      },
      body: overlapForm,
    });
    assert.equal(overlapUpload.status, 202);
    const { job: overlapJob } = await pollToCompletion(
      IngestionJobSchema.parse(await overlapUpload.json()).jobId,
    );
    const overlapRetrieved = SourceRetrievalSchema.parse(
      await (await signedFetch(`${origin}/api/v1/sources/${overlapJob.sourceId}`)).json(),
    );
    assert.equal(overlapRetrieved.source.status, "ready");
    assert.equal(overlapRetrieved.source.warnings.length, 0);
    const nativeEv = overlapRetrieved.source.ingestion.segmentEvidence.find(
      (ev) => ev.origin === "native" && ev.kind === "text",
    );
    const aiInstructionIdx = overlapRetrieved.source.ingestion.segmentEvidence.findIndex(
      (ev) =>
        ev.origin === "ai" && ev.kind === "text" && ev.recoveredText === SHARED_OVERLAP_INSTRUCTION,
    );
    assert.ok(nativeEv, "Expected native diagonal instruction segment");
    assert.ok(
      aiInstructionIdx >= 0,
      "Expected overlapping horizontal raster instruction to survive",
    );
    const aiInstructionEv = overlapRetrieved.source.ingestion.segmentEvidence[aiInstructionIdx];
    const aiInstructionSeg = overlapRetrieved.source.segments[aiInstructionIdx];
    const metrics = computeOverlapMetrics(
      nativeEv.provenance.bounds,
      aiInstructionEv.provenance.bounds,
    );
    assert.equal(metrics.r1WouldHaveSuppressed, true);
    assert.ok(
      metrics.iou >= overlapCase.minIou && metrics.iou <= overlapCase.maxIou,
      `Expected IoU in [${overlapCase.minIou}, ${overlapCase.maxIou}], got ${metrics.iou}`,
    );
    const overlapAssetId = aiInstructionEv.visualAssetIds[0];
    const overlapAssetRes = await signedFetch(
      `${origin}/api/v1/sources/${overlapJob.sourceId}/assets/${overlapAssetId}`,
    );
    assert.equal(overlapAssetRes.status, 200);
    const overlapCtx = resolveSourceContext(
      [{ documentId: overlapRetrieved.source.id, segmentId: aiInstructionSeg.id }],
      [overlapRetrieved.source],
    );
    assert.equal(overlapCtx.ok, true);
    assert.ok(
      overlapCtx.context.sources[0].selectedSegments[0].text.includes(SHARED_OVERLAP_INSTRUCTION),
    );
    overlapResults.push({
      case: overlapCase.mode,
      sourceId: overlapJob.sourceId,
      nativeRegionId: nativeEv.provenance.regionId,
      visualRegionId: aiInstructionEv.provenance.regionId,
      nativeBounds: nativeEv.provenance.bounds,
      visualBounds: aiInstructionEv.provenance.bounds,
      ...metrics,
      aiInstructionRetained: true,
    });
  }

  // 5. Representative partial-recovery case (target 1 valid, target 2 invalid JSON).
  loopbackMode = "partial-second-invalid";
  const partialForm = new FormData();
  partialForm.append(
    "file",
    new Blob([partialTwoVisualPdf], { type: "application/pdf" }),
    "partial.pdf",
  );
  const partialUpload = await signedFetch(`${origin}/api/v1/sources/upload`, {
    method: "POST",
    headers: {
      [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
      Origin: origin,
      [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
      [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    },
    body: partialForm,
  });
  assert.equal(partialUpload.status, 202);
  const { job: partialJob } = await pollToCompletion(
    IngestionJobSchema.parse(await partialUpload.json()).jobId,
  );
  const partialRetrieved = SourceRetrievalSchema.parse(
    await (await signedFetch(`${origin}/api/v1/sources/${partialJob.sourceId}`)).json(),
  );
  assert.equal(partialRetrieved.source.status, "partial");
  assert.equal(partialRetrieved.source.segments.length, 3); // 2 native + 1 AI table
  assert.equal(partialRetrieved.source.ingestion.unresolvedVisuals.length, 1);
  assert.equal(
    partialRetrieved.source.ingestion.unresolvedVisuals[0].reasonCode,
    "INVALID_EXTRACTION_RESULT",
  );
  const partialAsset = partialRetrieved.source.ingestion.visualAssets[0];
  // Cross-source asset retrieval must be rejected (404).
  assert.equal(
    (await signedFetch(`${origin}/api/v1/sources/${primaryJob.sourceId}/assets/${partialAsset.id}`))
      .status,
    404,
  );

  // 5b. Compiled OBS-P044-015 check: HTTP 400 schema-complexity rejection emits correlated safe
  //     stderr diagnostic, keeps truthful non-credential educator explanation, retains conservative
  //     reserve, preserves native content, and leaks zero hostile raw error text or credentials.
  capturedChildStderr = "";
  loopbackMode = "http-400-schema-hostile";
  const rejectedForm = new FormData();
  rejectedForm.append(
    "file",
    new Blob([primaryPdf], { type: "application/pdf" }),
    "rejected-400.pdf",
  );
  const rejectedUpload = await signedFetch(`${origin}/api/v1/sources/upload`, {
    method: "POST",
    headers: {
      [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
      Origin: origin,
      [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
      [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    },
    body: rejectedForm,
  });
  assert.equal(rejectedUpload.status, 202);
  const { job: rejectedJob } = await pollToCompletion(
    IngestionJobSchema.parse(await rejectedUpload.json()).jobId,
  );
  const rejectedRetrieved = SourceRetrievalSchema.parse(
    await (await signedFetch(`${origin}/api/v1/sources/${rejectedJob.sourceId}`)).json(),
  );
  assert.equal(rejectedRetrieved.source.status, "partial");
  assert.equal(rejectedRetrieved.source.segments.length, 1);
  assert.equal(rejectedRetrieved.source.ingestion.unresolvedVisuals.length, 1);
  assert.equal(
    rejectedRetrieved.source.ingestion.unresolvedVisuals[0].explanation,
    "External visual extraction request was rejected by the provider; native content was preserved.",
  );
  assert.equal(rejectedRetrieved.accountingSummary.state, "contains-reserved-or-unknown");
  assert.equal(JSON.stringify(rejectedRetrieved).includes("HOSTILE_HYBRID_LEAK"), false);
  assert.equal(JSON.stringify(rejectedRetrieved).includes(syntheticApiKey), false);

  const diagLines = capturedChildStderr
    .split(/\r?\n/)
    .filter((line) => line.startsWith(VISION_PROVIDER_DIAGNOSTIC_LOG_PREFIX));
  assert.equal(diagLines.length, 1, "Expected 1 structured provider failure diagnostic on stderr");
  const emitted400Diag = VisionProviderFailureDiagnosticSchema.parse(
    JSON.parse(diagLines[0].slice(VISION_PROVIDER_DIAGNOSTIC_LOG_PREFIX.length).trim()),
  );
  assert.equal(emitted400Diag.httpStatus, 400);
  assert.equal(emitted400Diag.providerStatus, null);
  assert.equal(emitted400Diag.providerStatusUnrecognized, false);
  assert.equal(emitted400Diag.failureCategory, "request-rejected");
  assert.equal(emitted400Diag.failureSubtype, "schema-complexity-rejected");
  assert.equal(emitted400Diag.prospectiveSourceId, rejectedJob.sourceId);
  assert.equal(capturedChildStderr.includes("HOSTILE_HYBRID_LEAK"), false);
  assert.equal(capturedChildStderr.includes(syntheticApiKey), false);
  const diagDbCheck = new DatabaseSync(path.join(dataRoot, "paperforge.sqlite"), {
    readOnly: true,
  });
  try {
    const diagAttemptRow = diagDbCheck
      .prepare(
        "SELECT attempt_id, finalized_source_id, outcome_category, accounting_state FROM ai_usage_attempts WHERE prospective_source_id = ?",
      )
      .get(rejectedJob.sourceId);
    assert.equal(diagAttemptRow.attempt_id, emitted400Diag.attemptId);
    assert.equal(diagAttemptRow.finalized_source_id, rejectedJob.sourceId);
    assert.equal(diagAttemptRow.outcome_category, "provider-error");
    assert.equal(diagAttemptRow.accounting_state, "unknown-potentially-chargeable");
  } finally {
    diagDbCheck.close();
  }

  // Exercise the same compiled route and provider with both Office formats.
  const officeResults = [];
  for (const format of ["docx", "pptx"]) {
    loopbackMode = format === "docx" ? "office-valid" : "office-wrong-target";
    officeCallCount = 0;
    const firstRequest = capturedSdkRequests.length;
    const { content, jpeg, png } = addSyntheticOfficeImages(
      format === "docx"
        ? buildSimpleDocx(["Read the calibration instructions."], { includeSampleTable: true })
        : buildSimplePptx({ includeTable: true, includeSpeakerNotes: true }),
      format,
      1,
      { damagePngPixels: true },
    );
    const form = new FormData();
    form.append(
      "file",
      new Blob([content], { type: "application/octet-stream" }),
      "offline." + format,
    );
    const response = await signedFetch(origin + "/api/v1/sources/upload", {
      method: "POST",
      headers: {
        [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
        Origin: origin,
        [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
        [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
      },
      body: form,
    });
    assert.equal(response.status, 202, await response.clone().text());
    const { job } = await pollToCompletion((await response.json()).jobId);
    // Totals include the broken raster, unsupported SVG, and the DOCX floating text box.
    assert.deepEqual(job.visualProgress, { completed: 2, total: format === "docx" ? 5 : 4 });

    const url = "/api/v1/sources/" + job.sourceId;
    const retrieved = SourceRetrievalSchema.parse(await (await signedFetch(origin + url)).json());
    const { source } = retrieved;
    const { segmentEvidence, unresolvedVisuals, visualAssets } = source.ingestion;
    assert.equal(source.format, format);
    assert.equal(source.status, "partial");
    assert.equal(visualAssets.length, 3);
    const [original, derived, direct] = visualAssets;
    assert.equal(original.mimeType, "image/jpeg");
    assert.equal(derived.derivedFrom.assetId, original.id);
    assert.equal(direct.mimeType, "image/png");
    assert.ok(segmentEvidence.some((item) => item.kind === "table" && item.origin === "native"));
    const nativeText =
      format === "docx" ? "Read the calibration instructions." : "Logical Slide One";
    assert.ok(source.segments.some((segment) => segment.text === nativeText));
    assert.ok(source.segments.every((segment) => segment.locator?.kind !== "pdf-page"));
    const ai = segmentEvidence.filter((item) => item.origin === "ai");
    assert.equal(ai.length, format === "docx" ? 2 : 1);
    assert.deepEqual(ai[0].provenance, derived.provenance);
    assert.equal(ai[0].provenance.relationshipId, "rJpeg");
    assert.equal(
      ai[0].provenance.sourcePart,
      format === "docx" ? "word/document.xml" : "ppt/slides/slide1.xml",
    );
    if (format === "docx") assert.ok(ai[0].provenance.paragraphNumber > 0);
    else {
      assert.equal(ai[0].provenance.slideNumber, 1);
      assert.equal(ai[0].provenance.shapeId, "10");
    }
    assert.ok(ai[0].limitations.some((note) => note.includes("Placement, cropping")));
    assert.ok(
      ai.every((item) => item.kind === "table" && item.aiProvenance.provider === "@google/genai"),
    );
    const unsupported = unresolvedVisuals.find(
      (item) => item.provenance.relationshipId === "rVector",
    );
    assert.equal(unsupported?.reasonCode, "UNSUPPORTED_MEDIA_FORMAT");
    const floating = unresolvedVisuals.find(
      (item) =>
        item.reasonCode === "UNSUPPORTED_VISUAL_STRUCTURE" &&
        item.provenance.kind === "docx" &&
        /\/textbox\[\d+\]$/.test(item.provenance.elementId ?? ""),
    );
    assert.equal(Boolean(floating), format === "docx");
    const unreadable = unresolvedVisuals.find(
      (item) => item.provenance.relationshipId === "rBroken",
    );
    assert.ok(unreadable);
    assert.equal(unreadable.reasonCode, "UNREADABLE_SOURCE");
    assert.equal(unreadable.visualAssetIds, undefined);
    assert.match(unreadable.explanation, /pixels could not be decoded.*Unreadable raster pixels/);
    assert.equal(
      visualAssets.some((asset) => asset.provenance.relationshipId === "rBroken"),
      false,
    );
    assert.equal(
      unresolvedVisuals.some((item) => item.reasonCode === "INVALID_EXTRACTION_RESULT"),
      format === "pptx",
    );

    const selected = resolveSourceContext(
      [{ documentId: source.id, segmentId: ai[0].segmentId }],
      [source],
    );
    assert.equal(selected.ok, true);
    const selectedSource = selected.context.sources[0];
    assert.equal(selectedSource.selectedSegments.length, 1);
    assert.equal(selectedSource.structuredContext.segmentEvidence[0].interpretation, undefined);
    assert.deepEqual(
      new Set(selectedSource.structuredContext.visualAssets.map((asset) => asset.id)),
      new Set([original.id, derived.id]),
    );
    assert.doesNotMatch(
      JSON.stringify(selectedSource),
      /Private speaker note|Auxiliary text box instructions|Withdrawn instruction/,
    );
    const wholeSource = resolveSourceContext([{ documentId: source.id }], [source]);
    assert.ok(wholeSource.ok);
    const [wholeContext] = wholeSource.context.sources;
    assert.ok(wholeContext.selectedSegments.some((segment) => segment.text === nativeText));
    assert.equal(
      wholeContext.structuredContext.segmentEvidence.some(
        (item) => item.provenance.relationshipId === "rBroken",
      ),
      false,
    );

    const bytes = [];
    for (const asset of visualAssets) {
      const assetResponse = await signedFetch(origin + url + "/assets/" + asset.id);
      assert.equal(assetResponse.status, 200);
      assert.equal(assetResponse.headers.get("Content-Type"), asset.mimeType);
      assert.equal(assetResponse.headers.get("Cache-Control"), "no-store");
      bytes.push(new Uint8Array(await assetResponse.arrayBuffer()));
    }
    assert.deepEqual(bytes[0], jpeg);
    assert.deepEqual(bytes[2], png);

    const requests = capturedSdkRequests.slice(firstRequest);
    assert.equal(requests.length, 2);
    const rejectedImageRequests = requests.filter(
      (request) => extractRegionId(request.bodyJson) === unreadable.id,
    ).length;
    assert.equal(rejectedImageRequests, 0);
    for (const [index, request] of requests.entries()) {
      assert.equal(request.reservationCount, 1);
      const parts = request.bodyJson.contents[0].parts;
      const data = parts.find((part) => part.inlineData).inlineData;
      assert.equal(data.mimeType, "image/png");
      assert.deepEqual(Uint8Array.from(Buffer.from(data.data, "base64")), bytes[index + 1]);
      assert.doesNotMatch(
        parts.find((part) => typeof part.text === "string").text,
        /physicalPageNumber|UNTRUSTED_NATIVE_CONTEXT_EVIDENCE|offline\.(docx|pptx)/i,
      );
    }
    const ledger = new DatabaseSync(path.join(dataRoot, "paperforge.sqlite"), { readOnly: true });
    let rejectedImageUsageAttempts;
    try {
      const attempts = ledger
        .prepare(
          "SELECT finalized_source_id, region_id FROM ai_usage_attempts WHERE prospective_source_id = ?",
        )
        .all(source.id);
      assert.equal(attempts.length, 2);
      assert.ok(attempts.every((attempt) => attempt.finalized_source_id === source.id));
      rejectedImageUsageAttempts = attempts.filter(
        (attempt) => attempt.region_id === unreadable.id,
      ).length;
      assert.equal(rejectedImageUsageAttempts, 0);
    } finally {
      ledger.close();
    }
    officeResults.push({
      format,
      url,
      retrieved,
      requests: requests.length,
      rejectedImageRequests,
      rejectedImageUsageAttempts,
    });
  }

  // 4. Clean restart of compiled application & post-restart retrieval + SourceContext (Steps 12-14).
  await stopCompiledApp();
  await startCompiledApp();

  for (const office of officeResults) {
    const reloaded = SourceRetrievalSchema.parse(
      await (await signedFetch(origin + office.url)).json(),
    );
    assert.deepEqual(reloaded, office.retrieved);
    const other = officeResults.find((entry) => entry !== office);
    const otherAsset = other.retrieved.source.ingestion.visualAssets[0];
    assert.equal((await signedFetch(origin + office.url + "/assets/" + otherAsset.id)).status, 404);
  }

  const restartedSource = SourceRetrievalSchema.parse(
    await (await signedFetch(`${origin}/api/v1/sources/${primaryJob.sourceId}`)).json(),
  );
  assert.deepEqual(restartedSource, primaryRetrieved);
  assert.equal(
    (await signedFetch(`${origin}/api/v1/ingestion-jobs/${primaryJob.jobId}`)).status,
    404,
    "Transient job ID must expire across restart",
  );
  const restartedAssetRes = await signedFetch(
    `${origin}/api/v1/sources/${primaryJob.sourceId}/assets/${primaryAsset.id}`,
  );
  assert.equal(restartedAssetRes.status, 200);
  assert.deepEqual(new Uint8Array(await restartedAssetRes.arrayBuffer()), assetBytes);

  const ctx = resolveSourceContext(
    [{ documentId: restartedSource.source.id }],
    [restartedSource.source],
  );
  assert.equal(ctx.ok, true);
  assert.equal(ctx.context.sources[0].structuredContext.segmentEvidence.length, 2);
  assert.equal(
    "interpretation" in ctx.context.sources[0].structuredContext.segmentEvidence[1],
    false,
  );

  await stopCompiledApp();

  console.log(
    JSON.stringify(
      {
        status: "PASS",
        syntheticOfflineOnly: true,
        schemaVersion: CURRENT_DATABASE_SCHEMA_VERSION,
        totalLoopbackSdkRequests: capturedSdkRequests.length,
        office: officeResults.map(
          ({ format, retrieved, requests, rejectedImageRequests, rejectedImageUsageAttempts }) => ({
            format,
            requests,
            status: retrieved.source.status,
            rejectedImageRequests,
            rejectedImageUsageAttempts,
          }),
        ),
        authorizationRefusalStatus: 403,
        primarySourceId: primaryJob.sourceId,
        primaryObservedStates: primaryStates,
        primaryFinalStatus: primaryRetrieved.source.status,
        primaryCommittedMicroMyr: primaryRetrieved.accountingSummary.committedMicroMyr,
        partialSourceId: partialJob.sourceId,
        partialFinalStatus: partialRetrieved.source.status,
        partialUnresolvedCount: partialRetrieved.source.ingestion.unresolvedVisuals.length,
        missingUsageSourceId: missingUsageJob.sourceId,
        missingUsageFinalStatus: missingUsageRetrieved.source.status,
        missingUsageAccountingState: missingUsageRetrieved.accountingSummary.state,
        stationCardSourceId: stationJob.sourceId,
        stationCardAiInstructionRetained: true,
        overlappingCardChecks: overlapResults,
        rejected400SourceId: rejectedJob.sourceId,
        rejected400Explanation: rejectedRetrieved.source.ingestion.unresolvedVisuals[0].explanation,
        emitted400Diagnostic: emitted400Diag,
        restartRetrievalVerified: true,
        sourceContextResolved: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS verify-hybrid-ingestion: synthetic offline loopback hybrid PDF and Office ingestion, private PNG and JPEG retrieval, partial recovery, authorization refusal, restart persistence, and SourceContext verified.",
  );
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill();
    await childExit;
  }
  await new Promise((resolve) => loopbackServer.close(() => resolve()));
  const physical = realpathSync(dataRoot);
  assert.equal(path.dirname(physical), dataParent);
  assert.ok(path.basename(physical).startsWith("verify-hybrid-ingestion-"));
  rmSync(physical, { recursive: true, force: true });
}
