import { isDeepStrictEqual } from "node:util";
import {
  SourceDocumentSchema,
  type DocumentMetadataUpdate,
  type IngestionAccountingSummary,
  type IngestionVisualProgress,
  type SourceDocument,
  type SourceDetailedProvenance,
  type SourceVisualAsset,
  type SourcePdfProvenance,
  type UnresolvedSourceVisual,
  type UnresolvedSourceVisualReasonCode,
} from "@paperforge/shared";
import type {
  PersistPdfWithVisualAssetsInput,
  SourceVisualAssetMapping,
  VisionUsageLedgerRepository,
} from "../../infrastructure/database/index.js";
import type { DocumentExtractionInput } from "./index.js";
import type {
  ExtractedPdfWithVisualAssets,
  SupervisedNativePdfExtractor,
} from "./pdf/supervisor.js";
import type { PreparedOfficeVisuals } from "./office/visual-staging.js";
import {
  normalizeHybridDocument,
  type HybridVisualTargetResult,
  type VerifiedVisualTargetDescriptor,
} from "./vision/normalize-evidence.js";
import type {
  LiveInferenceAuthorization,
  VerifiedVisualExtractionInput,
  VisionExtractionApproach,
  VisionTargetKind,
  VisualExtractionService,
} from "./vision/types.js";

export const ACCOUNTING_SUMMARY_DISCLAIMER =
  "Local estimated MYR expenditure from PaperForge's accounting ledger; not an authoritative provider invoice." as const;

/** Conservative nearby native context ceiling well under the 8 KiB provider cap. */
const NEARBY_NATIVE_CONTEXT_MAX_UTF8_BYTES = 2_048;

export interface SafeAccountingSummaryOptions {
  readonly stoppedByLimit?: boolean;
  readonly limitNotice?: string;
  readonly accountingUnavailable?: boolean;
}

/**
 * Builds a minimal, safe, ledger-authoritative expenditure summary for HTTP/UI responses.
 * Never exposes private attempt ownership, raw provider metadata, or reconciliation controls,
 * and never reports retained potentially chargeable reservations as zero cost.
 */
export function buildSafeSourceAccountingSummary(
  usageLedger: Pick<
    VisionUsageLedgerRepository,
    "getDocumentSummary" | "hasUnresolvedExceptionalFault"
  >,
  sourceId: string,
  options: SafeAccountingSummaryOptions = {},
): IngestionAccountingSummary {
  try {
    const ledgerSummary = usageLedger.getDocumentSummary(sourceId);
    const hasFault = usageLedger.hasUnresolvedExceptionalFault();
    const unknownOrReservedCount =
      ledgerSummary.reservedCount + ledgerSummary.unknownChargeableCount;

    let state: IngestionAccountingSummary["state"];
    if (
      options.accountingUnavailable === true ||
      (hasFault && ledgerSummary.activeAttemptCount === 0)
    ) {
      state = "accounting-unavailable";
    } else if (unknownOrReservedCount > 0 || ledgerSummary.reservedOrUnknownMicroMyr > 0) {
      state = "contains-reserved-or-unknown";
    } else if (ledgerSummary.activeAttemptCount === 0) {
      state = "no-vision-requests";
    } else {
      state = "measured";
    }

    return {
      currency: "MYR",
      state,
      measuredMicroMyr: ledgerSummary.measuredMicroMyr,
      reservedOrUnknownMicroMyr: ledgerSummary.reservedOrUnknownMicroMyr,
      committedMicroMyr: ledgerSummary.committedMicroMyr,
      activeAttemptCount: ledgerSummary.activeAttemptCount,
      measuredCount: ledgerSummary.measuredCount,
      unknownOrReservedCount,
      ...(options.stoppedByLimit ? { stoppedByLimit: true } : {}),
      ...(options.limitNotice !== undefined && options.limitNotice.trim().length > 0
        ? { limitNotice: options.limitNotice.trim() }
        : {}),
      disclaimer: ACCOUNTING_SUMMARY_DISCLAIMER,
    };
  } catch {
    return {
      currency: "MYR",
      state: "accounting-unavailable",
      measuredMicroMyr: 0,
      reservedOrUnknownMicroMyr: 0,
      committedMicroMyr: 0,
      activeAttemptCount: 0,
      measuredCount: 0,
      unknownOrReservedCount: 0,
      ...(options.stoppedByLimit ? { stoppedByLimit: true } : {}),
      ...(options.limitNotice !== undefined && options.limitNotice.trim().length > 0
        ? { limitNotice: options.limitNotice.trim() }
        : {}),
      disclaimer: ACCOUNTING_SUMMARY_DISCLAIMER,
    };
  }
}

