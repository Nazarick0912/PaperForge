import { createHash, randomUUID } from "node:crypto";
import { ThinkingLevel } from "@google/genai";
import { SourceReferenceListSchema, type SourceReference } from "@paperforge/shared";
import { z } from "zod";
import {
  SUPPORTED_LIVE_EXAM_GEMINI_MODELS,
  type SupportedLiveExamGeminiModel,
} from "../../config/env.js";
import {
  EDUCATIONAL_EXAM_EXPENDITURE_LIMITS,
  GEMINI_4_HYDROGEN_MODEL_ID,
  resolveProductionModelPricing,
} from "../documents/vision/pricing.js";
import { ServiceError } from "../errors.js";
import type { SourceContext } from "../source-context.js";
import type { InstructionalSourceReader } from "./evidence.js";
import {
  buildGeminiBlueprintPrompt,
  GEMINI_BLUEPRINT_PROMPT_VERSION,
  MAX_BLUEPRINT_GUIDANCE_CHARS,
  MAX_BLUEPRINT_REQUEST_BYTES,
} from "./gemini-blueprint-prompt.js";
import {
  buildGeminiBlueprintResponseSchema,
  GEMINI_BLUEPRINT_SCHEMA_VERSION,
} from "./gemini-blueprint-response.js";
import {
  GEMINI_BLUEPRINT_DEADLINE_MS,
  GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
} from "./gemini-blueprint.js";
import { resolveGeminiExamModelProfile } from "./gemini-exam.js";
import {
  deepFreeze,
  prepareStructuralEvidence,
  prepareSupplementalStructuralEvidence,
  resolveStructuralContext,
} from "./structural-evidence.js";

const UuidV4Schema = z.uuidv4();
const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
const ThinkingLevelValueSchema = z.enum([
  ThinkingLevel.MINIMAL,
  ThinkingLevel.LOW,
  ThinkingLevel.MEDIUM,
  ThinkingLevel.HIGH,
]);

/**
 * Single-use, material-bound operator authorization for one live Gemini blueprint extraction
 * request (`PF-06.2B`).
 *
 * Security & accounting properties:
 * - Bound 1:1 to an immutable `authorizationId` and `runId` durably consumed in SQLite under
 *   `operation_kind = 'blueprint-extraction'`.
 * - Cryptographically bound via deterministic canonical SHA-256 fingerprints to:
 *   1. Exact structural source document identity, selection, admission mode, and authoritative
 *      persisted structural evidence (`structuralEvidenceFingerprintSha256`).
 *   2. Exact generation-relevant outbound provider request material, including optional educator
 *      guidance, prompt/schema versions, response schema, model, thinking level, and output cap
 *      (`requestMaterialFingerprintSha256`).
 * - Transport-only runtime parameters (`abortSignal`, `httpOptions.timeout`) are excluded from the
 *   content fingerprint and bounded separately at the transport boundary (`retryOptions.attempts === 1`,
 *   `timeout` clamped to `1..60_000 ms`).
 * - `syntheticStructuralMaterialConfirmed: true` is an explicit operator pilot attestation, NOT an
 *   automated confidentiality classifier.
 */
export interface LiveBlueprintExtractionAuthorization {
  readonly authorized: true;
  readonly authorizationId: string;
  readonly runId: string;
  readonly operationKind: "blueprint-extraction";
  readonly purpose: string;
  readonly syntheticStructuralMaterialConfirmed: true;
  readonly maxDispatches: 1;
  readonly modelId: SupportedLiveExamGeminiModel;
  readonly thinkingLevel: ThinkingLevel;
  readonly candidateCount: 1;
  readonly maxOutputTokens: number;
  readonly promptVersion: typeof GEMINI_BLUEPRINT_PROMPT_VERSION;
  readonly responseSchemaVersion: typeof GEMINI_BLUEPRINT_SCHEMA_VERSION;
  readonly admitSupplementalEvidence: boolean;
  readonly guidance: string | null;
  readonly maxReservedMicroMyr: number;
  readonly structuralSourceDocumentId: string;
  readonly structuralReferences: readonly SourceReference[];
  readonly structuralEvidenceFingerprintSha256: string;
  readonly requestMaterialFingerprintSha256: string;
}

export interface IssueSingleUseHydrogenBlueprintPilotAuthorizationInput {
  readonly authorizationId?: string;
  readonly runId?: string;
  readonly purpose: string;
  /** Explicit operator attestation that only synthetic structural material is authorized. */
  readonly syntheticStructuralMaterialConfirmed: true;
  readonly structuralReferences: readonly SourceReference[];
  readonly sources: InstructionalSourceReader;
  readonly admitSupplementalEvidence?: boolean;
  readonly guidance?: string;
  readonly modelId?: SupportedLiveExamGeminiModel;
  readonly maxOutputTokens?: number;
  readonly maxReservedMicroMyr?: number;
}

