import { COMPATIBLE_VISUAL_TARGET_LIMIT } from "./services/documents/limits.js";
import { createCompatibleVisionService } from "./services/documents/vision/compatible-provider.js";
import { configuredModel } from "./services/ai/openai-compatible-client.js";
import type { StructuredModelClient } from "./services/ai/structured-model.js";
import type { DocumentExtractionInput } from "./services/documents/index.js";
import type { ServiceCallOptions } from "./services/errors.js";
import type { PreparedOfficeVisuals } from "./services/documents/office/visual-staging.js";
import { mkdirSync } from "node:fs";
import type { AppEnv } from "./config/env.js";
import {
  verifyVisualAssetBytesAgainstDescriptor,
  type openLocalPersistence,
} from "./infrastructure/database/index.js";
import type {
  IngestionRouteDependencies,
  ReadSourceVisualAssetResult,
} from "./routes/ingestion.js";
import {
  DEC002_NATIVE_PDF_LIMITS,
  GEMINI_4_HYDROGEN_MODEL_ID,
  GeminiVisualExtractionService,
  VisionExpenditureGuard,
  buildSafeSourceAccountingSummary,
  createCompositeNativeDocumentExtractor,
  createNativeOfficeDocumentExtractor,
  createNativePdfDocumentExtractor,
  formatUtcAccountingMonth,
  isPriorOwnerProcessConfirmedDead,
  type VisionProviderDiagnosticSink,
} from "./services/documents/index.js";
import { IngestionJobs } from "./services/documents/ingestion-jobs.js";
import { createDigestQueue } from "./services/documents/understanding/digest.js";

export type LocalPersistence = ReturnType<typeof openLocalPersistence>;

export interface CreateIngestionRuntimeOptions {
  readonly client?: StructuredModelClient;
  readonly env: AppEnv;
  readonly local: LocalPersistence;
  /**
   * Programmatic loopback-only test override passed strictly by offline verification/test harnesses.
   * Never populated from process.env or production CLI flags.
   */
  readonly testVisionEndpointBaseUrl?: string;
  /** Optional backend-private sink for sanitized provider failure diagnostics (OBS-P044-015). */
  readonly onVisionProviderDiagnostic?: VisionProviderDiagnosticSink;
}

export interface IngestionRuntime {
  readonly jobs: IngestionJobs;
  readonly prepareOfficeVisuals: (
    input: DocumentExtractionInput,
    options?: ServiceCallOptions,
  ) => Promise<PreparedOfficeVisuals>;
  readonly routeDependencies: IngestionRouteDependencies;
  readonly visionGuard?: VisionExpenditureGuard;
}

/**
 * Verifies and reads a source-scoped private PNG or JPEG visual asset for a finalized SourceDocument.
 * Rejects unknown sources, cross-source asset requests, unsupported MIME types, and tampered or
 * missing private visual files without exposing storage keys or filesystem paths.
 */
export function createVerifiedSourceVisualReader(
  local: LocalPersistence,
): (sourceId: string, assetId: string) => ReadSourceVisualAssetResult {
  return (sourceId: string, assetId: string): ReadSourceVisualAssetResult => {
    const normalizedSourceId = sourceId.toLowerCase();
    const normalizedAssetId = assetId.toLowerCase();

    const saved = local.repositories.sources.get(normalizedSourceId);
    if (!saved) {
      return { kind: "not-found" };
    }

    const descriptor = saved.document.ingestion?.visualAssets.find(
      (asset) => asset.id.toLowerCase() === normalizedAssetId,
    );
    if (!descriptor) {
      return { kind: "not-found" };
    }

    const mapping = local.repositories.sources.getVisualAsset(saved.document.id, descriptor.id);
    if (!mapping) {
      return { kind: "not-found" };
    }

    if (descriptor.mimeType !== "image/png" && descriptor.mimeType !== "image/jpeg") {
      return { kind: "integrity-error" };
    }

    try {
      const inspected = local.readExactSourceVisual(
        mapping.storageKey,
        descriptor.byteLength,
        DEC002_NATIVE_PDF_LIMITS.maxVisualAssetBytes,
      );
      if (!inspected.ok) {
        return { kind: "integrity-error" };
      }
      verifyVisualAssetBytesAgainstDescriptor(inspected.bytes, descriptor);
      return {
        kind: "ok",
        bytes: inspected.bytes,
        mimeType: descriptor.mimeType,
      };
    } catch {
      return { kind: "integrity-error" };
    }
  };
}