export interface HybridIngestionStageUpdate {
  readonly status: "extracting" | "rendering-visuals" | "extracting-visuals" | "finalizing";
  readonly visualProgress?: IngestionVisualProgress;
}

export interface HybridIngestionRuntimeOptions {
  readonly extractor: Pick<SupervisedNativePdfExtractor, "extractWithVisualAssets" | "active">;
  readonly prepareOfficeVisuals?: (
    input: DocumentExtractionInput,
    options: { readonly signal: AbortSignal },
  ) => Promise<PreparedOfficeVisuals>;
  readonly stagingRootDir: string;
  readonly visionService: VisualExtractionService;
  readonly usageLedger: VisionUsageLedgerRepository;
  /**
   * Authoritative hybrid persistence boundary.
   *
   * Implementations MUST atomically persist the original document, immutable SourceDocument snapshot,
   * verified visual PNG asset associations, and finalized-source expenditure association for all
   * matching `prospectiveSourceId` (`document.id`) usage attempts within one durable write
   * transaction. Returning from this function confirms the finalized source is authoritatively
   * committed; subsequent nonessential accounting summary reads must never convert that committed
   * outcome into a persistence failure.
   */
  readonly persistWithVisualAssets: (
    extraction: PersistPdfWithVisualAssetsInput,
    content: Uint8Array,
    checkDeadline: () => void,
    metadata?: DocumentMetadataUpdate,
  ) => readonly SourceVisualAssetMapping[];
  /** Checks whether live hybrid processing is currently permitted and operational. */
  readonly isAvailable: () => { readonly available: boolean; readonly reason?: string };
}

export interface RunHybridPdfIngestionParams {
  readonly jobId: string;
  readonly input: DocumentExtractionInput;
  readonly metadata?: DocumentMetadataUpdate;
  readonly liveInferenceAuthorization: LiveInferenceAuthorization;
  readonly signal: AbortSignal;
  readonly getRemainingDeadlineMs: () => number;
  readonly checkDeadline: () => void;
  readonly onStageChange: (update: HybridIngestionStageUpdate) => void;
  readonly onProspectiveSourceId?: (prospectiveSourceId: string) => void;
  readonly onFinalizingStart?: () => void;
  readonly runtime: HybridIngestionRuntimeOptions;
}

export interface RunHybridPdfIngestionResult {
  readonly source: SourceDocument;
  readonly visualProgress?: IngestionVisualProgress;
  readonly accountingSummary?: IngestionAccountingSummary;
}

interface VisionHaltState {
  readonly reasonCode: UnresolvedSourceVisualReasonCode;
  readonly explanation: string;
  readonly stoppedByLimit: boolean;
  readonly limitNotice?: string;
  readonly accountingUnavailable?: boolean;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const buf = Buffer.from(text, "utf8");
  let end = maxBytes;
  // Walk back to a valid UTF-8 leading-byte boundary so we never emit replacement chars.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8").trimEnd();
}

function collectSamePageNativeContext(
  document: SourceDocument,
  pageNumber: number,
): string | undefined {
  const parts: string[] = [];
  for (let i = 0; i < document.segments.length; i += 1) {
    const seg = document.segments[i]!;
    const ev = document.ingestion?.segmentEvidence[i];
    if (ev && (ev.origin !== "native" || ev.kind !== "text")) {
      continue;
    }
    const segPage =
      seg.locator?.kind === "pdf-page"
        ? seg.locator.pageNumber
        : ev?.provenance.kind === "pdf"
          ? ev.provenance.pageNumber
          : undefined;
    if (segPage !== pageNumber) {
      continue;
    }
    const trimmed = seg.text.trim();
    if (trimmed.length > 0) {
      parts.push(trimmed);
    }
  }
  if (parts.length === 0) {
    return undefined;
  }
  const joined = parts.join("\n\n");
  const bounded = truncateUtf8(joined, NEARBY_NATIVE_CONTEXT_MAX_UTF8_BYTES);
  return bounded.length > 0 ? bounded : undefined;
}

