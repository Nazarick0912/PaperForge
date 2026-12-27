import {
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