export interface FrozenBlueprintExtractionAuthorizationSnapshot {
  readonly authorization: LiveBlueprintExtractionAuthorization;
  readonly bindingSha256: string;
}

const LiveBlueprintExtractionAuthorizationSchema = z.strictObject({
  authorized: z.literal(true),
  authorizationId: UuidV4Schema,
  runId: UuidV4Schema,
  operationKind: z.literal("blueprint-extraction"),
  purpose: z.string().trim().min(1).max(256),
  syntheticStructuralMaterialConfirmed: z.literal(true),
  maxDispatches: z.literal(1),
  modelId: z.enum(SUPPORTED_LIVE_EXAM_GEMINI_MODELS),
  thinkingLevel: ThinkingLevelValueSchema,
  candidateCount: z.literal(1),
  maxOutputTokens: z.number().int().min(1).max(GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS),
  promptVersion: z.literal(GEMINI_BLUEPRINT_PROMPT_VERSION),
  responseSchemaVersion: z.literal(GEMINI_BLUEPRINT_SCHEMA_VERSION),
  admitSupplementalEvidence: z.boolean(),
  guidance: z.string().max(MAX_BLUEPRINT_GUIDANCE_CHARS).nullable(),
  maxReservedMicroMyr: z
    .number()
    .int()
    .min(1)
    .max(EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr),
  structuralSourceDocumentId: UuidV4Schema,
  structuralReferences: SourceReferenceListSchema.min(1),
  structuralEvidenceFingerprintSha256: Sha256HexSchema,
  requestMaterialFingerprintSha256: Sha256HexSchema,
});

