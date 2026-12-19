import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(apiRoot, "../..");
const distServicesIndex = path.join(apiRoot, "dist/services/index.js");
const distExtractor = path.join(apiRoot, "dist/services/documents/pdf/extractor.js");
const distWatchdog = path.join(apiRoot, "dist/services/documents/pdf/watchdog-entry.js");
const distWorker = path.join(apiRoot, "dist/services/documents/pdf/worker-entry.js");
const sharedDistIndex = path.join(repoRoot, "packages/shared/dist/index.js");

for (const requiredFile of [
  distServicesIndex,
  distExtractor,
  distWatchdog,
  distWorker,
  sharedDistIndex,
]) {
  if (!existsSync(requiredFile)) {
    throw new Error(
      `Compiled artifact missing (${requiredFile}). Run "pnpm build" before "pnpm verify:pdf-worker".`,
    );
  }
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForProcessExit(pid, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
  return !isProcessAlive(pid);
}

function buildMinimalValidPdf(text) {
  const stream = `BT /F1 14 Tf 1 0 0 1 72 720 Tm (${text}) Tj ET`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  const header = "%PDF-1.4\n";
  let body = header;
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += obj;
  }
  const xrefOffset = Buffer.byteLength(body, "latin1");
  const xrefRows = ["xref", `0 ${objects.length + 1}`, "0000000000 65535 f "];
  for (let i = 1; i <= objects.length; i += 1) {
    xrefRows.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `);
  }
  body += `${xrefRows.join("\n")}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, "latin1"));
}

const originalCwd = process.cwd();
const neutralDir = mkdtempSync(path.join(tmpdir(), "paperforge-compiled-pdf-verify-"));
const trackedPids = new Set();
const trackedChildren = new Set();

function trackPid(pid) {
  if (typeof pid === "number" && pid > 0 && pid !== process.pid) {
    trackedPids.add(pid);
  }
}

