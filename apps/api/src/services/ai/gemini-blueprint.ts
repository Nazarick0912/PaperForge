import { generateAssessmentWithRepair } from "./assessment-repair.js";
import type { StructuredModelClient } from "./structured-model.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  BlockedReason,
  FinishReason,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";
import type {
  ExamBlueprintCandidate,
  ExamBlueprintExtractionIssue,
  StatedMarkTotal,
} from "@paperforge/shared";
import { z } from "zod";
import { ServiceError } from "../errors.js";
import type { SourceContext } from "../source-context.js";
import {
  collectCandidateEntitiesById,
  validateBlueprintCandidate,
  type BlueprintValidationTrustContext,
  type MandatorySupplementalDependency,
  type VerifiedSourceAnchor,
  type VerifiedTotalAnchor,
} from "./blueprint-validation.js";
import {
  buildGeminiBlueprintPrompt,
  MAX_BLUEPRINT_PROVIDER_ENTRIES,
  MAX_BLUEPRINT_REQUEST_BYTES,
  readAuthoritativeBlueprintPlan,
  type BlueprintPromptPlan,
} from "./gemini-blueprint-prompt.js";
import {
  BLUEPRINT_RESPONSE_LIMITS as limits,
  BlueprintOutputError,
  buildGeminiBlueprintResponseSchema,
  convertGeminiBlueprintResponse,
  MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES,
  type BlueprintConversionOptions,
  type BlueprintOutputProblem,
  type ConvertedBlueprintResult,
} from "./gemini-blueprint-response.js";
import {
  GEMINI_EXAM_MODEL,
  resolveGeminiExamModelProfile,
  type GeminiExamModelProfile,
  type GeminiExamSupportedModel,
} from "./gemini-exam.js";
import type { ExamBlueprintExtractor, ExtractExamBlueprintInput } from "./index.js";
import { compatibleRequestBytes } from "./openai-compatible-client.js";
import { checkGenerationCancellation } from "./operation.js";
import {
  deepFreeze,
  MAX_WIDE_SUPPLEMENTAL_STRUCTURAL_ENTRIES,
  prepareStructuralEvidence,
  prepareSupplementalStructuralEvidence,
  type SupplementalStructuralEntry,
} from "./structural-evidence.js";

/** Primary pinned educational model for structured blueprint extraction (no live dispatch in PF-06.2A). */
export const GEMINI_BLUEPRINT_MODEL = GEMINI_EXAM_MODEL;
export const GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS = 4_096;
export const GEMINI_BLUEPRINT_DEADLINE_MS = 60_000;
/** Stable internal abort reason distinguishing local deadline expiry from caller cancellation. */
export const BLUEPRINT_DEADLINE_ABORT_REASON = "paperforge.blueprint.deadline" as const;

export type GeminiBlueprintRequest = ReturnType<typeof buildBlueprintRequest>;
export type GeminiBlueprintTransportResponse = Pick<
  GenerateContentResponse,
  | "automaticFunctionCallingHistory"
  | "candidates"
  | "modelVersion"
  | "promptFeedback"
  | "usageMetadata"
>;

/**
 * Explicitly injected transport for structured blueprint extraction.
 * This module never constructs a Gemini client, reads API credentials, or performs live dispatch.
 */
export type GeminiBlueprintTransport = (
  request: GeminiBlueprintRequest & {
    config: GeminiBlueprintRequest["config"] & { abortSignal: AbortSignal };
  },
) => Promise<GeminiBlueprintTransportResponse>;

const USAGE_FIELDS = [
  "promptTokenCount",
  "cachedContentTokenCount",
  "candidatesTokenCount",
  "thoughtsTokenCount",
  "toolUsePromptTokenCount",
  "totalTokenCount",
] as const;

export type GeminiBlueprintUsage = Readonly<Partial<Record<(typeof USAGE_FIELDS)[number], number>>>;

