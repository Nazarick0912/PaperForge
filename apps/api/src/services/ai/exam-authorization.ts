import { createHash, randomUUID } from "node:crypto";
import { ThinkingLevel } from "@google/genai";
import {
  ExamBlueprintSchema,
  SourceReferenceListSchema,
  type ExamBlueprint,
  type SourceReference,
} from "@paperforge/shared";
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
import {
  canonicalizeInstructionalSelection,
  getAuthoritativeOriginalSelection,
  evidencePassages,
  preparePilotEvidence,
  resolveInstructionalContext,
  type InstructionalSourceReader,
} from "./evidence.js";
import { buildGeminiExamPrompt, GEMINI_EXAM_PROMPT_VERSION } from "./gemini-exam-prompt.js";
import {
  buildGeminiExamResponseSchema,
  GEMINI_EXAM_SCHEMA_VERSION,
} from "./gemini-exam-response.js";
import {
  GEMINI_EXAM_DEADLINE_MS,
  GEMINI_EXAM_MAX_OUTPUT_TOKENS,
  MAX_GEMINI_EXAM_REQUEST_BYTES,
  resolveGeminiExamModelProfile,
} from "./gemini-exam.js";

const UuidV4Schema = z.uuidv4();
const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
const ThinkingLevelValueSchema = z.enum([
  ThinkingLevel.MINIMAL,
  ThinkingLevel.LOW,
  ThinkingLevel.MEDIUM,
  ThinkingLevel.HIGH,
]);

/**
 * Single-use, material-bound operator authorization for one live educational examination request
 * (`OBS-54-02`).
 *
 * Security & accounting properties:
 * - Bound 1:1 to an immutable `authorizationId` and `runId` durably consumed in SQLite on dispatch.
 * - Cryptographically bound via deterministic canonical SHA-256 fingerprints to:
 *   1. Exact confirmed `ExamBlueprint` (`blueprintId` + `blueprintFingerprintSha256`).
 *   2. Exact authorized instructional selection and authoritative persisted native-text evidence
 *      (`instructionalReferences` + `admittedEvidenceFingerprintSha256`).
 *   3. Exact outbound data-only request payload (`requestMaterialFingerprintSha256`).
 * - Bound to exact model, thinking level, candidate count (1), output ceiling, prompt/schema
 *   versions, and maximum conservative reservation (`maxReservedMicroMyr <= RM8`).
 * - `syntheticInstructionalMaterialConfirmed: true` is an explicit operator attestation, NOT an
 *   automated confidentiality classifier.
 */
export interface LiveEducationalExamAuthorization {
  readonly authorized: true;
  readonly authorizationId: string;
  readonly runId: string;
  readonly operationKind: "exam-generation";
  readonly purpose: string;
  readonly syntheticInstructionalMaterialConfirmed: true;
  readonly maxDispatches: 1;
  readonly modelId: SupportedLiveExamGeminiModel;
  readonly thinkingLevel: ThinkingLevel;
  readonly candidateCount: 1;
  readonly maxOutputTokens: number;
  readonly promptVersion: typeof GEMINI_EXAM_PROMPT_VERSION;
  readonly responseSchemaVersion: typeof GEMINI_EXAM_SCHEMA_VERSION;
  readonly maxReservedMicroMyr: number;
  readonly instructionalReferences: readonly SourceReference[];
  readonly admittedEvidenceFingerprintSha256: string;
  readonly blueprintId: string;
  readonly blueprintFingerprintSha256: string;
  readonly requestMaterialFingerprintSha256: string;
}

export interface IssueSingleUseHydrogenExamPilotAuthorizationInput {
  readonly authorizationId?: string;
  readonly runId?: string;
  readonly purpose: string;
  /** Explicit operator attestation that only synthetic instructional material is authorized. */
  readonly syntheticInstructionalMaterialConfirmed: true;
  readonly blueprint: ExamBlueprint;
  readonly instructionalReferences: readonly SourceReference[];
  readonly sources: InstructionalSourceReader;
  readonly modelId?: SupportedLiveExamGeminiModel;
  readonly maxOutputTokens?: number;
  readonly maxReservedMicroMyr?: number;
}

