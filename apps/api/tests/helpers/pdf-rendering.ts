import { randomUUID } from "node:crypto";
import { resolveNativePdfLimits } from "../../src/services/documents/limits.js";
import { extractNativePdfDocument } from "../../src/services/documents/pdf/extractor.js";
import { createOwnedVisualStagingSession } from "../../src/services/documents/pdf/visual-staging.js";
import { validateAndAttachStagedVisualAssets } from "../../src/services/documents/pdf/visual-validation.js";
import {
  type ExtractedPdfWithVisualAssets,
  type ExtractPdfWithVisualAssetsOptions,
  createNativePdfDocumentExtractor,
  type NativePdfExtractorOptions,
} from "../../src/services/documents/pdf/supervisor.js";

// Loaded Windows hosts can take longer than the default 250 ms to unload
// Canvas after sending a result. Keep the hard extraction deadline intact.
// Tests of shutdown and hard termination use their own supervisor limits.
export function renderingExtractor(
  limits?: NativePdfExtractorOptions["limits"],
  lifecycleObserver?: NativePdfExtractorOptions["lifecycleObserver"],
) {
  return createNativePdfDocumentExtractor({
    limits: { cooperativeShutdownGraceMs: 5_000, ...limits },
    ...(lifecycleObserver && { lifecycleObserver }),
  });
}

// Exercise rendering and parent-side validation without IPC in tests of the resulting evidence.
export async function extractStagedPdf(
  { fileName, content }: { fileName: string; content: Uint8Array },
  { stagingRootDir, combineRegions = false, signal, onStage }: ExtractPdfWithVisualAssetsOptions,
  limits: NativePdfExtractorOptions["limits"] = {},
): Promise<ExtractedPdfWithVisualAssets> {
  const jobId = randomUUID();
  const stagingSession = createOwnedVisualStagingSession(stagingRootDir, jobId);
  try {
    const { document, visualRenderPlan, visualManifest } = await extractNativePdfDocument({
      fileName,
      content,
      limits,
      ...(signal && { signal }),
      ...(onStage && { onStage }),
      visualRendering: { stagingDir: stagingSession.stagingDir, jobId, combineRegions },
    });
    if (!visualRenderPlan) throw new Error("Missing visual render plan");
    const validated = validateAndAttachStagedVisualAssets({
      document,
      jobId,
      rawRenderPlan: visualRenderPlan,
      rawManifest: visualManifest,
      stagingSession,
      limits: resolveNativePdfLimits(limits),
    });
    return {
      ...validated,
      pages: visualRenderPlan.pages,
      stagingJobDir: stagingSession.stagingDir,
      cleanupStaging: () => stagingSession.cleanup(),
    };
  } catch (error) {
    stagingSession.cleanup();
    throw error;
  }
}