/** Native-only by default. Vision and educational generation are enabled independently. */
export function createIngestionRuntime({
  env,
  client,
  local,
  testVisionEndpointBaseUrl,
  onVisionProviderDiagnostic,
}: CreateIngestionRuntimeOptions): IngestionRuntime {
  const limits =
    env.PAPERFORGE_VISION_MODE === "openai-compatible"
      ? { maxStagedVisualAssetsPerDocument: COMPATIBLE_VISUAL_TARGET_LIMIT }
      : undefined;
  const pdfExtractor = createNativePdfDocumentExtractor({ limits });
  const officeExtractor = createNativeOfficeDocumentExtractor({ limits });
  const extractor = createCompositeNativeDocumentExtractor({
    pdf: pdfExtractor,
    office: officeExtractor,
  });
  const prepareOfficeVisuals: IngestionRuntime["prepareOfficeVisuals"] = (input, options) =>
    extractor.prepareOfficeVisuals(input, {
      ...options,
      stagingRootDir: local.resolveVisualStagingRoot(),
    });
  let visionGuard: VisionExpenditureGuard | undefined;
  let hybridConfig: ConstructorParameters<typeof IngestionJobs>[0]["hybrid"];

  const liveConfigured =
    env.PAPERFORGE_VISION_MODE === "live" && env.PAPERFORGE_GEMINI_LIVE_ENABLED === true;

  if (env.PAPERFORGE_VISION_MODE === "openai-compatible") {
    const stagingRootDir = local.resolveVisualStagingRoot();
    mkdirSync(stagingRootDir, { recursive: true, mode: 0o700 });
    hybridConfig = {
      extractor,
      prepareOfficeVisuals,
      stagingRootDir,
      concurrency: env.PAPERFORGE_VISION_CONCURRENCY,
      visionService: createCompatibleVisionService(
        client ?? configuredModel(env),
        env.AI_TIMEOUT_MS ?? 120000,
      ),
      usageLedger: local.usageLedger,
      persistWithVisualAssets: local.persistPdfImportWithVisualAssets,
      isAvailable: () => ({ available: true }),
    };
  } else if (liveConfigured) {
    const stagingRootDir = local.resolveVisualStagingRoot();
    mkdirSync(stagingRootDir, { recursive: true, mode: 0o700 });

    // Synchronize the tighter persisted total monthly ceiling immediately so competing processes
    // sharing this SQLite database converge to the lowest configured total authorized monthly ceiling.
    local.usageLedger.enforceMonthlyBudgetCeiling(
      formatUtcAccountingMonth(),
      env.PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR!,
    );

    visionGuard = new VisionExpenditureGuard({
      ledger: local.usageLedger,
      availableMonthlyBudgetMicroMyr: env.PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR!,
    });

    // Conservatively settle reservations left behind by confirmed-dead prior processes.
    visionGuard.recoverAbandonedReservations(isPriorOwnerProcessConfirmedDead);

    const visionService = new GeminiVisualExtractionService({
      liveEnabled: true,
      apiKey: env.GEMINI_API_KEY!,
      modelId: GEMINI_4_HYDROGEN_MODEL_ID,
      usdToMyrRate: env.PAPERFORGE_VISION_USD_TO_MYR!,
      expenditureGuard: visionGuard,
      ...(testVisionEndpointBaseUrl !== undefined
        ? { testEndpointBaseUrl: testVisionEndpointBaseUrl }
        : {}),
      ...(onVisionProviderDiagnostic !== undefined
        ? { onProviderDiagnostic: onVisionProviderDiagnostic }
        : {}),
    });

    const activeGuard = visionGuard;
    hybridConfig = {
      extractor,
      prepareOfficeVisuals,
      stagingRootDir,
      visionService,
      usageLedger: local.usageLedger,
      persistWithVisualAssets: local.persistPdfImportWithVisualAssets,
      isAvailable: () => {
        if (activeGuard.isFaulted()) {
          return {
            available: false,
            reason:
              "Hybrid visual extraction is halted pending expenditure accounting reconciliation.",
          };
        }
        return { available: true };
      },
    };
  }

  const jobs = new IngestionJobs({
    extractor,
    ...(env.AI_PROVIDER === "openai-compatible" &&
    env.PAPERFORGE_VISION_MODE === "openai-compatible"
      ? { digests: createDigestQueue(client ?? configuredModel(env), local.repositories.sources) }
      : {}),
    persist: local.persistSourceImport,
    ...(hybridConfig !== undefined ? { hybrid: hybridConfig } : {}),
  });

  const readSourceVisualAsset = createVerifiedSourceVisualReader(local);

  const routeDependencies: IngestionRouteDependencies = {
    jobs,
    readSource: (id) => local.repositories.sources.get(id)?.document,
    readUnderstanding: local.repositories.sources.understanding,
    listSources: (cursor) => local.repositories.sources.list(cursor),
    updateSourceMetadata: local.repositories.sources.updateMetadata,
    deleteUploadedSource: local.deleteUploadedSource,
    readSourceAccountingSummary: (sourceId) => {
      try {
        const attempts = local.usageLedger.listForProspectiveSource(sourceId);
        if (attempts.length === 0) {
          return undefined;
        }
        return buildSafeSourceAccountingSummary(local.usageLedger, sourceId);
      } catch {
        return buildSafeSourceAccountingSummary(local.usageLedger, sourceId, {
          accountingUnavailable: true,
        });
      }
    },
    readSourceVisualAsset,
  };

  return {
    jobs,
    routeDependencies,
    prepareOfficeVisuals,
    ...(visionGuard !== undefined ? { visionGuard } : {}),
  };
}