function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJsonStringify(item))).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const fieldValue = record[key];
    if (fieldValue === undefined) {
      continue;
    }
    entries.push(`${JSON.stringify(key)}:${canonicalJsonStringify(fieldValue)}`);
  }
  return `{${entries.join(",")}}`;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizeGuidance(guidance: string | null | undefined): string | null {
  if (guidance === undefined || guidance === null) {
    return null;
  }
  const trimmed = guidance.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > MAX_BLUEPRINT_GUIDANCE_CHARS) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Educator blueprint guidance must not exceed ${MAX_BLUEPRINT_GUIDANCE_CHARS} characters.`,
    );
  }
  return trimmed;
}

function normalizeReference(reference: SourceReference): SourceReference {
  return reference.segmentId !== undefined
    ? Object.freeze({
        documentId: reference.documentId.toLowerCase(),
        segmentId: reference.segmentId.toLowerCase(),
      })
    : Object.freeze({
        documentId: reference.documentId.toLowerCase(),
      });
}

function normalizeStructuralReferences(
  references: readonly SourceReference[],
): readonly SourceReference[] {
  const parsed = SourceReferenceListSchema.min(1).safeParse(references);
  if (!parsed.success) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Supply one or more unique canonical structural source references.",
    );
  }
  return Object.freeze(parsed.data.map(normalizeReference));
}

function areCanonicalSelectionsEqual(
  actual: readonly SourceReference[],
  expected: readonly SourceReference[],
): boolean {
  if (actual.length !== expected.length) {
    return false;
  }
  for (let i = 0; i < actual.length; i += 1) {
    const a = actual[i]!;
    const b = expected[i]!;
    if (
      a.documentId.toLowerCase() !== b.documentId.toLowerCase() ||
      (a.segmentId?.toLowerCase() ?? null) !== (b.segmentId?.toLowerCase() ?? null)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Computes a deterministic canonical SHA-256 fingerprint over the authoritative persisted
 * structural evidence snapshot (native evidence, warnings, omissions, issues, exact canonical
 * selection, and — when explicitly admitted — bounded eligible supplemental evidence).
 */
export function computeStructuralEvidenceFingerprintSha256(
  structuralContext: SourceContext,
  admitSupplementalEvidence: boolean,
): string {
  const evidence = prepareStructuralEvidence(structuralContext);
  const supplemental = admitSupplementalEvidence
    ? prepareSupplementalStructuralEvidence(structuralContext)
    : [];
  const canonicalPayload = {
    admitSupplementalEvidence,
    requestedReferences: structuralContext.requestedReferences.map(normalizeReference),
    documentId: evidence.documentId.toLowerCase(),
    status: evidence.status,
    warnings: evidence.warnings,
    omissions: evidence.omissions,
    entries: evidence.entries,
    textUnits: evidence.textUnits,
    entryCount: evidence.entryCount,
    issues: evidence.issues,
    supplemental,
  };
  return sha256Hex(canonicalJsonStringify(canonicalPayload));
}

/**
 * Computes a deterministic canonical SHA-256 fingerprint over ALL generation-relevant outbound
 * blueprint extraction provider material.
 *
 * Covered fields:
 * - `modelId`, `thinkingLevel`, `candidateCount`, `maxOutputTokens`, `responseMimeType`
 * - `promptVersion`, `responseSchemaVersion`, `admitSupplementalEvidence`
 * - `responseJsonSchema`, `systemInstruction`, `contents` (which embeds sanitized optional guidance)
 *
 * Excluded transport-only runtime fields (validated separately):
 * - `abortSignal` (per-invocation runtime signal, non-serializable)
 * - `httpOptions.timeout` (bounded per-request deadline `1..60_000 ms`)
 */
export function computeBlueprintRequestMaterialFingerprintSha256(params: {
  readonly modelId: string;
  readonly thinkingLevel: ThinkingLevel;
  readonly candidateCount: number;
  readonly maxOutputTokens: number;
  readonly responseMimeType: string;
  readonly promptVersion: string;
  readonly responseSchemaVersion: string;
  readonly admitSupplementalEvidence: boolean;
  readonly responseJsonSchema: unknown;
  readonly systemInstruction: string;
  readonly contents: string;
}): string {
  return sha256Hex(
    canonicalJsonStringify({
      modelId: params.modelId.replace(/^models\//, "").trim(),
      thinkingLevel: params.thinkingLevel,
      candidateCount: params.candidateCount,
      maxOutputTokens: params.maxOutputTokens,
      responseMimeType: params.responseMimeType,
      promptVersion: params.promptVersion,
      responseSchemaVersion: params.responseSchemaVersion,
      admitSupplementalEvidence: params.admitSupplementalEvidence,
      responseJsonSchema: params.responseJsonSchema,
      systemInstruction: params.systemInstruction,
      contents: params.contents,
    }),
  );
}

/**
 * Computes the immutable SHA-256 authorization binding digest persisted in SQLite
 * (`ai_usage_attempts.authorization_binding_sha256`) for a validated blueprint extraction
 * pilot authorization.
 */
export function computeBlueprintExtractionAuthorizationBindingSha256(
  authorization: LiveBlueprintExtractionAuthorization,
): string {
  return sha256Hex(
    canonicalJsonStringify({
      authorized: authorization.authorized,
      authorizationId: authorization.authorizationId.toLowerCase(),
      runId: authorization.runId.toLowerCase(),
      operationKind: authorization.operationKind,
      purpose: authorization.purpose.trim(),
      syntheticStructuralMaterialConfirmed: authorization.syntheticStructuralMaterialConfirmed,
      maxDispatches: authorization.maxDispatches,
      modelId: authorization.modelId,
      thinkingLevel: authorization.thinkingLevel,
      candidateCount: authorization.candidateCount,
      maxOutputTokens: authorization.maxOutputTokens,
      promptVersion: authorization.promptVersion,
      responseSchemaVersion: authorization.responseSchemaVersion,
      admitSupplementalEvidence: authorization.admitSupplementalEvidence,
      guidance: authorization.guidance,
      maxReservedMicroMyr: authorization.maxReservedMicroMyr,
      structuralSourceDocumentId: authorization.structuralSourceDocumentId.toLowerCase(),
      structuralReferences: authorization.structuralReferences.map(normalizeReference),
      structuralEvidenceFingerprintSha256:
        authorization.structuralEvidenceFingerprintSha256.toLowerCase(),
      requestMaterialFingerprintSha256:
        authorization.requestMaterialFingerprintSha256.toLowerCase(),
    }),
  );
}

/**
 * Validates, deep-clones, normalizes, and deeply freezes a caller-supplied blueprint extraction
 * authorization so subsequent in-memory mutation of the original object cannot alter dispatch bounds.
 */
export function cloneAndFreezeLiveBlueprintExtractionAuthorization(
  raw: unknown,
):
  | { readonly ok: true; readonly snapshot: FrozenBlueprintExtractionAuthorizationSnapshot }
  | { readonly ok: false; readonly message: string } {
  if (raw === null || raw === undefined) {
    return {
      ok: false,
      message:
        "Live Gemini blueprint extraction requires explicit single-use, material-bound authorization confirming synthetic structural material.",
    };
  }

  const parsed = LiveBlueprintExtractionAuthorizationSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      message:
        "Live Gemini blueprint extraction authorization is invalid or incomplete; explicit single-use authorization bound to structural source, persisted evidence, request material, model, and max reservation is required.",
    };
  }

  const data = parsed.data;
  const pricing = resolveProductionModelPricing(data.modelId);
  if (pricing === null) {
    return {
      ok: false,
      message: `Authorized model "${data.modelId}" is not in the verified priced model registry.`,
    };
  }

  const profile = resolveGeminiExamModelProfile(data.modelId);
  if (
    data.thinkingLevel !== profile.thinkingLevel ||
    !pricing.supportedThinkingLevels.includes(data.thinkingLevel.toUpperCase())
  ) {
    return {
      ok: false,
      message: `Authorized thinkingLevel "${data.thinkingLevel}" does not match pinned profile "${profile.thinkingLevel}" for model "${data.modelId}".`,
    };
  }

  if (data.maxOutputTokens > pricing.maxSyncOutputTokens) {
    return {
      ok: false,
      message: `Authorized maxOutputTokens (${data.maxOutputTokens}) exceeds pinned model synchronous output ceiling (${pricing.maxSyncOutputTokens}).`,
    };
  }

  const normalizedDocId = data.structuralSourceDocumentId.toLowerCase();
  const frozenRefs = Object.freeze(data.structuralReferences.map(normalizeReference));
  if (frozenRefs.some((ref) => ref.documentId !== normalizedDocId)) {
    return {
      ok: false,
      message:
        "Authorized structuralReferences must all belong to the bound structuralSourceDocumentId.",
    };
  }

  const normalizedGuidance =
    data.guidance !== null && data.guidance.trim().length > 0 ? data.guidance.trim() : null;
  if (data.guidance !== normalizedGuidance) {
    return {
      ok: false,
      message:
        "Authorized guidance must be normalized (trimmed non-empty string or null); refusing malformed authorization.",
    };
  }

  const frozenAuth: LiveBlueprintExtractionAuthorization = Object.freeze({
    authorized: true,
    authorizationId: data.authorizationId.toLowerCase(),
    runId: data.runId.toLowerCase(),
    operationKind: "blueprint-extraction",
    purpose: data.purpose,
    syntheticStructuralMaterialConfirmed: true,
    maxDispatches: 1,
    modelId: data.modelId,
    thinkingLevel: data.thinkingLevel,
    candidateCount: 1,
    maxOutputTokens: data.maxOutputTokens,
    promptVersion: data.promptVersion,
    responseSchemaVersion: data.responseSchemaVersion,
    admitSupplementalEvidence: data.admitSupplementalEvidence,
    guidance: normalizedGuidance,
    maxReservedMicroMyr: data.maxReservedMicroMyr,
    structuralSourceDocumentId: normalizedDocId,
    structuralReferences: frozenRefs,
    structuralEvidenceFingerprintSha256: data.structuralEvidenceFingerprintSha256.toLowerCase(),
    requestMaterialFingerprintSha256: data.requestMaterialFingerprintSha256.toLowerCase(),
  });

  const bindingSha256 = computeBlueprintExtractionAuthorizationBindingSha256(frozenAuth);
  return {
    ok: true,
    snapshot: Object.freeze({
      authorization: frozenAuth,
      bindingSha256,
    }),
  };
}

/**
 * Issues a deeply frozen, single-use, material-bound Hydrogen pilot authorization for live
 * blueprint extraction directly from the authoritative persisted SQLite structural source.
 */
export function createSingleUseHydrogenBlueprintPilotAuthorization(
  input: IssueSingleUseHydrogenBlueprintPilotAuthorizationInput,
): LiveBlueprintExtractionAuthorization {
  if (input.syntheticStructuralMaterialConfirmed !== true) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Operator confirmation of synthetic structural material is required to issue blueprint extraction pilot authorization.",
    );
  }
  const authorizationId = UuidV4Schema.parse(input.authorizationId ?? randomUUID()).toLowerCase();
  const runId = UuidV4Schema.parse(input.runId ?? randomUUID()).toLowerCase();
  const purpose = z.string().trim().min(1).max(256).parse(input.purpose);
  const modelId: SupportedLiveExamGeminiModel = input.modelId ?? GEMINI_4_HYDROGEN_MODEL_ID;
  const pricing = resolveProductionModelPricing(modelId);
  if (pricing === null) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Model "${modelId}" is not in the verified priced model registry.`,
    );
  }
  const profile = resolveGeminiExamModelProfile(modelId);
  const maxOutputTokens = z
    .number()
    .int()
    .min(1)
    .max(Math.min(GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS, pricing.maxSyncOutputTokens))
    .parse(input.maxOutputTokens ?? GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS);
  const maxReservedMicroMyr = z
    .number()
    .int()
    .min(1)
    .max(EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr)
    .parse(input.maxReservedMicroMyr ?? EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr);
  const admitSupplementalEvidence = input.admitSupplementalEvidence === true;
  const normalizedGuidance = normalizeGuidance(input.guidance);
  const normalizedRefs = normalizeStructuralReferences(input.structuralReferences);

  const structuralContext = resolveStructuralContext(normalizedRefs, input.sources);
  const evidence = prepareStructuralEvidence(structuralContext);
  const plan = buildGeminiBlueprintPrompt(
    {
      structuralSources: structuralContext,
      ...(normalizedGuidance !== null ? { guidance: normalizedGuidance } : {}),
    },
    { admitSupplementalEvidence },
  );

  const structuralEvidenceFingerprintSha256 = computeStructuralEvidenceFingerprintSha256(
    structuralContext,
    admitSupplementalEvidence,
  );
  const requestMaterialFingerprintSha256 = computeBlueprintRequestMaterialFingerprintSha256({
    modelId,
    thinkingLevel: profile.thinkingLevel,
    candidateCount: 1,
    maxOutputTokens,
    responseMimeType: "application/json",
    promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
    responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
    admitSupplementalEvidence,
    responseJsonSchema: buildGeminiBlueprintResponseSchema(),
    systemInstruction: plan.systemInstruction,
    contents: plan.contents,
  });

  const frozen = cloneAndFreezeLiveBlueprintExtractionAuthorization({
    authorized: true,
    authorizationId,
    runId,
    operationKind: "blueprint-extraction",
    purpose,
    syntheticStructuralMaterialConfirmed: true,
    maxDispatches: 1,
    modelId,
    thinkingLevel: profile.thinkingLevel,
    candidateCount: 1,
    maxOutputTokens,
    promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
    responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
    admitSupplementalEvidence,
    guidance: normalizedGuidance,
    maxReservedMicroMyr,
    structuralSourceDocumentId: evidence.documentId.toLowerCase(),
    structuralReferences: normalizedRefs,
    structuralEvidenceFingerprintSha256,
    requestMaterialFingerprintSha256,
  });

  if (!frozen.ok) {
    throw new ServiceError("INVALID_INPUT", frozen.message);
  }
  return frozen.snapshot.authorization;
}