interface StoredVerifiedExtraction {
  readonly operationToken: symbol;
  readonly candidateId: string;
  readonly admitSupplementalEvidence: boolean;
  readonly admittedSupplementalSegmentIds: ReadonlySet<string>;
  readonly sectionsSnapshot: ExamBlueprintCandidate["sections"];
  readonly rootStatedTotalsSnapshot: readonly StatedMarkTotal[] | undefined;
  readonly verifiedGroupLabels: ReadonlyMap<string, number>;
  readonly verifiedGroupTotals: ReadonlyMap<string, readonly StatedMarkTotal[]>;
  readonly mandatorySupplementalDependencies: readonly MandatorySupplementalDependency[];
  readonly mandatoryBlockingIssues: readonly ExamBlueprintExtractionIssue[];
  readonly verifiedTotalAnchors: readonly VerifiedTotalAnchor[];
  readonly verifiedEntityAnchorsById: ReadonlyMap<string, VerifiedSourceAnchor>;
  readonly verifiedEntitySnapshotsById: ReadonlyMap<string, unknown>;
}

interface ActiveExtractionOperation {
  readonly token: symbol;
  readonly allowSupplementalEvidence: boolean | undefined;
  conversionClaimed: boolean;
  closed: boolean;
}

/**
 * Module-private authority registries (PF062A-01 / PF062A-02 / PF062A-03).
 *
 * - Zero general-purpose setters exist anywhere in the codebase.
 * - Only `createVerifiedBlueprintExtractor` may write to `verifiedExtractions`, exclusively after
 *   deriving associations and mandatory dependencies from an intact issued `SourceContext`, an
 *   authentic `BlueprintPromptPlan`, freshly verified persisted evidence, and strict response
 *   conversion + validation.
 * - Stored supplemental state holds only immutable segment IDs and frozen dependency metadata;
 *   final excerpt validation always re-reads detached authoritative records from
 *   `prepareSupplementalStructuralEvidence(context)`.
 */
const extractorPolicies = new WeakMap<
  ExamBlueprintExtractor,
  { readonly admitSupplementalEvidence: boolean; readonly compatible: boolean }
>();

export function usesCompatibleBlueprintModel(extractor: ExamBlueprintExtractor) {
  return extractorPolicies.get(extractor)?.compatible === true;
}

const activeOperations = new WeakMap<SourceContext, ActiveExtractionOperation>();
const verifiedExtractions = new WeakMap<SourceContext, StoredVerifiedExtraction>();

function loadAdmittedSupplementalMap(
  context: SourceContext,
  admittedSegmentIds: ReadonlySet<string>,
): Map<string, SupplementalStructuralEntry> | undefined {
  if (admittedSegmentIds.size === 0) return undefined;
  const freshEntries = prepareSupplementalStructuralEvidence(context);
  const map = new Map<string, SupplementalStructuralEntry>();
  for (const entry of freshEntries) {
    const key = entry.segmentId.toLowerCase();
    if (admittedSegmentIds.has(key)) {
      map.set(key, deepFreeze(structuredClone(entry)));
    }
  }
  return map.size > 0 ? map : undefined;
}

/**
 * Opens an operation-scoped verification slot bound to the current issued `SourceContext`.
 * Any prior verification record on `context` is cleared so trust cannot cross operations.
 */
export function beginBlueprintExtractionOperation(
  context: SourceContext,
  extractor: ExamBlueprintExtractor,
  allowSupplementalEvidenceOverride?: boolean,
): symbol {
  if (activeOperations.has(context)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "An extraction operation is already active for this structural context.",
    );
  }
  const token = Symbol("paperforge.blueprint.extraction");
  const knownPolicy = extractorPolicies.get(extractor);
  const allowSupplementalEvidence =
    allowSupplementalEvidenceOverride !== undefined
      ? allowSupplementalEvidenceOverride
      : knownPolicy?.admitSupplementalEvidence;
  verifiedExtractions.delete(context);
  activeOperations.set(context, {
    token,
    allowSupplementalEvidence,
    conversionClaimed: false,
    closed: false,
  });
  return token;
}

/** Closes the operation slot and clears single-use verification state for `context`. */
export function endBlueprintExtractionOperation(context: SourceContext, token: symbol): void {
  const active = activeOperations.get(context);
  if (active?.token === token) {
    active.closed = true;
    activeOperations.delete(context);
  }
  const stored = verifiedExtractions.get(context);
  if (stored?.operationToken === token) {
    verifiedExtractions.delete(context);
  }
}

