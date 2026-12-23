import { SourceDetailedProvenanceSchema, type SourceDetailedProvenance } from "@paperforge/shared";
import { z } from "zod";
import { DEC002_NATIVE_PDF_LIMITS } from "../limits.js";
import { validateBoundedPngBytes } from "../pdf/png-validation.js";
import type {
  UsageAttemptAccountingState,
  UsageAttemptModalityDetails,
} from "../../../infrastructure/database/usage-ledger.js";
import type {
  NormalizedProviderFinishReason,
  VisualExtractionPayloadV2,
  VisionValidationDiagnostic,
} from "./response-v2.js";
import type { VisionProviderFailureDiagnostic } from "./provider-diagnostics.js";

const UuidV4Schema = z.uuidv4();
const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/i);

/**
 * Explicit bounded request limits for backend-private multimodal visual extraction (PF-04.4-B2).
 *
 * Note on encoded request size:
 * A 10 MiB PNG expands by ~4/3x under Base64 (~13.98 MiB) before adding the system instruction,
 * serialized user evidence, response JSON schema, and JSON envelope. `maxSerializedRequestBytes`
 * (15 MiB) bounds the complete outgoing request payload explicitly rather than conflating image
 * bytes with network request bytes.
 */
export const VISION_REQUEST_LIMITS = Object.freeze({
  maxImageEncodedBytes: DEC002_NATIVE_PDF_LIMITS.maxVisualAssetBytes, // 10 MiB PNG
  maxImagePixels: DEC002_NATIVE_PDF_LIMITS.maxImageOrRenderPixels, // 16,000,000 px
  maxImageDimensionPx: DEC002_NATIVE_PDF_LIMITS.maxSurfaceDimensionPx, // 16,384 px
  maxImagesPerRequest: 1,
  maxNativeContextUtf8Bytes: 8_192, // 8 KiB bounded nearby text context
  maxNearbyCaptionUtf8Bytes: 512, // 512 B bounded nearby caption
  maxUserPromptUtf8Bytes: 16_384, // 16 KiB bounded assembled user prompt
  maxSerializedRequestBytes: 15 * 1024 * 1024, // 15 MiB complete JSON request payload
  maxRawResponseUtf8Bytes: 131_072, // 128 KiB raw model response text pre-parse ceiling
  perRequestDeadlineMs: 45_000, // 45 seconds max per request
} as const);

export type VisionExtractionApproach =
  "crop-only" | "crop-plus-context" | "full-page" | "embedded-image";

export type VisionTargetKind =
  | "embedded-image"
  | "vector-graphic"
  | "table"
  | "equation-candidate"
  | "chart"
  | "mixed-visual"
  | "full-page"
  | "uncertain";

export interface LiveInferenceAuthorization {
  /** Must be explicitly true at invocation time; never inferred from API key presence alone. */
  readonly authorized: true;
  /** Short non-sensitive audit description of why live inference was authorized (e.g. educator opt-in). */
  readonly purpose: string;
}

/**
 * Backend-private verified visual input accepted by visual extraction providers.
 * Never accepts caller-supplied file paths or external URLs and is strictly excluded from
 * browser-safe `@paperforge/shared` contracts.
 */
export interface VerifiedVisualExtractionInput {
  /** Optional caller-controlled UUID v4 attempt identity (minted if omitted). */
  readonly attemptId?: string;
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly unresolvedVisualId: string;
  /** Application-controlled authoritative target identifier returned verbatim by the model. */
  readonly regionId: string;
  readonly visualAssetId: string;
  readonly visualKind?: VisionTargetKind;
  readonly provenance: SourceDetailedProvenance;
  readonly pngBytes: Uint8Array;
  readonly mimeType: "image/png";
  readonly widthPx: number;
  readonly heightPx: number;
  readonly byteLength: number;
  readonly sha256: string;
  readonly approach: VisionExtractionApproach;
  /** Optional untrusted nearby caption text (serialized strictly as passive data). */
  readonly nearbyCaption?: string;
  /**
   * Optional bounded untrusted nearby native text context. Included ONLY when
   * `approach === "crop-plus-context"` and serialized strictly as passive data.
   */
  readonly relevantNativeContext?: string;
  readonly signal?: AbortSignal;
  /** Remaining permitted ingestion deadline in milliseconds, capped by the selected provider. */
  readonly remainingIngestionDeadlineMs?: number;
  /** Required invocation-level authorization for live inference. */
  readonly liveInferenceAuthorization?: LiveInferenceAuthorization;
}