try {
  // 1. Switch to a neutral directory outside the repository root BEFORE importing compiled modules.
  process.chdir(neutralDir);
  assert.notEqual(path.resolve(process.cwd()), path.resolve(repoRoot));

  const { resolvePdfJsResourcePaths } = await import(pathToFileURL(distExtractor).href);
  const { createNativePdfDocumentExtractor, getPdfExtractionFailureReason } = await import(
    pathToFileURL(distServicesIndex).href
  );
  const { SourceDocumentSchema } = await import(pathToFileURL(sharedDistIndex).href);

  // 2. Verify package-local PDF.js resource directories resolve independently of CWD.
  const resources = resolvePdfJsResourcePaths();
  for (const dirUrl of [
    resources.cMapUrl,
    resources.standardFontDataUrl,
    resources.iccUrl,
    resources.wasmUrl,
  ]) {
    assert.equal(dirUrl.endsWith("/"), true);
    assert.equal(existsSync(dirUrl), true, `Expected resource directory to exist: ${dirUrl}`);
  }

  // 3. Exercise compiled JS watchdog + worker extraction via plain Node (`dist/*.js`, zero `tsx`).
  const samplePdf = buildMinimalValidPdf("Compiled Node Worker Verification");
  let normalWorkerPid;
  let normalWatchdogPid;
  let normalCanvasStage = false;

  const extractor = createNativePdfDocumentExtractor({
    lifecycleObserver: {
      onWorkerSpawned: ({ pid, watchdogPid }) => {
        normalWorkerPid = pid;
        normalWatchdogPid = watchdogPid;
        trackPid(pid);
        trackPid(watchdogPid);
      },
      onWorkerStage: ({ stage }) => {
        if (stage === "canvas-render-started") {
          normalCanvasStage = true;
        }
      },
    },
  });

  const extracted = await extractor.extract({
    fileName: "compiled-smoke.pdf",
    format: "pdf",
    content: samplePdf,
  });

  assert.equal(SourceDocumentSchema.safeParse(extracted).success, true);
  assert.equal(extracted.status, "ready");
  assert.equal(extracted.segments[0]?.text, "Compiled Node Worker Verification");
  assert.equal(normalCanvasStage, true);
  assert.equal(isProcessAlive(normalWorkerPid), false);
  assert.equal(isProcessAlive(normalWatchdogPid), false);

  // 4. Build an active non-cooperative native Skia Canvas worker (plain .mjs, zero tsx).
  const requireFromApi = createRequire(path.join(apiRoot, "package.json"));
  const canvasEntryUrl = pathToFileURL(requireFromApi.resolve("@napi-rs/canvas")).href;
  const activeCanvasWorkerPath = path.join(neutralDir, "compiled-active-canvas-worker.mjs");
  writeFileSync(
    activeCanvasWorkerPath,
    `
      import { createCanvas } from ${JSON.stringify(canvasEntryUrl)};
      const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
      process.on("message", (msg) => {
        if (msg && msg.type === "start") {
          const canvas = createCanvas(1800, 1800);
          const ctx = canvas.getContext("2d");
          for (let y = 0; y < 1800; y += 20) {
            ctx.fillStyle = "rgb(" + (y % 255) + ", 100, 180)";
            ctx.fillRect(0, y, 1800, 10);
          }
          const initial = canvas.toBuffer("image/png");
          if (initial.byteLength === 0) process.exit(2);
          process.send(
            { type: "stage", jobId, stage: "canvas-render-started", pageNumber: 1 },
            undefined,
            undefined,
            () => {
              while (true) {
                canvas.toBuffer("image/png");
              }
            },
          );
        }
      });
      process.send({ type: "ready", jobId });
    `,
    "utf8",
  );
  const activeCanvasCmd = { command: process.execPath, args: [activeCanvasWorkerPath] };

  // 5. Verify hard deadline termination AFTER confirmed active native Canvas execution.
  let deadlineStageObserved = false;
  let deadlineWorkerPid;
  let deadlineWatchdogPid;

  const deadlineExtractor = createNativePdfDocumentExtractor({
    limits: { nativeExtractionDeadlineMs: 1_800 },
    workerCommand: activeCanvasCmd,
    lifecycleObserver: {
      onWorkerSpawned: ({ pid, watchdogPid }) => {
        deadlineWorkerPid = pid;
        deadlineWatchdogPid = watchdogPid;
        trackPid(pid);
        trackPid(watchdogPid);
      },
      onWorkerStage: ({ stage }) => {
        if (stage === "canvas-render-started") {
          deadlineStageObserved = true;
        }
      },
    },
  });

  let caughtDeadlineErr;
  try {
    await deadlineExtractor.extract({
      fileName: "compiled-deadline.pdf",
      format: "pdf",
      content: samplePdf,
    });
  } catch (err) {
    caughtDeadlineErr = err;
  }

  assert.equal(
    deadlineStageObserved,
    true,
    "Must enter active native Canvas stage before deadline",
  );
  assert.equal(getPdfExtractionFailureReason(caughtDeadlineErr), "EXTRACTION_DEADLINE_EXCEEDED");
  assert.equal(await waitForProcessExit(deadlineWorkerPid, 3_000), true);
  assert.equal(await waitForProcessExit(deadlineWatchdogPid, 3_000), true);

  // 6. Verify abrupt parent-process death (`SIGKILL` / `TerminateProcess`) during active native Canvas execution.
  const parentScriptPath = path.join(neutralDir, "compiled-doomed-parent.mjs");
  writeFileSync(
    parentScriptPath,
    `
      import { createNativePdfDocumentExtractor } from ${JSON.stringify(pathToFileURL(distServicesIndex).href)};
      const pdfBytes = Buffer.from(${JSON.stringify(Buffer.from(samplePdf).toString("base64"))}, "base64");
      let watchdogPid;
      let workerPid;
      const extractor = createNativePdfDocumentExtractor({
        limits: { nativeExtractionDeadlineMs: 30_000 },
        workerCommand: ${JSON.stringify(activeCanvasCmd)},
        lifecycleObserver: {
          onWatchdogSpawned: (info) => { watchdogPid = info.watchdogPid; },
          onWorkerSpawned: (info) => { workerPid = info.pid; },
          onWorkerStage: (info) => {
            if (info.stage === "canvas-render-started") {
              process.stdout.write(JSON.stringify({ ready: true, watchdogPid, workerPid }) + "\\n");
            }
          },
        },
      });
      extractor.extract({ fileName: "compiled-parent-loss.pdf", format: "pdf", content: pdfBytes }).catch(() => {});
    `,
    "utf8",
  );

  const doomedParent = spawn(process.execPath, [parentScriptPath], {
    cwd: neutralDir,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  trackedChildren.add(doomedParent);
  trackPid(doomedParent.pid);

  const { watchdogPid: orphanWatchdogPid, workerPid: orphanWorkerPid } = await new Promise(
    (resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for compiled doomed parent active Canvas stage")),
        10_000,
      );
      let buf = "";
      doomedParent.stdout.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl >= 0) {
          const parsed = JSON.parse(buf.slice(0, nl).trim());
          if (parsed.ready && parsed.watchdogPid && parsed.workerPid) {
            clearTimeout(timer);
            resolve(parsed);
          }
        }
      });
      doomedParent.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Compiled doomed parent exited prematurely (${String(code)})`));
      });
    },
  );

  trackPid(orphanWatchdogPid);
  trackPid(orphanWorkerPid);
  assert.equal(isProcessAlive(orphanWorkerPid), true);
  assert.equal(isProcessAlive(orphanWatchdogPid), true);

  doomedParent.kill("SIGKILL");
  assert.equal(await waitForProcessExit(doomedParent.pid, 3_000), true);
  assert.equal(await waitForProcessExit(orphanWorkerPid, 4_000), true);
  assert.equal(await waitForProcessExit(orphanWatchdogPid, 4_000), true);

  console.log(
    "PASS verify-pdf-worker: neutral-CWD resource resolution, compiled extraction, active-Canvas deadline kill, and abrupt parent-loss cleanup verified.",
  );
} finally {
  process.chdir(originalCwd);
  for (const child of trackedChildren) {
    try {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    } catch {
      // Ignore already-exited processes
    }
  }
  for (const pid of trackedPids) {
    if (isProcessAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Ignore ESRCH
      }
    }
  }
  rmSync(neutralDir, { recursive: true, force: true });
}