/** Reads any workflow-level supplemental evidence override bound to the active operation on `context`. */
export function getActiveBlueprintExtractionSupplementalOverride(
  context: SourceContext,
): boolean | undefined {
  const active = activeOperations.get(context);
  if (active === undefined || active.closed) {
    return undefined;
  }
  return active.allowSupplementalEvidence;
}

/**
 * Resolves application-controlled verification trust for the active extraction operation.
 *
 * Enforces:
 * - Current `SourceContext` + current active `operationToken` match.
 * - Single-conversion binding: if a provider conversion was claimed for this operation, a matching
 *   verified conversion record with matching `candidateId` must exist (prevents candidate swapping
 *   or silent fallback after a failed provider conversion).
 * - Authoritative `allowSupplementalEvidence` policy (defense-in-depth alongside pre-dispatch gating).
 * - Exact `sectionsSnapshot` deep equality before granting `groupLabels`.
 * - Fresh authoritative `prepareSupplementalStructuralEvidence(context)` re-read for excerpt checks.
 * - Independent retention of `mandatorySupplementalDependencies` even if `sections` was mutated.
 */
export function resolveVerifiedExtractionTrust(
  context: SourceContext,
  token: symbol,
  candidate: ExamBlueprintCandidate,
): BlueprintValidationTrustContext | undefined {
  const active = activeOperations.get(context);
  if (!active || active.token !== token || active.closed) {
    return undefined;
  }
  const record = verifiedExtractions.get(context);
  if (!record || record.operationToken !== token) {
    if (active.conversionClaimed) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "The blueprint provider conversion did not produce a verified candidate.",
      );
    }
    return undefined;
  }
  if (record.candidateId !== candidate.id.toLowerCase()) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "The returned blueprint candidate does not match the verified provider conversion.",
    );
  }
  if (record.admitSupplementalEvidence && active.allowSupplementalEvidence === false) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Unauthorized supplemental evidence admission for this extraction operation.",
    );
  }

  const sectionsIntact = isDeepStrictEqual(record.sectionsSnapshot, candidate.sections);
  const rootTotalsIntact = isDeepStrictEqual(
    record.rootStatedTotalsSnapshot,
    candidate.statedTotals,
  );
  const supplementalEntries = record.admitSupplementalEvidence
    ? loadAdmittedSupplementalMap(context, record.admittedSupplementalSegmentIds)
    : undefined;

  const clonedDependencies = record.mandatorySupplementalDependencies.map((dep) => ({ ...dep }));
  const clonedMandatoryIssues = record.mandatoryBlockingIssues.map((issue) =>
    structuredClone(issue),
  );
  const needsEntitySnapshots =
    clonedDependencies.length > 0 ||
    clonedMandatoryIssues.length > 0 ||
    !sectionsIntact ||
    !rootTotalsIntact;
  const clonedEntitySnapshots = needsEntitySnapshots ? new Map<string, unknown>() : undefined;
  if (clonedEntitySnapshots) {
    for (const [id, snapshot] of record.verifiedEntitySnapshotsById) {
      clonedEntitySnapshots.set(id, structuredClone(snapshot));
    }
  }
  const clonedTotalAnchors =
    !sectionsIntact || !rootTotalsIntact
      ? record.verifiedTotalAnchors.map((anchor) => ({ ...anchor }))
      : undefined;
  const clonedEntityAnchors =
    !sectionsIntact || !rootTotalsIntact ? new Map<string, VerifiedSourceAnchor>() : undefined;
  if (clonedEntityAnchors) {
    for (const [id, anchor] of record.verifiedEntityAnchorsById) {
      clonedEntityAnchors.set(id, { ...anchor });
    }
  }

  return {
    ...(sectionsIntact
      ? {
          groupLabels: new Map(record.verifiedGroupLabels),
          groupTotals: structuredClone(record.verifiedGroupTotals),
        }
      : {}),
    strictTopLevelGroups: true,
    ...(!sectionsIntact ? { sectionsMutated: true } : {}),
    ...(!rootTotalsIntact ? { rootStatedTotalsMutated: true } : {}),
    ...(supplementalEntries ? { supplementalEntries } : {}),
    ...(clonedDependencies.length > 0
      ? { mandatorySupplementalDependencies: clonedDependencies }
      : {}),
    ...(clonedMandatoryIssues.length > 0 ? { mandatoryBlockingIssues: clonedMandatoryIssues } : {}),
    ...(clonedEntitySnapshots ? { verifiedEntitySnapshotsById: clonedEntitySnapshots } : {}),
    ...(clonedTotalAnchors ? { verifiedTotalAnchors: clonedTotalAnchors } : {}),
    ...(clonedEntityAnchors ? { verifiedEntityAnchorsById: clonedEntityAnchors } : {}),
  };
}

