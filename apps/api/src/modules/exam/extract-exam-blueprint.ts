import type {
  ExamBlueprintCandidate,
  SourceIngestionDetails,
  SourceReference,
  SourceTable,
} from "@paperforge/shared";
import { observeStructuralEvidence } from "../../services/ai/blueprint-observations.js";
import {
  MAX_BLUEPRINT_CANDIDATE_BYTES,
  validateBlueprintCandidate,
  type BlueprintValidationTrustContext,
} from "../../services/ai/blueprint-validation.js";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";
import {
  beginBlueprintExtractionOperation,
  endBlueprintExtractionOperation,
  resolveVerifiedExtractionTrust,
  usesCompatibleBlueprintModel,
} from "../../services/ai/gemini-blueprint.js";
import type { ExamBlueprintExtractor } from "../../services/ai/index.js";
import { inferPresentationProfile } from "../../services/ai/infer-presentation-profile.js";
import {
  createOfflineBlueprintExtractor,
  isOfflineBlueprintExtractor,
  resolveOfflineValidationTrust,
} from "../../services/ai/offline-blueprint-extractor.js";
import {
  checkGenerationCancellation,
  checkGenerationOutputSize,
  invokeGeneration,
} from "../../services/ai/operation.js";
import {
  prepareStructuralEvidence,
  resolveStructuralContext,
  type StructuralEvidence,
} from "../../services/ai/structural-evidence.js";
import type { ServiceCallOptions } from "../../services/errors.js";

export interface ExtractExamBlueprintCallOptions extends ServiceCallOptions {
  readonly guidance?: string;
  /**
   * Optional explicit override for supplemental evidence admission at the workflow boundary.
   * When omitted, built-in extractors enforce their own authoritative admission mode.
   */
  readonly allowSupplementalEvidence?: boolean;
}

function presentationSegments(evidence: StructuralEvidence, ingestion?: SourceIngestionDetails) {
  // Both lists contain only selected segments. Rejoin omitted native tables by ID
  // so a segment-scoped selection cannot accidentally read a neighboring table.
  const segments: (string | SourceTable)[] = [];
  for (const entry of evidence.entries) {
    segments[entry.position] =
      entry.evidence?.kind === "table" ? entry.evidence.table : entry.segment.text;
  }
  const omittedTables = new Map(
    evidence.omissions
      .filter(({ kind, origin }) => kind === "table" && origin === "native")
      .map(({ segmentId, position }) => [segmentId, position]),
  );
  for (const item of ingestion?.segmentEvidence ?? []) {
    if (item.kind !== "table" || item.origin !== "native") continue;
    const position = omittedTables.get(item.segmentId);
    if (position !== undefined) segments[position] = item.table;
  }
  return segments.filter(Boolean);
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
    // Capture the same snapshot without extending the adapter context.
    let ingestion: SourceIngestionDetails | undefined;
    const allowSupplementalOnly =
      options?.allowSupplementalEvidence ?? isOfflineBlueprintExtractor(extractor);
    const structuralSources = resolveStructuralContext(
      references,
      {
        get(id) {
          const saved = sources.get(id);
          ingestion = saved?.document.ingestion;
          return saved;
        },
      },
      allowSupplementalOnly,
      usesCompatibleBlueprintModel(extractor),
    );
    const initialEvidence = prepareStructuralEvidence(structuralSources);
    const segments = presentationSegments(initialEvidence, ingestion);
    const chrome = (ingestion?.auxiliaryContent ?? [])
      .filter(({ kind, origin }) => origin === "native" && (kind === "header" || kind === "footer"))
      .map(({ text }) => text);
    const profile = inferPresentationProfile(segments, chrome);
    const observations = observeStructuralEvidence(initialEvidence);
    const opToken = beginBlueprintExtractionOperation(
      structuralSources,
      extractor,
      options?.allowSupplementalEvidence,
    );
    try {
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
          const verified = resolveVerifiedExtractionTrust(structuralSources, opToken, parsed);
          if (verified) {
            return verified;
          }
          const offline = resolveOfflineValidationTrust(structuralSources, parsed);
          if (offline) {
            return offline;
          }
          return undefined;
        },
      );
      if (profile) {
        candidate.presentationProfile = profile;
        checkGenerationOutputSize(
          candidate,
          MAX_BLUEPRINT_CANDIDATE_BYTES,
          "The extracted candidate",
        );
      } else {
        delete candidate.presentationProfile;
      }
      checkGenerationCancellation(signal);
      return candidate;
    } finally {
      endBlueprintExtractionOperation(structuralSources, opToken);
    }
  };
}
