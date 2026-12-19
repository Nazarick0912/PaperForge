import { createHash, randomUUID } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import { openLocalPersistence } from "../../src/infrastructure/database/index.js";
import {
  GEMINI_4_HYDROGEN_MODEL_ID,
  GeminiVisualExtractionService,
  VisionExpenditureGuard,
} from "../../src/services/documents/vision/index.js";

function readArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1 || index + 1 >= process.argv.length) {
    return undefined;
  }
  return process.argv[index + 1];
}

const dbRoot = readArg("--db-root");
const baseUrl = readArg("--base-url");
const nowIso = readArg("--now") ?? "2026-12-06T12:00:00.000Z";
const runRecovery = process.argv.includes("--run-recovery");

if (!dbRoot || !baseUrl) {
  throw new Error("vision-restart-child requires --db-root and --base-url");
}

const canvas = createCanvas(64, 48);
const ctx = canvas.getContext("2d");
ctx.fillStyle = "#ffffff";
ctx.fillRect(0, 0, 64, 48);
ctx.fillStyle = "#1d4ed8";
ctx.fillRect(8, 8, 48, 32);
const pngBuffer = canvas.toBuffer("image/png");
const pngBytes = new Uint8Array(pngBuffer.buffer, pngBuffer.byteOffset, pngBuffer.byteLength);
const sha256 = createHash("sha256").update(pngBytes).digest("hex");

const store = openLocalPersistence(dbRoot);
try {
  const fixedNow = () => new Date(nowIso);
  const guard = new VisionExpenditureGuard({
    ledger: store.usageLedger,
    availableMonthlyBudgetMicroMyr: 10_000_000,
    now: fixedNow,
  });

  const recovery = runRecovery ? guard.recoverAbandonedReservations() : null;
  const service = new GeminiVisualExtractionService({
    liveEnabled: true,
    apiKey: "paperforge-synthetic-restart-test-key",
    modelId: GEMINI_4_HYDROGEN_MODEL_ID,
    usdToMyrRate: 5.0,
    expenditureGuard: guard,
    testEndpointBaseUrl: baseUrl,
  });

  const outcome = await service.extractVisual({
    attemptId: readArg("--attempt-id") ?? randomUUID(),
    jobId: readArg("--job-id") ?? randomUUID(),
    prospectiveSourceId: readArg("--source-id") ?? randomUUID(),
    unresolvedVisualId: randomUUID(),
    regionId: "p1-r1-diagram",
    visualAssetId: randomUUID(),
    visualKind: "embedded-image",
    provenance: {
      kind: "pdf",
      pageNumber: 1,
      granularity: "region",
      regionId: "p1-r1-diagram",
      bounds: { x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.55 },
    },
    pngBytes,
    mimeType: "image/png",
    widthPx: 64,
    heightPx: 48,
    byteLength: pngBytes.byteLength,
    sha256,
    approach: "crop-only",
    liveInferenceAuthorization: {
      authorized: true,
      purpose: "separate-process-durable-fault-regression",
    },
  });

  const month = nowIso.slice(0, 7);
  const monthlySummary = store.usageLedger.getMonthlySummary(month);
  const decSummary = store.usageLedger.getMonthlySummary("2026-12");

  console.log(
    JSON.stringify({
      pid: process.pid,
      status: outcome.status,
      reason: "reason" in outcome ? outcome.reason : null,
      accountingState: outcome.accounting.recorded
        ? outcome.accounting.accountingState
        : outcome.accounting.state,
      hasActiveTransport: guard.hasActiveTransport(),
      isFaulted: guard.isFaulted(),
      unresolvedFaultCount: guard.listUnresolvedExceptionalFaults().length,
      recoveryUnresolvedCount: recovery?.unresolvedExceptionalFaultCount ?? null,
      monthCommittedMicroMyr: monthlySummary.committedMicroMyr,
      monthActiveAttempts: monthlySummary.activeAttemptCount,
      decCommittedMicroMyr: decSummary.committedMicroMyr,
      decActiveAttempts: decSummary.activeAttemptCount,
    }),
  );
} finally {
  store.close();
}