/**
 * Verifies an incoming blueprint extraction request AND authoritative persisted SQLite structural
 * source evidence against the frozen single-use pilot authorization BEFORE reserving or dispatching.
 */
export function verifyBlueprintRequestAgainstAuthorization(params: {
  readonly authorization: LiveBlueprintExtractionAuthorization;
  readonly incomingContext: SourceContext;
  readonly guidance?: string;
  readonly admitSupplementalEvidence: boolean;
  readonly sources: InstructionalSourceReader;
}): void {
  const { authorization, sources } = params;

  if (params.admitSupplementalEvidence !== authorization.admitSupplementalEvidence) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Supplemental evidence admission mode does not match the authorized blueprint extraction pilot; refusing dispatch.",
    );
  }

  let normalizedGuidance: string | null;
  try {
    normalizedGuidance = normalizeGuidance(params.guidance);
  } catch (cause) {
    throw new ServiceError(
      "INVALID_INPUT",
      cause instanceof Error ? cause.message : "Invalid educator blueprint guidance.",
    );
  }
  if (normalizedGuidance !== authorization.guidance) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Educator blueprint guidance does not match the authorized pilot guidance; refusing dispatch.",
    );
  }

  // 1. Verify incoming context is an intact persisted structural context matching the exact source
  //    document ID, canonical selection, and evidence fingerprint.
  let incomingEvidenceHash: string;
  try {
    const incomingEvidence = prepareStructuralEvidence(params.incomingContext);
    if (
      incomingEvidence.documentId.toLowerCase() !==
      authorization.structuralSourceDocumentId.toLowerCase()
    ) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Structural source document identity does not match the authorized blueprint extraction pilot; refusing dispatch.",
      );
    }
    const incomingSelection = params.incomingContext.requestedReferences.map(normalizeReference);
    if (!areCanonicalSelectionsEqual(incomingSelection, authorization.structuralReferences)) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "Structural source selection does not match the authorized blueprint extraction selection; refusing dispatch.",
      );
    }
    incomingEvidenceHash = computeStructuralEvidenceFingerprintSha256(
      params.incomingContext,
      params.admitSupplementalEvidence,
    );
  } catch (error) {
    if (error instanceof ServiceError) {
      throw error;
    }
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Incoming structural context could not be verified against blueprint extraction authorization.",
    );
  }

  if (incomingEvidenceHash !== authorization.structuralEvidenceFingerprintSha256.toLowerCase()) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Incoming structural evidence does not match the authorized blueprint extraction evidence snapshot; refusing dispatch.",
    );
  }

  // 2. Re-read authoritative persisted SQLite source evidence directly so changes made after
  //    authorization issuance (or stale caller-held SourceContext objects) cannot authorize dispatch.
  let freshContext: SourceContext;
  try {
    freshContext = resolveStructuralContext(authorization.structuralReferences, sources);
  } catch (cause) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Authorized structural source evidence could not be re-verified from persisted storage; refusing dispatch.",
      { cause },
    );
  }

  const freshEvidenceHash = computeStructuralEvidenceFingerprintSha256(
    freshContext,
    authorization.admitSupplementalEvidence,
  );
  if (freshEvidenceHash !== authorization.structuralEvidenceFingerprintSha256.toLowerCase()) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Authoritative persisted structural source evidence has changed since blueprint extraction authorization was issued; refusing dispatch.",
    );
  }

  // 3. Recompute exact outbound request material fingerprint from freshly verified SQLite evidence.
  const verifiedPlan = buildGeminiBlueprintPrompt(
    {
      structuralSources: freshContext,
      ...(authorization.guidance !== null ? { guidance: authorization.guidance } : {}),
    },
    { admitSupplementalEvidence: authorization.admitSupplementalEvidence },
  );
  const verifiedRequestMaterialHash = computeBlueprintRequestMaterialFingerprintSha256({
    modelId: authorization.modelId,
    thinkingLevel: authorization.thinkingLevel,
    candidateCount: authorization.candidateCount,
    maxOutputTokens: authorization.maxOutputTokens,
    responseMimeType: "application/json",
    promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
    responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
    admitSupplementalEvidence: authorization.admitSupplementalEvidence,
    responseJsonSchema: buildGeminiBlueprintResponseSchema(),
    systemInstruction: verifiedPlan.systemInstruction,
    contents: verifiedPlan.contents,
  });
  if (
    verifiedRequestMaterialHash !== authorization.requestMaterialFingerprintSha256.toLowerCase()
  ) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Prepared blueprint extraction request material does not match the authorized request fingerprint; refusing dispatch.",
    );
  }
}

