import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  IngestionJobSchema,
  SourceListSchema,
  SourceReferenceListSchema,
  SourceRetrievalSchema,
} from "@paperforge/shared";
import { createApp } from "../dist/app.js";
import { parseEnv } from "../dist/config/env.js";
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  openLocalPersistence,
} from "../dist/infrastructure/database/index.js";
import { runAsOwner } from "../dist/infrastructure/database/ownership.js";
import { createIngestionRuntime } from "../dist/ingestion-runtime.js";
import { createAuthService, seedAccounts } from "../dist/services/auth.js";
import { resolveSourceContext } from "../dist/services/index.js";
import {
  buildSyntheticPdf,
  makePatternedRgbImage,
  pdfImageOp,
  pdfTextOp,
} from "../tests/helpers/synthetic-pdf.ts";
import { buildSimpleDocx } from "../tests/helpers/synthetic-docx.ts";
import { addSyntheticOfficeImages } from "../tests/helpers/synthetic-office-images.ts";
import { buildSimplePptx } from "../tests/helpers/synthetic-pptx.ts";
import { signInVerifier, verifierAdminEnv } from "./verifier-auth.mjs";

const root = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const dataParent = path.join(root, ".data");
mkdirSync(dataParent, { recursive: true });
assert.equal(realpathSync(dataParent), dataParent, "Expected physical .data under the repository");
const dataRoot = mkdtempSync(path.join(dataParent, "verify-ingestion-"));
const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const host = "127.0.0.1";
const intent = { "X-PaperForge-Intent": "ingestion" };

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

let server;
let exit;
let origin;
let signedFetch;
async function start() {
  const port = await freePort();
  const token = randomUUID();
  server = fork(entry, ["--integrated"], {
    cwd: root,
    env: {
      ...process.env,
      ...verifierAdminEnv,
      HOST: host,
      PORT: String(port),
      DATA_DIR: ".data/" + path.basename(dataRoot),
      PAPERFORGE_DEV_INSTANCE_TOKEN: token,
    },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  exit = new Promise((resolve) => server.once("exit", (code, signal) => resolve({ code, signal })));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("PaperForge readiness timed out.")), 10_000);
    server.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("PaperForge exited before readiness."));
    });
    server.on("message", (msg) => {
      if (msg?.type === "paperforge:ready" && msg.token === token) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  origin = "http://" + host + ":" + port;
  assert.equal((await fetch(origin + "/ingestion")).status, 200);
  signedFetch = await signInVerifier(fetch, origin);
}

async function stop() {
  server.send({ type: "paperforge:shutdown", signal: "SIGTERM" });
  assert.deepEqual(await exit, { code: 0, signal: null });
  server = undefined;
}

async function ingest(name, bytes, mimeType = "application/pdf") {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mimeType }), name);
  const res = await signedFetch(origin + "/api/v1/sources/upload", {
    method: "POST",
    headers: { ...intent, Origin: origin },
    body: form,
  });
  assert.equal(res.status, 202, await res.clone().text());
  const admitted = IngestionJobSchema.parse(await res.json());
  const location = "/api/v1/ingestion-jobs/" + admitted.jobId;
  assert.equal(res.headers.get("Location"), location);
  const states = new Set([admitted.status]);
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const response = await signedFetch(origin + location, { signal: AbortSignal.timeout(2000) });
    assert.equal(response.status, 200);
    const job = IngestionJobSchema.parse(await response.json());
    states.add(job.status);
    if (job.status === "completed") {
      console.log(
        name + " job " + job.jobId + " " + [...states].join(" → ") + " source " + job.sourceId,
      );
      return job;
    }
    assert.ok(job.status !== "failed" && job.status !== "cancelled", JSON.stringify(job));
    await delay(30);
  }
  throw new Error("Timed out waiting for job " + admitted.jobId);
}

async function retrieve(id) {
  const response = await signedFetch(origin + "/api/v1/sources/" + id);
  assert.equal(response.status, 200);
  return SourceRetrievalSchema.parse(await response.json()).source;
}

const textPdf = buildSyntheticPdf([
  { operations: [pdfTextOp("PaperForge demonstration page one", 72, 700, 16)] },
  { operations: [pdfTextOp("Independent statement on page two", 72, 700, 16)] },
]);
const diagram = makePatternedRgbImage("Im1", 160, 100, "diagram-mixed");
const mixedPdf = buildSyntheticPdf([
  {
    operations: [
      pdfTextOp("A labeled diagram supports this explanation.", 72, 702, 16),
      pdfImageOp("Im1", 100, 350, 350, 230),
    ],
    images: [diagram],
  },
]);
const scan = makePatternedRgbImage("Im1", 300, 390, "diagram-mixed");
const imagePdf = buildSyntheticPdf([
  { operations: [pdfImageOp("Im1", 0, 0, 612, 792)], images: [scan] },
]);
const simpleDocx = buildSimpleDocx(
  ["PaperForge compiled DOCX paragraph one", "Use the table below to verify readings."],
  { includeSampleTable: true },
);
const simplePptx = buildSimplePptx({
  reordered: true,
  includeTable: true,
  includeBlankSlide: true,
  includeSpeakerNotes: true,
});
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const imported = [];

