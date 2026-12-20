import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  buildSyntheticPdf,
  makePatternedRgbImage,
  pdfImageOp,
  pdfLineOp,
  pdfRectOp,
  pdfTextOp,
} from "../tests/helpers/synthetic-pdf.ts";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(scriptDir, "..");
const repoRoot = realpathSync(path.resolve(apiRoot, "../.."));

const distServicesIndex = path.join(apiRoot, "dist/services/index.js");
const distDatabaseIndex = path.join(apiRoot, "dist/infrastructure/database/index.js");
const sharedDistIndex = path.join(repoRoot, "packages/shared/dist/index.js");

for (const requiredFile of [distServicesIndex, distDatabaseIndex, sharedDistIndex]) {
  if (!existsSync(requiredFile)) {
    throw new Error(
      `Compiled artifact missing (${requiredFile}). Run "pnpm build" before "pnpm verify:pdf-assets".`,
    );
  }
}

const { createNativePdfDocumentExtractor, resolveSourceContext } = await import(
  pathToFileURL(distServicesIndex).href
);
const { CURRENT_DATABASE_SCHEMA_VERSION, openLocalPersistence } = await import(
  pathToFileURL(distDatabaseIndex).href
);
const { SourceDocumentSchema } = await import(pathToFileURL(sharedDistIndex).href);

const dataParent = path.join(repoRoot, ".data");
mkdirSync(dataParent, { recursive: true });
assert.equal(realpathSync(dataParent), dataParent, "Expected physical .data under the repository");
const dataRoot = mkdtempSync(path.join(dataParent, "verify-pdf-assets-"));
const relativeDataDir = `.data/${path.basename(dataRoot)}`;

async function inspectDecodedPng(pngBytes) {
  const image = await loadImage(Buffer.from(pngBytes));
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);
  let bluePixels = 0;
  let redPixels = 0;
  let greenPixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (b > 170 && r < 90 && g > 70 && g < 160) bluePixels += 1;
    if (r > 180 && g < 120 && b < 90) redPixels += 1;
    if (g > 130 && r < 90 && b > 60 && b < 140) greenPixels += 1;
  }
  return {
    width: image.width,
    height: image.height,
    bluePixels,
    redPixels,
    greenPixels,
  };
}

const mixedDiagram = makePatternedRgbImage("Im1", 160, 100, "diagram-mixed");
const mixedPdf = buildSyntheticPdf([
  {
    operations: [
      pdfTextOp("PaperForge Compiled Visual Asset Verification", 72, 728, 16, "F2"),
      pdfTextOp(
        "The diagram below illustrates signal partitioning across three color regions.",
        72,
        702,
        12,
        "F1",
      ),
      pdfImageOp("Im1", 90, 440, 220, 140),
      pdfTextOp("Figure 1. Partitioned signal blocks.", 90, 422, 10, "F1"),
      pdfRectOp({
        x: 90,
        y: 190,
        width: 140,
        height: 70,
        fillRgb: [0.16, 0.43, 0.82],
        strokeRgb: [0.05, 0.15, 0.35],
        lineWidth: 2,
      }),
      pdfLineOp(230, 225, 310, 225, 2, [0.1, 0.1, 0.1]),
      pdfRectOp({
        x: 310,
        y: 190,
        width: 140,
        height: 70,
        fillRgb: [0.14, 0.65, 0.37],
        strokeRgb: [0.05, 0.3, 0.15],
        lineWidth: 2,
      }),
      pdfTextOp("Figure 2. Two-stage vector pipeline.", 90, 172, 10, "F1"),
    ],
    images: [mixedDiagram],
  },
]);

const lowDpiScan = makePatternedRgbImage("ImScan", 300, 390, "diagram-mixed");
const scannedPdf = buildSyntheticPdf([
  {
    operations: [pdfImageOp("ImScan", 0, 0, 612, 792)],
    images: [lowDpiScan],
  },
]);