export interface FrozenEducationalExamAuthorizationSnapshot {
  readonly authorization: LiveEducationalExamAuthorization;
  readonly bindingSha256: string;
}

const LiveEducationalExamAuthorizationSchema = z.strictObject({
  authorized: z.literal(true),
  authorizationId: UuidV4Schema,
  runId: UuidV4Schema,
  operationKind: z.literal("exam-generation"),
  purpose: z.string().trim().min(1).max(256),
  syntheticInstructionalMaterialConfirmed: z.literal(true),
  maxDispatches: z.literal(1),
  modelId: z.enum(SUPPORTED_LIVE_EXAM_GEMINI_MODELS),
  thinkingLevel: ThinkingLevelValueSchema,
  candidateCount: z.literal(1),
  maxOutputTokens: z.number().int().min(1).max(GEMINI_EXAM_MAX_OUTPUT_TOKENS),
  promptVersion: z.literal(GEMINI_EXAM_PROMPT_VERSION),
  responseSchemaVersion: z.literal(GEMINI_EXAM_SCHEMA_VERSION),
  maxReservedMicroMyr: z
    .number()
    .int()
    .min(1)
    .max(EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr),
  instructionalReferences: SourceReferenceListSchema.min(1),
  admittedEvidenceFingerprintSha256: Sha256HexSchema,
  blueprintId: UuidV4Schema,
  blueprintFingerprintSha256: Sha256HexSchema,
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

function normalizeInstructionalReferences(
  references: readonly SourceReference[],
): readonly SourceReference[] {
  return Object.freeze(canonicalizeInstructionalSelection(references).map(normalizeReference));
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
 * Computes a deterministic canonical SHA-256 fingerprint over the entire confirmed `ExamBlueprint`.
 */
export function computeBlueprintFingerprintSha256(blueprint: ExamBlueprint): string {
  const parsed = ExamBlueprintSchema.parse(blueprint);
  return sha256Hex(canonicalJsonStringify(parsed));
}

/**
 * Computes a deterministic canonical SHA-256 fingerprint over the authoritative admitted passage
 * evidence snapshot (exact document IDs, status, scope, segment IDs, verbatim segment text, and
 * locators in exact order).
 */
export function computeAdmittedEvidenceFingerprintSha256(admittedContext: SourceContext): string {
  const canonicalPayload = {
    passages: evidencePassages(admittedContext).map(({ ordinal: _ordinal, ...passage }) => passage),
    requestedReferences: admittedContext.requestedReferences.map(normalizeReference),
    hasPartialSources: admittedContext.hasPartialSources,
    sources: admittedContext.sources.map((entry) => ({
      documentId: entry.document.id.toLowerCase(),
      status: entry.document.status,
      selectionScope: entry.selectionScope,
      selectedSegments: entry.selectedSegments.map((segment) => ({
        id: segment.id.toLowerCase(),
        text: segment.text,
        locator: segment.locator,
      })),
    })),
  };
  return sha256Hex(canonicalJsonStringify(canonicalPayload));
}

/**
 * Computes a deterministic canonical SHA-256 fingerprint over the exact outbound data-only prompt
 * material (`promptVersion`, `responseSchemaVersion`, `systemInstruction`, and `contents`).
 */
export function computeRequestMaterialFingerprintSha256(params: {
  readonly promptVersion: string;
  readonly responseSchemaVersion: string;
  readonly systemInstruction: string;
  readonly contents: string;
}): string {
  return sha256Hex(
    canonicalJsonStringify({
      promptVersion: params.promptVersion,
      responseSchemaVersion: params.responseSchemaVersion,
      systemInstruction: params.systemInstruction,
      contents: params.contents,
    }),
  );
}

/**
 * Computes the canonical immutable SHA-256 binding digest persisted in SQLite
 * (`ai_usage_attempts.authorization_binding_sha256`) for a validated pilot authorization.
 */
export function computeEducationalExamAuthorizationBindingSha256(
  authorization: LiveEducationalExamAuthorization,
): string {
  return sha256Hex(
    canonicalJsonStringify({
      authorized: authorization.authorized,
      authorizationId: authorization.authorizationId.toLowerCase(),
      runId: authorization.runId.toLowerCase(),
      operationKind: authorization.operationKind,
      purpose: authorization.purpose.trim(),
      syntheticInstructionalMaterialConfirmed:
        authorization.syntheticInstructionalMaterialConfirmed,
      maxDispatches: authorization.maxDispatches,
      modelId: authorization.modelId,
      thinkingLevel: authorization.thinkingLevel,
      candidateCount: authorization.candidateCount,
      maxOutputTokens: authorization.maxOutputTokens,
      promptVersion: authorization.promptVersion,
      responseSchemaVersion: authorization.responseSchemaVersion,
      maxReservedMicroMyr: authorization.maxReservedMicroMyr,
      instructionalReferences: authorization.instructionalReferences.map(normalizeReference),
      admittedEvidenceFingerprintSha256:
        authorization.admittedEvidenceFingerprintSha256.toLowerCase(),
      blueprintId: authorization.blueprintId.toLowerCase(),
      blueprintFingerprintSha256: authorization.blueprintFingerprintSha256.toLowerCase(),
      requestMaterialFingerprintSha256:
        authorization.requestMaterialFingerprintSha256.toLowerCase(),
    }),
  );
}

/**
 * Validates, deep-clones, normalizes, and deeply freezes a caller-supplied pilot authorization so
 * subsequent in-memory mutation of the original object cannot weaken or alter dispatch checks.
 */
export function cloneAndFreezeLiveEducationalExamAuthorization(
  raw: unknown,
):
  | { readonly ok: true; readonly snapshot: FrozenEducationalExamAuthorizationSnapshot }
  | { readonly ok: false; readonly message: string } {
  if (raw === null || raw === undefined) {
    return {
      ok: false,
      message:
        "Live Gemini educational examination generation requires explicit single-use, material-bound educational authorization confirming synthetic instructional material.",
    };
  }

  const parsed = LiveEducationalExamAuthorizationSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      message:
        "Live Gemini educational examination authorization is invalid or incomplete; explicit single-use authorization bound to blueprint, persisted evidence, model, and max reservation is required.",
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

  const frozenRefs = normalizeInstructionalReferences(data.instructionalReferences);
  const frozenAuth: LiveEducationalExamAuthorization = Object.freeze({
    authorized: true,
    authorizationId: data.authorizationId.toLowerCase(),
    runId: data.runId.toLowerCase(),
    operationKind: "exam-generation",
    purpose: data.purpose,
    syntheticInstructionalMaterialConfirmed: true,
    maxDispatches: 1,
    modelId: data.modelId,
    thinkingLevel: data.thinkingLevel,
    candidateCount: 1,
    maxOutputTokens: data.maxOutputTokens,
    promptVersion: data.promptVersion,
    responseSchemaVersion: data.responseSchemaVersion,
    maxReservedMicroMyr: data.maxReservedMicroMyr,
    instructionalReferences: frozenRefs,
    admittedEvidenceFingerprintSha256: data.admittedEvidenceFingerprintSha256.toLowerCase(),
    blueprintId: data.blueprintId.toLowerCase(),
    blueprintFingerprintSha256: data.blueprintFingerprintSha256.toLowerCase(),
    requestMaterialFingerprintSha256: data.requestMaterialFingerprintSha256.toLowerCase(),
  });

  const bindingSha256 = computeEducationalExamAuthorizationBindingSha256(frozenAuth);
  return {
    ok: true,
    snapshot: Object.freeze({
      authorization: frozenAuth,
      bindingSha256,
    }),
  };
}

/**
 * Issues a deeply frozen, single-use, material-bound Hydrogen pilot authorization directly from
 * the confirmed `ExamBlueprint` and authoritative persisted instructional sources in SQLite.
 */
export function createSingleUseHydrogenExamPilotAuthorization(
  input: IssueSingleUseHydrogenExamPilotAuthorizationInput,
): LiveEducationalExamAuthorization {
  if (input.syntheticInstructionalMaterialConfirmed !== true) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Operator confirmation of synthetic instructional material is required to issue pilot authorization.",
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
    .max(Math.min(GEMINI_EXAM_MAX_OUTPUT_TOKENS, pricing.maxSyncOutputTokens))
    .parse(input.maxOutputTokens ?? GEMINI_EXAM_MAX_OUTPUT_TOKENS);
  const maxReservedMicroMyr = z
    .number()
    .int()
    .min(1)
    .max(EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr)
    .parse(input.maxReservedMicroMyr ?? EDUCATIONAL_EXAM_EXPENDITURE_LIMITS.perRunCapMicroMyr);

  const blueprintParsed = ExamBlueprintSchema.safeParse(input.blueprint);
  if (!blueprintParsed.success) {
    throw new ServiceError("INVALID_INPUT", "Supply a valid confirmed examination blueprint.");
  }
  const blueprint = blueprintParsed.data;
  const normalizedRefs = normalizeInstructionalReferences(input.instructionalReferences);

  const admittedContext = preparePilotEvidence(
    resolveInstructionalContext(
      normalizedRefs,
      input.sources,
      blueprint.structuralSourceReferences,
    ),
  );
  const prompt = buildGeminiExamPrompt({
    blueprint,
    instructionalSources: admittedContext,
  });

  const blueprintFingerprintSha256 = computeBlueprintFingerprintSha256(blueprint);
  const admittedEvidenceFingerprintSha256 =
    computeAdmittedEvidenceFingerprintSha256(admittedContext);
  const requestMaterialFingerprintSha256 = computeRequestMaterialFingerprintSha256({
    promptVersion: GEMINI_EXAM_PROMPT_VERSION,
    responseSchemaVersion: GEMINI_EXAM_SCHEMA_VERSION,
    systemInstruction: prompt.systemInstruction,
    contents: prompt.contents,
  });

  const frozen = cloneAndFreezeLiveEducationalExamAuthorization({
    authorized: true,
    authorizationId,
    runId,
    operationKind: "exam-generation",
    purpose,
    syntheticInstructionalMaterialConfirmed: true,
    maxDispatches: 1,
    modelId,
    thinkingLevel: profile.thinkingLevel,
    candidateCount: 1,
    maxOutputTokens,
    promptVersion: GEMINI_EXAM_PROMPT_VERSION,
    responseSchemaVersion: GEMINI_EXAM_SCHEMA_VERSION,
    maxReservedMicroMyr,
    instructionalReferences: normalizedRefs,
    admittedEvidenceFingerprintSha256,
    blueprintId: blueprint.id.toLowerCase(),
    blueprintFingerprintSha256,
    requestMaterialFingerprintSha256,
  });

  if (!frozen.ok) {
    throw new ServiceError("INVALID_INPUT", frozen.message);
  }
  return frozen.snapshot.authorization;
}

/**
 * Verifies an incoming generation request AND authoritative persisted SQLite source evidence
 * against the frozen single-use pilot authorization BEFORE reserving or dispatching.
 */
export function verifyEducationalRequestAgainstAuthorization(params: {
  readonly authorization: LiveEducationalExamAuthorization;
  readonly blueprint: ExamBlueprint;
  readonly incomingContext: SourceContext;
  readonly sources: InstructionalSourceReader;
}): void {
  const { authorization, sources } = params;

  const parsedBlueprint = ExamBlueprintSchema.safeParse(params.blueprint);
  if (!parsedBlueprint.success) {
    throw new ServiceError("INVALID_INPUT", "Supply a valid confirmed examination blueprint.");
  }
  const blueprint = parsedBlueprint.data;

  if (blueprint.id.toLowerCase() !== authorization.blueprintId.toLowerCase()) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Examination blueprint identity does not match the authorized pilot blueprint; refusing dispatch.",
    );
  }
  const incomingBlueprintHash = computeBlueprintFingerprintSha256(blueprint);
  if (incomingBlueprintHash !== authorization.blueprintFingerprintSha256.toLowerCase()) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Examination blueprint contents differ from the authorized pilot blueprint fingerprint; refusing dispatch.",
    );
  }

  // 1. Validate the authoritative original instructional selection attested by `resolveInstructionalContext`
  //    independently of the native-text projection (distinguishing whole-document vs segment-level
  //    selections and rejecting extra excluded references even when projected text is identical).
  const incomingOriginalSelection = getAuthoritativeOriginalSelection(params.incomingContext);
  const expectedOriginalSelection = normalizeInstructionalReferences(
    authorization.instructionalReferences,
  );
  if (!areCanonicalSelectionsEqual(incomingOriginalSelection, expectedOriginalSelection)) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Original instructional reference selection does not match the authorized pilot selection; refusing dispatch.",
    );
  }

  // 2. Validate the authoritative admitted passage evidence projection fingerprint.
  const incomingAdmitted = preparePilotEvidence(params.incomingContext, {
    structuralReferences: blueprint.structuralSourceReferences,
  });
  const incomingEvidenceHash = computeAdmittedEvidenceFingerprintSha256(incomingAdmitted);
  if (incomingEvidenceHash !== authorization.admittedEvidenceFingerprintSha256.toLowerCase()) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Selected instructional evidence does not match the authorized pilot evidence snapshot; refusing dispatch.",
    );
  }

  // Re-verify directly against authoritative persisted SQLite evidence so changes made after
  // authorization issuance (or stale caller-held SourceContext objects) cannot authorize dispatch.
  let freshAdmitted: SourceContext;
  try {
    freshAdmitted = preparePilotEvidence(
      resolveInstructionalContext(
        authorization.instructionalReferences,
        sources,
        blueprint.structuralSourceReferences,
      ),
    );
  } catch (cause) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Authorized instructional evidence could not be re-verified from persisted storage; refusing dispatch.",
      { cause },
    );
  }

  const freshEvidenceHash = computeAdmittedEvidenceFingerprintSha256(freshAdmitted);
  if (freshEvidenceHash !== authorization.admittedEvidenceFingerprintSha256.toLowerCase()) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Authoritative persisted instructional evidence has changed since pilot authorization was issued; refusing dispatch.",
    );
  }

  const verifiedPrompt = buildGeminiExamPrompt({
    blueprint,
    instructionalSources: freshAdmitted,
  });
  const verifiedRequestMaterialHash = computeRequestMaterialFingerprintSha256({
    promptVersion: GEMINI_EXAM_PROMPT_VERSION,
    responseSchemaVersion: GEMINI_EXAM_SCHEMA_VERSION,
    systemInstruction: verifiedPrompt.systemInstruction,
    contents: verifiedPrompt.contents,
  });
  if (
    verifiedRequestMaterialHash !== authorization.requestMaterialFingerprintSha256.toLowerCase()
  ) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Prepared examination request material does not match the authorized pilot request fingerprint; refusing dispatch.",
    );
  }
}

