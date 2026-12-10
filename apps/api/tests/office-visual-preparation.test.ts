import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import { createNativeOfficeDocumentExtractor } from "../src/services/documents/office/supervisor.js";
import { readPreparedOfficeVisuals } from "../src/services/documents/office/visual-staging.js";
import { createOwnedVisualStagingSession } from "../src/services/documents/pdf/visual-staging.js";
import { buildDocxArchive, buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { addSyntheticOfficeImages } from "./helpers/synthetic-office-images.js";
import { buildSimplePptx } from "./helpers/synthetic-pptx.js";

describe("PF-04.6-A supervised Office visual preparation", () => {
  it.each(["docx", "pptx"] as const)(
    "prepares, persists, and retrieves private %s images",
    async (format) => {
      const root = mkdtempSync(path.join(tmpdir(), "paperforge-office-visual-"));
      const local = openLocalPersistence(root);
      const env = parseEnv({ NODE_ENV: "production", PAPERFORGE_VISION_MODE: "native-only" });
      const runtime = createIngestionRuntime({ env, local });
      const app = createApp(env, { ingestion: runtime.routeDependencies });
      try {
        const { content, png, jpeg } = addSyntheticOfficeImages(
          format === "docx"
            ? buildSimpleDocx(["Read the calibration instructions."])
            : buildSimplePptx(),
          format,
        );
        const input = { format, content, fileName: `visuals.${format}` };
        const result = await runtime.prepareOfficeVisuals(input);
        const { document, targets, visualAssets } = result;
        const visuals = document.ingestion!.unresolvedVisuals;
        expect(document.status).toBe("partial");
        expect(visualAssets).toHaveLength(4);
        expect(targets).toHaveLength(3);
        expect(readdirSync(local.resolveVisualStagingRoot())).toEqual([]);
        const [original, derived, png1, png2] = visualAssets;
        expect(original?.bytes).toEqual(Uint8Array.from(jpeg));
        expect(derived?.descriptor).toMatchObject({
          kind: "derived-image",
          mimeType: "image/png",
          widthPx: 8,
          heightPx: 6,
          derivedFrom: { assetId: original?.assetId },
          provenance: original?.descriptor.provenance,
        });
        expect(original?.descriptor).toMatchObject({
          kind: "embedded-original",
          mimeType: "image/jpeg",
          widthPx: 8,
          heightPx: 6,
          provenance: {
            kind: format,
            relationshipId: "rJpeg",
            sourcePart: format === "docx" ? "word/document.xml" : "ppt/slides/slide1.xml",
          },
        });
        expect(png1?.bytes).toEqual(Uint8Array.from(png));
        expect(png2?.bytes).toEqual(Uint8Array.from(png));
        expect(png1?.assetId).not.toBe(png2?.assetId);
        expect(png1?.descriptor.provenance).not.toEqual(png2?.descriptor.provenance);
        const jpegVisual = visuals.find((visual) => visual.id === targets[0]?.unresolvedVisualId)!;
        expect(jpegVisual.visualAssetIds).toEqual([original?.assetId, derived?.assetId]);
        expect(jpegVisual?.explanation).toContain("Calibration plot");
        expect(visuals.find((v) => v.explanation.includes("broken.png"))).toMatchObject({
          reasonCode: "UNREADABLE_SOURCE",
        });
        expect(visuals.find((v) => v.explanation.includes("vector.svg"))).toMatchObject({
          reasonCode: "UNSUPPORTED_MEDIA_FORMAT",
        });
        expect(JSON.stringify(visuals)).not.toMatch(
          /Withdrawn instruction|Former location|Decorative divider|Auxiliary image/,
        );
        if (format === "docx") {
          expect(document.ingestion?.auxiliaryContent).toEqual([
            expect.objectContaining({ text: "Auxiliary text box instructions" }),
          ]);
        }

        const mappings = local.persistPdfImportWithVisualAssets(result, content, () => {});
        const second = await runtime.prepareOfficeVisuals(input);
        expect(second.document.id).not.toBe(document.id);
        expect(second.visualAssets[0]?.assetId).not.toBe(original?.assetId);
        // Fail after promoting the first image. All writes owned by the failed attempt must disappear.
        const visualRoot = path.join(root, ".data", "source-visuals");
        const sourceCount = readdirSync(visualRoot).length;
        let checks = 0;
        expect(() =>
          local.persistPdfImportWithVisualAssets(second, content, () => {
            if (++checks === 3) throw new Error("Fixture deadline");
          }),
        ).toThrow("Fixture deadline");
        expect(readdirSync(visualRoot)).toHaveLength(sourceCount);
        expect(local.repositories.sources.get(second.document.id)).toBeUndefined();
        local.persistPdfImportWithVisualAssets(second, content, () => {});
        const saved = local.repositories.sources.get(document.id)!;
        expect(saved.document).toEqual(document);
        expect(local.sourceFiles.read(saved.originalFileKey!)).toEqual(Buffer.from(content));
        const route = (source: string, asset: string) =>
          `/api/v1/sources/${source}/assets/${asset}`;
        const read = (source: string, asset: string) =>
          app.request(route(source, asset), { headers: { Host: env.HOST + ":" + env.PORT } });
        for (const asset of visualAssets) {
          const response = await read(document.id, asset.assetId);
          expect(response.status).toBe(200);
          expect(response.headers.get("Content-Type")).toBe(asset.descriptor.mimeType);
          expect(response.headers.get("Cache-Control")).toBe("no-store");
          expect(new Uint8Array(await response.arrayBuffer())).toEqual(asset.bytes);
        }
        expect((await read(second.document.id, original!.assetId)).status).toBe(404);
        const corrupted = Buffer.from(jpeg);
        corrupted[10] = corrupted[10]! ^ 1;
        writeFileSync(path.join(visualRoot, mappings[0]!.storageKey), corrupted);
        expect((await read(document.id, original!.assetId)).status).toBe(500);
      } finally {
        await runtime.jobs.shutdown();
        local.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
    20_000,
  );

  it("bounds retained artifacts and explains skipped repeated occurrences", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paperforge-office-cap-"));
    try {
      const { content } = addSyntheticOfficeImages(buildSimpleDocx(["Caption"]), "docx", 22);
      const result = await createNativeOfficeDocumentExtractor().prepareWithVisualAssets(
        { format: "docx", fileName: "limit.docx", content },
        { stagingRootDir: root },
      );
      expect(result.visualAssets).toHaveLength(20);
      expect(result.targets).toHaveLength(19);
      expect(
        result.document.ingestion?.unresolvedVisuals.some(
          (visual) => visual.reasonCode === "PROCESSING_LIMIT_EXCEEDED" && !visual.visualAssetIds,
        ),
      ).toBe(true);
      expect(readdirSync(root)).toEqual([]);
      const staging = createOwnedVisualStagingSession(root, randomUUID());
      try {
        for (const asset of result.visualAssets) {
          const extension = asset.descriptor.mimeType === "image/jpeg" ? "jpeg" : "png";
          const bytes = Uint8Array.from(asset.bytes);
          if (extension === "jpeg") bytes[10] = bytes[10]! ^ 1;
          writeFileSync(path.join(staging.stagingDir, `${asset.assetId}.${extension}`), bytes);
        }
        expect(() => readPreparedOfficeVisuals(result.document, staging)).toThrow(/digest/);
      } finally {
        expect(staging.cleanup().ok).toBe(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 15_000);

  it("cleans staging for a rejected package and keeps over-limit images unresolved", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paperforge-office-rejected-"));
    try {
      const extractor = createNativeOfficeDocumentExtractor({ limits: { maxImagePixels: 47 } });
      const input = { format: "docx", fileName: "limit.docx" } as const;
      await expect(
        extractor.prepareWithVisualAssets(
          { ...input, content: buildDocxArchive({ "unused.xml": "<unused/>" }) },
          { stagingRootDir: root },
        ),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      expect(extractor.active).toBe(false);
      expect(readdirSync(root)).toEqual([]);
      const fixture = addSyntheticOfficeImages(buildSimpleDocx(["Caption"]), "docx");
      const result = await extractor.prepareWithVisualAssets(
        { ...input, content: fixture.content },
        { stagingRootDir: root },
      );
      expect(result.visualAssets).toEqual([]);
      expect(result.document.ingestion?.unresolvedVisuals).toContainEqual(
        expect.objectContaining({ reasonCode: "PROCESSING_LIMIT_EXCEEDED" }),
      );
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 15_000);
});