export interface VisionExtractionProvenance {
  readonly providerKind: "live-gemini" | "development-mock" | "openai-compatible";
  readonly providerName: string;
  readonly isMockDerived: boolean;
  readonly requestedModel: string;
  readonly returnedModelVersion: string | null;
  readonly promptVersion: string;
  readonly responseSchemaVersion: string;
  readonly approach: VisionExtractionApproach;
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly unresolvedVisualId: string;
  readonly regionId: string;
  readonly visualAssetId: string;
  readonly sourceProvenance: SourceDetailedProvenance;
  readonly imageSha256: string;
  readonly imageWidthPx: number;
  readonly imageHeightPx: number;
  readonly imageByteLength: number;
}

export interface VisionAttemptUsageSummary {
  readonly durationMs: number;
  readonly finishReason: NormalizedProviderFinishReason | null;
  readonly inputTokenCount: number | null;
  readonly cachedInputTokenCount: number | null;
  readonly outputTokenCount: number | null;
  readonly thinkingTokenCount: number | null;
  readonly totalTokenCount: number | null;
  readonly modalityDetails: UsageAttemptModalityDetails | null;
  readonly usageSource: "live-gemini-api" | "development-mock-not-live" | "openai-compatible";
}

export type VisionAccountingOutcome =
  | {
      readonly recorded: true;
      readonly attemptId: string;
      readonly accountingMonth: string;
      readonly accountingState: UsageAttemptAccountingState;
      readonly pricingVersion: string;
      readonly usdToMyrRate: number;
      readonly reservedMicroMyr: number;
      readonly measuredMicroMyr: number | null;
      readonly effectiveMicroMyr: number;
      readonly overageMicroMyr: number;
    }
  | {
      readonly recorded: false;
      readonly state: "not-reserved" | "mock-non-billable" | "persistence-failed";
      readonly attemptId?: string;
      readonly message?: string;
    };

export type VisionExtractionOutcome =
  | {
      readonly status: "validated-observation";
      readonly observation: VisualExtractionPayloadV2;
      readonly provenance: VisionExtractionProvenance;
      readonly usage: VisionAttemptUsageSummary;
      readonly accounting: VisionAccountingOutcome;
      /** Educational extraction/observation diagnostics only (safe for canonical evidence normalization). */
      readonly extractionWarnings: readonly string[];
      /** Usage, billing, reservation, and accounting diagnostics (never enter canonical educational evidence). */
      readonly accountingWarnings: readonly string[];
      /** Combined diagnostics retained for provider-level compatibility; canonical evidence must consume extractionWarnings only. */
      readonly warnings: readonly string[];
    }
  | {
      readonly status: "invalid-provider-output";
      readonly message: string;
      readonly finishReason: NormalizedProviderFinishReason | null;
      readonly validationDiagnostics: readonly VisionValidationDiagnostic[];
      readonly provenance: VisionExtractionProvenance;
      readonly usage: VisionAttemptUsageSummary;
      readonly accounting: VisionAccountingOutcome;
    }
  | {
      readonly status: "provider-unavailable-or-auth";
      readonly retryAfterMs?: number;
      readonly code:
        | "LIVE_NOT_AUTHORIZED"
        | "MODEL_NOT_SUPPORTED"
        | "CREDENTIALS_MISSING_OR_INVALID"
        | "PROVIDER_UNAVAILABLE"
        | "PROVIDER_ERROR";
      readonly message: string;
      readonly httpStatus?: number;
      /** Nonsecret backend-private diagnostic for dispatched provider failures (OBS-P044-015). */
      readonly providerDiagnostic?: VisionProviderFailureDiagnostic;
      readonly provenance?: VisionExtractionProvenance;
      readonly accounting: VisionAccountingOutcome;
    }
  | {
      readonly status: "quota-or-billing-failure";
      readonly message: string;
      readonly httpStatus?: number;
      /** Nonsecret backend-private diagnostic for dispatched provider failures (OBS-P044-015). */
      readonly providerDiagnostic?: VisionProviderFailureDiagnostic;
      readonly provenance?: VisionExtractionProvenance;
      readonly accounting: VisionAccountingOutcome;
    }
  | {
      readonly status: "expenditure-limit-refused";
      readonly reason:
        | "MONTHLY_BUDGET_EXCEEDED"
        | "DOCUMENT_BUDGET_EXCEEDED"
        | "DOCUMENT_ATTEMPT_LIMIT_EXCEEDED"
        | "CONCURRENT_LOCAL_REQUEST_ACTIVE"
        | "CONCURRENT_OPERATION_ACTIVE"
        | "DUPLICATE_ATTEMPT_ID"
        | "ACCOUNTING_MONTH_ROLLOVER"
        | "JOB_OPERATION_MISMATCH"
        | "JOB_SOURCE_MISMATCH";
      readonly message: string;
      readonly accounting: VisionAccountingOutcome;
    }
  | {
      readonly status: "timeout";
      readonly deadlineMs: number;
      readonly message: string;
      /** Nonsecret backend-private diagnostic for dispatched provider failures (OBS-P044-015). */
      readonly providerDiagnostic?: VisionProviderFailureDiagnostic;
      readonly provenance?: VisionExtractionProvenance;
      readonly accounting: VisionAccountingOutcome;
    }
  | {
      readonly status: "cancelled";
      readonly stage: "before-dispatch" | "after-possible-dispatch";
      readonly message: string;
      /** Nonsecret backend-private diagnostic for post-dispatch cancellations (OBS-P044-015). */
      readonly providerDiagnostic?: VisionProviderFailureDiagnostic;
      readonly provenance?: VisionExtractionProvenance;
      readonly accounting: VisionAccountingOutcome;
    }
  | {
      readonly status: "input-validation-failed";
      readonly message: string;
      readonly diagnostics: readonly string[];
      readonly accounting: { readonly recorded: false; readonly state: "not-reserved" };
    }
  | {
      readonly status: "accounting-or-operational-failure";
      readonly dispatched: boolean;
      readonly reason:
        | "ACCOUNTING_FAULTED"
        | "ACCOUNTING_STORAGE_ERROR"
        | "ACCOUNTING_UNCERTAIN"
        | "SETTLEMENT_PERSISTENCE_FAILED"
        | "UNREPRESENTABLE_USAGE_METADATA"
        | "OPERATIONAL_FAILURE";
      readonly message: string;
      /** Nonsecret backend-private diagnostic when failure occurred after dispatch (OBS-P044-015). */
      readonly providerDiagnostic?: VisionProviderFailureDiagnostic;
      readonly provenance?: VisionExtractionProvenance;
      readonly accounting: VisionAccountingOutcome;
    };