export interface FrozenAuthorizedBlueprintOutboundRequest {
  readonly model: SupportedLiveExamGeminiModel;
  readonly contents: string;
  readonly config: {
    readonly systemInstruction: string;
    readonly responseMimeType: "application/json";
    readonly responseJsonSchema: Readonly<Record<string, unknown>>;
    readonly candidateCount: 1;
    readonly maxOutputTokens: number;
    readonly thinkingConfig: {
      readonly thinkingLevel: ThinkingLevel;
    };
    readonly httpOptions: {
      readonly timeout?: number;
      readonly retryOptions: {
        readonly attempts: 1;
      };
    };
  };
}

export interface ValidatedAuthorizedBlueprintOutboundSnapshot {
  readonly snapshot: FrozenAuthorizedBlueprintOutboundRequest;
  readonly serializedBytes: number;
  readonly requestMaterialHash: string;
}

const StrictOutboundThinkingConfigSchema = z.strictObject({
  thinkingLevel: ThinkingLevelValueSchema,
});

const StrictOutboundRetryOptionsSchema = z.strictObject({
  attempts: z.literal(1),
});

const StrictOutboundHttpOptionsSchema = z.strictObject({
  timeout: z.number().int().min(1).max(GEMINI_BLUEPRINT_DEADLINE_MS).optional(),
  retryOptions: StrictOutboundRetryOptionsSchema,
});