const SafetyRatingsSchema = z.array(z.object({ blocked: z.boolean().optional() })).optional();

const ResponseEnvelopeSchema = z.object({
  automaticFunctionCallingHistory: z.array(z.unknown()).max(0).optional(),
  promptFeedback: z
    .object({
      blockReason: z.string().min(1).optional(),
      blockReasonMessage: z.string().optional(),
      safetyRatings: SafetyRatingsSchema,
    })
    .optional(),
  candidates: z.array(z.unknown()).optional(),
});

const CandidateEnvelopeSchema = z.object({
  index: z.literal(0).optional(),
  finishReason: z.string().optional(),
  continuationToken: z.string().optional(),
  safetyRatings: SafetyRatingsSchema,
  content: z.unknown(),
});

const CandidateContentSchema = z.strictObject({
  role: z.literal("model").optional(),
  parts: z.array(z.unknown()),
});

const TextPartSchema = z.strictObject({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().min(1).optional(),
  partMetadata: z.record(z.string(), z.unknown()).optional(),
});

function readUsage(response: GeminiBlueprintTransportResponse): GeminiBlueprintUsage {
  const usage: Partial<Record<(typeof USAGE_FIELDS)[number], number>> = {};
  for (const field of USAGE_FIELDS) {
    const value = response?.usageMetadata?.[field];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
      usage[field] = value;
    }
  }
  return usage;
}

function buildBlueprintRequest(
  plan: BlueprintPromptPlan,
  profile: GeminiExamModelProfile,
  deadlineMs: number,
) {
  const request = {
    model: profile.model,
    contents: plan.contents,
    config: {
      systemInstruction: plan.systemInstruction,
      responseMimeType: "application/json",
      responseJsonSchema: buildGeminiBlueprintResponseSchema(),
      candidateCount: 1,
      maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
      thinkingConfig: { thinkingLevel: profile.thinkingLevel },
      httpOptions: { timeout: deadlineMs, retryOptions: { attempts: 1 } },
    },
  } satisfies GenerateContentParameters;
  if (Buffer.byteLength(JSON.stringify(request), "utf8") > MAX_BLUEPRINT_REQUEST_BYTES) {
    throw new ServiceError(
      "INVALID_INPUT",
      `The serialized Gemini blueprint request exceeds ${MAX_BLUEPRINT_REQUEST_BYTES / 1024} KiB.`,
    );
  }
  return request;
}

async function dispatchOnce(
  transport: GeminiBlueprintTransport,
  request: GeminiBlueprintRequest,
  deadlineMs: number,
  signal?: AbortSignal,
): Promise<GeminiBlueprintTransportResponse> {
  checkGenerationCancellation(signal);
  const deadline = new AbortController();
  const dispatchSignal =
    signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(BLUEPRINT_DEADLINE_ABORT_REASON), deadlineMs);
  let onAbort!: () => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () =>
      reject(
        new ServiceError(
          "PROVIDER_UNAVAILABLE",
          "The Gemini blueprint extraction request did not complete.",
        ),
      );
    dispatchSignal.addEventListener("abort", onAbort, { once: true });
  });
  const transportPromise = Promise.resolve().then(() => {
    checkGenerationCancellation(signal);
    return transport({
      ...request,
      config: { ...request.config, abortSignal: dispatchSignal },
    });
  });
  // Suppress unhandled rejection if `stopped` wins the race before `transportPromise` settles.
  transportPromise.catch(() => {});
  try {
    const response = await Promise.race([stopped, transportPromise]);
    checkGenerationCancellation(signal);
    return response;
  } catch (error) {
    checkGenerationCancellation(signal);
    if (deadline.signal.aborted) {
      throw new ServiceError(
        "PROVIDER_UNAVAILABLE",
        "The Gemini blueprint extraction request reached its deadline.",
      );
    }
    if (error instanceof ServiceError) {
      throw error;
    }
    throw new ServiceError(
      "PROVIDER_UNAVAILABLE",
      "The Gemini blueprint extraction request failed.",
    );
  } finally {
    clearTimeout(timer);
    dispatchSignal.removeEventListener("abort", onAbort);
  }
}

