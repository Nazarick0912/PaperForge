import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { unzipSync, zipSync } from "fflate";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import {
  createNativePdfDocumentExtractor,
  GeminiVisualExtractionService,
  GEMINI_4_HYDROGEN_MODEL_ID,
  resolveSourceContext,
  runHybridPdfIngestion,
  VisionExpenditureGuard,
} from "../src/services/index.js";
import { extractNativeDocxDocument } from "../src/services/documents/office/docx-extractor.js";
import { createOfficeVisualPreparation } from "../src/services/documents/office/prepare-visuals.js";
import {
  readPreparedOfficeVisuals,
  type PreparedOfficeVisuals,
} from "../src/services/documents/office/visual-staging.js";
import { createOwnedVisualStagingSession } from "../src/services/documents/pdf/visual-staging.js";
import {
  normalizeHybridDocument,
  type HybridVisualTargetResult,
} from "../src/services/documents/vision/normalize-evidence.js";
import { MockVisualExtractionService } from "../src/services/documents/vision/mock-provider.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { addSyntheticOfficeImages } from "./helpers/synthetic-office-images.js";

async function prepareDocx(content: Uint8Array, fileName: string): Promise<PreparedOfficeVisuals> {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-office-staging-"));
  try {
    const staging = createOwnedVisualStagingSession(root, randomUUID());
    try {
      const signal = new AbortController().signal;
      const { collectImage, prepare } = createOfficeVisualPreparation(staging.stagingDir, signal);
      const nativeDocument = extractNativeDocxDocument(
        { content, fileName },
        { collectImage, signal },
      );
      return readPreparedOfficeVisuals(await prepare(nativeDocument), staging);
    } finally {
      staging.cleanup();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("hybrid Office outcome safeguards", () => {
  it("leaves a transparent Word image out of staging without losing a real picture", async () => {
    const files = unzipSync(
      addSyntheticOfficeImages(buildSimpleDocx(["Lesson"]), "docx", 1).content,
    );
    files["word/media/diagram.png"] = Uint8Array.from(createCanvas(120, 80).encodeSync("png"));
    const { document, targets, visualAssets } = await prepareDocx(zipSync(files), "pictures.docx");
    expect(targets).toHaveLength(1);
    expect(visualAssets.map(({ descriptor }) => descriptor.mimeType)).toEqual([
      "image/jpeg",
      "image/png",
    ]);
    const blank = document.ingestion?.unresolvedVisuals.find((v) =>
      v.explanation.startsWith("No reading needed."),
    );
    expect(blank?.reasonCode).toBe("OTHER_LIMITATION");
    expect(blank?.visualAssetIds).toBeUndefined();
  }, 20_000);

  it("preserves conflicting native table evidence and rejects forged Office provenance", async () => {
    const { content } = addSyntheticOfficeImages(
      buildSimpleDocx(["Lesson"], { includeSampleTable: true }),
      "docx",
      1,
    );
    const { document, targets, visualAssets } = await prepareDocx(content, "authority.docx");
    const ingestion = document.ingestion!;
    const target = targets[0]!;
    const visual = ingestion.unresolvedVisuals.find(
      (item) => item.id === target.unresolvedVisualId,
    )!;
    const asset = visualAssets.find((item) => item.assetId === target.assetId)!.descriptor;
    const provenance = visual.provenance;
    if (provenance.kind !== "docx") throw new Error("Expected DOCX provenance");
    // Simulate an existing native table describing the very same image occurrence.
    const nativeTable = ingestion.segmentEvidence.find((item) => item.kind === "table")!;
    const nativeDocument = {
      ...document,
      ingestion: {
        ...ingestion,
        segmentEvidence: ingestion.segmentEvidence.map((item) =>
          item !== nativeTable ? item : { ...item, provenance },
        ),
      },
    };
    const jobId = randomUUID();
    const result: Extract<HybridVisualTargetResult, { kind: "observation" }> = {
      kind: "observation",
      target: {
        jobId,
        prospectiveSourceId: document.id,
        unresolvedVisualId: visual.id,
        regionId: visual.id,
        visualAsset: asset,
        expectedProvenance: provenance,
      },
      provenance: {
        providerKind: "live-gemini",
        providerName: "@google/genai",
        isMockDerived: false,
        requestedModel: GEMINI_4_HYDROGEN_MODEL_ID,
        returnedModelVersion: null,
        promptVersion: "exp07-prompt-v2",
        responseSchemaVersion: "exp07-response-v2",
        approach: "embedded-image",
        jobId,
        prospectiveSourceId: document.id,
        unresolvedVisualId: visual.id,
        regionId: visual.id,
        visualAssetId: asset.id,
        sourceProvenance: provenance,
        imageSha256: asset.sha256,
        imageWidthPx: asset.widthPx!,
        imageHeightPx: asset.heightPx!,
        imageByteLength: asset.byteLength,
      },
      observation: {
        regionId: visual.id,
        contentClassification: "table",
        newlyRecoveredText: [],
        handwrittenText: [],
        mathematicalExpressions: [],
        tables: [
          {
            caption: null,
            headers: ["Reading"],
            rows: [[{ displayText: "999", status: "present" }]],
          },
        ],
        observableComponents: [],
        observableRelationships: [],
        optionalInterpretation: null,
        unreadableOrUncertain: [],
        extractionLimitations: [],
        chartObservations: [],
      },
    };
    const normalized = normalizeHybridDocument({
      nativeDocument,
      jobId,
      targetResults: [result],
    });
    expect(normalized.document.segments).toEqual(document.segments);
    expect(normalized.emittedAiSegmentIds).toEqual([]);
    expect(
      normalized.document.ingestion?.unresolvedVisuals.find((item) => item.id === visual.id)
        ?.limitations,
    ).toContain(
      "A visual observation was withheld because native evidence already describes the same source occurrence.",
    );
    expect(() =>
      normalizeHybridDocument({
        nativeDocument,
        jobId,
        targetResults: [
          {
            ...result,
            provenance: {
              ...result.provenance,
              sourceProvenance: { ...provenance, relationshipId: "another-image" },
            },
          },
        ],
      }),
    ).toThrow(/sourceProvenance disagrees/);
  }, 20_000);

  const input = {
    format: "docx" as const,
    fileName: "lesson.docx",
    content: addSyntheticOfficeImages(buildSimpleDocx(["Keep native text"]), "docx", 1).content,
  };
  let prepared: PreparedOfficeVisuals;
  beforeAll(async () => {
    prepared = await prepareDocx(input.content, input.fileName);
  });

  it.each(["mock", "budget", "cancellation", "deadline"] as const)(
    "handles %s without promoting ineligible evidence",
    async (scenario) => {
      const root = mkdtempSync(path.join(tmpdir(), "paperforge-office-hybrid-"));
      const local = openLocalPersistence(root);
      const office =
        scenario === "mock"
          ? createIngestionRuntime({ env: parseEnv({ NODE_ENV: "test" }), local })
          : undefined;
      const stagingRootDir = local.resolveVisualStagingRoot();
      try {
        const controller = new AbortController();
        const mock = new MockVisualExtractionService({ nodeEnv: "test" });
        const real = new GeminiVisualExtractionService({
          liveEnabled: true,
          apiKey: "synthetic-offline-budget-fixture",
          modelId: GEMINI_4_HYDROGEN_MODEL_ID,
          usdToMyrRate: 4.5,
          expenditureGuard: new VisionExpenditureGuard({
            ledger: local.usageLedger,
            availableMonthlyBudgetMicroMyr: 1,
          }),
          testEndpointBaseUrl: "http://127.0.0.1:1",
        });
        let deadlineExpired = false;
        let sourceId: string | undefined;
        const extractVisual = vi.fn(async (target: Parameters<typeof mock.extractVisual>[0]) => {
          if (scenario === "budget") return real.extractVisual(target);
          const result = await mock.extractVisual(target);
          expect(result.status).toBe("validated-observation");
          if (scenario === "cancellation") controller.abort(new Error("Fixture cancelled"));
          if (scenario === "deadline") deadlineExpired = true;
          return result;
        });
        const persistWithVisualAssets = vi.fn(local.persistPdfImportWithVisualAssets);
        const prepareOfficeVisuals = vi.fn(
          office?.prepareOfficeVisuals ?? (async () => structuredClone(prepared)),
        );
        const operation = runHybridPdfIngestion({
          jobId: randomUUID(),
          input,
          liveInferenceAuthorization: { authorized: true, purpose: "synthetic offline fixture" },
          signal: controller.signal,
          getRemainingDeadlineMs: () => (deadlineExpired ? 0 : 10_000),
          checkDeadline: () => {
            controller.signal.throwIfAborted();
            if (deadlineExpired) throw new Error("Fixture deadline");
          },
          onStageChange: () => {},
          onProspectiveSourceId: (id) => {
            sourceId = id;
          },
          runtime: {
            extractor: createNativePdfDocumentExtractor(),
            prepareOfficeVisuals,
            stagingRootDir,
            usageLedger: local.usageLedger,
            persistWithVisualAssets,
            concurrency: 8, // Gemini must still run one request at a time and stop immediately on refusal.
            visionService: {
              providerKind: scenario === "budget" ? real.providerKind : mock.providerKind,
              providerName: scenario === "budget" ? real.providerName : mock.providerName,
              extractVisual,
            },
            isAvailable: () => ({ available: true }),
          },
        });

        if (scenario === "cancellation" || scenario === "deadline") {
          await expect(operation).rejects.toThrow(
            scenario === "deadline" ? "Fixture deadline" : "Fixture cancelled",
          );
          expect(extractVisual).toHaveBeenCalledTimes(1);
          expect(persistWithVisualAssets).not.toHaveBeenCalled();
          expect(local.repositories.sources.get(sourceId!)).toBeUndefined();
        } else {
          const { source, visualProgress, accountingSummary } = await operation;
          expect(extractVisual).toHaveBeenCalledTimes(scenario === "budget" ? 1 : 2);
          expect(visualProgress).toEqual({
            completed: scenario === "budget" ? 0 : 2,
            total: source.ingestion!.unresolvedVisuals.length,
          });
          expect(persistWithVisualAssets).toHaveBeenCalledTimes(1);
          expect(source.ingestion?.visualAssets).toHaveLength(3);
          expect(source.ingestion?.unresolvedVisuals).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                reasonCode:
                  scenario === "budget" ? "PROCESSING_LIMIT_EXCEEDED" : "INVALID_EXTRACTION_RESULT",
              }),
            ]),
          );
          if (scenario === "budget") expect(accountingSummary?.stoppedByLimit).toBe(true);
          const selected = resolveSourceContext([{ documentId: source.id }], [source]);
          expect(selected.ok).toBe(true);
          if (!selected.ok) throw new Error("Native source could not be selected.");
          expect(selected.context.sources[0]?.selectedSegments.map((seg) => seg.text)).toEqual([
            "Keep native text",
          ]);
        }
        expect(prepareOfficeVisuals).toHaveBeenCalledTimes(1);
        expect(local.usageLedger.listForProspectiveSource(sourceId!)).toEqual([]);
      } finally {
        await office?.jobs.shutdown();
        local.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
    20_000,
  );
});