export interface VisualExtractionService {
  readonly providerKind: "live-gemini" | "development-mock" | "openai-compatible";
  readonly providerName: string;
  extractVisual(input: VerifiedVisualExtractionInput): Promise<VisionExtractionOutcome>;
}

export type VisualInputCheckResult =
  | {
      readonly ok: true;
      readonly normalizedSha256: string;
      readonly verifiedProvenance: SourceDetailedProvenance;
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly string[];
    };

/**
 * Verifies all trusted identifiers, provenance, bounded context sizes, and actual PNG bytes
 * (reusing the accepted B1 bounded PNG validator) BEFORE expenditure reservation or dispatch.
 */
export function verifyVisualExtractionInput(
  input: VerifiedVisualExtractionInput,
): VisualInputCheckResult {
  const diagnostics: string[] = [];

  if (input.attemptId !== undefined && !UuidV4Schema.safeParse(input.attemptId).success) {
    diagnostics.push("attemptId must be a valid UUID v4 when provided.");
  }
  if (!UuidV4Schema.safeParse(input.jobId).success) {
    diagnostics.push("jobId must be a valid UUID v4.");
  }
  if (!UuidV4Schema.safeParse(input.prospectiveSourceId).success) {
    diagnostics.push("prospectiveSourceId must be a valid UUID v4.");
  }
  if (!UuidV4Schema.safeParse(input.unresolvedVisualId).success) {
    diagnostics.push("unresolvedVisualId must be a valid UUID v4.");
  }
  if (!UuidV4Schema.safeParse(input.visualAssetId).success) {
    diagnostics.push("visualAssetId must be a valid UUID v4.");
  }
  if (
    typeof input.regionId !== "string" ||
    input.regionId.trim().length === 0 ||
    input.regionId.length > 128 ||
    /[\r\n]/.test(input.regionId)
  ) {
    diagnostics.push("regionId must be a non-empty single-line string (1..128 characters).");
  }

  const parsedProvenance = SourceDetailedProvenanceSchema.safeParse(input.provenance);
  if (!parsedProvenance.success) {
    diagnostics.push("provenance failed canonical SourceDetailedProvenanceSchema validation.");
  } else if (parsedProvenance.data.kind !== "pdf") {
    const provenance = parsedProvenance.data;
    if (
      input.approach !== "embedded-image" ||
      input.regionId !== input.unresolvedVisualId ||
      (provenance.kind === "docx"
        ? provenance.section !== "body"
        : provenance.section !== "slide") ||
      input.nearbyCaption !== undefined ||
      input.relevantNativeContext !== undefined
    ) {
      diagnostics.push(
        "Office visual requests require an instructional embedded image without extra native context.",
      );
    }
  } else {
    if (input.approach === "embedded-image") {
      diagnostics.push("PDF requests require a PDF extraction approach.");
    }
    if (input.approach === "full-page" && parsedProvenance.data.granularity !== "page") {
      diagnostics.push('approach "full-page" requires page-granularity PDF provenance.');
    }
    if (
      (input.approach === "crop-only" || input.approach === "crop-plus-context") &&
      parsedProvenance.data.granularity !== "region"
    ) {
      diagnostics.push(`approach "${input.approach}" requires region-granularity PDF provenance.`);
    }
    if (
      parsedProvenance.data.granularity === "region" &&
      parsedProvenance.data.regionId !== undefined &&
      parsedProvenance.data.regionId !== input.regionId
    ) {
      diagnostics.push("provenance.regionId disagrees with authoritative input.regionId.");
    }
  }

  if (input.mimeType !== "image/png") {
    diagnostics.push('Only verified "image/png" visual inputs are supported.');
  }

  if (!Sha256HexSchema.safeParse(input.sha256).success) {
    diagnostics.push("sha256 must be a 64-character lowercase/uppercase hex digest.");
  }

  if (!(input.pngBytes instanceof Uint8Array)) {
    diagnostics.push("pngBytes must be a Uint8Array.");
  } else {
    if (input.pngBytes.byteLength !== input.byteLength) {
      diagnostics.push(
        `Actual pngBytes length (${input.pngBytes.byteLength}) does not match declared byteLength (${input.byteLength}).`,
      );
    }
    const png = validateBoundedPngBytes(input.pngBytes, {
      maxByteLength: VISION_REQUEST_LIMITS.maxImageEncodedBytes,
      maxPixels: VISION_REQUEST_LIMITS.maxImagePixels,
      maxDimensionPx: VISION_REQUEST_LIMITS.maxImageDimensionPx,
    });
    if (!png.ok) {
      diagnostics.push(`PNG byte validation failed: ${png.reason}`);
    } else {
      if (png.widthPx !== input.widthPx || png.heightPx !== input.heightPx) {
        diagnostics.push(
          `Actual PNG dimensions (${png.widthPx}x${png.heightPx}) do not match declared dimensions (${input.widthPx}x${input.heightPx}).`,
        );
      }
      if (
        Sha256HexSchema.safeParse(input.sha256).success &&
        png.sha256 !== input.sha256.toLowerCase()
      ) {
        diagnostics.push("Actual PNG SHA-256 digest does not match declared sha256.");
      }
    }
  }

  if (input.nearbyCaption !== undefined) {
    const captionBytes = Buffer.byteLength(input.nearbyCaption, "utf8");
    if (captionBytes > VISION_REQUEST_LIMITS.maxNearbyCaptionUtf8Bytes) {
      diagnostics.push(
        `nearbyCaption (${captionBytes} bytes) exceeds the ${VISION_REQUEST_LIMITS.maxNearbyCaptionUtf8Bytes}-byte limit.`,
      );
    }
  }

  if (input.relevantNativeContext !== undefined) {
    const contextBytes = Buffer.byteLength(input.relevantNativeContext, "utf8");
    if (contextBytes > VISION_REQUEST_LIMITS.maxNativeContextUtf8Bytes) {
      diagnostics.push(
        `relevantNativeContext (${contextBytes} bytes) exceeds the ${VISION_REQUEST_LIMITS.maxNativeContextUtf8Bytes}-byte limit.`,
      );
    }
  }

  if (
    input.remainingIngestionDeadlineMs !== undefined &&
    (!Number.isFinite(input.remainingIngestionDeadlineMs) || input.remainingIngestionDeadlineMs < 0)
  ) {
    diagnostics.push("remainingIngestionDeadlineMs must be a non-negative finite number.");
  }

  if (diagnostics.length > 0 || !parsedProvenance.success) {
    return { ok: false, diagnostics };
  }

  return {
    ok: true,
    normalizedSha256: input.sha256.toLowerCase(),
    verifiedProvenance: parsedProvenance.data,
  };
}