const StrictOutboundConfigWithoutSignalSchema = z.strictObject({
  systemInstruction: z.string().min(1),
  responseMimeType: z.literal("application/json"),
  responseJsonSchema: z.unknown(),
  candidateCount: z.literal(1),
  maxOutputTokens: z.number().int().min(1).max(GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS),
  thinkingConfig: StrictOutboundThinkingConfigSchema,
  httpOptions: StrictOutboundHttpOptionsSchema,
});

const StrictOutboundRequestWithoutSignalSchema = z.strictObject({
  model: z.string().trim().min(1),
  contents: z.string().min(1),
  config: StrictOutboundConfigWithoutSignalSchema,
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function assertOwnDataPropertiesOnly(record: Record<string, unknown>, label: string): void {
  if (Object.getOwnPropertySymbols(record).length > 0) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Blueprint extraction ${label} must not contain symbol properties.`,
    );
  }
  for (const key of Object.keys(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor === undefined || descriptor.get !== undefined || descriptor.set !== undefined) {
      throw new ServiceError(
        "INVALID_INPUT",
        `Blueprint extraction ${label} must contain plain data properties only (property "${key}" rejected).`,
      );
    }
  }
}

function clonePlainJsonValue(value: unknown, seen: Set<unknown>, depth: number): unknown {
  if (depth > 32) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Blueprint extraction responseJsonSchema exceeds maximum allowed nesting depth.",
    );
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Blueprint extraction responseJsonSchema must not contain non-finite numbers.",
      );
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Blueprint extraction responseJsonSchema must not contain circular references.",
      );
    }
    seen.add(value);
    const cloned = value.map((item) => {
      if (item === undefined) {
        throw new ServiceError(
          "INVALID_INPUT",
          "Blueprint extraction responseJsonSchema arrays must not contain undefined elements.",
        );
      }
      return clonePlainJsonValue(item, seen, depth + 1);
    });
    seen.delete(value);
    return cloned;
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Blueprint extraction responseJsonSchema must not contain circular references.",
      );
    }
    assertOwnDataPropertiesOnly(value, "responseJsonSchema");
    seen.add(value);
    const cloned: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const prop = value[key];
      if (prop === undefined) {
        throw new ServiceError(
          "INVALID_INPUT",
          `Blueprint extraction responseJsonSchema must not contain undefined property "${key}".`,
        );
      }
      cloned[key] = clonePlainJsonValue(prop, seen, depth + 1);
    }
    seen.delete(value);
    return cloned;
  }
  throw new ServiceError(
    "INVALID_INPUT",
    "Blueprint extraction responseJsonSchema must contain plain JSON values only.",
  );
}

/**
 * Recursively validates the complete permitted outbound blueprint extraction request structure,
 * rejects any unknown generation-affecting fields (such as `thinkingConfig.includeThoughts`,
 * sampling overrides, extra `httpOptions`, or unexpected nested keys), verifies the exact
 * single-use authorization fingerprint, and returns an application-owned, detached, deeply frozen
 * outbound request snapshot (`PF062B-01`).
 */
export function validateAndFreezeAuthorizedBlueprintOutboundRequest(params: {
  readonly rawRequest: unknown;
  readonly pinnedModelId: SupportedLiveExamGeminiModel;
  readonly maxSyncOutputTokens: number;
  readonly supportedThinkingLevels: readonly string[];
  readonly authorization: LiveBlueprintExtractionAuthorization;
}): ValidatedAuthorizedBlueprintOutboundSnapshot {
  const { rawRequest, pinnedModelId, maxSyncOutputTokens, supportedThinkingLevels, authorization } =
    params;

  if (!isPlainRecord(rawRequest)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Blueprint extraction transport request must be a plain object.",
    );
  }
  assertOwnDataPropertiesOnly(rawRequest, "request");

  const rawConfig = rawRequest.config;
  if (!isPlainRecord(rawConfig)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Blueprint extraction transport request.config must be a plain object.",
    );
  }
  assertOwnDataPropertiesOnly(rawConfig, "request.config");

  const abortSignal = rawConfig.abortSignal;
  if (!(abortSignal instanceof AbortSignal)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Blueprint extraction transport requires a valid AbortSignal in request.config.abortSignal.",
    );
  }

  if (isPlainRecord(rawConfig.thinkingConfig)) {
    assertOwnDataPropertiesOnly(rawConfig.thinkingConfig, "request.config.thinkingConfig");
  }
  if (isPlainRecord(rawConfig.httpOptions)) {
    assertOwnDataPropertiesOnly(rawConfig.httpOptions, "request.config.httpOptions");
    if (isPlainRecord(rawConfig.httpOptions.retryOptions)) {
      assertOwnDataPropertiesOnly(
        rawConfig.httpOptions.retryOptions,
        "request.config.httpOptions.retryOptions",
      );
    }
  }

  const configWithoutSignal: Record<string, unknown> = {};
  for (const key of Object.keys(rawConfig)) {
    if (key === "abortSignal") {
      continue;
    }
    configWithoutSignal[key] = rawConfig[key];
  }

  const parsed = StrictOutboundRequestWithoutSignalSchema.safeParse({
    ...rawRequest,
    config: configWithoutSignal,
  });
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`)
      .slice(0, 3)
      .join("; ");
    throw new ServiceError(
      "INVALID_INPUT",
      `Outbound blueprint extraction request failed strict structure validation (unknown or invalid generation-affecting fields are rejected): ${issueSummary}`,
    );
  }

  const data = parsed.data;
  const requestedModelNormalized = data.model.replace(/^models\//, "").trim();
  if (requestedModelNormalized !== pinnedModelId) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Blueprint request model "${requestedModelNormalized}" does not match pinned model "${pinnedModelId}"; refusing automatic substitution.`,
    );
  }
  if (pinnedModelId !== authorization.modelId) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      `Transport model "${pinnedModelId}" does not match authorized blueprint pilot model "${authorization.modelId}"; refusing dispatch.`,
    );
  }
  if (data.config.maxOutputTokens > maxSyncOutputTokens) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Blueprint extraction maxOutputTokens (${data.config.maxOutputTokens}) exceeds pinned model synchronous output ceiling (${maxSyncOutputTokens}).`,
    );
  }
  if (data.config.maxOutputTokens !== authorization.maxOutputTokens) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      `Blueprint request maxOutputTokens (${data.config.maxOutputTokens}) does not match authorized pilot bound (${authorization.maxOutputTokens}); refusing dispatch.`,
    );
  }
  const thinkingLevel = data.config.thinkingConfig.thinkingLevel;
  if (!supportedThinkingLevels.includes(thinkingLevel.toUpperCase())) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Thinking level "${thinkingLevel}" is not supported by pinned model "${pinnedModelId}".`,
    );
  }
  if (thinkingLevel !== authorization.thinkingLevel) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      `Blueprint request thinkingLevel "${thinkingLevel}" does not match authorized pilot profile "${authorization.thinkingLevel}"; refusing dispatch.`,
    );
  }
  if (!isPlainRecord(data.config.responseJsonSchema)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Blueprint extraction responseJsonSchema must be a plain JSON schema object.",
    );
  }
  const clonedSchema = clonePlainJsonValue(data.config.responseJsonSchema, new Set(), 0) as Record<
    string,
    unknown
  >;

  const detachedSnapshot: FrozenAuthorizedBlueprintOutboundRequest = deepFreeze({
    model: pinnedModelId,
    contents: data.contents,
    config: {
      systemInstruction: data.config.systemInstruction,
      responseMimeType: "application/json",
      responseJsonSchema: clonedSchema,
      candidateCount: 1,
      maxOutputTokens: data.config.maxOutputTokens,
      thinkingConfig: {
        thinkingLevel,
      },
      httpOptions: {
        ...(data.config.httpOptions.timeout !== undefined
          ? { timeout: data.config.httpOptions.timeout }
          : {}),
        retryOptions: {
          attempts: 1,
        },
      },
    },
  });

  const serializedBytes = Buffer.byteLength(JSON.stringify(detachedSnapshot), "utf8");
  if (serializedBytes > MAX_BLUEPRINT_REQUEST_BYTES) {
    throw new ServiceError(
      "INVALID_INPUT",
      `The serialized Gemini blueprint request exceeds ${MAX_BLUEPRINT_REQUEST_BYTES / 1024} KiB.`,
    );
  }

  const requestMaterialHash = computeBlueprintRequestMaterialFingerprintSha256({
    modelId: detachedSnapshot.model,
    thinkingLevel: detachedSnapshot.config.thinkingConfig.thinkingLevel,
    candidateCount: detachedSnapshot.config.candidateCount,
    maxOutputTokens: detachedSnapshot.config.maxOutputTokens,
    responseMimeType: detachedSnapshot.config.responseMimeType,
    promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
    responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
    admitSupplementalEvidence: authorization.admitSupplementalEvidence,
    responseJsonSchema: detachedSnapshot.config.responseJsonSchema,
    systemInstruction: detachedSnapshot.config.systemInstruction,
    contents: detachedSnapshot.contents,
  });
  if (requestMaterialHash !== authorization.requestMaterialFingerprintSha256) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Outbound blueprint extraction request material does not match the authorized pilot request fingerprint; refusing dispatch.",
    );
  }

  return Object.freeze({
    snapshot: detachedSnapshot,
    serializedBytes,
    requestMaterialHash,
  });
}

/**
 * Re-reads authoritative persisted SQLite structural evidence and recomputes both the structural
 * evidence fingerprint and authoritative outbound request material fingerprint against the frozen
 * single-use authorization (`PF062B-01`).
 */
export function revalidatePersistedStructuralAuthorityForAuthorization(params: {
  readonly authorization: LiveBlueprintExtractionAuthorization;
  readonly sources: InstructionalSourceReader;
}): {
  readonly freshStructuralEvidenceHash: string;
  readonly verifiedRequestMaterialHash: string;
} {
  const { authorization, sources } = params;
  let freshContext: SourceContext;
  try {
    freshContext = resolveStructuralContext(authorization.structuralReferences, sources);
  } catch (cause) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Authorized structural source evidence could not be re-verified from persisted storage before dispatch.",
      { cause },
    );
  }

  const freshStructuralEvidenceHash = computeStructuralEvidenceFingerprintSha256(
    freshContext,
    authorization.admitSupplementalEvidence,
  );
  if (freshStructuralEvidenceHash !== authorization.structuralEvidenceFingerprintSha256) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Authoritative persisted structural evidence has changed since blueprint extraction authorization was issued; refusing dispatch.",
    );
  }

  const verifiedPlan = buildGeminiBlueprintPrompt(
    {
      structuralSources: freshContext,
      ...(authorization.guidance !== null ? { guidance: authorization.guidance } : {}),
    },
    { admitSupplementalEvidence: authorization.admitSupplementalEvidence },
  );
  const verifiedRequestMaterialHash = computeBlueprintRequestMaterialFingerprintSha256({
    modelId: authorization.modelId,
    thinkingLevel: authorization.thinkingLevel,
    candidateCount: authorization.candidateCount,
    maxOutputTokens: authorization.maxOutputTokens,
    responseMimeType: "application/json",
    promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
    responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
    admitSupplementalEvidence: authorization.admitSupplementalEvidence,
    responseJsonSchema: buildGeminiBlueprintResponseSchema(),
    systemInstruction: verifiedPlan.systemInstruction,
    contents: verifiedPlan.contents,
  });
  if (verifiedRequestMaterialHash !== authorization.requestMaterialFingerprintSha256) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Authoritative persisted structural source material no longer matches the authorized blueprint extraction request fingerprint; refusing dispatch.",
    );
  }

  return {
    freshStructuralEvidenceHash,
    verifiedRequestMaterialHash,
  };
}