export interface FrozenAuthorizedExamOutboundRequest {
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

export interface ValidatedAuthorizedExamOutboundSnapshot {
  readonly snapshot: FrozenAuthorizedExamOutboundRequest;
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
  timeout: z.number().int().min(1).max(GEMINI_EXAM_DEADLINE_MS).optional(),
  retryOptions: StrictOutboundRetryOptionsSchema,
});

const StrictOutboundConfigWithoutSignalSchema = z.strictObject({
  systemInstruction: z.string().min(1),
  responseMimeType: z.literal("application/json"),
  responseJsonSchema: z.unknown(),
  candidateCount: z.literal(1),
  maxOutputTokens: z.number().int().min(1).max(GEMINI_EXAM_MAX_OUTPUT_TOKENS),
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
      `Educational examination ${label} must not contain symbol properties.`,
    );
  }
  for (const key of Object.keys(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor === undefined || descriptor.get !== undefined || descriptor.set !== undefined) {
      throw new ServiceError(
        "INVALID_INPUT",
        `Educational examination ${label} must contain plain data properties only (property "${key}" rejected).`,
      );
    }
  }
}

function clonePlainJsonValue(value: unknown, seen: Set<unknown>, depth: number): unknown {
  if (depth > 32) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Educational examination responseJsonSchema exceeds maximum allowed nesting depth.",
    );
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Educational examination responseJsonSchema must not contain non-finite numbers.",
      );
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new ServiceError(
        "INVALID_INPUT",
        "Educational examination responseJsonSchema must not contain circular references.",
      );
    }
    seen.add(value);
    const cloned = value.map((item) => {
      if (item === undefined) {
        throw new ServiceError(
          "INVALID_INPUT",
          "Educational examination responseJsonSchema arrays must not contain undefined elements.",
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
        "Educational examination responseJsonSchema must not contain circular references.",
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
          `Educational examination responseJsonSchema must not contain undefined property "${key}".`,
        );
      }
      cloned[key] = clonePlainJsonValue(prop, seen, depth + 1);
    }
    seen.delete(value);
    return cloned;
  }
  throw new ServiceError(
    "INVALID_INPUT",
    "Educational examination responseJsonSchema must contain plain JSON values only.",
  );
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