function inferVisionTargetKind(
  unresolved: UnresolvedSourceVisual,
  provenance: SourcePdfProvenance,
): VisionTargetKind {
  if (provenance.granularity === "page") {
    return "full-page";
  }
  const lower = unresolved.explanation.toLowerCase();
  if (lower.includes("table")) {
    return "table";
  }
  if (lower.includes("mathematical") || lower.includes("equation")) {
    return "equation-candidate";
  }
  if (lower.includes("vector") || lower.includes("diagram")) {
    return "vector-graphic";
  }
  if (lower.includes("embedded raster")) {
    return "embedded-image";
  }
  if (lower.includes("uncertain")) {
    return "uncertain";
  }
  return "mixed-visual";
}

function resolveAuthoritativeRegionId(provenance: SourcePdfProvenance): string {
  if (provenance.granularity === "region" && provenance.regionId !== undefined) {
    return provenance.regionId;
  }
  return `p${provenance.pageNumber}-full-page`;
}

function resolveLimitNoticeForRefusal(
  reason:
    | "MONTHLY_BUDGET_EXCEEDED"
    | "DOCUMENT_BUDGET_EXCEEDED"
    | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED"
    | "CONCURRENT_LOCAL_REQUEST_ACTIVE"
    | "CONCURRENT_OPERATION_ACTIVE"
    | "DUPLICATE_ATTEMPT_ID"
    | "ACCOUNTING_MONTH_ROLLOVER"
    | "JOB_OPERATION_MISMATCH"
    | "JOB_SOURCE_MISMATCH",
): string {
  switch (reason) {
    case "MONTHLY_BUDGET_EXCEEDED":
      return "Visual extraction stopped because PaperForge's monthly AI expenditure cap was reached.";
    case "DOCUMENT_BUDGET_EXCEEDED":
      return "Visual extraction stopped because the per-document AI expenditure cap (RM2) was reached.";
    case "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED":
      return "Visual extraction stopped because the per-document visual attempt limit (20 attempts) was reached.";
    case "CONCURRENT_LOCAL_REQUEST_ACTIVE":
      return "Visual extraction stopped because another local visual extraction transport remained active.";
    case "CONCURRENT_OPERATION_ACTIVE":
      return "Visual extraction paused because another live AI operation transport is currently active.";
    case "ACCOUNTING_MONTH_ROLLOVER":
      return "Visual extraction stopped because the UTC accounting month rolled over before dispatch; fresh admission is required.";
    case "DUPLICATE_ATTEMPT_ID":
    case "JOB_OPERATION_MISMATCH":
    case "JOB_SOURCE_MISMATCH":
      return "Visual extraction stopped due to an expenditure accounting identity guard.";
  }
}

/**
 * Executes the bounded PF-04.4-B3 hybrid ingestion workflow:
 * 1. Supervised native extraction + verified visual rendering into job-owned private staging.
 * 2. Establishes the single prospectiveSourceId (= nativeDocument.id) for the entire document.
 * 3. Sequentially processes eligible verified visual targets through VisualExtractionService
 *    respecting AbortSignal, remaining overall 5-minute deadline, single-attempt policy, and
 *    fail-closed budget/accounting halts.
 * 4. Normalizes validated observations into canonical SourceDocument evidence without mutating
 *    native text or permitting mock evidence.
 * 5. Atomically persists original document, immutable snapshot, retained verified visual assets, and
 *    associates persisted vision expenditure with the finalized source identity.
 */