function readCandidateText(response: GeminiBlueprintTransportResponse): string {
  const envelope = ResponseEnvelopeSchema.safeParse(response);
  if (!envelope.success) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider returned an invalid blueprint extraction response envelope.",
    );
  }
  const { promptFeedback, candidates } = envelope.data;
  if (
    (promptFeedback?.blockReason !== undefined &&
      promptFeedback.blockReason !== BlockedReason.BLOCKED_REASON_UNSPECIFIED) ||
    promptFeedback?.blockReasonMessage?.trim() ||
    promptFeedback?.safetyRatings?.some((rating) => rating.blocked)
  ) {
    throw new ServiceError("INVALID_OUTPUT", "Provider blocked the blueprint extraction prompt.");
  }
  if (candidates?.length !== 1) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider did not return exactly one blueprint extraction candidate.",
    );
  }
  const parsedCandidate = CandidateEnvelopeSchema.safeParse(candidates[0]);
  if (!parsedCandidate.success) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider returned an invalid blueprint extraction candidate.",
    );
  }
  const candidate = parsedCandidate.data;
  if (candidate.safetyRatings?.some((rating) => rating.blocked)) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider blocked the blueprint extraction candidate.",
    );
  }
  if (candidate.finishReason === FinishReason.MAX_TOKENS) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider exhausted the blueprint extraction output token budget.",
    );
  }
  if (candidate.finishReason !== FinishReason.STOP || candidate.continuationToken !== undefined) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider did not complete the blueprint extraction candidate.",
    );
  }
  const content = CandidateContentSchema.safeParse(candidate.content);
  if (!content.success) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider returned invalid blueprint extraction candidate content.",
    );
  }
  const chunks: string[] = [];
  let bytes = 0;
  for (const rawPart of content.data.parts) {
    const part = TextPartSchema.safeParse(rawPart);
    if (
      !part.success ||
      (part.data.text === undefined && part.data.thoughtSignature === undefined)
    ) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        "Provider returned unsupported blueprint extraction response content.",
      );
    }
    const { text, thought } = part.data;
    if (text === undefined || thought === true) continue;
    bytes += Buffer.byteLength(text, "utf8");
    if (bytes > MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES) {
      throw new ServiceError(
        "INVALID_OUTPUT",
        `Provider blueprint extraction response exceeds ${MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES / 1024} KiB.`,
      );
    }
    chunks.push(text);
  }
  const text = chunks.join("");
  if (text.trim().length === 0) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      "Provider returned no blueprint extraction response text.",
    );
  }
  return text;
}

export interface CreateGeminiBlueprintExtractorOptions {
  /** Injected structured transport. No credentials or live network dispatch occur here. */
  readonly transport: GeminiBlueprintTransport;
  readonly model?: GeminiExamSupportedModel;
  /**
   * Opt-in admission of bounded eligible supplemental evidence (AI-recovered text, native
   * non-register structured tables, and AI-recovered tables with explicit cell states).
   * Defaults to `false` (strict native-only projection).
   */
  readonly admitSupplementalEvidence?: boolean;
  readonly deadlineMs?: number;
  /**
   * Offline/test usage observer only — NOT a durable billing or late-settlement mechanism.
   * An abort-ignoring transport that resolves after deadline/abort does not invoke `onUsage`.
   */
  readonly onUsage?: (usage: GeminiBlueprintUsage) => void;
  readonly allocateId?: () => string;
}

/**
 * Structured AI-assisted `ExamBlueprintExtractor` operating strictly over an explicitly injected
 * transport. Never falls back silently to deterministic extraction on provider failure.
 */
