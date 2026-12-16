import type { ExamBlueprintCandidate, SourceReference } from "@paperforge/shared";
import { lookupVerifiedProviderBinding } from "../../services/ai/blueprint-associations.js";
import { observeStructuralEvidence } from "../../services/ai/blueprint-observations.js";
import {
  validateBlueprintCandidate,
  type BlueprintValidationTrustContext,
} from "../../services/ai/blueprint-validation.js";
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

export interface ExtractExamBlueprintCallOptions extends ServiceCallOptions {
  readonly guidance?: string;
}

export function createExamBlueprintExtraction(
  sources: InstructionalSourceReader,
  extractor: ExamBlueprintExtractor = createOfflineBlueprintExtractor(),
) {
  return async function extractExamBlueprint(
    references: readonly SourceReference[],
    options?: ExtractExamBlueprintCallOptions,
  ): Promise<ExamBlueprintCandidate> {
    const signal = options?.signal;
    const guidance = options?.guidance;
    checkGenerationCancellation(signal);
    const structuralSources = resolveStructuralContext(references, sources);
    const observations = observeStructuralEvidence(prepareStructuralEvidence(structuralSources));
    const output = await invokeGeneration(
      (adapterOptions) =>
        extractor.extractBlueprintCandidate(
          {
            structuralSources,
            ...(guidance !== undefined ? { guidance } : {}),
          },
          adapterOptions,
        ),
      signal,
      "Examination blueprint extraction failed.",
    );
    // Recheck the issued object after dispatch and validate against its private copy.
    const evidence = prepareStructuralEvidence(structuralSources);
    const candidate = validateBlueprintCandidate(
      output,
      evidence,
      observations,
      (parsed): BlueprintValidationTrustContext | undefined => {
        const offline = offlineGroupLabels(structuralSources, parsed);
        if (offline) {
          return { groupLabels: offline, strictTopLevelGroups: false };
        }
        const verified = lookupVerifiedProviderBinding(structuralSources, parsed);
        if (verified) {
          return {
            groupLabels: verified.labels,
            strictTopLevelGroups: true,
            ...(verified.supplementalEntries
              ? { supplementalEntries: verified.supplementalEntries }
              : {}),
          };
        }
        return undefined;
      },
    );
    checkGenerationCancellation(signal);
    return candidate;
  };
}
