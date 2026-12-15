import type { ExamBlueprintCandidate, SourceReference } from "@paperforge/shared";
import { observeStructuralEvidence } from "../../services/ai/blueprint-observations.js";
import { validateBlueprintCandidate } from "../../services/ai/blueprint-validation.js";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";
import type { ExamBlueprintExtractor } from "../../services/ai/index.js";
import {
  createOfflineBlueprintExtractor,
  offlineGroupLabels,
} from "../../services/ai/offline-blueprint-extractor.js";
import { checkGenerationCancellation, invokeGeneration } from "../../services/ai/operation.js";
import {
  prepareStructuralEvidence,
  resolveStructuralContext,
} from "../../services/ai/structural-evidence.js";
import type { ServiceCallOptions } from "../../services/errors.js";

export function createExamBlueprintExtraction(
  sources: InstructionalSourceReader,
  extractor: ExamBlueprintExtractor = createOfflineBlueprintExtractor(),
) {
  return async function extractExamBlueprint(
    references: readonly SourceReference[],
    options?: ServiceCallOptions,
  ): Promise<ExamBlueprintCandidate> {
    const signal = options?.signal;
    checkGenerationCancellation(signal);
    const structuralSources = resolveStructuralContext(references, sources);
    const observations = observeStructuralEvidence(prepareStructuralEvidence(structuralSources));
    const output = await invokeGeneration(
      (adapterOptions) =>
        extractor.extractBlueprintCandidate({ structuralSources }, adapterOptions),
      signal,
      "Examination blueprint extraction failed.",
    );
    // Recheck the issued object after dispatch and validate against its private copy.
    const evidence = prepareStructuralEvidence(structuralSources);
    const candidate = validateBlueprintCandidate(output, evidence, observations, (parsed) =>
      offlineGroupLabels(structuralSources, parsed),
    );
    checkGenerationCancellation(signal);
    return candidate;
  };
}