function verifyOriginal(source, bytes) {
  const db = new DatabaseSync(path.join(dataRoot, "paperforge.sqlite"), { readOnly: true });
  try {
    assert.equal(
      db.prepare("PRAGMA user_version").get().user_version,
      CURRENT_DATABASE_SCHEMA_VERSION,
    );
    const row = db
      .prepare("SELECT payload, original_file_key FROM source_documents WHERE id = ?")
      .get(source.id);
    assert.deepEqual(JSON.parse(row.payload), source);
    assert.match(row.original_file_key, /^[a-f0-9-]{36}$/);
    assert.deepEqual(
      readFileSync(path.join(dataRoot, "sources", row.original_file_key)),
      Buffer.from(bytes),
    );
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS count FROM source_visual_assets WHERE source_id = ?")
        .get(source.id).count,
      0,
    );
    assert.equal(source.ingestion?.visualAssets?.length ?? 0, 0);
    return row.original_file_key;
  } finally {
    db.close();
  }
}

try {
  await start();
  for (const [name, content, status, mimeType] of [
    ["two-pages.pdf", textPdf, "ready", "application/pdf"],
    ["mixed.pdf", mixedPdf, "partial", "application/pdf"],
    ["image-only.pdf", imagePdf, "unusable", "application/pdf"],
    ["reimport.pdf", textPdf, "ready", "application/pdf"],
    ["sample.docx", simpleDocx, "ready", DOCX_MIME],
    ["sample.pptx", simplePptx, "ready", PPTX_MIME],
  ]) {
    const job = await ingest(name, content, mimeType);
    const source = await retrieve(job.sourceId);
    assert.equal(source.status, status);
    const key = verifyOriginal(source, content);
    imported.push({ job, source, content, key });
    console.log(
      JSON.stringify({
        name,
        format: source.format,
        status,
        pages: source.segments.map(({ text, locator }) => ({ text, locator })),
        warnings: source.warnings.map(({ code }) => code),
        unresolved: source.ingestion?.unresolvedVisuals.length,
        sha256: createHash("sha256").update(content).digest("hex"),
      }),
    );
  }
  const [text, mixed, image, reimport, docx, pptx] = imported;
  assert.equal(docx.source.format, "docx");
  assert.equal(docx.source.segments.length, 3);
  assert.equal(docx.source.segments[0].locator?.kind, "docx-paragraph");
  assert.equal(docx.source.segments[2].locator, undefined);
  assert.equal(docx.source.ingestion?.segmentEvidence[2]?.kind, "table");
  assert.equal(pptx.source.format, "pptx");
  assert.equal(pptx.source.segments.length, 3);
  assert.equal(pptx.source.segments[0].locator?.kind, "pptx-slide");
  assert.equal(pptx.source.segments[0].locator?.slideNumber, 1);
  assert.equal(
    pptx.source.ingestion?.segmentEvidence[0]?.provenance.sourcePart,
    "ppt/slides/slide2.xml",
  );
  assert.equal(pptx.source.ingestion?.segmentEvidence[1]?.kind, "table");
  assert.equal(pptx.source.ingestion?.auxiliaryContent.length, 1);
  assert.equal(pptx.source.ingestion?.auxiliaryContent[0]?.kind, "speaker-notes");
  assert.deepEqual(
    text.source.segments.map(({ locator }) => locator?.pageNumber),
    [1, 2],
  );
  assert.match(text.source.segments[1].text, /statement on page two/);
  assert.ok(
    mixed.source.segments.length &&
      mixed.source.warnings.length &&
      mixed.source.ingestion.unresolvedVisuals.length,
  );
  assert.equal(image.source.segments.length, 0);
  assert.ok(image.source.warnings.some(({ code }) => code === "NO_USABLE_TEXT"));
  assert.notEqual(text.source.id, reimport.source.id);
  assert.notEqual(text.key, reimport.key);
  assert.notEqual(text.source.segments[0].id, reimport.source.segments[0].id);
  await stop();
  await start();
  const listResponse = await signedFetch(origin + "/api/v1/sources");
  assert.equal(listResponse.status, 200);
  const { sources, nextCursor } = SourceListSchema.parse(await listResponse.json());
  assert.deepEqual(
    sources.map(({ id }) => id),
    imported.map(({ source }) => source.id).reverse(),
  );
  assert.deepEqual(new Set(sources.map(({ format }) => format)), new Set(["pdf", "docx", "pptx"]));
  assert.equal(nextCursor, undefined);
  for (const { job, content, source, key } of imported) {
    const saved = await retrieve(source.id);
    assert.deepEqual(saved, source);
    assert.equal(verifyOriginal(saved, content), key);
    assert.equal((await signedFetch(origin + "/api/v1/ingestion-jobs/" + job.jobId)).status, 404);
    const context = resolveSourceContext([{ documentId: source.id }], [saved]);
    assert.equal(context.ok, source.status !== "unusable");
    if (context.ok) assert.deepEqual(context.context.sources[0].selectedSegments, saved.segments);
  }
  const lessonSummary = sources.find(({ id }) => id === docx.source.id);
  assert.ok(lessonSummary);
  const lesson = await retrieve(lessonSummary.id);
  const selectedSegment = lesson.segments[2];
  const references = SourceReferenceListSchema.parse([
    { documentId: lessonSummary.id, segmentId: selectedSegment.id },
  ]);
  const selected = resolveSourceContext(references, [lesson]);
  assert.ok(selected.ok);
  assert.deepEqual(selected.context.sources[0].selectedSegments, [selectedSegment]);
  assert.equal(selected.context.sources[0].structuredContext.segmentEvidence[0].kind, "table");
  await stop();
  const local = openLocalPersistence(root, ".data/" + path.basename(dataRoot));
  const env = parseEnv({
    NODE_ENV: "production",
    PAPERFORGE_VISION_MODE: "native-only",
    ...verifierAdminEnv,
  });
  const runtime = createIngestionRuntime({ env, local });
  try {
    const ownerId = await seedAccounts(env, local.repositories);
    const app = createApp(env, {
      ingestion: runtime.routeDependencies,
      auth: createAuthService(local.repositories),
    });
    const appOrigin = `http://${env.HOST}:${env.PORT}`;
    const signedRequest = await signInVerifier(app.request.bind(app), appOrigin);
    for (const [format, base] of [
      ["docx", simpleDocx],
      ["pptx", simplePptx],
    ]) {
      const { content, jpeg } = addSyntheticOfficeImages(base, format);
      const prepared = await runtime.prepareOfficeVisuals({
        format,
        content,
        fileName: `images.${format}`,
      });
      runAsOwner(ownerId, () =>
        local.persistPdfImportWithVisualAssets(prepared, content, () => {}),
      );
      assert.equal(prepared.targets.length, 3);
      const original = prepared.visualAssets.find(
        (asset) => asset.descriptor.mimeType === "image/jpeg",
      );
      assert.ok(original);
      assert.deepEqual(original.bytes, jpeg);
      const derived = prepared.visualAssets.find(
        (asset) => asset.descriptor.kind === "derived-image",
      );
      assert.equal(derived?.descriptor.derivedFrom.assetId, original.assetId);
      const listing = await signedRequest(appOrigin + "/api/v1/sources", {
        headers: { Host: `${env.HOST}:${env.PORT}` },
      });
      assert.equal(listing.status, 200);
      const summary = SourceListSchema.parse(await listing.json()).sources[0];
      assert.equal(summary.id, prepared.document.id);
      assert.equal(summary.retainedVisualCount, prepared.visualAssets.length);
      assert.equal(
        summary.unresolvedVisualCount,
        prepared.document.ingestion.unresolvedVisuals.length,
      );
      for (const { assetId, bytes, descriptor } of prepared.visualAssets) {
        const response = await signedRequest(
          `${appOrigin}/api/v1/sources/${prepared.document.id}/assets/${assetId}`,
          {
            headers: { Host: `${env.HOST}:${env.PORT}` },
          },
        );
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("Content-Type"), descriptor.mimeType);
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
      }
    }
  } finally {
    await runtime.jobs.shutdown();
    local.close();
  }
  console.log(
    "PASS verify-ingestion: native extraction, Office PNG/JPEG preparation and private retrieval, byte-identical originals, SQLite snapshots, reimport, restart, mixed-format source listing, and selected SourceContext.",
  );
} finally {
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill();
    await exit;
  }
  const physical = realpathSync(dataRoot);
  assert.equal(path.dirname(physical), dataParent);
  assert.ok(path.basename(physical).startsWith("verify-ingestion-"));
  rmSync(physical, { recursive: true });
}