const CANONICAL_EXAM_RESPONSE_JSON_SCHEMA = canonicalJsonStringify(buildGeminiExamResponseSchema());

/**
 * Recursively validates the complete permitted outbound examination generation request structure,
 * rejects unknown generation-affecting fields (such as `tools`, `temperature`, `topP`,
 * `thinkingConfig.includeThoughts`, extra `httpOptions`, getters/symbols, or tampered
 * `responseJsonSchema`), verifies the exact single-use authorization fingerprint, and returns an
 * application-owned, detached, deeply frozen outbound request snapshot (`PF-06.4C.2`).
 */
export function validateAndFreezeAuthorizedExamOutboundRequest(params: {
  readonly rawRequest: unknown;
  readonly pinnedModelId: SupportedLiveExamGeminiModel;
  readonly maxSyncOutputTokens: number;
  readonly supportedThinkingLevels: readonly string[];
  readonly authorization: LiveEducationalExamAuthorization;
}): ValidatedAuthorizedExamOutboundSnapshot {
  const { rawRequest, pinnedModelId, maxSyncOutputTokens, supportedThinkingLevels, authorization } =
    params;

  if (!isPlainRecord(rawRequest)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Educational examination transport request must be a plain object.",
    );
  }
  assertOwnDataPropertiesOnly(rawRequest, "request");

  const rawConfig = rawRequest.config;
  if (!isPlainRecord(rawConfig)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Educational examination transport request.config must be a plain object.",
    );
  }
  assertOwnDataPropertiesOnly(rawConfig, "request.config");

  const abortSignal = rawConfig.abortSignal;
  if (!(abortSignal instanceof AbortSignal)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Educational examination transport requires a valid AbortSignal in request.config.abortSignal.",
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
      `Outbound examination generation request failed strict structure validation (unknown or invalid generation-affecting fields are rejected): ${issueSummary}`,
    );
  }

  const data = parsed.data;
  const requestedModelNormalized = data.model.replace(/^models\//, "").trim();
  if (requestedModelNormalized !== pinnedModelId) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Educational request model "${requestedModelNormalized}" does not match pinned model "${pinnedModelId}"; refusing automatic substitution.`,
    );
  }
  if (pinnedModelId !== authorization.modelId) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      `Transport model "${pinnedModelId}" does not match authorized pilot model "${authorization.modelId}"; refusing dispatch.`,
    );
  }
  if (data.config.maxOutputTokens > maxSyncOutputTokens) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Educational examination maxOutputTokens (${data.config.maxOutputTokens}) exceeds pinned model synchronous output ceiling (${maxSyncOutputTokens}).`,
    );
  }
  if (data.config.maxOutputTokens !== authorization.maxOutputTokens) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      `Educational request maxOutputTokens (${data.config.maxOutputTokens}) does not match authorized pilot bound (${authorization.maxOutputTokens}); refusing dispatch.`,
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
      `Educational request thinkingLevel "${thinkingLevel}" does not match authorized pilot profile "${authorization.thinkingLevel}"; refusing dispatch.`,
    );
  }
  if (!isPlainRecord(data.config.responseJsonSchema)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Educational examination responseJsonSchema must be a plain JSON schema object.",
    );
  }
  const clonedSchema = clonePlainJsonValue(data.config.responseJsonSchema, new Set(), 0) as Record<
    string,
    unknown
  >;
  if (canonicalJsonStringify(clonedSchema) !== CANONICAL_EXAM_RESPONSE_JSON_SCHEMA) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Outbound examination responseJsonSchema does not match the canonical authorized schema; refusing dispatch.",
    );
  }

  const detachedSnapshot: FrozenAuthorizedExamOutboundRequest = deepFreeze({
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
  if (serializedBytes > MAX_GEMINI_EXAM_REQUEST_BYTES) {
    throw new ServiceError("INVALID_INPUT", "The serialized Gemini exam request exceeds 32 KiB.");
  }

  const requestMaterialHash = computeRequestMaterialFingerprintSha256({
    promptVersion: GEMINI_EXAM_PROMPT_VERSION,
    responseSchemaVersion: GEMINI_EXAM_SCHEMA_VERSION,
    systemInstruction: detachedSnapshot.config.systemInstruction,
    contents: detachedSnapshot.contents,
  });
  if (requestMaterialHash !== authorization.requestMaterialFingerprintSha256) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Outbound examination request material does not match the authorized pilot blueprint and instructional evidence fingerprint; refusing dispatch.",
    );
  }

  return Object.freeze({
    snapshot: detachedSnapshot,
    serializedBytes,
    requestMaterialHash,
  });
}

/**
 * Re-reads authoritative persisted SQLite instructional evidence and verifies that the admitted
 * native-text evidence fingerprint still matches the frozen single-use authorization (`PF-06.4C.2`).
 */
export function revalidatePersistedExamEvidenceForAuthorization(params: {
  readonly authorization: LiveEducationalExamAuthorization;
  readonly sources: InstructionalSourceReader;
}): {
  readonly freshAdmittedEvidenceHash: string;
} {
  const { authorization, sources } = params;
  let freshAdmitted: SourceContext;
  try {
    freshAdmitted = preparePilotEvidence(
      resolveInstructionalContext(authorization.instructionalReferences, sources),
    );
  } catch (cause) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Authorized instructional evidence could not be re-verified from persisted storage before dispatch.",
      { cause },
    );
  }

  const freshAdmittedEvidenceHash = computeAdmittedEvidenceFingerprintSha256(freshAdmitted);
  if (freshAdmittedEvidenceHash !== authorization.admittedEvidenceFingerprintSha256) {
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "Authoritative persisted instructional evidence has changed since pilot authorization was issued; refusing dispatch.",
    );
  }

  return { freshAdmittedEvidenceHash };
}