export async function runHybridPdfIngestion(
  params: RunHybridPdfIngestionParams,
): Promise<RunHybridPdfIngestionResult> {
  const {
    jobId,
    input,
    metadata,
    liveInferenceAuthorization,
    signal,
    getRemainingDeadlineMs,
    checkDeadline,
    onStageChange,
    onProspectiveSourceId,
    onFinalizingStart,
    runtime,
  } = params;

  checkDeadline();
  onStageChange({ status: "extracting" });

  let pdf: ExtractedPdfWithVisualAssets | undefined;
  let office: PreparedOfficeVisuals | undefined;
  if (input.format === "pdf") {
    pdf = await runtime.extractor.extractWithVisualAssets(input, {
      signal,
      stagingRootDir: runtime.stagingRootDir,
      onStage: (stage) => {
        if (stage === "visual-render-started" && !signal.aborted) {
          onStageChange({ status: "rendering-visuals" });
        }
      },
    });
  } else if (runtime.prepareOfficeVisuals) {
    office = await runtime.prepareOfficeVisuals(input, { signal });
  } else {
    throw new Error("Office visual preparation is unavailable.");
  }
  const extracted = (pdf ?? office)!;

  try {
    checkDeadline();
    const nativeDocument = SourceDocumentSchema.parse(extracted.document);
    if (
      nativeDocument.format !== input.format ||
      nativeDocument.id.toLowerCase() === jobId.toLowerCase()
    ) {
      throw new Error("Invalid hybrid native worker result");
    }

    // Single stable prospective source identity bound 1:1 with jobId across all visual attempts
    // and matched verbatim by the finalized SourceDocument identity (Section 6.2 & 6.8).
    const prospectiveSourceId = nativeDocument.id;
    onProspectiveSourceId?.(prospectiveSourceId);

    const assetById = new Map(
      extracted.visualAssets.map((asset) => [asset.assetId.toLowerCase(), asset]),
    );
    const assetIdByOccurrence = new Map(
      (office?.targets ?? pdf?.visualAssets ?? []).map((entry) => [
        entry.unresolvedVisualId.toLowerCase(),
        entry.assetId.toLowerCase(),
      ]),
    );
    const eligibleTargets: Array<{
      readonly unresolved: UnresolvedSourceVisual;
      readonly provenance: SourceDetailedProvenance;
      readonly asset: {
        readonly assetId: string;
        readonly descriptor: SourceVisualAsset;
        readonly bytes: Uint8Array;
      };
      readonly descriptor: VerifiedVisualTargetDescriptor;
    }> = [];

    for (const unresolved of nativeDocument.ingestion?.unresolvedVisuals ?? []) {
      const assetId = assetIdByOccurrence.get(unresolved.id.toLowerCase());
      if (assetId === undefined) continue;
      const asset = assetById.get(assetId);
      if (!asset || asset.descriptor.mimeType !== "image/png") {
        throw new Error("Hybrid target does not match a verified PNG asset.");
      }
      const { provenance } = unresolved;
      if (
        office &&
        (!unresolved.visualAssetIds?.some((id) => id.toLowerCase() === assetId) ||
          !isDeepStrictEqual(asset.descriptor.provenance, provenance))
      ) {
        throw new Error("Prepared Office PNG does not match its source occurrence.");
      }
      // The v2 wire name remains regionId. Office uses the occurrence UUID as an opaque target ID.
      const regionId =
        provenance.kind === "pdf" ? resolveAuthoritativeRegionId(provenance) : unresolved.id;
      eligibleTargets.push({
        unresolved,
        provenance,
        asset,
        descriptor: {
          jobId,
          prospectiveSourceId,
          unresolvedVisualId: unresolved.id,
          regionId,
          visualAsset: asset.descriptor,
          expectedProvenance: provenance,
        },
      });
    }
    if (office && eligibleTargets.length !== office.targets.length) {
      throw new Error("Prepared Office visual targets do not match native unresolved occurrences.");
    }

    const targetResults: HybridVisualTargetResult[] = [];
    let visualProgress: IngestionVisualProgress | undefined;
    let haltState: VisionHaltState | null = null;

    if (eligibleTargets.length > 0) {
      visualProgress = { completed: 0, total: eligibleTargets.length };
      onStageChange({ status: "extracting-visuals", visualProgress });

      for (let index = 0; index < eligibleTargets.length; index += 1) {
        checkDeadline();
        const item = eligibleTargets[index]!;

        if (haltState !== null) {
          targetResults.push({
            kind: "unresolved",
            target: item.descriptor,
            reasonCode: haltState.reasonCode,
            explanation: haltState.explanation,
          });
          visualProgress = { completed: index + 1, total: eligibleTargets.length };
          onStageChange({ status: "extracting-visuals", visualProgress });
          continue;
        }

        const remainingMs = getRemainingDeadlineMs();
        if (remainingMs <= 0) {
          checkDeadline();
        }

        const isFullPage =
          item.provenance.kind === "pdf" &&
          (item.provenance.granularity === "page" ||
            item.asset.descriptor.kind === "rendered-page");
        const nearbyContext =
          isFullPage || item.provenance.kind !== "pdf"
            ? undefined
            : collectSamePageNativeContext(nativeDocument, item.provenance.pageNumber);
        const approach: VisionExtractionApproach =
          item.provenance.kind !== "pdf"
            ? "embedded-image"
            : isFullPage
              ? "full-page"
              : nearbyContext !== undefined
                ? "crop-plus-context"
                : "crop-only";

        const visionInput: VerifiedVisualExtractionInput = {
          jobId,
          prospectiveSourceId,
          unresolvedVisualId: item.unresolved.id,
          regionId: item.descriptor.regionId,
          visualAssetId: item.asset.assetId,
          visualKind:
            item.provenance.kind === "pdf"
              ? inferVisionTargetKind(item.unresolved, item.provenance)
              : "embedded-image",
          provenance: item.provenance,
          pngBytes: item.asset.bytes,
          mimeType: "image/png",
          widthPx: item.asset.descriptor.widthPx!,
          heightPx: item.asset.descriptor.heightPx!,
          byteLength: item.asset.descriptor.byteLength,
          sha256: item.asset.descriptor.sha256,
          approach,
          ...(approach === "crop-plus-context" && nearbyContext !== undefined
            ? { relevantNativeContext: nearbyContext }
            : {}),
          signal,
          remainingIngestionDeadlineMs: remainingMs,
          liveInferenceAuthorization,
        };

        const outcome = await runtime.visionService.extractVisual(visionInput);

        // Cancellation or overall ingestion deadline always takes precedence over partial outcomes.
        checkDeadline();

        switch (outcome.status) {
          case "validated-observation":
            if (
              outcome.provenance.isMockDerived ||
              outcome.provenance.providerKind === "development-mock"
            ) {
              targetResults.push({
                kind: "unresolved",
                target: item.descriptor,
                reasonCode: "INVALID_EXTRACTION_RESULT",
                explanation:
                  "Development mock visual extraction output cannot be stored as genuine canonical AI evidence.",
              });
            } else {
              targetResults.push({
                kind: "observation",
                target: item.descriptor,
                observation: outcome.observation,
                provenance: outcome.provenance,
                extractionWarnings: outcome.extractionWarnings,
              });
            }
            break;

          case "invalid-provider-output":
            targetResults.push({
              kind: "unresolved",
              target: item.descriptor,
              reasonCode: "INVALID_EXTRACTION_RESULT",
              explanation:
                "Visual extraction provider returned structured output that failed strict validation.",
            });
            break;

          case "timeout":
            // Overall deadline was already checked above; if time remains, preserve native content
            // and keep this visual unresolved rather than failing the entire document.
            targetResults.push({
              kind: "unresolved",
              target: item.descriptor,
              reasonCode: "PROVIDER_UNAVAILABLE",
              explanation:
                "Visual extraction request timed out before returning a verified observation.",
            });
            break;

          case "cancelled":
            // If caller signal was not aborted (unexpected provider-internal cancel), retain unresolved.
            targetResults.push({
              kind: "unresolved",
              target: item.descriptor,
              reasonCode: "PROVIDER_UNAVAILABLE",
              explanation: "Visual extraction request was cancelled before completion.",
            });
            break;

          case "quota-or-billing-failure": {
            const explanation =
              "Visual extraction was stopped due to a provider quota or billing failure.";
            targetResults.push({
              kind: "unresolved",
              target: item.descriptor,
              reasonCode: "PROVIDER_UNAVAILABLE",
              explanation,
            });
            haltState = {
              reasonCode: "PROVIDER_UNAVAILABLE",
              explanation:
                "Remaining visual target skipped after provider quota or billing failure.",
              stoppedByLimit: true,
              limitNotice:
                "Visual extraction stopped after a provider quota or billing failure; retained native content.",
            };
            break;
          }

          case "expenditure-limit-refused": {
            const notice = resolveLimitNoticeForRefusal(outcome.reason);
            targetResults.push({
              kind: "unresolved",
              target: item.descriptor,
              reasonCode: "PROCESSING_LIMIT_EXCEEDED",
              explanation: notice,
            });
            haltState = {
              reasonCode: "PROCESSING_LIMIT_EXCEEDED",
              explanation: notice,
              stoppedByLimit: true,
              limitNotice: notice,
            };
            break;
          }

          case "accounting-or-operational-failure": {
            const notice =
              "Visual extraction halted because PaperForge expenditure accounting entered a fail-closed state pending reconciliation.";
            targetResults.push({
              kind: "unresolved",
              target: item.descriptor,
              reasonCode: "PROCESSING_LIMIT_EXCEEDED",
              explanation: notice,
            });
            haltState = {
              reasonCode: "PROCESSING_LIMIT_EXCEEDED",
              explanation: notice,
              stoppedByLimit: true,
              limitNotice: notice,
              accountingUnavailable: true,
            };
            break;
          }

          case "provider-unavailable-or-auth": {
            const reasonCode: UnresolvedSourceVisualReasonCode =
              outcome.code === "LIVE_NOT_AUTHORIZED"
                ? "EXTERNAL_PROCESSING_UNAUTHORIZED"
                : "PROVIDER_UNAVAILABLE";
            let explanation: string;
            if (outcome.code === "LIVE_NOT_AUTHORIZED") {
              explanation = "Live visual extraction was not authorized for this request.";
            } else if (outcome.code === "CREDENTIALS_MISSING_OR_INVALID") {
              explanation =
                "External visual extraction failed because server credentials or access permissions were rejected.";
            } else if (outcome.code === "MODEL_NOT_SUPPORTED") {
              explanation =
                "The configured external visual extraction model is unavailable or not supported by the provider.";
            } else if (outcome.code === "PROVIDER_ERROR") {
              explanation =
                outcome.providerDiagnostic?.failureCategory === "request-rejected"
                  ? "External visual extraction request was rejected by the provider; native content was preserved."
                  : outcome.providerDiagnostic?.failureCategory === "model-or-route-not-found"
                    ? "External visual extraction endpoint or resource was not found by the provider; native content was preserved."
                    : "External visual extraction request failed at the provider; native content was preserved.";
            } else {
              explanation =
                outcome.providerDiagnostic?.failureCategory === "network-or-transport"
                  ? "External visual extraction could not reach the provider due to a network or transport failure; native content was preserved."
                  : outcome.providerDiagnostic?.failureCategory === "unknown-provider-failure"
                    ? "External visual extraction failed with an unclassified provider response; native content was preserved."
                    : "External visual extraction provider was temporarily unavailable; native content was preserved.";
            }
            targetResults.push({
              kind: "unresolved",
              target: item.descriptor,
              reasonCode,
              explanation,
            });
            if (
              outcome.code === "LIVE_NOT_AUTHORIZED" ||
              outcome.code === "CREDENTIALS_MISSING_OR_INVALID" ||
              outcome.code === "MODEL_NOT_SUPPORTED"
            ) {
              haltState = {
                reasonCode,
                explanation,
                stoppedByLimit: false,
              };
            }
            break;
          }

          case "input-validation-failed":
            targetResults.push({
              kind: "unresolved",
              target: item.descriptor,
              reasonCode: "OTHER_LIMITATION",
              explanation:
                "Verified visual asset exceeded provider request limits and remained unresolved.",
            });
            break;
        }

        visualProgress = { completed: index + 1, total: eligibleTargets.length };
        onStageChange({ status: "extracting-visuals", visualProgress });
      }
    }

    checkDeadline();
    const normalized =
      targetResults.length > 0
        ? normalizeHybridDocument({
            nativeDocument,
            jobId,
            targetResults,
          })
        : { document: nativeDocument };

    const finalDocument = SourceDocumentSchema.parse(normalized.document);
    if (finalDocument.id !== prospectiveSourceId) {
      throw new Error("Finalized hybrid SourceDocument identity drifted from prospectiveSourceId.");
    }

    checkDeadline();
    onFinalizingStart?.();
    onStageChange({
      status: "finalizing",
      ...(visualProgress !== undefined ? { visualProgress } : {}),
    });

    // Authoritative finalization boundary: `persistWithVisualAssets` atomically commits the
    // original document, immutable SourceDocument snapshot, verified retained verified visuals, and
    // finalized-source expenditure association for matching `prospectiveSourceId` rows inside
    // its SQLite write transaction (`saveWithVisualAssets`). Once it returns, the source is
    // durably committed and nonessential post-commit accounting reads must never fail the job.
    runtime.persistWithVisualAssets(
      {
        document: finalDocument,
        visualAssets: extracted.visualAssets,
        ...(pdf !== undefined ? { cleanupStaging: pdf.cleanupStaging } : {}),
      },
      input.content,
      checkDeadline,
      metadata,
    );

    const accountingSummary =
      runtime.visionService.providerKind === "openai-compatible"
        ? undefined
        : buildSafeSourceAccountingSummary(runtime.usageLedger, finalDocument.id, {
            ...(haltState?.stoppedByLimit ? { stoppedByLimit: true } : {}),
            ...(haltState?.limitNotice !== undefined ? { limitNotice: haltState.limitNotice } : {}),
            ...(haltState?.accountingUnavailable ? { accountingUnavailable: true } : {}),
          });

    return {
      source: finalDocument,
      ...(visualProgress !== undefined ? { visualProgress } : {}),
      accountingSummary,
    };
  } finally {
    // Always idempotently clean up owned visual staging even if vision processing is cancelled,
    // times out, or fails prior to persistence.
    try {
      pdf?.cleanupStaging();
    } catch {
      // Best-effort staging cleanup; do not mask primary cancellation or error.
    }
  }
}