export function createGeminiBlueprintExtractor({
  transport,
  model = GEMINI_BLUEPRINT_MODEL,
  admitSupplementalEvidence = false,
  deadlineMs = GEMINI_BLUEPRINT_DEADLINE_MS,
  onUsage,
  allocateId = randomUUID,
}: CreateGeminiBlueprintExtractorOptions): ExamBlueprintExtractor {
  const profile = resolveGeminiExamModelProfile(model);
  if (
    !Number.isSafeInteger(deadlineMs) ||
    deadlineMs < 1 ||
    deadlineMs > GEMINI_BLUEPRINT_DEADLINE_MS
  ) {
    throw new ServiceError(
      "INVALID_INPUT",
      `Blueprint extraction deadlineMs must be an integer between 1 and ${GEMINI_BLUEPRINT_DEADLINE_MS}.`,
    );
  }

  return createVerifiedBlueprintExtractor(
    admitSupplementalEvidence,
    allocateId,
    async (plan, convert, signal) => {
      const request = buildBlueprintRequest(plan, profile, deadlineMs);
      const response = await dispatchOnce(transport, request, deadlineMs, signal);
      return convert(() => {
        onUsage?.(readUsage(response));
        checkGenerationCancellation(signal);
        return readCandidateText(response);
      });
    },
  );
}

// The Gemini pilot's authorization fingerprints its instructions, so these stay out of that wire.
const COMPATIBLE_RULES = [
  "",
  "For answeringPolicy.mode 'all' or 'unsupported', set requiredCount to null. Put the number of questions printed for that section in offeredCount. For example, 'Answer all four questions' is mode 'all' with offeredCount 4.",
  `Keep each title within ${limits.maxTitleChars} characters, instructions within ${limits.maxInstructionsChars}, message and note within ${limits.maxMessageChars}, excerpt and labelExcerpt within ${limits.maxExcerptChars}, printedLabel within ${limits.maxLabelChars} and marksText within ${limits.maxMarksTextChars}. List at most ${limits.maxAliasesPerEntity} evidenceAliases for one section or item.`,
  "A sameAs reference repeats the uncertainty or limitations of the named entry. Apply them to this entry too.",
  "Write each message and note for a lecturer. Name the question, section or page. Never mention evidence aliases, field names or this schema in them.",
  "The lecturer already sees every sourceWarnings entry and each entry's uncertainty and limitations. Do not repeat them in uncertainties. Report only a problem with a named question, section or total.",
].join("\n");

// Sent only with a compact request, so shorter papers keep the wording above.
const COMPACT_RULES =
  "\n" +
  [
    "This paper is long, so evidenceEntries and supplementalEvidence hold groups of consecutive lines from one page. Each line in a group is [alias, position, text]. Cite the alias of the line itself.",
    "A group's origin, location, uncertainty, limitations and extractionLosses apply to every line in it. position gives the reading order across both lists.",
    "In a table cell, a missing rowSpan or columnSpan is 1, a missing role is data and a missing state is text.",
  ].join("\n");

function logOutput(
  outcome: "rejected" | "flagged" | "reworded",
  reason: string,
  problems: readonly BlueprintOutputProblem[],
  attempt?: number,
) {
  console.warn(
    JSON.stringify({
      event: "blueprint-extraction",
      attempt,
      outcome,
      reason,
      problemCount: problems.length,
      problems: problems.slice(0, 20),
    }),
  );
}

const compatibleRequest = (
  { systemInstruction, contents, compact }: BlueprintPromptPlan,
  repair = "",
) => ({
  schemaName: "blueprint",
  systemInstruction: systemInstruction + COMPATIBLE_RULES + (compact ? COMPACT_RULES : "") + repair,
  userText: contents,
  jsonSchema: buildGeminiBlueprintResponseSchema(),
  maxTextBytes: MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES,
});

/** The paper does not fit one request, so sending it again cannot succeed. */
export class BlueprintTooLargeError extends ServiceError {
  constructor() {
    super("INVALID_INPUT", "The paper exceeds the blueprint request size limit.");
  }
}