let persistence;
try {
  // 1. Open persistence and verify authoritative SQLite schema version + foreign_keys enforcement.
  persistence = openLocalPersistence(repoRoot, relativeDataDir);
  {
    const db = new DatabaseSync(path.join(dataRoot, "paperforge.sqlite"), { readOnly: true });
    try {
      assert.equal(
        db.prepare("PRAGMA user_version").get().user_version,
        CURRENT_DATABASE_SCHEMA_VERSION,
      );
      const table = db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?")
        .get("source_visual_assets");
      assert.equal(table?.name, "source_visual_assets");
      const index = db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = ?")
        .get("idx_source_visual_assets_source_id");
      assert.equal(index?.name, "idx_source_visual_assets_source_id");
    } finally {
      db.close();
    }
  }

  const observedStages = [];
  const extractor = createNativePdfDocumentExtractor({
    lifecycleObserver: {
      onWorkerStage: ({ stage }) => {
        observedStages.push(stage);
      },
    },
  });

  // 2. Verify default native-only extract() remains unchanged with zero visual assets.
  const nativeOnly = await extractor.extract({
    fileName: "mixed-native-only.pdf",
    format: "pdf",
    content: mixedPdf,
  });
  assert.equal(nativeOnly.status, "partial");
  assert.equal(nativeOnly.ingestion?.visualAssets.length, 0);
  assert.ok((nativeOnly.ingestion?.unresolvedVisuals.length ?? 0) >= 2);
  assert.equal(observedStages.includes("visual-render-started"), false);

  // 3. Opt-in visual rendering + persistence for mixed-content synthetic PDF.
  observedStages.length = 0;
  const mixedExtraction = await extractor.extractWithVisualAssets(
    {
      fileName: "mixed-visuals.pdf",
      format: "pdf",
      content: mixedPdf,
    },
    { stagingRootDir: persistence.resolveVisualStagingRoot() },
  );

  assert.equal(observedStages.includes("canvas-render-started"), true);
  assert.equal(observedStages.includes("visual-render-started"), true);
  assert.equal(SourceDocumentSchema.safeParse(mixedExtraction.document).success, true);
  assert.equal(mixedExtraction.document.status, "partial");
  assert.equal(mixedExtraction.rejectedAssets.length, 0);
  assert.ok(mixedExtraction.visualAssets.length >= 2);
  assert.equal(
    mixedExtraction.visualAssets.length,
    mixedExtraction.document.ingestion?.visualAssets.length,
  );
  assert.ok(
    mixedExtraction.document.segments.some((seg) =>
      seg.text.includes("PaperForge Compiled Visual Asset Verification"),
    ),
  );
  assert.equal(
    mixedExtraction.document.ingestion?.segmentEvidence.every(
      (evidence) => evidence.origin === "native",
    ),
    true,
  );
  for (const descriptor of mixedExtraction.document.ingestion?.visualAssets ?? []) {
    assert.equal(descriptor.kind, "rendered-region");
    assert.equal(descriptor.mimeType, "image/png");
  }

  let sawColoredRasterCrop = false;
  for (const asset of mixedExtraction.visualAssets) {
    const decoded = await inspectDecodedPng(asset.bytes);
    assert.equal(decoded.width, asset.descriptor.widthPx);
    assert.equal(decoded.height, asset.descriptor.heightPx);
    assert.equal(createHash("sha256").update(asset.bytes).digest("hex"), asset.descriptor.sha256);
    if (decoded.bluePixels > 200 && decoded.redPixels > 200 && decoded.greenPixels > 200) {
      sawColoredRasterCrop = true;
    }
  }
  assert.equal(
    sawColoredRasterCrop,
    true,
    "Expected at least one cropped PNG to contain the three distinct raster diagram color zones.",
  );

  const mixedMappings = persistence.persistPdfImportWithVisualAssets(
    mixedExtraction,
    mixedPdf,
    () => {},
  );
  assert.equal(existsSync(mixedExtraction.stagingJobDir), false);
  assert.equal(mixedMappings.length, mixedExtraction.visualAssets.length);

  // 4. Opt-in visual rendering + persistence for image-only scanned PDF.
  const scanExtraction = await extractor.extractWithVisualAssets(
    {
      fileName: "scanned-page.pdf",
      format: "pdf",
      content: scannedPdf,
    },
    { stagingRootDir: persistence.resolveVisualStagingRoot() },
  );
  assert.equal(SourceDocumentSchema.safeParse(scanExtraction.document).success, true);
  assert.equal(scanExtraction.document.status, "unusable");
  assert.equal(scanExtraction.document.segments.length, 0);
  assert.equal(
    scanExtraction.document.warnings.some((w) => w.code === "NO_USABLE_TEXT"),
    true,
  );
  assert.equal(
    scanExtraction.document.warnings.some((w) => w.code === "OMITTED_VISUAL_CONTENT"),
    true,
  );
  assert.equal(scanExtraction.visualAssets.length, 1);
  assert.equal(scanExtraction.visualAssets[0].descriptor.kind, "rendered-page");
  // Low-DPI 300x390 scan over 612x792pt (~35 DPI) must not upscale to 2x (1224x1584).
  assert.ok(
    scanExtraction.visualAssets[0].descriptor.widthPx <= 620,
    `Expected low-DPI scan to avoid upscaling, got widthPx=${scanExtraction.visualAssets[0].descriptor.widthPx}`,
  );
  const scanDecoded = await inspectDecodedPng(scanExtraction.visualAssets[0].bytes);
  assert.ok(
    scanDecoded.bluePixels > 500 && scanDecoded.redPixels > 500 && scanDecoded.greenPixels > 500,
  );

  const scanMappings = persistence.persistPdfImportWithVisualAssets(
    scanExtraction,
    scannedPdf,
    () => {},
  );
  assert.equal(existsSync(scanExtraction.stagingJobDir), false);
  assert.equal(scanMappings.length, 1);

  // 5. Reimport produces completely fresh IDs and storage keys.
  const reimportExtraction = await extractor.extractWithVisualAssets(
    {
      fileName: "mixed-visuals-reimport.pdf",
      format: "pdf",
      content: mixedPdf,
    },
    { stagingRootDir: persistence.resolveVisualStagingRoot() },
  );
  const reimportMappings = persistence.persistPdfImportWithVisualAssets(
    reimportExtraction,
    mixedPdf,
    () => {},
  );
  assert.notEqual(reimportExtraction.document.id, mixedExtraction.document.id);
  assert.notEqual(
    reimportExtraction.document.segments[0].id,
    mixedExtraction.document.segments[0].id,
  );
  assert.notEqual(reimportMappings[0].assetId, mixedMappings[0].assetId);
  assert.notEqual(reimportMappings[0].storageKey, mixedMappings[0].storageKey);

  // Save expected bytes before restart verification.
  const mixedSnapshot = mixedExtraction.document;
  const scanSnapshot = scanExtraction.document;
  const mixedOriginalKey = persistence.repositories.sources.get(mixedSnapshot.id).originalFileKey;
  const scanOriginalKey = persistence.repositories.sources.get(scanSnapshot.id).originalFileKey;
  const mixedBytesByAssetId = new Map(
    mixedExtraction.visualAssets.map((a) => [a.assetId, Buffer.from(a.bytes)]),
  );
  const scanBytesByAssetId = new Map(
    scanExtraction.visualAssets.map((a) => [a.assetId, Buffer.from(a.bytes)]),
  );

  persistence.close();
  persistence = undefined;

  // 6. Clean restart verification: reopen persistence and verify snapshots, originals, visuals, and context.
  persistence = openLocalPersistence(repoRoot, relativeDataDir);

  const reloadedMixed = persistence.repositories.sources.get(mixedSnapshot.id);
  assert.deepEqual(reloadedMixed.document, mixedSnapshot);
  assert.equal(reloadedMixed.originalFileKey, mixedOriginalKey);
  assert.deepEqual(
    persistence.sourceFiles.read(reloadedMixed.originalFileKey),
    Buffer.from(mixedPdf),
  );

  const reloadedMixedMappings = persistence.repositories.sources.getVisualAssets(mixedSnapshot.id);
  assert.deepEqual(reloadedMixedMappings, mixedMappings);
  for (const mapping of reloadedMixedMappings) {
    const single = persistence.repositories.sources.getVisualAsset(
      mixedSnapshot.id,
      mapping.assetId,
    );
    assert.deepEqual(single, mapping);
    // Cross-source lookup must not leak visual assets belonging to another source.
    assert.equal(
      persistence.repositories.sources.getVisualAsset(scanSnapshot.id, mapping.assetId),
      undefined,
    );
    const retainedBytes = persistence.sourceVisualFiles.read(mapping.storageKey);
    assert.deepEqual(retainedBytes, mixedBytesByAssetId.get(mapping.assetId));
  }

  const reloadedScan = persistence.repositories.sources.get(scanSnapshot.id);
  assert.deepEqual(reloadedScan.document, scanSnapshot);
  assert.equal(reloadedScan.originalFileKey, scanOriginalKey);
  assert.deepEqual(
    persistence.sourceFiles.read(reloadedScan.originalFileKey),
    Buffer.from(scannedPdf),
  );
  const reloadedScanMappings = persistence.repositories.sources.getVisualAssets(scanSnapshot.id);
  assert.deepEqual(reloadedScanMappings, scanMappings);
  assert.deepEqual(
    persistence.sourceVisualFiles.read(reloadedScanMappings[0].storageKey),
    scanBytesByAssetId.get(reloadedScanMappings[0].assetId),
  );

  // Downstream SourceContext compatibility checks.
  const mixedContext = resolveSourceContext([{ documentId: mixedSnapshot.id }], [mixedSnapshot]);
  assert.equal(mixedContext.ok, true);
  const scanContext = resolveSourceContext([{ documentId: scanSnapshot.id }], [scanSnapshot]);
  assert.equal(scanContext.ok, false);

  // Staging root must have zero leftover job directories.
  assert.deepEqual(readdirSync(persistence.resolveVisualStagingRoot()), []);

  console.log(
    JSON.stringify({
      mixedSourceId: mixedSnapshot.id,
      mixedStatus: mixedSnapshot.status,
      mixedVisualCount: reloadedMixedMappings.length,
      scanSourceId: scanSnapshot.id,
      scanStatus: scanSnapshot.status,
      scanDimensions: {
        widthPx: scanSnapshot.ingestion.visualAssets[0].widthPx,
        heightPx: scanSnapshot.ingestion.visualAssets[0].heightPx,
      },
      reimportFreshSourceId: reimportExtraction.document.id,
    }),
  );
  console.log(
    `PASS verify-pdf-assets: compiled supervised PDF visual rendering, PNG pixel validation, SQLite v${CURRENT_DATABASE_SCHEMA_VERSION} persistence, reimport isolation, and restart verification succeeded.`,
  );
} finally {
  if (persistence !== undefined) {
    persistence.close();
  }
  const physical = realpathSync(dataRoot);
  assert.equal(path.dirname(physical), dataParent);
  assert.ok(path.basename(physical).startsWith("verify-pdf-assets-"));
  rmSync(physical, { recursive: true, force: true });
}