// Keep exactly the same evidence and aliases on repair. Budget for the field diagnostics up front.
const REPAIR_RESERVE = 4096;
function buildCompatiblePrompt(
  input: ExtractExamBlueprintInput,
  admitSupplementalEvidence: boolean,
  modelId: string,
) {
  let compatibleEntryLimit = MAX_WIDE_SUPPLEMENTAL_STRUCTURAL_ENTRIES;
  let compact =
    prepareStructuralEvidence(input?.structuralSources).entries.length >
    MAX_BLUEPRINT_PROVIDER_ENTRIES;
  for (;;) {
    const plan = buildGeminiBlueprintPrompt(input, {
      admitSupplementalEvidence,
      compatibleEntryLimit,
      compact,
    });
    const bytes = compatibleRequestBytes(modelId, compatibleRequest(plan));
    if (bytes + REPAIR_RESERVE <= MAX_BLUEPRINT_REQUEST_BYTES) return plan;
    // Shorten the format before leaving any evidence out.
    if (!compact) {
      compact = true;
      continue;
    }
    const entries = plan.admittedSupplementalBySegmentId.size;
    if (entries === 0) {
      if (bytes <= MAX_BLUEPRINT_REQUEST_BYTES) return plan;
      throw new BlueprintTooLargeError();
    }
    compatibleEntryLimit = Math.floor(
      (entries * (MAX_BLUEPRINT_REQUEST_BYTES - REPAIR_RESERVE)) / bytes,
    );
  }
}

export function createCompatibleBlueprintExtractor(
  client: StructuredModelClient,
): ExamBlueprintExtractor {
  const extract: BlueprintDispatch = async (plan, convert, signal) => {
    let attempt = 0;
    return generateAssessmentWithRepair({
      kind: "blueprint",
      generate: (repair) => {
        const request = compatibleRequest(plan, repair);
        if (repair && compatibleRequestBytes(client.modelId, request) > MAX_BLUEPRINT_REQUEST_BYTES)
          throw new ServiceError(
            "INVALID_OUTPUT",
            "The correction exceeds the blueprint request size limit.",
          );
        return client.generate({ ...request, signal });
      },
      convert: ({ text }) => {
        attempt += 1;
        try {
          const result = convert(() => text, {
            compatible: true,
            flagUnsupportedExcerpts: attempt > 1,
          });
          const { unsupportedExcerpts } = result.converted;
          if (unsupportedExcerpts.length)
            logOutput("flagged", "Unsupported excerpts.", unsupportedExcerpts, attempt);
          return result;
        } catch (error) {
          if (error instanceof ServiceError && error.code === "INVALID_OUTPUT")
            logOutput(
              "rejected",
              error.message,
              error instanceof BlueprintOutputError ? error.problems : [],
              attempt,
            );
          throw error;
        }
      },
      missedSources: () => [],
      signal,
    });
  };
  return createVerifiedBlueprintExtractor(true, randomUUID, extract, client.modelId);
}

interface VerifiedConversion {
  readonly converted: ConvertedBlueprintResult;
  readonly validated: ExamBlueprintCandidate;
}

type BlueprintDispatch = (
  plan: BlueprintPromptPlan,
  convert: (readText: () => string, options?: BlueprintConversionOptions) => VerifiedConversion,
  signal?: AbortSignal,
) => Promise<VerifiedConversion>;

function createVerifiedBlueprintExtractor(
  admitSupplementalEvidence: boolean,
  allocateId: () => string,
  extract: BlueprintDispatch,
  compatibleModelId?: string,
): ExamBlueprintExtractor {
  const extractor: ExamBlueprintExtractor = {
    async extractBlueprintCandidate(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      // Capture originating operation identity and effective admission policy BEFORE preparing the
      // request or invoking the transport (PF062A-01 / PF062A-03).
      const initialOp = activeOperations.get(input?.structuralSources);
      if (initialOp !== undefined) {
        if (initialOp.closed || activeOperations.get(input.structuralSources) !== initialOp) {
          throw new ServiceError(
            "INVALID_INPUT",
            "The blueprint extraction operation is no longer active.",
          );
        }
        if (initialOp.conversionClaimed) {
          throw new ServiceError(
            "INVALID_INPUT",
            "Only one authorized provider conversion is permitted per blueprint extraction operation.",
          );
        }
        initialOp.conversionClaimed = true;
      }

      const effectiveAdmitSupplemental =
        admitSupplementalEvidence && initialOp?.allowSupplementalEvidence !== false;
      const plan =
        compatibleModelId === undefined
          ? buildGeminiBlueprintPrompt(input, {
              admitSupplementalEvidence: effectiveAdmitSupplemental,
            })
          : buildCompatiblePrompt(input, effectiveAdmitSupplemental, compatibleModelId);
      const authPlan = readAuthoritativeBlueprintPlan(plan, input.structuralSources);
      const convert = (
        readText: () => string,
        conversionOptions?: BlueprintConversionOptions,
      ): VerifiedConversion => {
        // Reject stale or replaced operations immediately on completion before recording usage/trust.
        if (
          initialOp !== undefined &&
          (initialOp.closed || activeOperations.get(input.structuralSources) !== initialOp)
        ) {
          checkGenerationCancellation(signal);
          throw new ServiceError(
            "INVALID_INPUT",
            "The blueprint extraction operation expired or was replaced during provider conversion.",
          );
        }

        const rawText = readText();
        // Re-verify authoritative context and supplemental snapshot after provider dispatch.
        const freshEvidence = prepareStructuralEvidence(input.structuralSources);
        const converted = convertGeminiBlueprintResponse(
          rawText,
          authPlan,
          allocateId,
          conversionOptions,
        );
        if (converted.rewordedNotes.length)
          logOutput("reworded", "Technical wording in notes.", converted.rewordedNotes);
        const freshSupplementalMap = authPlan.admitSupplementalEvidence
          ? loadAdmittedSupplementalMap(
              input.structuralSources,
              converted.admittedSupplementalSegmentIds,
            )
          : undefined;
        const validated = validateBlueprintCandidate(
          converted.candidate,
          freshEvidence,
          authPlan.observations,
          () => ({
            groupLabels: converted.verifiedGroupLabels,
            groupTotals: converted.verifiedGroupTotals,
            strictTopLevelGroups: true,
            ...(freshSupplementalMap ? { supplementalEntries: freshSupplementalMap } : {}),
            ...(converted.mandatorySupplementalDependencies.length > 0
              ? { mandatorySupplementalDependencies: converted.mandatorySupplementalDependencies }
              : {}),
          }),
        );
        return { converted, validated };
      };
      const { converted, validated } = await extract(plan, convert, signal);

      // Record immutable, operation-bound verification data strictly for the originating operation.
      if (initialOp !== undefined) {
        if (
          initialOp.closed ||
          activeOperations.get(input.structuralSources) !== initialOp ||
          verifiedExtractions.has(input.structuralSources)
        ) {
          throw new ServiceError(
            "INVALID_INPUT",
            "The blueprint extraction operation is no longer eligible to record verification state.",
          );
        }
        const entityMap = collectCandidateEntitiesById(validated);
        const frozenEntitySnapshots = new Map<string, unknown>();
        for (const [key, entity] of entityMap) {
          frozenEntitySnapshots.set(key, deepFreeze(structuredClone(entity)));
        }
        const frozenEntityAnchors = new Map<string, VerifiedSourceAnchor>();
        for (const [key, anchor] of converted.verifiedEntityAnchorsById) {
          frozenEntityAnchors.set(key, deepFreeze(structuredClone(anchor)));
        }
        verifiedExtractions.set(
          input.structuralSources,
          Object.freeze({
            operationToken: initialOp.token,
            candidateId: validated.id.toLowerCase(),
            admitSupplementalEvidence: authPlan.admitSupplementalEvidence,
            admittedSupplementalSegmentIds: new Set(converted.admittedSupplementalSegmentIds),
            sectionsSnapshot: deepFreeze(structuredClone(validated.sections)),
            rootStatedTotalsSnapshot:
              validated.statedTotals !== undefined
                ? deepFreeze(structuredClone(validated.statedTotals))
                : undefined,
            verifiedGroupLabels: new Map(converted.verifiedGroupLabels),
            verifiedGroupTotals: structuredClone(converted.verifiedGroupTotals),
            mandatorySupplementalDependencies: deepFreeze(
              structuredClone(converted.mandatorySupplementalDependencies),
            ),
            mandatoryBlockingIssues: deepFreeze(structuredClone(converted.mandatoryBlockingIssues)),
            verifiedTotalAnchors: deepFreeze(structuredClone(converted.verifiedTotalAnchors)),
            verifiedEntityAnchorsById: frozenEntityAnchors,
            verifiedEntitySnapshotsById: frozenEntitySnapshots,
          }),
        );
      }

      checkGenerationCancellation(signal);
      return validated;
    },
  };

  extractorPolicies.set(
    extractor,
    Object.freeze({ admitSupplementalEvidence, compatible: compatibleModelId !== undefined }),
  );
  return extractor;
}
